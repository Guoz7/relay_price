"""Zero-cost, read-only stability harvesters for external monitoring sources.

Covers three public, no-login, no-key endpoints:

* ``ztest.ai``       -> model-level ranking pages (uptime_7d / latency / score) as verification events.
* ``helpaio.com``    -> model-level bench results + station availability (pass_rate / tps / uptime_24h / samples).
* ``zuiquanapi.com`` -> large-scale station-level monitor status (station_external ONLY, never model events).

All outputs are serialized through ``collect_postlogin_telemetry.checked_json`` so no secret-like
token can leak into generated JSON/JSONL.  Nothing is signed in, paid, or written unless the caller
passes ``--out-events`` / ``--out-monitors``.

Usage:
  py -3.12 tools/harvest_external_monitors.py --only ztest --out-events E:/tmp/events.jsonl
  py -3.12 tools/harvest_external_monitors.py --only zuiquanapi --out-monitors E:/tmp/monitors.json
  py -3.12 tools/harvest_external_monitors.py --only all --timeout 12 --proxy http://127.0.0.1:7890
"""
from __future__ import annotations

import argparse
import html
import json
import math
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import pricing as P  # noqa: E402
import refresh as R  # noqa: E402
import verifications as V  # noqa: E402

ZTEST_BASE = "https://ztest.ai"
ZTEST_RANKINGS_URL = f"{ZTEST_BASE}/rankings"
ZTEST_SITES_URL = f"{ZTEST_BASE}/sites"

HELPAIO_BASE = "https://helpaio.com"
HELPAIO_AVAILABILITY_URL = f"{HELPAIO_BASE}/transit/availability"
HELPAIO_BENCH_URL = f"{HELPAIO_BASE}/transit/bench"

ZUIQUAN_BASE = "https://zuiquanapi.com"
ZUIQUAN_BOOTSTRAP_URL = f"{ZUIQUAN_BASE}/api/bootstrap"
ZUIQUAN_HOME_URL = f"{ZUIQUAN_BASE}/"
ZUIQUAN_SEARCH_URL = f"{ZUIQUAN_BASE}/api/search?page={{page}}&limit=100"

DEFAULT_UA = "Mozilla/5.0 (compatible; RelayPriceBot/1.0; +https://agentied.work)"
MAX_BYTES = 12_000_000
EVENT_KEYS = {
    "event_id", "domain", "model", "group", "verdict", "source_type", "source_name",
    "verified_at", "tier", "summary", "metrics", "proof_url",
}


class HarvestError(RuntimeError):
    """Raised when a source endpoint fails before any useful payload can be parsed."""

    def __init__(self, message: str, http_code: int | None = None):
        super().__init__(message)
        self.http_code = http_code


# ------------------------------------------------------------------ generic helpers
def default_ua() -> str:
    try:
        cfg = R.load_config()
        ua = str(cfg.get("user_agent") or "").strip()
        if ua:
            return ua
    except Exception:  # noqa: BLE001
        pass
    return DEFAULT_UA


def safe_error(exc: BaseException) -> str:
    text = f"{type(exc).__name__}: {exc}"[:180].replace("\r", " ").replace("\n", " ")
    if CPT.SECRET_RE.search(text):
        return type(exc).__name__
    return text


def _num(value: Any, lo: float | None = None, hi: float | None = None) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        f = float(value)
    elif isinstance(value, str):
        s = value.strip().replace(",", "")
        if not s or not re.fullmatch(r"-?\d+(?:\.\d+)?", s):
            return None
        f = float(s)
    else:
        return None
    if not math.isfinite(f):
        return None
    if lo is not None and f < lo:
        return None
    if hi is not None and f > hi:
        return None
    return f


def _int(value: Any, lo: int | None = None, hi: int | None = None) -> int | None:
    f = _num(value)
    if f is None or abs(f - round(f)) > 1e-9:
        return None
    i = int(round(f))
    if lo is not None and i < lo:
        return None
    if hi is not None and i > hi:
        return None
    return i


def _bool_flag(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if value in (0, 1):
            return bool(value)
        return None
    if isinstance(value, str):
        s = value.strip().lower()
        if s in ("true", "1", "yes", "online"):
            return True
        if s in ("false", "0", "no", "offline"):
            return False
    return None


def _iso_or_none(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    s = value.strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat()


def _iso_from_epoch_ms(value: Any) -> str | None:
    ms = _num(value, 0, 4_102_444_800_000)
    if ms is None:
        return None
    try:
        return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).replace(microsecond=0).isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def _iso_from_cn_local(value: str) -> str | None:
    """Parse ``YYYY-MM-DD HH:MM`` reported on ztest.ai (Asia/Shanghai) into UTC ISO."""
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})", value or "")
    if not m:
        return None
    try:
        dt = datetime(*(int(x) for x in m.groups()), tzinfo=timezone(timedelta(hours=8)))
    except ValueError:
        return None
    return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat()


def valid_domain(raw: Any) -> str:
    if not isinstance(raw, str) or not raw.strip():
        return ""
    dom = V.norm_domain(raw.strip())
    if not dom or not V._is_valid_host(dom):
        return ""
    # Strict output hygiene: CPT.checked_json rejects any string matching SECRET_RE
    # (e.g. real domains such as ``api.sk-buy.com`` trip the ``sk-[a-z0-9]`` rule).
    if CPT.SECRET_RE.search(dom):
        return ""
    return dom


def _safe_event(ev: dict[str, Any]) -> dict[str, Any] | None:
    """Drop an event if any field would fail the strict checked_json output guard."""
    try:
        CPT.checked_json(ev)
    except ValueError:
        return None
    return ev


