"""Dual-purpose IOCP 500-concurrency Snowball Harvester + Deep Public Enricher (stdlib only).

Visits EVERY verified live relay in `seeds.txt` over a single keep-alive TLS connection:
  1. Extracts TLS certificate SANs (Subject Alternative Names) via raw DER ASN.1 / `getpeercert()`
     to discover sibling/multi-domain relays hosted on the same cert.
  2. Fetches `/api/notice`, `/api/about`, `/api/home_page_content` (New-API/One-API) and
     `/api/v1/settings/public` (Sub2API) over the same keep-alive socket.
  3. Persists rich sanitized buyer telemetry into `data/deep-enrichment.json` (announcements,
     about excerpts, policy tags, Sub2API public settings, extracted QQ/TG/shop/docs hints).
  4. Snowball-extracts every new unlisted domain mentioned in notices, about pages, home pages,
     and TLS cert SANs into `data/ops/discover-20k-snowball.json` for immediate strict verification!
"""
from __future__ import annotations

import argparse
import asyncio
import html
import json
import re
import ssl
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

import enrich_deep as ED  # noqa: E402
import mine_extract as X  # noqa: E402
import mine_sources as MS  # noqa: E402
import probe_async_20k as PA  # noqa: E402
import refresh as R  # noqa: E402

OUT_ENRICH = DATA / "deep-enrichment.json"
OUT_SNOWBALL = OPS / "discover-20k-snowball.json"

# Match ASCII DNS names embedded inside DER-encoded X.509 SAN extensions (dNSName tag 0x82)
_DER_DNS_RE = re.compile(rb"\x82([\x04-\x7f])([a-zA-Z0-9*.-]{4,127})")
_TG_RE = re.compile(r"(?:https?://)?(?:t\.me|telegram\.me)/([A-Za-z0-9_+]{4,40})", re.I)
_QQ_RE = re.compile(r"(?:QQ群?|交流群|售后群|用户群)[：:\s]*(\d{6,11})", re.I)
_URL_RE = re.compile(r"https?://[^\s\"'<>()\[\]{}]+", re.I)


def _extract_san_domains_from_der(der: bytes | None, block: set[str]) -> set[str]:
    if not der:
        return set()
    found: set[str] = set()
    for m in _DER_DNS_RE.finditer(der):
        exp_len = m.group(1)[0]
        raw = m.group(2)
        if len(raw) < exp_len:
            continue
        name = raw[:exp_len].decode("ascii", "ignore").strip().lower()
        if not name or "." not in name:
            continue
        if name.startswith("*."):
            name = name[2:]
        d = X.norm(name)
        if d and not X.is_ip(d) and X.acceptable(d, block):
            found.add(d)
    return found


