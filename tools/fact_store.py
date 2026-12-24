#!/usr/bin/env python3
"""Lossless, zero-secret local SQLite shadow fact store (Stage 1C Single Source of Truth).

Strictly isolated from remote D1, production snapshots (`_internal_snap/*`), and private vaults:
  - ZERO circular dependency on downstream `v2/apps/web/public/_internal_snap/stations.json`.
    All station flags/decisions are derived purely from upstream inputs (`config.json`, `seeds.txt`,
    `data/stations-state.json`, `data/intel.json`, `data/verifications/latest.json`, `data/probes.json`,
    `data/raw/*.json.gz`, `data/closed-catalog.json`, and `pricing.py` / `build.py` / `scoring.py` rules).
  - ZERO secrets: EVERY written string is screened against API keys/tokens, email addresses, and
    host paths before hitting SQLite (explicit upsert helpers raise `ValueError`; batch repo sync
    drops/sanitizes unsafe third-party strings and records screening counts).
  - Lossless primary keys & raw metadata:
      1. station_identity  : canonical stations, system types, visibility & unlisted marker
      2. station_alias     : mirror domains merged onto canonical hosts (hash + name/root)
      3. station_raw_meta  : lossless raw status & billing metadata per domain (including unlisted/expired/closed)
      4. observations      : idempotent collector observation receipts (event_id PK)
      5. catalog_models    : model availability ONLY, PK (domain, group_name, model_name, visibility)
      6. quote_facts       : lossless multi-group & multi-raw-model pricing,
                             PK (domain, raw_model, model_slug, group_name, lane, kind, tier, visibility)
      7. station_decisions : per-run eligibility & exact drop/flag reason audit trail
  - Monotonic `observed_at` guard on EVERY upsert table (`station_identity`, `station_alias`,
    `station_raw_meta`, `catalog_models`, `quote_facts`): an older snapshot can NEVER overwrite a newer row.
  - Bounded-memory streaming sync: reads raw `.json.gz` files in bounded I/O batches and streams
    normalized quotes directly into SQLite (peak RAM stays small even across 14,000+ stations).
  - Default isolated shadow DB: `data/ops/relay-facts-shadow.db` (overrideable via `--db`).
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import sqlite3
import sys
import time
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parents[1]
TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import pricing as P  # noqa: E402
import probes  # noqa: E402
import psl  # noqa: E402
import scoring as S  # noqa: E402
import verifications as V  # noqa: E402

PARSER_VERSION = "v2_shadow"
DEFAULT_DB = ROOT / "data" / "ops" / "relay-facts-shadow.db"

_GENERIC_SITE_NAMES = frozenset({
    "sub2api", "new api", "new-api", "newapi", "one api", "one-api", "oneapi",
    "one hub", "one-hub", "onehub", "done hub", "done-hub", "donehub",
    "voapi", "rix api", "rix-api", "rixapi", "veloera", "song api", "song-api",
    "api", "ai", "ai api", "api hub", "my api", "test", "demo",
})
_AD_NAME_RE = re.compile(r"(?:群|加我|微信|qq|vx|wx)", re.I)
_DIGITS6_RE = re.compile(r"\d{6,}")
_WS_RE = re.compile(r"\s+")
_NORM_SEP_RE = re.compile(r"[\s_\-]+")

_SAFE_DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,252}$")
_HEX_HASH_RE = re.compile(r"^[a-fA-F0-9]{8,64}$")
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_HOST_PATH_RE = re.compile(
    r"(?:(?<![A-Za-z0-9_])[A-Za-z]:[\\/])|(?:/Users/|/home/|/root/|\\\\[A-Za-z0-9_.-]+\\)"
)
# Strict credential/token detector that catches real API keys, bearer tokens, JWTs,
# credential KV pairs, and uninterrupted 48+ char opaque secrets without false-positiving
# on legitimate kebab-case model IDs (e.g. `gpt-image-wiro-bytedance--seedream-5-5-uncensored`)
# or Vertex/Cloudflare `@` model identifiers (e.g. `workers-ai/@cf/openai/gpt-oss-120b`).
_SECRET_TOKEN_RE = re.compile(
    r"(?i)(?<![a-z0-9])sk-[a-z0-9]"
    r"|(?<![a-z0-9])(?:rk|pk|ak)-[a-z0-9_-]{12,}"
    r"|(?<![a-z0-9])(?:ghp|gho|ghu|ghs|ghr|glpat|xoxb|xoxp|xoxa|xoxr|aiza)[a-z0-9_-]{12,}"
    r"|\bbearer\s+\S+"
    r"|eyJ[\w-]+\.[\w-]+\.[\w-]+"
    r'|\b(?:cookies?(?:_json)?|authorization|(?:(?:access|refresh|auth)[_-]?)?token|session(?:_id)?|'
    r'api[_-]?key|password|accountSecret)"?\s*[:=]'
    r"|(?<![A-Za-z0-9])[A-Za-z0-9_+/=]{48,}"
)

SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS station_identity (
  domain TEXT PRIMARY KEY,
  canonical_domain TEXT NOT NULL,
  system_type TEXT NOT NULL DEFAULT 'unknown',
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'authenticated')),
  unlisted INTEGER NOT NULL DEFAULT 0 CHECK (unlisted IN (0, 1)),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS station_alias (
  alias_domain TEXT PRIMARY KEY,
  canonical_domain TEXT NOT NULL,
  merge_reason TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  run_id TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS station_raw_meta (
  domain TEXT PRIMARY KEY,
  system_type TEXT NOT NULL DEFAULT 'unknown',
  system_name TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  price REAL,
  topup_price REAL,
  quota_per_unit REAL,
  usd_exchange_rate REAL,
  currency TEXT NOT NULL DEFAULT '',
  quota_display_type TEXT NOT NULL DEFAULT '',
  fx_ambiguous INTEGER NOT NULL DEFAULT 0 CHECK (fx_ambiguous IN (0, 1)),
  verified_topup_cny INTEGER NOT NULL DEFAULT 0 CHECK (verified_topup_cny IN (0, 1)),
  self_use_mode INTEGER NOT NULL DEFAULT 0 CHECK (self_use_mode IN (0, 1)),
  all_groups_json TEXT NOT NULL DEFAULT '[]',
  pricing_schema TEXT NOT NULL DEFAULT 'unknown',
  unlisted INTEGER NOT NULL DEFAULT 0 CHECK (unlisted IN (0, 1)),
  status_sha256 TEXT NOT NULL DEFAULT '',
  pricing_sha256 TEXT NOT NULL DEFAULT '',
  observed_at TEXT NOT NULL,
  run_id TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS observations (
  event_id TEXT PRIMARY KEY,
  domain TEXT NOT NULL,
  source TEXT NOT NULL,
  scope TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  parser_version TEXT NOT NULL DEFAULT 'v2_shadow',
  quality TEXT NOT NULL DEFAULT 'ok',
  run_id TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS catalog_models (
  domain TEXT NOT NULL,
  group_name TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL,
  source TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'catalog',
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'authenticated')),
  observed_at TEXT NOT NULL,
  run_id TEXT NOT NULL,
  PRIMARY KEY (domain, group_name, model_name, visibility)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS quote_facts (
  domain TEXT NOT NULL,
  raw_model TEXT NOT NULL,
  model_slug TEXT NOT NULL,
  group_name TEXT NOT NULL,
  lane TEXT NOT NULL,
  kind TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT '1M_tokens',
  currency TEXT NOT NULL DEFAULT 'CNY',
  tier TEXT NOT NULL DEFAULT 'standard',
  input_cny REAL,
  output_cny REAL,
  cache_cny REAL,
  call_cny REAL,
  input_usd REAL,
  output_usd REAL,
  cache_usd REAL,
  call_usd REAL,
  group_ratio REAL,
  is_primary_in_lane INTEGER NOT NULL DEFAULT 1 CHECK (is_primary_in_lane IN (0, 1)),
  fx_source TEXT NOT NULL DEFAULT 'station_status',
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'authenticated')),
  is_free INTEGER NOT NULL DEFAULT 0 CHECK (is_free IN (0, 1)),
  is_anomaly INTEGER NOT NULL DEFAULT 0 CHECK (is_anomaly IN (0, 1)),
  observed_at TEXT NOT NULL,
  run_id TEXT NOT NULL,
  PRIMARY KEY (domain, raw_model, model_slug, group_name, lane, kind, tier, visibility)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS station_decisions (
  run_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  canonical_domain TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('priced', 'flagged', 'mirror_alias', 'gateway_only', 'dropped')),
  reason TEXT NOT NULL DEFAULT '',
  is_flagged INTEGER NOT NULL DEFAULT 0 CHECK (is_flagged IN (0, 1)),
  quote_count INTEGER NOT NULL DEFAULT 0,
  model_count INTEGER NOT NULL DEFAULT 0,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (run_id, domain)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_quote_facts_visibility_domain ON quote_facts (visibility, domain, model_slug);
CREATE INDEX IF NOT EXISTS idx_quote_facts_lookup ON quote_facts (domain, group_name, raw_model);
CREATE INDEX IF NOT EXISTS idx_quote_facts_slug_vis ON quote_facts (model_slug, visibility, is_anomaly);
CREATE INDEX IF NOT EXISTS idx_catalog_models_domain ON catalog_models (domain, visibility);
CREATE INDEX IF NOT EXISTS idx_decisions_run_decision ON station_decisions (run_id, decision);
CREATE INDEX IF NOT EXISTS idx_raw_meta_unlisted ON station_raw_meta (unlisted, pricing_schema);

CREATE VIEW IF NOT EXISTS v_public_quotes AS
SELECT * FROM quote_facts WHERE visibility = 'public' AND is_anomaly = 0;

CREATE VIEW IF NOT EXISTS v_authenticated_quotes AS
SELECT * FROM quote_facts WHERE visibility = 'authenticated';

CREATE VIEW IF NOT EXISTS v_catalog_only_domains AS
SELECT DISTINCT c.domain
FROM catalog_models c
WHERE NOT EXISTS (
  SELECT 1 FROM quote_facts q WHERE q.domain = c.domain AND q.visibility = 'public' AND q.is_anomaly = 0
);
"""

