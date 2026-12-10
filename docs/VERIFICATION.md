# MERCERY verification and evidence

This guide distinguishes current V4 deployment evidence from actual historical V3 commerce. The contract deployment is verified; the complete product acceptance gate is still open.

## Network, addresses, and units

- QDay Aevum testnet, chain ID 44005; RPC `https://rpc-test.qday.info`; explorer `https://explorer-test.qday.info`; faucet `https://faucet.qday.info`.
- Gas token: tQDAY. Settlement token: tUSD8 at `0x456569838f1d43009A91ebA4263147Afd7233483`, six decimals. Solidity EVM target: Shanghai.
- Active V4 kernel: `0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2`, deployed at block 5322020. A/B/C vaults are `0x82167c889538194A908605bCC485486B4Ea458C6`, `0x622d9d5b2De7eC3eE7f4CF487Bb396bF766A7eEE`, and `0x4646Fa7DFC1362cC2c9C9cB6a7AA53cAaE0f2FDA`.
- Evidence amounts are integer token base units. 1 tUSD8 = 1,000,000 units. The recovery fixture is 10,000 units = 0.010000 tUSD8.

## Source, compiler, ABI, and runtime

The active source is `contracts/CommerceKernel.sol`. The reproducible input is `docs/compiler-input-aevum-44005.json`, compiled with solc 0.8.24+commit.e11b9ed9, optimizer 200, viaIR, Shanghai, and IPFS bytecode metadata. Its SHA-256 is `14b9a3a64bd3f09c6f63110c5815f115bd7fd908ca62ac6228e41cc892a6b94b`; kernel source SHA-256 is `7ef149f369acbe4d588c71e8e2cdfb2c05730c230bd37bcc3253bb49a1676c14`.

QDay returned Pass - Verified for the V4 kernel, GUID `aba1d5dd4d2753e1f91172d8f0551e9ea987cba26b19eefd`. `node scripts/check-explorer-source.mjs` retrieves the explorer source, verifies it byte-for-byte against the local Solidity file, and checks compiler settings and constructor arguments. The kernel runtime is 24,472 bytes with Keccak-256 `0x14934a37edb5cd8071d358bc2a1486cce0df5b7e738bf838df04e1361cd936fb`. The V4 kernel and vault ABIs with SHA-256 values are in `deployments/abis/`.

## Active-chain verification

Run `pnpm live:verify`. It is read-only and does not require private keys. It independently checks:

- chain ID, token/decimals, canonical deployment and registration receipts, constructor arguments, confirmations, deployed bytecode and immutable vault arguments;
- every manifest transaction's sender, recipient, exact calldata, named event arguments, canonical receipt, tUSD8 transfer logs, and per-block token balance effects;
- receipt coverage for all active kernel events and relevant kernel/vault transfers;
- current orders and purchases enumerated from canonical funding/commitment events against escrow, reservations, exposures, vault balances, and token liabilities;
- on-chain owner policy, operator address/caps/expiry, reserve floor, quote-service permissions, quote-recipient permission, and approved supplier edges.

The V4 manifest and saved live network verifier output `evidence/aevum-44005-live-verification-v4-2026-12-10.json` both contain 51 successful receipts, including the V4 commercial workflow, clearing, and the public customer lifecycle. After acceptance, V4 has zero escrow and purchase exposure.

The verifier rechecks the live clearing graph at the block immediately before execution. It independently computes 85,000 gross obligation units and a 30,000-unit single-debtor residual. It verifies the exact owner deposit and allowance, 30,000/0/0 pre-batch vault balances, the three owner approvals, failed individual full settlements, 30,000 units of actual batch transfers, the 0/20,000/10,000 post-state, cash conservation, liability release, and unchanged zero V4 escrow. It reports 283,974 approval gas and 192,692 execution gas. The input workflow and artifact evidence are `evidence/v4-commercial-clearing.json` and `evidence/v4-commercial-artifacts/`.

