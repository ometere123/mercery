CREATE TABLE finance_receipts (
  scope TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  block_hash TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  tx_index INTEGER NOT NULL,
  previous_tx TEXT NOT NULL,
  state_json TEXT NOT NULL,
  PRIMARY KEY (scope, tx_hash),
  UNIQUE (scope, block_number, tx_index)
);

CREATE TRIGGER finance_receipts_order BEFORE INSERT ON finance_receipts
WHEN NEW.previous_tx != coalesce((SELECT tx_hash FROM finance_receipts WHERE scope=NEW.scope
  ORDER BY block_number DESC, tx_index DESC LIMIT 1), '')
OR EXISTS (SELECT 1 FROM finance_receipts WHERE scope=NEW.scope AND
  (block_number > NEW.block_number OR (block_number = NEW.block_number AND tx_index >= NEW.tx_index)))
BEGIN
  SELECT raise(ABORT, 'finance checkpoint changed or receipt out of order');
END;

CREATE TABLE finance_journal_lines (
  scope TEXT NOT NULL, tx_hash TEXT NOT NULL, entry_id TEXT NOT NULL, line_index INTEGER NOT NULL,
  entity TEXT NOT NULL, source_event TEXT NOT NULL, account TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('debit','credit')), amount_units TEXT NOT NULL,
  reference TEXT, occurred_at INTEGER NOT NULL,
  PRIMARY KEY (scope, tx_hash, entry_id, line_index),
  FOREIGN KEY (scope, tx_hash) REFERENCES finance_receipts(scope, tx_hash)
);

CREATE TABLE finance_exceptions (
  scope TEXT NOT NULL, tx_hash TEXT NOT NULL, block_hash TEXT NOT NULL,
  event_id TEXT NOT NULL, reason TEXT NOT NULL,
  PRIMARY KEY (scope, tx_hash, block_hash, event_id, reason)
);
