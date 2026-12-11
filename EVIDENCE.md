# Mercery evidence ledger

Last checked 2026-12-10 UTC. Amounts in this document are tUSD8 base units unless a six-decimal token amount is stated. A receipt demonstrates the activity in that transaction; only verifier-backed evidence supports contract, event, token-transfer, balance, liability, or clearing claims.

## Active V4 Aevum deployment

- Network: QDay Aevum testnet, chain ID 44005, RPC https://rpc-test.qday.info, explorer https://explorer-test.qday.info, faucet https://faucet.qday.info, gas token tQDAY. Canonical tUSD8 is 0x456569838f1d43009A91ebA4263147Afd7233483 with six decimals; EVM target Shanghai.
- Active CommerceKernel: 0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2. Deployment transaction 0xbb6a8964be33ce8b70fbdc8276d30218f0b18a3bca4ecd06335f2c3112c3221a at block 5322020. Constructor token: 0x456569838f1d43009A91ebA4263147Afd7233483.
- Runtime: 24,472 bytes; Keccak-256 0x14934a37edb5cd8071d358bc2a1486cce0df5b7e738bf838df04e1361cd936fb. Source SHA-256 7ef149f369acbe4d588c71e8e2cdfb2c05730c230bd37bcc3253bb49a1676c14.
- Compiler: solc 0.8.24+commit.e11b9ed9, optimizer 200, viaIR, Shanghai, IPFS metadata. Standard JSON input `docs/compiler-input-aevum-44005.json`, SHA-256 14b9a3a64bd3f09c6f63110c5815f115bd7fd908ca62ac6228e41cc892a6b94b.
- QDay source verification returned Pass - Verified, GUID `aba1d5dd4d2753e1f91172d8f0551e9ea987cba26b19eefd`. The explorer source was retrieved and compared byte-for-byte with the local Solidity file. Recheck with `node scripts/check-explorer-source.mjs`; result is in `evidence/aevum-v4-source-verification.json`.
- V4 vaults: A 0x82167c889538194A908605bCC485486B4Ea458C6; B 0x622d9d5b2De7eC3eE7f4CF487Bb396bF766A7eEE; C 0x4646Fa7DFC1362cC2c9C9cB6a7AA53cAaE0f2FDA.
- The V4 manifest records 51 successful deployment, registration, owner-policy, permission, migration, commercial, clearing, and public-customer transactions. The live verifier checks exact calldata, canonical success, decoded events, token transfers, block-specific balance effects, runtime, constructor, liabilities, operator expiry/limits, service/supplier permissions, and clearing state. Its earlier snapshot is `evidence/aevum-44005-live-verification-v4-2026-12-10.json`; the manifest is refreshed separately from current Aevum state. After customer acceptance, current V4 escrow, kernel token liability, and purchase exposure are zero. Current vault balances are A 0, B 20,000 (0.020000 tUSD8), C 35,000 (0.035000 tUSD8); the 10,000-unit C balance in the clearing snapshot predates the customer purchase.
- Owner-authorized migration moved exactly 150,000 base units (0.150000 tUSD8) from V3 vaults into corresponding V4 vaults. V3 free-cash withdrawal preconditions were zero escrow, zero kernel token balance, zero pending/open business exposure, and zero reserved immediate payments. The nine canonical withdrawal, exact-approval, and deposit receipts plus before/after conservation are in `evidence/v3-v4-treasury-migration.json`. The V3 vaults now hold zero; the customer balance was not part of this migration.
- Exact V4 ABIs and SHA-256 digests are in `deployments/abis/`.

## Cloudflare Worker recovery deployment

The existing `mercery-api` Worker was updated in place to page order and supplier delivery-event recovery into inclusive ranges of at most 1,000 blocks. The regression provider rejects oversized `eth_getLogs` ranges; the 16-test Worker suite passes with the long-history recovery case spanning two bounded pages. Cloudflare reports deployment `3bcee6c9-9adc-461b-9f6b-59dd625b1320`, version `c99456be-ff7a-4e90-bb4e-dd752dd19ec2`, at 100% traffic. The downloaded active `index.js` is 527,765 bytes and SHA-256 `75d536e1f800eabb2251b071fa2b0dbe5bb036a9b5995c4e7a4d06be5b03d837a`, matching the local Wrangler dry-run bundle byte-for-byte.

