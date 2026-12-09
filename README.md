# MERCERY

MERCERY is a commercial workflow for enterprises that buy, perform, validate, accept, and settle work in tUSD8 on QDay Aevum. The project uses Next.js, Cloudflare Workers and D1, deterministic normalization/analytics/assurance services, and Solidity contracts built with Foundry.

## Active network

- QDay Aevum testnet, chain ID 44005
- RPC https://rpc-test.qday.info
- Explorer https://explorer-test.qday.info
- Faucet https://faucet.qday.info
- Gas token tQDAY
- tUSD8 at 0x456569838f1d43009A91ebA4263147Afd7233483, 6 decimals
- Active CommerceKernel 0x1cea44fb36058316f5c72f460c269d053ac16583
- EVM target Shanghai

The active deployment and historical V1/V2 receipts are recorded in deployments/aevum-44005.json and its superseded archives. 1 tUSD8 is 1,000,000 base units; 10,000 base units is 0.010000 tUSD8.

## Evidence and release status

The active V3 kernel source is officially verified by QDay. The live verifier independently checked the V3 runtime, 43 recorded receipts, decoded events, canonical token transfers, balance effects, order and purchase liabilities, residual-liquidity settlement, and restricted escrow. See EVIDENCE.md and PROGRESS.md for the verified scope and remaining product acceptance work.

The signed financial record and V1 refund evidence can be rechecked with pnpm evidence:verify. The full V3 chain check is pnpm live:verify, and the public wallet balance snapshot can be refreshed with pnpm balances:verify. Neither command proves the public browser wallet flow; current Playwright tests use mocked wallet/provider behavior. Do not treat the complete product acceptance gate as passed until the public browser flow and final deployment alignment are verified.

## Repository map

- apps/web: Next.js application and browser tests
- apps/api: Cloudflare Worker API
- migrations: additive D1 schema migrations
- packages/workers: normalization, analytics, and assurance services
- packages/commerce: deterministic controller, decisions, journals, and reporting
- contracts, script, test: Solidity, deployment script, regression and adversarial tests
- deployments: current and historical deployment manifests
- evidence: live transaction, recovery, deliverable, journal, approval, and refund records
- scripts: live-chain, financial-record, and refund verifiers

## Local verification

Run pnpm install, pnpm typecheck, pnpm contracts:build, pnpm contracts:test, pnpm build, and pnpm --filter @mercery/web test:e2e. For live evidence, run pnpm live:verify and pnpm evidence:verify.

The verifier reads public chain state; it does not require private keys. The record-generation scripts use wallet keys from the protected shell environment and do not print them. See docs/VERIFICATION.md for evidence formats and scope.

## Security and scope

See SECURITY.md. The testnet tUSD8 is not claimed to be redeemable or to have real-world value. MERCERY uses classical ECDSA and makes no post-quantum, regulatory, or production-funds claim.
