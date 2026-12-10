CREATE TABLE external_service_versions (
  chain_id INTEGER NOT NULL,
  kernel TEXT NOT NULL,
  service_id TEXT NOT NULL,
  business_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  version TEXT NOT NULL,
  manifest TEXT NOT NULL,
  published_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (chain_id,kernel,service_id),
  UNIQUE (chain_id,kernel,business_id,slug,version)
);

CREATE INDEX external_service_discovery ON external_service_versions(chain_id,kernel,business_id,service_id);

CREATE TABLE external_service_deliveries (
  chain_id INTEGER NOT NULL,
  kernel TEXT NOT NULL,
  purchase_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  debtor_business_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL,
  output_hash TEXT NOT NULL,
  transaction_hash TEXT,
  PRIMARY KEY (chain_id,kernel,purchase_id),
  FOREIGN KEY (chain_id,kernel,service_id) REFERENCES external_service_versions(chain_id,kernel,service_id)
);
