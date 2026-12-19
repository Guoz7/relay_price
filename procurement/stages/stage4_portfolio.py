"""Stage 4 heterogeneous portfolio builder, TCO calculator, channel manifest & decision pack."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from procurement.lib.economics import DIMENSIONS, WEIGHTS, route_metrics, stress_case
from procurement.lib.routes import complete, identity, route_id, route_key
from procurement.lib.gate import check_gate, write_gate_template
from procurement.lib.loader import SnapshotBundle, load_frozen_bundle
from procurement.stages.stage1_shortlist import _extract_build_version
from procurement.stages.stage3_benchmark import read_json, utc_now_iso, write_redacted_json, refresh_acceptance_summary

DEFAULT_USD_TO_CNY = 7.25
PRIMARY_TRAFFIC_SHARE = 0.85
BACKUP_TRAFFIC_SHARE = 0.15


def secret_placeholder_for_domain(domain: str) -> str:
    """Return environment-variable placeholder string for a station API key (never a real key)."""
    token = re.sub(r"[^A-Z0-9]+", "_", domain.strip().upper()).strip("_") or "STATION"
    return f"${{SECRET_KEY_{token}}}"


def check_heterogeneity(primary_station: dict[str, Any], candidate_station: dict[str, Any]) -> dict[str, Any]:
    """Evaluate multi-axis heterogeneity between primary and backup stations.

    Enforces:
    - different owner_cluster_id (when both non-empty, plus cluster_peers check)
    - different infra.ip (when both non-empty)
    - different non-generic build_version (blocks white-label clones like shared timestamp builds)
    - disjoint Stage 1 spof_alert_peers
    - different asn / cdn / server_fingerprint (best-effort preference, explicitly reported)
    """
    p_dom = str(primary_station.get("domain") or "").strip().lower()
    c_dom = str(candidate_station.get("domain") or "").strip().lower()

    c1 = str(primary_station.get("owner_cluster_id") or "").strip().lower()
    c2 = str(candidate_station.get("owner_cluster_id") or "").strip().lower()
    peers1 = {str(p).strip().lower() for p in (primary_station.get("cluster_peers") or []) if str(p).strip()}
    peers2 = {str(p).strip().lower() for p in (candidate_station.get("cluster_peers") or []) if str(p).strip()}
    same_cluster = (bool(c1) and bool(c2) and c1 == c2) or (c_dom in peers1) or (p_dom in peers2)
    cluster_distinct = bool(c1 and c2 and not same_cluster)

    spof1 = {str(p).strip().lower() for p in (primary_station.get("spof_alert_peers") or []) if str(p).strip()}
    spof2 = {str(p).strip().lower() for p in (candidate_station.get("spof_alert_peers") or []) if str(p).strip()}
    spof_peers_distinct = not ((c_dom in spof1) or (p_dom in spof2))

    bv1 = str(primary_station.get("build_version") or _extract_build_version(primary_station) or "").strip()
    bv2 = str(candidate_station.get("build_version") or _extract_build_version(candidate_station) or "").strip()
    build_version_distinct = not (bv1 and bv2 and bv1.lower() == bv2.lower())

    infra1 = primary_station.get("infra") if isinstance(primary_station.get("infra"), dict) else {}
    infra2 = candidate_station.get("infra") if isinstance(candidate_station.get("infra"), dict) else {}

    ip1 = str(infra1.get("ip") or "").strip()
    ip2 = str(infra2.get("ip") or "").strip()
    ip_distinct = bool(ip1 and ip2 and ip1 != ip2)

    asn1 = infra1.get("asn")
    asn2 = infra2.get("asn")
    cdn1 = str(infra1.get("cdn") or "").strip().lower()
    cdn2 = str(infra2.get("cdn") or "").strip().lower()
    srv1 = str(infra1.get("server_fingerprint") or infra1.get("server") or "").strip().lower()
    srv2 = str(infra2.get("server_fingerprint") or infra2.get("server") or "").strip().lower()

    if asn1 is not None and asn2 is not None and str(asn1) != str(asn2):
        cdn_or_asn_distinct = True
    elif cdn1 and cdn2 and cdn1 != cdn2:
        cdn_or_asn_distinct = True
    elif srv1 and srv2 and srv1 != srv2:
        cdn_or_asn_distinct = True
    elif (asn1 is not None and asn2 is not None and str(asn1) == str(asn2)) or (
        cdn1 and cdn2 and cdn1 == cdn2
    ) or (srv1 and srv2 and srv1 == srv2):
        cdn_or_asn_distinct = False
    else:
        cdn_or_asn_distinct = True

    layers = {}
    for name in ("operator_entity", "payment_channel", "supply_pool"):
        left, right = (str(st.get(name) or "").strip().casefold() for st in (primary_station, candidate_station))
        layers[name] = "unknown" if not left or not right else "shared" if left == right else "distinct"
    unknown = not (c1 and c2 and ip1 and ip2) or "unknown" in layers.values()
    passed = (cluster_distinct and ip_distinct and build_version_distinct
              and spof_peers_distinct and "shared" not in layers.values())
    return {
        "dependencies": layers,
        "unknown_independence": unknown,
        "guaranteed_independent": passed and not unknown,
        "cluster_distinct": cluster_distinct,
        "ip_distinct": ip_distinct,
        "build_version_distinct": build_version_distinct,
        "spof_peers_distinct": spof_peers_distinct,
        "cdn_or_asn_distinct": cdn_or_asn_distinct,
        "passed": passed,
        "primary_cluster": c1 or None,
        "candidate_cluster": c2 or None,
        "primary_ip": ip1 or None,
        "candidate_ip": ip2 or None,
        "primary_build_version": bv1 or None,
        "candidate_build_version": bv2 or None,
        "primary_asn": asn1,
        "candidate_asn": asn2,
    }


def _model_monthly_volume_m(model_spec: dict[str, Any]) -> tuple[float, float, float]:
    """Extract monthly (input_M, output_M, cache_M) token volume from an RFQ model entry."""
    in_raw = (
        model_spec.get("monthly_input_m")
        if model_spec.get("monthly_input_m") is not None
        else model_spec.get("monthly_input_mtok", model_spec.get("input_mtok", model_spec.get("monthly_in_mtok")))
    )
    out_raw = (
        model_spec.get("monthly_output_m")
        if model_spec.get("monthly_output_m") is not None
        else model_spec.get("monthly_output_mtok", model_spec.get("output_mtok", model_spec.get("monthly_out_mtok")))
    )
    cache_raw = (
        model_spec.get("monthly_cache_m")
        if model_spec.get("monthly_cache_m") is not None
        else model_spec.get("monthly_cached_m", model_spec.get("monthly_cache_mtok", model_spec.get("cache_mtok")))
    )
    if in_raw is not None or out_raw is not None:
        in_m = float(in_raw or 0.0)
        out_m = float(out_raw or 0.0)
        cache_m = float(cache_raw or 0.0)
        return max(0.0, in_m), max(0.0, out_m), max(0.0, cache_m)

    if "monthly_tokens_m" in model_spec:
        total_m = float(model_spec.get("monthly_tokens_m") or 0.0)
        in_share = float(model_spec.get("input_share") or 0.7)
        out_share = float(model_spec.get("output_share") or (1.0 - in_share))
        cache_m = float(cache_raw or 0.0)
        return max(0.0, total_m * in_share), max(0.0, total_m * out_share), max(0.0, cache_m)

    weight = float(model_spec.get("monthly_weight") or model_spec.get("weight") or 1.0)
    return max(0.0, weight * 10.0), max(0.0, weight * 3.0), 0.0


def _extract_official_map(bundle: SnapshotBundle) -> dict[str, dict[str, Any]]:
    raw = bundle.official_prices or {}
    if isinstance(raw, dict) and isinstance(raw.get("models"), dict):
        return raw["models"]
    return raw if isinstance(raw, dict) else {}


def _quote_monthly_cny(quote: dict[str, Any] | None, in_m: float, out_m: float, cache_m: float) -> float | None:
    if not isinstance(quote, dict):
        return None
    if quote.get("monthly_cny") is not None and quote.get("input_cny") is None:
        return round(float(quote["monthly_cny"]), 4)
    in_cny = quote.get("input_cny")
    out_cny = quote.get("output_cny")
    if in_cny is None and out_cny is None:
        return None
    cache_cny = quote.get("cache_cny")
    eff_cache = float(cache_cny) if cache_cny is not None else float(in_cny or 0.0)
    cost = in_m * float(in_cny or 0.0) + out_m * float(out_cny or 0.0) + cache_m * eff_cache
    return round(cost, 4)


def _official_monthly_cny(
    official_entry: dict[str, Any] | None,
    in_m: float,
    out_m: float,
    cache_m: float,
    fx_usd_to_cny: float,
) -> float | None:
    if not isinstance(official_entry, dict):
        return None
    in_cny = official_entry.get("in_cny")
    out_cny = official_entry.get("out_cny")
    cache_cny = official_entry.get("cache_cny")
    if in_cny is None and official_entry.get("in_usd") is not None:
        in_cny = float(official_entry["in_usd"]) * fx_usd_to_cny
    if out_cny is None and official_entry.get("out_usd") is not None:
        out_cny = float(official_entry["out_usd"]) * fx_usd_to_cny
    if cache_cny is None and official_entry.get("cache_usd") is not None:
        cache_cny = float(official_entry["cache_usd"]) * fx_usd_to_cny
    if in_cny is None and out_cny is None:
        return None
    eff_cache = float(cache_cny) if cache_cny is not None else float(in_cny or 0.0)
    return round(in_m * float(in_cny or 0.0) + out_m * float(out_cny or 0.0) + cache_m * eff_cache, 4)


REVERSE_GROUP_TOKENS = ("reverse", "逆向", "反代", "anti", "公益", "白嫖")
TRACK_A_GROUP_TOKENS = ("official", "vertex", "gcp", "enterprise", "官转", "官key", "官方", "企业", "满血", "vt", "pro-max")
_TRAP_375_RE = re.compile(r"model_ratio\s*=\s*37\.5\b.*?\bcr\s*=\s*4\.0\b", re.I)
_BULK_DISC_RE = re.compile(r"(?:优惠|折扣|立减|享)\s*([0-9]+(?:\.[0-9]+)?)\s*%", re.I)


def _is_reverse_group(group_name: str | None) -> bool:
    low = str(group_name or "").strip().lower()
    return any(tok in low for tok in REVERSE_GROUP_TOKENS)


def _is_track_a_group(group_name: str | None) -> bool:
    low = str(group_name or "").strip().lower()
    if _is_reverse_group(low):
        return False
    return any(tok in low for tok in TRACK_A_GROUP_TOKENS)


def _parse_max_bulk_discount_pct(note: str | None) -> float:
    if not note:
        return 0.0
    vals = [float(m.group(1)) for m in _BULK_DISC_RE.finditer(str(note)) if 0.0 < float(m.group(1)) <= 60.0]
    return max(vals) if vals else 0.0


def _detect_default_ratio_37_5_trap(item: dict[str, Any]) -> bool:
    if item.get("default_ratio_37_5_trap") is True:
        return True
    qt = int(item.get("quota_type") or 0)
    mr = item.get("model_ratio")
    cr = item.get("completion_ratio")
    if qt == 0 and mr is not None and cr is not None:
        try:
            if abs(float(mr) - 37.5) < 0.01 and abs(float(cr) - 4.0) < 0.01:
                return True
        except (TypeError, ValueError):
            pass
    diff_note = str(item.get("diff_note") or "")
    return bool(_TRAP_375_RE.search(diff_note))


def _is_per_call_entry(item: dict[str, Any]) -> bool:
    if int(item.get("quota_type") or 0) == 1:
        return True
    if str(item.get("kind") or "").strip().lower() == "call":
        return True
    diff_note = str(item.get("diff_note") or "")
    return "按次计费" in diff_note or "/次" in diff_note


def _load_stage25_full(
    run_dir: Path,
) -> tuple[dict[str, dict[str, dict[str, Any]]], dict[str, str], dict[str, dict[str, Any]]]:
    """Load verified post-login pricing, deliverable status, and wholesale readiness metadata from stage-2.5."""
    s25_dir = Path(run_dir) / "stage-2.5"
    quotes_by_dom: dict[str, dict[str, dict[str, Any]]] = {}
    status_by_dom: dict[str, str] = {}
    meta_by_dom: dict[str, dict[str, Any]] = {}
    if not s25_dir.is_dir():
        return quotes_by_dom, status_by_dom, meta_by_dom
    for pack_path in sorted(s25_dir.glob("*/post-login-pack.json")):
        try:
            pack = read_json(pack_path)
        except Exception:
            continue
        dom = str(pack.get("domain") or "").strip().lower()
        if not dom:
            continue
        status_by_dom[dom] = str(pack.get("deliverable_status") or "PRE_LOGIN_ONLY")
        wallet = pack.get("console_wallet") or {}
        cp = pack.get("console_pricing") or {}
        tokens = pack.get("console_tokens") or {}
        comp = pack.get("console_compliance") or {}
        v1_http = tokens.get("v1_models_http") if tokens.get("v1_models_http") is not None else tokens.get("v1_models_http_status")
        v1_models = tokens.get("v1_target_models") or tokens.get("v1_target_models_callable") or []
        rate_note = str(wallet.get("rate_diff_note") or "")
        meta_by_dom[dom] = {
            "deliverable_status": status_by_dom[dom],
            "rate_verified_post_login": bool(wallet.get("rate_verified_post_login")),
            "topup_exchange_rate_cny_per_usd": wallet.get("topup_exchange_rate_cny_per_usd"),
            "min_topup_cny": wallet.get("min_topup_cny"),
            "pay_methods_observed": list(wallet.get("pay_methods_observed") or []),
            "invoice_policy_observed": wallet.get("invoice_policy_observed"),
            "rate_diff_note": rate_note,
            "max_bulk_discount_pct": _parse_max_bulk_discount_pct(rate_note),
            "test_key_created": bool(tokens.get("test_key_created")),
            "v1_models_http": int(v1_http or 0),
            "v1_target_models": [str(x).strip().lower() for x in v1_models if str(x).strip()],
            "visible_groups_count": len(cp.get("visible_groups") or []),
            "non_commercial_notice_hit": bool(comp.get("non_commercial_notice_hit")),
            "non_commercial_notice_reason": str(comp.get("non_commercial_notice_reason") or ""),
        }
        for item in cp.get("target_models_logged_in") or []:
            if not isinstance(item, dict) or not item.get("logged_in_verified"):
                continue
            slug = str(item.get("slug") or "").strip().lower()
            if not slug:
                continue
            entry = {
                "price_version": item.get("price_version") or cp.get("price_version"),
                "group_name": item.get("logged_in_group_name") or "unknown_group",
                "raw_model_name": item.get("logged_in_raw_model_name") or item.get("public_raw_model_name") or slug,
                "input_cny": item.get("logged_in_input_cny"),
                "output_cny": item.get("logged_in_output_cny"),
                "cache_cny": item.get("logged_in_cache_cny"),
                "cache_write_cny": item.get("logged_in_cache_write_cny"),
                "diff_note": item.get("diff_note"),
                "all_groups_pricing": item.get("all_groups_pricing") or [],
                "quota_type": 1 if _is_per_call_entry(item) else 0,
                "default_ratio_37_5_trap": _detect_default_ratio_37_5_trap(item),
                "rate_verified_post_login": bool(wallet.get("rate_verified_post_login")),
                "topup_exchange_rate_cny_per_usd": wallet.get("topup_exchange_rate_cny_per_usd"),
            }
            quotes_by_dom.setdefault(dom, {})[slug] = entry
            meta_by_dom[dom].setdefault("route_prices", {}).setdefault(slug, []).append(entry)
    return quotes_by_dom, status_by_dom, meta_by_dom


def _load_stage25_verified_pricing(run_dir: Path) -> tuple[dict[str, dict[str, dict[str, Any]]], dict[str, str]]:
    """Backward-compatible wrapper returning (quotes_by_dom, status_by_dom)."""
    q, s, _ = _load_stage25_full(run_dir)
    return q, s


def _evidence_tier(status: str | None, is_priced: bool) -> int:
    if not is_priced:
        return 3
    if status == "DELIVERABLE_COMPLETE":
        return 0
    if status == "PARTIAL_POST_LOGIN":
        return 1
    return 2


def _compute_wholesale_kpi_score(
    st: dict[str, Any],
    q: dict[str, Any],
    slug: str,
    m_cost: float | None,
    off_cny: float | None,
    s25_dom_quotes: dict[str, dict[str, Any]],
    s25_dom_meta: dict[str, Any],
    rfq_model_slugs: list[str],
) -> dict[str, Any]:
    """Compute transparent 100-point Wholesale Procurement Readiness & Value KPI breakdown."""
    # 1. Wholesale Cost Advantage (35 pts) - includes verified bulk topup discount if observed
    bulk_disc_pct = float(s25_dom_meta.get("applied_discount_pct") or 0.0)
    eff_monthly = round(m_cost * (1.0 - bulk_disc_pct / 100.0), 4) if m_cost is not None else None
    if eff_monthly is not None and off_cny and off_cny > 0:
        ratio_vs_off = eff_monthly / off_cny
        if ratio_vs_off <= 0.20:
            cost_pts = 35.0
        elif ratio_vs_off >= 1.10:
            cost_pts = 0.0
        else:
            cost_pts = round(35.0 * (1.10 - ratio_vs_off) / 0.90, 2)
    else:
        ratio_vs_off = None
        cost_pts = 0.0

    # 2. 3-Model Clean Coverage & /v1/models Callable Completeness (20 pts)
    total_rfq = max(1, len(rfq_model_slugs))
    clean_models = 0
    for ms in rfq_model_slugs:
        me = s25_dom_quotes.get(ms.lower())
        if isinstance(me, dict) and me.get("input_cny") is not None and not me.get("default_ratio_37_5_trap") and int(me.get("quota_type") or 0) != 1:
            clean_models += 1
    if clean_models == 0 and m_cost is not None:
        clean_models = 1
    cov_pts = round((clean_models / total_rfq) * 12.0, 2)
    v1_callable = (
        int(s25_dom_meta.get("v1_models_http") or 0) == 200
        and slug.lower() in (s25_dom_meta.get("v1_target_models") or [])
    )
    callable_pts = 8.0 if v1_callable else 0.0
    coverage_pts = round(cov_pts + callable_pts, 2)

    # 3. Scale & Stability (20 pts)
    sb = st.get("score_breakdown") if isinstance(st.get("score_breakdown"), dict) else {}
    if sb.get("scale_score") is not None or sb.get("stability_score") is not None:
        scale_stab_pts = round(min(20.0, (float(sb.get("scale_score") or 0.0) + float(sb.get("stability_score") or 0.0)) * 0.40), 2)
    else:
        scale_stab_pts = round(min(20.0, float(st.get("enterprise_score") or 0.0) * 0.20), 2)

    # 4. B2B & Wallet Commercial Readiness (15 pts)
    b2b_pts = 0.0
    if s25_dom_meta.get("rate_verified_post_login"):
        b2b_pts += 4.0
    min_top = s25_dom_meta.get("min_topup_cny")
    if min_top is not None and float(min_top) <= 10.0:
        b2b_pts += 3.0
    elif min_top is not None and float(min_top) <= 50.0:
        b2b_pts += 1.5
    pms = [p for p in (s25_dom_meta.get("pay_methods_observed") or []) if p != "redeem_code"]
    if len(pms) >= 2:
        b2b_pts += 3.0
    elif len(pms) == 1:
        b2b_pts += 1.5
    b2b_sigs = st.get("b2b_signals") or []
    inv_obs = s25_dom_meta.get("invoice_policy_observed")
    if bulk_disc_pct > 0 or inv_obs or len(b2b_sigs) >= 2:
        b2b_pts += 5.0
    elif len(b2b_sigs) == 1:
        b2b_pts += 2.5
    b2b_pts = round(min(15.0, b2b_pts), 2)

    # 5. Protocol & Multi-Group Breadth (10 pts)
    protos = (st.get("infra") or {}).get("protocols") or {}
    required = "gemini" if slug.startswith("gemini-") else "anthropic" if slug.startswith("claude-") else "openai"
    supported = protos.get(required) if isinstance(protos, dict) else required in protos
    proto_pts = 5.0 if supported else 2.0
    agp = q.get("all_groups_pricing") or []
    grp_pts = 5.0 if len(agp) >= 2 else (2.5 if len(agp) == 1 else 1.0)
    breadth_pts = round(proto_pts + grp_pts, 2)

    total = round(cost_pts + coverage_pts + scale_stab_pts + b2b_pts + breadth_pts, 2)
    return {
        "total_score": total,
        "cost_advantage_35": cost_pts,
        "coverage_callable_20": coverage_pts,
        "scale_stability_20": scale_stab_pts,
        "b2b_wallet_15": b2b_pts,
        "protocol_multigroup_10": breadth_pts,
        "clean_models_covered": clean_models,
        "v1_callable_verified": v1_callable,
        "bulk_discount_pct": bulk_disc_pct,
        "effective_bulk_monthly_cny": eff_monthly,
        "effective_ratio_vs_official": round(ratio_vs_off, 4) if ratio_vs_off is not None else None,
    }


def _best_quote_for_domain(
    quotes: list[dict[str, Any]],
    domain: str,
    wholesale_mode: bool = False,
    wholesale_track: str | None = None,
    s25_model_entry: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    dom_quotes = [q for q in quotes if str(q.get("domain") or "").strip().lower() == domain]

    if dom_quotes and wholesale_mode and wholesale_track == "track_a_official_enterprise":
        non_rev = [q for q in dom_quotes if not _is_reverse_group(q.get("group_name"))]
        if non_rev:
            dom_quotes = non_rev

    base_q: dict[str, Any] | None = None
    if dom_quotes:
        def key_fn(q: dict[str, Any]) -> tuple[int, int, float, str, str]:
            rev_pen = 1 if (wholesale_mode and _is_reverse_group(q.get("group_name"))) else 0
            default_pref = 0 if q.get("default_group_available") or str(q.get("group_name") or "").lower() == "default" else 1
            in_p = float(q.get("input_cny") if q.get("input_cny") is not None else 1e9)
            out_p = float(q.get("output_cny") if q.get("output_cny") is not None else 1e9)
            return (rev_pen, default_pref, in_p + out_p, str(q.get("group_name") or ""), str(q.get("lane") or ""))

        base_q = dict(sorted(dom_quotes, key=key_fn)[0])
        base_q["price_source"] = "public_snapshot"

    if isinstance(s25_model_entry, dict) and s25_model_entry.get("input_cny") is not None:
        merged = dict(base_q) if base_q is not None else {"domain": domain}
        merged["group_name"] = s25_model_entry.get("group_name") or "unknown_group"
        merged["price_version"] = s25_model_entry.get("price_version")
        merged["raw_model_name"] = s25_model_entry.get("raw_model_name") or merged.get("raw_model_name")
        merged["input_cny"] = s25_model_entry.get("input_cny")
        merged["output_cny"] = s25_model_entry.get("output_cny")
        merged["cache_cny"] = s25_model_entry.get("cache_cny")
        merged["cache_write_cny"] = s25_model_entry.get("cache_write_cny")
        merged["all_groups_pricing"] = list(s25_model_entry.get("all_groups_pricing") or [])
        merged["quota_type"] = int(s25_model_entry.get("quota_type") or 0)
        merged["default_ratio_37_5_trap"] = bool(s25_model_entry.get("default_ratio_37_5_trap"))
        merged["diff_note"] = s25_model_entry.get("diff_note")
        merged["price_source"] = (
            "stage25_logged_in" if s25_model_entry.get("rate_verified_post_login") else "stage25_rate_unverified"
        )
        merged["rate_verified_post_login"] = bool(s25_model_entry.get("rate_verified_post_login"))
        merged["reverse_group_warning"] = _is_reverse_group(merged.get("group_name"))
        return merged

    if base_q is not None:
        base_q["reverse_group_warning"] = _is_reverse_group(base_q.get("group_name"))
    return base_q


def _resolve_eligible_pool(
    run_dir: Path,
    bundle: SnapshotBundle,
    candidate_list: dict[str, Any],
    gate3_approved_domains: list[str] | None = None,
) -> tuple[list[dict[str, Any]], bool, dict[str, Any] | None]:
    """Determine eligible candidate list and whether the portfolio is provisional_pre_pilot."""
    raw_cands = candidate_list.get("candidates") or []
    cand_map: dict[str, dict[str, Any]] = {}
    ordered_domains: list[str] = []
    for idx, c in enumerate(raw_cands):
        dom = str(c.get("domain") if isinstance(c, dict) else c).strip().lower()
        if not dom:
            continue
        ordered_domains.append(dom)
        cand_map[dom] = {
            "domain": dom,
            "stage1_rank": c.get("procurement_rank", idx + 1) if isinstance(c, dict) else idx + 1,
            "operator_trust": c.get("operator_trust") if isinstance(c, dict) else None,
            "over_budget": bool(c.get("over_budget")) if isinstance(c, dict) else False,
            "selected_quotes": c.get("selected_quotes", {}) if isinstance(c, dict) else {},
            "enterprise_score": float(c.get("enterprise_score", c.get("score", 0.0))) if isinstance(c, dict) else 0.0,
            "score_breakdown": dict(c.get("score_breakdown") or {}) if isinstance(c, dict) else {},
            "b2b_signals": list(c.get("b2b_signals") or []) if isinstance(c, dict) else [],
            "build_version": c.get("build_version") if isinstance(c, dict) else None,
            "spof_alert_peers": list(c.get("spof_alert_peers") or []) if isinstance(c, dict) else [],
            "wholesale_track": c.get("wholesale_track") if isinstance(c, dict) else None,
        }

    stage3 = run_dir / "stage-3"
    # Re-read the original artifacts, never promote a cached domain-level summary.
    acceptance_doc = refresh_acceptance_summary(run_dir) if stage3.is_dir() else {}
    provisional_pre_pilot = not bool(acceptance_doc.get("routes"))
    eligible_domains = [d for d in ordered_domains if not cand_map[d]["over_budget"]]
    if gate3_approved_domains:
        allow = {str(d).strip().lower() for d in gate3_approved_domains if str(d).strip()}
        eligible_domains = [d for d in eligible_domains if d in allow]

    pool: list[dict[str, Any]] = []
    for dom in eligible_domains:
        st = bundle.stations.get(dom)
        if not isinstance(st, dict):
            continue
        meta = cand_map.get(dom, {"stage1_rank": 9999, "enterprise_score": 0.0})
        merged_st = {
            **st,
            **meta,
            "domain": dom,
            "stage1_rank": meta["stage1_rank"],
            "enterprise_score": meta["enterprise_score"],
        }
        if meta.get("build_version") and not merged_st.get("build_version"):
            merged_st["build_version"] = meta["build_version"]
        if meta.get("score_breakdown"):
            merged_st["score_breakdown"] = dict(meta["score_breakdown"])
        if meta.get("b2b_signals"):
            merged_st["b2b_signals"] = list(meta["b2b_signals"])
        if meta.get("spof_alert_peers"):
            merged_st["spof_alert_peers"] = list(meta["spof_alert_peers"])
        if meta.get("wholesale_track"):
            merged_st["wholesale_track"] = meta["wholesale_track"]
        pool.append(merged_st)

    return pool, provisional_pre_pilot, acceptance_doc


def _select_group_for_track(
    q: dict[str, Any],
    track_filter: str | None,
) -> dict[str, Any] | None:
    """When track_filter is 'track_a' or 'track_b', select the best matching group from all_groups_pricing if present."""
    if not track_filter:
        return q
    agp = q.get("all_groups_pricing") or []
    is_logged_in = str(q.get("price_source") or "").startswith("stage25_")
    if is_logged_in and isinstance(agp, list) and agp:
        token_grps = [
            g for g in agp
            if isinstance(g, dict)
            and int(g.get("quota_type") or 0) == 0
            and g.get("input_cny") is not None
            and not _is_reverse_group(g.get("group"))
        ]
        if track_filter == "track_a":
            a_grps = [g for g in token_grps if _is_track_a_group(g.get("group"))]
            if not a_grps:
                return None
            best = sorted(a_grps, key=lambda g: (float(g["input_cny"]), str(g.get("group") or "")))[0]
        else:
            b_grps = [g for g in token_grps if not _is_track_a_group(g.get("group"))] or token_grps
            if not b_grps:
                return None
            best = sorted(b_grps, key=lambda g: (float(g["input_cny"]), str(g.get("group") or "")))[0]
        cloned = dict(q)
        cloned["group_name"] = best.get("group")
        cloned["input_cny"] = best.get("input_cny")
        cloned["output_cny"] = best.get("output_cny")
        cloned["cache_cny"] = None
        return cloned
    # Fallback to single quote group name classification
    grp = q.get("group_name")
    if track_filter == "track_a":
        return q if (_is_track_a_group(grp) or str(q.get("wholesale_track") or "") == "track_a_official_enterprise") else None
    if track_filter == "track_b":
        return q if (not _is_reverse_group(grp)) else None
    return q


def _route_pool(pool, spec, bundle, quotes, metadata, status, policy):
    """Expand a domain only into its own current approved and priced routes."""
    slug = spec["slug"]
    for station in pool:
        dom = station["domain"]
        selected = station.get("selected_quotes", {}).get(slug, {})
        if selected.get("raw_model_alias_mismatch") or selected.get("group_name") == "unknown_group":
            continue
        current = metadata.get(dom, {}).get("route_prices", {}).get(slug, [])
        if policy["draft"]:
            current = [quotes.get(dom, {}).get(slug)]
        elif status.get(dom) != "DELIVERABLE_COMPLETE":
            continue
        for price in current:
            q = price or selected
            group = q.get("group_name") or "unknown_group"
            if not policy["draft"] and selected and selected.get("group_name") != group:
                continue
            version = q.get("price_version") or bundle.data_version
            protocols = spec.get("protocols") or q.get("protocols") or selected.get("protocols") or []
            allowed = {route_key(dict(protocol=v))[3] for v in protocols}
            candidates = [(next(iter(protocols), ""), None)] if policy["draft"] else [
                (row["protocol"], row) for row in policy["eligible"].get((dom, group, slug), [])]
            for proto, row in candidates:
                route = identity(dict(domain=dom, group=group, model=slug, protocol=proto, price_version=version))
                key = route_key(route)
                if row:
                    if key != route_key(row) or (allowed and route["protocol"] not in allowed):
                        continue
                    if q.get("raw_model_name") not in (None, "", slug):
                        continue
                    rates = row.get("quoted_rates_cny_per_m") or {}
                    if any(q.get(k + "_cny") is None or rates.get(k) != q[k + "_cny"] for k in ("input", "output")):
                        continue
                    if any(q.get(k + "_cny") is not None and rates.get(k) != q[k + "_cny"]
                           for k in ("cache", "cache_write")):
                        continue
                observed = policy["metrics"].get(key, {}) if complete(key) else {}
                extra = {name: observed.get(name, station.get(name))
                         for name in ("operator_entity", "payment_channel", "supply_pool")}
                wallet = policy["wallets"].get(extra["operator_entity"], {})
                metrics = route_metrics(observed, wallet, policy["limit"])
                yield {**station, **extra, **metrics, "route": route, "observation_only": not row,
                       "current_price": price, "stage1_quote": selected}


def _select_model_roles(
    slug: str,
    model_spec: dict[str, Any],
    pool: list[dict[str, Any]],
    bundle: SnapshotBundle,
    require_heterogeneous: bool,
    fx_usd_to_cny: float,
    wholesale_mode: bool = False,
    s25_quotes: dict[str, dict[str, dict[str, Any]]] | None = None,
    s25_status: dict[str, str] | None = None,
    s25_meta: dict[str, dict[str, Any]] | None = None,
    rfq_model_slugs: list[str] | None = None,
    track_a_max_ratio: float = 1.25,
    track_b_max_ratio: float = 0.75,
    track_filter: str | None = None,
    *, policy: dict,
) -> dict[str, Any]:
    in_m, out_m, cache_m = _model_monthly_volume_m(model_spec)
    write_m = max(0, float(model_spec.get("monthly_cache_write_m") or 0))
    if model_spec.get("input_includes_cache", True):
        in_m = max(0.0, in_m - cache_m - write_m)

    quotes = bundle.market_quotes.get(slug, [])
    official_map = _extract_official_map(bundle)
    off_entry = official_map.get(slug) if isinstance(official_map, dict) else None
    off_in_cny: float | None = None
    if isinstance(off_entry, dict):
        if off_entry.get("in_cny") is not None:
            off_in_cny = float(off_entry["in_cny"])
        elif off_entry.get("in_usd") is not None:
            off_in_cny = float(off_entry["in_usd"]) * fx_usd_to_cny
    off_cny = _official_monthly_cny(off_entry, in_m + write_m, out_m, cache_m, fx_usd_to_cny)
    spike_input_threshold = max(150.0, (off_in_cny * 4.0) if off_in_cny else 150.0)
    ratio_cap = track_b_max_ratio if track_filter == "track_b" else track_a_max_ratio
    all_slugs = list(rfq_model_slugs or [slug])

    candidates_with_quote: list[tuple[dict[str, Any], dict[str, Any], float | None, int, dict[str, Any] | None]] = []
    rejected_price_spike: list[dict[str, Any]] = []
    for st in _route_pool(pool, model_spec, bundle, s25_quotes or {}, s25_meta or {}, s25_status or {}, policy):
        dom = st["domain"]
        s25_dom_q = (s25_quotes or {}).get(dom, {})
        s25_m = st["current_price"]
        q = _best_quote_for_domain(
            [dict(st["stage1_quote"], domain=dom)] if st["stage1_quote"] else quotes,
            dom,
            wholesale_mode=wholesale_mode,
            wholesale_track=st.get("wholesale_track"),
            s25_model_entry=s25_m,
        )
        if q is None:
            continue
        if track_filter:
            q = _select_group_for_track(q, track_filter)
            if q is None:
                continue
        if not policy["draft"] and st["route"]["group"] != q.get("group_name"):
            continue
        is_logged_in = str(q.get("price_source") or "").startswith("stage25_")
        q_in = q.get("input_cny")
        dom_meta = (s25_meta or {}).get(dom, {})

        # Hard Gate D: Live /api/notice non-commercial / anti-bulk-resale terms violation
        if wholesale_mode and dom_meta.get("non_commercial_notice_hit"):
            rejected_price_spike.append(
                {
                    "domain": dom,
                    "group_name": q.get("group_name") or "unknown_group",
                    "input_cny": q_in,
                    "output_cny": q.get("output_cny"),
                    "rejection_code": "NON_COMMERCIAL_OR_ANTI_RESALE_TERMS",
                    "reason": dom_meta.get("non_commercial_notice_reason")
                    or "站内活体 /api/notice 明文限制仅限内部自用/禁止批量请求或转售，不符合商业批发采购合规红线",
                }
            )
            continue

        # Hard Gate A: New-API unconfigured DefaultModelRatio=37.5 / cr=4.0 billing bomb
        if q.get("default_ratio_37_5_trap"):
            rejected_price_spike.append(
                {
                    "domain": dom,
                    "group_name": q.get("group_name") or "unknown_group",
                    "input_cny": q_in,
                    "output_cny": q.get("output_cny"),
                    "rejection_code": "NEWAPI_DEFAULT_RATIO_37_5_TRAP",
                    "reason": f"New-API 未配置模型倍率默认兜底陷阱 (model_ratio=37.5, cr=4.0 → $75/$300 基准，实价 ¥{q_in}/¥{q.get('output_cny')}/M)",
                }
            )
            continue

        # Hard Gate B: Per-call pricing unit mismatch (do not treat ¥/call as ¥/M tokens!)
        if wholesale_mode and int(q.get("quota_type") or 0) == 1:
            rejected_price_spike.append(
                {
                    "domain": dom,
                    "group_name": q.get("group_name") or "unknown_group",
                    "input_cny": q_in,
                    "output_cny": q.get("output_cny"),
                    "rejection_code": "PER_CALL_UNIT_MISMATCH",
                    "reason": f"按次计费 (¥{q_in}/次) 不纳入按量 Token TCO 主池，防止单位混算失真",
                }
            )
            continue

        # Hard Gate C: Stage 2.5 logged-in price spike / RFQ official ceiling violation
        if is_logged_in and q_in is not None:
            q_in_f = float(q_in)
            if q_in_f > spike_input_threshold:
                rejected_price_spike.append(
                    {
                        "domain": dom,
                        "group_name": q.get("group_name") or "unknown_group",
                        "input_cny": q_in,
                        "output_cny": q.get("output_cny"),
                        "threshold_input_cny": round(spike_input_threshold, 2),
                        "rejection_code": "STAGE25_PRICE_SPIKE",
                        "reason": f"Stage 2.5 登录态实价暴涨 (input ¥{q_in}/M > 阈值 ¥{round(spike_input_threshold, 2)}/M)",
                    }
                )
                continue
            if wholesale_mode and off_in_cny and off_in_cny > 0 and q_in_f > (off_in_cny * ratio_cap):
                rejected_price_spike.append(
                    {
                        "domain": dom,
                        "group_name": q.get("group_name") or "unknown_group",
                        "input_cny": q_in,
                        "output_cny": q.get("output_cny"),
                        "threshold_input_cny": round(off_in_cny * ratio_cap, 2),
                        "rejection_code": "EXCEEDS_WHOLESALE_OFFICIAL_RATIO",
                        "reason": f"登录态输入单价 ¥{q_in}/M 超出 RFQ 官网上限 {ratio_cap}x (¥{round(off_in_cny * ratio_cap, 2)}/M)",
                    }
                )
                continue

        m_cost = _quote_monthly_cny(q, in_m, out_m, cache_m)
        if write_m and m_cost is not None and q_in is not None:
            write_rate = q.get("cache_write_cny")
            m_cost = round(m_cost + write_m * float(q_in if write_rate is None else write_rate), 4)
        if track_filter == "track_b" and off_in_cny and off_in_cny > 0 and q_in is not None and float(q_in) > off_in_cny * track_b_max_ratio:
            continue
        dom_status = (s25_status or {}).get(dom, "PRE_LOGIN_ONLY")
        ev_tier = _evidence_tier(dom_status, m_cost is not None)
        kpi = (
            _compute_wholesale_kpi_score(
                st,
                q,
                slug,
                m_cost,
                off_cny,
                s25_dom_q,
                (s25_meta or {}).get(dom, {}),
                all_slugs,
            )
            if wholesale_mode
            else None
        )
        if kpi:
            kpi["operator_penalty"] = st.get("score_breakdown", {}).get("operator_penalty", 0)
            kpi["total_score"] = max(0, kpi["total_score"] + kpi["operator_penalty"])
        candidates_with_quote.append((st, q, m_cost, ev_tier, kpi))

    if wholesale_mode:
        candidates_with_quote.sort(
            key=lambda item: (
                item[3],  # Evidence tier: 0=DELIVERABLE_COMPLETE+priced, 1=PARTIAL+priced, 2=PRE_LOGIN+priced, 3=unpriced
                -(item[4]["total_score"] if item[4] else 0.0),
                item[2] if item[2] is not None else 1e9,
                item[0]["stage1_rank"],
                item[0]["domain"],
            )
        )
    else:
        candidates_with_quote.sort(
            key=lambda item: (
                item[0]["stage1_rank"],
                item[2] if item[2] is not None else 1e9,
                item[0]["domain"],
            )
        )

    if not candidates_with_quote:
        return {
            "model": slug,
            "monthly_volume_m": {"input": in_m, "output": out_m, "cache": cache_m},
            "primary": None,
            "hot_backup": None,
            "overflow": None,
            "diversity_checks": None,
            "single_point_of_failure_warning": True,
            "rejected_same_origin_candidates": [],
            "rejected_price_spike_candidates": rejected_price_spike,
            "tco": {
                "official_monthly_cny": off_cny,
                "primary_monthly_cny": None,
                "hot_backup_monthly_cny": None,
                "weighted_monthly_cny": None,
                "monthly_savings_cny": None,
                "discount_vs_official_pct": None,
            },
        }

    def rank_for(role, items):
        # Preserve deterministic baseline order in the absence of complete measured metrics.
        return sorted(items, key=lambda v: (v[0]["role_scores"][role] is None,
                                             -(v[0]["role_scores"][role] or 0)))
    candidates_with_quote = rank_for("primary", candidates_with_quote)
    p_st, p_q, p_cost, _, p_kpi = candidates_with_quote[0]

    hot_backup_tuple: tuple[dict[str, Any], dict[str, Any], float | None, dict[str, Any] | None, dict[str, Any]] | None = None
    fallback_passed: tuple[dict[str, Any], dict[str, Any], float | None, dict[str, Any] | None, dict[str, Any]] | None = None
    rejected_same_origin: list[dict[str, Any]] = []

    remaining = [item for item in candidates_with_quote[1:] if item[0]["domain"] != p_st["domain"]
                 and (policy["draft"] or item[0]["route"]["protocol"] == p_st["route"]["protocol"])]
    for st, q, m_cost, _, kpi in rank_for("hot_backup", remaining):
        div = check_heterogeneity(p_st, st)
        if not require_heterogeneous or div["passed"]:
            if div["guaranteed_independent"] and div["cdn_or_asn_distinct"]:
                hot_backup_tuple = (st, q, m_cost, kpi, div)
                break
            if fallback_passed is None:
                fallback_passed = (st, q, m_cost, kpi, div)
        else:
            rejected_same_origin.append({"domain": st["domain"], "diversity_checks": div})

    if hot_backup_tuple is None:
        hot_backup_tuple = fallback_passed

    spof_warning = hot_backup_tuple is None

    used_domains = {p_st["domain"]}
    if hot_backup_tuple is not None:
        used_domains.add(hot_backup_tuple[0]["domain"])

    overflow_tuple: tuple[dict[str, Any], dict[str, Any], float | None, dict[str, Any] | None, dict[str, Any]] | None = None
    for st, q, m_cost, _, kpi in rank_for("overflow", remaining):
        if st["domain"] in used_domains:
            continue
        div = check_heterogeneity(p_st, st)
        if hot_backup_tuple:
            pair = check_heterogeneity(hot_backup_tuple[0], st)
            div["vs_hot_backup"] = pair
            for field in ("passed", "guaranteed_independent"):
                div[field] = div[field] and pair[field]
            div["unknown_independence"] |= pair["unknown_independence"]
        if div["passed"] or not require_heterogeneous:
            overflow_tuple = (st, q, m_cost, kpi, div)
            break

    def pack_role(
        st: dict[str, Any],
        q: dict[str, Any],
        m_cost: float | None,
        kpi: dict[str, Any] | None = None,
        div: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return {
            **st["route"],
            **{k: st.get(k) for k in ("operator_trust", "operator_entity", "payment_channel", "supply_pool",
                "contribution_margin_per_1k_requests", "sustainable_rpm", "role_scores", "prepaid_exposure_days",
                "exposure_status", "large_topup_blocked", "observation_only")},
            "guaranteed_independent": bool(div and div["guaranteed_independent"]),
            "domain": st["domain"],
            "name": st.get("name"),
            "grade": st.get("grade"),
            "rate_grade": st.get("rate_grade"),
            "owner_cluster_id": st.get("owner_cluster_id"),
            "build_version": st.get("build_version") or _extract_build_version(st),
            "wholesale_track": st.get("wholesale_track"),
            "infra_ip": (st.get("infra") or {}).get("ip"),
            "infra_asn": (st.get("infra") or {}).get("asn"),
            "infra_cdn": (st.get("infra") or {}).get("cdn"),
            "group_name": q.get("group_name") or "unknown_group",
            "raw_model_name": q.get("raw_model_name") or slug,
            "raw_model_alias_mismatch": bool(q.get("raw_model_alias_mismatch")),
            "reverse_group_warning": bool(q.get("reverse_group_warning")),
            "price_source": q.get("price_source") or "public_snapshot",
            "stage25_deliverable_status": (s25_status or {}).get(st["domain"], "PRE_LOGIN_ONLY"),
            "input_cny": q.get("input_cny"),
            "output_cny": q.get("output_cny"),
            "cache_cny": q.get("cache_cny"),
            "cache_assumed_no_discount_until_stage3": q.get("cache_cny") is None,
            "estimated_monthly_cny": round(m_cost, 4) if m_cost is not None else None,
            **({"wholesale_kpi": kpi} if kpi is not None else {}),
            **({"diversity_checks": div} if div is not None else {}),
        }

    primary_rec = pack_role(p_st, p_q, p_cost, p_kpi)
    backup_rec = pack_role(*hot_backup_tuple) if hot_backup_tuple is not None else None
    overflow_rec = pack_role(*overflow_tuple) if overflow_tuple is not None else None

    primary_rec["guaranteed_independent"] = bool(
        backup_rec and backup_rec["guaranteed_independent"]
        and (not overflow_rec or overflow_rec["guaranteed_independent"]))
    b_cost = hot_backup_tuple[2] if hot_backup_tuple is not None else None
    if p_cost is not None and b_cost is not None:
        weighted_cny: float | None = round(p_cost * PRIMARY_TRAFFIC_SHARE + b_cost * BACKUP_TRAFFIC_SHARE, 4)
    elif p_cost is not None:
        weighted_cny = round(p_cost, 4)
    else:
        weighted_cny = None
    savings_cny = round(off_cny - weighted_cny, 4) if (off_cny is not None and weighted_cny is not None) else None
    discount_pct = round((weighted_cny / off_cny) * 100.0, 2) if (off_cny and off_cny > 0 and weighted_cny is not None) else None

    return {
        "model": slug,
        "monthly_volume_m": {"input": in_m, "output": out_m, "cache": cache_m},
        "primary": primary_rec,
        "hot_backup": backup_rec,
        "overflow": overflow_rec,
        "diversity_checks": hot_backup_tuple[4] if hot_backup_tuple is not None else None,
        "single_point_of_failure_warning": spof_warning,
        "rejected_same_origin_candidates": rejected_same_origin,
        "rejected_price_spike_candidates": rejected_price_spike,
        "tco": {
            "official_monthly_cny": off_cny,
            "primary_monthly_cny": round(p_cost, 4) if p_cost is not None else None,
            "hot_backup_monthly_cny": round(b_cost, 4) if b_cost is not None else None,
            "weighted_monthly_cny": weighted_cny,
            "monthly_savings_cny": savings_cny,
            "discount_vs_official_pct": discount_pct,
        },
    }


def _build_channel_manifest(run_id: str, allocations: list[dict[str, Any]], bundle: SnapshotBundle) -> dict[str, Any]:
    channels: list[dict[str, Any]] = []
    role_priority = {"primary": 100, "hot_backup": 50, "overflow": 10}
    role_weight = {"primary": 85, "hot_backup": 15, "overflow": 5}

    emitted = set()
    for alloc in allocations:
        for role in role_priority:
            rec = alloc.get(role)
            if not rec or rec.get("observation_only", True):
                continue
            key = route_key(rec)
            if not complete(key) or key in emitted or rec["model"] != alloc["model"] or key[1] != rec.get("group_name"):
                continue
            emitted.add(key)
            dom, group, slug, protocol, version = key
            channels.append({**identity(rec), "role": role, "priority": role_priority[role],
                             "weight": role_weight[role], "base_url": f"https://{dom}/v1",
                             "api_key": secret_placeholder_for_domain(dom + "_" + route_id(rec)[:12]),
                             "protocols": {protocol: True}, "models": [slug], "model_mapping": {}})
    return {
        "schema_version": "2.0",
        "run_id": run_id,
        "generated_at": utc_now_iso(),
        "secret_policy": "PLACEHOLDER_ONLY_NEVER_EMBED_LIVE_KEYS",
        "channels": channels,
    }


def _render_decision_pack_md(manifest: dict[str, Any]) -> str:
    provisional = manifest["provisional_pre_pilot"]
    tco = manifest["tco_summary"]
    unlogged_selected = sorted(
        {
            alloc[role]["domain"]
            for alloc in manifest["allocations"]
            for role in ("primary", "hot_backup", "overflow")
            if isinstance(alloc.get(role), dict)
            and alloc[role].get("domain")
            and alloc[role].get("stage25_deliverable_status") != "DELIVERABLE_COMPLETE"
        }
    )
    deliverable_gate = (
        "**🚫 不可交付 (`BLOCKED_NOT_DELIVERABLE`)** — "
        + ("Stage 3 真推理实测为 0；" if provisional else "")
        + (f"入选组合尚有 {len(unlogged_selected)} 家未达 Stage 2.5 完整登录取证 (`{'`, `'.join(unlogged_selected)}`)。" if unlogged_selected else "")
        if (not manifest["released"] or provisional or unlogged_selected)
        else "**✅ 满足最终交付门禁（Stage 2.5 完整 + Stage 3 真推理与 Bill X-Ray 通过）**"
    )
    lines: list[str] = [
        f"# 企业 AI API 采购组合决策包 ({manifest['run_id']})",
        "",
        f"- 生成时间: `{manifest['generated_at']}`",
        f"- 数据版本: `{manifest['data_version']}`",
        f"- 实测状态: {'**⚠️ PoC 前预审草案 (`provisional_pre_pilot: true`) — 尚未完成 Stage 3 真实实测与三单对账**' if provisional else '按路线核对，未放行项仅供观察'}",
        f"- 交付门禁判定: {deliverable_gate}",
        "",
        "## 1. 三方评审摘要（管理层 / 技术 / 财务）",
        "- **管理层**: 核对组合月度 TCO 节省与供应链单点故障（SPOF）风险。",
        "- **技术团队**: 核对 Primary/Hot Backup/Overflow 三异构隔离（不同 `owner_cluster_id`、不同 IP、尽量不同 ASN/CDN）及工具调用/参数边界兼容性。",
        "- **财务团队**: 核对「三流一致」闭环（资金支付流 + 发票主体流 + 业务充值额度与 Bill X-Ray 三单哈希流）。",
        "",
        "## 2. 组合加权 TCO 对比",
        f"- 组合月度预估总支出（仅已报价模型）: **¥{tco['portfolio_monthly_cny']}**",
        f"- 官方直连可比基准（已报价模型）: **¥{tco.get('official_priced_monthly_cny', tco['official_monthly_cny'])}**（全清单官方基准 ¥{tco['official_monthly_cny']}）",
        f"- 预计月度节省（可比模型）: **¥{tco['monthly_savings_cny']}**（相对官网折率: `{tco['overall_discount_pct']}%`；未完成 Stage 3 缓存实测前，缓存 token 保守按未缓存输入价全额计入）",
        *(
            [f"- 待核价模型（当前快照缺明码单价，未纳入合计）: `{'`, `'.join(tco['unpriced_models'])}`"]
            if tco.get("unpriced_models")
            else []
        ),
        "",
        "| 模型 | Primary (分组/来源) | Hot Backup (分组/来源) | Overflow (分组/来源) | 官网月费(CNY) | 组合月费(CNY) | 月节省(CNY) | SPOF 警告 |",
        "| --- | --- | --- | --- | ---: | ---: | ---: | --- |",
    ]

    if tco["overall_discount_pct"] is None:
        lines = [line for line in lines if not line.startswith("- 官方直连可比基准") and not line.startswith("- 预计月度节省")]
        lines.insert(lines.index("## 2. 组合加权 TCO 对比") + 1, "- 当前缺可比官方基准，折率及节省额待核。")
    def _fmt_role(rec: dict[str, Any] | None) -> str:
        if not isinstance(rec, dict) or not rec.get("domain"):
            return "无"
        src = rec.get("price_source") or "public_snapshot"
        grp = str(rec.get("group_name") or "unknown_group").replace("|", "&#124;")
        warn = " ⚠️REV" if rec.get("reverse_group_warning") else ""
        kpi = rec.get("wholesale_kpi")
        kpi_s = f" · KPI `{kpi['total_score']}`" if isinstance(kpi, dict) and kpi.get("total_score") is not None else ""
        return f"`{rec['domain']}` ({grp} / `{src}`{kpi_s}{warn})"

    for alloc in manifest["allocations"]:
        p = _fmt_role(alloc.get("primary"))
        b = _fmt_role(alloc.get("hot_backup"))
        o = _fmt_role(alloc.get("overflow"))
        mt = alloc["tco"]
        spof = "⚠️ YES" if alloc["single_point_of_failure_warning"] else (
            "独立性待核" if (alloc.get("diversity_checks") or {}).get("unknown_independence") else "NO")
        w_str = f"{mt['weighted_monthly_cny']}" if mt["weighted_monthly_cny"] is not None else "待核价"
        sav_str = f"{mt['monthly_savings_cny']}" if mt["monthly_savings_cny"] is not None else "待核价"
        lines.append(
            f"| `{alloc['model']}` | {p} | {b} | {o} | {mt['official_monthly_cny']} | "
            f"{w_str} | {sav_str} | {spof} |"
        )

    dual_tracks = manifest.get("dual_track_allocations")
    if isinstance(dual_tracks, dict) and (dual_tracks.get("track_a") or dual_tracks.get("track_b")):
        lines.extend(["", "### 双轨批发组合拆分（Track A 官转/Vertex/满血 vs Track B 降本号池）", ""])
        for tkey, tlabel in (
            ("track_a", "Track A（官转 / Vertex / GCP / 满血稳定池）"),
            ("track_b", "Track B（批发降本 / Ultra / 高折扣利润池）"),
        ):
            t_allocs = dual_tracks.get(tkey) or []
            if not t_allocs:
                continue
            lines.extend(
                [
                    f"#### {tlabel}",
                    "| 模型 | Primary | Hot Backup | Overflow | 组合月费(CNY) | 折率 vs 官网 | 异构通过 |",
                    "| --- | --- | --- | --- | ---: | ---: | --- |",
                ]
            )
            for ta in t_allocs:
                mt = ta["tco"]
                w_s = f"¥{mt['weighted_monthly_cny']}" if mt["weighted_monthly_cny"] is not None else "无可用"
                d_s = f"{mt['discount_vs_official_pct']}%" if mt["discount_vs_official_pct"] is not None else "-"
                div_ok = bool((ta.get("diversity_checks") or {}).get("passed", False))
                lines.append(
                    f"| `{ta['model']}` | {_fmt_role(ta.get('primary'))} | {_fmt_role(ta.get('hot_backup'))} | "
                    f"{_fmt_role(ta.get('overflow'))} | {w_s} | {d_s} | {div_ok} |"
                )
            lines.append("")

    spike_rows = [
        (alloc["model"], sp)
        for alloc in manifest["allocations"]
        for sp in (alloc.get("rejected_price_spike_candidates") or [])
    ]
    if spike_rows:
        lines.extend(["", "### 价格熔断与陷阱自动拦截（Stage 2.5 覆写 / 37.5 默认倍率 / 按次隔离）", ""])
        for mod, sp in spike_rows:
            code = sp.get("rejection_code") or "PRICE_REJECT"
            lines.append(
                f"- `{mod}` 拦截 `{sp['domain']}` [`{code}`]（组 `{sp.get('group_name')}`，登录态标价 **¥{sp.get('input_cny')}/¥{sp.get('output_cny')}**）：{sp.get('reason')}"
            )

    lines.extend(
        [
            "",
            "## 3. 三异构主备与同源防踩坑核验",
            "| 模型 | Primary Cluster / IP | Backup Cluster / IP | Cluster 异构 | IP 异构 | Build/SPOF 异构 | ASN/CDN 异构 | 异构通过 |",
            "| --- | --- | --- | --- | --- | --- | --- | --- |",
        ]
    )

    for alloc in manifest["allocations"]:
        p = alloc.get("primary") or {}
        b = alloc.get("hot_backup") or {}
        div = alloc.get("diversity_checks") or {}
        bv_spof_ok = (
            bool(div.get("build_version_distinct", True) and div.get("spof_peers_distinct", True))
            if div
            else None
        )
        lines.append(
            f"| `{alloc['model']}` | {p.get('owner_cluster_id') or '-'} / {p.get('infra_ip') or '-'} | "
            f"{b.get('owner_cluster_id') or '-'} / {b.get('infra_ip') or '-'} | "
            f"{div.get('cluster_distinct')} | {div.get('ip_distinct')} | {bv_spof_ok} | {div.get('cdn_or_asn_distinct')} | "
            f"{'unknown_independence' if div.get('unknown_independence') else div.get('passed', False)} |"
        )

    lines.extend(
        [
            "",
            "## 4. 登录后实景标准化交付核验（Stage 2.5）",
        ]
    )
    pl = manifest.get("post_login_deliverable_summary")
    if isinstance(pl, dict) and pl.get("total_candidates", 0) > 0:
        lines.append(
            f"- **登录态实景交付达标数**: **{pl.get('complete_count', 0)} / {pl.get('total_candidates', 0)}** "
            f"（达标率 `{pl.get('completeness_pct', 0.0)}%`） · 总览见 [`stage-2.5/post-login-dossier.md`](../stage-2.5/post-login-dossier.md)"
        )
        if not pl.get("all_complete"):
            lines.append(
                "- **⚠️ 交付红线提示**: 尚未完成注册账号登录态取证的供应商仅属公开快照预审，不得作为最终采购交付。"
            )
        lines.extend(
            [
                "",
                "| 供应商 | 交付状态 | 账号状态 | 登录后实测汇率(元/USD) | 测试 Key | 实景单 |",
                "|---|---|---|---:|---|---|",
            ]
        )
        for dom, info in sorted((pl.get("suppliers") or {}).items()):
            rate_s = (
                f"¥{info['topup_exchange_rate_cny_per_usd']}"
                if info.get("topup_exchange_rate_cny_per_usd") is not None
                else "待登录"
            )
            view_rel = info.get("supplier_view_rel_path") or ""
            view_link = f"[查看](../{view_rel})" if view_rel else "-"
            lines.append(
                f"| `{dom}` | `{info.get('deliverable_status')}` | `{info.get('account_status')}` | "
                f"{rate_s} | `{'YES' if info.get('test_key_created') else 'NO'}` | {view_link} |"
            )
    else:
        lines.append(
            "- **⚠️ 未执行 Stage 2.5 账号注册与登录后现场取证**（请运行 `--stage 2.5` 并完成登录态 4 视图截图与汇率核实）。"
        )

    lines.extend(
        [
            "",
            "## 5. 财务「三流一致」核验清单",
            "- [ ] **资金流**: 对公转账/实名支付回执（`payment_receipt_sha256`）与收款账户一致",
            "- [ ] **发票流**: 开票主体资质、税率及款项内容核验完成",
            "- [ ] **业务流**: 充值前钱包截图（`pre_topup_shot_sha256`）+ 实测后钱包截图（`post_probe_shot_sha256`）+ Bill X-Ray 漂移 <= 15%",
            "- [ ] **密钥安全**: `channel-manifest.json` 仅使用 `${SECRET_KEY_...}` 占位符，生产密钥线下注入网关",
            "",
        ]
    )
    lines.extend(["## 6. 路线经营指标", "", "履约质量 / 贡献毛利 / 容量恢复 / 独立性 / 资金运营",
                  *(f"- {k} " + "/".join(map(str, w)) for k, w in WEIGHTS.items()),
                  "", "|型号|角色|分组|协议|价格版本|运营标记|评分|每千请求毛利（元）|敞口天数|阻断大额续充|",
                  "|---|---|---|---|---|---|---|---|---|---|"])
    def fmt(v):
        return "待核" if v is None else str(v).replace("|", "&#124;")
    for allocation in manifest["allocations"]:
        for role in WEIGHTS:
            rec = allocation.get(role)
            if rec:
                lines.append("|" + "|".join(map(fmt, (rec["model"], role, rec["group_name"], rec["protocol"],
                    rec["price_version"], rec["operator_trust"], rec["role_scores"][role],
                    rec["contribution_margin_per_1k_requests"], rec["prepaid_exposure_days"]
                    if rec["prepaid_exposure_days"] is not None else rec["exposure_status"],
                    rec["large_topup_blocked"]))) + "|")
    lines.extend(["", "## 7. 移除最大供货池后剩余可承载量与毛利缺口", "",
                  "|型号|移除供货池|剩余保证 RPM|毛利缺口（元/分钟）|", "|---|---|---:|---:|"])
    for row in manifest["stress_test"]:
        lines.append("|" + "|".join(map(fmt, row.values())) + "|")
    lines.extend(["", "## 8. Gate 3 精确路线复核", ""])
    for allocation in manifest["allocations"]:
        for role in WEIGHTS:
            row = allocation.get(role)
            if row and not row["observation_only"]:
                lines.append(f"- {role} · {row['domain']} · {row['group']} · {row['model']} · "
                             f"{row['protocol']} · {row['price_version']} · {route_id(row)}")
    lines.extend(["", f"观察路线 {len(manifest['observation_only'])} 条，正式放行 {len(manifest['released_routes'])} 条"])
    return "\n".join(lines)


def run_stage4_portfolio(run_dir: Path, require_gate3: bool = False) -> dict[str, Any]:
    """Assemble Stage 4 heterogeneous portfolio, TCO summary, channel manifest and decision pack."""
    run_dir = Path(run_dir)
    gate3_approved_domains: list[str] | None = None
    gate3_approver: str | None = None

    if require_gate3:
        ok, gate_doc, errs = check_gate(run_dir, 3)
        if not ok or not isinstance(gate_doc, dict):
            detail = "; ".join(errs) if errs else "Gate 3 not signed"
            raise PermissionError(f"Gate 3 authorization required before final Stage 4 release: {detail}")
        gate3_approver = str(gate_doc.get("approver") or "")
        raw_doms = gate_doc.get("approved_portfolio_domains")
        if isinstance(raw_doms, list) and raw_doms:
            gate3_approved_domains = [str(d).strip().lower() for d in raw_doms if str(d).strip()]

    cand_path = run_dir / "stage-1" / "candidate-list.json"
    if not cand_path.is_file():
        raise FileNotFoundError(f"Stage 1 candidate list not found: {cand_path}")
    candidate_list = read_json(cand_path)
    bundle = load_frozen_bundle(run_dir)

    rfq_path = run_dir / "stage-0" / "rfq-spec.json"
    rfq_spec = read_json(rfq_path) if rfq_path.is_file() else {}
    run_id = str(candidate_list.get("run_id") or rfq_spec.get("run_id") or run_dir.name)
    fx_usd_to_cny = float(rfq_spec.get("fx_usd_to_cny") or DEFAULT_USD_TO_CNY)
    portfolio_cfg = rfq_spec.get("portfolio") if isinstance(rfq_spec.get("portfolio"), dict) else {}
    require_heterogeneous = bool(portfolio_cfg.get("require_heterogeneous", True))

    rfq_models = rfq_spec.get("models") if isinstance(rfq_spec.get("models"), list) and rfq_spec.get("models") else [
        {"slug": slug, "required": True, "weight": 1.0} for slug in sorted(bundle.market_quotes.keys())
    ]

    wholesale_cfg = rfq_spec.get("wholesale") if isinstance(rfq_spec.get("wholesale"), dict) else {}
    wholesale_mode = (str(rfq_spec.get("procurement_mode") or "").strip().lower() == "wholesale"
                      or wholesale_cfg.get("enabled") is True)
    dual_track_enabled = bool(wholesale_mode and wholesale_cfg.get("dual_track", False))
    track_a_max_ratio = float(wholesale_cfg.get("track_a_max_price_ratio_vs_official") or 1.25)
    track_b_max_ratio = float(wholesale_cfg.get("track_b_max_price_ratio_vs_official") or 0.75)
    s25_quotes, s25_status, s25_meta = _load_stage25_full(run_dir)
    rfq_model_slugs = [str(m.get("slug") or "").strip() for m in rfq_models if isinstance(m, dict) and str(m.get("slug") or "").strip()]

    pool, provisional_pre_pilot, acceptance = _resolve_eligible_pool(
        run_dir, bundle, candidate_list, gate3_approved_domains=gate3_approved_domains
    )

    rows = acceptance.get("routes", [])
    ok2, gate2, _ = check_gate(run_dir, 2)
    pilot_domains = {d.strip().lower() for d in gate2["approved_domains"]} if ok2 else set()
    signed_ids = set(gate_doc.get("approved_route_ids") or []) if require_gate3 else set()
    eligible = {}
    for row in rows:
        if row["eligible_for_live_portfolio"] and row["domain"] in pilot_domains:
            if not require_gate3 or route_id(row) in signed_ids:
                eligible.setdefault(route_key(row)[:3], []).append(row)
    policy = dict(draft=not rows and not require_gate3, eligible=eligible,
                  wallets=portfolio_cfg.get("operator_wallets") or {},
                  limit=portfolio_cfg.get("max_prepaid_exposure_days"),
                  metrics={route_key(r): r for r in portfolio_cfg.get("route_metrics", [])})
    allocations = [
        _select_model_roles(
            str(m.get("slug") or "").strip(),
            m,
            pool,
            bundle,
            require_heterogeneous=require_heterogeneous, policy=policy,
            fx_usd_to_cny=fx_usd_to_cny,
            wholesale_mode=wholesale_mode,
            s25_quotes=s25_quotes,
            s25_status=s25_status,
            s25_meta=s25_meta,
            rfq_model_slugs=rfq_model_slugs,
            track_a_max_ratio=track_a_max_ratio,
            track_b_max_ratio=track_b_max_ratio,
        )
        for m in rfq_models
        if isinstance(m, dict) and str(m.get("slug") or "").strip()
    ]

    dual_track_allocations: dict[str, list[dict[str, Any]]] | None = None
    if dual_track_enabled:
        dual_track_allocations = {
            "track_a": [
                _select_model_roles(
                    str(m.get("slug") or "").strip(),
                    m,
                    pool,
                    bundle,
                    require_heterogeneous=require_heterogeneous, policy=policy,
                    fx_usd_to_cny=fx_usd_to_cny,
                    wholesale_mode=True,
                    s25_quotes=s25_quotes,
                    s25_status=s25_status,
                    s25_meta=s25_meta,
                    rfq_model_slugs=rfq_model_slugs,
                    track_a_max_ratio=track_a_max_ratio,
                    track_b_max_ratio=track_b_max_ratio,
                    track_filter="track_a",
                )
                for m in rfq_models
                if isinstance(m, dict) and str(m.get("slug") or "").strip()
            ],
            "track_b": [
                _select_model_roles(
                    str(m.get("slug") or "").strip(),
                    m,
                    pool,
                    bundle,
                    require_heterogeneous=require_heterogeneous, policy=policy,
                    fx_usd_to_cny=fx_usd_to_cny,
                    wholesale_mode=True,
                    s25_quotes=s25_quotes,
                    s25_status=s25_status,
                    s25_meta=s25_meta,
                    rfq_model_slugs=rfq_model_slugs,
                    track_a_max_ratio=track_a_max_ratio,
                    track_b_max_ratio=track_b_max_ratio,
                    track_filter="track_b",
                )
                for m in rfq_models
                if isinstance(m, dict) and str(m.get("slug") or "").strip()
            ],
        }

    priced_allocs = [a for a in allocations if a["tco"]["weighted_monthly_cny"] is not None]
    unpriced_models = [a["model"] for a in allocations if a["tco"]["weighted_monthly_cny"] is None]
    total_portfolio_cny = round(
        sum(float(a["tco"]["weighted_monthly_cny"]) for a in priced_allocs), 4
    )
    total_official_priced_cny = round(
        sum(float(a["tco"]["official_monthly_cny"] or 0.0) for a in priced_allocs), 4
    )
    total_official_cny = round(
        sum(float(a["tco"]["official_monthly_cny"] or 0.0) for a in allocations), 4
    )
    total_savings_cny = (
        round(total_official_priced_cny - total_portfolio_cny, 4) if total_official_priced_cny > 0 else 0.0
    )
    overall_discount_pct = (
        round((total_portfolio_cny / total_official_priced_cny) * 100.0, 2)
        if total_official_priced_cny > 0
        else None
    )

    selected_domains = sorted(
        {
            alloc[role]["domain"]
            for alloc in allocations
            for role in ("primary", "hot_backup", "overflow")
            if isinstance(alloc.get(role), dict) and alloc[role].get("domain")
        }
    )

    proposed = [a[r] for a in allocations for r in WEIGHTS if a.get(r)]
    approved = [r for r in proposed if not r["observation_only"]]
    active_ids = {route_id(r) for r in approved}
    observed = [{**identity(r), "observation_only": True} for r in rows if route_id(r) not in active_ids]
    seen = {route_key(r) for r in observed} | {route_key(r) for r in approved}
    for candidate in candidate_list.get("candidates", []):
        for model, quote in candidate.get("selected_quotes", {}).items():
            for protocol in quote.get("protocols") or [""]:
                entry = identity(dict(domain=candidate["domain"], model=model, group=quote.get("group_name"),
                                      protocol=protocol, price_version=quote.get("price_version") or bundle.data_version))
                if route_key(entry) not in seen:
                    seen.add(route_key(entry))
                    observed.append({**entry, "observation_only": True,
                                     "alias_mismatch": bool(quote.get("raw_model_alias_mismatch"))})
    # Domain-only historical approvals remain visible to old readers, never emitted as routes.
    if require_gate3 and candidate_list.get("schema_version") != "2.0" and not active_ids:
        selected_domains = sorted({r["domain"] for r in rows if r["domain"] in gate3_approved_domains
                                   and r["bill_xray_verdict"] in ("PASS", "CONDITIONAL")})
    released = bool(require_gate3 and approved)
    s25_summary_path = run_dir / "stage-2.5" / "onboarding-summary.json"
    post_login_summary = read_json(s25_summary_path) if s25_summary_path.is_file() else None

    portfolio_manifest: dict[str, Any] = {
        "schema_version": "2.0",
        "run_id": run_id,
        "generated_at": utc_now_iso(),
        "data_version": bundle.data_version,
        "provisional_pre_pilot": provisional_pre_pilot,
        "post_login_deliverable_summary": post_login_summary,
        "gate_3_verified": bool(require_gate3),
        "released": released,
        "released_routes": [identity(r) for r in approved] if released else [],
        "observation_only": observed,
        "role_weights": WEIGHTS,
        "score_dimensions": list(DIMENSIONS),
        "stress_test": [stress_case(a) for a in allocations],
        "gate_3_approver": gate3_approver,
        "require_heterogeneous": require_heterogeneous,
        "selected_domains": selected_domains,
        "any_spof_warning": any(bool(a["single_point_of_failure_warning"]) for a in allocations),
        "tco_summary": {
            "portfolio_monthly_cny": total_portfolio_cny,
            "official_priced_monthly_cny": total_official_priced_cny,
            "official_monthly_cny": total_official_cny,
            "monthly_savings_cny": total_savings_cny,
            "overall_discount_pct": overall_discount_pct,
            "priced_models_count": len(priced_allocs),
            "unpriced_models": unpriced_models,
        },
        "allocations": allocations,
        **({"dual_track_allocations": dual_track_allocations} if dual_track_allocations is not None else {}),
    }

    channel_manifest = _build_channel_manifest(run_id, allocations if released else [], bundle)
    decision_md = _render_decision_pack_md(portfolio_manifest)

    stage4_dir = run_dir / "stage-4"
    stage4_dir.mkdir(parents=True, exist_ok=True)
    write_redacted_json(stage4_dir / "portfolio-manifest.json", portfolio_manifest)
    write_redacted_json(stage4_dir / "channel-manifest.json", channel_manifest)
    (stage4_dir / "decision-pack.md").write_text(decision_md, encoding="utf-8")

    if not require_gate3:
        write_gate_template(
            run_dir,
            3,
            {
                "approved_portfolio_domains": sorted({r["domain"] for r in approved}),
                "approved_route_ids": sorted(active_ids),
                "selected_domains": selected_domains,
                "provisional_pre_pilot": provisional_pre_pilot,
                "tco_summary": portfolio_manifest["tco_summary"],
            },
        )

    return portfolio_manifest
