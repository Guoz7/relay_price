"""Stage 1: Deterministic candidate filtering, cluster deduplication, and objective scoring.

Governance redline: ZERO self-operated or partner-tier bias. Scoring and ranking
never read `isSelfOperated`, `partnerTier`, or `isAffiliatePartner`.
"""
from __future__ import annotations

import json
import statistics
from pathlib import Path
from typing import Any

from procurement.lib.loader import SnapshotBundle, load_frozen_bundle
from procurement.lib.manifest import sha256_file

ELIMINATION_PRIORITY: tuple[str, ...] = (
    "flagged_or_inactive",
    "missing_required_model",
    "unverified_or_disallowed_rate",
    "banned_channel_tag",
    "uptime_below_sla",
    "latency_above_sla",
    "domain_too_young",
    "support_below_min",
    "min_topup_too_high",
    "price_above_ceiling",
    "protocol_mismatch",
    "cluster_duplicate",
)

SUPPORT_RANK: dict[str, int] = {
    "FULL": 3,
    "BASIC": 2,
    "DOCS_ONLY": 1,
    "NONE": 0,
}

RATE_GRADE_SCORES: dict[str, float] = {
    "L-A": 15.0,
    "L-B": 11.0,
    "L-C": 6.0,
    "L-D": 0.0,
}

SUPPORT_GRADE_SCORES: dict[str, float] = {
    "FULL": 6.0,
    "BASIC": 4.0,
    "DOCS_ONLY": 2.0,
    "NONE": 0.0,
}

DEFAULT_USD_TO_CNY = 7.3
DEFAULT_ROUNDS_PER_DAY = 50
DEFAULT_IN_TOK_PER_ROUND = 2400
DEFAULT_OUT_TOK_PER_ROUND = 600
DEFAULT_CACHE_HIT_PCT = 50.0


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _to_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if num != num or num in (float("inf"), float("-inf")):
        return None
    return num


def _write_json_deterministic(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=False) + "\n",
        encoding="utf-8",
    )


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _extract_official_map(bundle: SnapshotBundle) -> dict[str, dict[str, Any]]:
    raw = bundle.official_prices or {}
    if isinstance(raw, dict) and isinstance(raw.get("models"), dict):
        return raw["models"]
    return raw if isinstance(raw, dict) else {}


def _resolve_official_cny_rates(
    official_entry: dict[str, Any] | None,
) -> tuple[float | None, float | None, float | None]:
    if not isinstance(official_entry, dict):
        return None, None, None
    in_cny = _to_float(official_entry.get("in_cny"))
    out_cny = _to_float(official_entry.get("out_cny"))
    cache_cny = _to_float(official_entry.get("cache_cny"))
    if in_cny is not None:
        return in_cny, out_cny if out_cny is not None else in_cny, cache_cny
    in_usd = _to_float(official_entry.get("in_usd"))
    out_usd = _to_float(official_entry.get("out_usd"))
    cache_usd = _to_float(official_entry.get("cache_usd"))
    if in_usd is not None:
        fx = _to_float(official_entry.get("fx_rate")) or DEFAULT_USD_TO_CNY
        return (
            round(in_usd * fx, 6),
            round((out_usd if out_usd is not None else in_usd) * fx, 6),
            round(cache_usd * fx, 6) if cache_usd is not None else None,
        )
    return None, None, None


def _compute_benchmark_monthly_cny(
    pi: float | None,
    po: float | None,
    pc: float | None,
    call_cny: float | None,
    kind: str | None,
    is_free: bool,
    fallback_monthly_cny: float | None,
    model_spec: dict[str, Any],
) -> float | None:
    """Compute standard 50-rounds/day monthly benchmark cost (matches `monthly_estimate_cny`)."""
    if is_free:
        return 0.0
    if fallback_monthly_cny is not None and fallback_monthly_cny >= 0:
        return round(fallback_monthly_cny, 4)
    if (kind or "token") == "call":
        if call_cny is not None and call_cny >= 0:
            return round(call_cny * 1500.0, 4)
        return None
    if pi is not None and pi >= 0:
        o_val = po if (po is not None and po >= 0) else pi
        has_cache = pc is not None and pc >= 0
        c_val = pc if has_cache else pi
        rounds = _to_float(model_spec.get("rounds_per_day")) or DEFAULT_ROUNDS_PER_DAY
        cache_pct = _to_float(model_spec.get("cache_hit_pct"))
        if cache_pct is None:
            cache_pct = DEFAULT_CACHE_HIT_PCT
        m_in = (max(1.0, rounds) * 30.0 * DEFAULT_IN_TOK_PER_ROUND) / 1_000_000.0
        m_out = (max(1.0, rounds) * 30.0 * DEFAULT_OUT_TOK_PER_ROUND) / 1_000_000.0
        hit = _clamp(cache_pct / 100.0, 0.0, 0.95) if has_cache else 0.0
        cost = m_in * ((1.0 - hit) * pi + hit * c_val) + m_out * o_val
        return round(max(0.01, cost), 4)
    return None


