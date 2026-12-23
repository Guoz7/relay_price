#!/usr/bin/env python3
"""Offline high-concurrency Gate 1 iframe & SameSite cookie pre-probe for RelayPrice.

Probes active relay stations' HTTP headers before users ever click "开窗",
classifying each station into deterministic Gate 1 policies:
  - OPEN       : no X-Frame-Options/CSP block, no CF challenge, no SameSite=Lax/Strict cookie trap
  - COMPANION  : no frame block, but SameSite=Lax/Strict cookie or login wall -> needs native popup ("伴侣真窗")
  - BLOCKED    : X-Frame-Options: DENY/SAMEORIGIN or CSP frame-ancestors 'none'/'self'
  - CF_SHIELD  : cf-mitigated header or Cloudflare challenge HTML
  - REDIRECT   : cross-domain 301/302/307/308 redirect
  - TIMEOUT    : >8s timeout or connection error

Writes data/iframe-policies.json (merging with existing fresh entries).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import ssl
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
OUT_PATH = DATA / "iframe-policies.json"

FRAME_ANCESTORS_RE = re.compile(r"frame-ancestors\s+([^;]+)", re.I)
SAMESITE_RE = re.compile(r"SameSite\s*=\s*(Lax|Strict)", re.I)
CF_CHALLENGE_RE = re.compile(
    r"cf_chl|challenge-platform|just a moment|attention required|verify you are human|cf-turnstile",
    re.I,
)
NEWAPI_COOKIE_HINT_RE = re.compile(r"new-api|one-api|veloera|done-hub|session|token", re.I)


def load_priority_domains(limit: int) -> list[str]:
    """Select highest-priority active domains: flagship + verified + deepseek-v3.2 + top score."""
    ordered: list[str] = []
    seen: set[str] = set()

    def add(d: str) -> None:
        dl = d.strip().lower()
        if dl and dl not in seen:
            seen.add(dl)
            ordered.append(dl)

    # Always probe self-operated + core verified first
    for d in ("agentied.top", "api.odys.work"):
        add(d)

    # Verified domains from core.json
    core_path = SNAP_DIR / "core.json"
    if core_path.exists():
        core = json.loads(core_path.read_text(encoding="utf-8"))
        for d in (core.get("verifications") or {}).keys():
            add(d)

    # deepseek-v3.2 stations from evidence-m-deepseek-v3.2.json
    ds32_path = SNAP_DIR / "evidence-m-deepseek-v3.2.json"
    if ds32_path.exists():
        ds32 = json.loads(ds32_path.read_text(encoding="utf-8"))
        for d in ds32.keys():
            add(d)

    # Top scored active stations from stations.json
    st_path = SNAP_DIR / "stations.json"
    if st_path.exists():
        st = json.loads(st_path.read_text(encoding="utf-8"))
        rows = st.get("rows") or []
        # rows[0]=domain, rows[3]=score, rows[5]=status
        active_rows = [r for r in rows if isinstance(r, list) and len(r) > 5 and r[5] == "active"]
        active_rows.sort(key=lambda r: float(r[3] or 0), reverse=True)
        for r in active_rows:
            add(str(r[0]))
            if limit > 0 and len(ordered) >= limit:
                break

    return ordered[:limit] if limit > 0 else ordered


async def probe_one(
    domain: str,
    sem: asyncio.Semaphore,
    timeout: float,
    ssl_ctx: ssl.SSLContext,
) -> tuple[str, dict[str, Any]]:
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    url = f"https://{domain}/"
    async with sem:
        try:
            import urllib.request

            def _sync_fetch() -> dict[str, Any]:
                class NoRedirect(urllib.request.HTTPRedirectHandler):
                    def redirect_request(self, req, fp, code, msg, headers, newurl):
                        return None

                opener = urllib.request.build_opener(
                    NoRedirect(),
                    urllib.request.HTTPSHandler(context=ssl_ctx),
                )
                req = urllib.request.Request(
                    url,
                    headers={
                        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
                        "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
                    },
                )
                try:
                    resp = opener.open(req, timeout=timeout)
                    status = resp.status
                    headers = resp.headers
                    body_head = resp.read(2500).decode("utf-8", "ignore")
                    resp.close()
                except urllib.error.HTTPError as he:
                    status = he.code
                    headers = he.headers
                    try:
                        body_head = he.read(2500).decode("utf-8", "ignore")
                    except Exception:
                        body_head = ""

                # 1. Cross-domain redirect check
                if status in (301, 302, 303, 307, 308):
                    loc = str(headers.get("Location") or "").strip()
                    if loc:
                        parsed = urllib.parse.urlparse(urllib.parse.urljoin(url, loc))
                        if parsed.hostname and parsed.hostname.lower() != domain.lower():
                            return {
                                "policy": "REDIRECT",
                                "detail": f"重定向至 {parsed.hostname}",
                                "status": status,
                                "probed_at": now_iso,
                            }

                # 2. Cloudflare challenge check
                cf_mit = str(headers.get("cf-mitigated") or "").lower()
                if "challenge" in cf_mit or (status in (403, 503) and CF_CHALLENGE_RE.search(body_head)):
                    return {
                        "policy": "CF_SHIELD",
                        "detail": f"Cloudflare 人机验证 ({status})",
                        "status": status,
                        "probed_at": now_iso,
                    }

                # 3. X-Frame-Options check
                xfo = str(headers.get("X-Frame-Options") or "").strip().upper()
                if "DENY" in xfo or "SAMEORIGIN" in xfo:
                    return {
                        "policy": "BLOCKED",
                        "detail": f"X-Frame-Options: {xfo}",
                        "status": status,
                        "probed_at": now_iso,
                    }

                # 4. CSP frame-ancestors check
                csp = str(headers.get("Content-Security-Policy") or "")
                m = FRAME_ANCESTORS_RE.search(csp)
                if m:
                    anc = m.group(1).strip()
                    anc_tokens = {tok.strip().lower().rstrip("/") for tok in anc.split() if tok.strip()}
                    allows_agentied = bool(
                        anc_tokens & {"*", "https:", "https://agentied.work", "https://*.agentied.work"}
                    )
                    if "'none'" in anc_tokens or (not allows_agentied and ("'self'" in anc_tokens or bool(anc_tokens))):
                        return {
                            "policy": "BLOCKED",
                            "detail": f"CSP frame-ancestors: {anc[:60]}",
                            "status": status,
                            "probed_at": now_iso,
                        }

                # 5. SameSite=Lax/Strict cookie check -> needs native popup ("伴侣真窗") for login persistence
                set_cookies = headers.get_all("Set-Cookie") or []
                cookie_joined = "; ".join(set_cookies)
                if SAMESITE_RE.search(cookie_joined):
                    return {
                        "policy": "COMPANION",
                        "detail": "存在 SameSite 登录 Cookie，需伴侣真窗防掉线",
                        "status": status,
                        "probed_at": now_iso,
                    }

                if status >= 500 or status == 404:
                    return {
                        "policy": "TIMEOUT",
                        "detail": f"入口 HTTP {status}",
                        "status": status,
                        "probed_at": now_iso,
                    }

                # 6. No frame restriction and no SameSite trap -> OPEN (previewable)
                return {
                    "policy": "OPEN",
                    "detail": f"无嵌框拦截 (HTTP {status})",
                    "status": status,
                    "probed_at": now_iso,
                }

            res = await asyncio.to_thread(_sync_fetch)
            return domain, res
        except Exception as exc:
            err_name = type(exc).__name__
            return domain, {
                "policy": "TIMEOUT",
                "detail": f"探测超时或连接异常 ({err_name})",
                "status": 0,
                "probed_at": now_iso,
            }


def load_domains_file(domains_file: Path) -> list[str]:
    """Load newline-delimited domains from scheduler output file (deduplicated, preserving order)."""
    ordered: list[str] = []
    seen: set[str] = set()
    if not domains_file.is_file():
        return ordered
    for line in domains_file.read_text(encoding="utf-8").splitlines():
        dl = line.strip().lower()
        if dl and not dl.startswith("#") and dl not in seen:
            seen.add(dl)
            ordered.append(dl)
    return ordered


async def run_probe(
    limit: int,
    concurrency: int,
    timeout: float,
    *,
    domains_file: Path | None = None,
    merge: bool = True,
) -> None:
    existing: dict[str, Any] = {}
    if merge and OUT_PATH.exists():
        try:
            doc = json.loads(OUT_PATH.read_text(encoding="utf-8"))
            if isinstance(doc.get("stations"), dict):
                existing = doc["stations"]
        except Exception:
            existing = {}

    if domains_file is not None:
        domains = load_domains_file(domains_file)
    else:
        domains = load_priority_domains(limit)

    if not domains:
        print(f"iframe-policies.json unchanged: probed=0 total={len(existing)}")
        return

    ssl_ctx = ssl.create_default_context()
    ssl_ctx.check_hostname = False
    ssl_ctx.verify_mode = ssl.CERT_NONE

    sem = asyncio.Semaphore(concurrency)
    tasks = [probe_one(d, sem, timeout, ssl_ctx) for d in domains]
    results = await asyncio.gather(*tasks)

    counts: dict[str, int] = {}
    for dom, info in results:
        existing[dom] = info
        p = info.get("policy", "UNKNOWN")
        counts[p] = counts.get(p, 0) + 1

    payload = {
        "schema": 1,
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "count": len(existing),
        "last_batch_counts": counts,
        "stations": existing,
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"iframe-policies.json written: probed={len(domains)} total={len(existing)} counts={counts}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Pre-probe Gate 1 iframe/SameSite policies")
    ap.add_argument("--limit", type=int, default=450, help="Max priority stations to probe (0=all)")
    ap.add_argument("--concurrency", type=int, default=55, help="Concurrent probes")
    ap.add_argument("--timeout", type=float, default=6.5, help="Per-station timeout seconds")
    ap.add_argument("--domains-file", type=Path, default=None, help="Newline-delimited target domains file (e.g. from scheduler.py)")
    ap.add_argument(
        "--merge",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Merge probed results into existing data/iframe-policies.json (default: True)",
    )
    args = ap.parse_args()
    asyncio.run(
        run_probe(
            args.limit,
            args.concurrency,
            args.timeout,
            domains_file=args.domains_file,
            merge=args.merge,
        )
    )


if __name__ == "__main__":
    main()
