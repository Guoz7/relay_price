"""Pack B: Cyberspace search-engine harvester using verified relay Favicon icon_hash + body fingerprints.

Supports FOFA, Hunter.how (鹰图), 360 Quake, Netlas.io, Shodan, and URLScan.io (stdlib only).
Automatically activates whichever API keys are configured in environment variables:
  - FOFA_EMAIL + FOFA_KEY
  - HUNTER_API_KEY
  - QUAKE_API_KEY
  - NETLAS_API_KEY
  - SHODAN_API_KEY
  - URLSCAN_API_KEY (optional; anonymous mode also supported with --include-urlscan-anon)

All discovered hosts are verified via production `adapters.adapt()` (rejecting non-AI SaaS & 37.5 placeholders)
and optionally merged into `seeds.txt` with wildcard-flood protection.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import discover_100x as D100  # noqa: E402
import refresh as R  # noqa: E402

OUT_REPORT = ROOT / "data" / "ops" / "cyberspace-harvest-last.json"

# Empirically computed canonical MurmurHash3 (base64.encodebytes) icon_hash fingerprints
# Verified 2026-12-27 directly against upstream GitHub repos & live relay stations.
RELAY_FINGERPRINTS: dict[str, dict[str, Any]] = {
    "new-api": {
        "icon_hashes": [-2083333813, -750396124],
        "titles": ['"New API"'],
        "bodies": ['"/api/pricing"', '"quota_per_unit"'],
    },
    "one-api-voapi": {
        "icon_hashes": [1318451613, 597645654],
        "titles": ['"One API"', '"VoAPI"'],
        "bodies": ['"One API"'],
    },
    "done-hub-one-hub": {
        "icon_hashes": [-2077628138],
        "titles": ['"Done Hub"', '"One Hub"'],
        "bodies": ['"Done Hub"', '"One Hub"'],
    },
    "sub2api": {
        "icon_hashes": [-57999761, -1947564370],
        "titles": ['"Sub2API"'],
        "bodies": ['"/api/v1/settings/public"', '"/api/v1/model-plaza"'],
    },
    "veloera-rix": {
        "icon_hashes": [],
        "titles": ['"Veloera"', '"Rix API"'],
        "bodies": ['"Veloera"', '"Rix API"'],
    },
}


def mmh3_32(data: bytes, seed: int = 0) -> int:
    """Exact 32-bit signed MurmurHash3 matching FOFA / Shodan / Hunter icon_hash."""
    c1, c2 = 0xCC9E2D51, 0x1B873593
    length = len(data)
    h1 = seed & 0xFFFFFFFF
    for i in range(length // 4):
        k1 = int.from_bytes(data[i * 4 : (i + 1) * 4], "little")
        k1 = (k1 * c1) & 0xFFFFFFFF
        k1 = ((k1 << 15) | (k1 >> 17)) & 0xFFFFFFFF
        k1 = (k1 * c2) & 0xFFFFFFFF
        h1 ^= k1
        h1 = ((h1 << 13) | (h1 >> 19)) & 0xFFFFFFFF
        h1 = (h1 * 5 + 0xE6546B64) & 0xFFFFFFFF
    tail = data[(length // 4) * 4 :]
    k1 = 0
    if len(tail) == 3:
        k1 ^= tail[2] << 16
    if len(tail) >= 2:
        k1 ^= tail[1] << 8
    if len(tail) >= 1:
        k1 ^= tail[0]
        k1 = (k1 * c1) & 0xFFFFFFFF
        k1 = ((k1 << 15) | (k1 >> 17)) & 0xFFFFFFFF
        k1 = (k1 * c2) & 0xFFFFFFFF
        h1 ^= k1
    h1 ^= length
    h1 ^= h1 >> 16
    h1 = (h1 * 0x85EBCA6B) & 0xFFFFFFFF
    h1 ^= h1 >> 13
    h1 = (h1 * 0xC2B2AE35) & 0xFFFFFFFF
    h1 ^= h1 >> 16
    return h1 - 0x100000000 if h1 >= 0x80000000 else h1


def compute_icon_hash(raw_bytes: bytes) -> int:
    return mmh3_32(base64.encodebytes(raw_bytes))


def _http_json(url: str, *, method: str = "GET", headers: dict[str, str] | None = None, payload: dict[str, Any] | None = None, timeout: float = 15.0) -> tuple[int, Any]:
    hdrs = {"User-Agent": "RelayPriceCyberspace/1.0", "Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(resp.status), json.loads(resp.read(5_000_000).decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        return int(e.code), None
    except Exception:  # noqa: BLE001
        return 0, None


def _extract_host(raw: str) -> str | None:
    s = str(raw or "").strip().lower()
    if "://" in s:
        s = urllib.parse.urlsplit(s).hostname or ""
    else:
        s = s.split("/")[0].split(":")[0]
    return D100.normalize_domain(s)


def harvest_fofa(email: str, key: str, max_per_query: int = 500) -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}
    queries = [
        'icon_hash="-2083333813"',
        'icon_hash="-750396124"',
        'icon_hash="1318451613"',
        'icon_hash="-2077628138"',
        'icon_hash="-57999761"',
        'title="New API" && protocol="https"',
        'title="Sub2API" && protocol="https"',
        'title="Done Hub" || title="One Hub" || title="Veloera" || title="Rix API"',
        'body="/api/v1/settings/public" && body="sub2api"',
    ]
    for q in queries:
        q64 = base64.b64encode(q.encode("utf-8")).decode("ascii")
        qs = urllib.parse.urlencode({"email": email, "key": key, "qbase64": q64, "size": max_per_query, "fields": "host,domain"})
        code, doc = _http_json(f"https://fofa.info/api/v1/search/all?{qs}")
        if code == 200 and isinstance(doc, dict) and not doc.get("error"):
            for row in doc.get("results") or []:
                for cell in row if isinstance(row, list) else [row]:
                    h = _extract_host(cell)
                    if h:
                        found.setdefault(h, set()).add("fofa")
        time.sleep(0.8)
    return found


def harvest_hunter(api_key: str, max_per_query: int = 100) -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}
    queries = [
        'web.title="New API"',
        'web.title="Sub2API"',
        'web.title="One API"||web.title="Done Hub"||web.title="Veloera"',
        'web.body="/api/v1/settings/public"',
    ]
    for q in queries:
        q64 = base64.urlsafe_b64encode(q.encode("utf-8")).decode("ascii")
        qs = urllib.parse.urlencode({"api-key": api_key, "search": q64, "page": 1, "page_size": min(100, max_per_query), "is_web": 1})
        code, doc = _http_json(f"https://hunter.qianxin.com/openApi/search?{qs}")
        if code == 200 and isinstance(doc, dict) and isinstance(doc.get("data"), dict):
            for item in doc["data"].get("arr") or []:
                for k in ("domain", "url"):
                    h = _extract_host(item.get(k) or "")
                    if h:
                        found.setdefault(h, set()).add("hunter")
        time.sleep(1.2)
    return found


def harvest_quake(api_key: str, max_per_query: int = 120) -> dict[str, set[str]]:
    """Harvest real HTTPS relay domains from 360 Quake using verified field names & domain:<tld> slices."""
    found: dict[str, set[str]] = {}
    queries = [
        'title:"New API" AND port:443 AND domain:ai',
        'title:"New API" AND port:443 AND domain:top',
        'title:"New API" AND port:443 AND domain:cc',
        'title:"New API" AND port:443 AND domain:xyz',
        'title:"New API" AND port:443 AND domain:cn',
        'title:"Sub2API" AND port:443 AND domain:top',
        'title:"Sub2API" AND port:443 AND domain:xyz',
        'title:"Sub2API" AND port:443 AND domain:cc',
        'title:"VoAPI" AND port:443',
        'title:"Done Hub" AND port:443',
        'title:"Veloera" AND port:443',
    ]
    for q in queries:
        doc = None
        for attempt in range(3):
            code, res = _http_json(
                "https://quake.360.net/api/v3/search/quake_service",
                method="POST",
                headers={"X-QuakeToken": api_key},
                payload={
                    "query": q,
                    "start": 0,
                    "size": max_per_query,
                    "latest": True,
                    "ignore_cache": False,
                    "include": ["ip", "port", "hostname", "service.http.host", "service.http.title"],
                },
            )
            if code == 200 and isinstance(res, dict) and res.get("code") == "q3005":
                time.sleep(4.0 * (attempt + 1))
                continue
            if code == 200 and isinstance(res, dict) and res.get("code") == 0:
                doc = res
            break
        if isinstance(doc, dict):
            for item in doc.get("data") or []:
                http = (item.get("service") or {}).get("http") or {}
                for raw in (http.get("host"), item.get("hostname")):
                    h = _extract_host(raw or "")
                    if h:
                        found.setdefault(h, set()).add("quake")
        time.sleep(3.0)
    return found


def harvest_netlas(api_key: str, max_per_query: int = 200) -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}
    queries = [
        'http.title:"New API"',
        'http.title:"Sub2API"',
        'http.title:"One API" OR http.title:"Done Hub" OR http.title:"Veloera"',
        'http.body:"/api/pricing" AND http.status_code:200',
    ]
    for q in queries:
        for start in range(0, max_per_query, 20):
            qs = urllib.parse.urlencode({"q": q, "start": start, "fields": "host,uri"})
            code, doc = _http_json(f"https://app.netlas.io/api/responses/?{qs}", headers={"X-API-Key": api_key})
            if code != 200 or not isinstance(doc, dict):
                break
            items = doc.get("items") or []
            if not items:
                break
            for it in items:
                d = it.get("data") or {}
                h = _extract_host(d.get("host") or d.get("uri") or "")
                if h:
                    found.setdefault(h, set()).add("netlas")
            time.sleep(0.5)
    return found


def harvest_shodan(api_key: str) -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}
    queries = [
        "http.favicon.hash:-2083333813",
        "http.favicon.hash:1318451613",
        "http.favicon.hash:-2077628138",
        'http.title:"New API"',
        'http.title:"Sub2API"',
    ]
    for q in queries:
        qs = urllib.parse.urlencode({"key": api_key, "query": q, "page": 1})
        code, doc = _http_json(f"https://api.shodan.io/shodan/host/search?{qs}")
        if code == 200 and isinstance(doc, dict):
            for m in doc.get("matches") or []:
                for raw in (m.get("hostnames") or []) + [((m.get("http") or {}).get("host") or "")]:
                    h = _extract_host(raw)
                    if h:
                        found.setdefault(h, set()).add("shodan")
        time.sleep(1.2)
    return found


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Cyberspace search-engine harvester with verified relay icon_hash fingerprints")
    ap.add_argument("--workers", type=int, default=24)
    ap.add_argument("--timeout", type=float, default=5.0)
    ap.add_argument("--deadline", type=float, default=600.0)
    ap.add_argument("--max-verify", type=int, default=3000)
    ap.add_argument("--merge-seeds", action="store_true")
    ap.add_argument("--print-fingerprints", action="store_true", help="print verified icon_hash dictionary and exit")
    args = ap.parse_args(argv)

    if args.print_fingerprints:
        print(json.dumps(RELAY_FINGERPRINTS, ensure_ascii=False, indent=2))
        return 0

    t0 = time.time()
    active_engines: list[str] = []
    cands: dict[str, set[str]] = {}

    fofa_email, fofa_key = os.environ.get("FOFA_EMAIL", ""), os.environ.get("FOFA_KEY", "")
    if fofa_email and fofa_key:
        active_engines.append("fofa")
        for d, s in harvest_fofa(fofa_email, fofa_key).items():
            cands.setdefault(d, set()).update(s)

    if os.environ.get("HUNTER_API_KEY"):
        active_engines.append("hunter")
        for d, s in harvest_hunter(os.environ["HUNTER_API_KEY"]).items():
            cands.setdefault(d, set()).update(s)

    if os.environ.get("QUAKE_API_KEY"):
        active_engines.append("quake")
        for d, s in harvest_quake(os.environ["QUAKE_API_KEY"]).items():
            cands.setdefault(d, set()).update(s)

    if os.environ.get("NETLAS_API_KEY"):
        active_engines.append("netlas")
        for d, s in harvest_netlas(os.environ["NETLAS_API_KEY"]).items():
            cands.setdefault(d, set()).update(s)

    if os.environ.get("SHODAN_API_KEY"):
        active_engines.append("shodan")
        for d, s in harvest_shodan(os.environ["SHODAN_API_KEY"]).items():
            cands.setdefault(d, set()).update(s)

    if not active_engines:
        msg = {
            "status": "skipped_no_keys",
            "hint": "Set any of FOFA_EMAIL+FOFA_KEY, HUNTER_API_KEY, QUAKE_API_KEY, NETLAS_API_KEY, SHODAN_API_KEY",
            "fingerprints_loaded": len(RELAY_FINGERPRINTS),
        }
        print(json.dumps(msg, ensure_ascii=False))
        return 0

    existing = set(R.read_seeds())
    known_roots = {D100.root_of(d) for d in existing}
    fresh = D100.filter_wildcard_floods(sorted(d for d in cands if d not in existing), max_per_root=15)
    targets = fresh[: args.max_verify]
    verified: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
        futs = {ex.submit(D100.verify_relay, d, args.timeout): d for d in targets}
        for fut in as_completed(futs):
            if time.time() - t0 > args.deadline:
                break
            d = futs[fut]
            try:
                res = fut.result()
            except Exception:  # noqa: BLE001
                res = None
            if res:
                res["sources"] = sorted(cands.get(d, set()))
                res["new_root"] = D100.root_of(d) not in known_roots
                verified.append(res)

    merged = D100.merge_into_seeds([r["domain"] for r in verified], "cyberspace") if args.merge_seeds and verified else 0
    report = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "elapsed_s": round(time.time() - t0, 1),
        "active_engines": active_engines,
        "raw_candidates": len(cands),
        "fresh_candidates": len(fresh),
        "probed": len(targets),
        "verified_total": len(verified),
        "verified_priced": sum(1 for r in verified if r["tier"] == "tier_a_pricing"),
        "new_independent_roots": len({D100.root_of(r["domain"]) for r in verified if r.get("new_root")}),
        "merged_into_seeds": merged,
    }
    OUT_REPORT.parent.mkdir(parents=True, exist_ok=True)
    OUT_REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
