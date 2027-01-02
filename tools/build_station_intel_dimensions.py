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
import hashlib
import html as html_mod
import io
import ipaddress
import json
import math
import os
import re
import statistics
import sys
import tempfile
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
TOOLS_DIR = ROOT / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import collect_postlogin_telemetry as CPT  # noqa: E402

SCHEMA_VERSION = "station_intel_dimensions_v1"

DATA_DIR = ROOT / "data"
RAW_DIR = Path(os.environ.get("RELAYPRICE_BUILD_RAW") or DATA_DIR / "raw")
CONTACTS_CSV = DATA_DIR / "ops" / "station-contacts.csv"
CONTACTS_JSON = DATA_DIR / "station-contacts.json"
CLUSTERS_CSV = DATA_DIR / "ops" / "owner-clusters.csv"
ENRICHMENT_FILE = DATA_DIR / "deep-enrichment.json"
TIMESERIES_FILE = DATA_DIR / "timeseries.json.gz"
CHANGES_FILE = DATA_DIR / "changes.json"
CHANGES_LEDGER_FILE = DATA_DIR / "ops" / "changes-90d-ledger.json"
CAPABILITY_FILE = DATA_DIR / "ops" / "capability-fingerprints.json"
IMAGE_TRUTH_FILE = DATA_DIR / "ops" / "image-truth-fingerprints.json"
VERIFICATIONS_FILE = DATA_DIR / "verifications" / "latest.json"
DEFAULT_OUT = DATA_DIR / "ops" / "station-intel-dimensions.json"

BJT_TZ = timezone(timedelta(hours=8))
MIN_SAMPLES_FOR_RATE = 3
MAX_SIBLINGS = 5
EXCERPT_MAX_LEN = 150
CLUSTER_MAX_BUCKET_DOMAINS = 30
NOTICE_HASH_MIN_LEN = 60
CHANGES_LEDGER_MAX_BYTES = 5 * 1024 * 1024
CHANGES_LEDGER_SCHEMA = "changes_90d_ledger_v1"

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
    "long_context_surcharge",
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
    "long_context_surcharge": re.compile(
        r"(?:128k|200k|272k|长上下文|超长(?:上下文|输入|请求)?)"
        r"[^。！？!?\n]{0,16}"
        r"(?:翻倍|2\s*倍|双倍|阶梯(?:计费|收费|加价|定价|规则)?|加价|额外(?:计费|收费))",
        re.I,
    ),
}

_LONG_CONTEXT_NEG_RE = re.compile(
    r"不翻倍|不会翻倍|无翻倍|免翻倍"
    r"|无阶梯|无需阶梯|不按阶梯|没有阶梯|免阶梯|取消阶梯|非阶梯"
    r"|不加价|不额外加价|无加价|无需加价|不涨价"
    r"|不额外(?:计费|收费)|无额外(?:计费|收费)|无需额外(?:计费|收费)|免额外(?:计费|收费)"
    r"|不双倍|不按\s*2\s*倍|不\s*2\s*倍"
    r"|阶梯(?:优惠|折扣|返利|返现)",
    re.I,
)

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
                    if code == "long_context_surcharge":
                        local = sent[max(0, m.start() - 16) : min(len(sent), m.end() + 16)]
                        if _LONG_CONTEXT_NEG_RE.search(local):
                            continue
                        clause_start = max(sent.rfind(",", 0, m.start()), sent.rfind("，", 0, m.start())) + 1
                        comma_a = sent.find(",", m.end())
                        comma_b = sent.find("，", m.end())
                        cands = [x for x in (comma_a, comma_b) if x != -1]
                        clause_end = min(cands) if cands else len(sent)
                        if _LONG_CONTEXT_NEG_RE.search(sent[clause_start:clause_end]):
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


def _collect_policy_texts_and_topup_links(
    raw_dir: Path,
    contacts_csv: Path,
    enrichment_file: Path | None = None,
    contacts_json: Path | None = None,
) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    """Single-pass offline collector for policy/notice texts and top_up_link URLs."""
    texts_by_dom: dict[str, list[str]] = {}
    topup_links_by_dom: dict[str, list[str]] = {}

    # 1. data/raw/*.json.gz
    if raw_dir.is_dir():
        from concurrent.futures import ThreadPoolExecutor

        def read_status(name: str):
            return _extract_status_from_raw_gz(Path(name), json.JSONDecoder())

        files = sorted(glob.glob(str(raw_dir / "*.json.gz")))
        with ThreadPoolExecutor(max_workers=8) as pool:
            for start in range(0, len(files), 128):
                for dom, st in pool.map(read_status, files[start:start+128]):
                    if not dom or not st:
                        continue
                    parts = _extract_texts_from_status(st)
                    if parts:
                        texts_by_dom.setdefault(dom, []).extend(parts)
                    tu = st.get("top_up_link")
                    if isinstance(tu, str) and tu.strip():
                        topup_links_by_dom.setdefault(dom, []).append(tu.strip())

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

    # 3. data/station-contacts.json (optional broader notice_excerpt coverage)
    if contacts_json and contacts_json.is_file():
        try:
            cdoc = json.loads(contacts_json.read_text(encoding="utf-8"))
            stations = cdoc.get("stations") if isinstance(cdoc, dict) else None
            if isinstance(stations, dict):
                for raw_dom, rec in stations.items():
                    if not isinstance(rec, dict):
                        continue
                    dom = is_valid_domain(raw_dom)
                    if not dom:
                        continue
                    note = rec.get("notice_excerpt")
                    if isinstance(note, str) and note.strip():
                        texts_by_dom.setdefault(dom, []).append(note.strip())
        except Exception:
            pass

    # 4. data/deep-enrichment.json (optional offline cache of /api/notice, /api/about, homepage)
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
                    tu = rec.get("status_topup_link")
                    if isinstance(tu, str) and tu.strip():
                        topup_links_by_dom.setdefault(dom, []).append(tu.strip())
        except Exception:
            pass

    return texts_by_dom, topup_links_by_dom


