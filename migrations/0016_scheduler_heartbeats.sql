-- Bounded production scheduler evidence. This records execution metadata only;
-- the chain remains authoritative for all financial state.
CREATE TABLE IF NOT EXISTS scheduler_heartbeats (
  id TEXT PRIMARY KEY,
  cron TEXT NOT NULL,
  scheduled_at INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  runtime_ms INTEGER NOT NULL,
  status TEXT NOT NULL,
  advanced_count INTEGER NOT NULL DEFAULT 0,
  reconciled_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scheduler_heartbeats_scheduled_idx
  ON scheduler_heartbeats(scheduled_at DESC);
