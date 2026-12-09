-- Recoverable owner policy approvals. IF NOT EXISTS also supports installations
-- where an earlier local 0004 draft created this table but deployed 0004 did not.
CREATE TABLE IF NOT EXISTS owner_approval_requests (
  id TEXT PRIMARY KEY,
  business_id INTEGER NOT NULL,
  owner_address TEXT NOT NULL,
  requester_address TEXT NOT NULL,
  requester_user_id TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  policy_digest TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  input_payload TEXT,
  reason_code TEXT NOT NULL,
  terms_json TEXT NOT NULL,
  terms_digest TEXT NOT NULL,
  approval_digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','approved')),
  approver_address TEXT,
  approval_signature TEXT,
  approved_at TEXT,
  idempotency_actor TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(business_id,idempotency_actor,idempotency_key)
);
CREATE INDEX IF NOT EXISTS owner_approval_business_status_idx
  ON owner_approval_requests(business_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS owner_approval_terms_digest_idx
  ON owner_approval_requests(business_id,terms_digest,status);