def _compute_workload_monthly_cny(
    pi: float | None,
    po: float | None,
    pc: float | None,
    call_cny: float | None,
    kind: str | None,
    is_free: bool,
    fallback_monthly_cny: float | None,
    model_spec: dict[str, Any],
) -> float | None:
    """Compute enterprise workload monthly spend from `monthly_input_m`/`monthly_output_m`/`monthly_cache_m` or benchmark."""
    if is_free:
        return 0.0

    in_mtok = _to_float(
        next(
            (
                model_spec.get(k)
                for k in ("monthly_input_m", "monthly_input_mtok", "input_mtok", "monthly_in_mtok")
                if model_spec.get(k) is not None
            ),
            None,
        )
    )
    out_mtok = _to_float(
        next(
            (
                model_spec.get(k)
                for k in ("monthly_output_m", "monthly_output_mtok", "output_mtok", "monthly_out_mtok")
                if model_spec.get(k) is not None
            ),
            None,
        )
    )
    cache_mtok = _to_float(
        next(
            (
                model_spec.get(k)
                for k in ("monthly_cache_m", "monthly_cache_mtok", "cache_mtok", "monthly_cache_read_mtok")
                if model_spec.get(k) is not None
            ),
            None,
        )
    )
    weight = _to_float(model_spec.get("monthly_weight") if model_spec.get("monthly_weight") is not None else model_spec.get("weight"))
    scale = weight if weight is not None and weight > 0 else 1.0

    if (kind or "token") == "call":
        if call_cny is not None and call_cny >= 0:
            calls = _to_float(model_spec.get("monthly_calls"))
            if calls is not None and calls > 0:
                return round(call_cny * calls, 4)
            if fallback_monthly_cny is not None and fallback_monthly_cny >= 0:
                return round(fallback_monthly_cny * scale, 4)
            return round(call_cny * 1500.0 * scale, 4)
        if fallback_monthly_cny is not None and fallback_monthly_cny >= 0:
            return round(fallback_monthly_cny * scale, 4)
        return None

    if pi is not None and pi >= 0:
        o_val = po if (po is not None and po >= 0) else pi
        has_cache = pc is not None and pc >= 0
        c_val = pc if has_cache else pi
        if in_mtok is not None or out_mtok is not None:
            m_in = max(0.0, in_mtok or 0.0)
            m_out = max(0.0, out_mtok or 0.0)
            m_cache = max(0.0, cache_mtok or 0.0)
            cost = m_in * pi + m_out * o_val + m_cache * c_val
            return round(cost, 4)

    bench = _compute_benchmark_monthly_cny(pi, po, pc, call_cny, kind, is_free, fallback_monthly_cny, model_spec)
    if bench is not None:
        return round(bench * scale, 4)
    return None


def _is_quote_priced(quote: dict[str, Any]) -> bool:
    if quote.get("is_free"):
        return True
    return any(
        _to_float(quote.get(k)) is not None
        for k in ("input_cny", "output_cny", "call_cny", "monthly_cny")
    )


def _quote_hits_banned(quote: dict[str, Any], banned_tags: set[str]) -> bool:
    q_tags = {str(t).strip() for t in (quote.get("channel_tags") or []) if str(t).strip()}
    if q_tags & banned_tags:
        return True
    if "welfare_free" in banned_tags and (
        str(quote.get("lane") or "").strip().lower() == "welfare" or bool(quote.get("is_free"))
    ):
        return True
    return False


def _quote_fits_model_ceiling(
    quote: dict[str, Any],
    bench_monthly: float | None,
    model_spec: dict[str, Any],
) -> tuple[bool, str | None]:
    max_in = _to_float(model_spec.get("max_input_cny"))
    max_out = _to_float(model_spec.get("max_output_cny"))
    max_mon = _to_float(model_spec.get("max_monthly_cny"))
    max_call = _to_float(model_spec.get("max_call_cny"))

    q_in = _to_float(quote.get("input_cny"))
    q_out = _to_float(quote.get("output_cny"))
    q_call = _to_float(quote.get("call_cny"))

    if max_in is not None and q_in is not None and q_in > max_in:
        return False, f"input_cny {q_in} > max_input_cny {max_in}"
    if max_out is not None and q_out is not None and q_out > max_out:
        return False, f"output_cny {q_out} > max_output_cny {max_out}"
    if max_call is not None and q_call is not None and q_call > max_call:
        return False, f"call_cny {q_call} > max_call_cny {max_call}"
    if max_mon is not None and bench_monthly is not None and bench_monthly > max_mon:
        return False, f"monthly_cny {bench_monthly} > max_monthly_cny {max_mon}"
    return True, None


