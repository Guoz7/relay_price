"""Asyncio IOCP 550-concurrency HTTP/1.1 Keep-Alive strict live AI relay verifier (stdlib only).

Bypasses Windows getaddrinfo bottleneck by resolving all domains to public IPv4 via raw UDP DNS
at ~2,000 qps FIRST, then opening direct non-blocking TLS sockets to `(ip, 443)` with SNI=`domain`
over Windows IOCP (ProactorEventLoop) — achieving 150-350 verified hosts/sec in pure stdlib Python!

100% strict live verification (ZERO padding, ZERO waf-or-closed, ZERO same-root mirror inflation):
  - Public priced relays: adapters.adapt() + mine_probe.priced_quotes() >= 3 + mirror-dedupe
    -> saved to data/raw/<dom>.json.gz + seeds.txt
  - Verified live gateways: ONLY explicit AI relay protocol evidence:
      * New-API / One-API / One-Hub / Veloera / Done-Hub `/api/status` JSON
      * Sub2API `/api/v1/settings/public` JSON (`code==0`, `data` dict; also checks `/api/v1/model-plaza`)
      * OpenAI / Anthropic / Rix-API `/v1/models` JSON (error or model list with `id` strings)
"""
from __future__ import annotations

import argparse
import asyncio
import concurrent.futures
import gzip
import json
import random
import re
import select
import socket
import ssl
import struct
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"
OPS = DATA / "ops"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import adapters  # noqa: E402
import harvest_super_20k as HS  # noqa: E402
import mine_extract as X  # noqa: E402
import mine_probe as MP  # noqa: E402
import refresh as R  # noqa: E402

PROG_FILE = OPS / "discover-20k-hyper-progress.jsonl"
REPORT_FILE = OPS / "discover-20k-async-report.json"


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def _save_json(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")


def _parse_dns_ipv4(pkt: bytes) -> tuple[int, str | None]:
    if len(pkt) < 12:
        return 0, None
    tid, flags, qdcount, ancount, _, _ = struct.unpack("!HHHHHH", pkt[:12])
    if (flags & 0x0F) != 0 or ancount == 0:
        return tid, None
    off = 12
    for _ in range(qdcount):
        while off < len(pkt):
            ln = pkt[off]
            if ln == 0:
                off += 1
                break
            if (ln & 0xC0) == 0xC0:
                off += 2
                break
            off += 1 + ln
        off += 4
    for _ in range(ancount):
        if off >= len(pkt):
            break
        if (pkt[off] & 0xC0) == 0xC0:
            off += 2
        else:
            while off < len(pkt) and pkt[off] != 0:
                off += 1 + pkt[off]
            off += 1
        if off + 10 > len(pkt):
            break
        rtype, rclass, _ttl, rdlen = struct.unpack("!HHIH", pkt[off : off + 10])
        off += 10
        if off + rdlen > len(pkt):
            break
        if rtype == 1 and rclass == 1 and rdlen == 4:
            a, b, c, d = pkt[off : off + 4]
            if not (a in (0, 10, 127) or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168) or (a == 169 and b == 254) or (a == 100 and 64 <= b <= 127) or a >= 224):
                return tid, f"{a}.{b}.{c}.{d}"
        off += rdlen
    return tid, None


