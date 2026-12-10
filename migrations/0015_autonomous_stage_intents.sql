-- Stage-scoped autonomous intent and proof records.
-- The original 0014 tables keyed only by order_id, which could collapse
-- multiple dependency commitments into one identity. Keep those tables for
-- historical compatibility and copy their existing rows into stage zero.
CREATE TABLE IF NOT EXISTS commercial_commitment_intents_v2 (
  order_id TEXT NOT NULL,
  stage_index INTEGER NOT NULL,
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
  updated_at TEXT NOT NULL,
  PRIMARY KEY(order_id, stage_index)
);
CREATE INDEX IF NOT EXISTS commercial_commitment_intents_v2_state_idx
  ON commercial_commitment_intents_v2(state, updated_at);
INSERT OR IGNORE INTO commercial_commitment_intents_v2(
  order_id,stage_index,purchase_id,business_id,supplier_business_id,service_id,input_hash,amount_units,
  accept_by,delivery_deadline,acceptance_window,due_date,immediate,quote_signature,operator_address,nonce,
  tx_hash,signed_transaction,state,log_index,last_error,created_at,updated_at
)
SELECT order_id,0,purchase_id,business_id,supplier_business_id,service_id,input_hash,amount_units,
  accept_by,delivery_deadline,acceptance_window,due_date,immediate,quote_signature,operator_address,nonce,
  tx_hash,signed_transaction,state,log_index,last_error,created_at,updated_at
FROM commercial_commitment_intents;

CREATE TABLE IF NOT EXISTS commercial_tick_proofs_v2 (
  chain_id INTEGER NOT NULL,
  kernel TEXT NOT NULL,
  order_id TEXT NOT NULL,
  stage_index INTEGER NOT NULL,
  purchase_id TEXT NOT NULL,
  commitment_tx_hash TEXT NOT NULL,
  commitment_log_index INTEGER NOT NULL,
  acceptance_tx_hash TEXT,
  acceptance_log_index INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(order_id, stage_index),
  UNIQUE(chain_id, kernel, purchase_id)
);
CREATE INDEX IF NOT EXISTS commercial_tick_proofs_v2_due_idx
  ON commercial_tick_proofs_v2(chain_id, kernel, updated_at);
INSERT OR IGNORE INTO commercial_tick_proofs_v2(
  chain_id,kernel,order_id,stage_index,purchase_id,commitment_tx_hash,commitment_log_index,
  acceptance_tx_hash,acceptance_log_index,created_at,updated_at
)
SELECT chain_id,kernel,order_id,0,purchase_id,commitment_tx_hash,commitment_log_index,
  acceptance_tx_hash,acceptance_log_index,created_at,updated_at
FROM commercial_tick_proofs;
