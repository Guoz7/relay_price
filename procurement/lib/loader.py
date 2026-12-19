"""Pure-offline snapshot bundle loader, 23/42/12/5-tuple decoder, and deterministic freezer."""
from __future__ import annotations

import json
import math
import re
import sqlite3
import sys
import time
from contextlib import closing
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_RUNS_ROOT = DEFAULT_REPO_ROOT.parent / "procurement-runs"

if str(DEFAULT_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(DEFAULT_REPO_ROOT))

from procurement.lib.manifest import sha256_file, sha256_json  # noqa: E402
from tools.collect_postlogin_telemetry import monitor, valid_host  # noqa: E402
from tools.probes import redact_text  # noqa: E402
from tools.channel_tags import extract_channel_mask, extract_channel_tags, mask_to_tags  # noqa: E402
from tools.pricing_math import calc_official_monthly_cny, monthly_estimate_cny  # noqa: E402

LANE_NAMES = ("standard", "caveat", "welfare")
KIND_NAMES = ("token", "call")

GATE3_VERIFIED_TTL_HOURS = 72
GATE3_MULTI_SOURCE_TTL_HOURS = 48

_SAFE_SLUG_RE = re.compile(r"^[a-z0-9._-]+$")

_VALID_RATE_FLAGS = frozenset({
    "VERIFIED",
    "MULTI_SOURCE",
    "CLAIMED",
    "SUSPECTED_DEFAULT_73",
    "AMBIGUOUS_73",
    "LIKELY_TRUE_USD",
    "USD_FX_CONFLICT",
    "NULL_RATE",
    "ANCHOR_INFERRED_73",
    "NOTICE_EXPLICIT_RATE",
})

_VALID_TRIAL_GRADES = frozenset({
    "FREE",
    "CARD_KEY",
    "LOW_ENTRY",
    "MID_ENTRY",
    "HIGH_ENTRY",
    "UNKNOWN",
})

_VALID_SUPPORT_GRADES = frozenset({"FULL", "BASIC", "DOCS_ONLY", "NONE"})

_VALID_GATE1_POLICIES = frozenset({
    "OPEN",
    "COMPANION",
    "BLOCKED",
    "CF_SHIELD",
    "REDIRECT",
    "TIMEOUT",
    "UNKNOWN",
})


@dataclass
class SnapshotBundle:
    """Offline-decoded, normalized procurement snapshot bundle."""

    data_version: str
    updated_at: str
    stations: dict[str, dict[str, Any]]
    market_quotes: dict[str, list[dict[str, Any]]]
    official_prices: dict[str, dict[str, Any]]
    source_hashes: dict[str, str]
    inventory_summary: dict[str, Any] = field(default_factory=dict)
    verification_routes: list[dict[str, Any]] = field(default_factory=list)


_EMAIL = re.compile(r"[\w.+%-]+@[\w.-]+\.[a-zA-Z]{2,}")
_CREDENTIAL = re.compile(
    r"\bsk-[A-Za-z0-9_-]{4,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|"
    r"\b(?:cookie|password|access[_-]?token|api[_-]?key)\s*[:=]\s*[^\r\n]+", re.I
)
_SENSITIVE_FIELD = re.compile(
    r"^(?:email|password|passwd|secret|authorization|(?:api[_-]?key|(?:access_|refresh_)?token|cookies?)(?:_json)?)$", re.I
)


def sanitize_artifact(value: Any) -> Any:
    """Public notices and nested enrichment can contain plaintext contact details."""
    if isinstance(value, dict):
        return {sanitize_artifact(k): sanitize_artifact(v) for k, v in value.items()
                if not _SENSITIVE_FIELD.fullmatch(str(k))}
    if isinstance(value, list):
        return [sanitize_artifact(v) for v in value]
    if isinstance(value, str):
        if "@" in value:
            value = _EMAIL.sub("[REDACTED]", value)
        if any(mark in value for mark in ("-", ":", "=", "eyJ")):
            value = _CREDENTIAL.sub("[REDACTED]", value)
        return redact_text(value) if "-" in value or "bearer " in value.lower() else value
    return value


def _timestamp(value: Any) -> str | None:
    return value if _parse_timestamp_utc_ms(value) is not None else None


def load_vault_inventory(path: Path) -> dict[str, dict[str, Any]]:
    """Project presence bits inside SQLite. No credential value crosses the SQL boundary."""
    if not path.is_file():
        return {}
    sql = """
        SELECT lower(trim(domain)), status='LOGGED_IN',
               length(trim(api_key))>0, length(trim(access_token))>0,
               system_type, models_count, groups_count, updated_at
        FROM stations
    """
    inventory = {}
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        for domain, logged, key, token, system, models, groups, updated in db.execute(sql):
            if not valid_host(domain):
                continue
            inventory[domain] = {
                "logged_in": bool(logged), "has_api_key": bool(key), "has_access_token": bool(token),
                "system_type": system if system in {"new-api", "sub2api", "custom-relay", "api-gateway",
                    "custom-spa", "non-relay", "parked", "rix-api", "anthropic-relay", "waf-or-closed"} else "unknown",
                "models_count": _opt_int(models), "groups_count": _opt_int(groups), "updated_at": _timestamp(updated),
            }
    return inventory


