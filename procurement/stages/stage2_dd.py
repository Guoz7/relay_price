"""Stage 2: Pure-offline compliance due diligence and Gate-2 authorization preparation."""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from procurement.lib.gate import write_gate_template
from procurement.lib.loader import SnapshotBundle, load_frozen_bundle
from procurement.lib.manifest import sha256_file
from procurement.stages.stage1_shortlist import _analyze_volatility, _to_float


def safe_domain_slug(domain: str) -> str:
    """Convert a domain string into a filesystem-safe identifier."""
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", domain.strip().lower()).strip("._-")
    return cleaned or "unknown-domain"


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _count_hb_samples(hb_strip: str | None) -> int:
    if not hb_strip:
        return 0
    return sum(1 for ch in hb_strip if ch not in (".", "·", "-", "_", " "))


def _build_seven_gates(
    station: dict[str, Any],
    models_detail: list[dict[str, Any]],
) -> dict[str, Any]:
    deep = station.get("deep") if isinstance(station.get("deep"), dict) else {}
    uptime30d = _to_float(station.get("uptime30d"))
    median_ms = _to_float(station.get("median_ms"))
    hb_samples = _count_hb_samples(station.get("hb_strip"))
    rate_grade = str(station.get("rate_grade") or "L-D")
    rate_flag = station.get("rate_flag")
    trial_grade = station.get("trial_grade") or "UNKNOWN"
    support_grade = str(station.get("support_grade") or "NONE").upper()
    verif_level = str(station.get("verif_level") or "L0")
    min_topup = _to_float(station.get("min_topup_cny"))

    any_alias_mismatch = any(m["alias_drift_detected"] for m in models_detail)
    any_non_default_only = any(
        m.get("selected_quote") and m["selected_quote"].get("default_group_available") is False
        for m in models_detail
    )
    has_cache_quote = any(
        any(_to_float(q.get("cache_cny")) is not None for q in m["quotes"])
        for m in models_detail
    )

    turnstile = station.get("turnstile") if station.get("turnstile") is not None else deep.get("turnstile_enabled")
    reg_enabled = station.get("registration_enabled")
    if reg_enabled is None:
        reg_enabled = deep.get("registration_enabled", deep.get("register_enabled"))
    email_verify = station.get("email_verify") if station.get("email_verify") is not None else deep.get("email_verify_enabled")
    gate1_policy = station.get("gate1_policy") or "UNKNOWN"

    gate1 = {
        "gate": 1,
        "key": "window",
        "label": "开窗与入口可达性",
        "status": "warn" if turnstile else ("pass" if reg_enabled is not False else "fail"),
        "grade": "L-B" if (gate1_policy != "UNKNOWN" or turnstile is not None or reg_enabled is not None) else "L-D",
        "summary": (
            f"预探策略 {gate1_policy} · 存在人机验证盾" if turnstile
            else f"预探策略 {gate1_policy} · 开放注册" if reg_enabled is True
            else f"预探策略 {gate1_policy} · 暂停注册" if reg_enabled is False
            else f"预探策略 {gate1_policy} · 建议使用直连 API"
        ),
        "evidence": {
            "gate1_policy": gate1_policy,
            "gate1_detail": station.get("gate1_detail"),
            "registration_enabled": reg_enabled,
            "email_verify_enabled": email_verify,
            "turnstile_enabled": turnstile,
            "system": station.get("system_label") or deep.get("system"),
        },
    }

    gate2_grade = "L-A" if verif_level in ("L2+", "L4+") else ("L-C" if models_detail else "L-D")
    gate2 = {
        "gate": 2,
        "key": "model",
        "label": "模型报价与别名一致性",
        "status": "fail" if any_non_default_only else ("warn" if any_alias_mismatch or gate2_grade != "L-A" else "pass"),
        "grade": gate2_grade,
        "summary": (
            "存在非默认组才可用的模型" if any_non_default_only
            else "存在 raw_model_name 别名漂移，需 Stage 3 实测验真" if any_alias_mismatch
            else "价目表与模型覆盖齐全"
        ),
        "evidence": {
            "verif_level": verif_level,
            "model_count": station.get("model_count"),
            "any_alias_mismatch": any_alias_mismatch,
            "any_non_default_only": any_non_default_only,
        },
    }

    gate3_status = "pass" if rate_grade in ("L-A", "L-B") else ("warn" if rate_grade == "L-C" else "fail")
    gate3 = {
        "gate": 3,
        "key": "rate",
        "label": "汇率与充值倍率真实性",
        "status": gate3_status,
        "grade": rate_grade,
        "summary": f"汇率等级 {rate_grade} ({rate_flag or 'UNKNOWN'})",
        "evidence": {
            "rate_flag": rate_flag,
            "rate_grade": rate_grade,
            "rate_extracted": station.get("rate_extracted"),
            "topup_price": station.get("topup_price"),
            "rate_evidence": station.get("rate_evidence"),
        },
    }

    gate4_pass = uptime30d is not None and uptime30d >= 95.0 and hb_samples > 0
    gate4 = {
        "gate": 4,
        "key": "activity",
        "label": "稳定性与活跃可观测性",
        "status": "pass" if gate4_pass else ("warn" if (uptime30d or 0) >= 90.0 else "fail"),
        "grade": "L-B" if uptime30d is not None else "L-D",
        "summary": (
            f"30日抓价在线率 {uptime30d:.1f}% · 心跳样本 {hb_samples}"
            if uptime30d is not None
            else "缺少 30 日在线率记录"
        ),
        "evidence": {
            "uptime30d": uptime30d,
            "hb_samples": hb_samples,
            "status_page_url": station.get("status_page_url"),
            "uptime_kuma_enabled": deep.get("uptime_kuma_enabled"),
        },
    }

    gate5 = {
        "gate": 5,
        "key": "perf",
        "label": "延迟与缓存配置",
        "status": "warn",
        "grade": "L-B" if median_ms is not None else "L-D",
        "summary": (
            f"站级抓价中位延迟 {round(median_ms)}ms（非模型 TTFT，待 Stage 3 实测）"
            if median_ms is not None
            else "缺少站级延迟数据，待 Stage 3 实测"
        ),
        "evidence": {
            "site_scrape_median_ms": median_ms,
            "has_cache_quote": has_cache_quote,
        },
    }

    gate6_status = (
        "pass" if trial_grade in ("FREE", "LOW_ENTRY")
        else "warn" if trial_grade in ("CARD_KEY", "MID_ENTRY")
        else "fail" if trial_grade == "HIGH_ENTRY"
        else "unknown"
    )
    gate6 = {
        "gate": 6,
        "key": "trial",
        "label": "起充门槛与试跑成本",
        "status": gate6_status,
        "grade": "L-B" if trial_grade != "UNKNOWN" else "L-D",
        "summary": (
            f"起充门槛 ¥{min_topup:g} ({trial_grade})"
            if min_topup is not None
            else f"试跑评级 {trial_grade}"
        ),
        "evidence": {
            "trial_grade": trial_grade,
            "min_topup_cny": min_topup,
            "pay_methods": list(station.get("pay_methods") or []),
            "has_free": bool(station.get("has_free")),
        },
    }

    gate7_status = "pass" if support_grade in ("FULL", "BASIC") else ("warn" if support_grade == "DOCS_ONLY" else "fail")
    gate7 = {
        "gate": 7,
        "key": "support",
        "label": "客服与文档完备度",
        "status": gate7_status,
        "grade": "L-B" if support_grade != "NONE" else "L-D",
        "summary": station.get("support_summary") or f"支持等级 {support_grade}",
        "evidence": {
            "support_grade": support_grade,
            "support_summary": station.get("support_summary"),
            "doc_url": deep.get("doc_url"),
            "contact_info": deep.get("contact_info"),
            "policy_tags": list(deep.get("policy_tags") or []),
        },
    }

    return {
        "gate_1_window": gate1,
        "gate_2_model": gate2,
        "gate_3_rate": gate3,
        "gate_4_activity": gate4,
        "gate_5_perf": gate5,
        "gate_6_trial": gate6,
        "gate_7_support": gate7,
    }