The existing D1 binding `DB` still points to database `5375e789-0ce8-49b3-8c04-1adbe15bef06`; all ten plain configuration bindings and five secret binding names were read back unchanged. No secret values are in this evidence. The public health endpoint reports chain 44005 and V4 kernel `0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2`; `/v1/evidence` reports the configured tUSD8 and three services. After deployment, the existing completed customer request was replayed through the public app after an injected 503 and reload. It returned the same job and artifact; no new chain transaction occurred. Details: `evidence/worker-recovery-deployment-2026-12-10.json`.

## Public-checkout customer funding

At block 5318764, the customer's historical snapshot showed 10,000 units = 0.010000 tUSD8. To prepare the real public assurance-check flow (price 25,000 units = 0.025000 tUSD8), the existing provisioned deployer wallet transferred exactly 15,000 units = 0.015000 tUSD8. Transaction `0xc5be522d9b25a38939cb3100463d7fb258a3f402a33f5c39185f8f216184d9fc` succeeded canonically at block 5326088 and emitted the matching tUSD8 Transfer event. The deployer balance decreased 670,000→655,000 units and the customer increased 10,000→25,000 units. Receipt, gas, event and balance evidence is in `evidence/customer-checkout-funding-2026-12-10.json`. This is deployer funding, not a new faucet claim or customer purchase.

The public Next.js checkout uses lossless BigInt persistence for the signed quote terms, buyer salt, order ID, and job input. The live customer order used the unique quote `0x616df52087345df4edbf00695b84e6e354e783509827a2afaffe66d755d9aef5` and order `0x6e97db2ae7e28ff4741c74cd32ed262ec1910e7ba3c81735687b8322603168da`, priced at 25,000 units (0.025000 tUSD8). The customer approved exactly 25,000 units in `0x39929e71c11075edd9a4331a856df0d8cbf8b1ef2f06288a3638f2362d332efa`, funded once in `0x7ecbf1c257a2d340bafecc5480a9b80bace2fad0d8d7c20425b219fbdc0c06ea` (block 5327079), received artifact digest `0x9970d5dc289cdee6368ef198358a746a77f67b1049d01d04b051b8d5e3acf4be` in delivery transaction `0x1ad00ad8be071c677700e159afac99de757dcd6743df101f3991aba12810cee9` (block 5327092), then accepted once in `0x34ffeff75c27bbf0ef639287f76ffa53431198adf0195d2ab2d998c0d1e5af28` (block 5327825).

The first paid Worker call committed its durable job and on-chain delivery, but the response was lost client-side. Recovery then exposed Aevum's 1,000-block event-query limit. The app was fixed to scan bounded ranges and that fix was deployed before the recovery run. The live public test then injected a 503 after the Worker returned HTTP 200, reloaded the browser, authenticated again, and replayed the exact same request body and idempotency key. The Worker returned the original job `9e68dcdc-40d6-4520-9a65-cf19977a8acb`, artifact bytes/digest, and delivery transaction. The app restored the original order from its canonical funding event; the customer retrieved the artifact and accepted the original order. The chain contains exactly one funding, one delivery, and one completion event for that order. No second quote, funding charge, job, or delivery occurred.

The independent verifier `node scripts/verify-public-customer-checkout.mjs` re-reads chain ID/token decimals, the active kernel runtime, receipt canonicality and status, exact approval/funding/delivery/acceptance calldata, quote/order state, expected kernel and token events, event uniqueness, exact token transfers, receipt gas, and historical before/after balances. The funding moved buyer/kernel/escrow 25,000/0/0 → 0/25,000/25,000; acceptance moved kernel/escrow 25,000/25,000 → 0/0 and provider C 10,000→35,000. Current buyer and kernel token balance and escrow are all zero. Receipts used 693,965 gas total and cost 85,036,120,000 wei (0.00000008503612 tQDAY) at the recorded effective prices. The machine-readable evidence and verifier output are `evidence/v4-public-customer-checkout-2026-12-10.json` and `evidence/v4-public-customer-checkout-verification-2026-12-10.json`. This proves one public V4 lifecycle; it does not close V4 refund, mutual-resolution, cancellation, expiry, or the full product acceptance matrix.

## V4 autonomous supplier work and atomic clearing

Three unique V4 purchases created the directed obligation cycle. Each supplier accepted an approved service purchase, ran the deployed Worker service, saved retrievable artifacts, delivered a digest on chain, and received debtor acceptance. The Worker returned a delivery-pending response once; recovery under the same idempotency key returned the original job and delivery without another purchase or delivery.

