#!/usr/bin/env python3
"""Read-only LLMTest (llmtest.cn) provider attestation harvester (0 paid calls, 0 secrets).

Fetches https://llmtest.cn/sitemaps/providers.xml, extracts every provider host, and parses
each provider page's embedded JSON-LD (schema.org Product + additionalProperty) or HTML /
meta-description fallback text:

    综合置信得分 / 存活天数 / 总检测次数 / 通过次数 / 通过率 / 首次发现时间 / 最近存活时间

Every valid page becomes one verification event via
`verifications.make_event(..., source_type="external_attestation", source_name="llmtest",
tier="external_llmtest")`:

    pass rate >= 70%    -> verified_live
    30% <= rate < 70%   -> suspect
    pass rate < 30%     -> downgraded

Pages without valid detection counts are skipped; nothing is fabricated. By default only
active stations present in `evidence-stations.json` are fetched (`--only-active`), which
shrinks the ~2.1k-page sitemap to ~571 pages and finishes in well under 30 seconds with a
polite 16-worker pool and small per-request spacing. Use `--no-only-active` for the full
sitemap.

LLMTest timestamps have no zone suffix and are stored in UTC (the site's own frontend
appends `Z` before formatting them in Asia/Shanghai), so they are parsed as UTC.

Every emitted JSONL line and the CLI summary are serialized through
`collect_postlogin_telemetry.checked_json` (zero-secret guard).

Usage:
  py -3.12 tools/harvest_llmtest.py --only-active --out-events E:\\tmp-relayprice\\s10-llmtest.jsonl
  py -3.12 tools/harvest_llmtest.py --max-pages 15 --out-events E:\\tmp-relayprice\\s10-llmtest-sample.jsonl
  py -3.12 tools/harvest_llmtest.py --no-only-active --proxy http://127.0.0.1:7890 --workers 16
"""
from __future__ import annotations

import argparse
import html
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import verifications as V  # noqa: E402

BASE_URL = "https://llmtest.cn"
SITEMAP_URL = f"{BASE_URL}/sitemaps/providers.xml"
PROVIDER_URL_TEMPLATE = f"{BASE_URL}/provider/{{host}}"
DEFAULT_ACTIVE_FILE = (
    ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "evidence-stations.json"
)

SOURCE_NAME = "llmtest"
SOURCE_TYPE = "external_attestation"
TIER = "external_llmtest"
DEFAULT_UA = (
    "Mozilla/5.0 (compatible; RelayPriceBot/1.0; +https://agentied.work/about/)"
)
MAX_BODY_BYTES = 600_000

_HOST_RE = re.compile(
    r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
    r"(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})"
)
_SCRIPT_RE = re.compile(r"<script\b([^>]*)>(.*?)</script\s*>", re.S | re.I)
_TYPE_ATTR_RE = re.compile(
    r"""\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))""", re.I
)
_SCRIPT_STYLE_RE = re.compile(
    r"<(?:script|style)\b[^>]*>.*?</(?:script|style)\s*>", re.S | re.I
)
_ANY_TAG_RE = re.compile(r"<[^>]+>")

_HTML_SCORE_RE = re.compile(
    r"综合置信得分\s*[:：]?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*分?"
)
_HTML_DAYS_RE = re.compile(r"(?:已)?存活(?:天数)?\s*[:：]?\s*([0-9][0-9,]*)\s*天?")
_HTML_TOTAL_RE = re.compile(r"总检测次数\s*[:：]?\s*([0-9][0-9,]*)")
_HTML_PASSED_RE = re.compile(r"通过次数\s*[:：]?\s*([0-9][0-9,]*)")
_HTML_HISTORY_RE = re.compile(
    r"(?:历史共\s*)?([0-9][0-9,]*)\s*次检测\s*([0-9][0-9,]*)\s*次通过"
)
_HTML_RATE_RE = re.compile(
    r"通过率\s*[:：]?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*%?"
)
_HTML_FIRST_RE = re.compile(
    r"首次发现(?:时间)?\s*[:：]?\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})"
)
_HTML_LAST_RE = re.compile(
    r"最近存活(?:时间)?\s*[:：]?\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})"
)

