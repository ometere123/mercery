CREATE TABLE IF NOT EXISTS commercial_runs (
  order_id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  state_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  next_run INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS commercial_runs_due_idx ON commercial_runs(next_run, lease_until);