def _build_rate_and_fx_risk(station: dict[str, Any]) -> dict[str, Any]:
    deep = station.get("deep") if isinstance(station.get("deep"), dict) else {}
    rate_grade = str(station.get("rate_grade") or "L-D")
    rate_flag = station.get("rate_flag")
    rate_extracted = _to_float(station.get("rate_extracted"))
    topup_price = _to_float(station.get("topup_price"))
    deep_fx = _to_float(deep.get("usd_exchange_rate"))
    deep_price = _to_float(deep.get("price"))

    warnings: list[str] = []
    if rate_grade == "L-C":
        warnings.append("汇率等级为 L-C（仅接口自报或单一来源），尚未经真实充值扣费核实，需在 Stage 3 完成 Bill X-Ray 三单对账。")
    elif rate_grade == "L-B":
        warnings.append("汇率等级为 L-B（多源交叉或核实已过保鲜期），建议小额试跑复验最新实际到账比例。")
    elif rate_grade == "L-D":
        warnings.append("汇率等级为 L-D，存在未核实或汇率冲突风险。")

    if rate_extracted is not None and topup_price is not None and topup_price > 0:
        diff_pct = abs(rate_extracted - topup_price) / topup_price
        if diff_pct > 0.05:
            warnings.append(
                f"站点接口 topup_price={topup_price} 与抓取汇率 rate_extracted={rate_extracted} 存在 >5% 差异。"
            )
    if deep_fx is not None and topup_price is not None and abs(deep_fx - topup_price) > 0.05:
        warnings.append(
            f"deep-enrichment 汇率 usd_exchange_rate={deep_fx} 与 topup_price={topup_price} 不一致。"
        )
    if rate_flag in ("AMBIGUOUS_73", "SUSPECTED_DEFAULT_73", "USD_FX_CONFLICT"):
        warnings.append(f"触发汇率异常标记 {rate_flag}，严禁按 1:1 乐观折算。")

    return {
        "rate_grade": rate_grade,
        "rate_flag": rate_flag,
        "rate_extracted": rate_extracted,
        "topup_price": topup_price,
        "rate_evidence": station.get("rate_evidence"),
        "min_topup_cny": _to_float(station.get("min_topup_cny")),
        "pay_methods": list(station.get("pay_methods") or []),
        "deep_usd_exchange_rate": deep_fx,
        "deep_price_multiplier": deep_price,
        "quota_display_type": deep.get("quota_display_type"),
        "risk_warnings": warnings,
    }


