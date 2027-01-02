#!/usr/bin/env python3
"""Offline high-concurrency Gate 1 iframe & SameSite cookie pre-probe for RelayPrice.

Probes active relay stations' HTTP headers before users ever click "开窗",
classifying each station into deterministic Gate 1 policies:
  - OPEN       : no X-Frame-Options/CSP block, no CF challenge, no SameSite=Lax/Strict cookie trap
  - COMPANION  : no frame block, but SameSite=Lax/Strict cookie -> needs native popup ("伴侣真窗")
  - BLOCKED    : X-Frame-Options: DENY/SAMEORIGIN or CSP frame-ancestors 'none'/'self'
  - CF_SHIELD  : cf-mitigated header or Cloudflare challenge HTML
  - REDIRECT   : cross-domain 301/302/303/307/308 redirect
  - TIMEOUT    : no conclusive observation from this attempt

Writes confirmed policies to data/iframe-policies.json. In the scheduled merge,
/tmp/iframe_batch.txt becomes the acknowledgement receipt after snapshot readback.
"""
from __future__ import annotations

import argparse
import asyncio
import http.client
import json
import os
import re
import socket
import ssl
import sys
import tempfile
import urllib.parse
from datetime import datetime, timezone
from email.message import Message
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

from probe_l3_image_truth import is_public_ip
from verify_model import is_blocked_host

DATA = ROOT / "data"
SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
OUT_PATH = DATA / "iframe-policies.json"
SCHEDULED_BATCH = Path("/tmp/iframe_batch.txt")
CONFIRMED_POLICIES = {"OPEN", "COMPANION", "BLOCKED", "CF_SHIELD", "REDIRECT"}
REDIRECT_CODES = {301, 302, 303, 307, 308}
TRANSIENT_CODES = {408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529}

FRAME_ANCESTORS_RE = re.compile(r"frame-ancestors\s+([^;]+)", re.I)
SAMESITE_RE = re.compile(r"SameSite\s*=\s*(Lax|Strict)", re.I)
CF_CHALLENGE_RE = re.compile(
    r"cf[-_]chl|challenge-platform|just a moment|attention required|verify you are human|cf-turnstile",
    re.I,
)
CF_INTERSTITIAL_RE = re.compile(
    r"(?:window\.)?_cf_chl_opt\s*=|<title[^>]*>\s*(?:just a moment\b|attention required[^<]*cloudflare)",
    re.I,
)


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


class UnsafeTarget(ValueError):
    """A domain or DNS answer outside the public station probe's scope."""


def classify_response(domain: str, status: int, headers: Message, body_head: str) -> tuple[str, str]:
    cf_mit = str(headers.get("cf-mitigated") or "").lower()
    error_interstitial = status == 403 or status in TRANSIENT_CODES
    if ("challenge" in cf_mit or CF_INTERSTITIAL_RE.search(body_head)
            or (error_interstitial and CF_CHALLENGE_RE.search(body_head))):
        return "CF_SHIELD", f"Cloudflare 人机验证 ({status})"

    if status in REDIRECT_CODES:
        try:
            loc = str(headers.get("Location") or "").strip()
            dest = urllib.parse.urlsplit(urllib.parse.urljoin(f"https://{domain}/", loc))
            host = dest.hostname
            if (host and dest.scheme in ("http", "https") and dest.username is None
                    and dest.password is None and dest.port in (None, 80, 443)
                    and not is_blocked_host(host) and host.rstrip(".") != domain.rstrip(".")):
                return "REDIRECT", f"重定向至 {host}"
        except ValueError:
            pass
        # Headers on an intermediate redirect cannot establish the landing page's policy.
        return "TIMEOUT", f"跳转落地页策略待核 (HTTP {status})"

    if status in (401, 403, 407):
        return "TIMEOUT", f"入口要求授权或拒绝访问 (HTTP {status})"
    if not 200 <= status < 300 or status in (204, 205):
        return "TIMEOUT", f"入口 HTTP {status}"

    xfo = str(headers.get("X-Frame-Options") or "").upper()
    for value in ("DENY", "SAMEORIGIN"):
        if value in xfo:
            return "BLOCKED", f"X-Frame-Options: {value}"

    csp = str(headers.get("Content-Security-Policy") or "")
    match = FRAME_ANCESTORS_RE.search(csp)
    if match:
        ancestors = match.group(1).strip()
        tokens = {token.lower().rstrip("/") for token in ancestors.split()}
        allows_agentied = tokens & {"*", "https:", "https://agentied.work", "https://*.agentied.work"}
        if "'none'" in tokens or (tokens and not allows_agentied):
            return "BLOCKED", f"CSP frame-ancestors: {ancestors[:60]}"

    if any(SAMESITE_RE.search(cookie) for cookie in headers.get_all("Set-Cookie") or ()):
        return "COMPANION", "存在 SameSite 登录 Cookie，需伴侣真窗防掉线"
    return "OPEN", f"无嵌框拦截 (HTTP {status})"