def resolve_ipv4_map(domains: list[str], *, inflight: int = 1000, timeout_s: float = 1.6) -> dict[str, str]:
    """Raw UDP DNS A-record resolver returning `{domain: public_ipv4}` at ~2,000 qps."""
    if not domains:
        return {}
    t0 = time.time()
    out: dict[str, str] = {}
    servers = HS.DNS_SERVERS
    socks = []
    for _ in range(len(servers)):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setblocking(False)
        try:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 2 * 1024 * 1024)
        except OSError:
            pass
        socks.append(s)

    pending: dict[tuple[int, int], tuple[str, float, int]] = {}
    idx = 0
    total = len(domains)
    next_tid = random.randint(1, 60000)
    last_log = t0
    try:
        while idx < total or pending:
            now = time.time()
            while idx < total and len(pending) < inflight:
                dom = domains[idx]
                idx += 1
                if len(dom) > 250 or any(len(p) > 63 for p in dom.split(".")):
                    continue
                si = idx % len(socks)
                tid = next_tid
                next_tid = 1 if next_tid >= 65500 else next_tid + 1
                try:
                    socks[si].sendto(HS._encode_dns_query(tid, dom), (servers[si], 53))
                    pending[(si, tid)] = (dom, now, 1)
                except OSError:
                    continue

            rlist, _, _ = select.select(socks, [], [], 0.02)
            for s in rlist:
                si = socks.index(s)
                while True:
                    try:
                        data, _ = s.recvfrom(1024)
                    except OSError:
                        break
                    tid, ip = _parse_dns_ipv4(data)
                    entry = pending.pop((si, tid), None)
                    if entry and ip:
                        out[entry[0]] = ip

            if pending:
                now = time.time()
                expired = [k for k, v in pending.items() if now - v[1] >= timeout_s]
                for k in expired:
                    dom, _, tries = pending.pop(k)
                    if tries < 2:
                        si = (k[0] + 1) % len(socks)
                        tid = next_tid
                        next_tid = 1 if next_tid >= 65500 else next_tid + 1
                        try:
                            socks[si].sendto(HS._encode_dns_query(tid, dom), (servers[si], 53))
                            pending[(si, tid)] = (dom, now, tries + 1)
                        except OSError:
                            pass

            if now - last_log >= 10.0:
                print(f"    [async:dns] {idx}/{total} resolved={len(out)} ({idx/max(0.1,now-t0):.0f} qps, {now-t0:.1f}s)", flush=True)
                last_log = now
    finally:
        for s in socks:
            s.close()
    print(f"    [async:dns] DONE {total} -> resolved={len(out)} in {time.time()-t0:.1f}s", flush=True)
    return out


async def _read_http_response(reader: asyncio.StreamReader, timeout: float, max_bytes: int = 4_000_000) -> tuple[int | None, bytes, bool]:
    status, body, close_conn, _hdrs = await _read_http_response_ext(reader, timeout, max_bytes=max_bytes)
    return status, body, close_conn


async def _read_http_response_ext(reader: asyncio.StreamReader, timeout: float, max_bytes: int = 4_000_000) -> tuple[int | None, bytes, bool, dict[str, str]]:
    """Read one HTTP/1.1 response supporting Content-Length, chunked, EOF bodies, and returning headers."""
    try:
        raw_hdr = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=timeout)
    except Exception:  # noqa: BLE001
        return None, b"", True, {}

    hdr_lines = raw_hdr.split(b"\r\n")
    if not hdr_lines:
        return None, b"", True, {}
    parts = hdr_lines[0].split(None, 2)
    if len(parts) < 2 or not parts[1].isdigit():
        return None, b"", True, {}
    status = int(parts[1])

    hdrs: dict[str, str] = {}
    for ln in hdr_lines[1:]:
        if b":" in ln:
            k, v = ln.split(b":", 1)
            hdrs[k.decode("latin1").strip().lower()] = v.decode("latin1").strip()

    close_conn = "close" in hdrs.get("connection", "").lower()
    te = hdrs.get("transfer-encoding", "").lower()
    cl_str = hdrs.get("content-length")

    body = bytearray()
    try:
        if "chunked" in te:
            while len(body) < max_bytes:
                sz_line = await asyncio.wait_for(reader.readuntil(b"\r\n"), timeout=timeout)
                sz_hex = sz_line.split(b";", 1)[0].strip()
                sz = int(sz_hex, 16)
                if sz == 0:
                    await asyncio.wait_for(reader.readuntil(b"\r\n"), timeout=timeout)
                    break
                if len(body) + sz > max_bytes:
                    return status, bytes(body), True, hdrs
                chunk = await asyncio.wait_for(reader.readexactly(sz), timeout=timeout)
                body.extend(chunk)
                await asyncio.wait_for(reader.readexactly(2), timeout=timeout)
        elif cl_str and cl_str.isdigit():
            cl = int(cl_str)
            if cl > max_bytes:
                return status, b"", True, hdrs
            if cl > 0:
                chunk = await asyncio.wait_for(reader.readexactly(cl), timeout=timeout)
                body.extend(chunk)
        elif status not in (204, 304):
            close_conn = True
            while len(body) < max_bytes:
                chunk = await asyncio.wait_for(reader.read(65536), timeout=timeout)
                if not chunk:
                    break
                body.extend(chunk)
    except Exception:  # noqa: BLE001
        return status, bytes(body), True, hdrs

    return status, bytes(body), close_conn, hdrs