| Debtor → supplier | Service | Amount | Purchase | Job | Delivery transaction | Debtor acceptance |
| --- | --- | ---: | --- | --- | --- | --- |
| A → B | normalize-csv | 45,000 = 0.045000 tUSD8 | 0x2c85f944d247d3ec7f247dede0405eedac893e179ae40773eab32ef8f910e9a3 | 9acec99e-eb56-4f16-9e9c-618ce04d8787 | 0x4a18f82531e494edc82fd439f21cf7a11052263817905b86035f262002dea6ba | 0xed87ff71a85bf264b98c266667d338b5ce53638af93ce64978ceff8bf43a72b2 |
| B → C | assurance-check | 25,000 = 0.025000 tUSD8 | 0x151f3c3dd19d99b5bb8bde342df728baad9162fb2a8166ed391a6c07a44711a0 | abe50caf-a5ec-413a-b33a-5a33113c054b | 0x0bd63e1260aba5d52f9ec4c5e4fe30cd510deef2c072536f70dae5acb0764712 | 0x7abd9d5ff0f11e787dbfac0768eaa0589f51749e912d691ef986c910c3790ace |
| C → A | operating-report | 15,000 = 0.015000 tUSD8 | 0xe023f721c3469fc6f53daf3ba9406b19f00d9741ba8a95193debd1087e9230a3 | 7b548bdb-66ac-48d8-a5d4-c34a72c5b124 | 0x12f0ffd3dc76637b35ccdff8877a96a3e5d26a5377896638b77c7c0990f80222 | 0x9075ae60464f61ac5456f6c9a57b655bb9bc31ffb6789098eff7cfe9ab31c84c |

The generated inputs, outputs, and stored artifact contents are under `evidence/v4-commercial-artifacts/`. Their output digests match the canonical delivery events. Full workflow evidence is `evidence/v4-commercial-clearing.json`.

At the pre-batch state, only A's enterprise vault held liquidity: exactly 30,000 units. B and C had zero available tUSD8. Gross obligations totaled 85,000 units, so every individual full-settlement simulation failed with only 30,000 units present. All three owners then approved the same batch, which settled atomically:

- Gross obligations: 85,000 units (0.085000 tUSD8); exact residual deposit: 30,000 units (0.030000 tUSD8), from A's zero-balance vault, under an exact 30,000-unit allowance.
- Atomic tUSD8 transfer volume: 30,000 units (20,000 A→B and 10,000 A→C). Reduction: 55,000 units (64.71%). Simultaneous direct prefunding requires 85,000 units. Sequential direct settlement needs 45,000 units with receipts reused, including 15,000 additional units at the observed opening balances. Atomic settlement required 30,000.
- Vault cash changed A 30,000→0, B 0→20,000, C 0→10,000. Total vault cash remained 30,000 units.
- V4 restricted escrow was 0 before and after this batch. The historical V3 batch separately demonstrated an unchanged 120,000-unit customer escrow, as described below.
- Clearing approvals: 283,974 gas. Batch execution: 192,692 gas. Approval plus execution: 476,666 gas.
- All 21 transactions in the V4 workflow and batch used 2,204,449 gas and 0.0032054595 tQDAY in actual fees.

The live verifier independently checks receipts, participant approvals, token transfers, liability release, the 55,000-unit direct-settlement shortfall, and pre/post balances.

## Historical V3 deployment and evidence

- Chain ID: 44005. RPC: https://rpc-test.qday.info. Explorer: https://explorer-test.qday.info. Faucet: https://faucet.qday.info.
- Canonical token: tUSD8 at 0x456569838f1d43009A91ebA4263147Afd7233483; token decimals: 6. Gas token: tQDAY. Solidity target: Shanghai.
- Superseded V3 CommerceKernel: 0x1cea44fb36058316f5c72f460c269d053ac16583. Creation transaction: 0xbe5eb32ce226fe7a4f62631b9a1040f546034dbf1f350ffa6eb3c9776f87cabc, block 5312495.
- V3 kernel runtime: 24,485 bytes; Keccak-256 0x55dc1d1d4a0f84eade4632165a07afa27bd0f8c9e89e642e9bf68a08d7230544. V3 source SHA-256: 632f58010d263be607575ae5bc9f0e77b1e4510105fd14335851932842b6ea44.
- Compiler: solc 0.8.24+commit.e11b9ed9, optimizer 200, viaIR, Shanghai, IPFS metadata. Reproducible Standard JSON input: docs/compiler-input-aevum-44005.json; SHA-256 f22e110363cc47e33be83167891647def59bf49e270d70a72bbaef349c54b774.
- QDay explorer source verification for the superseded V3 kernel returned Pass - Verified, GUID `1cea44fb36058316f5c72f460c269d053ac165836b19c6e2`. Explorer-returned V3 kernel source matches the historical source. This V3 claim covers the kernel; registered vaults are runtime-matched but are not individually claimed as source-verified.
- Creation used 5,348,652 gas at 8 wei per gas: 42,789,216 wei = 0.000000000042789216 tQDAY. The deployer retained 4.299912605354419672 tQDAY after all recorded activity.