def _strip_tags(fragment: str) -> str:
    text = re.sub(r"<script.*?</script>|<style.*?</style>", " ", fragment or "", flags=re.S | re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def _next_flight_text(page_html: str) -> str:
    """Decode Next.js ``self.__next_f.push([1,"..."])`` flight chunks into searchable text."""
    chunks: list[str] = []
    seen: set[str] = set()
    pattern = re.compile(r'self\.__next_f\.push\(\[1,\s*("(?:\\.|[^"\\])*")\s*\]\)', re.S)
    for m in pattern.finditer(page_html or ""):
        quoted = m.group(1)
        if quoted in seen:
            continue
        seen.add(quoted)
        try:
            chunks.append(json.loads(quoted))
        except ValueError:
            continue
    return "\n".join(chunks)


def _slice_json_at(text: str, start: int) -> str | None:
    """Return the balanced JSON object/array starting at ``start`` (string-aware)."""
    if start < 0 or start >= len(text) or text[start] not in "[{":
        return None
    opener = text[start]
    closer = "]" if opener == "[" else "}"
    depth = 0
    in_str = False
    esc = False
    for idx in range(start, len(text)):
        ch = text[idx]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == opener:
            depth += 1
        elif ch == closer:
            depth -= 1
            if depth == 0:
                return text[start:idx + 1]
    return None


def _iter_json_after_key(text: str, key: str, expect: type) -> list[Any]:
    """Yield decoded JSON values assigned to ``"key":`` inside mixed RSC/flight text."""
    out: list[Any] = []
    pattern = re.compile(r'"' + re.escape(key) + r'"\s*:\s*(?=[\[{])')
    for m in pattern.finditer(text or ""):
        start = m.end()
        if start >= len(text) or text[start] not in "[{":
            continue
        raw = _slice_json_at(text, start)
        if not raw:
            continue
        try:
            value = json.loads(raw)
        except ValueError:
            continue
        if isinstance(value, expect):
            out.append(value)
    return out


# ------------------------------------------------------------------ HTTP
def http_get(
    url: str,
    ua: str,
    timeout: float,
    proxy: str | None = None,
    *,
    accept: str = "text/html,application/json;q=0.9,*/*;q=0.8",
    max_bytes: int = MAX_BYTES,
) -> tuple[int | None, bytes, str | None]:
    headers = {
        "User-Agent": ua,
        "Accept": accept,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
    }
    req = urllib.request.Request(url, headers=headers)
    handlers: list[urllib.request.BaseHandler] = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    handlers.append(urllib.request.HTTPSHandler(context=ssl.create_default_context()))
    opener = urllib.request.build_opener(*handlers)
    try:
        deadline = time.time() + max(timeout * 4.0, timeout + 8.0)
        with opener.open(req, timeout=timeout) as resp:
            chunks: list[bytes] = []
            size = 0
            while True:
                if time.time() > deadline:
                    return resp.status, b"", "download_timeout"
                block = resp.read(65536)
                if not block:
                    break
                chunks.append(block)
                size += len(block)
                if size > max_bytes:
                    return resp.status, b"", "response_too_large"
            return resp.status, b"".join(chunks), None
    except urllib.error.HTTPError as exc:
        try:
            exc.read(65536)
        except Exception:  # noqa: BLE001
            pass
        return exc.code, b"", f"HTTP {exc.code}"
    except Exception as exc:  # noqa: BLE001
        return None, b"", safe_error(exc)


def fetch_retry(
    url: str,
    ua: str,
    timeout: float,
    proxy: str | None = None,
    *,
    accept: str = "text/html,application/json;q=0.9,*/*;q=0.8",
    retries: int = 1,
) -> tuple[int | None, bytes, str | None]:
    """Idempotent GET retry: only network/5xx errors are retried, never 4xx."""
    code: int | None = None
    body = b""
    err: str | None = None
    for attempt in range(retries + 1):
        code, body, err = http_get(url, ua, timeout, proxy, accept=accept)
        if code == 200 and body:
            return code, body, None
        if code is not None and 400 <= code < 500:
            return code, body, err or f"HTTP {code}"
        if attempt < retries:
            time.sleep(0.4)
    return code, body, err or (f"HTTP {code}" if code is not None else "request_failed")


def _decode_body(body: bytes) -> str:
    return body.decode("utf-8", errors="replace")


# ------------------------------------------------------------------ ztest.ai
def parse_ztest_sites(page_html: str) -> dict[str, str]:
    """Parse ``/sites`` rows into ``{slug: domain}``; invalid hosts are dropped."""
    mapping: dict[str, str] = {}
    for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", page_html or "", re.S | re.I):
        link = re.search(r'<a\b[^>]*href="/site/([^"?#/]+)"[^>]*>', row, re.I)
        if not link:
            continue
        slug = html.unescape(link.group(1)).strip().lower()
        if not slug or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,80}", slug):
            continue
        small = re.search(r"<small\b[^>]*>(.*?)</small>", row, re.S | re.I)
        if not small:
            continue
        text = _strip_tags(small.group(1))
        candidate = re.split(r"[·|•]", text, maxsplit=1)[0].strip()
        dom = valid_domain(candidate)
        if not dom:
            host_match = re.search(r"([a-z0-9][a-z0-9.-]*\.[a-z]{2,24})", text.lower())
            dom = valid_domain(host_match.group(1)) if host_match else ""
        if dom and slug not in mapping:
            mapping[slug] = dom
    return mapping


def parse_ztest_rankings_links(page_html: str) -> list[str]:
    """Extract unique model ranking slugs from ``/rankings``."""
    out: list[str] = []
    seen: set[str] = set()
    for raw in re.findall(r'href="/rankings/([^"?#/]+)/?"', page_html or "", re.I):
        slug = html.unescape(urllib.parse.unquote(raw)).strip().lower()
        if not slug or slug in seen:
            continue
        if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,80}", slug):
            continue
        seen.add(slug)
        out.append(slug)
    return out


def _ztest_domain_from_detail(detail_html: str) -> str:
    candidates: list[str] = []
    for raw in re.findall(r'data-copy="([^"]+)"', detail_html or "", re.I):
        candidates.append(html.unescape(raw))
    for raw in re.findall(r"<code\b[^>]*>(.*?)</code>", detail_html or "", re.S | re.I):
        candidates.append(html.unescape(re.sub(r"<[^>]+>", "", raw)))
    for cand in candidates:
        cand = cand.strip()
        if cand.lower().startswith(("http://", "https://")):
            dom = valid_domain(cand)
            if dom:
                return dom
    return ""


def _ztest_ts_from_detail(detail_html: str) -> str | None:
    text = _strip_tags(detail_html)
    m = re.search(r"最近检查\s*(\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2})", text)
    return _iso_from_cn_local(m.group(1)) if m else None


def _ztest_latency_ms(raw_value: str, unit: str) -> int | None:
    val = _num(raw_value, 0, 86_400)
    if val is None:
        return None
    ms = val * 1000.0 if unit.lower() == "s" else val
    if ms < 0 or ms > 86_400_000:
        return None
    return int(round(ms))