def _select_best_quote(
    quotes: list[dict[str, Any]],
    model_spec: dict[str, Any],
    banned_tags: set[str],
) -> tuple[dict[str, Any] | None, float | None, str | None]:
    """Return `(best_quote, workload_monthly_cny, ceiling_failure_reason)` among usable quotes."""
    usable = [q for q in quotes if _is_quote_priced(q) and not _quote_hits_banned(q, banned_tags)]
    if not usable:
        usable = [q for q in quotes if _is_quote_priced(q)]
    if not usable:
        return None, None, "no priced quote"

    scored_candidates: list[tuple[tuple[Any, ...], dict[str, Any], float | None]] = []
    first_ceiling_reason: str | None = None

    for q in usable:
        bench = _compute_benchmark_monthly_cny(
            pi=_to_float(q.get("input_cny")),
            po=_to_float(q.get("output_cny")),
            pc=_to_float(q.get("cache_cny")),
            call_cny=_to_float(q.get("call_cny")),
            kind=q.get("kind"),
            is_free=bool(q.get("is_free")),
            fallback_monthly_cny=_to_float(q.get("monthly_cny")),
            model_spec=model_spec,
        )
        fits, reason = _quote_fits_model_ceiling(q, bench, model_spec)
        if not fits:
            if first_ceiling_reason is None:
                first_ceiling_reason = reason
            continue
        est = _compute_workload_monthly_cny(
            pi=_to_float(q.get("input_cny")),
            po=_to_float(q.get("output_cny")),
            pc=_to_float(q.get("cache_cny")),
            call_cny=_to_float(q.get("call_cny")),
            kind=q.get("kind"),
            is_free=bool(q.get("is_free")),
            fallback_monthly_cny=_to_float(q.get("monthly_cny")),
            model_spec=model_spec,
        )
        lane_rank = 0 if str(q.get("lane") or "standard") == "standard" else 1
        def_rank = 0 if q.get("default_group_available") is not False else 1
        cost_key = est if est is not None else float("inf")
        grp_name = str(q.get("group_name") or "")
        scored_candidates.append(((cost_key, lane_rank, def_rank, grp_name), q, est))

    if not scored_candidates:
        return None, None, first_ceiling_reason or "exceeds model ceiling"

    scored_candidates.sort(key=lambda item: item[0])
    _, best_q, best_est = scored_candidates[0]
    return best_q, best_est, None


def _collect_required_protocols(rfq_norm: dict[str, Any]) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()

    def _add(raw: Any) -> None:
        if isinstance(raw, str):
            items = [raw]
        elif isinstance(raw, (list, tuple, set)):
            items = list(raw)
        else:
            return
        for item in items:
            p = str(item or "").strip().lower()
            if p and p not in seen:
                seen.add(p)
                found.append(p)

    _add(rfq_norm.get("protocols"))
    _add((rfq_norm.get("sla") or {}).get("required_protocols"))
    _add((rfq_norm.get("compliance") or {}).get("required_protocols"))
    for m in rfq_norm.get("models") or []:
        if isinstance(m, dict) and m.get("required", True):
            _add(m.get("protocols"))
            _add(m.get("required_protocols"))
            _add(m.get("required_protocol"))
    return found


def _extract_positive_hike_pct(change: dict[str, Any]) -> float | None:
    if not isinstance(change, dict):
        return None
    ctype = str(change.get("type") or change.get("change_type") or "").strip().lower()
    if ctype in ("removed", "down"):
        return None

    for key in ("pct_delta", "pct_change", "hike_pct"):
        val = _to_float(change.get(key))
        if val is not None and val > 0:
            return val

    pairs: list[tuple[float | None, float | None]] = [
        (_to_float(change.get("old_in_cny")), _to_float(change.get("new_in_cny"))),
        (_to_float(change.get("old_out_cny")), _to_float(change.get("new_out_cny"))),
    ]

    old_tuple = change.get("old")
    new_tuple = change.get("new")
    if isinstance(old_tuple, (list, tuple)) and isinstance(new_tuple, (list, tuple)):
        for idx in (1, 2, 3):
            if len(old_tuple) > idx and len(new_tuple) > idx:
                pairs.append((_to_float(old_tuple[idx]), _to_float(new_tuple[idx])))

    max_hike: float | None = None
    for old_v, new_v in pairs:
        if old_v is not None and new_v is not None and old_v > 0 and new_v > old_v:
            pct = ((new_v - old_v) / old_v) * 100.0
            if max_hike is None or pct > max_hike:
                max_hike = pct
    return round(max_hike, 2) if max_hike is not None else None


def _analyze_volatility(station: dict[str, Any], max_hike_pct_limit: float) -> dict[str, Any]:
    changes = station.get("changes_30d") or []
    config_changes = station.get("config_changes") or []

    hikes: list[float] = []
    for ch in changes:
        pct = _extract_positive_hike_pct(ch)
        if pct is not None:
            hikes.append(pct)

    max_hike = max(hikes) if hikes else 0.0
    hike_count = len(hikes)
    cfg_count = len(config_changes)
    exceeded = max_hike > max_hike_pct_limit

    penalty = 0.0
    if exceeded:
        penalty -= 10.0 + min(10.0, (max_hike - max_hike_pct_limit) * 0.2)
    penalty -= min(4.5, hike_count * 1.5)

    if cfg_count >= 10:
        penalty -= 5.0
    elif cfg_count >= 5:
        penalty -= 3.0
    elif cfg_count >= 2:
        penalty -= 1.0

    penalty = round(max(-25.0, penalty), 4)
    return {
        "hike_count_30d": hike_count,
        "max_hike_30d_pct": round(max_hike, 2),
        "config_change_count_30d": cfg_count,
        "exceeded_hike_threshold": exceeded,
        "volatility_penalty": penalty,
    }


