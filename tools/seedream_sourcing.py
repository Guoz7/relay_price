#!/usr/bin/env python3
"""Generate v2/apps/web/src/pages/seedream-sourcing.json from SOP runs & Stage 2.5 evidence.

Strictly zero secrets: reads only Stage 1 candidate-list.json, Stage 2 dd-*.json,
Stage 2.5 post-login-pack.json (already redacted), and public station contacts.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
RUNS_ROOT = ROOT.parent / "procurement-runs"
STD_RUN = RUNS_ROOT / "proc-20261213T145832Z-5874b861"
UNC_RUN = RUNS_ROOT / "proc-20261213T145855Z-4f0486ef"
OUT_JSON = ROOT / "v2" / "apps" / "web" / "src" / "pages" / "seedream-sourcing.json"

OFFICIAL_STD_CNY = 0.13
CURRENT_UNC_CNY = 0.50  # Current #162 susu.wiki cost (503 DEGRADED)

# Stations excluded from primary B2B wholesale priority per prior ops findings (kept visible in All tab)
B2B_DEPRIORITIZED = {"api.openlux.ai", "foxrouter.org"}


def _load(path: Path, default: Any = None) -> Any:
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def _format_contacts(cts: dict[str, Any]) -> str:
    labels = [
        ("qq_accounts", "QQ"),
        ("qq_groups", "QQ群"),
        ("wechat", "微信"),
        ("telegram", "TG"),
        ("discord", "Discord"),
        ("emails", "邮箱"),
    ]
    parts: list[str] = []
    for key, label in labels:
        vals = cts.get(key) or []
        if not isinstance(vals, list):
            continue
        for v in vals[:2]:
            s = str(v or "").strip()
            if not s or re.search(r"authKey=|token=|<|>", s, re.I):
                continue
            parts.append(f"{label} {s}")
    return " · ".join(dict.fromkeys(parts))[:160]


def main() -> None:
    contacts_map = (_load(ROOT / "data" / "station-contacts.json", {}) or {}).get("stations") or {}
    deep_map = (_load(ROOT / "data" / "deep-enrichment.json", {}) or {}).get("stations") or {}

    rows: list[dict[str, Any]] = []

    for track, run_dir, slug in (
        ("standard", STD_RUN, "seedream-5.5"),
        ("uncensored", UNC_RUN, "seedream-5.5-uncensored"),
    ):
        cand_doc = _load(run_dir / "stage-1" / "candidate-list.json", {}) or {}
        cands = cand_doc.get("candidates") or []

        for c in cands:
            dom = str(c.get("domain") or "").strip().lower()
            if not dom:
                continue
            sq = (c.get("selected_quotes") or {}).get(slug) or {}
            kind = str(sq.get("kind") or "call")
            call_cny = sq.get("call_cny")
            in_cny = sq.get("input_cny")
            out_cny = sq.get("output_cny")
            grp = str(sq.get("group_name") or "default")
            raw_model = str(sq.get("raw_model_name") or slug)

            # Check Stage 2.5 post-login pack if available
            pack = _load(run_dir / "stage-2.5" / dom / "post-login-pack.json", {}) or {}
            acct = pack.get("account") or {}
            wallet = pack.get("console_wallet") or {}
            c_pricing = pack.get("console_pricing") or {}
            c_tokens = pack.get("console_tokens") or {}
            shots = pack.get("screenshots") or {}

            logged_in = acct.get("status") == "logged_in"
            verified_price: float | None = None
            verified_group: str | None = None
            verified_raw_model: str | None = None
            verified_note = ""
            model_missing_post_login = False

            for tm in c_pricing.get("target_models_logged_in") or []:
                if not isinstance(tm, dict):
                    continue
                if tm.get("logged_in_verified"):
                    verified_price = tm.get("logged_in_input_cny")
                    verified_group = tm.get("logged_in_group_name")
                    verified_raw_model = tm.get("logged_in_raw_model_name")
                    verified_note = str(tm.get("diff_note") or "")
                elif logged_in:
                    model_missing_post_login = True
                    verified_note = str(tm.get("diff_note") or "登录态未见该型号")

            # Also merge Wave summary JSON if HTTP login succeeded even before all 4 shots passed
            for wname in ("wave-std-retry.json", "wave-std-summary.json", "wave-unc-retry.json", "wave-unc-summary.json"):
                wdoc = _load(run_dir / "stage-2.5" / wname, {}) or {}
                for det in wdoc.get("details") or []:
                    if isinstance(det, dict) and str(det.get("domain") or "").lower() == dom and det.get("login_ok"):
                        logged_in = True
                        if not wallet.get("topup_exchange_rate_cny_per_usd") and det.get("topup_rate"):
                            wallet["topup_exchange_rate_cny_per_usd"] = det.get("topup_rate")
                            wallet["rate_verified_post_login"] = True
                        if not c_tokens.get("test_key_created") and det.get("token_created"):
                            c_tokens["test_key_created"] = True
                            c_tokens["key_group"] = det.get("token_group")
                        for lp in det.get("logged_in_pricing") or []:
                            if lp.get("logged_in_verified") and verified_price is None:
                                verified_price = lp.get("logged_in_input_cny")
                                verified_group = lp.get("logged_in_group_name")
                                verified_raw_model = lp.get("logged_in_raw_model_name")
                                verified_note = str(lp.get("diff_note") or "")
                        break

            shots_valid = sum(
                1 for s in shots.values() if isinstance(s, dict) and s.get("status") == "captured"
            )

            cts = contacts_map.get(dom) or {}
            enr = deep_map.get(dom) or {}
            contact_str = _format_contacts(cts)
            if not contact_str and c.get("contact_badges"):
                contact_str = " · ".join(str(b) for b in c["contact_badges"])

            eff_call = verified_price if (verified_price is not None and kind == "call") else call_cny
            ref_base = OFFICIAL_STD_CNY if track == "standard" else CURRENT_UNC_CNY
            discount_pct = round((1.0 - float(eff_call) / ref_base) * 100.0, 1) if (eff_call and ref_base > 0) else None

            pay_list = wallet.get("pay_methods_observed") or c.get("pay_methods") or []
            pay_str = ", ".join(str(p) for p in pay_list if p) or "待登录核实"
            min_topup = wallet.get("min_topup_cny") if wallet.get("min_topup_cny") is not None else c.get("min_topup_cny")

            # Priority tier assignment
            if model_missing_post_login:
                tier = "登录后已下架"
            elif dom in B2B_DEPRIORITIZED:
                tier = "历史排除观察"
            elif track == "uncensored" and kind == "call" and (eff_call or 99) <= 0.25:
                tier = "无审查优先试充"
            elif track == "standard" and kind == "call" and logged_in and (eff_call or 99) <= 0.125:
                tier = "标准版已核实优先"
            elif track == "standard" and kind == "call" and (eff_call or 99) <= 0.10 and (contact_str or (c.get("model_count") or 0) >= 70):
                tier = "标准版低价优先"
            else:
                tier = "SOP入围备选"

            notice = str(enr.get("notice_excerpt") or cts.get("notice_excerpt") or c.get("notice_excerpt") or "").strip()
            notice = re.sub(r"\s+", " ", notice)[:110]

            rows.append(
                {
                    "domain": dom,
                    "track": track,
                    "slug": slug,
                    "rank": int(c.get("rank") or 999),
                    "score": round(float(c.get("score") or 0.0), 2),
                    "tier": tier,
                    "kind": kind,
                    "group": verified_group or grp,
                    "rawModel": verified_raw_model or raw_model,
                    "callCny": eff_call,
                    "publicCallCny": call_cny,
                    "inCny": in_cny,
                    "outCny": out_cny,
                    "discountPct": discount_pct,
                    "rateGrade": "L-A(登录实证)" if (logged_in and wallet.get("rate_verified_post_login")) else str(c.get("rate_grade") or "L-B"),
                    "walletRate": wallet.get("topup_exchange_rate_cny_per_usd"),
                    "loggedIn": logged_in,
                    "modelMissingPostLogin": model_missing_post_login,
                    "testKeyReady": bool(c_tokens.get("test_key_created")),
                    "testKeyGroup": c_tokens.get("key_group") or "",
                    "shotsCaptured": shots_valid,
                    "verifiedNote": verified_note,
                    "uptime30d": c.get("uptime30d"),
                    "medianMs": c.get("median_ms"),
                    "domainAgeDays": c.get("domain_age_days"),
                    "modelCount": c.get("model_count"),
                    "trafficRank": c.get("traffic_rank"),
                    "clusterId": c.get("owner_cluster_id") or "",
                    "onboardingGate": c.get("onboarding_gate") or "",
                    "minTopupCny": min_topup,
                    "payMethods": pay_str,
                    "contact": contact_str,
                    "notice": notice,
                    "loginUrl": f"https://{dom}/login",
                    "topupUrl": str(wallet.get("card_store_url") or f"https://{dom}/topup"),
                    "pricingUrl": f"https://{dom}/pricing",
                }
            )

    # Sort: verified & priority tiers first, then by callCny ascending
    tier_order = {
        "标准版已核实优先": 0,
        "无审查优先试充": 1,
        "标准版低价优先": 2,
        "SOP入围备选": 3,
        "历史排除观察": 4,
        "登录后已下架": 5,
    }
    rows.sort(
        key=lambda r: (
            tier_order.get(r["tier"], 9),
            r["callCny"] if r["callCny"] is not None else 999.0,
            r["rank"],
        )
    )

    payload = {
        "generatedAt": "2026-12-13T15:10:00Z",
        "stdRunId": STD_RUN.name,
        "uncRunId": UNC_RUN.name,
        "officialBaseline": {
            "provider": "火山方舟 Volcengine Ark",
            "model": "doubao-seedream-5-5-261028",
            "t2iRegularCny": 0.13,
            "t2iHdCny": 0.23,
            "inputRefImageCny": 0.05,
        },
        "currentProduction": {
            "standardStatus": "未上架（default / 图片通用 组均缺口）",
            "uncensoredModel": "无限制-Seedream-5.5",
            "uncensoredChannel": "#162 SuSu-无审查图片 (susu.wiki)",
            "uncensoredBuyCny": 0.50,
            "uncensoredSellCny": 0.60,
            "uncensoredHealth": "DEGRADED · 24h 0成功/75失败 (HTTP 503 No available compatible accounts)",
        },
        "metrics": {
            "inputPool": 8560,
            "extraScannedOutside8560": 2504,
            "stdActiveStations": 377,
            "uncActiveStations": 22,
            "stdShortlisted": sum(1 for r in rows if r["track"] == "standard"),
            "uncShortlisted": sum(1 for r in rows if r["track"] == "uncensored"),
            "loggedInVerified": sum(1 for r in rows if r["loggedIn"]),
            "trapsEliminated": 2,
        },
        "traps": [
            {
                "domain": "tokenbridge.cc",
                "surfaceQuote": "¥0.0186 / 次 (model_price=0.01857)",
                "realFinding": "实时 /api/pricing 暴露 billing_expr 为按像素阶梯计费：<=1.5K 实收 ¥0.13/张、>1.5K 实收 ¥0.23/张（1:1 官方原价）",
                "action": "已修正为真实阶梯价 ¥0.13/次，剔除假超低价",
            },
            {
                "domain": "meinianda.top",
                "surfaceQuote": "¥0.2000 / 次 (seedream-5.5-nsfw · 画图分组)",
                "realFinding": "Stage 2.5 真实登录后台 (uid=4796) 核验钱包确为 1:1，但登录态 /api/pricing 已下架 seedream-5.5-nsfw",
                "action": "一票否决，禁止盲目充值",
            },
        ],
        "rows": rows,
    }

    OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[OK] Wrote {OUT_JSON} with {len(rows)} rows (loggedIn={payload['metrics']['loggedInVerified']})")


if __name__ == "__main__":
    main()