_INT_RE = re.compile(r"^[0-9]{1,12}$")
_NUM_RE = re.compile(r"^[0-9]{1,6}(?:\.[0-9]{1,4})?$")
_TS_RE = re.compile(
    r"^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$"
)


# ---------------------------------------------------------------- host / sitemap parsing
def is_valid_host(host: Any) -> bool:
    """Validate a public ASCII domain host (rejects IPs, ports, paths, secrets)."""
    if not isinstance(host, str):
        return False
    h = host.strip().lower()
    if not h:
        return False
    if not _HOST_RE.fullmatch(h):
        return False
    if h.endswith((".local", ".localhost")):
        return False
    return bool(CPT.valid_host(h))


def normalize_host(raw: Any) -> str | None:
    """Normalize an explicit provider URI/host to a lowercase valid host."""
    if raw is None or isinstance(raw, bool):
        return None
    s = str(raw).strip().lower()
    if not s:
        return None
    if "@" in s:
        return None
    if "://" in s:
        try:
            parts = urllib.parse.urlsplit(s)
        except ValueError:
            return None
        if parts.scheme not in ("http", "https"):
            return None
        s = (parts.hostname or "").lower()
    elif any(ch in s for ch in ("/", "\\", "?", "#", ":", " ", "\t", "\n", "\r")):
        return None
    if not is_valid_host(s):
        return None
    return s


def parse_provider_host(loc: str) -> str | None:
    """Extract a validated provider host from a llmtest.cn provider sitemap URL."""
    if not isinstance(loc, str):
        return None
    raw = html.unescape(loc.strip())
    if not raw:
        return None
    try:
        parts = urllib.parse.urlsplit(raw)
    except ValueError:
        return None
    if parts.scheme.lower() not in ("http", "https"):
        return None
    hostname = (parts.hostname or "").lower()
    if hostname not in ("llmtest.cn", "www.llmtest.cn"):
        return None
    try:
        port = parts.port
    except ValueError:
        return None
    if port not in (None, 80, 443):
        return None
    path = urllib.parse.unquote(parts.path or "")
    match = re.fullmatch(r"/provider/([^/]+)/?", path, re.I)
    if not match:
        return None
    host = match.group(1).strip().lower()
    if not is_valid_host(host):
        return None
    return host


def _local_name(tag: Any) -> str:
    text = str(tag or "")
    if "}" in text:
        text = text.rsplit("}", 1)[-1]
    return text.lower()


def parse_sitemap_providers(xml_text: str) -> list[dict[str, str]]:
    """Parse llmtest provider sitemap XML into deduped provider entries.

    Returns `[{"host", "url", "lastmod"}]`. Duplicate URLs for the same host are merged
    keeping the newest `lastmod`. Invalid hosts (IPs, malformed labels, external/non-provider
    URLs) are rejected before any request can be made.
    """
    if not isinstance(xml_text, str):
        return []
    text = xml_text.lstrip("\ufeff").strip()
    if not text:
        return []

    entries: list[tuple[str, str]] = []
    try:
        root = ET.fromstring(text)
        for element in root.iter():
            if _local_name(element.tag) != "url":
                continue
            loc = ""
            lastmod = ""
            for child in element:
                name = _local_name(child.tag)
                if name == "loc":
                    loc = (child.text or "").strip()
                elif name == "lastmod":
                    lastmod = (child.text or "").strip()
            if loc:
                entries.append((loc, lastmod))
    except Exception:  # noqa: BLE001 - malformed XML falls back to strict regex extraction
        entries = []

    if not entries:
        blocks = re.findall(r"<url\b[^>]*>(.*?)</url\s*>", text, re.S | re.I)
        for block in blocks:
            loc_m = re.search(r"<loc>\s*(.*?)\s*</loc>", block, re.S | re.I)
            if not loc_m:
                continue
            lm_m = re.search(r"<lastmod>\s*(.*?)\s*</lastmod>", block, re.S | re.I)
            entries.append(
                (
                    html.unescape(loc_m.group(1).strip()),
                    lm_m.group(1).strip() if lm_m else "",
                )
            )
    if not entries:
        for loc in re.findall(r"<loc>\s*(.*?)\s*</loc>", text, re.S | re.I):
            entries.append((html.unescape(loc.strip()), ""))

    by_host: dict[str, dict[str, str]] = {}
    for loc, lastmod in entries:
        host = parse_provider_host(loc)
        if not host:
            continue
        prev = by_host.get(host)
        if prev is None:
            by_host[host] = {
                "host": host,
                "url": f"{BASE_URL}/provider/{host}",
                "lastmod": lastmod,
            }
        elif lastmod and lastmod > prev.get("lastmod", ""):
            prev["lastmod"] = lastmod
    return list(by_host.values())


