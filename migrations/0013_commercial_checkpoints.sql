-- Durable owner-supplied commitment identity for autonomous run recovery.
-- The Worker stores this before checkpoint advancement; schedulers only reconcile
-- this exact purchase and never manufacture a replacement financial commitment.
CREATE TABLE IF NOT EXISTS commercial_tick_proofs (
  chain_id INTEGER NOT NULL,
  kernel TEXT NOT NULL,
  order_id TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL,
  commitment_tx_hash TEXT NOT NULL,
  commitment_log_index INTEGER NOT NULL,
  acceptance_tx_hash TEXT,
  acceptance_log_index INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(chain_id, kernel, purchase_id)
);
CREATE INDEX IF NOT EXISTS commercial_tick_proofs_due_idx
  ON commercial_tick_proofs(chain_id, kernel, updated_at);
