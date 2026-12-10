-- Durable intent records for bounded operator-originated procurement.
-- The signed transaction is persisted before broadcast so an ambiguous RPC
-- response can be reconciled or retried without creating a second commitment.
CREATE TABLE IF NOT EXISTS commercial_commitment_intents (
  order_id TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL UNIQUE,
  business_id TEXT NOT NULL,
  supplier_business_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  amount_units TEXT NOT NULL,
  accept_by INTEGER NOT NULL,
  delivery_deadline INTEGER NOT NULL,
  acceptance_window INTEGER NOT NULL,
  due_date INTEGER NOT NULL,
  immediate INTEGER NOT NULL DEFAULT 0,
  quote_signature TEXT NOT NULL,
  operator_address TEXT NOT NULL,
  nonce INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  signed_transaction TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'prepared',
  log_index INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS commercial_commitment_intents_state_idx
  ON commercial_commitment_intents(state, updated_at);
