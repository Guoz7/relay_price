-- Wholesale Qualification v1 (PR1 + PR3)
-- Versioned buyer acceptance profiles, atomic bound check evidence,
-- immutable issued procurement sheet snapshots, and public managed-test requests.

CREATE TABLE IF NOT EXISTS wholesale_profiles (
  profile_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  category TEXT NOT NULL CHECK (category IN ('text', 'image', 'video')),
  model_slug TEXT NOT NULL,
  target_raw_model TEXT,
  target_group TEXT,
  protocol TEXT NOT NULL DEFAULT 'openai',
  billing_unit TEXT NOT NULL DEFAULT 'per_1m_tokens',
  max_unit_cny REAL,
  max_output_cny REAL,
  min_concurrency INTEGER NOT NULL DEFAULT 10,
  backup_min_concurrency INTEGER NOT NULL DEFAULT 5,
  min_tpm INTEGER,
  backup_min_tpm INTEGER,
  min_rpm INTEGER,
  sustain_seconds INTEGER NOT NULL DEFAULT 180,
  max_p95_ms INTEGER,
  requires_boundary_check INTEGER NOT NULL DEFAULT 0,
  requires_invoice INTEGER NOT NULL DEFAULT 0,
  requires_sla INTEGER NOT NULL DEFAULT 1,
  target_spec_json TEXT NOT NULL DEFAULT '{}',
  notes TEXT,
  created_by TEXT NOT NULL DEFAULT 'admin',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wholesale_profiles_project
  ON wholesale_profiles(project_id, version DESC);

CREATE TABLE IF NOT EXISTS wholesale_evidence_checks (
  check_id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  group_name TEXT NOT NULL DEFAULT 'default',
  raw_model TEXT NOT NULL DEFAULT '',
  check_key TEXT NOT NULL CHECK (
    check_key IN (
      'scope', 'identity', 'capacity', 'quality', 'boundary',
      'topup', 'billing', 'refund',
      'quota', 'terms', 'sla', 'contact', 'failover'
    )
  ),
  source TEXT NOT NULL CHECK (source IN ('T0', 'T1', 'T2', 'T3', 'business')),
  result TEXT NOT NULL CHECK (result IN ('pass', 'fail', 'pending', 'veto')),
  ref_id TEXT NOT NULL,
  metrics_json TEXT NOT NULL DEFAULT '{}',
  notes TEXT,
  actor TEXT NOT NULL DEFAULT 'admin',
  observed_at TEXT NOT NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wholesale_checks_lookup
  ON wholesale_evidence_checks(project_id, domain, check_key, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_wholesale_checks_profile
  ON wholesale_evidence_checks(profile_id, domain, observed_at DESC);

CREATE TABLE IF NOT EXISTS wholesale_sheet_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  primary_count INTEGER NOT NULL DEFAULT 0,
  backup_count INTEGER NOT NULL DEFAULT 0,
  outreach_count INTEGER NOT NULL DEFAULT 0,
  veto_count INTEGER NOT NULL DEFAULT 0,
  untested_count INTEGER NOT NULL DEFAULT 0,
  sheet_json TEXT NOT NULL,
  issued_by TEXT NOT NULL DEFAULT 'admin',
  issued_at TEXT NOT NULL,
  expires_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_wholesale_snapshots_project
  ON wholesale_sheet_snapshots(project_id, issued_at DESC);

CREATE TABLE IF NOT EXISTS managed_procurement_requests (
  request_id TEXT PRIMARY KEY,
  lookup_code_hash TEXT NOT NULL,
  contact TEXT NOT NULL,
  organization TEXT,
  category TEXT NOT NULL CHECK (category IN ('text', 'image', 'video')),
  target_model TEXT NOT NULL,
  target_spec TEXT,
  concurrency_target TEXT,
  tpm_or_volume_target TEXT,
  budget_tier TEXT,
  invoice_need TEXT,
  notes TEXT,
  linked_project_id TEXT,
  estimated_test_budget_cny REAL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (
    status IN ('submitted', 'outreach', 'testing', 'delivered', 'closed')
  ),
  public_summary TEXT,
  admin_note TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_managed_req_status
  ON managed_procurement_requests(status, created_at DESC);
