// One-time live test. Fresh throwaway devnet keys stay in memory only.
// Never supply a user vault, password, private key or mainnet RPC.
const assert = require('node:assert/strict');
const STAGES = ['network', 'funding', 'token', 'pool', 'wallet_funding', 'purchases', 'sale', 'liquidity_removal', 'collection'];

async function runSmoke({chain, liquidity, treasury, rpc, receivingAddress, readLp, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), log = console.log}) {
  const report = {network: 'devnet', status: 'incomplete', stages: STAGES.map(name => ({name, status: 'not_run'}))};
  async function stage(name, work) {
    const row = report.stages.find(value => value.name === name);
    row.status = 'running'; log('DEVNET_STAGE', name);
    try { Object.assign(row, await work(), {status: 'passed'}); }
    catch (error) {
      row.status = 'failed';
      row.reason = /\b410\b/.test(String(error?.message)) ? 'provider_closed' : /\b429\b/.test(String(error?.message)) ? 'provider_rate_limited' : 'verification_failed';
      // Raw SDK errors may carry arbitrary objects. Reports stay strictly public.
      const failure = new Error(`Devnet ${name} did not pass; later stages were not run. No replacement transaction was submitted.`);
      failure.report = report; throw failure;
    }
  }
  const track = name => attempt => {
    if (attempt) report.stages.find(row => row.name === name).attempt = {signature: attempt.signature, lastValidBlockHeight: attempt.lastValidBlockHeight};
  };
  await stage('network', () => chain.assertDevnet(rpc));
  const project = chain.generateProject();
  report.launchWallet = project.treasury.publicKey.toBase58();
  report.mint = project.mint.publicKey.toBase58();
  await stage('funding', async () => ({signature: await chain.requestTestSol(rpc, project)}));
  const input = {name: 'NovaPulse QA', symbol: 'NPQA', supply: '1000000', poolTokens: '100000', poolSol: '0.1'};
  await stage('token', async () => ({signature: await chain.createToken(rpc, project, input, track('token'))}));
  let pool;
  await stage('pool', async () => {
    pool = await chain.createPool(rpc, project, input, address => { report.pool = address; }, track('pool'));
    return {signature: pool.signature};
  });
  await stage('wallet_funding', async () => { await chain.fundWallets(rpc, project, '0.0001', track('wallet_funding')); });
  await stage('purchases', async () => {
    const prepared = await chain.prepareBatch(rpc, project, pool.pool, '0.0001', 100, done => { if (done % 10 === 0) log('DEVNET_PREPARED', done); });
    let record;
    const note = () => { report.stages.find(row => row.name === 'purchases').results = record.rows.map(({address, signature, status}) => ({address, signature, status})); };
    await chain.submitBatch(rpc, prepared, value => { record = value; note(); }, row => { record.rows = record.rows.map(old => old.address === row.address ? row : old); note(); });
    assert.equal(record.rows.length, 40);
    for (let attempt = 0; attempt < 20; attempt++) {
      record.rows = await chain.checkBatch(rpc, record);
      note();
      if (record.rows.some(row => row.status === 'failed')) throw new Error('Purchase failed');
      if (record.rows.length === 40 && record.rows.every(row => row.status === 'confirmed')) {
        const holdings = await chain.tokenHoldings(rpc, project);
        assert.equal(holdings.length, 41);
        assert.ok(holdings.slice(1).every(row => BigInt(row.rawAmount) > 0n));
        return {confirmed: 40};
      }
      await wait(3000);
    }
    throw new Error('Purchases are still uncertain');
  });
  await stage('sale', async () => {
    const before = (await chain.tokenHoldings(rpc, project))[1];
    const review = await chain.prepareSell(rpc, project, pool.pool, 0, 25, 100);
    const signature = await chain.submitSell(rpc, project, review, track('sale'));
    const after = (await chain.tokenHoldings(rpc, project))[1];
    assert.equal(BigInt(before.rawAmount) - BigInt(after.rawAmount), BigInt(review.tokenAmountRaw));
    return {signature};
  });
  await stage('liquidity_removal', async () => {
    const review = await liquidity.prepareLiquidityRemoval(rpc, project, pool.pool, 25, 100);
    const signature = await liquidity.submitLiquidityRemoval(rpc, project, review, track('liquidity_removal'));
    const remaining = await readLp(review.lpAccount);
    assert.equal(BigInt(review.lpBalanceRaw) - BigInt(remaining), BigInt(review.lpAmountRaw));
    return {signature};
  });
  await stage('collection', async () => {
    const before = BigInt(await rpc.getBalance(receivingAddress, 'confirmed'));
    const review = await treasury.prepareCollection(rpc, project, receivingAddress.toBase58(), false, '0.001');
    assert.equal(review.rows.length, 40);
    const note = value => { report.stages.find(row => row.name === 'collection').results = value.rows.map(({address, signature, status}) => ({address, signature, status})); };
    let record = await treasury.submitCollection(rpc, project, review, note);
    for (let attempt = 0; attempt < 20; attempt++) {
      record = await treasury.checkCollection(rpc, record);
      note(record);
      if (record.rows.some(row => ['failed', 'not_sent'].includes(row.status))) throw new Error('Collection did not complete');
      if (record.rows.length === 40 && record.rows.every(row => row.status === 'confirmed')) {
        const expected = record.rows.reduce((sum, row) => sum + BigInt(row.amountRaw), 0n);
        assert.equal(BigInt(await rpc.getBalance(receivingAddress, 'confirmed')) - before, expected);
        return {confirmed: 40, destination: receivingAddress.toBase58(), receivedLamports: expected.toString()};
      }
      await wait(3000);
    }
    throw new Error('Collection is still uncertain');
  });
  report.status = 'passed'; log('DEVNET_END_TO_END_PASS');
  return report;
}

if (require.main === module) {
  const {load} = require('../tests/helpers.cjs');
  const {Connection, Keypair, PublicKey} = require('@solana/web3.js');
  const globals = {window: {location: {origin: 'https://novapulse-nine.vercel.app'}}, setTimeout, TextEncoder, TextDecoder};
  const chain = load('src/lib/solana/chain.ts', {}, globals);
  const liquidity = load('src/lib/solana/liquidity.ts', {}, globals);
  const treasury = load('src/lib/solana/treasury.ts', {}, globals);
  const rpc = new Connection('https://api.devnet.solana.com', {commitment: 'confirmed', disableRetryOnRateLimit: true});
  const save = report => require('node:fs').writeFileSync('test-results/devnet-smoke.json', JSON.stringify(report, null, 2) + '\n');
  require('node:fs').mkdirSync('test-results', {recursive: true});
  runSmoke({chain, liquidity, treasury, rpc, receivingAddress: Keypair.generate().publicKey,
    readLp: async address => (await rpc.getTokenAccountBalance(new PublicKey(address), 'confirmed')).value.amount,
  }).then(save).catch(error => {
    if (error.report) save(error.report);
    console.error('DEVNET_SMOKE_INCOMPLETE:', error.message);
    process.exitCode = 1;
  });
}
module.exports = {runSmoke};