def parse_ztest_ranking_html(
    page_html: str,
    model: str,
    sites_map: dict[str, str] | None = None,
    observed_at: str = "",
    proof_url: str = "",
) -> list[dict[str, Any]]:
    """Parse one ztest.ai SSR ranking board into strict external_attestation events."""
    sites = sites_map or {}
    canonical_model = P.canonical_model(model) if model else ""
    if not canonical_model:
        return []
    fallback_ts = V.norm_iso(observed_at or R.now_iso())
    proof = proof_url or f"{ZTEST_BASE}/rankings/{urllib.parse.quote(model.strip().lower())}/"

    rows_raw = list(re.finditer(r"<tr\b([^>]*)>(.*?)</tr>", page_html or "", re.S | re.I))
    events: list[dict[str, Any]] = []
    for idx, match in enumerate(rows_raw):
        attrs, inner = match.group(1), match.group(2)
        cls_match = re.search(r'class="([^"]*)"', attrs, re.I)
        classes = set((cls_match.group(1) if cls_match else "").split())
        if "board-row" not in classes:
            continue

        detail = ""
        if idx + 1 < len(rows_raw):
            nxt = rows_raw[idx + 1]
            nxt_cls = re.search(r'class="([^"]*)"', nxt.group(1), re.I)
            if "board-detail" in set((nxt_cls.group(1) if nxt_cls else "").split()):
                detail = nxt.group(2)
        detail_text = _strip_tags(detail)

        dom = _ztest_domain_from_detail(detail)
        slug_m = re.search(r'href="/site/([^"?#/]+)"', inner, re.I)
        slug = html.unescape(slug_m.group(1)).strip().lower() if slug_m else ""
        if not dom and slug:
            dom = valid_domain(sites.get(slug, ""))
        if not dom:
            continue

        group_m = re.search(
            r'<small\b[^>]*class="[^"]*\bprovider-group\b[^"]*"[^>]*>(.*?)</small>',
            inner, re.S | re.I,
        )
        group = _strip_tags(group_m.group(1))[:120] if group_m else ""
        if group and CPT.SECRET_RE.search(group):
            group = ""

        score_m = re.search(
            r'<span\b[^>]*class="[^"]*\bauth\b[^"]*"[^>]*>\s*([\d.]+)\s*</span>',
            inner, re.S | re.I,
        )
        score = _num(score_m.group(1), 0, 1000) if score_m else None

        uptime_7d = None
        u7_m = re.search(
            r'<small\b[^>]*class="[^"]*\bsub\b[^"]*"[^>]*>\s*7\s*天\s*([\d.]+)\s*%',
            inner, re.S | re.I,
        )
        if u7_m:
            uptime_7d = _num(u7_m.group(1), 0, 100)
        if uptime_7d is None:
            u7d_m = re.search(r"7\s*天在线率\s*([\d.]+)\s*%", detail_text)
            if u7d_m:
                uptime_7d = _num(u7d_m.group(1), 0, 100)

        uptime_24h = None
        up_cell_m = re.search(
            r'<td\b[^>]*class="[^"]*\bup-col\b[^"]*"[^>]*>(.*?)</td>', inner, re.S | re.I,
        )
        if up_cell_m:
            up_text = _strip_tags(up_cell_m.group(1))
            u24_m = re.search(r"([\d.]+)\s*%", up_text)
            if u24_m:
                uptime_24h = _num(u24_m.group(1), 0, 100)

        latency_ms = None
        lat_m = re.search(
            r'<span\b[^>]*class="[^"]*\bmetric\b[^"]*"[^>]*>\s*([\d.]+)\s*(ms|s)\s*</span>',
            inner, re.S | re.I,
        )
        if lat_m:
            latency_ms = _ztest_latency_ms(lat_m.group(1), lat_m.group(2))
        p95_ms = None
        p95_m = re.search(r"慢时延迟（P95）\s*([\d.]+)\s*(ms|s)", detail_text)
        if p95_m:
            p95_ms = _ztest_latency_ms(p95_m.group(1), p95_m.group(2))
        samples_24h = None
        smp_m = re.search(r"24\s*小时\s*(\d+)\s*次有效检查", detail_text)
        if smp_m:
            samples_24h = _int(smp_m.group(1), 0, 1_000_000)

        if uptime_7d is None and latency_ms is None and score is None:
            continue

        ts = _ztest_ts_from_detail(detail) or fallback_ts
        bits: list[str] = []
        if uptime_7d is not None:
            bits.append(f"7天在线率 {uptime_7d:.1f}%")
        if latency_ms is not None:
            bits.append(f"延迟 {latency_ms}ms")
        if score is not None:
            bits.append(f"评分 {score:g}")
        summary = f"Ztest 模型榜实测（{canonical_model}）：" + "，".join(bits)

        metrics: dict[str, Any] = {
            "uptime_7d": round(uptime_7d, 2) if uptime_7d is not None else None,
            "uptime_24h": round(uptime_24h, 2) if uptime_24h is not None else None,
            "latency_ms": latency_ms,
            "p95_latency_ms": p95_ms,
            "score": round(score, 2) if score is not None else None,
            "samples_24h": samples_24h,
        }
        try:
            ev = V.make_event(
                domain=dom,
                model=canonical_model,
                group=group,
                verdict="verified_live",
                source_type="external_attestation",
                source_name="ztest",
                verified_at=ts,
                tier="external_ztest",
                summary=summary,
                metrics={k: v for k, v in metrics.items() if v is not None},
                proof_url=proof,
            )
        except ValueError:
            continue
        safe_ev = _safe_event(ev)
        if safe_ev is not None:
            events.append(safe_ev)
    return events