_QUOTE_UPSERT_SQL = """
INSERT INTO quote_facts
  (domain, raw_model, model_slug, group_name, lane, kind, unit, currency, tier,
   input_cny, output_cny, cache_cny, call_cny,
   input_usd, output_usd, cache_usd, call_usd,
   group_ratio, is_primary_in_lane, fx_source, visibility,
   is_free, is_anomaly, observed_at, run_id)
VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(domain, raw_model, model_slug, group_name, lane, kind, tier, visibility) DO UPDATE SET
  unit = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.unit ELSE quote_facts.unit END,
  currency = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.currency ELSE quote_facts.currency END,
  input_cny = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.input_cny ELSE quote_facts.input_cny END,
  output_cny = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.output_cny ELSE quote_facts.output_cny END,
  cache_cny = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.cache_cny ELSE quote_facts.cache_cny END,
  call_cny = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.call_cny ELSE quote_facts.call_cny END,
  input_usd = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.input_usd ELSE quote_facts.input_usd END,
  output_usd = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.output_usd ELSE quote_facts.output_usd END,
  cache_usd = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.cache_usd ELSE quote_facts.cache_usd END,
  call_usd = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.call_usd ELSE quote_facts.call_usd END,
  group_ratio = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.group_ratio ELSE quote_facts.group_ratio END,
  is_primary_in_lane = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.is_primary_in_lane ELSE quote_facts.is_primary_in_lane END,
  fx_source = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.fx_source ELSE quote_facts.fx_source END,
  is_free = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.is_free ELSE quote_facts.is_free END,
  is_anomaly = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.is_anomaly ELSE quote_facts.is_anomaly END,
  observed_at = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.observed_at ELSE quote_facts.observed_at END,
  run_id = CASE WHEN excluded.observed_at >= quote_facts.observed_at THEN excluded.run_id ELSE quote_facts.run_id END
"""


def _parse_dt(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _display_name(name: Any, domain: str) -> str:
    """Match tools/build.py:display_name without importing heavy HTML/chart modules."""
    n = _WS_RE.sub(" ", str(name or "").strip())
    norm = _NORM_SEP_RE.sub(" ", n).strip().lower()
    if not n or len(n) > 24 or norm in _GENERIC_SITE_NAMES or _DIGITS6_RE.search(n) or _AD_NAME_RE.search(n):
        return domain
    return n


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _normalize_iso_utc(value: Any, *, field: str = "observed_at") -> str:
    """Normalize any ISO-8601 timestamp into fixed-width UTC `YYYY-MM-DDTHH:MM:SS.ffffffZ`."""
    text = _assert_safe_text(value, field)
    if not text:
        raise ValueError(f"empty timestamp in {field}")
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"invalid ISO timestamp in {field}: {text[:48]}") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


_SAFE_TEXT_CACHE: dict[str, bool] = {}
_SLUG_CACHE: dict[str, str] = {}


def _slugify_cached(canon: str) -> str:
    s = _SLUG_CACHE.get(canon)
    if s is None:
        s = P.slugify(canon)[:200]
        if len(_SLUG_CACHE) > 200_000:
            _SLUG_CACHE.clear()
        _SLUG_CACHE[canon] = s
    return s


def _is_safe_text(text: str) -> bool:
    if not text:
        return True
    cached = _SAFE_TEXT_CACHE.get(text)
    if cached is not None:
        return cached
    ok = not (
        _SECRET_TOKEN_RE.search(text)
        or _EMAIL_RE.search(text)
        or _HOST_PATH_RE.search(text)
    )
    if len(_SAFE_TEXT_CACHE) > 200_000:
        _SAFE_TEXT_CACHE.clear()
    _SAFE_TEXT_CACHE[text] = ok
    return ok


def _assert_safe_text(value: Any, field: str = "value") -> str:
    text = str(value if value is not None else "").strip()
    if _SECRET_TOKEN_RE.search(text):
        raise ValueError(f"secret-like token rejected in {field}")
    if _EMAIL_RE.search(text):
        raise ValueError(f"email address rejected in {field}")
    if _HOST_PATH_RE.search(text):
        raise ValueError(f"host path rejected in {field}")
    return text


def _assert_safe_hash(value: Any, field: str = "hash", *, allow_empty: bool = False) -> str:
    text = str(value if value is not None else "").strip()
    if not text:
        if allow_empty:
            return ""
        raise ValueError(f"empty hash in {field}")
    if not _HEX_HASH_RE.match(text):
        _assert_safe_text(text, field)
        raise ValueError(f"invalid hex hash in {field}")
    return text.lower()


def _safe_domain(value: Any) -> str:
    dom = _assert_safe_text(value, "domain").lower()
    if not _SAFE_DOMAIN_RE.match(dom):
        raise ValueError(f"invalid domain: {dom[:64]}")
    return dom


def _finite_float(val: Any) -> float | None:
    if isinstance(val, bool) or val is None:
        return None
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _round_opt(val: Any, nd: int = 6) -> float | None:
    f = _finite_float(val)
    return round(f, nd) if f is not None else None


def open_store(db_path: Path = DEFAULT_DB) -> sqlite3.Connection:
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(db_path), timeout=30.0)
    con.execute("PRAGMA busy_timeout = 30000")
    con.execute("PRAGMA temp_store = MEMORY")
    con.execute("PRAGMA cache_size = -65536")
    con.executescript(SCHEMA_SQL)
    return con


def record_observation(
    con: sqlite3.Connection,
    *,
    event_id: str,
    domain: str,
    source: str,
    scope: str,
    observed_at: str,
    payload_hash: str,
    run_id: str,
    parser_version: str = PARSER_VERSION,
    quality: str = "ok",
) -> bool:
    """Idempotently record an observation event. Returns True if newly inserted, False on replay."""
    dom = _safe_domain(domain)
    eid = _assert_safe_text(event_id, "event_id")[:64]
    src = _assert_safe_text(source, "source")[:80]
    scp = _assert_safe_text(scope, "scope")[:48]
    obs = _normalize_iso_utc(observed_at, field="observed_at")
    ph = _assert_safe_hash(payload_hash, "payload_hash")
    rid = _assert_safe_text(run_id, "run_id")[:80]
    pv = _assert_safe_text(parser_version, "parser_version")[:32]
    ql = _assert_safe_text(quality, "quality")[:32]

    cur = con.execute(
        """INSERT OR IGNORE INTO observations
           (event_id, domain, source, scope, observed_at, payload_hash, parser_version, quality, run_id)
           VALUES (?,?,?,?,?,?,?,?,?)""",
        (eid, dom, src, scp, obs, ph, pv, ql, rid),
    )
    return cur.rowcount > 0


def upsert_station_identity(
    con: sqlite3.Connection,
    *,
    domain: str,
    canonical_domain: str | None = None,
    system_type: str = "unknown",
    visibility: str = "public",
    unlisted: bool = False,
    observed_at: str | None = None,
) -> None:
    if visibility not in ("public", "authenticated"):
        raise ValueError(f"invalid visibility: {visibility}")
    dom = _safe_domain(domain)
    canon = _safe_domain(canonical_domain or dom)
    st = _assert_safe_text(system_type or "unknown", "system_type")[:32] or "unknown"
    ts = _normalize_iso_utc(observed_at or _now_iso(), field="observed_at")
    unl = 1 if unlisted else 0
    con.execute(
        """INSERT INTO station_identity
           (domain, canonical_domain, system_type, visibility, unlisted, first_seen_at, last_seen_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(domain) DO UPDATE SET
             canonical_domain = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at THEN excluded.canonical_domain ELSE station_identity.canonical_domain END,
             system_type = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at AND excluded.system_type != 'unknown' THEN excluded.system_type ELSE station_identity.system_type END,
             visibility = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at THEN excluded.visibility ELSE station_identity.visibility END,
             unlisted = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at THEN excluded.unlisted ELSE station_identity.unlisted END,
             first_seen_at = MIN(station_identity.first_seen_at, excluded.first_seen_at),
             last_seen_at = MAX(station_identity.last_seen_at, excluded.last_seen_at),
             updated_at = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at THEN excluded.updated_at ELSE station_identity.updated_at END""",
        (dom, canon, st, visibility, unl, ts, ts, _now_iso()),
    )


def upsert_station_alias(
    con: sqlite3.Connection,
    *,
    alias_domain: str,
    canonical_domain: str,
    merge_reason: str,
    observed_at: str,
    run_id: str,
) -> None:
    al = _safe_domain(alias_domain)
    canon = _safe_domain(canonical_domain)
    mr = _assert_safe_text(merge_reason, "merge_reason")[:64]
    ts = _normalize_iso_utc(observed_at, field="observed_at")
    rid = _assert_safe_text(run_id, "run_id")[:80]
    con.execute(
        """INSERT INTO station_alias
           (alias_domain, canonical_domain, merge_reason, observed_at, run_id)
           VALUES (?,?,?,?,?)
           ON CONFLICT(alias_domain) DO UPDATE SET
             canonical_domain = CASE WHEN excluded.observed_at >= station_alias.observed_at THEN excluded.canonical_domain ELSE station_alias.canonical_domain END,
             merge_reason = CASE WHEN excluded.observed_at >= station_alias.observed_at THEN excluded.merge_reason ELSE station_alias.merge_reason END,
             observed_at = CASE WHEN excluded.observed_at >= station_alias.observed_at THEN excluded.observed_at ELSE station_alias.observed_at END,
             run_id = CASE WHEN excluded.observed_at >= station_alias.observed_at THEN excluded.run_id ELSE station_alias.run_id END""",
        (al, canon, mr, ts, rid),
    )