def load_postlogin_l1(root: Path, hashes: dict[str, str]) -> dict[str, dict[str, Any]]:
    """Prefer the latest station observation. Never union older monitors into a newer empty row."""
    data = root / "data"
    paths = [data / "postlogin-l1.json"]
    for folder in (data / "postlogin-l1-shards", data / "l1-shards",
                   root.parent / "procurement-runs" / "postlogin" / "l1-shards"):
        paths.extend(sorted(folder.glob("*.json")))
    result = {}
    for path in paths:
        doc = _read_json_tracked(path, root, hashes) or {}
        for domain, row in doc.get("stations", {}).items():
            domain = domain.strip().lower()
            if not valid_host(domain) or not isinstance(row, dict):
                continue
            if row.get("source_type", "site_self_monitor") != "site_self_monitor" or row.get("tier", "L1") != "L1":
                continue
            observed = _timestamp(row.get("observed_at"))
            prev = result.get(domain, {}).get("observed_at")
            if (_parse_timestamp_utc_ms(prev) or 0) > (_parse_timestamp_utc_ms(observed) or 0):
                continue
            records = []
            for raw in row.get("channel_monitors") or []:
                if isinstance(raw, dict) and (entry := monitor(raw)):
                    entry.pop("timeline", None)
                    if entry:
                        records.append(entry)
            result[domain] = {"observed_at": observed, "channel_monitors": records,
                              "concurrency": _opt_nonneg_num(row.get("concurrency"))}
    return result


def _load_routes(root: Path, slugs: list[str], hashes: dict[str, str]) -> tuple[dict, dict]:
    """Keep discovery separate from priced offers. A missing model/group cannot attest a route."""
    leads, spots = {}, {}
    if not any(s.startswith("gpt-") for s in slugs):
        return leads, spots
    for folder in sorted((root.parent / "procurement-runs").glob("gpt-nondegraded-*")):
        for name in ("all-loose-astra-ranked.json", "iq-verification-results.json",
                     "market-cheap-iq-results.json", "sub2-loose-iq-results.json", "pelican-results.json"):
            doc = _read_json_tracked(folder / name, root, hashes)
            if not doc:
                continue
            rows = doc if isinstance(doc, list) else doc.get("results", [])
            generated = _timestamp(doc.get("generated_at")) if isinstance(doc, dict) else None
            for row in rows:
                domain = str(row.get("domain") or "").strip().lower()
                model = str(row.get("model") or "").strip().lower()
                group = _clean_str(row.get("group"))
                if model not in slugs or not valid_host(domain) or not group or sanitize_artifact(group) != group:
                    continue
                route = (domain, model, group)
                if name == "all-loose-astra-ranked.json":
                    leads[route] = row.get("arch") if row.get("arch") in ("new-api", "sub2api") else None
                    continue
                event = {"observed_at": _timestamp(row.get("probed_at")) or generated}
                if name == "pelican-results.json":
                    if type(row.get("ok")) is not bool:
                        continue
                    event.update(kind="Pelican", result="pass" if row["ok"] else "fail",
                                 svg_elements=_opt_int(row.get("svg_elements")))
                else:
                    if row.get("level") not in ("pass", "fail", "warn"):
                        continue
                    event.update(kind="IQ", result=row["level"], iq_score=_opt_finite_num(row.get("iq_score", row.get("iq"))),
                                 auth_score=_opt_finite_num(row.get("auth_score", row.get("auth"))))
                spots.setdefault(route, []).append(event)
    return leads, spots


def _clean_str(val: Any) -> str | None:
    if not isinstance(val, str):
        return None
    s = val.strip()
    return s if s else None


def _opt_nonneg_num(val: Any) -> float | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val) and val >= 0:
        return float(val)
    return None


def _opt_pos_num(val: Any) -> float | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val) and val > 0:
        return float(val)
    return None


def _opt_finite_num(val: Any) -> float | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val):
        return float(val)
    return None


def _opt_int(val: Any) -> int | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val):
        return int(val)
    return None


def _parse_timestamp_utc_ms(raw: str | None) -> float | None:
    if not raw or not isinstance(raw, str):
        return None
    s = raw.strip()
    if not s:
        return None
    iso = s if "T" in s else s.replace(" ", "T", 1)
    if iso.endswith(("Z", "z")):
        iso = iso[:-1] + "+00:00"
    elif not re.search(r"[+-]\d{2}:?\d{2}$", iso):
        iso += "+00:00"
    try:
        dt = datetime.fromisoformat(iso)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp() * 1000.0


def _is_timestamp_expired(probed_at: str | None, ttl_hours: float, now_ms: float) -> bool:
    ts = _parse_timestamp_utc_ms(probed_at)
    if ts is None:
        return False
    return (now_ms - ts) / 3_600_000.0 > ttl_hours


def _decode_group_offers(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, list) or len(item) == 0:
            continue
        group = _clean_str(item[0])
        if not group:
            continue
        key = group.lower()
        if key in seen:
            continue
        seen.add(key)
        ratio = _opt_finite_num(item[1]) if len(item) > 1 else None
        raw_mask = _opt_int(item[2]) if len(item) > 2 else None
        desc = _clean_str(item[3]) if len(item) > 3 else None
        if raw_mask is not None and raw_mask >= 0:
            tags = mask_to_tags(raw_mask)
        else:
            tags = extract_channel_tags(f"{group} {desc or ''}")
        out.append({
            "group": group,
            "ratio": ratio,
            "channel_tags": tags,
            "desc": desc,
        })
    return out