def _build_infra_profile(station: dict[str, Any]) -> dict[str, Any]:
    infra = station.get("infra") if isinstance(station.get("infra"), dict) else {}
    tls_valid = infra.get("tlsValid")
    tls_days = _to_float(infra.get("tlsDays"))
    risks: list[str] = []
    if tls_valid is False:
        risks.append("TLS 证书校验无效 (tlsValid=False)")
    elif tls_valid is None:
        risks.append("缺少 TLS 离线校验记录")
    if tls_days is not None and tls_days < 30:
        risks.append(f"TLS 证书剩余有效期仅 {int(tls_days)} 天 (<30 天)")
    if not infra.get("ip"):
        risks.append("缺少源站/CDN IP 记录，Stage 4 异构性校验将受限")

    return {
        "ip": infra.get("ip"),
        "asn": infra.get("asn"),
        "asnOrg": infra.get("asnOrg"),
        "cdn": infra.get("cdn"),
        "isCdn": infra.get("isCdn"),
        "country": infra.get("country"),
        "countryLabel": infra.get("countryLabel"),
        "server": infra.get("server"),
        "tlsValid": tls_valid,
        "tlsIssuer": infra.get("tlsIssuer"),
        "tlsExp": infra.get("tlsExp"),
        "tlsDays": tls_days,
        "h3": infra.get("h3"),
        "cors": infra.get("cors"),
        "protocols": infra.get("protocols") or {},
        "infra_risks": risks,
    }


