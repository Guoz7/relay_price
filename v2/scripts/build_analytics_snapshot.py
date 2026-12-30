#!/usr/bin/env python3
"""Build `_internal_snap/analytics-atlas.json` for the `/admin` Control Panel Analytics view.

Single-source snapshot compiler following the exact V2 read-replica pattern
(`build_snapshots.py` -> `build_live_bench_snapshot.py` -> `build_analytics_snapshot.py`).
Automatically invoked during both `hourly-hot-refresh.yml` (every hour) and
`daily-refresh.yml` (every 6 hours), keeping control panel visuals timely with zero glue code.
"""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import json
import os
import statistics
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = REPO_ROOT / "data"
OPS_DIR = DATA_DIR / "ops"
DEFAULT_SNAP_DIR = REPO_ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"

BAN_GROUPS = ("kiro", "逆", "reverse", "福利", "free", "限免", "蒸馏", "公益", "体验", "破甲", "无审")
USD_CNY = 7.3

FLAGSHIP_META: dict[str, tuple[str, str]] = {
    "claude-fable-5-2":    ("Claude Fable 5.2",    "Anthropic"),
    "claude-opus-5-5":     ("Claude Opus 5.5",     "Anthropic"),
    "claude-sonnet-5-5":   ("Claude Sonnet 5.5",   "Anthropic"),
    "claude-sonnet-4-6":   ("Claude Sonnet 4.5/4.6", "Anthropic"),
    "gpt-6.3-astra":       ("GPT-6.3 Astra",       "OpenAI"),
    "gpt-6.2-astra":       ("GPT-6.2 Astra",       "OpenAI"),
    "gpt-6-astra":         ("GPT-6 Astra",         "OpenAI"),
    "gpt-6.1-sol":         ("GPT-6.1 Sol",         "OpenAI"),
    "gemini-4-carbon":     ("Gemini 4 Carbon",     "Google"),
    "gemini-4-hydrogen":   ("Gemini 4 Hydrogen",   "Google"),
    "gemini-3.8-flash":    ("Gemini 3.8 Flash",    "Google"),
    "minimax-m4":          ("MiniMax M4",          "MiniMax"),
    "kimi-k3.1-pro":       ("Kimi K3.1 Pro",       "Moonshot"),
    "qwen4-max":           ("Qwen4 Max",           "Alibaba"),
    "glm-5.4":             ("GLM-5.4",             "Zhipu"),
    "grok-4.7":            ("Grok 4.7",            "xAI"),
    "deepseek-v4.1-flash": ("DeepSeek V4.1 Flash", "DeepSeek"),
}

FRONTIER_ORDER = (
    "claude-fable-5-2", "gpt-6.2-astra", "gpt-6.3-astra", "gemini-4-carbon",
    "claude-opus-5-5", "gpt-6-astra", "gpt-6.1-sol", "claude-sonnet-5-5",
    "gemini-4-hydrogen", "minimax-m4", "kimi-k3.1-pro", "qwen4-max",
    "glm-5.4", "grok-4.7", "deepseek-v4.1-flash",
)

TRAFFIC_ORDER = (
    "deepseek-v4.1-flash", "gpt-6.3-astra", "gpt-6.1-sol", "gpt-6.2-sol",
    "gpt-6.2-astra", "gemini-3.8-flash", "claude-opus-5-5", "kimi-k3.1-pro",
    "minimax-m4", "glm-5.4",
)


def percentile(sorted_vals: list[float], q: float) -> float | None:
    if not sorted_vals:
        return None
    idx = min(len(sorted_vals) - 1, max(0, int(round((len(sorted_vals) - 1) * q))))
    return sorted_vals[idx]