def upsert_station_raw_meta(
    con: sqlite3.Connection,
    *,
    domain: str,
    observed_at: str,
    run_id: str,
    system_type: str = "unknown",
    system_name: str = "",
    display_name: str = "",
    price: float | None = None,
    topup_price: float | None = None,
    quota_per_unit: float | None = None,
    usd_exchange_rate: float | None = None,
    currency: str = "",
    quota_display_type: str = "",
    fx_ambiguous: bool = False,
    verified_topup_cny: bool = False,
    self_use_mode: bool = False,
    all_groups: Any = None,
    all_groups_json: str | None = None,
    pricing_schema: str = "unknown",
    unlisted: bool = False,
    status_sha256: str = "",
    pricing_sha256: str = "",
) -> None:
    """Persist lossless raw station status/billing metadata with strict secret & monotonic guards."""
    dom = _safe_domain(domain)
    ts = _normalize_iso_utc(observed_at, field="observed_at")
    rid = _assert_safe_text(run_id, "run_id")[:80]
    st_type = _assert_safe_text(system_type or "unknown", "system_type")[:32] or "unknown"
    sn = _assert_safe_text(system_name, "system_name")[:120]
    dn = _assert_safe_text(display_name or dom, "display_name")[:120]
    cur = _assert_safe_text(currency, "currency")[:24]
    qdt = _assert_safe_text(quota_display_type, "quota_display_type")[:24]
    psch = _assert_safe_text(pricing_schema or "unknown", "pricing_schema")[:32] or "unknown"
    s_sha = _assert_safe_hash(status_sha256, "status_sha256", allow_empty=True)
    p_sha = _assert_safe_hash(pricing_sha256, "pricing_sha256", allow_empty=True)

    if all_groups_json is not None:
        ag_json = _assert_safe_text(all_groups_json, "all_groups_json")
    elif all_groups is not None:
        ag_json = _assert_safe_text(
            json.dumps(all_groups, ensure_ascii=False, separators=(",", ":")),
            "all_groups_json",
        )
    else:
        ag_json = "[]"

    con.execute(
        """INSERT INTO station_raw_meta
           (domain, system_type, system_name, display_name, price, topup_price,
            quota_per_unit, usd_exchange_rate, currency, quota_display_type,
            fx_ambiguous, verified_topup_cny, self_use_mode, all_groups_json,
            pricing_schema, unlisted, status_sha256, pricing_sha256, observed_at, run_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(domain) DO UPDATE SET
             system_type = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at AND excluded.system_type != 'unknown' THEN excluded.system_type ELSE station_raw_meta.system_type END,
             system_name = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.system_name ELSE station_raw_meta.system_name END,
             display_name = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.display_name ELSE station_raw_meta.display_name END,
             price = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.price ELSE station_raw_meta.price END,
             topup_price = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.topup_price ELSE station_raw_meta.topup_price END,
             quota_per_unit = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.quota_per_unit ELSE station_raw_meta.quota_per_unit END,
             usd_exchange_rate = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.usd_exchange_rate ELSE station_raw_meta.usd_exchange_rate END,
             currency = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.currency ELSE station_raw_meta.currency END,
             quota_display_type = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.quota_display_type ELSE station_raw_meta.quota_display_type END,
             fx_ambiguous = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.fx_ambiguous ELSE station_raw_meta.fx_ambiguous END,
             verified_topup_cny = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.verified_topup_cny ELSE station_raw_meta.verified_topup_cny END,
             self_use_mode = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.self_use_mode ELSE station_raw_meta.self_use_mode END,
             all_groups_json = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.all_groups_json ELSE station_raw_meta.all_groups_json END,
             pricing_schema = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.pricing_schema ELSE station_raw_meta.pricing_schema END,
             unlisted = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.unlisted ELSE station_raw_meta.unlisted END,
             status_sha256 = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.status_sha256 ELSE station_raw_meta.status_sha256 END,
             pricing_sha256 = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.pricing_sha256 ELSE station_raw_meta.pricing_sha256 END,
             observed_at = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.observed_at ELSE station_raw_meta.observed_at END,
             run_id = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.run_id ELSE station_raw_meta.run_id END""",
        (
            dom,
            st_type,
            sn,
            dn,
            _round_opt(price, 6),
            _round_opt(topup_price, 6),
            _round_opt(quota_per_unit, 4),
            _round_opt(usd_exchange_rate, 6),
            cur,
            qdt,
            1 if fx_ambiguous else 0,
            1 if verified_topup_cny else 0,
            1 if self_use_mode else 0,
            ag_json,
            psch,
            1 if unlisted else 0,
            s_sha,
            p_sha,
            ts,
            rid,
        ),
    )


def upsert_catalog_models(
    con: sqlite3.Connection,
    *,
    domain: str,
    models: Iterable[str],
    source: str,
    visibility: str = "authenticated",
    group_name: str = "",
    observed_at: str | None = None,
    run_id: str = "manual",
) -> int:
    """Persist model catalog availability ONLY. Never touches quote_facts.

    PK is `(domain, group_name, model_name, visibility)` so multi-group models are preserved losslessly.
    """
    if visibility not in ("public", "authenticated"):
        raise ValueError(f"invalid visibility: {visibility}")
    dom = _safe_domain(domain)
    src = _assert_safe_text(source, "source")[:80]
    grp = _assert_safe_text(group_name, "group_name")[:160]
    ts = _normalize_iso_utc(observed_at or _now_iso(), field="observed_at")
    rid = _assert_safe_text(run_id, "run_id")[:80]

    rows = []
    seen: set[str] = set()
    for m in models:
        ms = _assert_safe_text(m, "model_name")[:240]
        if not ms or ms in seen:
            continue
        seen.add(ms)
        rows.append((dom, grp, ms, src, "catalog", visibility, ts, rid))
    if not rows:
        return 0
    con.executemany(
        """INSERT INTO catalog_models
           (domain, group_name, model_name, source, scope, visibility, observed_at, run_id)
           VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(domain, group_name, model_name, visibility) DO UPDATE SET
             source = CASE WHEN excluded.observed_at >= catalog_models.observed_at THEN excluded.source ELSE catalog_models.source END,
             scope = CASE WHEN excluded.observed_at >= catalog_models.observed_at THEN excluded.scope ELSE catalog_models.scope END,
             observed_at = CASE WHEN excluded.observed_at >= catalog_models.observed_at THEN excluded.observed_at ELSE catalog_models.observed_at END,
             run_id = CASE WHEN excluded.observed_at >= catalog_models.observed_at THEN excluded.run_id ELSE catalog_models.run_id END""",
        rows,
    )
    return len(rows)


def upsert_quote_facts(
    con: sqlite3.Connection,
    *,
    domain: str,
    quotes: Iterable[dict[str, Any]],
    visibility: str,
    observed_at: str,
    run_id: str,
) -> int:
    """Persist lossless structured quote facts with strict visibility & monotonic observed_at guards.

    PK is `(domain, raw_model, model_slug, group_name, lane, kind, tier, visibility)` so multiple
    raw model aliases in the same group (e.g. `gpt-5.4` vs `gpt-5.4-high`) and multiple groups for
    the same model are preserved losslessly.
    """
    if visibility not in ("public", "authenticated"):
        raise ValueError(f"invalid visibility: {visibility}")
    dom = _safe_domain(domain)
    ts = _normalize_iso_utc(observed_at, field="observed_at")
    rid = _assert_safe_text(run_id, "run_id")[:80]

    rows = []
    for q in quotes:
        raw_m_val = q.get("raw_model")
        slug_val = q.get("model_slug")
        if raw_m_val is None or not str(raw_m_val).strip():
            raw_m_val = slug_val
        raw_model = _assert_safe_text(raw_m_val, "raw_model")[:240]
        if not raw_model:
            continue
        if slug_val is None or not str(slug_val).strip():
            slug_val = P.slugify(P.canonical_model(raw_model))
        slug = _assert_safe_text(slug_val, "model_slug")[:200]
        if not slug:
            continue
        grp = _assert_safe_text(q.get("group_name") or "default", "group_name")[:160]
        lane = _assert_safe_text(q.get("lane") or "standard", "lane")[:32]
        kind = _assert_safe_text(q.get("kind") or "token", "kind")[:24]
        unit = _assert_safe_text(q.get("unit") or ("per_call" if kind == "call" else "1M_tokens"), "unit")[:24]
        cur = _assert_safe_text(q.get("currency") or "CNY", "currency")[:16]
        tier = _assert_safe_text(q.get("tier") or "standard", "tier")[:32]
        fx = _assert_safe_text(q.get("fx_source") or "station_status", "fx_source")[:64]
        rows.append((
            dom,
            raw_model,
            slug,
            grp,
            lane,
            kind,
            unit,
            cur,
            tier,
            _round_opt(q.get("input_cny"), 6),
            _round_opt(q.get("output_cny"), 6),
            _round_opt(q.get("cache_cny"), 6),
            _round_opt(q.get("call_cny"), 6),
            _round_opt(q.get("input_usd"), 6),
            _round_opt(q.get("output_usd"), 6),
            _round_opt(q.get("cache_usd"), 6),
            _round_opt(q.get("call_usd"), 6),
            _round_opt(q.get("group_ratio"), 6),
            1 if q.get("is_primary_in_lane", True) else 0,
            fx,
            visibility,
            1 if q.get("is_free") else 0,
            1 if q.get("is_anomaly") else 0,
            ts,
            rid,
        ))
    if not rows:
        return 0
    con.executemany(_QUOTE_UPSERT_SQL, rows)
    return len(rows)


# ---------------------------------------------------------------- upstream raw sync helpers
def _seed_order_for(root: Path) -> dict[str, int]:
    """Position of each domain in `<root>/seeds.txt` (earlier = listed longer, matching build.py)."""
    out: dict[str, int] = {}
    p = root / "seeds.txt"
    if not p.is_file():
        return out
    try:
        for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
            d = line.split("#", 1)[0].strip().lower()
            if d and d not in out:
                out[d] = len(out)
    except Exception:
        pass
    return out


def _detect_pricing_schema(pr: Any) -> str:
    if not isinstance(pr, dict):
        return "missing_or_invalid"
    data = pr.get("data")
    if isinstance(data, list):
        if not data:
            return "new_api_empty_list"
        for m in data[:25]:
            if isinstance(m, dict) and isinstance(m.get("group_price"), dict) and not isinstance(m.get("model_ratio"), (int, float)):
                return "new_api_group_price"
        return "new_api_list"
    if isinstance(data, dict):
        return "dict_data"
    return "missing_or_invalid"


def _detect_currency(status: dict[str, Any]) -> tuple[str, str]:
    qdt = str(status.get("quota_display_type") or "").strip().upper()[:16]
    if qdt == "CUSTOM":
        sym = str(status.get("custom_currency_symbol") or "").strip()[:8]
        cur = f"CUSTOM:{sym}" if sym and _is_safe_text(sym) else "CUSTOM"
        return cur, qdt
    if qdt:
        return qdt, qdt
    if status.get("display_in_currency") is True:
        return "USD", ""
    return "", ""


def _detect_fx_source(status: dict[str, Any], pr_data: list[Any], meta: dict[str, Any]) -> str:
    if status.get("verified_topup_cny") is True:
        return "verified_topup_cny"
    if meta.get("topup_price") is None:
        return "unknown_topup_price"
    raw_p = _finite_float(status.get("price"))
    if P._detect_cny_divided_by_fx_rate(status, pr_data) is not None:
        return "cny_divided_by_fx"
    if raw_p is not None and P._usd_priced_commercial_effective_cny(status, raw_p) is not None:
        return "commercial_usd_fx"
    if raw_p is not None and P._is_untouched_default_73_on_cny_1to1(status, raw_p):
        return "untouched_default_73_cny_1to1"
    return "station_status"


