-- Migration 0007: Station Lifecycle State Machine & Audit History (v3)
CREATE TABLE IF NOT EXISTS station_lifecycle (
  domain TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'DISCOVERED',
  consec_fail INTEGER NOT NULL DEFAULT 0,
  completeness_score REAL NOT NULL DEFAULT 0,
  last_probe_at TEXT,
  demand_enrich_at TEXT,
  demand_count_24h INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_station_lifecycle_state
  ON station_lifecycle(state, completeness_score);

CREATE TABLE IF NOT EXISTS station_state_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL,
  prev_state TEXT,
  next_state TEXT NOT NULL,
  reason TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_station_state_history_dom
  ON station_state_history(domain, occurred_at DESC);
