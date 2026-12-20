#!/usr/bin/env python3
"""Discover and parse independent public status/monitoring pages (Uptime Kuma,
Statuspage, Gatus, Instatus, BetterStack, UptimeRobot, Nezha, custom status portals)
for all active AI API relay stations.

Strategy:
  1. Extract explicit status/uptime/monitor URLs from data/deep-enrichment.json & data/station-contacts.json.
  2. Fast raw-UDP DNS pre-filter for `status.<root>` & `uptime.<root>` across all active stations' root domains.
  3. Zero-intrusion HTTP/HTTPS probe + structured JSON/HTML telemetry parsing -> data/status-pages.json.

Usage:
  py -3.12 tools/enrich_status_pages.py --proxy http://127.0.0.1:7890
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import re
import ssl
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import enrich_infra_20k as EI  # noqa: E402
import psl  # noqa: E402

OUT_FILE = DATA / "status-pages.json"

STATUS_LINK_RE = re.compile(
    r"https?://(?:(?:status|uptime|monitor|health|check|stats|probe|tz)\.[a-z0-9.-]+|"
    r"[a-z0-9.-]+\.(?:statuspage\.io|betteruptime\.com|betterstack\.com|instatus\.com|uptimerobot\.com|checklyhq\.com|hetrixtools\.com)|"
    r"[a-z0-9.-]+/(?:status|uptime|monitor)(?:/[a-z0-9._-]+)?)",
    re.I,
)

STATUS_TITLE_RE = re.compile(
    r"(?:status|uptime|monitor|health|状态|监控|探针|节点|可用率|服务健康|运行状况|kuma|gatus|nezha|哪吒)",
    re.I,
)


def _load_active_roots(
    target_doms: set[str] | None = None,
) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    """Return (root -> [active_domains], domain -> [explicit_status_urls])."""
    active_doms: set[str] = set()
    if target_doms is not None:
        active_doms = {d.strip().lower() for d in target_doms if d.strip()}
    else:
        raw_dir = DATA / "raw"
        if raw_dir.exists():
            for f in raw_dir.glob("*.json.gz"):
                active_doms.add(f.name[:-8].lower())
    root_to_doms: dict[str, list[str]] = {}
    for d in sorted(active_doms):
        r = (psl.registrable_root(d) or d).lower()
        root_to_doms.setdefault(r, []).append(d)

    explicit: dict[str, list[str]] = {}
    for path in (DATA / "deep-enrichment.json", DATA / "station-contacts.json"):
        if not path.exists():
            continue
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        st_map = doc.get("stations") if isinstance(doc.get("stations"), dict) else doc
        if not isinstance(st_map, dict):
            continue
        for dom, info in st_map.items():
            dl = str(dom).strip().lower()
            if target_doms is not None and dl not in active_doms:
                continue
            if not isinstance(info, dict):
                continue
            info_scan = {k: v for k, v in info.items() if k != "built_in_uptime"}
            blob = json.dumps(info_scan, ensure_ascii=False)
            urls = []
            for m in STATUS_LINK_RE.findall(blob):
                u = m.rstrip(").,;\"'<>] ")
                host = (urlparse(u).hostname or "").lower()
                if not host or any(b in host for b in ("github.com", "openai.com", "anthropic.com", "google.com", "cloudflare.com", "cloudflarestatus.com", "status.claude.com")):
                    continue
                if u not in urls:
                    urls.append(u)
            if urls:
                explicit.setdefault(dl, []).extend(urls)
    return root_to_doms, explicit


async def _fetch_url(
    url: str,
    proxy_host: str | None,
    proxy_port: int | None,
    timeout: float = 5.5,
) -> tuple[int, dict[str, str], bytes]:
    parsed = urlparse(url)
    host = parsed.hostname or ""
    if not host:
        return 0, {}, b""
    path = parsed.path or "/"
    if parsed.query:
        path += "?" + parsed.query
    r = w = None
    try:
        r, w, _, _ = await EI._open_tls_conn(host, None, proxy_host, proxy_port, timeout=timeout)
        code, rh, body = await EI._http_req(r, w, host, "GET", path, timeout=timeout)
        # Follow single relative/https redirect
        if code in (301, 302, 307, 308) and rh.get("location"):
            loc = rh["location"].strip()
            if loc.startswith("/"):
                loc = f"https://{host}{loc}"
            if loc.startswith("https://"):
                w.close()
                w = None
                p2 = urlparse(loc)
                h2 = p2.hostname or host
                pt2 = (p2.path or "/") + (("?" + p2.query) if p2.query else "")
                r, w, _, _ = await EI._open_tls_conn(h2, None, proxy_host, proxy_port, timeout=timeout)
                code, rh, body = await EI._http_req(r, w, h2, "GET", pt2, timeout=timeout)
                rh["_final_url"] = loc
        else:
            rh["_final_url"] = url
        return code, rh, body
    except Exception:
        return 0, {}, b""
    finally:
        if w:
            try:
                w.close()
            except Exception:
                pass


def _parse_kuma_preload(html_txt: str) -> tuple[str | None, int | None, str | None]:
    """Detect Uptime Kuma HTML and extract (slug, monitor_count, title)."""
    if "uptime kuma" not in html_txt.lower() and "window.preloadData" not in html_txt and "/api/status-page/" not in html_txt:
        return None, None, None
    m_manifest = re.search(r"/api/status-page/([a-zA-Z0-9_-]{1,64})/manifest\.json", html_txt)
    m_slug = re.search(r'"slug"\s*:\s*"([a-zA-Z0-9_-]{1,64})"', html_txt)
    slug = m_manifest.group(1) if m_manifest else (m_slug.group(1) if m_slug else "default")
    m_title = re.search(r'"title"\s*:\s*"([^"]{1,80})"', html_txt)
    title = m_title.group(1) if m_title else None
    mon_ids = re.findall(r'"id"\s*:\s*\d+\s*,\s*"name"\s*:\s*"[^"]+"', html_txt)
    return slug, len(mon_ids) or None, title


_API_PANEL_MARKERS = (
    "new-api",
    "one-api",
    "oneapi",
    "sub2api",
    "done-hub",
    "one-hub",
    "veloera",
    "rix-api",
    "rixapi",
    "new-yunwu",
    "/api/status",
    "/api/v1/settings/public",
    "window.__initial_state__",
)
_SCRIPT_STYLE_COMMENT_RE = re.compile(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>|<!--.*?-->", re.I | re.S)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_SAME_ORIGIN_PATHS: tuple[str, ...] = ("/api/uptime/status", "/status", "/status-page", "/.well-known/status-page", "/uptime")


def _visible_html_text(txt: str) -> str:
    stripped = _SCRIPT_STYLE_COMMENT_RE.sub(" ", txt)
    stripped = _HTML_TAG_RE.sub(" ", stripped)
    return re.sub(r"\s+", " ", stripped).strip()


def _looks_like_api_panel_or_spa(txt: str, low: str, page_title: str, final_url: str) -> bool:
    if any(m in low for m in _API_PANEL_MARKERS):
        return True
    final_path = (urlparse(final_url).path or "/").rstrip("/").lower()
    if final_path.endswith(("/login", "/signin", "/auth", "/register", "/setup", "/dashboard")):
        return True
    title_low = page_title.lower()
    if any(k in title_low for k in ("login", "sign in", "登录", "注册")):
        return True
    visible = _visible_html_text(txt)
    if len(visible) < 60:
        return True
    return False


def _parse_new_api_uptime_json(url: str, payload: Any) -> dict[str, Any] | None:
    if not isinstance(payload, dict) or payload.get("success") is False:
        return None
    cats = payload.get("data")
    if not isinstance(cats, list) or not cats:
        return None
    total_count = 0
    up_count = 0
    uptimes: list[float] = []
    for cat in cats:
        if not isinstance(cat, dict):
            continue
        mons = cat.get("monitors")
        if not isinstance(mons, list):
            continue
        for mon in mons:
            if not isinstance(mon, dict):
                continue
            total_count += 1
            st = mon.get("status")
            if st == 1 or st is True or str(st).strip().lower() in ("1", "up", "ok", "operational"):
                up_count += 1
            up_val = mon.get("uptime")
            if isinstance(up_val, (int, float)) and not isinstance(up_val, bool):
                uv = float(up_val)
                if math.isfinite(uv):
                    if 0.0 <= uv <= 1.0:
                        uptimes.append(uv * 100.0)
                    elif 1.0 < uv <= 100.0:
                        uptimes.append(uv)
    if total_count <= 0:
        return None
    avg_up = round(sum(uptimes) / len(uptimes), 2) if uptimes else None
    st_lbl = (
        "operational"
        if (up_count == total_count) or (avg_up is not None and avg_up >= 98.0)
        else ("degraded" if (avg_up is not None and avg_up >= 80.0) else "observed")
    )
    parsed_u = urlparse(url)
    host = (parsed_u.hostname or "").lower()
    display_url = f"https://{host}/uptime" if (parsed_u.path or "").rstrip("/").lower() == "/api/uptime/status" and host else url
    return {
        "url": display_url,
        "engine": "new-api-uptime",
        "title": f"{host} Uptime"[:72],
        "status": st_lbl,
        "monitorCount": total_count,
        "upCount": up_count,
        "uptime24h": avg_up,
        "checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def _parse_structured_status_json(final_url: str, page_title: str, j: Any) -> dict[str, Any] | None:
    if isinstance(j, dict) and isinstance(j.get("status"), dict) and isinstance(j.get("components"), list):
        comps = j["components"]
        up_c = sum(1 for c in comps if isinstance(c, dict) and c.get("status") == "operational")
        ind = str(j["status"].get("indicator") or "none").lower()
        return {
            "url": final_url,
            "engine": "statuspage",
            "title": str((j.get("page") or {}).get("name") or page_title or "Statuspage")[:72],
            "status": "operational" if ind == "none" else "degraded",
            "monitorCount": len(comps) or None,
            "upCount": up_c if comps else None,
            "uptime24h": round(up_c / len(comps) * 100.0, 2) if comps else None,
            "checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
    if isinstance(j, dict) and isinstance(j.get("page"), dict) and "status" in j["page"]:
        st = str(j["page"].get("status") or "").upper()
        return {
            "url": final_url,
            "engine": "instatus",
            "title": str(j["page"].get("name") or page_title or "Instatus")[:72],
            "status": "operational" if st == "UP" else "degraded",
            "checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
    if isinstance(j, list) and j and isinstance(j[0], dict) and "results" in j[0]:
        tot_g = len(j)
        ok_g = sum(1 for ep_o in j if isinstance(ep_o, dict) and (ep_o.get("results") or [{}])[-1].get("success") is True)
        return {
            "url": final_url,
            "engine": "gatus",
            "title": (page_title or "Gatus Status")[:72],
            "status": "operational" if ok_g == tot_g else "degraded",
            "monitorCount": tot_g,
            "upCount": ok_g,
            "uptime24h": round(ok_g / tot_g * 100.0, 2) if tot_g else None,
            "checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
    return _parse_new_api_uptime_json(final_url, j)


def _status_entry_score(info: dict[str, Any] | None) -> float:
    if not isinstance(info, dict):
        return -1.0
    eng = str(info.get("engine") or "")
    score = 0.0
    if info.get("uptime24h") is not None:
        score += 3.0
    if info.get("monitorCount"):
        score += 2.0
    if eng != "custom-status":
        score += 1.0
    if eng not in ("custom-status", "new-api-uptime"):
        score += 0.5
    return score


def _merge_status_result(station_results: dict[str, dict[str, Any]], dom: str, info: dict[str, Any]) -> bool:
    cur = station_results.get(dom)
    score_new = _status_entry_score(info)
    score_old = _status_entry_score(cur)
    if score_new > score_old or (
        cur is not None
        and score_new == score_old
        and (info.get("engine") == cur.get("engine") or str(info.get("checkedAt") or "") > str(cur.get("checkedAt") or ""))
    ):
        station_results[dom] = info
        return True
    return False


def integrate_built_in_uptime(
    deep_stations: dict[str, Any],
    station_results: dict[str, dict[str, Any]],
    target_doms: set[str] | None = None,
) -> int:
    """Integrate populated built_in_uptime records from deep-enrichment.json without duplicate HTTP probes."""
    added = 0
    for dom, info in deep_stations.items():
        d = str(dom).strip().lower()
        if not d or (target_doms is not None and d not in target_doms):
            continue
        if not isinstance(info, dict):
            continue
        bu = info.get("built_in_uptime")
        if not isinstance(bu, dict):
            continue
        mon_raw = bu.get("monitors")
        if not isinstance(mon_raw, (int, float)) or isinstance(mon_raw, bool) or int(mon_raw) <= 0:
            continue
        mon_count = int(mon_raw)
        up_raw = bu.get("upCount")
        up_cnt = int(up_raw) if isinstance(up_raw, (int, float)) and not isinstance(up_raw, bool) else None
        avg_raw = bu.get("uptime24h")
        avg_up = (
            round(float(avg_raw), 2)
            if isinstance(avg_raw, (int, float)) and not isinstance(avg_raw, bool) and math.isfinite(float(avg_raw))
            else None
        )
        st_lbl = (
            "operational"
            if (up_cnt is not None and up_cnt == mon_count) or (avg_up is not None and avg_up >= 98.0)
            else ("degraded" if (avg_up is not None and avg_up >= 80.0) else "observed")
        )
        raw_bu_url = str(bu.get("url") or "").strip()
        if raw_bu_url.lower().startswith(("http://", "https://")):
            bu_url = raw_bu_url
        elif raw_bu_url.startswith("/"):
            bu_url = f"https://{d}{raw_bu_url}"
        else:
            bu_url = f"https://{d}/uptime"
        entry = {
            "url": bu_url,
            "engine": "new-api-uptime",
            "title": f"{d} Uptime"[:72],
            "status": st_lbl,
            "monitorCount": mon_count,
            "upCount": up_cnt,
            "uptime24h": avg_up,
            "checkedAt": str(bu.get("checkedAt") or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")),
        }
        if _merge_status_result(station_results, d, entry):
            added += 1
    return added


async def inspect_status_candidate(
    url: str,
    proxy_host: str | None,
    proxy_port: int | None,
    *,
    strict_same_origin: bool = False,
    _diag: dict[str, int] | None = None,
) -> dict[str, Any] | None:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if not host:
        return None
    base = f"https://{host}"

    code, rh, body = await _fetch_url(url, proxy_host, proxy_port, timeout=5.5)
    if _diag is not None:
        _diag["code"] = code
    if code != 200 or not body:
        return None
    final_url = rh.get("_final_url") or url
    txt = body.decode("utf-8", "ignore")
    low = txt.lower()

    # Reject parking / generic error / Cloudflare challenge / normal new-api login pages
    if any(b in low for b in ("just a moment...", "attention required! | cloudflare", "cf-browser-verification", "domain for sale", "parked domain")):
        if _diag is not None:
            _diag["cf_blocked"] = 1
        return None
    if "/api/status" in low and "new-api" in low and "status page" not in low and "uptime" not in low:
        return None

    # Direct JSON response (e.g. /.well-known/status-page, /api/uptime/status, summary.json)
    ct = (rh.get("content-type") or "").lower()
    stripped_txt = txt.lstrip()
    if "json" in ct or stripped_txt.startswith(("{", "[")):
        try:
            j_direct = json.loads(txt)
        except Exception:
            j_direct = None
        if j_direct is not None:
            return _parse_structured_status_json(final_url, "", j_direct)
        if "json" in ct:
            return None

    m_title = re.search(r"<title[^>]*>(.*?)</title>", txt, re.S | re.I)
    page_title = re.sub(r"\s+", " ", m_title.group(1)).strip()[:80] if m_title else ""

    # 1. Uptime Kuma detection + heartbeat JSON fetch!
    k_slug, k_mons, k_title = _parse_kuma_preload(txt)
    if k_slug or "uptime-kuma" in low or ("/assets/index-" in low and "uptime kuma" in low):
        final_path = (urlparse(final_url).path or "/").rstrip("/").lower()
        # Reject Uptime Kuma admin login (/dashboard) or unconfigured (/setup) unless /status/<slug> actually works!
        if final_path in ("/dashboard", "/setup", "/login"):
            found_pub = False
            for cand_slug in ("default", "status", "api", "main", "service"):
                tc, trh, tb = await _fetch_url(f"{base}/status/{cand_slug}", proxy_host, proxy_port, timeout=4.5)
                if tc == 200 and tb and "/dashboard" not in (trh.get("_final_url") or ""):
                    ttxt = tb.decode("utf-8", "ignore")
                    ks2, km2, kt2 = _parse_kuma_preload(ttxt)
                    if ks2 or "statusPage" in ttxt or "publicGroupList" in ttxt:
                        final_url = f"{base}/status/{cand_slug}"
                        k_slug, k_mons, k_title = (ks2 or cand_slug), km2, kt2
                        found_pub = True
                        break
            if not found_pub:
                return None
        slug = k_slug or "default"
        ms = re.search(r"/status/([a-zA-Z0-9_-]{1,64})", urlparse(final_url).path)
        if ms:
            slug = ms.group(1)
        hb_code, _, hb_body = await _fetch_url(f"{base}/api/status-page/heartbeat/{slug}", proxy_host, proxy_port, timeout=5.0)
        up_list = []
        up_cnt = 0
        tot_cnt = 0
        pings: list[float] = []
        if hb_code == 200 and hb_body:
            try:
                hb = json.loads(hb_body.decode("utf-8", "ignore"))
                uptimes = hb.get("uptimeList") if isinstance(hb, dict) else {}
                hblist = hb.get("heartbeatList") if isinstance(hb, dict) else {}
                if isinstance(uptimes, dict):
                    for k, v in uptimes.items():
                        if str(k).endswith("_24") and isinstance(v, (int, float)):
                            up_list.append(float(v) * 100.0)
                if isinstance(hblist, dict):
                    for _mid, arr in hblist.items():
                        if isinstance(arr, list) and arr:
                            tot_cnt += 1
                            last = arr[-1]
                            if isinstance(last, dict):
                                if last.get("status") == 1:
                                    up_cnt += 1
                                if isinstance(last.get("ping"), (int, float)) and last["ping"] > 0:
                                    pings.append(float(last["ping"]))
            except Exception:
                pass
        avg_up = round(sum(up_list) / len(up_list), 2) if up_list else None
        avg_ping = int(round(sum(pings) / len(pings))) if pings else None
        mon_count = tot_cnt or k_mons
        if strict_same_origin and not mon_count:
            return None
        st_lbl = "operational" if (mon_count and up_cnt == mon_count) or (avg_up is not None and avg_up >= 98.0) else ("degraded" if (avg_up is not None and avg_up >= 80.0) else "observed")
        return {
            "url": final_url,
            "engine": "uptime-kuma",
            "title": (k_title or page_title or "Uptime Kuma")[:72],
            "status": st_lbl,
            "monitorCount": mon_count,
            "upCount": up_cnt if tot_cnt else None,
            "uptime24h": avg_up,
            "avgPingMs": avg_ping,
            "checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }

    # 2. Atlassian Statuspage / Instatus / Gatus JSON check
    for ep, eng in (("/api/v2/summary.json", "statuspage"), ("/summary.json", "instatus"), ("/api/v1/endpoints/statuses", "gatus")):
        if eng == "statuspage" and "statuspage" not in low and "atlassian" not in low and not host.startswith("status."):
            continue
        if eng == "instatus" and "instatus" not in low:
            continue
        if eng == "gatus" and "gatus" not in low and "endpoints" not in low:
            continue
        sc, _, sb = await _fetch_url(f"{base}{ep}", proxy_host, proxy_port, timeout=4.5)
        if sc == 200 and sb:
            try:
                j = json.loads(sb.decode("utf-8", "ignore"))
            except Exception:
                continue
            parsed_j = _parse_structured_status_json(final_url, page_title, j)
            if parsed_j and parsed_j.get("engine") == eng:
                return parsed_j

    # 2.5 Same-origin /uptime backed by populated /api/uptime/status JSON
    if (parsed.path or "/").rstrip("/").lower() == "/uptime":
        uc, _, ub = await _fetch_url(f"{base}/api/uptime/status", proxy_host, proxy_port, timeout=4.5)
        if uc == 200 and ub:
            try:
                uj = json.loads(ub.decode("utf-8", "ignore"))
                bu = _parse_new_api_uptime_json(f"{base}/uptime", uj)
                if bu:
                    return bu
            except Exception:
                pass

    # Strictly reject New API / One API / Sub2API / empty SPA shells & login pages before HTML heuristics
    if _looks_like_api_panel_or_spa(txt, low, page_title, final_url):
        return None

    # 3. BetterStack / UptimeRobot / Nezha / Custom Status Portal (requires explicit status/monitor signal in HTML)
    eng_match = None
    if "betterstack" in low or "betteruptime" in low:
        eng_match = "betterstack"
    elif "uptimerobot" in low:
        eng_match = "uptimerobot"
    elif "nezha" in low or "哪吒监控" in low or "哪吒探针" in low:
        eng_match = "nezha"
    elif "check-api" in low or "relay-pulse" in low or "api-monitor" in low or "one-api-status" in low:
        eng_match = "relay-monitor"
    elif STATUS_TITLE_RE.search(page_title) and any(k in low for k in ("uptime", "operational", "online", "在线", "正常", "延迟", "latency", "heartbeat", "可用率", "monitor")):
        if strict_same_origin:
            visible = _visible_html_text(txt)
            vis_low = visible.lower()
            if len(visible) >= 80 and any(k in vis_low for k in ("%", "ms", "operational", "monitors", "可用率", "在线率", "延迟", "正常", "异常")):
                eng_match = "custom-status"
        else:
            eng_match = "custom-status"

    if eng_match:
        # Try extracting aggregate uptime % if plainly printed (e.g. "99.98%")
        up_pct = None
        m_up = re.search(r"(?:uptime|可用率|在线率)[^0-9]{0,20}(\d{2,3}(?:\.\d{1,2})?)\s*%", txt, re.I)
        if m_up:
            v = float(m_up.group(1))
            if 0.0 <= v <= 100.0:
                up_pct = round(v, 2)
        return {
            "url": final_url,
            "engine": eng_match,
            "title": (page_title or f"{host} Status")[:72],
            "status": "operational" if (up_pct is None or up_pct >= 98.0) else "degraded",
            "uptime24h": up_pct,
            "checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
    return None


async def run_async(args: argparse.Namespace) -> None:
    target_doms: set[str] | None = None
    if getattr(args, "domains_file", ""):
        df_path = Path(args.domains_file)
        if df_path.is_file():
            target_doms = set()
            for raw_line in df_path.read_text(encoding="utf-8").splitlines():
                d = raw_line.split("#", 1)[0].strip().lower()
                if d:
                    target_doms.add(d)

    do_merge = bool(getattr(args, "merge", False) or target_doms is not None)
    station_results: dict[str, dict[str, Any]] = {}
    if do_merge and OUT_FILE.exists():
        try:
            prev_doc = json.loads(OUT_FILE.read_text(encoding="utf-8"))
            if isinstance(prev_doc, dict) and isinstance(prev_doc.get("stations"), dict):
                station_results = {
                    str(k).strip().lower(): v
                    for k, v in prev_doc["stations"].items()
                    if isinstance(v, dict)
                }
        except Exception:
            station_results = {}

    # Integrate built_in_uptime entries directly from data/deep-enrichment.json
    bu_count = 0
    deep_path = DATA / "deep-enrichment.json"
    if deep_path.exists():
        try:
            deep_doc = json.loads(deep_path.read_text(encoding="utf-8"))
            deep_stations = deep_doc.get("stations") if isinstance(deep_doc, dict) and isinstance(deep_doc.get("stations"), dict) else {}
            if isinstance(deep_stations, dict):
                bu_count = integrate_built_in_uptime(deep_stations, station_results, target_doms=target_doms)
        except Exception:
            bu_count = 0

    root_to_doms, explicit = _load_active_roots(target_doms=target_doms)
    print(f"[status] Active roots: {len(root_to_doms)}, explicit links: {len(explicit)}, built_in_uptime integrated: {bu_count}, preloaded: {len(station_results)}", flush=True)

    # Build subdomain candidates: status.<root>, uptime.<root>
    sub_to_root: dict[str, str] = {}
    for root in root_to_doms:
        if any(root.endswith(s) for s in (".github.io", ".pages.dev", ".vercel.app", ".workers.dev", ".netlify.app", ".onrender.com", ".hf.space")):
            continue
        for pref in ("status", "uptime", "monitor"):
            sub_to_root[f"{pref}.{root}"] = root

    # Fast raw-UDP DNS check to filter only resolving subdomains
    loop = asyncio.get_running_loop()
    transport, proto = await loop.create_datagram_endpoint(EI.AsyncUdpDns, local_addr=("0.0.0.0", 0))
    sem_dns = asyncio.Semaphore(260)
    live_subs: list[str] = []

    async def _chk_dns(h: str) -> None:
        async with sem_dns:
            ips, cnames, _ = await proto.query(h, 1, timeout=1.8)
            if ips or cnames:
                live_subs.append(h)

    t0 = time.perf_counter()
    await asyncio.gather(*(_chk_dns(h) for h in sub_to_root))
    transport.close()
    print(f"[status] DNS resolved {len(live_subs)}/{len(sub_to_root)} status/uptime subdomains in {time.perf_counter()-t0:.1f}s", flush=True)

    # Deduplicate wildcard DNS roots (if BOTH status.<root> AND random-nonexist.<root> resolve to same IP, skip wildcard!)
    # Check roots that resolved BOTH status & uptime — verify random subdomain doesn't resolve!
    roots_with_sub = {sub_to_root[s] for s in live_subs}
    wildcard_roots: set[str] = set()
    if roots_with_sub:
        transport2, proto2 = await loop.create_datagram_endpoint(EI.AsyncUdpDns, local_addr=("0.0.0.0", 0))

        async def _chk_wc(r: str) -> None:
            async with sem_dns:
                ips, _, _ = await proto2.query(f"zz-nx-94821.{r}", 1, timeout=1.8)
                if ips:
                    wildcard_roots.add(r)

        await asyncio.gather(*(_chk_wc(r) for r in roots_with_sub))
        transport2.close()
    live_subs = [s for s in live_subs if sub_to_root[s] not in wildcard_roots]
    print(f"[status] Non-wildcard live status subdomains: {len(live_subs)} (filtered {len(wildcard_roots)} wildcard roots)", flush=True)

    # Parse proxy
    proxy_host = proxy_port = None
    if args.proxy and args.proxy.strip().lower() not in ("none", "direct"):
        m = re.match(r"^https?://([^:]+):(\d+)", args.proxy.strip())
        if m:
            proxy_host, proxy_port = m.group(1), int(m.group(2))

    # Build unique URL probe list mapped back to station domains
    url_to_doms: dict[str, set[str]] = {}
    for dom, urls in explicit.items():
        for u in urls[:2]:
            url_to_doms.setdefault(u, set()).add(dom)
    for sub in live_subs:
        root = sub_to_root[sub]
        u = f"https://{sub}/"
        for dom in root_to_doms.get(root, []):
            url_to_doms.setdefault(u, set()).add(dom)

    print(f"[status] Probing {len(url_to_doms)} unique status page URLs...", flush=True)
    sem = asyncio.Semaphore(args.concurrency)
    matched_by_sub_or_explicit: set[str] = set()

    async def _probe(u: str, doms: set[str]) -> None:
        async with sem:
            info = await inspect_status_candidate(u, proxy_host, proxy_port)
        if not info:
            return
        for d in doms:
            matched_by_sub_or_explicit.add(d)
            _merge_status_result(station_results, d, info)

    t1 = time.perf_counter()
    await asyncio.gather(*(_probe(u, doms) for u, doms in url_to_doms.items()))

    # Probe same-origin /status, /status-page, /.well-known/status-page, /uptime for remaining target stations
    all_target_doms = sorted({d for ds in root_to_doms.values() for d in ds})
    unmatched_doms = [
        d for d in all_target_doms
        if d not in matched_by_sub_or_explicit and d not in station_results
    ]
    if unmatched_doms:
        print(f"[status] Probing same-origin paths for {len(unmatched_doms)} unmatched stations...", flush=True)

        async def _probe_same_origin(dom: str) -> None:
            for p in _SAME_ORIGIN_PATHS:
                diag: dict[str, int] = {}
                async with sem:
                    info = await inspect_status_candidate(
                        f"https://{dom}{p}",
                        proxy_host,
                        proxy_port,
                        strict_same_origin=True,
                        _diag=diag,
                    )
                if info:
                    _merge_status_result(station_results, dom, info)
                    return
                if diag.get("code", 0) == 0 or diag.get("cf_blocked"):
                    return

        await asyncio.gather(*(_probe_same_origin(d) for d in unmatched_doms))

    by_engine: dict[str, int] = {}
    for v in station_results.values():
        e = str(v.get("engine") or "unknown")
        by_engine[e] = by_engine.get(e, 0) + 1

    out = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "station_count": len(station_results),
        "by_engine": by_engine,
        "stations": station_results,
    }
    OUT_FILE.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[status DONE] {len(station_results)} stations matched independent status pages in {time.perf_counter()-t1:.1f}s: {by_engine}", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--concurrency", type=int, default=80)
    ap.add_argument("--proxy", type=str, default="http://127.0.0.1:7890")
    ap.add_argument("--domains-file", type=str, default="", help="Optional newline-separated target domains file (triggers incremental merge)")
    ap.add_argument("--merge", action="store_true", help="Load existing data/status-pages.json and merge updates instead of overwriting")
    args = ap.parse_args()
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())
    asyncio.run(run_async(args))


if __name__ == "__main__":
    main()
