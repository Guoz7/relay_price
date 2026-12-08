-- Migration 0004: Decoupled Station Governance Overrides & Mirror Cluster Bindings/Unbindings
-- Stored outside `stations` so automated `ingest_d1.py` syncs never clobber manual curation,
-- mirror unbinding (`brand_cluster = '__UNBOUND__'`), topup corrections, or risk isolation flags.

CREATE TABLE IF NOT EXISTS station_governance (
  domain TEXT PRIMARY KEY,
  override_status TEXT,
  override_flagged INTEGER,
  override_flag_reason TEXT,
  override_topup_price REAL,
  override_verif_level TEXT,
  brand_cluster TEXT,
  admin_note TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_station_governance_cluster
  ON station_governance(brand_cluster)
  WHERE brand_cluster IS NOT NULL;
