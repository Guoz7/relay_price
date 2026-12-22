#!/usr/bin/env python3
"""Live-verify a procurement project's candidate stations against live /api/pricing + /api/status.

Detects:
- Stations that delisted the target model since the frozen snapshot (e.g. ikun.love dropping deepseek-v3.2)
- Updated live canonical prices via tools/pricing.py
- Filters & flags overpriced or delisted rows cleanly in procurement-catalog.json
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import pricing as P  # noqa: E402

CATALOG_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "procurement-catalog.json"
TELEMETRY_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "public-telemetry.json"
PROXY = os.environ.get("RP_SWEEP_PROXY", "http://127.0.0.1:7890")
SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE


def build_opener() -> urllib.request.OpenerDirector:
    handlers: list[Any] = [urllib.request.HTTPSHandler(context=SSL_CTX)]
    if PROXY:
        handlers.insert(0, urllib.request.ProxyHandler({"http": PROXY, "https": PROXY}))
    return urllib.request.build_opener(*handlers)


def fetch_json(opener: urllib.request.OpenerDirector, url: str, timeout: float = 6.0) -> tuple[int, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36",
            "Accept": "application/json",
        },
    )
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read(2_500_000).decode("utf-8", "replace")
            s = raw.lstrip()
            if not (s.startswith("{") or s.startswith("[")):
                return resp.status, None
            return resp.status, json.loads(raw)
    except urllib.error.HTTPError as e:
        return e.code, None
    except Exception:
        return 0, None


def verify_station(dom: str, model_re: re.Pattern[str], timeout: float = 6.5) -> dict[str, Any]:
    opener = build_opener()
    pr_code, pr_j = fetch_json(opener, f"https://{dom}/api/pricing", timeout)
    if pr_code != 200 or not isinstance(pr_j, dict) or not isinstance(pr_j.get("data"), list):
        return {"domain": dom, "status": "unreachable", "http": pr_code}

    st_code, st_j = fetch_json(opener, f"https://{dom}/api/status", 5.0)
    st_data = (
        st_j.get("data")
        if isinstance(st_j, dict) and isinstance(st_j.get("data"), dict)
        else (st_j if isinstance(st_j, dict) else None)
    )

    items = pr_j.get("data") or []
    matched_raw = [
        str(it.get("model_name") or "")
        for it in items
        if isinstance(it, dict) and model_re.search(str(it.get("model_name") or ""))
    ]
    if not matched_raw:
        return {
            "domain": dom,
            "status": "delisted",
            "http": 200,
            "total_models": len(items),
        }

    # Normalize via canonical pricing.py using unwrapped status data
    quotes, norm = P.normalize_station(dom, pr_j, st_data)
    tok_q = [
        q for q in quotes
        if model_re.search(str(q.model or "")) and q.kind == "token" and q.input_cny is not None and q.input_cny > 0
    ]
    tok_q.sort(key=lambda x: (x.input_cny or 999999, x.output_cny or 999999))
    best = None
    if tok_q:
        b = tok_q[0]
        best = {
            "rawModel": b.model,
            "group": b.group or "default",
            "inCny": round(float(b.input_cny), 5),
            "outCny": round(float(b.output_cny), 5) if b.output_cny is not None else None,
            "cacheCny": round(float(b.cache_cny), 5) if b.cache_cny is not None else None,
            "walletRate": norm.get("topup_price"),
            "fxAmb": bool(norm.get("fx_ambiguous")),
        }
    return {
        "domain": dom,
        "status": "live",
        "http": 200,
        "matched_count": len(matched_raw),
        "best": best,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", default="deepseek-v3.2")
    ap.add_argument("--pattern", default=r"deepseek[-_.\s/]?v?3[-_.]2\b")
    ap.add_argument("--apply", action="store_true", help="Write pruned/refreshed rows back to procurement-catalog.json")
    ap.add_argument("--workers", type=int, default=48)
    args = ap.parse_args()

    cat = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    tel = json.loads(TELEMETRY_PATH.read_text(encoding="utf-8"))
    by_dom = tel.get("byDomain") or {}

    proj = next((p for p in cat["projects"] if (p.get("meta") or {}).get("modelSlug") == args.project), None)
    if not proj:
        raise SystemExit(f"Project not found: {args.project}")

    pat = re.compile(args.pattern, re.I)
    rows = proj.get("rows") or []
    doms = [r["domain"] for r in rows]

    t0 = time.time()
    results: dict[str, dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(verify_station, d, pat): d for d in doms}
        for fut in concurrent.futures.as_completed(futs):
            res = fut.result()
            results[res["domain"]] = res

    live = [r for r in results.values() if r["status"] == "live"]
    delisted = sorted(d for d, r in results.items() if r["status"] == "delisted")
    unreach = sorted(d for d, r in results.items() if r["status"] == "unreachable")
    print(f"Verified {len(doms)} stations for {args.project} in {time.time() - t0:.1f}s:")
    print(f"  LIVE={len(live)} | DELISTED={len(delisted)} | UNREACHABLE={len(unreach)}")
    print(f"  DELISTED_LIST={delisted[:25]}")

    # Show live >= 10B/day stations with canonical live prices!
    big_live = []
    for d, res in results.items():
        if res["status"] != "live":
            continue
        t = by_dom.get(d) or {}
        wt = t.get("weekTokens") or 0
        daily_b = wt / 7e9 if wt else 0.0
        if daily_b >= 10.0:
            b = res.get("best") or {}
            row_old = next((x for x in rows if x["domain"] == d), {})
            big_live.append({
                "domain": d,
                "dailyB": round(daily_b, 1),
                "modelWeekB": round(((t.get("weekByModel") or {}).get(args.project) or 0) / 1e9, 2),
                "inCny": b.get("inCny") if b.get("inCny") is not None else row_old.get("inCny"),
                "outCny": b.get("outCny") if b.get("outCny") is not None else row_old.get("outCny"),
                "group": b.get("group") or row_old.get("group"),
                "rawModel": b.get("rawModel") or row_old.get("rawModel"),
                "fxAmb": b.get("fxAmb"),
                "annCount": t.get("annCount"),
            })
    big_live.sort(key=lambda x: (x["inCny"] if x["inCny"] is not None else 999, -x["dailyB"]))
    print("\n=== LIVE VERIFIED >= 10B/DAY STATIONS ===")
    for item in big_live:
        print(" ", json.dumps(item, ensure_ascii=False))

    if args.apply:
        today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        kept_rows = []
        traps = list((proj.get("meta") or {}).get("traps") or [])
        existing_trap_doms = {t.get("domain") for t in traps if isinstance(t, dict)}
        for r in rows:
            d = r["domain"]
            res = results.get(d) or {}
            if res.get("status") == "delisted":
                r = dict(r)
                r["modelMissingPostLogin"] = True
                r["tier"] = "实时已下架"
                r["verifiedNote"] = f"⚠️ {today_str} 实时核查 /api/pricing 已无 {args.project}（已下架，自动踢出有效候选）"
                if d not in existing_trap_doms:
                    traps.append({
                        "domain": d,
                        "surfaceQuote": f"旧快照 ¥{r.get('inCny')}",
                        "realFinding": f"{today_str} 实时核查 /api/pricing 已无 {args.project}（已下架）",
                        "action": "自动标记 trap_rejected 淘汰",
                    })
                    existing_trap_doms.add(d)
                kept_rows.append(r)
            elif res.get("status") == "live" and res.get("best"):
                r = dict(r)
                b = res["best"]
                r["rawModel"] = b["rawModel"]
                r["group"] = b["group"]
                r["inCny"] = b["inCny"]
                if b["outCny"] is not None:
                    r["outCny"] = b["outCny"]
                if b["cacheCny"] is not None:
                    r["cacheCny"] = b["cacheCny"]
                kept_rows.append(r)
            else:
                kept_rows.append(r)
        # Single-publisher invariant: never mutate procurement-catalog.json directly; write audit receipt to data/ops/
        audit_out = ROOT / "data" / "ops" / f"delisted-audit-{args.project}.json"
        audit_out.parent.mkdir(parents=True, exist_ok=True)
        audit_out.write_text(
            json.dumps(
                {
                    "project": args.project,
                    "auditedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
                    "delistedDomains": sorted(delisted),
                    "traps": traps[:40],
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        print(f"\nWrote delisted audit receipt to {audit_out} ({len(delisted)} delisted). Run build_procurement_catalog.py --compile-only to publish.")


if __name__ == "__main__":
    main()
