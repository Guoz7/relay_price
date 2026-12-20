#!/usr/bin/env python3
"""Offline 4-dimension station intelligence aggregator (zero network, seconds runtime).

Aggregates strictly factual, secret-scrubbed signals into `data/ops/station-intel-dimensions.json`:
1. `policy`: ban redlines & perks extracted from station notices/about/footer + owner-clusters.csv
   with strict negation and proximity guards.
2. `ownerCluster`: multi-domain same-owner clusters from `data/ops/owner-clusters.csv`
   (normalized lightweight signal codes, <=5 sibling domains, zero personal contacts/emails).
3. `timeOfDay`: Beijing-time (UTC+8) peak/day/off-peak stability from `data/timeseries.json.gz`
   with an honest >=3 sample gate, plus 90-day price hikes/drops/removals from `data/changes.json`.
4. `capability`: live capability fingerprints from `data/ops/capability-fingerprints.json`
   (when present) with honest fallback merge from `data/verifications/latest.json`
   (never fabricates `toolCallOk` or `thinkingOk`).
"""
from __future__ import annotations

import argparse
import csv
import glob
import gzip
import html as html_mod
import io
import json
import math
import os
import re
import statistics
import sys
import tempfile
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parents[1]
TOOLS_DIR = ROOT / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import collect_postlogin_telemetry as CPT  # noqa: E402

SCHEMA_VERSION = "station_intel_dimensions_v1"

DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
CONTACTS_CSV = DATA_DIR / "ops" / "station-contacts.csv"
CLUSTERS_CSV = DATA_DIR / "ops" / "owner-clusters.csv"
ENRICHMENT_FILE = DATA_DIR / "deep-enrichment.json"
TIMESERIES_FILE = DATA_DIR / "timeseries.json.gz"
CHANGES_FILE = DATA_DIR / "changes.json"
CAPABILITY_FILE = DATA_DIR / "ops" / "capability-fingerprints.json"
VERIFICATIONS_FILE = DATA_DIR / "verifications" / "latest.json"
DEFAULT_OUT = DATA_DIR / "ops" / "station-intel-dimensions.json"

BJT_TZ = timezone(timedelta(hours=8))
MIN_SAMPLES_FOR_RATE = 3
MAX_SIBLINGS = 5
EXCERPT_MAX_LEN = 150

# ---------------------------------------------------------------------------
# Text cleaning & secret redaction helpers
# ---------------------------------------------------------------------------

_DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,252}[a-z0-9]$")
_RAW_DOMAIN_BYTES_RE = re.compile(rb'"domain"\s*:\s*"([^"\\]{3,253})"')

_HTML_SCRIPT_STYLE_RE = re.compile(r"<(?:script|style)\b[^>]*>[\s\S]*?</(?:script|style)>", re.I)
_HTML_BLOCK_TAG_RE = re.compile(
    r"</?(?:br|p|div|li|ul|ol|tr|td|th|h[1-6]|blockquote|section|article|hr)\b[^>]*>",
    re.I,
)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_MD_NOISE_RE = re.compile(r"[#>*`~]+")
_URL_RE = re.compile(r"https?://\S+", re.I)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_JWT_SECRET_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b")
_SK_SECRET_RE = re.compile(r"(?i)(?<![a-z0-9])sk-[a-z0-9_-]{2,}")
_BEARER_SECRET_RE = re.compile(r"(?i)\bbearer\s+[a-z0-9._-]{2,}")
_KV_SECRET_RE = re.compile(
    r'(?i)\b(?:cookies?(?:_json)?|authorization|(?:(?:access|refresh|auth)[_-]?)?token|session(?:_id)?|'
    r'api[_-]?key|password|accountSecret)"?\s*[:=]\s*[^\s,;，；。!！?？]{0,120}'
)
_LONG_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{48,}")

_SENTENCE_SPLIT_RE = re.compile(r"[\r\n。！？!?;；|]+")
_CLAUSE_SPLIT_RE = re.compile(r"[\r\n。！？!?;；,，|]+")

# ---------------------------------------------------------------------------
# Dimension 1: Policy redlines & perks regexes (strictly negation-guarded)
# ---------------------------------------------------------------------------

REDLINE_ORDER: tuple[str, ...] = (
    "ban_jailbreak",
    "ban_reverse",
    "ban_shared_key",
    "geo_restricted",
    "quota_expiry",
    "no_refund",
)

PERK_ORDER: tuple[str, ...] = (
    "tavern_friendly",
    "invoice_ready",
    "cache_claimed",
    "agency_wholesale",
)