def collect_policy_texts(
    raw_dir: Path,
    contacts_csv: Path,
    enrichment_file: Path | None = None,
) -> dict[str, list[str]]:
    """Gather policy-relevant station texts from raw/*.json.gz, contacts CSV, and enrichment."""
    texts_by_dom, _ = _collect_policy_texts_and_topup_links(
        raw_dir, contacts_csv, enrichment_file, contacts_json=None
    )
    return texts_by_dom


# ---------------------------------------------------------------------------
# Dimension 2: Same-owner clusters (`ownerCluster`) — seed + automatic Union-Find
# ---------------------------------------------------------------------------

GENERIC_SHOP_PLATFORMS: frozenset[str] = frozenset({
    # Explicitly excluded generic e-commerce / docs / chat / payment / community platforms
    "taobao.com",
    "tmall.com",
    "jd.com",
    "xianyu.com",
    "github.com",
    "feishu.cn",
    "notion.so",
    "yuque.com",
    "qq.com",
    "weixin.qq.com",
    "stripe.com",
    "paypal.com",
    "alipay.com",
    "t.me",
    "discord.gg",
    "linux.do",
    # Related shorteners, multi-tenant faka/card-shop & shared hosting platforms
    "tb.cn",
    "goofish.com",
    "pinduoduo.com",
    "yangkeduo.com",
    "github.io",
    "gitee.com",
    "gitlab.com",
    "larkoffice.com",
    "notion.site",
    "wechat.com",
    "telegram.me",
    "telegram.org",
    "telegram.dog",
    "discord.com",
    "catfk.com",
    "wzyp.cn",
    "ldxp.cn",
    "16688.com.cn",
    "16688.store",
    "9.plus",
    "68n.cn",
    "ifdian.net",
    "dujiaoka.com",
    "yunmao.com",
    "xunhupay.com",
    "lemonsqueezy.com",
    "gumroad.com",
    "ko-fi.com",
    "patreon.com",
    "buymeacoffee.com",
    "bilibili.com",
    "zhihu.com",
    "xiaohongshu.com",
    "weibo.com",
    "x.com",
    "twitter.com",
    "youtube.com",
    "google.com",
    "cloudflare.com",
    "pages.dev",
    "vercel.app",
    "netlify.app",
    "workers.dev",
    "railway.app",
    "localhost",
})

GENERIC_CONTACT_HANDLES: frozenset[str] = frozenset({
    "admin",
    "support",
    "service",
    "official",
    "contact",
    "channel",
    "group",
    "telegram",
    "joinchat",
    "share",
    "addstickers",
    "proxy",
    "socks",
    "none",
    "null",
    "test",
    "demo",
    "example",
    "username",
    "your_username",
    "botfather",
    "wechat",
    "weixin",
    "customer",
    "kefu",
    "newapi",
    "oneapi",
    "new_api",
    "one_api",
})

_NOTICE_TEMPLATE_RE = re.compile(
    r"欢迎使用\s*(?:new\s*api|one\s*api|voapi|rix\s*api|sub2api)"
    r"|welcome\s+to\s+(?:new\s*api|one\s*api)"
    r"|\bone[- ]?api\b"
    r"|本平台仅(?:作为|供|用于)内部技术研究[、,，]模型接口测试",
    re.I,
)

_QQ_GROUP_RE = re.compile(r"(?<!\d)([1-9]\d{5,11})(?!\d)")
_TG_URL_RE = re.compile(r"(?:https?://)?(?:t\.me|telegram\.me|telegram\.dog)/([^\s?#]+)", re.I)
_WX_PREFIX_RE = re.compile(r"^(?:vx|wx|wechat|微信(?:号)?)\s*[:：]\s*", re.I)
_PLAIN_HANDLE_RE = re.compile(r"^[a-z0-9_+][a-z0-9._+-]{4,48}$")
_PLAIN_WECHAT_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{4,40}$")
_PLACEHOLDER_QQ: frozenset[str] = frozenset({
    "123456",
    "1234567",
    "12345678",
    "123456789",
    "1234567890",
    "654321",
    "888888",
    "666666",
    "999999",
})


def _is_generic_shop_host(host: str) -> bool:
    if host in GENERIC_SHOP_PLATFORMS:
        return True
    for plat in GENERIC_SHOP_PLATFORMS:
        if host.endswith("." + plat):
            return True
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        pass
    return False


def extract_cluster_shop_host(raw_url: Any) -> str | None:
    """Extract normalized non-generic shop/top-up hostname for zero-FP owner clustering."""
    if not isinstance(raw_url, str):
        return None
    u = raw_url.strip()
    if not u.lower().startswith(("http://", "https://")):
        return None
    try:
        parsed = urlsplit(u)
    except Exception:
        return None
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if host.startswith("www.") and host.count(".") >= 2:
        host = host[4:]
    host = is_valid_domain(host)
    if not host or _is_generic_shop_host(host):
        return None
    return host