def read_json_opt(path: Path) -> Any:
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def iso_mtime(path: Path) -> str | None:
    if not path.is_file():
        return None
    try:
        return dt.datetime.fromtimestamp(path.stat().st_mtime, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except Exception:
        return None


def load_official_prices() -> dict[str, dict[str, Any]]:
    op_raw = read_json_opt(DATA_DIR / "official-prices.json") or {}
    op_models = op_raw.get("models") if isinstance(op_raw, dict) else {}
    ms_raw = read_json_opt(DATA_DIR / "model-specs.json") or {}
    ms_models = ms_raw.get("models", ms_raw) if isinstance(ms_raw, dict) else {}

    out: dict[str, dict[str, Any]] = {}
    for slug, (label, fam) in FLAGSHIP_META.items():
        src_slug = "claude-sonnet-5-5" if slug == "claude-sonnet-4-6" else slug
        o = op_models.get(src_slug) if isinstance(op_models, dict) else None
        m = ms_models.get(src_slug) if isinstance(ms_models, dict) else None
        in_cny: float | None = None
        cur_txt = ""
        note = ""
        if isinstance(o, dict) and (o.get("in_cny") or o.get("in_usd")):
            if o.get("currency") == "CNY" and o.get("in_cny"):
                in_cny = float(o["in_cny"])
                out_cny = float(o.get("out_cny") or 0)
                cur_txt = f"¥{in_cny:g}/¥{out_cny:g}"
                if o.get("peak_in_cny"):
                    note = f"闲时 ¥{in_cny:g} / 高峰 ¥{float(o['peak_in_cny']):g}"
            elif o.get("in_usd"):
                iu, ou = float(o["in_usd"]), float(o.get("out_usd") or 0)
                in_cny = round(iu * USD_CNY, 2)
                cur_txt = f"${iu:g}/${ou:g}"
        elif isinstance(m, dict):
            pr = m.get("pricing") or m.get("price") or m
            if isinstance(pr, dict):
                if pr.get("in_cny"):
                    in_cny = float(pr["in_cny"])
                    out_cny = float(pr.get("out_cny") or 0)
                    cur_txt = f"¥{in_cny:g}/¥{out_cny:g}"
                elif pr.get("in_usd"):
                    iu, ou = float(pr["in_usd"]), float(pr.get("out_usd") or 0)
                    in_cny = round(iu * USD_CNY, 2)
                    cur_txt = f"${iu:g}/${ou:g}"
        if in_cny is not None:
            out[slug] = {"label": label, "fam": fam, "offIn": in_cny, "cur": cur_txt, "note": note}
    return out


def atomic_write_json(path: Path, payload: dict[str, Any]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return path.stat().st_size


def build_ops_section(active_domains: set[str]) -> tuple[dict[str, Any], dict[str, str | None]]:
    """Compile live liveness, probe alerts, status pages, config changes, and daily notice updates."""
    last_run_path = DATA_DIR / "last-run.json"
    lr = read_json_opt(last_run_path) or {}

    st_state_path = DATA_DIR / "stations-state.json"
    st_state = read_json_opt(st_state_path) or {}
    u_health = {"ok": 0, "warn1_2": 0, "degraded3_5": 0, "down6_15": 0, "deadGt15": 0}
    a_health = {"ok": 0, "warn1_2": 0, "degraded3_5": 0, "downGt5": 0}
    probe_days: Counter[str] = Counter()
    err_reasons: Counter[str] = Counter()
    outage_candidates: list[dict[str, Any]] = []

    if isinstance(st_state, dict):
        for dom_raw, info in st_state.items():
            if not isinstance(info, dict):
                continue
            dom = str(dom_raw).lower()
            cf = int(info.get("consecutive_failures") or 0)
            if cf == 0:
                u_health["ok"] += 1
            elif cf <= 2:
                u_health["warn1_2"] += 1
            elif cf <= 5:
                u_health["degraded3_5"] += 1
            elif cf <= 15:
                u_health["down6_15"] += 1
            else:
                u_health["deadGt15"] += 1

            is_act = dom in active_domains
            if is_act:
                if cf == 0:
                    a_health["ok"] += 1
                elif cf <= 2:
                    a_health["warn1_2"] += 1
                elif cf <= 5:
                    a_health["degraded3_5"] += 1
                else:
                    a_health["downGt5"] += 1

            la = str(info.get("last_attempt_at") or "")
            if len(la) >= 10:
                probe_days[la[:10]] += 1

            err_raw = str(info.get("last_error") or "").strip()
            if cf >= 1 and err_raw:
                err_reasons[err_raw[:36]] += 1

            ls = str(info.get("last_success_at") or "")
            models_n = int(info.get("models_count") or 0)
            # Capture recently-checked failing stations that are either active or recently succeeded
            if cf >= 1 and la and (is_act or (ls and ls >= "2026-12-15")):
                st_http = info.get("last_status_http")
                pr_http = info.get("last_pricing_http")
                outage_candidates.append({
                    "d": dom,
                    "cf": cf,
                    "err": (err_raw or (f"HTTP {pr_http}" if pr_http else "probe_fail"))[:48],
                    "statusHttp": int(st_http) if isinstance(st_http, (int, float)) else None,
                    "pricingHttp": int(pr_http) if isinstance(pr_http, (int, float)) else None,
                    "models": models_n,
                    "lastAttemptAt": la[:19],
                    "lastOkAt": ls[:19] if ls else None,
                    "isActive": is_act,
                })

    # Prioritize active stations with recent probe attempts and higher model counts
    outage_candidates.sort(
        key=lambda r: (
            r["lastAttemptAt"][:10],
            1 if r["isActive"] else 0,
            r["models"],
            r["cf"],
        ),
        reverse=True,
    )
    recent_outages = outage_candidates[:40]
    probe_daily = [[day, int(cnt)] for day, cnt in sorted(probe_days.items())[-14:]]
    error_reasons = [[k, int(v)] for k, v in err_reasons.most_common(10)]

    # Independent status pages (865 stations)
    sp_path = DATA_DIR / "status-pages.json"
    sp_raw = read_json_opt(sp_path) or {}
    sp_stations = sp_raw.get("stations") if isinstance(sp_raw, dict) else {}
    sp_counts: Counter[str] = Counter()
    if isinstance(sp_stations, dict):
        for v in sp_stations.values():
            if isinstance(v, dict):
                sp_counts[str(v.get("status") or "observed")] += 1

    # 7-day active probes (probes.json)
    pr_path = DATA_DIR / "probes.json"
    pr_raw = read_json_opt(pr_path) or {}
    pr_stations = pr_raw.get("stations") if isinstance(pr_raw, dict) else {}
    probe_rows: list[dict[str, Any]] = []
    p_healthy = p_degraded = p_down = 0
    if isinstance(pr_stations, dict):
        for dom, v in pr_stations.items():
            if not isinstance(v, dict):
                continue
            sr = float(v.get("success_rate") or 0.0)
            if sr >= 0.9:
                p_healthy += 1
            elif sr > 0:
                p_degraded += 1
            else:
                p_down += 1
            ttft = v.get("avg_ttft_ms")
            ch = v.get("cache_hit_rate")
            dr = v.get("billing_drift_pct")
            probe_rows.append({
                "d": str(dom).lower(),
                "sr": round(sr * 100.0, 1),
                "ok": int(v.get("ok_samples") or 0),
                "tot": int(v.get("total_samples") or 0),
                "ttftMs": round(float(ttft), 1) if isinstance(ttft, (int, float)) else None,
                "cachePct": round(float(ch) * 100.0, 1) if isinstance(ch, (int, float)) else None,
                "driftPct": round(float(dr), 2) if isinstance(dr, (int, float)) else None,
            })
    probe_rows.sort(key=lambda r: (r["sr"], -r["tot"], r["d"]))

    # Station config & pricing multiplier changes (station-config-changes.json)
    scc_path = DATA_DIR / "station-config-changes.json"
    scc_raw = read_json_opt(scc_path) or {}
    cfg_by_type = {"groupRatio": 0, "topupRate": 0, "fxRate": 0}
    cfg_daily: Counter[str] = Counter()
    cfg_events: list[dict[str, Any]] = []
    cfg_latest_at: str | None = None
    if isinstance(scc_raw, dict):
        for dom_raw, evs in scc_raw.items():
            if not isinstance(evs, list):
                continue
            dom = str(dom_raw).lower()
            is_act = dom in active_domains
            for ev in evs:
                if not isinstance(ev, dict):
                    continue
                at = str(ev.get("run_at") or "")
                txt = str(ev.get("text") or "").strip()
                if not txt:
                    continue
                if txt.startswith("充值比例"):
                    kind = "topupRate"
                elif txt.startswith("站内汇率"):
                    kind = "fxRate"
                else:
                    kind = "groupRatio"
                cfg_by_type[kind] += 1
                if len(at) >= 10:
                    cfg_daily[at[:10]] += 1
                if at and (cfg_latest_at is None or at > cfg_latest_at):
                    cfg_latest_at = at
                cfg_events.append({
                    "at": at[:19],
                    "d": dom,
                    "kind": kind,
                    "text": txt[:160],
                    "isActive": is_act,
                })
    cfg_events.sort(key=lambda r: (r["at"], 1 if r["isActive"] else 0), reverse=True)
    # Keep balanced recent feed across all 3 config types (latest 60)
    cfg_recent: list[dict[str, Any]] = []
    per_kind_cap = {"groupRatio": 36, "topupRate": 14, "fxRate": 14}
    per_kind_seen: Counter[str] = Counter()
    for ev in cfg_events:
        k = ev["kind"]
        if per_kind_seen[k] < per_kind_cap[k]:
            cfg_recent.append(ev)
            per_kind_seen[k] += 1
        if len(cfg_recent) >= 60:
            break
    cfg_recent.sort(key=lambda r: r["at"], reverse=True)

    # Daily station notice updates & semantic signals (notice-state.json + notice-changes.json)
    ns_path = DATA_DIR / "notice-state.json"
    nc_path = DATA_DIR / "notice-changes.json"
    ns_raw = read_json_opt(ns_path) or {}
    nc_raw = read_json_opt(nc_path) or {}
    ns_stations = ns_raw.get("stations") if isinstance(ns_raw, dict) else {}

    sig_counts: Counter[str] = Counter()
    high_signal_pool: list[dict[str, Any]] = []
    if isinstance(ns_stations, dict):
        for dom_raw, rec in ns_stations.items():
            if not isinstance(rec, dict):
                continue
            dom = str(dom_raw).lower()
            tags = [str(t) for t in (rec.get("tags") or []) if t]
            if not tags:
                continue
            for t in tags:
                sig_counts[t] += 1
            exc = str(rec.get("excerpt") or "").strip()
            if exc:
                high_signal_pool.append({
                    "at": str(rec.get("updated_at") or "")[:19],
                    "d": dom,
                    "tags": tags,
                    "excerpt": exc[:220],
                    "isActive": dom in active_domains,
                })

    # Balanced selection across all 6 notice signal categories (prioritizing risk/migration/maintenance + active + recency)
    sig_priority = {"停服/跑路风险": 6, "迁移/换域名": 5, "故障/维护": 4, "调价/折扣": 3, "上新/扩容": 2, "封号/合规风控": 1}
    high_signal_pool.sort(
        key=lambda r: (
            r["at"][:10],
            1 if r["isActive"] else 0,
            max((sig_priority.get(t, 0) for t in r["tags"]), default=0),
        ),
        reverse=True,
    )
    high_signal: list[dict[str, Any]] = []
    seen_hs_dom: set[str] = set()
    per_tag_cnt: Counter[str] = Counter()
    for row in high_signal_pool:
        if row["d"] in seen_hs_dom:
            continue
        primary_tag = max(row["tags"], key=lambda t: sig_priority.get(t, 0))
        if per_tag_cnt[primary_tag] >= 12:
            continue
        high_signal.append(row)
        seen_hs_dom.add(row["d"])
        per_tag_cnt[primary_tag] += 1
        if len(high_signal) >= 60:
            break

    nc_events = nc_raw.get("events") if isinstance(nc_raw, dict) else []
    upd_candidates: list[dict[str, Any]] = []
    if isinstance(nc_events, list):
        for ev in nc_events:
            if not isinstance(ev, dict):
                continue
            dom = str(ev.get("domain") or "").lower()
            ctype = "updated" if ev.get("change_type") == "updated" else "new"
            new_exc = str(ev.get("new_excerpt") or "").strip()
            if not new_exc:
                continue
            old_exc = str(ev.get("old_excerpt") or "").strip() or None
            tags = [str(t) for t in (ev.get("tags") or []) if t]
            upd_candidates.append({
                "at": str(ev.get("run_at") or "")[:19],
                "d": dom,
                "changeType": ctype,
                "tags": tags,
                "oldExcerpt": old_exc[:200] if old_exc else None,
                "newExcerpt": new_exc[:200],
                "isActive": dom in active_domains,
            })

    # Prioritize genuine "updated" diffs with signal tags on active stations, then recent updates & new notices
    upd_candidates.sort(
        key=lambda r: (
            1 if r["changeType"] == "updated" else 0,
            1 if r["tags"] else 0,
            r["at"][:10],
            1 if r["isActive"] else 0,
        ),
        reverse=True,
    )
    recent_updates = upd_candidates[:60]

    nc_daily_raw = nc_raw.get("daily_summary") if isinstance(nc_raw, dict) else None
    notice_daily: list[list[Any]] = []
    if isinstance(nc_daily_raw, list) and nc_daily_raw:
        for item in nc_daily_raw[-14:]:
            if isinstance(item, list) and len(item) >= 3:
                notice_daily.append([str(item[0]), int(item[1]), int(item[2])])

    ops_payload = {
        "lastRunAt": lr.get("run_at") if isinstance(lr, dict) else None,
        "lastRunMode": lr.get("mode") if isinstance(lr, dict) else None,
        "lastRunOk": int(lr.get("ok") or 0) if isinstance(lr, dict) else 0,
        "lastRunFail": int(lr.get("fail") or 0) if isinstance(lr, dict) else 0,
        "lastRunDomains": int(lr.get("domains") or 0) if isinstance(lr, dict) else 0,
        "universeTotal": len(st_state) if isinstance(st_state, dict) else 0,
        "universeHealth": u_health,
        "activeTotal": sum(a_health.values()),
        "activeHealth": a_health,
        "probeDaily": probe_daily,
        "errorReasons": error_reasons,
        "recentOutages": recent_outages,
        "statusPages": {
            "total": int(sp_raw.get("station_count") or len(sp_stations)) if isinstance(sp_raw, dict) else 0,
            "operational": int(sp_counts.get("operational", 0)),
            "degraded": int(sp_counts.get("degraded", 0)),
            "observed": int(sp_counts.get("observed", 0)),
            "updatedAt": sp_raw.get("generated_at") if isinstance(sp_raw, dict) else iso_mtime(sp_path),
        },
        "activeProbes": {
            "total": len(probe_rows),
            "healthy": p_healthy,
            "degraded": p_degraded,
            "down": p_down,
            "updatedAt": pr_raw.get("generated_at") if isinstance(pr_raw, dict) else iso_mtime(pr_path),
            "rows": probe_rows,
        },
        "configChanges": {
            "totalDomains": len(scc_raw) if isinstance(scc_raw, dict) else 0,
            "totalEvents": sum(cfg_by_type.values()),
            "byType": cfg_by_type,
            "daily": [[d, int(c)] for d, c in sorted(cfg_daily.items())[-14:]],
            "recent": cfg_recent,
        },
        "notices": {
            "trackedStations": int(ns_raw.get("station_count") or len(ns_stations)) if isinstance(ns_raw, dict) else 0,
            "updatedTotal": int(nc_raw.get("updated_count") or 0) if isinstance(nc_raw, dict) else 0,
            "newTotal": int(nc_raw.get("new_count") or 0) if isinstance(nc_raw, dict) else 0,
            "signalCounts": [[k, int(v)] for k, v in sig_counts.most_common()],
            "daily": notice_daily,
            "recentUpdates": recent_updates,
            "highSignal": high_signal,
        },
    }

    fresh_extra = {
        "livenessAt": (lr.get("run_at") if isinstance(lr, dict) else None) or iso_mtime(st_state_path),
        "noticesAt": (nc_raw.get("updated_at") if isinstance(nc_raw, dict) else None) or iso_mtime(nc_path),
        "configChangesAt": cfg_latest_at or iso_mtime(scc_path),
    }
    return ops_payload, fresh_extra


def build_analytics_snapshot(snap_dir: Path) -> dict[str, Any]:
    now_iso = dt.datetime.now(tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    off_map = load_official_prices()

    core = read_json_opt(snap_dir / "core.json") or {}
    st_obj = read_json_opt(snap_dir / "stations.json") or {}
    st_rows = st_obj.get("rows") or []
    idx_to_dom = {i: str(r[0]).lower() for i, r in enumerate(st_rows) if isinstance(r, list) and r}
    active_domains = {
        str(r[0]).lower()
        for r in st_rows
        if isinstance(r, list) and len(r) > 5 and r[5] == "active"
    }
    mcounts = sorted(
        int(r[22]) for r in st_rows
        if isinstance(r, list) and len(r) > 22 and isinstance(r[22], (int, float)) and r[22] > 0
    )

    # 1. Clean market quotes (excluding kiro / reverse / welfare / broken typos)
    # Track both station-min clean quote and exact (domain, group_lower) quote
    mk_min: dict[str, dict[str, tuple[float, str]]] = {}
    mk_by_grp: dict[str, dict[tuple[str, str], tuple[float, str]]] = {}
    mk_stats: dict[str, dict[str, Any]] = {}
    for slug, info in off_map.items():
        d = read_json_opt(snap_dir / f"market-{slug}.json")
        if not isinstance(d, dict):
            continue
        off_in = info["offIn"]
        mp: dict[str, tuple[float, str]] = {}
        mg: dict[tuple[str, str], tuple[float, str]] = {}
        for row in d.get("rows") or []:
            if not isinstance(row, list) or len(row) < 6 or row[3] != 0:
                continue
            dom = idx_to_dom.get(row[0])
            if not dom:
                continue
            grp_raw = str(row[1] or "")
            gl = grp_raw.strip().lower()
            if any(b in gl for b in BAN_GROUPS):
                continue
            inc = row[5]
            if not isinstance(inc, (int, float)) or inc <= 0 or inc > 250:
                continue
            if inc < off_in * 0.015:
                continue
            if slug.startswith("claude-") and inc < 1.2:
                continue
            val = round(float(inc), 4)
            rec = (val, grp_raw[:28])
            if (dom, gl) not in mg or val < mg[(dom, gl)][0]:
                mg[(dom, gl)] = rec
            if dom not in mp or val < mp[dom][0]:
                mp[dom] = rec
        mk_min[slug] = mp
        mk_by_grp[slug] = mg
        ps = sorted(v[0] for v in mp.values())
        if ps:
            mk_stats[slug] = {
                "n": len(ps),
                "p25": round(percentile(ps, 0.25) or 0.0, 3),
                "p50": round(percentile(ps, 0.50) or 0.0, 3),
            }

    # 2. Capability-vs-Price Frontier
    mb_raw = read_json_opt(DATA_DIR / "model-benchmarks.json") or {}
    mb_models = mb_raw.get("models") if isinstance(mb_raw, dict) else {}
    frontier: list[dict[str, Any]] = []
    for slug in FRONTIER_ORDER:
        if slug not in mk_stats or slug not in off_map:
            continue
        b = (mb_models.get(slug) if isinstance(mb_models, dict) else None) or {}
        aa = b.get("aa") or {}
        va = b.get("vals") or {}
        info = off_map[slug]
        ms = mk_stats[slug]
        frontier.append({
            "slug": slug,
            "label": info["label"],
            "fam": info["fam"],
            "cur": info["cur"],
            "note": info["note"],
            "offIn": info["offIn"],
            "p25": ms["p25"],
            "p50": ms["p50"],
            "n": ms["n"],
            "aa": aa.get("intelligence_index"),
            "coding": aa.get("coding"),
            "vals": va.get("score"),
            "saveP50": round((1 - ms["p50"] / info["offIn"]) * 100, 1),
            "saveP25": round((1 - ms["p25"] / info["offIn"]) * 100, 1),
        })

    # 3. Real Calendar Time-Axis Price Band (preserving missing days as nulls)
    ts_path = DATA_DIR / "timeseries.json.gz"
    ts_series: dict[str, Any] = {}
    ts_cal_days = 0
    ts_sampled_days = 0
    ts_range: str | None = None
    if ts_path.is_file():
        with gzip.open(ts_path, "rt", encoding="utf-8") as f:
            ts = json.load(f)
        ts_models = ts.get("models") or []
        day_vals: list[dict[str, list[float]]] = [defaultdict(list) for _ in range(len(ts_models))]
        for entries in (ts.get("s") or {}).values():
            per_day: dict[str, list[Any]] = {}
            for e in entries:
                if isinstance(e, list) and len(e) >= 5 and isinstance(e[4], list):
                    per_day[e[0][:10]] = e[4]
            for d_str, arr in per_day.items():
                for i in range(min(len(ts_models), len(arr))):
                    v = arr[i]
                    if isinstance(v, (int, float)) and v > 0:
                        off_ref = off_map.get(ts_models[i], {}).get("offIn", 1.0)
                        if off_ref * 0.015 <= v <= off_ref * 2.5:
                            day_vals[i][d_str].append(float(v))
        sampled_days = sorted({row[0][:10] for row in (ts.get("market") or []) if isinstance(row, list) and len(row) >= 6})
        if sampled_days:
            d0 = dt.date.fromisoformat(sampled_days[0])
            d1 = dt.date.fromisoformat(sampled_days[-1])
            all_cal_days = [(d0 + dt.timedelta(days=k)).isoformat() for k in range((d1 - d0).days + 1)]
            ts_cal_days = len(all_cal_days)
            ts_sampled_days = len(sampled_days)
            ts_range = f"{sampled_days[0]} → {sampled_days[-1]}"
            for i, slug in enumerate(ts_models):
                info = off_map.get(slug, {"label": slug, "offIn": 1.0, "cur": "", "note": ""})
                pts = []
                sc = 0
                for d_str in all_cal_days:
                    arr = sorted(day_vals[i].get(d_str) or [])
                    if len(arr) >= 100:
                        sc += 1
                        pts.append([
                            d_str,
                            round(percentile(arr, 0.25) or 0.0, 3),
                            round(percentile(arr, 0.50) or 0.0, 3),
                            round(percentile(arr, 0.75) or 0.0, 3),
                            len(arr),
                        ])
                    else:
                        pts.append([d_str, None, None, None, None])
                ts_series[slug] = {
                    "label": info["label"],
                    "offIn": info["offIn"],
                    "cur": info["cur"],
                    "note": info.get("note", ""),
                    "calDays": ts_cal_days,
                    "sampledDays": sc,
                    "pts": pts,
                }

    # 4. Verifications (5 verdicts + all 13 neutral sources)
    vl_path = DATA_DIR / "verifications" / "latest.json"
    vl = read_json_opt(vl_path) or {}
    v_counts = vl.get("verdict_counts") or {}
    all_sources = sorted(
        [(str(k), int(v)) for k, v in (vl.get("source_station_counts") or {}).items()],
        key=lambda x: -x[1],
    )

    # 5. Market Weekly Traffic vs 24h SR (nulls preserved for missing OR)
    mtf_path = OPS_DIR / "model-traffic-facts.json"
    mtf_raw = read_json_opt(mtf_path) or {}
    mtf = mtf_raw.get("bySlug") or {}
    market_vote = []
    for slug in TRAFFIC_ORDER:
        v = mtf.get(slug) or {}
        if not v.get("relayWeekTokens"):
            continue
        or_raw = v.get("orWeeklyTokens")
        market_vote.append({
            "slug": slug,
            "rwT": round(float(v["relayWeekTokens"]) / 1e12, 2),
            "orT": round(float(or_raw) / 1e12, 2) if isinstance(or_raw, (int, float)) and or_raw > 0 else None,
            "sr24": round(float(v["relay24hSr"]), 2) if isinstance(v.get("relay24hSr"), (int, float)) else None,
            "req24M": round(float(v.get("relay24hReqs") or 0) / 1e6, 2),
            "sites": int(v.get("relayWeekSites") or 0),
        })

    # 6. Enterprise Concurrency Stress Test (exact wave denominators + burst TPM context)
    es_path = OPS_DIR / "enterprise-stress-results.json"
    es = read_json_opt(es_path) or {}
    es_by_d = es.get("byDomain") or {}
    es_stats = es.get("stats") or {}
    wave_tested: Counter[int] = Counter()
    err_obs: Counter[str] = Counter()
    for rec in es_by_d.values():
        ec = (rec.get("billing") or {}).get("errorCharged")
        err_obs["false" if ec is False else ("true" if ec is True else "unknown")] += 1
        for w in (rec.get("stress") or {}).get("waves") or []:
            if w.get("n") in (3, 8, 15):
                wave_tested[int(w["n"])] += 1

    stress_top = []
    for row in (es_stats.get("topByTpm") or [])[:10]:
        dom = str(row.get("domain") or "").lower()
        waves = ((es_by_d.get(dom) or {}).get("stress") or {}).get("waves") or []
        pw = max(waves, key=lambda w: w.get("measuredTpm") or 0) if waves else {}
        stress_top.append({
            "d": dom,
            "model": str(row.get("testedModel") or "gpt-6.3-astra"),
            "tpm": int(row.get("measuredTpm") or 0),
            "aggTps": round(float(row.get("measuredAggTps") or 0), 1),
            "conc": int(row.get("maxConcurrencyPassed") or 0),
            "p50Ms": int(row.get("p50Ms") or 0),
            "wallS": round((pw.get("wallMs") or 0) / 1000, 2) if pw.get("wallMs") else None,
            "totTok": int(pw.get("totalTokens") or 0),
            "ad": str(row.get("antiDowngradeStatus") or "unknown"),
            "inCny": ((mk_min.get("gpt-6.3-astra") or {}).get(dom) or (None, ""))[0],
        })

    # 7. Live Bench: 12-round streaming + 2-turn KV Cache + strict model-separated namedBench
    lb_path = DATA_DIR / "live-bench-runs.jsonl"
    lb_total = 0
    cache_total = 0
    cache_runs: list[dict[str, Any]] = []
    lb_latest_ts: str | None = None
    lb_stream_grp: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    cache_by_dm: dict[tuple[str, str], list[float]] = defaultdict(list)

    def strict_lb_slug(rm: str) -> str:
        s = rm.strip().lower()
        return {
            "deepseek-v4.1-flash": "deepseek-v4.1-flash",
            "gpt-6.1-sol": "gpt-6.1-sol",
            "gpt-6.2-astra": "gpt-6.2-astra",
            "gpt-6.3-astra": "gpt-6.3-astra",
            "claude-sonnet-5-5": "claude-sonnet-5-5",
            "claude-sonnet-4-6": "claude-sonnet-4-6",
            "claude-sonnet-4-5-20250929": "claude-sonnet-4-6",
        }.get(s, "")

    if lb_path.is_file():
        for ln in lb_path.read_text(encoding="utf-8").splitlines():
            if not ln.strip():
                continue
            lb_total += 1
            try:
                r = json.loads(ln)
            except Exception:
                continue
            ts_str = r.get("ts")
            if isinstance(ts_str, str) and (lb_latest_ts is None or ts_str > lb_latest_ts):
                lb_latest_ts = ts_str
            kind = r.get("kind")
            if kind == "parrot_stream":
                s_slug = strict_lb_slug(str(r.get("req_model") or ""))
                if s_slug:
                    lb_stream_grp[(s_slug, str(r.get("domain") or "").lower())].append(r)
            elif kind == "cache_2turn":
                cache_total += 1
                if r.get("ok") and isinstance(r.get("cache_hit_pct"), (int, float)):
                    dom = str(r.get("domain") or "").lower()
                    rm = str(r.get("req_model") or "")
                    fam = str(r.get("family") or "")
                    lane = "Anthropic 原生" if fam == "claude" else ("DeepSeek 对话" if fam == "deepseek" else "OpenAI 对话")
                    s_slug = strict_lb_slug(rm)
                    if s_slug:
                        cache_by_dm[(s_slug, dom)].append(float(r["cache_hit_pct"]))
                    cache_runs.append({
                        "d": dom,
                        "model": rm,
                        "lane": lane,
                        "pct": round(float(r["cache_hit_pct"]), 1),
                        "ptok": int(r.get("prompt_tokens") or 0),
                        "ctok": int(r.get("cached_tokens") or 0),
                    })

    # Compile strict model-separated namedBench (live-bench + verifications, exact group price first)
    bench_acc: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)
    for (slug, dom), pr in lb_stream_grp.items():
        oks = [x for x in pr if x.get("ok")]
        if not oks or (len(oks) / len(pr) < 0.5):
            continue
        cons = [x for x in oks if x.get("consistent")]
        tpss = [float(x["tps"]) for x in oks if isinstance(x.get("tps"), (int, float)) and 2 < float(x["tps"]) < 420]
        ttfts = [float(x["ttft_ms"]) for x in oks if isinstance(x.get("ttft_ms"), (int, float)) and 50 < float(x["ttft_ms"]) < 30000]
        chs = cache_by_dm.get((slug, dom)) or []
        q_slug = "claude-sonnet-5-5" if slug == "claude-sonnet-4-6" else slug
        q = (mk_min.get(q_slug) or {}).get(dom)
        bench_acc[slug][dom] = {
            "d": dom,
            "rawM": str(pr[0].get("req_model") or slug),
            "inCny": q[0] if q else None,
            "grp": q[1] if q else "",
            "pMatch": "station_min" if q else "unmatched",
            "tps": round(statistics.median(tpss), 1) if tpss else None,
            "ttft": round(statistics.median(ttfts)) if ttfts else None,
            "lat": None,
            "pass12": round(len(cons) / len(pr) * 100, 1),
            "consTxt": f"{len(cons)}/{len(pr)}",
            "up24": None,
            "cachePct": round(statistics.median(chs), 1) if chs else None,
            "hasLocal": True,
            "verdict": "live_bench",
        }

    ver_targets = ("claude-opus-5-5", "claude-sonnet-5-5", "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.1-sol", "deepseek-v4.1-flash")
    for dom, info in (vl.get("stations") or {}).items():
        dl = str(dom).lower()
        for g, mm in (info.get("group_models") or {}).items():
            gl = str(g or "").strip().lower()
            if any(b in gl for b in BAN_GROUPS):
                continue
            for m, ev in (mm or {}).items():
                if not isinstance(ev, dict) or m not in ver_targets:
                    continue
                vd = ev.get("verdict")
                if vd not in ("authentic", "verified_live"):
                    continue
                exact_q = (mk_by_grp.get(m) or {}).get((dl, gl)) if gl else None
                min_q = (mk_min.get(m) or {}).get(dl)
                q = exact_q or min_q
                if not q:
                    continue
                p_match = "exact_group" if exact_q else "station_min"
                met = ev.get("metrics") or {}
                c6 = met.get("canvas_6h") or []
                tpss = [float(x[3]) for x in c6 if isinstance(x, list) and len(x) >= 4 and x[0] == "ok" and isinstance(x[3], (int, float)) and 2 < float(x[3]) < 420]
                ttfts = [float(x[2]) for x in c6 if isinstance(x, list) and len(x) >= 4 and x[0] == "ok" and isinstance(x[2], (int, float)) and 50 < float(x[2]) < 30000]
                tps = met.get("tps") or met.get("median_tps") or (statistics.median(tpss) if tpss else None)
                ttft = met.get("ttft_ms") or met.get("median_ttft_ms") or (statistics.median(ttfts) if ttfts else None)
                lat = met.get("latency_ms")
                if isinstance(tps, (int, float)) and not (2 < float(tps) < 450):
                    tps = None
                if isinstance(ttft, (int, float)) and not (50 < float(ttft) < 30000):
                    ttft = None
                if isinstance(lat, (int, float)) and not (50 < float(lat) < 60000):
                    lat = None
                up24 = met.get("uptime_24h")
                if isinstance(up24, (int, float)):
                    up24 = round(float(up24) * 100, 2) if float(up24) <= 1.0 else round(float(up24), 2)
                    if not (0 <= up24 <= 100):
                        up24 = None
                else:
                    up24 = None
                if tps is None and ttft is None and lat is None and up24 is None:
                    continue
                if dl in bench_acc[m]:
                    cur = bench_acc[m][dl]
                    if vd == "authentic":
                        cur["verdict"] = "authentic+bench" if cur["hasLocal"] else "authentic"
                    if cur["tps"] is None and tps is not None:
                        cur["tps"] = round(float(tps), 1)
                    if cur["ttft"] is None and ttft is not None:
                        cur["ttft"] = round(float(ttft))
                    if cur["lat"] is None and lat is not None:
                        cur["lat"] = round(float(lat))
                    if cur["up24"] is None and up24 is not None:
                        cur["up24"] = up24
                    if exact_q:
                        cur["inCny"], cur["grp"], cur["pMatch"] = exact_q[0], exact_q[1], "exact_group"
                else:
                    bench_acc[m][dl] = {
                        "d": dl,
                        "rawM": m,
                        "inCny": q[0],
                        "grp": str(g)[:28] if g else q[1],
                        "pMatch": p_match,
                        "tps": round(float(tps), 1) if tps is not None else None,
                        "ttft": round(float(ttft)) if ttft is not None else None,
                        "lat": round(float(lat)) if lat is not None else None,
                        "pass12": None,
                        "consTxt": None,
                        "up24": up24,
                        "cachePct": None,
                        "hasLocal": False,
                        "verdict": vd,
                    }

    named_bench: dict[str, Any] = {}
    for slug in ("gpt-6.1-sol", "deepseek-v4.1-flash", "claude-sonnet-5-5", "claude-sonnet-4-6", "claude-opus-5-5", "gpt-6.3-astra", "gpt-6.2-astra"):
        info = off_map.get(slug)
        if not info:
            continue
        off_in = info["offIn"]
        arr = [r for r in bench_acc[slug].values() if (r["inCny"] is None or r["inCny"] <= off_in * 1.25)]
        arr.sort(key=lambda r: (
            0 if r["verdict"] == "authentic+bench" else (1 if r["verdict"] == "authentic" else (2 if r["hasLocal"] else 3)),
            -(r["tps"] or 0),
            -(r["up24"] or 0),
            r["inCny"] if r["inCny"] is not None else 1e9,
        ))
        named_bench[slug] = {
            "label": info["label"],
            "offIn": off_in,
            "cur": info["cur"],
            "rows": arr,
        }

    cache_ge90_by_dom: dict[str, dict[str, Any]] = {}
    for item in sorted(cache_runs, key=lambda x: -x["pct"]):
        if item["pct"] >= 90 and item["d"] not in cache_ge90_by_dom:
            cache_ge90_by_dom[item["d"]] = item

    # 8. Supply Health: Clean Multi-Family UpSet + Online-Enabled Topup + Stability & Age
    mfiles = [p.stem.replace("market-", "") for p in snap_dir.glob("market-*.json")]

    def clean_fam_doms(slugs: list[str]) -> set[str]:
        out: set[str] = set()
        for s in slugs:
            d = read_json_opt(snap_dir / f"market-{s}.json")
            if not isinstance(d, dict):
                continue
            for r in d.get("rows") or []:
                if isinstance(r, list) and len(r) >= 6 and r[3] == 0 and r[0] in idx_to_dom:
                    if not any(b in str(r[1] or "").lower() for b in BAN_GROUPS):
                        out.add(idx_to_dom[r[0]])
        return out

    fam_o = clean_fam_doms([s for s in mfiles if s.startswith("gpt-6")])
    fam_a = clean_fam_doms([s for s in mfiles if s.startswith("claude-")])
    fam_g = clean_fam_doms([s for s in mfiles if "gemini" in s])
    fam_d = clean_fam_doms([s for s in mfiles if s.startswith("deepseek-")])
    union_4 = fam_o | fam_a | fam_g | fam_d
    combos = Counter((int(d in fam_o), int(d in fam_a), int(d in fam_g), int(d in fam_d)) for d in union_4)
    upset_top = [
        {"bits": list(k), "n": c, "lbl": "+".join(nm for b, nm in zip(k, ["OpenAI", "Claude", "Gemini", "DS"]) if b)}
        for k, c in combos.most_common(10)
    ]

    pl_path = OPS_DIR / "postlogin-l1-l2-facts.json"
    pl_raw = read_json_opt(pl_path) or {}
    pl_st = pl_raw.get("stations") or {}
    on_mins: list[float] = []
    off_topup_cnt = 0
    pays: Counter[str] = Counter()
    pay_known = 0
    for info in pl_st.values():
        if not isinstance(info, dict):
            continue
        ti = info.get("topup_info") or {}
        if not isinstance(ti, dict):
            continue
        mt = ti.get("min_topup")
        if isinstance(mt, (int, float)) and mt >= 0:
            if ti.get("enable_online_topup") is True:
                on_mins.append(float(mt))
            else:
                off_topup_cnt += 1
        pm = ti.get("pay_methods")
        if isinstance(pm, list) and pm:
            pay_known += 1
            seen: set[str] = set()
            for x in pm:
                s = str(x.get("name") if isinstance(x, dict) else x).lower()
                if "alipay" in s or "支付宝" in s:
                    seen.add("alipay")
                if "wx" in s or "wechat" in s or "微信" in s:
                    seen.add("wechat")
                if "stripe" in s or "card" in s or "visa" in s:
                    seen.add("card")
                if "usdt" in s or "crypto" in s or "trc" in s:
                    seen.add("crypto")
            for k in seen:
                pays[k] += 1

    sb_raw = read_json_opt(OPS_DIR / "signup-bonus-facts.json") or {}
    sb_stats = sb_raw.get("stats") or {}

    ed_path = OPS_DIR / "enterprise-delivery-facts.json"
    ed_raw = read_json_opt(ed_path) or {}
    ed_by_d = ed_raw.get("byDomain") or {}
    peaks = [
        float(info["stability"]["peakRate"])
        for info in ed_by_d.values()
        if isinstance((info.get("stability") or {}).get("peakRate"), (int, float))
    ]
    ages = [
        float(info["traffic"]["ageDays"])
        for info in ed_by_d.values()
        if isinstance((info.get("traffic") or {}).get("ageDays"), (int, float)) and info["traffic"]["ageDays"] > 0
    ]
    # Fallback to committed overall-stability-facts.json & intel.json when local enterprise-delivery-facts.json is absent in CI
    if not peaks:
        osf = read_json_opt(OPS_DIR / "overall-stability-facts.json") or {}
        osf_st = osf.get("stations") if isinstance(osf, dict) else {}
        if isinstance(osf_st, dict):
            peaks = [
                float(v["uptime30d"])
                for v in osf_st.values()
                if isinstance(v, dict) and isinstance(v.get("uptime30d"), (int, float))
            ]
    if not ages:
        intl = read_json_opt(DATA_DIR / "intel.json") or {}
        intl_st = intl.get("stations", intl) if isinstance(intl, dict) else {}
        if isinstance(intl_st, dict):
            ages = [
                float(v["domain_age_days"])
                for v in intl_st.values()
                if isinstance(v, dict) and isinstance(v.get("domain_age_days"), (int, float)) and v["domain_age_days"] > 0
            ]

    ops_payload, ops_fresh = build_ops_section(active_domains)

    return {
        "schema": "analytics_atlas_v1",
        "generatedAt": now_iso,
        "dataVersion": core.get("dataVersion") if isinstance(core, dict) else None,
        "freshness": {
            "builtAt": now_iso,
            "marketAt": core.get("updatedAt") if isinstance(core, dict) else iso_mtime(snap_dir / "stations.json"),
            "timeseriesRange": ts_range,
            "verificationsAt": vl.get("updated_at") or vl.get("generated_at") or iso_mtime(vl_path),
            "trafficAt": mtf_raw.get("generatedAt") or mtf_raw.get("updated_at") or iso_mtime(mtf_path),
            "liveBenchAt": lb_latest_ts or iso_mtime(lb_path),
            "stressAt": es.get("generatedAt") or iso_mtime(es_path),
            "postloginAt": pl_raw.get("updated_at") or pl_raw.get("generated_at") or iso_mtime(pl_path),
            "deliveryAt": ed_raw.get("generatedAt") or iso_mtime(ed_path),
            "livenessAt": ops_fresh["livenessAt"],
            "noticesAt": ops_fresh["noticesAt"],
            "configChangesAt": ops_fresh["configChangesAt"],
        },
        "meta": {
            "activeStations": len(mcounts),
            "totalStations": len(st_rows),
            "modelP50": int(percentile([float(x) for x in mcounts], 0.50) or 0) if mcounts else None,
            "modelP90": int(percentile([float(x) for x in mcounts], 0.90) or 0) if mcounts else None,
            "tsCalDays": ts_cal_days,
            "tsSampledDays": ts_sampled_days,
            "lbRuns": lb_total,
            "vEvents": int(vl.get("total_events") or 0),
            "vStations": int(vl.get("verified_stations") or 0),
            "vSources": len(all_sources),
        },
        "verdicts": {
            k: int(v_counts.get(k) or 0)
            for k in ("authentic", "verified_live", "suspect", "downgraded", "fake")
        },
        "allSources": all_sources,
        "frontier": frontier,
        "timeseries": ts_series,
        "namedBench": named_bench,
        "marketVote": market_vote,
        "stress": {
            "probed": int(es_stats.get("probed") or 0),
            "waves": [
                {"n": 3,  "pass": int(es_stats.get("wave3Passed") or 0),  "tested": int(wave_tested[3])},
                {"n": 8,  "pass": int(es_stats.get("wave8Passed") or 0),  "tested": int(wave_tested[8])},
                {"n": 15, "pass": int(es_stats.get("wave15Passed") or 0), "tested": int(wave_tested[15])},
            ],
            "rl429": int(es_stats.get("rateLimited429Stations") or 0),
            "billOk": int(es_stats.get("billingConsistent") or 0),
            "billMeas": int(es_stats.get("billingMeasured") or 0),
            "billOver": int(es_stats.get("billingOvercharged") or 0),
            "errFalse": int(err_obs["false"]),
            "errTrue": int(err_obs["true"]),
            "errUnk": int(err_obs["unknown"]),
            "top": stress_top,
        },
        "cache": {
            "total": cache_total,
            "ok": len(cache_runs),
            "ge90Runs": sum(1 for x in cache_runs if x["pct"] >= 90),
            "ge90Doms": len({x["d"] for x in cache_runs if x["pct"] >= 90}),
            "zeroRuns": sum(1 for x in cache_runs if x["pct"] == 0),
            "runs": cache_runs,
            "top": list(cache_ge90_by_dom.values())[:10],
        },
        "supply": {
            "union4": len(union_4),
            "all4": int(combos[(1, 1, 1, 1)]),
            "upset": upset_top,
            "onlineN": len(on_mins),
            "offlineTopupN": off_topup_cnt,
            "onLe1": sum(x <= 1 for x in on_mins),
            "onLe10": sum(1 < x <= 10 for x in on_mins),
            "onLe50": sum(10 < x <= 50 for x in on_mins),
            "onGt50": sum(x > 50 for x in on_mins),
            "payN": pay_known,
            "pays": {k: int(pays.get(k, 0)) for k in ("alipay", "wechat", "card", "crypto")},
            "bonusN": int(sb_stats.get("total_stations") or 0),
            "bonusObs": int(sb_stats.get("observed_count") or 0),
            "checkin": int(sb_stats.get("checkin_count") or 0),
            "peakN": len(peaks),
            "peak99": sum(x >= 99 for x in peaks),
            "peak70": sum(70 <= x < 99 for x in peaks),
            "peakLow": sum(x < 70 for x in peaks),
            "ageN": len(ages),
            "age2y": sum(x >= 730 for x in ages),
            "age1y": sum(365 <= x < 730 for x in ages),
            "age6m": sum(180 <= x < 365 for x in ages),
            "ageNew": sum(x < 180 for x in ages),
        },
        "ops": ops_payload,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Compile _internal_snap/analytics-atlas.json for Admin Control Panel.")
    parser.add_argument("--snap-dir", type=Path, default=DEFAULT_SNAP_DIR)
    args = parser.parse_args(argv)
    snap_dir = args.snap_dir.expanduser().resolve()
    payload = build_analytics_snapshot(snap_dir)
    out_path = snap_dir / "analytics-atlas.json"
    size = atomic_write_json(out_path, payload)
    print(
        f"[analytics-atlas] wrote {out_path} ({size:,} B) | "
        f"frontier={len(payload['frontier'])} ts={len(payload['timeseries'])} "
        f"vote={len(payload['marketVote'])} sources={len(payload['allSources'])} "
        f"cache_ok={payload['cache']['ok']} upset_all4={payload['supply']['all4']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