V3 vaults at the pre-migration snapshot:

| Business | Vault | Final observed token balance |
| --- | --- | ---: |
| A | 0xFB0B4648Ad9Dcce7328d1FA4A11e1A7b03a96C23 | 100,000 = 0.100000 tUSD8 |
| B | 0x13Ac43D466473D0874feabef1Aeb32CDf05e0E38 | 20,000 = 0.020000 tUSD8 |
| C | 0x33c0ad19980B5cAf9133fC86e55B4a5a1c5fF279 | 30,000 = 0.030000 tUSD8 |

The active live verifier output at evidence/aevum-44005-live-verification-2026-12-09.json independently checked 43 transactions, exact calldata and senders, successful canonical receipts, expected decoded events, token transfers, block balance effects, current order and purchase liabilities, runtime bytecode, and final escrow/vault state. At observed block 5317815, V3 kernel escrow and token balance were both zero; the one V3 customer order was fully settled, and all three vault balances matched the manifest.

Wallet balances were independently read at block 5318764 and are recorded in evidence/aevum-wallet-balances-2026-12-09.json. At that snapshot the deployer held 4.299912605354419672 tQDAY and 0.670000 tUSD8; the customer held 0.099030071788296952 tQDAY and 0.010000 tUSD8; the three V3 vaults held 0.100000, 0.020000, and 0.030000 tUSD8. The business owners had approximately 0.1 tQDAY each and zero tUSD8. The existing relayer wallet remained unused and held zero balances.

## Historical V3 customer commerce and recovery

A faucet-funded customer at 0x9ee56B65c32BFefC6276E4a4a54dE9D2b08A6Db0 accepted a unique payer-specific quote and funded order 0x356999515820d3ccbbe1ae95d776d2e654e22e694292c3d4a2ab6dc2c8fa2c93 for 120,000 units = 0.120000 tUSD8. Funding transaction: 0x61edcfd6e5a5ca4a746b16a0a5c5500631ad46c5df31e1bc7584f5bee079a18c. The quote bound a 20,000-unit milestone to the C vault.

The analytics job 11bee39a-dc07-40f4-804c-d554deb99e97 delivered output digest 1647dcbcdf6a7fcd2b838cc5ce3afb8e2c4467b37514f84cd57e35206e5b3c46 in delivery transaction 0x52670831ea4f508993b4672b88b5d0859d518380180ee190b88af6547ee3b0b1. The accepted milestone transaction 0xca27495bbfb91fcb168eacebbec45621edb6e11ff87faf3294c9b34363fc2bc3 transferred exactly 20,000 units to the immutable C-vault recipient. Final acceptance transaction 0xbd038093add41230c84224484731af846acaf74780d1b501656bc8807d1f64c5 transferred exactly 100,000 units to the primary A vault. The final order state was Completed with 120,000 released, zero refunded, and zero outstanding.

After a simulated client reload, the same authenticated idempotency request returned the original order, job, output digest and artifact. The funding event count remained one, no additional funding transaction appeared, and the customer balance remained 10,000 units before and after replay. The artifact bytes matched digest 434491852e0c2aa77538e77227d3e32647b0debe72b54c471a3a58e5fb5792f1. Details are in evidence/live-purchase-recovery.json.

## Historical V3 supplier services and atomic clearing

Three enterprises bought, performed, delivered, and accepted actual work from one another:

