#!/usr/bin/env python3
"""Compile `_internal_snap/live-bench.json` for the 5-Column Verified Station Benchmark Table.

Combines:
1. Full-corpus representative group multipliers (`优选 GPT / Claude 分组倍率 + 区间 + 待核验低价`),
   system architecture (`Sub2API` / `New API` / `One API`),充值倍率构成, and verified entity/invoice tags
   across all priced stations from `data/raw/*.json.gz` + `evidence-stations.json` + `enterprise-delivery.json`.
2. Real multi-round streaming telemetry (`7日成功率 · 次数`, 18-bar strip, `首字 最近 / 7日均`, `TPS + HH:MM`),
   2-turn identical-prefix prompt cache hit rate (`GPT / Claude`), and 12-round Model Fingerprint · Parrot Test
   (`一致 X/Y` + per-round receipts) from `data/live-bench-runs.jsonl`.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import gzip
import json
import re
import statistics
from collections import defaultdict
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[2]
RAW_DIR = REPO / "data" / "raw"
RUNS_JSONL = REPO / "data" / "live-bench-runs.jsonl"
SNAP_DIR = REPO / "v2" / "apps" / "web" / "public" / "_internal_snap"
OUT_PATH = SNAP_DIR / "live-bench.json"

SH_TZ = dt.timezone(dt.timedelta(hours=8))

_GPT_FLAGSHIP_RE = re.compile(
    r"^(?:openai/)?(?:gpt-(?:5(?:\.[0-9]+)?|6(?:\.[0-9]+)?|4\.1|4o)(?:-(?:pro|max|plus|astra|sol|terra|codex|202\d[\d-]*))?|codex-.*)$",
    re.I,
)
_CLAUDE_FLAGSHIP_RE = re.compile(
    r"^(?:anthropic/)?claude-(?:sonnet-(?:4|5)|opus-(?:4|5)|3-[57]-sonnet|fable-5)(?:[-._0-9a-z]*)$",
    re.I,
)
_DS_FLAGSHIP_RE = re.compile(
    r"^(?:deepseek-ai/)?deepseek-(?:v4(?:\.[0-9]+)?(?:-flash|-pro)?|v3(?:\.[0-9]+)?|chat|r1|reasoner)(?:[-._0-9a-z]*)$",
    re.I,
)
_SKIP_GROUP_RE = re.compile(
    r"(?:测试|调试|禁用|停用|勿用|废弃|下线|内部|管理员|admin|debug|disabled|deprecated|free|免费|公益|白嫖|签到|按次|生图|视频|image|video|mj|midjourney|embedding|tts|audio)",
    re.I,
)
_CAVEAT_GROUP_RE = re.compile(
    r"(?:逆向|福利|反代|kiro|aws[\s_-]*q|awsq|cursor|copilot|windsurf|devin|trae|假流式|封号|抢购|秒杀|限时|活动特惠|特价福利|混池|瑕疵|降智|破甲|破限)",
    re.I,
)
_EXPLICIT_RATIO_RE = re.compile(r"(?<![0-9.])(0\.\d+|[1-4](?:\.\d+)?)\s*倍率")
_EXPLICIT_ZHE_RE = re.compile(r"(?<![0-9.])(0\.\d+|[1-9](?:\.\d+)?)\s*折")
_INVOICE_HINT_RE = re.compile(r"(?:增值税.{0,6}发票|支持开票|支持发票|可开发票|企业开票|对公.{0,6}开票|公对公.{0,6}发票)")
_CORP_HINT_RE = re.compile(r"(?:科技有限公司|网络有限公司|信息有限公司|智能科技有限公司|股份有限公司|企业主体|企业备案|对公账户|公对公)")


def normalize_sys_label(raw_sys: str | None) -> str | None:
    s = (raw_sys or "").strip().lower()
    if not s:
        return None
    if "sub2api" in s:
        return "Sub2API"
    if "new-api" in s or "new api" in s or "newapi" in s:
        return "New API"
    if "one-api" in s or "one api" in s or "oneapi" in s or "one-hub" in s or "onehub" in s:
        return "One API"
    if "voapi" in s:
        return "VoAPI"
    if "rix" in s:
        return "RixAPI"
    if "veloera" in s:
        return "Veloera"
    if "public-schema" in s or "poixe" in s or "routara" in s or "openrouter" in s or "gateway" in s:
        return "自研网关"
    return None


def extract_raw_station_groups(domain: str) -> tuple[str, dict[str, Any]]:
    p = RAW_DIR / f"{domain}.json.gz"
    if not p.exists():
        return domain, {}
    try:
        obj = json.loads(gzip.decompress(p.read_bytes()).decode("utf-8", "replace"))
    except Exception:
        return domain, {}
    if not isinstance(obj, dict):
        return domain, {}

    sys_tag = normalize_sys_label(str(obj.get("system") or ""))
    pr = obj.get("pricing")
    if not isinstance(pr, dict):
        return domain, {"sys": sys_tag} if sys_tag else {}

    gr_raw = pr.get("group_ratio") if isinstance(pr.get("group_ratio"), dict) else {}
    ug_raw = pr.get("usable_group") if isinstance(pr.get("usable_group"), dict) else {}
    group_ratios: dict[str, float] = {}
    for gk, gv in gr_raw.items():
        if isinstance(gv, (int, float)) and not isinstance(gv, bool) and 0 < float(gv) <= 12.0:
            group_ratios[str(gk)] = round(float(gv), 4)
    if not group_ratios:
        group_ratios["default"] = 1.0

    data_list = pr.get("data")
    if not isinstance(data_list, list):
        return domain, {"sys": sys_tag} if sys_tag else {}

    fam_groups: dict[str, dict[str, float]] = {"gpt": {}, "claude": {}, "ds": {}}
    for it in data_list:
        if not isinstance(it, dict):
            continue
        if it.get("quota_type") not in (0, None):
            continue
        mname = str(it.get("model_name") or "").strip()
        if not mname:
            continue
        fam: str | None = None
        if _GPT_FLAGSHIP_RE.match(mname) and "mini" not in mname.lower() and "nano" not in mname.lower():
            fam = "gpt"
        elif _CLAUDE_FLAGSHIP_RE.match(mname) and "haiku" not in mname.lower():
            fam = "claude"
        elif _DS_FLAGSHIP_RE.match(mname) and "free" not in mname.lower() and "distill" not in mname.lower():
            fam = "ds"
        if not fam:
            continue

        eg = it.get("enable_groups")
        groups = [str(g) for g in eg if str(g).strip()] if isinstance(eg, list) and eg else list(group_ratios.keys())
        gp_map = it.get("group_price") if isinstance(it.get("group_price"), dict) else {}
        mr = it.get("model_ratio")
        mr_val = float(mr) if isinstance(mr, (int, float)) and not isinstance(mr, bool) and mr > 0 else None

        for g in groups:
            if (ug_raw or gr_raw) and g not in ug_raw and g not in gr_raw:
                continue
            if _SKIP_GROUP_RE.search(g):
                continue
            r_val = group_ratios.get(g)
            if isinstance(gp_map.get(g), dict):
                gpr = gp_map[g].get("group_ratio")
                if isinstance(gpr, (int, float)) and not isinstance(gpr, bool) and 0 < float(gpr) <= 12.0:
                    r_val = round(float(gpr), 4)
            if r_val is None or r_val == 1.0:
                g_text = f"{g} {ug_raw.get(g) or ''}"
                m_rat = _EXPLICIT_RATIO_RE.search(g_text)
                if m_rat:
                    cand_r = round(float(m_rat.group(1)), 4)
                    if 0.01 <= cand_r <= 5.0:
                        r_val = cand_r
                else:
                    m_zhe = _EXPLICIT_ZHE_RE.search(g_text)
                    if m_zhe:
                        cand_z = round(float(m_zhe.group(1)) / 10.0, 4)
                        if 0.01 <= cand_z <= 1.0:
                            r_val = cand_z
            # Single-group station where group_ratio=1.0 but model_ratio itself reflects discount vs official baseline
            if (r_val is None or r_val == 1.0) and len(group_ratios) == 1 and mr_val is not None:
                # Official New API baseline: GPT ~$2.5/1M => 1.25; Claude ~$3/1M => 1.5; DeepSeek ~$0.28/1M => 0.14
                base_mr = 1.25 if fam == "gpt" else (1.5 if fam == "claude" else 0.14)
                eff = round(mr_val / base_mr, 3)
                if 0.02 <= eff <= 3.0:
                    r_val = eff
            if r_val is None or r_val <= 0 or r_val > 10.0:
                continue
            prev = fam_groups[fam].get(g)
            if prev is None or r_val < prev:
                fam_groups[fam][g] = r_val

    out: dict[str, Any] = {}
    if sys_tag:
        out["sys"] = sys_tag

    low_caveat_candidates: list[float] = []
    for fam, gmap in fam_groups.items():
        if not gmap:
            continue
        min_floor = 0.05 if fam == "gpt" else (0.14 if fam == "claude" else 0.04)
        clean_items: list[tuple[str, float]] = []
        all_ratios: list[float] = []
        for gname, r_val in gmap.items():
            desc = str(ug_raw.get(gname) or "")
            if _SKIP_GROUP_RE.search(desc) and gname.lower() not in ("default", "auto"):
                continue
            all_ratios.append(r_val)
            is_caveat = bool(_CAVEAT_GROUP_RE.search(gname) or _CAVEAT_GROUP_RE.search(desc) or r_val < min_floor)
            if is_caveat:
                low_caveat_candidates.append(r_val)
            else:
                clean_items.append((gname, r_val))

        if not all_ratios:
            continue

        min_r = round(min(all_ratios), 3)
        max_r = round(max(all_ratios), 3)

        if clean_items:
            # Prefer clean groups with competitive ratio; break ties by preferring explicit family/pro group over generic
            def _group_sort_key(item: tuple[str, float]) -> tuple[float, int]:
                gn, rv = item
                gn_l = gn.lower()
                fam_match = 0
                if fam == "gpt" and any(k in gn_l for k in ("gpt", "codex", "openai", "pro", "plus")):
                    fam_match = -1
                elif fam == "claude" and any(k in gn_l for k in ("claude", "cc", "anthropic", "max", "sonnet")):
                    fam_match = -1
                elif fam == "ds" and any(k in gn_l for k in ("ds", "deepseek", "国模")):
                    fam_match = -1
                return (rv, fam_match)

            clean_items.sort(key=_group_sort_key)
            pref_g, pref_r = clean_items[0]
        else:
            # Station only has caveat/low groups; pick highest ratio among them as representative & mark lowR
            fallback_items = sorted(gmap.items(), key=lambda kv: kv[1], reverse=True)
            pref_g, pref_r = fallback_items[0]

        out[fam] = {
            "prefR": round(pref_r, 3),
            "prefG": pref_g[:28],
            "minR": min_r,
            "maxR": max_r,
        }

    # Check if there is an unverified ultra-low group strictly lower than mainstream prefR
    best_clean_min = min(
        [out[f]["prefR"] for f in ("gpt", "claude") if f in out],
        default=None,
    )
    if low_caveat_candidates and best_clean_min is not None:
        lowest_cav = round(min(low_caveat_candidates), 3)
        if lowest_cav < best_clean_min - 0.004:
            out["lowR"] = lowest_cav

    return domain, out


def format_fx_text(fx: float | None, rate_note: str | None) -> str | None:
    if fx is None or fx <= 0:
        return None
    if abs(fx - 1.0) < 0.015:
        return "1.00x · ¥1 = 1刀"
    ratio_x = round(fx / 7.3, 2)
    if "实汇" in (rate_note or "") or (6.5 <= fx <= 7.35):
        return f"实汇 · ¥{fx:.2f} = 1刀"
    return f"{ratio_x:.2f}x · ¥{fx:g} = 1刀"


def aggregate_live_probes() -> dict[str, dict[str, Any]]:
    if not RUNS_JSONL.exists():
        return {}
    cutoff = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=7)
    by_dom_streams: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_dom_caches: dict[str, dict[str, list[float]]] = defaultdict(lambda: {"gpt": [], "claude": [], "deepseek": []})

    for line in RUNS_JSONL.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except Exception:
            continue
        dom = str(ev.get("domain") or "").lower().strip()
        if not dom:
            continue
        ts_str = str(ev.get("ts") or "")
        try:
            ts_dt = dt.datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
        except Exception:
            ts_dt = dt.datetime.now(dt.timezone.utc)
        if ts_dt < cutoff:
            continue

        kind = ev.get("kind")
        if kind == "parrot_stream":
            ev["_dt"] = ts_dt
            by_dom_streams[dom].append(ev)
        elif kind == "cache_2turn" and ev.get("ok"):
            fam = str(ev.get("family") or "")
            pct = ev.get("cache_hit_pct")
            if fam in ("gpt", "claude", "deepseek") and isinstance(pct, (int, float)) and pct >= 15.0:
                by_dom_caches[dom][fam].append(float(pct))

    probe_map: dict[str, dict[str, Any]] = {}
    for dom, streams in by_dom_streams.items():
        streams.sort(key=lambda x: x["_dt"])
        n7d = len(streams)
        ok_streams = [s for s in streams if s.get("ok")]
        if not ok_streams:
            continue
        sr7d = round((len(ok_streams) / n7d) * 100.0, 1)

        # Chronological 18-bar strip from latest 18 stream checks
        tail18 = streams[-18:]
        bars_chars: list[str] = []
        for s in tail18:
            if not s.get("ok"):
                bars_chars.append("f")
            elif (s.get("ttft_ms") or 0) > 8000:
                bars_chars.append("s")
            else:
                bars_chars.append("o")
        bars = "".join(bars_chars)

        ttfts = [int(s["ttft_ms"]) for s in ok_streams if isinstance(s.get("ttft_ms"), (int, float)) and s["ttft_ms"] > 0]
        tpss = [float(s["tps"]) for s in ok_streams if isinstance(s.get("tps"), (int, float)) and s["tps"] > 0]
        last_ok = ok_streams[-1]
        last_dt_sh = last_ok["_dt"].astimezone(SH_TZ)

        entry: dict[str, Any] = {
            "n7d": n7d,
            "sr7d": sr7d,
            "bars": bars,
            "ttftLast": ttfts[-1] if ttfts else None,
            "ttftAvg": round(statistics.mean(ttfts)) if ttfts else None,
            "tps": round(statistics.median(tpss[-6:])) if tpss else None,
            "hhmm": last_dt_sh.strftime("%H:%M"),
            "lastAt": last_ok["_dt"].isoformat(),
            "cacheGpt": round(max(by_dom_caches[dom]["gpt"]), 1) if by_dom_caches[dom]["gpt"] else None,
            "cacheClaude": round(max(by_dom_caches[dom]["claude"]), 1) if by_dom_caches[dom]["claude"] else None,
            "cacheDs": round(max(by_dom_caches[dom]["deepseek"]), 1) if by_dom_caches[dom]["deepseek"] else None,
        }

        # Per-family 12-round Model Fingerprint · Parrot consistency summary
        for fam, key_name in (("gpt", "pGpt"), ("claude", "pClaude"), ("deepseek", "pDs")):
            f_runs = [s for s in streams if s.get("family") == fam]
            if not f_runs:
                continue
            tail12 = f_runs[-12:]
            pass_cnt = sum(1 for r in tail12 if r.get("consistent"))
            slots = "".join("p" if r.get("consistent") else "f" for r in tail12)
            rounds_compact = [
                [
                    r["_dt"].astimezone(SH_TZ).strftime("%H:%M:%S"),
                    str(r.get("req_model") or "")[:34],
                    str(r.get("echo_model") or "")[:34],
                    1 if r.get("consistent") else 0,
                    str(r.get("reason") or ""),
                    r.get("ttft_ms"),
                    r.get("tps"),
                ]
                for r in tail12
            ]
            entry[key_name] = {
                "pass": pass_cnt,
                "tot": len(tail12),
                "slots": slots,
                "model": str(tail12[-1].get("req_model") or ""),
                "rounds": rounds_compact,
            }

        probe_map[dom] = entry

    return probe_map


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--fast-update-probes",
        action="store_true",
        help="Reuse existing live-bench.json static group metadata and refresh only real probe telemetry in ~1s",
    )
    args = ap.parse_args()

    if args.fast_update_probes and OUT_PATH.exists():
        existing = json.loads(OUT_PATH.read_text(encoding="utf-8"))
        by_domain_existing: dict[str, dict[str, Any]] = existing.get("byDomain") or {}
        probe_map = aggregate_live_probes()
        for dom, info in list(by_domain_existing.items()):
            if dom in probe_map:
                info["probe"] = probe_map[dom]
            else:
                info.pop("probe", None)
        for dom, pinfo in probe_map.items():
            if dom not in by_domain_existing:
                by_domain_existing[dom] = {"probe": pinfo}
        payload = {
            "schema": 1,
            "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
            "probedCount": len(probe_map),
            "stationCount": len(by_domain_existing),
            "byDomain": by_domain_existing,
        }
        OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        sz_mb = OUT_PATH.stat().st_size / (1024 * 1024)
        print(f"Fast-updated {OUT_PATH} ({sz_mb:.2f} MiB, stations={len(by_domain_existing)}, liveProbed={len(probe_map)})", flush=True)
        return 0

    stations_snap = json.loads((SNAP_DIR / "stations.json").read_text(encoding="utf-8"))
    ev_snap = json.loads((SNAP_DIR / "evidence-stations.json").read_text(encoding="utf-8")).get("s") or {}
    dossier_extra = json.loads((SNAP_DIR / "station-dossier-extra.json").read_text(encoding="utf-8")).get("byDomain") or {}
    ent_snap_path = SNAP_DIR / "enterprise-delivery.json"
    ent_by_dom = (
        json.loads(ent_snap_path.read_text(encoding="utf-8")).get("byDomain") or {}
        if ent_snap_path.exists()
        else {}
    )

    active_rows = [
        r for r in stations_snap["rows"]
        if r[5] in ("active", "gateway")
    ]
    domains = [str(r[0]).lower().strip() for r in active_rows]
    print(f"Scanning raw group multipliers for {len(domains)} active/gateway stations...", flush=True)

    raw_extracted: dict[str, dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for dom, info in ex.map(extract_raw_station_groups, domains, chunksize=80):
            if info:
                raw_extracted[dom] = info

    probe_map = aggregate_live_probes()
    print(f"Aggregated real live probes for {len(probe_map)} stations.", flush=True)

    by_domain: dict[str, dict[str, Any]] = {}
    for r in active_rows:
        dom = str(r[0]).lower().strip()
        fx = float(r[17]) if isinstance(r[17], (int, float)) else None
        rate_note = str(r[41] or "") if len(r) > 41 else ""
        info = dict(raw_extracted.get(dom) or {})

        # Fallback system label from evidence-stations.json index [17]
        ev = ev_snap.get(dom)
        if "sys" not in info and isinstance(ev, list) and len(ev) > 17 and ev[17]:
            st_lbl = normalize_sys_label(str(ev[17]))
            if st_lbl:
                info["sys"] = st_lbl

        # Fallback groupSummary from evidence-stations.json index [21] for closed Sub2API gateways
        if "gpt" not in info and "claude" not in info and isinstance(ev, list) and len(ev) > 21 and isinstance(ev[21], list):
            gpt_gs: list[tuple[str, float]] = []
            claude_gs: list[tuple[str, float]] = []
            for g_tuple in ev[21]:
                if not isinstance(g_tuple, list) or len(g_tuple) < 2:
                    continue
                gname = str(g_tuple[0] or "").strip()
                gratio = g_tuple[1]
                gdesc = str(g_tuple[3] or "") if len(g_tuple) > 3 else ""
                if not gname or not isinstance(gratio, (int, float)) or gratio <= 0 or _SKIP_GROUP_RE.search(gname):
                    continue
                comb = f"{gname} {gdesc}".lower()
                if any(k in comb for k in ("gpt", "codex", "openai")):
                    gpt_gs.append((gname, float(gratio)))
                if any(k in comb for k in ("claude", "cc", "sonnet", "opus", "anthropic")):
                    claude_gs.append((gname, float(gratio)))
            if gpt_gs:
                gpt_gs.sort(key=lambda x: x[1])
                info["gpt"] = {"prefR": round(gpt_gs[0][1], 3), "prefG": gpt_gs[0][0][:28], "minR": round(gpt_gs[0][1], 3), "maxR": round(gpt_gs[-1][1], 3)}
            if claude_gs:
                claude_gs.sort(key=lambda x: x[1])
                info["claude"] = {"prefR": round(claude_gs[0][1], 3), "prefG": claude_gs[0][0][:28], "minR": round(claude_gs[0][1], 3), "maxR": round(claude_gs[-1][1], 3)}

        fx_txt = format_fx_text(fx, rate_note)
        if fx_txt:
            info["fxTxt"] = fx_txt

        # Verified entity & invoice flags (strictly evidence-backed, never guessed)
        d_extra = dossier_extra.get(dom) or {}
        notice_txt = f"{d_extra.get('fullNotice') or ''} {ev[18] if isinstance(ev, list) and len(ev) > 18 and ev[18] else ''}"
        ent_rec = ent_by_dom.get(dom) or {}
        deliv = ent_rec.get("delivery") if isinstance(ent_rec.get("delivery"), dict) else {}
        is_self = dom in ("agentied.top", "agentied.work")

        if is_self or deliv.get("verdict") == "enterprise_ready" or _CORP_HINT_RE.search(notice_txt):
            info["ent"] = "企业"
        if is_self or _INVOICE_HINT_RE.search(notice_txt):
            info["inv"] = True

        if dom in probe_map:
            info["probe"] = probe_map[dom]

        if info:
            by_domain[dom] = info

    payload = {
        "schema": 1,
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "probedCount": len(probe_map),
        "stationCount": len(by_domain),
        "byDomain": by_domain,
    }
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    sz_mb = OUT_PATH.stat().st_size / (1024 * 1024)
    print(f"Wrote {OUT_PATH} ({sz_mb:.2f} MiB, stations={len(by_domain)}, liveProbed={len(probe_map)})", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
