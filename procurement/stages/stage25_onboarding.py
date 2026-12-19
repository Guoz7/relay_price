"""Stage 2.5: Standardized Registered Account & Post-Login Deliverable Pack (v1.2).

Enforces the enterprise procurement delivery contract:
A supplier candidate is NOT considered delivered based on unauthenticated public
catalog scraping alone. Standardized delivery requires a registered account logged
into the supplier's live console, capturing both structured post-login state
(real wallet top-up exchange rate, logged-in group/model pricing, test API key
binding, billing logs) and SHA-256 verified screenshots of the live console views.

Security redline:
- Never store plaintext passwords, cookies, JWTs, or raw API keys in run artifacts.
- Account credentials live in external vault references (`account_vault_ref`), and
  API keys use `${SECRET_KEY_<DOMAIN>}` placeholders.
"""
from __future__ import annotations

import json
import re
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from procurement.lib.loader import sanitize_artifact
from procurement.lib.manifest import scan_dir_for_secret_leaks, sha256_file
from procurement.stages.stage1_shortlist import review_counts
from procurement.stages.stage2_dd import safe_domain_slug
from procurement.stages.stage3_benchmark import read_json, write_redacted_json

SCHEMA_VERSION = "1.2"
MIN_REAL_PNG_BYTES = 10_000
KNOWN_BLANK_SHOT_SHA256_PREFIXES: tuple[str, ...] = ("99db2a93b06f",)
_INVALID_POST_LOGIN_PATH_SEGMENTS = frozenset(
    {"403", "404", "500", "error", "forbidden", "unauthorized", "login", "sign-in", "signin", "register", "sign-up", "signup"}
)
_PRICING_MISROUTED_PATHS: tuple[str, ...] = (
    "/dashboard/overview",
    "/console/overview",
    "/overview",
    "/console",
    "/dashboard",
)
_URL_IN_NOTES_RE = re.compile(r"https?://[^\s)\"'<>]+", re.I)

