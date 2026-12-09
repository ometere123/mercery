-- Durable, chain-bound service jobs. Additive so existing job, artifact and D1 evidence remains intact.
ALTER TABLE jobs ADD COLUMN workflow_kind TEXT NOT NULL DEFAULT 'report';
ALTER TABLE jobs ADD COLUMN service_id TEXT;
ALTER TABLE jobs ADD COLUMN funding_tx_hash TEXT;

CREATE TABLE IF NOT EXISTS job_participants (
  job_id TEXT NOT NULL,
  wallet_address TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('payer','supplier')),
  created_at TEXT NOT NULL,
  PRIMARY KEY(job_id, wallet_address),
  FOREIGN KEY(job_id) REFERENCES jobs(id)
);
CREATE INDEX IF NOT EXISTS job_participant_wallet_idx
  ON job_participants(wallet_address, created_at DESC);

CREATE TABLE IF NOT EXISTS service_job_orders (
  order_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE,
  payer_address TEXT NOT NULL,
  service_id TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  funding_tx_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_job_funding (
  job_id TEXT PRIMARY KEY,
  chain_id INTEGER NOT NULL,
  kernel_address TEXT NOT NULL,
  token_address TEXT NOT NULL,
  order_id TEXT NOT NULL,
  quote_id TEXT NOT NULL,
  payer_address TEXT NOT NULL,
  amount_units TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  block_hash TEXT NOT NULL,
  confirmations INTEGER NOT NULL,
  receipt_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id)
);
CREATE INDEX IF NOT EXISTS service_job_funding_tx_idx
  ON service_job_funding(chain_id, tx_hash);

-- Persist exact signed quote terms and signer metadata for authenticated replay/audit.
ALTER TABLE quotes ADD COLUMN service_id TEXT;
ALTER TABLE quotes ADD COLUMN input_digest TEXT;
ALTER TABLE quotes ADD COLUMN input_hash TEXT;
ALTER TABLE quotes ADD COLUMN typed_terms_json TEXT;
ALTER TABLE quotes ADD COLUMN signature TEXT;
ALTER TABLE quotes ADD COLUMN typed_digest TEXT;
ALTER TABLE quotes ADD COLUMN signer_address TEXT;
ALTER TABLE quotes ADD COLUMN salt TEXT;
CREATE INDEX IF NOT EXISTS quotes_payer_idx ON quotes(payer_address, created_at DESC);

CREATE TABLE IF NOT EXISTS service_job_delivery_attempts (
  attempt_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  attempt_number INTEGER NOT NULL,
  order_id TEXT NOT NULL,
  operator_address TEXT NOT NULL,
  delivery_hash TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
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
  UNIQUE(tx_hash),
  FOREIGN KEY(job_id) REFERENCES jobs(id)
);
CREATE INDEX IF NOT EXISTS service_job_delivery_attempt_idx
  ON service_job_delivery_attempts(job_id, attempt_number DESC);
