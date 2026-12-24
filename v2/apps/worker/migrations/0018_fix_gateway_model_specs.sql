-- Fix inaccurate placeholder context_window & official_input_cny_per_m on seeded api_models.
-- Authoritative source: data/model-specs.json (official-registry & models.dev; USD/CNY = 7.3).

UPDATE api_models
SET context_window = 1000000,
    official_input_cny_per_m = 1.0,
    updated_at = datetime('now')
WHERE id = 'deepseek-v4.1-flash';

UPDATE api_models
SET context_window = 1000000,
    official_input_cny_per_m = 14.6,
    updated_at = datetime('now')
WHERE id = 'claude-sonnet-5-5';

UPDATE api_models
SET context_window = 1000000,
    official_input_cny_per_m = 29.2,
    updated_at = datetime('now')
WHERE id = 'claude-opus-5-5';

UPDATE api_models
SET context_window = 1000000,
    official_input_cny_per_m = 0.73,
    updated_at = datetime('now')
WHERE id = 'claude-haiku-5-5';

UPDATE api_models
SET context_window = 1050000,
    official_input_cny_per_m = 58.4,
    updated_at = datetime('now')
WHERE id = 'gpt-6.2-astra';

UPDATE api_models
SET context_window = 1050000,
    official_input_cny_per_m = 14.6,
    updated_at = datetime('now')
WHERE id = 'gpt-6.1-sol';

UPDATE api_models
SET context_window = 1050000,
    official_input_cny_per_m = 73.0,
    updated_at = datetime('now')
WHERE id = 'gpt-6-astra';
