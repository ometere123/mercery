-- Serialize every transaction-producing path per operator. A reservation is
-- durable before signing and remains the nonce identity for recovery after an
-- ambiguous broadcast.
CREATE TABLE IF NOT EXISTS operator_nonce_reservations (
  chain_id INTEGER NOT NULL,
  operator_address TEXT NOT NULL,
  nonce INTEGER NOT NULL,
  reservation_id TEXT NOT NULL,
  tx_hash TEXT,
  state TEXT NOT NULL DEFAULT 'reserved',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(chain_id, operator_address, nonce)
);
CREATE INDEX IF NOT EXISTS operator_nonce_reservations_state_idx
  ON operator_nonce_reservations(chain_id, operator_address, state, nonce);