def harvest_ztest(
    ua: str,
    *,
    timeout: float = 12.0,
    proxy: str | None = None,
    max_models: int = 0,
    workers: int = 6,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "source": "ztest", "ok": False, "http_code": None, "error": None,
        "ranking_models": 0, "pages_ok": 0, "pages_failed": 0, "sites_mapped": 0,
        "events": [], "errors": [],
    }
    code, body, err = fetch_retry(ZTEST_RANKINGS_URL, ua, timeout, proxy, accept="text/html")
    result["http_code"] = code
    if code != 200 or not body:
        result["error"] = err or f"HTTP {code}"
        return result
    rankings_html = _decode_body(body)
    slugs = parse_ztest_rankings_links(rankings_html)
    result["ranking_models"] = len(slugs)
    if max_models and max_models > 0:
        slugs = slugs[:max_models]
    if not slugs:
        result["error"] = "no_ranking_links"
        return result

    sites_map: dict[str, str] = {}
    s_code, s_body, s_err = fetch_retry(ZTEST_SITES_URL, ua, timeout, proxy, accept="text/html")
    if s_code == 200 and s_body:
        sites_map = parse_ztest_sites(_decode_body(s_body))
    else:
        result["errors"].append(f"sites http_code={s_code} error={s_err}")
    result["sites_mapped"] = len(sites_map)

    events_by_id: dict[str, dict[str, Any]] = {}
    urls = [(slug, f"{ZTEST_BASE}/rankings/{urllib.parse.quote(slug)}/") for slug in slugs]
    with ThreadPoolExecutor(max_workers=max(1, min(workers, len(urls)))) as ex:
        futs = {
            ex.submit(fetch_retry, url, ua, timeout, proxy, accept="text/html"): slug
            for slug, url in urls
        }
        for fut in as_completed(futs):
            slug = futs[fut]
            try:
                p_code, p_body, p_err = fut.result()
            except Exception as exc:  # noqa: BLE001
                result["pages_failed"] += 1
                result["errors"].append(f"{slug} {safe_error(exc)}")
                continue
            if p_code != 200 or not p_body:
                result["pages_failed"] += 1
                result["errors"].append(f"{slug} http_code={p_code} error={p_err}")
                continue
            page_events = parse_ztest_ranking_html(
                _decode_body(p_body), slug, sites_map=sites_map,
                proof_url=f"{ZTEST_BASE}/rankings/{urllib.parse.quote(slug)}/",
            )
            if not page_events:
                result["pages_failed"] += 1
                result["errors"].append(f"{slug} parsed=0")
                continue
            result["pages_ok"] += 1
            for ev in page_events:
                events_by_id.setdefault(ev["event_id"], ev)

    result["events"] = list(events_by_id.values())
    result["ok"] = bool(result["events"])
    if not result["ok"] and not result["error"]:
        result["error"] = "no_events"
    return result


# ------------------------------------------------------------------ helpaio.com
def parse_helpaio_availability_json(page_html: str) -> list[dict[str, Any]]:
    """Parse embedded availability summary rows from ``/transit/availability``."""
    text = _next_flight_text(page_html)
    rows: list[dict[str, Any]] = []
    for summary in _iter_json_after_key(text, "initialSummary", dict):
        raw_rows = summary.get("rows")
        if not isinstance(raw_rows, list):
            continue
        for row in raw_rows:
            if not isinstance(row, dict):
                continue
            name = str(row.get("siteName") or "").strip()
            if not name:
                continue
            rows.append({
                "site_name": name,
                "site_id": str(row.get("siteId") or "").strip() or None,
                "uptime_24h": _num(row.get("availabilityRate"), 0, 100),
                "samples": _int(row.get("totalRequests"), 0, 100_000_000),
                "checked_at": _iso_or_none(row.get("latestRequestTime")),
                "slug": None,
            })
        if rows:
            break
    return rows


def parse_helpaio_availability_html(page_html: str) -> list[dict[str, Any]]:
    """Fallback parser for the visible availability table."""
    rows: list[dict[str, Any]] = []
    for table in re.findall(r"<table\b[^>]*>(.*?)</table>", page_html or "", re.S | re.I):
        for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", table, re.S | re.I):
            link = re.search(r'<a\b[^>]*href="/transit/info/([^"?#/]+)"[^>]*>(.*?)</a>', tr, re.S | re.I)
            if not link:
                continue
            slug = html.unescape(link.group(1)).strip().lower()
            name = _strip_tags(link.group(2))
            cells = re.findall(r"<td\b[^>]*>(.*?)</td>", tr, re.S | re.I)
            uptime = None
            samples = None
            if cells:
                pct_m = re.search(r"([\d.]+)\s*%", _strip_tags(cells[0]))
                if pct_m:
                    uptime = _num(pct_m.group(1), 0, 100)
            if len(cells) > 1:
                smp = _strip_tags(cells[1]).replace(",", "")
                samples = _int(smp, 0, 100_000_000)
            checked_at = None
            time_m = re.search(r'<time\b[^>]*dateTime="([^"]+)"', tr, re.I)
            if time_m:
                checked_at = _iso_or_none(html.unescape(time_m.group(1)))
            if not checked_at and len(cells) > 2:
                tm = re.search(r"(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})", _strip_tags(cells[2]))
                if tm:
                    checked_at = _iso_from_cn_local(tm.group(1))
            if name:
                rows.append({
                    "site_name": name,
                    "site_id": None,
                    "uptime_24h": uptime,
                    "samples": samples,
                    "checked_at": checked_at,
                    "slug": slug or None,
                })
    return rows


def _helpaio_name_key(name: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(name or "").lower())


def parse_helpaio_bench_json(page_html: str) -> list[dict[str, Any]]:
    """Parse embedded bench overview configs from ``/transit/bench``."""
    text = _next_flight_text(page_html)
    rows: list[dict[str, Any]] = []
    for configs in _iter_json_after_key(text, "configs", list):
        parsed: list[dict[str, Any]] = []
        for item in configs:
            if not isinstance(item, dict):
                continue
            cfg = item.get("config")
            if not isinstance(cfg, dict):
                continue
            dom = valid_domain(str(cfg.get("baseUrlDisplay") or ""))
            if not dom:
                continue
            pass_rate = _num(item.get("overallPassRate"), 0, 100)
            if pass_rate is not None and pass_rate > 1.0:
                pass_rate = pass_rate / 100.0
            tps = _num(item.get("averageOutputTokensPerSecond"), 0, 1_000_000)
            cache_tokens = _num(item.get("averageCacheTokens"), 0, 1e12)
            in_tokens = _num(item.get("averageInputTokens"), 0, 1e12)
            cache_rate = None
            if cache_tokens is not None and in_tokens and in_tokens > 0:
                cache_rate = min(1.0, cache_tokens / in_tokens)
            parsed.append({
                "domain": dom,
                "transit_name": str(cfg.get("transitName") or cfg.get("transitCode") or "").strip(),
                "transit_code": str(cfg.get("transitCode") or "").strip(),
                "model": str(cfg.get("modelName") or "").strip(),
                "channel": str(cfg.get("channelName") or "").strip(),
                "agent": str(cfg.get("agentName") or "").strip(),
                "pass_rate": round(pass_rate, 4) if pass_rate is not None else None,
                "tps": round(tps, 2) if tps is not None else None,
                "samples": _int(item.get("totalTrials"), 1, 1_000_000),
                "tasks": _int(item.get("taskCount"), 1, 1_000_000),
                "passed": _int(item.get("passedTrials"), 0, 1_000_000),
                "cache_rate": round(cache_rate, 4) if cache_rate is not None else None,
            })
        if parsed:
            rows = parsed
            break
    return rows