_REDLINE_PATTERNS: dict[str, re.Pattern[str]] = {
    "ban_jailbreak": re.compile(
        r"(?<!不)(?<!并非)(?<!未)(?:禁止|严禁|请勿|不得|拒绝)[^。！？!?\n]{0,35}"
        r"(?:(?<!非)(?:破限|破甲)|越狱|jailbreak|nsfw|色情|成人)"
        r"|(?:(?<!非)(?:破限|破甲)|越狱|jailbreak|nsfw|色情|成人)[^。！？!?\n]{0,20}"
        r"(?<!不)(?<!不会)(?<!永不)(?<!绝不)封号",
        re.I,
    ),
    "ban_reverse": re.compile(
        r"(?<!不)(?<!并非)(?<!未)(?:禁止|严禁|请勿|不得)[^。！？!?\n]{0,30}(?:逆向|蒸馏|抓包|爬虫)"
        r"|(?:逆向|蒸馏|抓包|爬虫)[^。！？!?\n]{0,20}(?<!不)(?<!不会)(?<!永不)(?<!绝不)封号",
        re.I,
    ),
    "ban_shared_key": re.compile(
        r"(?<!不)(?<!并非)(?<!未)(?:禁止|严禁|请勿|不得)[^。！？!?\n]{0,30}"
        r"(?:共享|转卖|二次分发|多人共用|拼车)"
        r"|(?:共享|转卖|二次分发|多人共用|拼车)[^。！？!?\n]{0,20}"
        r"(?<!不)(?<!不会)(?<!永不)(?<!绝不)封号",
        re.I,
    ),
    "geo_restricted": re.compile(
        r"不向中国大陆|禁止大陆|不支持国内直连"
        r"|(?<![无不免非按])需[^。！？!?\n,，·、]{0,10}(?:代理|梯子|科学上网|VPN|魔法)"
        r"|(?:仅限|仅支持|需要|请使用|需使用|需切换)海外[^。！？!?\n,，·、]{0,10}访问"
        r"|海外(?:IP|网络|环境)[^。！？!?\n,，·、]{0,8}访问",
        re.I,
    ),
    "quota_expiry": re.compile(
        r"余额[^。！？!?\n,，]{0,12}(?<!永不)(?<!不)(?<!不会)过期"
        r"|额度[^。！？!?\n,，]{0,12}(?<!不)(?<!不会)清零"
        r"|有效期[^。！？!?\n,，]{0,10}\d+[^。！？!?\n,，]{0,4}天"
        r"|(?<!永不)(?<!不)(?<!不会)过期清零"
        r"|兑换码[^。！？!?\n,，]{0,12}(?<!永久)(?<!长期)(?<!永不)有效",
        re.I,
    ),
    "no_refund": re.compile(
        r"(?<!并非)(?:不予退款|不退款|概不退款|不支持退款|恕不退款)"
        r"|一经充值[^。！？!?\n]{0,20}不退",
        re.I,
    ),
}

_GEO_NEG_RE = re.compile(r"无需|不需要|不用|不必|免代理|免翻|免\s*VPN|国内直连", re.I)

_EXPIRY_NEG_RE = re.compile(
    r"永不过期|不过期|永久有效|不会过期|长期有效|无有效期|不设有效期|不清零|不会清零"
)

_TAVERN_MATCH_RE = re.compile(
    r"(?:酒馆|sillytavern|角色扮演|rp专用|(?<!不)支持破甲)",
    re.I,
)
_TAVERN_NEG_RE = re.compile(
    r"(?<!不)(?<!并非)禁止|严禁|请勿|不得|(?<!不)(?<!不会)(?<!永不)(?<!绝不)封号|不支持|恕不接待"
)

_INVOICE_MATCH_RE = re.compile(
    r"(?<!不)支持开票|(?<!不)可开发票|对公合同|增值税(?:专用|普通)?发票|(?<!不)支持发票",
    re.I,
)
_INVOICE_NEG_RE = re.compile(
    r"不支持开票|无法开票|不可开票|暂不开票|不提供发票|不支持发票|无法提供发票|不开具发票|不开票"
)

_CACHE_MATCH_RE = re.compile(
    r"prompt\s*cache|缓存命中|缓存折扣|缓存优惠",
    re.I,
)
_CACHE_NEG_RE = re.compile(
    r"不支持缓存|暂不支持[^。！？!?\n]{0,8}缓存|无缓存|不提供缓存|没有缓存|关闭缓存|禁用缓存"
)

# ---------------------------------------------------------------------------
# Dimension 2: Owner-cluster canonical signals
# ---------------------------------------------------------------------------

CLUSTER_SIGNAL_ORDER: tuple[str, ...] = (
    "qq",
    "shop",
    "wechat",
    "telegram",
    "pricing",
    "notice",
)


