-- Unified Intake Inbox v1 (Stage 1A)
-- Single D1 source of truth for station submissions (`submit`) and business inquiries (`inquiry`),
-- append-only audit events (`intake_events`), and webhook delivery tracking (`notification_outbox`).

CREATE TABLE IF NOT EXISTS intake_items (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('submit', 'inquiry')),
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  domain TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (
    (source = 'submit' AND status IN ('queued', 'triaged', 'applied', 'rejected'))
    OR
    (source = 'inquiry' AND status IN ('new', 'contacted', 'closed'))
  ),
  revision INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT,
  content_hash TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  organization TEXT NOT NULL DEFAULT '',
  pricing_url TEXT NOT NULL DEFAULT '',
  ratio_claim TEXT NOT NULL DEFAULT '',
  budget TEXT NOT NULL DEFAULT '',
  invoice_type TEXT NOT NULL DEFAULT '',
  source_page TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  submitter_username TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  assignee TEXT NOT NULL DEFAULT '',
  resolution_reason TEXT NOT NULL DEFAULT '',
  evidence_ref TEXT NOT NULL DEFAULT '',
  legacy_kv_key TEXT,
  legacy_kv_expires_at TEXT,
  import_batch TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (source, external_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_intake_items_idempotency
  ON intake_items(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_intake_items_source_status_created
  ON intake_items(source, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_intake_items_created_id
  ON intake_items(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS intake_events (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES intake_items(id),
  revision INTEGER NOT NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('created', 'imported', 'triaged', 'applied', 'rejected', 'reopened', 'contacted', 'closed', 'note')
  ),
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  evidence_ref TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (item_id, revision)
);

CREATE INDEX IF NOT EXISTS idx_intake_events_item_rev
  ON intake_events(item_id, revision ASC);

CREATE TABLE IF NOT EXISTS notification_outbox (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES intake_items(id),
  event_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'intake_webhook',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'unconfigured')),
  attempts INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL DEFAULT '',
  http_status INTEGER NOT NULL DEFAULT 0,
  error_code TEXT NOT NULL DEFAULT '',
  last_attempt_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (item_id, event_id, channel)
);

CREATE INDEX IF NOT EXISTS idx_notification_outbox_status_updated
  ON notification_outbox(status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_outbox_item_created
  ON notification_outbox(item_id, created_at DESC);
