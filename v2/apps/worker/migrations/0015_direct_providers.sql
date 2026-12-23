-- Direct-connect supplier providers for Self-API multi-provider console
-- Supports flagship self-operated Agentied API + future partner New API / One API suppliers.

CREATE TABLE IF NOT EXISTS direct_providers (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT NOT NULL,
  origin TEXT NOT NULL,
  base_url TEXT NOT NULL,
  adapter TEXT NOT NULL DEFAULT 'new-api-rc45' CHECK (adapter IN ('new-api-rc45', 'new-api-cookie', 'one-api')),
  is_self_operated INTEGER NOT NULL DEFAULT 0 CHECK (is_self_operated IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pilot', 'paused')),
  sort_order INTEGER NOT NULL DEFAULT 100,
  quota_per_cny INTEGER NOT NULL DEFAULT 500000,
  register_url TEXT,
  wallet_url TEXT,
  qq_group TEXT,
  recharge_channels_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_direct_providers_status_sort
  ON direct_providers(status, is_self_operated DESC, sort_order ASC, slug ASC);

INSERT OR IGNORE INTO direct_providers (
  slug,
  name,
  domain,
  origin,
  base_url,
  adapter,
  is_self_operated,
  status,
  sort_order,
  quota_per_cny,
  register_url,
  wallet_url,
  qq_group,
  recharge_channels_json,
  notes
) VALUES (
  'agentied',
  'Agentied API',
  'agentied.top',
  'https://agentied.top',
  'https://agentied.top/v1',
  'new-api-rc45',
  1,
  'active',
  1,
  500000,
  'https://agentied.top/register',
  'https://agentied.top/wallet',
  '1094119774',
  '[{"id":"trial_group","kind":"trial_group","label":"新人免费试跑","summary":"加 QQ 群 1094119774 领 ¥0.50 测试码，登录后本页直接兑换","copyValue":"1094119774","badge":"免费试跑"},{"id":"card_shop","kind":"card_shop","label":"官方卡密小铺","summary":"1:1 人民币发卡，购卡后回本页粘贴兑换码即刻到账","url":"https://wzyp.cn/shop/2OOR7TDQ","badge":"1:1 人民币"},{"id":"subscription_wallet","kind":"subscription_wallet","label":"DeepSeek 日卡 / 周卡","summary":"¥2 日卡（含 ¥4 额度）/ ¥13 周卡（每日 ¥4 额度）","url":"https://agentied.top/wallet","badge":"包天/包周"},{"id":"corporate_invoice","kind":"corporate_invoice","label":"对公采购与开票","summary":"支持公对公转账、月度明细对账与三流一致开票","action":"enterprise_inquiry","badge":"企业对公"}]',
  '自营旗舰直连渠道（New API rc.45 / 1:1 人民币）'
);