def is_valid_domain(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    dom = raw.strip().lower().rstrip(".")
    if not dom or "." not in dom:
        return None
    if not _DOMAIN_RE.fullmatch(dom):
        return None
    if CPT.SECRET_RE.search(dom):
        return None
    return dom


def _strip_html_keep_breaks(raw: Any) -> str:
    if raw is None:
        return ""
    s = html_mod.unescape(str(raw))
    s = _HTML_SCRIPT_STYLE_RE.sub(" ", s)
    s = _HTML_BLOCK_TAG_RE.sub("\n", s)
    s = _MD_LINK_RE.sub(r"\1", s)
    s = _HTML_TAG_RE.sub(" ", s)
    return s


def _truncate(text: str, max_len: int) -> str:
    if len(text) <= max_len:
        return text
    if max_len <= 1:
        return text[:max_len]
    return text[: max_len - 1].rstrip() + "…"


def sanitize_excerpt(raw: Any, max_len: int = EXCERPT_MAX_LEN) -> str | None:
    if not raw:
        return None
    s = _strip_html_keep_breaks(raw)
    s = _EMAIL_RE.sub("[已脱敏]", s)
    s = _JWT_SECRET_RE.sub("[已脱敏]", s)
    s = _SK_SECRET_RE.sub("[已脱敏]", s)
    s = _BEARER_SECRET_RE.sub("[已脱敏]", s)
    s = _KV_SECRET_RE.sub("[已脱敏]", s)
    s = _URL_RE.sub("", s)
    s = _LONG_TOKEN_RE.sub("[已脱敏]", s)
    s = _MD_NOISE_RE.sub(" ", s)
    s = s.replace("@", " ")
    s = CPT.SECRET_RE.sub(" ", s)
    s = re.sub(r"(?:\[已脱敏\]\s*){2,}", "[已脱敏] ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return None
    cleaned = _truncate(s, max_len)
    if CPT.SECRET_RE.search(cleaned):
        cleaned = re.sub(r"\s+", " ", CPT.SECRET_RE.sub(" ", cleaned)).strip()
        cleaned = _truncate(cleaned, max_len)
    if not cleaned or CPT.SECRET_RE.search(cleaned):
        return None
    return cleaned


def _extract_focused_snippet(sentence: str, start: int, end: int, max_len: int = EXCERPT_MAX_LEN) -> str:
    s = re.sub(r"\s+", " ", sentence).strip()
    if len(s) <= max_len:
        return s
    # Re-center window around the matched span inside the original sentence
    lead = 35
    win_start = max(0, start - lead)
    win_end = min(len(sentence), max(end + 60, win_start + max_len + 20))
    piece = sentence[win_start:win_end].strip()
    if win_start > 0:
        piece = "…" + piece.lstrip(" ,，、:：-")
    return piece


def _truthy_flag(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    return str(val or "").strip().lower() in ("1", "true", "yes", "y", "on")


def extract_policy_flags(
    texts: Iterable[str],
    *,
    invoice_supported: bool = False,
    agency_wholesale: bool = False,
) -> dict[str, Any] | None:
    """Extract policy redlines, perks, and redline excerpt with strict negation guards."""
    redlines_hit: set[str] = set()
    redline_snippets: dict[str, str] = {}
    perks_hit: set[str] = set()

    if invoice_supported:
        perks_hit.add("invoice_ready")
    if agency_wholesale:
        perks_hit.add("agency_wholesale")

    for raw_text in texts:
        if not raw_text or not isinstance(raw_text, str):
            continue
        plain = _strip_html_keep_breaks(raw_text)
        if not plain.strip():
            continue

        for raw_sent in _SENTENCE_SPLIT_RE.split(plain):
            sent = re.sub(r"\s+", " ", raw_sent).strip()
            if not sent:
                continue

            # 1. Redlines
            sent_hit_ban_jailbreak = False
            for code in REDLINE_ORDER:
                pat = _REDLINE_PATTERNS[code]
                for m in pat.finditer(sent):
                    if code == "geo_restricted":
                        matched_text = m.group(0)
                        if not re.search(r"不向中国大陆|禁止大陆|不支持国内直连", matched_text):
                            local = sent[max(0, m.start() - 12) : min(len(sent), m.end() + 8)]
                            if _GEO_NEG_RE.search(local):
                                continue
                    if code == "quota_expiry":
                        local = sent[max(0, m.start() - 20) : min(len(sent), m.end() + 20)]
                        if _EXPIRY_NEG_RE.search(local):
                            continue
                        # Also guard if the comma-clause itself contains explicit never-expire text
                        clause_start = max(sent.rfind(",", 0, m.start()), sent.rfind("，", 0, m.start())) + 1
                        comma_a = sent.find(",", m.end())
                        comma_b = sent.find("，", m.end())
                        cands = [x for x in (comma_a, comma_b) if x != -1]
                        clause_end = min(cands) if cands else len(sent)
                        if _EXPIRY_NEG_RE.search(sent[clause_start:clause_end]):
                            continue
                    redlines_hit.add(code)
                    if code == "ban_jailbreak":
                        sent_hit_ban_jailbreak = True
                    if code not in redline_snippets:
                        snippet = _extract_focused_snippet(sent, m.start(), m.end(), EXCERPT_MAX_LEN)
                        cleaned = sanitize_excerpt(snippet, max_len=EXCERPT_MAX_LEN)
                        if cleaned:
                            redline_snippets[code] = cleaned
                    break

            # 2. Perks (strict negation/proximity guards)
            if "tavern_friendly" not in perks_hit and not sent_hit_ban_jailbreak:
                for m in _TAVERN_MATCH_RE.finditer(sent):
                    win = sent[max(0, m.start() - 20) : min(len(sent), m.end() + 20)]
                    if _TAVERN_NEG_RE.search(win):
                        continue
                    perks_hit.add("tavern_friendly")
                    break

            if "invoice_ready" not in perks_hit:
                for m in _INVOICE_MATCH_RE.finditer(sent):
                    win = sent[max(0, m.start() - 16) : min(len(sent), m.end() + 16)]
                    if _INVOICE_NEG_RE.search(win):
                        continue
                    perks_hit.add("invoice_ready")
                    break

            if "cache_claimed" not in perks_hit:
                for m in _CACHE_MATCH_RE.finditer(sent):
                    win = sent[max(0, m.start() - 20) : min(len(sent), m.end() + 20)]
                    if _CACHE_NEG_RE.search(win):
                        continue
                    perks_hit.add("cache_claimed")
                    break

    redlines = [c for c in REDLINE_ORDER if c in redlines_hit]
    perks = [c for c in PERK_ORDER if c in perks_hit]
    if not redlines and not perks:
        return None

    out: dict[str, Any] = {}
    if redlines:
        out["redlines"] = redlines
        for code in redlines:
            if code in redline_snippets:
                out["excerpt"] = redline_snippets[code]
                break
    if perks:
        out["perks"] = perks
    return out


# ---------------------------------------------------------------------------
# Fast raw status reader (reads only the `"status"` block in ~1.5s for 12k gz)
# ---------------------------------------------------------------------------

def _decode_utf8_prefix_safe(data: bytes) -> str:
    """Trim up to 3 trailing incomplete UTF-8 continuation bytes so strict decode succeeds."""
    end = len(data)
    for trim in range(min(4, end)):
        try:
            return data[: end - trim].decode("utf-8")
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="ignore")


def _extract_status_from_raw_gz(fpath: Path, decoder: json.JSONDecoder) -> tuple[str | None, dict[str, Any]]:
    dom_guess = fpath.name[:-8].lower() if fpath.name.lower().endswith(".json.gz") else fpath.stem.lower()
    try:
        with gzip.open(fpath, "rb") as fh:
            head = fh.read(32768)
            dom_m = _RAW_DOMAIN_BYTES_RE.search(head[:1024])
            dom_str = dom_m.group(1).decode("utf-8", errors="ignore") if dom_m else dom_guess

            st: dict[str, Any] | None = None
            idx = head.find(b'"status"')
            if idx != -1:
                colon = head.find(b":", idx + 8)
                if colon != -1:
                    sub = head[colon + 1 :].lstrip()
                    if sub.startswith(b"null"):
                        st = {}
                    elif sub.startswith(b"{"):
                        try:
                            text = _decode_utf8_prefix_safe(sub)
                            obj, _ = decoder.raw_decode(text)
                            if isinstance(obj, dict):
                                st = obj
                        except Exception:
                            st = None

            if st is None:
                rest = fh.read()
                doc = json.loads(head + rest)
                if isinstance(doc, dict):
                    if doc.get("domain"):
                        dom_str = str(doc["domain"])
                    st = doc.get("status") if isinstance(doc.get("status"), dict) else {}
                    # Preserve top-level about/notice if a fixture placed them at root
                    for root_key in ("about", "notice", "footer_html"):
                        if doc.get(root_key) and not st.get(root_key):
                            st = dict(st)
                            st[root_key] = doc[root_key]
                else:
                    st = {}
    except Exception:
        return None, {}

    dom = is_valid_domain(dom_str) or is_valid_domain(dom_guess)
    return dom, st


def _extract_texts_from_status(st: dict[str, Any]) -> list[str]:
    texts: list[str] = []
    for key in ("notice", "system_notice", "about", "footer_html", "footer_excerpt"):
        val = st.get(key)
        if isinstance(val, str) and val.strip():
            texts.append(val)
    anns = st.get("announcements")
    if isinstance(anns, list):
        for item in anns[:5]:
            if isinstance(item, dict):
                for k in ("title", "excerpt", "content"):
                    v = item.get(k)
                    if isinstance(v, str) and v.strip():
                        texts.append(v)
            elif isinstance(item, str) and item.strip():
                texts.append(item)
    return texts


def collect_policy_texts(
    raw_dir: Path,
    contacts_csv: Path,
    enrichment_file: Path | None = None,
) -> dict[str, list[str]]:
    """Gather policy-relevant station texts from raw/*.json.gz, contacts CSV, and enrichment."""
    texts_by_dom: dict[str, list[str]] = {}

    # 1. data/raw/*.json.gz
    if raw_dir.is_dir():
        decoder = json.JSONDecoder()
        for fpath_str in sorted(glob.glob(str(raw_dir / "*.json.gz"))):
            dom, st = _extract_status_from_raw_gz(Path(fpath_str), decoder)
            if not dom or not st:
                continue
            parts = _extract_texts_from_status(st)
            if parts:
                texts_by_dom.setdefault(dom, []).extend(parts)

    # 2. data/ops/station-contacts.csv (utf-8-sig + NUL-cleaned)
    if contacts_csv.is_file():
        raw_text = contacts_csv.read_text(encoding="utf-8-sig", errors="replace").replace("\x00", "")
        for row in csv.DictReader(io.StringIO(raw_text)):
            if not isinstance(row, dict):
                continue
            dom = is_valid_domain(row.get("domain"))
            if not dom:
                continue
            note = (row.get("notice_excerpt") or "").strip()
            if note:
                texts_by_dom.setdefault(dom, []).append(note)

    # 3. data/deep-enrichment.json (optional offline cache of /api/notice, /api/about, homepage)
    if enrichment_file and enrichment_file.is_file():
        try:
            doc = json.loads(enrichment_file.read_text(encoding="utf-8"))
            stations = doc.get("stations") if isinstance(doc, dict) else None
            if isinstance(stations, dict):
                for raw_dom, rec in stations.items():
                    if not isinstance(rec, dict):
                        continue
                    dom = is_valid_domain(raw_dom)
                    if not dom:
                        continue
                    for key in ("notice_excerpt", "about_excerpt", "home_excerpt"):
                        val = rec.get(key)
                        if isinstance(val, str) and val.strip():
                            texts_by_dom.setdefault(dom, []).append(val)
        except Exception:
            pass

    return texts_by_dom


# ---------------------------------------------------------------------------
# Dimension 2: Same-owner clusters (`ownerCluster`)
# ---------------------------------------------------------------------------

def normalize_cluster_signals(raw_signals: Any) -> list[str]:
    """Normalize shared_signals tokens into canonical lightweight codes."""
    if not raw_signals:
        return []
    raw_str = ";".join(str(x) for x in raw_signals) if isinstance(raw_signals, list) else str(raw_signals)
    found: set[str] = set()
    for token in re.split(r"[;,\s|/]+", raw_str.lower()):
        t = token.strip()
        if not t:
            continue
        if t in ("qq", "qq_group", "qq_acct", "qq_link", "same_qq_group") or "qq" in t:
            found.add("qq")
        elif t in ("shop", "shop_url", "faka", "card_shop") or "shop" in t or "faka" in t:
            found.add("shop")
        elif t in ("wechat", "wx", "weixin") or "wechat" in t or t.startswith("wx_"):
            found.add("wechat")
        elif t in ("telegram", "tg") or "telegram" in t or t.startswith("tg_"):
            found.add("telegram")
        elif t in ("pricing", "pricing_hash", "price", "api_info_mirror", "mirror") or "pric" in t or "mirror" in t:
            found.add("pricing")
        elif t in ("notice", "announcement", "about") or "notice" in t:
            found.add("notice")
    return [c for c in CLUSTER_SIGNAL_ORDER if c in found]


def load_owner_clusters(
    clusters_csv: Path,
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, bool]], int]:
    """Parse owner-clusters.csv -> (ownerCluster_by_domain, cluster_policy_flags, cluster_count)."""
    clusters_by_dom: dict[str, dict[str, Any]] = {}
    policy_flags_by_dom: dict[str, dict[str, bool]] = {}
    cluster_count = 0

    if not clusters_csv.is_file():
        return clusters_by_dom, policy_flags_by_dom, cluster_count

    raw_text = clusters_csv.read_text(encoding="utf-8-sig", errors="replace").replace("\x00", "")
    for row in csv.DictReader(io.StringIO(raw_text)):
        if not isinstance(row, dict):
            continue
        cid_raw = str(row.get("cluster_id") or "").strip()
        if not cid_raw or len(cid_raw) > 48 or CPT.SECRET_RE.search(cid_raw):
            continue

        seen_doms: set[str] = set()
        doms: list[str] = []
        for part in str(row.get("domains") or "").split(";"):
            dom = is_valid_domain(part)
            if dom and dom not in seen_doms:
                seen_doms.add(dom)
                doms.append(dom)
        doms.sort()

        inv = _truthy_flag(row.get("invoice_supported"))
        ag = _truthy_flag(row.get("agency_wholesale"))
        if inv or ag:
            for d in doms:
                cur = policy_flags_by_dom.setdefault(d, {"invoice_supported": False, "agency_wholesale": False})
                cur["invoice_supported"] = cur["invoice_supported"] or inv
                cur["agency_wholesale"] = cur["agency_wholesale"] or ag

        # Strict >=2 domain gate for ownerCluster
        if len(doms) < 2:
            continue

        cluster_count += 1
        signals = normalize_cluster_signals(row.get("shared_signals"))
        size = len(doms)
        for d in doms:
            prev = clusters_by_dom.get(d)
            if prev is not None and int(prev["size"]) > size:
                continue
            siblings = [other for other in doms if other != d][:MAX_SIBLINGS]
            entry: dict[str, Any] = {
                "clusterId": cid_raw,
                "size": size,
            }
            if signals:
                entry["signals"] = signals
            if siblings:
                entry["siblings"] = siblings
            clusters_by_dom[d] = entry

    return clusters_by_dom, policy_flags_by_dom, cluster_count


