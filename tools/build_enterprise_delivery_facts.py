#!/usr/bin/env python3
"""Offline 6-dimension enterprise delivery facts aggregator (zero network, <3s runtime).

Aggregates strictly factual, secret-scrubbed wholesale procurement signals across the
active/gateway station corpus into:
  - `data/ops/enterprise-delivery-facts.json`
  - `v2/apps/web/public/_internal_snap/enterprise-delivery.json`

Dimensions:
  1. `traffic`: global rank, 24h reqs, 24h SR, weekTokens, domain age, owner cluster size, honest tier
  2. `antiDowngrade`: effort ladder (low/high reasoning tokens), IQ score, model echo match
     from `data/ops/enterprise-stress-results.json` (highest priority), firsthand GPT-6.3/GPT-6
     audit files, and L3 capability fingerprints
  3. `billing`: billing ratio, billingConsistent, errorStillCharged, 16K context, toolCall, promptCache
  4. `stress`: stepped concurrency passed (3/8/15), 429 breakpoint, measured TPM, aggregate TPS,
     P50/P95/TTFT latency, L3 concurrency/429 flags, and L1 concurrency + channel_monitors count
  5. `stability`: 30d uptime, Beijing 20-24h evening peak rate/latency/drop, 24h SR, status page 24h,
     90d price hikes
  6. `contacts`: station owner & community direct contacts (WeChat, QQ groups/accounts, Telegram,
     Discord, Support URL, Shop URL, Docs URL) merged from `station-dossier-extra.json` and
     `data/station-contacts.json` (zero personal emails, zero tokens/secrets)

Security:
  Every emitted JSON document is validated through `collect_postlogin_telemetry.checked_json`
  before atomic write. Never crashes when optional inputs (such as
  `data/ops/enterprise-stress-results.json`) are missing.
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import math
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlsplit

ROOT = Path(__file__).resolve().parents[1]
TOOLS_DIR = ROOT / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import collect_postlogin_telemetry as CPT  # noqa: E402

SCHEMA_VERSION = 1
DEFAULT_MAX_BYTES = 8 * 1024 * 1024  # 8 MiB hard ceiling (target < 5 MiB)
SANE_WEEK_TOKENS_MAX = 500_000_000_000

SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
DATA_DIR = ROOT / "data"
OPS_DIR = DATA_DIR / "ops"
PROCUREMENT_RUNS_DIR = ROOT.parent / "procurement-runs"

DEFAULT_STATIONS = SNAP_DIR / "stations.json"
DEFAULT_PUBLIC_TELEMETRY = SNAP_DIR / "public-telemetry.json"
DEFAULT_DOSSIER_EXTRA = SNAP_DIR / "station-dossier-extra.json"
DEFAULT_EVIDENCE_STATIONS = SNAP_DIR / "evidence-stations.json"
DEFAULT_CONTACTS = DATA_DIR / "station-contacts.json"
DEFAULT_INTEL_DIMENSIONS = OPS_DIR / "station-intel-dimensions.json"
DEFAULT_POSTLOGIN_L1 = DATA_DIR / "postlogin-l1.json"
DEFAULT_POSTLOGIN_L1_L2 = OPS_DIR / "postlogin-l1-l2-facts.json"
DEFAULT_OWNER_CLUSTERS = DATA_DIR / "owner-clusters-v2.json"
DEFAULT_STATUS_PAGES = DATA_DIR / "status-pages.json"
DEFAULT_STRESS_RESULTS = OPS_DIR / "enterprise-stress-results.json"
DEFAULT_T3_PAID_VERIFY = OPS_DIR / "t3-paid-verify-results.json"
DEFAULT_AUDIT_20261215 = PROCUREMENT_RUNS_DIR / "gpt63-audit-20261215"
DEFAULT_AUDIT_20261214 = PROCUREMENT_RUNS_DIR / "gpt-nondegraded-20261214"

DEFAULT_OUT_OPS = OPS_DIR / "enterprise-delivery-facts.json"
DEFAULT_OUT_SNAP = SNAP_DIR / "enterprise-delivery.json"

TIER_LABELS: dict[str, str] = {
    "mega": "超大盘",
    "large": "大盘",
    "medium": "中盘",
    "small": "小站",
    "unknown": "体量待核",
}

VERIFICATION_TIERS: dict[str, tuple[int, str]] = {
    "T0": (0, "公开情报"),
    "T1": (1, "后台核验"),
    "T2": (2, "零成本实压"),
    "T3": (3, "付费深测"),
    "T4": (4, "企业试接达标"),
}

_TRAFFIC_TIER_WEIGHT: dict[str, int] = {
    "mega": 4,
    "large": 3,
    "medium": 2,
    "small": 1,
    "unknown": 0,
}

_T3_BUDGET_PACK_SPECS: tuple[tuple[str, str, int], ...] = (
    ("pack_50", "¥50 极致边际包", 50),
    ("pack_200", "¥200 头部大盘包", 200),
    ("pack_500", "¥500 全网源头包", 500),
)
T3_TOP_QUEUE_LIMIT = 40
T3_MAX_ELIGIBLE_COST_CNY = 100.0
T3_DEFAULT_COST_CNY = 10.0

GATE_ORDER: tuple[str, ...] = (
    "traffic",
    "antiDowngrade",
    "billing",
    "stress",
    "stability",
    "contacts",
)

_DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,252}[a-z0-9]$")
_QQ_DIGITS_RE = re.compile(r"(?<!\d)([1-9]\d{4,11})(?!\d)")
_WECHAT_PREFIX_RE = re.compile(
    r"^(?:(?:微信号|微信客服|微信|v信)\s*[:：=]?\s*|(?:wechat|wx|vx)\s*[:：=]\s*|(?:wechat|wx|vx)\s+)",
    re.I,
)
_WECHAT_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{4,31}$|^[1-9]\d{5,14}$")
_TG_ALLOWED_HOSTS = frozenset({"t.me", "telegram.me", "telegram.dog"})
_DISCORD_ALLOWED_HOSTS = frozenset({"discord.gg", "discord.com", "discordapp.com"})
_PRIVATE_HOST_SUFFIXES = (".local", ".localhost", ".internal", ".lan", ".home", ".arpa")
_SECRET_QUERY_KEY_RE = re.compile(
    r"(?i)^(?:access_?token|refresh_?token|auth_?token|id_?token|token|authkey|auth_?key|"
    r"api_?key|apikey|key|secret|password|passwd|pwd|cookie|session|session_?id|sig|signature|code)$"
)
# Boilerplate upstream open-source repo links often scraped from New-API/Sub2API footers
# (not real station-owner customer support channels).
_BOILERPLATE_SUPPORT_PREFIXES = (
    "https://github.com/quantumnous/new-api",
    "https://github.com/quantumnous",
    "https://github.com/songquanpeng/one-api",
    "https://github.com/calcium-ion/new-api",
    "https://github.com/wei-shaw/sub2api",
    "https://github.com/anthropics/claude-code",
    "https://github.com/farion1231/cc-switch",
    "https://github.com/chatgptnextweb/nextchat",
    "https://github.com/yetone/magpie",
    "https://github.com/t8mars/t8-penguin-canvas",
    "https://github.com/2dust/v2rayn",
    "https://github.com/clash-verge-rev/",
    "https://github.com/chen08209/flclash",
)


# ---------------------------------------------------------------------------
# Basic scalar & hygiene helpers
# ---------------------------------------------------------------------------


def normalize_domain(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    dom = raw.strip().lower().rstrip(".")
    if not dom or "." not in dom or not _DOMAIN_RE.fullmatch(dom):
        return None
    if CPT.SECRET_RE.search(dom):
        return None
    return dom


def _finite_float(val: Any, *, min_val: float | None = None, max_val: float | None = None) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(f):
        return None
    if min_val is not None and f < min_val:
        return None
    if max_val is not None and f > max_val:
        return None
    return f


def _finite_int(val: Any, *, min_val: int | None = None, max_val: int | None = None) -> int | None:
    f = _finite_float(val)
    if f is None:
        return None
    iv = int(round(f))
    if min_val is not None and iv < min_val:
        return None
    if max_val is not None and iv > max_val:
        return None
    return iv


def _opt_bool(val: Any) -> bool | None:
    if isinstance(val, bool):
        return val
    return None


def _clean_short_str(val: Any, max_len: int = 96) -> str | None:
    if not isinstance(val, str):
        return None
    s = re.sub(r"\s+", " ", val).strip()
    if not s:
        return None
    if len(s) > max_len:
        s = s[: max_len - 1].rstrip() + "…"
    if CPT.SECRET_RE.search(s):
        s = re.sub(r"\s+", " ", CPT.SECRET_RE.sub(" ", s)).strip()
    if not s or CPT.SECRET_RE.search(s):
        return None
    return s


def _clean_model_name(val: Any, max_len: int = 80) -> str | None:
    if not isinstance(val, str):
        return None
    s = re.sub(r"\s+", " ", val).strip()
    if not s or s.lower() == "unknown" or len(s) > max_len:
        return None
    if CPT.SECRET_RE.search(s):
        return None
    return s


def _clean_timestamp(val: Any) -> str | None:
    if not isinstance(val, str):
        return None
    s = val.strip()
    if not s or len(s) > 40 or CPT.SECRET_RE.search(s):
        return None
    return s


def _load_json_safe(path: Path | None) -> Any:
    if path is None or not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return None


def _is_private_or_invalid_host(host: str) -> bool:
    h = host.strip().lower().rstrip(".")
    if not h or h == "localhost" or "." not in h:
        return True
    if any(h.endswith(suf) for suf in _PRIVATE_HOST_SUFFIXES):
        return True
    if any(ch.isspace() or ord(ch) < 32 for ch in h):
        return True
    bare_ip = h[1:-1] if (h.startswith("[") and h.endswith("]")) else h
    try:
        ip = ipaddress.ip_address(bare_ip)
        return not ip.is_global
    except ValueError:
        pass
    return not bool(re.fullmatch(r"[a-z0-9.-]{3,253}", h))


def sanitize_public_url(raw: Any, max_len: int = 220) -> str | None:
    """Validate and return a clean public http(s) URL; reject private/secret-bearing URLs."""
    if not isinstance(raw, str):
        return None
    s = raw.strip().strip("\"'<>()（）[]【】").rstrip(".,;，。；)）]】")
    if not s or len(s) > max_len or "@" in s:
        return None
    try:
        parsed = urlsplit(s)
    except ValueError:
        return None
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("https", "http"):
        return None
    if parsed.username or parsed.password:
        return None
    host = parsed.hostname or ""
    if _is_private_or_invalid_host(host):
        return None
    for k, v in parse_qsl(parsed.query, keep_blank_values=True):
        if _SECRET_QUERY_KEY_RE.search(k.strip()):
            return None
        if CPT.SECRET_RE.search(v):
            return None
    if parsed.fragment and CPT.SECRET_RE.search(parsed.fragment):
        return None
    if CPT.SECRET_RE.search(s):
        return None
    return s


def _iter_str_candidates(raw: Any) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, list):
        out: list[str] = []
        for item in raw:
            out.extend(_iter_str_candidates(item))
        return out
    if isinstance(raw, str):
        return [p for p in re.split(r"[;\n|\s]+", raw.strip()) if p]
    return []


def _pick_public_url(*sources: Any, skip_boilerplate_support: bool = False) -> str | None:
    http_fallback: str | None = None
    for src in sources:
        for cand in _iter_str_candidates(src):
            clean = sanitize_public_url(cand)
            if not clean:
                continue
            if skip_boilerplate_support:
                low = clean.lower().rstrip("/")
                if any(low == pref or low.startswith(pref + "/") for pref in _BOILERPLATE_SUPPORT_PREFIXES):
                    continue
            if clean.lower().startswith("https://"):
                return clean
            if http_fallback is None:
                http_fallback = clean
    return http_fallback


def _extract_wechat_ids(*sources: Any, limit: int = 3) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for src in sources:
        items = src if isinstance(src, list) else ([src] if isinstance(src, str) else [])
        for item in items:
            for part in re.split(r"[;,\n|/、]+", str(item or "")):
                s = _WECHAT_PREFIX_RE.sub("", part.strip()).strip()
                if not s or "http://" in s.lower() or "https://" in s.lower() or "@" in s:
                    continue
                if CPT.SECRET_RE.search(s) or not _WECHAT_ID_RE.fullmatch(s):
                    continue
                key = s.lower()
                if key not in seen:
                    seen.add(key)
                    out.append(s)
                    if len(out) >= limit:
                        return out
    return out


def _extract_qq_numbers(*sources: Any, limit: int = 4) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for src in sources:
        items = src if isinstance(src, list) else ([src] if isinstance(src, str) else [])
        for item in items:
            for part in re.split(r"[;,\n|/、]+", str(item or "")):
                s = part.strip()
                if not s or "http://" in s.lower() or "https://" in s.lower() or CPT.SECRET_RE.search(s):
                    continue
                for m in _QQ_DIGITS_RE.finditer(s):
                    num = m.group(1)
                    if num not in seen:
                        seen.add(num)
                        out.append(num)
                        if len(out) >= limit:
                            return out
    return out


def _extract_telegram_links(*sources: Any, limit: int = 3) -> list[str]:
    """Normalize Telegram handles/links to clean https://t.me/... URLs (passes checked_json, no '@')."""
    out: list[str] = []
    seen: set[str] = set()
    for src in sources:
        items = src if isinstance(src, list) else ([src] if isinstance(src, str) else [])
        for item in items:
            for part in re.split(r"[;,\n|\s]+", str(item or "")):
                s = part.strip().rstrip(".,;，。；)）")
                if not s:
                    continue
                if s.startswith("@") and re.fullmatch(r"@[A-Za-z][A-Za-z0-9_]{2,31}", s):
                    s = f"https://t.me/{s[1:]}"
                elif re.match(r"^(?:t\.me|telegram\.me|telegram\.dog)/", s, re.I):
                    s = f"https://{s}"
                clean = sanitize_public_url(s)
                if not clean:
                    continue
                host = (urlsplit(clean).hostname or "").lower()
                if host not in _TG_ALLOWED_HOSTS:
                    continue
                key = clean.lower()
                if key not in seen:
                    seen.add(key)
                    out.append(clean)
                    if len(out) >= limit:
                        return out
    return out


def _extract_discord_url(*sources: Any) -> str | None:
    for src in sources:
        items = src if isinstance(src, list) else ([src] if isinstance(src, str) else [])
        for item in items:
            for part in re.split(r"[;,\n|\s]+", str(item or "")):
                s = part.strip().rstrip(".,;，。；)）")
                if not s:
                    continue
                if re.match(r"^(?:discord\.gg|discord\.com/invite|discordapp\.com/invite)/", s, re.I):
                    s = f"https://{s}"
                clean = sanitize_public_url(s)
                if not clean:
                    continue
                host = (urlsplit(clean).hostname or "").lower()
                if host in _DISCORD_ALLOWED_HOSTS:
                    return clean
    return None


# ---------------------------------------------------------------------------
# Loaders for each input source (all defensive against missing/partial files)
# ---------------------------------------------------------------------------


def load_stations_corpus(path: Path | None) -> dict[str, dict[str, Any]]:
    """Load active/gateway stations from stations.json (compact 42-tuple rows)."""
    doc = _load_json_safe(path)
    if not isinstance(doc, dict):
        return {}
    rows = doc.get("rows")
    if not isinstance(rows, list):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for row in rows:
        if not isinstance(row, list) or len(row) < 14:
            continue
        dom = normalize_domain(row[0])
        if not dom:
            continue
        status = str(row[5] or "").strip().lower()
        if status not in ("active", "gateway"):
            continue
        uptime30d = _finite_float(row[8], min_val=0.0, max_val=100.0)
        rank = _finite_int(row[12], min_val=1)
        age_days = _finite_int(row[13], min_val=0)
        score = _finite_float(row[3], min_val=0.0, max_val=1000.0)
        flags = _finite_int(row[6], min_val=0) or 0
        out[dom] = {
            "status": status,
            "uptime30d": round(uptime30d, 2) if uptime30d is not None else None,
            "rank": rank,
            "ageDays": age_days,
            "score": round(score, 2) if score is not None else 0.0,
            "hasFree": bool(flags & 2),
        }
    return out