def fetch_response(domain: str, address: tuple, timeout: float,
                   ssl_ctx: ssl.SSLContext) -> tuple[int, Message, str]:
    """Connect to the checked sockaddr once, keeping the station hostname for TLS and Host."""
    family, kind, proto, _, sockaddr = address
    with socket.socket(family, kind, proto) as raw:
        raw.settimeout(timeout)
        raw.connect(sockaddr)
        with ssl_ctx.wrap_socket(raw, server_hostname=domain.rstrip(".")) as tls:
            conn = http.client.HTTPSConnection(domain, timeout=timeout, context=ssl_ctx)
            conn.sock = tls
            try:
                conn.request("GET", "/", headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
                    "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
                    "Connection": "close",
                })
                with conn.getresponse() as resp:
                    body = ""
                    inspect_body = 200 <= resp.status < 300 or resp.status == 403 or resp.status in TRANSIENT_CODES
                    if inspect_body and "challenge" not in (resp.headers.get("cf-mitigated") or "").lower():
                        try:
                            body = resp.read(2500).decode("utf-8", "ignore")
                        except (OSError, http.client.HTTPException):
                            if 200 <= resp.status < 300:
                                raise
                            # A 403 remains terminal even if its body was truncated.
                    return resp.status, resp.headers, body
            finally:
                conn.close()


def retry_delay(retry_after: str | None) -> float | None:
    """Defer a long Retry-After to the next scheduled run."""
    if not retry_after:
        return 1.0
    try:
        if retry_after.strip().isdigit():
            seconds = int(retry_after.strip())
        else:
            seconds = (parsedate_to_datetime(retry_after) - datetime.now(timezone.utc)).total_seconds()
    except (ValueError, TypeError, OverflowError):
        return 1.0
    return max(1.0, seconds) if seconds <= 5.0 else None


