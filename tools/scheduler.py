#!/usr/bin/env python3
"""Unified Priority Control Plane (Scheduler) for RelayPrice Data & Trust OS.

Implements Opus 5.5's exact Priority Scoring Formula:
  Priority = 0.30*heat + 0.20*model_coreness + 0.25*gap_urgency
           + 0.15*ttl_urgency - 0.05*unit_cost - 0.05*backoff + demand_boost

DemandBoost tiers (fetched optionally from /api/v1/internal/enrich-queue):
  - urgent          -> +1.2
  - demand_explicit -> +0.9
  - demand          -> +0.5

Stdlib-only Python 3.12 (Linux CI-safe).

Usage:
  py -3.12 tools/scheduler.py --dry-run-summary
  py -3.12 tools/scheduler.py --plan --collector iframe --budget 300 --out-domains /tmp/iframe_batch.txt
  py -3.12 tools/scheduler.py --plan --collector iframe --budget 350 \
      --demand-url https://agentied.work/api/v1/internal/enrich-queue --out-domains /tmp/iframe_batch.txt
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
ROOT = TOOLS_DIR.parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import station_state as SS  # noqa: E402

DATA_DIR = ROOT / "data"
OPS_DIR = DATA_DIR / "ops"
SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"

COLLECTORS: tuple[str, ...] = ("iframe", "deep", "contacts", "status", "rate_topup", "tail")

DEMAND_BOOST_MAP: dict[str, float] = {
    "urgent": 1.2,
    "demand_explicit": 0.9,
    "demand": 0.5,
}

COLLECTOR_UNIT_COST: dict[str, float] = {
    "rate_topup": 0.05,
    "tail": 0.15,
    "iframe": 0.20,
    "deep": 0.45,
    "contacts": 0.55,
    "status": 0.60,
}

COLLECTOR_TTL_HOURS: dict[str, float] = {
    "iframe": 168.0,      # 7d
    "deep": 168.0,        # 7d (336h for non-T0/T1 handled inline)
    "contacts": 336.0,    # 14d
    "status": 168.0,      # 7d
    "rate_topup": 168.0,  # 7d
    "tail": 168.0,        # 7d
}


def clamp01(val: float) -> float:
    if val < 0.0:
        return 0.0
    if val > 1.0:
        return 1.0
    return float(val)


def compute_priority_score(
    *,
    heat: float,
    model_coreness: float,
    gap_urgency: float,
    ttl_urgency: float,
    unit_cost: float,
    backoff: float,
    demand_boost: float = 0.0,
) -> float:
    """Opus 5.5 exact Priority Scoring Formula."""
    score = (
        0.30 * clamp01(heat)
        + 0.20 * clamp01(model_coreness)
        + 0.25 * clamp01(gap_urgency)
        + 0.15 * clamp01(ttl_urgency)
        - 0.05 * clamp01(unit_cost)
        - 0.05 * clamp01(backoff)
        + float(demand_boost)
    )
    return round(score, 6)


def fetch_demand_queue(
    demand_url: str | None,
    cron_secret: str | None = None,
    timeout: float = 10.0,
) -> dict[str, dict[str, Any]]:
    """Fetch Demand-Driven enrichment tickets from Worker internal API (fails soft to {}).

    Returns { domain: { "tier": "urgent"|"demand_explicit"|"demand", "boost": float, "collectors": set[str] | None } }.
    """
    url = str(demand_url or "").strip()
    secret = str(cron_secret if cron_secret is not None else os.environ.get("CRON_SECRET", "")).strip()
    if not url:
        return {}

    headers = {
        "Accept": "application/json",
        "User-Agent": "RelayPrice-Scheduler/1.0",
    }
    if secret:
        headers["Authorization"] = f"Bearer {secret}"

    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                print(f"[scheduler] demand queue HTTP {resp.status}; continuing with empty queue", file=sys.stderr)
                return {}
            raw = resp.read(2_000_000).decode("utf-8", "replace")
            doc = json.loads(raw)
    except Exception as exc:
        print(f"[scheduler] demand queue unreachable ({type(exc).__name__}); failing soft to empty queue", file=sys.stderr)
        return {}

    return parse_demand_payload(doc)


def parse_demand_payload(doc: Any) -> dict[str, dict[str, Any]]:
    """Normalize flexible demand-queue JSON payloads into {domain: {tier, boost, collectors}}."""
    items: list[Any] = []
    if isinstance(doc, list):
        items = doc
    elif isinstance(doc, dict):
        for key in ("items", "queue", "tickets", "domains", "data"):
            val = doc.get(key)
            if isinstance(val, list):
                items = val
                break

    out: dict[str, dict[str, Any]] = {}
    for item in items:
        if isinstance(item, str):
            dom = item.strip().lower()
            tier = "demand"
            collectors = None
        elif isinstance(item, dict):
            dom = str(item.get("domain") or item.get("station_domain") or "").strip().lower()
            raw_tier = str(
                item.get("tier")
                or item.get("priority")
                or item.get("level")
                or item.get("reason")
                or "demand"
            ).strip().lower()
            if raw_tier in DEMAND_BOOST_MAP:
                tier = raw_tier
            elif "urgent" in raw_tier or "critical" in raw_tier:
                tier = "urgent"
            elif "explicit" in raw_tier or "user" in raw_tier or "manual" in raw_tier:
                tier = "demand_explicit"
            else:
                tier = "demand"
            raw_col = item.get("collectors") or item.get("collector")
            raw_fields = item.get("fieldsNeeded") or item.get("fields_needed")
            if isinstance(raw_col, str) and raw_col.strip() and raw_col.strip() not in ("*", "all"):
                collectors = {raw_col.strip().lower()}
            elif isinstance(raw_col, list):
                cset = {str(c).strip().lower() for c in raw_col if str(c).strip() and str(c).strip() not in ("*", "all")}
                collectors = cset or None
            elif isinstance(raw_fields, list) and raw_fields:
                field_to_col = {
                    "iframe": "iframe",
                    "rate": "rate_topup",
                    "min_topup": "rate_topup",
                    "notice": "deep",
                    "groups": "deep",
                    "support": "contacts",
                    "status": "status",
                    "shot": "shot",
                }
                cset = {
                    field_to_col[str(f).strip().lower()]
                    for f in raw_fields
                    if str(f).strip().lower() in field_to_col
                }
                collectors = cset or None
            else:
                collectors = None
        else:
            continue

        if not dom:
            continue
        boost = DEMAND_BOOST_MAP[tier]
        prev = out.get(dom)
        if prev is None or boost > prev["boost"]:
            out[dom] = {"tier": tier, "boost": boost, "collectors": collectors}
        elif prev is not None and boost == prev["boost"]:
            # Merge collector scopes if equal boost
            if prev["collectors"] is None or collectors is None:
                prev["collectors"] = None
            else:
                prev["collectors"] |= collectors
    return out


def _load_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _age_hours(ts: Any, now_dt: datetime) -> float | None:
    dt = SS.parse_iso_dt(ts)
    if dt is None:
        return None
    return max(0.0, (now_dt - dt).total_seconds() / 3600.0)


def load_scheduler_context(
    *,
    data_dir: Path = DATA_DIR,
    ops_dir: Path = OPS_DIR,
    snap_dir: Path = SNAP_DIR,
) -> dict[str, Any]:
    """Load all local state, evidence, and collector snapshots into memory."""
    states_doc = _load_json(ops_dir / "station-states.json", {})
    states_map = states_doc.get("stations") if isinstance(states_doc, dict) and isinstance(states_doc.get("stations"), dict) else {}

    ev_doc = _load_json(snap_dir / "evidence-stations.json", {})
    ev_map = ev_doc.get("s") if isinstance(ev_doc, dict) and isinstance(ev_doc.get("s"), dict) else {}

    st_doc = _load_json(snap_dir / "stations.json", {})
    st_rows = st_doc.get("rows") if isinstance(st_doc, dict) and isinstance(st_doc.get("rows"), list) else []

    # Rank active stations by score descending so we know T0 (top 150) & T1 (top 1000)
    active_ranked: list[tuple[str, float, list[Any]]] = []
    stations_by_dom: dict[str, list[Any]] = {}
    for row in st_rows:
        if not isinstance(row, list) or len(row) < 6 or not row[0]:
            continue
        dom = str(row[0]).strip().lower()
        stations_by_dom[dom] = row
        if str(row[5] or "") == "active":
            active_ranked.append((dom, float(row[3] or 0.0), row))
    active_ranked.sort(key=lambda x: (-x[1], x[0]))
    active_rank: dict[str, int] = {dom: idx + 1 for idx, (dom, _, _) in enumerate(active_ranked)}

    # Core model presence from evidence-m-deepseek-v3.2.json (when present)
    ds32_doms: set[str] = set()
    ds32_doc = _load_json(snap_dir / "evidence-m-deepseek-v3.2.json", {})
    if isinstance(ds32_doc, dict):
        ds32_doms = {str(k).strip().lower() for k in ds32_doc.keys()}

    iframe_doc = _load_json(data_dir / "iframe-policies.json", {})
    iframe_map = iframe_doc.get("stations") if isinstance(iframe_doc, dict) and isinstance(iframe_doc.get("stations"), dict) else {}

    deep_doc = _load_json(data_dir / "deep-enrichment.json", {})
    deep_map = deep_doc.get("stations") if isinstance(deep_doc, dict) and isinstance(deep_doc.get("stations"), dict) else {}

    contacts_doc = _load_json(data_dir / "station-contacts.json", {})
    contacts_map = contacts_doc.get("stations") if isinstance(contacts_doc, dict) and isinstance(contacts_doc.get("stations"), dict) else {}

    status_doc = _load_json(data_dir / "status-pages.json", {})
    status_map = status_doc.get("stations") if isinstance(status_doc, dict) and isinstance(status_doc.get("stations"), dict) else {}

    rate_facts_doc = _load_json(ops_dir / "rate-topup-facts.json", {})
    rate_facts_map = rate_facts_doc.get("stations") if isinstance(rate_facts_doc, dict) and isinstance(rate_facts_doc.get("stations"), dict) else {}

    return {
        "states": {str(k).lower(): v for k, v in states_map.items() if isinstance(v, dict)},
        "state_counts": states_doc.get("counts") if isinstance(states_doc, dict) else {},
        "evidence": {str(k).lower(): v for k, v in ev_map.items() if isinstance(v, list)},
        "stations": stations_by_dom,
        "active_rank": active_rank,
        "ds32_domains": ds32_doms,
        "iframe": {str(k).lower(): v for k, v in iframe_map.items() if isinstance(v, dict)},
        "deep": {str(k).lower(): v for k, v in deep_map.items() if isinstance(v, dict)},
        "contacts": {str(k).lower(): v for k, v in contacts_map.items() if isinstance(v, dict)},
        "status_pages": {str(k).lower(): v for k, v in status_map.items() if isinstance(v, dict)},
        "rate_facts": {str(k).lower(): v for k, v in rate_facts_map.items() if isinstance(v, dict)},
    }


def plan_collector_queue(
    collector: str,
    ctx: dict[str, Any],
    *,
    budget: int = 300,
    demand_queue: dict[str, dict[str, Any]] | None = None,
    now: datetime | str | None = None,
    skip_fresh_complete: bool = True,
) -> list[dict[str, Any]]:
    """Compute ranked priority queue for the given collector."""
    col = str(collector).strip().lower()
    if col not in COLLECTORS:
        raise ValueError(f"Unknown collector: {collector!r} (expected one of {COLLECTORS})")
    if budget <= 0:
        return []

    now_dt = SS.now_utc(now)
    demand = demand_queue or {}

    states = ctx["states"]
    evidence = ctx["evidence"]
    stations = ctx["stations"]
    active_rank = ctx["active_rank"]
    ds32_doms = ctx["ds32_domains"]
    iframe_map = ctx["iframe"]
    deep_map = ctx["deep"]
    contacts_map = ctx["contacts"]
    status_map = ctx["status_pages"]
    rate_facts_map = ctx["rate_facts"]

    # Determine candidate pool
    if col == "tail":
        pool = {
            dom
            for dom, st in states.items()
            if st.get("state") in ("DEGRADED", "ISOLATED", "DISCOVERED", "ACTIVE_LIGHT")
        }
        pool |= {
            dom
            for dom, dq in demand.items()
            if dq.get("collectors") is None or "tail" in dq["collectors"]
        }
    else:
        # Active / priced / verified stations + explicitly demanded stations
        pool = set(stations.keys()) | set(evidence.keys())
        for dom, st in states.items():
            if st.get("state") in ("ACTIVE_VERIFIED", "ACTIVE_ENRICHED"):
                pool.add(dom)
        pool |= {d for d, ticket in demand.items()
                 if ticket.get("collectors") is None or col in ticket["collectors"]}

    unit_cost = COLLECTOR_UNIT_COST[col]
    base_ttl = COLLECTOR_TTL_HOURS[col]
    scored: list[dict[str, Any]] = []

    for dom in pool:
        st_ent = states.get(dom) or {}
        lc_state = str(st_ent.get("state") or "ACTIVE_ENRICHED")
        consec_fail = int(st_ent.get("consec_fail") or 0)

        # DemandBoost lookup
        dq = demand.get(dom)
        demand_boost = 0.0
        demand_tier = None
        if dq is not None:
            c_scope = dq.get("collectors")
            if c_scope is None or col in c_scope:
                demand_boost = float(dq.get("boost") or 0.0)
                demand_tier = dq.get("tier")

        # Skip ARCHIVED / ISOLATED / FLAGGED on normal collectors unless explicitly demanded
        if col != "tail" and lc_state in ("ARCHIVED", "ISOLATED") and demand_boost <= 0.0:
            continue

        row = stations.get(dom)
        ev = evidence.get(dom)
        rank = active_rank.get(dom)

        # 1. heat ∈ [0, 1]
        if rank is not None and rank <= 150:
            heat = 0.85 + 0.15 * (1.0 - (rank - 1) / 150.0)
        elif rank is not None and rank <= 1000:
            heat = 0.55 + 0.29 * (1.0 - (rank - 151) / 850.0)
        elif row is not None and str(row[5] or "") == "active":
            sc_val = float(row[3] or 0.0)
            heat = 0.22 + 0.30 * clamp01(sc_val / 100.0)
        elif lc_state == "ACTIVE_VERIFIED":
            heat = 0.70
        elif lc_state == "ACTIVE_ENRICHED":
            heat = 0.30
        else:
            heat = 0.10

        if lc_state == "ACTIVE_VERIFIED":
            heat = clamp01(heat + 0.10)
        if row is not None and len(row) > 12 and row[12] is not None and int(row[12]) <= 500_000:
            heat = clamp01(heat + 0.08)

        # 2. model_coreness ∈ [0, 1]
        core_hits = 0
        mc = 0
        if row is not None:
            if len(row) > 25 and row[25] is not None:
                core_hits += 1  # claude_mon
            if len(row) > 28 and row[28] is not None:
                core_hits += 1  # gpt_mon
            if len(row) > 31 and row[31] is not None:
                core_hits += 1  # ds_mon
            if len(row) > 22 and row[22] is not None:
                mc = int(row[22] or 0)
        coreness = {0: 0.05, 1: 0.35, 2: 0.65, 3: 0.85}[core_hits]
        if mc >= 50 or dom in ds32_doms:
            coreness = clamp01(coreness + 0.15)

        # 3. gap_urgency & 4. ttl_urgency (collector-specific)
        is_top_tier = rank is not None and rank <= 1000
        eff_ttl = base_ttl if (is_top_tier or col != "deep") else base_ttl * 2.0

        if col == "iframe":
            ent = iframe_map.get(dom)
            pol = str((ent or {}).get("policy") or "UNKNOWN").upper()
            if not ent or pol == "UNKNOWN":
                gap_u = 1.0
                ttl_u = 1.0
            elif pol == "TIMEOUT":
                gap_u = 0.65
                age_h = _age_hours(ent.get("probed_at"), now_dt)
                ttl_u = 1.0 if age_h is None else clamp01(age_h / (eff_ttl * 0.5))
            else:
                gap_u = 0.15
                age_h = _age_hours(ent.get("probed_at"), now_dt)
                ttl_u = 1.0 if age_h is None else clamp01(age_h / eff_ttl)

        elif col == "deep":
            ent = deep_map.get(dom)
            if not ent:
                gap_u = 1.0
                ttl_u = 1.0
            else:
                has_core_deep = bool(ent.get("notice_excerpt") or ent.get("about_excerpt") or ent.get("registration_enabled") is not None)
                gap_u = 0.15 if has_core_deep else 0.65
                age_h = _age_hours(ent.get("enriched_at"), now_dt)
                ttl_u = 1.0 if age_h is None else clamp01(age_h / eff_ttl)

        elif col == "contacts":
            ent = contacts_map.get(dom)
            sup_grade = str(ev[10]) if (ev and len(ev) > 10 and ev[10]) else "NONE"
            if not ent:
                gap_u = 1.0
                ttl_u = 1.0
            else:
                gap_u = {"NONE": 0.70, "DOCS_ONLY": 0.40, "BASIC": 0.20, "FULL": 0.10}.get(sup_grade, 0.50)
                age_h = _age_hours(ent.get("last_seen"), now_dt)
                ttl_u = 1.0 if age_h is None else clamp01(age_h / eff_ttl)

        elif col == "status":
            ent = status_map.get(dom)
            if not ent or not ent.get("url"):
                gap_u = 1.0 if (is_top_tier or lc_state == "ACTIVE_VERIFIED") else 0.70
                ttl_u = 1.0
            else:
                gap_u = 0.20
                age_h = _age_hours(ent.get("checked_at") or ent.get("probed_at"), now_dt)
                ttl_u = 0.5 if age_h is None else clamp01(age_h / eff_ttl)

        elif col == "rate_topup":
            r_flag = str(ev[5]) if (ev and len(ev) > 5 and ev[5]) else "NULL_RATE"
            min_top = ev[0] if (ev and len(ev) > 0) else None
            rf = rate_facts_map.get(dom)
            if rf and rf.get("min_topup_cny") is not None and min_top is None:
                min_top = rf["min_topup_cny"]
            needs_rate = r_flag in ("AMBIGUOUS_73", "NULL_RATE", "USD_FX_CONFLICT", "SUSPECTED_DEFAULT_73")
            needs_topup = min_top is None
            if needs_rate and needs_topup:
                gap_u = 1.0
            elif needs_rate or needs_topup:
                gap_u = 0.75
            elif r_flag == "CLAIMED":
                gap_u = 0.40
            else:
                gap_u = 0.10
            fetched_ts = ev[1] if (ev and len(ev) > 1) else None
            age_h = _age_hours(fetched_ts, now_dt)
            ttl_u = 0.8 if age_h is None else clamp01(age_h / eff_ttl)

        else:  # tail
            gap_u = {
                "DEGRADED": 1.0,
                "DISCOVERED": 0.90,
                "ISOLATED": 0.85,
                "ACTIVE_LIGHT": 0.60,
            }.get(lc_state, 0.15)
            age_h = _age_hours(st_ent.get("state_since"), now_dt)
            ttl_u = 0.8 if age_h is None else clamp01(age_h / eff_ttl)

        # Skip ultra-fresh already-complete stations unless demanded
        if skip_fresh_complete and demand_boost <= 0.0 and gap_u <= 0.20 and ttl_u < 0.25:
            continue

        # 5. backoff ∈ [0, 1]
        if col == "tail":
            backoff = clamp01(max(0, consec_fail - 10) / 40.0)
        elif lc_state == "FLAGGED":
            backoff = 1.0
        elif consec_fail <= 0:
            backoff = 0.0
        elif consec_fail == 1:
            backoff = 0.15
        elif consec_fail == 2:
            backoff = 0.35
        else:
            backoff = clamp01(consec_fail / 10.0)

        priority = compute_priority_score(
            heat=heat,
            model_coreness=coreness,
            gap_urgency=gap_u,
            ttl_urgency=ttl_u,
            unit_cost=unit_cost,
            backoff=backoff,
            demand_boost=demand_boost,
        )
        scored.append(
            {
                "domain": dom,
                "priority": priority,
                "state": lc_state,
                "rank": rank,
                "heat": round(heat, 3),
                "coreness": round(coreness, 3),
                "gap": round(gap_u, 3),
                "ttl": round(ttl_u, 3),
                "backoff": round(backoff, 3),
                "demand_boost": demand_boost,
                "demand_tier": demand_tier,
            }
        )

    scored.sort(key=lambda x: (-x["priority"], x["rank"] if x["rank"] is not None else 999_999, x["domain"]))
    return scored[:budget]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="RelayPrice Unified Priority Control Plane (Scheduler)")
    ap.add_argument("--plan", action="store_true", help="Plan prioritized batch for a single collector")
    ap.add_argument("--collector", choices=COLLECTORS, default="iframe", help="Target collector")
    ap.add_argument("--budget", type=int, default=300, help="Max stations to emit")
    ap.add_argument("--out-domains", type=Path, default=None, help="Write newline-delimited domains to this path")
    ap.add_argument("--demand-url", type=str, default="", help="Optional Worker internal enrich-queue URL")
    ap.add_argument("--dry-run-summary", action="store_true", help="Print per-collector top-10 queue & state distribution")
    args = ap.parse_args(argv)

    ctx = load_scheduler_context()
    demand_q = fetch_demand_queue(args.demand_url) if args.demand_url else {}

    if args.dry_run_summary:
        state_counts = ctx.get("state_counts") or dict(
            Counter(str(v.get("state") or "UNKNOWN") for v in ctx["states"].values())
        )
        summary: dict[str, Any] = {
            "generated_at": SS.to_iso_z(SS.now_utc()),
            "demand_tickets": len(demand_q),
            "state_distribution": state_counts,
            "collectors": {},
        }
        for col in COLLECTORS:
            top = plan_collector_queue(col, ctx, budget=10, demand_queue=demand_q)
            summary["collectors"][col] = [
                {
                    "domain": item["domain"],
                    "priority": item["priority"],
                    "state": item["state"],
                    "rank": item["rank"],
                    "gap": item["gap"],
                    "demand_boost": item["demand_boost"],
                }
                for item in top
            ]
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0

    if args.plan:
        planned = plan_collector_queue(args.collector, ctx, budget=args.budget, demand_queue=demand_q)
        if args.out_domains is not None:
            args.out_domains.parent.mkdir(parents=True, exist_ok=True)
            args.out_domains.write_text(
                "\n".join(item["domain"] for item in planned) + ("\n" if planned else ""),
                encoding="utf-8",
            )
        print(
            json.dumps(
                {
                    "collector": args.collector,
                    "budget": args.budget,
                    "selected": len(planned),
                    "demand_tickets": len(demand_q),
                    "out_domains": str(args.out_domains) if args.out_domains else None,
                    "top10": planned[:10],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    ap.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