def extract_cluster_qq_groups(raw: Any) -> list[str]:
    """Extract non-generic 6-12 digit QQ group numbers for owner clustering."""
    text = " ".join(str(x) for x in raw) if isinstance(raw, list) else str(raw or "")
    out: list[str] = []
    seen: set[str] = set()
    for m in _QQ_GROUP_RE.finditer(text):
        num = m.group(1)
        if num in _PLACEHOLDER_QQ or len(set(num)) <= 2:
            continue
        if num not in seen:
            seen.add(num)
            out.append(num)
    return out


def extract_cluster_telegram_ids(raw: Any) -> list[str]:
    """Extract non-generic Telegram channel/group handles (>=5 chars) for owner clustering."""
    items = raw if isinstance(raw, list) else re.split(r"[;,\s|]+", str(raw or ""))
    out: list[str] = []
    seen: set[str] = set()
    for part in items:
        p = str(part or "").strip()
        if not p:
            continue
        m = _TG_URL_RE.search(p)
        if m:
            tok = m.group(1).strip("/").lower()
        elif p.startswith("@"):
            tok = p[1:].strip().lower()
        elif not p.lower().startswith(("http://", "https://")):
            tok = p.lower()
            if not _PLAIN_HANDLE_RE.fullmatch(tok):
                continue
        else:
            continue
        if tok.startswith("s/") and len(tok) >= 7:
            tok = tok[2:]
        if (
            len(tok) < 5
            or tok in GENERIC_CONTACT_HANDLES
            or tok in ("joinchat", "s", "c")
            or len(set(tok)) <= 2
            or ("/" in tok and not tok.startswith("joinchat/"))
            or CPT.SECRET_RE.search(tok)
        ):
            continue
        if tok not in seen:
            seen.add(tok)
            out.append(tok)
    return out


def extract_cluster_wechat_ids(raw: Any) -> list[str]:
    """Extract non-generic WeChat IDs / contact URLs (>=5 chars) for owner clustering."""
    items = raw if isinstance(raw, list) else re.split(r"[;,\s|]+", str(raw or ""))
    out: list[str] = []
    seen: set[str] = set()
    for part in items:
        p = str(part or "").strip()
        if not p or CPT.SECRET_RE.search(p):
            continue
        p = _WX_PREFIX_RE.sub("", p).strip()
        if not p:
            continue
        if p.lower().startswith(("http://", "https://")):
            try:
                sp = urlsplit(p)
                host = (sp.hostname or "").strip().lower()
                path = sp.path.strip("/").lower()
                if host in ("u.wechat.com", "work.weixin.qq.com", "weixin.qq.com") and len(path) >= 8:
                    tok = f"{host}/{path}"
                    if tok not in seen:
                        seen.add(tok)
                        out.append(tok)
            except Exception:
                pass
            continue
        tok = p.lower()
        if (
            len(tok) < 5
            or tok in GENERIC_CONTACT_HANDLES
            or not _PLAIN_WECHAT_RE.fullmatch(tok)
            or len(set(tok)) <= 2
        ):
            continue
        if tok not in seen:
            seen.add(tok)
            out.append(tok)
    return out


def extract_cluster_notice_hashes(texts: Iterable[str]) -> list[str]:
    """Hash cleaned, non-template station notices (len >= 60) for zero-FP clustering."""
    out: list[str] = []
    seen: set[str] = set()
    for raw_t in texts:
        if not isinstance(raw_t, str) or not raw_t.strip():
            continue
        plain = re.sub(r"\s+", " ", _strip_html_keep_breaks(raw_t)).strip()
        if len(plain) < NOTICE_HASH_MIN_LEN:
            continue
        if _NOTICE_TEMPLATE_RE.search(plain):
            continue
        digest = hashlib.sha1(plain.encode("utf-8")).hexdigest()[:16]
        if digest not in seen:
            seen.add(digest)
            out.append(digest)
    return out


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


def _parse_owner_cluster_seeds(
    clusters_csv: Path,
) -> tuple[list[tuple[str, list[str], list[str]]], dict[str, dict[str, bool]]]:
    seed_rows: list[tuple[str, list[str], list[str]]] = []
    policy_flags_by_dom: dict[str, dict[str, bool]] = {}

    if not clusters_csv.is_file():
        return seed_rows, policy_flags_by_dom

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

        if len(doms) < 2:
            continue

        signals = normalize_cluster_signals(row.get("shared_signals"))
        seed_rows.append((cid_raw, doms, signals))

    return seed_rows, policy_flags_by_dom


def load_owner_clusters(
    clusters_csv: Path,
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, bool]], int]:
    """Parse owner-clusters.csv -> (ownerCluster_by_domain, cluster_policy_flags, cluster_count)."""
    seed_rows, policy_flags_by_dom = _parse_owner_cluster_seeds(clusters_csv)
    clusters_by_dom: dict[str, dict[str, Any]] = {}
    for cid_raw, doms, signals in seed_rows:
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

    return clusters_by_dom, policy_flags_by_dom, len(seed_rows)