async def probe_one(
    domain: str,
    sem: asyncio.Semaphore,
    timeout: float,
    ssl_ctx: ssl.SSLContext,
) -> tuple[str, dict[str, Any]]:
    loop = asyncio.get_running_loop()
    for attempt in range(2):
        delay = None
        status = 0
        policy = "TIMEOUT"
        try:
            if is_blocked_host(domain):
                raise UnsafeTarget
            async with sem:
                deadline = loop.time() + timeout
                addresses = await asyncio.wait_for(
                    loop.getaddrinfo(domain, 443, type=socket.SOCK_STREAM), timeout
                )
                if not addresses:
                    raise socket.gaierror(socket.EAI_AGAIN, "no DNS answers")
                if any(not is_public_ip(address[4][0]) for address in addresses):
                    raise UnsafeTarget
                remaining = deadline - loop.time()
                if remaining <= 0:
                    raise TimeoutError
                # A second attempt can use another public address of the same station.
                address = addresses[attempt % len(addresses)]
                status, headers, body = await asyncio.to_thread(
                    fetch_response, domain, address, remaining, ssl_ctx
                )
            policy, detail = classify_response(domain, status, headers, body)
            if policy == "TIMEOUT" and status in TRANSIENT_CODES:
                delay = retry_delay(headers.get("Retry-After"))
        except UnsafeTarget:
            detail = "目标不是允许探测的公网域名"
        except ssl.SSLError as exc:
            detail = f"入口 TLS 验证失败 ({type(exc).__name__})"
        except (OSError, http.client.HTTPException) as exc:
            detail = f"探测超时或连接异常 ({type(exc).__name__})"
            if not isinstance(exc, socket.gaierror) or exc.errno == socket.EAI_AGAIN:
                delay = 1.0
        if delay is None or attempt:
            break
        await asyncio.sleep(delay)

    return domain, {
        "policy": policy,
        "detail": detail,
        "status": status,
        "probed_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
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


def replace_text(path: Path, content: str) -> None:
    """Publish a complete UTF-8 file in one rename, including an empty queue receipt."""
    path.parent.mkdir(parents=True, exist_ok=True)
    output = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=path.parent,
                                         prefix=path.name + ".", suffix=".tmp", delete=False)
    tmp = Path(output.name)
    try:
        with output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        if path.is_file() and not path.is_symlink():
            tmp.chmod(path.stat().st_mode & 0o777)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def read_stations(path: Path) -> dict[str, Any]:
    doc = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(doc, dict) or not isinstance(doc.get("stations"), dict):
        raise ValueError(f"Expected a station map in {path}")
    return doc["stations"]


async def run_probe(
    limit: int,
    concurrency: int,
    timeout: float,
    *,
    domains_file: Path | None = None,
    merge: bool = True,
) -> None:
    receipt = domains_file if merge and domains_file == SCHEDULED_BATCH else None
    if domains_file is not None:
        if receipt is not None and receipt.is_symlink():
            raise ValueError("The scheduled iframe batch must be a regular file")
        try:
            domains = load_domains_file(domains_file)
        finally:
            # The existing ack step consumes this exact path. Any interrupted run fails closed.
            if receipt is not None:
                replace_text(receipt, "")
    else:
        domains = load_priority_domains(limit)

    if not domains:
        print("iframe-policies.json unchanged: probed=0")
        return
    if concurrency < 1 or not (0 < timeout < float("inf")):
        raise ValueError("concurrency and timeout must be positive and finite")

    ssl_ctx = ssl.create_default_context()
    sem = asyncio.Semaphore(concurrency)
    results = await asyncio.gather(*(probe_one(d, sem, timeout, ssl_ctx) for d in domains))

    confirmed: dict[str, dict[str, Any]] = {}
    counts: dict[str, int] = {}
    for domain, info in results:
        policy = info["policy"]
        counts[policy] = counts.get(policy, 0) + 1
        if policy in CONFIRMED_POLICIES:
            confirmed[domain] = info

    if not confirmed:
        # No station obtained fresh evidence, so even the snapshot timestamp stays as it was.
        print(f"iframe-policies.json unchanged: probed={len(domains)} confirmed=0 counts={counts}")
        return

    existing: dict[str, Any] = {}
    if merge:
        # Read immediately before merging, and never silently replace an unreadable snapshot.
        try:
            existing = read_stations(OUT_PATH)
        except FileNotFoundError:
            pass
    existing.update(confirmed)
    payload = {
        "schema": 1,
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "count": len(existing),
        "last_batch_counts": counts,
        "stations": existing,
    }
    replace_text(OUT_PATH, json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    persisted = read_stations(OUT_PATH)
    if any(persisted.get(domain) != info for domain, info in confirmed.items()):
        raise RuntimeError("Persisted iframe policies differ from this batch; acknowledgement withheld")
    if receipt is not None:
        replace_text(receipt, "".join(domain + "\n" for domain in domains if domain in confirmed))
    print(f"iframe-policies.json written: probed={len(domains)} total={len(existing)} "
          f"confirmed={len(confirmed)} counts={counts}")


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
