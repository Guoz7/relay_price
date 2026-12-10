#!/usr/bin/env python3
"""Entity Lifecycle State Machine (8 states) & Fact Arbitration Engine for RelayPrice Data & Trust OS.

Stdlib-only Python 3.12 (Linux CI-safe).

Lifecycle States:
  - DISCOVERED      : Newly seen domain without a confirmed liveness/pricing probe yet.
  - ACTIVE_LIGHT    : Confirmed live gateway (e.g. Sub2API / API gateway), no full public pricing snapshot.
  - ACTIVE_ENRICHED : Confirmed live station with public pricing snapshot (data/raw/*.json.gz or active models).
  - ACTIVE_VERIFIED : Confirmed live station backed by real self-probe or external attestation (L2+/L4+).
  - DEGRADED        : Consecutive probe failures >= 3 (or >= 2 if previously ACTIVE_VERIFIED).
  - ISOLATED        : Remained DEGRADED for >= 7 days continuously.
  - ARCHIVED        : Remained ISOLATED for >= 90 days continuously.
  - FLAGGED         : Confirmed risk/fake/downgraded station (overrides live states).

Fact Arbitration Grades:
  - L-A (4): Verified / real-bill / multi-proof ground truth
  - L-B (3): Multi-source corroborated or explicit structured API field
  - L-C (2): Single-source claim / heuristic extraction
  - L-D (1): Unverified weak/fallback signal

Usage:
  py -3.12 tools/station_state.py --sync
  py -3.12 tools/station_state.py --tail-sweep /tmp/tail_batch.txt --deadline 240 --concurrency 60
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import ssl
import time
import urllib.error
import urllib.request
from collections import Counter
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
OPS_DIR = DATA_DIR / "ops"
SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"

STATIONS_STATE_PATH = DATA_DIR / "stations-state.json"
VERIFICATIONS_PATH = DATA_DIR / "verifications" / "latest.json"
OUT_PATH = OPS_DIR / "station-states.json"

STATES: tuple[str, ...] = (
    "DISCOVERED",
    "ACTIVE_LIGHT",
    "ACTIVE_ENRICHED",
    "ACTIVE_VERIFIED",
    "DEGRADED",
    "ISOLATED",
    "ARCHIVED",
    "FLAGGED",
)

DEGRADED_FAIL_THRESHOLD = 3
VERIFIED_DEGRADED_FAIL_THRESHOLD = 2
ISOLATED_AFTER_DAYS = 7.0
ARCHIVED_AFTER_DAYS = 90.0
MAX_AUDIT_HISTORY = 5

GRADE_PRIORITY: dict[str, int] = {
    "L-A": 4,
    "L-B": 3,
    "L-C": 2,
    "L-D": 1,
}

NUMERIC_CONFLICT_RATIO = 0.20
SELF_VERIFIED_DOMAINS = frozenset({"agentied.top", "api.odys.work"})


def now_utc(now: datetime | str | None = None) -> datetime:
    if isinstance(now, datetime):
        if now.tzinfo is None:
            return now.replace(tzinfo=timezone.utc)
        return now.astimezone(timezone.utc)
    if isinstance(now, str) and now.strip():
        parsed = parse_iso_dt(now)
        if parsed is not None:
            return parsed
    return datetime.now(timezone.utc)


def to_iso_z(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso_dt(raw: Any) -> datetime | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, datetime):
        return raw if raw.tzinfo is not None else raw.replace(tzinfo=timezone.utc)
    s = str(raw).strip()
    if not s:
        return None
    try:
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _is_number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _norm_grade(grade: Any) -> str:
    g = str(grade or "L-D").strip().upper()
    return g if g in GRADE_PRIORITY else "L-D"


# ============================================================================
# Fact Arbitration Engine
# ============================================================================


@dataclass
class FieldFact:
    field: str
    value: Any
    grade: str = "L-C"
    source: str = ""
    observed_at: str = ""
    ttl_hours: float = 168.0
    conflict_status: str = "clean"
    candidate_value: Any = None
    candidate_source: str | None = None
    candidate_grade: str | None = None
    candidate_observed_at: str | None = None
    meta: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["grade"] = _norm_grade(d["grade"])
        return d

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "FieldFact":
        return cls(
            field=str(data.get("field") or ""),
            value=data.get("value"),
            grade=_norm_grade(data.get("grade")),
            source=str(data.get("source") or ""),
            observed_at=str(data.get("observed_at") or ""),
            ttl_hours=float(data.get("ttl_hours") if data.get("ttl_hours") is not None else 168.0),
            conflict_status=str(data.get("conflict_status") or "clean"),
            candidate_value=data.get("candidate_value"),
            candidate_source=data.get("candidate_source"),
            candidate_grade=data.get("candidate_grade"),
            candidate_observed_at=data.get("candidate_observed_at"),
            meta=dict(data.get("meta") or {}) if isinstance(data.get("meta"), dict) else {},
        )


def _as_fact_dict(obj: FieldFact | dict[str, Any] | None) -> dict[str, Any] | None:
    if obj is None:
        return None
    if isinstance(obj, FieldFact):
        return obj.to_dict()
    if isinstance(obj, dict):
        out = dict(obj)
        out["grade"] = _norm_grade(out.get("grade"))
        out.setdefault("field", "")
        out.setdefault("source", "")
        out.setdefault("observed_at", "")
        out.setdefault("ttl_hours", 168.0)
        out.setdefault("conflict_status", "clean")
        return out
    return None


def _is_fact_expired(fact: dict[str, Any], now_dt: datetime) -> bool:
    obs = parse_iso_dt(fact.get("observed_at"))
    if obs is None:
        return True
    ttl_h = float(fact.get("ttl_hours") if fact.get("ttl_hours") is not None else 168.0)
    if ttl_h <= 0:
        return True
    age_h = (now_dt - obs).total_seconds() / 3600.0
    return age_h > ttl_h


def _numeric_diverges(a: float, b: float, threshold: float = NUMERIC_CONFLICT_RATIO) -> bool:
    if a == b:
        return False
    if a == 0.0:
        return abs(b) > 0.0
    rel = abs(b - a) / abs(a)
    return rel > threshold


def arbitrate_fact(
    existing: FieldFact | dict[str, Any] | None,
    incoming: FieldFact | dict[str, Any] | None,
    now_iso: str,
) -> dict[str, Any]:
    """Arbitrate between an existing FieldFact and an incoming FieldFact.

    Rules:
      1. Grade priority: L-A (4) > L-B (3) > L-C (2) > L-D (1).
      2. Lower grade NEVER overrides a fresh higher-grade fact.
      3. Higher grade ALWAYS overrides lower grade (conflict_status='clean').
      4. Expired existing fact (age > ttl_hours) yields to fresh incoming:
         - equal/higher grade -> conflict_status='clean'
         - lower grade overriding expired higher grade -> conflict_status='overridden'
           (preserving expired higher-grade value in candidate_* for auditability).
      5. Same-grade fresh numeric values diverging by > 20% mark
         conflict_status='pending_arbitration' and preserve BOTH existing value
         and incoming candidate_value instead of silently overwriting.
    """
    now_dt = now_utc(now_iso)
    now_str = to_iso_z(now_dt)

    ex = _as_fact_dict(existing)
    inc = _as_fact_dict(incoming)

    if inc is None or inc.get("value") is None:
        if ex is not None:
            return dict(ex)
        return FieldFact(field="", value=None, observed_at=now_str).to_dict()

    if not inc.get("observed_at"):
        inc["observed_at"] = now_str

    if ex is None or ex.get("value") is None:
        out = dict(inc)
        out["conflict_status"] = "clean"
        out.pop("candidate_value", None)
        out.pop("candidate_source", None)
        out.pop("candidate_grade", None)
        out.pop("candidate_observed_at", None)
        return out

    ex_p = GRADE_PRIORITY[_norm_grade(ex.get("grade"))]
    in_p = GRADE_PRIORITY[_norm_grade(inc.get("grade"))]
    ex_expired = _is_fact_expired(ex, now_dt)

    # 1. Strictly higher incoming grade always wins cleanly
    if in_p > ex_p:
        out = dict(inc)
        out["conflict_status"] = "clean"
        out["candidate_value"] = None
        out["candidate_source"] = None
        out["candidate_grade"] = None
        out["candidate_observed_at"] = None
        return out

    # 2. Strictly lower incoming grade
    if in_p < ex_p:
        if not ex_expired:
            # Never let lower grade override fresh higher grade
            return dict(ex)
        # Higher grade expired -> allow lower grade override with explicit audit status
        out = dict(inc)
        out["conflict_status"] = "overridden"
        out["candidate_value"] = ex.get("value")
        out["candidate_source"] = ex.get("source")
        out["candidate_grade"] = ex.get("grade")
        out["candidate_observed_at"] = ex.get("observed_at")
        return out

    # 3. Equal grade
    if ex_expired:
        out = dict(inc)
        out["conflict_status"] = "clean"
        out["candidate_value"] = None
        out["candidate_source"] = None
        out["candidate_grade"] = None
        out["candidate_observed_at"] = None
        return out

    ex_val = ex.get("value")
    in_val = inc.get("value")
    if _is_number(ex_val) and _is_number(in_val):
        if _numeric_diverges(float(ex_val), float(in_val), NUMERIC_CONFLICT_RATIO):
            out = dict(ex)
            out["conflict_status"] = "pending_arbitration"
            out["candidate_value"] = in_val
            out["candidate_source"] = inc.get("source")
            out["candidate_grade"] = inc.get("grade")
            out["candidate_observed_at"] = inc.get("observed_at")
            return out
        # Consistent numeric values (<= 20% diff): adopt fresher observation
        ex_dt = parse_iso_dt(ex.get("observed_at"))
        in_dt = parse_iso_dt(inc.get("observed_at"))
        if ex_dt is None or (in_dt is not None and in_dt >= ex_dt):
            out = dict(inc)
            out["conflict_status"] = "clean"
            out["candidate_value"] = None
            out["candidate_source"] = None
            out["candidate_grade"] = None
            out["candidate_observed_at"] = None
            return out
        out = dict(ex)
        out["conflict_status"] = "clean"
        return out

    # Non-numeric equal-grade fresh facts
    if ex_val == in_val:
        ex_dt = parse_iso_dt(ex.get("observed_at"))
        in_dt = parse_iso_dt(inc.get("observed_at"))
        if ex_dt is None or (in_dt is not None and in_dt >= ex_dt):
            out = dict(inc)
            out["conflict_status"] = "clean"
            return out
        return dict(ex)

    ex_dt = parse_iso_dt(ex.get("observed_at"))
    in_dt = parse_iso_dt(inc.get("observed_at"))
    if ex_dt is None or (in_dt is not None and in_dt >= ex_dt):
        out = dict(inc)
        out["conflict_status"] = "clean"
        return out
    return dict(ex)


# ============================================================================
# 8-State Entity Lifecycle Transition Engine
# ============================================================================


def _normalize_history(raw_hist: Any) -> list[list[Any]]:
    if not isinstance(raw_hist, list):
        return []
    out: list[list[Any]] = []
    for item in raw_hist:
        if isinstance(item, (list, tuple)) and len(item) >= 4:
            out.append([item[0], item[1], item[2], item[3]])
    return out[-MAX_AUDIT_HISTORY:]


def evaluate_station_state(
    domain: str,
    state_rec: dict[str, Any] | None,
    *,
    has_pricing: bool,
    is_verified: bool,
    is_flagged: bool,
    prev_entry: dict[str, Any] | None = None,
    now: datetime | str | None = None,
) -> dict[str, Any]:
    """Pure transition function for the 8-state Entity Lifecycle State Machine.

    Returns:
      {
        "domain": str,
        "state": str,
        "state_since": ISO-8601 UTC Z,
        "last_transition_reason": str,
        "history": [[prev_state, next_state, reason, ts], ...]  # bounded to last 5
        "consec_fail": int,
        "updated_at": ISO-8601 UTC Z,
      }
    """
    dom = str(domain or "").strip().lower()
    now_dt = now_utc(now)
    now_iso = to_iso_z(now_dt)

    sr = state_rec if isinstance(state_rec, dict) else {}
    prev = prev_entry if isinstance(prev_entry, dict) else None
    prev_state = str(prev.get("state")) if (prev and prev.get("state") in STATES) else None
    prev_since_str = str(prev.get("state_since") or "") if prev else ""
    prev_since_dt = parse_iso_dt(prev_since_str)
    history = _normalize_history(prev.get("history") if prev else None)

    consec_fail = int(sr.get("consecutive_failures") or 0)
    last_gateway_ok = bool(sr.get("last_gateway_ok"))
    last_success_at = sr.get("last_success_at")
    auth_required = bool(sr.get("auth_required"))
    models_count = int(sr.get("models_count") or 0)
    last_http = sr.get("last_http_status")
    has_live_gateway = bool(
        last_gateway_ok
        or last_success_at
        or auth_required
        or models_count > 0
        or (isinstance(last_http, int) and 200 <= last_http < 500)
    )

    def _target_live_state(prefix: str = "") -> tuple[str, str]:
        if is_verified:
            return "ACTIVE_VERIFIED", f"{prefix}verified_live" if prefix else "verified_live"
        if has_pricing:
            return "ACTIVE_ENRICHED", f"{prefix}pricing_enriched" if prefix else "pricing_enriched"
        if has_live_gateway:
            return "ACTIVE_LIGHT", f"{prefix}gateway_live" if prefix else "gateway_live"
        return "DISCOVERED", f"{prefix}discovered_unprobed" if prefix else "discovered_unprobed"

    # Determine failure threshold: ACTIVE_VERIFIED degrades faster (>= 2)
    fail_threshold = (
        VERIFIED_DEGRADED_FAIL_THRESHOLD
        if (prev_state == "ACTIVE_VERIFIED" or (prev_state in ("DEGRADED", "ISOLATED", "ARCHIVED") and is_verified))
        else DEGRADED_FAIL_THRESHOLD
    )

    next_state: str
    reason: str

    # Rule 1: Flagged always wins
    if is_flagged:
        next_state = "FLAGGED"
        reason = "flagged_verification_or_risk"
    # Rule 2: Failure escalation / aging path
    elif consec_fail >= fail_threshold or (
        prev_state in ("DEGRADED", "ISOLATED", "ARCHIVED") and consec_fail > 0
    ):
        age_days = ((now_dt - prev_since_dt).total_seconds() / 86400.0) if prev_since_dt is not None else 0.0
        if prev_state == "ARCHIVED":
            next_state = "ARCHIVED"
            reason = "still_archived"
        elif prev_state == "ISOLATED":
            if age_days >= ARCHIVED_AFTER_DAYS:
                next_state = "ARCHIVED"
                reason = f"isolated_ge_{int(ARCHIVED_AFTER_DAYS)}d"
            else:
                next_state = "ISOLATED"
                reason = "still_isolated"
        elif prev_state == "DEGRADED":
            if age_days >= ISOLATED_AFTER_DAYS:
                next_state = "ISOLATED"
                reason = f"degraded_ge_{int(ISOLATED_AFTER_DAYS)}d"
            else:
                next_state = "DEGRADED"
                reason = "still_degraded"
        else:
            next_state = "DEGRADED"
            if prev_state == "ACTIVE_VERIFIED":
                reason = f"verified_consec_fail_{consec_fail}"
            else:
                reason = f"consec_fail_{consec_fail}"
    # Rule 3: Live recovery from DEGRADED / ISOLATED / ARCHIVED (requires consec_fail == 0)
    elif prev_state in ("DEGRADED", "ISOLATED", "ARCHIVED"):
        if is_verified or has_pricing or has_live_gateway:
            next_state, reason = _target_live_state(prefix=f"recovered_from_{prev_state.lower()}_to_")
        else:
            # No positive liveness signal yet; preserve prior down state
            next_state = prev_state
            reason = f"awaiting_recovery_probe_{prev_state.lower()}"
    # Rule 4: Live / Discovered classification
    else:
        next_state, reason = _target_live_state()

    # Transition bookkeeping
    if prev_state == next_state and prev_since_str:
        state_since = prev_since_str
        last_reason = str(prev.get("last_transition_reason") or reason) if prev else reason
        out_history = history
    else:
        state_since = now_iso
        last_reason = reason
        out_history = (history + [[prev_state, next_state, reason, now_iso]])[-MAX_AUDIT_HISTORY:]

    return {
        "domain": dom,
        "state": next_state,
        "state_since": state_since,
        "last_transition_reason": last_reason,
        "history": out_history,
        "consec_fail": consec_fail,
        "updated_at": now_iso,
    }


# ============================================================================
# Corpus Sync & Tail Sweep CLI
# ============================================================================


def _load_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _scan_raw_domains(raw_dir: Path) -> set[str]:
    if not raw_dir.is_dir():
        return set()
    out: set[str] = set()
    with os.scandir(raw_dir) as it:
        for entry in it:
            if entry.name.endswith(".json.gz") and entry.is_file():
                out.add(entry.name[:-8].lower())
    return out


def sync_all_states(
    *,
    stations_state_path: Path = STATIONS_STATE_PATH,
    verifications_path: Path = VERIFICATIONS_PATH,
    raw_dir: Path = RAW_DIR,
    snap_dir: Path = SNAP_DIR,
    out_path: Path = OUT_PATH,
    now: datetime | str | None = None,
) -> dict[str, Any]:
    """Compute lifecycle states across the full ~34k corpus and write station-states.json."""
    now_dt = now_utc(now)
    now_iso = to_iso_z(now_dt)

    state_doc = _load_json(stations_state_path, {})
    if not isinstance(state_doc, dict):
        state_doc = {}

    verif_doc = _load_json(verifications_path, {})
    verif_stations = verif_doc.get("stations") if isinstance(verif_doc, dict) else {}
    if not isinstance(verif_stations, dict):
        verif_stations = {}

    raw_domains = _scan_raw_domains(raw_dir)

    core_doc = _load_json(snap_dir / "core.json", {})
    core_verif_doms: set[str] = set()
    if isinstance(core_doc, dict) and isinstance(core_doc.get("verifications"), dict):
        core_verif_doms = {str(k).strip().lower() for k in core_doc["verifications"].keys() if k}

    snap_stations_doc = _load_json(snap_dir / "stations.json", {})
    snap_flagged: set[str] = set()
    snap_verified: set[str] = set()
    snap_priced: set[str] = set()
    if isinstance(snap_stations_doc, dict) and isinstance(snap_stations_doc.get("rows"), list):
        for row in snap_stations_doc["rows"]:
            if not isinstance(row, list) or len(row) < 19 or not row[0]:
                continue
            d = str(row[0]).strip().lower()
            flags = int(row[6] or 0)
            if flags & 1:
                snap_flagged.add(d)
            if str(row[18] or "") in ("L2+", "L4+"):
                snap_verified.add(d)
            if str(row[5] or "") == "active" and (len(row) > 22 and int(row[22] or 0) > 0):
                snap_priced.add(d)

    prev_doc = _load_json(out_path, {})
    prev_stations = prev_doc.get("stations") if isinstance(prev_doc, dict) else {}
    if not isinstance(prev_stations, dict):
        prev_stations = {}

    all_domains: set[str] = set()
    for d in state_doc.keys():
        dl = str(d).strip().lower()
        if dl:
            all_domains.add(dl)
    all_domains |= raw_domains
    all_domains |= snap_priced
    all_domains |= snap_verified
    all_domains |= snap_flagged
    all_domains |= core_verif_doms

    out_stations: dict[str, dict[str, Any]] = {}
    counts: Counter[str] = Counter()
    transitions = 0

    for dom in sorted(all_domains):
        sr = state_doc.get(dom)
        if not isinstance(sr, dict):
            sr = {}
        vr = verif_stations.get(dom)
        v_verdict = str(vr.get("verdict") or "").lower() if isinstance(vr, dict) else ""

        is_flagged = bool((v_verdict in ("fake", "downgraded")) or (dom in snap_flagged))
        is_verified = (not is_flagged) and bool(
            (v_verdict in ("authentic", "verified_live"))
            or (dom in snap_verified)
            or (dom in SELF_VERIFIED_DOMAINS)
        )
        has_pricing = bool(
            (dom in raw_domains)
            or (dom in snap_priced)
            or (int(sr.get("models_count") or 0) > 0 and bool(sr.get("last_success_at")))
        )

        prev_ent = prev_stations.get(dom)
        res = evaluate_station_state(
            dom,
            sr,
            has_pricing=has_pricing,
            is_verified=is_verified,
            is_flagged=is_flagged,
            prev_entry=prev_ent if isinstance(prev_ent, dict) else None,
            now=now_dt,
        )
        if prev_ent is None or prev_ent.get("state") != res["state"]:
            transitions += 1
        counts[res["state"]] += 1
        # Store compact per-station payload (omit duplicate domain key)
        out_stations[dom] = {
            "state": res["state"],
            "state_since": res["state_since"],
            "last_transition_reason": res["last_transition_reason"],
            "history": res["history"],
            "consec_fail": res["consec_fail"],
        }

    ordered_counts = {st: int(counts.get(st, 0)) for st in STATES}
    payload = {
        "schema": 1,
        "generated_at": now_iso,
        "total": len(out_stations),
        "transitions_this_run": transitions,
        "counts": ordered_counts,
        "stations": out_stations,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    out_path.write_text(text, encoding="utf-8")
    return {
        "generated_at": now_iso,
        "total": len(out_stations),
        "transitions_this_run": transitions,
        "counts": ordered_counts,
        "bytes": len(text.encode("utf-8")),
        "out_path": str(out_path),
    }


async def _probe_tail_one(
    domain: str,
    sem: asyncio.Semaphore,
    timeout: float,
    ssl_ctx: ssl.SSLContext,
) -> tuple[str, bool, int]:
    url = f"https://{domain}/"
    async with sem:
        def _fetch() -> tuple[bool, int]:
            req = urllib.request.Request(
                url,
                method="HEAD",
                headers={
                    "User-Agent": "RelayPrice-TailSweep/1.0 (+https://agentied.work)",
                    "Accept": "*/*",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=timeout, context=ssl_ctx) as resp:
                    code = int(getattr(resp, "status", 200) or 200)
                    return (200 <= code < 500), code
            except urllib.error.HTTPError as he:
                # 401/403/405 mean host is reachable and responding
                code = int(he.code or 0)
                return (code in (401, 403, 405, 429)), code
            except Exception:
                return False, 0

        ok, code = await asyncio.to_thread(_fetch)
        return domain, ok, code


async def run_tail_sweep(
    domains_file: Path,
    *,
    out_path: Path = OUT_PATH,
    concurrency: int = 60,
    timeout: float = 5.0,
    deadline: float = 240.0,
) -> dict[str, Any]:
    """Bounded lightweight liveness sweep for tail/degraded stations.

    Updates data/ops/station-states.json transitions cleanly without touching
    data/stations-state.json or seeds.txt.
    """
    if not domains_file.is_file():
        return {"probed": 0, "alive": 0, "failed": 0, "reason": "missing_domains_file"}

    domains: list[str] = []
    seen: set[str] = set()
    for line in domains_file.read_text(encoding="utf-8").splitlines():
        d = line.strip().lower()
        if d and not d.startswith("#") and d not in seen:
            seen.add(d)
            domains.append(d)

    if not domains:
        return {"probed": 0, "alive": 0, "failed": 0}

    doc = _load_json(out_path, {})
    stations = doc.get("stations") if isinstance(doc, dict) and isinstance(doc.get("stations"), dict) else {}

    ssl_ctx = ssl.create_default_context()
    ssl_ctx.check_hostname = False
    ssl_ctx.verify_mode = ssl.CERT_NONE

    t0 = time.monotonic()
    sem = asyncio.Semaphore(max(1, concurrency))
    alive = 0
    failed = 0
    probed = 0
    now_dt = now_utc()

    batch_size = max(concurrency * 2, 100)
    for off in range(0, len(domains), batch_size):
        rem = deadline - (time.monotonic() - t0)
        if rem <= 5.0:
            break
        batch = domains[off : off + batch_size]
        try:
            results = await asyncio.wait_for(
                asyncio.gather(*[_probe_tail_one(d, sem, timeout, ssl_ctx) for d in batch]),
                timeout=max(5.0, rem),
            )
        except asyncio.TimeoutError:
            break
        for dom, ok, code in results:
            probed += 1
            prev_ent = stations.get(dom) if isinstance(stations.get(dom), dict) else None
            prev_fail = int((prev_ent or {}).get("consec_fail") or 0)
            if ok:
                alive += 1
                sr = {"consecutive_failures": 0, "last_gateway_ok": True, "last_http_status": code}
            else:
                failed += 1
                sr = {"consecutive_failures": prev_fail + 1, "last_gateway_ok": False, "last_http_status": code}
            prev_state = (prev_ent or {}).get("state")
            res = evaluate_station_state(
                dom,
                sr,
                has_pricing=bool(prev_state == "ACTIVE_ENRICHED"),
                is_verified=bool(prev_state == "ACTIVE_VERIFIED"),
                is_flagged=bool(prev_state == "FLAGGED"),
                prev_entry=prev_ent,
                now=now_dt,
            )
            stations[dom] = {
                "state": res["state"],
                "state_since": res["state_since"],
                "last_transition_reason": res["last_transition_reason"],
                "history": res["history"],
                "consec_fail": res["consec_fail"],
            }

    if stations:
        counts = Counter(str(v.get("state") or "DISCOVERED") for v in stations.values() if isinstance(v, dict))
        payload = {
            "schema": 1,
            "generated_at": to_iso_z(now_dt),
            "total": len(stations),
            "transitions_this_run": doc.get("transitions_this_run", 0),
            "counts": {st: int(counts.get(st, 0)) for st in STATES},
            "stations": stations,
        }
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    return {
        "probed": probed,
        "alive": alive,
        "failed": failed,
        "elapsed_s": round(time.monotonic() - t0, 1),
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="RelayPrice 8-state Entity Lifecycle State Machine")
    ap.add_argument("--sync", action="store_true", help="Sync lifecycle states across full corpus")
    ap.add_argument("--tail-sweep", type=Path, default=None, help="Run bounded liveness sweep on domain list file")
    ap.add_argument("--concurrency", type=int, default=60, help="Tail sweep concurrency")
    ap.add_argument("--timeout", type=float, default=5.0, help="Tail sweep per-host timeout seconds")
    ap.add_argument("--deadline", type=float, default=240.0, help="Tail sweep overall deadline seconds")
    ap.add_argument("--out", type=Path, default=OUT_PATH, help="Output station-states.json path")
    args = ap.parse_args(argv)

    if args.sync:
        summary = sync_all_states(out_path=args.out)
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0
    if args.tail_sweep is not None:
        summary = asyncio.run(
            run_tail_sweep(
                args.tail_sweep,
                out_path=args.out,
                concurrency=args.concurrency,
                timeout=args.timeout,
                deadline=args.deadline,
            )
        )
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0

    ap.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