| Debtor → supplier | Service | Amount | Purchase | Accepted |
| --- | --- | ---: | --- | --- |
| A → B | normalize-csv | 45,000 = 0.045000 | 0x766a1c3134e4d457162e68ef0d7f1acdee7b0b68e0f38cf5221cb41e2a921b1b | 0x0339c241d7bfc2aac99a79949db718d598eee1ac9c4ab7a57b435f123d976a60 |
| B → C | assurance-check | 25,000 = 0.025000 | 0x90e6d118a73a37292ad5543d020e8ffaf16dca17229f9bee7bf37a8e0e1fc737 | 0x562d1ef297eeb79002db59f47e45d1126c67549a17aa16f2a50400d14969f38c |
| C → A | operating-report | 15,000 = 0.015000 | 0x62f33c5766a57c85eb129973ebbe8da4830b03233a2d2b9672d3d4fc03dc595b | 0x240703c592bc488b8f2f5e083ec45f83c53eb1ce448b75913f46c99dcd8c49de |

Each accepted supplier obligation followed an actual durable job, saved artifact and canonical on-chain delivery. The artifacts and output digests are published in evidence/live-service-deliverables.json. The output digest commits to service output; the separate artifact digest commits to the stored artifact bytes.

The public-chain liquidity-constrained batch used those exact accepted obligations. Immediately before execution at block 5316158:

- Gross obligations: 85,000 units = 0.085000 tUSD8.
- A was the only net debtor and had exactly the 30,000-unit residual; B and C had zero available tUSD8.
- Individual direct full-settlement eth_call simulations from each debtor owner all reverted with LimitExceeded (0x3261c792).
- The residual deposit moved A's vault from zero to exactly 30,000 units. The token allowance was exactly 30,000 units.
- Customer restricted escrow was 120,000 units. Its order state and the kernel escrow balance were unchanged during the batch.

Batch 0x443650f249c4eeff4454f174e8b683ef22b41161b9e61a350625f4ddf0aa9c57 executed in 0xf44c8524d963959a3886c77fdd087f8e1a720ae4a9fd6ba7a79dc6bf3e1cf942. Actual vault balances changed A 30,000 → 0, B 0 → 20,000, C 0 → 10,000. Enterprise tUSD8 cash was conserved.

| Clearing measure | Observed |
| --- | ---: |
| Gross obligations | 85,000 units |
| Batch transfer volume | 30,000 units |
| Transfer-volume reduction | 55,000 units, 64.71% |
| Simultaneous direct prefunding | 85,000 units |
| Atomic batch residual liquidity | 30,000 units |
| Participant owner approvals | 3 transactions; 283,974 gas |
| Batch execution | 192,626 gas |
| Approval plus execution | 476,600 gas |
| Exact allowance approval setup | 55,568 gas |
| Exact residual deposit setup | 63,420 gas |

The individual preflight results are retained in evidence/clearing-direct-preflight.json. The full event, transaction, balance, escrow, and liability reconciliation is in the live verifier output.

## Signed decision records, accounting, and approvals

The Worker and D1 now contain sixteen owner-signed, hash-chained decisions: seven for A, four for B and five for C. Six V4 records bind the three accepted obligations to debtor and creditor accounting entries. `evidence/v4-financial-records.json` contains the signed payloads, D1 rows, reports, and canonical event bindings; `node scripts/verify-v4-financial-records.mjs` independently rechecks signatures, hashes, chain events, journal balances, and enterprise heads. The earlier ten V3 records remain in `evidence/live-financial-records.json`.

The latest reports balance at A 360,000 debit/credit units over seven records, B 140,000/140,000 over four, and C 100,000/100,000 over five. These journals recognize accepted payables and receivables; the batch's actual cash transfers are separately checked against token receipts.

Operator A requested owner approval for a 250,000-unit proposed obligation against its configured 200,000-unit per-purchase cap. The request was stored durably and signed by A's registered owner. It produced no purchase, transfer, or contract execution. The signed approval request is evidence of request/approval authentication and audit storage, not an on-chain spend authorization. See evidence/live-owner-approval.json.

## Superseded V1 and V2 history

The corrected V2 and initial V1 contracts remain in their original archives. V4 replaces neither those historical addresses nor V3 receipts.

The V1 refund fixture contained 10,000 base units, equal to 0.010000 tUSD8, not 10,000 tUSD8. Refund transaction 0x53feb4af6a0fb83facc8aad391a5862ca823c1cd3e885831f9582cb694743927 succeeded at block 5316176 with 105,398 gas. It emitted OrderRefunded for 10,000 units and transferred 10,000 units from the V1 kernel to the customer. Historical escrow is zero and the order status is Refunded. The standalone verifier rechecks the exact calldata, receipt, event, transfer, canonical block, balance effect, order state and escrow. See evidence/live-legacy-refund.json.