async def visit_one_async(
    dom: str,
    ip: str,
    sys_hint: str,
    ua: str,
    ssl_ctx: ssl.SSLContext,
    block: set[str],
    *,
    connect_timeout: float = 3.0,
    read_timeout: float = 3.2,
    proxy_host: str | None = None,
    proxy_port: int | None = None,
) -> tuple[str, dict[str, Any] | None, set[str], set[str]]:
    """Returns (dom, enrichment_dict_or_None, san_domains, text_domains)."""
    reader: asyncio.StreamReader | None = None
    writer: asyncio.StreamWriter | None = None
    san_doms: set[str] = set()
    text_doms: set[str] = set()
    self_rt = X.root_of(dom) or ""

    async def _close() -> None:
        nonlocal reader, writer
        if writer is not None:
            try:
                writer.close()
            except Exception:  # noqa: BLE001
                pass
        reader = None
        writer = None

    async def _get(path: str, max_bytes: int = 220_000) -> tuple[int | None, bytes]:
        nonlocal reader, writer
        if writer is None:
            try:
                reader, writer = await PA._open_tls_via_proxy(
                    dom, ip, ssl_ctx, proxy_host, proxy_port, connect_timeout
                )
                ssl_obj = writer.get_extra_info("ssl_object")
                if ssl_obj is not None:
                    try:
                        der = ssl_obj.getpeercert(binary_form=True)
                        san_doms.update(_extract_san_domains_from_der(der, block))
                    except Exception:  # noqa: BLE001
                        pass
            except Exception:  # noqa: BLE001
                return None, b""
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
            return None, b""
        code, body, dead = await PA._read_http_response(reader, read_timeout, max_bytes=max_bytes)
        if dead:
            await _close()
        return code, body

    out: dict[str, Any] = {"enriched_at": R.now_iso(), "system": sys_hint or "new-api"}
    raw_texts: list[str] = []
    clean_texts: list[str] = []

    try:
        if sys_hint == "sub2api":
            c, b = await _get("/api/v1/settings/public", 200_000)
            if c == 200 and b and b.lstrip()[:1] == b"{":
                doc = R._json(b)
                d = doc.get("data") if isinstance(doc, dict) else None
                if isinstance(d, dict):
                    for k in (
                        "site_name", "site_subtitle", "contact_info", "doc_url",
                        "registration_enabled", "email_verify_enabled",
                        "linuxdo_oauth_enabled", "turnstile_enabled",
                        "purchase_subscription_enabled",
                    ):
                        if k in d and d[k] not in (None, ""):
                            out[k] = d[k] if not isinstance(d[k], str) else ED._clean_text(d[k], 160)
                    for rk in ("announcement", "home_content", "site_subtitle", "contact_info", "doc_url", "custom_menu_items"):
                        v = d.get(rk)
                        if isinstance(v, str) and v.strip():
                            raw_texts.append(v)
                    ann = ED._clean_text(d.get("announcement") or d.get("home_content") or d.get("site_subtitle") or "", 280)
                    if ann:
                        out["notice_excerpt"] = ann
                        clean_texts.append(ann)
                    if out.get("contact_info"):
                        clean_texts.append(str(out["contact_info"]))
        else:
            c1, b1 = await _get("/api/notice", 180_000)
            if c1 is None:
                return dom, None, san_doms, text_doms
            if c1 == 200 and b1 and b1.lstrip()[:1] == b"{":
                nd = R._json(b1)
                nr = nd.get("data") if isinstance(nd, dict) else None
                if isinstance(nr, str) and nr.strip():
                    raw_texts.append(nr)
                    nt = ED._clean_text(nr, 280)
                    if nt:
                        out["notice_excerpt"] = nt
                        clean_texts.append(nt)

            c2, b2 = await _get("/api/about", 180_000)
            if c2 == 200 and b2 and b2.lstrip()[:1] == b"{":
                ad = R._json(b2)
                ar = ad.get("data") if isinstance(ad, dict) else None
                if isinstance(ar, str) and ar.strip():
                    raw_texts.append(ar)
                    at = ED._clean_text(ar, 240)
                    if at and at != out.get("notice_excerpt"):
                        out["about_excerpt"] = at
                        clean_texts.append(at)

            c3, b3 = await _get("/api/home_page_content", 180_000)
            if c3 == 200 and b3 and b3.lstrip()[:1] == b"{":
                hd = R._json(b3)
                hr = hd.get("data") if isinstance(hd, dict) else None
                if isinstance(hr, str) and hr.strip():
                    raw_texts.append(hr)
                    if "notice_excerpt" not in out:
                        ht = ED._clean_text(hr, 260)
                        if ht:
                            out["home_excerpt"] = ht
                            clean_texts.append(ht)

        blob = "\n".join(raw_texts)
        if blob:
            # Extract snowball relay candidates from public notices / about / home pages
            hs = X.candidates(blob, self_roots={self_rt} if self_rt else set(), extra_block=block)
            text_doms.update(hs)
            # Extract bonus contact signals (TG / QQ / docs / shop) for richer deep profile!
            tgs = list(dict.fromkeys(m.group(1) for m in _TG_RE.finditer(blob)))[:3]
            if tgs:
                out["telegram"] = [f"https://t.me/{t}" for t in tgs]
            qqs = list(dict.fromkeys(m.group(1) for m in _QQ_RE.finditer(blob)))[:3]
            if qqs:
                out["qq_groups"] = qqs

        tags = ED._extract_tags(" ".join(clean_texts))
        if tags:
            out["policy_tags"] = tags
        enriched = out if len(out) > 2 else None
        return dom, enriched, san_doms, text_doms
    finally:
        await _close()


