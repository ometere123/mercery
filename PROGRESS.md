# MERCERY progress

Updated 2026-12-09 UTC. This is an evidence register, not a release checklist with inferred passes. The corrected deployment is present, but the active manifest is not integrated and the full product acceptance matrix has not been demonstrated.

| Area | Evidence-backed state | Remaining evidence or work |
| --- | --- | --- |
| Aevum configuration | RPC reports chain ID `44005`; tUSD8 address is `0x456569838f1d43009A91ebA4263147Afd7233483`; queried token decimals are `6`. | Re-run with the corrected manifest and retain the query output with the final release record. |
| Corrected CommerceKernel | Code exists at `0x2AC135a45985354122E757DA63cf4B95096B8D80`. Local solc 0.8.24 Shanghai output matches the live 24,086-byte runtime after substituting the live token and admin immutables. Creation transaction and exact constructor suffix are recorded in [EVIDENCE.md](EVIDENCE.md). | Current manifest still names `0x93464DE433e85Db3e0CEe486E1a7E72293FCDa1f`; vault addresses, deployment metadata, transaction facts and latest balances have not been integrated. Full `pnpm live:verify` therefore exits nonzero. |
| Compiler/source evidence | Standard JSON compiler input is published in `docs/compiler-input-aevum-44005.json`; its SHA-256 and all compiler settings are recorded. The explorer reports `Pass - Verified`, and its returned Solidity source is byte-for-byte identical to the local file. | The corrected manifest must include matching settings, source/runtime hashes and per-contract constructor arguments. |
| Contract regression suite | `pnpm contracts:test` completed 21 unit tests and one real-token Aevum fork test (22 total, zero failed/skipped). | Unit/fork coverage does not prove public transaction, browser, service, API, recovery or clearing behavior. |
| Commercial services and workflow | Normalization, analytics and assurance code exists in the workspace. | Independent durable jobs, real inter-enterprise purchases, artifact access, acceptance, restart recovery, signed decisions and balanced financial journals need end-to-end evidence. |
| Financial controls and clearing | Corrected contract logic and additional local adversarial cases are in the workspace. | The live residual-liquidity scenario has not been integrated into the active manifest. No claim is made here for exactly residual-only debtor liquidity, zero cash at the other businesses, failed individual settlements, participant approvals, escrow invariance, transfer savings, or gas/approval overhead. |
| Application and infrastructure | Next.js, Worker and D1 architecture remains in the workspace. Existing deployment evidence is historical. | The active public app, Worker, D1 state and project variables must be checked against the corrected kernel and tested through the user lifecycle at mobile, tablet and desktop sizes. |
| Security and source publication | Corrected CommerceKernel is fully verified on the QDay explorer; returned source hash matches local source. Security boundaries and limits are in [SECURITY.md](SECURITY.md). | Individual vaults have runtime matches but no explorer source-verification flags. No post-quantum claim is made. |

## Checks run for this verification workstream

- `node --check scripts/verify-live.mjs`: passed.
- `node scripts/verify-live.mjs --self-test`: passed evidence-shape rejection, decoded event-argument checks, exact transfer comparison, immutable runtime comparison, compiler/source-input hash matching and mismatch rejection, unit conversion, and clearing arithmetic checks.
- `pnpm contracts:test`: 22 passed, 0 failed, 0 skipped (21 contract tests plus one real-token fork test).
- `pnpm live:verify`: exited nonzero with `active manifest still points at a superseded kernel; expected 0x2ac135a45985354122e757da63cf4b95096b8d80`. This is the expected fail-closed result while deployment facts are not integrated; it is not a passed release verification.

## Release blockers

1. Integrate the corrected kernel, vaults, constructor arguments, compiler settings and current deployment block in the manifest while preserving the old deployment under an explicit historical section.
2. Add each real transaction's sender, destination, full calldata, decoded event arguments and exact tUSD8 `Transfer` logs; reconcile historical receipts and latest token balances.
3. Add complete order escrow and purchase exposure records, then verify their sums against `totalEscrow`, kernel tUSD8 balance, per-business exposure, immediate reservations and vault free cash.
4. Record the clearing prestate, all accepted purchase IDs, the exact net batch, owner approvals and epochs, failed individual settlement calls, poststate, unchanged restricted escrow, and actual gas and transfers.
5. Demonstrate the durable commercial workflow and public application lifecycle end to end; verify authenticated tenant isolation, idempotency recovery, artifact access, decision signatures, accounting balance, and responsive browser flows.

No full release gate is marked passed while any mandatory acceptance requirement remains unverified.