def build_owner_clusters(
    clusters_csv: Path,
    *,
    contacts_csv: Path | None = None,
    contacts_json: Path | None = None,
    top_up_links: dict[str, list[str]] | None = None,
    texts_by_dom: dict[str, list[str]] | None = None,
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, bool]], int, dict[str, int]]:
    """Incremental Union-Find owner clustering seeded by owner-clusters.csv + zero-FP strong keys."""
    seed_rows, policy_flags_by_dom = _parse_owner_cluster_seeds(clusters_csv)

    parent: dict[str, str] = {}

    def _find(x: str) -> str:
        root = x
        while parent.get(root, root) != root:
            root = parent[root]
        cur = x
        while parent.get(cur, cur) != root:
            nxt = parent[cur]
            parent[cur] = root
            cur = nxt
        return root

    def _union(a: str, b: str) -> None:
        ra, rb = _find(a), _find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    all_nodes: set[str] = set()
    seed_domains: set[str] = set()
    for _, doms, _ in seed_rows:
        all_nodes.update(doms)
        seed_domains.update(doms)
        first = doms[0]
        for other in doms[1:]:
            _union(first, other)

    # Strong zero-FP feature buckets: (signal_code, normalized_key) -> set[domain]
    buckets: dict[tuple[str, str], set[str]] = defaultdict(set)

    # 1. station-contacts.csv
    if contacts_csv and contacts_csv.is_file():
        raw_text = contacts_csv.read_text(encoding="utf-8-sig", errors="replace").replace("\x00", "")
        for row in csv.DictReader(io.StringIO(raw_text)):
            if not isinstance(row, dict):
                continue
            dom = is_valid_domain(row.get("domain"))
            if not dom:
                continue
            for qq in extract_cluster_qq_groups(row.get("qq_groups")):
                buckets[("qq", qq)].add(dom)
            for tg in extract_cluster_telegram_ids(row.get("telegram")):
                buckets[("telegram", tg)].add(dom)
            for wx in extract_cluster_wechat_ids(row.get("wechat")):
                buckets[("wechat", wx)].add(dom)
            for raw_u in re.split(r"[;,\s|]+", str(row.get("shop_urls") or "")):
                host = extract_cluster_shop_host(raw_u)
                if host:
                    buckets[("shop", host)].add(dom)

    # 2. station-contacts.json (broader offline contact corpus when present)
    if contacts_json and contacts_json.is_file():
        try:
            cdoc = json.loads(contacts_json.read_text(encoding="utf-8"))
            stations = cdoc.get("stations") if isinstance(cdoc, dict) else None
            if isinstance(stations, dict):
                for raw_dom, rec in stations.items():
                    dom = is_valid_domain(raw_dom)
                    if not dom or not isinstance(rec, dict):
                        continue
                    for qq in extract_cluster_qq_groups(rec.get("qq_groups")):
                        buckets[("qq", qq)].add(dom)
                    for tg in extract_cluster_telegram_ids(rec.get("telegram")):
                        buckets[("telegram", tg)].add(dom)
                    for wx in extract_cluster_wechat_ids(rec.get("wechat")):
                        buckets[("wechat", wx)].add(dom)
                    shop_list = rec.get("shop_urls")
                    if isinstance(shop_list, list):
                        for raw_u in shop_list:
                            host = extract_cluster_shop_host(raw_u)
                            if host:
                                buckets[("shop", host)].add(dom)
                    elif isinstance(shop_list, str):
                        for raw_u in re.split(r"[;,\s|]+", shop_list):
                            host = extract_cluster_shop_host(raw_u)
                            if host:
                                buckets[("shop", host)].add(dom)
        except Exception:
            pass

    # 3. top_up_link URLs from raw/*.json.gz & deep-enrichment.json
    if top_up_links:
        for raw_dom, urls in top_up_links.items():
            dom = is_valid_domain(raw_dom)
            if not dom:
                continue
            for raw_u in urls:
                host = extract_cluster_shop_host(raw_u)
                if host:
                    buckets[("shop", host)].add(dom)

    # 4. Non-template station notice hashes (len >= 60, cross-site count in 2..30)
    if texts_by_dom:
        for raw_dom, texts in texts_by_dom.items():
            dom = is_valid_domain(raw_dom)
            if not dom:
                continue
            for digest in extract_cluster_notice_hashes(texts):
                buckets[("notice", digest)].add(dom)

    active_dynamic_edges: list[tuple[str, str]] = []  # (signal_code, representative_domain)
    for (sig, _key), dom_set in buckets.items():
        if not (2 <= len(dom_set) <= CLUSTER_MAX_BUCKET_DOMAINS):
            continue
        sorted_doms = sorted(dom_set)
        all_nodes.update(sorted_doms)
        first = sorted_doms[0]
        for other in sorted_doms[1:]:
            _union(first, other)
        active_dynamic_edges.append((sig, first))

    # Group domains by connected component root
    comp_members: dict[str, list[str]] = defaultdict(list)
    for dom in sorted(all_nodes):
        comp_members[_find(dom)].append(dom)

    # Track seed IDs and canonical signals per connected component
    comp_seed_ids: dict[str, list[str]] = defaultdict(list)
    comp_signals: dict[str, set[str]] = defaultdict(set)
    for cid_raw, doms, signals in seed_rows:
        root = _find(doms[0])
        comp_seed_ids[root].append(cid_raw)
        comp_signals[root].update(signals)

    for sig, rep_dom in active_dynamic_edges:
        comp_signals[_find(rep_dom)].add(sig)

    clusters_by_dom: dict[str, dict[str, Any]] = {}
    cluster_count = 0
    dynamic_new_clusters = 0

    for root in sorted(comp_members):
        doms = comp_members[root]
        if len(doms) < 2:
            continue
        cluster_count += 1
        seed_cids = comp_seed_ids.get(root)
        if seed_cids:
            cluster_id = min(seed_cids)
        else:
            cluster_id = "A" + hashlib.sha1("\n".join(doms).encode("utf-8")).hexdigest()[:6]
            dynamic_new_clusters += 1

        sig_set = comp_signals.get(root) or set()
        signals = [c for c in CLUSTER_SIGNAL_ORDER if c in sig_set]
        size = len(doms)
        for d in doms:
            siblings = [other for other in doms if other != d][:MAX_SIBLINGS]
            entry: dict[str, Any] = {
                "clusterId": cluster_id,
                "size": size,
            }
            if signals:
                entry["signals"] = signals
            if siblings:
                entry["siblings"] = siblings
            clusters_by_dom[d] = entry

    meta = {
        "seedClusters": len(seed_rows),
        "seedDomains": len(seed_domains),
        "dynamicNewClusters": dynamic_new_clusters,
    }
    return clusters_by_dom, policy_flags_by_dom, cluster_count, meta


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


