-- Sync gw_model_refs.official_output_cny_per_m to authoritative data/model-specs.json (USD/CNY = 7.3).
-- 100% idempotent.

UPDATE gw_model_refs SET official_output_cny_per_m = 4.0, updated_at = datetime('now') WHERE model_id = 'deepseek-v4.1-flash';
UPDATE gw_model_refs SET official_output_cny_per_m = 292.0, updated_at = datetime('now') WHERE model_id = 'gpt-6.2-astra';
UPDATE gw_model_refs SET official_output_cny_per_m = 73.0, updated_at = datetime('now') WHERE model_id = 'gpt-6.1-sol';
UPDATE gw_model_refs SET official_output_cny_per_m = 365.0, updated_at = datetime('now') WHERE model_id = 'gpt-6-astra';