REQUIRED_POST_LOGIN_VIEWS: tuple[dict[str, Any], ...] = (
    {
        "view_id": "01_dashboard",
        "filename": "01_dashboard.png",
        "label": "登录后总览 / 账号与分组",
        "required_for_delivery": True,
        "what_to_verify": "登录态账号名/ID、当前默认分组、余额展示、站内最新公告",
    },
    {
        "view_id": "02_wallet_topup",
        "filename": "02_wallet_topup.png",
        "label": "钱包充值 / 真实汇率与起充",
        "required_for_delivery": True,
        "what_to_verify": "实际人民币兑换比例（1 美元额度 = ? 元人民币）、起充门槛、支付方式/发卡页、开票说明",
    },
    {
        "view_id": "03_pricing_logged_in",
        "filename": "03_pricing_logged_in.png",
        "label": "登录后模型广场 / 真实组内价格",
        "required_for_delivery": True,
        "what_to_verify": "登录后目标模型（如 gemini）实际可见分组、倍率、输入/输出/缓存单价，与公开快照逐项比对",
    },
    {
        "view_id": "04_tokens",
        "filename": "04_tokens.png",
        "label": "令牌管理 / 测试 Key 配置",
        "required_for_delivery": True,
        "what_to_verify": "已创建隔离测试 Key 的名称、绑定分组、限额配置（截图与文本均隐藏密钥明文）",
    },
    {
        "view_id": "05_billing_logs",
        "filename": "05_billing_logs.png",
        "label": "消费日志 / 真实扣费记录",
        "required_for_delivery": False,
        "what_to_verify": "实测调用后控制台逐笔消费明细（模型名、token 数、实扣额度），供 Bill X-Ray 对账",
    },
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _secret_placeholder_for_domain(domain: str) -> str:
    token = re.sub(r"[^A-Z0-9]+", "_", domain.strip().upper()).strip("_") or "STATION"
    return f"${{SECRET_KEY_{token}}}"


def _vault_ref_for_domain(domain: str) -> str:
    slug = safe_domain_slug(domain)
    return f"vault://procurement/relays/{slug}"


def _default_screenshots_map(domain_slug: str) -> dict[str, dict[str, Any]]:
    shots: dict[str, dict[str, Any]] = {}
    for spec in REQUIRED_POST_LOGIN_VIEWS:
        vid = spec["view_id"]
        shots[vid] = {
            "view_id": vid,
            "label": spec["label"],
            "required_for_delivery": bool(spec["required_for_delivery"]),
            "what_to_verify": spec["what_to_verify"],
            "status": "pending",
            "rel_path": f"stage-2.5/{domain_slug}/shots/{spec['filename']}",
            "bytes": None,
            "sha256": None,
            "captured_at": None,
            "page_url": None,
            "notes": "",
        }
    return shots


def _build_initial_pack(candidate: dict[str, Any], rfq_models: list[dict[str, Any]]) -> dict[str, Any]:
    domain = str(candidate["domain"]).strip().lower()
    slug = safe_domain_slug(domain)
    selected_quotes = candidate.get("selected_quotes") or {}
    vault = candidate.get("vault") or {}
    l1 = candidate.get("l1") or {}

    public_baseline_models: list[dict[str, Any]] = []
    for m in rfq_models:
        mslug = str(m.get("slug") or "").strip()
        if not mslug:
            continue
        q = selected_quotes.get(mslug) or {}
        public_baseline_models.append(
            {
                "slug": mslug,
                "public_group_name": q.get("group_name"),
                "public_raw_model_name": q.get("raw_model_name"),
                "public_input_cny": q.get("input_cny"),
                "public_output_cny": q.get("output_cny"),
                "public_cache_cny": q.get("cache_cny"),
                "same_group_l3": q.get("same_group_l3", []),
                "logged_in_verified": False,
                "logged_in_group_name": None,
                "logged_in_raw_model_name": None,
                "logged_in_input_cny": None,
                "logged_in_output_cny": None,
                "logged_in_cache_cny": None,
                "differs_from_public_snapshot": None,
                "diff_note": "",
            }
        )

    return {
        "schema_version": SCHEMA_VERSION,
        "domain": domain,
        "name": str(candidate.get("name") or domain),
        "stage1_rank": candidate.get("rank"),
        "enterprise_score": candidate.get("enterprise_score"),
        "traffic_rank": candidate.get("traffic_rank"),
        "model_count": candidate.get("model_count"),
        "onboarding_difficulty": candidate.get("onboarding_difficulty") or "UNKNOWN",
        "vault": vault,
        "reuse_ready": bool(candidate.get("reuse_ready")),
        "next_action": candidate.get("next_action"),
        "channel_monitor_count": candidate.get("channel_monitor_count", 0),
        "same_group_monitor_count": candidate.get("same_group_monitor_count", 0),
        "same_group_l3_count": candidate.get("same_group_l3_count", 0),
        "l3_failed": bool(candidate.get("l3_failed")),
        "deliverable_status": "PRE_LOGIN_ONLY",
        "updated_at": _utc_now_iso(),
        "account": {
            "status": "logged_in" if vault.get("logged_in") else (
                "revalidate" if vault.get("has_api_key") or vault.get("has_access_token") else "unknown"
            ),
            "login_url": f"https://{domain}/login",
            "register_url": f"https://{domain}/register",
            "account_handle_masked": None,
            "account_vault_ref": _vault_ref_for_domain(domain),
            "user_id": None,
            "assigned_group": None,
            "registered_at": None,
            "logged_in_at": None,
            "auth_method": None,
            "email_verified": None,
            "turnstile_human_verified": None,
        },
        "postlogin_telemetry": {
            "channel_monitors": l1.get("channel_monitors", []), "concurrency": l1.get("concurrency"),
            "observed_at": l1.get("observed_at"), "balance": None,
            "usd_to_cny_rate": None, "session_state": None,
        },
        "console_wallet": {
            "balance_display": None,
            "balance_cny_equiv": None,
            "topup_exchange_rate_cny_per_usd": None,
            "min_topup_cny": None,
            "pay_methods_observed": [],
            "card_store_url": None,
            "invoice_policy_observed": None,
            "rate_verified_post_login": False,
            "public_snapshot_rate_grade": candidate.get("rate_grade"),
            "public_snapshot_topup_price": candidate.get("topup_price"),
            "rate_diff_note": "",
        },
        "console_pricing": {
            "visible_groups": [],
            "target_models_logged_in": public_baseline_models,
        },
        "console_tokens": {
            "test_key_created": False,
            "key_name": None,
            "key_group": None,
            "key_quota_limit": None,
            "key_secret_ref": _secret_placeholder_for_domain(domain),
        },
        "console_billing_logs": {
            "sample_count": 0,
            "logs_observed": False,
            "real_deduction_checked": False,
            "sample_entries": [],
        },
        "screenshots": _default_screenshots_map(slug),
        "missing_requirements": [],
    }


def _extract_effective_page_url(entry: dict[str, Any]) -> str:
    raw = str(entry.get("page_url") or "").strip()
    if raw:
        return raw
    notes = str(entry.get("notes") or "")
    m = _URL_IN_NOTES_RE.search(notes)
    return m.group(0).strip() if m else ""


def validate_screenshot_page_url(view_id: str, page_url: str | None) -> str | None:
    """Return an error reason if a post-login screenshot landed on an error/auth/misrouted URL."""
    url = str(page_url or "").strip()
    if not url:
        return None
    parsed = urllib.parse.urlparse(url)
    path_low = (parsed.path or "").lower().rstrip("/")
    segs = [s for s in path_low.split("/") if s]
    for seg in segs:
        if seg in _INVALID_POST_LOGIN_PATH_SEGMENTS:
            return f"invalid post-login route '{parsed.path}' (auth/error redirect)"
    if view_id in {"02_wallet_topup", "03_pricing_logged_in", "04_tokens"}:
        for bad_prefix in _PRICING_MISROUTED_PATHS:
            if path_low == bad_prefix or path_low.endswith(bad_prefix):
                return f"misrouted {view_id} screenshot landed on '{parsed.path}'"
    return None


def _is_real_png_header(path: Path) -> bool:
    try:
        with path.open("rb") as fh:
            head = fh.read(16)
        return len(head) >= 16 and head[:8] == b"\x89PNG\r\n\x1a\n" and head[12:16] == b"IHDR"
    except OSError:
        return False


def evaluate_post_login_pack(run_dir: Path, pack: dict[str, Any]) -> tuple[str, list[str]]:
    """Evaluate a supplier's post-login pack against the standardized deliverable gate."""
    root = Path(run_dir)
    missing: list[str] = []

    acct = pack.get("account") or {}
    acct_status = str(acct.get("status") or "").strip().lower()
    if acct_status != "logged_in":
        missing.append(f"account.status must be 'logged_in' (got {acct_status!r})")
    if not acct.get("account_handle_masked"):
        missing.append("account.account_handle_masked missing")

    state = (pack.get("postlogin_telemetry") or {}).get("session_state")
    if state in {"auth_required", "auth_expired", "challenge_stop", "origin_mismatch", "redirect_stop", "forbidden"}:
        missing.append("postlogin_telemetry.session_state requires revalidation")
    wallet = pack.get("console_wallet") or {}
    if wallet.get("rate_verified_post_login") is not True:
        missing.append("console_wallet.rate_verified_post_login must be true")
    if wallet.get("topup_exchange_rate_cny_per_usd") is None:
        missing.append("console_wallet.topup_exchange_rate_cny_per_usd missing")

    pricing = pack.get("console_pricing") or {}
    target_models = pricing.get("target_models_logged_in") or []
    verified_models = [m for m in target_models if isinstance(m, dict) and m.get("logged_in_verified") is True
                       and (not m.get("public_group_name") or m.get("public_group_name") == m.get("logged_in_group_name"))]
    for m in target_models:
        if m.get("public_group_name") and m not in verified_models:
            missing.append(f"unverified selected group: {m.get('slug')} / {m['public_group_name']}")
    if not verified_models:
        missing.append("console_pricing.target_models_logged_in has no logged_in_verified model")

    tokens = pack.get("console_tokens") or {}
    if tokens.get("test_key_created") is not True:
        missing.append("console_tokens.test_key_created must be true")

    shots = pack.get("screenshots") or {}
    captured_count = 0
    sha_to_views: dict[str, list[str]] = {}
    required_ids = {spec["view_id"] for spec in REQUIRED_POST_LOGIN_VIEWS if spec["required_for_delivery"]}
    for spec in REQUIRED_POST_LOGIN_VIEWS:
        vid = spec["view_id"]
        entry = shots.get(vid) if isinstance(shots, dict) else None
        if not isinstance(entry, dict):
            if spec["required_for_delivery"]:
                missing.append(f"screenshot:{vid} missing entry")
            continue
        rel = entry.get("rel_path")
        file_ok = False
        shot_issues: list[str] = []
        if rel:
            shot_path = root / rel
            if shot_path.is_file() and shot_path.stat().st_size > 0:
                actual_bytes = shot_path.stat().st_size
                actual_sha = sha256_file(shot_path)
                entry["bytes"] = actual_bytes
                if entry.get("sha256") and entry["sha256"] != actual_sha:
                    shot_issues.append(f"screenshot:{vid} sha256 mismatch on disk")
                else:
                    entry["sha256"] = actual_sha
                    if any(actual_sha.startswith(pfx) for pfx in KNOWN_BLANK_SHOT_SHA256_PREFIXES):
                        shot_issues.append(
                            f"screenshot:{vid} matches known blank/error capture hash ({actual_sha[:12]}, {actual_bytes}B)"
                        )
                    elif _is_real_png_header(shot_path) and actual_bytes < MIN_REAL_PNG_BYTES:
                        shot_issues.append(
                            f"screenshot:{vid} real PNG too small ({actual_bytes}B < {MIN_REAL_PNG_BYTES}B, likely blank/error page)"
                        )
                    else:
                        file_ok = True
                    sha_to_views.setdefault(actual_sha, []).append(vid)

        eff_url = _extract_effective_page_url(entry)
        if eff_url and not entry.get("page_url"):
            entry["page_url"] = eff_url
        route_err = validate_screenshot_page_url(vid, eff_url)
        if route_err and (entry.get("status") == "captured" or spec["required_for_delivery"]):
            shot_issues.append(f"screenshot:{vid} {route_err}")
            file_ok = False

        missing.extend(shot_issues)
        if entry.get("status") == "captured" and file_ok and not shot_issues:
            captured_count += 1
        elif spec["required_for_delivery"] and not shot_issues:
            missing.append(f"screenshot:{vid} not captured/verified on disk")

    for sha_val, vids in sorted(sha_to_views.items()):
        if len(vids) > 1 and any(v in required_ids for v in vids):
            missing.append(
                f"screenshot:duplicate_sha256 ({sha_val[:12]}) shared across views {', '.join(vids)}"
            )

    if not missing:
        status = "DELIVERABLE_COMPLETE"
    elif acct_status in ("registered", "logged_in") or captured_count > 0:
        status = "PARTIAL_POST_LOGIN"
    else:
        status = "PRE_LOGIN_ONLY"

    pack["deliverable_status"] = status
    pack["missing_requirements"] = missing
    return status, missing


def _render_supplier_view_md(pack: dict[str, Any]) -> str:
    domain = pack["domain"]
    status = pack["deliverable_status"]
    acct = pack.get("account") or {}
    wallet = pack.get("console_wallet") or {}
    pricing = pack.get("console_pricing") or {}
    tokens = pack.get("console_tokens") or {}
    shots = pack.get("screenshots") or {}

    badge = {
        "DELIVERABLE_COMPLETE": "✅ 已完成登录态标准交付",
        "PARTIAL_POST_LOGIN": "🟡 部分登录态取证中（尚未达交付标准）",
        "PRE_LOGIN_ONLY": "待核对账号状态和登录证据",
    }.get(status, status)

    lines = [
        f"# 供应商登录后实景交付单 — `{domain}`",
        "",
        f"- **交付状态**: **{badge}** (`{status}`)",
        f"- **Stage 1 排名 / 综合分**: `#{pack.get('stage1_rank')}` / `{pack.get('enterprise_score')}`",
        f"- **体量参考**: Tranco `{pack.get('traffic_rank') or 'N/A'}` · 模型数 `{pack.get('model_count') or 'N/A'}` · 建号门槛 `{pack.get('onboarding_difficulty')}`",
        f"- **更新时间**: `{pack.get('updated_at')}`",
        "",
        "## 1. 注册账号与登录态信息（零明文密钥）",
        "",
        f"- **登录状态**: `{acct.get('status')}`",
        f"- **控制台登录地址**: `{acct.get('login_url')}`",
        f"- **脱敏账号标识**: `{acct.get('account_handle_masked') or '未采集'}`",
        f"- **下一步**: {pack.get('next_action') or '复核登录态'}。先核对会话及 Key 绑定，付费点测须经 Gate 2。",
        f"- **证据范围**: 站方 L1 监控 {pack.get('channel_monitor_count', 0)} 条，同组 L3 记录 {pack.get('same_group_l3_count', 0)} 条。账号库状态未经在线复核。",
        f"- **凭据保险箱引用**: `{acct.get('account_vault_ref')}`",
        f"- **站内用户 ID / 默认分组**: `{acct.get('user_id') or '-'}` / `{acct.get('assigned_group') or '-'}`",
        f"- **注册 / 最近登录时间**: `{acct.get('registered_at') or '-'}` / `{acct.get('logged_in_at') or '-'}`",
        f"- **邮箱验证 / Turnstile 人工通过**: `{acct.get('email_verified')}` / `{acct.get('turnstile_human_verified')}`",
        "",
        "## 2. 登录后钱包与真实充值汇率",
        "",
        f"- **控制台当前余额**: `{wallet.get('balance_display') or '待登录核实'}` (约 ¥`{wallet.get('balance_cny_equiv')}`)",
        f"- **登录后实测充值汇率**: `{wallet.get('topup_exchange_rate_cny_per_usd')}` 元/美元额度 (核实状态: `{wallet.get('rate_verified_post_login')}`)",
        f"- **公开快照基线**: 汇率等级 `{wallet.get('public_snapshot_rate_grade')}` / 快照标称 `{wallet.get('public_snapshot_topup_price')}`",
        f"- **最低起充 / 支付方式**: `¥{wallet.get('min_topup_cny')}` / `{', '.join(wallet.get('pay_methods_observed') or []) or '待核实'}`",
        f"- **发卡/充值页地址**: `{wallet.get('card_store_url') or '-'}`",
        f"- **开票政策实见**: `{wallet.get('invoice_policy_observed') or '待核实'}`",
        f"- **汇率差异备注**: {wallet.get('rate_diff_note') or '无'}",
        "",
        "## 3. 登录后模型广场实见价格（对比公开快照）",
        "",
        "| 目标模型 | 公开快照分组 | 公开标价 (入/出 元/M) | 登录后已核 | 登录后分组 | 登录后实见价 (入/出/缓存 元/M) | 与公开快照一致 | 备注 |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for m in pricing.get("target_models_logged_in") or []:
        pub_p = f"{m.get('public_input_cny')} / {m.get('public_output_cny')}"
        log_p = (
            f"{m.get('logged_in_input_cny')} / {m.get('logged_in_output_cny')} / {m.get('logged_in_cache_cny')}"
            if m.get("logged_in_verified")
            else "待登录核实"
        )
        same_s = (
            "待核"
            if m.get("differs_from_public_snapshot") is None
            else ("⚠️ 有差异" if m.get("differs_from_public_snapshot") else "✅ 一致")
        )
        note_s = m.get("diff_note") or "-"
        all_gp = m.get("all_groups_pricing") or []
        if isinstance(all_gp, list) and len(all_gp) > 1:
            parts = []
            for ag in all_gp:
                if not isinstance(ag, dict):
                    continue
                gn = ag.get("group") or "?"
                gr = ag.get("group_ratio")
                if ag.get("quota_type") == 1 and ag.get("per_call_cny") is not None:
                    parts.append(f"{gn}({gr}x):¥{ag['per_call_cny']}/次")
                elif ag.get("input_cny") is not None:
                    parts.append(f"{gn}({gr}x):¥{ag['input_cny']}/¥{ag.get('output_cny')}")
            if parts:
                note_s = f"{note_s}；全分组: " + "; ".join(parts)
        lines.append(
            f"| `{m.get('slug')}` | `{m.get('public_group_name') or '-'}` | `{pub_p}` | "
            f"`{m.get('logged_in_verified')}` | `{m.get('logged_in_group_name') or '-'}` | "
            f"`{log_p}` | {same_s} | {note_s} |"
        )

    lines.extend(
        [
            "",
            "## 4. 隔离测试 API Key 状态",
            "",
            f"- **测试 Key 已创建**: `{tokens.get('test_key_created')}`",
            f"- **Key 名称 / 绑定分组 / 限额**: `{tokens.get('key_name') or '-'}` / `{tokens.get('key_group') or '-'}` / `{tokens.get('key_quota_limit') or '-'}`",
            f"- **环境变量占位符**: `{tokens.get('key_secret_ref')}`",
            "",
            "## 5. 登录后 5 视图现场截图证据（SHA-256 校验）",
            "",
            "| 视图 | 交付必选 | 状态 | 截图路径 | SHA-256 前12位 | 页面 URL | 备注 |",
            "|---|---|---|---|---|---|---|",
        ]
    )
    for spec in REQUIRED_POST_LOGIN_VIEWS:
        vid = spec["view_id"]
        s = shots.get(vid) or {}
        req_s = "必选" if spec["required_for_delivery"] else "实测后补"
        sha_short = (s.get("sha256") or "-")[:12]
        rel = s.get("rel_path") or "-"
        link_s = f"[`{spec['filename']}`](shots/{spec['filename']})" if s.get("status") == "captured" else f"`{rel}`"
        lines.append(
            f"| `{vid}` {spec['label']} | {req_s} | `{s.get('status')}` | {link_s} | `{sha_short}` | "
            f"`{s.get('page_url') or '-'}` | {s.get('notes') or '-'} |"
        )

    missing = pack.get("missing_requirements") or []
    if missing:
        lines.extend(["", "## 6. 距标准交付尚缺项", ""])
        for item in missing:
            lines.append(f"- [ ] {item}")

    lines.append("")
    return "\n".join(lines)


def _render_post_login_dossier_md(summary: dict[str, Any], packs: list[dict[str, Any]]) -> str:
    counts = summary["review_counts"]
    lines = [
        f"# Stage 2.5 供应商登录态标准化交付总览 — `{summary['run_id']}`",
        "",
        f"- **生成时间**: `{summary['generated_at']}`",
        f"- **账号库** 已登录且有 Key {counts['reuse_ready']} 家。状态取自冻结记录，待核实会话与分组权限。",
        f"- **监控** {counts['l1_monitor_sites']} 家有站方记录，其中 {counts['same_group_monitor_sites']} 家明确匹配型号和分组。",
        f"- **标准交付达标数**: **{summary['complete_count']} / {summary['total_candidates']}** "
        f"（达标率 `{summary['completeness_pct']}%`）",
        f"- **交付门槛**: 必须完成账号注册登录 + 实见钱包真实充值汇率 + 实见登录后目标模型价格 + 创建隔离测试 Key + 留存 4 张必选登录态截图并过 SHA-256 校验。",
        "",
        "## 候选供应商登录后实景对比表",
        "",
        "| 排名 | 供应商 | 流量排名 | 交付状态 | 登录态账号 | 登录后实测汇率(元/USD) | 公开快照等级 | 测试Key | 截图完成 | 站内实景单 |",
        "|---:|---|---:|---|---|---:|---|---|---:|---|",
    ]
    for p in packs:
        dom = p["domain"]
        slug = safe_domain_slug(dom)
        acct = p.get("account") or {}
        wallet = p.get("console_wallet") or {}
        tokens = p.get("console_tokens") or {}
        shots = p.get("screenshots") or {}
        req_done = sum(
            1
            for spec in REQUIRED_POST_LOGIN_VIEWS
            if spec["required_for_delivery"] and (shots.get(spec["view_id"]) or {}).get("status") == "captured"
        )
        req_total = sum(1 for spec in REQUIRED_POST_LOGIN_VIEWS if spec["required_for_delivery"])
        tr_val = p.get("traffic_rank")
        tr_s = f"#{int(tr_val):,}" if isinstance(tr_val, (int, float)) and tr_val > 0 else "-"
        rate_s = (
            f"¥{wallet['topup_exchange_rate_cny_per_usd']}"
            if wallet.get("topup_exchange_rate_cny_per_usd") is not None
            else "待核价"
        )
        lines.append(
            f"| {p.get('stage1_rank') or '-'} | `{dom}` | {tr_s} | `{p['deliverable_status']}` | "
            f"`{acct.get('account_handle_masked') or acct.get('status') or '待核'}` | {rate_s} | "
            f"`{wallet.get('public_snapshot_rate_grade') or '-'}` | "
            f"`{'YES' if tokens.get('test_key_created') else 'NO'}` | "
            f"{req_done}/{req_total} | [查看实景单]({slug}/supplier-view.md) |"
        )
    queue = summary.get("verification_only")
    if queue:
        lines.extend([
            "", "## 单列验价线索", "",
            f"[查看线路及入围情况](verification-only.json) · {queue['total']} 条，同站可与上表重叠。",
            f"其中 {queue['reuse_ready']} 条已有登录和 Key，{queue['sub2api']} 条经账号库识别为 Sub2API。",
            f"站方监控覆盖 {queue['l1_monitor_sites']} 条，明确同型号同组 {queue['same_group_monitor_sites']} 条。",
            f"同组 L3 记录覆盖 {queue['same_group_l3_sites']} 条，其中 {queue['l3_failed_sites']} 条有失败记录。",
            "先复核会话、组权限和价格。线索不进入试跑白名单，付费点测须经 Gate 2，投产须经 Gate 3。",
        ])
    lines.append("")
    return "\n".join(lines)


def _rebuild_summary_and_dossier(run_dir: Path) -> dict[str, Any]:
    root = Path(run_dir)
    s25_dir = root / "stage-2.5"
    s25_dir.mkdir(parents=True, exist_ok=True)

    packs: list[dict[str, Any]] = []
    for pack_path in sorted(s25_dir.glob("*/post-login-pack.json")):
        pack = read_json(pack_path)
        evaluate_post_login_pack(root, pack)
        write_redacted_json(pack_path, pack)
        (pack_path.parent / "supplier-view.md").write_text(_render_supplier_view_md(pack), encoding="utf-8")
        packs.append(pack)

    packs.sort(key=lambda p: (p.get("stage1_rank") or 9999, p.get("domain") or ""))
    total = len(packs)
    complete = sum(1 for p in packs if p["deliverable_status"] == "DELIVERABLE_COMPLETE")
    partial = sum(1 for p in packs if p["deliverable_status"] == "PARTIAL_POST_LOGIN")
    pre_only = sum(1 for p in packs if p["deliverable_status"] == "PRE_LOGIN_ONLY")

    summary: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "run_id": root.name,
        "generated_at": _utc_now_iso(),
        "total_candidates": total,
        "review_counts": review_counts(packs),
        "complete_count": complete,
        "partial_count": partial,
        "pre_login_only_count": pre_only,
        "completeness_pct": round((complete / total) * 100.0, 1) if total > 0 else 0.0,
        "all_complete": total > 0 and complete == total,
        "suppliers": {
            p["domain"]: {
                "domain": p["domain"],
                "stage1_rank": p.get("stage1_rank"),
                "traffic_rank": p.get("traffic_rank"),
                "deliverable_status": p["deliverable_status"],
                "account_status": (p.get("account") or {}).get("status"),
                "vault": p.get("vault", {}),
                "reuse_ready": p.get("reuse_ready", False),
                "next_action": p.get("next_action"),
                "channel_monitor_count": p.get("channel_monitor_count", 0),
                "same_group_l3_count": p.get("same_group_l3_count", 0),
                "rate_verified_post_login": bool((p.get("console_wallet") or {}).get("rate_verified_post_login")),
                "topup_exchange_rate_cny_per_usd": (p.get("console_wallet") or {}).get("topup_exchange_rate_cny_per_usd"),
                "test_key_created": bool((p.get("console_tokens") or {}).get("test_key_created")),
                "missing_count": len(p.get("missing_requirements") or []),
                "missing_requirements": list(p.get("missing_requirements") or []),
                "supplier_view_rel_path": f"stage-2.5/{safe_domain_slug(p['domain'])}/supplier-view.md",
                "pack_rel_path": f"stage-2.5/{safe_domain_slug(p['domain'])}/post-login-pack.json",
            }
            for p in packs
        },
    }

    queue_path = s25_dir / "verification-only.json"
    if queue_path.is_file():
        summary["verification_only"] = read_json(queue_path)["route_counts"]
    write_redacted_json(s25_dir / "onboarding-summary.json", summary)
    (s25_dir / "post-login-dossier.md").write_text(_render_post_login_dossier_md(summary, packs), encoding="utf-8")
    return summary


def init_stage25_onboarding(
    run_dir: Path,
    top_k: int | None = None,
    domains: list[str] | None = None,
) -> dict[str, Any]:
    """Initialize standardized Stage 2.5 post-login deliverable packs for Stage 1 candidates."""
    root = Path(run_dir)
    cand_path = root / "stage-1" / "candidate-list.json"
    if not cand_path.is_file():
        raise FileNotFoundError(f"Stage 1 candidate list not found: {cand_path}")
    cand_doc = read_json(cand_path)
    rfq_path = root / "stage-0" / "rfq-spec.json"
    rfq_doc = read_json(rfq_path) if rfq_path.is_file() else {}
    rfq_models = rfq_doc.get("models") or []

    candidates = list(cand_doc.get("candidates") or [])
    if domains:
        wanted = {str(d).strip().lower() for d in domains if str(d).strip()}
        selected = [c for c in candidates if str(c.get("domain") or "").strip().lower() in wanted]
    else:
        selected = candidates[:max(0, top_k)] if top_k is not None else candidates

    s25_dir = root / "stage-2.5"
    s25_dir.mkdir(parents=True, exist_ok=True)

    # This is a discovery queue, never a second set of supplier packs or a pilot whitelist.
    routes = cand_doc.get("verification_only") or []
    if domains:
        routes = [r for r in routes if r["domain"] in wanted]
    elif top_k is not None:
        routes = routes[:max(0, top_k)]
    if routes and (not domains or not (s25_dir / "verification-only.json").exists()):
        write_redacted_json(s25_dir / "verification-only.json", {
            "scope": "仅供复核型号、分组和价格，不构成入围、点测或充值授权",
            "route_counts": review_counts(routes), "routes": routes,
        })

    for c in selected:
        dom = str(c["domain"]).strip().lower()
        slug = safe_domain_slug(dom)
        dom_dir = s25_dir / slug
        (dom_dir / "shots").mkdir(parents=True, exist_ok=True)
        pack_path = dom_dir / "post-login-pack.json"
        if not pack_path.is_file():
            pack = sanitize_artifact(_build_initial_pack(c, rfq_models))
            write_redacted_json(pack_path, pack)

    return _rebuild_summary_and_dossier(root)


def record_post_login_evidence(
    run_dir: Path,
    domain: str,
    evidence: dict[str, Any],
) -> dict[str, Any]:
    """Merge verified post-login console observations and screenshots for a supplier."""
    root = Path(run_dir)
    dom = domain.strip().lower()
    slug = safe_domain_slug(dom)
    dom_dir = root / "stage-2.5" / slug
    pack_path = dom_dir / "post-login-pack.json"
    if not pack_path.is_file():
        init_stage25_onboarding(root, domains=[dom])
    if not pack_path.is_file():
        # Domain wasn't in Stage 1 shortlist; create minimal valid pack
        (dom_dir / "shots").mkdir(parents=True, exist_ok=True)
        rfq_path = root / "stage-0" / "rfq-spec.json"
        rfq_doc = read_json(rfq_path) if rfq_path.is_file() else {}
        pack = _build_initial_pack({"domain": dom, "name": dom}, rfq_doc.get("models") or [])
    else:
        pack = read_json(pack_path)

    evidence = sanitize_artifact(evidence)
    for section in ("account", "console_wallet", "console_tokens", "console_billing_logs", "console_compliance"):
        incoming = evidence.get(section)
        if isinstance(incoming, dict):
            pack.setdefault(section, {}).update(incoming)

    snapshot = evidence.get("postlogin_telemetry")
    if isinstance(snapshot, dict):
        from tools.collect_postlogin_telemetry import onboarding_fields
        pack["postlogin_telemetry"] = onboarding_fields(snapshot)

    incoming_pricing = evidence.get("console_pricing")
    if isinstance(incoming_pricing, dict):
        cp = pack.setdefault("console_pricing", {})
        if isinstance(incoming_pricing.get("visible_groups"), list):
            cp["visible_groups"] = list(incoming_pricing["visible_groups"])
        if isinstance(incoming_pricing.get("target_models_logged_in"), list):
            existing_by_slug = {
                (str(m.get("slug") or "").strip().lower(), m.get("logged_in_group_name") or ""): dict(m)
                for m in (cp.get("target_models_logged_in") or [])
                if isinstance(m, dict) and m.get("slug")
            }
            for item in incoming_pricing["target_models_logged_in"]:
                if not isinstance(item, dict) or not item.get("slug"):
                    continue
                mslug = str(item["slug"]).strip().lower()
                key = (mslug, item.get("logged_in_group_name") or "")
                if key not in existing_by_slug and key[1] and (mslug, "") in existing_by_slug:
                    baseline = existing_by_slug[(mslug, "")]
                    if not baseline.get("logged_in_verified") and baseline.get("public_group_name") in (None, "", key[1]):
                        existing_by_slug[key] = existing_by_slug.pop((mslug, ""))
                if (mslug, "") in existing_by_slug and not key[1] and existing_by_slug[(mslug, "")].get("public_group_name"):
                    continue
                merged = existing_by_slug.get(key, {"slug": mslug})
                merged.update(item)
                merged["slug"] = mslug
                if merged.get("differs_from_public_snapshot") is None and merged.get("logged_in_verified"):
                    pub_in = merged.get("public_input_cny")
                    pub_out = merged.get("public_output_cny")
                    log_in = merged.get("logged_in_input_cny")
                    log_out = merged.get("logged_in_output_cny")
                    if pub_in is not None and log_in is not None:
                        in_diff = abs(float(log_in) - float(pub_in)) > 1e-4
                        out_diff = (
                            pub_out is not None
                            and log_out is not None
                            and abs(float(log_out) - float(pub_out)) > 1e-4
                        )
                        merged["differs_from_public_snapshot"] = bool(in_diff or out_diff)
                existing_by_slug[key] = merged
            cp["target_models_logged_in"] = list(existing_by_slug.values())

    incoming_shots = evidence.get("screenshots")
    if isinstance(incoming_shots, dict):
        shots_map = pack.setdefault("screenshots", _default_screenshots_map(slug))
        for vid, s_upd in incoming_shots.items():
            if not isinstance(s_upd, dict):
                continue
            entry = shots_map.setdefault(vid, {"view_id": vid, "required_for_delivery": False})
            entry.update(s_upd)
            rel = entry.get("rel_path")
            if rel:
                shot_file = root / rel
                if shot_file.is_file() and shot_file.stat().st_size > 0:
                    entry["bytes"] = shot_file.stat().st_size
                    entry["sha256"] = sha256_file(shot_file)
                    if not entry.get("captured_at"):
                        entry["captured_at"] = _utc_now_iso()
                    if entry.get("status") in (None, "pending"):
                        entry["status"] = "captured"
            eff_url = _extract_effective_page_url(entry)
            if eff_url and not entry.get("page_url"):
                entry["page_url"] = eff_url

    pack["updated_at"] = _utc_now_iso()
    evaluate_post_login_pack(root, pack)
    write_redacted_json(pack_path, pack)

    # Zero-secret-leak safety check on stage-2.5 directory
    leaks = scan_dir_for_secret_leaks(dom_dir)
    if leaks:
        raise ValueError(
            f"Secret leak detected in Stage 2.5 post-login pack for {dom}: {leaks[:3]}"
        )

    summary = _rebuild_summary_and_dossier(root)
    return {
        "domain": dom,
        "deliverable_status": pack["deliverable_status"],
        "missing_requirements": pack["missing_requirements"],
        "pack_path": str(pack_path),
        "supplier_view_path": str(dom_dir / "supplier-view.md"),
        "summary": summary,
    }


def verify_stage25_deliverables(run_dir: Path, strict: bool = False) -> dict[str, Any]:
    """Verify all Stage 2.5 post-login deliverable packs and enforce completeness gate."""
    root = Path(run_dir)
    summary = _rebuild_summary_and_dossier(root)
    leaks = scan_dir_for_secret_leaks(root / "stage-2.5")
    summary["secret_leak_check"] = {
        "passed": len(leaks) == 0,
        "findings_count": len(leaks),
        "findings": leaks,
    }
    if strict and (not summary["all_complete"] or len(leaks) > 0):
        raise PermissionError(
            f"Stage 2.5 standardized post-login deliverable gate NOT satisfied: "
            f"{summary['complete_count']}/{summary['total_candidates']} complete, {len(leaks)} secret leaks."
        )
    return summary
