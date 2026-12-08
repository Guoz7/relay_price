-- Migration 0005: Commercial Ad Slots & Featured Spotlight Placements
-- Managed live from /admin without redeploying code; strictly labeled as sponsor/partner/house promo.

CREATE TABLE IF NOT EXISTS ad_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  placement TEXT NOT NULL DEFAULT 'hero_spotlight', -- hero_spotlight | inline_feed | marquee_featured
  badge TEXT NOT NULL DEFAULT '精选推荐',
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL,
  station_domain TEXT,
  promo_code TEXT,
  cta_label TEXT NOT NULL DEFAULT '立即查看',
  accent TEXT NOT NULL DEFAULT 'blue', -- blue | emerald | indigo | amber | slate
  priority INTEGER NOT NULL DEFAULT 100,
  is_active INTEGER NOT NULL DEFAULT 1,
  starts_at TEXT,
  ends_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ad_slots_active
  ON ad_slots(is_active, placement, priority ASC, id ASC);

-- Seed 2 honest house / partner-ready starter slots (never fabricate fake paid sponsors)
INSERT INTO ad_slots (placement, badge, title, subtitle, target_url, station_domain, promo_code, cta_label, accent, priority, is_active, created_at, updated_at)
SELECT 'hero_spotlight', '官方工具', '4 窗同屏开测 · 零知识账号与 Key 托管', '一套邮箱同时试水 4 家中转站，本地 AES-256 加密管理多把 API Key，支持实机截图加 RP Logo', '/verify', NULL, NULL, '进入实战舱', 'blue', 10, 1, datetime('now'), datetime('now')
WHERE NOT EXISTS (SELECT 1 FROM ad_slots WHERE placement = 'hero_spotlight' AND title LIKE '4 窗同屏开测%');

INSERT INTO ad_slots (placement, badge, title, subtitle, target_url, station_domain, promo_code, cta_label, accent, priority, is_active, created_at, updated_at)
SELECT 'hero_spotlight', '广告位招租', '首页黄金推荐位 · 面向精准 API 开发者', '仅限通过 30 天在线巡检与真实对话验真的靠谱中转站入驻，支持展示专属折扣码与直达链接', '/stations?tier=verified', NULL, '支持置顶/折价码', '查看入驻标准', 'amber', 20, 1, datetime('now'), datetime('now')
WHERE NOT EXISTS (SELECT 1 FROM ad_slots WHERE placement = 'hero_spotlight' AND badge = '广告位招租');
