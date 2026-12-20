#!/usr/bin/env python3
"""Fast read-only public telemetry sweep for all procurement catalog candidate domains.

Queries ONLY public unauthenticated endpoints:
  - /api/rankings?period=week (fallback: ?period=today * 7) -> weekTokens & weekByModel
  - /api/perf-metrics/summary?hours=24 -> perf24hReqs, perf24hSr & perfByModel
  - /api/status -> announcements count & latest date

Incrementally merges results into `_internal_snap/public-telemetry.json` via
`tools/merge_public_telemetry.py` without overwriting existing entries.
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
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import merge_public_telemetry as M  # noqa: E402

CATALOG_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "procurement-catalog.json"
TELEMETRY_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "public-telemetry.json"

PROXY = os.environ.get("RP_SWEEP_PROXY", "http://127.0.0.1:7890")
SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE

# Canonical regex matchers for procurement project slugs (for weekByModel & perfByModel)
MODEL_PATTERNS: list[tuple[str, re.Pattern[str], re.Pattern[str] | None]] = [
    ("deepseek-v3.2", re.compile(r"deepseek[-_.\s/]?v?3[-_.]2\b", re.I), None),
    ("deepseek-v4.1-flash", re.compile(r"deepseek[-_.\s/]?v?4[-_.]1[-_.\s]?flash", re.I), None),
    ("deepseek-v4-pro", re.compile(r"deepseek[-_.\s/]?v?4[-_.\s]?pro\b", re.I), None),
    ("deepseek-v4", re.compile(r"deepseek[-_.\s/]?v?4\b", re.I), re.compile(r"flash|pro", re.I)),
    ("claude-opus-5-5", re.compile(r"claude[-_.\s]?opus[-_.\s]?5[-_.]5\b", re.I), None),
    ("claude-sonnet-5-5", re.compile(r"claude[-_.\s]?sonnet[-_.\s]?5[-_.]5\b", re.I), None),
    ("claude-haiku-5-5", re.compile(r"claude[-_.\s]?haiku[-_.\s]?5[-_.]5\b", re.I), None),
    ("claude-fable-5-2", re.compile(r"claude[-_.\s]?fable[-_.\s]?5[-_.]2\b", re.I), None),
    ("gpt-6.3-astra", re.compile(r"gpt[-_.\s]?6[-_.]3[-_.\s]?astra", re.I), None),
    ("gpt-6.2-astra", re.compile(r"gpt[-_.\s]?6[-_.]2[-_.\s]?astra", re.I), None),
    ("gpt-6.1-sol", re.compile(r"gpt[-_.\s]?6[-_.]1[-_.\s]?sol", re.I), None),
    ("gpt-6-astra", re.compile(r"gpt[-_.\s]?6[-_.\s]?astra", re.I), None),
    ("gemini-4-argon", re.compile(r"gemini[-_.\s]?4[-_.\s]?argon", re.I), None),
    ("gemini-4-carbon", re.compile(r"gemini[-_.\s]?4[-_.\s]?carbon", re.I), None),
    ("gemini-3.8-flash", re.compile(r"gemini[-_.\s]?3[-_.]8[-_.\s]?flash", re.I), None),
    ("glm-5.4", re.compile(r"glm[-_.\s]?5[-_.]4\b", re.I), None),
    ("kimi-k3.1-pro", re.compile(r"kimi[-_.\s]?k?3[-_.]1", re.I), None),
    ("qwen3.8-max", re.compile(r"qwen[-_.\s]?3[-_.]8[-_.\s]?max", re.I), None),
    ("seedream-5.5-uncensored", re.compile(r"seedream[-_.\s]?5[-_.]5.*(uncensor|nsfw|无限制|无审查|成人|破甲)", re.I), None),
    ("seedream-5.5", re.compile(r"seedream[-_.\s]?5[-_.]5(?!\d)", re.I), re.compile(r"uncensor|nsfw|无限制|无审查|成人|破甲", re.I)),
    ("gpt-image-2.6-sunburst", re.compile(r"gpt[-_.\s]?image[-_.\s]?2[-_.]6[-_.\s]?sunburst", re.I), None),
    ("gpt-image-2.6-flare", re.compile(r"gpt[-_.\s]?image[-_.\s]?2[-_.]6[-_.\s]?flare", re.I), None),
]


def match_model_slugs(raw_name: str) -> list[str]:
    out: list[str] = []
    for slug, pat, excl in MODEL_PATTERNS:
        if pat.search(raw_name):
            if excl and excl.search(raw_name):
                continue
            out.append(slug)
    return out


def build_opener() -> urllib.request.OpenerDirector:
    handlers: list[Any] = [urllib.request.HTTPSHandler(context=SSL_CTX)]
    if PROXY:
        handlers.insert(0, urllib.request.ProxyHandler({"http": PROXY, "https": PROXY}))
    return urllib.request.build_opener(*handlers)


def fetch_json(opener: urllib.request.OpenerDirector, url: str, timeout: float = 5.5) -> tuple[int, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36",
            "Accept": "application/json",
        },
    )
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read(1_500_000).decode("utf-8", "replace")
            s = raw.lstrip()
            if not (s.startswith("{") or s.startswith("[")):
                return resp.status, None
            return resp.status, json.loads(raw)
    except urllib.error.HTTPError as e:
        return e.code, None
    except Exception:
        return 0, None


def extract_rankings_total_and_models(rk_j: Any) -> tuple[int | None, dict[str, int]]:
    if not isinstance(rk_j, dict):
        return None, {}
    d = rk_j.get("data") if isinstance(rk_j.get("data"), dict) else rk_j
    if not isinstance(d, dict):
        return None, {}

    models = d.get("models") or d.get("llm_rankings") or d.get("rankings") or []
    tot = d.get("total_tokens")
    if isinstance(tot, (int, float)) and tot > 0:
        tot = int(tot)
    else:
        tot = 0

    wbm: dict[str, int] = {}
    model_sum = 0
    if isinstance(models, list):
        for m in models:
            if not isinstance(m, dict):
                continue
            mt = int(m.get("total_tokens") or m.get("tokens") or m.get("quota") or 0)
            if mt <= 0:
                continue
            model_sum += mt
            mn = str(m.get("model_name") or m.get("model") or m.get("name") or "")
            for slug in match_model_slugs(mn):
                wbm[slug] = wbm.get(slug, 0) + mt

    if tot <= 0 and model_sum > 0:
        tot = model_sum
    if tot <= 0:
        chart = d.get("chart") or d.get("daily") or d.get("series") or []
        if isinstance(chart, list):
            csum = sum(int(x.get("total_tokens") or x.get("tokens") or 0) for x in chart if isinstance(x, dict))
            if csum > 0:
                tot = csum

    return (tot if tot > 0 else None), wbm


def probe_domain(dom: str, timeout: float = 5.5) -> dict[str, Any]:
    opener = build_opener()
    rec: dict[str, Any] = {
        "domain": dom,
        "week_tokens": None,
        "week_by_model": {},
        "perf_24h_overall_sr": None,
        "perf_24h_total_reqs": None,
        "perf_by_model": {},
        "announcements_count": None,
        "latest_announcement_at": None,
    }

    # 1. /api/rankings?period=week (fallback to period=today * 7 if week returns 0/empty)
    rk_code, rk_j = fetch_json(opener, f"https://{dom}/api/rankings?period=week", timeout)
    if rk_code == 200 and rk_j:
        wt, wbm = extract_rankings_total_and_models(rk_j)
        if wt:
            rec["week_tokens"] = wt
            rec["week_by_model"] = wbm
    if not rec["week_tokens"] and rk_code in (200, 400):
        rk2_code, rk2_j = fetch_json(opener, f"https://{dom}/api/rankings?period=today", timeout)
        if rk2_code == 200 and rk2_j:
            dt, dbm = extract_rankings_total_and_models(rk2_j)
            if dt:
                rec["week_tokens"] = int(dt * 7)
                rec["week_by_model"] = {k: int(v * 7) for k, v in dbm.items()}

    # 2. /api/perf-metrics/summary?hours=24
    pf_code, pf_j = fetch_json(opener, f"https://{dom}/api/perf-metrics/summary?hours=24", timeout)
    if pf_code == 200 and isinstance(pf_j, dict):
        d = pf_j.get("data") or {}
        if isinstance(d, dict):
            summ = d.get("summary") or {}
            if isinstance(summ, dict) and summ.get("success_rate") is not None:
                rec["perf_24h_overall_sr"] = round(float(summ["success_rate"]), 2)
            models = d.get("models") or []
            if isinstance(models, list):
                total_reqs = sum(int(m.get("request_count") or 0) for m in models if isinstance(m, dict))
                if total_reqs > 0:
                    rec["perf_24h_total_reqs"] = total_reqs
                best_by_slug: dict[str, dict[str, Any]] = {}
                for m in models:
                    if not isinstance(m, dict):
                        continue
                    mn = str(m.get("model_name") or "")
                    reqs = int(m.get("request_count") or 0)
                    sr = round(float(m.get("success_rate") or 0.0), 2)
                    lat_ms = int(round(float(m.get("avg_latency_ms") or 0.0)))
                    tps = m.get("avg_tps") or m.get("tps")
                    for slug in match_model_slugs(mn):
                        prev = best_by_slug.get(slug)
                        if prev is None or reqs > int(prev.get("reqs") or 0) or (reqs == int(prev.get("reqs") or 0) and sr > float(prev.get("sr") or 0)):
                            entry: dict[str, Any] = {"model": mn, "sr": sr}
                            if reqs > 0:
                                entry["reqs"] = reqs
                            if lat_ms > 0:
                                entry["latMs"] = lat_ms
                            if isinstance(tps, (int, float)) and tps > 0:
                                entry["tps"] = round(float(tps), 1)
                            best_by_slug[slug] = entry
                if best_by_slug:
                    rec["perf_by_model"] = best_by_slug

    # 3. /api/status (announcements count & freshness) - skip if domain already failed both connections with network error 0
    if rk_code != 0 or pf_code != 0:
        st_code, st_j = fetch_json(opener, f"https://{dom}/api/status", timeout)
        st_data = st_j.get("data") if isinstance(st_j, dict) and isinstance(st_j.get("data"), dict) else (st_j if isinstance(st_j, dict) else None)
        if st_code == 200 and isinstance(st_data, dict):
            anns = st_data.get("announcements")
            if isinstance(anns, list):
                rec["announcements_count"] = len(anns)
                dates = [str(a.get("publishDate") or a.get("created_at") or a.get("date") or "")[:19] for a in anns if isinstance(a, dict)]
                dates = [x for x in dates if x]
                if dates:
                    rec["latest_announcement_at"] = max(dates)

    return rec


def main() -> None:
    ap = argparse.ArgumentParser(description="Sweep public rankings & 24h perf across all procurement catalog candidates")
    ap.add_argument("--workers", type=int, default=64)
    ap.add_argument("--timeout", type=float, default=5.0)
    ap.add_argument("--all", action="store_true", help="Re-sweep even domains that already have weekTokens")
    ap.add_argument("--top-stations", type=int, default=0, help="Also include top N active stations from _internal_snap/stations.json (0 = procurement catalog only)")
    ap.add_argument("--only-top-stations", action="store_true", help="Sweep ONLY the top N stations from stations.json (skip full procurement catalog)")
    ap.add_argument("--out-raw", type=Path, default=None, help="Optional raw sweep JSON output path")
    args = ap.parse_args()

    tel = json.loads(TELEMETRY_PATH.read_text(encoding="utf-8")) if TELEMETRY_PATH.exists() else {}
    by_dom = tel.get("byDomain") or {}

    all_doms: set[str] = set()
    if not args.only_top_stations and CATALOG_PATH.exists():
        cat = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
        for p in cat.get("projects") or []:
            for r in p.get("rows") or []:
                d = str(r.get("domain") or "").strip().lower()
                if d and d != "agentied.top":
                    all_doms.add(d)
    if args.top_stations and args.top_stations > 0:
        st_path = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "stations.json"
        if st_path.exists():
            st_rows = (json.loads(st_path.read_text(encoding="utf-8")) or {}).get("rows") or []
            for r in st_rows[: args.top_stations]:
                if isinstance(r, list) and r and r[0]:
                    d = str(r[0]).strip().lower()
                    if d and d != "agentied.top":
                        all_doms.add(d)

    if args.all:
        targets = sorted(all_doms)
    else:
        targets = sorted(
            d for d in all_doms
            if not ((by_dom.get(d) or {}).get("weekTokens") and (by_dom.get(d) or {}).get("perf24hReqs"))
        )

    print(f"Sweeping {len(targets)} / {len(all_doms)} unique procurement candidate domains (workers={args.workers}, timeout={args.timeout}s)...", flush=True)
    t0 = time.time()
    records: list[dict[str, Any]] = []
    got_vol = 0
    got_big = 0
    got_perf = 0

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(probe_domain, d, args.timeout): d for d in targets}
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            done += 1
            try:
                rec = fut.result()
                records.append(rec)
                wt = rec.get("week_tokens") or 0
                if wt > 0:
                    got_vol += 1
                    if wt / 7.0 >= 10e9:
                        got_big += 1
                if (rec.get("perf_24h_total_reqs") or 0) > 0:
                    got_perf += 1
            except Exception:
                pass
            if done % 250 == 0 or done == len(targets):
                elapsed = time.time() - t0
                print(f"  progress {done}/{len(targets)} ({elapsed:.1f}s) | vol={got_vol} (>=10B/d={got_big}) | perf24h={got_perf}", flush=True)

    if args.out_raw:
        args.out_raw.write_text(json.dumps(records, ensure_ascii=False), encoding="utf-8")

    stats = M.merge_probe_records(records, out_path=TELEMETRY_PATH)
    print("MERGE_STATS:", json.dumps(stats, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
