-- 0023: Minimal Self-Operated API Partner Attribution & Per-Model Commission Tiers
-- Strictly isolated to /api explicit new-user registration confirmation (NEVER applied to / public leaderboard).
-- 100% idempotent on SQLite & Cloudflare D1.

CREATE TABLE IF NOT EXISTS gw_partners (
  code TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  channel_type TEXT NOT NULL DEFAULT 'x_twitter',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'revoked')),
  attribution_window_days INTEGER NOT NULL DEFAULT 180 CHECK (attribution_window_days > 0 AND attribution_window_days <= 365),
  expires_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS gw_partner_attributions (
  username TEXT PRIMARY KEY CHECK (username = lower(username)),
  canonical_email TEXT NOT NULL DEFAULT '',
  partner_code TEXT NOT NULL REFERENCES gw_partners(code),
  confirmed_explicitly INTEGER NOT NULL DEFAULT 1 CHECK (confirmed_explicitly = 1),
  source_path TEXT NOT NULL DEFAULT '/api',
  entry_mode TEXT NOT NULL DEFAULT 'link' CHECK (entry_mode IN ('link', 'manual_code')),
  bound_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_gw_partner_attributions_partner
  ON gw_partner_attributions(partner_code, bound_at DESC);

CREATE INDEX IF NOT EXISTS idx_gw_partner_attributions_canonical
  ON gw_partner_attributions(canonical_email);

CREATE TABLE IF NOT EXISTS gw_model_commission_tiers (
  model_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('high', 'mid', 'thin', 'excluded')),
  commission_bps INTEGER NOT NULL CHECK (commission_bps >= 0 AND commission_bps <= 3000),
  note TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed margin-safe per-model commission tiers (bps: 1200 = 12%, 1000 = 10%, 500 = 5%, 200 = 2%, 0 = excluded)
INSERT OR IGNORE INTO gw_model_commission_tiers (model_id, tier, commission_bps, note) VALUES
  -- High-margin core lines (DeepSeek 10% / CN flagships & Gemini 12%, leaves >=10% net buffer after 3% payment fee)
  ('deepseek-v4.1-flash', 'high', 1000, 'DeepSeek 主力线（25%毛利扣通道费安全上限 10%）'),
  ('deepseek-v4-pro', 'high', 1000, 'DeepSeek 主力线'),
  ('deepseek-v4.1-flash-1214', 'high', 1000, 'DeepSeek 主力线'),
  ('deepseek-v3.2', 'high', 1000, 'DeepSeek 主力线'),
  ('qwen4-max', 'high', 1200, '国产旗舰高毛利线'),
  ('qwen3.8-max', 'high', 1200, '国产旗舰高毛利线'),
  ('qwen3.8-flash', 'high', 1200, '国产旗舰高毛利线'),
  ('glm-5.4', 'high', 1200, '国产旗舰高毛利线'),
  ('glm-5.3', 'high', 1200, '国产旗舰高毛利线'),
  ('glm-5.3-flash', 'high', 1200, '国产旗舰高毛利线'),
  ('kimi-k3.1-pro', 'high', 1200, '国产旗舰高毛利线'),
  ('kimi-k2.7-code', 'high', 1200, '国产旗舰高毛利线'),
  ('kimi-k3.2-flash', 'high', 1200, '国产旗舰高毛利线'),
  ('minimax-m4', 'high', 1200, '国产旗舰高毛利线'),
  ('minimax-m3.1-flash', 'high', 1200, '国产旗舰高毛利线'),
  ('mimo-v2.6-pro', 'high', 1200, '国产旗舰高毛利线'),
  ('hy4', 'high', 1200, '国产旗舰高毛利线'),
  ('gemini-4-neon', 'high', 1200, 'Gemini 主力线'),
  ('gemini-4-hydrogen', 'high', 1200, 'Gemini 主力线'),

  -- Mid-margin lines (GPT Pro / Sol / Astra — capped at 5% until per-model upstream cost verified)
  ('gpt-6.3-astra', 'mid', 500, 'GPT 中毛利线（防低价倒挂保守上限 5%）'),
  ('gpt-6.2-astra', 'mid', 500, 'GPT 中毛利线'),
  ('gpt-6.2-sol', 'mid', 500, 'GPT 中毛利线'),
  ('gpt-6.1-sol', 'mid', 500, 'GPT 中毛利线'),
  ('gpt-6-astra', 'mid', 500, 'GPT 中毛利线'),
  ('gpt-6-sol', 'mid', 500, 'GPT 中毛利线'),
  ('gpt-5.6-sol', 'mid', 500, 'GPT 中毛利线'),
  ('gpt-5.6-terra', 'mid', 500, 'GPT 中毛利线'),

  -- Thin-margin lines (Claude regular official channels)
  ('claude-sonnet-5-6', 'thin', 200, 'Claude 薄利官线，防倒挂上限 2%'),
  ('claude-opus-5-6', 'thin', 200, 'Claude 薄利官线，防倒挂上限 2%'),
  ('claude-sonnet-5-5', 'thin', 200, 'Claude 薄利官线，防倒挂上限 2%'),
  ('claude-opus-5-5', 'thin', 200, 'Claude 薄利官线，防倒挂上限 2%'),
  ('claude-sonnet-5', 'thin', 200, 'Claude 薄利官线，防倒挂上限 2%'),
  ('claude-opus-5', 'thin', 200, 'Claude 薄利官线，防倒挂上限 2%'),
  ('claude-haiku-5-5', 'thin', 200, 'Claude 薄利官线，防倒挂上限 2%'),

  -- Excluded zero-margin / cost-price direct supply lines
  ('claude-fable-5-2', 'excluded', 0, '成本价 1:1 直供型号，不参与推广分佣');
