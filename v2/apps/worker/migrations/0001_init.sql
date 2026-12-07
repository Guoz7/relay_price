-- Enterprise v2 Core Relational Schema for Cloudflare D1 (SQLite)
-- Vertically partitioned: compact hot `stations` (~1.2 MB) vs cold `station_details` JSON blobs,
-- plus covering indexes on `quotes` so hot market queries execute in <15ms with zero overflow scans.

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Hot table (~220 bytes/row): stays completely memory-resident for sub-5ms market & peer queries
CREATE TABLE IF NOT EXISTS stations (
  domain TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 0,
  grade TEXT NOT NULL DEFAULT 'C',
  stage INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active', -- active | closed | unreachable
  is_flagged INTEGER NOT NULL DEFAULT 0, -- 1 = fake / suspect / isolated
  flag_reason TEXT,
  uptime_30d REAL,
  median_ms INTEGER,
  p90_ms INTEGER,
  hb_strip TEXT NOT NULL DEFAULT '............', -- 12-char compact heartbeat
  traffic_rank INTEGER,
  domain_age_days INTEGER,
  stability_score INTEGER NOT NULL DEFAULT 100,
  off_pct REAL,       -- % of official price (e.g. 32.0 = 3.2折, 110.0 = 官网1.1倍)
  cheaper_pct REAL,   -- cheaper than X% of peers
  topup_price REAL,
  verif_level TEXT NOT NULL DEFAULT 'L0', -- L0 | L2+ | L2! | L4+
  verif_tps REAL,
  verif_ttft_ms INTEGER,
  verif_cache_rate REAL,
  model_count INTEGER NOT NULL DEFAULT 0,
  group_count INTEGER NOT NULL DEFAULT 1,
  has_free INTEGER NOT NULL DEFAULT 0,
  has_web_chat INTEGER NOT NULL DEFAULT 0,
  has_caveat_groups INTEGER NOT NULL DEFAULT 0,
  has_anthropic INTEGER NOT NULL DEFAULT 0,
  cache_coverage INTEGER, -- 0-100% of standard token models disclosing cache pricing
  claude_mon REAL,
  claude_in REAL,
  claude_out REAL,
  gpt_mon REAL,
  gpt_in REAL,
  gpt_out REAL,
  ds_mon REAL,
  ds_in REAL,
  ds_out REAL,
  dims_compact TEXT NOT NULL DEFAULT '50,50,50,50,50,50,50', -- 7 compact ints
  price_hash TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stations_rank
  ON stations(status, is_flagged, score DESC, traffic_rank ASC);
CREATE INDEX IF NOT EXISTS idx_stations_traffic
  ON stations(status, is_flagged, traffic_rank ASC) WHERE traffic_rank IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stations_verif
  ON stations(status, is_flagged, verif_level, score DESC);
CREATE INDEX IF NOT EXISTS idx_stations_claude
  ON stations(status, is_flagged, claude_mon ASC) WHERE claude_mon IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stations_gpt
  ON stations(status, is_flagged, gpt_mon ASC) WHERE gpt_mon IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stations_ds
  ON stations(status, is_flagged, ds_mon ASC) WHERE ds_mon IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stations_topup
  ON stations(status, is_flagged, topup_price ASC) WHERE topup_price IS NOT NULL;

-- Cold table: heavy JSON metadata fetched strictly by PK on /api/v1/sites/:domain
CREATE TABLE IF NOT EXISTS station_details (
  domain TEXT PRIMARY KEY,
  topup_note TEXT,
  endpoints_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  groups_json TEXT NOT NULL DEFAULT '[]',
  dims_json TEXT NOT NULL DEFAULT '[]',
  contacts_json TEXT NOT NULL DEFAULT '{}',
  server_address TEXT,
  docs_url TEXT
);

CREATE TABLE IF NOT EXISTS models (
  slug TEXT PRIMARY KEY,
  canonical TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  family TEXT NOT NULL,
  is_flagship INTEGER NOT NULL DEFAULT 0,
  flagship_order INTEGER NOT NULL DEFAULT 999,
  official_in_cny REAL,
  official_out_cny REAL,
  official_cache_cny REAL,
  station_count INTEGER NOT NULL DEFAULT 0,
  median_monthly_cny REAL,
  cheapest_monthly_cny REAL,
  cheapest_domain TEXT,
  recommended_domain TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_models_family
  ON models(family, station_count DESC);
CREATE INDEX IF NOT EXISTS idx_models_flagship
  ON models(is_flagship DESC, flagship_order ASC, station_count DESC);

CREATE TABLE IF NOT EXISTS quotes (
  station_domain TEXT NOT NULL,
  model_slug TEXT NOT NULL,
  lane TEXT NOT NULL DEFAULT 'standard', -- standard | caveat | welfare
  group_name TEXT NOT NULL DEFAULT 'default',
  group_ratio REAL NOT NULL DEFAULT 1.0,
  kind TEXT NOT NULL DEFAULT 'token', -- token | call
  input_cny REAL,
  output_cny REAL,
  cache_cny REAL,
  call_cny REAL,
  monthly_cny REAL,
  savings_pct REAL,
  is_free INTEGER NOT NULL DEFAULT 0,
  is_anomaly INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (station_domain, model_slug, lane, group_name)
);

-- Covering index for hot /api/v1/market & /api/v1/models/:slug queries (zero table lookups!)
CREATE INDEX IF NOT EXISTS idx_quotes_market_cover
  ON quotes(model_slug, lane, is_anomaly, kind, station_domain, monthly_cny, input_cny, output_cny, cache_cny, savings_pct, group_name);

CREATE INDEX IF NOT EXISTS idx_quotes_station_monthly
  ON quotes(station_domain, lane, is_anomaly, monthly_cny ASC);

CREATE TABLE IF NOT EXISTS station_daily_health (
  station_domain TEXT NOT NULL,
  day_utc TEXT NOT NULL, -- YYYY-MM-DD
  checks_ok INTEGER NOT NULL DEFAULT 0,
  checks_total INTEGER NOT NULL DEFAULT 0,
  p50_ms INTEGER,
  p90_ms INTEGER,
  ticks_json TEXT NOT NULL DEFAULT '[]', -- compact [[ts, ok, ms], ...]
  PRIMARY KEY (station_domain, day_utc)
);

CREATE INDEX IF NOT EXISTS idx_health_station_day
  ON station_daily_health(station_domain, day_utc DESC);

CREATE TABLE IF NOT EXISTS station_price_history (
  station_domain TEXT NOT NULL,
  model_slug TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  input_cny REAL NOT NULL,
  peer_avg_cny REAL,
  PRIMARY KEY (station_domain, model_slug, day_utc)
);

CREATE INDEX IF NOT EXISTS idx_ph_station_model
  ON station_price_history(station_domain, model_slug, day_utc ASC);

CREATE TABLE IF NOT EXISTS price_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  station_domain TEXT NOT NULL,
  station_name TEXT NOT NULL,
  model_slug TEXT NOT NULL,
  model_name TEXT NOT NULL,
  change_type TEXT NOT NULL, -- up | down | new
  old_in_cny REAL,
  new_in_cny REAL,
  pct_delta REAL,
  occurred_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_changes_time
  ON price_changes(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_changes_type_time
  ON price_changes(change_type, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_changes_station
  ON price_changes(station_domain, occurred_at DESC);

CREATE TABLE IF NOT EXISTS verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  station_domain TEXT NOT NULL,
  model_slug TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'L2', -- L2 | L3 | L4
  verdict TEXT NOT NULL, -- authentic | suspect | fake | warn
  uptime_24h REAL,
  ttft_ms INTEGER,
  tps REAL,
  cache_hit_rate REAL,
  tool_pass_rate REAL,
  iq_passed INTEGER,
  iq_total INTEGER,
  source_name TEXT NOT NULL,
  summary TEXT,
  proof_url TEXT,
  verified_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_verif_station
  ON verifications(station_domain, verified_at DESC);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  station_domain TEXT NOT NULL,
  author_hash TEXT NOT NULL,
  author_label TEXT NOT NULL DEFAULT '匿名用户',
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  tags_json TEXT NOT NULL DEFAULT '[]',
  comment TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reviews_station
  ON reviews(station_domain, created_at DESC);