def parse_helpaio_bench_html(page_html: str) -> list[dict[str, Any]]:
    """Fallback parser for the visible bench table (no direct domain column)."""
    rows: list[dict[str, Any]] = []
    for table in re.findall(r"<table\b[^>]*>(.*?)</table>", page_html or "", re.S | re.I):
        for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", table, re.S | re.I):
            link = re.search(r'<a\b[^>]*href="/transit/info/([^"?#/]+)"[^>]*>(.*?)</a>', tr, re.S | re.I)
            if not link:
                continue
            cells = re.findall(r"<td\b[^>]*>(.*?)</td>", tr, re.S | re.I)
            if len(cells) < 4:
                continue
            slug = html.unescape(link.group(1)).strip().lower()
            site_block = cells[0] if len(cells) == 4 else cells[1]
            site_text = _strip_tags(site_block)
            # The site link lives in cell 1 for the real bench table.
            site_name = _strip_tags(link.group(2))
            model_m = re.search(r'<span\b[^>]*class="[^"]*\bfont-mono\b[^"]*"[^>]*>(.*?)</span>', site_block, re.S | re.I)
            model = _strip_tags(model_m.group(1)) if model_m else ""
            if not model:
                continue
            tail = cells[2:] if len(cells) >= 6 else cells[1:]
            pass_cell = tail[0] if tail else ""
            tps_cell = tail[2] if len(tail) > 2 else ""
            cache_cell = tail[3] if len(tail) > 3 else ""
            pct_m = re.search(r"([\d.]+)\s*%", _strip_tags(pass_cell))
            pass_rate = _num(pct_m.group(1), 0, 100) if pct_m else None
            if pass_rate is not None and pass_rate > 1.0:
                pass_rate = pass_rate / 100.0
            tps_txt = _strip_tags(tps_cell)
            tps_m = re.search(r"(\d+(?:\.\d+)?)", tps_txt)
            tps = _num(tps_m.group(1), 0, 1_000_000) if tps_m else None
            cache_m = re.search(r"([\d.]+)\s*%", _strip_tags(cache_cell))
            cache_rate = _num(cache_m.group(1), 0, 100) if cache_m else None
            smp_m = re.search(r"(\d+)\s*次", site_text)
            rows.append({
                "domain": "",
                "transit_name": site_name,
                "transit_code": site_name,
                "model": model,
                "channel": "",
                "agent": "",
                "pass_rate": round(pass_rate, 4) if pass_rate is not None else None,
                "tps": round(tps, 2) if tps is not None else None,
                "samples": int(smp_m.group(1)) if smp_m else None,
                "tasks": None,
                "passed": None,
                "cache_rate": round(cache_rate / 100.0, 4) if cache_rate is not None else None,
                "slug": slug or None,
            })
    return rows


def _helpaio_bench_updated_at(page_html: str) -> str | None:
    text = _next_flight_text(page_html)
    m = re.search(r'"dataUpdatedAt"\s*:\s*(\d{10,16})', text)
    return _iso_from_epoch_ms(m.group(1)) if m else None


def _helpaio_verdict(pass_rate: float | None, uptime_24h: float | None) -> str:
    if uptime_24h is not None and uptime_24h < 50.0:
        return "downgraded"
    if pass_rate is not None:
        if pass_rate >= 0.9 and (uptime_24h is None or uptime_24h >= 70.0):
            return "verified_live"
        if pass_rate >= 0.7:
            return "suspect"
        return "downgraded"
    if uptime_24h is not None:
        if uptime_24h >= 90.0:
            return "verified_live"
        if uptime_24h >= 70.0:
            return "suspect"
        return "downgraded"
    return "verified_live"