def _decode_evidence_station_tuple(val: list[Any]) -> dict[str, Any]:
    """Decode a 23-element (or legacy 14/15/22-element) tuple from evidence-stations.json."""
    min_topup_cny = _opt_nonneg_num(val[0]) if len(val) > 0 else None
    fetched_at = _clean_str(val[1]) if len(val) > 1 else None

    raw_g1 = _clean_str(val[2]) if len(val) > 2 else None
    gate1_policy = raw_g1 if raw_g1 in _VALID_GATE1_POLICIES else "UNKNOWN"
    gate1_detail = _clean_str(val[3]) if len(val) > 3 else None
    gate1_probed_at = _clean_str(val[4]) if len(val) > 4 else None

    raw_rf = _clean_str(val[5]) if len(val) > 5 else None
    rate_flag = raw_rf if raw_rf in _VALID_RATE_FLAGS else None
    rate_extracted = _opt_pos_num(val[6]) if len(val) > 6 else None

    raw_tg = _clean_str(val[7]) if len(val) > 7 else None
    trial_grade = raw_tg if raw_tg in _VALID_TRIAL_GRADES else None

    raw_reg = _opt_int(val[8]) if len(val) > 8 else 0
    reg_flags = raw_reg if (raw_reg is not None and raw_reg >= 0) else 0
    reg_known = (reg_flags & 1) != 0
    registration_enabled = ((reg_flags & 2) != 0) if reg_known else None
    email_verify = ((reg_flags & 4) != 0) if reg_known else (True if (reg_flags & 4) != 0 else None)
    turnstile = ((reg_flags & 8) != 0) if reg_known else (True if (reg_flags & 8) != 0 else None)

    pay_methods: list[str] = []
    if len(val) > 9 and isinstance(val[9], list):
        seen_pay: set[str] = set()
        for p in val[9]:
            ps = _clean_str(p)
            if ps and ps not in seen_pay:
                seen_pay.add(ps)
                pay_methods.append(ps)

    raw_sg = _clean_str(val[10]) if len(val) > 10 else None
    support_grade = raw_sg if raw_sg in _VALID_SUPPORT_GRADES else None
    support_summary = _clean_str(val[11]) if len(val) > 11 else None
    status_page_url = _clean_str(val[12]) if len(val) > 12 else None
    enriched_at = _clean_str(val[13]) if len(val) > 13 else None
    corrected_topup_cny = _opt_pos_num(val[14]) if len(val) > 14 else None

    raw_cm = _opt_int(val[15]) if len(val) > 15 else 0
    channel_mask = raw_cm if (raw_cm is not None and raw_cm >= 0) else 0
    raw_ff = _opt_int(val[16]) if len(val) > 16 else 0
    feature_flags = raw_ff if (raw_ff is not None and raw_ff >= 0) else 0
    system_label = _clean_str(val[17]) if len(val) > 17 else None
    notice_excerpt = _clean_str(val[18]) if len(val) > 18 else None
    last_announcement_at = _clean_str(val[19]) if len(val) > 19 else None

    contact_badges: list[str] = []
    if len(val) > 20 and isinstance(val[20], list):
        seen_b: set[str] = set()
        for b in val[20]:
            bs = _clean_str(b)
            if bs and bs not in seen_b:
                seen_b.add(bs)
                contact_badges.append(bs)

    group_summary = _decode_group_offers(val[21] if len(val) > 21 else None)
    rate_evidence = _clean_str(val[22]) if len(val) > 22 else None

    return {
        "min_topup_cny": min_topup_cny,
        "fetched_at": fetched_at,
        "gate1_policy": gate1_policy,
        "gate1_detail": gate1_detail,
        "gate1_probed_at": gate1_probed_at,
        "rate_flag": rate_flag,
        "rate_extracted": rate_extracted,
        "trial_grade": trial_grade,
        "reg_flags": reg_flags,
        "registration_enabled": registration_enabled,
        "email_verify": email_verify,
        "turnstile": turnstile,
        "pay_methods": pay_methods,
        "support_grade": support_grade,
        "support_summary": support_summary,
        "status_page_url": status_page_url,
        "enriched_at": enriched_at,
        "corrected_topup_cny": corrected_topup_cny,
        "channel_mask": channel_mask,
        "feature_flags": feature_flags,
        "system_label": system_label,
        "notice_excerpt": notice_excerpt,
        "last_announcement_at": last_announcement_at,
        "contact_badges": contact_badges,
        "group_summary": group_summary,
        "rate_evidence": rate_evidence,
    }


def _resolve_corrected_topup_scale(
    stored_topup_price: float | None,
    ev_st: dict[str, Any] | None,
) -> tuple[float | None, float]:
    """Mirror `resolveCorrectedTopupScale` in v2/apps/worker/src/lib/curation.ts."""
    corrected = ev_st.get("corrected_topup_cny") if ev_st else None
    stored = _opt_pos_num(stored_topup_price)
    if corrected is not None and corrected > 0 and stored is not None and abs(corrected - stored) / stored > 0.05:
        return round(corrected, 2), corrected / stored
    if corrected is not None and corrected > 0 and stored is None:
        return round(corrected, 2), 1.0
    return stored, 1.0


def _scale_opt_cny(val: Any, scale: float, decimals: int = 4) -> float | None:
    num = _opt_finite_num(val)
    if num is None:
        return None
    if scale == 1.0:
        return num
    return round(num * scale, decimals)