def _build_manual_checks(
    station: dict[str, Any],
    candidate: dict[str, Any],
    models_detail: list[dict[str, Any]],
    rate_fx: dict[str, Any],
    infra_profile: dict[str, Any],
    require_invoice: bool,
) -> list[dict[str, str]]:
    deep = station.get("deep") if isinstance(station.get("deep"), dict) else {}
    policy_tags = [str(t) for t in (deep.get("policy_tags") or [])]

    checks: list[dict[str, str]] = [
        {
            "check_id": "wallet_topup_screenshot",
            "priority": "REQUIRED",
            "title": "人工实拍钱包充值页与到账截图留证",
            "reason": "用于 Gate 2 小额充值授权留痕，以及 Stage 3 Bill X-Ray 三单匹配（充前余额/支付回执/探活后余额）哈希验真。",
        }
    ]

    if rate_fx["rate_grade"] != "L-A" or rate_fx["risk_warnings"]:
        checks.append(
            {
                "check_id": "rate_tri_match_prep",
                "priority": "HIGH",
                "title": "核验实际充值到账比例与站内计费币种",
                "reason": (
                    f"当前汇率等级为 {rate_fx['rate_grade']}，"
                    + ("；".join(rate_fx["risk_warnings"]) if rate_fx["risk_warnings"] else "需实扣对账确认。")
                ),
            }
        )

    if require_invoice:
        supports_invoice_hint = any("发票" in t for t in policy_tags)
        checks.append(
            {
                "check_id": "invoice_entity_verification",
                "priority": "REQUIRED",
                "title": "开票主体与对公收款资质核验",
                "reason": (
                    "RFQ 要求合规开票；站点公开标签包含「支持发票」，仍须人工核对营业执照、税号及收款主体一致性。"
                    if supports_invoice_hint
                    else "RFQ 要求合规开票，但离线资料未标明支持发票，须人工联系客服确认能否开具增值税专票/普票及税率。"
                ),
            }
        )

    drift_models = [m["slug"] for m in models_detail if m["alias_drift_detected"]]
    if drift_models:
        checks.append(
            {
                "check_id": "model_alias_check",
                "priority": "HIGH",
                "title": "模型别名漂移实测核验",
                "reason": f"模型 {', '.join(drift_models)} 的 raw_model_name 与标准 slug 不一致，须在 Stage 3 验证真实返回模型。",
            }
        )

    non_default_models = [
        m["slug"]
        for m in models_detail
        if m.get("selected_quote") and m["selected_quote"].get("default_group_available") is False
    ]
    if non_default_models:
        checks.append(
            {
                "check_id": "group_token_binding",
                "priority": "MEDIUM",
                "title": "人工创建专属分组 API Key",
                "reason": f"模型 {', '.join(non_default_models)} 在 default 分组不可用，建 Key 时须绑定目标分组并核对分组倍率。",
            }
        )

    if infra_profile["infra_risks"]:
        checks.append(
            {
                "check_id": "infra_tls_watch",
                "priority": "MEDIUM",
                "title": "基础设施与 TLS 风险复核",
                "reason": "；".join(infra_profile["infra_risks"]),
            }
        )

    if int(candidate.get("cluster_size") or 1) > 1:
        checks.append(
            {
                "check_id": "cluster_exclusivity_check",
                "priority": "MEDIUM",
                "title": "同源关联簇排他性确认",
                "reason": (
                    f"属于同源簇 {candidate.get('owner_cluster_id')}（共 {candidate.get('cluster_size')} 站），"
                    "后续签批主备架构严禁从同一关联簇选热备。"
                ),
            }
        )

    return checks