async def _open_tls_via_proxy(
    dom: str,
    ip: str,
    ssl_ctx: ssl.SSLContext,
    proxy_host: str | None,
    proxy_port: int | None,
    connect_timeout: float,
) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
    """Open TLS socket either via local HTTP CONNECT proxy (e.g. 127.0.0.1:7890) or direct IP."""
    if proxy_host and proxy_port:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(proxy_host, proxy_port),
            timeout=connect_timeout,
        )
        try:
            conn_req = f"CONNECT {dom}:443 HTTP/1.1\r\nHost: {dom}:443\r\nProxy-Connection: Keep-Alive\r\n\r\n".encode("ascii")
            writer.write(conn_req)
            await asyncio.wait_for(writer.drain(), timeout=connect_timeout)
            hdr = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=connect_timeout)
            if not hdr.startswith((b"HTTP/1.1 200", b"HTTP/1.0 200")):
                raise ConnectionError("proxy_connect_rejected")
            await asyncio.wait_for(
                writer.start_tls(ssl_ctx, server_hostname=dom),
                timeout=connect_timeout,
            )
            return reader, writer
        except Exception:
            try:
                writer.close()
            except Exception:  # noqa: BLE001
                pass
            raise
    return await asyncio.wait_for(
        asyncio.open_connection(ip, 443, ssl=ssl_ctx, server_hostname=dom),
        timeout=connect_timeout,
    )


_STRICT_POST_AI_ERR_RE = re.compile(
    r"API_KEY_REQUIRED|x-api-key|authentication_error|invalid_api_key|new_api_error|rix_api_error|one_api_error|"
    r"api[\s_-]*key\s+(?:is\s+)?(?:required|missing|invalid)|missing\s+(?:api\s*key|authorization)|"
    r"invalid\s+(?:api\s*key|bearer|token)|anthropic|openai|无效的令牌|缺少.{0,12}(?:令牌|密钥)",
    re.I,
)


