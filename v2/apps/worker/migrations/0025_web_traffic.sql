CREATE TABLE IF NOT EXISTS web_traffic (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL DEFAULT (date('now','+8 hours')),
  ts INTEGER NOT NULL DEFAULT (unixepoch()),
  production INTEGER NOT NULL,
  visitor TEXT NOT NULL,
  event TEXT NOT NULL CHECK(event IN ('view','signup')),
  page TEXT NOT NULL,
  source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS web_traffic_day ON web_traffic(production,day,visitor);
