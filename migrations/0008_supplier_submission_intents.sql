CREATE TABLE supplier_submission_intents (
  chain_id INTEGER NOT NULL,
  kernel TEXT NOT NULL,
  business_id INTEGER NOT NULL,
  proposal_key TEXT NOT NULL,
  purchase_id TEXT NOT NULL,
  terms_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (chain_id, kernel, business_id, proposal_key),
  UNIQUE (chain_id, kernel, purchase_id)
);