def _classify_change_effect(ev_type: str, old: Any = None, new: Any = None) -> str | None:
    if ev_type in ("removed", "model_removed", "remove"):
        return "removed"
    if ev_type in ("price_up", "up", "increase", "hike"):
        return "up"
    if ev_type in ("price_down", "down", "decrease", "drop"):
        return "down"
    if ev_type == "new":
        return None
    cmp_val = _compare_change_price(old, new)
    if cmp_val > 0:
        return "up"
    if cmp_val < 0:
        return "down"
    return None


def _clean_ledger_model(raw: Any) -> str:
    if not isinstance(raw, str):
        return ""
    s = re.sub(r"\s+", " ", raw).strip()
    if not s or len(s) > 96 or CPT.SECRET_RE.search(s):
        return ""
    return s


def _normalize_ledger_entry(
    raw_run_at: Any,
    raw_domain: Any,
    raw_model: Any,
    raw_type: Any,
    raw_effect: Any = None,
    raw_old: Any = None,
    raw_new: Any = None,
) -> tuple[datetime, tuple[str, str, str, str], list[str]] | None:
    dt = _parse_iso_utc(raw_run_at)
    if dt is None:
        return None
    dom = is_valid_domain(raw_domain)
    if not dom:
        return None
    ev_type = re.sub(r"\s+", " ", str(raw_type or "")).strip().lower()[:24]
    if CPT.SECRET_RE.search(ev_type):
        return None
    effect = str(raw_effect or "").strip().lower()
    if effect not in ("up", "down", "removed"):
        effect = _classify_change_effect(ev_type, raw_old, raw_new) or ""
    if effect not in ("up", "down", "removed"):
        return None
    model = _clean_ledger_model(raw_model)
    ts19 = dt.strftime("%Y-%m-%dT%H:%M:%S")
    dedup_key = (ts19, dom, model, ev_type)
    return dt, dedup_key, [ts19, dom, model, ev_type, effect]


def update_changes_90d_ledger(
    changes_path: Path,
    ledger_path: Path | None = None,
    *,
    write_ledger: bool = False,
    generated_at: str | None = None,
    max_bytes: int = CHANGES_LEDGER_MAX_BYTES,
) -> tuple[list[list[str]], int]:
    """Merge existing 90d ledger + current changes.json, dedup, prune >90d, enforce <=5 MiB."""
    merged: dict[tuple[str, str, str, str], tuple[datetime, list[str]]] = {}

    # 1. Read existing persistent ledger (if present)
    if ledger_path and ledger_path.is_file():
        try:
            ldoc = json.loads(ledger_path.read_text(encoding="utf-8"))
        except Exception:
            ldoc = None
        existing_rows = (
            ldoc.get("entries")
            if isinstance(ldoc, dict) and isinstance(ldoc.get("entries"), list)
            else (ldoc if isinstance(ldoc, list) else [])
        )
        for row in existing_rows:
            parsed = None
            if isinstance(row, list) and len(row) >= 5:
                parsed = _normalize_ledger_entry(row[0], row[1], row[2], row[3], raw_effect=row[4])
            elif isinstance(row, dict):
                parsed = _normalize_ledger_entry(
                    row.get("run_at"),
                    row.get("domain"),
                    row.get("model"),
                    row.get("type"),
                    raw_effect=row.get("effect") or row.get("dir"),
                    raw_old=row.get("old"),
                    raw_new=row.get("new"),
                )
            if parsed is not None:
                dt, key, compact = parsed
                merged[key] = (dt, compact)

    # 2. Merge current changes.json
    if changes_path.is_file():
        try:
            raw_changes = json.loads(changes_path.read_text(encoding="utf-8"))
        except Exception:
            raw_changes = None
        items = (
            raw_changes
            if isinstance(raw_changes, list)
            else (
                raw_changes.get("changes")
                if isinstance(raw_changes, dict) and isinstance(raw_changes.get("changes"), list)
                else []
            )
        )
        for item in items:
            if not isinstance(item, dict):
                continue
            parsed = _normalize_ledger_entry(
                item.get("run_at"),
                item.get("domain"),
                item.get("model"),
                item.get("type"),
                raw_old=item.get("old"),
                raw_new=item.get("new"),
            )
            if parsed is not None:
                dt, key, compact = parsed
                merged[key] = (dt, compact)

    if not merged:
        return [], 0

    max_dt = max(dt for dt, _ in merged.values())
    cutoff = max_dt - timedelta(days=90)
    kept_pairs = [(dt, row) for dt, row in merged.values() if dt >= cutoff]
    # Newest first so any emergency byte cap trims oldest entries first
    kept_pairs.sort(key=lambda p: (p[0], p[1][1], p[1][2], p[1][3]), reverse=True)
    entries = [row for _, row in kept_pairs]

    stamp = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    max_run_at = max_dt.strftime("%Y-%m-%dT%H:%M:%SZ")

    def _build_doc(rows: list[list[str]]) -> dict[str, Any]:
        return {
            "schema": CHANGES_LEDGER_SCHEMA,
            "updatedAt": stamp,
            "maxRunAt": max_run_at,
            "windowDays": 90,
            "fields": ["run_at", "domain", "model", "type", "effect"],
            "count": len(rows),
            "entries": rows,
        }

    ledger_doc = _build_doc(entries)
    raw = CPT.checked_json(ledger_doc)
    raw_len = len(raw.encode("utf-8"))

    # Enforce strict <= 5 MiB ceiling by trimming oldest tail entries if needed
    if raw_len > max_bytes and entries:
        lo, hi = 0, len(entries)
        while lo < hi:
            mid = (lo + hi + 1) // 2
            cand_raw = CPT.checked_json(_build_doc(entries[:mid]))
            if len(cand_raw.encode("utf-8")) <= max_bytes:
                lo = mid
            else:
                hi = mid - 1
        entries = entries[:lo]
        ledger_doc = _build_doc(entries)
        raw = CPT.checked_json(ledger_doc)
        raw_len = len(raw.encode("utf-8"))

    if write_ledger and ledger_path is not None:
        write_checked_output(ledger_doc, ledger_path)

    return entries, raw_len


