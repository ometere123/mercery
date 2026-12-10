CREATE TABLE finance_import_cursors (
  scope TEXT PRIMARY KEY,
  block_number INTEGER NOT NULL,
  tx_index INTEGER NOT NULL,
  block_hash TEXT NOT NULL
);