# ---------------------------------------------------------------- provider page parsing
def parse_timestamp(raw: Any) -> str | None:
    """Parse an LLMTest timestamp as UTC and return an ISO-8601 UTC string.

    LLMTest stores naive timestamps in UTC; its frontend appends `Z` before converting to
    Asia/Shanghai. Explicit offsets/Z are preserved and normalized to UTC.
    """
    if raw is None or isinstance(raw, bool):
        return None
    s = str(raw).strip()
    if not s:
        return None
    m = _TS_RE.fullmatch(s)
    if not m:
        return None
    date_s, time_s, zone = m.groups()
    base = f"{date_s}T{time_s}"
    if zone is None:
        zone = "+00:00"
    elif zone == "Z":
        zone = "+00:00"
    elif len(zone) == 5 and zone[0] in "+-" and ":" not in zone:
        zone = f"{zone[:3]}:{zone[3:]}"
    try:
        dt = datetime.fromisoformat(base + zone)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat()


def _parse_int(raw: Any, *, minimum: int = 0, maximum: int = 1_000_000_000) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    s = str(raw).strip().replace(",", "")
    if not _INT_RE.fullmatch(s):
        return None
    value = int(s)
    if value < minimum or value > maximum:
        return None
    return value


def _parse_number(
    raw: Any, *, minimum: float = 0.0, maximum: float = 100.0
) -> int | float | None:
    if raw is None or isinstance(raw, bool):
        return None
    s = str(raw).strip().replace(",", "")
    if not _NUM_RE.fullmatch(s):
        return None
    value = float(s)
    if not math.isfinite(value) or value < minimum or value > maximum:
        return None
    return int(value) if value.is_integer() else value