def _sanitize_groups_for_meta(
    raw_groups: list[dict[str, Any]] | None,
    pr: dict[str, Any] | None,
) -> tuple[str, int]:
    """Build a screened JSON array of station groups for station_raw_meta.all_groups_json."""
    screened = 0
    items: list[dict[str, Any]] = []
    if raw_groups:
        src = raw_groups
    elif isinstance(pr, dict):
        gr = pr.get("group_ratio") if isinstance(pr.get("group_ratio"), dict) else {}
        ug = pr.get("usable_group") if isinstance(pr.get("usable_group"), dict) else {}
        gmeta = P._precompute_group_meta(gr, ug)
        src = [
            {
                "name": g,
                "ratio": r,
                "desc": gmeta[g][0],
                "selectable": (not ug) or g in ug,
                "caveats": gmeta[g][3],
                "welfare": gmeta[g][2] or r == 0,
            }
            for g, r in sorted(gr.items(), key=lambda kv: (kv[1] if isinstance(kv[1], (int, float)) else 9e9))
            if isinstance(r, (int, float))
        ]
    else:
        src = []

    for g in src:
        if not isinstance(g, dict):
            continue
        name = str(g.get("name") or "").strip()[:160]
        if not name or not _is_safe_text(name):
            screened += 1
            continue
        desc_raw = str(g.get("desc") or "").strip()[:160] if g.get("desc") else ""
        if desc_raw and not _is_safe_text(desc_raw):
            desc_raw = ""
            screened += 1
        cavs = [str(c).strip()[:48] for c in (g.get("caveats") or []) if isinstance(c, str) and _is_safe_text(c)]
        items.append({
            "name": name,
            "ratio": _round_opt(g.get("ratio"), 6),
            "desc": desc_raw or None,
            "selectable": bool(g.get("selectable", True)),
            "caveats": cavs,
            "welfare": bool(g.get("welfare", False)),
        })
    encoded = json.dumps(items, ensure_ascii=False, separators=(",", ":"))
    if not _is_safe_text(encoded):
        minimal = [{"name": x["name"], "ratio": x["ratio"], "selectable": x["selectable"]} for x in items]
        encoded = json.dumps(minimal, ensure_ascii=False, separators=(",", ":"))
        screened += 1
        if not _is_safe_text(encoded):
            encoded = "[]"
    return encoded, screened


def _extract_unpriced_catalog(
    pr_data: list[Any],
    priced_raw_models: set[str],
) -> tuple[list[tuple[str, str]], int]:
    """Extract multi-group catalog availability for models in `pricing.data` that yielded no quotes."""
    out: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    screened = 0
    for m in pr_data:
        if not isinstance(m, dict):
            continue
        name = str(m.get("model_name") or "").strip()[:240]
        if not name or name in priced_raw_models:
            continue
        if not _is_safe_text(name):
            screened += 1
            continue
        grps: list[str] = []
        eg = m.get("enable_groups")
        if isinstance(eg, list):
            for g in eg:
                gs = str(g or "").strip()[:160]
                if gs:
                    grps.append(gs)
        gp = m.get("group_price")
        if isinstance(gp, dict):
            for g in gp.keys():
                gs = str(g or "").strip()[:160]
                if gs and gs not in grps:
                    grps.append(gs)
        if not grps:
            grps = [""]
        for gs in grps:
            if gs and not _is_safe_text(gs):
                screened += 1
                continue
            key = (gs, name)
            if key not in seen:
                seen.add(key)
                out.append(key)
    return out, screened


def _read_gz_bytes(fpath: Path) -> tuple[str, bytes | None]:
    dom_guess = fpath.name[:-8].lower()
    try:
        with gzip.open(fpath, "rb") as fh:
            return dom_guess, fh.read()
    except Exception:
        return dom_guess, None