def _compute_enterprise_score(
    station: dict[str, Any],
    selected_quotes: dict[str, dict[str, Any]],
    official_monthly_by_model: dict[str, float | None],
    peer_median_by_model: dict[str, float | None],
    rfq_models: list[dict[str, Any]],
    max_hike_pct_limit: float,
) -> tuple[float, dict[str, float], dict[str, Any]]:
    # 1. Price score (0..30)
    ratios: list[float] = []
    for m in rfq_models:
        slug = str(m.get("slug") or "").strip()
        sq = selected_quotes.get(slug)
        if not sq:
            continue
        est = _to_float(sq.get("est_monthly_cny"))
        ref = official_monthly_by_model.get(slug)
        if ref is None or ref <= 0:
            ref = peer_median_by_model.get(slug)
        if est is not None and ref is not None and ref > 0:
            ratios.append(est / ref)

    if not ratios:
        price_score = 15.0
    else:
        avg_ratio = sum(ratios) / len(ratios)
        if avg_ratio <= 0:
            price_score = 15.0
        else:
            price_score = 30.0 * _clamp(1.0 - (avg_ratio - 0.15) / 1.85, 0.0, 1.0)

    # 2. Stability score (0..25): uptime30d (0..18) + latency median_ms (0..7)
    uptime = _to_float(station.get("uptime30d"))
    uptime_pts = 18.0 * _clamp((uptime - 80.0) / 20.0, 0.0, 1.0) if uptime is not None else 5.0
    median_ms = _to_float(station.get("median_ms"))
    if median_ms is not None and median_ms > 0:
        latency_pts = 7.0 * _clamp(1.0 - (median_ms - 150.0) / 2850.0, 0.0, 1.0)
    else:
        latency_pts = 3.5
    stability_score = uptime_pts + latency_pts

    # 3. Evidence score (0..25): rate_grade (15) + support_grade (6) + verif/docs/pay (4)
    rate_grade = str(station.get("rate_grade") or "L-D").strip()
    support_grade = str(station.get("support_grade") or "NONE").strip().upper()
    verif_level = str(station.get("verif_level") or "L0").strip()
    deep = station.get("deep") if isinstance(station.get("deep"), dict) else {}

    rate_pts = RATE_GRADE_SCORES.get(rate_grade, 0.0)
    support_pts = SUPPORT_GRADE_SCORES.get(support_grade, 0.0)
    extra_ev_pts = 0.0
    if verif_level in ("L2+", "L4+"):
        extra_ev_pts += 2.0
    elif verif_level == "L1":
        extra_ev_pts += 1.0
    if deep.get("doc_url") or station.get("support_summary"):
        extra_ev_pts += 1.0
    if station.get("pay_methods"):
        extra_ev_pts += 1.0
    evidence_score = rate_pts + support_pts + extra_ev_pts

    # 4. Infra score (0..20): TLS (8) + domain age (7) + traffic rank (5)
    infra = station.get("infra") if isinstance(station.get("infra"), dict) else {}
    tls_valid = infra.get("tlsValid")
    tls_days = _to_float(infra.get("tlsDays"))
    if tls_valid is True:
        tls_pts = 5.0
        if tls_days is not None and tls_days >= 30:
            tls_pts += 3.0
        elif tls_days is not None and tls_days >= 7:
            tls_pts += 1.5
    elif tls_valid is False:
        tls_pts = 0.0
    else:
        tls_pts = 2.0

    age_days = _to_float(station.get("domain_age_days")) or 0.0
    age_pts = 7.0 * _clamp(age_days / 730.0, 0.0, 1.0)

    rank = _to_float(station.get("traffic_rank"))
    if rank is not None and rank > 0:
        if rank <= 50_000:
            traffic_pts = 5.0
        elif rank <= 200_000:
            traffic_pts = 4.0
        elif rank <= 1_000_000:
            traffic_pts = 2.5
        else:
            traffic_pts = 1.0
    else:
        traffic_pts = 0.0
    infra_score = tls_pts + age_pts + traffic_pts

    # 5. Volatility penalty (-25..0)
    vol = _analyze_volatility(station, max_hike_pct_limit)
    vol_penalty = vol["volatility_penalty"]

    total = round(
        _clamp(price_score + stability_score + evidence_score + infra_score + vol_penalty, 0.0, 100.0),
        4,
    )
    breakdown = {
        "price_score": round(price_score, 4),
        "stability_score": round(stability_score, 4),
        "evidence_score": round(evidence_score, 4),
        "infra_score": round(infra_score, 4),
        "volatility_penalty": round(vol_penalty, 4),
    }
    return total, breakdown, vol


def _build_quotes_index(bundle: SnapshotBundle) -> dict[str, dict[str, list[dict[str, Any]]]]:
    """Index `market_quotes` by `(model_slug, domain_lower)` for O(1) lookup."""
    index: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for slug, rows in (bundle.market_quotes or {}).items():
        by_dom: dict[str, list[dict[str, Any]]] = {}
        for row in rows or []:
            dom = str(row.get("domain") or "").strip().lower()
            if not dom:
                continue
            by_dom.setdefault(dom, []).append(row)
        index[slug] = by_dom
    return index


