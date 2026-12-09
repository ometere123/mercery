# MERCERY evidence ledger

Last checked 2026-12-09 23:12 UTC. Amounts in this document are tUSD8 base units unless a six-decimal token amount is stated. A receipt demonstrates the activity in that transaction; only the verifier-backed evidence supports the recorded contract, event, token-transfer, balance, liability, or clearing claims.

## Active Aevum configuration and V3 contracts

- Chain ID: 44005. RPC: https://rpc-test.qday.info. Explorer: https://explorer-test.qday.info. Faucet: https://faucet.qday.info.
- Canonical token: tUSD8 at 0x456569838f1d43009A91ebA4263147Afd7233483; token decimals: 6. Gas token: tQDAY. Solidity target: Shanghai.
- Active CommerceKernel: 0x1cea44fb36058316f5c72f460c269d053ac16583. Creation transaction: 0xbe5eb32ce226fe7a4f62631b9a1040f546034dbf1f350ffa6eb3c9776f87cabc, block 5312495.
- Kernel runtime: 24,485 bytes; Keccak-256 0x55dc1d1d4a0f84eade4632165a07afa27bd0f8c9e89e642e9bf68a08d7230544. Current Solidity source SHA-256: 632f58010d263be607575ae5bc9f0e77b1e4510105fd14335851932842b6ea44.
- Compiler: solc 0.8.24+commit.e11b9ed9, optimizer 200, viaIR, Shanghai, IPFS metadata. Reproducible Standard JSON input: docs/compiler-input-aevum-44005.json; SHA-256 f22e110363cc47e33be83167891647def59bf49e270d70a72bbaef349c54b774.
- QDay explorer source verification for the active kernel returned Pass - Verified, GUID 1cea44fb36058316f5c72f460c269d053ac165836b19c6e2. Explorer-returned kernel source matches local source. This claim covers the kernel; registered vaults are runtime-matched but are not individually claimed as source-verified.
- Creation used 5,348,652 gas at 8 wei per gas: 42,789,216 wei = 0.000000000042789216 tQDAY. The deployer retained 4.299912605354419672 tQDAY after all recorded activity.

Active V3 vaults:

| Business | Vault | Final observed token balance |
| --- | --- | ---: |
| A | 0xFB0B4648Ad9Dcce7328d1FA4A11e1A7b03a96C23 | 100,000 = 0.100000 tUSD8 |
| B | 0x13Ac43D466473D0874feabef1Aeb32CDf05e0E38 | 20,000 = 0.020000 tUSD8 |
| C | 0x33c0ad19980B5cAf9133fC86e55B4a5a1c5fF279 | 30,000 = 0.030000 tUSD8 |

The active live verifier output at evidence/aevum-44005-live-verification-2026-12-09.json independently checked 43 transactions, exact calldata and senders, successful canonical receipts, expected decoded events, token transfers, block balance effects, current order and purchase liabilities, runtime bytecode, and final escrow/vault state. At observed block 5317815, V3 kernel escrow and token balance were both zero; the one V3 customer order was fully settled, and all three vault balances matched the manifest.

Wallet balances were independently read at block 5318764 and are recorded in evidence/aevum-wallet-balances-2026-12-09.json. At that snapshot the deployer held 4.299912605354419672 tQDAY and 0.670000 tUSD8; the customer held 0.099030071788296952 tQDAY and 0.010000 tUSD8; the three V3 vaults held 0.100000, 0.020000, and 0.030000 tUSD8. The business owners had approximately 0.1 tQDAY each and zero tUSD8. The existing relayer wallet remained unused and held zero balances.

## Live customer commerce and recovery

A faucet-funded customer at 0x9ee56B65c32BFefC6276E4a4a54dE9D2b08A6Db0 accepted a unique payer-specific quote and funded order 0x356999515820d3ccbbe1ae95d776d2e654e22e694292c3d4a2ab6dc2c8fa2c93 for 120,000 units = 0.120000 tUSD8. Funding transaction: 0x61edcfd6e5a5ca4a746b16a0a5c5500631ad46c5df31e1bc7584f5bee079a18c. The quote bound a 20,000-unit milestone to the C vault.

