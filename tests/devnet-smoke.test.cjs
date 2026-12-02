const {test} = require('node:test');
const assert = require('node:assert/strict');
const {runSmoke} = require('../scripts/devnet-smoke.cjs');
function fixture({fundingFails = false, uncertainBuys = false, collectionFails = false} = {}) {
  const calls = [], logs = [], key = value => ({toBase58: () => value});
  let sold = false, collected = false;
  const rows = Array.from({length: 40}, (_, i) => ({address: `wallet${i}`, status: 'confirmed', amountRaw: '10'}));
  const holdings = () => [{rawAmount: '1000'}, ...rows.map((_, i) => ({rawAmount: sold && i === 0 ? '75' : '100'}))];
  const args = {
    chain: {
      assertDevnet: async () => { calls.push('network'); },
      generateProject: () => ({treasury: {publicKey: key('launch')}, mint: {publicKey: key('mint')}}),
      requestTestSol: async () => { calls.push('funding'); if (fundingFails) throw new Error('private provider detail'); return 'airdrop'; },
      createToken: async () => { calls.push('token'); return 'mint-signature'; },
      createPool: async () => { calls.push('pool'); return {pool: 'pool', signature: 'pool-signature'}; },
      fundWallets: async () => { calls.push('wallet_funding'); },
      prepareBatch: async () => { calls.push('purchases'); return {}; },
      submitBatch: async (_rpc, _prepared, save) => save({rows}),
      checkBatch: async () => rows.map(row => ({...row, status: uncertainBuys ? 'unknown' : 'confirmed'})),
      tokenHoldings: async () => holdings(),
      prepareSell: async () => ({tokenAmountRaw: '25'}),
      submitSell: async () => { calls.push('sale'); sold = true; return 'sale-signature'; },
    },
    liquidity: {
      prepareLiquidityRemoval: async () => ({lpAccount: 'lp', lpBalanceRaw: '100', lpAmountRaw: '25'}),
      submitLiquidityRemoval: async () => { calls.push('liquidity_removal'); return 'lp-signature'; },
    },
    treasury: {
      prepareCollection: async () => ({rows}),
      submitCollection: async () => { calls.push('collection'); collected = true; return {rows}; },
      checkCollection: async () => ({rows: rows.map(row => ({...row, status: collectionFails ? 'unknown' : 'confirmed'}))}),
    },
    rpc: {getBalance: async () => collected ? 400 : 0}, receivingAddress: key('receiver'),
    readLp: async () => '75', wait: async () => {}, log: value => logs.push(value),
  };
  return {args, calls, logs};
}
test('live verification passes only after sale, LP reduction and the complete receiving-wallet balance are checked', async () => {
  const {args, calls, logs} = fixture(); const report = await runSmoke(args);
  assert.equal(report.status, 'passed'); assert.equal(report.stages.length, 9);
  assert.ok(report.stages.every(row => row.status === 'passed'));
  assert.deepEqual(calls, report.stages.map(row => row.name));
  assert.equal(logs.at(-1), 'DEVNET_END_TO_END_PASS');
  assert.equal(report.stages.at(-1).receivedLamports, '400');
});
test('closed funding stops before token creation and never leaks details or reports success', async () => {
  const {args, calls, logs} = fixture({fundingFails: true});
  await assert.rejects(runSmoke(args), error => {
    assert.equal(error.report.status, 'incomplete');
    assert.equal(error.report.stages[1].status, 'failed');
    assert.ok(error.report.stages.slice(2).every(row => row.status === 'not_run'));
    assert.ok(!JSON.stringify(error.report).includes('private provider detail')); return true;
  });
  assert.deepEqual(calls, ['network', 'funding']); assert.ok(!logs.includes('DEVNET_END_TO_END_PASS'));
});
test('uncertain purchases stop all sale, removal and collection actions', async () => {
  const {args, calls, logs} = fixture({uncertainBuys: true});
  await assert.rejects(runSmoke(args), /purchases did not pass/);
  assert.ok(!calls.includes('sale')); assert.ok(!calls.includes('liquidity_removal')); assert.ok(!calls.includes('collection'));
  assert.ok(!logs.includes('DEVNET_END_TO_END_PASS'));
});
test('unknown collection results cannot turn an earlier successful batch into a full pass', async () => {
  const {args, logs} = fixture({collectionFails: true});
  await assert.rejects(runSmoke(args), /collection did not pass/);
  assert.ok(!logs.includes('DEVNET_END_TO_END_PASS'));
});