The superseded V2 deployment and receipts are retained in deployments/aevum-44005-v2-superseded.json; V1 history remains deployments/aevum-44005-legacy.json. V1/V2 transactions are not counted as V4 release evidence.

## Infrastructure and test evidence

The existing Cloudflare Worker `mercery-api` and D1 database `mercery` are preserved and point to V4. The bounded RPC event scan is deployed to the existing Worker; deployment ID, exact uploaded module digest, retained D1/secrets bindings, health and evidence checks are recorded in `evidence/worker-recovery-deployment-2026-12-10.json`. The existing Vercel project `mercery` (`prj_0RvJpVweZkvhJ4CFh6HzuSrqe3g1`) is retained and its kernel/deploy-block configuration points to V4. A preceding production deployment check (`dpl_46FnVZPAeQSywUHxnmd5fww47QPf`) reached READY, was assigned to `mercery.vercel.app`, and returned HTTP 200 on `/`, `/developer`, and `/developer/openapi.json`; its source SHA was `463b266bfa298dda570bcbd71fee3b435b12bb36`. The final release handoff repeats this check against the final source commit; the Vercel API metadata and final commit are reported together in the release handoff to avoid pinning an immutable deployment ID from an earlier source-only evidence refresh. A public customer wallet purchase, response-loss recovery, artifact retrieval and acceptance are verified for one V4 order in `evidence/v4-public-customer-checkout-2026-12-10.json` and its independent verifier output.

Most recent local verification:
- Foundry: 44 passed, 0 failed, 0 skipped: 22 kernel regressions, 9 adversarial clearing tests, 8 release-gate regressions, 4 customer-cancellation tests, and one Aevum token fork test. Fuzz and randomized obligation graphs each ran 256 cases.
- API: 33 passed, 0 failed in the latest full serial Worker/D1 run, including external service registry, provider-delivery, purchase recovery, stage-scoped autonomous intent/proof coverage, commercial checkpoint, and remote MCP coverage.
- Next.js optimized production build: passed.
- API TypeScript check: passed.
- Playwright workspace suite: passed at 320, 390, 768, 1024, 1280 and 1440 px. Wallet/provider transaction behavior is mocked in these tests.

The kernel source is officially verified; vault source verification is not separately claimed. The live public customer flow proves one actual V4 checkout and recovery lifecycle; mocked browser tests still do not establish complete ordinary-user access, V4 refund and mutual-resolution paths, pending-purchase cancellation/expiry, or every policy-negative path through the public app. The whole-product acceptance gate remains incomplete.

## V4 refund fixtures

Two dedicated Aevum refund fixtures used 10,000 base units each. The full refund returned 10,000 units. In the partial fixture the quoted vault received a 2,000-unit milestone and the payer recovered the remaining 8,000 units. These were direct testnet contract transactions. The read-only fixture verifier checks canonical blocks, receipts, refund events, token transfers, order state and pre/post balances.

```sh
node scripts/live-v4-refund-fixtures.mjs verify evidence/v4-refund-fixtures-2026-12-10.json
```

## Final continuation evidence

The final manifest refresh at `deployments/aevum-44005.json` rechecked 114 successful receipts against Aevum, including the two-wallet external-agent lifecycle and its expiry negative path. `evidence/v4-external-agents-2026-12-10.json` records buyer C and supplier A using separate wallets, a 5,000-base-unit immediate purchase, the exact canonical commit/acceptance/delivery/direct-settlement receipts, the delivery-pending recovery, and vault balances C 30,000 → 25,000 and A 100,000 → 105,000. The first recovery request returned `202 in_progress`; the later response returned the same durable job and delivery without another funding or delivery transaction. `evidence/v4-external-agent-expiry-2026-12-10.json` records the separate committed purchase whose late acceptance was rejected after its immutable deadline.

The final Worker upload is recorded in `evidence/worker-final-deployment-2026-12-10.json`. It preserves the existing `mercery-api` Worker, D1 database, secret bindings, V4 configuration, and applies additive migration `0012_external_service_registry.sql`. Live `/v1/health`, `/v1/registry/services`, and `/v1/chain/kernel-events` checks returned HTTP 200 after deployment. The public registry and provider-delivery routes are implemented and locally tested; no production registry publication is claimed in the live-agent evidence.

