-- Migration 0006: Outbound Click Analytics (/go/:ticket) & Reveal Sliding-Window Rate Limiter
CREATE TABLE IF NOT EXISTS outbound_clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL,
  intent TEXT NOT NULL DEFAULT 'visit',
  ip_hash TEXT NOT NULL,
  ua_family TEXT NOT NULL DEFAULT 'web',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbound_clicks_domain_time
  ON outbound_clicks(domain, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_outbound_clicks_ip_time
  ON outbound_clicks(ip_hash, created_at DESC);