def build_time_of_day(
    timeseries_path: Path,
    changes_path: Path,
    *,
    ledger_path: Path | None = None,
    write_ledger: bool = False,
    generated_at: str | None = None,
) -> tuple[dict[str, dict[str, Any]], int, int]:
    """Compute BJT peak/day/off-peak stability + 90-day price-change counts via persistent ledger."""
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

    # 2. Recent 90-day price hikes / drops / removed models from persistent 90-day ledger
    hikes: Counter[str] = Counter()
    drops: Counter[str] = Counter()
    removed: Counter[str] = Counter()

    ledger_entries, _ = update_changes_90d_ledger(
        changes_path,
        ledger_path,
        write_ledger=write_ledger,
        generated_at=generated_at,
    )
    for row in ledger_entries:
        dom = row[1]
        effect = row[4]
        if effect == "removed":
            removed[dom] += 1
        elif effect == "up":
            hikes[dom] += 1
        elif effect == "down":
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
# Dimension 4: Real capability fingerprints (`capability`) + image truth merge
# ---------------------------------------------------------------------------

_IMAGE_PX_RE = re.compile(r"^\s*(\d{1,5})\s*[xX×*]\s*(\d{1,5})\s*$")


def _clean_short_str(val: Any, max_len: int = 64) -> str | None:
    if not isinstance(val, str):
        return None
    s = re.sub(r"\s+", " ", val).strip()
    if not s or len(s) > max_len or CPT.SECRET_RE.search(s):
        return None
    return s


def _normalize_image_px(raw: Any, rec: dict[str, Any] | None = None) -> str | None:
    if isinstance(raw, str) and not CPT.SECRET_RE.search(raw):
        m = _IMAGE_PX_RE.fullmatch(raw)
        if m:
            w, h = int(m.group(1)), int(m.group(2))
            if 1 <= w <= 65536 and 1 <= h <= 65536:
                return f"{w}x{h}"
    if isinstance(rec, dict):
        for wk, hk in (
            ("actualWidth", "actualHeight"),
            ("actual_width", "actual_height"),
            ("imageWidth", "imageHeight"),
            ("image_width", "image_height"),
            ("width", "height"),
        ):
            wv, hv = rec.get(wk), rec.get(hk)
            if (
                isinstance(wv, int)
                and not isinstance(wv, bool)
                and isinstance(hv, int)
                and not isinstance(hv, bool)
                and 1 <= wv <= 65536
                and 1 <= hv <= 65536
            ):
                return f"{wv}x{hv}"
    return None


def _pick_first_key(raw: dict[str, Any], keys: tuple[str, ...]) -> Any:
    for k in keys:
        if k in raw and raw[k] is not None:
            return raw[k]
    return None


def _normalize_capability_record(raw: dict[str, Any]) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    probed_at = _clean_short_str(raw.get("probedAt") or raw.get("probed_at"), max_len=40)
    image_model = _clean_short_str(
        _pick_first_key(raw, ("imageModel", "image_model")),
        max_len=80,
    )
    if image_model and image_model.lower() == "unknown":
        image_model = None

    model = _clean_short_str(raw.get("model"), max_len=80)
    if not model or model.lower() == "unknown":
        model = image_model
    if not probed_at or not model:
        return None

    out: dict[str, Any] = {
        "probedAt": probed_at,
        "model": model,
    }

    bool_fields: tuple[tuple[str, tuple[str, ...]], ...] = (
        ("modelMatch", ("modelMatch", "model_match")),
        ("toolCallOk", ("toolCallOk", "tool_call_ok")),
        ("promptCacheHit", ("promptCacheHit", "prompt_cache_hit")),
        ("thinkingOk", ("thinkingOk", "thinking_ok")),
        ("billingConsistent", ("billingConsistent", "billing_consistent")),
        ("errorStillCharged", ("errorStillCharged", "error_still_charged")),
        ("concurrencyOk", ("concurrencyOk", "concurrency_ok")),
        ("rateLimited429", ("rateLimited429", "rate_limited_429", "rate_limited429")),
        ("context16kOk", ("context16kOk", "context_16k_ok", "context16k_ok")),
    )
    metric_count = 0
    for camel, aliases in bool_fields:
        v = _pick_first_key(raw, aliases)
        if isinstance(v, bool):
            out[camel] = v
            metric_count += 1

    br_num = _finite_number(_pick_first_key(raw, ("billingRatio", "billing_ratio")))
    if br_num is not None and 0.0 <= br_num <= 10000.0:
        out["billingRatio"] = round(br_num, 4)
        metric_count += 1

    if image_model:
        out["imageModel"] = image_model

    img_px = _normalize_image_px(
        _pick_first_key(raw, ("imageActualPx", "image_actual_px", "actualPx", "actual_px")),
        raw,
    )
    if img_px:
        out["imageActualPx"] = img_px
        metric_count += 1

    img_lat = _finite_number(_pick_first_key(raw, ("imageLatencyMs", "image_latency_ms")))
    if img_lat is not None and 0.0 <= img_lat <= 600_000.0:
        out["imageLatencyMs"] = int(round(img_lat))
        metric_count += 1

    ttft_num = _finite_number(_pick_first_key(raw, ("ttftMs", "ttft_ms")))
    if ttft_num is not None and 0.0 <= ttft_num <= 600_000.0:
        out["ttftMs"] = int(round(ttft_num))
        metric_count += 1

    tps_num = _finite_number(raw.get("tps"))
    if tps_num is not None and 0.0 <= tps_num <= 100_000.0:
        out["tps"] = round(tps_num, 2)
        metric_count += 1

    if metric_count == 0:
        return None

    src = _clean_short_str(raw.get("source"), max_len=48)
    if src:
        out["source"] = src

    return out