# ---------------------------------------------------------------------------
# Dimension 3: Time-of-day stability & 90-day price changes (`timeOfDay`)
# ---------------------------------------------------------------------------

def _parse_iso_utc(raw: Any) -> datetime | None:
    if not isinstance(raw, str):
        return None
    s = raw.strip()
    if len(s) < 10:
        return None
    try:
        if s.endswith(("Z", "z")):
            dt = datetime.fromisoformat(s[:-1] + "+00:00")
        else:
            dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def utc_iso_to_bjt_hour(raw: Any) -> int | None:
    if not isinstance(raw, str):
        return None
    s = raw.strip()
    # Fast path for standard timeseries format: "2026-11-29T15:00Z" / "2026-11-29T15:00:00Z"
    if len(s) >= 17 and s[10] == "T" and s[-1] in ("Z", "z") and s[11:13].isdigit():
        hr = int(s[11:13])
        if 0 <= hr <= 23:
            return (hr + 8) % 24
    dt = _parse_iso_utc(s)
    if dt is None:
        return None
    return dt.astimezone(BJT_TZ).hour


def _finite_number(val: Any) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    f = float(val)
    return f if math.isfinite(f) else None


def _compare_change_price(old: Any, new: Any) -> int:
    """Compare old vs new price tuple/number -> +1 (hike), -1 (drop), 0 (unknown/equal)."""
    old_n = _finite_number(old)
    new_n = _finite_number(new)
    if old_n is not None and new_n is not None:
        if new_n > old_n:
            return 1
        if new_n < old_n:
            return -1
        return 0

    if isinstance(old, list) and isinstance(new, list) and len(old) >= 4 and len(new) >= 4:
        if old[0] == new[0] == "call":
            o_call = _finite_number(old[3])
            n_call = _finite_number(new[3])
            if o_call is not None and n_call is not None:
                return 1 if n_call > o_call else (-1 if n_call < o_call else 0)
        elif old[0] == new[0] == "token":
            o_in, o_out = _finite_number(old[1]), _finite_number(old[2])
            n_in, n_out = _finite_number(new[1]), _finite_number(new[2])
            o_vals = [x for x in (o_in, o_out) if x is not None]
            n_vals = [x for x in (n_in, n_out) if x is not None]
            if o_in is not None and n_in is not None and o_out is not None and n_out is not None:
                o_sum = o_in + o_out
                n_sum = n_in + n_out
                return 1 if n_sum > o_sum else (-1 if n_sum < o_sum else 0)
            if o_in is not None and n_in is not None and n_in != o_in:
                return 1 if n_in > o_in else -1
            if o_out is not None and n_out is not None and n_out != o_out:
                return 1 if n_out > o_out else -1
            if len(o_vals) == 1 and len(n_vals) == 1 and o_vals[0] != n_vals[0]:
                return 1 if n_vals[0] > o_vals[0] else -1

    return 0