def evaluate_rate_evidence(
    ev: dict[str, Any] | None,
    topup_price: float | None,
    fetched_at: str | None,
    now_ms: float,
) -> dict[str, Any]:
    """Mirror `evaluateRateEvidence` in v2/apps/worker/src/lib/curation.ts."""
    tp = _opt_finite_num(topup_price)
    fa = _clean_str(fetched_at) or (ev.get("fetched_at") if ev else None)
    rate_evidence = ev.get("rate_evidence") if ev else None

    if ev and ev.get("rate_flag") is not None:
        rate_flag = str(ev["rate_flag"])
        rate_extracted = ev.get("rate_extracted")
        if rate_extracted is None and tp is not None and tp > 0:
            rate_extracted = tp
    else:
        if tp is None:
            rate_flag = "NULL_RATE"
            rate_extracted = None
        elif abs(tp - 7.3) < 0.05:
            rate_flag = "AMBIGUOUS_73"
            rate_extracted = tp
        else:
            rate_flag = "CLAIMED"
            rate_extracted = tp

    rate_probed_at = (ev.get("enriched_at") if ev else None) or fa
    rate_expired = False

    if rate_flag == "VERIFIED":
        expired = _is_timestamp_expired(rate_probed_at, GATE3_VERIFIED_TTL_HOURS, now_ms)
        rate_grade = "L-B" if expired else "L-A"
        rate_expired = expired
    elif rate_flag == "MULTI_SOURCE":
        expired = _is_timestamp_expired(rate_probed_at, GATE3_MULTI_SOURCE_TTL_HOURS, now_ms)
        rate_grade = "L-B"
        rate_expired = expired
    elif rate_flag == "NOTICE_EXPLICIT_RATE":
        corroborated = (
            rate_extracted is not None
            and tp is not None
            and tp > 0
            and abs(tp - rate_extracted) / rate_extracted <= 0.05
        )
        if corroborated:
            rate_grade = "L-B"
            rate_expired = _is_timestamp_expired(rate_probed_at, GATE3_MULTI_SOURCE_TTL_HOURS, now_ms)
        else:
            rate_grade = "L-C"
    elif rate_flag == "ANCHOR_INFERRED_73":
        rate_grade = "L-C"
    elif rate_flag in ("USD_FX_CONFLICT", "SUSPECTED_DEFAULT_73", "NULL_RATE", "AMBIGUOUS_73"):
        rate_grade = "L-D"
    else:
        # CLAIMED or LIKELY_TRUE_USD
        rate_grade = "L-C"

    return {
        "rate_flag": rate_flag,
        "rate_extracted": rate_extracted,
        "rate_grade": rate_grade,
        "rate_expired": rate_expired,
        "rate_evidence": rate_evidence,
    }


def _read_json_tracked(path: Path, repo_root: Path, source_hashes: dict[str, str]) -> Any:
    if not path.is_file():
        return None
    try:
        rel = path.resolve().relative_to(repo_root.resolve()).as_posix()
    except ValueError:
        rel = path.as_posix()
    source_hashes[rel] = sha256_file(path)
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _build_official_prices(
    models_doc: dict[str, Any] | None,
    official_doc: dict[str, Any] | None,
) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    if isinstance(models_doc, dict) and isinstance(models_doc.get("rows"), list):
        for r in models_doc["rows"]:
            if not isinstance(r, list) or len(r) < 13:
                continue
            slug = str(r[0] or "").strip().lower()
            if not slug:
                continue
            canonical = str(r[1] or slug).strip()
            display_name = str(r[2] or canonical).strip()
            family = str(r[3] or "other").strip().lower()
            o_in = _opt_finite_num(r[5])
            o_out = _opt_finite_num(r[6])
            o_cache = _opt_finite_num(r[7])
            med_mon = _opt_finite_num(r[9])
            cheap_mon = _opt_finite_num(r[10])
            off_mon = calc_official_monthly_cny(o_in, o_out, o_cache)
            out[slug] = {
                "slug": slug,
                "canonical": canonical,
                "display_name": display_name,
                "family": family,
                "is_flagship": bool(r[4]),
                "in_cny": o_in,
                "out_cny": o_out,
                "cache_cny": o_cache,
                "official_monthly_cny": round(off_mon, 2) if off_mon is not None else None,
                "median_monthly_cny": med_mon,
                "cheapest_monthly_cny": cheap_mon,
                "station_count": int(r[8] or 0),
            }

    if isinstance(official_doc, dict) and isinstance(official_doc.get("models"), dict):
        for raw_slug, entry in official_doc["models"].items():
            if not isinstance(entry, dict):
                continue
            slug = str(raw_slug).strip().lower()
            if not slug:
                continue
            merged = dict(out.get(slug, {"slug": slug, "canonical": slug}))
            for k, v in entry.items():
                if v is not None:
                    merged[k] = v
            if merged.get("official_monthly_cny") is None:
                off_mon = calc_official_monthly_cny(
                    _opt_finite_num(merged.get("in_cny")),
                    _opt_finite_num(merged.get("out_cny")),
                    _opt_finite_num(merged.get("cache_cny")),
                )
                if off_mon is not None:
                    merged["official_monthly_cny"] = round(off_mon, 2)
            out[slug] = merged
    return out


def _decode_evidence_model_map(raw_doc: Any) -> dict[str, tuple[str | None, bool | None, list[str], int, list[dict[str, Any]]]]:
    """Decode evidence-m-<slug>.json (5-element tuples) keyed by lowercase domain."""
    if not isinstance(raw_doc, dict):
        return {}
    out: dict[str, tuple[str | None, bool | None, list[str], int, list[dict[str, Any]]]] = {}
    for raw_dom, val in raw_doc.items():
        if not isinstance(val, list):
            continue
        dom = str(raw_dom or "").strip().lower()
        if not dom:
            continue
        raw_name = _clean_str(val[0]) if len(val) > 0 else None
        raw_def = val[1] if len(val) > 1 else None
        def_avail = True if raw_def == 1 else (False if raw_def == 0 else None)
        protos: list[str] = []
        if len(val) > 2 and isinstance(val[2], list):
            protos = [str(p).strip().lower() for p in val[2] if isinstance(p, str) and p.strip()]
        raw_mask = _opt_int(val[3]) if len(val) > 3 else 0
        model_mask = raw_mask if (raw_mask is not None and raw_mask >= 0) else 0
        groups = _decode_group_offers(val[4] if len(val) > 4 else None)
        out[dom] = (raw_name, def_avail, protos, model_mask, groups)
    return out


