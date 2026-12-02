# Funded devnet verification

Build checks and funded blockchain verification are separate. Passing the build does not establish that the complete live workflow passed.

`node scripts/devnet-smoke.cjs` uses only the fixed official Solana devnet RPC and fresh throwaway keys held in memory. It verifies the canonical genesis before requesting test SOL once. It never loads an existing vault, accepts a wallet secret or uses a mainnet provider. The test keys are discarded on exit; do not send funds to addresses in its report. Test SOL and test tokens have no monetary value.

The staged test checks:

1. Devnet identity and a confirmed official faucet request.
2. A standard token and Raydium devnet pool.
3. Funding and confirmation of forty independent purchases, with nonzero actual token holdings in all forty wallets.
4. A single 25% sale from the first buying wallet, with the exact token balance decrease.
5. Removal of 25% of the launch wallet's unlocked LP, with the exact LP balance decrease.
6. Collection of spendable native test SOL from all forty buying wallets into a fresh test receiving address, confirming all transfers and the exact received balance. Launch-wallet funds and unsold tokens are not collected.

Only completion of every stage prints `DEVNET_END_TO_END_PASS`. An unavailable faucet, rejected transaction, uncertain result or balance mismatch fails the current stage and leaves later stages unrun. The script never creates replacement transactions after uncertainty. This is a programmatic SDK/RPC test; it does not prove browser backup restoration or configured email sign-in.

GitHub Actions runs this in a separate **Funded devnet workflow** job, after build validation, when a push commit includes `[devnet-smoke]`. A manual workflow run can also opt into `live_devnet` once the workflow exists on the default branch. Failure is visible and is not hidden with `continue-on-error`. The public `devnet-smoke-report` artifact lists stages and public results only. It contains no key material or raw provider error objects.

If the public faucet is closed or rate limited, stop at funding. Do not bypass its limits, repeatedly request funds or label the remaining stages verified. A funded, user-controlled browser test then requires the owner to unlock their own vault and review each action; the agent does not need its password or private keys.

Email sign-in also requires the owner's specific Supabase project, public client configuration, allowed callback URL and working email delivery. See [email setup](email-sign-in.md). No provider is invented or borrowed from another application.
