CREATE TABLE IF NOT EXISTS commercial_enrollments (
  order_id TEXT PRIMARY KEY,
  owner_address TEXT NOT NULL,
  terms_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS commercial_observations (
  order_id TEXT PRIMARY KEY,
  observed_at INTEGER NOT NULL,
  facts_json TEXT NOT NULL,
  exception TEXT
);