def load_snapshot_bundle(
    repo_root: Path = DEFAULT_REPO_ROOT,
    models: list[str] | None = None,
) -> SnapshotBundle:
    """Load local `_internal_snap/` + `data/` into a unified `SnapshotBundle` (zero HTTP calls)."""
    root = Path(repo_root).resolve()
    snap_dir = root / "v2" / "apps" / "web" / "public" / "_internal_snap"
    data_dir = root / "data"
    source_hashes: dict[str, str] = {}

    core_doc = _read_json_tracked(snap_dir / "core.json", root, source_hashes) or {}
    stations_doc = _read_json_tracked(snap_dir / "stations.json", root, source_hashes) or {}
    ev_stations_doc = _read_json_tracked(snap_dir / "evidence-stations.json", root, source_hashes) or {}
    models_doc = _read_json_tracked(snap_dir / "models.json", root, source_hashes)

    clusters_doc = _read_json_tracked(data_dir / "owner-clusters-v2.json", root, source_hashes) or {}
    infra_doc = _read_json_tracked(data_dir / "infra-profile.json", root, source_hashes) or {}
    deep_doc = _read_json_tracked(data_dir / "deep-enrichment.json", root, source_hashes) or {}
    changes_doc = _read_json_tracked(data_dir / "changes.json", root, source_hashes) or []
    cfg_changes_doc = _read_json_tracked(data_dir / "station-config-changes.json", root, source_hashes) or {}
    official_doc = _read_json_tracked(data_dir / "official-prices.json", root, source_hashes)

    data_version = str(core_doc.get("dataVersion") or "snap-unknown")
    updated_at = str(core_doc.get("updatedAt") or ev_stations_doc.get("updatedAt") or "")
    ref_ts_str = str(ev_stations_doc.get("updatedAt") or core_doc.get("updatedAt") or "")
    ref_ms = _parse_timestamp_utc_ms(ref_ts_str)
    if ref_ms is None:
        ref_ms = time.time() * 1000.0

    # 1. Decode evidence-stations.json
    ev_by_domain: dict[str, dict[str, Any]] = {}
    raw_ev_s = ev_stations_doc.get("s") if isinstance(ev_stations_doc, dict) else None
    if isinstance(raw_ev_s, dict):
        for raw_dom, tup in raw_ev_s.items():
            if isinstance(tup, list):
                dom_l = str(raw_dom or "").strip().lower()
                if dom_l:
                    ev_by_domain[dom_l] = _decode_evidence_station_tuple(tup)

    # 2. Index owner clusters
    cluster_by_domain: dict[str, dict[str, Any]] = {}
    for cl in clusters_doc.get("clusters") or []:
        if not isinstance(cl, dict):
            continue
        cid = _clean_str(cl.get("id"))
        domains_raw = [str(d).strip().lower() for d in (cl.get("domains") or []) if str(d).strip()]
        if not cid or not domains_raw:
            continue
        c_size = int(cl.get("size") or len(domains_raw))
        c_signals = [str(s) for s in (cl.get("signals") or []) if isinstance(s, str)]
        for dom_l in domains_raw:
            cluster_by_domain[dom_l] = {
                "id": cid,
                "size": c_size,
                "peers": [p for p in domains_raw if p != dom_l],
                "signals": c_signals,
            }

    # 3. Index 30-day changes (both data/changes.json and core.json changes)
    cutoff_ms = ref_ms - 30 * 86_400_000.0
    changes_by_domain: dict[str, list[dict[str, Any]]] = {}
    if isinstance(changes_doc, list):
        for ch in changes_doc:
            if not isinstance(ch, dict):
                continue
            dom_l = str(ch.get("domain") or "").strip().lower()
            if not dom_l:
                continue
            ts_ms = _parse_timestamp_utc_ms(ch.get("run_at") or ch.get("occurred_at"))
            if ts_ms is not None and ts_ms < cutoff_ms:
                continue
            changes_by_domain.setdefault(dom_l, []).append(ch)
    for ch_tup in core_doc.get("changes") or []:
        if not isinstance(ch_tup, list) or len(ch_tup) < 10:
            continue
        dom_l = str(ch_tup[1] or "").strip().lower()
        if not dom_l:
            continue
        ts_ms = _parse_timestamp_utc_ms(str(ch_tup[9] or ""))
        if ts_ms is not None and ts_ms < cutoff_ms:
            continue
        changes_by_domain.setdefault(dom_l, []).append({
            "id": ch_tup[0],
            "domain": dom_l,
            "station_name": ch_tup[2],
            "model": ch_tup[3],
            "model_name": ch_tup[4],
            "type": ch_tup[5],
            "old_in_cny": ch_tup[6],
            "new_in_cny": ch_tup[7],
            "pct_delta": ch_tup[8],
            "occurred_at": ch_tup[9],
        })

    # 4. Normalize infra, deep, config changes, verifications
    infra_map = {
        str(k).strip().lower(): v
        for k, v in (infra_doc.get("stations") or {}).items()
        if isinstance(v, dict)
    }
    deep_map = {
        str(k).strip().lower(): v
        for k, v in (deep_doc.get("stations") or {}).items()
        if isinstance(v, dict)
    }
    cfg_changes_map = {
        str(k).strip().lower(): v
        for k, v in cfg_changes_doc.items()
        if isinstance(v, list)
    }
    verifs_map: dict[str, list[Any]] = {}
    for k, v in (core_doc.get("verifications") or {}).items():
        if isinstance(v, list):
            verifs_map[str(k).strip().lower()] = v

    # 5. Unpack stations.json (42-element tuples)
    raw_station_rows = stations_doc.get("rows") if isinstance(stations_doc, dict) else None
    if not isinstance(raw_station_rows, list):
        raw_station_rows = []

    stations: dict[str, dict[str, Any]] = {}
    idx_to_domain: list[str] = []
    idx_to_fx_scale: list[float] = []

    for r in raw_station_rows:
        if not isinstance(r, list) or len(r) < 38:
            idx_to_domain.append("")
            idx_to_fx_scale.append(1.0)
            continue
        raw_dom = str(r[0] or "").strip()
        dom_l = raw_dom.lower()
        idx_to_domain.append(dom_l)
        if not dom_l:
            idx_to_fx_scale.append(1.0)
            continue

        flags = int(r[6] or 0)
        is_flagged = (flags & 1) != 0
        has_free = (flags & 2) != 0
        has_web_chat = (flags & 4) != 0
        has_caveat_groups = (flags & 8) != 0
        has_anthropic = (flags & 16) != 0

        ev = ev_by_domain.get(dom_l)
        raw_topup = _opt_finite_num(r[17])
        eff_topup, fx_scale = _resolve_corrected_topup_scale(raw_topup, ev)
        idx_to_fx_scale.append(fx_scale)

        fetched_at = str(r[35] or "")
        rate_eval = evaluate_rate_evidence(ev, eff_topup, fetched_at, ref_ms)

        min_topup_cny = ev["min_topup_cny"] if ev else None
        trial_grade = ev["trial_grade"] if (ev and ev["trial_grade"]) else "UNKNOWN"
        if trial_grade == "UNKNOWN":
            if has_free:
                trial_grade = "FREE"
            elif min_topup_cny is not None:
                if min_topup_cny <= 10:
                    trial_grade = "LOW_ENTRY"
                elif min_topup_cny <= 50:
                    trial_grade = "MID_ENTRY"
                else:
                    trial_grade = "HIGH_ENTRY"

        cl = cluster_by_domain.get(dom_l)
        channel_tags = mask_to_tags(ev["channel_mask"]) if ev else []
        groups = list(ev["group_summary"]) if ev else []

        stations[dom_l] = {
            "domain": dom_l,
            "name": str(r[1] or raw_dom),
            "grade": str(r[2] or "C"),
            "score": float(r[3] or 0),
            "status": str(r[5] or "active"),
            "is_flagged": is_flagged,
            "flag_reason": _clean_str(r[7]),
            "uptime30d": _opt_finite_num(r[8]),
            "median_ms": _opt_finite_num(r[9]),
            "p90_ms": _opt_finite_num(r[10]),
            "hb_strip": str(r[11] or "............"),
            "traffic_rank": _opt_int(r[12]),
            "domain_age_days": _opt_int(r[13]),
            "stability_score": int(r[14] if r[14] is not None else 100),
            "model_count": int(r[22] or 0),
            "group_count": int(r[23] or 1),
            "has_free": has_free,
            "has_web_chat": has_web_chat,
            "has_caveat_groups": has_caveat_groups,
            "has_anthropic": has_anthropic,
            "topup_price": eff_topup,
            "verif_level": str(r[18] or "L0"),
            "verif_tps": _opt_finite_num(r[19]),
            "verif_ttft_ms": _opt_finite_num(r[20]),
            "verif_cache_rate": _opt_finite_num(r[21]),
            "rate_flag": rate_eval["rate_flag"],
            "rate_grade": rate_eval["rate_grade"],
            "rate_extracted": rate_eval["rate_extracted"],
            "rate_evidence": rate_eval["rate_evidence"],
            "rate_expired": rate_eval["rate_expired"],
            "trial_grade": trial_grade,
            "min_topup_cny": min_topup_cny,
            "pay_methods": list(ev["pay_methods"]) if ev else [],
            "support_grade": ev["support_grade"] if (ev and ev["support_grade"]) else "NONE",
            "support_summary": ev["support_summary"] if ev else None,
            "channel_tags": channel_tags,
            "groups": groups,
            "owner_cluster_id": cl["id"] if cl else None,
            "cluster_size": cl["size"] if cl else 1,
            "cluster_peers": list(cl["peers"]) if cl else [],
            "cluster_signals": list(cl["signals"]) if cl else [],
            "infra": dict(infra_map.get(dom_l, {})),
            "deep": dict(deep_map.get(dom_l, {})),
            "changes_30d": list(changes_by_domain.get(dom_l, [])),
            "config_changes": list(cfg_changes_map.get(dom_l, [])),
            # Additional 7-Gate / snapshot fields for Stage 2 DD
            "gate1_policy": ev["gate1_policy"] if ev else "UNKNOWN",
            "gate1_detail": ev["gate1_detail"] if ev else None,
            "gate1_probed_at": ev["gate1_probed_at"] if ev else None,
            "registration_enabled": ev["registration_enabled"] if ev else None,
            "email_verify": ev["email_verify"] if ev else None,
            "turnstile": ev["turnstile"] if ev else None,
            "status_page_url": ev["status_page_url"] if ev else None,
            "system_label": ev["system_label"] if ev else None,
            "notice_excerpt": ev["notice_excerpt"] if ev else None,
            "last_announcement_at": ev["last_announcement_at"] if ev else None,
            "contact_badges": list(ev["contact_badges"]) if ev else [],
            "fetched_at": fetched_at or (ev["fetched_at"] if ev else None),
            "updated_at": str(r[36] or ""),
            "enriched_at": ev["enriched_at"] if ev else None,
            "brand_cluster": _clean_str(r[37]),
            "server_address": _clean_str(r[40]) if len(r) > 40 else None,
            "topup_note": _clean_str(r[41]) if len(r) > 41 else None,
            "verifications": list(verifs_map.get(dom_l, [])),
        }

    # 6. Official prices
    official_prices = _build_official_prices(models_doc, official_doc)

    # 7. Market quotes (market-<slug>.json + evidence-m-<slug>.json fallback)
    if models is not None:
        target_slugs: list[str] = []
        seen_slugs: set[str] = set()
        for m in models:
            s = str(m or "").strip().lower()
            if s and s not in seen_slugs and _SAFE_SLUG_RE.match(s):
                seen_slugs.add(s)
                target_slugs.append(s)
    else:
        slug_set: set[str] = set()
        if snap_dir.is_dir():
            for p in snap_dir.glob("market-*.json"):
                slug_set.add(p.stem[len("market-"):].lower())
            for p in snap_dir.glob("evidence-m-*.json"):
                slug_set.add(p.stem[len("evidence-m-"):].lower())
        target_slugs = sorted(s for s in slug_set if _SAFE_SLUG_RE.match(s))

    market_quotes: dict[str, list[dict[str, Any]]] = {}
    for slug in target_slugs:
        mq_path = snap_dir / f"market-{slug}.json"
        em_path = snap_dir / f"evidence-m-{slug}.json"
        mq_doc = _read_json_tracked(mq_path, root, source_hashes)
        em_doc = _read_json_tracked(em_path, root, source_hashes)
        em_map = _decode_evidence_model_map(em_doc)
        canonical = str((official_prices.get(slug) or {}).get("canonical") or slug)

        quotes_list: list[dict[str, Any]] = []
        if isinstance(mq_doc, dict) and isinstance(mq_doc.get("rows"), list):
            for row in mq_doc["rows"]:
                if not isinstance(row, list) or len(row) < 12:
                    continue
                s_idx = _opt_int(row[0])
                if s_idx is None or not (0 <= s_idx < len(idx_to_domain)):
                    continue
                dom_l = idx_to_domain[s_idx]
                if not dom_l or dom_l not in stations:
                    continue
                fx_scale = idx_to_fx_scale[s_idx]
                lane_idx = _opt_int(row[3])
                kind_idx = _opt_int(row[4])
                r_lane = LANE_NAMES[lane_idx] if (lane_idx is not None and 0 <= lane_idx < len(LANE_NAMES)) else "standard"
                r_kind = KIND_NAMES[kind_idx] if (kind_idx is not None and 0 <= kind_idx < len(KIND_NAMES)) else "token"
                in_cny = _scale_opt_cny(row[5], fx_scale, 4)
                out_cny = _scale_opt_cny(row[6], fx_scale, 4)
                cache_cny = _scale_opt_cny(row[7], fx_scale, 4)
                call_cny = _scale_opt_cny(row[8], fx_scale, 4)
                mon_cny = _scale_opt_cny(row[9], fx_scale, 2)
                is_free = row[11] == 1
                if r_kind == "token" and not is_free and in_cny is not None and in_cny > 0 and cache_cny is None:
                    recomputed = monthly_estimate_cny(in_cny, out_cny, None)
                    if recomputed is not None:
                        mon_cny = round(recomputed, 2)

                group_name = str(row[1] or "unknown_group")
                group_ratio = _opt_finite_num(row[2])
                if group_ratio is None:
                    group_ratio = 1.0

                em = em_map.get(dom_l)
                raw_model_name = em[0] if em else None
                alias_mismatch = bool(
                    raw_model_name
                    and raw_model_name.lower() != slug
                    and raw_model_name.lower() != canonical.lower()
                )
                def_avail = em[1] if em else None
                protos = list(em[2]) if em else []
                model_mask = em[3] if em else 0
                group_desc = None
                for g_ent in stations[dom_l].get("groups") or []:
                    if str(g_ent.get("group") or "").strip().lower() == group_name.strip().lower():
                        group_desc = g_ent.get("desc")
                        break
                live_mask = extract_channel_mask(f"{group_name} {group_desc or ''} {raw_model_name or ''}")
                row_channel_tags = mask_to_tags(model_mask | live_mask)

                quotes_list.append({
                    "domain": dom_l,
                    "group_name": group_name,
                    "group_ratio": group_ratio,
                    "lane": r_lane,
                    "kind": r_kind,
                    "input_cny": in_cny,
                    "output_cny": out_cny,
                    "cache_cny": cache_cny,
                    "call_cny": call_cny,
                    "monthly_cny": mon_cny,
                    "savings_pct": _opt_finite_num(row[10]),
                    "is_free": is_free,
                    "raw_model_name": raw_model_name,
                    "raw_model_alias_mismatch": alias_mismatch,
                    "default_group_available": def_avail,
                    "protocols": protos,
                    "channel_tags": row_channel_tags,
                    "source": "market_snapshot",
                })
        elif em_map:
            # Non-flagship model fallback via evidence-m-<slug>.json
            for dom_l, (raw_model_name, def_avail, protos, model_mask, model_groups) in sorted(em_map.items()):
                if dom_l not in stations:
                    continue
                alias_mismatch = bool(
                    raw_model_name
                    and raw_model_name.lower() != slug
                    and raw_model_name.lower() != canonical.lower()
                )
                groups_to_emit = model_groups if model_groups else [{"group": "unknown_group", "ratio": 1.0, "channel_tags": [], "desc": None}]
                for grp in groups_to_emit:
                    gname = str(grp.get("group") or "unknown_group")
                    gratio = _opt_finite_num(grp.get("ratio"))
                    if gratio is None:
                        gratio = 1.0
                    gdesc = grp.get("desc")
                    live_mask = extract_channel_mask(f"{gname} {gdesc or ''} {raw_model_name or ''}")
                    row_tags = mask_to_tags(model_mask | live_mask)
                    is_free = gratio == 0.0
                    if "welfare_free" in row_tags or is_free:
                        r_lane = "welfare"
                    elif "promo_mix" in row_tags:
                        r_lane = "caveat"
                    else:
                        r_lane = "standard"

                    quotes_list.append({
                        "domain": dom_l,
                        "group_name": gname,
                        "group_ratio": gratio,
                        "lane": r_lane,
                        "kind": "token",
                        "input_cny": None,
                        "output_cny": None,
                        "cache_cny": None,
                        "call_cny": None,
                        "monthly_cny": None,
                        "savings_pct": None,
                        "is_free": is_free,
                        "raw_model_name": raw_model_name,
                        "raw_model_alias_mismatch": alias_mismatch,
                        "default_group_available": def_avail,
                        "protocols": list(protos),
                        "channel_tags": row_tags,
                        "source": "evidence_fallback",
                    })
        market_quotes[slug] = quotes_list

    # Freeze the public price version and the independent private inventory separately.
    vault_path = root.parent / "procurement-runs" / "relay-vault" / "relay-vault-live.db"
    inventory = load_vault_inventory(vault_path)
    if vault_path.is_file():
        source_hashes["vault/inventory-projection"] = sha256_json(inventory)
    telemetry = load_postlogin_l1(root, source_hashes)
    leads, spots = _load_routes(root, target_slugs, source_hashes)
    # Only project three audited flags. Site subtitles can masquerade as notices.
    trust = {}
    if "gpt-6.3-astra" in target_slugs:
        for path in sorted((root.parent / "procurement-runs").glob("gpt63-audit-*/ab-pool-trust-and-fx.json")):
            rows = _read_json_tracked(path, root, source_hashes)
            for row in rows if isinstance(rows, list) else []:
                fields = ("has_custom_brand", "has_notice", "has_contact")
                if isinstance(row, dict) and all(type(row.get(k)) is bool for k in fields):
                    trust[str(row.get("domain") or "").lower()] = {
                        **{k: row[k] for k in fields}, "source": path.parent.name,
                    }
    summary = {
        "vault_loaded": vault_path.is_file(),
        "latest_update": max((v["updated_at"] or "" for v in inventory.values()), default="") or None,
        **{k: sum(v[k] for v in inventory.values()) for k in ("logged_in", "has_api_key", "has_access_token")},
        "l1_sites": len(telemetry),
        "l1_monitor_sites": sum(bool(t["channel_monitors"]) for t in telemetry.values()),
    }
    for domain, station in stations.items():
        if domain in trust:
            station["operator_audit"] = trust[domain]
        if domain in inventory:
            station["vault"] = inventory[domain]
        if domain in telemetry:
            station["l1"] = telemetry[domain]
    for (domain, model, group), events in spots.items():
        if domain in stations:
            stations[domain].setdefault("l3", {}).setdefault(model, {})[group] = events
    routes = [
        {"domain": dom, "model": model, "group": group, "source_arch": arch,
         "vault": inventory.get(dom, {}), "l1": telemetry.get(dom, {}),
         **({"operator_audit": trust[dom]} if dom in trust else {}),
         "l3": spots.get((dom, model, group), [])}
        for (dom, model, group), arch in sorted(leads.items())
    ]
    return SnapshotBundle(
        data_version=data_version,
        updated_at=updated_at,
        stations=sanitize_artifact(stations),
        market_quotes=sanitize_artifact(market_quotes),
        official_prices=sanitize_artifact(official_prices),
        source_hashes=source_hashes,
        inventory_summary=summary,
        verification_routes=routes,
    )


