# MERCERY implementation progress

Updated 2026-12-09 23:12 UTC. This file reports observed evidence and remaining acceptance work. It does not mark the complete product or submission gate as passed.

## Evidence-backed status

| Area | Evidence observed | Remaining acceptance work |
| --- | --- | --- |
| Aevum configuration | Chain ID 44005; tUSD8 at 0x456569838f1d43009A91ebA4263147Afd7233483; six decimals; Shanghai target. | Keep deployment and public client configuration tied to the final source revision. |
| Active contracts | V3 CommerceKernel at 0x1cea44fb36058316f5c72f460c269d053ac16583; three registered V3 vaults; exact compiled runtime and official QDay source verification. | EnterpriseVaults have runtime matches, but not separate official explorer source-verification records. |
| Wallet funding and deployment cost | At block 5318764, deployer held 4.299912605354419672 tQDAY and 0.670000 tUSD8; customer held 0.010000 tUSD8. Kernel deployment consumed 5,348,652 gas at 8 wei/gas = 0.000000000042789216 tQDAY. Full balances are in evidence/aevum-wallet-balances-2026-12-09.json. | Balances are a dated testnet snapshot and should be refreshed before additional transactions. |
| Financial correctness | Regression tests cover accepted recipients, deadlines, zero/full milestones, repeated transitions, pending expiry/cancel/resolution, exposure/reserve releases, approved suppliers/services, operator limits/expiry/revocation, and immediate commitments. | Keep all future contract edits within the tight EIP-170 runtime margin and rerun the Aevum token fork. |
| Live customer work | A faucet-funded user funded a payer-specific 0.120000 tUSD8 quote, received an analytics deliverable, accepted a 0.020000 tUSD8 milestone at its immutable C-vault recipient, and released the remaining 0.100000 tUSD8 to A. | Execute and inspect that lifecycle from the public browser using a faucet-funded wallet; local browser tests currently mock wallet/provider behavior. |
| Commercial services | Normalization, analytics, and assurance services each produced saved artifacts. Three real supplier purchases were accepted and linked to canonical deliveries and artifacts. | Public browser completion and owner-initiated enterprise workflows need live browser evidence. |
| Clearing | Three accepted obligations totaled 0.085000 tUSD8. The prescribed A-vault residual-liquidity batch executed with 0.030000 tUSD8; B and C began with zero available cash. Three individual settlement simulations reverted with LimitExceeded at the pre-execution block. Restricted customer escrow stayed at 0.120000 tUSD8 through clearing. | The live clearing scenario is evidenced; continue treating each new batch as a separate exact-snapshot verification. |
| Payment recovery | Replaying the same authenticated purchase request returned the same order, job, digest, and artifact bytes; no additional funding transaction appeared and customer balance stayed unchanged. | Exercise interrupted payment recovery through a real wallet in the deployed browser. |
| Refund | The V1 historical fixture refund completed: 10,000 base units = 0.010000 tUSD8, with matching receipt, token transfer, customer balance delta, refunded order state, and zero legacy escrow. | No V1 contract is used by V3. Keep this refund evidence clearly labeled as historical. |
| Signed finance | Ten owner-signed, hash-chained records across businesses A/B/C bind to on-chain event identities; all three reports balance. An operator requested approval above its 200,000-unit purchase cap; the registered owner approved the request. No spend followed that approval. | The approval request is a durable API record and owner signature; it is not represented as an executed on-chain purchase or a substitute for contract policy. |
| API and D1 | Existing Worker and D1 are reused. API tests passed 16/16, including authenticated tenant isolation, request-digest idempotency, concurrent request protection, durable leases, recovery, protected artifacts, signed journals, and policy approvals. The public health, evidence and service routes respond successfully with production-origin CORS. | Verify the public purchase and recovery path through a real wallet in the production browser. |
| Responsive application | Next.js production build passed. Playwright workspace suite passed its mock-backed flows at 320, 390, 768, 1024, and 1440 px. | The browser suite does not yet prove a real user wallet completing a paid order on Aevum. |
| Contract testing | Foundry passed 32 tests: 22 CommerceKernel tests, 9 adversarial clearing tests, and 1 real Aevum token fork test. Two fuzz suites and the randomized clearing graph each ran 256 cases. | Run the final combined suite again after any later contract change. |
| Infrastructure | Existing Cloudflare Worker, D1 and Vercel project mercery are retained. The public production domain responds successfully. The Worker and frontend release configuration use V3 on chain 44005. | Finish public browser testing with a real user's wallet; the HTTP and bundle checks do not establish an end-to-end wallet transaction. |

## Public evidence files

- Wallet balance snapshot: evidence/aevum-wallet-balances-2026-12-09.json
- Active on-chain manifest: deployments/aevum-44005.json
- Full live verifier output: evidence/aevum-44005-live-verification-2026-12-09.json
- Clearing direct-settlement preflight: evidence/clearing-direct-preflight.json
- Commercial deliverables: evidence/live-service-deliverables.json
- Purchase recovery replay: evidence/live-purchase-recovery.json
- Signed enterprise records and reports: evidence/live-financial-records.json
- Owner approval request: evidence/live-owner-approval.json
- Historical V1 refund: evidence/live-legacy-refund.json

Run the active-chain verifier with pnpm live:verify. Verify signed records and the historical refund with pnpm evidence:verify. Refresh public wallet balances with pnpm balances:verify. The browser suite uses mocked wallet/provider interactions and is not live-wallet evidence.

## Release status

The smart-contract and public testnet financial evidence is materially complete for the recorded scenarios. The whole MERCERY product is not yet declared complete: a real wallet-driven public-browser lifecycle, including a paid purchase and interrupted-purchase recovery, remains unverified. No full-product acceptance gate is marked passed.