def _render_dd_report(summary: dict[str, Any], dossiers: list[dict[str, Any]]) -> str:
    lines: list[str] = [
        f"# Stage 2 纯离线合规尽调报告 — {summary['run_id']}",
        "",
        f"- **数据版本**: `{summary['data_version']}`",
        f"- **尽调范围**: {summary['dd_count']} / {summary['candidate_count_total']} 家入围候选",
        f"- **建议单站试跑预算**: ¥{summary['pilot_budget_per_station_cny']:.2f}",
        f"- **建议 Gate 2 总试跑预算**: ¥{summary['suggested_total_pilot_budget_cny']:.2f}",
        "",
        "> **离线原则**：本阶段 100% 读取 `inputs/frozen-bundle.json` 与 `stage-1/candidate-list.json`，未发起任何公网探测请求。请在人工签署 `gates/gate-2-pending.yaml` 后再进入 Stage 3 小额试跑。",
        "",
        "## 1. 候选尽调总览",
        "",
        "| 排名 | 域名 | 综合分 | 汇率等级 | 客服 | 关联簇 | 源站/CDN IP | 30日最大涨价 | 需人工核验项 |",
        "|---:|---|---:|---|---|---|---:|---:|---:|",
    ]
    for d in dossiers:
        vol = d["volatility_30d"]
        ip_s = d["infra_profile"].get("ip") or "N/A"
        cl_s = d["cluster_affiliation"].get("owner_cluster_id") or "-"
        lines.append(
            f"| {d['rank']} | `{d['domain']}` | {d['enterprise_score']:.2f} | "
            f"{d['rate_and_fx_risk']['rate_grade']} | {d['support_grade']} | `{cl_s}` | "
            f"`{ip_s}` | {vol['max_hike_30d_pct']:.1f}% | {len(d['manual_checks_required'])} |"
        )
    if not dossiers:
        lines.append("| - | *无候选站点* | - | - | - | - | - | - | - |")

    lines.extend(["", "## 2. 分站尽调明细与人工核验清单", ""])
    for d in dossiers:
        lines.append(f"### #{d['rank']} `{d['domain']}` (综合分 {d['enterprise_score']:.2f})")
        lines.append("")
        cl = d["cluster_affiliation"]
        peers = ", ".join(cl["cluster_peers"][:6]) if cl["cluster_peers"] else "无"
        signals = ", ".join(cl["cluster_signals"]) if cl["cluster_signals"] else "无"
        lines.append(f"- **同源簇**: `{cl['owner_cluster_id'] or '独立单站'}` (规模 {cl['cluster_size']}，信号: {signals}，同簇域名: {peers})")
        inf = d["infra_profile"]
        lines.append(
            f"- **基础设施**: IP=`{inf.get('ip') or 'N/A'}` · ASN=`{inf.get('asn') or 'N/A'}` "
            f"({inf.get('cdn') or inf.get('asnOrg') or '未知'}) · TLS=`{inf.get('tlsValid')}` (剩 {inf.get('tlsDays')} 天) · 协议=`{inf.get('protocols')}`"
        )
        rfx = d["rate_and_fx_risk"]
        lines.append(
            f"- **汇率与起充**: 等级 `{rfx['rate_grade']}` (`{rfx['rate_flag']}`), 标称汇率={rfx['topup_price']}, "
            f"提取汇率={rfx['rate_extracted']}, 起充=¥{rfx['min_topup_cny']}, 支付={rfx['pay_methods']}"
        )
        if rfx["risk_warnings"]:
            lines.append(f"- **汇率风险提示**: {'；'.join(rfx['risk_warnings'])}")
        vol = d["volatility_30d"]
        lines.append(
            f"- **30日异动**: 涨价次数={vol['hike_count_30d']} (最大涨幅 {vol['max_hike_30d_pct']:.1f}%), "
            f"配置变更={vol['config_change_count_30d']} 次"
        )
        lines.append("- **模型与别名明细**:")
        for md in d["models_detail"]:
            sq = md.get("selected_quote") or {}
            lines.append(
                f"  - `{md['slug']}`: 选用分组=`{sq.get('group_name')}`, raw_model_name=`{sq.get('raw_model_name')}`, "
                f"别名漂移={md['alias_drift_detected']}, 分组倍率={sq.get('group_ratio')}, "
                f"In/Out=¥{sq.get('input_cny')}/¥{sq.get('output_cny')}, 默认组可用={sq.get('default_group_available')}"
            )
        lines.append("- **人工核验清单 (`manual_checks_required`)**:")
        for chk in d["manual_checks_required"]:
            lines.append(f"  - [{chk['priority']}] **{chk['title']}**: {chk['reason']}")
        lines.append("")

    return "\n".join(lines)


