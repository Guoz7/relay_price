-- Sync Self-Operated API Catalog 1:1 with agentied.top Mainline Flagships (RMB 1:1)
-- Adds long-context tiered pricing (`gw_model_tiers`) for gpt-6.3-astra (>272K) & claude-haiku-5-5 (>100K),
-- expands curated flagship catalog from 7 -> 16 models across DeepSeek / GPT / Claude / Gemini,
-- and syncs supplier-01-core (`https://agentied.top/v1`) model whitelist.
-- 100% idempotent on SQLite/D1.

CREATE TABLE IF NOT EXISTS gw_model_tiers (
  model_id TEXT PRIMARY KEY REFERENCES api_models(id) ON DELETE CASCADE,
  threshold_tokens INTEGER NOT NULL CHECK (threshold_tokens > 0),
  long_input_cny_per_m REAL NOT NULL CHECK (long_input_cny_per_m >= 0),
  long_output_cny_per_m REAL NOT NULL CHECK (long_output_cny_per_m >= 0),
  long_cache_read_cny_per_m REAL,
  long_cache_write_cny_per_m REAL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 1. Upsert all 16 agentied.top mainline flagship models (1:1 CNY per 1M tokens)
INSERT INTO api_models (
  id, display_name, family, protocols_json,
  input_cny_per_m, output_cny_per_m, cache_read_cny_per_m, official_input_cny_per_m,
  context_window, enabled, sort_order, description, updated_at
) VALUES
  -- DeepSeek Family
  ('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 'DeepSeek', '["chat","responses"]', 0.06, 0.24, 0.0012, 1.0, 1000000, 1, 10, '高性价比主力推理与代码模型（含每日免费 30 次）', datetime('now')),
  ('deepseek-v4-pro', 'DeepSeek V4 Pro', 'DeepSeek', '["chat","responses"]', 0.54, 1.62, 0.01215, 4.5, 1048576, 1, 14, 'DeepSeek 旗舰深度推理与复杂工程代码模型', datetime('now')),
  ('deepseek-v3.2', 'DeepSeek V3.2', 'DeepSeek', '["chat","responses"]', 0.15, 0.227, 0.015, 2.0, 163840, 1, 18, '极低成本高速对话、批处理与 Agent 工具调用主力', datetime('now')),

  -- GPT / Astra & Sol Family (GPT-6.3 Astra flagship lead)
  ('gpt-6.3-astra', 'GPT-6.3 Astra', 'GPT', '["responses","chat"]', 0.80, 4.00, 0.04, 58.4, 1050000, 1, 20, 'OpenAI 最新旗舰推理与 Codex CLI 编程王牌（≤272K 特惠分档）', datetime('now')),
  ('gpt-6.2-astra', 'GPT-6.2 Astra', 'GPT', '["responses","chat"]', 1.76, 8.80, 0.176, 58.4, 1050000, 1, 24, 'Codex CLI 与深度代码架构推理稳定主力', datetime('now')),
  ('gpt-6.2-sol', 'GPT-6.2 Sol', 'GPT', '["responses","chat"]', 0.45, 2.25, 0.045, 14.6, 1050000, 1, 26, '新一代高性价比 Codex 编程与高频 Agent 主力', datetime('now')),
  ('gpt-6.1-sol', 'GPT-6.1 Sol', 'GPT', '["responses","chat"]', 0.45, 2.25, 0.045, 14.6, 1050000, 1, 28, '均衡速度与成本的全能日常主力', datetime('now')),
  ('gpt-6-astra', 'GPT-6 Astra', 'GPT', '["responses","chat"]', 2.20, 11.00, 0.22, 73.0, 1050000, 1, 30, '通用稳定的 GPT-6 标准旗舰线', datetime('now')),

  -- Claude Family (5.6 Sonnet/Opus + Fable 5.2 at-cost + 5.5)
  ('claude-sonnet-5-6', 'Claude Sonnet 5.6', 'Claude', '["messages","chat"]', 3.96, 19.80, 0.396, 14.6, 1000000, 1, 40, '最新一代 Claude Code 编程与长程 Agent 首选旗舰', datetime('now')),
  ('claude-opus-5-6', 'Claude Opus 5.6', 'Claude', '["messages","chat"]', 7.92, 39.60, 0.396, 29.2, 1000000, 1, 42, '最新一代大型系统架构与重度推理旗舰', datetime('now')),
  ('claude-fable-5-2', 'Claude Fable 5.2', 'Claude', '["messages","chat"]', 6.40, 32.00, 0.16, 58.4, 1000000, 1, 44, '超复杂科研与深度逻辑旗舰（成本价 1:1 直供）', datetime('now')),
  ('claude-sonnet-5-5', 'Claude Sonnet 5.5', 'Claude', '["messages","chat"]', 3.96, 19.80, 0.396, 14.6, 1000000, 1, 46, '成熟稳定的 Claude Code 编程与工具调用主力', datetime('now')),
  ('claude-opus-5-5', 'Claude Opus 5.5', 'Claude', '["messages","chat"]', 7.92, 39.60, 0.396, 29.2, 1000000, 1, 48, '复杂架构审阅与深度推理经典旗舰', datetime('now')),
  ('claude-haiku-5-5', 'Claude Haiku 5.5', 'Claude', '["messages","chat"]', 0.198, 0.99, NULL, 0.73, 1000000, 1, 50, '毫秒级低延迟子代理与高频轻任务模型（≤100K 超低价）', datetime('now')),

  -- Gemini 4 Family (gemini-4-carbon pre-configured enabled=0 while upstream Channel 143 Carbon pool returns 404; gemini-4-neon & gemini-4-hydrogen verified 200 OK)
  ('gemini-4-carbon', 'Gemini 4 Carbon', 'Gemini', '["chat"]', 1.68, 8.40, 0.084, 26.68, 1048576, 0, 60, 'Google 1M 超长上下文多模态与全局代码库分析旗舰', datetime('now')),
  ('gemini-4-neon', 'Gemini 4 Neon', 'Gemini', '["chat"]', 1.26, 6.30, 0.063, 20.01, 1048576, 1, 62, '高吞吐 1M 长上下文推理与多模态均衡旗舰', datetime('now')),
  ('gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'Gemini', '["chat"]', 0.63, 3.15, 0.0315, 10.005, 1048576, 1, 64, 'Google 1M 超长上下文高速多模态与大型代码库检索主力', datetime('now'))
ON CONFLICT(id) DO UPDATE SET
  display_name = excluded.display_name,
  family = excluded.family,
  protocols_json = excluded.protocols_json,
  input_cny_per_m = excluded.input_cny_per_m,
  output_cny_per_m = excluded.output_cny_per_m,
  cache_read_cny_per_m = excluded.cache_read_cny_per_m,
  official_input_cny_per_m = excluded.official_input_cny_per_m,
  context_window = excluded.context_window,
  enabled = excluded.enabled,
  sort_order = excluded.sort_order,
  description = excluded.description,
  updated_at = datetime('now');

-- 2. Upsert official output benchmark & cache-write rates (`gw_model_refs`)
INSERT INTO gw_model_refs (model_id, official_output_cny_per_m, cache_write_cny_per_m, updated_at) VALUES
  ('deepseek-v4.1-flash', 4.0, 0.06, datetime('now')),
  ('deepseek-v4-pro', 13.5, NULL, datetime('now')),
  ('deepseek-v3.2', 3.0, 0.15, datetime('now')),
  ('gpt-6.3-astra', 292.0, 1.00, datetime('now')),
  ('gpt-6.2-astra', 292.0, NULL, datetime('now')),
  ('gpt-6.2-sol', 73.0, NULL, datetime('now')),
  ('gpt-6.1-sol', 73.0, NULL, datetime('now')),
  ('gpt-6-astra', 365.0, NULL, datetime('now')),
  ('claude-sonnet-5-6', 73.0, 4.95, datetime('now')),
  ('claude-opus-5-6', 146.0, 9.90, datetime('now')),
  ('claude-fable-5-2', 292.0, 8.00, datetime('now')),
  ('claude-sonnet-5-5', 73.0, 4.95, datetime('now')),
  ('claude-opus-5-5', 146.0, 9.90, datetime('now')),
  ('claude-haiku-5-5', 3.65, NULL, datetime('now')),
  ('gemini-4-carbon', 133.4, NULL, datetime('now')),
  ('gemini-4-neon', 100.05, NULL, datetime('now')),
  ('gemini-4-hydrogen', 50.025, NULL, datetime('now'))
ON CONFLICT(model_id) DO UPDATE SET
  official_output_cny_per_m = excluded.official_output_cny_per_m,
  cache_write_cny_per_m = excluded.cache_write_cny_per_m,
  updated_at = datetime('now');

-- 3. Upsert exact agentied.top long-context tiers (`gw_model_tiers`)
INSERT INTO gw_model_tiers (
  model_id, threshold_tokens,
  long_input_cny_per_m, long_output_cny_per_m, long_cache_read_cny_per_m, long_cache_write_cny_per_m,
  updated_at
) VALUES
  ('gpt-6.3-astra', 272000, 1.60, 6.00, 0.08, 2.00, datetime('now')),
  ('claude-haiku-5-5', 100000, 0.99, 4.95, NULL, NULL, datetime('now'))
ON CONFLICT(model_id) DO UPDATE SET
  threshold_tokens = excluded.threshold_tokens,
  long_input_cny_per_m = excluded.long_input_cny_per_m,
  long_output_cny_per_m = excluded.long_output_cny_per_m,
  long_cache_read_cny_per_m = excluded.long_cache_read_cny_per_m,
  long_cache_write_cny_per_m = excluded.long_cache_write_cny_per_m,
  updated_at = datetime('now');

-- 4. Expand agentied.top upstream channel (`supplier-01-core`) whitelist to all synced models
UPDATE api_upstream_channels
SET models_json = '["deepseek-v4.1-flash","deepseek-v4-pro","deepseek-v3.2","gpt-6.3-astra","gpt-6.2-astra","gpt-6.2-sol","gpt-6.1-sol","gpt-6-astra","claude-sonnet-5-6","claude-opus-5-6","claude-fable-5-2","claude-sonnet-5-5","claude-opus-5-5","claude-haiku-5-5","gemini-4-neon","gemini-4-hydrogen","gemini-4-carbon"]',
    updated_at = datetime('now')
WHERE base_url = 'https://agentied.top/v1';
