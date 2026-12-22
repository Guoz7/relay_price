-- Isolated Probe Measurements & Revocation Ledger (Stage 2B)
-- Strict source isolation between `merchant_sponsored`, `community_byok`, and `self_paid_blind`.
-- NEVER mixes into `rate:overrides:v1`, `stations`, or ranking scores.
-- Unknown group stays `'unknown'` (NEVER default-filled to `'default'`).

CREATE TABLE IF NOT EXISTS probe_measurements (
  measurement_id TEXT PRIMARY KEY,
  source_event_id TEXT NOT NULL UNIQUE,
  probe_run_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('merchant_sponsored', 'community_byok', 'self_paid_blind')),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('quick_probe', 'deep_probe', 'sponsored_test', 'blind_verify')),
  domain TEXT NOT NULL,
  group_name TEXT NOT NULL DEFAULT 'unknown',
  raw_model TEXT NOT NULL,
  canonical_model TEXT NOT NULL DEFAULT '',
  protocol TEXT NOT NULL CHECK (protocol IN ('openai', 'anthropic', 'gemini', 'other')),
  spec_hash TEXT NOT NULL DEFAULT '',
  billing_unit TEXT NOT NULL DEFAULT 'unknown',
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  http_status INTEGER,
  elapsed_ms INTEGER,
  ttft_ms INTEGER,
  tool_ok INTEGER,
  cache_hit INTEGER,
  failure_code TEXT NOT NULL DEFAULT '',
  consent_version TEXT NOT NULL DEFAULT '',
  submitter_hash TEXT NOT NULL DEFAULT '',
  cluster_hash TEXT NOT NULL DEFAULT '',
  observed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  parser_version TEXT NOT NULL DEFAULT 'v1',
  evidence_ref TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS probe_measurement_revocations (
  revocation_id TEXT PRIMARY KEY,
  measurement_id TEXT NOT NULL REFERENCES probe_measurements(measurement_id),
  reason TEXT NOT NULL DEFAULT 'user_withdrawn',
  actor_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_probe_measurements_domain_source_obs
  ON probe_measurements(domain, source, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_probe_measurements_source_bucket
  ON probe_measurements(source, domain, raw_model, protocol);

CREATE INDEX IF NOT EXISTS idx_probe_revocations_measurement
  ON probe_measurement_revocations(measurement_id);