def _render_shortlist_markdown(payload: dict[str, Any]) -> str:
    lines: list[str] = [
        f"# Stage 1 供应商初筛与同源去重简报 — {payload['run_id']}",
        "",
        f"- **数据版本**: `{payload['data_version']}`",
        f"- **初始候选池**: {payload['input_pool_size']} 家",
        f"- **入围候选数**: {payload['shortlist_count']} 家",
        f"- **总淘汰数**: {payload['input_pool_size'] - payload['shortlist_count']} 家",
        f"- **会计恒等式校验**: `{'PASS' if sum(payload['elimination_summary'].values()) + payload['shortlist_count'] == payload['input_pool_size'] else 'FAIL'}`",
        "",
        "## 1. 确定性淘汰漏斗统计",
        "",
        "| 优先级 | 淘汰原因 (`reason_code`) | 数量 | 占比 |",
        "|---:|---|---:|---:|",
    ]
    pool = max(1, payload["input_pool_size"])
    for idx, code in enumerate(ELIMINATION_PRIORITY, start=1):
        cnt = payload["elimination_summary"].get(code, 0)
        pct = f"{(cnt / pool) * 100:.1f}%"
        lines.append(f"| {idx} | `{code}` | {cnt} | {pct} |")

    lines.extend(
        [
            "",
            "## 2. 入围候选对比（按企业综合分降序，零自营加权）",
            "",
            "| 排名 | 域名 | 综合分 | 汇率等级 | 客服 | 30日在线率 | 估算月费(¥) | 较官网省 | 关联簇 | 渠道标签 |",
            "|---:|---|---:|---|---|---:|---:|---:|---|---|",
        ]
    )
    for c in payload["candidates"]:
        uptime_s = f"{c['uptime30d']:.1f}%" if c.get("uptime30d") is not None else "N/A"
        mon_s = f"¥{c['total_est_monthly_cny']:.2f}" if c.get("total_est_monthly_cny") is not None else "N/A"
        sav_s = f"{c['savings_vs_official_pct']:.1f}%" if c.get("savings_vs_official_pct") is not None else "N/A"
        cl_s = c.get("owner_cluster_id") or "-"
        tags_s = ", ".join(c.get("channel_tags") or []) or "-"
        lines.append(
            f"| {c['rank']} | `{c['domain']}` | {c['enterprise_score']:.2f} | "
            f"{c['rate_grade']} | {c['support_grade']} | {uptime_s} | {mon_s} | {sav_s} | `{cl_s}` | {tags_s} |"
        )
    if not payload["candidates"]:
        lines.append("| - | *无满足全部硬门槛的候选站点* | - | - | - | - | - | - | - | - |")
    lines.append("")
    return "\n".join(lines)


