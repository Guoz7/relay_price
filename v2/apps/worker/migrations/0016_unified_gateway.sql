-- Unified Self-Operated API Gateway & Multi-Supplier Routing Schema
-- All monetary amounts are stored in exact integer micro_cny (1 CNY = 1,000,000 micro_cny).
-- 100% idempotent: safe to re-apply multiple times.

CREATE TABLE IF NOT EXISTS api_wallets (
  username TEXT PRIMARY KEY,
  balance_micro INTEGER NOT NULL DEFAULT 0 CHECK (balance_micro >= 0),
  used_micro INTEGER NOT NULL DEFAULT 0 CHECK (used_micro >= 0),
  total_recharged_micro INTEGER NOT NULL DEFAULT 0 CHECK (total_recharged_micro >= 0),
  request_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'revoked')),
  unlimited_quota INTEGER NOT NULL DEFAULT 1 CHECK (unlimited_quota IN (0, 1)),
  quota_limit_micro INTEGER NOT NULL DEFAULT 0 CHECK (quota_limit_micro >= 0),
  used_micro INTEGER NOT NULL DEFAULT 0 CHECK (used_micro >= 0),
  allowed_models_json TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_api_keys_username_status
  ON api_keys(username, status);

CREATE TABLE IF NOT EXISTS api_redemption_codes (
  code_hash TEXT PRIMARY KEY,
  code_hint TEXT NOT NULL,
  amount_micro INTEGER NOT NULL CHECK (amount_micro > 0),
  batch_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'redeemed', 'revoked')),
  redeemed_by TEXT,
  redeemed_at TEXT,
  expires_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_api_redemption_codes_status_created
  ON api_redemption_codes(status, created_at);

CREATE TABLE IF NOT EXISTS api_wallet_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('redeem', 'online_pay', 'admin_credit', 'admin_debit', 'usage_hold', 'usage_settle', 'usage_refund')),
  delta_micro INTEGER NOT NULL,
  balance_after_micro INTEGER NOT NULL,
  ref_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_api_wallet_ledger_username_id
  ON api_wallet_ledger(username, id DESC);

CREATE TABLE IF NOT EXISTS api_models (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  family TEXT NOT NULL CHECK (family IN ('DeepSeek', 'Claude', 'GPT', 'Gemini', 'Other')),
  protocols_json TEXT NOT NULL DEFAULT '["chat"]',
  input_cny_per_m REAL NOT NULL CHECK (input_cny_per_m >= 0),
  output_cny_per_m REAL NOT NULL CHECK (output_cny_per_m >= 0),
  cache_read_cny_per_m REAL,
  official_input_cny_per_m REAL,
  context_window INTEGER NOT NULL DEFAULT 128000,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 100,
  description TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS api_upstream_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  base_url TEXT NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'openai' CHECK (protocol IN ('openai', 'anthropic', 'both')),
  api_key_enc TEXT NOT NULL,
  models_json TEXT NOT NULL DEFAULT '[]',
  model_mapping_json TEXT NOT NULL DEFAULT '{}',
  priority INTEGER NOT NULL DEFAULT 10,
  weight INTEGER NOT NULL DEFAULT 100 CHECK (weight > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'degraded')),
  timeout_ms INTEGER NOT NULL DEFAULT 60000,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  last_error_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_api_upstream_channels_status_priority
  ON api_upstream_channels(status, priority ASC, id ASC);

CREATE TABLE IF NOT EXISTS api_usage_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  key_id INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  channel_id INTEGER,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micro INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER NOT NULL DEFAULT 200,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_api_usage_logs_username_id
  ON api_usage_logs(username, id DESC);

-- Seed 7 curated flagship models (DeepSeek + Claude + GPT)
INSERT OR IGNORE INTO api_models (
  id, display_name, family, protocols_json,
  input_cny_per_m, output_cny_per_m, cache_read_cny_per_m, official_input_cny_per_m,
  context_window, enabled, sort_order, description
) VALUES
  (
    'deepseek-v4.1-flash',
    'DeepSeek V4.1 Flash',
    'DeepSeek',
    '["chat","responses"]',
    0.0876,
    0.3504,
    0.0023,
    1.0,
    128000,
    1,
    10,
    '高性价比主力推理与代码模型'
  ),
  (
    'claude-sonnet-5-5',
    'Claude Sonnet 5.5',
    'Claude',
    '["messages","chat"]',
    3.96,
    19.8,
    0.396,
    21.9,
    200000,
    1,
    20,
    'Claude Code 编程与 Agent 首选'
  ),
  (
    'claude-opus-5-5',
    'Claude Opus 5.5',
    'Claude',
    '["messages","chat"]',
    7.92,
    39.6,
    0.792,
    36.5,
    200000,
    1,
    25,
    '复杂架构与深度推理旗舰'
  ),
  (
    'claude-haiku-5-5',
    'Claude Haiku 5.5',
    'Claude',
    '["messages","chat"]',
    1.1,
    5.5,
    0.11,
    7.3,
    200000,
    1,
    28,
    '低延迟轻量任务与高频调用'
  ),
  (
    'gpt-6.2-astra',
    'GPT-6.2 Astra',
    'GPT',
    '["responses","chat"]',
    2.2,
    11.0,
    0.22,
    18.25,
    256000,
    1,
    30,
    'Codex CLI 与深度代码推理主力'
  ),
  (
    'gpt-6.1-sol',
    'GPT-6.1 Sol',
    'GPT',
    '["responses","chat"]',
    0.45,
    2.25,
    0.045,
    13.4,
    256000,
    1,
    35,
    '均衡速度与成本的日常主力'
  ),
  (
    'gpt-6-astra',
    'GPT-6 Astra',
    'GPT',
    '["responses","chat"]',
    2.2,
    11.0,
    0.22,
    18.25,
    256000,
    1,
    38,
    '稳定通用的 GPT-6 标准线'
  );