def run_stage2(run_dir: Path, top_k: int | None = None) -> dict[str, Any]:
    """Run pure-offline Stage 2 due diligence and pre-populate Gate 2 template."""
    run_path = Path(run_dir)
    bundle: SnapshotBundle = load_frozen_bundle(run_path)
    candidate_list = _read_json(run_path / "stage-1" / "candidate-list.json")
    rfq_norm = _read_json(run_path / "stage-0" / "rfq-spec.json")

    run_id = str(candidate_list.get("run_id") or run_path.name)
    all_candidates = list(candidate_list.get("candidates") or [])
    if top_k is not None:
        selected_candidates = all_candidates[: max(0, int(top_k))]
    else:
        selected_candidates = all_candidates

    rfq_models = [m for m in (rfq_norm.get("models") or []) if isinstance(m, dict) and m.get("slug")]
    compliance = rfq_norm.get("compliance") or {}
    budget = rfq_norm.get("budget") or {}
    require_invoice = bool(compliance.get("require_invoice"))
    max_hike_limit = _to_float(compliance.get("max_price_hike_30d_pct"))
    if max_hike_limit is None:
        max_hike_limit = 30.0
    pilot_per_station = _to_float(budget.get("pilot_per_station_cny"))
    if pilot_per_station is None or pilot_per_station <= 0:
        pilot_per_station = 20.0

    # Index quotes by (slug, domain_lower)
    quotes_by_slug_dom: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for slug, rows in (bundle.market_quotes or {}).items():
        dom_map: dict[str, list[dict[str, Any]]] = {}
        for row in rows or []:
            dom = str(row.get("domain") or "").strip().lower()
            if dom:
                dom_map.setdefault(dom, []).append(row)
        quotes_by_slug_dom[slug] = dom_map

    # Station lookup (case-insensitive)
    stations_by_lower = {
        str(v.get("domain") or k).strip().lower(): v
        for k, v in (bundle.stations or {}).items()
    }

    stage2_dir = run_path / "stage-2"
    stage2_dir.mkdir(parents=True, exist_ok=True)

    dossiers: list[dict[str, Any]] = []
    summary_items: list[dict[str, Any]] = []

    for cand in selected_candidates:
        domain = str(cand.get("domain") or "").strip()
        dom_lower = domain.lower()
        safe_dom = safe_domain_slug(domain)
        station = stations_by_lower.get(dom_lower, {})
        deep = station.get("deep") if isinstance(station.get("deep"), dict) else {}

        models_detail: list[dict[str, Any]] = []
        cand_selected = cand.get("selected_quotes") or {}
        for m in rfq_models:
            slug = str(m["slug"]).strip()
            all_q = list(quotes_by_slug_dom.get(slug, {}).get(dom_lower, []))
            sel_q = cand_selected.get(slug)
            alias_drift = any(
                bool(q.get("raw_model_alias_mismatch"))
                or (
                    q.get("raw_model_name")
                    and str(q["raw_model_name"]).strip().lower() != slug.lower()
                )
                for q in all_q
            )
            models_detail.append(
                {
                    "slug": slug,
                    "required": bool(m.get("required", True)),
                    "quote_count": len(all_q),
                    "selected_quote": sel_q,
                    "alias_drift_detected": alias_drift,
                    "quotes": [
                        {
                            "group_name": q.get("group_name"),
                            "group_ratio": q.get("group_ratio"),
                            "lane": q.get("lane"),
                            "kind": q.get("kind"),
                            "input_cny": q.get("input_cny"),
                            "output_cny": q.get("output_cny"),
                            "cache_cny": q.get("cache_cny"),
                            "call_cny": q.get("call_cny"),
                            "monthly_cny": q.get("monthly_cny"),
                            "is_free": bool(q.get("is_free")),
                            "raw_model_name": q.get("raw_model_name"),
                            "raw_model_alias_mismatch": bool(q.get("raw_model_alias_mismatch")),
                            "default_group_available": q.get("default_group_available"),
                            "protocols": list(q.get("protocols") or []),
                        }
                        for q in all_q
                    ],
                }
            )

        seven_gates = _build_seven_gates(station, models_detail)
        rate_and_fx_risk = _build_rate_and_fx_risk(station)
        vol_stats = _analyze_volatility(station, max_hike_limit)
        volatility_30d = {
            **vol_stats,
            "changes_30d": list(station.get("changes_30d") or []),
            "config_changes": list(station.get("config_changes") or []),
        }
        cluster_affiliation = {
            "owner_cluster_id": station.get("owner_cluster_id") or cand.get("owner_cluster_id"),
            "cluster_size": int(station.get("cluster_size") or cand.get("cluster_size") or 1),
            "cluster_peers": list(station.get("cluster_peers") or cand.get("cluster_peers") or []),
            "cluster_signals": list(station.get("cluster_signals") or []),
        }
        infra_profile = _build_infra_profile(station)
        manual_checks = _build_manual_checks(
            station=station,
            candidate=cand,
            models_detail=models_detail,
            rate_fx=rate_and_fx_risk,
            infra_profile=infra_profile,
            require_invoice=require_invoice,
        )

        dd_record: dict[str, Any] = {
            "schema_version": "1.1",
            "run_id": run_id,
            "data_version": bundle.data_version,
            "rank": cand.get("rank"),
            "domain": domain,
            "safe_domain": safe_dom,
            "name": cand.get("name") or station.get("name") or domain,
            "enterprise_score": cand.get("enterprise_score"),
            "score_breakdown": cand.get("score_breakdown"),
            "support_grade": cand.get("support_grade") or station.get("support_grade") or "NONE",
            "channel_tags": list(cand.get("channel_tags") or station.get("channel_tags") or []),
            "seven_gates": seven_gates,
            "models_detail": models_detail,
            "rate_and_fx_risk": rate_and_fx_risk,
            "volatility_30d": volatility_30d,
            "cluster_affiliation": cluster_affiliation,
            "infra_profile": infra_profile,
            "station_dossier_context": {
                "system": station.get("system_label") or deep.get("system"),
                "site_name": deep.get("site_name"),
                "contact_info": deep.get("contact_info"),
                "contact_badges": list(station.get("contact_badges") or []),
                "status_page_url": station.get("status_page_url"),
                "doc_url": deep.get("doc_url"),
                "policy_tags": list(deep.get("policy_tags") or []),
                "notice_excerpt": station.get("notice_excerpt") or deep.get("notice_excerpt"),
                "about_excerpt": deep.get("about_excerpt"),
            },
            "manual_checks_required": manual_checks,
        }

        dd_path = stage2_dir / f"dd-{safe_dom}.json"
        _write_json(dd_path, dd_record)
        dossiers.append(dd_record)

        summary_items.append(
            {
                "rank": cand.get("rank"),
                "domain": domain,
                "safe_domain": safe_dom,
                "dd_file": f"stage-2/dd-{safe_dom}.json",
                "dd_sha256": sha256_file(dd_path),
                "enterprise_score": cand.get("enterprise_score"),
                "rate_grade": rate_and_fx_risk["rate_grade"],
                "support_grade": dd_record["support_grade"],
                "owner_cluster_id": cluster_affiliation["owner_cluster_id"],
                "ip": infra_profile.get("ip"),
                "risk_warning_count": len(rate_and_fx_risk["risk_warnings"]) + len(infra_profile["infra_risks"]),
                "manual_check_count": len(manual_checks),
            }
        )

    watch = {c["domain"] for c in all_candidates if c.get("observation_only")}
    approved_domains = [d["domain"] for d in dossiers if d["domain"] not in watch]
    suggested_total_budget = round(len(approved_domains) * pilot_per_station, 2)

    summary_payload: dict[str, Any] = {
        "schema_version": "1.1",
        "run_id": run_id,
        "data_version": bundle.data_version,
        "offline_only": True,
        "candidate_count_total": len(all_candidates),
        "dd_count": len(dossiers),
        "top_k": top_k,
        "recommended_pilot_domains": approved_domains,
        "pilot_budget_per_station_cny": pilot_per_station,
        "suggested_total_pilot_budget_cny": suggested_total_budget,
        "dossiers": summary_items,
    }
    summary_path = stage2_dir / "dd-summary.json"
    _write_json(summary_path, summary_payload)

    report_path = stage2_dir / "dd-report.md"
    report_path.write_text(_render_dd_report(summary_payload, dossiers), encoding="utf-8")

    gate_context = {
        "run_id": run_id,
        "data_version": bundle.data_version,
        "approved_domains": approved_domains,
        "suggested_domains": approved_domains,
        "pilot_per_station_cny": pilot_per_station,
        "authorized_pilot_budget_cny": suggested_total_budget,
        "suggested_pilot_budget_cny": suggested_total_budget,
        "dd_count": len(dossiers),
        "manual_checks_summary": [
            {
                "domain": d["domain"],
                "checks": [c["check_id"] for c in d["manual_checks_required"]],
            }
            for d in dossiers
        ],
    }
    gate2_path = write_gate_template(run_path, 2, gate_context)

    return {
        "run_id": run_id,
        "data_version": bundle.data_version,
        "dd_count": len(dossiers),
        "recommended_pilot_domains": approved_domains,
        "suggested_total_pilot_budget_cny": suggested_total_budget,
        "dd_summary_path": str(summary_path),
        "dd_report_path": str(report_path),
        "gate2_template_path": str(gate2_path),
    }