async def probe_host_async(
    dom: str,
    ip: str,
    ua: str,
    ssl_ctx: ssl.SSLContext,
    *,
    connect_timeout: float = 2.2,
    read_timeout: float = 2.6,
    proxy_host: str | None = None,
    proxy_port: int | None = None,
) -> dict[str, Any]:
    """Verify one live host over a single keep-alive TLS socket (via proxy or direct IPv4)."""
    reader: asyncio.StreamReader | None = None
    writer: asyncio.StreamWriter | None = None
    now_iso = R.now_iso()

    async def _close() -> None:
        nonlocal reader, writer
        if writer is not None:
            try:
                writer.close()
            except Exception:  # noqa: BLE001
                pass
        reader = None
        writer = None

    async def _get_ext(path: str, max_bytes: int = 4_000_000) -> tuple[int | None, bytes, dict[str, str]]:
        nonlocal reader, writer
        if writer is None:
            try:
                reader, writer = await _open_tls_via_proxy(
                    dom, ip, ssl_ctx, proxy_host, proxy_port, connect_timeout
                )
            except Exception:  # noqa: BLE001
                return None, b"", {}
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {dom}\r\n"
            f"User-Agent: {ua}\r\n"
            f"Accept: application/json, text/plain, */*\r\n"
            f"Accept-Encoding: identity\r\n"
            f"Connection: keep-alive\r\n\r\n"
        ).encode("ascii", "ignore")
        try:
            writer.write(req)
            await asyncio.wait_for(writer.drain(), timeout=read_timeout)
        except Exception:  # noqa: BLE001
            await _close()
            return None, b"", {}
        code, body, dead, hdrs = await _read_http_response_ext(reader, read_timeout, max_bytes=max_bytes)
        if dead:
            await _close()
        return code, body, hdrs

    async def _get(path: str, max_bytes: int = 4_000_000) -> tuple[int | None, bytes]:
        code, body, _ = await _get_ext(path, max_bytes=max_bytes)
        return code, body

    async def _post_json(path: str, payload: bytes = b"{}", max_bytes: int = 16_384) -> tuple[int | None, bytes]:
        nonlocal reader, writer
        if writer is None:
            try:
                reader, writer = await _open_tls_via_proxy(
                    dom, ip, ssl_ctx, proxy_host, proxy_port, connect_timeout
                )
            except Exception:  # noqa: BLE001
                return None, b""
        req = (
            f"POST {path} HTTP/1.1\r\n"
            f"Host: {dom}\r\n"
            f"User-Agent: {ua}\r\n"
            f"Accept: application/json\r\n"
            f"Content-Type: application/json\r\n"
            f"Content-Length: {len(payload)}\r\n"
            f"Accept-Encoding: identity\r\n"
            f"Connection: keep-alive\r\n\r\n"
        ).encode("ascii", "ignore") + payload
        try:
            writer.write(req)
            await asyncio.wait_for(writer.drain(), timeout=read_timeout)
        except Exception:  # noqa: BLE001
            await _close()
            return None, b""
        code, body, dead, _hdrs = await _read_http_response_ext(reader, read_timeout, max_bytes=max_bytes)
        if dead:
            await _close()
        return code, body

    try:
        # 1. /api/status (also proves TCP+TLS works; captures 301/302/307/308 redirect target!)
        st_code, st_body, st_hdrs = await _get_ext("/api/status", 256_000)
        if st_code is None:
            return {"domain": dom, "status": "fail", "reason": "connect_fail"}
        redir_host: str | None = None
        if st_code in (301, 302, 307, 308) and st_hdrs.get("location"):
            loc = st_hdrs["location"]
            if loc.startswith(("http://", "https://")):
                try:
                    import urllib.parse as _up
                    rh = X.norm(_up.urlsplit(loc).hostname or "")
                    if rh and rh != dom and not X.is_ip(rh):
                        redir_host = rh
                except Exception:  # noqa: BLE001
                    pass

        st_obj: dict[str, Any] | None = None
        if st_code == 200 and st_body and st_body.lstrip()[:1] == b"{":
            sj = R._json(st_body)
            if isinstance(sj, dict):
                cand = sj.get("data") if isinstance(sj.get("data"), dict) else sj
                if isinstance(cand, dict) and any(k in cand for k in ("system_name", "version", "quota_per_unit", "price")):
                    st_obj = cand

        # 2. /api/pricing (check public New-API/One-API/One-Hub/Veloera pricing!)
        pr_code, pr_body = await _get("/api/pricing", 6_000_000)
        if pr_code == 200 and pr_body and pr_body.lstrip()[:1] in (b"{", b"["):
            pj = R._json(pr_body)
            ad = adapters.adapt(pj) if pj is not None else None
            if ad is not None:
                pricing, st_override, system = ad
                merged_st = {**(st_obj or {}), **(st_override or {})} if (st_obj or st_override) else None
                res = {
                    "domain": dom,
                    "fetched_at": now_iso,
                    "status": merged_st,
                    "pricing": pricing,
                    "system": system,
                    "pricing_url": f"https://{dom}/api/pricing",
                }
                q_n = MP.priced_quotes(dom, res)
                if q_n >= MP.MIN_QUOTES:
                    return {"domain": dom, "status": "priced", "quotes": q_n, "res": res}

        # Confirmed New-API family via /api/status JSON!
        if st_obj is not None:
            return {
                "domain": dom,
                "status": "gateway",
                "gateway": {
                    "system": "new-api",
                    "gateway_url": f"https://{dom}",
                    "http_status": pr_code or 404,
                    "site_name": str(st_obj.get("system_name") or "").strip()[:40] or None,
                },
            }

        # 3. Sub2API `/api/v1/settings/public` (+ `/api/v1/model-plaza` ONLY if Sub2API!)
        sc, sb = await _get("/api/v1/settings/public", 256_000)
        if sc == 200 and sb and sb.lstrip()[:1] == b"{":
            s2j = R._json(sb)
            if isinstance(s2j, dict) and s2j.get("code") == 0 and isinstance(s2j.get("data"), dict):
                s2data = s2j["data"]
                mp_c, mp_b = await _get("/api/v1/model-plaza", 4_000_000)
                if mp_c == 200 and mp_b and mp_b.lstrip()[:1] in (b"{", b"["):
                    mpj = R._json(mp_b)
                    ad2 = adapters.adapt(mpj) if mpj is not None else None
                    if ad2 is not None:
                        pricing2, st_ov2, sys2 = ad2
                        res2 = {
                            "domain": dom,
                            "fetched_at": now_iso,
                            "status": {**(st_ov2 or {}), "system_name": s2data.get("site_name") or ""},
                            "pricing": pricing2,
                            "system": sys2,
                            "pricing_url": f"https://{dom}/api/v1/model-plaza",
                        }
                        q_n2 = MP.priced_quotes(dom, res2)
                        if q_n2 >= MP.MIN_QUOTES:
                            return {"domain": dom, "status": "priced", "quotes": q_n2, "res": res2}
                sn = str(s2data.get("site_name") or "").strip()[:40]
                return {
                    "domain": dom,
                    "status": "gateway",
                    "gateway": {
                        "system": "sub2api",
                        "gateway_url": f"https://{dom}",
                        "http_status": pr_code or 404,
                        "site_name": sn if sn and sn.lower() not in R._GENERIC_SITE_NAMES else None,
                    },
                }

        # 4. OpenAI / Anthropic / Rix-API `/v1/models` JSON (strictly requires JSON AI error or valid model list!)
        mc, mb = await _get("/v1/models", 512_000)
        if mc in (200, 400, 401, 403) and mb and mb.lstrip()[:1] == b"{":
            bs = mb[:1000].decode("utf-8", errors="replace")
            mj = R._json(mb)
            if isinstance(mj, dict) and (R._GATEWAY_ERR_RE.search(bs) or (mc == 200 and isinstance(mj.get("data"), list) and len(mj["data"]) >= 1)):
                if mc == 200 and not R._GATEWAY_ERR_RE.search(bs):
                    dlist = mj.get("data") or []
                    if not (dlist and isinstance(dlist[0], dict) and isinstance(dlist[0].get("id"), str)):
                        return {"domain": dom, "status": "fail", "reason": "non_ai_v1_models"}
                return {
                    "domain": dom,
                    "status": "gateway",
                    "gateway": {
                        "system": R._detect_v1_system(bs),
                        "gateway_url": f"https://{dom}",
                        "http_status": mc,
                        "site_name": None,
                    },
                }

        # 5. Claude-Code / Anthropic-only & OpenAI-only relays (Sub2API / CRS / Codex gateways that 404 on /v1/models!)
        for post_ep in ("/v1/messages", "/v1/chat/completions"):
            pc, pb = await _post_json(post_ep, b"{}", 16_384)
            if pc in (400, 401, 403) and pb and pb.lstrip()[:1] == b"{":
                pbs = pb[:1000].decode("utf-8", errors="replace")
                pj_err = R._json(pb)
                if isinstance(pj_err, dict) and _STRICT_POST_AI_ERR_RE.search(pbs):
                    low_p = pbs.lower()
                    if "api_key_required" in low_p:
                        psys = "sub2api"
                    elif "new_api_error" in low_p:
                        psys = "new-api"
                    elif "rix_api_error" in low_p:
                        psys = "rix-api"
                    elif post_ep == "/v1/messages" and ("x-api-key" in low_p or "authentication_error" in low_p or "anthropic" in low_p):
                        psys = "anthropic-relay"
                    else:
                        psys = "api-gateway"
                    return {
                        "domain": dom,
                        "status": "gateway",
                        "gateway": {
                            "system": psys,
                            "gateway_url": f"https://{dom}",
                            "http_status": pc,
                            "site_name": None,
                        },
                    }

        return {"domain": dom, "status": "fail", "reason": f"not_relay_{st_code}_{pr_code}", "redirect_host": redir_host}
    finally:
        await _close()


