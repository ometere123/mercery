PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, wallet_address TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, wallet_address TEXT NOT NULL, message TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, wallet_address TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id));
CREATE TABLE IF NOT EXISTS businesses (id INTEGER PRIMARY KEY, owner_address TEXT NOT NULL, vault_address TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY, business_id INTEGER NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS service_versions (id TEXT PRIMARY KEY, service_id TEXT NOT NULL, version TEXT NOT NULL, price_units TEXT NOT NULL, input_schema TEXT NOT NULL, output_schema TEXT NOT NULL, deadline_seconds INTEGER NOT NULL, created_at TEXT NOT NULL, UNIQUE(service_id, version));
CREATE TABLE IF NOT EXISTS quotes (id TEXT PRIMARY KEY, service_version_id TEXT NOT NULL, payer_address TEXT NOT NULL, terms_hash TEXT NOT NULL, price_units TEXT NOT NULL, expires_at TEXT NOT NULL, chain_id INTEGER NOT NULL, kernel_address TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, quote_id TEXT NOT NULL, wallet_address TEXT NOT NULL, input_digest TEXT NOT NULL, state TEXT NOT NULL, tx_hash TEXT, delivery_digest TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS idempotency_keys (actor TEXT NOT NULL, key TEXT NOT NULL, request_digest TEXT NOT NULL, resource_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(actor, key));
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, order_id TEXT, service_version_id TEXT NOT NULL, state TEXT NOT NULL, input_digest TEXT NOT NULL, output_digest TEXT, lease_owner TEXT, lease_until TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, owner_address TEXT NOT NULL, content_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL, expires_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS obligations_read_model (id TEXT PRIMARY KEY, debtor_business_id INTEGER NOT NULL, creditor_business_id INTEGER NOT NULL, amount_units TEXT NOT NULL, status TEXT NOT NULL, observed_block INTEGER NOT NULL, observed_tx TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chain_events (chain_id INTEGER NOT NULL, contract_address TEXT NOT NULL, tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, block_number INTEGER NOT NULL, block_hash TEXT NOT NULL, event_name TEXT NOT NULL, payload_json TEXT NOT NULL, canonical INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(chain_id, contract_address, tx_hash, log_index));
CREATE TABLE IF NOT EXISTS journal_entries (id TEXT PRIMARY KEY, account TEXT NOT NULL, direction TEXT NOT NULL, amount_units TEXT NOT NULL, category TEXT NOT NULL, source_tx TEXT, source_event TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS decision_records (id TEXT PRIMARY KEY, business_id INTEGER NOT NULL, policy_version TEXT NOT NULL, input_digest TEXT NOT NULL, reason_code TEXT NOT NULL, action_json TEXT NOT NULL, signer TEXT NOT NULL, previous_hash TEXT, record_hash TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS exception_queue (id TEXT PRIMARY KEY, kind TEXT NOT NULL, resource_id TEXT, details_json TEXT NOT NULL, resolved_at TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS orders_wallet_idx ON orders(wallet_address, updated_at DESC);
CREATE INDEX IF NOT EXISTS events_block_idx ON chain_events(block_number);