def build_time_of_day(
    timeseries_path: Path,
    changes_path: Path,
) -> tuple[dict[str, dict[str, Any]], int, int]:
    """Compute BJT peak/day/off-peak stability + 90-day price-change counts."""
    by_dom: dict[str, dict[str, Any]] = {}
    peak_sampled_domains = 0

    # 1. Timeseries stability by Beijing-time bucket
    if timeseries_path.is_file():
        try:
            with gzip.open(timeseries_path, "rt", encoding="utf-8") as fh:
                ts_doc = json.load(fh)
            series = ts_doc.get("s") if isinstance(ts_doc, dict) else None
        except Exception:
            series = None

        if isinstance(series, dict):
            for raw_dom, points in series.items():
                dom = is_valid_domain(raw_dom)
                if not dom or not isinstance(points, list) or not points:
                    continue

                peak_ok = peak_total = 0
                day_ok = day_total = 0
                off_ok = off_total = 0
                peak_ms: list[float] = []

                for pt in points:
                    if not isinstance(pt, list) or len(pt) < 2:
                        continue
                    alive_raw = pt[1]
                    if alive_raw is None:
                        continue
                    if isinstance(alive_raw, bool):
                        is_ok = alive_raw
                    elif alive_raw in (0, 1):
                        is_ok = alive_raw == 1
                    else:
                        continue

                    bjt_hour = utc_iso_to_bjt_hour(pt[0])
                    if bjt_hour is None:
                        continue

                    if 20 <= bjt_hour <= 23:
                        peak_total += 1
                        if is_ok:
                            peak_ok += 1
                            if len(pt) >= 3:
                                ms_val = _finite_number(pt[2])
                                if ms_val is not None and ms_val > 0:
                                    peak_ms.append(ms_val)
                    elif 9 <= bjt_hour <= 19:
                        day_total += 1
                        if is_ok:
                            day_ok += 1
                    else:
                        off_total += 1
                        if is_ok:
                            off_ok += 1

                if peak_total == 0 and day_total == 0 and off_total == 0:
                    continue

                peak_rate = round(peak_ok * 100.0 / peak_total, 1) if peak_total >= MIN_SAMPLES_FOR_RATE else None
                peak_median_ms = (
                    int(round(statistics.median(peak_ms)))
                    if (peak_total >= MIN_SAMPLES_FOR_RATE and peak_ms)
                    else None
                )
                day_rate = round(day_ok * 100.0 / day_total, 1) if day_total >= MIN_SAMPLES_FOR_RATE else None
                off_rate = round(off_ok * 100.0 / off_total, 1) if off_total >= MIN_SAMPLES_FOR_RATE else None

                if peak_rate is not None:
                    peak_sampled_domains += 1

                rec: dict[str, Any] = {
                    "peakRate": peak_rate,
                    "peakSamples": peak_total,
                    "peakMedianMs": peak_median_ms,
                    "dayRate": day_rate,
                    "daySamples": day_total,
                    "offpeakRate": off_rate,
                    "offpeakSamples": off_total,
                }
                by_dom[dom] = rec

    # 2. Recent 90-day price hikes / drops / removed models from changes.json
    hikes: Counter[str] = Counter()
    drops: Counter[str] = Counter()
    removed: Counter[str] = Counter()

    if changes_path.is_file():
        try:
            raw_changes = json.loads(changes_path.read_text(encoding="utf-8"))
        except Exception:
            raw_changes = None

        items = (
            raw_changes
            if isinstance(raw_changes, list)
            else (raw_changes.get("changes") if isinstance(raw_changes, dict) and isinstance(raw_changes.get("changes"), list) else [])
        )

        parsed_rows: list[tuple[datetime, dict[str, Any]]] = []
        max_dt: datetime | None = None
        for item in items:
            if not isinstance(item, dict):
                continue
            dt = _parse_iso_utc(item.get("run_at"))
            if dt is None:
                continue
            parsed_rows.append((dt, item))
            if max_dt is None or dt > max_dt:
                max_dt = dt

        ref_dt = max_dt or datetime.now(timezone.utc)
        cutoff = ref_dt - timedelta(days=90)

        for dt, item in parsed_rows:
            if dt < cutoff:
                continue
            dom = is_valid_domain(item.get("domain"))
            if not dom:
                continue
            ev_type = str(item.get("type") or "").strip().lower()
            if ev_type in ("removed", "model_removed", "remove"):
                removed[dom] += 1
            elif ev_type in ("price_up", "up", "increase", "hike"):
                hikes[dom] += 1
            elif ev_type in ("price_down", "down", "decrease", "drop"):
                drops[dom] += 1
            elif ev_type != "new":
                cmp_val = _compare_change_price(item.get("old"), item.get("new"))
                if cmp_val > 0:
                    hikes[dom] += 1
                elif cmp_val < 0:
                    drops[dom] += 1

    change_doms = set(hikes) | set(drops) | set(removed)
    for dom in change_doms:
        rec = by_dom.setdefault(dom, {})
        if hikes[dom] > 0:
            rec["priceHikes90d"] = int(hikes[dom])
        if drops[dom] > 0:
            rec["priceDrops90d"] = int(drops[dom])
        if removed[dom] > 0:
            rec["modelsRemoved90d"] = int(removed[dom])

    return by_dom, peak_sampled_domains, len(change_doms)