def load_public_telemetry(path: Path | None) -> dict[str, dict[str, Any]]:
    doc = _load_json_safe(path)
    if not isinstance(doc, dict):
        return {}
    by_dom = doc.get("byDomain")
    if not isinstance(by_dom, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for raw_dom, rec in by_dom.items():
        dom = normalize_domain(raw_dom)
        if not dom or not isinstance(rec, dict):
            continue
        reqs24h = _finite_int(rec.get("perf24hReqs"), min_val=0)
        sr24h = _finite_float(rec.get("perf24hSr"), min_val=0.0, max_val=100.0)
        week_tokens = _finite_int(rec.get("weekTokens"), min_val=0)
        entry: dict[str, Any] = {}
        if reqs24h is not None:
            entry["reqs24h"] = reqs24h
        if sr24h is not None:
            entry["sr24h"] = round(sr24h, 2)
        if week_tokens is not None and week_tokens > 0:
            entry["weekTokens"] = week_tokens
        if entry:
            out[dom] = entry
    return out


def load_domain_map(path: Path | None, *container_keys: str) -> dict[str, dict[str, Any]]:
    doc = _load_json_safe(path)
    if not isinstance(doc, dict):
        return {}
    raw_map: Any = None
    for key in container_keys:
        if isinstance(doc.get(key), dict):
            raw_map = doc[key]
            break
    if not isinstance(raw_map, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for raw_dom, rec in raw_map.items():
        dom = normalize_domain(raw_dom)
        if dom and isinstance(rec, dict):
            out[dom] = rec
    return out


def load_postlogin_l1(path: Path | None) -> dict[str, dict[str, int]]:
    raw_map = load_domain_map(path, "stations", "byDomain")
    out: dict[str, dict[str, int]] = {}
    for dom, snap in raw_map.items():
        conc = _finite_int(snap.get("concurrency"), min_val=1)
        monitors = snap.get("channel_monitors")
        mon_cnt = len(monitors) if isinstance(monitors, list) and len(monitors) > 0 else None
        rec: dict[str, int] = {}
        if conc is not None:
            rec["l1Concurrency"] = conc
        if mon_cnt is not None:
            rec["channelMonitorCount"] = mon_cnt
        if rec:
            out[dom] = rec
    return out


def load_postlogin_l1_domains(path: Path | None) -> set[str]:
    """Return all normalized domains present in postlogin-l1.json (T1 verified)."""
    return set(load_domain_map(path, "stations", "byDomain").keys())


def _normalize_pay_methods(raw: Any, limit: int = 6) -> list[str]:
    if not isinstance(raw, list):
        return []
    alias = {"wxpay": "wechat_pay", "wechat": "wechat_pay", "wx": "wechat_pay"}
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        s = re.sub(r"\s+", "_", item.strip().lower())
        if not s or len(s) > 24 or CPT.SECRET_RE.search(s):
            continue
        s = alias.get(s, s)
        if not re.fullmatch(r"[a-z0-9_-]{2,24}", s):
            continue
        if s not in seen:
            seen.add(s)
            out.append(s)
            if len(out) >= limit:
                break
    return out


def load_postlogin_l1_l2_facts(path: Path | None) -> dict[str, dict[str, Any]]:
    """Load T1 post-login verified stations from data/ops/postlogin-l1-l2-facts.json.

    Supports both `byDomain` and `stations` top-level dicts. Excludes entries that
    explicitly failed both L1 and L2 with zero harvested groups/topup/model data.
    """
    raw_map = load_domain_map(path, "byDomain", "stations")
    out: dict[str, dict[str, Any]] = {}
    for dom, rec in raw_map.items():
        l1_st = str(rec.get("l1_state") or "").strip().lower()
        l2_st = str(rec.get("l2_state") or "").strip().lower()
        groups = rec.get("selectable_groups")
        if not isinstance(groups, list):
            groups = rec.get("groups") if isinstance(rec.get("groups"), list) else []
        topup_info = rec.get("topup_info") if isinstance(rec.get("topup_info"), dict) else {}
        l2_models = rec.get("l2_models") if isinstance(rec.get("l2_models"), dict) else {}
        models_list = rec.get("models") if isinstance(rec.get("models"), list) else []
        monitors = rec.get("channel_monitors") if isinstance(rec.get("channel_monitors"), list) else []

        has_state_fields = ("l1_state" in rec) or ("l2_state" in rec)
        has_data = bool(groups or topup_info or l2_models or models_list or monitors)
        verified = (
            l1_st == "ok"
            or l2_st == "ok"
            or has_data
            or (not has_state_fields)
        )
        if not verified:
            continue

        min_topup = _finite_float(topup_info.get("min_topup"), min_val=0.0)
        if min_topup is not None and min_topup <= 0:
            min_topup = None
        pay_methods = _normalize_pay_methods(topup_info.get("pay_methods"))
        models_cnt = _finite_int(l2_models.get("count"), min_val=0)
        if models_cnt is None and models_list:
            models_cnt = len(models_list)
        out[dom] = {
            "verified": True,
            "groupsCount": len(groups) if groups else None,
            "modelsCount": models_cnt,
            "minTopupCny": round(min_topup, 2) if min_topup is not None else None,
            "payMethods": pay_methods,
        }
    return out


def load_evidence_station_meta(path: Path | None) -> dict[str, dict[str, Any]]:
    """Read verified minTopupCny (s[dom][0]), rateGrade/rateValue ([5]/[6]), and payMethods ([9])."""
    doc = _load_json_safe(path)
    if not isinstance(doc, dict) or not isinstance(doc.get("s"), dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for raw_dom, tup in doc["s"].items():
        dom = normalize_domain(raw_dom)
        if not dom or not isinstance(tup, list):
            continue
        min_topup = _finite_float(tup[0], min_val=0.0) if len(tup) > 0 else None
        if min_topup is not None and min_topup <= 0:
            min_topup = None
        rate_grade = _clean_short_str(tup[5], 40) if len(tup) > 5 else None
        rate_val = _finite_float(tup[6], min_val=0.0) if len(tup) > 6 else None
        pay_methods = _normalize_pay_methods(tup[9]) if len(tup) > 9 else []
        if any(x is not None for x in (min_topup, rate_grade, rate_val)) or pay_methods:
            out[dom] = {
                "minTopupCny": round(min_topup, 2) if min_topup is not None else None,
                "rateGrade": rate_grade,
                "rateValue": round(rate_val, 4) if rate_val is not None else None,
                "payMethods": pay_methods,
            }
    return out


def load_owner_clusters(path: Path | None) -> tuple[dict[str, dict[str, Any]], dict[str, set[str]]]:
    """Load owner-clusters-v2.json mapping domain -> {clusterId, clusterSize} and clusterId -> domains."""
    doc = _load_json_safe(path)
    if not isinstance(doc, dict):
        return {}, {}
    dom_map: dict[str, dict[str, Any]] = {}
    cluster_members: dict[str, set[str]] = {}
    cluster_reported_size: dict[str, int] = {}

    clusters = doc.get("clusters")
    if isinstance(clusters, list):
        for cl in clusters:
            if not isinstance(cl, dict):
                continue
            cid = _clean_short_str(cl.get("id") or cl.get("clusterId"), 40)
            if not cid:
                continue
            doms_raw = cl.get("domains")
            members = cluster_members.setdefault(cid, set())
            if isinstance(doms_raw, list):
                for raw_d in doms_raw:
                    d = normalize_domain(raw_d)
                    if d:
                        members.add(d)
            rep_sz = _finite_int(cl.get("size") or cl.get("clusterSize"), min_val=1) or len(members)
            cluster_reported_size[cid] = max(cluster_reported_size.get(cid, 1), rep_sz, len(members))

    by_dom = doc.get("by_domain") if isinstance(doc.get("by_domain"), dict) else (
        doc.get("byDomain") if isinstance(doc.get("byDomain"), dict) else None
    )
    if isinstance(by_dom, dict):
        for raw_d, info in by_dom.items():
            d = normalize_domain(raw_d)
            if not d or not isinstance(info, dict):
                continue
            cid = _clean_short_str(info.get("clusterId") or info.get("cluster_id") or info.get("id"), 40)
            if not cid:
                continue
            members = cluster_members.setdefault(cid, set())
            members.add(d)
            peers = info.get("clusterPeers") or info.get("peers") or info.get("siblings")
            if isinstance(peers, list):
                for p in peers:
                    pd = normalize_domain(p)
                    if pd:
                        members.add(pd)
            rep_sz = _finite_int(info.get("clusterSize") or info.get("cluster_size") or info.get("size"), min_val=1) or len(members)
            cluster_reported_size[cid] = max(cluster_reported_size.get(cid, 1), rep_sz, len(members))

    for cid, members in cluster_members.items():
        sz = max(cluster_reported_size.get(cid, 1), len(members))
        for d in members:
            prev = dom_map.get(d)
            if prev is None or sz > prev["clusterSize"]:
                dom_map[d] = {"clusterId": cid, "clusterSize": sz}
    return dom_map, cluster_members


def load_t3_paid_verify_results(
    path: Path | None,
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Load optional data/ops/t3-paid-verify-results.json (keyed under byDomain).

    Returns (public_paid_verify_by_domain, internal_details_by_domain).
    """
    doc = _load_json_safe(path)
    if not isinstance(doc, dict):
        return {}, {}
    raw_items: list[tuple[str, dict[str, Any]]] = []
    for key in ("byDomain", "stations", "domains"):
        if isinstance(doc.get(key), dict):
            for raw_dom, rec in doc[key].items():
                dom = normalize_domain(raw_dom)
                if dom and isinstance(rec, dict):
                    raw_items.append((dom, rec))
            break
    else:
        if isinstance(doc.get("results"), list):
            for row in doc["results"]:
                if isinstance(row, dict):
                    dom = normalize_domain(row.get("domain"))
                    if dom:
                        raw_items.append((dom, row))

    gen_at = _clean_timestamp(_pick_first(doc, "generatedAt", "generated_at"))
    public_out: dict[str, dict[str, Any]] = {}
    detail_out: dict[str, dict[str, Any]] = {}

    for dom, rec in raw_items:
        raw_st = str(_pick_first(rec, "status", "verdict") or "").strip().lower()
        if raw_st in ("passed", "ok"):
            status = "pass"
        elif raw_st in ("warning", "suspect"):
            status = "warn"
        elif raw_st in ("failed", "veto"):
            status = "fail"
        elif raw_st in ("pass", "warn", "fail"):
            status = raw_st
        else:
            continue

        topup_cny = _finite_float(_pick_first(rec, "topupCny", "topup_cny"), min_val=0.0)
        if topup_cny is not None and topup_cny <= 0:
            topup_cny = None
        credited_usd = _finite_float(_pick_first(rec, "creditedUsd", "credited_usd"), min_val=0.0)
        if credited_usd is not None and credited_usd <= 0:
            credited_usd = None
        eff_rate = _finite_float(
            _pick_first(rec, "effectiveRateCnyPerUsd", "effective_rate_cny_per_usd"),
            min_val=0.0,
        )
        if eff_rate is None and topup_cny is not None and credited_usd is not None:
            eff_rate = topup_cny / credited_usd
        rate_matches = _opt_bool(_pick_first(rec, "rateMatchesClaimed", "rate_matches_claimed"))

        raw_ad = _pick_first(rec, "antiDowngradeStatus", "anti_downgrade_status")
        ad_status = _normalize_anti_downgrade_status(raw_ad)
        if ad_status not in ("pass", "suspect", "fail"):
            ad_status = None

        ctx_32k = _opt_bool(_pick_first(rec, "context32kOk", "context_32k_ok"))
        cache_hit = _opt_bool(_pick_first(rec, "cacheHitVerified", "cache_hit_verified"))
        cache_disc = _opt_bool(_pick_first(rec, "cacheBillingDiscountOk", "cache_billing_discount_ok"))
        max_conc = _finite_int(_pick_first(rec, "maxConcurrencyPassed", "max_concurrency_passed"), min_val=0)
        sust_tpm = _finite_int(_pick_first(rec, "sustainedTpm", "sustained_tpm"), min_val=0)
        sust_tps = _finite_float(_pick_first(rec, "sustainedAggTps", "sustained_agg_tps"), min_val=0.0)
        spend_usd = _finite_float(_pick_first(rec, "spendUsd", "spend_usd"), min_val=0.0)
        ent_ok = _opt_bool(_pick_first(rec, "enterpriseContractOk", "enterprise_contract_ok"))

        pv = _compact(
            {
                "status": status,
                "probedAt": _clean_timestamp(_pick_first(rec, "probedAt", "probed_at")) or gen_at,
                "model": _clean_model_name(_pick_first(rec, "model", "testedModel")),
                "group": _clean_short_str(_pick_first(rec, "group"), 48),
                "topupCny": round(topup_cny, 2) if topup_cny is not None else None,
                "creditedUsd": round(credited_usd, 4) if credited_usd is not None else None,
                "effectiveRateCnyPerUsd": round(eff_rate, 4) if eff_rate is not None else None,
                "rateMatchesClaimed": rate_matches,
                "antiDowngradeStatus": ad_status,
                "context32kOk": ctx_32k,
                "cacheHitVerified": cache_hit,
                "cacheBillingDiscountOk": cache_disc,
                "maxConcurrencyPassed": max_conc,
                "sustainedTpm": sust_tpm,
                "sustainedAggTps": round(sust_tps, 2) if sust_tps is not None else None,
                "spendUsd": round(spend_usd, 4) if spend_usd is not None else None,
                "enterpriseContractOk": True if ent_ok is True else None,
            }
        )
        public_out[dom] = pv
        detail_out[dom] = {
            "echoModel": _clean_model_name(_pick_first(rec, "echoModel", "echo_model")),
            "rtLow": _finite_int(_pick_first(rec, "rtLow", "rt_low"), min_val=0),
            "rtHigh": _finite_int(_pick_first(rec, "rtHigh", "rt_high"), min_val=0),
            "iqPassed": _finite_int(_pick_first(rec, "iqPassed", "iq_passed"), min_val=0),
            "iqTotal": _finite_int(_pick_first(rec, "iqTotal", "iq_total"), min_val=1),
            "maxConcurrencyTested": _finite_int(_pick_first(rec, "maxConcurrencyTested", "max_concurrency_tested"), min_val=0),
            "rateLimit429At": _finite_int(_pick_first(rec, "rateLimit429At", "rate_limit_429_at"), min_val=1),
            "p50Ms": _finite_int(_pick_first(rec, "p50Ms", "p50_ms"), min_val=0),
            "p95Ms": _finite_int(_pick_first(rec, "p95Ms", "p95_ms"), min_val=0),
            "ttftP50Ms": _finite_int(_pick_first(rec, "ttftP50Ms", "ttft_p50_ms"), min_val=0),
        }
    return public_out, detail_out


def load_status_page_24h(
    status_pages_path: Path | None,
    evidence_stations_path: Path | None = None,
) -> dict[str, float]:
    """Load 24h status-page uptime percentages from data/status-pages.json (fallback evidence-stations.json)."""
    out: dict[str, float] = {}
    ev_doc = _load_json_safe(evidence_stations_path)
    if isinstance(ev_doc, dict) and isinstance(ev_doc.get("s"), dict):
        for raw_dom, tup in ev_doc["s"].items():
            dom = normalize_domain(raw_dom)
            if not dom or not isinstance(tup, list) or len(tup) <= 23:
                continue
            sp_meta = tup[23]
            if isinstance(sp_meta, list) and sp_meta:
                up = _finite_float(sp_meta[0], min_val=0.0, max_val=100.0)
                if up is not None:
                    out[dom] = round(up, 2)

    sp_map = load_domain_map(status_pages_path, "stations", "byDomain")
    for dom, rec in sp_map.items():
        up = _finite_float(
            rec.get("uptime24h") if "uptime24h" in rec else rec.get("uptime_24h"),
            min_val=0.0,
            max_val=100.0,
        )
        if up is not None:
            out[dom] = round(up, 2)
    return out


# ---------------------------------------------------------------------------
# Firsthand GPT-6.3 / GPT-6 anti-downgrade audit ingestion
# ---------------------------------------------------------------------------


def _models_roughly_match(requested: str | None, echo: str | None) -> bool | None:
    if not requested or not echo:
        return None
    req_l = requested.strip().lower()
    echo_l = echo.strip().lower()
    if req_l == echo_l or echo_l.startswith(req_l) or req_l.startswith(echo_l):
        return True
    # Strip vendor prefix like openai/gpt-6.3-astra
    req_base = req_l.split("/")[-1]
    echo_base = echo_l.split("/")[-1]
    if req_base == echo_base or echo_base.startswith(req_base) or req_base.startswith(echo_base):
        return True
    return False


def _audit_rank(rec: dict[str, Any]) -> tuple[int, int]:
    """Precedence key for choosing between multiple audit observations for the same domain."""
    tier = int(rec.get("_tier", 0))
    status_order = {"fail": 3, "pass": 2, "suspect": 1, "untested": 0}
    return (tier, status_order.get(str(rec.get("status") or ""), 0))


def _put_audit(store: dict[str, dict[str, Any]], dom: str, cand: dict[str, Any]) -> None:
    prev = store.get(dom)
    if prev is None or _audit_rank(cand) > _audit_rank(prev):
        store[dom] = cand


def _parse_funded_probes_file(path: Path, store: dict[str, dict[str, Any]]) -> None:
    doc = _load_json_safe(path)
    if not isinstance(doc, dict):
        return
    gen_at = _clean_timestamp(doc.get("generated_at"))
    rows = doc.get("results")
    if not isinstance(rows, list):
        return
    for row in rows:
        if not isinstance(row, dict):
            continue
        dom = normalize_domain(row.get("domain"))
        if not dom:
            continue
        verdict = str(row.get("verdict") or "").strip().upper()
        if not verdict or verdict.startswith("FAIL_OR_ERR") or verdict.startswith("KEY_ERR"):
            continue
        ladder = row.get("ladder") if isinstance(row.get("ladder"), dict) else {}
        hi = ladder.get("hi") if isinstance(ladder.get("hi"), dict) else {}
        lo = ladder.get("lo") if isinstance(ladder.get("lo"), dict) else {}
        iq = ladder.get("iq") if isinstance(ladder.get("iq"), dict) else {}
        if not hi and not lo and not iq:
            continue

        rt_hi = _finite_int(hi.get("rt"), min_val=0)
        rt_lo = _finite_int(lo.get("rt"), min_val=0)
        echo = _clean_model_name(hi.get("echo") or lo.get("echo") or iq.get("echo"))
        model = _clean_model_name(row.get("model")) or echo or "gpt-6.3-astra"
        hi_ok = hi.get("ok") is True
        iq_ok = iq.get("ok") is True
        iq_total = 2 if (hi and iq) else (1 if (hi or iq) else None)
        iq_passed = (int(hi_ok) + int(iq_ok)) if iq_total == 2 else (int(hi_ok or iq_ok) if iq_total == 1 else None)

        if "PASS" in verdict:
            status = "pass"
            parts = []
            if rt_hi is not None and rt_lo is not None:
                parts.append(f"effort阶梯通过(rt {rt_hi}>{rt_lo})")
            elif rt_hi is not None:
                parts.append(f"高推理实测通过(rt={rt_hi})")
            if iq_passed is not None and iq_total is not None:
                parts.append(f"IQ {iq_passed}/{iq_total}")
            reason = " · ".join(parts) or "effort阶梯与IQ实测通过"
        elif "DEGRAD" in verdict or "MISMATCH" in verdict or "FAIL" in verdict or rt_hi == 0:
            status = "fail"
            if rt_hi == 0:
                reason = "high effort推理token为0(rt_hi=0)"
            elif "MISMATCH" in verdict:
                reason = f"模型回显不匹配({echo or 'unknown'})"
            else:
                reason = "实测判定疑似降智"
        else:
            continue

        _put_audit(
            store,
            dom,
            {
                "_tier": 30,
                "status": status,
                "model": model,
                "echoModel": echo,
                "rtLow": rt_lo,
                "rtHigh": rt_hi,
                "iqPassed": iq_passed,
                "iqTotal": iq_total,
                "source": "gpt63_audit",
                "probedAt": gen_at,
                "reason": _clean_short_str(reason, 96),
            },
        )


def _parse_hunt_004x_file(path: Path, store: dict[str, dict[str, Any]]) -> None:
    doc = _load_json_safe(path)
    if not isinstance(doc, dict):
        return
    gen_at = _clean_timestamp(doc.get("generated_at"))
    rows = doc.get("results")
    if not isinstance(rows, list):
        return
    for row in rows:
        if not isinstance(row, dict):
            continue
        dom = normalize_domain(row.get("domain"))
        if not dom:
            continue
        verdict = str(row.get("probe_verdict") or "").strip().upper()
        if not row.get("probe_ok") and not any(
            tok in verdict for tok in ("PASS_NON_DEGRADED", "DEGRADED", "MISMATCH")
        ):
            continue
        if verdict.startswith("KEY_ERR") or verdict in ("", "NOT_TESTED"):
            continue
        detail = row.get("probe_detail") if isinstance(row.get("probe_detail"), dict) else {}
        if not detail:
            continue

        echo = _clean_model_name(detail.get("echo"))
        model = _clean_model_name(row.get("model")) or echo or "gpt-6.3-astra"
        rt_hi = _finite_int(detail.get("rt_hi"), min_val=0)
        rt_lo = _finite_int(detail.get("rt_lo"), min_val=0)
        trace_ok = detail.get("trace_ok")
        iq_ok = detail.get("iq_ok")
        echo_ok = detail.get("echo_ok")

        iq_total = 0
        iq_passed = 0
        for flag in (trace_ok, iq_ok):
            if isinstance(flag, bool):
                iq_total += 1
                if flag:
                    iq_passed += 1

        if verdict == "PASS_NON_DEGRADED":
            status = "pass"
            parts = []
            if rt_hi is not None and rt_lo is not None:
                parts.append(f"effort阶梯通过(rt {rt_hi}>{rt_lo})")
            if iq_total > 0:
                parts.append(f"IQ {iq_passed}/{iq_total}")
            reason = " · ".join(parts) or "effort阶梯通过"
        elif echo_ok is False or "MISMATCH" in verdict:
            status = "fail"
            reason = f"模型回显不匹配({echo or 'unknown'})"
        elif rt_hi == 0 or "RT0" in verdict or "DEGRADED" in verdict:
            status = "fail"
            reason = f"high effort推理token为0(rt_hi={rt_hi},rt_lo={rt_lo})" if rt_lo is not None else "high effort推理token为0(rt_hi=0)"
        else:
            status = "suspect"
            reason = _clean_short_str(f"实测异常({verdict})", 80) or "实测异常"

        _put_audit(
            store,
            dom,
            {
                "_tier": 30,
                "status": status,
                "model": model,
                "echoModel": echo,
                "rtLow": rt_lo,
                "rtHigh": rt_hi,
                "iqPassed": iq_passed if iq_total > 0 else None,
                "iqTotal": iq_total if iq_total > 0 else None,
                "source": "gpt63_audit",
                "probedAt": gen_at,
                "reason": _clean_short_str(reason, 96),
            },
        )


def _parse_b_tier_iq_file(path: Path, store: dict[str, dict[str, Any]]) -> None:
    doc = _load_json_safe(path)
    if not isinstance(doc, dict):
        return
    gen_at = _clean_timestamp(doc.get("generated_at"))
    rows = doc.get("results")
    if not isinstance(rows, list):
        return
    for row in rows:
        if not isinstance(row, dict):
            continue
        dom = normalize_domain(row.get("domain"))
        if not dom:
            continue
        echo = _clean_model_name(row.get("echo_model"))
        auth_score = _finite_int(row.get("auth_score"), min_val=0)
        # Skip HTTP/auth/key failures where no real model response was returned
        if not row.get("ok") and not echo and (auth_score is None or auth_score == 0):
            continue
        model = _clean_model_name(row.get("model")) or echo or "gpt-6.3-astra"
        rt = _finite_int(row.get("reasoning_tokens_total"), min_val=0)
        iq_score = _finite_int(row.get("iq_score"), min_val=0, max_val=100)
        verdict = str(row.get("verdict") or "").strip().lower()
        echo_match = _models_roughly_match(model, echo)

        if echo_match is False:
            status = "fail"
            reason = f"模型回显不匹配({echo})"
        elif verdict == "pass" or (iq_score is not None and iq_score >= 85 and (rt is None or rt > 0)):
            status = "pass"
            reason = f"满血IQ实测通过(IQ {iq_score}分)" if iq_score is not None else "满血IQ实测通过"
        elif verdict == "fail" and (iq_score is not None and iq_score < 50):
            status = "fail"
            reason = f"IQ实测未过(IQ {iq_score}分)"
        else:
            status = "suspect"
            reason = f"IQ实测待复核(IQ {iq_score}分)" if iq_score is not None else "实测待复核"

        _put_audit(
            store,
            dom,
            {
                "_tier": 25,
                "status": status,
                "model": model,
                "echoModel": echo,
                "rtHigh": rt,
                "source": "gpt63_audit",
                "probedAt": _clean_timestamp(row.get("observed_at")) or gen_at,
                "reason": _clean_short_str(reason, 96),
            },
        )


def _parse_iq_verification_file(
    path: Path,
    store: dict[str, dict[str, Any]],
    extra_billing: dict[str, dict[str, Any]],
) -> None:
    doc = _load_json_safe(path)
    if not isinstance(doc, dict):
        return
    gen_at = _clean_timestamp(doc.get("generated_at"))
    rows = doc.get("results")
    if not isinstance(rows, list):
        return
    for row in rows:
        if not isinstance(row, dict):
            continue
        dom = normalize_domain(row.get("domain"))
        if not dom:
            continue
        if row.get("fail_fast"):
            continue
        fp = str(row.get("fingerprint_status") or "").strip().lower()
        echo = _clean_model_name(row.get("echo_model"))
        auth_score = _finite_int(row.get("auth_score"), min_val=0)
        # Skip HTTP/auth/key failures with no real model output
        if fp != "pass" and not echo and (auth_score is None or auth_score == 0):
            continue

        model = _clean_model_name(row.get("model") or row.get("family")) or echo or "gpt-6.3-astra"
        rt = _finite_int(row.get("reasoning_tokens"), min_val=0)
        iq_score = _finite_int(row.get("iq_score"), min_val=0, max_val=100)
        iq_checks = [row.get("iq_trace"), row.get("iq_logic"), row.get("iq_constraints")]
        valid_checks = [str(c).strip().lower() for c in iq_checks if c is not None]
        iq_total = len(valid_checks) if valid_checks else None
        iq_passed = sum(1 for c in valid_checks if c == "pass") if valid_checks else None
        echo_match = _models_roughly_match(model, echo)

        # Preserve factual tool/cache probe observations as fallback for Dimension 3
        tool_st = str(row.get("tool_status") or "").strip().lower()
        cache_st = str(row.get("cache_status") or "").strip().lower()
        eb: dict[str, Any] = {}
        if tool_st in ("pass", "fail"):
            eb["toolCallOk"] = tool_st == "pass"
        if cache_st in ("pass", "fail"):
            eb["promptCacheHit"] = cache_st == "pass"
        if eb and gen_at:
            eb["probedAt"] = gen_at
        if eb:
            extra_billing.setdefault(dom, {}).update(eb)

        if echo_match is False:
            status = "fail"
            reason = f"模型回显不匹配({echo})"
        elif iq_score is not None and iq_score <= 40:
            status = "fail"
            if rt == 0:
                reason = f"推理token为0且IQ未过({iq_passed}/{iq_total})" if iq_total else f"推理token为0且IQ {iq_score}分"
            else:
                reason = f"IQ实测严重降智({iq_passed}/{iq_total})" if iq_total else f"IQ实测严重降智({iq_score}分)"
        elif rt is not None and rt > 0 and iq_score is not None and iq_score >= 85:
            status = "pass"
            reason = f"满血实测通过(rt={rt}) · IQ {iq_passed}/{iq_total}" if iq_total else f"满血实测通过(rt={rt}) · IQ {iq_score}分"
        elif rt == 0:
            status = "suspect"
            reason = f"推理token为0(rt=0) · IQ {iq_passed}/{iq_total}" if iq_total else f"推理token为0(rt=0) · IQ {iq_score}分"
        elif iq_score is not None and iq_score >= 60:
            status = "suspect"
            reason = f"部分IQ项未过({iq_passed}/{iq_total})" if iq_total else f"IQ待复核({iq_score}分)"
        else:
            status = "fail"
            reason = "满血实测未通过"

        _put_audit(
            store,
            dom,
            {
                "_tier": 20,
                "status": status,
                "model": model,
                "echoModel": echo,
                "rtHigh": rt,
                "iqPassed": iq_passed,
                "iqTotal": iq_total,
                "source": "gpt63_audit",
                "probedAt": gen_at,
                "reason": _clean_short_str(reason, 96),
            },
        )


def _parse_compact_iq_list_file(path: Path, store: dict[str, dict[str, Any]], default_date: str) -> None:
    rows = _load_json_safe(path)
    if isinstance(rows, dict):
        rows = rows.get("results")
    if not isinstance(rows, list):
        return
    for row in rows:
        if not isinstance(row, dict):
            continue
        dom = normalize_domain(row.get("domain"))
        if not dom:
            continue
        if row.get("ff"):
            continue
        row_status = str(row.get("status") or "").strip().lower()
        if row_status in ("no_session", "zero_bal"):
            continue
        auth = _finite_int(row.get("auth"), min_val=0)
        iq = _finite_int(row.get("iq"), min_val=0, max_val=100)
        rt = _finite_int(row.get("rt"), min_val=0)
        # Skip HTTP/auth/key failures where no real response was returned
        if (auth is None or auth == 0) and rt is None:
            continue

        model = _clean_model_name(row.get("model")) or "gpt-6.2-astra"
        if iq is not None and iq <= 40:
            status = "fail"
            reason = f"IQ实测未过({iq}分)"
        elif rt is not None and rt > 0 and iq is not None and iq >= 85:
            status = "pass"
            reason = f"实测通过(rt={rt}) · IQ {iq}分"
        elif rt == 0:
            status = "suspect"
            reason = f"推理token为0(rt=0) · IQ {iq}分" if iq is not None else "推理token为0(rt=0)"
        else:
            status = "suspect"
            reason = f"实测待复核(IQ {iq}分)" if iq is not None else "实测待复核"

        iq_total = 3 if iq is not None else None
        iq_passed = round(iq * 3 / 100) if iq is not None else None

        _put_audit(
            store,
            dom,
            {
                "_tier": 15,
                "status": status,
                "model": model,
                "rtHigh": rt,
                "iqPassed": iq_passed,
                "iqTotal": iq_total,
                "source": "gpt63_audit",
                "probedAt": default_date,
                "reason": _clean_short_str(reason, 96),
            },
        )


def load_firsthand_audits(
    dir_20261215: Path | None,
    dir_20261214: Path | None,
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Load all 7 firsthand GPT-6.3/GPT-6 audit files when present."""
    audits: dict[str, dict[str, Any]] = {}
    extra_billing: dict[str, dict[str, Any]] = {}

    if dir_20261215 is not None and dir_20261215.is_dir():
        _parse_funded_probes_file(dir_20261215 / "zero-cost-funded-probes.json", audits)
        _parse_hunt_004x_file(dir_20261215 / "hunt-004x-live-results.json", audits)
        _parse_hunt_004x_file(dir_20261215 / "hunt-004x-wave2-results.json", audits)
        _parse_b_tier_iq_file(dir_20261215 / "b-tier-zero-cost-iq.json", audits)

    if dir_20261214 is not None and dir_20261214.is_dir():
        _parse_iq_verification_file(dir_20261214 / "iq-verification-results.json", audits, extra_billing)
        _parse_compact_iq_list_file(
            dir_20261214 / "sub2-loose-iq-results.json", audits, "2026-12-14T13:21:00Z"
        )
        _parse_compact_iq_list_file(
            dir_20261214 / "market-cheap-iq-results.json", audits, "2026-12-14T13:21:00Z"
        )

    for rec in audits.values():
        rec.pop("_tier", None)
    return audits, extra_billing


# ---------------------------------------------------------------------------
# Highest-priority live stress/anti-downgrade/billing probe loader
# (`data/ops/enterprise-stress-results.json`)
# ---------------------------------------------------------------------------


def _pick_first(mapping: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in mapping and mapping[key] is not None:
            return mapping[key]
    return None


def _normalize_anti_downgrade_status(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    s = raw.strip().lower()
    if s in ("pass", "passed", "ok", "pass_non_degraded", "non_degraded"):
        return "pass"
    if s in ("fail", "failed", "degraded", "downgraded", "model_mismatch", "veto"):
        return "fail"
    if s in ("suspect", "suspected", "warn", "warning", "suspected_rt0_degraded"):
        return "suspect"
    if s in ("untested", "skipped", "not_tested", "error"):
        return "untested"
    return None


def _normalize_pass_fail_status(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    s = raw.strip().lower()
    if s in ("pass", "passed", "ok"):
        return "pass"
    if s in ("fail", "failed", "veto"):
        return "fail"
    if s in ("untested", "skipped", "not_tested"):
        return "untested"
    return None


def _parse_stress_steps(steps: Any) -> dict[str, Any]:
    """Derive stepped concurrency metrics from a list of step dicts if flat fields are absent."""
    if not isinstance(steps, list):
        return {}
    max_tested: int | None = None
    max_passed: int = 0
    any_step = False
    rl_429_at: int | None = None
    best_tpm: float | None = None
    best_tps: float | None = None
    best_p50: float | None = None
    best_p95: float | None = None
    best_ttft: float | None = None

    for step in steps:
        if not isinstance(step, dict):
            continue
        conc = _finite_int(_pick_first(step, "concurrency", "level", "workers", "n"), min_val=1)
        if conc is None:
            continue
        any_step = True
        max_tested = conc if max_tested is None else max(max_tested, conc)

        cnt_429 = _finite_int(
            _pick_first(step, "rate429", "count429", "count_429", "rateLimited429", "rate_limited_429", "status_429"),
            min_val=0,
        )
        hit_429 = (step.get("rateLimited429") is True) or (step.get("rate_limited_429") is True) or (cnt_429 is not None and cnt_429 > 0)
        if hit_429:
            rl_429_at = conc if rl_429_at is None else min(rl_429_at, conc)

        step_passed = _opt_bool(_pick_first(step, "passed", "ok_all"))
        if step_passed is None:
            ok_cnt = _finite_int(_pick_first(step, "ok", "succeeded", "success_count", "passedCount"), min_val=0)
            tot_cnt = _finite_int(_pick_first(step, "total", "attempted", "requests"), min_val=1) or conc
            if ok_cnt is not None and tot_cnt > 0:
                step_passed = (not hit_429) and (ok_cnt / tot_cnt >= 0.85)
        if step_passed:
            max_passed = max(max_passed, conc)

        tpm = _finite_float(_pick_first(step, "measuredTpm", "measured_tpm", "tpm"), min_val=0.0)
        if tpm is not None:
            best_tpm = tpm if best_tpm is None else max(best_tpm, tpm)
        tps = _finite_float(_pick_first(step, "measuredAggTps", "measured_agg_tps", "aggTps", "agg_tps"), min_val=0.0)
        if tps is not None:
            best_tps = tps if best_tps is None else max(best_tps, tps)
        p50 = _finite_float(_pick_first(step, "p50Ms", "p50_ms"), min_val=0.0)
        if p50 is not None:
            best_p50 = p50
        p95 = _finite_float(_pick_first(step, "p95Ms", "p95_ms"), min_val=0.0)
        if p95 is not None:
            best_p95 = p95
        ttft = _finite_float(_pick_first(step, "ttftP50Ms", "ttft_p50_ms", "ttftMs", "ttft_ms"), min_val=0.0)
        if ttft is not None:
            best_ttft = ttft

    if not any_step:
        return {}
    return {
        "maxConcurrencyPassed": max_passed,
        "maxConcurrencyTested": max_tested,
        "rateLimit429At": rl_429_at,
        "measuredTpm": int(round(best_tpm)) if best_tpm is not None else None,
        "measuredAggTps": round(best_tps, 2) if best_tps is not None else None,
        "p50Ms": int(round(best_p50)) if best_p50 is not None else None,
        "p95Ms": int(round(best_p95)) if best_p95 is not None else None,
        "ttftP50Ms": int(round(best_ttft)) if best_ttft is not None else None,
    }


def load_enterprise_stress_results(path: Path | None) -> dict[str, dict[str, Any]]:
    """Load optional `data/ops/enterprise-stress-results.json` flexibly (camelCase or snake_case)."""
    doc = _load_json_safe(path)
    if doc is None:
        return {}

    gen_at: str | None = None
    items: list[tuple[str, dict[str, Any]]] = []
    if isinstance(doc, list):
        for row in doc:
            if isinstance(row, dict):
                dom = normalize_domain(row.get("domain"))
                if dom:
                    items.append((dom, row))
    elif isinstance(doc, dict):
        gen_at = _clean_timestamp(_pick_first(doc, "generatedAt", "generated_at", "updatedAt", "updated_at"))
        for container in ("byDomain", "stations", "domains"):
            if isinstance(doc.get(container), dict):
                for raw_dom, rec in doc[container].items():
                    dom = normalize_domain(raw_dom)
                    if dom and isinstance(rec, dict):
                        items.append((dom, rec))
                break
        else:
            if isinstance(doc.get("results"), list):
                for row in doc["results"]:
                    if isinstance(row, dict):
                        dom = normalize_domain(row.get("domain"))
                        if dom:
                            items.append((dom, row))
            else:
                for raw_dom, rec in doc.items():
                    dom = normalize_domain(raw_dom)
                    if dom and isinstance(rec, dict):
                        items.append((dom, rec))

    out: dict[str, dict[str, Any]] = {}
    for dom, rec in items:
        probed_at = _clean_timestamp(_pick_first(rec, "probedAt", "probed_at", "observedAt", "observed_at")) or gen_at
        parsed: dict[str, Any] = {}

        # --- antiDowngrade ---
        ad_src = _pick_first(rec, "antiDowngrade", "anti_downgrade", "downgrade", "effortLadder", "effort_ladder")
        ad_map = ad_src if isinstance(ad_src, dict) else rec
        raw_ad_status = _pick_first(ad_map, "status", "verdict", "antiDowngradeStatus", "anti_downgrade_status")
        ad_status = _normalize_anti_downgrade_status(raw_ad_status)
        rt_lo = _finite_int(_pick_first(ad_map, "rtLow", "rt_low", "rt_lo", "lowReasoningTokens", "low_reasoning_tokens"), min_val=0)
        rt_hi = _finite_int(_pick_first(ad_map, "rtHigh", "rt_high", "rt_hi", "highReasoningTokens", "high_reasoning_tokens"), min_val=0)
        iq_passed = _finite_int(_pick_first(ad_map, "iqPassed", "iq_passed"), min_val=0)
        iq_total = _finite_int(_pick_first(ad_map, "iqTotal", "iq_total"), min_val=1)
        ad_model = _clean_model_name(
            _pick_first(ad_map, "model", "testedModel", "tested_model", "requestedModel", "requested_model")
            or _pick_first(rec, "testedModel", "tested_model", "model")
        )
        ad_echo = _clean_model_name(
            _pick_first(ad_map, "echoModel", "echo_model", "echo")
            or _pick_first(rec, "echoModel", "echo_model")
        )
        ad_match = _opt_bool(_pick_first(ad_map, "modelMatch", "model_match", "echoOk", "echo_ok"))
        ad_mismatch = _opt_bool(_pick_first(ad_map, "modelMismatch", "model_mismatch"))
        if ad_mismatch is True:
            ad_match = False
        elif ad_mismatch is False and ad_match is None and ad_echo is not None:
            ad_match = True
        ad_reason = _clean_short_str(_pick_first(ad_map, "reason", "summary"), 96)
        ad_probed = _clean_timestamp(_pick_first(ad_map, "probedAt", "probed_at")) or probed_at

        # Respect explicit "error" / "untested" / "skipped" status (e.g. HTTP 403/429/model_not_found)
        # so default iqPassed=0, iqTotal=2 does NOT falsely trigger a downgrade VETO.
        explicitly_untested = ad_status == "untested"
        has_ad_signal = (not explicitly_untested) and (
            ad_status in ("pass", "fail", "suspect")
            or rt_lo is not None
            or rt_hi is not None
            or iq_total is not None
            or ad_match is False
        )
        if has_ad_signal:
            if ad_status not in ("pass", "fail", "suspect"):
                if ad_match is False or _models_roughly_match(ad_model, ad_echo) is False:
                    ad_status = "fail"
                elif (rt_hi is not None and rt_hi == 0) or (iq_total is not None and iq_passed == 0):
                    ad_status = "fail"
                elif (
                    (rt_hi is not None and rt_lo is not None and rt_hi > rt_lo)
                    or (rt_hi is not None and rt_hi > 0 and iq_total is not None and iq_passed == iq_total)
                ):
                    ad_status = "pass"
                else:
                    ad_status = "suspect"
            if not ad_reason:
                if ad_status == "pass":
                    parts = []
                    if rt_hi is not None and rt_lo is not None:
                        parts.append(f"effort阶梯通过(rt {rt_hi}>{rt_lo})")
                    elif rt_hi is not None:
                        parts.append(f"高推理通过(rt={rt_hi})")
                    if iq_passed is not None and iq_total is not None:
                        parts.append(f"IQ {iq_passed}/{iq_total}")
                    ad_reason = " · ".join(parts) or "满血防降智实测通过"
                elif ad_status == "fail":
                    if ad_match is False or _models_roughly_match(ad_model, ad_echo) is False:
                        ad_reason = f"模型回显不匹配({ad_echo or 'mismatch'})"
                    elif rt_hi == 0:
                        ad_reason = "high effort推理token为0(rt_hi=0)"
                    elif iq_total is not None and iq_passed == 0:
                        ad_reason = f"IQ测试全败(0/{iq_total})"
                    else:
                        ad_reason = "防降智实测未通过"
                else:
                    ad_reason = "防降智实测待复核"
            parsed["antiDowngrade"] = {
                "status": ad_status,
                "model": ad_model,
                "echoModel": ad_echo,
                "rtLow": rt_lo,
                "rtHigh": rt_hi,
                "iqPassed": iq_passed,
                "iqTotal": iq_total,
                "source": "stress_probe",
                "probedAt": ad_probed,
                "reason": _clean_short_str(ad_reason, 96),
            }

        # --- billing ---
        b_src = _pick_first(rec, "billing", "billingCheck", "billing_check")
        b_map = b_src if isinstance(b_src, dict) else rec
        b_status = _normalize_pass_fail_status(_pick_first(b_map, "status", "billingStatus", "billing_status"))
        b_consistent = _opt_bool(_pick_first(b_map, "billingConsistent", "billing_consistent", "consistent"))
        b_ratio = _finite_float(
            _pick_first(b_map, "ratio", "actualBillingRatio", "actual_billing_ratio", "billingRatio", "billing_ratio"),
            min_val=0.0,
            max_val=10000.0,
        )
        b_err_charged = _opt_bool(
            _pick_first(b_map, "errorStillCharged", "error_still_charged", "errorCharged", "error_charged")
        )
        b_ctx16k = _opt_bool(_pick_first(b_map, "context16kOk", "context_16k_ok"))
        b_tool = _opt_bool(_pick_first(b_map, "toolCallOk", "tool_call_ok"))
        b_cache = _opt_bool(_pick_first(b_map, "promptCacheHit", "prompt_cache_hit"))
        b_probed = _clean_timestamp(_pick_first(b_map, "probedAt", "probed_at")) or probed_at

        if any(
            x is not None
            for x in (b_status, b_consistent, b_ratio, b_err_charged, b_ctx16k, b_tool, b_cache)
        ):
            parsed["billing"] = {
                "explicitStatus": b_status if b_status in ("pass", "fail") else None,
                "billingConsistent": b_consistent,
                "ratio": round(b_ratio, 4) if b_ratio is not None else None,
                "errorStillCharged": b_err_charged,
                "context16kOk": b_ctx16k,
                "toolCallOk": b_tool,
                "promptCacheHit": b_cache,
                "probedAt": b_probed,
            }

        # --- stress ---
        s_src = _pick_first(rec, "stress", "concurrencyStress", "concurrency_stress", "stressTest", "stress_test")
        s_map = s_src if isinstance(s_src, dict) else rec
        raw_waves = _pick_first(s_map, "waves", "steps", "levels", "stages")
        from_steps = _parse_stress_steps(raw_waves)
        s_status = _normalize_pass_fail_status(_pick_first(s_map, "status", "stressStatus", "stress_status"))
        max_passed = _finite_int(
            _pick_first(s_map, "maxConcurrencyPassed", "max_concurrency_passed", "passedConcurrency", "passed_concurrency"),
            min_val=0,
        )
        if max_passed is None:
            max_passed = from_steps.get("maxConcurrencyPassed")
        max_tested = _finite_int(
            _pick_first(s_map, "maxConcurrencyTested", "max_concurrency_tested", "testedConcurrency", "tested_concurrency"),
            min_val=0,
        )
        if max_tested is None:
            max_tested = from_steps.get("maxConcurrencyTested")
        rl_429_at = _finite_int(
            _pick_first(s_map, "rateLimit429At", "rate_limit_429_at", "breakpoint429", "breakpoint_429"),
            min_val=1,
        )
        if rl_429_at is None:
            rl_429_at = from_steps.get("rateLimit429At")
        meas_tpm = _finite_int(_pick_first(s_map, "measuredTpm", "measured_tpm", "tpm"), min_val=0)
        if meas_tpm is None:
            meas_tpm = from_steps.get("measuredTpm")
        meas_tps = _finite_float(_pick_first(s_map, "measuredAggTps", "measured_agg_tps", "aggTps", "agg_tps"), min_val=0.0)
        if meas_tps is None:
            meas_tps = from_steps.get("measuredAggTps")
        p50_ms = _finite_int(_pick_first(s_map, "p50Ms", "p50_ms"), min_val=0)
        if p50_ms is None:
            p50_ms = from_steps.get("p50Ms")
        p95_ms = _finite_int(_pick_first(s_map, "p95Ms", "p95_ms"), min_val=0)
        if p95_ms is None:
            p95_ms = from_steps.get("p95Ms")
        ttft_p50 = _finite_int(_pick_first(s_map, "ttftP50Ms", "ttft_p50_ms", "ttftMs", "ttft_ms"), min_val=0)
        if ttft_p50 is None:
            ttft_p50 = from_steps.get("ttftP50Ms")
        s_probed = _clean_timestamp(_pick_first(s_map, "probedAt", "probed_at")) or probed_at

        # Treat maxConcurrencyTested==0 with empty waves and no measured metrics as "not run"
        # so we don't overwrite L3 concurrency/429 facts when stage-2 anti-downgrade errored out.
        stress_actually_ran = (
            s_status in ("pass", "fail")
            or (max_tested is not None and max_tested > 0)
            or (max_passed is not None and max_passed > 0)
            or any(x is not None for x in (rl_429_at, meas_tpm, meas_tps, p50_ms, p95_ms, ttft_p50))
        )
        if stress_actually_ran:
            parsed["stress"] = {
                "explicitStatus": s_status if s_status in ("pass", "fail") else None,
                "maxConcurrencyPassed": max_passed,
                "maxConcurrencyTested": max_tested,
                "rateLimit429At": rl_429_at,
                "measuredTpm": meas_tpm,
                "measuredAggTps": round(meas_tps, 2) if meas_tps is not None else None,
                "p50Ms": p50_ms,
                "p95Ms": p95_ms,
                "ttftP50Ms": ttft_p50,
                "probedAt": s_probed,
            }

        if parsed:
            out[dom] = parsed
    return out


# ---------------------------------------------------------------------------
# Per-station 6-dimension computation & gate scoring
# ---------------------------------------------------------------------------


def _compact(d: dict[str, Any], *, keep_none_keys: tuple[str, ...] = ()) -> dict[str, Any]:
    return {
        k: v
        for k, v in d.items()
        if (v is not None or k in keep_none_keys) and v != [] and v != ""
    }


def classify_traffic_tier(
    *,
    rank: int | None,
    reqs24h: int | None,
    week_tokens: int | None,
    age_days: int | None,
    cluster_size: int | None,
) -> tuple[str, str]:
    sane_wt = week_tokens if (week_tokens is not None and 0 < week_tokens <= SANE_WEEK_TOKENS_MAX) else None
    if (
        (rank is not None and 0 < rank <= 100_000)
        or (reqs24h is not None and reqs24h >= 50_000)
        or (sane_wt is not None and sane_wt >= 5_000_000_000)
    ):
        return "mega", TIER_LABELS["mega"]
    if (
        (rank is not None and 0 < rank <= 500_000)
        or (reqs24h is not None and reqs24h >= 10_000)
        or (sane_wt is not None and sane_wt >= 500_000_000)
        or (age_days is not None and age_days >= 365 and cluster_size is not None and cluster_size >= 3)
    ):
        return "large", TIER_LABELS["large"]
    if (
        (rank is not None and 0 < rank <= 2_500_000)
        or (reqs24h is not None and reqs24h >= 1_000)
        or (sane_wt is not None and sane_wt >= 50_000_000)
        or (age_days is not None and age_days >= 180)
    ):
        return "medium", TIER_LABELS["medium"]
    if age_days is not None and age_days < 180:
        return "small", TIER_LABELS["small"]
    return "unknown", TIER_LABELS["unknown"]


def build_station_record(
    *,
    station: dict[str, Any],
    telemetry: dict[str, Any] | None,
    dossier: dict[str, Any] | None,
    contacts_raw: dict[str, Any] | None,
    intel: dict[str, Any] | None,
    l1: dict[str, int] | None,
    status_page_24h: float | None,
    stress_rec: dict[str, Any] | None,
    audit_rec: dict[str, Any] | None,
    audit_billing: dict[str, Any] | None,
    paid_verify: dict[str, Any] | None = None,
    paid_detail: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Build a single station's 6-dimension enterprise delivery facts & honest gate verdict."""
    tel = telemetry or {}
    dos = dossier or {}
    cts = contacts_raw or {}
    itl = intel or {}
    l1m = l1 or {}
    sr = stress_rec or {}
    pv = paid_verify if isinstance(paid_verify, dict) else None
    pd = paid_detail if isinstance(paid_detail, dict) else {}

    cap = itl.get("capability") if isinstance(itl.get("capability"), dict) else (
        dos.get("capability") if isinstance(dos.get("capability"), dict) else {}
    )
    tod = itl.get("timeOfDay") if isinstance(itl.get("timeOfDay"), dict) else (
        dos.get("timeOfDay") if isinstance(dos.get("timeOfDay"), dict) else {}
    )
    cluster = itl.get("ownerCluster") if isinstance(itl.get("ownerCluster"), dict) else (
        dos.get("ownerCluster") if isinstance(dos.get("ownerCluster"), dict) else {}
    )

    # ------------------------------------------------------------------
    # Dimension 1: traffic
    # ------------------------------------------------------------------
    rank = _finite_int(station.get("rank"), min_val=1)
    age_days = _finite_int(station.get("ageDays"), min_val=0)
    reqs24h = _finite_int(tel.get("reqs24h"), min_val=0)
    sr24h = _finite_float(tel.get("sr24h"), min_val=0.0, max_val=100.0)
    if sr24h is not None:
        sr24h = round(sr24h, 2)
    week_tokens = _finite_int(tel.get("weekTokens"), min_val=1)
    cluster_size = _finite_int(cluster.get("size"), min_val=2)

    traffic_obj: dict[str, Any] | None = None
    tier = "unknown"
    if any(x is not None for x in (rank, reqs24h, sr24h, week_tokens, age_days, cluster_size)):
        tier, label = classify_traffic_tier(
            rank=rank,
            reqs24h=reqs24h,
            week_tokens=week_tokens,
            age_days=age_days,
            cluster_size=cluster_size,
        )
        traffic_obj = _compact(
            {
                "tier": tier,
                "label": label,
                "rank": rank,
                "reqs24h": reqs24h,
                "sr24h": sr24h,
                "weekTokens": week_tokens,
                "ageDays": age_days,
                "clusterSize": cluster_size,
            }
        )

    # ------------------------------------------------------------------
    # Dimension 2: antiDowngrade (t3_paid_verify > stress_probe > gpt63_audit > l3_capability)
    # ------------------------------------------------------------------
    anti_obj: dict[str, Any] | None = None
    pv_status = pv.get("status") if pv else None
    pv_ad_status = pv.get("antiDowngradeStatus") if pv else None
    if pv is not None and (pv_ad_status in ("pass", "fail", "suspect") or pv_status == "pass"):
        eff_ad_status = pv_ad_status if pv_ad_status in ("pass", "fail", "suspect") else "pass"
        pv_reason = (
            "付费满血组防降智实测通过"
            if eff_ad_status == "pass"
            else ("付费满血组防降智未通过" if eff_ad_status == "fail" else "付费满血组防降智待复核")
        )
        anti_obj = _compact(
            {
                "status": eff_ad_status,
                "model": pv.get("model"),
                "echoModel": pd.get("echoModel"),
                "rtLow": pd.get("rtLow"),
                "rtHigh": pd.get("rtHigh"),
                "iqPassed": pd.get("iqPassed"),
                "iqTotal": pd.get("iqTotal"),
                "source": "t3_paid_verify",
                "probedAt": pv.get("probedAt"),
                "reason": pv_reason,
            }
        )
    elif isinstance(sr.get("antiDowngrade"), dict):
        anti_obj = _compact(dict(sr["antiDowngrade"]))
    elif isinstance(audit_rec, dict) and audit_rec.get("status") in ("pass", "fail", "suspect"):
        anti_obj = _compact(dict(audit_rec))
    elif cap:
        cap_mm = _opt_bool(cap.get("modelMatch"))
        cap_th = _opt_bool(cap.get("thinkingOk"))
        cap_model = _clean_model_name(cap.get("model"))
        cap_at = _clean_timestamp(cap.get("probedAt"))
        if cap_mm is False:
            anti_obj = _compact(
                {
                    "status": "fail",
                    "model": cap_model,
                    "source": "l3_capability",
                    "probedAt": cap_at,
                    "reason": "L3模型回显不匹配(modelMatch=false)",
                }
            )
        elif cap_mm is True and cap_th is True:
            anti_obj = _compact(
                {
                    "status": "pass",
                    "model": cap_model,
                    "echoModel": cap_model,
                    "source": "l3_capability",
                    "probedAt": cap_at,
                    "reason": "L3能力实测通过(modelMatch+thinkingOk)",
                }
            )
        elif cap_mm is True and cap_th is False:
            anti_obj = _compact(
                {
                    "status": "suspect",
                    "model": cap_model,
                    "echoModel": cap_model,
                    "source": "l3_capability",
                    "probedAt": cap_at,
                    "reason": "L3深度思考未返回(thinkingOk=false)",
                }
            )

    anti_status = anti_obj["status"] if anti_obj else "untested"

    # ------------------------------------------------------------------
    # Dimension 3: billing (stress_probe > l3_capability > audit tool/cache fallback)
    # ------------------------------------------------------------------
    sb = sr.get("billing") if isinstance(sr.get("billing"), dict) else {}
    ab = audit_billing or {}

    bill_consistent = sb.get("billingConsistent")
    if bill_consistent is None:
        bill_consistent = _opt_bool(cap.get("billingConsistent"))

    bill_ratio = sb.get("ratio")
    if bill_ratio is None:
        br = _finite_float(cap.get("billingRatio"), min_val=0.0, max_val=10000.0)
        bill_ratio = round(br, 4) if br is not None else None

    sb_err = sb.get("errorStillCharged")
    cap_err = _opt_bool(cap.get("errorStillCharged"))
    if sb_err is True or cap_err is True:
        err_still_charged: bool | None = True
    elif sb_err is not None:
        err_still_charged = sb_err
    else:
        err_still_charged = cap_err

    ctx_16k = sb.get("context16kOk")
    if ctx_16k is None:
        ctx_16k = _opt_bool(cap.get("context16kOk"))

    tool_ok = sb.get("toolCallOk")
    if tool_ok is None:
        tool_ok = _opt_bool(cap.get("toolCallOk"))
    if tool_ok is None:
        tool_ok = _opt_bool(ab.get("toolCallOk"))

    cache_hit = sb.get("promptCacheHit")
    if cache_hit is None:
        cache_hit = _opt_bool(cap.get("promptCacheHit"))
    if cache_hit is None:
        cache_hit = _opt_bool(ab.get("promptCacheHit"))

    bill_probed_at = (
        sb.get("probedAt")
        or _clean_timestamp(cap.get("probedAt"))
        or _clean_timestamp(ab.get("probedAt"))
    )

    sb_explicit = sb.get("explicitStatus")
    pv_rate_fail = pv is not None and pv.get("rateMatchesClaimed") is False
    pv_cache_bill_fail = (
        pv is not None
        and pv.get("cacheHitVerified") is True
        and pv.get("cacheBillingDiscountOk") is False
    )
    pv_bill_pass = (
        pv is not None
        and not pv_rate_fail
        and not pv_cache_bill_fail
        and (
            pv_status == "pass"
            or pv.get("rateMatchesClaimed") is True
            or pv.get("cacheBillingDiscountOk") is True
        )
    )
    if pv is not None:
        if pv.get("context32kOk") is True:
            ctx_16k = True
        if pv.get("cacheHitVerified") is not None:
            cache_hit = pv["cacheHitVerified"]
        if pv.get("probedAt"):
            bill_probed_at = pv["probedAt"]

    ratio_overbill_fail = bill_ratio is not None and bill_ratio > 1.50
    ratio_plausible_for_pass = bill_ratio is None or (0.45 <= bill_ratio <= 1.35)

    if (
        bill_consistent is False
        or err_still_charged is True
        or sb_explicit == "fail"
        or pv_rate_fail
        or pv_cache_bill_fail
        or ratio_overbill_fail
    ):
        bill_status = "fail"
    elif (
        (bill_consistent is True or sb_explicit == "pass" or pv_bill_pass)
        and err_still_charged is not True
        and ratio_plausible_for_pass
    ):
        bill_status = "pass"
    else:
        bill_status = "untested"

    billing_obj: dict[str, Any] | None = None
    if bill_status != "untested" or any(
        x is not None for x in (bill_ratio, err_still_charged, ctx_16k, tool_ok, cache_hit)
    ):
        billing_obj = _compact(
            {
                "status": bill_status,
                "ratio": bill_ratio,
                "errorStillCharged": err_still_charged,
                "context16kOk": ctx_16k,
                "toolCallOk": tool_ok,
                "promptCacheHit": cache_hit,
                "probedAt": bill_probed_at,
            }
        )

    # ------------------------------------------------------------------
    # Dimension 4: stress (t3_paid_verify > stress_probe + l3_capability + postlogin-l1)
    # ------------------------------------------------------------------
    ss = sr.get("stress") if isinstance(sr.get("stress"), dict) else {}
    max_passed = ss.get("maxConcurrencyPassed")
    max_tested = ss.get("maxConcurrencyTested")
    rl_429_at = ss.get("rateLimit429At")
    meas_tpm = ss.get("measuredTpm")
    meas_tps = ss.get("measuredAggTps")
    p50_ms = ss.get("p50Ms")
    p95_ms = ss.get("p95Ms")
    ttft_p50 = ss.get("ttftP50Ms")

    pv_stress_ran = False
    if pv is not None and (
        pv.get("maxConcurrencyPassed") is not None
        or pv.get("sustainedTpm") is not None
        or pv.get("sustainedAggTps") is not None
        or pd.get("maxConcurrencyTested") is not None
        or pv_status == "pass"
    ):
        pv_stress_ran = True
        if pv.get("maxConcurrencyPassed") is not None:
            max_passed = pv["maxConcurrencyPassed"]
        if pd.get("maxConcurrencyTested") is not None:
            max_tested = pd["maxConcurrencyTested"]
        elif pv.get("maxConcurrencyPassed") is not None:
            max_tested = max(max_tested or 0, int(pv["maxConcurrencyPassed"]))
        if pd.get("rateLimit429At") is not None:
            rl_429_at = pd["rateLimit429At"]
        elif pv_status == "pass":
            rl_429_at = None
        if pv.get("sustainedTpm") is not None:
            meas_tpm = pv["sustainedTpm"]
        if pv.get("sustainedAggTps") is not None:
            meas_tps = pv["sustainedAggTps"]
        if pd.get("p50Ms") is not None:
            p50_ms = pd["p50Ms"]
        if pd.get("p95Ms") is not None:
            p95_ms = pd["p95Ms"]
        if pd.get("ttftP50Ms") is not None:
            ttft_p50 = pd["ttftP50Ms"]

    if ttft_p50 is None:
        ttft_p50 = _finite_int(cap.get("ttftMs"), min_val=0, max_val=600_000)

    cap_conc_ok = _opt_bool(cap.get("concurrencyOk"))
    cap_rl_429 = _opt_bool(cap.get("rateLimited429"))
    l1_conc = l1m.get("l1Concurrency")
    mon_cnt = l1m.get("channelMonitorCount")
    stress_probed_at = (
        (pv.get("probedAt") if pv_stress_ran and pv else None)
        or ss.get("probedAt")
        or (
            _clean_timestamp(cap.get("probedAt"))
            if any(x is not None for x in (cap_conc_ok, cap_rl_429, ttft_p50))
            else None
        )
    )

    # Honest Gate 4 stress status
    ss_explicit = ss.get("explicitStatus")
    has_stress_probe_run = pv_stress_ran or max_passed is not None or max_tested is not None or ss_explicit is not None
    if (
        (rl_429_at is not None and rl_429_at <= 3)
        or (not has_stress_probe_run and cap_rl_429 is True)
        or (not pv_stress_ran and ss_explicit == "fail")
        or (max_tested is not None and max_tested > 0 and (max_passed is None or max_passed == 0))
    ):
        stress_status = "fail"
    elif (
        (max_passed is not None and max_passed >= 8)
        or (max_passed is not None and max_passed >= 3 and rl_429_at is None)
        or (pv_stress_ran and pv_status == "pass")
        or (not has_stress_probe_run and cap_conc_ok is True and cap_rl_429 is not True)
        or ss_explicit == "pass"
    ):
        stress_status = "pass"
    else:
        stress_status = "untested"

    stress_obj: dict[str, Any] | None = None
    if stress_status != "untested" or any(
        x is not None
        for x in (
            max_passed,
            max_tested,
            rl_429_at,
            meas_tpm,
            meas_tps,
            p50_ms,
            p95_ms,
            ttft_p50,
            l1_conc,
            mon_cnt,
        )
    ):
        stress_obj = _compact(
            {
                "status": stress_status,
                "maxConcurrencyPassed": max_passed,
                "maxConcurrencyTested": max_tested,
                "rateLimit429At": rl_429_at,
                "measuredTpm": meas_tpm,
                "measuredAggTps": meas_tps,
                "p50Ms": p50_ms,
                "p95Ms": p95_ms,
                "ttftP50Ms": ttft_p50,
                "l1Concurrency": l1_conc,
                "channelMonitorCount": mon_cnt,
                "probedAt": stress_probed_at,
            }
        )

    # ------------------------------------------------------------------
    # Dimension 5: stability
    # ------------------------------------------------------------------
    uptime30d = _finite_float(station.get("uptime30d"), min_val=0.0, max_val=100.0)
    if uptime30d is not None:
        uptime30d = round(uptime30d, 2)

    peak_samples = _finite_int(tod.get("peakSamples"), min_val=0)
    offpeak_samples = _finite_int(tod.get("offpeakSamples"), min_val=0)
    peak_rate = (
        _finite_float(tod.get("peakRate"), min_val=0.0, max_val=100.0)
        if (peak_samples is None or peak_samples >= 3)
        else None
    )
    if peak_rate is not None:
        peak_rate = round(peak_rate, 1)
    peak_median_ms = (
        _finite_int(tod.get("peakMedianMs"), min_val=0)
        if peak_rate is not None
        else None
    )
    offpeak_rate = (
        _finite_float(tod.get("offpeakRate"), min_val=0.0, max_val=100.0)
        if (offpeak_samples is None or offpeak_samples >= 3)
        else None
    )
    peak_drop_pct: float | None = None
    if peak_rate is not None and offpeak_rate is not None:
        drop = round(offpeak_rate - peak_rate, 1)
        peak_drop_pct = 0.0 if drop == 0.0 else drop

    price_hikes_90d = _finite_int(tod.get("priceHikes90d"), min_val=0)
    sp_24h = _finite_float(status_page_24h, min_val=0.0, max_val=100.0)
    if sp_24h is not None:
        sp_24h = round(sp_24h, 2)

    if (
        (uptime30d is not None and uptime30d < 90.0)
        or (peak_rate is not None and peak_rate < 85.0)
        or (sr24h is not None and sr24h < 80.0)
    ):
        stability_status = "fail"
    elif (
        uptime30d is not None
        and uptime30d >= 97.0
        and (peak_rate is None or peak_rate >= 95.0)
        and (sr24h is None or sr24h >= 94.0)
    ):
        stability_status = "pass"
    elif any(x is not None for x in (uptime30d, peak_rate, sr24h, sp_24h)):
        stability_status = "warn"
    else:
        stability_status = "untested"

    stability_obj: dict[str, Any] | None = None
    if stability_status != "untested" or (price_hikes_90d is not None and price_hikes_90d > 0):
        stability_obj = _compact(
            {
                "status": stability_status,
                "uptime30d": uptime30d,
                "peakRate": peak_rate,
                "peakMedianMs": peak_median_ms,
                "peakDropPct": peak_drop_pct,
                "sr24h": sr24h,
                "statusPage24h": sp_24h,
                "priceHikes90d": price_hikes_90d if (price_hikes_90d is not None and price_hikes_90d > 0) else None,
            }
        )

    # ------------------------------------------------------------------
    # Dimension 6: contacts (dossier-extra + data/station-contacts.json)
    # ------------------------------------------------------------------
    wechat = _extract_wechat_ids(dos.get("wechat"), cts.get("wechat"), limit=3)
    qq = _extract_qq_numbers(dos.get("qqGroups"), cts.get("qq_groups"), cts.get("qq_accounts"), limit=4)
    telegram = _extract_telegram_links(dos.get("telegram"), cts.get("telegram"), limit=3)
    discord = _extract_discord_url(dos.get("discord"), cts.get("discord"))
    support_url = _pick_public_url(
        dos.get("supportUrl"),
        cts.get("support_urls"),
        skip_boilerplate_support=True,
    )
    shop_url = _pick_public_url(dos.get("shopUrl"), cts.get("shop_urls"))
    docs_url = _pick_public_url(dos.get("docsUrl"), cts.get("docs_urls"))

    has_contact = bool(wechat or qq or telegram or discord or support_url or shop_url)
    contacts_obj: dict[str, Any] | None = None
    if has_contact or docs_url:
        contacts_obj = _compact(
            {
                "hasContact": has_contact,
                "wechat": wechat,
                "qq": qq,
                "telegram": telegram,
                "discord": discord,
                "supportUrl": support_url,
                "shopUrl": shop_url,
                "docsUrl": docs_url,
            }
        )

    img_px = _clean_short_str(cap.get("imageActualPx"), 32)
    img_model = _clean_short_str(cap.get("imageModel"), 64)
    img_lat_ms = _finite_int(cap.get("imageLatencyMs"), min_val=1, max_val=600_000)
    media_obj: dict[str, Any] | None = None
    if any(x is not None for x in (img_px, img_model, img_lat_ms)):
        media_obj = _compact(
            {
                "imageActualPx": img_px,
                "imageModel": img_model,
                "imageLatencyMs": img_lat_ms,
            }
        )

    # Require at least 1 real signal across the 6 dimensions or media fingerprint
    if not any((traffic_obj, anti_obj, billing_obj, stress_obj, stability_obj, contacts_obj, media_obj)):
        return None

    # ------------------------------------------------------------------
    # Honest 6-gate scoring & hard-veto verdict
    # ------------------------------------------------------------------
    passed_gates: list[str] = []
    failed_gates: list[str] = []
    veto_reasons: list[str] = []

    if tier in ("mega", "large", "medium"):
        passed_gates.append("traffic")

    if anti_status == "pass":
        passed_gates.append("antiDowngrade")
    elif anti_status == "fail":
        failed_gates.append("antiDowngrade")
        ad_r = anti_obj.get("reason") if anti_obj else None
        veto_reasons.append(_clean_short_str(f"防降智失败: {ad_r}" if ad_r else "防降智失败", 96) or "防降智失败")

    if bill_status == "pass":
        passed_gates.append("billing")
    elif bill_status == "fail":
        failed_gates.append("billing")
        if bill_consistent is False:
            r_txt = f"账单暗倍({bill_ratio:g}x)" if bill_ratio is not None else "账单暗倍/计费不符"
            veto_reasons.append(r_txt)
        if err_still_charged is True:
            veto_reasons.append("报错仍扣费")
        if pv_rate_fail:
            veto_reasons.append("实付充值汇率与标称不符")
        if pv_cache_bill_fail:
            veto_reasons.append("缓存命中未享计费折扣")
        if not any((bill_consistent is False, err_still_charged is True, pv_rate_fail, pv_cache_bill_fail)):
            veto_reasons.append("账单核验失败")

    if stress_status == "pass":
        passed_gates.append("stress")
    elif stress_status == "fail":
        failed_gates.append("stress")
        if rl_429_at is not None and rl_429_at <= 3:
            veto_reasons.append(f"低并发即限流429(并发{rl_429_at})")
        elif not has_stress_probe_run and cap_rl_429 is True:
            veto_reasons.append("并发探测触发429限流")
        elif max_tested is not None and max_tested > 0 and (max_passed is None or max_passed == 0):
            veto_reasons.append(f"压测0通过(测至并发{max_tested})")
        else:
            veto_reasons.append("并发压测未通过")

    if stability_status == "pass":
        passed_gates.append("stability")
    elif stability_status == "fail":
        failed_gates.append("stability")
        # Hard veto specifically when severe (< 80%)
        if uptime30d is not None and uptime30d < 80.0:
            veto_reasons.append(f"30天可用率过低({uptime30d:.1f}%)")
        if peak_rate is not None and peak_rate < 80.0:
            veto_reasons.append(f"晚高峰可用率过低({peak_rate:.1f}%)")
        if sr24h is not None and sr24h < 80.0:
            veto_reasons.append(f"24h成功率过低({sr24h:.1f}%)")

    if has_contact:
        passed_gates.append("contacts")

    score = len(passed_gates)
    # Require genuine T2/T3 active anti-downgrade or stress probe pass for enterprise_ready (never passive L3 booleans alone)
    has_active_probe_pass = any(
        (
            anti_status == "pass",
            has_stress_probe_run and stress_status == "pass",
            pv is not None and pv_status == "pass",
        )
    )
    has_any_probe_signal = has_active_probe_pass or any(s == "pass" for s in (bill_status, stress_status))

    if veto_reasons:
        verdict = "veto_rejected"
    elif score >= 4 and has_active_probe_pass and stability_status == "pass" and anti_status != "suspect":
        verdict = "enterprise_ready"
    elif has_any_probe_signal or score >= 3:
        verdict = "partial_verified"
    else:
        verdict = "unprobed"

    record: dict[str, Any] = {}
    if traffic_obj is not None:
        record["traffic"] = traffic_obj
    if anti_obj is not None:
        record["antiDowngrade"] = anti_obj
    if billing_obj is not None:
        record["billing"] = billing_obj
    if stress_obj is not None:
        record["stress"] = stress_obj
    if stability_obj is not None:
        record["stability"] = stability_obj
    if contacts_obj is not None:
        record["contacts"] = contacts_obj
    if media_obj is not None:
        record["media"] = media_obj
    if pv is not None:
        record["paidVerify"] = dict(pv)
    record["delivery"] = {
        "score": score,
        "maxScore": len(GATE_ORDER),
        "verdict": verdict,
        "passedGates": passed_gates,
        "failedGates": failed_gates,
        "vetoReasons": veto_reasons,
    }
    return record


# ---------------------------------------------------------------------------
# Sprint #19: 5-Tier Verification Funnel (T0..T4), Cluster Dedup & Marginal-Cost T3 ROI
# ---------------------------------------------------------------------------


def _fmt_cny(val: float) -> str:
    if abs(val - round(val)) < 1e-6:
        return str(int(round(val)))
    return f"{val:.2f}".rstrip("0").rstrip(".")


def _resolve_cluster_primaries(
    by_domain: dict[str, dict[str, Any]],
    stations: dict[str, dict[str, Any]],
    owner_cluster_map: dict[str, dict[str, Any]],
    cluster_members: dict[str, set[str]],
    intel: dict[str, dict[str, Any]],
    dossier: dict[str, dict[str, Any]],
) -> dict[str, tuple[str | None, int, bool]]:
    """Map every domain in by_domain -> (clusterId, clusterSize, isClusterPrimary)."""
    dom_cluster: dict[str, tuple[str, int]] = {}
    cid_to_active: dict[str, list[str]] = {}
    cid_max_size: dict[str, int] = {}

    for dom in by_domain:
        cinfo = owner_cluster_map.get(dom)
        cid: str | None = None
        csize = 1
        if cinfo:
            cid = cinfo["clusterId"]
            csize = max(1, int(cinfo["clusterSize"]))
        else:
            # Fallback to intel/dossier ownerCluster if domain not in owner-clusters-v2.json
            itl_cl = (intel.get(dom) or {}).get("ownerCluster") if isinstance(intel.get(dom), dict) else None
            dos_cl = (dossier.get(dom) or {}).get("ownerCluster") if isinstance(dossier.get(dom), dict) else None
            cl = itl_cl if isinstance(itl_cl, dict) else (dos_cl if isinstance(dos_cl, dict) else None)
            if cl:
                cid = _clean_short_str(cl.get("clusterId") or cl.get("id"), 40)
                csize = _finite_int(cl.get("size"), min_val=2) or 1
                if not cid or csize < 2:
                    cid = None
                    csize = 1
        if cid is not None and csize >= 2:
            dom_cluster[dom] = (cid, csize)
            cid_to_active.setdefault(cid, []).append(dom)
            known_members = len(cluster_members.get(cid, set()))
            cid_max_size[cid] = max(cid_max_size.get(cid, 2), csize, known_members, len(cid_to_active[cid]))

    def _primary_rank_key(dom: str) -> tuple[Any, ...]:
        rec = by_domain[dom]
        tr = rec.get("traffic") or {}
        st = stations.get(dom) or {}
        tier_w = _TRAFFIC_TIER_WEIGHT.get(str(tr.get("tier") or "unknown"), 0)
        rank = tr.get("rank")
        reqs = int(tr.get("reqs24h") or 0)
        wt = int(tr.get("weekTokens") or 0)
        sane_wt = wt if 0 < wt <= SANE_WEEK_TOKENS_MAX else 0
        score = float(st.get("score") or 0.0)
        return (
            -tier_w,
            int(rank) if (isinstance(rank, int) and rank > 0) else 999_999_999,
            -reqs,
            -sane_wt,
            -score,
            dom,
        )

    primary_by_cid: dict[str, str] = {}
    for cid, active_doms in cid_to_active.items():
        primary_by_cid[cid] = min(active_doms, key=_primary_rank_key)

    resolved: dict[str, tuple[str | None, int, bool]] = {}
    for dom in by_domain:
        dc = dom_cluster.get(dom)
        if dc is None:
            resolved[dom] = (None, 1, True)
        else:
            cid, _ = dc
            sz = cid_max_size[cid]
            resolved[dom] = (cid, sz, dom == primary_by_cid[cid])
    return resolved


def compute_t3_roi_score(
    *,
    traffic_tier: str,
    rank: int | None,
    week_tokens: int | None,
    uptime30d: float | None,
    peak_rate: float | None,
    cluster_size: int,
    estimated_cost_cny: float,
    cost_source: str,
    pay_methods: list[str],
    current_tier: str,
    anti_status: str,
) -> float:
    """Compute 0-100 marginal-cost ROI score for T3 paid deep-verification prioritization."""
    score = 0.0
    sane_wt = week_tokens if (week_tokens is not None and 0 < week_tokens <= SANE_WEEK_TOKENS_MAX) else None

    # 1. Traffic scale (0-34 pts)
    if traffic_tier == "mega":
        score += 30.0
        if (rank is not None and rank <= 50_000) or (sane_wt is not None and sane_wt >= 10_000_000_000):
            score += 4.0
        elif rank is not None and rank <= 100_000:
            score += 2.0
    elif traffic_tier == "large":
        score += 22.0
        if (rank is not None and rank <= 250_000) or (sane_wt is not None and sane_wt >= 1_000_000_000):
            score += 3.0
    elif traffic_tier == "medium":
        score += 12.0
        if rank is not None and rank <= 1_000_000:
            score += 2.0
    else:
        score += 6.0

    # 2. Verified stability (0-22 pts)
    if uptime30d is not None:
        if uptime30d >= 99.0:
            score += 12.0
        elif uptime30d >= 98.0:
            score += 10.0
        elif uptime30d >= 97.0:
            score += 7.0
        elif uptime30d >= 95.0:
            score += 4.0
    if peak_rate is not None:
        if peak_rate >= 99.0:
            score += 10.0
        elif peak_rate >= 98.0:
            score += 8.0
        elif peak_rate >= 95.0:
            score += 5.0

    # 3. Cluster multiplier (0-16 pts): log2(clusterSize + 1)
    score += min(16.0, math.log2(max(1, int(cluster_size)) + 1) * 4.5)

    # 4. Marginal topup cost efficiency (0-20 pts)
    if estimated_cost_cny <= 1.0:
        score += 19.0
    elif estimated_cost_cny <= 5.0:
        score += 16.0
    elif estimated_cost_cny <= 10.0:
        score += 12.0
    elif estimated_cost_cny <= 20.0:
        score += 8.0
    elif estimated_cost_cny <= 50.0:
        score += 4.0
    elif estimated_cost_cny <= 100.0:
        score += 1.0
    if cost_source == "verified_min_topup":
        score += 1.0

    # 5. Online payment methods + T2 pre-validation (0-8 pts)
    pm_set = set(pay_methods)
    has_alipay = "alipay" in pm_set
    has_wechat = "wechat_pay" in pm_set
    if has_alipay and has_wechat:
        score += 6.0
    elif has_alipay or has_wechat:
        score += 5.0
    elif pm_set & {"online", "epay", "stripe", "card_shop"}:
        score += 2.0
    if current_tier == "T2" and anti_status == "pass":
        score += 2.0

    return round(max(0.0, min(100.0, score)), 1)


def build_verification_info(
    *,
    rec: dict[str, Any],
    station: dict[str, Any],
    stress_rec: dict[str, Any] | None,
    t1_info: dict[str, Any] | None,
    in_l1_domains: bool,
    evidence_meta: dict[str, Any] | None,
    cluster_id: str | None,
    cluster_size: int,
    is_cluster_primary: bool,
    compact_mode: bool = False,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build per-station `verification` object + metadata for funnel/T3 ROI planning.

    When `compact_mode=True` (low-signal unprobed T0/T1 stations), emits the slim
    verification structure (`tier`, `tierLevel`, `tierLabel`, `clusterSize`,
    `isClusterPrimary`, `nextCostCny`, `nextCostSource`) so the 10k-station
    snapshot remains strictly under 7 MiB while S19-B synthesizes fallback copy.
    """
    tr = rec.get("traffic") or {}
    ad = rec.get("antiDowngrade") or {}
    bl = rec.get("billing") or {}
    st = rec.get("stress") or {}
    sb = rec.get("stability") or {}
    ct = rec.get("contacts") or {}
    dl = rec.get("delivery") or {}
    pv = rec.get("paidVerify") if isinstance(rec.get("paidVerify"), dict) else None

    verdict = str(dl.get("verdict") or "unprobed")
    veto_reasons: list[str] = list(dl.get("vetoReasons") or [])
    traffic_tier = str(tr.get("tier") or "unknown")
    traffic_label = str(tr.get("label") or TIER_LABELS.get(traffic_tier, "体量待核"))
    anti_status = str(ad.get("status") or "untested")
    bill_status = str(bl.get("status") or "untested")
    stress_status = str(st.get("status") or "untested")
    max_passed = _finite_int(st.get("maxConcurrencyPassed"), min_val=0)
    sr_stress = (stress_rec or {}).get("stress") if isinstance(stress_rec, dict) else None
    sr_max_passed = _finite_int((sr_stress or {}).get("maxConcurrencyPassed"), min_val=0)
    uptime30d = _finite_float(sb.get("uptime30d"), min_val=0.0, max_val=100.0)
    peak_rate = _finite_float(sb.get("peakRate"), min_val=0.0, max_val=100.0)
    has_free = bool(station.get("hasFree"))

    # Tier classification (T4 > T3 > T2 > T1 > T0)
    t3_done = bool(pv is not None and pv.get("status") in ("pass", "warn", "fail"))
    t4_done = bool(t3_done and pv is not None and pv.get("enterpriseContractOk") is True)
    t2_done = (
        anti_status in ("pass", "suspect", "fail")
        or (sr_max_passed is not None and sr_max_passed > 0)
    )
    t1_done = bool((t1_info and t1_info.get("verified")) or in_l1_domains)

    if t4_done:
        tier = "T4"
    elif t3_done:
        tier = "T3"
    elif t2_done:
        tier = "T2"
    elif t1_done:
        tier = "T1"
    else:
        tier = "T0"
    tier_level, tier_label = VERIFICATION_TIERS[tier]

    # Resolve verified minTopupCny & payMethods (evidence-stations primary, postlogin fallback)
    ev = evidence_meta or {}
    min_topup = ev.get("minTopupCny")
    if min_topup is None and t1_info:
        min_topup = t1_info.get("minTopupCny")
    pay_methods: list[str] = list(ev.get("payMethods") or [])
    if not pay_methods and t1_info:
        pay_methods = list(t1_info.get("payMethods") or [])

    # Estimated T3 topup cost
    if min_topup is not None and min_topup > 0:
        t3_est_cost = round(float(min_topup), 2)
        t3_cost_source = "verified_min_topup"
    else:
        t3_est_cost = T3_DEFAULT_COST_CNY
        t3_cost_source = "estimated_default"

    # Next action & marginal cost
    if verdict == "veto_rejected":
        next_cost_cny: float | None = 0.0
        next_cost_source = "zero_veto"
        next_action = "无需花钱（已否决）"
    elif tier == "T4" or (tier == "T3" and pv is not None and pv.get("status") == "pass"):
        next_cost_cny = 0.0
        next_cost_source = "done"
        next_action = "可进入企业试接"
    elif not is_cluster_primary:
        next_cost_cny = 0.0
        next_cost_source = "zero_mirror"
        next_action = "同源镜像，随主站复用结论"
    elif tier in ("T0", "T1") and has_free:
        next_cost_cny = 0.0
        next_cost_source = "zero_free_credit"
        next_action = "可零成本 T2 实压"
    else:
        if min_topup is not None and 0 < min_topup <= T3_MAX_ELIGIBLE_COST_CNY:
            next_cost_cny = round(float(min_topup), 2)
            next_cost_source = "verified_min_topup"
        else:
            next_cost_cny = T3_DEFAULT_COST_CNY
            next_cost_source = "estimated_default"
        next_action = f"升级 T3 付费深测（预计 ¥{_fmt_cny(next_cost_cny)}）"

    meta = {
        "tier": tier,
        "tierLevel": tier_level,
        "tierLabel": tier_label,
        "t1Done": t1_done,
        "t2Done": t2_done,
        "t3Done": t3_done,
        "minTopupCny": min_topup,
        "t3EstCostCny": t3_est_cost,
        "t3CostSource": t3_cost_source,
        "payMethods": pay_methods,
    }

    if compact_mode:
        slim: dict[str, Any] = {
            "tier": tier,
            "tierLevel": tier_level,
            "tierLabel": tier_label,
            "clusterSize": cluster_size,
            "isClusterPrimary": is_cluster_primary,
            "nextCostCny": next_cost_cny,
            "nextCostSource": next_cost_source,
        }
        if cluster_id is not None:
            slim["clusterId"] = cluster_id
        return slim, meta

    # ---------------- Plain-Chinese layer summaries (ZERO jargon) ----------------
    t0_parts: list[str] = []
    if traffic_tier in ("mega", "large", "medium"):
        t0_parts.append(traffic_label)
    if uptime30d is not None:
        t0_parts.append(f"30天{uptime30d:g}%")
    if peak_rate is not None:
        t0_parts.append(f"晚高峰{peak_rate:g}%")
    if not t0_parts and ct.get("hasContact"):
        t0_parts.append("联系渠道已收")
    t0_summary = "·".join(t0_parts) if t0_parts else "公开基础指标已收"

    if t1_done:
        t1_parts = ["已核分组目录"]
        if min_topup is not None and min_topup > 0:
            t1_parts.append(f"起充¥{_fmt_cny(min_topup)}")
        t1_layer: dict[str, Any] = {"done": True, "summary": "·".join(t1_parts)}
    else:
        t1_layer = {"done": False}

    if t2_done:
        t2_parts: list[str] = []
        if anti_status == "pass":
            t2_parts.append("防降智通过")
        elif anti_status == "fail":
            t2_parts.append("防降智未通过")
        elif anti_status == "suspect":
            t2_parts.append("防降智存疑")
        if max_passed is not None and max_passed > 0:
            t2_parts.append(f"{max_passed}并发通过")
        elif stress_status == "fail":
            t2_parts.append("并发触发限流")
        t2_layer: dict[str, Any] = {"done": True, "summary": "·".join(t2_parts) or "已完成零成本实压"}
    else:
        t2_layer = {"done": False}

    if t3_done and pv is not None:
        t3_parts: list[str] = []
        if pv.get("effectiveRateCnyPerUsd") is not None:
            t3_parts.append(f"实付¥{pv['effectiveRateCnyPerUsd']:g}/$")
        if pv.get("context32kOk") is True:
            t3_parts.append("32K通过")
        elif pv.get("context32kOk") is False:
            t3_parts.append("32K截断失败")
        if pv.get("maxConcurrencyPassed"):
            t3_parts.append(f"{pv['maxConcurrencyPassed']}并发通过")
        if not t3_parts:
            t3_parts.append("付费深测通过" if pv.get("status") == "pass" else "已完成付费深测")
        t3_layer: dict[str, Any] = {"done": True, "summary": "·".join(t3_parts)}
    else:
        t3_layer = {"done": False}

    layers = {"t0": {"done": True, "summary": t0_summary}, "t1": t1_layer, "t2": t2_layer, "t3": t3_layer}

    # ---------------- Honest plain-Chinese headline ----------------
    if verdict == "veto_rejected":
        lead_reason = veto_reasons[0] if veto_reasons else "命中交付否决项"
        headline = f"建议避开 · {lead_reason}"
    elif tier in ("T3", "T4") and pv is not None and pv.get("status") == "pass":
        headline = "已完成付费深测 · 真实到账汇率/32K长上下文/高并发均已核验，可进企业试接"
    elif tier in ("T3", "T4") and pv is not None and pv.get("status") == "warn":
        headline = "已完成付费深测 · 部分付费指标待复核，建议补验后再进企业试接"
    elif tier == "T2" and anti_status == "pass" and verdict == "enterprise_ready":
        if max_passed is not None and max_passed > 0:
            headline = f"已过零成本防降智与{max_passed}并发实压，建议小额试充复验付费满血组与32K长上下文"
        else:
            headline = "已过零成本防降智与交付基线，建议小额试充复验付费满血组与32K长上下文"
    elif tier == "T2" and anti_status == "pass" and verdict == "partial_verified":
        headline = "已过零成本防降智实测，部分基础指标待补核后可进小额试充"
    elif tier == "T2" and anti_status == "suspect":
        headline = "零成本防降智实测存疑，建议复核或小额试充验证满血组"
    elif tier == "T2" and max_passed is not None and max_passed > 0:
        headline = f"已过零成本{max_passed}并发实压，防降智与付费满血组待核验"
    elif tier in ("T1", "T0") and traffic_tier in ("mega", "large"):
        u30_txt = f"30天{uptime30d:g}%" if uptime30d is not None else "体量靠前"
        peak_txt = f"·晚高峰{peak_rate:g}%" if peak_rate is not None else ""
        cluster_hint = f"（同主{cluster_size}站共享）" if cluster_size >= 2 else ""
        if not is_cluster_primary:
            headline = f"{traffic_label}站（{u30_txt}{peak_txt}），属同源镜像站{cluster_hint}，随主站复用实测结论"
        elif has_free:
            cost_disp = _fmt_cny(t3_est_cost)
            headline = (
                f"{traffic_label}站（{u30_txt}{peak_txt}），有注册额度可先零成本实调真伪，"
                f"通过后再充 ¥{cost_disp} 复验付费满血组{cluster_hint}"
            )
        else:
            cost_disp = _fmt_cny(next_cost_cny if (next_cost_cny and next_cost_cny > 0) else t3_est_cost)
            headline = (
                f"{traffic_label}站（{u30_txt}{peak_txt}），因无免费额度尚未实调真伪，"
                f"建议充 ¥{cost_disp} 测主站解锁实测结论{cluster_hint}"
            )
    else:
        headline = f"仅完成{tier_label}，尚未实调防降智与并发"

    # ---------------- Blindspots (ONLY genuinely unverified items; [] if T3/T4 fully passed) ----------------
    blindspots: list[str] = []
    if tier in ("T3", "T4") and pv is not None and pv.get("status") == "pass":
        if pv.get("context32kOk") is not True:
            blindspots.append("未核32K上下文")
        if pv.get("cacheHitVerified") is not True:
            blindspots.append("未验缓存命中")
        if pv.get("cacheHitVerified") is True and pv.get("cacheBillingDiscountOk") is None:
            blindspots.append("未核缓存折扣")
        if pv.get("rateMatchesClaimed") is None and pv.get("effectiveRateCnyPerUsd") is None:
            blindspots.append("未核充值汇率")
    else:
        if anti_status not in ("pass", "fail", "suspect"):
            blindspots.append("未实调防降智")
        if stress_status not in ("pass", "fail") and not (max_passed is not None and max_passed > 0):
            blindspots.append("未实测并发限流")
        if bill_status not in ("pass", "fail") and len(blindspots) < 2:
            blindspots.append("未核真实计费")
        if not t3_done and len(blindspots) < 3:
            blindspots.append("未核实付汇率与32K")
        if t2_done and not t3_done and len(blindspots) < 3:
            blindspots.append("未验付费满血组与缓存")
    blindspots = blindspots[:3]

    full_ver: dict[str, Any] = {
        "tier": tier,
        "tierLevel": tier_level,
        "tierLabel": tier_label,
        "clusterSize": cluster_size,
        "isClusterPrimary": is_cluster_primary,
        "layers": layers,
        "headline": headline,
        "blindspots": blindspots,
        "nextAction": next_action,
        "nextCostCny": next_cost_cny,
        "nextCostSource": next_cost_source,
    }
    if cluster_id is not None:
        full_ver["clusterId"] = cluster_id
    return full_ver, meta


def build_t3_upgrade_plan(
    *,
    by_domain: dict[str, dict[str, Any]],
    cluster_info: dict[str, tuple[str | None, int, bool]],
    ver_meta: dict[str, dict[str, Any]],
    mirror_domains_saved: int,
) -> tuple[dict[str, Any], set[str]]:
    """Build deduplicated marginal-cost T3 ROI queue (top 40) & 3 greedy budget packs."""
    eligible: list[dict[str, Any]] = []
    for dom, rec in by_domain.items():
        dl = rec.get("delivery") or {}
        if dl.get("verdict") == "veto_rejected":
            continue
        meta = ver_meta[dom]
        cur_tier = meta["tier"]
        if cur_tier in ("T3", "T4"):
            continue
        _cid, csize, is_primary = cluster_info[dom]
        if not is_primary:
            continue

        tr = rec.get("traffic") or {}
        ad = rec.get("antiDowngrade") or {}
        sb = rec.get("stability") or {}
        traffic_tier = str(tr.get("tier") or "unknown")
        traffic_label = str(tr.get("label") or TIER_LABELS.get(traffic_tier, "体量待核"))
        anti_status = str(ad.get("status") or "untested")
        if traffic_tier not in ("mega", "large", "medium") and not (
            anti_status == "pass" and cur_tier == "T2"
        ):
            continue

        est_cost = float(meta["t3EstCostCny"])
        if est_cost > T3_MAX_ELIGIBLE_COST_CNY:
            continue

        cost_source = str(meta["t3CostSource"])
        min_topup = meta["minTopupCny"]
        pay_methods: list[str] = list(meta["payMethods"] or [])
        rank = tr.get("rank")
        week_tokens = tr.get("weekTokens")
        uptime30d = sb.get("uptime30d")
        peak_rate = sb.get("peakRate")

        roi = compute_t3_roi_score(
            traffic_tier=traffic_tier,
            rank=rank,
            week_tokens=week_tokens,
            uptime30d=uptime30d,
            peak_rate=peak_rate,
            cluster_size=csize,
            estimated_cost_cny=est_cost,
            cost_source=cost_source,
            pay_methods=pay_methods,
            current_tier=cur_tier,
            anti_status=anti_status,
        )

        unlocks: list[str] = []
        if csize >= 2:
            unlocks.append(f"同主{csize}站共享结论")
        if cur_tier in ("T0", "T1"):
            unlocks.append("补核防降智与并发")
        unlocks.append("核验真实汇率与32K长上下文")
        if cur_tier == "T2":
            unlocks.append("复验付费满血组与缓存折扣")

        eligible.append(
            {
                "domain": dom,
                "currentTier": cur_tier,
                "trafficTier": traffic_tier,
                "trafficLabel": traffic_label,
                "weekTokens": week_tokens,
                "rank": rank,
                "uptime30d": uptime30d,
                "peakRate": peak_rate,
                "minTopupCny": min_topup,
                "estimatedCostCny": round(est_cost, 2),
                "costSource": cost_source,
                "clusterSize": csize,
                "roiScore": roi,
                "payMethods": pay_methods,
                "unlocks": unlocks[:3],
            }
        )

    eligible.sort(
        key=lambda c: (
            -float(c["roiScore"]),
            float(c["estimatedCostCny"]),
            -int(c["clusterSize"]),
            int(c["rank"]) if isinstance(c["rank"], int) else 999_999_999,
            c["domain"],
        )
    )

    top_queue = eligible[:T3_TOP_QUEUE_LIMIT]
    highlighted_domains: set[str] = {c["domain"] for c in top_queue}

    budget_packs: list[dict[str, Any]] = []
    for pack_id, pack_label, budget_cny in _T3_BUDGET_PACK_SPECS:
        spent = 0.0
        covered = 0
        chosen_doms: list[str] = []
        for cand in eligible:
            cost = float(cand["estimatedCostCny"])
            if spent + cost <= float(budget_cny) + 1e-9:
                spent += cost
                covered += int(cand["clusterSize"])
                chosen_doms.append(cand["domain"])
                highlighted_domains.add(cand["domain"])
        budget_packs.append(
            {
                "id": pack_id,
                "label": pack_label,
                "budgetCny": budget_cny,
                "stationCount": len(chosen_doms),
                "clusterDomainsCovered": covered,
                "estimatedSpendCny": round(spent, 2),
                "domains": chosen_doms,
            }
        )

    plan = {
        "totalCandidates": len(eligible),
        "dedupedClusters": sum(1 for c in eligible if int(c["clusterSize"]) >= 2),
        "mirrorsSaved": mirror_domains_saved,
        "budgetPacks": budget_packs,
        "topQueue": top_queue,
    }
    return plan, highlighted_domains


# ---------------------------------------------------------------------------
# Full corpus aggregation + checked_json validation + atomic write
# ---------------------------------------------------------------------------


def build_enterprise_delivery_document(
    *,
    stations_path: Path | None = DEFAULT_STATIONS,
    public_telemetry_path: Path | None = DEFAULT_PUBLIC_TELEMETRY,
    dossier_extra_path: Path | None = DEFAULT_DOSSIER_EXTRA,
    contacts_path: Path | None = DEFAULT_CONTACTS,
    intel_dimensions_path: Path | None = DEFAULT_INTEL_DIMENSIONS,
    postlogin_l1_path: Path | None = DEFAULT_POSTLOGIN_L1,
    postlogin_l1_l2_path: Path | None = DEFAULT_POSTLOGIN_L1_L2,
    owner_clusters_path: Path | None = DEFAULT_OWNER_CLUSTERS,
    status_pages_path: Path | None = DEFAULT_STATUS_PAGES,
    evidence_stations_path: Path | None = DEFAULT_EVIDENCE_STATIONS,
    stress_results_path: Path | None = DEFAULT_STRESS_RESULTS,
    t3_paid_verify_path: Path | None = DEFAULT_T3_PAID_VERIFY,
    audit_dir_20261215: Path | None = DEFAULT_AUDIT_20261215,
    audit_dir_20261214: Path | None = DEFAULT_AUDIT_20261214,
    generated_at: str | None = None,
) -> dict[str, Any]:
    stations = load_stations_corpus(stations_path)
    telemetry = load_public_telemetry(public_telemetry_path)
    dossier = load_domain_map(dossier_extra_path, "byDomain", "stations")
    contacts = load_domain_map(contacts_path, "stations", "byDomain")
    intel = load_domain_map(intel_dimensions_path, "byDomain", "stations")
    l1 = load_postlogin_l1(postlogin_l1_path)
    l1_domains = load_postlogin_l1_domains(postlogin_l1_path)
    postlogin_l1_l2 = load_postlogin_l1_l2_facts(postlogin_l1_l2_path)
    owner_cluster_map, cluster_members = load_owner_clusters(owner_clusters_path)
    evidence_meta = load_evidence_station_meta(evidence_stations_path)
    status_pages = load_status_page_24h(status_pages_path, evidence_stations_path)
    stress_results = load_enterprise_stress_results(stress_results_path)
    paid_verifies, paid_details = load_t3_paid_verify_results(t3_paid_verify_path)
    audits, audit_billing = load_firsthand_audits(audit_dir_20261215, audit_dir_20261214)

    by_domain: dict[str, dict[str, Any]] = {}
    enterprise_ready = 0
    partial_verified = 0
    veto_rejected = 0
    anti_pass = 0
    anti_fail = 0
    stress_tested = 0
    with_contacts = 0
    with_evening_peak = 0

    for dom in sorted(stations.keys()):
        rec = build_station_record(
            station=stations[dom],
            telemetry=telemetry.get(dom),
            dossier=dossier.get(dom),
            contacts_raw=contacts.get(dom),
            intel=intel.get(dom),
            l1=l1.get(dom),
            status_page_24h=status_pages.get(dom),
            stress_rec=stress_results.get(dom),
            audit_rec=audits.get(dom),
            audit_billing=audit_billing.get(dom),
            paid_verify=paid_verifies.get(dom),
            paid_detail=paid_details.get(dom),
        )
        if rec is None:
            continue
        by_domain[dom] = rec

        verdict = rec["delivery"]["verdict"]
        if verdict == "enterprise_ready":
            enterprise_ready += 1
        elif verdict == "partial_verified":
            partial_verified += 1
        elif verdict == "veto_rejected":
            veto_rejected += 1

        ad = rec.get("antiDowngrade")
        if isinstance(ad, dict):
            if ad.get("status") == "pass":
                anti_pass += 1
            elif ad.get("status") == "fail":
                anti_fail += 1

        st = rec.get("stress")
        itl_cap = (intel.get(dom) or {}).get("capability") if isinstance(intel.get(dom), dict) else None
        dos_cap = (dossier.get(dom) or {}).get("capability") if isinstance(dossier.get(dom), dict) else None
        cap_for_stat = itl_cap if isinstance(itl_cap, dict) else (dos_cap if isinstance(dos_cap, dict) else {})
        if isinstance(st, dict) and (
            st.get("status") in ("pass", "fail")
            or (st.get("maxConcurrencyTested") is not None and st["maxConcurrencyTested"] > 0)
            or cap_for_stat.get("concurrencyOk") is not None
            or cap_for_stat.get("rateLimited429") is not None
        ):
            stress_tested += 1

        ct = rec.get("contacts")
        if isinstance(ct, dict) and ct.get("hasContact") is True:
            with_contacts += 1

        sb = rec.get("stability")
        if isinstance(sb, dict) and sb.get("peakRate") is not None:
            with_evening_peak += 1

    # Pass 2: Deterministic owner-cluster primary resolution + T0..T4 verification + T3 ROI plan
    cluster_info = _resolve_cluster_primaries(
        by_domain=by_domain,
        stations=stations,
        owner_cluster_map=owner_cluster_map,
        cluster_members=cluster_members,
        intel=intel,
        dossier=dossier,
    )

    tier_counts: dict[str, int] = {"T0": 0, "T1": 0, "T2": 0, "T3": 0, "T4": 0}
    dedup_cluster_ids: set[str] = set()
    mirror_domains_saved = 0
    ver_meta: dict[str, dict[str, Any]] = {}

    for dom, rec in by_domain.items():
        cid, csize, is_primary = cluster_info[dom]
        # Synchronize traffic.clusterSize with canonical cluster_info so traffic and verification never disagree
        tr_obj = rec.get("traffic")
        if isinstance(tr_obj, dict):
            if csize >= 2:
                tr_obj["clusterSize"] = csize
            else:
                tr_obj.pop("clusterSize", None)
        if cid is not None and csize >= 2:
            dedup_cluster_ids.add(cid)
        if not is_primary:
            mirror_domains_saved += 1
        _slim, meta = build_verification_info(
            rec=rec,
            station=stations[dom],
            stress_rec=stress_results.get(dom),
            t1_info=postlogin_l1_l2.get(dom),
            in_l1_domains=(dom in l1_domains),
            evidence_meta=evidence_meta.get(dom),
            cluster_id=cid,
            cluster_size=csize,
            is_cluster_primary=is_primary,
            compact_mode=True,
        )
        ver_meta[dom] = meta
        tier_counts[meta["tier"]] += 1

    t3_upgrade_plan, highlighted_t3_domains = build_t3_upgrade_plan(
        by_domain=by_domain,
        cluster_info=cluster_info,
        ver_meta=ver_meta,
        mirror_domains_saved=mirror_domains_saved,
    )

    # Emit full verification on notable stations; compact verification on low-signal unprobed T0/T1
    for dom, rec in by_domain.items():
        cid, csize, is_primary = cluster_info[dom]
        meta = ver_meta[dom]
        verdict = rec["delivery"]["verdict"]
        traffic_tier = (rec.get("traffic") or {}).get("tier") or "unknown"
        has_active_probe = any(
            (rec.get(k) or {}).get("status") in ("pass", "fail", "suspect")
            for k in ("antiDowngrade", "billing", "stress")
        )
        is_notable = (
            meta["tier"] in ("T2", "T3", "T4")
            or verdict == "enterprise_ready"
            or (verdict == "partial_verified" and (has_active_probe or traffic_tier in ("mega", "large")))
            or traffic_tier in ("mega", "large")
            or (dom in highlighted_t3_domains)
        )
        ver_obj, _ = build_verification_info(
            rec=rec,
            station=stations[dom],
            stress_rec=stress_results.get(dom),
            t1_info=postlogin_l1_l2.get(dom),
            in_l1_domains=(dom in l1_domains),
            evidence_meta=evidence_meta.get(dom),
            cluster_id=cid,
            cluster_size=csize,
            is_cluster_primary=is_primary,
            compact_mode=(not is_notable),
        )
        rec["verification"] = ver_obj

    tier_funnel = {
        "T0": tier_counts["T0"],
        "T1": tier_counts["T1"],
        "T2": tier_counts["T2"],
        "T3": tier_counts["T3"],
        "T4": tier_counts["T4"],
        "vetoSkipped": veto_rejected,
        "dedupClusters": len(dedup_cluster_ids),
        "mirrorDomainsSaved": mirror_domains_saved,
    }

    stamp = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "schema": SCHEMA_VERSION,
        "generatedAt": stamp,
        "stats": {
            "totalStations": len(by_domain),
            "enterpriseReady": enterprise_ready,
            "partialVerified": partial_verified,
            "vetoRejected": veto_rejected,
            "antiDowngradePass": anti_pass,
            "antiDowngradeFail": anti_fail,
            "stressTested": stress_tested,
            "withContacts": with_contacts,
            "withEveningPeak": with_evening_peak,
        },
        "tierFunnel": tier_funnel,
        "t3UpgradePlan": t3_upgrade_plan,
        "byDomain": by_domain,
    }


def serialize_checked_document(doc: dict[str, Any], *, max_bytes: int = DEFAULT_MAX_BYTES) -> str:
    """Validate document through CPT.checked_json (0 secret leaks) and enforce byte ceiling."""
    raw = CPT.checked_json(doc)
    byte_len = len(raw.encode("utf-8"))
    if byte_len > max_bytes:
        raise ValueError(
            f"enterprise-delivery.json exceeds ceiling: {byte_len:,} bytes > {max_bytes:,} bytes"
        )
    return raw


def atomic_write_text(path: Path, text: str) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = text.encode("utf-8")
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(raw)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return len(raw)


def _rank_top_examples(doc: dict[str, Any], verdict: str, limit: int = 5) -> list[tuple[str, dict[str, Any]]]:
    by_dom = doc.get("byDomain") or {}
    cands = [
        (dom, rec)
        for dom, rec in by_dom.items()
        if isinstance(rec, dict) and (rec.get("delivery") or {}).get("verdict") == verdict
    ]
    if verdict == "enterprise_ready":
        cands.sort(
            key=lambda kv: (
                -(kv[1]["delivery"]["score"]),
                0 if (kv[1].get("antiDowngrade") or {}).get("status") == "pass" else 1,
                0 if (kv[1].get("billing") or {}).get("status") == "pass" else 1,
                0 if (kv[1].get("stress") or {}).get("status") == "pass" else 1,
                (kv[1].get("traffic") or {}).get("rank") or 99_999_999,
                kv[0],
            )
        )
    else:
        cands.sort(
            key=lambda kv: (
                0 if (kv[1].get("antiDowngrade") or {}).get("status") == "fail" else 1,
                0 if (kv[1].get("billing") or {}).get("status") == "fail" else 1,
                0 if (kv[1].get("stress") or {}).get("status") == "fail" else 1,
                -len(kv[1]["delivery"].get("vetoReasons") or []),
                kv[0],
            )
        )
    return cands[:limit]


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Aggregate 6-dimension enterprise delivery facts with CPT.checked_json guard."
    )
    p.add_argument("--stations", type=Path, default=DEFAULT_STATIONS)
    p.add_argument("--public-telemetry", type=Path, default=DEFAULT_PUBLIC_TELEMETRY)
    p.add_argument("--dossier-extra", type=Path, default=DEFAULT_DOSSIER_EXTRA)
    p.add_argument("--contacts", type=Path, default=DEFAULT_CONTACTS)
    p.add_argument("--intel-dimensions", type=Path, default=DEFAULT_INTEL_DIMENSIONS)
    p.add_argument("--postlogin-l1", type=Path, default=DEFAULT_POSTLOGIN_L1)
    p.add_argument("--postlogin-l1-l2", type=Path, default=DEFAULT_POSTLOGIN_L1_L2)
    p.add_argument("--owner-clusters", type=Path, default=DEFAULT_OWNER_CLUSTERS)
    p.add_argument("--status-pages", type=Path, default=DEFAULT_STATUS_PAGES)
    p.add_argument("--evidence-stations", type=Path, default=DEFAULT_EVIDENCE_STATIONS)
    p.add_argument("--stress-results", type=Path, default=DEFAULT_STRESS_RESULTS)
    p.add_argument("--t3-paid-verify", type=Path, default=DEFAULT_T3_PAID_VERIFY)
    p.add_argument("--audit-dir-20261215", type=Path, default=DEFAULT_AUDIT_20261215)
    p.add_argument("--audit-dir-20261214", type=Path, default=DEFAULT_AUDIT_20261214)
    p.add_argument("--out-ops", type=Path, default=DEFAULT_OUT_OPS)
    p.add_argument("--out-snap", type=Path, default=DEFAULT_OUT_SNAP)
    p.add_argument("--max-bytes", type=int, default=DEFAULT_MAX_BYTES)
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    t0 = time.perf_counter()
    args = parse_args(argv)
    doc = build_enterprise_delivery_document(
        stations_path=args.stations,
        public_telemetry_path=args.public_telemetry,
        dossier_extra_path=args.dossier_extra,
        contacts_path=args.contacts,
        intel_dimensions_path=args.intel_dimensions,
        postlogin_l1_path=args.postlogin_l1,
        postlogin_l1_l2_path=args.postlogin_l1_l2,
        owner_clusters_path=args.owner_clusters,
        status_pages_path=args.status_pages,
        evidence_stations_path=args.evidence_stations,
        stress_results_path=args.stress_results,
        t3_paid_verify_path=args.t3_paid_verify,
        audit_dir_20261215=args.audit_dir_20261215,
        audit_dir_20261214=args.audit_dir_20261214,
    )
    raw = serialize_checked_document(doc, max_bytes=args.max_bytes)
    ops_bytes = atomic_write_text(args.out_ops, raw)
    snap_bytes = atomic_write_text(args.out_snap, raw)
    # Keep the admin overview independent of the multi-MB domain index.
    summary = {k: doc[k] for k in ("generatedAt", "stats", "tierFunnel")}
    # Only a published, per-domain observation can acknowledge a demand ticket.
    import datetime as dt
    policies = ROOT / "data/iframe-policies.json"
    observed = {}
    now = time.time()
    if policies.exists():
        for domain, record in json.loads(policies.read_bytes()).get("stations", {}).items():
            if not isinstance(record, dict):
                continue
            try:
                timestamp = dt.datetime.fromisoformat(record["probed_at"].replace("Z", "+00:00")).timestamp()
                status = int(record.get("status") or 0)
            except (TypeError, ValueError, KeyError, AttributeError, OverflowError, OSError):
                continue
            policy = record.get("policy")
            if (0 <= now-timestamp < 72*3600 and
                    ((policy in ("BLOCKED","OPEN","COMPANION") and 200 <= status < 300)
                     or (policy=="REDIRECT" and status in (301,302,303,307,308))
                     or (policy=="CF_SHIELD" and status in (403,503)))):
                observed[domain] = int(timestamp*1000)
    summary["iframeObserved"] = observed
    atomic_write_text(args.out_snap.with_name("collection-tiers.json"), CPT.checked_json(summary))
    elapsed = time.perf_counter() - t0

    print(f"[enterprise-delivery] built in {elapsed:.2f}s")
    print(f"  ops output : {args.out_ops} ({ops_bytes:,} bytes, {ops_bytes / (1024 * 1024):.2f} MB)")
    print(f"  snap output: {args.out_snap} ({snap_bytes:,} bytes, {snap_bytes / (1024 * 1024):.2f} MB)")
    print("  stats:", json.dumps(doc["stats"], ensure_ascii=False))
    print("  tierFunnel:", json.dumps(doc["tierFunnel"], ensure_ascii=False))
    plan = doc.get("t3UpgradePlan") or {}
    print(
        f"  t3UpgradePlan: candidates={plan.get('totalCandidates')} "
        f"topQueue={len(plan.get('topQueue') or [])} "
        f"packs={[ (p['id'], p['stationCount'], p['clusterDomainsCovered'], p['estimatedSpendCny']) for p in (plan.get('budgetPacks') or []) ]}"
    )

    print("\n  Top 5 enterprise_ready:")
    for dom, rec in _rank_top_examples(doc, "enterprise_ready", 5):
        d = rec["delivery"]
        tr = rec.get("traffic") or {}
        ad = rec.get("antiDowngrade") or {}
        bl = rec.get("billing") or {}
        st = rec.get("stress") or {}
        print(
            f"    - {dom}: score={d['score']}/{d['maxScore']} gates={d['passedGates']} "
            f"tier={tr.get('tier')} rank={tr.get('rank')} anti={ad.get('status')}({ad.get('source')}) "
            f"bill={bl.get('status')} stress={st.get('status')}"
        )

    print("\n  Top 5 veto_rejected:")
    for dom, rec in _rank_top_examples(doc, "veto_rejected", 5):
        d = rec["delivery"]
        print(
            f"    - {dom}: score={d['score']}/{d['maxScore']} failed={d['failedGates']} "
            f"vetoReasons={d['vetoReasons']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
