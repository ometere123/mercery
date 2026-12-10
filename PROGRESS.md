# MERCERY implementation progress

Updated 2026-12-10 UTC. This is an evidence ledger, not a declaration that the whole-product acceptance gate has passed.

## Evidence-backed status

| Area | Current evidence | Remaining acceptance work |
| --- | --- | --- |
| Aevum configuration | Chain 44005, Shanghai target, tUSD8 at `0x456569838f1d43009A91ebA4263147Afd7233483`, six decimals. Frontend fallback and `.env.example` now point at the active V4 kernel and deployment block. | Verify the final production deployment against the active manifest after pushing. |
| Active contracts | Corrected V4 kernel `0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2`, block 5322020. Runtime 24,472 bytes, Keccak-256 `0x14934a37edb5cd8071d358bc2a1486cce0df5b7e738bf838df04e1361cd936fb`. QDay source verification passed (GUID `aba1d5dd4d2753e1f91172d8f0551e9ea987cba26b19eefd`) and retrieved source matches local source byte-for-byte. The regenerated manifest records 51 successful deployment, setup, migration, commercial, clearing, and public-customer transactions. | The complete public product gate is not passed. |
| V3 transition | Superseded V3 kernel and receipts remain archived. The owner-authorized migration moved 150,000 base units (0.150000 tUSD8) into the matching V4 vaults after confirming zero V3 escrow, kernel token balance, pending/open exposure, and immediate reservation. V3 vaults now hold zero. | No additional legacy exposure may be introduced; the historical migration evidence is retained. |
| Live treasury state | The V4 clearing snapshot was A 0, B 20,000 (0.020000 tUSD8), C 10,000 (0.010000). After the public customer order, current vaults are A 0, B 20,000, C 35,000 (0.035000); escrow and accepted-obligation exposure are zero. The manifest is refreshed from live balances. | The live V4 clearing scenario used zero restricted escrow; a separate historical V3 scenario preserved 120,000 units of customer escrow. |
| Policies and permissions | Three owner-signed policy/operator configurations are receipt-checked and independently read back. Operators have per-purchase/exposure caps, cumulative limits, and expiry; each service permission and A→B→C→A supplier edge was enforced by the live purchases. | Extend live negative-path verification for revocation/expiry against the public release. |
| Historical customer activity | V3 contains a genuine 0.120000-tUSD8 customer order with a 0.020000 milestone paid to the immutable C vault, final 0.100000 to A, and three accepted supplier obligations. V3 history remains in its dated evidence files. | This is historical V3 evidence; it does not establish a new V4 customer purchase. |
| Autonomous services and API | V4 normalize-csv, assurance-check, and operating-report jobs each produced protected artifacts, canonical delivery events, and accepted deferred obligations. The public assurance purchase recovered the same durable Worker job and artifact after an interrupted response, using the original idempotency key. Worker recovery and service event lookups now page at most 1,000 blocks; the mock provider rejects oversized requests and the regression passes. Worker suite passed 16/16. | Expand authenticated tenant and ordinary-user workflows across every workspace and verify policy escalation paths end to end. |
| Financial records | Six new V4 owner-signed records bind the three on-chain accepted obligations to debtor/creditor journals. All three enterprise reports and hash-chain heads balance; `node scripts/verify-v4-financial-records.mjs` independently verified signatures, receipt events, and state. | Add a public-facing independent record export and test permission-scoped access through the app. |
| Recovery and refunds | Public V4 order `0x6e97db2ae7e28ff4741c74cd32ed262ec1910e7ba3c81735687b8322603168da` was recovered after a simulated lost response, without a new quote, charge, job, or delivery; the original artifact was retrieved and accepted. The V3 recovery fixture is 10,000 base units = 0.010000 tUSD8. Historical V1 refund evidence reconciles receipt, transfer, balance effect, state, and zero legacy escrow. | Exercise V4 refund, pending-purchase cancellation/expiry, mutual resolution, and restricted-escrow isolation through public workflows. |
| Contract security tests | Foundry passed 40 tests: 22 kernel, 9 adversarial clearing, 8 release-gate regressions, and 1 live Aevum token fork. Fuzz and randomized obligation graph cases ran 256 rounds. | Run the full suite again against the final source commit. |
| API and application tests | Worker suite passed 16/16. Playwright passed six mocked workspace flows at 320, 390, 768, 1024, and 1440 px, including persistence of signed quote terms, buyer salt, order ID, and exact job input across reload. Typecheck and standalone Next.js build passed. The live public-wallet test separately proved approval, payment, delivery, reload recovery, artifact retrieval, and acceptance. | Mocked workspace tests do not establish that every public workspace and financial exception path is complete. |
| Public customer order and recovery | The customer's initial 10,000 units (0.010000 tUSD8) were increased by the exact 15,000-unit shortfall from the authorized deployer (`0xc5be522d9b25a38939cb3100463d7fb258a3f402a33f5c39185f8f216184d9fc`). The customer approved exactly 25,000 units (`0x39929e71c11075edd9a4331a856df0d8cbf8b1ef2f06288a3638f2362d332efa`), funded once (`0x7ecbf1c257a2d340bafecc5480a9b80bace2fad0d8d7c20425b219fbdc0c06ea`), received a durable assurance artifact and on-chain delivery (`0x1ad00ad8be071c677700e159afac99de757dcd6743df101f3991aba12810cee9`), recovered the same job/artifact after an injected 503 and browser reload, then accepted once (`0x34ffeff75c27bbf0ef639287f76ffa53431198adf0195d2ab2d998c0d1e5af28`). The independent verifier confirms exact token effects: customer 25,000→0, escrow 0→25,000→0, provider C 10,000→35,000, current kernel balance/escrow 0. Exact receipt, block snapshots, and gas costs are in `evidence/v4-public-customer-checkout-2026-12-10.json`; rerun with `node scripts/verify-public-customer-checkout.mjs`. | This proves one V4 customer lifecycle. Refund/mutual-resolution recovery and broader public workflows remain open. |
| Infrastructure | Existing Cloudflare Worker `mercery-api` and D1 `mercery` were retained and point to V4. The Worker’s bounded RPC scan fix is deployed and its bundle digest, bindings, health and evidence responses are recorded in `evidence/worker-recovery-deployment-2026-12-10.json`. Vercel production was rebuilt from the pushed `main` source, reached READY, and assigned `mercery.vercel.app`; the public site returned HTTP 200. | The full public acceptance matrix remains open as listed below. |

