-- Observation sidecars are independent of price refreshes (stations uses REPLACE).
-- Timestamps are UTC ISO strings. Never persist account identifiers or raw replies.
CREATE TABLE IF NOT EXISTS station_postlogin_l1 (
  domain TEXT PRIMARY KEY,
  auth_state TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type = 'site_self_monitor'),
  concurrency INTEGER,
  usd_to_cny_rate REAL,
  balance_visible INTEGER CHECK (balance_visible IN (0, 1)),
  logged_in_groups_json TEXT NOT NULL CHECK (json_type(logged_in_groups_json) = 'array'),
  shard_id TEXT,
  observed_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS channel_monitors (
  domain TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  primary_model TEXT,
  scope TEXT NOT NULL,
  availability_24h REAL,
  availability_7d REAL,
  primary_latency_ms REAL,
  ping_latency_ms REAL,
  timeline_json TEXT NOT NULL CHECK (json_type(timeline_json) = 'array'),
  observed_at TEXT NOT NULL,
  uptime REAL, -- dimensionless station signal with unknown window, never infer 24h
  status TEXT,
  cache_rate REAL,
  PRIMARY KEY (domain, channel_name)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS spot_verifications (
  domain TEXT NOT NULL,
  group_name TEXT NOT NULL,
  model_slug TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'L3' CHECK (tier = 'L3'),
  iq_score REAL,
  authenticity_score REAL,
  reasoning_tokens INTEGER,
  ttft_ms REAL,
  ok INTEGER CHECK (ok IN (0, 1)),
  passed INTEGER CHECK (passed IN (0, 1)),
  PRIMARY KEY (domain, group_name, model_slug, source_kind, observed_at)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS procurement_ledger (
  run_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  model_slug TEXT NOT NULL,
  group_name TEXT NOT NULL,
  stage TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('L0','L1','L2','L3','L4')),
  samples_20plus_ok INTEGER NOT NULL CHECK (samples_20plus_ok IN (0, 1)),
  receipt_tri_match_ok INTEGER NOT NULL CHECK (receipt_tri_match_ok IN (0, 1)),
  effective_cny_rate REAL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, domain, model_slug, group_name),
  CHECK (tier <> 'L4' OR (samples_20plus_ok = 1 AND receipt_tri_match_ok = 1))
) WITHOUT ROWID;

-- Clustered domain PKs cover L1 and monitor reads, without duplicating timelines.
CREATE INDEX IF NOT EXISTS idx_spot_domain_recent ON spot_verifications
  (domain, observed_at DESC, group_name, model_slug, source_kind, tier, iq_score,
   authenticity_score, reasoning_tokens, ttft_ms, ok, passed);
CREATE INDEX IF NOT EXISTS idx_ledger_domain_recent ON procurement_ledger
  (domain, updated_at DESC, model_slug, group_name, stage, tier, samples_20plus_ok,
   receipt_tri_match_ok, effective_cny_rate, status);
CREATE INDEX IF NOT EXISTS idx_ledger_model_run ON procurement_ledger
  (model_slug, run_id, domain, group_name, stage, tier, samples_20plus_ok,
   receipt_tri_match_ok, effective_cny_rate, status, updated_at);
