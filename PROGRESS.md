# MERCERY implementation progress

Updated 2026-12-10 UTC. This is an evidence ledger, not a declaration that the whole-product acceptance gate has passed.

## Evidence-backed status

| Area | Current evidence | Remaining acceptance work |
| --- | --- | --- |
| Aevum configuration | Chain 44005, Shanghai target, tUSD8 at `0x456569838f1d43009A91ebA4263147Afd7233483`, six decimals. | Continue checking public application configuration against the active manifest. |
| Active contracts | Corrected V4 kernel `0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2`, block 5322020. Runtime 24,472 bytes, Keccak-256 `0x14934a37edb5cd8071d358bc2a1486cce0df5b7e738bf838df04e1361cd936fb`. QDay source verification passed (GUID `aba1d5dd4d2753e1f91172d8f0551e9ea987cba26b19eefd`) and retrieved source matches local source byte-for-byte. The V4 verifier now checks 47 successful deployment, setup, migration, commercial, and clearing transactions. | The complete public product gate is not passed. |
| V3 transition | Superseded V3 kernel and receipts remain archived. The owner-authorized migration moved 150,000 base units (0.150000 tUSD8) into the matching V4 vaults after confirming zero V3 escrow, kernel token balance, pending/open exposure, and immediate reservation. V3 vaults now hold zero. | No additional legacy exposure may be introduced; the historical migration evidence is retained. |
| Live treasury state | After V4 clearing, vaults hold A 0, B 20,000 (0.020000 tUSD8), C 10,000 (0.010000). V4 escrow and accepted-obligation exposure are zero. The complete post-clearing wallet snapshot is retained. | The live V4 clearing scenario used zero restricted escrow; a separate historical V3 scenario preserved 120,000 units of customer escrow. |
| Policies and permissions | Three owner-signed policy/operator configurations are receipt-checked and independently read back. Operators have per-purchase/exposure caps, cumulative limits, and expiry; each service permission and A→B→C→A supplier edge was enforced by the live purchases. | Extend live negative-path verification for revocation/expiry against the public release. |
| Historical customer activity | V3 contains a genuine 0.120000-tUSD8 customer order with a 0.020000 milestone paid to the immutable C vault, final 0.100000 to A, and three accepted supplier obligations. V3 history remains in its dated evidence files. | This is historical V3 evidence; it does not establish a new V4 customer purchase. |
| Autonomous services and API | V4 normalize-csv, assurance-check, and operating-report jobs each produced protected artifacts, canonical delivery events, and accepted deferred obligations. Worker recovery resumed the original delivery-pending job using the same idempotency key. API suite passed 16/16. | The real customer paid-order and interrupted customer-purchase recovery path through the public wallet UI remains unverified. |
| Financial records | Six new V4 owner-signed records bind the three on-chain accepted obligations to debtor/creditor journals. All three enterprise reports and hash-chain heads balance; `node scripts/verify-v4-financial-records.mjs` independently verified signatures, receipt events, and state. | Add a public-facing independent record export and test permission-scoped access through the app. |
| Recovery and refunds | Supplier job delivery recovery reused its original job and produced one canonical delivery. The V3 recovery fixture is 10,000 base units = 0.010000 tUSD8. Historical V1 refund evidence reconciles receipt, transfer, balance effect, state, and zero legacy escrow. | Complete public customer purchase recovery and test refund/mutual-resolution recovery against V4. |
| Contract security tests | Foundry passed 40 tests: 22 kernel, 9 adversarial clearing, 8 release-gate regressions, and 1 live Aevum token fork. Fuzz and randomized obligation graph cases ran 256 rounds. | Run the full suite again against the final source commit. |
| API and application tests | Worker suite passed 16/16. Playwright passed six mocked workspace flows at 320, 390, 768, 1024, and 1440 px, including persistence of the signed quote's full-precision terms, buyer salt, order ID, and exact job input across reload. Typecheck and standalone Next.js build passed. | Mocked browser tests do not prove real wallet approval, purchase funding, settlement, or recovery. |
| Public customer order and recovery | The existing customer wallet's 10,000 units (0.010000 tUSD8) was topped up by the exact 15,000-unit shortfall from the authorized deployer (transaction `0xc5be522d9b25a38939cb3100463d7fb258a3f402a33f5c39185f8f216184d9fc`). A real 25,000-unit (0.025000 tUSD8) order was then funded and delivered: order `0x6e97db2ae7e28ff4741c74cd32ed262ec1910e7ba3c81735687b8322603168da`, funding `0x7ecbf1c257a2d340bafecc5480a9b80bace2fad0d8d7c20425b219fbdc0c06ea`, delivery `0x1ad00ad8be071c677700e159afac99de757dcd6743df101f3991aba12810cee9`. The Worker's first completed response was not received by the browser because the test harness threw on a Playwright header API mismatch; chain state now shows buyer 0, kernel/escrow 25,000, and Delivered. | Resume the same order from public UI/D1 idempotency after bounded funding-event lookup, retrieve its artifact, accept it, and verify no second funding, job, or delivery. The bounded scan fix is validated locally but pending production deployment. |
| Infrastructure | Existing Cloudflare Worker `mercery-api` and D1 `mercery` were retained. Worker points to V4 and keeps existing secret bindings. Vercel production is public at `https://mercery.vercel.app` on source commit `6ce63b1e2f1b654724f07a6df23fbadee2396647`; production/preview/development kernel and deployment-block settings point to V4. | Push the bounded recovery scan fix to `main`, deploy that exact commit, and complete public order recovery and acceptance against the V4 Worker. |