The analytics job 11bee39a-dc07-40f4-804c-d554deb99e97 delivered output digest 1647dcbcdf6a7fcd2b838cc5ce3afb8e2c4467b37514f84cd57e35206e5b3c46 in delivery transaction 0x52670831ea4f508993b4672b88b5d0859d518380180ee190b88af6547ee3b0b1. The accepted milestone transaction 0xca27495bbfb91fcb168eacebbec45621edb6e11ff87faf3294c9b34363fc2bc3 transferred exactly 20,000 units to the immutable C-vault recipient. Final acceptance transaction 0xbd038093add41230c84224484731af846acaf74780d1b501656bc8807d1f64c5 transferred exactly 100,000 units to the primary A vault. The final order state was Completed with 120,000 released, zero refunded, and zero outstanding.

After a simulated client reload, the same authenticated idempotency request returned the original order, job, output digest and artifact. The funding event count remained one, no additional funding transaction appeared, and the customer balance remained 10,000 units before and after replay. The artifact bytes matched digest 434491852e0c2aa77538e77227d3e32647b0debe72b54c471a3a58e5fb5792f1. Details are in evidence/live-purchase-recovery.json.

## Three real supplier services and atomic clearing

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
| Full individual-settlement initial liquidity | 85,000 units |
| Atomic batch residual liquidity | 30,000 units |
| Participant owner approvals | 3 transactions; 283,974 gas |
| Batch execution | 192,626 gas |
| Approval plus execution | 476,600 gas |
| Exact allowance approval setup | 55,568 gas |
| Exact residual deposit setup | 63,420 gas |

The individual preflight results are retained in evidence/clearing-direct-preflight.json. The full event, transaction, balance, escrow, and liability reconciliation is in the live verifier output.

## Signed decision records, accounting, and approvals

The existing Worker and D1 contain ten owner-signed, hash-chained decision records: five for A, two for B and three for C. They bind to canonical accepted-obligation, order-funding, milestone and order-completion events. The independent verifier checks the owner EIP-191 signatures, payload hashes, previous-hash links, event identity and arguments, balanced journal entries, and enterprise report totals. Evidence is in evidence/live-financial-records.json.

Business A's report has 300,000 debit units and 300,000 credit units across five records; B has 70,000/70,000 across two records; C has 60,000/60,000 across three records.

Operator A requested owner approval for a 250,000-unit proposed obligation against its configured 200,000-unit per-purchase cap. The request was stored durably and signed by A's registered owner. It produced no purchase, transfer, or contract execution. The signed approval request is evidence of request/approval authentication and audit storage, not an on-chain spend authorization. See evidence/live-owner-approval.json.

## Superseded V1 and V2 history

The corrected V2 and initial V1 contracts remain in their original archives. Active V3 replaces neither those historical addresses nor their receipts.

The V1 refund fixture contained 10,000 base units, equal to 0.010000 tUSD8, not 10,000 tUSD8. Refund transaction 0x53feb4af6a0fb83facc8aad391a5862ca823c1cd3e885831f9582cb694743927 succeeded at block 5316176 with 105,398 gas. It emitted OrderRefunded for 10,000 units and transferred 10,000 units from the V1 kernel to the customer. Historical escrow is zero and the order status is Refunded. The standalone verifier rechecks the exact calldata, receipt, event, transfer, canonical block, balance effect, order state and escrow. See evidence/live-legacy-refund.json.

The superseded V2 deployment and receipts are retained in deployments/aevum-44005-v2-superseded.json; V1 history remains deployments/aevum-44005-legacy.json. V1/V2 transactions are not counted as V3 release evidence.

## Infrastructure and test evidence

The existing Cloudflare Worker mercery-api and D1 database mercery are preserved. The Worker is configured for the active V3 kernel and existing D1 migrations. Its public health and evidence routes report chain 44005, the canonical token and active V3 kernel; the services route lists all three services and allows the production origin. The existing Vercel project mercery is retained. The public site https://mercery.vercel.app returned HTTP 200 after a READY production build sourced from main. The deployment was checked against the main release commit, and the public Worker evidence route returned the same V3 configuration. The public browser-wallet purchase itself is still unverified.

Most recent local verification:
- Foundry: 32 passed, 0 failed, 0 skipped. This includes 22 kernel regressions, 9 adversarial clearing tests, and one Aevum token fork test. The fuzz tests each ran 256 cases.
- API: 16 passed in the latest run.
- Next.js optimized production build: passed.
- API TypeScript check: passed.
- Playwright workspace suite: passed at 320, 390, 768, 1024 and 1440 px. Wallet/provider transaction behavior is mocked in these tests.

The kernel source is officially verified; vault source verification is not separately claimed. The local browser suite and live API workflow evidence do not, by themselves, prove a public browser-wallet purchase flow.
