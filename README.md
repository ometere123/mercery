# Mercery

Mercery is a commercial workflow for enterprises that buy, perform, validate, accept, and settle work in tUSD8 on QDay Aevum. The project uses Next.js, Cloudflare Workers and D1, deterministic normalization/analytics/assurance services, and Solidity contracts built with Foundry.

“Mercery” is the official product name. Lowercase package, repository, storage-key, and domain identifiers are retained for compatibility; uppercase `MERCERY CommerceKernel` and `MERCERY_*` strings are protocol and signing identifiers, not product branding.

## Active network

- QDay Aevum testnet, chain ID 44005
- RPC https://rpc-test.qday.info
- Explorer https://explorer-test.qday.info
- Faucet https://faucet.qday.info
- Gas token tQDAY
- tUSD8 at 0x456569838f1d43009A91ebA4263147Afd7233483, 6 decimals
- Active V4 CommerceKernel 0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2 (deployment block 5322020)
- EVM target Shanghai

The active deployment, corrected V4 vaults, and final receipt records are in deployments/aevum-44005.json. V3 and earlier receipts remain archived. Owner-authorized treasury migration receipts are in evidence/v3-v4-treasury-migration.json. 1 tUSD8 is 1,000,000 base units; 10,000 base units is 0.010000 tUSD8.

## Evidence and release status

The corrected V4 kernel is deployed and verified. Its final manifest records 114 deployment, configuration, migration, purchase, delivery, acceptance, approval, settlement, refund, exception, and external-agent receipts. The public-customer verifier rechecks the unique 25,000-unit order from exact approval through final acceptance, canonical events, token balance effects, gas, and durable same-order replay after a lost response. It independently confirms the three-enterprise liquidity-constrained clearing: 85,000 units gross, 30,000 residual, 55,000 units of transfer-volume reduction, conserved balances, and restricted-escrow isolation. QDay source verification passed byte-for-byte. V3 evidence remains archived. See EVIDENCE.md and PROGRESS.md for the evidence and remaining acceptance gates.

The V4 supplier workflows created real normalization, assurance, and operating-report artifacts. Six owner-signed V4 financial records link the accepted obligations to balanced enterprise journals; verify them with `node scripts/verify-v4-financial-records.mjs`. The public customer lifecycle evidence is in `evidence/v4-public-customer-checkout-2026-12-10.json`; independently recheck it with `node scripts/verify-public-customer-checkout.mjs`. The programmatic two-wallet SDK lifecycle is in `evidence/v4-external-agents-2026-12-10.json`. The current `mercery-api` deployment is `83c0e821-052c-48cf-9983-d4c151e85307`, with the production `*/10 * * * *` Cron Trigger and additive stage-intent/scheduler migrations; evidence is in `evidence/worker-autonomous-cron-2026-12-10.json`. Historical signed records and refund evidence can be rechecked with `pnpm evidence:verify`. The V4 chain check is `pnpm live:verify`; public wallet balances can be refreshed with `pnpm balances:verify`. Vercel production was rebuilt from the validated `main` source and the public alias returned HTTP 200. The whole-product gate remains incomplete where PROGRESS.md identifies public UI exception, bilateral-cancellation, and autonomous financial-run evidence gaps.

## Repository map

- apps/web: Next.js application and browser tests
- apps/api: Cloudflare Worker API
- migrations: additive D1 schema migrations
- packages/workers: normalization, analytics, and assurance services
- packages/commerce: deterministic controller, decisions, journals, and reporting
- contracts, script, test: Solidity, deployment script, regression and adversarial tests
- deployments: current and historical deployment manifests
- evidence: live transaction, recovery, deliverable, journal, approval, and refund records
- scripts: deployment/evidence builders, chain and financial verifiers, migration reconciliation
- packages/sdk: typed, model-agnostic TypeScript integration client for wallets, quotes, funding, jobs, treasury, clearing, and external services
- deployments/abis: V4 kernel and vault ABIs with SHA-256 manifest

## Web application routes

The Next.js App Router keeps the public product story separate from wallet and financial operations:

- `/` — product landing page with capabilities, network flow, and measured evidence
- `/exchange` — service marketplace and quote preparation
- `/orders` and `/orders/[orderId]` — commercial orders, delivery, acceptance, recovery, and refunds
- `/enterprise` — enterprise identity, services, operator permissions, and policy
- `/treasury` — wallet and enterprise vault balances, deposits, withdrawals, and limits
- `/clearing` — participant consent and atomic multilateral settlement
- `/records` — canonical events, artifacts, transaction reconciliation, and signed financial records
- `/developer` — SDK, REST/OpenAPI, MCP documentation plus authenticated live integration checks
- `/exchange/[serviceId]` — versioned service deep link; `/settings` — account and network preferences

Workspace state is wallet-scoped in browser storage and restored only after an explicit wallet connection. Direct URLs, refreshes, and browser history preserve the route and recoverable order/session intent; financial authority still comes from the connected wallet, authenticated session, and contract policy.

## Local verification

Run pnpm install, pnpm typecheck, pnpm contracts:build, pnpm contracts:test, pnpm build, and pnpm --filter @mercery/web test:e2e. For live evidence, run pnpm live:verify and pnpm evidence:verify.

The verifier reads public chain state; it does not require private keys. The record-generation scripts use wallet keys from the protected shell environment and do not print them. See docs/VERIFICATION.md for evidence formats and scope.

## Security and scope

See SECURITY.md. The testnet tUSD8 is not claimed to be redeemable or to have real-world value. Mercery uses classical ECDSA and makes no post-quantum, regulatory, or production-funds claim.

The sequential liquidity comparison is reproducible with `node --test scripts/sequential-liquidity.test.mjs`. The continuation acceptance matrix in PROGRESS.md records the remaining public and operational requirements.

The developer guide and authenticated financial export are available from the application. See [developer documentation](docs/DEVELOPER.md) for the OpenAPI schema, example commands, and report coverage limits.

External software agents can use the public TypeScript SDK and OpenAPI contract without the frontend. Install `@mercery/protocol@0.2.0` from [npm](https://www.npmjs.com/package/@mercery/protocol/v/0.2.0) and `@mercery/sdk@0.2.0` from [npm](https://www.npmjs.com/package/@mercery/sdk/v/0.2.0). The runnable two-wallet example is `packages/sdk/examples/agents.ts`. The deployed Streamable HTTP MCP endpoint is `https://mercery-api.delealufejoel.workers.dev/mcp`; the local stdio adapter remains available at `scripts/mcp/server.mjs`. Every financial action remains wallet-signed and subject to on-chain policy. Anonymous metadata lookup and clean registry installation were verified on 2026-12-11.
