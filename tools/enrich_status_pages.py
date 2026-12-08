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


def _load_active_roots() -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    """Return (root -> [active_domains], domain -> [explicit_status_urls])."""
    active_doms: set[str] = set()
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
            if not isinstance(info, dict):
                continue
            blob = json.dumps(info, ensure_ascii=False)
            urls = []
            for m in STATUS_LINK_RE.findall(blob):
                u = m.rstrip(").,;\"'<>] ")
                host = (urlparse(u).hostname or "").lower()
                if not host or any(b in host for b in ("github.com", "openai.com", "anthropic.com", "google.com", "cloudflare.com", "cloudflarestatus.com", "status.claude.com")):
                    continue
                if u not in urls:
                    urls.append(u)
            if urls:
                explicit.setdefault(dom.lower(), []).extend(urls)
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
    if "uptime kuma" not in html_txt.lower() and "window.preloadData" not in html_txt:
        return None, None, None
    m_slug = re.search(r'"slug"\s*:\s*"([a-zA-Z0-9_-]{1,64})"', html_txt)
    slug = m_slug.group(1) if m_slug else "default"
    m_title = re.search(r'"title"\s*:\s*"([^"]{1,80})"', html_txt)
    title = m_title.group(1) if m_title else None
    mon_ids = re.findall(r'"id"\s*:\s*\d+\s*,\s*"name"\s*:\s*"[^"]+"', html_txt)
    return slug, len(mon_ids) or None, title


async def inspect_status_candidate(
    url: str,
    proxy_host: str | None,
    proxy_port: int | None,
) -> dict[str, Any] | None:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if not host:
        return None
    base = f"https://{host}"

    code, rh, body = await _fetch_url(url, proxy_host, proxy_port, timeout=5.5)
    if code != 200 or not body:
        return None
    final_url = rh.get("_final_url") or url
    txt = body.decode("utf-8", "ignore")
    low = txt.lower()

    # Reject parking / generic error / Cloudflare challenge / normal new-api login pages
    if any(b in low for b in ("just a moment...", "attention required! | cloudflare", "domain for sale", "parked domain")):
        return None
    if "/api/status" in low and "new-api" in low and "status page" not in low and "uptime" not in low:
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

    # 2. Atlassian Statuspage / Instatus / BetterStack JSON check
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
            if eng == "statuspage" and isinstance(j, dict) and isinstance(j.get("status"), dict):
                comps = j.get("components") if isinstance(j.get("components"), list) else []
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
            if eng == "instatus" and isinstance(j, dict) and isinstance(j.get("page"), dict):
                st = str(j["page"].get("status") or "").upper()
                return {
                    "url": final_url,
                    "engine": "instatus",
                    "title": str(j["page"].get("name") or page_title or "Instatus")[:72],
                    "status": "operational" if st == "UP" else "degraded",
                    "checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                }
            if eng == "gatus" and isinstance(j, list) and j and isinstance(j[0], dict) and "results" in j[0]:
                tot_g = len(j)
                ok_g = sum(1 for ep_o in j if (ep_o.get("results") or [{}])[-1].get("success") is True)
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
    root_to_doms, explicit = _load_active_roots()
    print(f"[status] Active roots: {len(root_to_doms)}, stations with explicit status links: {len(explicit)}", flush=True)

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
    if args.proxy:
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
    station_results: dict[str, dict[str, Any]] = {}

    async def _probe(u: str, doms: set[str]) -> None:
        async with sem:
            info = await inspect_status_candidate(u, proxy_host, proxy_port)
        if not info:
            return
        for d in doms:
            cur = station_results.get(d)
            # Prefer structured engines with uptime/monitorCount over custom-status
            score_new = (3 if info.get("uptime24h") is not None else 0) + (2 if info.get("monitorCount") else 0) + (1 if info.get("engine") != "custom-status" else 0)
            score_old = -1 if not cur else ((3 if cur.get("uptime24h") is not None else 0) + (2 if cur.get("monitorCount") else 0) + (1 if cur.get("engine") != "custom-status" else 0))
            if score_new > score_old:
                station_results[d] = info

    t1 = time.perf_counter()
    await asyncio.gather(*(_probe(u, doms) for u, doms in url_to_doms.items()))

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
    args = ap.parse_args()
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())
    asyncio.run(run_async(args))


if __name__ == "__main__":
    main()
