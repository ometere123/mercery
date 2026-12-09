-- Additive API durability and tenant isolation. Existing rows and identifiers remain intact.
ALTER TABLE idempotency_keys ADD COLUMN state TEXT NOT NULL DEFAULT 'completed';
ALTER TABLE idempotency_keys ADD COLUMN response_json TEXT;
ALTER TABLE idempotency_keys ADD COLUMN lease_owner TEXT;
ALTER TABLE idempotency_keys ADD COLUMN lease_until TEXT;
ALTER TABLE idempotency_keys ADD COLUMN updated_at TEXT;

CREATE INDEX IF NOT EXISTS idempotency_resource_idx
  ON idempotency_keys(actor, resource_id, created_at DESC);

CREATE TABLE IF NOT EXISTS session_credentials (
  session_id TEXT PRIMARY KEY,
  token_digest TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  FOREIGN KEY(session_id) REFERENCES sessions(id)
);

CREATE TABLE IF NOT EXISTS auth_challenge_claims (
  challenge_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  wallet_address TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(challenge_id) REFERENCES challenges(id)
);

CREATE TABLE IF NOT EXISTS job_tenants (
  job_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  wallet_address TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id),
  FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS job_tenant_user_idx ON job_tenants(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS job_inputs (
  job_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  owner_address TEXT NOT NULL,
  input_text TEXT NOT NULL,
  input_type TEXT NOT NULL CHECK(input_type IN ('csv','json')),
  created_at TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id),
  FOREIGN KEY(user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS chain_transactions (
  chain_id INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  owner_address TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  state TEXT NOT NULL,
  transaction_json TEXT,
  receipt_json TEXT,
  block_number INTEGER,
  block_hash TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(chain_id, tx_hash)
);
CREATE INDEX IF NOT EXISTS chain_transactions_owner_idx
  ON chain_transactions(chain_id, owner_address, updated_at DESC);