def _parse_pct(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    s = str(raw).strip().replace(",", "")
    if s.endswith("%"):
        s = s[:-1].strip()
    value = _parse_number(s, minimum=0.0, maximum=100.0)
    return float(value) if value is not None else None


def _iter_jsonld_objects(data: Any) -> Iterable[dict[str, Any]]:
    if isinstance(data, dict):
        yield data
        graph = data.get("@graph")
        if isinstance(graph, (list, dict)):
            yield from _iter_jsonld_objects(graph)
    elif isinstance(data, list):
        for item in data:
            yield from _iter_jsonld_objects(item)


def extract_json_ld(html_text: str) -> list[dict[str, Any]]:
    """Extract all JSON-LD objects from a provider page HTML document."""
    if not isinstance(html_text, str) or not html_text:
        return []
    out: list[dict[str, Any]] = []
    for attrs, body in _SCRIPT_RE.findall(html_text):
        m = _TYPE_ATTR_RE.search(attrs or "")
        if not m:
            continue
        script_type = (m.group(1) or m.group(2) or m.group(3) or "").strip().lower()
        if "ld+json" not in script_type:
            continue
        raw = (body or "").strip()
        if not raw:
            continue
        try:
            data = json.loads(raw)
        except ValueError:
            try:
                data = json.loads(html.unescape(raw))
            except ValueError:
                continue
        out.extend(_iter_jsonld_objects(data))
    return out


def _extract_jsonld_fields(html_text: str) -> dict[str, Any]:
    """Pick the JSON-LD object carrying the most provider property values."""
    wanted = (
        "中转站URI",
        "综合置信得分",
        "存活天数",
        "总检测次数",
        "通过次数",
        "通过率",
        "首次发现时间",
        "最近存活时间",
    )
    best: dict[str, Any] = {}
    best_hits = -1
    for obj in extract_json_ld(html_text):
        if not isinstance(obj, dict):
            continue
        props: dict[str, Any] = {}
        if str(obj.get("@type") or "").strip().lower() == "propertyvalue" and obj.get(
            "name"
        ) is not None:
            if obj.get("value") is not None:
                props[str(obj["name"]).strip()] = obj["value"]
        additional = obj.get("additionalProperty")
        if isinstance(additional, dict):
            additional = [additional]
        if isinstance(additional, list):
            for item in additional:
                if not isinstance(item, dict):
                    continue
                name = item.get("name")
                value = item.get("value")
                if name is None or value is None:
                    continue
                name = str(name).strip()
                if name and name not in props:
                    props[name] = value
        rating = obj.get("aggregateRating")
        if isinstance(rating, dict):
            if "综合置信得分" not in props and rating.get("ratingValue") is not None:
                props["综合置信得分"] = rating["ratingValue"]
            if "总检测次数" not in props and rating.get("reviewCount") is not None:
                props["总检测次数"] = rating["reviewCount"]
        if "中转站URI" not in props and obj.get("url") is not None:
            candidate = normalize_host(obj.get("url"))
            if candidate and candidate not in ("llmtest.cn", "www.llmtest.cn"):
                props["中转站URI"] = candidate
        hits = sum(1 for key in wanted if key in props)
        if hits > best_hits:
            best = props
            best_hits = hits
    return best


def _html_fields(html_text: str) -> dict[str, str]:
    """Extract provider fields from meta description / visible HTML text as a fallback."""
    raw = html.unescape(html_text or "")
    plain = _SCRIPT_STYLE_RE.sub(" ", raw)
    plain = _ANY_TAG_RE.sub(" ", plain)
    plain = html.unescape(plain)
    hay = raw + "\n" + re.sub(r"\s+", " ", plain)
    fields: dict[str, str] = {}

    m = _HTML_SCORE_RE.search(hay)
    if m:
        fields["confidence_score"] = m.group(1)
    m = _HTML_DAYS_RE.search(hay)
    if m:
        fields["alive_days"] = m.group(1)
    m = _HTML_TOTAL_RE.search(hay)
    if m:
        fields["total_checks"] = m.group(1)
    m = _HTML_PASSED_RE.search(hay)
    if m:
        fields["pass_count"] = m.group(1)
    if "total_checks" not in fields or "pass_count" not in fields:
        m = _HTML_HISTORY_RE.search(hay)
        if m:
            fields.setdefault("total_checks", m.group(1))
            fields.setdefault("pass_count", m.group(2))
    m = _HTML_RATE_RE.search(hay)
    if m:
        fields["pass_rate_pct"] = m.group(1)
    m = _HTML_FIRST_RE.search(hay)
    if m:
        fields["first_seen"] = m.group(1)
    m = _HTML_LAST_RE.search(hay)
    if m:
        fields["last_alive"] = m.group(1)
    return fields


def verdict_for_rate(pass_rate_pct: float) -> str:
    """Map passive pass rate percentage to honest ledger verdict (>=70 verified_live, else suspect; never downgraded)."""
    rate = float(pass_rate_pct)
    if not math.isfinite(rate):
        raise ValueError("pass_rate_pct must be finite")
    if rate >= 70.0:
        return "verified_live"
    return "suspect"


def parse_provider_page(
    html_text: str, fallback_host: str = ""
) -> dict[str, Any] | None:
    """Parse one provider page into normalized metrics, or None when invalid/incomplete.

    Requires valid detection counts (total >= 1 and 0 <= passed <= total). Missing counts are
    never fabricated. Pass rate is taken from the page when present, otherwise derived from
    passed / total; confidence score, alive days and timestamps are optional.
    """
    if not isinstance(html_text, str) or not html_text.strip():
        return None
    ld = _extract_jsonld_fields(html_text)
    hf = _html_fields(html_text)

    requested = normalize_host(fallback_host) if fallback_host else None
    if fallback_host and requested is None:
        return None
    explicit: str | None = None
    raw_uri = ld.get("中转站URI")
    if raw_uri is not None and str(raw_uri).strip():
        explicit = normalize_host(raw_uri)
        if explicit is None:
            return None
    host = requested or explicit
    if not host:
        return None

    total = _parse_int(ld.get("总检测次数"), minimum=1, maximum=1_000_000_000)
    if total is None:
        total = _parse_int(hf.get("total_checks"), minimum=1, maximum=1_000_000_000)
    if total is None:
        return None
    passed = _parse_int(ld.get("通过次数"), minimum=0, maximum=total)
    if passed is None:
        passed = _parse_int(hf.get("pass_count"), minimum=0, maximum=total)
    if passed is None:
        return None

    page_pct = _parse_pct(ld.get("通过率"))
    if page_pct is None:
        page_pct = _parse_pct(hf.get("pass_rate_pct"))
    pct = float(page_pct) if page_pct is not None else 100.0 * passed / total
    pct = round(pct, 4)
    verdict = verdict_for_rate(pct)

    score = _parse_number(ld.get("综合置信得分"), minimum=0.0, maximum=100.0)
    if score is None:
        score = _parse_number(hf.get("confidence_score"), minimum=0.0, maximum=100.0)
    days = _parse_int(ld.get("存活天数"), minimum=0, maximum=100_000)
    if days is None:
        days = _parse_int(hf.get("alive_days"), minimum=0, maximum=100_000)
    first_seen = parse_timestamp(ld.get("首次发现时间"))
    if first_seen is None:
        first_seen = parse_timestamp(hf.get("first_seen"))
    last_alive = parse_timestamp(ld.get("最近存活时间"))
    if last_alive is None:
        last_alive = parse_timestamp(hf.get("last_alive"))

    return {
        "host": host,
        "confidence_score": score,
        "alive_days": days,
        "total_checks": total,
        "pass_count": passed,
        "pass_rate_pct": pct,
        "pass_rate": round(pct / 100.0, 4),
        "verdict": verdict,
        "first_seen": first_seen,
        "last_alive": last_alive,
        "pass_rate_source": "page" if page_pct is not None else "derived",
    }


def build_event(
    page: dict[str, Any], proof_url: str | None = None
) -> dict[str, Any]:
    """Create one verifications ledger event from a parsed provider page."""
    host = str(page["host"])
    pct = float(page["pass_rate_pct"])
    verdict = verdict_for_rate(pct)
    score = page.get("confidence_score")
    days = page.get("alive_days")
    passed = int(page["pass_count"])
    total = int(page["total_checks"])

    parts: list[str] = []
    if score is not None:
        parts.append(f"综合置信 {score} 分")
    parts.append(f"通过率 {pct:.1f}%（{passed}/{total} 次检测）")
    if days is not None:
        parts.append(f"存活 {days} 天")
    if page.get("last_alive"):
        parts.append(f"最近存活 {page['last_alive']}")
    summary = "LLMTest 置信监控：" + "，".join(parts)

    metrics: dict[str, Any] = {
        "confidence_score": score,
        "alive_days": days,
        "total_checks": total,
        "pass_count": passed,
        "pass_rate": round(pct / 100.0, 4),
        "samples": total,
        "last_alive_at": page.get("last_alive"),
        "first_seen_at": page.get("first_seen"),
    }
    return V.make_event(
        domain=host,
        verdict=verdict,
        source_type=SOURCE_TYPE,
        source_name=SOURCE_NAME,
        verified_at=page.get("last_alive") or None,
        tier=TIER,
        summary=summary,
        metrics=metrics,
        proof_url=proof_url or PROVIDER_URL_TEMPLATE.format(host=host),
    )


# ---------------------------------------------------------------- active filtering / fetch
def load_active_hosts(path: Path | str = DEFAULT_ACTIVE_FILE) -> set[str]:
    """Load active station hosts (exact lowercase keys) from evidence-stations.json."""
    p = Path(path)
    doc = json.loads(p.read_text(encoding="utf-8"))
    nodes: Any = doc
    if isinstance(doc, dict):
        nodes = doc.get("s")
        if nodes is None:
            nodes = doc.get("stations")
        if nodes is None:
            nodes = doc.get("byDomain")
        if nodes is None:
            nodes = doc
    raw_keys: Iterable[Any]
    if isinstance(nodes, dict):
        raw_keys = nodes.keys()
    elif isinstance(nodes, list):
        raw_keys = [
            item.get("domain") if isinstance(item, dict) else item for item in nodes
        ]
    else:
        raw_keys = []
    out: set[str] = set()
    for key in raw_keys:
        host = str(key or "").strip().lower()
        if host:
            out.add(host)
    return out


def select_targets(
    providers: list[dict[str, str]],
    *,
    only_active: bool,
    active_hosts: set[str] | Iterable[str],
    max_pages: int = 0,
) -> list[dict[str, str]]:
    """Filter/dedupe providers to active hosts, sort deterministically and cap page count."""
    active = {str(h).strip().lower() for h in active_hosts if str(h).strip()}
    by_host: dict[str, dict[str, str]] = {}
    for item in providers:
        if not isinstance(item, dict):
            continue
        host = str(item.get("host") or "").strip().lower()
        if not is_valid_host(host):
            continue
        if only_active and host not in active:
            continue
        if host not in by_host:
            by_host[host] = {
                "host": host,
                "url": str(item.get("url") or f"{BASE_URL}/provider/{host}"),
                "lastmod": str(item.get("lastmod") or ""),
            }
    targets = [by_host[h] for h in sorted(by_host)]
    if max_pages and max_pages > 0:
        targets = targets[:max_pages]
    return targets


def normalize_proxy(value: Any) -> str | None:
    s = str(value or "").strip()
    if not s or s.lower() in ("none", "direct", "off"):
        return None
    return s


def build_opener(proxy: str | None = None) -> urllib.request.OpenerDirector:
    """Build one reusable opener; direct mode ignores environment proxies."""
    proxy_url = normalize_proxy(proxy)
    handlers: list[Any] = [
        urllib.request.ProxyHandler(
            {"http": proxy_url, "https": proxy_url} if proxy_url else {}
        )
    ]
    return urllib.request.build_opener(*handlers)


def _retry_after(headers: Any) -> float | None:
    if not headers:
        return None
    raw = headers.get("Retry-After")
    if raw is None:
        return None
    try:
        wait = float(str(raw).strip())
    except ValueError:
        return None
    if not math.isfinite(wait) or wait < 0:
        return None
    return min(10.0, wait)


def fetch_provider_html(
    url: str,
    *,
    timeout: float = 10.0,
    proxy: str | None = None,
    ua: str | None = None,
    retries: int = 2,
    sleep: Callable[[float], None] = time.sleep,
    opener: urllib.request.OpenerDirector | None = None,
) -> tuple[int | None, str, str | None]:
    """Polite read-only GET returning (http_status, text, error_label)."""
    # A shared opener is much faster than rebuilding urllib handlers per request and is
    # safe for concurrent reads (handlers keep no per-request state).
    if opener is None:
        opener = build_opener(proxy)
    headers = {
        "User-Agent": ua or DEFAULT_UA,
        "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.5",
    }
    attempts = max(0, int(retries)) + 1
    last_error = "request_failed"
    for attempt in range(attempts):
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with opener.open(req, timeout=timeout) as resp:
                body = resp.read(MAX_BODY_BYTES)
                text = body.decode("utf-8", "replace")
                return int(getattr(resp, "status", 200) or 200), text, None
        except urllib.error.HTTPError as exc:
            code = int(exc.code)
            last_error = f"HTTP {code}"
            try:
                exc.close()
            except Exception:  # noqa: BLE001
                pass
            if code in (429, 500, 502, 503, 504) and attempt < attempts - 1:
                wait = _retry_after(getattr(exc, "headers", None))
                sleep(min(10.0, wait if wait is not None else float(attempt + 1)))
                continue
            return code, "", last_error
        except Exception as exc:  # noqa: BLE001 - transport failures are recorded, not fatal
            last_error = type(exc).__name__
            if attempt < attempts - 1:
                sleep(0.5 * float(attempt + 1))
                continue
            return None, "", last_error
    return None, "", last_error


# ---------------------------------------------------------------- harvesting / output
def harvest_targets(
    targets: list[dict[str, str]],
    *,
    fetcher: Callable[[str], tuple[int | None, str, str | None]],
    workers: int = 16,
    delay: float = 0.15,
    sleep: Callable[[float], None] = time.sleep,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Fetch and parse targets concurrently, returning (events, stats)."""
    stats: dict[str, Any] = {
        "targets": len(targets),
        "attempted": 0,
        "http_200": 0,
        "parsed_pages": 0,
        "events": 0,
        "failed": 0,
        "http_errors": 0,
        "transport_errors": 0,
        "skipped_unparsed": 0,
        "duplicate_events": 0,
    }
    if not targets:
        stats["workers"] = 0
        return [], stats

    worker_count = max(1, min(int(workers or 1), len(targets)))
    stats["workers"] = worker_count

    def run_one(item: dict[str, str]) -> dict[str, Any]:
        host = str(item.get("host") or "")
        url = str(item.get("url") or PROVIDER_URL_TEMPLATE.format(host=host))
        if delay > 0:
            sleep(delay)
        try:
            status, text, error = fetcher(url)
        except Exception as exc:  # noqa: BLE001
            return {
                "host": host,
                "status": None,
                "kind": "transport_error",
                "event": None,
            }
        if status != 200 or not text:
            kind = "http_error" if status is not None and status != 200 else "transport_error"
            return {"host": host, "status": status, "kind": kind, "event": None}
        page = parse_provider_page(text, fallback_host=host)
        if page is None:
            return {"host": host, "status": status, "kind": "unparsed", "event": None}
        try:
            event = build_event(
                page, proof_url=url
            )
        except Exception:  # noqa: BLE001 - invalid parsed fields never crash the batch
            return {"host": host, "status": status, "kind": "unparsed", "event": None}
        return {"host": host, "status": status, "kind": "ok", "event": event}

    results: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=worker_count) as pool:
        futures = [pool.submit(run_one, item) for item in targets]
        for future in as_completed(futures):
            try:
                results.append(future.result())
            except Exception:  # noqa: BLE001
                results.append(
                    {"host": "", "status": None, "kind": "transport_error", "event": None}
                )
    results.sort(key=lambda r: str(r.get("host") or ""))

    events: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for result in results:
        stats["attempted"] += 1
        status = result.get("status")
        if status == 200:
            stats["http_200"] += 1
        kind = result.get("kind")
        if kind == "http_error":
            stats["failed"] += 1
            stats["http_errors"] += 1
            continue
        if kind == "transport_error":
            stats["failed"] += 1
            stats["transport_errors"] += 1
            continue
        if kind == "unparsed":
            stats["skipped_unparsed"] += 1
            continue
        event = result.get("event")
        if not isinstance(event, dict):
            stats["skipped_unparsed"] += 1
            continue
        stats["parsed_pages"] += 1
        event_id = str(event.get("event_id") or "")
        if not event_id or event_id in seen_ids:
            stats["duplicate_events"] += 1
            continue
        seen_ids.add(event_id)
        events.append(event)
    stats["events"] = len(events)
    return events, stats


def validated_events(
    events: Iterable[dict[str, Any]],
) -> tuple[list[str], int]:
    """Serialize events through checked_json, dropping any that fail the zero-secret guard."""
    lines: list[str] = []
    blocked = 0
    for event in events:
        try:
            lines.append(CPT.checked_json(event))
        except (ValueError, TypeError):
            blocked += 1
    return lines, blocked


def write_lines(path: Path | str, lines: Iterable[str]) -> int:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with p.open("w", encoding="utf-8", newline="\n") as fh:
        for line in lines:
            fh.write(line + "\n")
            count += 1
    return count


def write_events(
    path: Path | str, events: Iterable[dict[str, Any]]
) -> tuple[int, int]:
    """Validate and write JSONL events; returns (written, blocked)."""
    lines, blocked = validated_events(events)
    write_lines(path, lines)
    return len(lines), blocked


def default_user_agent() -> str:
    try:
        cfg = V.R.load_config()
        ua = str(cfg.get("user_agent") or "").strip()
        if ua:
            return ua
    except Exception:  # noqa: BLE001
        pass
    return DEFAULT_UA


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description=(
            "Read-only LLMTest (llmtest.cn) provider attestation harvester "
            "(0 paid calls, 0 keys, checked_json output)"
        )
    )
    ap.add_argument("--sitemap", default=SITEMAP_URL, help="Provider sitemap URL")
    ap.add_argument(
        "--only-active",
        action=argparse.BooleanOptionalAction,
        default=True,
        help=(
            "Only harvest hosts present in evidence-stations.json (default: enabled; "
            "use --no-only-active for the full sitemap)"
        ),
    )
    ap.add_argument(
        "--active-file",
        type=Path,
        default=DEFAULT_ACTIVE_FILE,
        help="evidence-stations.json path used by --only-active",
    )
    ap.add_argument(
        "--max-pages",
        type=int,
        default=0,
        help="Maximum provider pages to fetch after filtering (0 = all)",
    )
    ap.add_argument("--workers", type=int, default=16, help="Concurrent workers")
    ap.add_argument("--timeout", type=float, default=10.0, help="Per-request timeout (s)")
    ap.add_argument(
        "--proxy",
        default=os.environ.get("RP_SWEEP_PROXY", ""),
        help="Optional HTTP proxy, e.g. http://127.0.0.1:7890 (empty = direct)",
    )
    ap.add_argument(
        "--delay",
        type=float,
        default=0.15,
        help="Polite per-worker pause before each provider request (s)",
    )
    ap.add_argument(
        "--out-events",
        type=Path,
        default=None,
        help="Write checked_json JSONL verification events to this path",
    )
    ap.add_argument("--user-agent", default=None, help="Override User-Agent")
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    ua = args.user_agent or default_user_agent()
    proxy = normalize_proxy(args.proxy)
    opener = build_opener(proxy)
    t0 = time.time()

    active_hosts: set[str] = set()
    if args.only_active:
        try:
            active_hosts = load_active_hosts(args.active_file)
        except Exception:  # noqa: BLE001
            print(
                CPT.checked_json(
                    {"ok": False, "stage": "active_file", "error": "unreadable"}
                )
            )
            return 1

    status, sitemap_xml, _error = fetch_provider_html(
        args.sitemap, timeout=args.timeout, proxy=proxy, ua=ua, opener=opener
    )
    if status != 200 or not sitemap_xml:
        print(
            CPT.checked_json(
                {
                    "ok": False,
                    "stage": "sitemap",
                    "http": status,
                    "error": "http_error" if status else "transport_error",
                }
            )
        )
        return 1

    providers = parse_sitemap_providers(sitemap_xml)
    targets = select_targets(
        providers,
        only_active=bool(args.only_active),
        active_hosts=active_hosts,
        max_pages=args.max_pages,
    )

    def fetcher(url: str) -> tuple[int | None, str, str | None]:
        return fetch_provider_html(
            url, timeout=args.timeout, proxy=proxy, ua=ua, opener=opener
        )

    events, stats = harvest_targets(
        targets, fetcher=fetcher, workers=args.workers, delay=args.delay
    )
    lines, blocked = validated_events(events)
    written = write_lines(args.out_events, lines) if args.out_events else 0

    summary: dict[str, Any] = {
        "ok": True,
        "source": SOURCE_NAME,
        "sitemap_providers": len(providers),
        "only_active": bool(args.only_active),
        "max_pages": int(args.max_pages or 0),
        "validated_events": len(lines),
        "blocked_secrets": blocked,
        "written_events": written,
        "elapsed_s": round(time.time() - t0, 2),
    }
    summary.update(stats)
    print(CPT.checked_json(summary))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
