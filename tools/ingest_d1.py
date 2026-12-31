#!/usr/bin/env python3
"""Enterprise v2 Delta Data Ingestor for Cloudflare D1 (SQLite / Remote Worker API).

Strictly READ-ONLY on `data/`: reuses existing battle-tested pricing, scoring,
consumer metrics, and timeseries modules to produce normalized relational rows,
computes per-station SHA-256 `price_hash` for diff-only quote updates, and
writes either:
  1. Directly into a local SQLite / Wrangler D1 database (`--sqlite <path>`), or
  2. In authenticated delta batches to `POST /api/internal/ingest` (`--remote-url <url>`).
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import os
import re
import sqlite3
import statistics
import sys
import time
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
DATA = ROOT / "data"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import build as B  # noqa: E402
from collect_postlogin_telemetry import SECRET_RE, shard_id  # noqa: E402
import consumer as CM  # noqa: E402
import contacts as CT  # noqa: E402
import model_benchmarks as MB  # noqa: E402
import model_specs as MS  # noqa: E402
import pricing as P  # noqa: E402
import pricing_math as PM  # noqa: E402
import probes  # noqa: E402
import psl  # noqa: E402
import scoring as S  # noqa: E402
import station_insights as SI  # noqa: E402
import timeseries as TS  # noqa: E402
import verifications as V  # noqa: E402

SCHEMA_SQL_PATH = ROOT / "v2" / "apps" / "worker" / "migrations" / "0001_init.sql"
FLAGSHIP_ORDER = {m: i for i, m in enumerate(B.FLAGSHIP_MODELS)}
FREE_TAGS = {"有免费模型", "支持每日签到", "有免费/体验分组", "注册送额度"}


def _extract_chg_price(v: Any) -> float | None:
    if _fin(v):
        return round(float(v), 6)
    if isinstance(v, (list, tuple)) and len(v) > 1 and _fin(v[1]):
        return round(float(v[1]), 6)
    return None


def _fin(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))


def _iso_utc(dt: Any) -> str:
    if isinstance(dt, datetime):
        return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return str(dt or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))


def _quote_hash(rows: list[tuple[Any, ...]]) -> str:
    h = hashlib.sha256()
    for r in sorted(rows, key=lambda x: (x[1], x[2], x[3])):
        h.update(f"{r[1]}|{r[2]}|{r[3]}|{r[6]}|{r[7]}|{r[8]}|{r[9]}|{r[10]}|{r[13]}\n".encode())
    return h.hexdigest()[:16]


def _load_ledger_readonly() -> dict[str, Any]:
    p = DATA / "timeseries.json.gz"
    if not p.exists():
        return TS.empty_ledger()
    try:
        with gzip.open(p, "rt", encoding="utf-8") as f:
            doc = json.load(f)
        if isinstance(doc, dict) and isinstance(doc.get("s"), dict):
            return doc
    except Exception:
        pass
    return TS.empty_ledger()


def build_relational_dataset(cfg: dict[str, Any], *, limit_stations: int = 0) -> dict[str, Any]:
    t0 = time.perf_counter()
    def _log(msg: str) -> None:
        print(f"[ingest +{time.perf_counter() - t0:.1f}s] {msg}", file=sys.stderr, flush=True)

    now = datetime.now(timezone.utc)
    now_iso = _iso_utc(now)
    rate = float(cfg.get("usd_cny_rate", 6.67))

    quotes, stations = B.load_snapshots(cfg, now, keep_mirrors=True)
    _log(f"loaded {len(stations)} stations, {len(quotes)} raw quotes")
    if not quotes:
        raise RuntimeError("no snapshots in data/raw")

    intel = psl.sanitize_intel(B.load_json(DATA / "intel.json", {}))
    contacts_map = CT.load_contacts(DATA)
    deep_enrich_doc = B.load_json(DATA / "deep-enrichment.json", {})
    deep_enrich_map = deep_enrich_doc.get("stations") if isinstance(deep_enrich_doc, dict) and isinstance(deep_enrich_doc.get("stations"), dict) else {}
    pl_doc = B.load_json(DATA / "ops" / "postlogin-l1-l2-facts.json", {})
    pl_map = pl_doc.get("stations") if isinstance(pl_doc, dict) and isinstance(pl_doc.get("stations"), dict) else {}
    infra_doc = B.load_json(DATA / "infra-profile.json", {})
    infra_map = infra_doc.get("stations") if isinstance(infra_doc, dict) and isinstance(infra_doc.get("stations"), dict) else {}
    status_pages_doc = B.load_json(DATA / "status-pages.json", {})
    status_pages_map = status_pages_doc.get("stations") if isinstance(status_pages_doc, dict) and isinstance(status_pages_doc.get("stations"), dict) else {}
    owner_cluster_map: dict[str, dict[str, Any]] = {}
    _oc_path = DATA / "ops" / "owner-clusters.csv"
    if _oc_path.exists():
        import csv as _csv
        try:
            with _oc_path.open("r", encoding="utf-8-sig", errors="replace") as _fh:
                for _row in _csv.DictReader(_fh):
                    cid = str(_row.get("cluster_id") or "").strip()
                    doms_c = [x.strip().lower() for x in str(_row.get("domains") or "").split(";") if x.strip()]
                    sigs_c = [x.strip() for x in str(_row.get("shared_signals") or "").split(";") if x.strip()]
                    if cid and len(doms_c) >= 2:
                        for _d in doms_c:
                            owner_cluster_map[_d] = {
                                "id": cid,
                                "count": len(doms_c),
                                "siblings": [x for x in doms_c if x != _d][:8],
                                "signals": sigs_c[:5],
                            }
        except Exception:  # noqa: BLE001
            pass
    # Merge multi-dimensional Owner Clusters v2 (shared non-CDN origin IP + TLS SAN + TG/QQ + historical)
    _oc2_doc = B.load_json(DATA / "owner-clusters-v2.json", {})
    _oc2_by = _oc2_doc.get("by_domain") if isinstance(_oc2_doc, dict) and isinstance(_oc2_doc.get("by_domain"), dict) else {}
    for _d, _c2 in _oc2_by.items():
        if not isinstance(_c2, dict) or int(_c2.get("clusterSize") or 0) < 2:
            continue
        prev = owner_cluster_map.get(_d)
        if not prev or int(_c2.get("clusterSize") or 0) >= int(prev.get("count") or 0):
            owner_cluster_map[_d] = {
                "id": str(_c2.get("clusterId") or "CL2"),
                "count": int(_c2.get("clusterSize") or 2),
                "siblings": [str(x) for x in (_c2.get("clusterPeers") or [])[:8]],
                "signals": [str(x) for x in (_c2.get("clusterSignals") or [])[:5]],
            }
    probe_map = probes.load_probe_summary(DATA)
    raw_verif_map = V.load_latest(DATA)
    # Build root-aligned verification lookup (strictly skipping shared hosting suffixes like pages.dev/workers.dev)
    verif_by_root: dict[str, dict[str, Any]] = {}
    for _vd, _vr in raw_verif_map.items():
        if not isinstance(_vr, dict) or psl.shared_host_of(_vd):
            continue
        _r = psl.registrable_root(_vd)
        if _r and _r not in verif_by_root:
            verif_by_root[_r] = _vr

    def _resolve_verif(dom: str, aliases: list[str] | None = None) -> dict[str, Any] | None:
        vr = raw_verif_map.get(dom)
        if vr:
            return vr
        for al in (aliases or []):
            vr = raw_verif_map.get(al)
            if vr:
                return vr
        if not psl.shared_host_of(dom):
            r = psl.registrable_root(dom)
            if r in raw_verif_map:
                return raw_verif_map[r]
            if r in verif_by_root:
                return verif_by_root[r]
        return None

    verif_map: dict[str, dict[str, Any]] = dict(raw_verif_map)
    for dom, st in stations.items():
        vr = _resolve_verif(dom, list(st.get("aliases") or []))
        if vr:
            verif_map[dom] = vr
            if vr.get("verdict"):
                st["verdict"] = str(vr["verdict"])
    specs = MS.load_model_specs(DATA)
    benchmarks = MB.load_model_benchmarks(DATA)
    # Keep overlapping/mirror domains individually indexed in V2 (ownerCluster still records sibling relationships).
    closed_stations = B.load_closed_stations(cfg, stations)

    by_model: dict[str, list[P.Quote]] = defaultdict(list)
    by_station: dict[str, list[P.Quote]] = defaultdict(list)
    for q in quotes:
        by_model[q.canonical].append(q)
        by_station[q.domain].append(q)

    run_stats = B.load_run_stats(now)
    B.mark_anomalies(by_model, cfg)
    changes_raw = B.load_json(DATA / "changes.json", [])
    changes = changes_raw if isinstance(changes_raw, list) else (changes_raw.get("changes") or [])
    stability_map = SI.compute_price_stability(changes)
    monitored = len(list((DATA / "history").glob("*.json.gz"))) >= 2 if (DATA / "history").exists() else False

    B.compute_station_scores(
        stations, by_station, intel, run_stats, cfg, probe_map,
        stability_map=stability_map, now=now, monitored=monitored, verif_map=verif_map,
    )
    B.compute_quote_scores(by_model, stations, cfg)
    B.ensure_ctags(stations, by_station, intel)
    ledger = _load_ledger_readonly()
    # Direct O(N) consumer price metrics (skip legacy O(N^2) static peer matrix — D1 computes peers on demand in 2ms!)
    cm_map = CM.compute_metrics(stations, by_station, specs or {}, rate)
    for dom, st in stations.items():
        st["cm"] = cm_map[dom]
    _log(f"scored {len(stations)} stations & {len(by_model)} models")

    # Canonical model slugs + official prices
    model_slug_by_canon: dict[str, str] = {}
    slug_used: dict[str, str] = {}
    models_rows: list[tuple[Any, ...]] = []

    def _dedupe_per_lane(qs: list[P.Quote]) -> list[P.Quote]:
        best: dict[tuple[str, str, str], P.Quote] = {}
        for q in qs:
            k = (q.domain, q.kind, q.lane)
            if k not in best or B.price_key(q, cfg) < B.price_key(best[k], cfg):
                best[k] = q
        return list(best.values())

    official_mon_by_slug: dict[str, float | None] = {}
    for canon, qs in by_model.items():
        rows = _dedupe_per_lane(qs)
        n_st = len({q.domain for q in rows})
        is_known = (canon in specs) or (canon in FLAGSHIP_ORDER) or (MB.lookup_benchmark(canon, benchmarks) is not None)
        if n_st < 2 and not is_known:
            continue
        slug = P.slugify(canon)
        if slug in slug_used and slug_used[slug] != canon:
            slug = f"{slug}-{hashlib.sha1(canon.encode()).hexdigest()[:6]}"
        slug_used[slug] = canon
        model_slug_by_canon[canon] = slug

        off_t = MS.official_cny(specs.get(canon), rate)
        off_in = float(off_t[0]) if off_t and _fin(off_t[0]) else None
        off_out = float(off_t[1]) if off_t and len(off_t) > 1 and _fin(off_t[1]) else None
        off_cache = float(off_t[2]) if off_t and len(off_t) > 2 and _fin(off_t[2]) else None

        # Savings baseline = this model's *official API* monthly estimate (same formula as station quotes);
        # None when the official reference price is unknown -> no savings figure (never a flat subscription).
        official_mon_by_slug[slug] = PM.calc_official_monthly_cny(off_in, off_out, off_cache)

        std_mons: list[float] = []
        for q in rows:
            if q.kind == "token" and q.lane == "standard" and not q.anomaly and not q.free and _fin(q.input_cny):
                m_v = PM.monthly_estimate_cny(float(q.input_cny), float(q.output_cny) if _fin(q.output_cny) else None, float(q.cache_cny) if _fin(q.cache_cny) else None)
                if m_v is not None and m_v >= 0.5:
                    std_mons.append(m_v)
        std_mons.sort()
        med_mon = round(std_mons[len(std_mons) // 2], 2) if std_mons else None
        cheap_mon = round(std_mons[0], 2) if std_mons else None
        rec_q = B.pick(rows, stations, cfg, now, "score")
        cheap_q = B.pick(rows, stations, cfg, now, "price")
        models_rows.append((
            slug,
            canon,
            B.BAR_LABELS.get(canon, canon),
            P.classify_family(canon),
            1 if canon in FLAGSHIP_ORDER else 0,
            FLAGSHIP_ORDER.get(canon, 999),
            round(off_in, 4) if off_in is not None else None,
            round(off_out, 4) if off_out is not None else None,
            round(off_cache, 4) if off_cache is not None else None,
            n_st,
            med_mon,
            cheap_mon,
            cheap_q.domain if cheap_q else None,
            rec_q.domain if rec_q else None,
            now_iso,
        ))

    # Build quotes grouped by station so we can compute deterministic price_hash
    station_doms = list(stations.keys())
    if limit_stations > 0:
        station_doms.sort(key=lambda d: S.station_rank_key(stations[d]["score"], d, flagged=S.is_station_flagged(stations[d]["score"], verif_map.get(d))))
        station_doms = station_doms[:limit_stations]
    allowed_doms = set(station_doms)

    quotes_by_dom: dict[str, list[tuple[Any, ...]]] = defaultdict(list)
    for dom in station_doms:
        seen_pk: set[tuple[str, str, str, str]] = set()
        # Keep cheapest representative per (model_slug, lane, group_name)
        best_q: dict[tuple[str, str, str], P.Quote] = {}
        for q in by_station.get(dom, []):
            slug = model_slug_by_canon.get(q.canonical)
            if not slug:
                continue
            lane = q.lane if q.lane in ("standard", "caveat", "welfare") else ("caveat" if q.lane == "promo" else "standard")
            grp = str(q.group or "default")[:48]
            k = (slug, lane, grp)
            if k not in best_q or B.price_key(q, cfg) < B.price_key(best_q[k], cfg):
                best_q[k] = q
        for (slug, lane, grp), q in best_q.items():
            pk = (dom, slug, lane, grp)
            if pk in seen_pk:
                continue
            seen_pk.add(pk)
            pi = round(float(q.input_cny), 6) if _fin(q.input_cny) else None
            po = round(float(q.output_cny), 6) if _fin(q.output_cny) else None
            pc = round(float(q.cache_cny), 6) if _fin(q.cache_cny) else None
            call_cny = round(float(q.call_cny), 6) if _fin(q.call_cny) else None
            est_mon = None
            sav = None
            if q.kind == "token" and pi is not None:
                m_v = PM.monthly_estimate_cny(pi, po, pc)
                if m_v is not None:
                    est_mon = round(m_v, 2)
                    sav = PM.calc_savings_vs_official_pct(m_v, official_mon_by_slug.get(slug))
            quotes_by_dom[dom].append((
                dom, slug, lane, grp,
                round(float(q.group_ratio if q.group_ratio is not None else 1.0), 4),
                q.kind,
                pi, po, pc, call_cny, est_mon, sav,
                1 if q.free else 0,
                1 if q.anomaly else 0,
            ))

    stations_rows: list[tuple[Any, ...]] = []
    station_details_rows: list[tuple[Any, ...]] = []
    health_rows: list[tuple[Any, ...]] = []
    price_hist_rows: list[tuple[Any, ...]] = []
    verif_rows: list[tuple[Any, ...]] = []

    for dom in station_doms:
        st = stations[dom]
        sc: S.StationScore = st["score"]
        it = intel.get(dom) or {}
        vr = verif_map.get(dom)
        vt = B._extract_verif_telemetry(vr)
        l0_ticks, l0_ms = B._extract_l0_ticks(st, dom, ledger)
        up = B._uptime_pct(st, dom, run_stats)
        hb = B._compact_hb(vt["l2_ticks"], l0_ticks, up)
        flagged = 1 if S.is_station_flagged(sc, vr) else 0
        flag_reason = None
        if flagged:
            flag_reason = str((vr or {}).get("verdict") or sc.cap_reason or "预警隔离")
        cm = st.get("cm") or {}
        stab = stability_map.get(dom) or SI.default_stability()
        tgs = [t["label"] for t in (st.get("ctags") or []) if t.get("label")]
        tgs_set = set(tgs)
        groups = [
            {
                "name": str(g.get("name") or "")[:48],
                "ratio": round(float(g.get("ratio") or 1.0), 4),
                "selectable": bool(g.get("selectable", True)),
                "caveats": list(g.get("caveats") or []),
                "desc": str(g.get("desc") or "")[:160],
            }
            for g in (st.get("groups") or [])[:40]
        ]
        dims = [
            {
                "key": k,
                "label": B.PLAIN_DIM_LONG.get(k, S.DIM_LABELS.get(k, k)),
                "score": round(float(sc.dims[k].score), 1) if k in sc.dims else 50.0,
                "known": bool(sc.dims[k].known) if k in sc.dims else False,
                "note": str(getattr(sc.dims[k], "evidence", "") or "")[:160] if k in sc.dims else "",
            }
            for k in S.DIM_ORDER
        ]
        series = B.ledger_series(ledger, dom, list(st.get("aliases") or []))
        checks = [(pt[0], pt[1], pt[2]) for pt in series if len(pt) > 2 and pt[1] in (0, 1)]
        ok_ms = [float(c[2]) for c in checks if c[1] == 1 and _fin(c[2])]
        med_ms = int(round(statistics.median(ok_ms))) if ok_ms else (int(l0_ms) if _fin(l0_ms) else None)
        p90_ms = int(round(sorted(ok_ms)[int(0.9 * (len(ok_ms) - 1))])) if ok_ms else None
        if up is None and checks:
            up = round(100.0 * sum(1 for c in checks if c[1] == 1) / len(checks), 1)

        # Group checks by UTC day
        by_day: dict[str, list[tuple[str, int, int | None]]] = defaultdict(list)
        for ts_s, ok_v, m_v in checks:
            day = str(ts_s)[:10]
            if len(day) == 10:
                by_day[day].append((str(ts_s), int(ok_v), int(round(float(m_v))) if _fin(m_v) else None))
        for day, day_ticks in sorted(by_day.items())[-30:]:
            d_ok = sum(1 for x in day_ticks if x[1] == 1)
            d_ms = sorted(x[2] for x in day_ticks if x[1] == 1 and x[2] is not None)
            health_rows.append((
                dom, day, d_ok, len(day_ticks),
                d_ms[len(d_ms) // 2] if d_ms else None,
                d_ms[int(0.9 * (len(d_ms) - 1))] if d_ms else None,
                json.dumps(day_ticks[-8:], separators=(",", ":")),
            ))

        # 30-day flagship price history
        for idx_m, canon in enumerate(TS.TRACKED):
            m_slug = model_slug_by_canon.get(canon)
            if not m_slug:
                continue
            by_pday: dict[str, float] = {}
            for pt in series:
                if len(pt) > 4 and pt[4] and idx_m < len(pt[4]) and _fin(pt[4][idx_m]):
                    day = str(pt[0])[:10]
                    if len(day) == 10:
                        by_pday[day] = round(float(pt[4][idx_m]), 4)
            for day, px in sorted(by_pday.items())[-30:]:
                price_hist_rows.append((dom, m_slug, day, px, None))

        # Verifications (include BOTH self-probe L4 evidence AND all independent external monitors!)
        if isinstance(vr, dict):
            ev_list: list[dict[str, Any]] = []
            if isinstance(vr.get("latest_self"), dict):
                ev_list.append(vr["latest_self"])
            for ex_ev in (vr.get("latest_external") or [])[:6]:
                if isinstance(ex_ev, dict):
                    ev_list.append(ex_ev)
            seen_vsrc: set[tuple[str, str]] = set()
            for ev in ev_list:
                vsrc = str(ev.get("source_name") or "external")
                vmod = P.slugify(str(ev.get("model") or "unknown"))
                if (vsrc, vmod) in seen_vsrc:
                    continue
                seen_vsrc.add((vsrc, vmod))
                met = ev.get("metrics") or {}
                lat_val = met.get("ttft_ms") if _fin(met.get("ttft_ms")) else None  # generic latency_ms is not a TTFT
                up_val = met.get("uptime_24h") if _fin(met.get("uptime_24h")) else (
                    met.get("uptime_7d") if _fin(met.get("uptime_7d")) else (
                        float(met["pass_rate"]) * 100.0 if _fin(met.get("pass_rate")) else None
                    )
                )
                verif_rows.append((
                    dom,
                    vmod,
                    str(ev.get("tier") or ("L4" if ev.get("source_type") == "self_probe" else "L2")),
                    str(ev.get("verdict") or vr.get("verdict") or "authentic"),
                    round(float(up_val), 2) if _fin(up_val) else None,
                    int(round(float(lat_val))) if _fin(lat_val) else None,
                    round(float(met["tps"]), 1) if _fin(met.get("tps")) else None,
                    round(float(met["cache_hit_rate"]), 3) if _fin(met.get("cache_hit_rate")) else None,
                    round(float(met["tool_call_pass_rate"]), 3) if _fin(met.get("tool_call_pass_rate")) else None,
                    int(met["iq_passed"]) if isinstance(met.get("iq_passed"), int) else None,
                    int(met["iq_total"]) if isinstance(met.get("iq_total"), int) else None,
                    vsrc,
                    str(ev.get("summary") or "")[:240] or None,
                    str(ev.get("proof_url") or "")[:240] or None,
                    str(ev.get("verified_at") or now_iso),
                ))

        q_rows = quotes_by_dom.get(dom, [])
        p_hash = _quote_hash(q_rows)
        st_contact = contacts_map.get(dom) if isinstance(contacts_map, dict) else {}
        if not isinstance(st_contact, dict):
            st_contact = {}
        st_deep = deep_enrich_map.get(dom) if isinstance(deep_enrich_map, dict) else {}
        if not isinstance(st_deep, dict):
            st_deep = {}
        raw_st = st.get("raw_status") if isinstance(st.get("raw_status"), dict) else {}
        biz = st_contact.get("business") if isinstance(st_contact.get("business"), dict) else {}
        docs_url = st.get("docs_link") or ((st_contact.get("docs_urls") or [None])[0] if isinstance(st_contact.get("docs_urls"), list) else None) or st_deep.get("doc_url")

        # Build compact, rich deep_profile stored in station_details.contacts_json (zero schema break!)
        oauth_list: list[str] = []
        if st.get("linuxdo_oauth") or raw_st.get("linuxdo_oauth") or st_deep.get("linuxdo_oauth_enabled"):
            tl = st.get("linuxdo_min_tl") or raw_st.get("linuxdo_min_tl")
            oauth_list.append(f"Linux.do (TL{tl}+)" if isinstance(tl, int) and tl > 0 else "Linux.do")
        if st.get("github_oauth") or raw_st.get("github_oauth"):
            oauth_list.append("GitHub")
        if st.get("telegram_oauth") or raw_st.get("telegram_oauth"):
            oauth_list.append("Telegram")
        if st.get("wechat_login") or raw_st.get("wechat_login"):
            oauth_list.append("微信")
        if st.get("discord_oauth") or raw_st.get("discord_oauth"):
            oauth_list.append("Discord")
        if st.get("oidc_enabled") or raw_st.get("oidc_enabled"):
            oauth_list.append("OIDC")

        pl_facts = pl_map.get(dom)
        ti = pl_facts.get("topup_info") if isinstance(pl_facts, dict) else None
        ti = ti if isinstance(ti, dict) else {}
        pl_methods = ti.get("pay_methods")
        pl_pay = [
            pm.strip() for pm in pl_methods if isinstance(pm, str) and not SECRET_RE.search(pm)
        ] if isinstance(pl_methods, list) else []
        stripe_veto = (
            ti.get("enable_stripe_topup") is False
            or st_deep.get("enable_stripe_topup") is False
            or st.get("enable_stripe_topup") is False
            or st.get("stripe_enabled") is False
            or raw_st.get("enable_stripe_topup") is False
            or raw_st.get("stripe_enabled") is False
        )
        stripe_ok = (not stripe_veto) and (
            ti.get("enable_stripe_topup") is True
            or any(pm.lower() == "stripe" for pm in pl_pay)
            or st_deep.get("enable_stripe_topup") is True
            or st.get("enable_stripe_topup") is True
            or st.get("stripe_enabled") is True
            or raw_st.get("enable_stripe_topup") is True
            or raw_st.get("stripe_enabled") is True
        )
        pay_set: list[str] = []
        if ti.get("enable_stripe_topup") is True and stripe_ok:
            pay_set.append("stripe")
        for pm in pl_pay + list(st.get("payment_methods") or raw_st.get("payment_methods") or []) + list(biz.get("pay_methods") or []):
            pm_s = str(pm or "").strip()
            if not pm_s or pm_s.startswith(("{", "[")):
                continue
            if pm_s.lower() == "stripe":
                if not stripe_ok:
                    continue
                pm_s = "stripe"
            if pm_s not in pay_set:
                pay_set.append(pm_s)

        min_topup = st.get("min_topup")
        pl_min_topup = ti.get("min_topup")
        if min_topup is None and _fin(pl_min_topup) and 0 < pl_min_topup <= 10000:
            min_topup = round(pl_min_topup, 2)

        # Modality breakdown across this station's unique models
        mod_counts = {"chat": 0, "image": 0, "video": 0, "audio": 0, "embedding": 0}
        seen_mod_slugs: set[str] = set()
        for qr in q_rows:
            ms = qr[1]
            if ms in seen_mod_slugs:
                continue
            seen_mod_slugs.add(ms)
            ml = ms.lower()
            if any(k in ml for k in ("image", "flux", "dall-e", "midjourney", "mj-", "ideogram", "sd3", "seedream", "imagen")):
                mod_counts["image"] += 1
            elif any(k in ml for k in ("sora", "veo", "kling", "runway", "vidu", "minimax-h", "wan2", "seedance", "hailuo", "luma", "video")):
                mod_counts["video"] += 1
            elif any(k in ml for k in ("tts", "whisper", "audio", "suno", "speech", "realtime")):
                mod_counts["audio"] += 1
            elif any(k in ml for k in ("embed", "rerank", "bge-", "jina-")):
                mod_counts["embedding"] += 1
            else:
                mod_counts["chat"] += 1

        st_infra = infra_map.get(dom) if isinstance(infra_map.get(dom), dict) else {}
        st_protos = st_infra.get("protocols") if isinstance(st_infra.get("protocols"), dict) else {}
        st_sp = status_pages_map.get(dom) if isinstance(status_pages_map.get(dom), dict) else None
        deep_profile: dict[str, Any] = {
            "engine": {
                "system": st.get("system") or st_deep.get("system") or "new-api",
                "version": str(st.get("version") or raw_st.get("version") or "")[:32] or None,
                "startTime": st.get("start_time") or raw_st.get("start_time"),
            },
            "onboarding": {
                "registerEnabled": st.get("register_enabled") if st.get("register_enabled") is not None else biz.get("register_enabled"),
                "selfUseMode": bool(st.get("self_use_mode_enabled")),
                "emailVerif": bool(st.get("email_verification")),
                "turnstile": bool(st.get("turnstile_check")),
                "oauth": oauth_list,
                "newUserQuota": st.get("quota_for_new_user") or raw_st.get("quota_for_new_user"),
                "checkinEnabled": bool(st.get("checkin_enabled")),
                "checkinQuota": st.get("checkin_quota"),
                "affEnabled": bool(st.get("aff_enabled")),
            },
            "billing": {
                "payOnline": st.get("pay_online") if st.get("pay_online") is not None else st.get("enable_online_topup"),
                "payMethods": pay_set[:8],
                "minTopup": min_topup,
                "stripeUnitPrice": st.get("stripe_unit_price"),
                "usdtRate": st.get("custom_usdt_rate"),
                "quotaExpireEnabled": bool(st.get("quota_expire_enabled")),
                "quotaExpireDays": st.get("quota_expire_days"),
                "refundPolicy": biz.get("refund_policy"),
                "transferEnabled": bool(st.get("transfer_enabled")),
                "modelPlazaQuotaDisplay": bool(st.get("model_plaza_quota_display") or raw_st.get("model_plaza_quota_display")),
                "quotaDisplayType": st.get("quota_display_type") or raw_st.get("quota_display_type"),
                "shopUrls": [str(u)[:160] for u in (st_contact.get("shop_urls") or [])[:3]],
            },
            "capabilities": {
                "drawing": bool(st.get("enable_drawing")),
                "videoTask": bool(st.get("enable_task")),
                "webPlayground": bool(st.get("web_playground")),
                "uptimeKuma": bool(st.get("uptime_kuma_enabled") or st.get("uptime_kuma") or (st_sp and st_sp.get("engine") == "uptime-kuma")),
                "autoGroups": bool(st.get("auto_groups_enabled")),
                "tokenFallback": bool(st.get("token_fallback_enabled")),
                "logModelVisible": bool(st.get("log_model_mapping_visible")),
                "mainlandIpBlock": bool(st.get("mainland_ip_block")),
                "chats": list(st.get("chats") or [])[:8],
                "modalities": mod_counts,
                "cacheReadCov": st.get("cache_read_coverage"),
                "cacheWriteCov": st.get("cache_write_coverage"),
                "responsesApi": bool(st_protos.get("responses")),
                "anthropicApi": bool(st_protos.get("anthropic") or "anthropic" in list(st.get("endpoints") or [])),
                "geminiApi": bool(st_protos.get("gemini") or "gemini" in list(st.get("endpoints") or [])),
                "corsEnabled": bool(st_infra.get("cors")),
                "http3": bool(st_infra.get("h3")),
            },
            "infra": {
                "registrar": str(it.get("registrar") or "")[:64] or None,
                "registeredAt": it.get("domain_registered_at"),
                "expiresAt": it.get("domain_expires_at"),
                "trancoRank": it.get("tranco_rank"),
                "umbrellaRank": it.get("umbrella_rank"),
                "majesticRank": it.get("majestic_rank"),
                "cruxRank": it.get("crux_rank"),
                "builtwithRank": it.get("builtwith_rank"),
                "netapiRank": it.get("netapi_rank"),
                "majesticRefIps": it.get("majestic_ref_ips"),
                "sharedHost": it.get("shared_host"),
                "mirrorDomains": list(biz.get("mirror_domains") or [])[:6],
                "ownerCluster": owner_cluster_map.get(dom),
                "cdn": st_infra.get("cdn"),
                "isCdn": st_infra.get("isCdn"),
                "asn": st_infra.get("asn"),
                "asnOrg": st_infra.get("asnOrg"),
                "country": st_infra.get("country"),
                "countryLabel": st_infra.get("countryLabel"),
                "tlsIssuer": st_infra.get("tlsIssuer"),
                "tlsExp": st_infra.get("tlsExp"),
                "tlsDays": st_infra.get("tlsDays"),
                "statusPage": st_sp,
            },
            "support": {
                "docsUrls": [str(u)[:160] for u in (st_contact.get("docs_urls") or [])[:3]],
                "statusPageUrl": st.get("status_page_url") or (st_sp.get("url") if st_sp else None),
                "telegramBot": st.get("telegram_bot_name"),
                "qqGroups": list(dict.fromkeys([str(x)[:32] for x in (st_contact.get("qq_groups") or [])] + [str(x)[:32] for x in (st_deep.get("qq_groups") or [])]))[:3],
                "telegram": list(dict.fromkeys([str(x)[:80] for x in (st_contact.get("telegram") or [])] + [str(x)[:80] for x in (st_deep.get("telegram") or [])]))[:3],
                "wechat": [str(x)[:48] for x in (st_contact.get("wechat") or [])[:2]],
                "email": [str(x)[:80] for x in (st_contact.get("emails") or [])[:2]],
                "noticeExcerpt": st_deep.get("notice_excerpt") or st_deep.get("home_excerpt") or None,
                "aboutExcerpt": st_deep.get("about_excerpt") or None,
                "footerExcerpt": st.get("footer_excerpt") or None,
                "policyTags": list(st_deep.get("policy_tags") or [])[:8],
                "lastAnnouncementAt": biz.get("last_announcement_at"),
            },
        }

        dims_compact = ",".join(str(int(round(d["score"]))) for d in dims)

        def _is_flat_placeholder(pi: float | None, po: float | None, pc: float | None) -> bool:
            """Detect broken flat completion_ratio=1 upstream configs (e.g. Claude in==out==cache)."""
            if pi is None or po is None or pi <= 0:
                return False
            if abs(po - pi) / pi < 0.05:
                if pc is not None and pc > 0 and abs(pc - pi) / pi < 0.05:
                    return True
                return True
            return False

        def _best_std(target_slug: str, *, reject_flat: bool = False) -> tuple[float | None, float | None, float | None]:
            cands = [
                r for r in q_rows
                if r[1] == target_slug and r[2] == "standard" and r[5] == "token" and r[13] == 0 and r[10] is not None
                and not (reject_flat and _is_flat_placeholder(r[6], r[7], r[8]))
            ]
            if not cands:
                return (None, None, None)
            best = min(cands, key=lambda r: float(r[10]))
            return (best[10], best[6], best[7])

        c_mon, c_in, c_out = _best_std(model_slug_by_canon.get("claude-sonnet-5-5", "claude-sonnet-5-5"), reject_flat=True)
        g_mon, g_in, g_out = _best_std(model_slug_by_canon.get("gpt-6.1-sol", "gpt-6.1-sol"), reject_flat=True)
        d_mon, d_in, d_out = _best_std(model_slug_by_canon.get("deepseek-v4.1-flash", "deepseek-v4.1-flash"))
        # If DeepSeek also equals broken flat placeholder pricing (in==out==cache), quarantine it too
        if d_in is not None and d_out is not None and d_in > 0 and abs(d_out - d_in) / d_in < 0.05 and c_mon is None and g_mon is None:
            d_mon, d_in, d_out = (None, None, None)
        has_anthropic = 1 if ("anthropic" in list(st.get("endpoints") or []) or bool(st_protos.get("anthropic"))) else 0
        std_tok_mods = {r[1] for r in q_rows if r[2] == "standard" and r[5] == "token" and r[13] == 0}
        cached_tok_mods = {r[1] for r in q_rows if r[2] == "standard" and r[5] == "token" and r[13] == 0 and r[8] is not None and float(r[8]) > 0}
        cache_cov = int(round(100.0 * len(cached_tok_mods) / len(std_tok_mods))) if std_tok_mods else None

        stations_rows.append((
            dom,
            str(st.get("display_name") or dom)[:64],
            round(float(sc.total), 1),
            str(sc.grade),
            int(sc.stage),
            "active",
            flagged,
            flag_reason,
            round(float(up), 1) if _fin(up) else None,
            med_ms,
            p90_ms,
            hb,
            S.best_traffic_rank(it),
            int(round(float(it["domain_age_days"]))) if _fin(it.get("domain_age_days")) else None,
            int(stab.get("stability_score", 100)),
            round(float(cm["off_pct"]), 1) if _fin(cm.get("off_pct")) else None,
            round(float(cm["cheaper_pct"]), 1) if _fin(cm.get("cheaper_pct")) else None,
            round(float(st["topup_price"]), 3) if _fin(st.get("topup_price")) else None,
            str(vt["vl"]),
            round(float(vt["tps"]), 1) if _fin(vt.get("tps")) else None,
            int(round(float(vt["ms"]))) if _fin(vt.get("ms")) else None,
            round(float(vt["chr"]) / 100.0, 3) if _fin(vt.get("chr")) else None,
            int(st.get("parsed") or len(q_rows)),
            len(groups) or 1,
            1 if (tgs_set & FREE_TAGS) else 0,
            1 if "支持网页试测" in tgs_set else 0,
            1 if any(g["caveats"] for g in groups) else 0,
            has_anthropic,
            cache_cov,
            c_mon, c_in, c_out,
            g_mon, g_in, g_out,
            d_mon, d_in, d_out,
            dims_compact,
            p_hash,
            _iso_utc(st.get("fetched_at")),
            now_iso,
        ))
        station_details_rows.append((
            dom,
            str(st.get("topup_note") or "")[:120] or None,
            json.dumps(list(st.get("endpoints") or []), ensure_ascii=False, separators=(",", ":")),
            json.dumps(tgs[:12], ensure_ascii=False, separators=(",", ":")),
            json.dumps(groups, ensure_ascii=False, separators=(",", ":")),
            json.dumps(dims, ensure_ascii=False, separators=(",", ":")),
            json.dumps(deep_profile, ensure_ascii=False, separators=(",", ":")),
            str(st.get("server_address") or "")[:120] or None,
            str(docs_url or "")[:200] or None,
        ))

    # Verified closed-pricing / gateway relays (Sub2API, closed New-API, API gateways) + offline archive
    # Index ALL verified gateways (no 500 cap!) so full 20,000+ catalog is searchable & inspectable!
    closed_catalog_map = B.load_closed_catalog(DATA)
    _PLAT_LABELS = {
        "anthropic": "Claude",
        "claude": "Claude",
        "openai": "GPT/OpenAI",
        "codex": "GPT/OpenAI",
        "gpt": "GPT/OpenAI",
        "gemini": "Gemini",
        "google": "Gemini",
        "antigravity": "Gemini",
        "deepseek": "DeepSeek",
        "grok": "Grok",
        "xai": "Grok",
        "qwen": "Qwen",
        "zhipu": "GLM",
        "glm": "GLM",
        "minimax": "MiniMax",
        "kimi": "Kimi",
    }
    for dom, cst in closed_stations.items():
        if dom in allowed_doms:
            continue
        is_gw = bool(cst.get("gateway_ok"))
        st_status = "gateway" if is_gw else "closed"
        cc_rec = closed_catalog_map.get(dom) if isinstance(closed_catalog_map.get(dom), dict) else {}
        sys_n = str(cc_rec.get("system") or cst.get("system") or ("sub2api" if is_gw else "closed"))
        c_deep = deep_enrich_map.get(dom) if isinstance(deep_enrich_map, dict) else {}
        if not isinstance(c_deep, dict):
            c_deep = {}
        c_contact = contacts_map.get(dom) if isinstance(contacts_map, dict) else {}
        if not isinstance(c_contact, dict):
            c_contact = {}
        c_it = intel.get(dom) or {}
        c_biz = c_contact.get("business") if isinstance(c_contact.get("business"), dict) else {}
        c_infra = infra_map.get(dom) if isinstance(infra_map.get(dom), dict) else {}
        c_protos = c_infra.get("protocols") if isinstance(c_infra.get("protocols"), dict) else {}
        c_sp = status_pages_map.get(dom) if isinstance(status_pages_map.get(dom), dict) else None
        c_pl = pl_map.get(dom) if isinstance(pl_map.get(dom), dict) else {}
        c_pl_ti = c_pl.get("topup_info") if isinstance(c_pl.get("topup_info"), dict) else {}

        # Verified closed-station groups (from authenticated /api/v1/groups/available — never fabricated prices!)
        gw_groups: list[dict[str, Any]] = []
        gw_fams: set[str] = {str(f).strip().lower() for f in (cc_rec.get("families") or []) if f}
        raw_cc_groups = cc_rec.get("groups") if isinstance(cc_rec.get("groups"), list) else []
        if not raw_cc_groups and isinstance(c_pl.get("selectable_groups"), list):
            raw_cc_groups = c_pl["selectable_groups"]
        seen_gw_g: set[str] = set()
        for g in raw_cc_groups[:32]:
            if not isinstance(g, dict):
                continue
            gname = str(g.get("name") or "").strip()[:40]
            if not gname or gname.lower() in seen_gw_g or SECRET_RE.search(gname):
                continue
            seen_gw_g.add(gname.lower())
            plat_raw = str(g.get("platform") or "").strip().lower()
            plat_lbl = _PLAT_LABELS.get(plat_raw, plat_raw.upper() if plat_raw and len(plat_raw) <= 8 else "")
            if plat_raw in ("anthropic", "claude"):
                gw_fams.add("claude")
            sub_t = str(g.get("subscription_type") or "").strip().lower()
            desc_parts: list[str] = []
            if plat_lbl:
                desc_parts.append(plat_lbl)
            if sub_t == "subscription":
                desc_parts.append("套餐")
            raw_gd = str(g.get("desc") or "").strip()[:36]
            if raw_gd and not SECRET_RE.search(raw_gd) and raw_gd.lower() != gname.lower():
                desc_parts.append(raw_gd)
            raw_r = g.get("ratio") if g.get("ratio") is not None else g.get("rate_multiplier")
            r_val = round(float(raw_r), 4) if _fin(raw_r) and 0.0 <= float(raw_r) <= 100.0 else 1.0
            gw_groups.append({
                "name": gname,
                "ratio": r_val,
                "desc": " · ".join(desc_parts)[:48],
                "caveats": [],
            })
        gw_group_count = len(gw_groups)

        gw_topup_price: float | None = None
        for cand_fx in (cc_rec.get("usd_to_cny_rate"), c_pl_ti.get("usd_to_cny_rate")):
            if _fin(cand_fx) and 0.05 <= float(cand_fx) <= 30.0:
                gw_topup_price = round(float(cand_fx), 3)
                break
        gw_min_topup: float | None = None
        for cand_mt in (cc_rec.get("min_topup"), c_pl_ti.get("min_topup")):
            if _fin(cand_mt) and 0.01 <= float(cand_mt) <= 50000.0:
                gw_min_topup = round(float(cand_mt), 2)
                break

        c_stripe_ok = c_deep.get("enable_stripe_topup") is True or c_pl_ti.get("enable_stripe_topup") is True
        raw_gw_pms = (
            list(cc_rec.get("pay_methods") or [])
            + list(c_pl_ti.get("pay_methods") or [])
            + list(c_biz.get("pay_methods") or [])
        )
        c_pay_methods: list[str] = []
        for pm in raw_gw_pms:
            pm_s = str(pm or "").strip()
            if not pm_s or pm_s.startswith(("{", "[")) or SECRET_RE.search(pm_s):
                continue
            if pm_s.lower() == "stripe" and not c_stripe_ok:
                continue
            if pm_s not in c_pay_methods:
                c_pay_methods.append(pm_s)
        c_pay_methods = c_pay_methods[:6]
        gw_profile = {
            "engine": {"system": sys_n, "version": None, "startTime": None},
            "onboarding": {
                "registerEnabled": c_deep.get("registration_enabled"),
                "emailVerif": bool(c_deep.get("email_verify_enabled")),
                "turnstile": bool(c_deep.get("turnstile_enabled")),
                "oauth": (["Linux.do"] if c_deep.get("linuxdo_oauth_enabled") else []),
            },
            "billing": {
                "payOnline": bool(c_deep.get("purchase_subscription_enabled")) if c_deep.get("purchase_subscription_enabled") is not None else None,
                "payMethods": c_pay_methods,
                "minTopup": gw_min_topup,
                "shopUrls": [str(u)[:160] for u in (c_contact.get("shop_urls") or [])[:2]],
            },
            "capabilities": {
                "modalities": {"chat": 0, "image": 0, "video": 0, "audio": 0, "embedding": 0},
                "responsesApi": bool(c_protos.get("responses")),
                "anthropicApi": bool(c_protos.get("anthropic")),
                "geminiApi": bool(c_protos.get("gemini")),
                "corsEnabled": bool(c_infra.get("cors")),
                "http3": bool(c_infra.get("h3")),
            },
            "infra": {
                "registrar": str(c_it.get("registrar") or "")[:64] or None,
                "registeredAt": c_it.get("domain_registered_at"),
                "expiresAt": c_it.get("domain_expires_at"),
                "trancoRank": c_it.get("tranco_rank"),
                "umbrellaRank": c_it.get("umbrella_rank"),
                "majesticRank": c_it.get("majestic_rank"),
                "cruxRank": c_it.get("crux_rank"),
                "ownerCluster": owner_cluster_map.get(dom),
                "cdn": c_infra.get("cdn"),
                "isCdn": c_infra.get("isCdn"),
                "asn": c_infra.get("asn"),
                "asnOrg": c_infra.get("asnOrg"),
                "country": c_infra.get("country"),
                "countryLabel": c_infra.get("countryLabel"),
                "tlsIssuer": c_infra.get("tlsIssuer"),
                "tlsExp": c_infra.get("tlsExp"),
                "tlsDays": c_infra.get("tlsDays"),
                "statusPage": c_sp,
            },
            "support": {
                "docsUrls": list(dict.fromkeys(([str(c_deep["doc_url"])[:160]] if c_deep.get("doc_url") else []) + [str(u)[:160] for u in (c_contact.get("docs_urls") or [])]))[:3],
                "statusPageUrl": c_sp.get("url") if c_sp else None,
                "qqGroups": list(dict.fromkeys([str(x)[:32] for x in (c_contact.get("qq_groups") or [])] + [str(x)[:32] for x in (c_deep.get("qq_groups") or [])]))[:3],
                "telegram": list(dict.fromkeys([str(x)[:80] for x in (c_contact.get("telegram") or [])] + [str(x)[:80] for x in (c_deep.get("telegram") or [])]))[:3],
                "noticeExcerpt": c_deep.get("notice_excerpt") or c_deep.get("home_excerpt") or c_deep.get("site_subtitle") or c_deep.get("contact_info") or None,
                "aboutExcerpt": c_deep.get("about_excerpt") or None,
                "policyTags": list(c_deep.get("policy_tags") or [])[:8],
            },
        }
        gw_vr = _resolve_verif(dom, [])
        gw_vt = B._extract_verif_telemetry(gw_vr) if isinstance(gw_vr, dict) else {"vl": "L0", "tps": None, "ms": None, "chr": None}
        if isinstance(gw_vr, dict):
            ev_list_gw: list[dict[str, Any]] = []
            if isinstance(gw_vr.get("latest_self"), dict):
                ev_list_gw.append(gw_vr["latest_self"])
            for ex_ev in (gw_vr.get("latest_external") or [])[:4]:
                if isinstance(ex_ev, dict):
                    ev_list_gw.append(ex_ev)
            seen_gw_v: set[tuple[str, str]] = set()
            for ev in ev_list_gw:
                vsrc = str(ev.get("source_name") or "external")
                vmod = P.slugify(str(ev.get("model") or "unknown"))
                if (vsrc, vmod) in seen_gw_v:
                    continue
                seen_gw_v.add((vsrc, vmod))
                met = ev.get("metrics") or {}
                lat_val = met.get("ttft_ms") if _fin(met.get("ttft_ms")) else None  # generic latency_ms is not a TTFT
                up_val = met.get("uptime_24h") if _fin(met.get("uptime_24h")) else (
                    met.get("uptime_7d") if _fin(met.get("uptime_7d")) else (
                        float(met["pass_rate"]) * 100.0 if _fin(met.get("pass_rate")) else None
                    )
                )
                verif_rows.append((
                    dom, vmod, str(ev.get("tier") or "L2"), str(ev.get("verdict") or gw_vr.get("verdict") or "verified_live"),
                    round(float(up_val), 2) if _fin(up_val) else None,
                    int(round(float(lat_val))) if _fin(lat_val) else None,
                    round(float(met["tps"]), 1) if _fin(met.get("tps")) else None,
                    round(float(met["cache_hit_rate"]), 3) if _fin(met.get("cache_hit_rate")) else None,
                    round(float(met["tool_call_pass_rate"]), 3) if _fin(met.get("tool_call_pass_rate")) else None,
                    int(met["iq_passed"]) if isinstance(met.get("iq_passed"), int) else None,
                    int(met["iq_total"]) if isinstance(met.get("iq_total"), int) else None,
                    vsrc, str(ev.get("summary") or "")[:240] or None,
                    str(ev.get("proof_url") or "")[:240] or None,
                    str(ev.get("verified_at") or now_iso),
                ))
        gw_has_anth = 1 if (bool(c_protos.get("anthropic")) or "claude" in gw_fams) else 0
        gw_name = str(c_deep.get("site_name") or cc_rec.get("site_name") or cst.get("display_name") or dom)[:64]
        stations_rows.append((
            dom,
            gw_name,
            0.0, "D" if not is_gw else "C", 0, st_status, 0 if is_gw else 1,
            str(cst.get("last_error") or ("已采录分组倍率（未公开单模型价目表）" if gw_group_count > 0 else ("登录可见价格/网关站" if is_gw else "连续失联/已关闭")))[:120],
            None if is_gw else 0.0, None, None, "............" if is_gw else "xxxxxxxxxxxx",
            S.best_traffic_rank(intel.get(dom) or {}),
            int(round(float((intel.get(dom) or {})["domain_age_days"]))) if _fin((intel.get(dom) or {}).get("domain_age_days")) else None,
            100 if is_gw else 0, None, None, gw_topup_price,
            str(gw_vt["vl"]),
            round(float(gw_vt["tps"]), 1) if _fin(gw_vt.get("tps")) else None,
            int(round(float(gw_vt["ms"]))) if _fin(gw_vt.get("ms")) else None,
            round(float(gw_vt["chr"]) / 100.0, 3) if _fin(gw_vt.get("chr")) else None,
            0, gw_group_count, 0, 0, 0,
            gw_has_anth, None, None, None, None, None, None, None, None, None, None,
            "50,50,50,50,50,50,50" if is_gw else "0,0,0,0,0,0,0", "",
            _iso_utc(cc_rec.get("collected_at") or cst.get("last_attempt_at") or now_iso), now_iso,
        ))
        gw_tags = [sys_n, "已采分组倍率"] if gw_group_count > 0 else ([sys_n, "登录见价网关"] if is_gw else ["已失联"])
        station_details_rows.append((
            dom,
            "已采录分组倍率（未公开单模型价目表）" if gw_group_count > 0 else ("登录后查看详细价格与模型" if is_gw else None),
            "[]",
            json.dumps(gw_tags, ensure_ascii=False, separators=(",", ":")),
            json.dumps(gw_groups, ensure_ascii=False, separators=(",", ":")), "[]",
            json.dumps(gw_profile, ensure_ascii=False, separators=(",", ":")),
            str(cst.get("gateway_url") or "")[:120] or None,
            str(c_deep.get("doc_url") or "")[:200] or None,
        ))

    # Price changes (latest 2000)
    changes_rows: list[tuple[Any, ...]] = []
    for c in sorted(changes, key=lambda x: str(x.get("run_at") or ""), reverse=True)[:2000]:
        dom = str(c.get("domain") or "")
        if not dom or (limit_stations > 0 and dom not in allowed_doms):
            continue
        ctype = str(c.get("type") or "")
        if ctype not in ("up", "down", "new"):
            continue
        mdl = str(c.get("model") or "")
        canon = P.canonical_model(mdl)
        slug = model_slug_by_canon.get(canon) or P.slugify(canon)
        old_v = _extract_chg_price(c.get("old"))
        new_v = _extract_chg_price(c.get("new"))
        pct = round(((new_v - old_v) / old_v) * 100.0, 1) if (old_v and new_v and old_v > 0) else None
        st_name = str((stations.get(dom) or {}).get("display_name") or dom)[:64]
        changes_rows.append((dom, st_name, slug, mdl[:80], ctype, old_v, new_v, pct, str(c.get("run_at") or now_iso)))

    all_quotes = [row for rows in quotes_by_dom.values() for row in rows]
    elapsed = time.perf_counter() - t0
    return {
        "generated_at": now_iso,
        "elapsed_sec": round(elapsed, 2),
        "is_full": limit_stations == 0,
        "stations": stations_rows,
        "station_details": station_details_rows,
        "models": models_rows,
        "quotes_by_dom": quotes_by_dom,
        "quotes_count": len(all_quotes),
        "health": health_rows,
        "price_history": price_hist_rows,
        "changes": changes_rows,
        "verifications": verif_rows,
    }


# Tuple order is the wire contract with routes/ingest.ts. Evidence never enters pricing/scoring.
_OBSERVATIONS = {
    "station_postlogin_l1": ("domain auth_state source_type concurrency usd_to_cny_rate balance_visible "
                             "logged_in_groups_json shard_id observed_at", 1),
    "channel_monitors": ("domain channel_name primary_model scope availability_24h availability_7d "
                         "primary_latency_ms ping_latency_ms timeline_json observed_at uptime status cache_rate", 2),
    "spot_verifications": ("domain group_name model_slug source_kind observed_at tier iq_score "
                           "authenticity_score reasoning_tokens ttft_ms ok passed", 5),
    "procurement_ledger": ("run_id domain model_slug group_name stage tier samples_20plus_ok "
                           "receipt_tri_match_ok effective_cny_rate status updated_at", 4),
}
_SECRET = re.compile(r'(?i)sk-|bearer\s+|access[_-]?token|refresh[_-]?token|(?:api[_-]key|\bapikey\b"?\s*[:=])|password|cookie|@|'
                     r"\btoken\b\s*[:=]|eyJ[\w-]+\.[\w-]+\.|[a-z0-9_-]{48,}")
_POINT_FIELDS = {"status", "ts", "time", "timestamp", "checked_at", "latency_ms", "ping_latency_ms",
                 "availability", "availability_7d", "availability_24h", "primary_latency_ms",
                 "primary_ping_latency_ms", "error_rate", "cache_rate", "uptime", "samples"}


def _public_json(value):
    raw = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if _SECRET.search(raw) or re.search(r'(?i)"(?:token|secret|authorization|session|email)"\s*:', raw):
        raise ValueError("unsafe observation blocked")
    return raw


def _label(value, default=""):
    if value is None:
        return default
    if type(value) not in (str, int, float, bool) or len(str(value)) > 160 or _SECRET.search(str(value)):
        raise ValueError("invalid observation label")
    return str(value).strip() or default


def _stamp(value):
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("observation requires timezone")
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _flag(value):
    return int(value) if isinstance(value, (bool, int)) and value in (0, 1) else None


def _metric(row, *keys):
    return next((row[k] for k in keys if _fin(row.get(k))), None)


def _records(doc, name):
    if isinstance(doc, list):
        return doc
    rows = doc.get(name, doc.get("rows", doc.get("results", doc.get("stations"))))
    if isinstance(rows, dict):
        return [dict(row, domain=d) for d, row in rows.items()]
    if isinstance(rows, list):
        return rows
    if "domain" in doc:
        return [doc]
    raise ValueError("invalid observation document")


def _domain(row):
    domain = _label(row.get("domain")).lower()
    if not re.fullmatch(r"(?=.{1,253}$)(?:[a-z0-9-]{1,63}\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})", domain):
        raise ValueError("invalid observation domain")
    return domain


def _l1_rows(row, shard, observed):
    dom = _domain(row)
    if row.get("source_type", "site_self_monitor") != "site_self_monitor" or row.get("tier", "L1") != "L1":
        raise ValueError("unexpected L1 source")
    groups = row.get("logged_in_groups") or row.get("allowed_groups") or []
    if not isinstance(groups, list):
        raise ValueError("invalid group list")
    names = [_label(g.get("group_name") or g.get("name") if isinstance(g, dict) else g) for g in groups]
    l1 = (dom, _label(row.get("auth_state") or row.get("session_state"), "unknown"), "site_self_monitor",
          _metric(row, "concurrency"), _metric(row, "usd_to_cny_rate"), _flag(row.get("balance_visible")),
          _public_json([g for g in names if g]), _label(row.get("shard_id", shard), None), observed)
    monitors = []
    seen_ch: set[str] = set()
    for idx, m in enumerate(row.get("channel_monitors") or []):
        raw_name = (m.get("name") or m.get("channel_name") or m.get("group_name")
                    or m.get("group") or m.get("primary_model") or m.get("model") or f"channel#{idx + 1}")
        name = _label(raw_name)
        if not name:
            name = f"channel#{idx + 1}"
        if name in seen_ch:
            name = _label(f"{name}#{idx + 1}")
        seen_ch.add(name)
        points = []
        for event in (m.get("timeline") or [])[-168:]:
            if _fin(event):
                points.append(event)
            elif isinstance(event, dict):
                points.append({k: v for k, v in event.items() if k in _POINT_FIELDS
                               and (_fin(v) or (k in {"status", "ts", "time", "timestamp", "checked_at"}
                                                and isinstance(v, str) and len(v) <= 64))})
        monitors.append((dom, name, _label(m.get("primary_model") or m.get("model"), None),
                         _label(m.get("scope"), "channel"), _metric(m, "availability_24h"),
                         _metric(m, "availability_7d"), _metric(m, "primary_latency_ms"),
                         _metric(m, "ping_latency_ms", "primary_ping_latency_ms"), _public_json(points),
                         observed, _metric(m, "uptime"), _label(m.get("status"), None), _metric(m, "cache_rate")))
    return l1, monitors


def build_observations(data_dir: Path = DATA) -> dict[str, list]:
    """Read only public projections. Prefer the latest complete per-domain snapshot."""
    tables = {name: [] for name in _OBSERVATIONS}
    latest = {}
    paths = [data_dir / "postlogin-l1.json"]
    for directory in ("postlogin-l1-shards", "l1-shards"):
        paths.extend(sorted((data_dir / directory).glob("*.json")))
    for path in paths:
        if not path.is_file() or path.name.endswith(".index.json") or path.name == "index.json":
            continue
        doc = json.loads(path.read_bytes())
        _public_json(doc)
        shard = doc.get("shard_id", path.stem if path.parent != data_dir else None)
        for row in _records(doc, "stations"):
            dom = _domain(row)
            observed = _stamp(row.get("observed_at") or doc.get("generated_at"))
            if dom not in latest or observed >= latest[dom][0][-1]:
                latest[dom] = _l1_rows(row, shard if shard is not None else shard_id(dom), observed)
    for l1, monitors in latest.values():
        tables["station_postlogin_l1"].append(l1)
        tables["channel_monitors"].extend(monitors)

    for name, env, filename in (("spot_verifications", "RELAY_SPOT_FILES", "spot-verifications.json"),
                                ("procurement_ledger", "RELAY_PROCUREMENT_FILES", "procurement-ledger.json")):
        files = [Path(p) for p in os.environ.get(env, "").split(os.pathsep) if p]
        if (data_dir / filename).is_file():
            files.insert(0, data_dir / filename)
        if name == "procurement_ledger":
            # Pick up only purpose-built public exports. Never walk vaults or raw receipts.
            files.extend(sorted((data_dir / "procurement-ledger").glob("*.json")))
        for path in files:
            doc = json.loads(path.read_bytes())
            _public_json(doc)
            header = doc if isinstance(doc, dict) else {}
            for r in _records(doc, name):
                dom = _domain(r)
                group = _label(r.get("group_name") or r.get("group"))
                model = _label(r.get("model_slug") or r.get("model") or header.get("model_slug") or header.get("model"))
                when = (r.get("updated_at") or r.get("observed_at") or r.get("verified_at")
                        or r.get("probed_at") or header.get("generated_at") or header.get("updated_at"))
                if name == "spot_verifications":
                    # Legacy offline spot lists omit time. Unknown sorts last and is never stamped "now".
                    stamp = _stamp(when) if when else ""
                    pelican = "svg_elements" in r or "svg_chars" in r or path.name == "pelican-results.json"
                    kind = ("stream" if "stream_attempts" in r else "pelican" if pelican
                            else "l2_iq" if "iq" in r or "iq_score" in r else "self_probe")
                    ok = _flag(r.get("ok"))
                    if ok is None and _fin(r.get("stream_attempts")) and r["stream_attempts"] > 0 and _fin(r.get("stream_ok")):
                        ok = int(r["stream_ok"] == r["stream_attempts"])
                    passed = _flag(r.get("passed", {"pass": True, "fail": False}.get(r.get("level"))))
                    tables[name].append((dom, group, model, _label(r.get("source_kind") or r.get("kind"), kind),
                                         stamp, "L3", _metric(r, "iq_score", "iq"),
                                         _metric(r, "authenticity_score", "auth_score", "auth"),
                                         _metric(r, "reasoning_tokens", "rt"), _metric(r, "ttft_ms", "ttft_p50_ms"),
                                         ok, passed))
                else:
                    stamp = _stamp(when)
                    run = _label(r.get("run_id") or header.get("run_id"))
                    samples, match = (_flag(r.get(k)) or 0 for k in ("samples_20plus_ok", "receipt_tri_match_ok"))
                    tier = _label(r.get("tier"), "L0")
                    if not model or not run or tier not in ("L0", "L1", "L2", "L3", "L4") or (
                            tier == "L4" and not (samples and match)):
                        raise ValueError("invalid procurement evidence")
                    tables[name].append((run, dom, model, group, _label(r.get("stage"), "unknown"), tier,
                                         samples, match, _metric(r, "effective_cny_rate"),
                                         _label(r.get("status"), "unknown"), stamp))
    return tables


def _write_observations(con, tables):
    changes = {}
    for name, (columns, key_len) in _OBSERVATIONS.items():
        cols = columns.split()
        keys, values = cols[:key_len], cols[key_len:]
        sql = f"INSERT INTO {name} ({','.join(cols)}) VALUES ({','.join('?' for _ in cols)}) "
        sql += f"ON CONFLICT ({','.join(keys)}) "
        if name == "spot_verifications":
            sql += "DO NOTHING"
        else:
            stamp = "updated_at" if name == "procurement_ledger" else "observed_at"
            sql += "DO UPDATE SET " + ",".join(f"{c}=excluded.{c}" for c in values)
            sql += f" WHERE excluded.{stamp}>{name}.{stamp}"
        changes[name] = con.executemany(sql, tables.get(name, [])).rowcount
    return changes


def sync_to_sqlite(db_path: Path, dataset: dict[str, Any]) -> dict[str, Any]:
    t0 = time.perf_counter()
    tables = dataset.get("observations", {})
    _public_json(tables)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    is_fresh = (not db_path.exists()) or db_path.stat().st_size == 0
    con = sqlite3.connect(str(db_path))
    if is_fresh:
        # One-shot scratch DB creation: avoid 2x WAL double-writes & fsync stalls on NTFS.
        con.execute("PRAGMA journal_mode = OFF;")
        con.execute("PRAGMA synchronous = OFF;")
        con.execute("PRAGMA locking_mode = EXCLUSIVE;")
    else:
        con.execute("PRAGMA journal_mode = WAL;")
        con.execute("PRAGMA synchronous = NORMAL;")
    con.execute("PRAGMA temp_store = MEMORY;")
    con.execute("PRAGMA cache_size = -512000;")
    for mig in sorted(SCHEMA_SQL_PATH.parent.glob("*.sql")):
        con.executescript(mig.read_text(encoding="utf-8"))

    with con:
        changes = _write_observations(con, tables)
    if "stations" not in dataset:
        if is_fresh:
            con.execute("PRAGMA locking_mode = NORMAL;")
            con.execute("PRAGMA journal_mode = DELETE;")
        con.close()
        return {"db_path": str(db_path), "db_bytes": db_path.stat().st_size, "observations_written": changes}

    # Read existing price_hash map for true delta diffing!
    existing_hashes = {} if is_fresh else dict(con.execute("SELECT domain, price_hash FROM stations").fetchall())
    changed_doms = 0
    unchanged_doms = 0
    quotes_written = 0

    # On a fresh DB, defer secondary indexes on `quotes` until after bulk insert (sorted B-tree build is 4-6x faster).
    deferred_quote_indexes: list[tuple[str, str]] = []
    if is_fresh and not existing_hashes:
        deferred_quote_indexes = [
            (str(name), str(sql))
            for name, sql in con.execute(
                "SELECT name, sql FROM sqlite_master "
                "WHERE type = 'index' AND tbl_name = 'quotes' AND sql IS NOT NULL"
            ).fetchall()
        ]
        for idx_name, _ in deferred_quote_indexes:
            con.execute(f'DROP INDEX IF EXISTS "{idx_name}"')

    with con:
        con.executemany(
            """INSERT OR REPLACE INTO stations (
                domain, name, score, grade, stage, status, is_flagged, flag_reason,
                uptime_30d, median_ms, p90_ms, hb_strip, traffic_rank, domain_age_days,
                stability_score, off_pct, cheaper_pct, topup_price,
                verif_level, verif_tps, verif_ttft_ms, verif_cache_rate,
                model_count, group_count, has_free, has_web_chat, has_caveat_groups,
                has_anthropic, cache_coverage, claude_mon, claude_in, claude_out, gpt_mon, gpt_in, gpt_out,
                ds_mon, ds_in, ds_out,
                dims_compact, price_hash, fetched_at, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            dataset["stations"],
        )
        con.executemany(
            """INSERT OR REPLACE INTO station_details (
                domain, topup_note, endpoints_json, tags_json, groups_json, dims_json,
                contacts_json, server_address, docs_url
            ) VALUES (?,?,?,?,?,?,?,?,?)""",
            dataset["station_details"],
        )
        con.executemany(
            """INSERT OR REPLACE INTO models (
                slug, canonical, display_name, family, is_flagship, flagship_order,
                official_in_cny, official_out_cny, official_cache_cny,
                station_count, median_monthly_cny, cheapest_monthly_cny,
                cheapest_domain, recommended_domain, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            dataset["models"],
        )

        # Delta-only quote replacement per station based on price_hash
        if is_fresh and not existing_hashes:
            q_batch: list[tuple[Any, ...]] = []
            q_sql = """INSERT OR REPLACE INTO quotes (
                station_domain, model_slug, lane, group_name, group_ratio, kind,
                input_cny, output_cny, cache_cny, call_cny, monthly_cny, savings_pct,
                is_free, is_anomaly
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"""
            for st_row in dataset["stations"]:
                dom = st_row[0]
                if not st_row[39]:
                    continue
                changed_doms += 1
                q_rows = dataset["quotes_by_dom"].get(dom)
                if q_rows:
                    q_batch.extend(q_rows)
                    quotes_written += len(q_rows)
                    if len(q_batch) >= 50000:
                        con.executemany(q_sql, q_batch)
                        q_batch.clear()
            if q_batch:
                con.executemany(q_sql, q_batch)
                q_batch.clear()
        else:
            for st_row in dataset["stations"]:
                dom = st_row[0]
                new_hash = st_row[39]
                if not new_hash:
                    # Station dropped off priced quotes (e.g. turned gateway-only): purge any stale quotes!
                    if existing_hashes.get(dom) or (
                        dom in existing_hashes
                        and con.execute("SELECT 1 FROM quotes WHERE station_domain = ? LIMIT 1", (dom,)).fetchone()
                    ):
                        changed_doms += 1
                        con.execute("DELETE FROM quotes WHERE station_domain = ?", (dom,))
                    continue
                if existing_hashes.get(dom) == new_hash:
                    unchanged_doms += 1
                    continue
                changed_doms += 1
                con.execute("DELETE FROM quotes WHERE station_domain = ?", (dom,))
                q_rows = dataset["quotes_by_dom"].get(dom) or []
                if q_rows:
                    con.executemany(
                        """INSERT OR REPLACE INTO quotes (
                            station_domain, model_slug, lane, group_name, group_ratio, kind,
                            input_cny, output_cny, cache_cny, call_cny, monthly_cny, savings_pct,
                            is_free, is_anomaly
                        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        q_rows,
                    )
                    quotes_written += len(q_rows)

        pruned_stations = 0
        zeroed_models = 0
        if dataset.get("is_full") and not (is_fresh and not existing_hashes):
            con.execute("CREATE TEMP TABLE IF NOT EXISTS _live_domains (domain TEXT PRIMARY KEY)")
            con.execute("DELETE FROM _live_domains")
            con.executemany("INSERT OR IGNORE INTO _live_domains(domain) VALUES (?)", [(r[0],) for r in dataset["stations"]])
            con.execute("DELETE FROM quotes WHERE station_domain NOT IN (SELECT domain FROM _live_domains)")
            con.execute(
                """UPDATE stations
                   SET status = 'closed', model_count = 0, claude_mon = NULL, claude_in = NULL, claude_out = NULL,
                       gpt_mon = NULL, gpt_in = NULL, gpt_out = NULL, ds_mon = NULL, ds_in = NULL, ds_out = NULL, price_hash = ''
                   WHERE domain NOT IN (SELECT domain FROM _live_domains)
                     AND domain IN (SELECT domain FROM station_governance)"""
            )
            con.execute(
                """DELETE FROM station_details
                   WHERE domain NOT IN (SELECT domain FROM _live_domains)
                     AND domain NOT IN (SELECT domain FROM station_governance)"""
            )
            pruned_stations = con.execute(
                """DELETE FROM stations
                   WHERE domain NOT IN (SELECT domain FROM _live_domains)
                     AND domain NOT IN (SELECT domain FROM station_governance)"""
            ).rowcount

            con.execute("CREATE TEMP TABLE IF NOT EXISTS _live_models (slug TEXT PRIMARY KEY)")
            con.execute("DELETE FROM _live_models")
            con.executemany(
                "INSERT OR IGNORE INTO _live_models(slug) VALUES (?)",
                [(r[0],) for r in dataset["models"] if (r[9] or 0) > 0],
            )
            zeroed_models = con.execute(
                """UPDATE models
                   SET station_count = 0, median_monthly_cny = NULL, cheapest_monthly_cny = NULL,
                       cheapest_domain = NULL, recommended_domain = NULL
                   WHERE station_count > 0 AND slug NOT IN (SELECT slug FROM _live_models)"""
            ).rowcount

        con.executemany(
            """INSERT OR REPLACE INTO station_daily_health (
                station_domain, day_utc, checks_ok, checks_total, p50_ms, p90_ms, ticks_json
            ) VALUES (?,?,?,?,?,?,?)""",
            dataset["health"],
        )
        con.executemany(
            """INSERT OR REPLACE INTO station_price_history (
                station_domain, model_slug, day_utc, input_cny, peer_avg_cny
            ) VALUES (?,?,?,?,?)""",
            dataset["price_history"],
        )
        # Replace rolling price_changes & verifications atomically
        con.execute("DELETE FROM price_changes")
        con.executemany(
            """INSERT INTO price_changes (
                station_domain, station_name, model_slug, model_name, change_type,
                old_in_cny, new_in_cny, pct_delta, occurred_at
            ) VALUES (?,?,?,?,?,?,?,?,?)""",
            dataset["changes"],
        )
        con.execute("DELETE FROM verifications")
        con.executemany(
            """INSERT INTO verifications (
                station_domain, model_slug, tier, verdict, uptime_24h, ttft_ms, tps,
                cache_hit_rate, tool_pass_rate, iq_passed, iq_total,
                source_name, summary, proof_url, verified_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            dataset["verifications"],
        )
        ver = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        con.executemany(
            "INSERT OR REPLACE INTO meta(key, value, updated_at) VALUES (?,?,?)",
            [
                ("data_version", ver, dataset["generated_at"]),
                ("last_ingest_at", dataset["generated_at"], dataset["generated_at"]),
                ("stations_active", str(sum(1 for r in dataset["stations"] if r[5] == "active")), dataset["generated_at"]),
                ("models_total", str(len(dataset["models"])), dataset["generated_at"]),
            ],
        )

    if deferred_quote_indexes:
        with con:
            for _, idx_sql in deferred_quote_indexes:
                con.execute(idx_sql)

    con.execute("PRAGMA analysis_limit = 400;")
    con.execute("ANALYZE;")
    # Verify covering index usage on hot market query
    plan = [r[3] for r in con.execute(
        "EXPLAIN QUERY PLAN SELECT q.station_domain, MIN(q.monthly_cny) FROM quotes q "
        "JOIN stations s ON s.domain = q.station_domain "
        "WHERE q.model_slug = 'claude-sonnet-5-5' AND q.lane = 'standard' AND q.is_anomaly = 0 AND q.kind = 'token' "
        "AND s.status = 'active' AND s.is_flagged = 0 GROUP BY q.station_domain ORDER BY s.score DESC LIMIT 20"
    ).fetchall()]
    if is_fresh:
        con.execute("PRAGMA locking_mode = NORMAL;")
        con.execute("PRAGMA journal_mode = DELETE;")
    size_mb = round(db_path.stat().st_size / (1024 * 1024), 2)
    con.close()
    return {
        "observations_written": changes,
        "db_path": str(db_path),
        "db_size_mb": size_mb,
        "write_sec": round(time.perf_counter() - t0, 2),
        "stations": len(dataset["stations"]),
        "models": len(dataset["models"]),
        "changed_stations": changed_doms,
        "unchanged_stations": unchanged_doms,
        "pruned_stations": pruned_stations,
        "zeroed_models": zeroed_models,
        "quotes_written": quotes_written,
        "health_rows": len(dataset["health"]),
        "price_history_rows": len(dataset["price_history"]),
        "changes_rows": len(dataset["changes"]),
        "verifications_rows": len(dataset["verifications"]),
        "hot_query_plan": plan,
    }


def _observation_batches(tables):
    # Publish each domain with its channels in one atomic D1 batch. If a station
    # alone exceeds the D1 batch limit, fail explicitly before any network writes.
    monitors = defaultdict(list)
    for row in tables.get("channel_monitors", []):
        monitors[row[0]].append(row)
    profiles, channels = [], []
    for profile in tables.get("station_postlogin_l1", []):
        group = monitors.pop(profile[0], [])
        if len(group) >= 200:
            raise ValueError("station exceeds the 200-statement observation batch limit")
        if profiles and len(profiles) + len(channels) + len(group) + 1 > 40:
            yield {"kind": "postlogin_l1", "rows": profiles, "monitors": channels}
            profiles, channels = [], []
        profiles.append(profile)
        channels.extend(group)
    if profiles:
        yield {"kind": "postlogin_l1", "rows": profiles, "monitors": channels}
    if monitors:
        raise ValueError("missing L1 profile for channel observations")
    for kind in ("spot_verifications", "procurement_ledger"):
        rows = tables.get(kind, [])
        for i in range(0, len(rows), 40):
            yield {"kind": kind, "rows": rows[i:i + 40]}


def push_to_remote(url: str, secret: str, dataset: dict[str, Any], batch_size: int = 20, max_quotes_per_req: int = 750) -> dict[str, Any]:
    """Send delta batches over HTTPS to POST /api/internal/ingest (chunked safely for Cloudflare Workers)."""
    endpoint = url.rstrip("/") + "/api/internal/ingest"
    headers = {"Content-Type": "application/json", "Authorization": f"Bearer {secret}"}

    def _post(payload: dict[str, Any]) -> dict[str, Any]:
        req = urllib.request.Request(endpoint, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode("utf-8"))

    tables = dataset.get("observations", {})
    _public_json(tables)
    sent_batches = 0
    for payload in list(_observation_batches(tables)):
        reply = _post(payload)
        if reply.get("ok") is not True:
            raise RuntimeError("observation ingest rejected")
        sent_batches += 1
    if "stations" not in dataset:
        return {"endpoint": endpoint, "batches_sent": sent_batches}

    # 1. Fetch remote state/hashes so we only push changed quotes AND prune stale zombie stations/models
    existing_hashes: dict[str, str] = {}
    remote_stations: list[str] = []
    remote_models_gt0: list[str] = []
    try:
        state_req = urllib.request.Request(url.rstrip("/") + "/api/internal/state", headers=headers)
        with urllib.request.urlopen(state_req, timeout=30) as resp:
            st_doc = json.loads(resp.read().decode("utf-8")) or {}
            existing_hashes = st_doc.get("hashes") or {}
            remote_stations = st_doc.get("stations") or []
            remote_models_gt0 = st_doc.get("modelsGt0") or []
    except Exception:
        try:
            hash_req = urllib.request.Request(url.rstrip("/") + "/api/internal/hashes", headers=headers)
            with urllib.request.urlopen(hash_req, timeout=30) as resp:
                existing_hashes = (json.loads(resp.read().decode("utf-8")) or {}).get("hashes") or {}
        except Exception:
            pass

    for i in range(0, len(dataset["models"]), 250):
        _post({"kind": "models", "rows": dataset["models"][i : i + 250]})
        sent_batches += 1
    det_by_dom = {r[0]: r for r in dataset.get("station_details", [])}
    cur_st: list[Any] = []
    cur_det: list[Any] = []
    cur_doms: list[str] = []
    cur_quotes: list[Any] = []

    def _flush_st() -> None:
        nonlocal sent_batches, cur_st, cur_det, cur_doms, cur_quotes
        if not cur_st:
            return
        _post({
            "kind": "stations_delta",
            "stations": cur_st,
            "stationDetails": cur_det,
            "changedDomains": cur_doms,
            "quotes": cur_quotes,
        })
        sent_batches += 1
        cur_st, cur_det, cur_doms, cur_quotes = [], [], [], []

    for st_row in dataset["stations"]:
        dom, p_hash = st_row[0], st_row[39]
        hash_changed = bool(p_hash and existing_hashes.get(dom) != p_hash)
        dropped_quotes = (not p_hash) and bool(existing_hashes.get(dom))
        qs = (dataset["quotes_by_dom"].get(dom) or []) if hash_changed else []
        if cur_st and (len(cur_st) >= batch_size or len(cur_quotes) + len(qs) > max_quotes_per_req):
            _flush_st()
        cur_st.append(st_row)
        if dom in det_by_dom:
            cur_det.append(det_by_dom[dom])
        if qs or dropped_quotes:
            cur_doms.append(dom)
            cur_quotes.extend(qs)
    _flush_st()

    if dataset.get("is_full") and (remote_stations or remote_models_gt0):
        live_dom_set = {r[0] for r in dataset["stations"]}
        live_mdl_set = {r[0] for r in dataset["models"] if (r[9] or 0) > 0}
        stale_doms = [d for d in remote_stations if d not in live_dom_set]
        stale_mdls = [m for m in remote_models_gt0 if m not in live_mdl_set]
        for i in range(0, len(stale_doms), 80):
            _post({"kind": "reconcile", "pruneDomains": stale_doms[i : i + 80]})
            sent_batches += 1
        for i in range(0, len(stale_mdls), 80):
            _post({"kind": "reconcile", "zeroModelSlugs": stale_mdls[i : i + 80]})
            sent_batches += 1

    for i in range(0, len(dataset["health"]), 500):
        _post({"kind": "health", "rows": dataset["health"][i : i + 500]})
        sent_batches += 1
    for i in range(0, len(dataset.get("price_history") or []), 500):
        _post({"kind": "price_history", "rows": dataset["price_history"][i : i + 500]})
        sent_batches += 1
    _post({"kind": "signals", "changes": dataset["changes"][:500], "verifications": dataset["verifications"], "generatedAt": dataset["generated_at"]})
    sent_batches += 1
    return {"endpoint": endpoint, "batches_sent": sent_batches}


def main() -> None:
    ap = argparse.ArgumentParser(description="RelayPrice v2 Delta Ingestor (read-only on data/)")
    ap.add_argument("--sqlite", type=Path, help="Target local SQLite / Wrangler D1 file path")
    ap.add_argument("--remote-url", type=str, help="Remote Worker origin (e.g. https://v2.agentied.work)")
    ap.add_argument("--secret", type=str, default="", help="Bearer secret for /api/internal/ingest")
    ap.add_argument("--limit-stations", type=int, default=0, help="Optional cap for fast dev seeding (0 = all)")
    ap.add_argument("--verify-delta", action="store_true", help="Run a second sync immediately to verify 0-quote delta diff")
    ap.add_argument("--telemetry-only", action="store_true",
                    help="Only sync postlogin-l1, l1-shards, spots and procurement ledger without rebuilding quotes")
    args = ap.parse_args()

    tables = build_observations()
    summary: dict[str, Any] = {"observation_rows": {k: len(v) for k, v in tables.items()}}
    dataset = {}
    if not args.telemetry_only:
        cfg = B.load_json(ROOT / "config.json", None)
        if not cfg:
            sys.exit("config.json missing")
        dataset = build_relational_dataset(cfg, limit_stations=args.limit_stations)
        summary.update(extract_sec=dataset["elapsed_sec"], extracted_stations=len(dataset["stations"]),
                       extracted_models=len(dataset["models"]), extracted_quotes=dataset["quotes_count"])
    dataset["observations"] = tables
    if args.sqlite:
        summary["sqlite"] = sync_to_sqlite(args.sqlite, dataset)
        if args.verify_delta:
            summary["sqlite_delta_check"] = sync_to_sqlite(args.sqlite, dataset)
    if args.remote_url:
        args.secret = args.secret or os.environ.get("INGEST_SECRET")
        if not args.secret:
            sys.exit("--secret is required with --remote-url")
        summary["remote"] = push_to_remote(args.remote_url, args.secret, dataset)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