# ---------------------------------------------------------------------------
# Dimension 4: Real capability fingerprints (`capability`)
# ---------------------------------------------------------------------------

def _clean_short_str(val: Any, max_len: int = 64) -> str | None:
    if not isinstance(val, str):
        return None
    s = re.sub(r"\s+", " ", val).strip()
    if not s or len(s) > max_len or CPT.SECRET_RE.search(s):
        return None
    return s


def _normalize_capability_record(raw: dict[str, Any]) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    probed_at = _clean_short_str(raw.get("probedAt") or raw.get("probed_at"), max_len=40)
    model = _clean_short_str(raw.get("model"), max_len=80)
    if not probed_at or not model or model.lower() == "unknown":
        return None

    out: dict[str, Any] = {
        "probedAt": probed_at,
        "model": model,
    }

    bool_fields = (
        ("modelMatch", "model_match"),
        ("toolCallOk", "tool_call_ok"),
        ("promptCacheHit", "prompt_cache_hit"),
        ("thinkingOk", "thinking_ok"),
        ("billingConsistent", "billing_consistent"),
    )
    metric_count = 0
    for camel, snake in bool_fields:
        v = raw.get(camel) if camel in raw else raw.get(snake)
        if isinstance(v, bool):
            out[camel] = v
            metric_count += 1

    ttft_raw = raw.get("ttftMs") if "ttftMs" in raw else raw.get("ttft_ms")
    ttft_num = _finite_number(ttft_raw)
    if ttft_num is not None and ttft_num >= 0:
        out["ttftMs"] = int(round(ttft_num))
        metric_count += 1

    tps_num = _finite_number(raw.get("tps"))
    if tps_num is not None and tps_num >= 0:
        out["tps"] = round(tps_num, 2)
        metric_count += 1

    if metric_count == 0:
        return None

    src = _clean_short_str(raw.get("source"), max_len=48)
    if src:
        out["source"] = src

    return out


