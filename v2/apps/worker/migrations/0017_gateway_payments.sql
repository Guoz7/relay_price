-- Online Payment & Recharge Orders for Unified Self-Operated API Gateway
-- Monetary units: amount_micro in exact micro_cny (1 CNY = 1,000,000 micro_cny);
-- pay_amount_fen in exact RMB fen (1 CNY = 100 fen; amount_micro = pay_amount_fen * 10000).
-- 100% idempotent: safe to re-apply multiple times.

CREATE TABLE IF NOT EXISTS api_payment_orders (
  order_no TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  amount_micro INTEGER NOT NULL CHECK (amount_micro > 0),
  pay_amount_fen INTEGER NOT NULL CHECK (pay_amount_fen > 0),
  channel TEXT NOT NULL CHECK (channel IN ('alipay', 'wxpay', 'card')),
  provider TEXT NOT NULL DEFAULT 'epay',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'failed', 'closed')),
  trade_no TEXT,
  pay_url TEXT,
  qr_code TEXT,
  client_ip_hash TEXT,
  paid_at TEXT,
  expires_at TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_api_payment_orders_user_created
  ON api_payment_orders(username, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_api_payment_orders_status_exp
  ON api_payment_orders(status, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_api_payment_orders_provider_trade
  ON api_payment_orders(provider, trade_no) WHERE trade_no IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_api_wallet_ledger_online_pay_ref
  ON api_wallet_ledger(ref_id) WHERE kind = 'online_pay' AND ref_id IS NOT NULL;
