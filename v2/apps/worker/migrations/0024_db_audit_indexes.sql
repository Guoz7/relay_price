-- 0024: DB Audit Performance Indexes (2026-12-30)
-- 1. Partial covering index for /admin/anomalies pagination (avoids scanning 1.47M+ quotes rows)
-- 100% idempotent on SQLite & Cloudflare D1.

CREATE INDEX IF NOT EXISTS idx_quotes_anomaly_page
  ON quotes(station_domain, model_slug, lane, group_name)
  WHERE is_anomaly = 1;