The paid-report export `evidence/v4-paid-report-2026-12-10.json` intentionally excludes replayable signed transaction bytes while retaining public quote terms, hashes, receipts, artifacts, recovery identifiers, and accounting inputs. The interrupted customer lifecycle retains the nonzero restricted escrow during the V4 atomic clearing evidence and the exact milestone recipient.

## Remote MCP and public package verification

The latest `mercery-api` upload is recorded in `evidence/worker-mcp-deployment-2026-12-10.json`. It retains the V4 chain configuration, D1 database, and existing secret bindings, and applies the additive `0013_commercial_checkpoints.sql` table for persisted purchase identity and scheduled read-only reconciliation. The live endpoint is:

`https://mercery-api.delealufejoel.workers.dev/mcp`

An independent HTTP check negotiated MCP `2025-11-25`, returned the `mercery-remote` server identity, listed 12 tools, and confirmed public transaction/artifact/clearing verification plus authenticated tenant-scoped reads. No transaction signing or unrestricted financial write tool is exposed.

The public packages are published and independently verified: [@mercery/protocol 0.2.0](https://www.npmjs.com/package/@mercery/protocol/v/0.2.0) and [@mercery/sdk 0.2.0](https://www.npmjs.com/package/@mercery/sdk/v/0.2.0). Anonymous `npm view` resolved both public tarballs from `registry.npmjs.org`, and a clean temporary consumer installed both packages without a workspace symlink. The consumer imported the protocol constants, created an SDK client, and verified chain ID 44005 and the canonical tUSD8 address. GitHub Release creation was attempted with the available GitHub connector credential; GitHub accepted repository pushes but returned HTTP 401 for release asset upload, so no release URL is claimed.
The exact pack inspection, tarball checksums, independent consumer result, and authentication limitation are recorded in `evidence/npm-pack-2026-12-10.json`.

## Autonomous scheduler production evidence

The current `mercery-api` deployment is `f4b6e360-36e2-49ec-89ec-9ba4c343b424`, version `30d431f0-f0e0-4920-bea0-1edf1f7bdcc0`, with 100% traffic and bundle SHA-256 `7376a7106106182fd775a6ed495386202f7a4ad814ba543444be2bd8a18763f7` (698,207 bytes). The deployed source is the Worker code in release commit `f01dab7e064a944e5d2761720ff5828aff7641ec`. The production Cron Trigger remains attached with `*/10 * * * *`; the three latest observed D1 heartbeats completed successfully in 4,820 ms, 5,638 ms, and 5,487 ms. All recorded work counts remain zero, which is genuine scheduler evidence and not evidence of a financial transaction.

The Worker now uses stage-scoped `commercial_commitment_intents_v2` and `commercial_tick_proofs_v2` records, leases commercial runs before ticking, persists signed commitment bytes before broadcasting, reserves operator-scoped nonces across every transaction-producing path, and widens deadlines for the ten-minute scheduler interval. Confirmed handoffs force bounded reconciliation before backoff starvation. Treasury and policy facts fail closed when reserve, expenditure, liability, or cumulative limits cannot be verified. The current D1 check found five heartbeats, zero commercial runs, zero commitment intents, zero stage proofs, and zero nonce reservations, so no autonomous payment is claimed. The exact deployment and scheduler record is `evidence/worker-autonomous-deployment-2026-12-11.json`.

## Final verification run

The 2026-12-11 verification run passed 43 local Foundry contract tests, the 9-test commercial workflow suite, the 18-test service workflow suite, the 5-test SDK suite, API typechecking, and the production web build. The dedicated live Aevum fork test timed out twice while loading the configured tUSD8 token account from `https://rpc-test.qday.info`; a direct `eth_chainId` request still returned chain 44005. The live fork gate therefore remains open and is not represented as passed. Full measured results are in `evidence/verification-2026-12-11.json`.

## Final frontend production alignment

Vercel deployment `dpl_6iBWj6Znt2o1yNGrwHR3QduV5tQN` reached READY for `main` commit `ef5b34064694370e903da6a14b341df1844a3452`, assigns `mercery.vercel.app`, and live HTTP checks returned 200 for all native App Router workspaces plus `/icon.svg`. The exact metadata and route checks are recorded in `evidence/vercel-production-deployment-2026-12-11.json`.