def merge_helpaio_availability(
    json_rows: list[dict[str, Any]], html_rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge embedded JSON rows with visible-table rows (JSON wins, HTML fills slug/time gaps)."""
    by_key: dict[str, dict[str, Any]] = {}
    for row in html_rows or []:
        key = _helpaio_name_key(row.get("site_name"))
        if key:
            by_key[key] = dict(row)
    merged: dict[str, dict[str, Any]] = {}
    for row in json_rows or []:
        key = _helpaio_name_key(row.get("site_name"))
        if not key:
            continue
        base = dict(by_key.get(key, {}))
        base.update({k: v for k, v in row.items() if v is not None})
        merged[key] = base
    for key, row in by_key.items():
        merged.setdefault(key, row)
    return list(merged.values())


def build_helpaio_events(
    bench_rows: list[dict[str, Any]],
    availability_rows: list[dict[str, Any]],
    *,
    observed_at: str = "",
    html_bench_rows: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Build helpaio external_attestation events for bench rows and station availability."""
    fallback_ts = V.norm_iso(observed_at or R.now_iso())
    avail_by_key: dict[str, dict[str, Any]] = {}
    for row in availability_rows or []:
        key = _helpaio_name_key(row.get("site_name"))
        if not key:
            continue
        cur = avail_by_key.get(key)
        if cur is None or (row.get("checked_at") or "") >= (cur.get("checked_at") or ""):
            avail_by_key[key] = row

    bench = list(bench_rows or [])
    if not bench and html_bench_rows:
        bench = list(html_bench_rows)

    events_by_id: dict[str, dict[str, Any]] = {}
    name_domains: dict[str, set[str]] = {}
    covered_keys: set[str] = set()

    for row in bench:
        dom = valid_domain(row.get("domain"))
        model_raw = str(row.get("model") or "").strip()
        if not dom or not model_raw:
            continue
        name_key = _helpaio_name_key(row.get("transit_name"))
        if name_key:
            name_domains.setdefault(name_key, set()).add(dom)
            covered_keys.add(name_key)
        av = avail_by_key.get(name_key) if name_key else None
        uptime = _num(av.get("uptime_24h"), 0, 100) if av else None
        pass_rate = _num(row.get("pass_rate"), 0, 1)
        tps = _num(row.get("tps"), 0, 1_000_000)
        samples = _int(row.get("samples"), 0, 1_000_000)
        if samples is None and av:
            samples = _int(av.get("samples"), 0, 1_000_000)
        ts = (av.get("checked_at") if av else None) or fallback_ts
        verdict = _helpaio_verdict(pass_rate, uptime)
        model = P.canonical_model(model_raw)
        if CPT.SECRET_RE.search(model):
            continue
        bits: list[str] = []
        if pass_rate is not None:
            bits.append(f"通过率 {pass_rate:.0%}")
        if samples is not None:
            bits.append(f"{samples} 次样本")
        if tps is not None:
            bits.append(f"速度 {tps:g} tok/s")
        if uptime is not None:
            bits.append(f"24h 可用率 {uptime:.2f}%")
        summary = f"HelpAIO Bench 实测（{model}）：" + "，".join(bits)
        metrics: dict[str, Any] = {
            "pass_rate": round(pass_rate, 4) if pass_rate is not None else None,
            "tps": round(tps, 2) if tps is not None else None,
            "uptime_24h": round(uptime, 2) if uptime is not None else None,
            "samples": samples,
            "tasks": _int(row.get("tasks"), 0, 1_000_000),
            "passed": _int(row.get("passed"), 0, 1_000_000),
            "effective_probes": _int(av.get("samples"), 0, 1_000_000) if av else None,
        }
        try:
            ev = V.make_event(
                domain=dom,
                model=model,
                group="",
                verdict=verdict,
                source_type="external_attestation",
                source_name="helpaio",
                verified_at=ts,
                tier="external_helpaio",
                summary=summary,
                metrics={k: v for k, v in metrics.items() if v is not None},
                proof_url=HELPAIO_BENCH_URL,
            )
        except ValueError:
            continue
        safe_ev = _safe_event(ev)
        if safe_ev is not None:
            events_by_id.setdefault(safe_ev["event_id"], safe_ev)

    for key, av in avail_by_key.items():
        domains = name_domains.get(key) or set()
        if len(domains) != 1:
            continue
        dom = next(iter(domains))
        uptime = _num(av.get("uptime_24h"), 0, 100)
        if uptime is None:
            continue
        samples = _int(av.get("samples"), 0, 1_000_000)
        ts = av.get("checked_at") or fallback_ts
        verdict = _helpaio_verdict(None, uptime)
        summary = f"HelpAIO 站点可用率：{uptime:.2f}%（{samples if samples is not None else '未知'} 次有效探测）"
        metrics = {
            "uptime_24h": round(uptime, 2),
            "samples": samples,
        }
        try:
            ev = V.make_event(
                domain=dom,
                model="",
                group="",
                verdict=verdict,
                source_type="external_attestation",
                source_name="helpaio",
                verified_at=ts,
                tier="external_helpaio",
                summary=summary,
                metrics={k: v for k, v in metrics.items() if v is not None},
                proof_url=HELPAIO_AVAILABILITY_URL,
            )
        except ValueError:
            continue
        safe_ev = _safe_event(ev)
        if safe_ev is not None:
            events_by_id.setdefault(safe_ev["event_id"], safe_ev)

    return list(events_by_id.values())


def harvest_helpaio(
    ua: str,
    *,
    timeout: float = 12.0,
    proxy: str | None = None,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "source": "helpaio", "ok": False, "http_code": None, "error": None,
        "availability_rows": 0, "bench_rows": 0, "events": [], "errors": [],
    }
    a_code, a_body, a_err = fetch_retry(HELPAIO_AVAILABILITY_URL, ua, timeout, proxy, accept="text/html")
    b_code, b_body, b_err = fetch_retry(HELPAIO_BENCH_URL, ua, timeout, proxy, accept="text/html")
    result["http_code"] = a_code if a_code is not None else b_code
    if a_code != 200 or not a_body:
        result["errors"].append(f"availability http_code={a_code} error={a_err}")
    if b_code != 200 or not b_body:
        result["errors"].append(f"bench http_code={b_code} error={b_err}")
    if (a_code != 200 or not a_body) and (b_code != 200 or not b_body):
        result["error"] = f"availability: {a_err} | bench: {b_err}"
        return result

    avail_json = parse_helpaio_availability_json(_decode_body(a_body)) if a_code == 200 and a_body else []
    avail_html = parse_helpaio_availability_html(_decode_body(a_body)) if a_code == 200 and a_body else []
    availability_rows = merge_helpaio_availability(avail_json, avail_html)

    bench_rows = parse_helpaio_bench_json(_decode_body(b_body)) if b_code == 200 and b_body else []
    bench_html_rows = parse_helpaio_bench_html(_decode_body(b_body)) if b_code == 200 and b_body and not bench_rows else []
    observed_at = _helpaio_bench_updated_at(_decode_body(b_body)) if b_code == 200 and b_body else None
    events = build_helpaio_events(
        bench_rows, availability_rows,
        observed_at=observed_at or R.now_iso(),
        html_bench_rows=bench_html_rows,
    )
    result["availability_rows"] = len(availability_rows)
    result["bench_rows"] = len(bench_rows) or len(bench_html_rows)
    result["events"] = events
    result["ok"] = bool(events)
    if not result["ok"] and not result["error"]:
        result["error"] = "no_events"
    return result


# ------------------------------------------------------------------ zuiquanapi.com
def parse_zuiquan_bootstrap(doc: Any) -> dict[str, dict[str, Any]]:
    """Parse ``/api/bootstrap`` status map keyed by site id."""
    if not isinstance(doc, dict) or not isinstance(doc.get("status"), dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for raw_id, item in doc["status"].items():
        if not isinstance(item, dict):
            continue
        sid = str(raw_id).strip()
        if not sid:
            continue
        out[sid] = {
            "online": _bool_flag(item.get("online")),
            "uptime": _num(item.get("uptime"), 0, 100),
            "avgMs": _num(item.get("avgMs"), 0, 10_000_000),
            "checkedAt": _iso_or_none(item.get("checkedAt")),
        }
    return out


def parse_zuiquan_search_page(doc: Any) -> list[dict[str, Any]]:
    """Parse one ``/api/search`` page into normalized rows; secret-like fields are discarded."""
    if isinstance(doc, dict):
        raw_rows = doc.get("results")
    elif isinstance(doc, list):
        raw_rows = doc
    else:
        raw_rows = None
    if not isinstance(raw_rows, list):
        return []
    rows: list[dict[str, Any]] = []
    for item in raw_rows:
        if not isinstance(item, dict):
            continue
        sid = str(item.get("id") if item.get("id") is not None else "").strip()
        if not sid:
            continue
        dom = valid_domain(str(item.get("domain") or ""))
        if not dom:
            dom = valid_domain(str(item.get("url") or ""))
        if not dom:
            continue
        rows.append({
            "id": sid,
            "domain": dom,
            "online": _bool_flag(item.get("online")),
            "uptime": _num(item.get("uptime"), 0, 100),
            "avgMs": _num(
                item.get("avg_ms") if item.get("avg_ms") is not None else item.get("avgMs"),
                0, 10_000_000,
            ),
            "checkedAt": _iso_or_none(
                item.get("checked_at") if item.get("checked_at") is not None else item.get("checkedAt")
            ),
        })
    return rows


def parse_zuiquan_site_directory_html(page_html: str) -> dict[str, str]:
    """Extract ``{site_id: domain}`` from the homepage embedded directory (supplement mapping)."""
    text = _next_flight_text(page_html)
    mapping: dict[str, str] = {}
    for sites in _iter_json_after_key(text, "sites", list):
        if not sites or not isinstance(sites[0], dict):
            continue
        if "id" not in sites[0] or "domain" not in sites[0]:
            continue
        for item in sites:
            if not isinstance(item, dict):
                continue
            sid = str(item.get("id") if item.get("id") is not None else "").strip()
            dom = valid_domain(str(item.get("domain") or ""))
            if sid and dom and sid not in mapping:
                mapping[sid] = dom
    return mapping


def merge_zuiquan_monitors(
    status_map: dict[str, dict[str, Any]],
    id_to_domain: dict[str, str],
    search_rows: list[dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    """Join bootstrap status + id→domain maps into ``station_external`` monitor records."""
    search_by_id: dict[str, dict[str, Any]] = {}
    domain_for_id: dict[str, str] = {}
    for sid, dom in (id_to_domain or {}).items():
        valid = valid_domain(dom)
        if valid:
            domain_for_id[str(sid)] = valid
    for row in search_rows or []:
        sid = str(row.get("id") or "").strip()
        dom = valid_domain(row.get("domain"))
        if not sid or not dom:
            continue
        search_by_id[sid] = row
        domain_for_id.setdefault(sid, dom)

    all_ids = set(status_map) | set(search_by_id)
    monitors: dict[str, dict[str, Any]] = {}
    for sid in all_ids:
        dom = domain_for_id.get(sid)
        if not dom:
            continue
        st = status_map.get(sid) if isinstance(status_map.get(sid), dict) else {}
        sr = search_by_id.get(sid) or {}

        def pick(key: str) -> Any:
            val = st.get(key)
            if val is not None:
                return val
            return sr.get(key)

        online = _bool_flag(pick("online"))
        uptime = _num(pick("uptime"), 0, 100)
        avg_ms = _num(pick("avgMs"), 0, 10_000_000)
        checked_at = _iso_or_none(pick("checkedAt"))

        entry = {
            "online": online,
            "uptime": round(uptime, 2) if uptime is not None else None,
            "avgMs": round(avg_ms, 2) if avg_ms is not None else None,
            "checkedAt": checked_at,
            "source": "zuiquanapi",
            "scope": "station_external",
        }
        prev = monitors.get(dom)
        if prev is None:
            monitors[dom] = entry
            continue
        # Duplicate domain from two ids: keep the fresher/higher-information record deterministically.
        prev_score = (
            str(prev.get("checkedAt") or ""),
            sum(1 for v in prev.values() if v is not None),
        )
        new_score = (
            str(entry.get("checkedAt") or ""),
            sum(1 for v in entry.values() if v is not None),
        )
        if new_score > prev_score:
            monitors[dom] = entry
    return dict(sorted(monitors.items()))


def harvest_zuiquanapi(
    ua: str,
    *,
    timeout: float = 12.0,
    proxy: str | None = None,
    max_pages: int = 60,
    delay: float = 0.35,
    include_directory: bool = True,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "source": "zuiquanapi", "ok": False, "http_code": None, "error": None,
        "bootstrap_statuses": 0, "directory_sites": 0, "search_pages_ok": 0,
        "search_rows": 0, "monitors": 0, "mapping": {}, "monitors_map": {},
        "errors": [],
    }
    code, body, err = fetch_retry(
        ZUIQUAN_BOOTSTRAP_URL, ua, timeout, proxy, accept="application/json", retries=1,
    )
    result["http_code"] = code
    if code != 200 or not body:
        result["error"] = err or f"HTTP {code}"
        return result
    try:
        boot_doc = json.loads(_decode_body(body))
    except ValueError as exc:
        result["error"] = f"invalid_json: {safe_error(exc)}"
        return result
    status_map = parse_zuiquan_bootstrap(boot_doc)
    result["bootstrap_statuses"] = len(status_map)
    if not status_map:
        result["error"] = "empty_bootstrap_status"
        return result

    id_to_domain: dict[str, str] = {}
    if include_directory:
        d_code, d_body, d_err = fetch_retry(ZUIQUAN_HOME_URL, ua, timeout, proxy, accept="text/html")
        if d_code == 200 and d_body:
            id_to_domain.update(parse_zuiquan_site_directory_html(_decode_body(d_body)))
            result["directory_sites"] = len(id_to_domain)
        else:
            result["errors"].append(f"directory http_code={d_code} error={d_err}")

    search_rows: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_sigs: set[tuple[str, ...]] = set()
    pages_limit = max(1, int(max_pages or 60))
    for page in range(1, pages_limit + 1):
        url = ZUIQUAN_SEARCH_URL.format(page=page)
        s_code, s_body, s_err = fetch_retry(
            url, ua, timeout, proxy, accept="application/json", retries=0,
        )
        if s_code != 200 or not s_body:
            result["errors"].append(f"search page={page} http_code={s_code} error={s_err}")
            break
        try:
            page_doc = json.loads(_decode_body(s_body))
        except ValueError as exc:
            result["errors"].append(f"search page={page} invalid_json: {safe_error(exc)}")
            break
        page_rows = parse_zuiquan_search_page(page_doc)
        if not page_rows:
            break
        sig = tuple(sorted(r["id"] for r in page_rows))
        if sig in seen_sigs:
            break
        seen_sigs.add(sig)
        new_ids = 0
        for row in page_rows:
            sid = row["id"]
            id_to_domain.setdefault(sid, row["domain"])
            if sid not in seen_ids:
                seen_ids.add(sid)
                new_ids += 1
        search_rows.extend(page_rows)
        result["search_pages_ok"] += 1
        if new_ids == 0:
            break
        if page < pages_limit and delay > 0:
            time.sleep(delay)
    result["search_rows"] = len(search_rows)

    monitors = merge_zuiquan_monitors(status_map, id_to_domain, search_rows)
    result["mapping"] = id_to_domain
    result["monitors_map"] = monitors
    result["monitors"] = len(monitors)
    result["ok"] = bool(monitors)
    if not result["ok"] and not result["error"]:
        result["error"] = "no_monitors"
    return result


# ------------------------------------------------------------------ output / CLI
def write_json_file(path: str | Path, obj: Any) -> Path:
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    raw = CPT.checked_json(obj)
    out.write_text(raw + "\n", encoding="utf-8")
    return out


def write_events_jsonl(path: str | Path, events: list[dict[str, Any]]) -> Path:
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    lines: list[str] = []
    for ev in events:
        lines.append(CPT.checked_json(ev))
    out.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    return out


def _selected_sources(only: str) -> list[str]:
    if only == "all":
        return ["ztest", "helpaio", "zuiquanapi"]
    return [only]


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="Zero-cost read-only harvesters for ztest.ai / helpaio.com / zuiquanapi.com",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("--only", choices=["ztest", "helpaio", "zuiquanapi", "all"], default="all")
    ap.add_argument("--proxy", default="", help="optional HTTP(S) proxy, e.g. http://127.0.0.1:7890")
    ap.add_argument("--out-events", default="", help="write ztest + helpaio events JSONL (never zuiquanapi)")
    ap.add_argument("--out-monitors", default="", help="write zuiquanapi station_external monitors JSON")
    ap.add_argument("--timeout", type=float, default=12.0)
    ap.add_argument("--max-models", type=int, default=0, help="ztest: limit ranking pages (0 = all)")
    ap.add_argument("--max-pages", type=int, default=60, help="zuiquanapi: max /api/search pages")
    ap.add_argument("--zuiquan-delay", type=float, default=0.35, help="zuiquanapi: polite delay between pages")
    ap.add_argument("--workers", type=int, default=6, help="ztest: concurrent ranking fetches")
    ap.add_argument("--no-zuiquan-directory", action="store_true", help="skip homepage id->domain supplement")
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    ua = default_ua()
    proxy = (args.proxy or "").strip() or None
    timeout = max(1.0, float(args.timeout or 12.0))
    selected = _selected_sources(args.only)

    results: dict[str, dict[str, Any]] = {}
    for source in selected:
        try:
            if source == "ztest":
                res = harvest_ztest(
                    ua, timeout=timeout, proxy=proxy,
                    max_models=args.max_models, workers=args.workers,
                )
            elif source == "helpaio":
                res = harvest_helpaio(ua, timeout=timeout, proxy=proxy)
            else:
                res = harvest_zuiquanapi(
                    ua, timeout=timeout, proxy=proxy,
                    max_pages=args.max_pages, delay=args.zuiquan_delay,
                    include_directory=not args.no_zuiquan_directory,
                )
        except Exception as exc:  # noqa: BLE001
            res = {
                "source": source, "ok": False, "http_code": None,
                "error": safe_error(exc), "events": [],
            }
        results[source] = res
        err = res.get("error") or ""
        if not err and res.get("errors"):
            err = "; ".join(str(x) for x in res["errors"][:3])
        print(
            f"[{source}] ok={bool(res.get('ok'))} http_code={res.get('http_code')} "
            f"error={err or '-'} events={len(res.get('events') or [])} "
            f"monitors={len(res.get('monitors_map') or {})}"
        )

    # Events: strictly ztest + helpaio, never zuiquanapi.
    events_by_id: dict[str, dict[str, Any]] = {}
    for source in ("ztest", "helpaio"):
        if source in results:
            for ev in results[source].get("events") or []:
                eid = ev.get("event_id")
                if eid:
                    events_by_id.setdefault(eid, ev)
    events = list(events_by_id.values())
    if args.out_events and any(s in results for s in ("ztest", "helpaio")) and events:
        out_path = write_events_jsonl(args.out_events, events)
        print(f"wrote events={len(events)} -> {out_path}")

    monitors_count = 0
    if args.out_monitors and "zuiquanapi" in results:
        zq = results["zuiquanapi"]
        monitors_map = zq.get("monitors_map") or {}
        if zq.get("ok") and monitors_map:
            doc = {
                "source": "zuiquanapi",
                "scope": "station_external",
                "generated_at": R.now_iso(),
                "count": len(monitors_map),
                "monitors": monitors_map,
            }
            out_path = write_json_file(args.out_monitors, doc)
            monitors_count = len(monitors_map)
            print(f"wrote monitors={monitors_count} -> {out_path}")

    summary = {
        "selected": selected,
        "sources": {
            name: {
                "ok": bool(res.get("ok")),
                "http_code": res.get("http_code"),
                "error": res.get("error"),
                "errors": list(res.get("errors") or [])[:8],
                "events": len(res.get("events") or []),
                "monitors": len(res.get("monitors_map") or {}),
                "stats": {
                    k: res.get(k) for k in (
                        "ranking_models", "pages_ok", "pages_failed", "sites_mapped",
                        "availability_rows", "bench_rows", "bootstrap_statuses",
                        "directory_sites", "search_pages_ok", "search_rows",
                    ) if k in res
                },
            }
            for name, res in results.items()
        },
        "total_events": len(events),
        "total_monitors": monitors_count,
    }
    print(CPT.checked_json(summary))
    succeeded = any(bool(r.get("ok")) for r in results.values())
    return 0 if succeeded else 1


if __name__ == "__main__":
    raise SystemExit(main())
