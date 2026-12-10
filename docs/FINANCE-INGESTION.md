# V4 finance receipt ingestion

Apply migrations 0009 through 0011. Set `FINANCE_INDEX_IMPORT=true` to run
one import step after each scheduled kernel index refresh. An authorized operator
can also send `POST /v1/internal/finance/import` with the Worker internal bearer
secret. The request has no body.

An import step starts at the deployment block or the durable cursor and needs a
canonical index page covering the next block. It scans at most 100 contiguous
blocks and ingests at most one candidate receipt. It merges indexed kernel logs
with token transfers involving the kernel or indexed vaults, then orders receipts
by block and transaction index. The cursor advances through fully checked empty
ranges, or stops after the receipt processed when more candidates remain. Missing
coverage and reconciliation exceptions stop advancement. A canonical replay after
a crash between journal commit and cursor update is idempotent.

The direct receipt route is reserved for local or controlled diagnostics with
`FINANCE_UNORDERED_IMPORT=true`. Leave that setting off for scheduled imports.
The Worker fetches receipts itself and verifies
the configured chain, confirmation depth and canonical block. It resolves
contract fields at that block, decodes token transfers and checks affected vault
and escrow token balances at the end of the receipt. The balance check reverses
later transfers from the same block.

A successful response reports `posted`, `replayed`, `ignored`, or
`exception`. `posted` means the checkpoint and balanced journal lines were
committed in one D1 batch. `ignored` means no accounting action was identified
and the checkpoint was not advanced. `exception` means the classification or
balance checks failed and exception rows were saved without advancing the
checkpoint. Inspect `finance_exceptions` before submitting later receipts.
Concurrent writers can race for a checkpoint. Retry the same hash to check its
outcome. The database refuses to append a receipt older than the checkpoint.

The importer relies on the index and RPC returning complete canonical logs. A detected
checkpoint reorganization halts ingestion and requires a rebuild against the
canonical history. Unsolicited token movements involving protocol balances
produce exceptions until their accounting treatment is defined. The projection
stores a balance snapshot per posted receipt, so it is intended for bounded V4
history. These accounting journals are separate from owner-signed decisions and
the historical journal tables.