def _merge_mirrors_upstream(
    stations: dict[str, dict[str, Any]],
    intel: dict[str, Any],
    order: dict[str, int],
) -> dict[str, str]:
    """Mirror merge matching tools/build.py:452-483, parameterized by `order` from target `--root`.

    Returns `{merged_alias_domain: surviving_canonical_domain}` and mutates `stations` in place.
    """
    groups: dict[tuple[str, str], list[str]] = defaultdict(list)
    for dom, st in stations.items():
        if psl.shared_host_of(dom):
            root_dom = psl.registrable_root(dom)
        else:
            root_dom = (intel.get(dom) or {}).get("root") or psl.registrable_root(dom)
        if st["display_name"] == dom:
            continue
        groups[(root_dom, st["display_name"].lower())].append(dom)

    alias_to_canon: dict[str, str] = {}
    for (root_dom, _), doms in groups.items():
        if len(doms) < 2:
            continue
        root_l = str(root_dom).strip().lower()
        max_healthy = max(
            (int(stations[d].get("primary_quote_count") or 0) for d in doms if int(stations[d].get("consec_fail") or 0) < 3),
            default=0,
        )

        def _mirror_key(d: str) -> tuple[int, int, int, int, int, int, int]:
            healthy = 0 if int(stations[d].get("consec_fail") or 0) >= 3 else 1
            cnt = int(stations[d].get("primary_quote_count") or 0)
            d_l = str(d).strip().lower()
            is_root = 1 if (not psl.shared_host_of(d_l) and d_l == root_l) else 0
            root_preferred = (
                1
                if (is_root and healthy and (max_healthy == 0 or cnt >= max_healthy * 0.85))
                else 0
            )
            return (
                healthy,
                root_preferred,
                cnt,
                int((stations[d]["fetched_ts"] // 86400) if stations[d].get("fetched_ts") else 0),
                is_root,
                -order.get(d, len(order)),
                -len(d),
            )

        main = max(doms, key=_mirror_key)
        for d in doms:
            if d != main:
                stations[main].setdefault("aliases", []).append(d)
                stations[main]["aliases"] += stations[d].get("aliases") or []
                alias_to_canon[d] = main
    for d in alias_to_canon:
        stations.pop(d, None)
    return alias_to_canon


def _compute_upstream_flags(
    stations: dict[str, dict[str, Any]],
    data_dir: Path,
) -> dict[str, str]:
    """Compute flagged stations & reasons purely from upstream `data/verifications/latest.json`
    and `data/probes.json` using the exact rules of `ingest_d1.py` & `scoring.py`.

    ZERO dependency on `v2/apps/web/public/_internal_snap/stations.json`!
    """
    raw_verif_map = V.load_latest(data_dir)
    probe_map = probes.load_probe_summary(data_dir)

    verif_by_root: dict[str, dict[str, Any]] = {}
    for vd, vr in raw_verif_map.items():
        if not isinstance(vr, dict) or psl.shared_host_of(vd):
            continue
        r = psl.registrable_root(vd)
        if r and r not in verif_by_root:
            verif_by_root[r] = vr

    def _resolve_verif(dom: str, aliases: list[str]) -> dict[str, Any] | None:
        vr = raw_verif_map.get(dom)
        if vr:
            return vr
        for al in aliases:
            vr = raw_verif_map.get(al)
            if vr:
                return vr
        if not psl.shared_host_of(dom):
            r = psl.registrable_root(dom)
            if r in raw_verif_map:
                return raw_verif_map[r]
            if r in verif_by_root:
                return verif_by_root[r]
        return None

    flagged: dict[str, str] = {}
    for dom, st in stations.items():
        vr = _resolve_verif(dom, list(st.get("aliases") or []))
        verdict = str((vr or {}).get("verdict") or "").strip().lower()
        probe = probe_map.get(dom)
        _, p_stage, cap_reason = S.score_probe(probe)
        if verdict in S.FLAGGED_VERDICTS:
            flagged[dom] = verdict
        elif p_stage == 2 and bool(cap_reason):
            flagged[dom] = cap_reason[:120]
    return flagged


def _classify_closed_catalog_visibility(entry: dict[str, Any], src: str) -> str:
    explicit = str(entry.get("visibility") or "").strip().lower()
    if explicit in ("public", "authenticated"):
        return explicit
    s = src.lower()
    if any(tok in s for tok in ("auth", "vault", "sub2api", "newapi_l1", "postlogin", "onboarding")):
        return "authenticated"
    return "public"


def _apply_sql_anomaly_flags(
    con: sqlite3.Connection,
    run_id: str,
    *,
    wi: float,
    wo: float,
    anom_factor: float,
    high_anom_factor: float,
) -> int:
    """Compute exact build.py standard-lane model medians in-DB and mark extreme outliers as is_anomaly=1."""
    std_vals: dict[tuple[str, str], list[float]] = defaultdict(list)
    all_vals: dict[tuple[str, str], list[float]] = defaultdict(list)
    w_sum = wi + wo

    for slug, kind, lane, in_c, out_c, call_c in con.execute(
        """SELECT model_slug, kind, lane, input_cny, output_cny, call_cny
           FROM quote_facts
           WHERE visibility = 'public' AND is_primary_in_lane = 1 AND is_free = 0 AND lane != 'welfare'"""
    ):
        if kind == "token":
            if in_c is None and out_c is None:
                continue
            iv = in_c or 0.0
            ov = out_c if out_c is not None else iv
            v = (iv * wi + ov * wo) / w_sum
        else:
            v = call_c
        if v is None or v <= 0:
            continue
        ck = (slug, kind)
        all_vals[ck].append(v)
        if lane == "standard":
            std_vals[ck].append(v)

    med_rows: list[tuple[str, str, float, float]] = []
    for ck, all_vs in all_vals.items():
        std_vs = std_vals.get(ck) or []
        base = std_vs if len(std_vs) >= 4 else all_vs
        if len(base) < 4:
            continue
        base.sort()
        med = base[len(base) // 2]
        if med > 0:
            med_rows.append((ck[0], ck[1], med / anom_factor, med * high_anom_factor))

    if not med_rows:
        return 0

    con.execute("DROP TABLE IF EXISTS temp._med_bounds")
    con.execute(
        """CREATE TEMP TABLE _med_bounds (
             model_slug TEXT NOT NULL,
             kind TEXT NOT NULL,
             lo REAL NOT NULL,
             hi REAL NOT NULL,
             PRIMARY KEY (model_slug, kind)
           ) WITHOUT ROWID"""
    )
    con.executemany("INSERT INTO temp._med_bounds (model_slug, kind, lo, hi) VALUES (?,?,?,?)", med_rows)

    cur = con.execute(
        """UPDATE quote_facts
           SET is_anomaly = 1
           WHERE visibility = 'public'
             AND run_id = ?
             AND is_free = 0
             AND lane != 'welfare'
             AND EXISTS (
               SELECT 1 FROM temp._med_bounds m
               WHERE m.model_slug = quote_facts.model_slug
                 AND m.kind = quote_facts.kind
                 AND (
                   (quote_facts.kind = 'token'
                    AND (quote_facts.input_cny IS NOT NULL OR quote_facts.output_cny IS NOT NULL)
                    AND ((COALESCE(quote_facts.input_cny, 0.0) * ? + COALESCE(quote_facts.output_cny, COALESCE(quote_facts.input_cny, 0.0)) * ?) / ?) > 0
                    AND (
                      ((COALESCE(quote_facts.input_cny, 0.0) * ? + COALESCE(quote_facts.output_cny, COALESCE(quote_facts.input_cny, 0.0)) * ?) / ?) < m.lo
                      OR ((COALESCE(quote_facts.input_cny, 0.0) * ? + COALESCE(quote_facts.output_cny, COALESCE(quote_facts.input_cny, 0.0)) * ?) / ?) > m.hi
                    ))
                   OR
                   (quote_facts.kind = 'call'
                    AND quote_facts.call_cny IS NOT NULL
                    AND quote_facts.call_cny > 0
                    AND (quote_facts.call_cny < m.lo OR quote_facts.call_cny > m.hi))
                 )
             )""",
        (run_id, wi, wo, w_sum, wi, wo, w_sum, wi, wo, w_sum),
    )
    marked = int(cur.rowcount or 0)
    con.execute("DROP TABLE IF EXISTS temp._med_bounds")
    return marked


def sync_from_repo(
    root: Path = ROOT,
    db_path: Path | None = None,
    run_id: str | None = None,
) -> dict[str, Any]:
    """Ingest sanitized upstream raw snapshots, states, verifications, and closed-catalog metadata
    into the isolated zero-secret shadow fact store using bounded-memory streaming.

    NEVER reads `v2/apps/web/public/_internal_snap/*` and NEVER touches remote D1 or production JSONs.
    """
    t_sync_start = time.perf_counter()
    root = Path(root)
    data_dir = root / "data"
    target_db = Path(db_path) if db_path else (data_dir / "ops" / "relay-facts-shadow.db")
    now = datetime.now(timezone.utc)
    now_ts = now.timestamp()
    now_iso = now.strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    rid = _assert_safe_text(run_id or f"facts_{now.strftime('%Y%m%dT%H%M%SZ')}", "run_id")[:80]

    cfg_path = root / "config.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.is_file() else {}
    state_path = data_dir / "stations-state.json"
    state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.is_file() else {}
    intel_path = data_dir / "intel.json"
    intel = psl.sanitize_intel(json.loads(intel_path.read_text(encoding="utf-8")) if intel_path.is_file() else {})

    exclude = frozenset(str(x).strip().lower() for x in (cfg.get("exclude_domains") or []) if str(x).strip())
    hide_after_days = int(cfg.get("hide_after_days", 30))
    stale_days = int(cfg.get("stale_days", 2))
    hide_secs = float(timedelta(days=hide_after_days).total_seconds())
    stale_secs = float(timedelta(days=stale_days).total_seconds())
    wi = float(cfg.get("mix_input_weight", 3))
    wo = float(cfg.get("mix_output_weight", 1))
    anom_factor = float(cfg.get("anomaly_factor", 30))
    high_anom_factor = float(cfg.get("high_anomaly_factor", max(120.0, anom_factor * 4)))

    order = _seed_order_for(root)
    raw_dir = data_dir / "raw"

    def _snap_file_key(f: Path) -> tuple[int, int, int, str]:
        dom_l = f.name[:-8].lower()
        root_scope = dom_l if psl.shared_host_of(dom_l) else psl.registrable_root(dom_l)
        is_root = 0 if (not psl.shared_host_of(dom_l) and dom_l == root_scope) else 1
        return (is_root, len(dom_l), order.get(dom_l, len(order)), f.name)

    files = (
        sorted(raw_dir.glob("*.json.gz"), key=_snap_file_key)
        if raw_dir.is_dir()
        else []
    )

    by_hash: dict[str, str] = {}
    stations: dict[str, dict[str, Any]] = {}
    all_raw_meta: dict[str, tuple[str, dict[str, Any]]] = {}
    identity_rows: dict[str, tuple[str, str, str, str, int, str, str, str]] = {}
    alias_rows: dict[str, tuple[str, str, str, str, str]] = {}
    decision_rows: dict[str, tuple[str, str, str, str, str, int, int, int, str]] = {}
    observation_rows: list[tuple[str, str, str, str, str, str, str, str, str]] = []
    cat_rows_map: dict[tuple[str, str, str, str], tuple[str, str, str, str, str, str, str, str]] = {}
    screened_total = 0
    skipped_older_domains = 0
    written_quote_rows = 0

    def _add_raw_meta(dom: str, obs_iso: str, rm: dict[str, Any], unlisted_override: int | None = None) -> None:
        if unlisted_override is not None:
            rm = {**rm, "unlisted": unlisted_override}
        prev = all_raw_meta.get(dom)
        if prev is None or obs_iso >= prev[0]:
            all_raw_meta[dom] = (obs_iso, rm)

    def _add_identity(dom: str, canon: str, sys_type: str, vis: str, unlisted: int, obs_iso: str) -> None:
        prev = identity_rows.get(dom)
        if prev is None or obs_iso >= prev[6]:
            identity_rows[dom] = (dom, canon, sys_type, vis, unlisted, obs_iso, obs_iso, now_iso)

    def _add_obs(dom: str, source: str, scope: str, obs_iso: str, ph: str, quality: str) -> None:
        eid = hashlib.sha256(f"{dom}|{source}|{scope}|{obs_iso}|{ph}".encode()).hexdigest()[:32]
        observation_rows.append((eid, dom, source, scope, obs_iso, ph, PARSER_VERSION, quality, rid))

    def _add_unpriced_cat(dom: str, items: list[tuple[str, str]], obs_iso: str) -> None:
        for grp, mn in items:
            key = (dom, grp, mn, "public")
            prev = cat_rows_map.get(key)
            if prev is None or obs_iso >= prev[6]:
                cat_rows_map[key] = (dom, grp, mn, "raw_unpriced_catalog", "catalog", "public", obs_iso, rid)

    con = open_store(target_db)
    try:
        with con:
            is_cold_quotes = con.execute("SELECT 1 FROM quote_facts LIMIT 1").fetchone() is None
            existing_pub_max: dict[str, str] = (
                {}
                if is_cold_quotes
                else dict(
                    con.execute(
                        "SELECT domain, MAX(observed_at) FROM quote_facts WHERE visibility = 'public' GROUP BY domain"
                    ).fetchall()
                )
            )
            if is_cold_quotes:
                con.execute("DROP INDEX IF EXISTS idx_quote_facts_visibility_domain")
                con.execute("DROP INDEX IF EXISTS idx_quote_facts_lookup")
                con.execute("DROP INDEX IF EXISTS idx_quote_facts_slug_vis")

            quote_buf: list[tuple[Any, ...]] = []
            FLUSH_SIZE = 25_000

            def _flush_quotes() -> None:
                nonlocal written_quote_rows
                if not quote_buf:
                    return
                con.executemany(_QUOTE_UPSERT_SQL, quote_buf)
                written_quote_rows += len(quote_buf)
                quote_buf.clear()

            def _handle_raw(dom_guess: str, raw_bytes: bytes | None) -> None:
                nonlocal screened_total, skipped_older_domains
                if raw_bytes is None:
                    if _SAFE_DOMAIN_RE.match(dom_guess) and _is_safe_text(dom_guess):
                        _add_identity(dom_guess, dom_guess, "unknown", "public", 1, now_iso)
                        decision_rows[dom_guess] = (rid, dom_guess, dom_guess, "dropped", "corrupt_or_invalid", 0, 0, 0, now_iso)
                    return
                try:
                    snap = json.loads(raw_bytes.decode("utf-8", errors="replace"))
                except Exception:
                    if _SAFE_DOMAIN_RE.match(dom_guess) and _is_safe_text(dom_guess):
                        _add_identity(dom_guess, dom_guess, "unknown", "public", 1, now_iso)
                        decision_rows[dom_guess] = (rid, dom_guess, dom_guess, "dropped", "corrupt_or_invalid", 0, 0, 0, now_iso)
                    return

                if not isinstance(snap, dict):
                    if _SAFE_DOMAIN_RE.match(dom_guess) and _is_safe_text(dom_guess):
                        _add_identity(dom_guess, dom_guess, "unknown", "public", 1, now_iso)
                        decision_rows[dom_guess] = (rid, dom_guess, dom_guess, "dropped", "corrupt_or_invalid", 0, 0, 0, now_iso)
                    return

                dom = str(snap.get("domain") or dom_guess).strip().lower()
                if not _SAFE_DOMAIN_RE.match(dom) or not _is_safe_text(dom):
                    screened_total += 1
                    return

                st_pre = state.get(dom, {}) if isinstance(state.get(dom), dict) else (
                    state.get(dom_guess, {}) if isinstance(state.get(dom_guess), dict) else {}
                )
                consec_fail = int(st_pre.get("consecutive_failures") or 0)
                last_pricing_http = st_pre.get("last_pricing_http")
                last_gw_ok = bool(st_pre.get("last_gateway_ok"))

                sys_type = str(snap.get("system") or "unknown").strip()[:32] or "unknown"
                if not _is_safe_text(sys_type):
                    sys_type = "unknown"
                    screened_total += 1

                fetched = _parse_dt(snap.get("fetched_at"))
                fetched_ts = fetched.timestamp() if fetched else None
                fetched_iso = fetched.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ") if fetched else None

                st_raw = snap.get("status") if isinstance(snap.get("status"), dict) else snap.get("status_data")
                if isinstance(st_raw, dict) and isinstance(st_raw.get("data"), dict):
                    st_status: dict[str, Any] = st_raw["data"]
                elif isinstance(st_raw, dict):
                    st_status = st_raw
                else:
                    st_status = {}

                pr_raw = snap.get("pricing") if isinstance(snap.get("pricing"), dict) else snap.get("pricing_data")
                pr: dict[str, Any] = pr_raw if isinstance(pr_raw, dict) else {}
                pricing_schema = _detect_pricing_schema(pr)

                s_sha = str(snap.get("status_sha256") or "").strip().lower()
                if not _HEX_HASH_RE.match(s_sha):
                    s_sha = ""
                p_sha = str(snap.get("pricing_sha256") or "").strip().lower()
                if not _HEX_HASH_RE.match(p_sha):
                    p_sha = ""
                if s_sha or p_sha:
                    payload_hash = hashlib.sha256(f"{s_sha}|{p_sha}".encode()).hexdigest()[:32]
                else:
                    payload_hash = hashlib.sha256(raw_bytes).hexdigest()[:32]

                raw_price = _finite_float(st_status.get("price"))
                raw_qpu = _finite_float(st_status.get("quota_per_unit"))
                raw_fx = _finite_float(st_status.get("usd_exchange_rate"))
                currency, qdt = _detect_currency(st_status)
                self_use = 1 if st_status.get("self_use_mode_enabled") is True else 0
                verified_tp = 1 if st_status.get("verified_topup_cny") is True else 0
                raw_unlisted = 1 if snap.get("unlisted") is True else 0

                sn_raw = str(st_status.get("system_name") or "").strip()[:120]
                if sn_raw and not _is_safe_text(sn_raw):
                    sn_raw = ""
                    screened_total += 1
                dn_raw = _display_name(sn_raw or None, dom)[:120]
                if dn_raw and not _is_safe_text(dn_raw):
                    dn_raw = dom
                    screened_total += 1

                def _build_rm(meta_obj: dict[str, Any] | None, unlisted_flag: int) -> dict[str, Any]:
                    nonlocal screened_total
                    if meta_obj is not None:
                        tp_val = _finite_float(meta_obj.get("topup_price"))
                        fx_amb = 1 if meta_obj.get("fx_ambiguous") else 0
                        sn_eff = str(meta_obj.get("system_name") or sn_raw or "").strip()[:120]
                        if sn_eff and not _is_safe_text(sn_eff):
                            sn_eff = ""
                            screened_total += 1
                        dn_eff = _display_name(sn_eff or None, dom)[:120]
                        if dn_eff and not _is_safe_text(dn_eff):
                            dn_eff = dom
                            screened_total += 1
                        ag_json, sc_g = _sanitize_groups_for_meta(meta_obj.get("groups"), pr)
                    else:
                        tp_val, _ = P.topup_price(st_status)
                        bm = P.station_billing_meta(dom, st_status, tp_val)
                        fx_amb = 1 if bm.get("fx_ambiguous") else 0
                        sn_eff = sn_raw
                        dn_eff = dn_raw
                        ag_json, sc_g = _sanitize_groups_for_meta(None, pr)
                    screened_total += sc_g
                    return {
                        "system_type": sys_type,
                        "system_name": sn_eff,
                        "display_name": dn_eff,
                        "price": _round_opt(raw_price, 6),
                        "topup_price": _round_opt(tp_val, 6),
                        "quota_per_unit": _round_opt(raw_qpu, 4),
                        "usd_exchange_rate": _round_opt(raw_fx, 6),
                        "currency": currency,
                        "quota_display_type": qdt,
                        "fx_ambiguous": fx_amb,
                        "verified_topup_cny": verified_tp,
                        "self_use_mode": self_use,
                        "all_groups_json": ag_json,
                        "pricing_schema": pricing_schema,
                        "unlisted": 1 if (unlisted_flag or raw_unlisted) else 0,
                        "status_sha256": s_sha,
                        "pricing_sha256": p_sha,
                    }

                if dom in exclude:
                    obs = fetched_iso or now_iso
                    _add_raw_meta(dom, obs, _build_rm(None, 1), unlisted_override=1)
                    _add_identity(dom, dom, sys_type, "public", 1, obs)
                    _add_obs(dom, "raw_snapshot", "public_pricing", obs, payload_hash, "excluded")
                    decision_rows[dom] = (rid, dom, dom, "dropped", "excluded", 0, 0, 0, obs)
                    return
                if fetched_ts is None or fetched_iso is None:
                    _add_raw_meta(dom, now_iso, _build_rm(None, 1), unlisted_override=1)
                    _add_identity(dom, dom, sys_type, "public", 1, now_iso)
                    _add_obs(dom, "raw_snapshot", "public_pricing", now_iso, payload_hash, "corrupt_no_fetched")
                    decision_rows[dom] = (rid, dom, dom, "dropped", "corrupt_or_invalid", 0, 0, 0, now_iso)
                    return
                if (now_ts - fetched_ts) > hide_secs:
                    _add_raw_meta(dom, fetched_iso, _build_rm(None, 1), unlisted_override=1)
                    _add_identity(dom, dom, sys_type, "public", 1, fetched_iso)
                    _add_obs(dom, "raw_snapshot", "public_pricing", fetched_iso, payload_hash, "expired")
                    decision_rows[dom] = (rid, dom, dom, "dropped", f"expired_hide_after_{hide_after_days}d", 0, 0, 0, fetched_iso)
                    return
                if consec_fail >= 10 and (now_ts - fetched_ts) > stale_secs:
                    _add_raw_meta(dom, fetched_iso, _build_rm(None, 1), unlisted_override=1)
                    _add_identity(dom, dom, sys_type, "public", 1, fetched_iso)
                    _add_obs(dom, "raw_snapshot", "public_pricing", fetched_iso, payload_hash, "fail_stale")
                    decision_rows[dom] = (rid, dom, dom, "dropped", f"fail_ge10_and_stale_{stale_days}d", 0, 0, 0, fetched_iso)
                    return

                # Mirror dedupe hash matching build.py:260-270 BEFORE normalize_station (fast skip on mirrors!)
                root_scope = dom if psl.shared_host_of(dom) else psl.registrable_root(dom)
                h_hex = hashlib.sha1(
                    json.dumps(
                        {"r": root_scope, "p": st_status.get("price"), "q": st_status.get("quota_per_unit"), "pr": pr},
                        sort_keys=True,
                        ensure_ascii=False,
                    ).encode()
                ).hexdigest()
                if h_hex in by_hash:
                    canon = by_hash[h_hex]
                    stations[canon].setdefault("aliases", []).append(dom)
                    _add_raw_meta(dom, fetched_iso, _build_rm(None, 1), unlisted_override=1)
                    _add_identity(dom, canon, sys_type, "public", 1, fetched_iso)
                    _add_obs(dom, "raw_snapshot", "public_pricing", fetched_iso, payload_hash, "mirror_alias")
                    alias_rows[dom] = (dom, canon, "hash_mirror_alias", fetched_iso, rid)
                    decision_rows[dom] = (rid, dom, canon, "mirror_alias", "hash_mirror_alias", 0, 0, 0, fetched_iso)
                    return

                pr_data = pr.get("data") if isinstance(pr.get("data"), list) else []
                qs, meta = P.normalize_station(dom, pr, st_status if st_status else None)
                priced_raw_models = {q.model for q in qs}
                unpriced_cat, sc_u = _extract_unpriced_catalog(pr_data, priced_raw_models)
                screened_total += sc_u
                _add_unpriced_cat(dom, unpriced_cat, fetched_iso)

                if not qs:
                    is_gw = last_gw_ok or (last_pricing_http in (401, 403))
                    _add_raw_meta(dom, fetched_iso, _build_rm(meta, 1), unlisted_override=1)
                    _add_identity(dom, dom, sys_type, "public", 1, fetched_iso)
                    _add_obs(dom, "raw_snapshot", "public_pricing", fetched_iso, payload_hash, "gateway_empty" if is_gw else "empty_quotes")
                    if is_gw:
                        rsn = f"auth_gated_http_{last_pricing_http}" if last_pricing_http in (401, 403) else "gateway_only_empty_quotes"
                        decision_rows[dom] = (rid, dom, dom, "gateway_only", rsn, 0, 0, 0, fetched_iso)
                    else:
                        decision_rows[dom] = (rid, dom, dom, "dropped", "normalize_empty_quotes", 0, 0, 0, fetched_iso)
                    return

                by_hash[h_hex] = dom
                fx_source = _detect_fx_source(st_status, pr_data, meta)
                rm = _build_rm(meta, raw_unlisted)
                _add_raw_meta(dom, fetched_iso, rm, unlisted_override=int(rm["unlisted"]))
                _add_identity(dom, dom, sys_type, "public", int(rm["unlisted"]), fetched_iso)
                _add_obs(dom, "raw_snapshot", "public_pricing", fetched_iso, payload_hash, "ok")

                # Expand lossless (raw_model, model_slug, group_name, lane, kind) quote rows
                expanded_by_pk: dict[tuple[str, str, str, str, str], tuple[Any, ...]] = {}
                slugs_seen: set[str] = set()
                tp_eff = rm.get("topup_price")

                for q in qs:
                    raw_m = str(q.model or "").strip()[:240]
                    if not raw_m or not _is_safe_text(raw_m):
                        screened_total += 1
                        continue
                    slug = _slugify_cached(q.canonical)
                    if not slug or not _is_safe_text(slug):
                        screened_total += 1
                        continue
                    slugs_seen.add(slug)

                    lane_groups = [
                        ag for ag in (q.all_groups or [])
                        if isinstance(ag, dict) and (ag.get("lane") or "standard") == q.lane
                    ]
                    if not lane_groups:
                        lane_groups = [{
                            "group": q.group,
                            "ratio": q.group_ratio,
                            "lane": q.lane,
                            "in_cny": q.input_cny,
                            "out_cny": q.output_cny,
                            "cache_cny": q.cache_cny,
                            "call_cny": q.call_cny,
                            "in_usd": q.input_usd,
                            "out_usd": q.output_usd,
                            "call_usd": q.call_usd,
                            "_cache_usd": q.cache_usd,
                            "_free": q.free,
                        }]

                    prim_grp_raw = q.group
                    unit_s = "per_call" if q.kind == "call" else "1M_tokens"
                    for ag in lane_groups:
                        ag_grp_raw = ag.get("group")
                        grp_name = str(ag_grp_raw or "default").strip()[:160] or "default"
                        if not _is_safe_text(grp_name):
                            screened_total += 1
                            continue
                        is_primary = 1 if (ag_grp_raw == prim_grp_raw) else 0
                        in_cny = ag.get("in_cny")
                        out_cny = ag.get("out_cny")
                        cache_cny = ag.get("cache_cny")
                        call_cny = ag.get("call_cny")
                        in_usd = ag.get("in_usd")
                        out_usd = ag.get("out_usd")
                        call_usd = ag.get("call_usd")
                        cache_usd = q.cache_usd if is_primary else ag.get("_cache_usd")
                        if cache_usd is None and cache_cny is not None and tp_eff and tp_eff > 0:
                            cache_usd = round(cache_cny / tp_eff, 6)
                        gr_val = ag.get("ratio")
                        if "_free" in ag:
                            is_free = 1 if ag["_free"] else 0
                        else:
                            is_free = 1 if (
                                gr_val == 0
                                or all((v or 0) == 0 for v in (in_usd, out_usd, call_usd, in_cny, out_cny, call_cny))
                            ) else 0

                        pk_key = (raw_m, slug, grp_name, q.lane, q.kind)
                        row_t = (
                            dom,
                            raw_m,
                            slug,
                            grp_name,
                            q.lane,
                            q.kind,
                            unit_s,
                            "CNY",
                            "standard",
                            in_cny,
                            out_cny,
                            cache_cny,
                            call_cny,
                            in_usd,
                            out_usd,
                            cache_usd,
                            call_usd,
                            gr_val,
                            is_primary,
                            fx_source,
                            "public",
                            is_free,
                            0,  # is_anomaly marked in SQL after mirror merge!
                            fetched_iso,
                            rid,
                        )
                        prev = expanded_by_pk.get(pk_key)
                        if prev is None:
                            expanded_by_pk[pk_key] = row_t
                        else:
                            prev_v = prev[9] if prev[5] == "token" else prev[12]
                            new_v = row_t[9] if row_t[5] == "token" else row_t[12]
                            if (row_t[18] > prev[18]) or (
                                row_t[18] == prev[18]
                                and (new_v is not None and (prev_v is None or new_v < prev_v))
                            ):
                                expanded_by_pk[pk_key] = row_t

                dom_rows = sorted(
                    expanded_by_pk.values(),
                    key=lambda r: (r[1], r[2], r[3], r[4], r[5], r[8], r[20]),
                )

                stations[dom] = {
                    "domain": dom,
                    "display_name": rm["display_name"],
                    "fetched_iso": fetched_iso,
                    "fetched_ts": fetched_ts,
                    "sys_type": sys_type,
                    "consec_fail": consec_fail,
                    "raw_meta": rm,
                    "aliases": [],
                    "primary_quote_count": len(qs),
                    "quote_count": len(dom_rows),
                    "model_count": len(slugs_seen),
                }

                # Monotonic stale-quote replacement check before streaming into SQLite!
                prev_max = existing_pub_max.get(dom)
                if prev_max is not None and fetched_iso < prev_max:
                    skipped_older_domains += 1
                    return
                if prev_max is not None:
                    _flush_quotes()
                    con.execute(
                        "DELETE FROM quote_facts WHERE domain = ? AND visibility = 'public' AND observed_at <= ?",
                        (dom, fetched_iso),
                    )
                quote_buf.extend(dom_rows)
                if len(quote_buf) >= FLUSH_SIZE:
                    _flush_quotes()

            # Read raw files in bounded windows of 256 via ThreadPoolExecutor (fast I/O + tiny RAM!)
            BATCH_FILES = 256
            if len(files) >= 64:
                with ThreadPoolExecutor(max_workers=8) as io_pool:
                    for idx in range(0, len(files), BATCH_FILES):
                        chunk_files = files[idx : idx + BATCH_FILES]
                        for dg, raw_b in io_pool.map(_read_gz_bytes, chunk_files):
                            _handle_raw(dg, raw_b)
            else:
                for f in files:
                    dg, raw_b = _read_gz_bytes(f)
                    _handle_raw(dg, raw_b)

            _flush_quotes()
            t_after_scan = time.perf_counter()

            # Merge same-root + same-name mirrors (matching build.py:452-483)
            pre_merge_meta = {
                dom: (st["fetched_iso"], st["sys_type"], st["raw_meta"])
                for dom, st in stations.items()
            }
            merged_alias_map = _merge_mirrors_upstream(stations, intel, order)
            if merged_alias_map:
                con.executemany(
                    "DELETE FROM quote_facts WHERE domain = ? AND visibility = 'public' AND run_id = ?",
                    [(al, rid) for al in merged_alias_map],
                )
            for al, canon in merged_alias_map.items():
                pm = pre_merge_meta.get(al)
                al_obs = pm[0] if pm else now_iso
                al_sys = pm[1] if pm else "unknown"
                if pm is not None:
                    _add_raw_meta(al, al_obs, pm[2], unlisted_override=1)
                _add_identity(al, canon, al_sys, "public", 1, al_obs)
                alias_rows[al] = (al, canon, "name_root_mirror_merged", al_obs, rid)
                decision_rows[al] = (rid, al, canon, "mirror_alias", "name_root_mirror_merged", 0, 0, 0, al_obs)
            pre_merge_meta.clear()

            # Mark extreme price anomalies in SQL using surviving canonical stations' medians
            anomalies_marked = _apply_sql_anomaly_flags(
                con,
                rid,
                wi=wi,
                wo=wo,
                anom_factor=anom_factor,
                high_anom_factor=high_anom_factor,
            )

            # Pure upstream flagging (ZERO circular read of _internal_snap/stations.json!)
            flagged_reasons = _compute_upstream_flags(stations, data_dir)
            for dom, st in stations.items():
                is_f = 1 if dom in flagged_reasons else 0
                dec = "flagged" if is_f else "priced"
                reason = flagged_reasons[dom] if is_f else "eligible"
                if not _is_safe_text(reason):
                    reason = "flagged"
                    screened_total += 1
                decision_rows[dom] = (
                    rid,
                    dom,
                    dom,
                    dec,
                    reason,
                    is_f,
                    int(st["quote_count"]),
                    int(st["model_count"]),
                    st["fetched_iso"],
                )

            # Preserve gateway-only / closed / non-raw domains from data/stations-state.json explicitly
            for dom_k, st_entry in (state.items() if isinstance(state, dict) else ()):
                if not isinstance(st_entry, dict):
                    continue
                dom = str(dom_k).strip().lower()
                if not _SAFE_DOMAIN_RE.match(dom) or not _is_safe_text(dom):
                    continue
                if dom in decision_rows:
                    continue
                att_dt = _parse_dt(st_entry.get("last_attempt_at"))
                att_iso = att_dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ") if att_dt else now_iso
                sys_t = str(st_entry.get("last_system") or "unknown").strip()[:32] or "unknown"
                if not _is_safe_text(sys_t):
                    sys_t = "unknown"
                    screened_total += 1

                if dom in exclude:
                    _add_identity(dom, dom, sys_t, "public", 1, att_iso)
                    decision_rows[dom] = (rid, dom, dom, "dropped", "excluded", 0, 0, 0, att_iso)
                    continue

                code = st_entry.get("last_pricing_http")
                gw_ok = bool(st_entry.get("last_gateway_ok"))
                if code in (401, 403) or gw_ok:
                    sn_raw = str(st_entry.get("last_site_name") or "").strip()[:120]
                    if sn_raw and not _is_safe_text(sn_raw):
                        sn_raw = ""
                        screened_total += 1
                    dn_raw = _display_name(sn_raw or None, dom)[:120]
                    if not _is_safe_text(dn_raw):
                        dn_raw = dom
                        screened_total += 1
                    reason = f"closed_http_{code}" if code in (401, 403) else "gateway_only"
                    psch = "closed_auth" if code in (401, 403) else "gateway_only"
                    _add_identity(dom, dom, sys_t, "public", 1, att_iso)
                    _add_raw_meta(
                        dom,
                        att_iso,
                        {
                            "system_type": sys_t,
                            "system_name": sn_raw,
                            "display_name": dn_raw,
                            "price": None,
                            "topup_price": None,
                            "quota_per_unit": None,
                            "usd_exchange_rate": None,
                            "currency": "",
                            "quota_display_type": "",
                            "fx_ambiguous": 0,
                            "verified_topup_cny": 0,
                            "self_use_mode": 0,
                            "all_groups_json": "[]",
                            "pricing_schema": psch,
                            "unlisted": 1,
                            "status_sha256": "",
                            "pricing_sha256": "",
                        },
                        unlisted_override=1,
                    )
                    decision_rows[dom] = (rid, dom, dom, "gateway_only", reason, 0, 0, 0, att_iso)
                else:
                    _add_identity(dom, dom, sys_t, "public", 1, att_iso)
                    code_str = f"state_no_raw_http_{code}" if isinstance(code, int) else "state_no_raw_unreachable"
                    decision_rows[dom] = (rid, dom, dom, "dropped", code_str, 0, 0, 0, att_iso)

            # Closed catalog -> strictly catalog_models (NEVER quote_facts), lossless
            cc_path = data_dir / "closed-catalog.json"
            if cc_path.is_file():
                try:
                    cc_doc = json.loads(cc_path.read_text(encoding="utf-8", errors="replace"))
                    cc_map = cc_doc.get("stations") if isinstance(cc_doc, dict) else {}
                    for dom_k, entry in (cc_map or {}).items():
                        if not isinstance(entry, dict):
                            continue
                        dom = str(dom_k).strip().lower()
                        if not _SAFE_DOMAIN_RE.match(dom) or not _is_safe_text(dom):
                            continue
                        src = str(entry.get("source") or "closed_catalog").strip()[:80]
                        if not _is_safe_text(src):
                            src = "closed_catalog"
                            screened_total += 1
                        ts_raw = entry.get("collected_at") or now_iso
                        try:
                            ts = _normalize_iso_utc(ts_raw, field="collected_at")
                        except ValueError:
                            ts = now_iso
                        vis = _classify_closed_catalog_visibility(entry, src)
                        sys_t = str(entry.get("system") or "unknown").strip()[:32] or "unknown"
                        if not _is_safe_text(sys_t):
                            sys_t = "unknown"
                            screened_total += 1

                        if dom not in identity_rows:
                            _add_identity(dom, dom, sys_t, vis, 1, ts)
                        if dom not in decision_rows:
                            decision_rows[dom] = (rid, dom, dom, "gateway_only", "closed_catalog_only", 0, 0, 0, ts)

                        emitted_per_group = False
                        for g_ent in (entry.get("groups") or []):
                            if not isinstance(g_ent, dict):
                                continue
                            g_models = g_ent.get("models") or g_ent.get("supported_models")
                            if not isinstance(g_models, list) or not g_models:
                                continue
                            g_name = str(g_ent.get("name") or g_ent.get("group_name") or "").strip()[:160]
                            if g_name and not _is_safe_text(g_name):
                                screened_total += 1
                                continue
                            emitted_per_group = True
                            for m in g_models:
                                ms = str(m or "").strip()[:240]
                                if not ms or not _is_safe_text(ms):
                                    if ms:
                                        screened_total += 1
                                    continue
                                key = (dom, g_name, ms, vis)
                                prev = cat_rows_map.get(key)
                                if prev is None or ts >= prev[6]:
                                    cat_rows_map[key] = (dom, g_name, ms, src, "catalog", vis, ts, rid)

                        top_models = entry.get("models") or []
                        if isinstance(top_models, list) and (top_models or not emitted_per_group):
                            for m in top_models:
                                ms = str(m or "").strip()[:240]
                                if not ms or not _is_safe_text(ms):
                                    if ms:
                                        screened_total += 1
                                    continue
                                key = (dom, "", ms, vis)
                                prev = cat_rows_map.get(key)
                                if prev is None or ts >= prev[6]:
                                    cat_rows_map[key] = (dom, "", ms, src, "catalog", vis, ts, rid)
                except Exception:
                    pass

            t_before_meta = time.perf_counter()

            # Write metadata, identity, aliases, observations, decisions, catalog_models
            raw_meta_tuples = [
                (
                    dom,
                    rm["system_type"],
                    rm["system_name"],
                    rm["display_name"],
                    rm["price"],
                    rm["topup_price"],
                    rm["quota_per_unit"],
                    rm["usd_exchange_rate"],
                    rm["currency"],
                    rm["quota_display_type"],
                    rm["fx_ambiguous"],
                    rm["verified_topup_cny"],
                    rm["self_use_mode"],
                    rm["all_groups_json"],
                    rm["pricing_schema"],
                    rm["unlisted"],
                    rm["status_sha256"],
                    rm["pricing_sha256"],
                    obs_iso,
                    rid,
                )
                for dom, (obs_iso, rm) in sorted(all_raw_meta.items())
            ]

            con.executemany(
                """INSERT INTO station_identity
                   (domain, canonical_domain, system_type, visibility, unlisted, first_seen_at, last_seen_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?)
                   ON CONFLICT(domain) DO UPDATE SET
                     canonical_domain = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at THEN excluded.canonical_domain ELSE station_identity.canonical_domain END,
                     system_type = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at AND excluded.system_type != 'unknown' THEN excluded.system_type ELSE station_identity.system_type END,
                     visibility = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at THEN excluded.visibility ELSE station_identity.visibility END,
                     unlisted = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at THEN excluded.unlisted ELSE station_identity.unlisted END,
                     first_seen_at = MIN(station_identity.first_seen_at, excluded.first_seen_at),
                     last_seen_at = MAX(station_identity.last_seen_at, excluded.last_seen_at),
                     updated_at = CASE WHEN excluded.last_seen_at >= station_identity.last_seen_at THEN excluded.updated_at ELSE station_identity.updated_at END""",
                sorted(identity_rows.values(), key=lambda r: r[0]),
            )

            if alias_rows:
                con.executemany(
                    """INSERT INTO station_alias
                       (alias_domain, canonical_domain, merge_reason, observed_at, run_id)
                       VALUES (?,?,?,?,?)
                       ON CONFLICT(alias_domain) DO UPDATE SET
                         canonical_domain = CASE WHEN excluded.observed_at >= station_alias.observed_at THEN excluded.canonical_domain ELSE station_alias.canonical_domain END,
                         merge_reason = CASE WHEN excluded.observed_at >= station_alias.observed_at THEN excluded.merge_reason ELSE station_alias.merge_reason END,
                         observed_at = CASE WHEN excluded.observed_at >= station_alias.observed_at THEN excluded.observed_at ELSE station_alias.observed_at END,
                         run_id = CASE WHEN excluded.observed_at >= station_alias.observed_at THEN excluded.run_id ELSE station_alias.run_id END""",
                    sorted(alias_rows.values(), key=lambda r: r[0]),
                )

            if raw_meta_tuples:
                con.executemany(
                    """INSERT INTO station_raw_meta
                       (domain, system_type, system_name, display_name, price, topup_price,
                        quota_per_unit, usd_exchange_rate, currency, quota_display_type,
                        fx_ambiguous, verified_topup_cny, self_use_mode, all_groups_json,
                        pricing_schema, unlisted, status_sha256, pricing_sha256, observed_at, run_id)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                       ON CONFLICT(domain) DO UPDATE SET
                         system_type = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at AND excluded.system_type != 'unknown' THEN excluded.system_type ELSE station_raw_meta.system_type END,
                         system_name = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.system_name ELSE station_raw_meta.system_name END,
                         display_name = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.display_name ELSE station_raw_meta.display_name END,
                         price = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.price ELSE station_raw_meta.price END,
                         topup_price = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.topup_price ELSE station_raw_meta.topup_price END,
                         quota_per_unit = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.quota_per_unit ELSE station_raw_meta.quota_per_unit END,
                         usd_exchange_rate = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.usd_exchange_rate ELSE station_raw_meta.usd_exchange_rate END,
                         currency = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.currency ELSE station_raw_meta.currency END,
                         quota_display_type = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.quota_display_type ELSE station_raw_meta.quota_display_type END,
                         fx_ambiguous = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.fx_ambiguous ELSE station_raw_meta.fx_ambiguous END,
                         verified_topup_cny = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.verified_topup_cny ELSE station_raw_meta.verified_topup_cny END,
                         self_use_mode = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.self_use_mode ELSE station_raw_meta.self_use_mode END,
                         all_groups_json = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.all_groups_json ELSE station_raw_meta.all_groups_json END,
                         pricing_schema = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.pricing_schema ELSE station_raw_meta.pricing_schema END,
                         unlisted = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.unlisted ELSE station_raw_meta.unlisted END,
                         status_sha256 = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.status_sha256 ELSE station_raw_meta.status_sha256 END,
                         pricing_sha256 = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.pricing_sha256 ELSE station_raw_meta.pricing_sha256 END,
                         observed_at = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.observed_at ELSE station_raw_meta.observed_at END,
                         run_id = CASE WHEN excluded.observed_at >= station_raw_meta.observed_at THEN excluded.run_id ELSE station_raw_meta.run_id END""",
                    raw_meta_tuples,
                )

            if observation_rows:
                con.executemany(
                    """INSERT OR IGNORE INTO observations
                       (event_id, domain, source, scope, observed_at, payload_hash, parser_version, quality, run_id)
                       VALUES (?,?,?,?,?,?,?,?,?)""",
                    observation_rows,
                )

            if decision_rows:
                con.executemany(
                    """INSERT OR REPLACE INTO station_decisions
                       (run_id, domain, canonical_domain, decision, reason, is_flagged, quote_count, model_count, observed_at)
                       VALUES (?,?,?,?,?,?,?,?,?)""",
                    sorted(decision_rows.values(), key=lambda r: r[1]),
                )

            if cat_rows_map:
                con.executemany(
                    """INSERT INTO catalog_models
                       (domain, group_name, model_name, source, scope, visibility, observed_at, run_id)
                       VALUES (?,?,?,?,?,?,?,?)
                       ON CONFLICT(domain, group_name, model_name, visibility) DO UPDATE SET
                         source = CASE WHEN excluded.observed_at >= catalog_models.observed_at THEN excluded.source ELSE catalog_models.source END,
                         scope = CASE WHEN excluded.observed_at >= catalog_models.observed_at THEN excluded.scope ELSE catalog_models.scope END,
                         observed_at = CASE WHEN excluded.observed_at >= catalog_models.observed_at THEN excluded.observed_at ELSE catalog_models.observed_at END,
                         run_id = CASE WHEN excluded.observed_at >= catalog_models.observed_at THEN excluded.run_id ELSE catalog_models.run_id END""",
                    sorted(cat_rows_map.values(), key=lambda r: (r[0], r[1], r[2], r[5])),
                )

            if is_cold_quotes:
                con.execute("CREATE INDEX IF NOT EXISTS idx_quote_facts_visibility_domain ON quote_facts (visibility, domain, model_slug)")
                con.execute("CREATE INDEX IF NOT EXISTS idx_quote_facts_lookup ON quote_facts (domain, group_name, raw_model)")
                con.execute("CREATE INDEX IF NOT EXISTS idx_quote_facts_slug_vis ON quote_facts (model_slug, visibility, is_anomaly)")

        total_pub_quotes_in_db = int(
            con.execute("SELECT COUNT(*) FROM quote_facts WHERE visibility = 'public'").fetchone()[0]
        )
        pub_quote_domains = int(con.execute("SELECT COUNT(DISTINCT domain) FROM v_public_quotes").fetchone()[0])
        all_pub_quote_domains = int(
            con.execute("SELECT COUNT(DISTINCT domain) FROM quote_facts WHERE visibility = 'public'").fetchone()[0]
        )
        cat_only_domains = int(con.execute("SELECT COUNT(*) FROM v_catalog_only_domains").fetchone()[0])
        multi_grp_cat_models = int(
            con.execute(
                """SELECT COUNT(*) FROM (
                     SELECT domain, model_name, visibility
                     FROM catalog_models
                     WHERE group_name != ''
                     GROUP BY domain, model_name, visibility
                     HAVING COUNT(DISTINCT group_name) >= 2
                   )"""
            ).fetchone()[0]
        )
        dec_counts = dict(
            con.execute(
                "SELECT decision, COUNT(*) FROM station_decisions WHERE run_id = ? GROUP BY decision",
                (rid,),
            ).fetchall()
        )
    finally:
        con.close()
    t_after_db = time.perf_counter()

    return {
        "runId": rid,
        "parserVersion": PARSER_VERSION,
        "phaseTimingSeconds": {
            "rawScanNormalizeAndQuoteStream": round(t_after_scan - t_sync_start, 3),
            "mirrorMergeAnomalyAndStatePrep": round(t_before_meta - t_after_scan, 3),
            "metaCatalogWriteAndIndex": round(t_after_db - t_before_meta, 3),
        },
        "rawFilesScanned": len(files),
        "identities": len(identity_rows),
        "aliases": len(alias_rows),
        "stationRawMetaRows": len(raw_meta_tuples),
        "observations": len(observation_rows),
        "publicQuoteRows": total_pub_quotes_in_db,
        "writtenQuoteRows": written_quote_rows,
        "anomaliesMarked": anomalies_marked,
        "skippedOlderDomains": skipped_older_domains,
        "publicQuoteDomains": pub_quote_domains,
        "allPublicQuoteDomains": all_pub_quote_domains,
        "catalogModelRows": len(cat_rows_map),
        "multiGroupCatalogModels": multi_grp_cat_models,
        "catalogOnlyDomains": cat_only_domains,
        "screenedUnsafeItems": screened_total,
        "decisions": dec_counts,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Zero-secret lossless local shadow fact store sync.")
    parser.add_argument("--root", type=Path, default=ROOT, help="Repository root (read-only input).")
    parser.add_argument(
        "--db",
        type=Path,
        default=None,
        help="Target SQLite path (default: <root>/data/ops/relay-facts-shadow.db).",
    )
    parser.add_argument("--run-id", type=str, default=None, help="Explicit run ID.")
    args = parser.parse_args(argv)
    res = sync_from_repo(args.root, db_path=args.db, run_id=args.run_id)
    print(json.dumps(res, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