def _capability_from_verification_event(
    ev: dict[str, Any],
    fallback_verified_at: Any,
    fallback_source: Any,
) -> tuple[tuple[int, int, str], dict[str, Any]] | None:
    if not isinstance(ev, dict):
        return None
    verdict = str(ev.get("verdict") or "").strip().lower()
    if verdict not in ("verified_live", "authentic"):
        return None

    model = _clean_short_str(ev.get("model"), max_len=80)
    probed_at = _clean_short_str(ev.get("verified_at") or fallback_verified_at, max_len=40)
    if not model or model.lower() == "unknown" or not probed_at:
        return None

    met = ev.get("metrics") if isinstance(ev.get("metrics"), dict) else ev

    ttft_num = _finite_number(met.get("ttft_ms"))
    tps_num = _finite_number(met.get("tps"))
    cache_num = _finite_number(met.get("cache_hit_rate"))
    iq_passed = met.get("iq_passed")
    has_iq = isinstance(iq_passed, int) and not isinstance(iq_passed, bool) and iq_passed >= 0

    # Strict honesty: only populate toolCallOk/thinkingOk when explicitly measured, never fabricate!
    tool_ok: bool | None = None
    raw_tool_st = str(met.get("tool_status") or "").strip().lower()
    raw_tools_st = str(met.get("tools_status") or "").strip().lower()
    if raw_tool_st == "pass":
        tool_ok = True
    elif raw_tool_st == "fail":
        tool_ok = False
    elif raw_tools_st == "ok":
        tool_ok = True
    elif raw_tools_st in ("fail", "error"):
        tool_ok = False

    thinking_ok: bool | None = None
    raw_think_st = str(met.get("thinking_status") or "").strip().lower()
    if raw_think_st == "pass":
        thinking_ok = True
    elif raw_think_st == "fail":
        thinking_ok = False

    billing_ok: bool | None = None
    bf = met.get("billing_fraud_24h")
    if isinstance(bf, int) and not isinstance(bf, bool) and bf >= 0:
        billing_ok = bf == 0

    prompt_cache_hit: bool | None = None
    if cache_num is not None and 0.0 <= cache_num <= 100.0:
        prompt_cache_hit = cache_num > 0.0

    # Require at least one genuine verification signal (ttft_ms / tps / cache_hit_rate / iq_passed)
    # and at least one concrete output metric for StationCapabilityFingerprintSchema.
    has_required_signal = (
        (ttft_num is not None and ttft_num >= 0)
        or (tps_num is not None and tps_num >= 0)
        or (prompt_cache_hit is not None)
        or has_iq
    )
    if not has_required_signal:
        return None

    cap: dict[str, Any] = {
        "probedAt": probed_at,
        "model": model,
    }
    metric_count = 0
    if tool_ok is not None:
        cap["toolCallOk"] = tool_ok
        metric_count += 1
    if prompt_cache_hit is not None:
        cap["promptCacheHit"] = prompt_cache_hit
        metric_count += 1
    if thinking_ok is not None:
        cap["thinkingOk"] = thinking_ok
        metric_count += 1
    if billing_ok is not None:
        cap["billingConsistent"] = billing_ok
        metric_count += 1
    if ttft_num is not None and ttft_num >= 0:
        cap["ttftMs"] = int(round(ttft_num))
        metric_count += 1
    if tps_num is not None and tps_num >= 0:
        cap["tps"] = round(tps_num, 2)
        metric_count += 1

    if metric_count == 0:
        return None

    src_name = _clean_short_str(ev.get("source_name") or fallback_source or "verifications", max_len=48)
    if src_name:
        cap["source"] = src_name

    is_self = 1 if str(ev.get("source_type") or "").lower() == "self_probe" else 0
    rank_key = (metric_count, is_self, probed_at)
    return rank_key, cap


def build_capabilities(
    capability_path: Path,
    verifications_path: Path,
) -> tuple[dict[str, dict[str, Any]], int, int]:
    """Build capability map with priority: capability-fingerprints.json > verifications/latest.json."""
    by_dom: dict[str, dict[str, Any]] = {}
    from_fingerprints = 0
    from_verifications = 0

    # 1. Primary: data/ops/capability-fingerprints.json (from S12-W2 zero-cash probe)
    if capability_path.is_file():
        try:
            doc = json.loads(capability_path.read_text(encoding="utf-8"))
        except Exception:
            doc = None
        if isinstance(doc, dict):
            mapping = doc.get("byDomain") if isinstance(doc.get("byDomain"), dict) else doc.get("stations")
            if isinstance(mapping, dict):
                for raw_dom, rec in mapping.items():
                    dom = is_valid_domain(raw_dom)
                    if not dom or not isinstance(rec, dict):
                        continue
                    norm = _normalize_capability_record(rec)
                    if norm:
                        by_dom[dom] = norm
                        from_fingerprints += 1

    # 2. Fallback: data/verifications/latest.json (only for domains not already probed by S12-W2)
    if verifications_path.is_file():
        try:
            vdoc = json.loads(verifications_path.read_text(encoding="utf-8"))
        except Exception:
            vdoc = None
        stations = vdoc.get("stations") if isinstance(vdoc, dict) else None
        if isinstance(stations, dict):
            for raw_dom, st_rec in stations.items():
                dom = is_valid_domain(raw_dom)
                if not dom or dom in by_dom or not isinstance(st_rec, dict):
                    continue
                st_verdict = str(st_rec.get("verdict") or "").strip().lower()
                if st_verdict and st_verdict not in ("verified_live", "authentic"):
                    continue

                best_rank: tuple[int, int, str] | None = None
                best_cap: dict[str, Any] | None = None

                # Scan group_models (carries full nested metrics dict)
                gm = st_rec.get("group_models")
                if isinstance(gm, dict):
                    for mdict in gm.values():
                        if not isinstance(mdict, dict):
                            continue
                        for mrec in mdict.values():
                            hit = _capability_from_verification_event(
                                mrec, st_rec.get("verified_at"), st_rec.get("source_name")
                            )
                            if hit and (best_rank is None or hit[0] > best_rank):
                                best_rank, best_cap = hit

                # Scan recent_events (flattened metrics)
                revs = st_rec.get("recent_events")
                if isinstance(revs, list):
                    for ev in revs:
                        hit = _capability_from_verification_event(
                            ev, st_rec.get("verified_at"), st_rec.get("source_name")
                        )
                        if hit and (best_rank is None or hit[0] > best_rank):
                            best_rank, best_cap = hit

                if best_cap:
                    by_dom[dom] = best_cap
                    from_verifications += 1

    return by_dom, from_fingerprints, from_verifications


