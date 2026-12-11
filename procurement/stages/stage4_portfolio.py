"""Stage 4 heterogeneous portfolio builder, TCO calculator, channel manifest & decision pack."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from procurement.lib.gate import check_gate, write_gate_template
from procurement.lib.loader import SnapshotBundle, load_frozen_bundle
from procurement.stages.stage3_benchmark import read_json, utc_now_iso, write_redacted_json

DEFAULT_USD_TO_CNY = 7.25
PRIMARY_TRAFFIC_SHARE = 0.85
BACKUP_TRAFFIC_SHARE = 0.15


def secret_placeholder_for_domain(domain: str) -> str:
    """Return environment-variable placeholder string for a station API key (never a real key)."""
    token = re.sub(r"[^A-Z0-9]+", "_", domain.strip().upper()).strip("_") or "STATION"
    return f"${{SECRET_KEY_{token}}}"


def check_heterogeneity(primary_station: dict[str, Any], candidate_station: dict[str, Any]) -> dict[str, Any]:
    """Evaluate three-axis heterogeneity between primary and backup stations.

    Enforces:
    - different owner_cluster_id (when both non-empty, plus cluster_peers check)
    - different infra.ip (when both non-empty)
    - different asn / cdn / server_fingerprint (best-effort preference, explicitly reported)
    """
    p_dom = str(primary_station.get("domain") or "").strip().lower()
    c_dom = str(candidate_station.get("domain") or "").strip().lower()

    c1 = str(primary_station.get("owner_cluster_id") or "").strip().lower()
    c2 = str(candidate_station.get("owner_cluster_id") or "").strip().lower()
    peers1 = {str(p).strip().lower() for p in (primary_station.get("cluster_peers") or []) if str(p).strip()}
    peers2 = {str(p).strip().lower() for p in (candidate_station.get("cluster_peers") or []) if str(p).strip()}
    same_cluster = (bool(c1) and bool(c2) and c1 == c2) or (c_dom in peers1) or (p_dom in peers2)
    cluster_distinct = not same_cluster

    infra1 = primary_station.get("infra") if isinstance(primary_station.get("infra"), dict) else {}
    infra2 = candidate_station.get("infra") if isinstance(candidate_station.get("infra"), dict) else {}

    ip1 = str(infra1.get("ip") or "").strip()
    ip2 = str(infra2.get("ip") or "").strip()
    ip_distinct = not (ip1 and ip2 and ip1 == ip2)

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

    return {
        "cluster_distinct": cluster_distinct,
        "ip_distinct": ip_distinct,
        "cdn_or_asn_distinct": cdn_or_asn_distinct,
        "passed": bool(cluster_distinct and ip_distinct),
        "primary_cluster": c1 or None,
        "candidate_cluster": c2 or None,
        "primary_ip": ip1 or None,
        "candidate_ip": ip2 or None,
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


def _best_quote_for_domain(quotes: list[dict[str, Any]], domain: str) -> dict[str, Any] | None:
    dom_quotes = [q for q in quotes if str(q.get("domain") or "").strip().lower() == domain]
    if not dom_quotes:
        return None

    def key_fn(q: dict[str, Any]) -> tuple[int, float, str, str]:
        default_pref = 0 if q.get("default_group_available") or str(q.get("group_name") or "").lower() == "default" else 1
        in_p = float(q.get("input_cny") if q.get("input_cny") is not None else 1e9)
        out_p = float(q.get("output_cny") if q.get("output_cny") is not None else 1e9)
        return (default_pref, in_p + out_p, str(q.get("group_name") or ""), str(q.get("lane") or ""))

    return sorted(dom_quotes, key=key_fn)[0]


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
            "stage1_rank": idx + 1,
            "enterprise_score": float(c.get("enterprise_score", c.get("score", 0.0))) if isinstance(c, dict) else 0.0,
        }

    acc_path = run_dir / "stage-3" / "acceptance-summary.json"
    acceptance_doc: dict[str, Any] | None = read_json(acc_path) if acc_path.is_file() else None

    provisional_pre_pilot = True
    eligible_domains = list(ordered_domains)

    if isinstance(acceptance_doc, dict) and isinstance(acceptance_doc.get("stations"), dict):
        stations_acc = acceptance_doc["stations"]
        has_live = any(
            bool(info.get("has_live_benchmark")) or (bool(info.get("bill_xray_present")) and not info.get("benchmark_dry_run"))
            for info in stations_acc.values()
        )
        if has_live:
            provisional_pre_pilot = False
            live_ok = {
                dom
                for dom, info in stations_acc.items()
                if info.get("eligible_for_live_portfolio") is True
            }
            eligible_domains = [d for d in ordered_domains if d in live_ok]
            for d in sorted(live_ok):
                if d not in cand_map and d in bundle.stations:
                    cand_map[d] = {"domain": d, "stage1_rank": len(cand_map) + 1, "enterprise_score": 0.0}
                    eligible_domains.append(d)

    if gate3_approved_domains:
        allow = {str(d).strip().lower() for d in gate3_approved_domains if str(d).strip()}
        eligible_domains = [d for d in eligible_domains if d in allow]

    pool: list[dict[str, Any]] = []
    for dom in eligible_domains:
        st = bundle.stations.get(dom)
        if not isinstance(st, dict):
            continue
        meta = cand_map.get(dom, {"stage1_rank": 9999, "enterprise_score": 0.0})
        pool.append({**st, "domain": dom, "stage1_rank": meta["stage1_rank"], "enterprise_score": meta["enterprise_score"]})

    return pool, provisional_pre_pilot, acceptance_doc


def _select_model_roles(
    slug: str,
    model_spec: dict[str, Any],
    pool: list[dict[str, Any]],
    bundle: SnapshotBundle,
    require_heterogeneous: bool,
    fx_usd_to_cny: float,
) -> dict[str, Any]:
    in_m, out_m, cache_m = _model_monthly_volume_m(model_spec)
    quotes = bundle.market_quotes.get(slug, [])

    candidates_with_quote: list[tuple[dict[str, Any], dict[str, Any], float | None]] = []
    for st in pool:
        q = _best_quote_for_domain(quotes, st["domain"])
        if q is None:
            continue
        m_cost = _quote_monthly_cny(q, in_m, out_m, cache_m)
        candidates_with_quote.append((st, q, m_cost))

    candidates_with_quote.sort(
        key=lambda item: (
            item[0]["stage1_rank"],
            item[2] if item[2] is not None else 1e9,
            item[0]["domain"],
        )
    )

    official_map = _extract_official_map(bundle)
    if not candidates_with_quote:
        off_cny = _official_monthly_cny(official_map.get(slug), in_m, out_m, cache_m, fx_usd_to_cny)
        return {
            "model": slug,
            "monthly_volume_m": {"input": in_m, "output": out_m, "cache": cache_m},
            "primary": None,
            "hot_backup": None,
            "overflow": None,
            "diversity_checks": None,
            "single_point_of_failure_warning": True,
            "rejected_same_origin_candidates": [],
            "tco": {
                "official_monthly_cny": off_cny,
                "primary_monthly_cny": None,
                "hot_backup_monthly_cny": None,
                "weighted_monthly_cny": None,
                "monthly_savings_cny": None,
                "discount_vs_official_pct": None,
            },
        }

    p_st, p_q, p_cost = candidates_with_quote[0]

    hot_backup_tuple: tuple[dict[str, Any], dict[str, Any], float | None, dict[str, Any]] | None = None
    fallback_passed: tuple[dict[str, Any], dict[str, Any], float | None, dict[str, Any]] | None = None
    rejected_same_origin: list[dict[str, Any]] = []

    for st, q, m_cost in candidates_with_quote[1:]:
        div = check_heterogeneity(p_st, st)
        if not require_heterogeneous or div["passed"]:
            if div["cdn_or_asn_distinct"]:
                hot_backup_tuple = (st, q, m_cost, div)
                break
            if fallback_passed is None:
                fallback_passed = (st, q, m_cost, div)
        else:
            rejected_same_origin.append({"domain": st["domain"], "diversity_checks": div})

    if hot_backup_tuple is None:
        hot_backup_tuple = fallback_passed

    spof_warning = hot_backup_tuple is None

    used_domains = {p_st["domain"]}
    if hot_backup_tuple is not None:
        used_domains.add(hot_backup_tuple[0]["domain"])

    overflow_tuple: tuple[dict[str, Any], dict[str, Any], float | None, dict[str, Any]] | None = None
    for st, q, m_cost in candidates_with_quote[1:]:
        if st["domain"] in used_domains:
            continue
        div = check_heterogeneity(p_st, st)
        if div["passed"] or not require_heterogeneous:
            overflow_tuple = (st, q, m_cost, div)
            break

    def pack_role(st: dict[str, Any], q: dict[str, Any], m_cost: float | None, div: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "domain": st["domain"],
            "name": st.get("name"),
            "grade": st.get("grade"),
            "rate_grade": st.get("rate_grade"),
            "owner_cluster_id": st.get("owner_cluster_id"),
            "infra_ip": (st.get("infra") or {}).get("ip"),
            "infra_asn": (st.get("infra") or {}).get("asn"),
            "infra_cdn": (st.get("infra") or {}).get("cdn"),
            "group_name": q.get("group_name"),
            "raw_model_name": q.get("raw_model_name") or slug,
            "raw_model_alias_mismatch": bool(q.get("raw_model_alias_mismatch")),
            "input_cny": q.get("input_cny"),
            "output_cny": q.get("output_cny"),
            "cache_cny": q.get("cache_cny"),
            "estimated_monthly_cny": round(m_cost, 4) if m_cost is not None else None,
            **({"diversity_checks": div} if div is not None else {}),
        }

    primary_rec = pack_role(p_st, p_q, p_cost)
    backup_rec = pack_role(*hot_backup_tuple) if hot_backup_tuple is not None else None
    overflow_rec = pack_role(*overflow_tuple) if overflow_tuple is not None else None

    b_cost = hot_backup_tuple[2] if hot_backup_tuple is not None else None
    if p_cost is not None and b_cost is not None:
        weighted_cny: float | None = round(p_cost * PRIMARY_TRAFFIC_SHARE + b_cost * BACKUP_TRAFFIC_SHARE, 4)
    elif p_cost is not None:
        weighted_cny = round(p_cost, 4)
    else:
        weighted_cny = None
    off_cny = _official_monthly_cny(official_map.get(slug), in_m, out_m, cache_m, fx_usd_to_cny)
    savings_cny = round(off_cny - weighted_cny, 4) if (off_cny is not None and weighted_cny is not None) else None
    discount_pct = round((weighted_cny / off_cny) * 100.0, 2) if (off_cny and off_cny > 0 and weighted_cny is not None) else None

    return {
        "model": slug,
        "monthly_volume_m": {"input": in_m, "output": out_m, "cache": cache_m},
        "primary": primary_rec,
        "hot_backup": backup_rec,
        "overflow": overflow_rec,
        "diversity_checks": hot_backup_tuple[3] if hot_backup_tuple is not None else None,
        "single_point_of_failure_warning": spof_warning,
        "rejected_same_origin_candidates": rejected_same_origin,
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

    by_domain_role: dict[tuple[str, str], dict[str, Any]] = {}
    for alloc in allocations:
        slug = alloc["model"]
        for role in ("primary", "hot_backup", "overflow"):
            rec = alloc.get(role)
            if not isinstance(rec, dict) or not rec.get("domain"):
                continue
            dom = rec["domain"]
            key = (dom, role)
            entry = by_domain_role.setdefault(
                key,
                {
                    "domain": dom,
                    "role": role,
                    "priority": role_priority[role],
                    "weight": role_weight[role],
                    "base_url": f"https://{dom}/v1",
                    "api_key": secret_placeholder_for_domain(dom),
                    "group": rec.get("group_name") or "default",
                    "protocols": (bundle.stations.get(dom, {}).get("infra") or {}).get("protocols") or {},
                    "models": [],
                    "model_mapping": {},
                },
            )
            if slug not in entry["models"]:
                entry["models"].append(slug)
            raw_name = rec.get("raw_model_name")
            if raw_name and raw_name != slug:
                entry["model_mapping"][slug] = raw_name

    for (_, _), ch in sorted(by_domain_role.items(), key=lambda kv: (-kv[1]["priority"], kv[0][0])):
        channels.append(ch)

    return {
        "schema_version": "1.1",
        "run_id": run_id,
        "generated_at": utc_now_iso(),
        "secret_policy": "PLACEHOLDER_ONLY_NEVER_EMBED_LIVE_KEYS",
        "channels": channels,
    }


def _render_decision_pack_md(manifest: dict[str, Any]) -> str:
    provisional = manifest["provisional_pre_pilot"]
    tco = manifest["tco_summary"]
    lines: list[str] = [
        f"# 企业 AI API 采购组合决策包 ({manifest['run_id']})",
        "",
        f"- 生成时间: `{manifest['generated_at']}`",
        f"- 数据版本: `{manifest['data_version']}`",
        f"- 实测状态: {'**⚠️ PoC 前预审草案 (`provisional_pre_pilot: true`) — 尚未完成 Stage 3 真实实测与三单对账**' if provisional else '**✅ 已通过 Stage 3 实测与 Bill X-Ray 三单对账**'}",
        "",
        "## 1. 三方评审摘要（管理层 / 技术 / 财务）",
        "- **管理层**: 核对组合月度 TCO 节省与供应链单点故障（SPOF）风险。",
        "- **技术团队**: 核对 Primary/Hot Backup/Overflow 三异构隔离（不同 `owner_cluster_id`、不同 IP、尽量不同 ASN/CDN）及工具调用/参数边界兼容性。",
        "- **财务团队**: 核对「三流一致」闭环（资金支付流 + 发票主体流 + 业务充值额度与 Bill X-Ray 三单哈希流）。",
        "",
        "## 2. 组合加权 TCO 对比",
        f"- 组合月度预估总支出（仅已报价模型）: **¥{tco['portfolio_monthly_cny']}**",
        f"- 官方直连可比基准（已报价模型）: **¥{tco.get('official_priced_monthly_cny', tco['official_monthly_cny'])}**（全清单官方基准 ¥{tco['official_monthly_cny']}）",
        f"- 预计月度节省（可比模型）: **¥{tco['monthly_savings_cny']}**（相对官网折率: `{tco['overall_discount_pct']}%`）",
        *(
            [f"- 待核价模型（当前快照缺明码单价，未纳入合计）: `{'`, `'.join(tco['unpriced_models'])}`"]
            if tco.get("unpriced_models")
            else []
        ),
        "",
        "| 模型 | Primary | Hot Backup | Overflow | 官网月费(CNY) | 组合月费(CNY) | 月节省(CNY) | SPOF 警告 |",
        "| --- | --- | --- | --- | ---: | ---: | ---: | --- |",
    ]

    for alloc in manifest["allocations"]:
        p = (alloc.get("primary") or {}).get("domain") or "无"
        b = (alloc.get("hot_backup") or {}).get("domain") or "无"
        o = (alloc.get("overflow") or {}).get("domain") or "无"
        mt = alloc["tco"]
        spof = "⚠️ YES" if alloc["single_point_of_failure_warning"] else "NO"
        w_str = f"{mt['weighted_monthly_cny']}" if mt["weighted_monthly_cny"] is not None else "待核价"
        sav_str = f"{mt['monthly_savings_cny']}" if mt["monthly_savings_cny"] is not None else "待核价"
        lines.append(
            f"| `{alloc['model']}` | {p} | {b} | {o} | {mt['official_monthly_cny']} | "
            f"{w_str} | {sav_str} | {spof} |"
        )

    lines.extend(
        [
            "",
            "## 3. 三异构主备与同源防踩坑核验",
            "| 模型 | Primary Cluster / IP | Backup Cluster / IP | Cluster 异构 | IP 异构 | ASN/CDN 异构 | 异构通过 |",
            "| --- | --- | --- | --- | --- | --- | --- |",
        ]
    )

    for alloc in manifest["allocations"]:
        p = alloc.get("primary") or {}
        b = alloc.get("hot_backup") or {}
        div = alloc.get("diversity_checks") or {}
        lines.append(
            f"| `{alloc['model']}` | {p.get('owner_cluster_id') or '-'} / {p.get('infra_ip') or '-'} | "
            f"{b.get('owner_cluster_id') or '-'} / {b.get('infra_ip') or '-'} | "
            f"{div.get('cluster_distinct')} | {div.get('ip_distinct')} | {div.get('cdn_or_asn_distinct')} | "
            f"{div.get('passed', False)} |"
        )

    lines.extend(
        [
            "",
            "## 4. 财务「三流一致」核验清单",
            "- [ ] **资金流**: 对公转账/实名支付回执（`payment_receipt_sha256`）与收款账户一致",
            "- [ ] **发票流**: 开票主体资质、税率及款项内容核验完成",
            "- [ ] **业务流**: 充值前钱包截图（`pre_topup_shot_sha256`）+ 实测后钱包截图（`post_probe_shot_sha256`）+ Bill X-Ray 漂移 <= 15%",
            "- [ ] **密钥安全**: `channel-manifest.json` 仅使用 `${SECRET_KEY_...}` 占位符，生产密钥线下注入网关",
            "",
        ]
    )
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

    pool, provisional_pre_pilot, _ = _resolve_eligible_pool(
        run_dir, bundle, candidate_list, gate3_approved_domains=gate3_approved_domains
    )

    allocations = [
        _select_model_roles(
            str(m.get("slug") or "").strip(),
            m,
            pool,
            bundle,
            require_heterogeneous=require_heterogeneous,
            fx_usd_to_cny=fx_usd_to_cny,
        )
        for m in rfq_models
        if isinstance(m, dict) and str(m.get("slug") or "").strip()
    ]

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

    portfolio_manifest: dict[str, Any] = {
        "schema_version": "1.1",
        "run_id": run_id,
        "generated_at": utc_now_iso(),
        "data_version": bundle.data_version,
        "provisional_pre_pilot": provisional_pre_pilot,
        "gate_3_verified": bool(require_gate3),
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
    }

    channel_manifest = _build_channel_manifest(run_id, allocations, bundle)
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
                "approved_portfolio_domains": selected_domains,
                "selected_domains": selected_domains,
                "provisional_pre_pilot": provisional_pre_pilot,
                "tco_summary": portfolio_manifest["tco_summary"],
            },
        )

    return portfolio_manifest
