-- Migration 0008: Verify v2 Signed Reports, Reuse Commons Pool, and Phase 2 Credit Ledger
-- Zero-log storage policy: raw user API keys and session credentials are NEVER stored or logged.

CREATE TABLE IF NOT EXISTS verify_reports (
  report_id TEXT PRIMARY KEY,
  schema_version TEXT NOT NULL DEFAULT '2.0',
  station_domain TEXT NOT NULL,
  model TEXT NOT NULL,
  canonical_model TEXT NOT NULL,
  canonical_group TEXT NOT NULL DEFAULT 'default',
  protocol TEXT NOT NULL,
  tier TEXT NOT NULL,
  test_mode TEXT NOT NULL DEFAULT 'byok',
  authoritative_level TEXT NOT NULL DEFAULT 'B',
  time_bucket TEXT NOT NULL,
  prompt_seed TEXT NOT NULL,
  model_fingerprint TEXT NOT NULL DEFAULT '',
  final_verdict TEXT NOT NULL,
  auth_score REAL NOT NULL DEFAULT 0,
  iq_score REAL NOT NULL DEFAULT 0,
  overall_score REAL NOT NULL DEFAULT 0,
  actual_fx_cny REAL,
  billing_deviation_pct REAL,
  pool_key TEXT NOT NULL,
  is_public_pool INTEGER NOT NULL DEFAULT 0,
  key_hash_prefix TEXT NOT NULL DEFAULT '',
  ttl_expires_at TEXT NOT NULL,
  report_json TEXT NOT NULL,
  signature_alg TEXT NOT NULL DEFAULT 'none',
  signature_prefix TEXT NOT NULL DEFAULT '',
  signature_value TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_verify_reports_station_model
  ON verify_reports(station_domain, canonical_model, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_verify_reports_pool
  ON verify_reports(pool_key, is_public_pool, ttl_expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_verify_reports_created
  ON verify_reports(created_at DESC);

CREATE TABLE IF NOT EXISTS report_reuse_pool (
  pool_key TEXT PRIMARY KEY,
  report_id TEXT NOT NULL,
  station_domain TEXT NOT NULL,
  canonical_model TEXT NOT NULL,
  canonical_group TEXT NOT NULL DEFAULT 'default',
  protocol TEXT NOT NULL,
  tier TEXT NOT NULL,
  authoritative_level TEXT NOT NULL DEFAULT 'B',
  final_verdict TEXT NOT NULL,
  reuse_count INTEGER NOT NULL DEFAULT 0,
  credits_returned_cny REAL NOT NULL DEFAULT 0,
  max_credits_cny REAL NOT NULL DEFAULT 0,
  invalidated INTEGER NOT NULL DEFAULT 0,
  invalidated_reason TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_report_reuse_pool_lookup
  ON report_reuse_pool(station_domain, canonical_model, canonical_group, protocol, invalidated, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_report_reuse_pool_expires
  ON report_reuse_pool(invalidated, expires_at DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS verify_credit_ledger (
  ledger_id TEXT PRIMARY KEY,
  user_id_hash TEXT NOT NULL,
  event_type TEXT NOT NULL,
  amount_cny REAL NOT NULL,
  balance_after_cny REAL NOT NULL DEFAULT 0,
  reference_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_verify_credit_ledger_user
  ON verify_credit_ledger(user_id_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_verify_credit_ledger_ref
  ON verify_credit_ledger(reference_id);