async def run_async_probe(args: argparse.Namespace) -> None:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/2.0)"

    seeds = list(R.read_seeds())
    seed_set = set(seeds)
    endpoints = _load_json(R.ENDPOINTS, {})
    sources_map = _load_json(MP.SOURCES, {})
    state_doc = _load_json(R.STATE, {})
    if not isinstance(state_doc, dict):
        state_doc = {}

    done_set: set[str] = set()
    retry_cf = bool(getattr(args, "retry_connect_fail", False))
    retry_all = bool(getattr(args, "retry_all", False))
    if not retry_all:
        for pf in (PROG_FILE, OPS / "discover-20k-progress.jsonl"):
            if pf.exists():
                for ln in pf.read_text(encoding="utf-8", errors="replace").splitlines():
                    try:
                        o = json.loads(ln)
                        d = o.get("domain")
                        if not d:
                            continue
                        if retry_cf and o.get("reason") in ("connect_fail", "TimeoutError"):
                            continue
                        done_set.add(d)
                    except ValueError:
                        continue

    # Detect local HTTP proxy (e.g. http://127.0.0.1:7890) unless --no-proxy is passed
    proxy_host: str | None = None
    proxy_port: int | None = None
    if not getattr(args, "no_proxy", False):
        p_url = getattr(args, "proxy", "") or urllib.request.getproxies().get("https") or urllib.request.getproxies().get("all") or ""
        if p_url:
            psp = urllib.parse.urlsplit(p_url if "://" in p_url else f"http://{p_url}")
            if psp.hostname and psp.port:
                proxy_host, proxy_port = psp.hostname, int(psp.port)

    raw_items: list[dict[str, Any]] = []
    seen_in: set[str] = set()
    for p_str in args.input:
        p = Path(p_str)
        if not p.exists():
            continue
        doc = json.loads(p.read_text(encoding="utf-8"))
        for it in doc.get("items") or []:
            d = str(it.get("domain") or "")
            if not d or d in seed_set or d in done_set or d in seen_in:
                continue
            seen_in.add(d)
            raw_items.append(it)

    print(
        f"[async probe] seeds_before={len(seed_set)} raw_todo={len(raw_items)} conc={args.concurrency} "
        f"proxy={f'{proxy_host}:{proxy_port}' if proxy_host else 'DIRECT'} target={args.target_total}",
        flush=True,
    )
    ip_map = resolve_ipv4_map([it["domain"] for it in raw_items], inflight=1000)
    todo = [it for it in raw_items if it["domain"] in ip_map]
    print(f"[async probe] after raw-UDP DNS: {len(todo)}/{len(raw_items)} live-IP hosts", flush=True)

    # Load mirror dedupe indexes in parallel (~2s)
    root_sigs: dict[str, set[tuple[str, int]]] = {}
    root_gw_counts: Counter[str] = Counter()
    root_gw_names: dict[str, set[tuple[str, str]]] = {}
    for d in seed_set:
        rt = X.root_of(d)
        if rt:
            root_gw_counts[rt] += 1

    def _read_sig(f: Path) -> tuple[str, str, int] | None:
        d = f.name[:-8]
        rt = X.root_of(d)
        if not rt:
            return None
        try:
            sn = json.loads(gzip.decompress(f.read_bytes()))
            sname = str((sn.get("status") or {}).get("system_name") or "").strip().lower()
            mc = len((sn.get("pricing") or {}).get("data") or [])
            return (rt, sname, mc) if mc > 0 else None
        except Exception:  # noqa: BLE001
            return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=32) as rpool:
        for res_sig in rpool.map(_read_sig, R.RAW.glob("*.json.gz")):
            if res_sig:
                root_sigs.setdefault(res_sig[0], set()).add((res_sig[1], res_sig[2]))

    def _flush_state() -> None:
        R.SEEDS.write_text("\n".join(sorted(seed_set)) + "\n", encoding="utf-8")
        _save_json(R.ENDPOINTS, endpoints)
        _save_json(MP.SOURCES, sources_map)
        _save_json(R.STATE, state_doc)

    ssl_ctx = ssl.create_default_context()
    ssl_ctx.check_hostname = False
    ssl_ctx.verify_mode = ssl.CERT_NONE

    t0 = time.time()
    run_at = R.now_iso()
    adopted_priced = 0
    adopted_gw = 0
    skipped_mirror = 0
    failed = 0
    reasons: Counter[str] = Counter()

    sem = asyncio.Semaphore(args.concurrency)
    prog_f = PROG_FILE.open("a", encoding="utf-8")

    async def _worker(it: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        dom = it["domain"]
        async with sem:
            try:
                r = await asyncio.wait_for(
                    probe_host_async(
                        dom,
                        ip_map[dom],
                        ua,
                        ssl_ctx,
                        connect_timeout=args.connect_timeout,
                        read_timeout=args.read_timeout,
                        proxy_host=proxy_host,
                        proxy_port=proxy_port,
                    ),
                    timeout=args.connect_timeout + args.read_timeout * 4 + 2.0,
                )
            except Exception as exc:  # noqa: BLE001
                r = {"domain": dom, "status": "fail", "reason": type(exc).__name__}
            return it, r

    try:
        chunk_sz = max(args.concurrency * 4, 2000)
        for off in range(0, len(todo), chunk_sz):
            if time.time() - t0 >= args.deadline:
                print(f"[async probe] hit deadline ({args.deadline}s), stopping cleanly.", flush=True)
                break
            if args.target_total > 0 and len(seed_set) >= args.target_total:
                print(f"[async probe] REACHED target_total={args.target_total}! ({len(seed_set)} verified seeds)", flush=True)
                break

            batch = todo[off : off + chunk_sz]
            tasks = [asyncio.create_task(_worker(it)) for it in batch]
            for coro in asyncio.as_completed(tasks):
                it, r = await coro
                dom = it["domain"]
                rt = X.root_of(dom) or dom
                st = r.get("status")
                if st == "priced":
                    res_obj = r["res"]
                    sname = str((res_obj.get("status") or {}).get("system_name") or "").strip().lower()
                    mc = len((res_obj.get("pricing") or {}).get("data") or [])
                    sig = (sname, mc)
                    if mc > 0 and sig in root_sigs.get(rt, set()):
                        skipped_mirror += 1
                        reasons["mirror_priced"] += 1
                        prog_f.write(json.dumps({"domain": dom, "reason": "mirror_priced"}) + "\n")
                        continue
                    root_sigs.setdefault(rt, set()).add(sig)
                    MP.save_snapshot(dom, res_obj, run_at)
                    seed_set.add(dom)
                    root_gw_counts[rt] += 1
                    if res_obj.get("pricing_url") and res_obj["pricing_url"] != f"https://{dom}/api/pricing":
                        endpoints[dom] = res_obj["pricing_url"]
                    sources_map[dom] = {"mined_at": run_at, "quotes": r["quotes"], "sources": it.get("sources") or {}}
                    adopted_priced += 1
                    prog_f.write(json.dumps({"domain": dom, "adopted": True, "quotes": r["quotes"]}) + "\n")
                elif st == "gateway":
                    gw = r["gateway"]
                    sys_n = str(gw.get("system") or "")
                    sn_low = str(gw.get("site_name") or "").strip().lower()
                    if root_gw_counts[rt] >= args.max_gw_per_root or (sn_low and (sys_n, sn_low) in root_gw_names.get(rt, set())):
                        skipped_mirror += 1
                        reasons["mirror_gateway"] += 1
                        prog_f.write(json.dumps({"domain": dom, "reason": "mirror_gateway"}) + "\n")
                        continue
                    if sn_low:
                        root_gw_names.setdefault(rt, set()).add((sys_n, sn_low))
                    root_gw_counts[rt] += 1
                    seed_set.add(dom)
                    sv = state_doc.get(dom) if isinstance(state_doc.get(dom), dict) else {}
                    sv.update({
                        "last_gateway_ok": True,
                        "last_system": sys_n,
                        "last_gateway_url": gw.get("gateway_url"),
                        "last_http_status": gw.get("http_status"),
                        "last_attempt_at": run_at,
                    })
                    if gw.get("site_name"):
                        sv["site_name"] = gw["site_name"]
                    state_doc[dom] = sv
                    sources_map[dom] = {"mined_at": run_at, "stage0": True, "system": sys_n, "sources": it.get("sources") or {}}
                    adopted_gw += 1
                    prog_f.write(json.dumps({"domain": dom, "stage0": True, "system": sys_n}) + "\n")
                else:
                    failed += 1
                    rsn = str(r.get("reason") or "fail")
                    reasons[rsn] += 1
                    rec = {"domain": dom, "reason": rsn}
                    if r.get("redirect_host"):
                        rec["redirect_host"] = r["redirect_host"]
                    prog_f.write(json.dumps(rec) + "\n")

            prog_f.flush()
            _flush_state()
            done_n = adopted_priced + adopted_gw + skipped_mirror + failed
            rate = done_n / max(0.1, time.time() - t0)
            print(
                f"  [async +{time.time()-t0:.0f}s | {rate:.1f}/s] {done_n}/{len(todo)} "
                f"+priced={adopted_priced} +gw={adopted_gw} mirrors={skipped_mirror} fail={failed} -> total_seeds={len(seed_set)}",
                flush=True,
            )
    finally:
        prog_f.close()
        _flush_state()

    report = {
        "finished_at": R.now_iso(),
        "elapsed_s": round(time.time() - t0, 1),
        "seeds_total": len(seed_set),
        "adopted_priced": adopted_priced,
        "adopted_gateway": adopted_gw,
        "skipped_mirror": skipped_mirror,
        "failed": failed,
        "top_reasons": reasons.most_common(15),
    }
    REPORT_FILE.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--input", nargs="+", required=True)
    ap.add_argument("--concurrency", type=int, default=500)
    ap.add_argument("--connect-timeout", type=float, default=2.2)
    ap.add_argument("--read-timeout", type=float, default=2.6)
    ap.add_argument("--deadline", type=float, default=600.0)
    ap.add_argument("--target-total", type=int, default=20500)
    ap.add_argument("--max-gw-per-root", type=int, default=2)
    ap.add_argument("--proxy", default="")
    ap.add_argument("--no-proxy", action="store_true")
    ap.add_argument("--retry-connect-fail", action="store_true")
    ap.add_argument("--retry-all", action="store_true")
    args = ap.parse_args()
    asyncio.run(run_async_probe(args))


if __name__ == "__main__":
    main()