def _extract_image_truth_fields(
    raw: dict[str, Any],
    fallback_probed_at: str | None = None,
) -> dict[str, Any] | None:
    """Normalize an image-truth-fingerprints.json station record safely."""
    if not isinstance(raw, dict):
        return None
    img_model = _clean_short_str(
        _pick_first_key(raw, ("imageModel", "image_model", "model")),
        max_len=80,
    )
    if img_model and img_model.lower() == "unknown":
        img_model = None

    img_px = _normalize_image_px(
        _pick_first_key(raw, ("imageActualPx", "image_actual_px", "actualPx", "actual_px")),
        raw,
    )
    img_lat_num = _finite_number(
        _pick_first_key(raw, ("imageLatencyMs", "image_latency_ms", "latencyMs", "latency_ms"))
    )
    img_lat = int(round(img_lat_num)) if (img_lat_num is not None and 0.0 <= img_lat_num <= 600_000.0) else None

    if img_px is None and img_lat is None:
        return None

    probed_at = _clean_short_str(
        raw.get("probedAt") or raw.get("probed_at") or fallback_probed_at,
        max_len=40,
    )
    src = _clean_short_str(raw.get("source"), max_len=48) or "radar_image_probe"

    out: dict[str, Any] = {}
    if probed_at:
        out["probedAt"] = probed_at
    if img_model:
        out["imageModel"] = img_model
    if img_px:
        out["imageActualPx"] = img_px
    if img_lat is not None:
        out["imageLatencyMs"] = img_lat
    if src:
        out["source"] = src

    # Pass through optional billing signals if reported on an image probe
    br_num = _finite_number(_pick_first_key(raw, ("billingRatio", "billing_ratio")))
    if br_num is not None and 0.0 <= br_num <= 10000.0:
        out["billingRatio"] = round(br_num, 4)
    bc = _pick_first_key(raw, ("billingConsistent", "billing_consistent"))
    if isinstance(bc, bool):
        out["billingConsistent"] = bc
    esc = _pick_first_key(raw, ("errorStillCharged", "error_still_charged"))
    if isinstance(esc, bool):
        out["errorStillCharged"] = esc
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
    image_truth_path: Path | None = None,
) -> tuple[dict[str, dict[str, Any]], int, int]:
    """Build capability map: capability-fingerprints.json + image-truth-fingerprints.json + verifications fallback."""
    by_dom: dict[str, dict[str, Any]] = {}
    from_fingerprints = 0
    from_verifications = 0

    # 1. Primary: data/ops/capability-fingerprints.json (zero-cash text/billing/concurrency probe)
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

    # 2. Fallback: data/verifications/latest.json (only for domains not already probed by capability-fingerprints)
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

    # 3. Merge data/ops/image-truth-fingerprints.json (handles both merged text+image and image-only stations)
    resolved_img_path = (
        image_truth_path
        if image_truth_path is not None
        else (capability_path.parent / "image-truth-fingerprints.json")
    )
    if resolved_img_path.is_file():
        try:
            idoc = json.loads(resolved_img_path.read_text(encoding="utf-8"))
        except Exception:
            idoc = None
        if isinstance(idoc, dict):
            fallback_ts = _clean_short_str(idoc.get("generatedAt") or idoc.get("generated_at"), max_len=40)
            mapping = idoc.get("byDomain") if isinstance(idoc.get("byDomain"), dict) else idoc.get("stations")
            if isinstance(mapping, dict):
                for raw_dom, rec in mapping.items():
                    dom = is_valid_domain(raw_dom)
                    if not dom or not isinstance(rec, dict):
                        continue
                    img_fields = _extract_image_truth_fields(rec, fallback_probed_at=fallback_ts)
                    if not img_fields:
                        continue
                    existing = by_dom.get(dom)
                    if existing is not None:
                        merged = dict(existing)
                        for key in ("imageModel", "imageActualPx", "imageLatencyMs"):
                            if key in img_fields:
                                merged[key] = img_fields[key]
                        for key in ("billingRatio", "billingConsistent", "errorStillCharged"):
                            if key in img_fields and key not in merged:
                                merged[key] = img_fields[key]
                        by_dom[dom] = merged
                    else:
                        # Image-only station: requires probedAt + imageModel to satisfy StationCapabilityFingerprintSchema
                        probed_at = img_fields.get("probedAt")
                        img_model = img_fields.get("imageModel")
                        if not probed_at or not img_model:
                            continue
                        img_only: dict[str, Any] = {
                            "probedAt": probed_at,
                            "model": img_model,
                            "imageModel": img_model,
                        }
                        if "imageActualPx" in img_fields:
                            img_only["imageActualPx"] = img_fields["imageActualPx"]
                        if "imageLatencyMs" in img_fields:
                            img_only["imageLatencyMs"] = img_fields["imageLatencyMs"]
                        for key in ("billingRatio", "billingConsistent", "errorStillCharged"):
                            if key in img_fields:
                                img_only[key] = img_fields[key]
                        if img_fields.get("source"):
                            img_only["source"] = img_fields["source"]
                        by_dom[dom] = img_only
                        from_fingerprints += 1

    return by_dom, from_fingerprints, from_verifications