The V4 batch started with no restricted customer escrow, so its unchanged amount is zero. The separate V3 batch evidence records a nonzero 120,000-unit restricted customer escrow unchanged by that historical batch; the verifier does not conflate the deployments.

## V3-to-V4 migration and historical activity

V3 was retained in `deployments/aevum-44005-v3-superseded.json`. Before moving any funds, the migration checked zero V3 escrow, zero kernel token balance, zero pending/open exposure, and zero reserved immediate commitments. Exactly 100,000, 20,000, and 30,000 units were moved to the corresponding V4 vaults. All nine withdrawal, exact allowance, and deposit receipts are independently reconciled in `evidence/v3-v4-treasury-migration.json`. Rerun reconciliation with `node scripts/reconcile-treasury-migration.mjs`.

V3 customer commerce, supplier purchases, clearing, and signed decision records remain real historical evidence under `evidence/`; their receipts are not relabeled as V4. V4 has now executed three supplier purchases, delivered three service artifacts, accepted each obligation, and atomically cleared the cycle. V1 refund evidence is historical and is rechecked by `pnpm evidence:verify` alongside the V3 signed financial records.

Six V4 owner-signed records bind the three `ObligationAccepted` events to balanced debtor/creditor journals and D1 report heads. `node scripts/verify-v4-financial-records.mjs` independently checks the EIP-191 signatures, canonical record and payload hashes, previous-hash continuation, actual event receipts, cleared purchase state, balanced journals, and enterprise report heads. Evidence: `evidence/v4-financial-records.json`.

## Tests and their limits

The release regression suite includes exact recipient allocation, deadline boundaries, zero/full milestones, repeated delivery/state transitions, pending-purchase release paths, service/supplier/operator policy, immediate reserves, receipt reconciliation, and clearing adversarial cases. Foundry passed 44 tests, including the live Aevum token fork and 256-round fuzz/randomized tests. Worker tests passed 33/33, including a mock RPC provider that rejects `eth_getLogs` ranges over 1,000 blocks, stage-scoped autonomous identities, and paginated recovery after an interrupted delivery. Playwright passed six mocked workspace flows at 320, 390, 768, 1024, 1280, and 1440 pixels. Typecheck and production build passed.

The public-customer lifecycle is independently checked with `node scripts/verify-public-customer-checkout.mjs`. The verifier re-reads the chain and validates the exact token allowance, funding, delivery, and acceptance, canonical receipt block hashes, exact calldata, one-of-each lifecycle events, transfer logs, order and quote state, runtime hash, receipt gas, and before/after token balance and escrow effects. It also checks the saved recovery record: the first durable Worker response was client-interrupted after HTTP 200, and reload replay used the same request key/body and returned the same job, digest, and delivery. This live replay evidence comes from the public browser harness; the verifier does not claim that an RPC can independently reveal a private D1 request. The saved result is `evidence/v4-public-customer-checkout-verification-2026-12-10.json`.

The verified order used exactly 25,000 units = 0.025000 tUSD8. The customer paid once; after acceptance kernel balance and escrow returned to zero and the provider vault received exactly 25,000 units. Total receipt gas was 693,965 and the actual recorded fee was 85,036,120,000 wei = 0.00000008503612 tQDAY. The final contract state is Completed, not Delivered. The V4 supplier clearing scenario began with zero restricted escrow; nonzero escrow isolation is demonstrated in the separate historical V3 batch. Vercel production alignment is verified for the pushed `main` source. Refund/mutual-resolution, pending-purchase cancellation/expiry, complete ordinary-user workspace access, and policy-negative public workflows remain open; do not mark the whole-product gate passed.

For the observed graph, simultaneous direct prefunding is 85,000 base units. The verifier checks every payment order to find the 45,000-unit minimum for sequential direct settlement with receipts reused. The observed balances need an additional 15,000 units to make such a sequence possible. Atomic settlement used 30,000 units, and reduced transfer volume by 55,000 units.
