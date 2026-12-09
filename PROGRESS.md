# MERCERY progress

Updated 2026-12-09 UTC. Status is evidence-backed; planned items are not described as complete.

| Gate | Status | Evidence |
| --- | --- | --- |
| G0 network | PASS | Chain 44005, RPC, canonical tUSD8 metadata, Shanghai compile and live transfers verified. |
| G1 contracts | PASS | `forge build --evm-version shanghai`; four local adversarial tests pass; kernel and three vaults deployed. |
| G2 commerce | PASS | Live quote, escrow funding, real deterministic report digest, delivery, milestone and final payout. |
| G3 autonomy | PASS | Three owner-scoped operator grants with per-purchase/exposure caps; local cap and revocation tests pass; three separate vaults. |
| G4 continuity | PASS | Live recovery fixture submitted funding `0x9c8b35…`, re-read the original funded order `0xbcf095…`, and rejected an identical duplicate retry with `InvalidTerms`; no second token transfer occurred. |
| G5 clearing | PASS | Three accepted live obligations, three owner approvals, batch hash, 0.085000 gross and 0.030000 residual, verified vault deltas. |
| G6 release | PASS | Production Vercel deployment `dpl_BZRuhVySBqDNbQaNbVkQETaStxcW` is READY at `https://mercery.vercel.app`; Worker/D1 endpoints respond at `https://mercery-api.delealufejoel.workers.dev`. |

## Measured checks

- `pnpm typecheck` passes for all workspace packages.
- `pnpm build` passes for Next.js and Worker dry-run.
- `forge test -vvv`: 4 passed, 0 failed.
- Live kernel runtime code is present at the manifest address; deployment block `5303653`.
- Live token balances after evidence: A `0.120000`, B `0.020000`, C `0.030000`, customer/kernel/escrow `0` tUSD8 units as recorded in the manifest.

## Remaining release work

Explorer source verification is attempted separately; the repository manifest is the reproducible fallback. Cloud-browser viewport automation was unavailable in the selected environment, so HTTP production smoke and local build checks are recorded; manual viewport review remains a release follow-up. The public source repository is created from this sanitized workspace after the final checks below.

