-- Durable, tenant-bound chain of signed financial decisions and balanced journals.
-- All additions preserve the original decision/journal records.
ALTER TABLE decision_records ADD COLUMN sequence INTEGER NOT NULL DEFAULT 0;
ALTER TABLE decision_records ADD COLUMN owner_address TEXT;
ALTER TABLE decision_records ADD COLUMN chain_id INTEGER;
ALTER TABLE decision_records ADD COLUMN source_tx TEXT;
ALTER TABLE decision_records ADD COLUMN source_log_index INTEGER;
ALTER TABLE decision_records ADD COLUMN source_event_name TEXT;
ALTER TABLE decision_records ADD COLUMN source_event_json TEXT;
ALTER TABLE decision_records ADD COLUMN signature TEXT;
ALTER TABLE decision_records ADD COLUMN payload_json TEXT;
ALTER TABLE decision_records ADD COLUMN idempotency_actor TEXT;
ALTER TABLE decision_records ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS decision_business_sequence_idx
  ON decision_records(business_id, sequence) WHERE sequence > 0;
CREATE UNIQUE INDEX IF NOT EXISTS decision_source_event_idx
  ON decision_records(business_id, chain_id, lower(source_tx), source_log_index) WHERE source_tx IS NOT NULL;

ALTER TABLE journal_entries ADD COLUMN business_id INTEGER;
ALTER TABLE journal_entries ADD COLUMN decision_id TEXT;
ALTER TABLE journal_entries ADD COLUMN chain_id INTEGER;
ALTER TABLE journal_entries ADD COLUMN source_log_index INTEGER;
ALTER TABLE journal_entries ADD COLUMN source_event_name TEXT;
ALTER TABLE journal_entries ADD COLUMN owner_address TEXT;
ALTER TABLE journal_entries ADD COLUMN asset_address TEXT;
ALTER TABLE journal_entries ADD COLUMN decimals INTEGER;
CREATE INDEX IF NOT EXISTS journal_business_time_idx
  ON journal_entries(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS journal_decision_idx
  ON journal_entries(decision_id, id);

CREATE TABLE IF NOT EXISTS financial_chain_heads (
  business_id INTEGER PRIMARY KEY,
  owner_address TEXT NOT NULL,
  sequence INTEGER NOT NULL DEFAULT 0,
  last_hash TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS financial_record_idempotency (
  business_id INTEGER NOT NULL,
  actor TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('processing','completed')),
  response_json TEXT,
  lease_owner TEXT,
  lease_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(business_id, actor, idempotency_key)
);
CREATE INDEX IF NOT EXISTS financial_record_idem_resource_idx
  ON financial_record_idempotency(decision_id, state);

-- Contract-purchase work shares the existing jobs, participants, inputs and artifacts tables.
CREATE TABLE IF NOT EXISTS supplier_purchase_workflows (
  purchase_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE,
  debtor_business_id INTEGER NOT NULL,
  supplier_business_id INTEGER NOT NULL,
  service_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  state TEXT NOT NULL,
  delivery_hash TEXT,
  delivery_tx_hash TEXT,
  delivery_log_index INTEGER,
  receipt_json TEXT,
  block_number INTEGER,
  block_hash TEXT,
  confirmations INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id)
);
CREATE TABLE IF NOT EXISTS supplier_delivery_attempts (
  attempt_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  attempt_number INTEGER NOT NULL,
  purchase_id TEXT NOT NULL,
  operator_address TEXT NOT NULL,
  delivery_hash TEXT NOT NULL,
  tx_hash TEXT NOT NULL UNIQUE,
  signed_transaction TEXT NOT NULL,
  nonce INTEGER NOT NULL,
  status TEXT NOT NULL,
  receipt_json TEXT,
  block_number INTEGER,
  block_hash TEXT,
  confirmations INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(job_id, attempt_number),
  FOREIGN KEY(job_id) REFERENCES jobs(id)
);
CREATE INDEX IF NOT EXISTS supplier_delivery_attempt_idx
  ON supplier_delivery_attempts(job_id, attempt_number DESC);