def run_stage1(run_dir: Path, replay: bool = False) -> dict[str, Any]:
    """Run deterministic Stage 1 filtering, cluster dedup, and enterprise scoring."""
    run_path = Path(run_dir)
    bundle = load_frozen_bundle(run_path)

    rfq_spec_path = run_path / "stage-0" / "rfq-spec.json"
    rfq_norm = _read_json(rfq_spec_path)
    report_path = run_path / "stage-0" / "spec-validation-report.json"
    run_id = run_path.name
    if report_path.exists():
        report = _read_json(report_path)
        run_id = str(report.get("run_id") or run_id)

    rfq_models = [m for m in (rfq_norm.get("models") or []) if isinstance(m, dict) and m.get("slug")]
    required_models = [m for m in rfq_models if m.get("required", True)]
    budget = rfq_norm.get("budget") or {}
    sla = rfq_norm.get("sla") or {}
    compliance = rfq_norm.get("compliance") or {}

    allowed_rate_grades = set(compliance.get("allowed_rate_grades") or ["L-A", "L-B", "L-C"])
    banned_tags = set(compliance.get("banned_channel_tags") or [])
    min_uptime = _to_float(sla.get("min_uptime30d"))
    max_median_ms = _to_float(sla.get("max_median_ms"))
    min_age = _to_float(compliance.get("min_domain_age_days"))
    min_support = str(compliance.get("min_support_grade") or "NONE").strip().upper()
    max_min_topup = _to_float(compliance.get("max_min_topup_cny"))
    monthly_cap_cny = _to_float(budget.get("monthly_cap_cny"))
    max_hike_limit = _to_float(compliance.get("max_price_hike_30d_pct"))
    if max_hike_limit is None:
        max_hike_limit = 30.0
    required_protocols = _collect_required_protocols(rfq_norm)

    quotes_index = _build_quotes_index(bundle)
    official_map = _extract_official_map(bundle)
    official_monthly_by_model: dict[str, float | None] = {}
    for m in rfq_models:
        slug = str(m["slug"]).strip()
        off_in, off_out, off_cache = _resolve_official_cny_rates(official_map.get(slug))
        official_monthly_by_model[slug] = _compute_workload_monthly_cny(
            pi=off_in,
            po=off_out,
            pc=off_cache,
            call_cny=None,
            kind="token",
            is_free=False,
            fallback_monthly_cny=None,
            model_spec=m,
        )

    by_reason: dict[str, list[dict[str, Any]]] = {code: [] for code in ELIMINATION_PRIORITY}

    def _eliminate(domain: str, station: dict[str, Any], code: str, detail: str) -> None:
        by_reason[code].append(
            {
                "domain": domain,
                "name": str(station.get("name") or domain),
                "reason_code": code,
                "detail": detail,
            }
        )

    passing_records: list[dict[str, Any]] = []

    for dom_key in sorted(bundle.stations.keys(), key=lambda k: str(bundle.stations[k].get("domain") or k).lower()):
        station = bundle.stations[dom_key]
        domain = str(station.get("domain") or dom_key).strip()
        dom_lower = domain.lower()

        # Rule 1: flagged_or_inactive
        is_flagged = bool(station.get("is_flagged"))
        status = str(station.get("status") or "").strip().lower()
        if is_flagged or status != "active":
            _eliminate(
                domain,
                station,
                "flagged_or_inactive",
                f"is_flagged={is_flagged}, status={station.get('status')!r}",
            )
            continue

        # Rule 2: missing_required_model
        missing_slugs: list[str] = []
        raw_quotes_by_slug: dict[str, list[dict[str, Any]]] = {}
        for m in required_models:
            slug = str(m["slug"]).strip()
            dom_quotes = [q for q in quotes_index.get(slug, {}).get(dom_lower, []) if _is_quote_priced(q)]
            if not dom_quotes:
                missing_slugs.append(slug)
            else:
                raw_quotes_by_slug[slug] = dom_quotes
        if missing_slugs:
            _eliminate(
                domain,
                station,
                "missing_required_model",
                f"Missing required model quotes: {', '.join(missing_slugs)}",
            )
            continue

        # Rule 3: unverified_or_disallowed_rate
        rate_grade = str(station.get("rate_grade") or "L-D").strip()
        if rate_grade not in allowed_rate_grades:
            _eliminate(
                domain,
                station,
                "unverified_or_disallowed_rate",
                f"rate_grade={rate_grade} not in allowed {sorted(allowed_rate_grades)}",
            )
            continue

        # Rule 4: banned_channel_tag
        station_tags = {str(t).strip() for t in (station.get("channel_tags") or []) if str(t).strip()}
        hit_station_tags = sorted(station_tags & banned_tags)
        if hit_station_tags:
            _eliminate(
                domain,
                station,
                "banned_channel_tag",
                f"Station channel_tags hit banned: {', '.join(hit_station_tags)}",
            )
            continue
        banned_only_models: list[str] = []
        for m in required_models:
            slug = str(m["slug"]).strip()
            dom_quotes = raw_quotes_by_slug[slug]
            if all(_quote_hits_banned(q, banned_tags) for q in dom_quotes):
                banned_only_models.append(slug)
        if banned_only_models:
            _eliminate(
                domain,
                station,
                "banned_channel_tag",
                f"Only banned channel quotes for models: {', '.join(banned_only_models)}",
            )
            continue

        # Rule 5: uptime_below_sla
        uptime = _to_float(station.get("uptime30d"))
        if min_uptime is not None and (uptime is None or uptime < min_uptime):
            _eliminate(
                domain,
                station,
                "uptime_below_sla",
                f"uptime30d={uptime} < min_uptime30d={min_uptime}",
            )
            continue

        # Rule 5b: latency_above_sla
        median_ms = _to_float(station.get("median_ms"))
        if max_median_ms is not None and max_median_ms > 0 and median_ms is not None and median_ms > max_median_ms:
            _eliminate(
                domain,
                station,
                "latency_above_sla",
                f"median_ms={median_ms} > max_median_ms={max_median_ms}",
            )
            continue

        # Rule 6: domain_too_young
        age_days = _to_float(station.get("domain_age_days"))
        if min_age is not None and (age_days is None or age_days < min_age):
            _eliminate(
                domain,
                station,
                "domain_too_young",
                f"domain_age_days={age_days} < min_domain_age_days={min_age}",
            )
            continue

        # Rule 7: support_below_min
        cur_support = str(station.get("support_grade") or "NONE").strip().upper()
        if SUPPORT_RANK.get(cur_support, 0) < SUPPORT_RANK.get(min_support, 0):
            _eliminate(
                domain,
                station,
                "support_below_min",
                f"support_grade={cur_support} < min_support_grade={min_support}",
            )
            continue

        # Rule 8: min_topup_too_high
        min_topup = _to_float(station.get("min_topup_cny"))
        if max_min_topup is not None and min_topup is not None and min_topup > max_min_topup:
            _eliminate(
                domain,
                station,
                "min_topup_too_high",
                f"min_topup_cny={min_topup} > max_min_topup_cny={max_min_topup}",
            )
            continue

        # Rule 9: price_above_ceiling
        selected_quotes: dict[str, dict[str, Any]] = {}
        ceiling_error: str | None = None
        total_req_monthly = 0.0
        has_any_req_monthly = False

        for m in rfq_models:
            slug = str(m["slug"]).strip()
            is_req = bool(m.get("required", True))
            dom_quotes = raw_quotes_by_slug.get(slug) or [
                q for q in quotes_index.get(slug, {}).get(dom_lower, []) if _is_quote_priced(q)
            ]
            if not dom_quotes:
                continue
            best_q, best_est, fail_reason = _select_best_quote(dom_quotes, m, banned_tags)
            if best_q is None:
                if is_req:
                    ceiling_error = f"{slug}: {fail_reason}"
                    break
                continue
            off_mon = official_monthly_by_model.get(slug)
            disc_pct: float | None = None
            if best_est is not None and off_mon is not None and off_mon > 0:
                disc_pct = round((1.0 - best_est / off_mon) * 100.0, 2)
            selected_quotes[slug] = {
                "group_name": best_q.get("group_name"),
                "group_ratio": best_q.get("group_ratio"),
                "lane": best_q.get("lane"),
                "kind": best_q.get("kind"),
                "input_cny": best_q.get("input_cny"),
                "output_cny": best_q.get("output_cny"),
                "cache_cny": best_q.get("cache_cny"),
                "call_cny": best_q.get("call_cny"),
                "est_monthly_cny": best_est,
                "official_monthly_cny": off_mon,
                "discount_vs_official_pct": disc_pct,
                "raw_model_name": best_q.get("raw_model_name"),
                "raw_model_alias_mismatch": bool(best_q.get("raw_model_alias_mismatch")),
                "default_group_available": best_q.get("default_group_available"),
                "protocols": list(best_q.get("protocols") or []),
            }
            if is_req and best_est is not None:
                total_req_monthly += best_est
                has_any_req_monthly = True

        if ceiling_error is not None:
            _eliminate(domain, station, "price_above_ceiling", ceiling_error)
            continue

        if monthly_cap_cny is not None and monthly_cap_cny > 0 and has_any_req_monthly:
            if total_req_monthly > monthly_cap_cny:
                _eliminate(
                    domain,
                    station,
                    "price_above_ceiling",
                    f"total_est_monthly_cny {round(total_req_monthly, 2)} > budget.monthly_cap_cny {monthly_cap_cny}",
                )
                continue

        # Rule 10: protocol_mismatch
        infra = station.get("infra") if isinstance(station.get("infra"), dict) else {}
        infra_protos = infra.get("protocols")
        unsupported_protos: list[str] = []
        for proto in required_protocols:
            if isinstance(infra_protos, dict):
                if infra_protos.get(proto) is False:
                    unsupported_protos.append(proto)
            elif isinstance(infra_protos, list) and len(infra_protos) > 0:
                norm_list = {str(p).strip().lower() for p in infra_protos}
                if proto not in norm_list:
                    unsupported_protos.append(proto)
        if unsupported_protos:
            _eliminate(
                domain,
                station,
                "protocol_mismatch",
                f"infra.protocols explicitly lacks required protocol(s): {', '.join(unsupported_protos)}",
            )
            continue

        passing_records.append(
            {
                "domain": domain,
                "station": station,
                "selected_quotes": selected_quotes,
            }
        )

    # Compute peer median monthly costs across passing stations (rules 1..10)
    peer_median_by_model: dict[str, float | None] = {}
    for m in rfq_models:
        slug = str(m["slug"]).strip()
        vals = [
            _to_float(rec["selected_quotes"][slug].get("est_monthly_cny"))
            for rec in passing_records
            if slug in rec["selected_quotes"]
        ]
        clean_vals = [v for v in vals if v is not None and v >= 0]
        peer_median_by_model[slug] = statistics.median(clean_vals) if clean_vals else None

    # Score every passing station
    scored_records: list[dict[str, Any]] = []
    for rec in passing_records:
        station = rec["station"]
        selected_quotes = rec["selected_quotes"]
        ent_score, breakdown, vol = _compute_enterprise_score(
            station=station,
            selected_quotes=selected_quotes,
            official_monthly_by_model=official_monthly_by_model,
            peer_median_by_model=peer_median_by_model,
            rfq_models=rfq_models,
            max_hike_pct_limit=max_hike_limit,
        )

        total_est = sum(
            _to_float(q.get("est_monthly_cny")) or 0.0
            for q in selected_quotes.values()
            if _to_float(q.get("est_monthly_cny")) is not None
        )
        has_est = any(_to_float(q.get("est_monthly_cny")) is not None for q in selected_quotes.values())
        total_off = sum(
            _to_float(q.get("official_monthly_cny")) or 0.0
            for q in selected_quotes.values()
            if _to_float(q.get("official_monthly_cny")) is not None
        )
        has_off = any(_to_float(q.get("official_monthly_cny")) is not None for q in selected_quotes.values())

        savings_pct: float | None = None
        if has_est and has_off and total_off > 0:
            savings_pct = round((1.0 - total_est / total_off) * 100.0, 2)

        infra = station.get("infra") if isinstance(station.get("infra"), dict) else {}
        scored_records.append(
            {
                "domain": rec["domain"],
                "name": str(station.get("name") or rec["domain"]),
                "enterprise_score": ent_score,
                "score_breakdown": breakdown,
                "rate_grade": str(station.get("rate_grade") or "L-D"),
                "rate_flag": station.get("rate_flag"),
                "rate_extracted": station.get("rate_extracted"),
                "topup_price": station.get("topup_price"),
                "min_topup_cny": station.get("min_topup_cny"),
                "support_grade": str(station.get("support_grade") or "NONE").upper(),
                "verif_level": station.get("verif_level"),
                "uptime30d": station.get("uptime30d"),
                "median_ms": station.get("median_ms"),
                "domain_age_days": station.get("domain_age_days"),
                "traffic_rank": station.get("traffic_rank"),
                "channel_tags": list(station.get("channel_tags") or []),
                "owner_cluster_id": station.get("owner_cluster_id") or None,
                "cluster_size": int(station.get("cluster_size") or 1),
                "cluster_peers": list(station.get("cluster_peers") or []),
                "infra": {
                    "ip": infra.get("ip"),
                    "asn": infra.get("asn"),
                    "asnOrg": infra.get("asnOrg"),
                    "cdn": infra.get("cdn"),
                    "isCdn": infra.get("isCdn"),
                    "country": infra.get("country"),
                    "server": infra.get("server"),
                    "tlsValid": infra.get("tlsValid"),
                    "tlsDays": infra.get("tlsDays"),
                    "protocols": infra.get("protocols") or {},
                },
                "selected_quotes": selected_quotes,
                "total_est_monthly_cny": round(total_est, 4) if has_est else None,
                "total_official_monthly_cny": round(total_off, 4) if has_off else None,
                "savings_vs_official_pct": savings_pct,
                "volatility_summary": {
                    "hike_count_30d": vol["hike_count_30d"],
                    "max_hike_30d_pct": vol["max_hike_30d_pct"],
                    "config_change_count_30d": vol["config_change_count_30d"],
                    "exceeded_hike_threshold": vol["exceeded_hike_threshold"],
                },
            }
        )

    # Rule 11: cluster_duplicate (keep highest (-enterprise_score, domain) per non-empty owner_cluster_id)
    clustered: dict[str, list[dict[str, Any]]] = {}
    surviving: list[dict[str, Any]] = []
    for item in scored_records:
        cid = item.get("owner_cluster_id")
        if cid:
            clustered.setdefault(str(cid), []).append(item)
        else:
            surviving.append(item)

    for cid in sorted(clustered.keys()):
        members = sorted(clustered[cid], key=lambda x: (-x["enterprise_score"], x["domain"].lower()))
        keeper = members[0]
        surviving.append(keeper)
        for dup in members[1:]:
            by_reason["cluster_duplicate"].append(
                {
                    "domain": dup["domain"],
                    "name": dup["name"],
                    "reason_code": "cluster_duplicate",
                    "detail": (
                        f"Duplicate in cluster {cid}; kept {keeper['domain']} "
                        f"(score {keeper['enterprise_score']:.4f} >= {dup['enterprise_score']:.4f})"
                    ),
                    "owner_cluster_id": cid,
                    "kept_domain": keeper["domain"],
                }
            )

    # Sort surviving candidates deterministically: (-enterprise_score, domain)
    surviving.sort(key=lambda x: (-x["enterprise_score"], x["domain"].lower()))
    for idx, item in enumerate(surviving, start=1):
        item["rank"] = idx

    for code in ELIMINATION_PRIORITY:
        by_reason[code].sort(key=lambda x: x["domain"].lower())

    elimination_summary = {code: len(by_reason[code]) for code in ELIMINATION_PRIORITY}
    input_pool_size = len(bundle.stations)
    shortlist_count = len(surviving)
    assert sum(elimination_summary.values()) + shortlist_count == input_pool_size, (
        "Stage 1 accounting identity violated"
    )

    zero_candidate_guidance: list[str] = []
    if shortlist_count == 0 and input_pool_size > 0:
        ranked_reasons = sorted(elimination_summary.items(), key=lambda kv: (-kv[1], kv[0]))
        top_reasons = [f"{code}({cnt})" for code, cnt in ranked_reasons[:3] if cnt > 0]
        zero_candidate_guidance.append(
            f"当前条件下候选池为空（主要淘汰项：{', '.join(top_reasons)}）。"
        )
        if elimination_summary.get("unverified_or_disallowed_rate", 0) > 0 and "L-B" not in allowed_rate_grades:
            zero_candidate_guidance.append("建议放宽 compliance.allowed_rate_grades 至 ['L-A', 'L-B']（本地快照默认含 L-B，L-A 需实测/Bill X-Ray 补录）。")
        if elimination_summary.get("missing_required_model", 0) > input_pool_size * 0.7:
            zero_candidate_guidance.append("建议核对必需模型 slug 是否仅极少站支持，或将非核心模型改为 required: false / fallback。")
        if elimination_summary.get("latency_above_sla", 0) > 0:
            zero_candidate_guidance.append(f"建议适当放宽 sla.max_median_ms（当前 {max_median_ms}ms）。")

    candidate_payload: dict[str, Any] = {
        "schema_version": "1.1",
        "run_id": run_id,
        "data_version": bundle.data_version,
        "input_pool_size": input_pool_size,
        "shortlist_count": shortlist_count,
        "elimination_summary": elimination_summary,
        "zero_candidate_guidance": zero_candidate_guidance,
        "candidates": surviving,
    }

    stage1_dir = run_path / "stage-1"
    stage1_dir.mkdir(parents=True, exist_ok=True)
    candidate_list_path = stage1_dir / "candidate-list.json"

    if replay:
        replay_path = stage1_dir / "replay-candidate-list.json"
        _write_json_deterministic(replay_path, candidate_payload)
        replay_sha = sha256_file(replay_path)
        orig_sha = sha256_file(candidate_list_path) if candidate_list_path.exists() else None
        sha_match = orig_sha is not None and orig_sha == replay_sha
        return {
            "run_id": run_id,
            "replay": True,
            "input_pool_size": input_pool_size,
            "shortlist_count": shortlist_count,
            "elimination_summary": elimination_summary,
            "original_candidate_list_path": str(candidate_list_path),
            "replay_candidate_list_path": str(replay_path),
            "original_sha256": orig_sha,
            "replay_sha256": replay_sha,
            "sha256_match": sha_match,
        }

    _write_json_deterministic(candidate_list_path, candidate_payload)

    eliminated_payload = {
        "schema_version": "1.1",
        "run_id": run_id,
        "data_version": bundle.data_version,
        "input_pool_size": input_pool_size,
        "eliminated_count": input_pool_size - shortlist_count,
        "elimination_summary": elimination_summary,
        "by_reason": by_reason,
    }
    eliminated_path = stage1_dir / "eliminated-list.json"
    _write_json_deterministic(eliminated_path, eliminated_payload)

    report_md_path = stage1_dir / "shortlist-report.md"
    report_md_path.write_text(_render_shortlist_markdown(candidate_payload), encoding="utf-8")

    return {
        "run_id": run_id,
        "replay": False,
        "data_version": bundle.data_version,
        "input_pool_size": input_pool_size,
        "shortlist_count": shortlist_count,
        "elimination_summary": elimination_summary,
        "candidate_list_path": str(candidate_list_path),
        "eliminated_list_path": str(eliminated_path),
        "shortlist_report_path": str(report_md_path),
        "candidate_list_sha256": sha256_file(candidate_list_path),
    }