async def run_snowball(args: argparse.Namespace) -> None:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/2.0)"
    listed, hub, bad = MS.known_domains()
    block = bad | set(cfg.get("exclude_domains") or [])

    existing: dict[str, dict[str, Any]] = {}
    if OUT_ENRICH.exists():
        try:
            doc = json.loads(OUT_ENRICH.read_text(encoding="utf-8"))
            existing = doc.get("stations") if isinstance(doc, dict) and isinstance(doc.get("stations"), dict) else {}
        except Exception:  # noqa: BLE001
            existing = {}

    st_doc = PA._load_json(R.STATE, {})
    if not isinstance(st_doc, dict):
        st_doc = {}
    raw_doms = {f.name[:-8] for f in R.RAW.glob("*.json.gz")}

    # Visit all priced stations + all verified gateways!
    targets: list[tuple[str, str]] = []
    seen_t: set[str] = set()
    for d in sorted(raw_doms):
        sv = st_doc.get(d) if isinstance(st_doc.get(d), dict) else {}
        targets.append((d, str(sv.get("last_system") or "new-api")))
        seen_t.add(d)
    for d in sorted(listed - raw_doms):
        if d in seen_t:
            continue
        sv = st_doc.get(d) if isinstance(st_doc.get(d), dict) else {}
        sys_n = str(sv.get("last_system") or "new-api")
        targets.append((d, sys_n))
        seen_t.add(d)

    if args.limit > 0:
        targets = targets[: args.limit]
    proxy_host: str | None = None
    proxy_port: int | None = None
    if not getattr(args, "no_proxy", False):
        p_url = urllib.request.getproxies().get("https") or urllib.request.getproxies().get("all") or ""
        if p_url:
            psp = urllib.parse.urlsplit(p_url if "://" in p_url else f"http://{p_url}")
            if psp.hostname and psp.port:
                proxy_host, proxy_port = psp.hostname, int(psp.port)

    print(
        f"[snowball+enrich] targets={len(targets)} existing_enriched={len(existing)} conc={args.concurrency} "
        f"proxy={f'{proxy_host}:{proxy_port}' if proxy_host else 'DIRECT'}",
        flush=True,
    )

    ip_map = PA.resolve_ipv4_map([d for d, _ in targets], inflight=1000)
    live_targets = [(d, s) for d, s in targets if d in ip_map]
    print(f"[snowball+enrich] live_dns={len(live_targets)}/{len(targets)}", flush=True)

    ssl_ctx = ssl.create_default_context()
    ssl_ctx.check_hostname = False
    ssl_ctx.verify_mode = ssl.CERT_NONE

    sem = asyncio.Semaphore(args.concurrency)
    snowball: dict[str, set[str]] = {}
    t0 = time.time()
    newly_enr = 0
    done_n = 0

    async def _w(dom: str, sys_hint: str) -> tuple[str, dict[str, Any] | None, set[str], set[str]]:
        async with sem:
            try:
                return await asyncio.wait_for(
                    visit_one_async(dom, ip_map[dom], sys_hint, ua, ssl_ctx, block, proxy_host=proxy_host, proxy_port=proxy_port),
                    timeout=14.0,
                )
            except Exception:  # noqa: BLE001
                return dom, None, set(), set()

    chunk_sz = max(args.concurrency * 4, 2000)
    for off in range(0, len(live_targets), chunk_sz):
        if time.time() - t0 >= args.deadline:
            break
        batch = live_targets[off : off + chunk_sz]
        tasks = [asyncio.create_task(_w(d, s)) for d, s in batch]
        for coro in asyncio.as_completed(tasks):
            dom, enr, sans, txts = await coro
            done_n += 1
            if enr:
                if dom not in existing:
                    newly_enr += 1
                existing[dom] = enr
            for h in sans:
                if h not in listed and X.acceptable(h, block):
                    snowball.setdefault(h, set()).add("snowball:tls_san")
            for h in txts:
                if h not in listed and X.acceptable(h, block):
                    snowball.setdefault(h, set()).add("snowball:notice_link")

        OUT_ENRICH.write_text(
            json.dumps({"updated_at": R.now_iso(), "count": len(existing), "stations": existing}, ensure_ascii=False),
            encoding="utf-8",
        )
        print(
            f"  [snowball +{time.time()-t0:.0f}s] {done_n}/{len(live_targets)} "
            f"enriched_total={len(existing)} (+{newly_enr}) snowball_new={len(snowball)}",
            flush=True,
        )

    ordered = sorted(snowball.items(), key=lambda kv: (0 if "snowball:notice_link" in kv[1] else 1, -len(kv[1]), kv[0]))
    items = [
        {"domain": h, "hosts": [h], "in_hub": h in hub, "sources": {"directory": sorted(labs)}}
        for h, labs in ordered
    ]
    OPS.mkdir(parents=True, exist_ok=True)
    OUT_SNOWBALL.write_text(
        json.dumps(
            {"mined_at": R.now_iso(), "elapsed_s": round(time.time() - t0, 1), "candidates": len(items), "items": items},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "finished_at": R.now_iso(),
                "elapsed_s": round(time.time() - t0, 1),
                "visited": done_n,
                "total_enriched": len(existing),
                "newly_enriched": newly_enr,
                "snowball_candidates": len(items),
                "source_counts": Counter(l for _, labs in ordered for l in labs).most_common(10),
            },
            ensure_ascii=False,
            indent=2,
        ),
        flush=True,
    )


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--concurrency", type=int, default=500)
    ap.add_argument("--deadline", type=float, default=300.0)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--no-proxy", action="store_true")
    args = ap.parse_args()
    asyncio.run(run_snowball(args))


if __name__ == "__main__":
    main()
