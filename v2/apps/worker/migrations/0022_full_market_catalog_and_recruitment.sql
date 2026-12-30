-- 0021: Full Mainstream Market Catalog (35 Verified Live + 17 Upstream Supplier Recruitment)
-- + Calibrated Anthropic Official Reference Prices + Historical 403 Health Event Classification Fix
-- 100% idempotent on SQLite & Cloudflare D1 (respects api_models family CHECK constraint via gw_model_supply.vendor_family).

CREATE TABLE IF NOT EXISTS gw_model_supply (
  model_id TEXT PRIMARY KEY REFERENCES api_models(id) ON DELETE CASCADE,
  vendor_family TEXT NOT NULL DEFAULT 'Other',
  supply_status TEXT NOT NULL DEFAULT 'available' CHECK (supply_status IN ('available', 'recruiting')),
  recruit_note TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 1. Fix historical pre-patch client media/attachment 403s that were logged as attributable_fail before classifier fix
UPDATE gw_channel_health_events
SET outcome = 'client_error',
    error_code = 'bad_request_403'
WHERE outcome = 'attributable_fail'
  AND error_code = 'upstream_403'
  AND created_at < 1798318000000;

-- Clean pre-default-group test failures on gpt-6.1-sol prior to Token 3591 group='default' fix
DELETE FROM gw_channel_health_events
WHERE model_id = 'gpt-6.1-sol'
  AND outcome = 'attributable_fail'
  AND created_at < 1798318000000;

-- 2. Upsert all 52 mainstream market models into api_models
-- (35 enabled=1 verified 200 OK on agentied.top default group; 17 enabled=0 recruiting upstream direct suppliers)
-- Note: api_models.family uses ('DeepSeek','Claude','GPT','Gemini','Other') per 0016 CHECK constraint;
-- exact display vendor family ('Qwen','GLM','Kimi','MiniMax','Grok','Doubao','Llama','Mistral') lives in gw_model_supply.
INSERT INTO api_models (
  id, display_name, family, protocols_json,
  input_cny_per_m, output_cny_per_m, cache_read_cny_per_m, official_input_cny_per_m,
  context_window, enabled, sort_order, description, updated_at
) VALUES
  -- ==================== LIVE AVAILABLE (35 MODELS, VERIFIED 200 OK) ====================
  -- DeepSeek (4 live)
  ('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 'DeepSeek', '["chat","responses"]', 0.06, 0.24, 0.0012, 1.0, 1000000, 1, 10, '高性价比主力推理与代码模型（含每日免费 30 次）', datetime('now')),
  ('deepseek-v4-pro', 'DeepSeek V4 Pro', 'DeepSeek', '["chat","responses"]', 0.54, 1.62, 0.01215, 4.5, 1048576, 1, 12, 'DeepSeek 旗舰深度推理与复杂工程架构模型', datetime('now')),
  ('deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash 1214', 'DeepSeek', '["chat","responses"]', 0.10, 0.40, 0.002, 1.0, 1000000, 1, 14, '全天一口价高稳双车道主力版本（9 路容灾）', datetime('now')),
  ('deepseek-v3.2', 'DeepSeek V3.2', 'DeepSeek', '["chat","responses"]', 0.15, 0.227, 0.015, 2.0, 163840, 1, 16, '极低成本高速对话、批处理与 Agent 工具调用主力', datetime('now')),

  -- GPT / Astra & Sol (8 live)
  ('gpt-6.3-astra', 'GPT-6.3 Astra', 'GPT', '["responses","chat"]', 0.80, 4.00, 0.04, 58.4, 1050000, 1, 20, 'OpenAI 最新旗舰推理与 Codex CLI 编程王牌（≤272K 特惠分档）', datetime('now')),
  ('gpt-6.2-astra', 'GPT-6.2 Astra', 'GPT', '["responses","chat"]', 1.76, 8.80, 0.176, 58.4, 1050000, 1, 22, 'Codex CLI 与深度代码架构推理稳定主力', datetime('now')),
  ('gpt-6.2-sol', 'GPT-6.2 Sol', 'GPT', '["responses","chat"]', 0.45, 2.25, 0.045, 14.6, 1050000, 1, 24, '新一代高性价比 Codex 编程与高频 Agent 主力', datetime('now')),
  ('gpt-6.1-sol', 'GPT-6.1 Sol', 'GPT', '["responses","chat"]', 0.45, 2.25, 0.045, 14.6, 1050000, 1, 26, '均衡速度与成本的全能日常主力（5 路容灾）', datetime('now')),
  ('gpt-6-astra', 'GPT-6 Astra', 'GPT', '["responses","chat"]', 2.20, 11.00, 0.22, 73.0, 1050000, 1, 28, '通用稳定的 GPT-6 标准旗舰线', datetime('now')),
  ('gpt-6-sol', 'GPT-6 Sol', 'GPT', '["responses","chat"]', 0.45, 2.25, 0.045, 14.6, 1050000, 1, 30, '高频工具调用与低延迟代码补全主力', datetime('now')),
  ('gpt-5.6-sol', 'GPT-5.6 Sol', 'GPT', '["responses","chat"]', 1.10, 6.60, 0.11, 33.35, 400000, 1, 32, '成熟稳定的生产级代码与结构化输出模型', datetime('now')),
  ('gpt-5.6-terra', 'GPT-5.6 Terra', 'GPT', '["responses","chat"]', 0.45, 2.70, 0.045, 13.34, 400000, 1, 34, '轻量高速批处理与工作流编排高性价比型号', datetime('now')),

  -- Claude (8 live — calibrated official Anthropic USD*7.3 benchmarks: Sonnet ¥21.9/¥109.5, Opus 5.5/5.6 ¥36.5/¥182.5, Opus 5 ¥109.5/¥547.5, Haiku ¥7.3/¥36.5)
  ('claude-sonnet-5-6', 'Claude Sonnet 5.6', 'Claude', '["messages","chat"]', 3.96, 19.80, 0.396, 21.9, 1000000, 1, 40, '原生满血官线 · 最新一代 Claude Code 编程与长程 Agent 首选', datetime('now')),
  ('claude-opus-5-6', 'Claude Opus 5.6', 'Claude', '["messages","chat"]', 7.92, 39.60, 0.396, 36.5, 1000000, 1, 42, '原生满血官线 · 最新一代大型系统架构与重度推理旗舰', datetime('now')),
  ('claude-fable-5-2', 'Claude Fable 5.2', 'Claude', '["messages","chat"]', 6.40, 32.00, 0.16, 58.4, 1000000, 1, 44, '超复杂科研与深度逻辑旗舰（成本价 1:1 直供）', datetime('now')),
  ('claude-sonnet-5-5', 'Claude Sonnet 5.5', 'Claude', '["messages","chat"]', 3.96, 19.80, 0.396, 21.9, 1000000, 1, 46, '原生满血官线 · 5 路主备容灾的 Claude Code 稳定主力', datetime('now')),
  ('claude-opus-5-5', 'Claude Opus 5.5', 'Claude', '["messages","chat"]', 7.92, 39.60, 0.396, 36.5, 1000000, 1, 48, '原生满血官线 · 复杂架构审阅与深度推理经典旗舰', datetime('now')),
  ('claude-sonnet-5', 'Claude Sonnet 5', 'Claude', '["messages","chat"]', 3.96, 19.80, 0.396, 21.9, 1000000, 1, 50, '原生满血官线 · 跨语言工程开发与长上下文稳定型号', datetime('now')),
  ('claude-opus-5', 'Claude Opus 5', 'Claude', '["messages","chat"]', 9.90, 49.50, 0.99, 109.5, 1000000, 1, 52, '原生满血官线 · 高精度审校与长文分析旗舰', datetime('now')),
  ('claude-haiku-5-5', 'Claude Haiku 5.5', 'Claude', '["messages","chat"]', 0.198, 0.99, NULL, 7.3, 1000000, 1, 54, '毫秒级低延迟子代理与高频轻任务模型（≤100K 超低价）', datetime('now')),

  -- Gemini (2 live)
  ('gemini-4-neon', 'Gemini 4 Neon', 'Gemini', '["chat"]', 1.26, 6.30, 0.063, 20.01, 1048576, 1, 60, 'Google 1M 超长上下文推理与多模态均衡旗舰', datetime('now')),
  ('gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'Gemini', '["chat"]', 0.63, 3.15, 0.0315, 10.005, 1048576, 1, 62, 'Google 1M 超长上下文高速多模态与大型代码库检索主力', datetime('now')),

  -- Qwen 千问 (3 live)
  ('qwen4-max', 'Qwen 4 Max', 'Other', '["chat"]', 1.10, 3.30, 0.055, 10.0, 1000000, 1, 70, '阿里通义最新旗舰推理与中文复杂企业业务模型', datetime('now')),
  ('qwen3.8-max', 'Qwen 3.8 Max', 'Other', '["chat"]', 1.32, 3.96, 0.165, 12.0, 1000000, 1, 72, '高稳长上下文企业知识库与代码生成旗舰', datetime('now')),
  ('qwen3.8-flash', 'Qwen 3.8 Flash', 'Other', '["chat"]', 0.115, 0.35, 0.014, 0.8, 1000000, 1, 74, '超低成本高并发中文客服、摘要与批处理主力', datetime('now')),

  -- GLM 智谱 (3 live)
  ('glm-5.4', 'GLM-5.4', 'Other', '["chat"]', 1.10, 3.30, 0.275, 8.0, 200000, 1, 80, '智谱最新旗舰工程推理与多步 Agent 编排模型', datetime('now')),
  ('glm-5.3', 'GLM-5.3', 'Other', '["chat"]', 0.88, 3.08, 0.22, 8.0, 200000, 1, 82, '4 路主备容灾的高性价比中文推理与工具调用主力', datetime('now')),
  ('glm-5.3-flash', 'GLM-5.3 Flash', 'Other', '["chat"]', 0.088, 0.308, 0.0253, 0.8, 200000, 1, 84, '分毫级高吞吐数据清洗、分类与轻量对话主力', datetime('now')),

  -- Kimi 月之暗面 (3 live)
  ('kimi-k3.1-pro', 'Kimi K3.1 Pro', 'Other', '["chat"]', 1.365, 7.14, 0.1365, 13.0, 256000, 1, 90, '月之暗面旗舰深度长文分析与复杂逻辑推理模型', datetime('now')),
  ('kimi-k2.7-code', 'Kimi K2.7 Code', 'Other', '["chat"]', 0.715, 2.97, 0.143, 6.5, 256000, 1, 92, '专为代码库重构、终端 Agent 与工程检索优化的编程主力', datetime('now')),
  ('kimi-k3.2-flash', 'Kimi K3.2 Flash', 'Other', '["chat"]', 0.16, 0.64, 0.0032, 2.0, 256000, 1, 94, '高速长上下文阅读理解与缓存特惠轻量主力', datetime('now')),

  -- MiniMax (2 live)
  ('minimax-m4', 'MiniMax M4', 'Other', '["chat"]', 0.60, 2.40, 0.048, 5.0, 1000000, 1, 100, '百万上下文高拟人对话、创意写作与角色 Agent 旗舰', datetime('now')),
  ('minimax-m3.1-flash', 'MiniMax M3.1 Flash', 'Other', '["chat"]', 0.11, 0.44, 0.011, 1.0, 1000000, 1, 102, '极速低成本百万长文摘要与高频陪伴对话主力', datetime('now')),

  -- 国产精选 MiMo & Hunyuan (2 live)
  ('mimo-v2.6-pro', 'MiMo V2.6 Pro', 'Other', '["chat"]', 0.33, 0.66, 0.0, 3.0, 256000, 1, 110, '高性价比数学逻辑与结构化代码推理模型', datetime('now')),
  ('hy4', 'Hunyuan 4 (腾讯混元)', 'Other', '["chat"]', 0.66, 1.98, 0.033, 4.0, 256000, 1, 112, '腾讯混元旗舰中文企业办公、长文写作与检索模型', datetime('now')),

  -- ==================== RECRUITING UPSTREAM SUPPLIERS (17 MODELS, enabled=0) ====================
  -- Grok xAI (3 recruiting)
  ('grok-4.7', 'Grok 4.7', 'Other', '["chat","responses"]', 0.0, 0.0, NULL, 13.34, 256000, 0, 200, 'xAI 最新实时推理与代码旗舰（源头通道招募中，暂未开放调用）', datetime('now')),
  ('grok-4.6', 'Grok 4.6', 'Other', '["chat","responses"]', 0.0, 0.0, NULL, 13.34, 256000, 0, 202, 'xAI 高并发通用推理旗舰（源头通道招募中，暂未开放调用）', datetime('now')),
  ('grok-4.5', 'Grok 4.5', 'Other', '["chat"]', 0.0, 0.0, NULL, 13.34, 256000, 0, 204, 'xAI 经典主力推理模型（源头通道招募中，暂未开放调用）', datetime('now')),

  -- Gemini 缺量高热旗舰 (4 recruiting)
  ('gemini-4-carbon', 'Gemini 4 Carbon', 'Gemini', '["chat"]', 1.68, 8.40, 0.084, 26.68, 1048576, 0, 210, 'Google 1M 超长上下文多模态王牌（源头号池扩充招商中，暂未开放）', datetime('now')),
  ('gemini-4-argon', 'Gemini 4 Argon', 'Gemini', '["chat"]', 0.0, 0.0, NULL, 26.68, 1048576, 0, 212, 'Google 1M 深度科研与全局代码库旗舰（源头号池招募中，暂未开放）', datetime('now')),
  ('gemini-3.8-flash', 'Gemini 3.8 Flash', 'Gemini', '["chat"]', 0.0, 0.0, NULL, 5.0025, 1048576, 0, 214, '高频多模态轻量主力（寻纯按量 Token 源头直供，暂未开放）', datetime('now')),
  ('gemini-3.1-pro-preview', 'Gemini 3.1 Pro', 'Gemini', '["chat"]', 0.0, 0.0, NULL, 13.34, 1048576, 0, 216, '企业级多模态长文档分析模型（寻 Vertex 源头供货，暂未开放）', datetime('now')),

  -- Kimi / Qwen / GLM / MiniMax 缺口热门型号 (4 recruiting)
  ('kimi-k3', 'Kimi K3', 'Other', '["chat"]', 0.0, 0.0, NULL, 20.0, 256000, 0, 220, '全网超 4,000 站收录高热型号（寻月之暗面企业折扣源头，暂未开放）', datetime('now')),
  ('qwen3.7-plus', 'Qwen 3.7 Plus', 'Other', '["chat"]', 0.0, 0.0, NULL, 2.4, 1000000, 0, 222, '通义均衡成本与长文主力（寻百炼大客户源头直供，暂未开放）', datetime('now')),
  ('glm-5', 'GLM-5', 'Other', '["chat"]', 0.0, 0.0, NULL, 4.0, 200000, 0, 224, '智谱通用对话与工具调用标准线（寻大客户低折源头，暂未开放）', datetime('now')),
  ('minimax-m2.7', 'MiniMax M2.7', 'Other', '["chat"]', 0.0, 0.0, NULL, 2.1, 1000000, 0, 226, '长文本陪伴与工作流模型（寻 MiniMax 企业直连源头，暂未开放）', datetime('now')),

  -- Doubao 字节豆包 / Step / Llama / Mistral / Embedding (6 recruiting)
  ('doubao-seed-2-1-pro-260628', 'Doubao Seed 2.1 Pro', 'Other', '["chat"]', 0.0, 0.0, NULL, 6.0, 256000, 0, 230, '字节豆包最新深度推理旗舰（寻火山方舟企业大额折扣源头，暂未开放）', datetime('now')),
  ('doubao-seed-2-1-turbo-260628', 'Doubao Seed 2.1 Turbo', 'Other', '["chat"]', 0.0, 0.0, NULL, 2.97, 256000, 0, 232, '字节豆包低延迟高并发主力（寻火山方舟直供源头，暂未开放）', datetime('now')),
  ('step-5', 'Step 5 (阶跃星辰)', 'Other', '["chat"]', 1.12, 3.20, 0.112, 8.0, 256000, 0, 234, '阶跃星辰多模态逻辑旗舰（现有单路并发受限，寻企业源头扩容中）', datetime('now')),
  ('llama-4-maverick', 'Llama 4 Maverick', 'Other', '["chat"]', 0.0, 0.0, NULL, 2.0, 1000000, 0, 236, 'Meta 开源百万上下文混合专家旗舰（寻高吞吐推理集群源头，暂未开放）', datetime('now')),
  ('mistral-large-3', 'Mistral Large 3', 'Other', '["chat"]', 0.0, 0.0, NULL, 14.6, 256000, 0, 238, '欧洲多语种与严肃代码旗舰（寻官方企业源头通道，暂未开放）', datetime('now')),
  ('text-embedding-3-large', 'Text Embedding 3 Large', 'GPT', '["chat"]', 0.0, 0.0, NULL, 0.8671, 8191, 0, 240, 'OpenAI 高维向量知识库检索标准模型（寻高并发 Embedding 源头，暂未开放）', datetime('now'))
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

-- 3. Upsert official output benchmarks & cache-write rates (`gw_model_refs`)
INSERT INTO gw_model_refs (model_id, official_output_cny_per_m, cache_write_cny_per_m, updated_at) VALUES
  ('deepseek-v4.1-flash', 4.0, 0.06, datetime('now')),
  ('deepseek-v4-pro', 13.5, NULL, datetime('now')),
  ('deepseek-v4.1-flash-1214', 4.0, 0.10, datetime('now')),
  ('deepseek-v3.2', 3.0, 0.15, datetime('now')),
  ('gpt-6.3-astra', 292.0, 1.00, datetime('now')),
  ('gpt-6.2-astra', 292.0, NULL, datetime('now')),
  ('gpt-6.2-sol', 73.0, NULL, datetime('now')),
  ('gpt-6.1-sol', 73.0, NULL, datetime('now')),
  ('gpt-6-astra', 365.0, NULL, datetime('now')),
  ('gpt-6-sol', 73.0, NULL, datetime('now')),
  ('gpt-5.6-sol', 200.1, NULL, datetime('now')),
  ('gpt-5.6-terra', 80.04, NULL, datetime('now')),
  ('claude-sonnet-5-6', 109.5, 4.95, datetime('now')),
  ('claude-opus-5-6', 182.5, 9.90, datetime('now')),
  ('claude-fable-5-2', 292.0, 8.00, datetime('now')),
  ('claude-sonnet-5-5', 109.5, 4.95, datetime('now')),
  ('claude-opus-5-5', 182.5, 9.90, datetime('now')),
  ('claude-sonnet-5', 109.5, 4.95, datetime('now')),
  ('claude-opus-5', 547.5, 12.375, datetime('now')),
  ('claude-haiku-5-5', 36.5, NULL, datetime('now')),
  ('gemini-4-neon', 100.05, NULL, datetime('now')),
  ('gemini-4-hydrogen', 50.025, NULL, datetime('now')),
  ('qwen4-max', 30.0, NULL, datetime('now')),
  ('qwen3.8-max', 36.0, NULL, datetime('now')),
  ('qwen3.8-flash', 2.7, NULL, datetime('now')),
  ('glm-5.4', 28.0, NULL, datetime('now')),
  ('glm-5.3', 28.0, NULL, datetime('now')),
  ('glm-5.3-flash', 2.8, NULL, datetime('now')),
  ('kimi-k3.1-pro', 68.0, NULL, datetime('now')),
  ('kimi-k2.7-code', 27.0, NULL, datetime('now')),
  ('kimi-k3.2-flash', 8.0, 0.16, datetime('now')),
  ('minimax-m4', 20.0, NULL, datetime('now')),
  ('minimax-m3.1-flash', 4.0, NULL, datetime('now')),
  ('mimo-v2.6-pro', 6.0, NULL, datetime('now')),
  ('hy4', 12.0, 0.66, datetime('now')),
  ('grok-4.7', 40.02, NULL, datetime('now')),
  ('grok-4.6', 40.02, NULL, datetime('now')),
  ('grok-4.5', 40.02, NULL, datetime('now')),
  ('gemini-4-carbon', 133.4, NULL, datetime('now')),
  ('gemini-4-argon', 133.4, NULL, datetime('now')),
  ('gemini-3.8-flash', 25.0125, NULL, datetime('now')),
  ('gemini-3.1-pro-preview', 80.04, NULL, datetime('now')),
  ('kimi-k3', 100.0, NULL, datetime('now')),
  ('qwen3.7-plus', 9.6, NULL, datetime('now')),
  ('glm-5', 18.0, NULL, datetime('now')),
  ('minimax-m2.7', 8.4, NULL, datetime('now')),
  ('doubao-seed-2-1-pro-260628', 30.0, NULL, datetime('now')),
  ('doubao-seed-2-1-turbo-260628', 14.85, NULL, datetime('now')),
  ('step-5', 24.0, 1.12, datetime('now')),
  ('llama-4-maverick', 8.0, NULL, datetime('now')),
  ('mistral-large-3', 43.8, NULL, datetime('now')),
  ('text-embedding-3-large', NULL, NULL, datetime('now'))
ON CONFLICT(model_id) DO UPDATE SET
  official_output_cny_per_m = excluded.official_output_cny_per_m,
  cache_write_cny_per_m = excluded.cache_write_cny_per_m,
  updated_at = datetime('now');

-- 4. Upsert exact vendor_family & supply_status ('available' vs 'recruiting') into gw_model_supply
INSERT INTO gw_model_supply (model_id, vendor_family, supply_status, recruit_note, updated_at) VALUES
  ('deepseek-v4.1-flash', 'DeepSeek', 'available', NULL, datetime('now')),
  ('deepseek-v4-pro', 'DeepSeek', 'available', NULL, datetime('now')),
  ('deepseek-v4.1-flash-1214', 'DeepSeek', 'available', NULL, datetime('now')),
  ('deepseek-v3.2', 'DeepSeek', 'available', NULL, datetime('now')),
  ('gpt-6.3-astra', 'GPT', 'available', NULL, datetime('now')),
  ('gpt-6.2-astra', 'GPT', 'available', NULL, datetime('now')),
  ('gpt-6.2-sol', 'GPT', 'available', NULL, datetime('now')),
  ('gpt-6.1-sol', 'GPT', 'available', NULL, datetime('now')),
  ('gpt-6-astra', 'GPT', 'available', NULL, datetime('now')),
  ('gpt-6-sol', 'GPT', 'available', NULL, datetime('now')),
  ('gpt-5.6-sol', 'GPT', 'available', NULL, datetime('now')),
  ('gpt-5.6-terra', 'GPT', 'available', NULL, datetime('now')),
  ('claude-sonnet-5-6', 'Claude', 'available', NULL, datetime('now')),
  ('claude-opus-5-6', 'Claude', 'available', NULL, datetime('now')),
  ('claude-fable-5-2', 'Claude', 'available', NULL, datetime('now')),
  ('claude-sonnet-5-5', 'Claude', 'available', NULL, datetime('now')),
  ('claude-opus-5-5', 'Claude', 'available', NULL, datetime('now')),
  ('claude-sonnet-5', 'Claude', 'available', NULL, datetime('now')),
  ('claude-opus-5', 'Claude', 'available', NULL, datetime('now')),
  ('claude-haiku-5-5', 'Claude', 'available', NULL, datetime('now')),
  ('gemini-4-neon', 'Gemini', 'available', NULL, datetime('now')),
  ('gemini-4-hydrogen', 'Gemini', 'available', NULL, datetime('now')),
  ('qwen4-max', 'Qwen', 'available', NULL, datetime('now')),
  ('qwen3.8-max', 'Qwen', 'available', NULL, datetime('now')),
  ('qwen3.8-flash', 'Qwen', 'available', NULL, datetime('now')),
  ('glm-5.4', 'GLM', 'available', NULL, datetime('now')),
  ('glm-5.3', 'GLM', 'available', NULL, datetime('now')),
  ('glm-5.3-flash', 'GLM', 'available', NULL, datetime('now')),
  ('kimi-k3.1-pro', 'Kimi', 'available', NULL, datetime('now')),
  ('kimi-k2.7-code', 'Kimi', 'available', NULL, datetime('now')),
  ('kimi-k3.2-flash', 'Kimi', 'available', NULL, datetime('now')),
  ('minimax-m4', 'MiniMax', 'available', NULL, datetime('now')),
  ('minimax-m3.1-flash', 'MiniMax', 'available', NULL, datetime('now')),
  ('mimo-v2.6-pro', 'Other', 'available', NULL, datetime('now')),
  ('hy4', 'Other', 'available', NULL, datetime('now')),

  -- 17 Recruiting models
  ('grok-4.7', 'Grok', 'recruiting', '寻 xAI 原生企业高并发按量源头（拒收二道逆向混池）', datetime('now')),
  ('grok-4.6', 'Grok', 'recruiting', '寻 xAI 稳定按量源头直连通道，支持探针验真', datetime('now')),
  ('grok-4.5', 'Grok', 'recruiting', '寻 xAI 低折扣高 RPM 源头号池供货', datetime('now')),
  ('gemini-4-carbon', 'Gemini', 'recruiting', '当前 Carbon 号池紧缺，寻 GCP Vertex / Ultra 高并发按量源头', datetime('now')),
  ('gemini-4-argon', 'Gemini', 'recruiting', '寻 Gemini 4 Argon 原生 1M 上下文按量源头号池', datetime('now')),
  ('gemini-3.8-flash', 'Gemini', 'recruiting', '寻纯按量 Token 计费高吞吐源头（非按次截断池）', datetime('now')),
  ('gemini-3.1-pro-preview', 'Gemini', 'recruiting', '寻 GCP Vertex AI 企业高并发稳定源头', datetime('now')),
  ('kimi-k3', 'Kimi', 'recruiting', '全网超 4,000 站热搜，寻月之暗面大客户低折直连源头', datetime('now')),
  ('qwen3.7-plus', 'Qwen', 'recruiting', '寻阿里云百炼企业大额折扣高并发源头', datetime('now')),
  ('glm-5', 'GLM', 'recruiting', '寻智谱开放平台大客户低折扣直供源头', datetime('now')),
  ('minimax-m2.7', 'MiniMax', 'recruiting', '寻 MiniMax 企业直供高并发低折源头', datetime('now')),
  ('doubao-seed-2-1-pro-260628', 'Doubao', 'recruiting', '寻火山方舟企业大额折扣直连源头', datetime('now')),
  ('doubao-seed-2-1-turbo-260628', 'Doubao', 'recruiting', '寻火山方舟高并发低延迟直供源头', datetime('now')),
  ('step-5', 'Other', 'recruiting', '现有单路并发受限，寻阶跃星辰企业高并发源头扩容', datetime('now')),
  ('llama-4-maverick', 'Llama', 'recruiting', '寻 Together / Fireworks / 自建满血集群低价源头', datetime('now')),
  ('mistral-large-3', 'Mistral', 'recruiting', '寻 Mistral 官方企业高并发直连源头', datetime('now')),
  ('text-embedding-3-large', 'GPT', 'recruiting', '寻 OpenAI 原生高吞吐 Embedding 源头通道', datetime('now'))
ON CONFLICT(model_id) DO UPDATE SET
  vendor_family = excluded.vendor_family,
  supply_status = excluded.supply_status,
  recruit_note = excluded.recruit_note,
  updated_at = datetime('now');

-- 5. Expand agentied.top upstream channel (`supplier-01-core`) whitelist to all 35 verified live models
UPDATE api_upstream_channels
SET models_json = '["deepseek-v4.1-flash","deepseek-v4-pro","deepseek-v4.1-flash-1214","deepseek-v3.2","gpt-6.3-astra","gpt-6.2-astra","gpt-6.2-sol","gpt-6.1-sol","gpt-6-astra","gpt-6-sol","gpt-5.6-sol","gpt-5.6-terra","claude-sonnet-5-6","claude-opus-5-6","claude-fable-5-2","claude-sonnet-5-5","claude-opus-5-5","claude-sonnet-5","claude-opus-5","claude-haiku-5-5","gemini-4-neon","gemini-4-hydrogen","qwen4-max","qwen3.8-max","qwen3.8-flash","glm-5.4","glm-5.3","glm-5.3-flash","kimi-k3.1-pro","kimi-k2.7-code","kimi-k3.2-flash","minimax-m4","minimax-m3.1-flash","mimo-v2.6-pro","hy4"]',
    updated_at = datetime('now')
WHERE base_url = 'https://agentied.top/v1';
