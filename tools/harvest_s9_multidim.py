#!/usr/bin/env python3
"""Sprint #9 sharded read-only multi-dimensional harvester (0 paid calls, 0 secrets).

For every active/evidence + L2-live relay station, collects in one fast sweep:
  1. GET /api/status
     - Overall stability heartbeat: status_http, status_ms (TTFB/RTT), cf_challenged
     - Signup bonus & check-in declarations: quota_for_new_user, quota_for_inviter,
       quota_per_unit, price, checkin_enabled, checkin_min_quota, checkin_max_quota
     - Public announcements & user counts (if exposed): announcements_count,
       latest_announcement_at, total_users, online_users
  2. GET /api/rankings?period=week (fallback ?period=today * 7)
     - Site traffic (week_tokens) & per-model traffic (week_by_model)
  3. GET /api/perf-metrics/summary?hours=24
     - Overall 24h stability (perf_24h_overall_sr, perf_24h_total_reqs)
     - Per-model 24h stability & latency (perf_by_model: sr, reqs, latMs, tps)

Also includes `--extract-vault-bonus` (strict SQLite mode=ro on domain/system_type/quota_info ONLY;
never reads api_key/access_token/password/email/cookies_json/username) to produce anonymized
fresh-signup observed bonus facts (`used_quota == 0` & `quota > 0` / `balance > 0`).
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import sqlite3
import ssl
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import sweep_procurement_telemetry as SPT  # noqa: E402

EVIDENCE_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "evidence-stations.json"
STATIONS_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "stations.json"
POSTLOGIN_FACTS = ROOT / "data" / "ops" / "postlogin-l1-l2-facts.json"
DEFAULT_VAULT_DB = Path(r"D:\workspace\中转\procurement-runs\relay-vault\relay-vault-live.db")

EXTRA_MODEL_PATTERNS: list[tuple[str, re.Pattern[str], re.Pattern[str] | None]] = [
    ("gpt-5.6-sol", re.compile(r"gpt[-_.\s]?5[-_.]6[-_.\s]?sol", re.I), None),
    ("gpt-6-sol", re.compile(r"gpt[-_.\s]?6[-_.\s]?sol\b", re.I), None),
    ("gpt-6.2-sol", re.compile(r"gpt[-_.\s]?6[-_.]2[-_.\s]?sol\b", re.I), None),
    ("gemini-3.5-pro", re.compile(r"gemini[-_.\s]?3[-_.]5[-_.\s]?pro", re.I), None),
    ("gemini-3-flash", re.compile(r"gemini[-_.\s]?3[-_.\s]?flash\b", re.I), None),
    ("minimax-m4", re.compile(r"minimax[-_.\s]?m4\b", re.I), None),
    ("qwen4-max", re.compile(r"qwen[-_.\s]?4[-_.\s]?max\b", re.I), None),
    ("grok-4", re.compile(r"grok[-_.\s]?4\b", re.I), None),
    ("deepseek-r2", re.compile(r"deepseek[-_.\s]?r2\b", re.I), None),
]
ALL_MODEL_PATTERNS = list(SPT.MODEL_PATTERNS) + EXTRA_MODEL_PATTERNS

SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36"


def match_slugs(raw_name: str) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for slug, pat, excl in ALL_MODEL_PATTERNS:
        if slug in seen:
            continue
        if pat.search(raw_name):
            if excl and excl.search(raw_name):
                continue
            seen.add(slug)
            out.append(slug)
    return out


def _safe_num(val: Any, lo: float = 0.0, hi: float = 1e15) -> float | None:
    if isinstance(val, bool) or val is None:
        return None
    try:
        x = float(val)
    except Exception:
        return None
    if x != x or x < lo or x > hi:
        return None
    return x


def _build_opener(proxy: str | None) -> urllib.request.OpenerDirector:
    handlers: list[Any] = [urllib.request.HTTPSHandler(context=SSL_CTX)]
    if proxy:
        handlers.insert(0, urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener(*handlers)


def _fetch_timed(
    opener: urllib.request.OpenerDirector,
    url: str,
    timeout: float,
) -> tuple[int, int, bool, Any]:
    """Return (http_status, elapsed_ms, cf_challenged, parsed_json_or_none)."""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    t0 = time.perf_counter()
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read(1_500_000).decode("utf-8", "replace")
            ms = int(round((time.perf_counter() - t0) * 1000))
            hdr_cf = (resp.headers.get("cf-mitigated") or "").lower() == "challenge"
            s = raw.lstrip()
            if not (s.startswith("{") or s.startswith("[")):
                cf = hdr_cf or ("just a moment" in raw[:1200].lower() and "cloudflare" in raw[:2400].lower())
                return resp.status, ms, cf, None
            try:
                return resp.status, ms, hdr_cf, json.loads(raw)
            except Exception:
                return resp.status, ms, hdr_cf, None
    except urllib.error.HTTPError as e:
        ms = int(round((time.perf_counter() - t0) * 1000))
        hdr_cf = (e.headers.get("cf-mitigated") or "").lower() == "challenge" if e.headers else False
        try:
            body_head = e.read(1600).decode("utf-8", "replace").lower()
        except Exception:
            body_head = ""
        cf = hdr_cf or ("just a moment" in body_head and "cloudflare" in body_head)
        return e.code, ms, cf, None
    except Exception:
        ms = int(round((time.perf_counter() - t0) * 1000))
        return 0, ms, False, None


def _extract_rankings(rk_j: Any) -> tuple[int | None, dict[str, int]]:
    if not isinstance(rk_j, dict):
        return None, {}
    d = rk_j.get("data") if isinstance(rk_j.get("data"), dict) else rk_j
    if not isinstance(d, dict):
        return None, {}
    models = d.get("models") or d.get("llm_rankings") or d.get("rankings") or []
    tot = d.get("total_tokens")
    tot = int(tot) if isinstance(tot, (int, float)) and tot > 0 else 0
    wbm: dict[str, int] = {}
    msum = 0
    if isinstance(models, list):
        for m in models:
            if not isinstance(m, dict):
                continue
            mt = int(m.get("total_tokens") or m.get("tokens") or m.get("quota") or 0)
            if mt <= 0:
                continue
            msum += mt
            mn = str(m.get("model_name") or m.get("model") or m.get("name") or "")
            for slug in match_slugs(mn):
                wbm[slug] = wbm.get(slug, 0) + mt
    if tot <= 0 and msum > 0:
        tot = msum
    if tot <= 0:
        chart = d.get("chart") or d.get("daily") or d.get("series") or []
        if isinstance(chart, list):
            csum = sum(int(x.get("total_tokens") or x.get("tokens") or 0) for x in chart if isinstance(x, dict))
            if csum > 0:
                tot = csum
    return (tot if tot > 0 else None), wbm


def probe_station(dom: str, proxy: str | None, timeout: float) -> dict[str, Any]:
    opener = _build_opener(proxy)
    rec: dict[str, Any] = {
        "domain": dom,
        "status_http": 0,
        "status_ms": 0,
        "cf_challenged": False,
    }

    # 1. /api/status — fast heartbeat + signup bonus + announcements + public user counts
    st_code, st_ms, st_cf, st_j = _fetch_timed(opener, f"https://{dom}/api/status", timeout)
    rec["status_http"] = st_code
    rec["status_ms"] = st_ms
    rec["cf_challenged"] = st_cf

    st_data = (
        st_j.get("data")
        if isinstance(st_j, dict) and isinstance(st_j.get("data"), dict)
        else (st_j if isinstance(st_j, dict) else None)
    )
    if st_code == 200 and isinstance(st_data, dict):
        # Signup bonus & check-in fields
        qpu = _safe_num(st_data.get("quota_per_unit"), 1.0, 1e9) or 500000.0
        q_new = _safe_num(st_data.get("quota_for_new_user"), 0.0, 1e14)
        q_inv = _safe_num(st_data.get("quota_for_inviter"), 0.0, 1e14)
        price = _safe_num(st_data.get("price"), 0.01, 50.0)
        checkin_en = st_data.get("checkin_enabled")
        c_min = _safe_num(st_data.get("checkin_min_quota"), 0.0, 1e12)
        c_max = _safe_num(st_data.get("checkin_max_quota"), 0.0, 1e12)

        bonus: dict[str, Any] = {}
        if q_new is not None and q_new > 0:
            usd = round(q_new / qpu, 4)
            if 0.01 <= usd <= 500.0:
                bonus["declared_new_user_usd"] = usd
                bonus["quota_per_unit"] = int(qpu)
                if price is not None:
                    bonus["status_price_ratio"] = round(price, 4)
        if q_inv is not None and q_inv > 0:
            usd_i = round(q_inv / qpu, 4)
            if 0.01 <= usd_i <= 500.0:
                bonus["declared_inviter_usd"] = usd_i
        if isinstance(checkin_en, bool):
            bonus["checkin_enabled"] = checkin_en
        if c_min is not None and c_min > 0:
            u_min = round(c_min / qpu, 4)
            if 0.001 <= u_min <= 100.0:
                bonus["checkin_min_usd"] = u_min
        if c_max is not None and c_max > 0:
            u_max = round(c_max / qpu, 4)
            if 0.001 <= u_max <= 100.0:
                bonus["checkin_max_usd"] = u_max
        if bonus:
            rec["bonus_status"] = bonus

        # Public user/scale counts if exposed
        for raw_k, out_k in (
            ("user_count", "total_users"),
            ("total_users", "total_users"),
            ("users_count", "total_users"),
            ("online_users", "online_users"),
            ("active_users", "active_users"),
        ):
            v = _safe_num(st_data.get(raw_k), 1.0, 1e9)
            if v is not None and out_k not in rec:
                rec[out_k] = int(v)

        anns = st_data.get("announcements")
        if isinstance(anns, list):
            rec["announcements_count"] = len(anns)
            dates = [
                str(a.get("publishDate") or a.get("created_at") or a.get("date") or "")[:19]
                for a in anns
                if isinstance(a, dict)
            ]
            dates = [x for x in dates if x]
            if dates:
                rec["latest_announcement_at"] = max(dates)

    # Skip heavy rankings/perf calls on dead or CF-blocked hosts
    if st_code == 0 or st_cf:
        return rec

    # 2. /api/rankings?period=week (fallback today * 7)
    rk_code, _, _, rk_j = _fetch_timed(opener, f"https://{dom}/api/rankings?period=week", timeout)
    if rk_code == 200 and rk_j:
        wt, wbm = _extract_rankings(rk_j)
        if wt:
            rec["week_tokens"] = wt
            if wbm:
                rec["week_by_model"] = wbm
    if not rec.get("week_tokens") and rk_code in (200, 400):
        rk2_code, _, _, rk2_j = _fetch_timed(opener, f"https://{dom}/api/rankings?period=today", timeout)
        if rk2_code == 200 and rk2_j:
            dt, dbm = _extract_rankings(rk2_j)
            if dt:
                rec["week_tokens"] = int(dt * 7)
                if dbm:
                    rec["week_by_model"] = {k: int(v * 7) for k, v in dbm.items()}

    # 3. /api/perf-metrics/summary?hours=24
    pf_code, _, _, pf_j = _fetch_timed(opener, f"https://{dom}/api/perf-metrics/summary?hours=24", timeout)
    if pf_code == 200 and isinstance(pf_j, dict):
        d = pf_j.get("data") or {}
        if isinstance(d, dict):
            summ = d.get("summary") or {}
            if isinstance(summ, dict) and summ.get("success_rate") is not None:
                sr = _safe_num(summ.get("success_rate"), 0.0, 100.0)
                if sr is not None:
                    rec["perf_24h_overall_sr"] = round(sr, 2)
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
                    tps = _safe_num(m.get("avg_tps") or m.get("tps"), 0.1, 2000.0)
                    for slug in match_slugs(mn):
                        prev = best_by_slug.get(slug)
                        if prev is None or reqs > int(prev.get("reqs") or 0) or (
                            reqs == int(prev.get("reqs") or 0) and sr > float(prev.get("sr") or 0)
                        ):
                            entry: dict[str, Any] = {"model": mn[:80], "sr": sr}
                            if CPT.SECRET_RE.search(entry["model"]):
                                entry["model"] = slug
                            if reqs > 0:
                                entry["reqs"] = reqs
                            if lat_ms > 0:
                                entry["latMs"] = lat_ms
                            if tps is not None:
                                entry["tps"] = round(tps, 1)
                            best_by_slug[slug] = entry
                if best_by_slug:
                    rec["perf_by_model"] = best_by_slug

    return rec


def load_all_targets() -> list[str]:
    doms: set[str] = set()
    if EVIDENCE_PATH.exists():
        ev = json.loads(EVIDENCE_PATH.read_text(encoding="utf-8")).get("s") or {}
        doms.update(str(k).strip().lower() for k in ev.keys() if k)
    if POSTLOGIN_FACTS.exists():
        pf = json.loads(POSTLOGIN_FACTS.read_text(encoding="utf-8")).get("stations") or {}
        for k, v in pf.items():
            if isinstance(v, dict) and v.get("l2_state") == "ok":
                doms.add(str(k).strip().lower())
    doms.discard("agentied.top")
    return sorted(d for d in doms if CPT.valid_host(d))


def extract_vault_signup_bonus(vault_db: Path, out_path: Path) -> dict[str, Any]:
    """Strict read-only extraction of observed fresh-signup bonus (used_quota == 0 & quota > 0).

    Selects ONLY (domain, system_type, quota_info). Never touches credentials/emails/keys.
    Filters out suspicious infinite/test-account numbers (> $500).
    """
    uri = f"file:{vault_db.as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT domain, system_type, quota_info FROM stations "
            "WHERE status='LOGGED_IN' AND quota_info IS NOT NULL AND length(trim(quota_info)) > 0"
        ).fetchall()
    finally:
        conn.close()

    now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    stations: dict[str, dict[str, Any]] = {}
    stats = {"scanned": len(rows), "observed_new_api": 0, "observed_sub2api": 0, "skipped_huge": 0}

    for r in rows:
        dom = str(r["domain"] or "").strip().lower()
        if not dom or not CPT.valid_host(dom):
            continue
        sys_type = str(r["system_type"] or "").strip().lower()
        raw_q = str(r["quota_info"] or "").strip()
        try:
            qobj = json.loads(raw_q)
        except Exception:
            continue

        if sys_type == "new-api" and isinstance(qobj, dict):
            used = _safe_num(qobj.get("used_quota"), 0.0, 1e15)
            quota = _safe_num(qobj.get("quota"), 0.0, 1e15)
            if used is not None and used > 0:
                continue  # Not a zero-usage fresh account
            if quota is None or quota <= 0:
                continue
            usd = round(quota / 500000.0, 4)
            if usd < 0.01:
                continue
            if usd > 500.0:
                stats["skipped_huge"] += 1
                continue
            stations[dom] = {
                "observed_usd": usd,
                "source": "fresh_signup_observed",
                "system_type": "new-api",
                "observed_at": now_iso,
            }
            stats["observed_new_api"] += 1
        elif sys_type == "sub2api" and isinstance(qobj, dict):
            bal = _safe_num(qobj.get("balance"), 0.0, 1e12)
            if bal is None or bal < 0.01:
                continue
            if bal > 500.0:
                stats["skipped_huge"] += 1
                continue
            stations[dom] = {
                "observed_usd": round(bal, 4),
                "source": "fresh_signup_observed",
                "system_type": "sub2api",
                "observed_at": now_iso,
            }
            stats["observed_sub2api"] += 1

    doc = {
        "schema": "signup_bonus_facts_v1",
        "generated_at": now_iso,
        "stats": stats,
        "stations": stations,
    }
    txt = CPT.checked_json(doc)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(txt, encoding="utf-8")
    return stats


def main() -> None:
    ap = argparse.ArgumentParser(description="Sprint #9 sharded read-only multi-dimensional harvester")
    ap.add_argument("--shard-index", type=int, default=0)
    ap.add_argument("--shard-count", type=int, default=1)
    ap.add_argument("--workers", type=int, default=48)
    ap.add_argument("--timeout", type=float, default=4.5)
    ap.add_argument("--proxy", default=os.environ.get("RP_SWEEP_PROXY", "http://127.0.0.1:7890"))
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--extract-vault-bonus", type=Path, default=None, help="If set, also extract fresh-signup bonus facts to this path")
    ap.add_argument("--vault-db", type=Path, default=DEFAULT_VAULT_DB)
    ap.add_argument("--only-vault-bonus", action="store_true")
    args = ap.parse_args()

    if args.extract_vault_bonus:
        bstats = extract_vault_signup_bonus(args.vault_db, args.extract_vault_bonus)
        print("VAULT_BONUS_STATS:", json.dumps(bstats, ensure_ascii=False), flush=True)
        if args.only_vault_bonus:
            return

    all_targets = load_all_targets()
    targets = [d for i, d in enumerate(all_targets) if i % args.shard_count == args.shard_index]
    proxy = args.proxy if args.proxy and args.proxy.lower() != "none" else None

    t0 = time.time()
    print(
        f"[shard {args.shard_index}/{args.shard_count}] sweeping {len(targets)}/{len(all_targets)} stations "
        f"(workers={args.workers}, timeout={args.timeout}s, proxy={proxy})",
        flush=True,
    )
    records: list[dict[str, Any]] = []
    ok_st = cf_cnt = bonus_cnt = vol_cnt = perf_cnt = 0

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(probe_station, d, proxy, args.timeout): d for d in targets}
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            done += 1
            try:
                rec = fut.result()
                records.append(rec)
                if rec.get("status_http") == 200:
                    ok_st += 1
                if rec.get("cf_challenged"):
                    cf_cnt += 1
                if rec.get("bonus_status"):
                    bonus_cnt += 1
                if rec.get("week_tokens"):
                    vol_cnt += 1
                if rec.get("perf_24h_overall_sr") is not None or rec.get("perf_by_model"):
                    perf_cnt += 1
            except Exception:
                pass
            if done % 250 == 0 or done == len(targets):
                print(
                    f"  [shard {args.shard_index}] {done}/{len(targets)} ({time.time()-t0:.1f}s) "
                    f"| st200={ok_st} cf={cf_cnt} bonus={bonus_cnt} vol={vol_cnt} perf24h={perf_cnt}",
                    flush=True,
                )

    safe_records: list[dict[str, Any]] = []
    for rec in records:
        try:
            CPT.checked_json(rec)
            safe_records.append(rec)
        except Exception:
            clean_rec = {k: v for k, v in rec.items() if k not in ("latest_announcement_at", "perf_by_model")}
            if isinstance(rec.get("perf_by_model"), dict):
                clean_pbm = {}
                for k, v in rec["perf_by_model"].items():
                    if isinstance(v, dict):
                        v2 = dict(v)
                        v2["model"] = k
                        clean_pbm[k] = v2
                if clean_pbm:
                    clean_rec["perf_by_model"] = clean_pbm
            try:
                CPT.checked_json(clean_rec)
                safe_records.append(clean_rec)
            except Exception:
                pass

    now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    out_doc = {
        "shard_index": args.shard_index,
        "shard_count": args.shard_count,
        "generated_at": now_iso,
        "stats": {
            "total": len(safe_records),
            "status_200": ok_st,
            "cf_challenged": cf_cnt,
            "bonus_status": bonus_cnt,
            "week_tokens": vol_cnt,
            "perf_24h": perf_cnt,
        },
        "records": safe_records,
    }
    txt = CPT.checked_json(out_doc)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(txt, encoding="utf-8")
    print(f"[shard {args.shard_index}] DONE -> {args.out} ({len(txt)} bytes)", flush=True)


if __name__ == "__main__":
    main()