# ---------------------------------------------------------------------------
# Full offline aggregation & CLI
# ---------------------------------------------------------------------------

def build_station_intel_dimensions(
    *,
    raw_dir: Path = RAW_DIR,
    contacts_csv: Path = CONTACTS_CSV,
    contacts_json: Path | None = None,
    clusters_csv: Path = CLUSTERS_CSV,
    enrichment_file: Path = ENRICHMENT_FILE,
    timeseries_path: Path = TIMESERIES_FILE,
    changes_path: Path = CHANGES_FILE,
    changes_ledger_path: Path | None = None,
    capability_path: Path = CAPABILITY_FILE,
    image_truth_path: Path | None = None,
    verifications_path: Path = VERIFICATIONS_FILE,
    write_ledger: bool = True,
    generated_at: str | None = None,
) -> dict[str, Any]:
    """Run all 4 offline aggregators and assemble a checked_json-ready document."""
    stamp = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    resolved_contacts_json = (
        contacts_json
        if contacts_json is not None
        else (enrichment_file.parent / "station-contacts.json" if enrichment_file is not None else None)
    )
    resolved_ledger_path = (
        changes_ledger_path
        if changes_ledger_path is not None
        else (CHANGES_LEDGER_FILE if changes_path == CHANGES_FILE else changes_path.parent / "changes-90d-ledger.json")
    )
    resolved_image_truth_path = (
        image_truth_path
        if image_truth_path is not None
        else (capability_path.parent / "image-truth-fingerprints.json")
    )

    # Single-pass read of raw/*.json.gz + contacts + enrichment for both Dim 1 and Dim 2
    policy_texts, top_up_links = _collect_policy_texts_and_topup_links(
        raw_dir,
        contacts_csv,
        enrichment_file,
        contacts_json=resolved_contacts_json,
    )

    # Dim 2: Seed + automatic incremental Union-Find owner clusters (also extracts invoice/agency flags for Dim 1)
    clusters_by_dom, cluster_policy_flags, cluster_count, cluster_meta = build_owner_clusters(
        clusters_csv,
        contacts_csv=contacts_csv,
        contacts_json=resolved_contacts_json,
        top_up_links=top_up_links,
        texts_by_dom=policy_texts,
    )

    # Dim 1: Policy redlines & perks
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

    # Dim 3: Time-of-day stability & 90-day persistent price-change ledger
    tod_by_dom, peak_sampled_domains, price_changes_domains = build_time_of_day(
        timeseries_path,
        changes_path,
        ledger_path=resolved_ledger_path,
        write_ledger=write_ledger,
        generated_at=stamp,
    )

    # Dim 4: Real capability + image-truth fingerprints
    cap_by_dom, cap_from_fp, cap_from_verif = build_capabilities(
        capability_path,
        verifications_path,
        image_truth_path=resolved_image_truth_path,
    )
    cap_from_image = sum(
        1
        for c in cap_by_dom.values()
        if c.get("imageModel") or c.get("imageActualPx") or c.get("imageLatencyMs") is not None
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
            "ownerClusterSeedDomains": cluster_meta["seedDomains"],
            "ownerClusterSeedClusters": cluster_meta["seedClusters"],
            "ownerClusterDynamicNewClusters": cluster_meta["dynamicNewClusters"],
            "timeOfDayDomains": len(tod_by_dom),
            "peakSampledDomains": peak_sampled_domains,
            "priceChangesDomains": price_changes_domains,
            "capabilityDomains": len(cap_by_dom),
            "capabilityFromFingerprints": cap_from_fp,
            "capabilityFromVerifications": cap_from_verif,
            "capabilityFromImageTruth": cap_from_image,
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
    doc = build_station_intel_dimensions(write_ledger=not args.dry_run)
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
        f"ownerCluster={st['ownerClusterDomains']} ({st['ownerClusters']} clusters; "
        f"seed={st['ownerClusterSeedDomains']}/{st['ownerClusterSeedClusters']}, dynamicNew={st['ownerClusterDynamicNewClusters']}) | "
        f"timeOfDay={st['timeOfDayDomains']} (peak>=3={st['peakSampledDomains']}, changes90d={st['priceChangesDomains']}) | "
        f"capability={st['capabilityDomains']} (fingerprints={st['capabilityFromFingerprints']}, "
        f"verif={st['capabilityFromVerifications']}, imageTruth={st['capabilityFromImageTruth']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