# ---------------------------------------------------------------------------
# Full offline aggregation & CLI
# ---------------------------------------------------------------------------

def build_station_intel_dimensions(
    *,
    raw_dir: Path = RAW_DIR,
    contacts_csv: Path = CONTACTS_CSV,
    clusters_csv: Path = CLUSTERS_CSV,
    enrichment_file: Path = ENRICHMENT_FILE,
    timeseries_path: Path = TIMESERIES_FILE,
    changes_path: Path = CHANGES_FILE,
    capability_path: Path = CAPABILITY_FILE,
    verifications_path: Path = VERIFICATIONS_FILE,
    generated_at: str | None = None,
) -> dict[str, Any]:
    """Run all 4 offline aggregators and assemble a checked_json-ready document."""
    # Dim 2 first so owner-clusters.csv invoice_supported/agency_wholesale also feeds Dim 1
    clusters_by_dom, cluster_policy_flags, cluster_count = load_owner_clusters(clusters_csv)

    # Dim 1: Policy redlines & perks
    policy_texts = collect_policy_texts(raw_dir, contacts_csv, enrichment_file)
    policy_domains_cand = set(policy_texts) | set(cluster_policy_flags)
    policy_by_dom: dict[str, dict[str, Any]] = {}
    redline_domains = 0
    perk_domains = 0
    for dom in sorted(policy_domains_cand):
        flags = cluster_policy_flags.get(dom) or {}
        pol = extract_policy_flags(
            policy_texts.get(dom, ()),
            invoice_supported=bool(flags.get("invoice_supported")),
            agency_wholesale=bool(flags.get("agency_wholesale")),
        )
        if pol:
            policy_by_dom[dom] = pol
            if pol.get("redlines"):
                redline_domains += 1
            if pol.get("perks"):
                perk_domains += 1

    # Dim 3: Time-of-day stability & 90-day price changes
    tod_by_dom, peak_sampled_domains, price_changes_domains = build_time_of_day(
        timeseries_path, changes_path
    )

    # Dim 4: Real capability fingerprints
    cap_by_dom, cap_from_fp, cap_from_verif = build_capabilities(
        capability_path, verifications_path
    )

    # Merge all 4 dimensions per domain (compact: non-empty keys only)
    all_doms = sorted(
        set(policy_by_dom) | set(clusters_by_dom) | set(tod_by_dom) | set(cap_by_dom)
    )
    by_domain: dict[str, dict[str, Any]] = {}
    for dom in all_doms:
        entry: dict[str, Any] = {}
        if dom in policy_by_dom:
            entry["policy"] = policy_by_dom[dom]
        if dom in clusters_by_dom:
            entry["ownerCluster"] = clusters_by_dom[dom]
        if dom in tod_by_dom:
            entry["timeOfDay"] = tod_by_dom[dom]
        if dom in cap_by_dom:
            entry["capability"] = cap_by_dom[dom]
        if entry:
            by_domain[dom] = entry

    stamp = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "schema": SCHEMA_VERSION,
        "generatedAt": stamp,
        "stats": {
            "totalDomains": len(by_domain),
            "policyDomains": len(policy_by_dom),
            "redlineDomains": redline_domains,
            "perkDomains": perk_domains,
            "ownerClusterDomains": len(clusters_by_dom),
            "ownerClusters": cluster_count,
            "timeOfDayDomains": len(tod_by_dom),
            "peakSampledDomains": peak_sampled_domains,
            "priceChangesDomains": price_changes_domains,
            "capabilityDomains": len(cap_by_dom),
            "capabilityFromFingerprints": cap_from_fp,
            "capabilityFromVerifications": cap_from_verif,
        },
        "byDomain": by_domain,
    }


def write_checked_output(doc: dict[str, Any], out_path: Path) -> int:
    """Validate via CPT.checked_json (0 secret leaks) and write atomically."""
    raw = CPT.checked_json(doc)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=out_path.name + ".", suffix=".tmp", dir=str(out_path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(raw)
        os.replace(tmp_name, out_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return len(raw.encode("utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build offline 4-dimension station intelligence snapshot (station-intel-dimensions.json)."
    )
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="Output JSON path")
    parser.add_argument("--dry-run", action="store_true", help="Compute and validate without writing output file")
    args = parser.parse_args(argv)

    t0 = time.perf_counter()
    doc = build_station_intel_dimensions()
    raw = CPT.checked_json(doc)
    byte_len = len(raw.encode("utf-8"))
    if not args.dry_run:
        write_checked_output(doc, args.out)
    elapsed = time.perf_counter() - t0

    st = doc["stats"]
    mode = "DRY-RUN" if args.dry_run else f"WROTE {args.out}"
    print(
        f"[{SCHEMA_VERSION}] {mode} ({byte_len:,} bytes, {elapsed:.2f}s) | "
        f"totalDomains={st['totalDomains']} | "
        f"policy={st['policyDomains']} (redlines={st['redlineDomains']}, perks={st['perkDomains']}) | "
        f"ownerCluster={st['ownerClusterDomains']} ({st['ownerClusters']} clusters) | "
        f"timeOfDay={st['timeOfDayDomains']} (peak>=3={st['peakSampledDomains']}, changes90d={st['priceChangesDomains']}) | "
        f"capability={st['capabilityDomains']} (fingerprints={st['capabilityFromFingerprints']}, verif={st['capabilityFromVerifications']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
