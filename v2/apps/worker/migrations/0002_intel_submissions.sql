-- Crowd-collected non-sensitive station intelligence & wallet-redacted screenshots
CREATE TABLE IF NOT EXISTS station_intel_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  station_domain TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'pricing', -- pricing | console | speed | issue | other
  topup_actual TEXT,
  min_topup TEXT,
  payments_json TEXT NOT NULL DEFAULT '[]',
  register_gate TEXT,
  trial_bonus TEXT,
  line_tags_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  screenshot_webp TEXT, -- compressed WebP/JPEG data URL (<= 240 KB, wallet area locally redacted)
  wallet_redacted INTEGER NOT NULL DEFAULT 1,
  author_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_intel_station_time
  ON station_intel_submissions(station_domain, created_at DESC);