## Current evidence files

- Active deployment manifest and all exact receipt records: `deployments/aevum-44005.json`
- V3 superseded deployment and final treasury state: `deployments/aevum-44005-v3-superseded.json`
- V4 live verifier output: `evidence/aevum-44005-live-verification-v4-2026-12-10.json`
- V4 real supplier workflows and liquidity-constrained clearing: `evidence/v4-commercial-clearing.json`
- V4 retrieved service artifacts: `evidence/v4-commercial-artifacts/`
- V4 signed enterprise records and independent verification: `evidence/v4-financial-records.json`, `scripts/verify-v4-financial-records.mjs`
- Post-clearing wallet snapshot: `evidence/aevum-wallet-balances-post-clearing-2026-12-10.json`
- Exact public-checkout customer top-up and canonical balance reconciliation: `evidence/customer-checkout-funding-2026-12-10.json`
- V3-to-V4 cash migration and canonical receipts: `evidence/v3-v4-treasury-migration.json`
- Pre-V4 wallet snapshot: `evidence/aevum-wallet-balances-pre-v4-2026-12-09.json`
- V3 clearing, services, recovery, signed-record and historical refund evidence: `evidence/` files referenced in `EVIDENCE.md`
- Reproducible V4 compiler input: `docs/compiler-input-aevum-44005.json`
- V4 kernel and vault ABIs with hashes: `deployments/abis/manifest.json`

## Release gates

- **Corrected contract deployment and live receipt/liability/policy verification:** passed at the observed block in the V4 verifier output.
- **Official V4 source verification:** passed; QDay source and compiler metadata are recorded in `evidence/aevum-v4-source-verification.json`.
- **V4 treasury migration:** passed conservation checks; all V3 vault cash is zero and all three amounts are present in V4.
- **V4 enterprise supplier work, signed V4 records, and liquidity-constrained atomic clearing:** passed; all three obligations came from accepted service jobs. V4 restricted escrow was zero before/after this batch; nonzero escrow isolation is separately evidenced on V3.
- **Real public browser purchase and interrupted-purchase recovery:** incomplete. A real 0.025000-tUSD8 order has been funded and delivered once. Its response was interrupted in the test harness; recovery is blocked by the provider's 1,000-block event-query cap. The source now scans bounded ranges, and must be deployed before the same-order recovery, artifact retrieval, and acceptance are verified.
- **Final source-to-production alignment:** in progress. Production is publicly accessible at `https://mercery.vercel.app` on commit `6ce63b1e2f1b654724f07a6df23fbadee2396647`; the bounded recovery lookup fix must be pushed and its exact Vercel deployment verified.

No whole-product acceptance gate is declared passed.