## Current evidence files

- Active deployment manifest and all exact receipt records: `deployments/aevum-44005.json`
- V3 superseded deployment and final treasury state: `deployments/aevum-44005-v3-superseded.json`
- V4 live verifier output: `evidence/aevum-44005-live-verification-v4-2026-12-10.json`
- V4 real supplier workflows and liquidity-constrained clearing: `evidence/v4-commercial-clearing.json`
- V4 retrieved service artifacts: `evidence/v4-commercial-artifacts/`
- V4 signed enterprise records and independent verification: `evidence/v4-financial-records.json`, `scripts/verify-v4-financial-records.mjs`
- Post-clearing wallet snapshot: `evidence/aevum-wallet-balances-post-clearing-2026-12-10.json`
- Exact public-checkout customer top-up and canonical balance reconciliation: `evidence/customer-checkout-funding-2026-12-10.json`
- Public V4 customer checkout, recovery, receipts, balances, and separate receipt verifier: `evidence/v4-public-customer-checkout-2026-12-10.json`, `evidence/v4-public-customer-checkout-verification-2026-12-10.json`
- Cloudflare Worker bounded-recovery deployment, preserved D1/secrets, module digest, and health evidence: `evidence/worker-recovery-deployment-2026-12-10.json`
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
- **Real public browser purchase and interrupted-purchase recovery:** passed for one actual V4 order. Evidence verifies one exact approval/funding/delivery/acceptance sequence, same request key/body/job/artifact after reload, no duplicate funding/delivery, canonical events, receipt gas, and block-specific balance conservation.
- **Worker ambiguous-delivery lookup after long chain history:** passed in the local provider-cap regression and deployed to the existing Worker. Public health/evidence endpoints and D1/secret bindings were checked after deployment; the same completed customer request replayed successfully afterward.
- **Final source-to-production alignment:** passed. Vercel's production deployment was checked against the pushed `main` source SHA, reached READY, and lists `mercery.vercel.app` as an alias; the public site returned HTTP 200.
- **Full public acceptance matrix:** incomplete. V4 refund and mutual resolution, pending-purchase exception paths, policy negative paths through the public UI, complete ordinary-user access across all workspaces, and extended browser/integration scenarios remain to be exercised.

No whole-product acceptance gate is declared passed.

## V4 continuation acceptance status

Supplier submission now stores the purchase ID, deadlines and original payload before contacting the wallet. A visible receipt or on-chain commitment is reconciled under that ID. Browser storage scopes this intent to the configured network, kernel and commercial terms. Recovery across devices or after browser storage is cleared still needs a server-side intent registry.

The verifier separates 85,000 units of simultaneous direct prefunding, 45,000 units of minimum sequential funding and 30,000 units of atomic settlement cash. At observed balances, sequential direct settlement would need 15,000 additional units.

| Open acceptance requirement | Missing implementation or evidence |
| --- | --- |
| Public V4 financial exceptions | Full and partial refunds, immediate procurement, direct settlement, cancellation, expiry, mutual supplier resolution and operator revocation require deployed wallet transaction evidence. |
| Customer mutual cancellation | The active kernel exposes expiry refunds and supplier mutual resolution. Customer mutual cancellation needs enforceable bilateral authorization and a contract migration design within the EVM runtime size constraint. |
| Integrated commercial workflow | Standalone deliveries and a settled supplier cycle exist. A durable owner-authorized dependency workflow tying the same funded report to supplier selection, observed costs, escalation and scheduled monitoring is missing. The existing V4 batch had zero restricted escrow. |
| Financial accounting | Event-derived coverage of cash and liability movements, missing event tracking and exception reconciliation is incomplete. |
| Public network and integration | Service version registration, reusable integration schemas and examples, financial exports, actual multi-wallet and mobile wallet evidence remain outstanding. |
| Operational controls | Incremental D1 reconciliation with reorg checkpoints, server-side sign-out, input retention controls and revoked-operator artifact access tests remain outstanding. |

## Continuation evidence and implementation

- Two live V4 refund fixtures returned 10,000 and 8,000 base units to the payer. The partial fixture released a 2,000-unit milestone to the quoted vault. Direct contract execution and the read-only verifier are recorded in EVIDENCE.md.
- The D1 supplier intent registry gives concurrently submitted terms one identity across sessions before the wallet is opened. The registry verifies the owner's or operator's current authority. The original payload remains local, and recovery requires the exact input to locate its intent.
- Session revocation, completed job input purge, and current supplier participant checks have local endpoint coverage. The indexed kernel event viewer uses bounded checkpoints with rollback of invalidated pages.
- A separate cancellation candidate passed the contract regressions and fits within the runtime size limit. Its migration needs explicit kernel routing so old V4 orders and liabilities remain accessible under their originating addresses. See docs/CUSTOMER-CANCELLATION-MIGRATION.md.
- The developer guide, schema, example, and authorized financial export are implemented. The remaining matrix still includes service version registration, live public exception execution, and physical mobile wallet verification.