def freeze_inputs(
    bundle: SnapshotBundle,
    run_dir: Path,
    models: list[str],
) -> dict[str, str]:
    """Freeze a deterministic, self-contained bundle to `run_dir / 'inputs' / 'frozen-bundle.json'`."""
    root = Path(run_dir)
    inputs_dir = root / "inputs"
    inputs_dir.mkdir(parents=True, exist_ok=True)

    norm_models = sorted({str(m or "").strip().lower() for m in models if str(m or "").strip()})
    frozen_quotes: dict[str, list[dict[str, Any]]] = {
        slug: list(bundle.market_quotes.get(slug, []))
        for slug in norm_models
    }

    payload = {
        "schema_version": "1.1",
        "data_version": bundle.data_version,
        "updated_at": bundle.updated_at,
        "frozen_models": norm_models,
        "source_hashes": dict(bundle.source_hashes),
        "official_prices": dict(bundle.official_prices),
        "stations": dict(bundle.stations),
        "market_quotes": frozen_quotes,
        "inventory_summary": bundle.inventory_summary,
        "verification_routes": [r for r in bundle.verification_routes if r["model"] in norm_models],
    }

    out_path = inputs_dir / "frozen-bundle.json"
    out_path.write_text(
        json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    return {"inputs/frozen-bundle.json": sha256_file(out_path)}


def load_frozen_bundle(run_dir: Path) -> SnapshotBundle:
    """Losslessly load `SnapshotBundle` from `run_dir / 'inputs' / 'frozen-bundle.json'`."""
    frozen_path = Path(run_dir) / "inputs" / "frozen-bundle.json"
    if not frozen_path.is_file():
        raise FileNotFoundError(f"Frozen bundle not found: {frozen_path}")
    doc = json.loads(frozen_path.read_text(encoding="utf-8"))
    return SnapshotBundle(
        data_version=str(doc.get("data_version") or ""),
        updated_at=str(doc.get("updated_at") or ""),
        stations=dict(doc.get("stations") or {}),
        market_quotes=dict(doc.get("market_quotes") or {}),
        official_prices=dict(doc.get("official_prices") or {}),
        source_hashes=dict(doc.get("source_hashes") or {}),
        inventory_summary=dict(doc.get("inventory_summary") or {}),
        verification_routes=list(doc.get("verification_routes") or []),
    )
