#!/usr/bin/env python3
"""Data Quality SLO Reporter & 8-State Lifecycle Breakdown for RelayPrice Data & Trust OS.

Computes all 7 Opus Data Quality SLOs across T0 (Top 150), T1 (Top 1000), and full corpus:
  1. gate1_iframe_coverage_t01      : % of T0+T1 stations with known Gate 1 iframe policy (!= UNKNOWN)
  2. gate3_rate_verified_coverage_t01: % of T0+T1 stations with VERIFIED or MULTI_SOURCE rate
  3. gate6_topup_known_coverage_t01 : % of T0+T1 stations with known min_topup_cny
  4. freshness_stale_pct            : % of T0+T1 stations with pricing snapshot older than 72h
  5. rate_conflict_pct              : % of T0+T1 stations with USD_FX_CONFLICT or pending_arbitration
  6. verified_pool_count            : count of ACTIVE_VERIFIED stations
  7. shots_coverage_t01             : % of T0+T1 stations with >= 1 captured screenshot

Outputs:
  - data/ops/slo-report.json
  - v2/apps/web/public/_internal_snap/slo-report.json (compact copy if _internal_snap/ exists)
  - Optional --markdown-out <path> (e.g. $GITHUB_STEP_SUMMARY)

Default exit code is always 0 so reporting never breaks deploys; pass --fail-on-circuit-breaker
explicitly to exit non-zero on hard SLO circuit-breaker breaches.

Stdlib-only Python 3.12 (Linux CI-safe).
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
ROOT = TOOLS_DIR.parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import station_state as SS  # noqa: E402
import price_freshness as PF  # noqa: E402

DATA_DIR = ROOT / "data"
OPS_DIR = DATA_DIR / "ops"
SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
OUT_PATH = OPS_DIR / "slo-report.json"

STALE_T01_HOURS = PF.T01_HOURS
STALE_T0_HOURS = PF.T0_HOURS


def _load_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _pct(num: int, den: int) -> float:
    if den <= 0:
        return 0.0
    return round(100.0 * num / den, 2)


def _write_report(path: Path, content: str) -> None:
    """Keep readers on a complete report while parallel jobs read this directory."""
    path.parent.mkdir(parents=True, exist_ok=True)
    output = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         prefix=path.name + ".", suffix=".tmp", delete=False)
    tmp_path = Path(output.name)
    try:
        with output:
            output.write(content)
        tmp_path.replace(path)
    finally:
        tmp_path.unlink(missing_ok=True)


def _metric_entry(
    *,
    value: float | int | None,
    unit: str,
    target: str,
    status: str,
    numerator: int | None = None,
    denominator: int | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "value": value,
        "unit": unit,
        "target": target,
        "status": status,
    }
    if numerator is not None:
        out["numerator"] = numerator
    if denominator is not None:
        out["denominator"] = denominator
    if extra:
        out.update(extra)
    return out


def compute_slo_report(
    *,
    data_dir: Path = DATA_DIR,
    ops_dir: Path = OPS_DIR,
    snap_dir: Path = SNAP_DIR,
    now: datetime | str | None = None,
) -> dict[str, Any]:
    """Compute the 7 Data Quality SLOs and full 8-state breakdown across T0, T1, and full corpus."""
    now_dt = SS.now_utc(now)
    now_iso = SS.to_iso_z(now_dt)

    states_doc = _load_json(ops_dir / "station-states.json", {})
    states_map: dict[str, dict[str, Any]] = {
        str(k).lower(): v
        for k, v in (states_doc.get("stations") or {}).items()
        if isinstance(v, dict)
    } if isinstance(states_doc, dict) else {}

    rate_facts_doc = _load_json(ops_dir / "rate-topup-facts.json", {})
    rate_facts_map: dict[str, dict[str, Any]] = {
        str(k).lower(): v
        for k, v in (rate_facts_doc.get("stations") or {}).items()
        if isinstance(v, dict)
    } if isinstance(rate_facts_doc, dict) else {}

    iframe_doc = _load_json(data_dir / "iframe-policies.json", {})
    iframe_map: dict[str, dict[str, Any]] = {
        str(k).lower(): v
        for k, v in (iframe_doc.get("stations") or {}).items()
        if isinstance(v, dict)
    } if isinstance(iframe_doc, dict) else {}

    shots_doc = _load_json(data_dir / "shots" / "manifest.json", {})
    shots_map: dict[str, dict[str, Any]] = {
        str(k).lower(): v
        for k, v in (shots_doc.get("stations") or {}).items()
        if isinstance(v, dict)
    } if isinstance(shots_doc, dict) else {}
    shots_with_images: set[str] = {
        dom
        for dom, ent in shots_map.items()
        if isinstance(ent.get("shots"), list) and len(ent["shots"]) > 0
    }

    ev_doc = _load_json(snap_dir / "evidence-stations.json", {})
    ev_map: dict[str, list[Any]] = {
        str(k).lower(): v
        for k, v in (ev_doc.get("s") or {}).items()
        if isinstance(v, list)
    } if isinstance(ev_doc, dict) else {}

    st_doc = _load_json(snap_dir / "stations.json", {})
    st_rows = st_doc.get("rows") if isinstance(st_doc, dict) and isinstance(st_doc.get("rows"), list) else []

    active_ranked = PF.ranked_active_rows(st_rows)
    stations_by_dom = dict(active_ranked)
    snap_verified_count = 0
    for row in st_rows:
        if not isinstance(row, list) or len(row) < 6 or not row[0]:
            continue
        is_flagged = bool(int(row[6] or 0) & 1) if len(row) > 6 else False
        if len(row) > 18 and str(row[18] or "") in ("L2+", "L4+") and not is_flagged:
            snap_verified_count += 1

    if active_ranked:
        t01_doms = [d for d, _ in active_ranked[:PF.T01_SIZE]]
    else:
        # Cold-start fallback when _internal_snap/stations.json is absent
        fallback_doms = sorted(
            d for d, ent in states_map.items() if ent.get("state") in ("ACTIVE_VERIFIED", "ACTIVE_ENRICHED")
        )
        t01_doms = fallback_doms[:PF.T01_SIZE]
    t0_doms = t01_doms[:PF.T0_SIZE]
    t1_only_doms = t01_doms[PF.T0_SIZE:]

    # 8-state breakdown helper
    def _state_breakdown(doms: list[str] | set[str]) -> dict[str, int]:
        c: Counter[str] = Counter()
        for d in doms:
            st = str((states_map.get(d) or {}).get("state") or "DISCOVERED")
            c[st] += 1
        return {st: int(c.get(st, 0)) for st in SS.STATES}

    full_breakdown = _state_breakdown(list(states_map.keys()))
    t0_breakdown = _state_breakdown(t0_doms)
    t1_only_breakdown = _state_breakdown(t1_only_doms)
    t01_breakdown = _state_breakdown(t01_doms)

    # Evaluate the 7 SLOs on T0+T1 (Top 1000 active)
    n_t01 = len(t01_doms)
    n_t0 = len(t0_doms)

    g1_hit = 0
    g1_t0_hit = 0
    rate_ver_hit = 0
    rate_ver_t0_hit = 0
    topup_hit = 0
    topup_t0_hit = 0
    stale_t01 = 0
    stale_t0_24h = 0
    price_evidence: Counter[str] = Counter()
    conflict_t01 = 0
    shots_t01 = 0
    shots_t0 = 0
    t0_set = set(t0_doms)

    for dom in t01_doms:
        ev = ev_map.get(dom)
        rf = rate_facts_map.get(dom) or {}
        g1_ent = iframe_map.get(dom) or {}
        row = stations_by_dom.get(dom)
        in_t0 = dom in t0_set

        # 1. Gate 1 iframe coverage
        g1_pol = str(g1_ent.get("policy") or (ev[2] if ev and len(ev) > 2 else "") or "UNKNOWN").upper()
        if g1_pol != "UNKNOWN":
            g1_hit += 1
            if in_t0:
                g1_t0_hit += 1

        # 2. Gate 3 rate verified / multi-source coverage
        ev_rflag = str(ev[5]) if (ev and len(ev) > 5 and ev[5]) else ""
        rf_rflag = str(rf.get("rate_flag") or "")
        rf_rgrade = str(rf.get("rate_grade") or "")
        is_rate_ver = (
            ev_rflag in ("VERIFIED", "MULTI_SOURCE")
            or (rf_rflag in ("VERIFIED", "MULTI_SOURCE") and rf_rgrade in ("L-A", "L-B"))
        )
        if is_rate_ver:
            rate_ver_hit += 1
            if in_t0:
                rate_ver_t0_hit += 1

        # 3. Gate 6 min_topup known coverage
        ev_mt = ev[0] if (ev and len(ev) > 0) else None
        rf_mt = rf.get("min_topup_cny") if str(rf.get("min_topup_grade") or "") in ("L-A", "L-B") else None
        if ev_mt is not None or rf_mt is not None:
            topup_hit += 1
            if in_t0:
                topup_t0_hit += 1

        # 4. Freshness staleness
        dt_f, evidence_state = PF.published_price_time(row, now_dt)
        if dt_f is None:
            price_evidence[evidence_state] += 1
            stale_t01 += 1
            if in_t0:
                stale_t0_24h += 1
        else:
            age_h = (now_dt - dt_f).total_seconds() / 3600.0
            if age_h > STALE_T01_HOURS:
                stale_t01 += 1
                price_evidence["older_than_window"] += 1
            else:
                price_evidence["within_window"] += 1
            if in_t0 and age_h > STALE_T0_HOURS:
                stale_t0_24h += 1

        # 5. Rate conflict pct
        if ev_rflag == "USD_FX_CONFLICT" or str(rf.get("conflict_status") or "") == "pending_arbitration":
            conflict_t01 += 1

        # 7. Shots coverage
        if dom in shots_with_images:
            shots_t01 += 1
            if in_t0:
                shots_t0 += 1

    # 6. Verified pool count
    verified_pool = (
        int(full_breakdown.get("ACTIVE_VERIFIED", 0))
        if states_map
        else snap_verified_count
    )

    g1_pct = _pct(g1_hit, n_t01)
    rate_ver_pct = _pct(rate_ver_hit, n_t01)
    topup_pct = _pct(topup_hit, n_t01)
    stale_pct = _pct(stale_t01, n_t01)
    conflict_pct = _pct(conflict_t01, n_t01)
    shots_pct = _pct(shots_t01, n_t01)

    # Circuit-breaker checks (hard anomalies only)
    cb_reasons: list[str] = []
    if n_t01 == 0:
        cb_reasons.append("empty_t01_active_corpus")
    elif stale_pct > 50.0:
        cb_reasons.append(f"freshness_stale_pct={stale_pct}% > 50%")
    if (states_map or st_rows) and verified_pool < 100:
        cb_reasons.append(f"verified_pool_count={verified_pool} < 100")
    if n_t01 >= 100 and conflict_pct > 35.0:
        cb_reasons.append(f"rate_conflict_pct={conflict_pct}% > 35%")

    slos = {
        "gate1_iframe_coverage_t01": _metric_entry(
            value=g1_pct,
            unit="%",
            target=">= 90%",
            status="pass" if g1_pct >= 90.0 else ("warn" if g1_pct >= 25.0 else "breach"),
            numerator=g1_hit,
            denominator=n_t01,
            extra={"t0_pct": _pct(g1_t0_hit, n_t0), "t0_hit": g1_t0_hit},
        ),
        "gate3_rate_verified_coverage_t01": _metric_entry(
            value=rate_ver_pct,
            unit="%",
            target=">= 60%",
            status="pass" if rate_ver_pct >= 60.0 else ("warn" if rate_ver_pct >= 10.0 else "breach"),
            numerator=rate_ver_hit,
            denominator=n_t01,
            extra={"t0_pct": _pct(rate_ver_t0_hit, n_t0), "t0_hit": rate_ver_t0_hit},
        ),
        "gate6_topup_known_coverage_t01": _metric_entry(
            value=topup_pct,
            unit="%",
            target=">= 40%",
            status="pass" if topup_pct >= 40.0 else ("warn" if topup_pct >= 5.0 else "breach"),
            numerator=topup_hit,
            denominator=n_t01,
            extra={"t0_pct": _pct(topup_t0_hit, n_t0), "t0_hit": topup_t0_hit},
        ),
        "freshness_stale_pct": _metric_entry(
            value=stale_pct if n_t01 else None,
            unit="%",
            target="<= 10%",
            status="missing" if not n_t01 else (
                "pass" if stale_pct <= 10.0 else "warn" if stale_pct <= 50.0 else "breach"
            ),
            numerator=stale_t01,
            denominator=n_t01,
            extra={
                "window_hours": STALE_T01_HOURS,
                "t0_window_hours": STALE_T0_HOURS,
                "t0_stale_24h_pct": _pct(stale_t0_24h, n_t0) if n_t0 else None,
                "t0_stale_24h_count": stale_t0_24h,
                "t0_denominator": n_t0,
                "source": "stations.json:rows[35]",
                "evidence_counts": {
                    reason: price_evidence[reason] for reason in (
                        "within_window", "older_than_window", "no_published_quotes",
                        "missing_timestamp", "invalid_timestamp", "future_timestamp",
                    )
                },
            },
        ),
        "rate_conflict_pct": _metric_entry(
            value=conflict_pct,
            unit="%",
            target="<= 10%",
            status="pass" if conflict_pct <= 10.0 else ("warn" if conflict_pct <= 35.0 else "breach"),
            numerator=conflict_t01,
            denominator=n_t01,
        ),
        "verified_pool_count": _metric_entry(
            value=verified_pool,
            unit="stations",
            target=">= 300",
            status="pass" if verified_pool >= 300 else ("warn" if verified_pool >= 100 else "breach"),
            extra={"snapshot_l2_l4_count": snap_verified_count},
        ),
        "shots_coverage_t01": _metric_entry(
            value=shots_pct,
            unit="%",
            target=">= 15%",
            status="pass" if shots_pct >= 15.0 else ("warn" if shots_pct >= 2.0 else "breach"),
            numerator=shots_t01,
            denominator=n_t01,
            extra={"t0_pct": _pct(shots_t0, n_t0), "t0_hit": shots_t0, "total_with_shots": len(shots_with_images)},
        ),
    }

    return {
        "schema": 1,
        "generated_at": now_iso,
        "tiers": {
            "t0_size": n_t0,
            "t1_only_size": len(t1_only_doms),
            "t01_size": n_t01,
            "full_corpus_size": len(states_map),
        },
        "slos": slos,
        "state_machine": {
            "t0": t0_breakdown,
            "t1": t1_only_breakdown,
            "t01": t01_breakdown,
            "full_corpus": full_breakdown,
        },
        "circuit_breaker": {
            "tripped": len(cb_reasons) > 0,
            "reasons": cb_reasons,
        },
    }


def render_markdown(report: dict[str, Any]) -> str:
    """Render concise GitHub Actions Summary Markdown for the SLO report."""
    lines: list[str] = []
    cb = report.get("circuit_breaker") or {}
    cb_badge = "TRIPPED" if cb.get("tripped") else "OK"
    lines.append(f"## RelayPrice Data & Trust OS — SLO Report (`{report.get('generated_at', '')}`)")
    lines.append("")
    lines.append(
        f"**Circuit Breaker:** `{cb_badge}`"
        + (f" ({', '.join(cb.get('reasons') or [])})" if cb.get("reasons") else "")
    )
    lines.append("")
    lines.append("### 7 Data Quality SLOs (T0+T1 Top 1000 Active)")
    lines.append("")
    lines.append("| Metric | Current | Numerator / Denom | Target | Status |")
    lines.append("| --- | ---: | ---: | :---: | :---: |")

    status_icon = {"pass": "PASS", "warn": "WARN", "breach": "BREACH"}
    for key, m in (report.get("slos") or {}).items():
        val = "—" if m.get("value") is None else f"{m['value']}{'%' if m.get('unit') == '%' else ''}"
        nd = f"{m['numerator']}/{m['denominator']}" if "numerator" in m and "denominator" in m else "-"
        st = status_icon.get(str(m.get("status")), str(m.get("status")))
        lines.append(f"| `{key}` | **{val}** | {nd} | {m.get('target', '')} | `{st}` |")

    lines.append("")
    lines.append("### 8-State Entity Lifecycle Breakdown")
    lines.append("")
    lines.append("| State | T0 (Top 150) | T1 (151-1000) | T0+T1 (Top 1000) | Full Corpus |")
    lines.append("| --- | ---: | ---: | ---: | ---: |")
    sm = report.get("state_machine") or {}
    for st in SS.STATES:
        lines.append(
            f"| `{st}` | {(sm.get('t0') or {}).get(st, 0)} | {(sm.get('t1') or {}).get(st, 0)} | "
            f"{(sm.get('t01') or {}).get(st, 0)} | {(sm.get('full_corpus') or {}).get(st, 0)} |"
        )
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="RelayPrice Data Quality SLO Reporter")
    ap.add_argument("--data-dir", type=Path, default=DATA_DIR, help="Collector data directory")
    ap.add_argument("--snap-dir", type=Path, default=SNAP_DIR, help="Snapshot directory with published stations.json")
    ap.add_argument("--out", type=Path, help="Output path (default: <data-dir>/ops/slo-report.json)")
    ap.add_argument("--markdown-out", type=Path, default=None, help="Optional Markdown output path (e.g. $GITHUB_STEP_SUMMARY)")
    ap.add_argument(
        "--fail-on-circuit-breaker",
        action="store_true",
        help="Exit non-zero if a hard SLO circuit breaker trips (default: exit 0)",
    )
    args = ap.parse_args(argv)

    ops_dir = args.data_dir / "ops"
    report = compute_slo_report(data_dir=args.data_dir, ops_dir=ops_dir, snap_dir=args.snap_dir)
    out_path = args.out or ops_dir / "slo-report.json"
    compact = json.dumps(report, ensure_ascii=False, separators=(",", ":"))
    _write_report(out_path, json.dumps(report, ensure_ascii=False, indent=2) + "\n")

    # Copy compact slo-report.json into _internal_snap/ if snapshot directory exists
    snap_out = args.snap_dir / "slo-report.json"
    if args.snap_dir.is_dir() and out_path.resolve() != snap_out.resolve():
        _write_report(snap_out, compact)

    if args.markdown_out is not None:
        md = render_markdown(report)
        args.markdown_out.parent.mkdir(parents=True, exist_ok=True)
        with args.markdown_out.open("a", encoding="utf-8") as fh:
            fh.write(md + "\n")

    print(json.dumps(report, ensure_ascii=False, indent=2))
    if args.fail_on_circuit_breaker and report["circuit_breaker"]["tripped"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
