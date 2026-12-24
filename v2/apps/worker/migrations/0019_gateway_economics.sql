-- Unified Self-Operated API Gateway Phase 1: Economics, Atomic Orders,
-- Multi-Source Anti-Poison-Pill Circuit Breaker & Free Trial Quota Schema.
-- 100% idempotent on SQLite/D1: pure CREATE TABLE IF NOT EXISTS,
-- CREATE INDEX IF NOT EXISTS, and INSERT OR IGNORE (no ALTER TABLE ADD COLUMN).

CREATE TABLE IF NOT EXISTS gw_model_refs (
  model_id TEXT PRIMARY KEY REFERENCES api_models(id) ON DELETE CASCADE,
  official_output_cny_per_m REAL,
  cache_write_cny_per_m REAL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO gw_model_refs (model_id, official_output_cny_per_m, cache_write_cny_per_m) VALUES
  ('deepseek-v4.1-flash', 2.0, NULL),
  ('claude-sonnet-5-5', 73.0, 4.95),
  ('claude-opus-5-5', 146.0, 9.9),
  ('claude-haiku-5-5', 3.65, 1.375),
  ('gpt-6.2-astra', 233.6, NULL),
  ('gpt-6.1-sol', 58.4, NULL),
  ('gpt-6-astra', 292.0, NULL);

CREATE TABLE IF NOT EXISTS gw_channel_economics (
  channel_id INTEGER PRIMARY KEY REFERENCES api_upstream_channels(id) ON DELETE CASCADE,
  supplier_slug TEXT NOT NULL DEFAULT '',
  quality_tier TEXT NOT NULL DEFAULT 'standard' CHECK (quality_tier IN ('verified', 'standard', 'economy')),
  cost_input_micro INTEGER CHECK (cost_input_micro IS NULL OR cost_input_micro >= 0),
  cost_output_micro INTEGER CHECK (cost_output_micro IS NULL OR cost_output_micro >= 0),
  cost_cache_read_micro INTEGER CHECK (cost_cache_read_micro IS NULL OR cost_cache_read_micro >= 0),
  cost_cache_write_micro INTEGER CHECK (cost_cache_write_micro IS NULL OR cost_cache_write_micro >= 0),
  observed_ttft_ms INTEGER,
  observed_cache_hit_bps INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS gw_key_policies (
  key_id INTEGER PRIMARY KEY REFERENCES api_keys(id) ON DELETE CASCADE,
  routing_profile TEXT NOT NULL DEFAULT 'balanced' CHECK (routing_profile IN ('balanced', 'verified', 'economy', 'stable', 'fast')),
  max_price_multiplier REAL CHECK (max_price_multiplier IS NULL OR max_price_multiplier > 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS gw_orders (
  request_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  key_id INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  routing_profile TEXT NOT NULL DEFAULT 'balanced',
  is_free_trial INTEGER NOT NULL DEFAULT 0 CHECK (is_free_trial IN (0, 1)),
  hold_micro INTEGER NOT NULL DEFAULT 0 CHECK (hold_micro >= 0),
  state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held', 'review', 'settled', 'released')),
  channel_id INTEGER,
  charge_micro INTEGER CHECK (charge_micro IS NULL OR charge_micro >= 0),
  purchase_micro INTEGER CHECK (purchase_micro IS NULL OR purchase_micro >= 0),
  gross_margin_micro INTEGER,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  error_code TEXT,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  settled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_gw_orders_username_created
  ON gw_orders(username, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gw_orders_state_expires
  ON gw_orders(state, expires_at);

CREATE TABLE IF NOT EXISTS gw_attempts (
  request_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  channel_id INTEGER NOT NULL,
  result TEXT NOT NULL,
  http_status INTEGER,
  error_code TEXT,
  ttft_ms INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  purchase_micro INTEGER CHECK (purchase_micro IS NULL OR purchase_micro >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (request_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_gw_attempts_channel_created
  ON gw_attempts(channel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS gw_channel_health_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  protocol TEXT NOT NULL,
  username TEXT NOT NULL,
  ip_cluster TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'attributable_fail', 'client_error')),
  error_code TEXT,
  ttft_ms INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_gw_channel_health_lookup
  ON gw_channel_health_events(channel_id, model_id, protocol, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gw_channel_health_created
  ON gw_channel_health_events(created_at);

CREATE TABLE IF NOT EXISTS gw_circuit_states (
  channel_id INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  protocol TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'closed' CHECK (state IN ('closed', 'open', 'half_open')),
  revision INTEGER NOT NULL DEFAULT 1,
  open_until INTEGER,
  half_open_lease_until INTEGER,
  fail_reason TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, model_id, protocol)
);

CREATE TABLE IF NOT EXISTS gw_free_campaigns (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL,
  display_title TEXT NOT NULL DEFAULT '',
  daily_calls INTEGER NOT NULL CHECK (daily_calls > 0),
  daily_tokens INTEGER NOT NULL CHECK (daily_tokens > 0),
  total_budget_tokens INTEGER NOT NULL CHECK (total_budget_tokens > 0),
  used_tokens INTEGER NOT NULL DEFAULT 0 CHECK (used_tokens >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  starts_at TEXT NOT NULL DEFAULT (datetime('now')),
  ends_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO gw_free_campaigns (
  id, model_id, display_title, daily_calls, daily_tokens, total_budget_tokens, enabled, ends_at
) VALUES (
  'ds_v41_flash_daily',
  'deepseek-v4.1-flash',
  'DeepSeek V4.1 Flash 每日免费试跑',
  30,
  300000,
  500000000,
  1,
  '2027-03-31 23:59:59'
);

CREATE TABLE IF NOT EXISTS gw_free_daily_usage (
  campaign_id TEXT NOT NULL REFERENCES gw_free_campaigns(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  bj_day TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  successes INTEGER NOT NULL DEFAULT 0 CHECK (successes >= 0),
  inflight INTEGER NOT NULL DEFAULT 0 CHECK (inflight >= 0),
  used_tokens INTEGER NOT NULL DEFAULT 0 CHECK (used_tokens >= 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (campaign_id, username, bj_day)
);

CREATE TABLE IF NOT EXISTS gw_free_bonus_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  delta_tokens INTEGER NOT NULL,
  ref_id TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_gw_free_bonus_ledger_user_id
  ON gw_free_bonus_ledger(username, id DESC);
