#!/usr/bin/env python3
"""Live post-login multi-media pricing & trap verifier + unified Admin Procurement Catalog builder.

1. Reuses existing verified accounts in `procurement-runs/vault-local.json` (plus zero-CAPTCHA,
   no-email-verification `AUTO` stations) to verify post-login `/api/status` exchange rate (`price`),
   `/api/pricing` model/group visibility & `billing_expr`, and `/api/token/` test-key readiness
   across all 13 flagship Image & Video procurement tracks.
2. Strictly obeys safety & security rules:
   - NEVER solves, clicks, or bypasses CAPTCHA / Cloudflare Turnstile (`turnstile_check == True` -> immediate skip).
   - NEVER spends money or modifies production channels.
   - NEVER writes any password, session cookie, access token, or API key into any artifact or JSON.
3. Updates redacted `stage-2.5/<domain>/post-login-pack.json` for verified media runs, seals manifests
   via `procurement.cli.run --finalize-manifest`, compiles all 15 SOP runs (7 Image + 6 Video + 2 Text)
   into `v2/apps/web/public/_internal_snap/procurement-catalog.json`, and asserts 0 secret leaks.
"""
from __future__ import annotations

import concurrent.futures
import datetime as dt
import gzip
import json
import os
import pathlib
import re
import secrets
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

import build_top_media_procurement as BTM  # noqa: E402
import build_full_procurement_suite as BFS  # noqa: E402
import build_all_remaining_procurement as BAR  # noqa: E402
try:
    import mcp_stage25_onboard as S25  # noqa: E402
except ImportError:
    S25 = None  # gitignored local-only onboarding helper; not required in --compile-only CI mode
import model_specs as MS  # noqa: E402
import pricing as P  # noqa: E402
from procurement.cli.run import _finalize_manifest_action  # noqa: E402
from procurement.lib.manifest import scan_dir_for_secret_leaks  # noqa: E402

RUNS_ROOT = ROOT.parent / "procurement-runs"
VAULT_PATH = RUNS_ROOT / "vault-local.json"
LIVE_VAULT_DB = RUNS_ROOT / "relay-vault" / "relay-vault-live.db"
SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
OUT_CATALOG = SNAP_DIR / "procurement-catalog.json"

MAX_ROWS_PER_PROJECT = 120

_SD55_RE = re.compile(r"seedr(?:ea|a)m[-_.\s/]*v?5[-_.\s]?5", re.I)
_SD55_UNC_RE = re.compile(r"(?:uncensored|nsfw|无限制|无审查|破限)", re.I)
_SD55_EXCL_RE = re.compile(r"(?:layer[-_\s]?decomposition|[-_/\s]layers?\b)", re.I)

_CANONICAL_USD_CNY = 6.67

# Hard-block reverse / low-IQ / Kiro / AWS-Q / Free / Cheap trap groups or model aliases from wholesale quotes.
# Preserves legitimate Chinese "不降智/无降智/非降智/防降智" and "非逆向/不逆向" claims via negative lookbehind.
_WHOLESALE_TRAP_RE = re.compile(
    r"(?:^|[-_\s/【\[\(（丨|·.《「:])"
    r"(?:free|免费|公益|试用|测试|福利|(?<![不无非防])降智|低智商|kiro|krio|aws[\s_-]*q(?:uick)?|awsq|"
    r"(?<![不无非])(?:逆向|反代|官逆)|满血逆|cursor|windsurf|cheap|特供-按量-满血逆|cc-?cheap|c-?cheap)"
    r"(?:$|[-_\s/】\]\)）丨|·.》」:,]|[\u4e00-\u9fff0-9])"
    r"|(?:低智商|(?<![不无非防])降智商?|满血逆|(?<![不无非])(?:官逆|逆向|反代)|kiro|krio|awsq|aws[\s_-]*q(?:uick)?|"
    r"公益|免费|福利|试用|(?:站长|系统|画图|灰度|管理|管混|科研|运营商|自己)测试|测试(?:分组|专用|渠道|频道|组|勿选|中|级|\d))"
    r"|(?:(?<!no)(?:^|[^a-z])free(?:$|[^a-z])|(?:grok|kiro|gpt|claude|gemini|deepseek|codex|ds)free\b|\bfree(?:grok|gpt|claude|gemini|model))",
    re.I,
)

_CLOSED_NOTICE_RE = re.compile(
    r"(?:不开放公众注册|不承接外部客户|仅限内部授权人员|不进行公开商业运营|当前不提供在线充值|非授权人员请立即停止访问|仅作为\*{0,2}内部技术研究)",
    re.I,
)

_UNC_TRACK_RE = re.compile(r"uncensor|nsfw|无限制|无审查|成人|破甲", re.I)
_AUX_MODEL_RE = re.compile(r"(?:layers|async|beta|preview|test)$", re.I)
_FAKE_PAY_PLACEHOLDERS = {"支付宝/微信(待核)", "支付待核"}


_TOKEN_RE_CACHE: dict[str, re.Pattern[str]] = {}
_RE_OPUS4 = re.compile(r"opus[-_.]4[-_.]", re.I)
_RE_SONNET4 = re.compile(r"sonnet[-_.]4[-_.]", re.I)
_RE_VER_54 = re.compile(r"(?:^|[^0-9])5[-_.]4(?:$|[^0-9])")
_RE_VER_53 = re.compile(r"(?:^|[^0-9])5[-_.]3(?:$|[^0-9])")


def _has_model_token(text: str, *tokens: str) -> bool:
    if not text:
        return False
    low = text.lower()
    for tok in tokens:
        if tok not in low:
            continue
        rx = _TOKEN_RE_CACHE.get(tok)
        if rx is None:
            rx = re.compile(rf"(?:^|[^a-z0-9]){re.escape(tok)}(?:$|[^a-z0-9])", re.I)
            _TOKEN_RE_CACHE[tok] = rx
        if rx.search(low):
            return True
    return False


def is_wholesale_trap(group: str, raw_model: str = "") -> bool:
    """True when group or rawModel denotes a reverse, Kiro, AWS-Q, low-IQ, free/welfare, or cheap trap."""
    return bool(
        (group and _WHOLESALE_TRAP_RE.search(str(group)))
        or (raw_model and _WHOLESALE_TRAP_RE.search(str(raw_model)))
    )


def _is_model_tier_mismatch(slug: str, raw_model: str) -> bool:
    """Strictly prevent sibling-model leakage (e.g., sol in astra, flash in pro/max, opus-4-* in opus-5-5)."""
    s = str(slug or "").strip().lower()
    m = str(raw_model or "").strip().lower()
    if not s or not m or s == m:
        return False
    if "astra" in s:
        if _has_model_token(m, "sol", "mini", "nano", "flash", "flashx", "lite"):
            return True
    if "opus-5-5" in s:
        if _RE_OPUS4.search(m) or _has_model_token(m, "sonnet", "haiku", "fable"):
            return True
    if "sonnet-5-5" in s:
        if _RE_SONNET4.search(m) or _has_model_token(m, "haiku", "opus", "fable"):
            return True
    if _has_model_token(s, "pro", "max"):
        if _has_model_token(m, "flash", "flashx", "mini", "lite", "turbo", "air"):
            return True
    if "carbon" in s:
        if _has_model_token(m, "argon", "hydrogen", "flash", "flashx", "lite", "mini"):
            return True
    if "glm-5.3" in s:
        if _has_model_token(m, "flash", "flashx") or _RE_VER_54.search(m):
            return True
    if "glm-5.4" in s:
        if _has_model_token(m, "flash", "flashx") or _RE_VER_53.search(m):
            return True
    if "seedance" in s and not _has_model_token(s, "flash", "fast", "lite"):
        if _has_model_token(m, "flash", "fast", "lite"):
            return True
    return False


def _is_unconfigured_placeholder_price(
    kind: str,
    unit_cny: float | None,
    official_call_cny: float | None,
    max_call_cny: float | None,
    wallet_rate: float | None,
) -> bool:
    """Detect New API unconfigured per-call default ($1.00/call -> ¥6.76-¥7.3/image) or extreme broken outliers."""
    if kind != "call" or unit_cny is None or unit_cny <= 0:
        return False
    if official_call_cny is None or official_call_cny <= 0:
        return False
    # 1) New API default quota_type=1, model_price=1 ($1.00/call) left unconfigured on low-price image models
    if (
        official_call_cny <= 0.5
        and wallet_rate is not None
        and wallet_rate >= 3.0
        and abs((unit_cny / wallet_rate) - 1.0) <= 0.03
        and unit_cny >= official_call_cny * 8.0
    ):
        return True
    # 2) Extreme unconfigured outlier (>= 15x official AND > 4x purchase ceiling)
    if unit_cny >= official_call_cny * 15.0:
        if max_call_cny is None or max_call_cny <= 0 or unit_cny > max_call_cny * 4.0:
            return True
    return False


def _matches_track_model(tdef: dict[str, Any], raw_model: str, canonical: str = "") -> bool:
    """Verify raw_model strictly matches the target track without sibling-model or trap leakage."""
    slug = str(tdef.get("modelSlug") or "").strip()
    rm = str(raw_model or "").strip()
    can = str(canonical or "").strip()
    if not rm:
        return False
    # Fast-reject by primary pattern first before running heavier tier/trap checks
    sl = slug.lower()
    rl = rm.lower()
    cl = can.lower()
    pat = tdef.get("pattern") or tdef.get("match_re")
    if isinstance(pat, str) and pat:
        pat = re.compile(pat, re.I)
        tdef["pattern"] = pat
    if isinstance(pat, re.Pattern):
        if not (pat.search(rm) or rl == sl or (can and (pat.search(can) or cl == sl))):
            return False
    else:
        if not (rl == sl or rl.endswith(f"/{sl}") or cl == sl):
            return False
    if _is_model_tier_mismatch(slug, rm) or (can and _is_model_tier_mismatch(slug, can)):
        return False
    if _WHOLESALE_TRAP_RE.search(rm):
        return False
    excl = tdef.get("exclude")
    if isinstance(excl, str) and excl:
        excl = re.compile(excl, re.I)
        tdef["exclude"] = excl
    if isinstance(excl, re.Pattern) and excl.search(rm):
        return False
    unc_mode = tdef.get("uncensored_mode")
    if unc_mode is not None and bool(_SD55_UNC_RE.search(rm)) != bool(unc_mode):
        return False
    return True


def _resolve_canonical_official_cny(
    slug: str,
    off_reg: dict[str, dict[str, Any]],
    mspecs: dict[str, dict[str, Any]],
    rate: float = _CANONICAL_USD_CNY,
) -> tuple[float | None, float | None]:
    """Resolve authoritative first-party official CNY (in, out) price from official-prices.json + verified 1P specs."""
    s = str(slug or "").strip().lower()
    if not s:
        return None, None
    cands = [s]
    if not _has_model_token(s, "pro", "max", "flash", "mini", "lite", "astra", "sol"):
        cands.append(f"{s}-pro")
    for cand in cands:
        spec = off_reg.get(cand)
        if spec:
            in_c, out_c, _ = MS.official_cny(spec, rate=rate)
            return (
                round(in_c, 4) if in_c is not None else None,
                round(out_c, 4) if out_c is not None else None,
            )
    for cand in cands:
        spec = mspecs.get(cand)
        if spec and spec.get("price_verified"):
            in_c, out_c, _ = MS.official_cny(spec, rate=rate)
            return (
                round(in_c, 4) if in_c is not None else None,
                round(out_c, 4) if out_c is not None else None,
            )
    return None, None


def _sync_text_official_prices(track_defs: list[dict[str, Any]]) -> None:
    """Sync ALL text tracks' officialInputCny / officialOutputCny from single source of truth."""
    off_reg = MS.load_official_prices(ROOT / "data" / "official-prices.json")
    mspecs = MS.load_model_specs(ROOT / "data")
    for tdef in track_defs:
        if tdef.get("category") != "text":
            continue
        in_c, out_c = _resolve_canonical_official_cny(str(tdef.get("modelSlug") or ""), off_reg, mspecs)
        tdef["officialInputCny"] = in_c
        tdef["officialOutputCny"] = out_c


def _positive_num(val: Any) -> float | None:
    if isinstance(val, bool) or val is None:
        return None
    try:
        f = float(val)
        return f if f > 0 else None
    except (TypeError, ValueError):
        return None


def _format_honest_pay_methods(
    dom: str,
    pay_list: list[Any],
    pl_map: dict[str, Any] | None = None,
    raw_st: dict[str, Any] | None = None,
) -> str:
    """Only emit bare payment methods when verified via checkout/status flags; mark notice hints as '(未核)'."""
    pl_entry = pl_map.get(dom) if isinstance(pl_map, dict) else None
    ti = (pl_entry.get("topup_info") or {}) if isinstance(pl_entry, dict) else {}
    st = raw_st if isinstance(raw_st, dict) else {}
    verified_codes: list[str] = []
    raw_pl_pms = ti.get("pay_methods")
    if isinstance(raw_pl_pms, list):
        for it in raw_pl_pms:
            val = it.get("type") or it.get("name") if isinstance(it, dict) else str(it)
            s = str(val or "").strip().lower()
            if s and s not in verified_codes:
                verified_codes.append(s)
    if ti.get("enable_stripe_topup") is True and "stripe" not in verified_codes:
        verified_codes.append("stripe")
    if st.get("AlipayFaceToFaceEnabled") is True and "alipay" not in verified_codes:
        verified_codes.append("alipay")
    if st.get("enable_stripe_topup") is True or st.get("stripe_enabled") is True:
        if "stripe" not in verified_codes:
            verified_codes.append("stripe")
    if _positive_num(st.get("customUsdtRate")) is not None and "usdt" not in verified_codes:
        verified_codes.append("usdt")
    if _positive_num(st.get("customPayPalUsdRate")) is not None and "paypal" not in verified_codes:
        verified_codes.append("paypal")
    emb_url = str(st.get("embedded_topup_url") or st.get("top_up_link") or "").strip()
    if emb_url.lower().startswith(("http://", "https://")) and re.search(
        r"catfk|faka|shop|card|creem\.io|ldxp|dujiaoka", emb_url, re.I
    ):
        if "发卡网(外链)" not in verified_codes:
            verified_codes.append("发卡网(外链)")
    if verified_codes:
        return ", ".join(verified_codes[:4])
    hints = [
        str(p).strip()
        for p in (pay_list or [])
        if str(p or "").strip() and str(p).strip() not in _FAKE_PAY_PLACEHOLDERS
    ]
    if hints:
        return "公告提及:" + "/".join(dict.fromkeys(hints[:3])) + "(未核)"
    return "支付待核"


def _apply_fx_conflict_scaling(
    r: dict[str, Any],
    ev_st_local: dict[str, Any] | None,
    meta: dict[str, Any] | None = None,
    st_topup: float | None = None,
) -> tuple[bool, float, float]:
    """Conservatively scale non-L-A USD_FX_CONFLICT rows with walletRate <= 1.5 up to rateExtracted (default 7.3).

    Returns (fx_scaled, target_tp, orig_tp). Always updates `rateGrade`, `verifiedNote`, and—when caller
    cannot re-derive from canonical `match_q`—caller should invoke `_scale_row_prices_fallback`.
    """
    ev = ev_st_local if isinstance(ev_st_local, dict) else {}
    m = meta if isinstance(meta, dict) else {}
    fx_conflict = bool(m.get("fx_ambiguous") or ev.get("rateFlag") == "USD_FX_CONFLICT")
    orig_tp = (
        _positive_num(m.get("topup_price"))
        or _positive_num(r.get("walletRate"))
        or _positive_num(st_topup)
        or 1.0
    )
    tp = orig_tp
    fx_scaled = False
    if fx_conflict and str(r.get("rateGrade") or "") != "L-A" and orig_tp <= 1.5:
        ev_rate_f = _positive_num(ev.get("rateExtracted"))
        if ev_rate_f is None or ev_rate_f < 5.0:
            ev_rate_f = _positive_num(m.get("usd_exchange_rate"))
        if ev_rate_f is None or ev_rate_f < 5.0:
            ev_rate_f = 7.3
        tp = ev_rate_f
        fx_scaled = True
        r["rateGrade"] = "L-D"
    if fx_conflict and "汇率歧义" not in str(r.get("verifiedNote") or ""):
        note_pre = (
            f"汇率歧义(status.price={orig_tp:g} vs {tp:g}，已按¥{tp:g}保守折算，须登充值页核实)"
            if fx_scaled
            else str(m.get("fx_ambiguous_note") or "汇率歧义(须核充值页)")
        )
        old_n = str(r.get("verifiedNote") or "").strip()
        r["verifiedNote"] = f"⚠️ {note_pre}" + (f" · {old_n}" if old_n else "")
    return fx_scaled, tp, orig_tp


def _scale_row_prices_fallback(r: dict[str, Any], target_tp: float, orig_tp: float) -> None:
    """Fallback FX scaling when raw .json.gz or exact canonical quote is unavailable."""
    cur_rate = _positive_num(r.get("walletRate")) or orig_tp or 1.0
    if cur_rate > 1.5 and cur_rate >= target_tp * 0.9:
        r["walletRate"] = round(float(cur_rate), 4)
        return
    fx_scale = target_tp / cur_rate if cur_rate > 0 else target_tp
    if r.get("callCny") is not None:
        r["callCny"] = round(float(r["callCny"]) * fx_scale, 6)
    if r.get("inCny") is not None:
        r["inCny"] = round(float(r["inCny"]) * fx_scale, 4)
    if r.get("outCny") is not None:
        r["outCny"] = round(float(r["outCny"]) * fx_scale, 4)
    if r.get("cacheCny") is not None:
        r["cacheCny"] = round(float(r["cacheCny"]) * fx_scale, 4)
    r["walletRate"] = round(float(target_tp), 4)


def _pick_clean_canonical_quote(
    tdef: dict[str, Any],
    norm: tuple[list[Any], dict[str, Any]] | None,
) -> dict[str, Any] | None:
    """Pick the cheapest CLEAN non-trap quote for the exact target track from canonical normalized station quotes."""
    if not norm:
        return None
    n_quotes, n_meta = norm
    slug = str(tdef.get("modelSlug") or "")
    cat = str(tdef.get("category") or "text")
    is_unc_track = bool(tdef.get("uncensored_mode")) or bool(
        _UNC_TRACK_RE.search(f"{tdef.get('id') or ''} {slug} {tdef.get('title') or ''}")
    )
    tp = _positive_num(n_meta.get("topup_price")) or 1.0
    cands: list[tuple[int, int, float, dict[str, Any]]] = []

    for nq in n_quotes:
        mn = str(getattr(nq, "model", "") or "").strip()
        can = str(getattr(nq, "canonical", "") or "").strip()
        if not _matches_track_model(tdef, mn, can):
            continue
        is_aux = 1 if _AUX_MODEL_RE.search(mn) else 0
        raw_groups: list[dict[str, Any]] = []
        if isinstance(getattr(nq, "all_groups", None), list) and nq.all_groups:
            for ag in nq.all_groups:
                if isinstance(ag, dict):
                    raw_groups.append(ag)
        else:
            raw_groups.append(
                {
                    "group": getattr(nq, "group", "default"),
                    "kind": getattr(nq, "kind", "token"),
                    "in_cny": getattr(nq, "input_cny", None),
                    "out_cny": getattr(nq, "output_cny", None),
                    "cache_cny": getattr(nq, "cache_cny", None),
                    "call_cny": getattr(nq, "call_cny", None),
                    "free": getattr(nq, "free", False),
                    "welfare": getattr(nq, "welfare", False),
                    "lane": getattr(nq, "lane", "standard"),
                }
            )

        for ag in raw_groups:
            grp = str(ag.get("group") or "default").strip()
            if not grp:
                grp = "default"
            if ag.get("free") or ag.get("welfare") or ag.get("lane") == "welfare":
                continue
            if is_wholesale_trap(grp, mn) or BTM.PAT_NOUSE.search(grp):
                continue
            if bool(_UNC_TRACK_RE.search(f"{mn} {grp}")) != is_unc_track:
                continue
            gkind = str(ag.get("kind") or getattr(nq, "kind", "token"))
            if cat == "text" and gkind != "token":
                continue
            if gkind == "call":
                call_val = _positive_num(ag.get("call_cny"))
                if call_val is None and _positive_num(ag.get("call")) is not None:
                    call_val = float(ag["call"]) * tp
                if call_val is None or call_val < (0.01 if cat == "video" else 0.002):
                    continue
                kind_prio = 0 if cat != "text" else 1
                cands.append(
                    (
                        kind_prio,
                        is_aux,
                        float(call_val),
                        {
                            "kind": "call",
                            "group": grp,
                            "rawModel": mn,
                            "callCny": round(float(call_val), 6),
                            "inCny": None,
                            "outCny": None,
                            "cacheCny": None,
                            "walletRate": round(float(tp), 4),
                        },
                    )
                )
            elif gkind == "token":
                in_val = _positive_num(ag.get("in_cny"))
                if in_val is None and _positive_num(ag.get("in")) is not None:
                    in_val = float(ag["in"]) * tp
                out_val = _positive_num(ag.get("out_cny"))
                if out_val is None and _positive_num(ag.get("out")) is not None:
                    out_val = float(ag["out"]) * tp
                cache_val = _positive_num(ag.get("cache_cny"))
                if cache_val is None and _positive_num(ag.get("cache")) is not None:
                    cache_val = float(ag["cache"]) * tp
                if in_val is None or in_val <= 0:
                    continue
                kind_prio = 0 if cat == "text" else 1
                cands.append(
                    (
                        kind_prio,
                        is_aux,
                        float(in_val),
                        {
                            "kind": "token",
                            "group": grp,
                            "rawModel": mn,
                            "callCny": None,
                            "inCny": round(float(in_val), 4),
                            "outCny": round(float(out_val if out_val is not None else in_val), 4),
                            "cacheCny": round(float(cache_val), 4) if cache_val is not None else None,
                            "walletRate": round(float(tp), 4),
                        },
                    )
                )

    if not cands:
        return None
    cands.sort(key=lambda x: (x[0], x[1], x[2]))
    return cands[0][3]

# Complete 15-track Enterprise Procurement Registry (7 Image + 6 Video + 2 Flagship Text)
TRACK_DEFS: list[dict[str, Any]] = [
    {
        "id": "seedream-5.5",
        "modelSlug": "seedream-5.5",
        "title": "Seedream 5.5 标准版（字节豆包旗舰中文排版生图）",
        "category": "image",
        "runId": "proc-20261213T145832Z-5874b861",
        "unitLabel": "元/张",
        "officialCallCny": 0.13,
        "officialInputCny": None,
        "officialOutputCny": None,
        "maxCallCny": 0.25,
        "maxInputCny": 20.0,
        "maxOutputCny": 60.0,
        "monthlyVolume": 30000,
        "activeStationsCount": 377,
        "agentiedStatus": "标准版未上架（对标火山官方 ¥0.13/张，补齐图片通用组国产顶流生图）",
        "retailPriceNote": "建议零售 ¥0.15/张（主力进货 <= ¥0.10–0.12/张）",
        "notes": "重点排查 billing_expr 隐藏实收价（如 tokenbridge 表面 0.0186 实收 ¥0.13/张）及 37.5 默认未配价模型。",
        "pattern": _SD55_RE,
        "exclude": _SD55_EXCL_RE,
        "uncensored_mode": False,
        "is_video": False,
        "base_traps": [
            {
                "domain": "tokenbridge.cc",
                "surfaceQuote": "model_price 表面 0.0186",
                "realFinding": "billing_expr 实际按 2K ¥0.13/张、4K ¥0.23/张计费（已按真实表达式纠正）",
                "action": "按 ¥0.13/张真实价参评，不作为超低价源",
            }
        ],
    },
    {
        "id": "seedream-5.5-uncensored",
        "modelSlug": "seedream-5.5-uncensored",
        "title": "无限制-Seedream-5.5（无审查生图专线）",
        "category": "image",
        "runId": "proc-20261213T145855Z-4f0486ef",
        "unitLabel": "元/次",
        "officialCallCny": 0.50,
        "officialInputCny": None,
        "officialOutputCny": None,
        "maxCallCny": 0.55,
        "maxInputCny": 30.0,
        "maxOutputCny": 90.0,
        "monthlyVolume": 10000,
        "activeStationsCount": 22,
        "agentiedStatus": "在售 ¥0.60/次（现 #162 susu.wiki ¥0.50/次连续 503 故障 0/75 成功，急需替换）",
        "retailPriceNote": "维持零售 ¥0.60/次（wcf.coderapi.vip 已实测登录核实 ¥0.12/次，降本 76%）",
        "notes": "wcf.coderapi.vip 登录态 4 张截图 + 1:1 支付宝 ¥1 起充 + 测试 Key 已全套核验；meinianda.top 登录后实测已下架淘汰。",
        "pattern": _SD55_RE,
        "exclude": _SD55_EXCL_RE,
        "uncensored_mode": True,
        "is_video": False,
        "base_traps": [
            {
                "domain": "meinianda.top",
                "surfaceQuote": "公开快照 ¥0.25/次",
                "realFinding": "Stage 2.5 真实登录后台核对发现 seedream-5.5-nsfw 已被站方下架",
                "action": "已标记 trap_rejected 淘汰，严禁盲充",
            },
            {
                "domain": "susu.wiki",
                "surfaceQuote": "现役 #162 渠道 ¥0.50/次",
                "realFinding": "近 24h 0/75 成功率（全量 HTTP 503 上游雪崩）且单价偏高",
                "action": "降级停用，切流至 ¥0.12/次 已核实新主力",
            },
        ],
    },
    {
        "id": "qwen-2.1-uncensored",
        "modelSlug": "qwen-2.1-uncensored",
        "title": "完全无限制-Qwen-2.1（无审查生图专线）",
        "category": "image",
        "runId": "proc-20261222-unc-qwen21",
        "unitLabel": "元/张",
        "officialCallCny": 0.60,
        "officialInputCny": None,
        "officialOutputCny": None,
        "maxCallCny": 0.55,
        "maxInputCny": 30.0,
        "maxOutputCny": 90.0,
        "monthlyVolume": 5000,
        "activeStationsCount": 24,
        "agentiedStatus": "站内完全无限制-Qwen-2.1 在售 ¥0.60/张，寻源真实无审查供货商",
        "retailPriceNote": "仅收录明确标注无审查/无限制/NSFW/破限的 Qwen 2.1 生图渠道",
        "notes": "需按批发契约补齐实拍分辨率、内容边界对照与失败退费验证。",
        "pattern": re.compile(r"qwen[-_ .]?(?:image[-_ .]?)?2\.?1", re.I),
        "exclude": re.compile(r"(?:video|tts|audio|asr|embed|vl)", re.I),
        "uncensored_mode": True,
        "is_video": False,
        "base_traps": [],
    },
    {
        "id": "z-image-uncensored",
        "modelSlug": "z-image-uncensored",
        "title": "完全无限制-Z-Image（无审查生图专线）",
        "category": "image",
        "runId": "proc-20261222-unc-zimage",
        "unitLabel": "元/张",
        "officialCallCny": 0.60,
        "officialInputCny": None,
        "officialOutputCny": None,
        "maxCallCny": 0.55,
        "maxInputCny": 30.0,
        "maxOutputCny": 90.0,
        "monthlyVolume": 5000,
        "activeStationsCount": 26,
        "agentiedStatus": "站内完全无限制-Z-Image 在售 ¥0.60/张，寻源真实无审查供货商",
        "retailPriceNote": "仅收录明确标注无审查/无限制/NSFW/破限的 Z-Image 渠道（与普通开源 z-image-turbo 严格隔离）",
        "notes": "需按批发契约补齐实拍分辨率、内容边界对照与失败退费验证。",
        "pattern": re.compile(r"z[-_ .]?image", re.I),
        "exclude": re.compile(r"(?:video|tts|audio|asr)", re.I),
        "uncensored_mode": True,
        "is_video": False,
        "base_traps": [],
    },
]

# Append the 11 media tracks from build_top_media_procurement.py (+ top-media-runs-20261214.json when available locally)
_TOP_MEDIA_PATH = RUNS_ROOT / "top-media-runs-20261214.json"
_TOP_MEDIA_RUNS = (
    {item["slug"]: item for item in json.loads(_TOP_MEDIA_PATH.read_text(encoding="utf-8"))}
    if _TOP_MEDIA_PATH.is_file()
    else {}
)
_BTM_SPECS = {s["slug"]: s for s in BTM.MEDIA_SPECS}

_RETAIL_NOTES = {
    "gpt-image-2.6": "现站内零售 ¥0.02–0.024/张（需 <= ¥0.02/张 1:1 人民币直连源做 #139 热备并替换 403 的 #110）",
    "nano-banana-3": "现站内零售 ¥0.15/张（现仅 #139 YYAPI ¥0.12/张单点，需 <= ¥0.12/张 异构热备）",
    "gemini-3-pro-image": "现站内零售 nano-banana-pro（建议进货 <= ¥0.10/张，毛利空间充足）",
    "flux-2-pro": "建议上架图片通用组零售 ¥0.20–0.25/张（进货 <= ¥0.12/张）",
    "grok-imagine-image-2.0": "建议上架图片通用组零售 ¥0.10–0.12/张（进货 <= ¥0.05/张）",
    "seedance-2.5": "现站内零售 ¥14–37.5/次（进货严控 <= ¥3–6/次，替代 403 失效的 #75 与缺额的 #113）",
    "veo-3.1": "现站内零售 ¥2.0/次（精选 <= ¥0.60–1.00/次 1:1 人民币源）",
    "sora-2": "建议视频组上新零售 ¥1.8–2.5/次（精选 <= ¥0.80–1.20/次 稳定源）",
    "grok-imagine-video-1.5": "现站内零售 ¥0.32/秒（5秒约 ¥1.60，优选 <= ¥0.40–0.60/次 源）",
    "minimax-h3": "现站内零售 ¥0.054–0.276/秒（需核清按秒 vs 按整段口径，替代失效 #75）",
    "kling-v2.6": "建议视频组上新零售 ¥2.0–2.8/次（精选 <= ¥1.20/次 源）",
}

for spec in BTM.MEDIA_SPECS:
    slug = spec["slug"]
    run_meta = _TOP_MEDIA_RUNS.get(slug) or {}
    is_vid = spec["category"] == "video"
    TRACK_DEFS.append(
        {
            "id": slug,
            "modelSlug": slug,
            "title": spec["title"],
            "category": spec["category"],
            "runId": run_meta.get("run_id") or "",
            "unitLabel": "元/次" if is_vid else "元/张",
            "officialCallCny": spec["official_call_cny"],
            "officialInputCny": None,
            "officialOutputCny": None,
            "maxCallCny": spec["max_call_cny"],
            "maxInputCny": spec["max_input_cny"],
            "maxOutputCny": spec["max_output_cny"],
            "monthlyVolume": spec["monthly_calls"],
            "activeStationsCount": run_meta.get("active_stations") or 0,
            "agentiedStatus": spec["agentied_status"],
            "retailPriceNote": _RETAIL_NOTES.get(slug, ""),
            "notes": (
                f"全网活跃供货 {run_meta['active_stations']} 站（按次 {run_meta['call_rows']} 条 / 按量 {run_meta['token_rows']} 条），SOP 硬门槛入围 {run_meta['shortlisted']} 站。"
                if run_meta
                else "由最新快照自动编译的全网活跃供货商候选池。"
            ),
            "pattern": spec["pattern"],
            "exclude": spec["exclude"],
            "uncensored_mode": None,
            "is_video": is_vid,
            "base_traps": [],
        }
    )

# Append the 2 Flagship Text SOP runs so /admin manages ALL enterprise procurement tracks in one place
TRACK_DEFS.extend(
    [
        {
            "id": "claude-opus-5-5",
            "modelSlug": "claude-opus-5-5",
            "title": "Claude Opus 5.5 / Code Max（Anthropic 顶级编码防混充进货）",
            "category": "text",
            "runId": "proc-20261213T165945Z-4b7846e0",
            "unitLabel": "元/M token",
            "officialCallCny": None,
            "officialInputCny": 26.68,
            "officialOutputCny": 133.4,
            "maxCallCny": None,
            "maxInputCny": 28.0,
            "maxOutputCny": 140.0,
            "monthlyVolume": 100,
            "activeStationsCount": 5036,
            "agentiedStatus": "Claude Max 0.9x 在售（对标 Relaycore 0.8x 采购基准，严禁 Kiro/逆向池）",
            "retailPriceNote": "Claude Max 满血版（含 Opus 5.5 / Sonnet 5.5 / Fable 5.2 / Haiku 5.5）",
            "notes": "已封板 CC Max 专项（58 家合规去重候选）；核价严禁与按次计费或逆向池混淆。",
            "pattern": re.compile(r"(?:^|/)claude-opus-5[-.]5$", re.I),
            "exclude": None,
            "uncensored_mode": None,
            "is_video": False,
            "base_traps": [],
            "preserve_existing_pack": True,
        },
        {
            "id": "gpt-6-astra",
            "modelSlug": "gpt-6-astra",
            "title": "GPT-6 Astra / GPT-6.1 Sol（全系列不降质主力文本进货）",
            "category": "text",
            "runId": "proc-20261213T092243Z-10c94948",
            "unitLabel": "元/M token",
            "officialCallCny": None,
            "officialInputCny": 66.7,
            "officialOutputCny": 333.5,
            "maxCallCny": None,
            "maxInputCny": 1.0,
            "maxOutputCny": 5.0,
            "monthlyVolume": 180,
            "activeStationsCount": 5881,
            "agentiedStatus": "在售 gpt pro 0.10/0.15倍率（Relaycore 0.12x 基准，储备 <=0.06x–0.10x 不降质异构源）",
            "retailPriceNote": "公开组 gpt pro（进货严禁逆向/降智混池）",
            "notes": "按百万 Token 输入/输出/缓存三档核价；严禁将 Codex/官逆掺假池混入满血组。",
            "pattern": re.compile(r"(?:^|/)gpt-6(?:\.1)?-astra$", re.I),
            "exclude": None,
            "uncensored_mode": None,
            "is_video": False,
            "base_traps": [],
            "preserve_existing_pack": True,
        },
        {
            "id": "gemini-4-carbon",
            "modelSlug": "gemini-4-carbon",
            "title": "Gemini 4 Carbon / Argon（Google 旗舰推理文本进货）",
            "category": "text",
            "runId": "proc-20261211T133947Z-79bd22ce",
            "unitLabel": "元/M token",
            "officialCallCny": None,
            "officialInputCny": 26.68,
            "officialOutputCny": 133.4,
            "maxCallCny": None,
            "maxInputCny": 15.0,
            "maxOutputCny": 75.0,
            "monthlyVolume": 185,
            "activeStationsCount": 2986,
            "agentiedStatus": "Gemini Ultra 0.42x 主力在售（已跑完 Stage 2.5 多站登录取证与账单防线）",
            "retailPriceNote": "按量分层定价（保留长上下文与缓存命中区分）",
            "notes": "涵盖 Gemini 4 Carbon / Argon / 3.8 Flash 企业多站主备组合。",
            "pattern": re.compile(r"(?:^|/)gemini-4-carbon$", re.I),
            "exclude": None,
            "uncensored_mode": None,
            "is_video": False,
            "base_traps": [],
            "preserve_existing_pack": True,
        },
    ]
)

_EXT_PATH = RUNS_ROOT / "extended-suite-runs-20261214.json"
_ALL_EXT_SPECS = BFS.NEW_SCAN_SPECS + BFS.EXISTING_SNAP_SPECS + BAR.EXTRA_SCAN_SPECS
_EXT_SPECS_MAP = {s["slug"]: s for s in _ALL_EXT_SPECS}
_EXT_RUNS_BY_SLUG: dict[str, dict[str, Any]] = {}
if _EXT_PATH.is_file():
    for _item in json.loads(_EXT_PATH.read_text(encoding="utf-8")):
        _EXT_RUNS_BY_SLUG[_item["slug"]] = _item

for sp in _ALL_EXT_SPECS:
    slug = sp["slug"]
    if any(t["id"] == slug for t in TRACK_DEFS):
        continue
    item = _EXT_RUNS_BY_SLUG.get(slug) or {}
    cat = item.get("category") or sp["category"]
    default_vol = sp.get("monthly_calls") or round((sp.get("monthly_input_m", 100) + sp.get("monthly_output_m", 20)), 1)
    title_val = item.get("title") or sp["title"]
    if slug == "z-image":
        title_val = "Z-Image / Turbo（开源高速文生图）"
    TRACK_DEFS.append(
        {
            "id": slug,
            "modelSlug": slug,
            "title": title_val,
            "category": cat,
            "runId": item.get("run_id") or "",
            "unitLabel": "元/M token" if cat == "text" else ("元/次" if cat == "video" else "元/张"),
            "officialCallCny": item.get("official_call_cny", sp.get("official_call_cny")),
            "officialInputCny": item.get("official_in_cny", sp.get("official_in_cny")),
            "officialOutputCny": item.get("official_out_cny", sp.get("official_out_cny")),
            "maxCallCny": item.get("max_call_cny", sp.get("max_call_cny")),
            "maxInputCny": item.get("max_input_cny", sp.get("max_input_cny")),
            "maxOutputCny": item.get("max_output_cny", sp.get("max_output_cny")),
            "monthlyVolume": item.get("monthly_volume") or default_vol or 1000,
            "activeStationsCount": item.get("active_stations") or 0,
            "agentiedStatus": item.get("agentied_status") or sp.get("agentied_status") or "",
            "retailPriceNote": item.get("retail_note") or sp.get("retail_note") or "",
            "notes": (
                f"全网活跃供货 {item.get('active_stations', 0)} 站，SOP 硬门槛入围 {item.get('shortlisted', 0)} 站。"
                if item
                else "由最新快照自动编译的全网活跃供货商候选池。"
            ),
            "pattern": sp.get("pattern"),
            "exclude": sp.get("exclude"),
            "uncensored_mode": None,
            "is_video": cat == "video",
            "base_traps": [],
        }
    )

# Single Source of Truth sync: overwrite ALL 27 text tracks from data/official-prices.json + verified 1P specs
_sync_text_official_prices(TRACK_DEFS)


def _load_json(path: Path, default: Any = None) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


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


def _match_media_item_post_login(
    tdef: dict[str, Any],
    pr_items: list[Any],
    gr_map: dict[str, Any],
    ug_map: dict[str, Any],
    wallet_rate: float,
    preferred_group: str,
    qpu: float = 500_000.0,
) -> dict[str, Any] | None:
    """Find best matching model quote in logged-in `/api/pricing` for any procurement track."""
    pat = tdef.get("pattern")
    if pat is None:
        slug_esc = re.escape(str(tdef.get("modelSlug") or "")).replace(r"\-", r"[-._]").replace(r"\.", r"[-._]")
        pat = re.compile(rf"(?:^|/){slug_esc}$", re.I)
    excl = tdef.get("exclude")
    unc_mode = tdef.get("uncensored_mode")
    cat = tdef.get("category") or "image"
    is_vid = bool(tdef.get("is_video"))
    usable_set = set(ug_map.keys()) if isinstance(ug_map, dict) and ug_map else set()

    best: dict[str, Any] | None = None
    best_key: tuple[int, int, float] = (9, 9, 1e12)

    for it in pr_items:
        if not isinstance(it, dict):
            continue
        mn = str(it.get("model_name") or "").strip()
        if not mn or not pat.search(mn):
            continue
        if excl is not None and excl.search(mn):
            continue
        if unc_mode is not None:
            if bool(_SD55_UNC_RE.search(mn)) != bool(unc_mode):
                continue
        if BTM.PAT_NOUSE.search(mn) or is_wholesale_trap("", mn) or _is_model_tier_mismatch(str(tdef.get("modelSlug") or ""), mn):
            continue

        eg_raw = it.get("enable_groups")
        eg = [str(g).strip() for g in eg_raw if str(g).strip()] if isinstance(eg_raw, list) and eg_raw else ["default"]
        # Filter to groups actually usable in logged-in account if usable_group map is non-empty
        valid_groups = [g for g in eg if (not usable_set or g in usable_set)]
        if not valid_groups:
            continue

        eff_kind, base_in_usd, base_out_usd, base_call_usd, used_expr = P.resolve_item_base_usd(it, qpu=qpu)
        if eff_kind is None and cat != "text":
            expr_usd = BTM.extract_expr_call_usd(str(it.get("billing_expr") or ""), is_vid)
            if expr_usd is not None:
                eff_kind, base_call_usd, used_expr = "call", expr_usd, True
        if eff_kind is None:
            continue

        for g in valid_groups:
            if BTM.PAT_NOUSE.search(g) or BTM.PAT_WELFARE.search(g) or is_wholesale_trap(g, mn):
                continue
            try:
                gf = float(gr_map.get(g, 1.0)) if isinstance(gr_map, dict) and gr_map.get(g) is not None else 1.0
            except (TypeError, ValueError):
                gf = 1.0
            if gf <= 0:
                continue

            if eff_kind == "call" and base_call_usd is not None:
                kind = "call"
                call_cny = round(base_call_usd * gf * wallet_rate, 6)
                in_cny = None
                out_cny = None
            elif eff_kind == "token" and base_in_usd is not None and base_out_usd is not None:
                kind = "token"
                call_cny = None
                in_cny = round(base_in_usd * gf * wallet_rate, 4)
                out_cny = round(base_out_usd * gf * wallet_rate, 4)
            else:
                continue

            if kind == "call" and (call_cny is None or call_cny < (0.01 if is_vid else 0.0005)):
                continue

            pref_rank = 0 if (preferred_group and g == preferred_group) else 1
            kind_rank = (0 if kind == "token" else 1) if cat == "text" else (0 if kind == "call" else 1)
            sort_price = call_cny if call_cny is not None else (out_cny or 99999.0)
            k = (kind_rank, pref_rank, sort_price)
            if k < best_key:
                best_key = k
                best = {
                    "kind": kind,
                    "group": g,
                    "raw_model": mn,
                    "call_cny": call_cny,
                    "in_cny": in_cny,
                    "out_cny": out_cny,
                    "expr_used": used_expr,
                    "group_ratio": gf,
                }
    return best


def _probe_single_station_post_login(
    domain: str,
    cred: dict[str, Any] | None,
    allow_auto_register: bool,
) -> dict[str, Any]:
    """Perform safe, zero-CAPTCHA HTTP login (or AUTO register if turnstile=false & email_verify=false)
    and return raw post-login `/api/status`, `/api/pricing`, and `/api/token/` metadata (NO SECRETS!).
    """
    base = S25.BASE_URL_OVERRIDE.get(domain, f"https://{domain}")
    out: dict[str, Any] = {
        "domain": domain,
        "login_ok": False,
        "wallet_rate": None,
        "balance_cny": 0.0,
        "assigned_group": "default",
        "token_created": False,
        "token_group": "",
        "visible_groups": [],
        "pr_items": [],
        "gr_map": {},
        "ug_map": {},
        "new_cred": None,
        "skip_reason": "",
    }
    with tempfile.TemporaryDirectory(prefix="cat_p_") as td:
        sess = S25.CurlSession(base, pathlib.Path(td))
        code, st_json, err = sess.probe_transport()
        if code != 200 or not isinstance(st_json, dict):
            out["skip_reason"] = f"status_unreachable:{err}"
            return out
        st_d = st_json.get("data") if isinstance(st_json.get("data"), dict) else st_json
        turnstile = bool(st_d.get("turnstile_check") is True)
        need_email = bool(st_d.get("email_verification") is True)
        reg_enabled = st_d.get("register_enabled") is not False and st_d.get("password_register_enabled") is not False

        username = str((cred or {}).get("username") or "").strip()
        password = str((cred or {}).get("password") or "").strip()

        logged_in_json: dict[str, Any] = {}
        if username and password:
            _, lj, _ = sess.request_json("POST", "/api/user/login", {"username": username, "password": password})
            if lj.get("success"):
                logged_in_json = lj
            else:
                lmsg = str(lj.get("message") or "")
                if S25.is_captcha_message(lmsg):
                    out["skip_reason"] = "login_captcha_gated"
                    return out

        # Only attempt fresh registration if no working login AND zero CAPTCHA AND no email verification required
        if not logged_in_json.get("success"):
            if not allow_auto_register or turnstile or need_email or not reg_enabled:
                out["skip_reason"] = "no_session_or_gated"
                return out
            slug_u = re.sub(r"[^a-z0-9]", "", domain.split(".")[0].lower())[:7] or "rel"
            username = f"proc{slug_u}{secrets.token_hex(2)}"
            password = f"Pr0c!{secrets.token_hex(5)}Aa9"
            email = f"{username}@example.org"
            _, rj, _ = sess.request_json(
                "POST",
                "/api/user/register",
                {"username": username, "password": password, "email": email, "verification_code": "", "aff_code": ""},
            )
            rmsg = str(rj.get("message") or "")
            if S25.is_captcha_message(rmsg) or not rj.get("success"):
                out["skip_reason"] = f"auto_reg_declined:{rmsg[:60]}"
                return out
            _, lj2, _ = sess.request_json("POST", "/api/user/login", {"username": username, "password": password})
            if not lj2.get("success"):
                out["skip_reason"] = "auto_login_failed"
                return out
            logged_in_json = lj2
            out["new_cred"] = {"username": username, "password": password, "email": email, "status": "logged_in"}

        ld = logged_in_json.get("data") or {}
        user_obj = ld.get("user") if isinstance(ld.get("user"), dict) else (ld if isinstance(ld, dict) else {})
        uid = user_obj.get("id")
        access_token = ld.get("access_token") or ""
        if uid is not None:
            sess.extra_headers["New-Api-User"] = str(uid)
        if access_token:
            sess.extra_headers["Authorization"] = f"Bearer {access_token}"

        _, self_r, _ = sess.request_json("GET", "/api/user/self")
        _, status_r, _ = sess.request_json("GET", "/api/status")
        _, pricing_r, _ = sess.request_json("GET", "/api/pricing")
        _, tok_r, _ = sess.request_json("GET", "/api/token/?p=0&size=20")

        self_d = self_r.get("data") if isinstance(self_r.get("data"), dict) else user_obj
        st_d2 = status_r.get("data") if isinstance(status_r.get("data"), dict) else st_d
        qpu = float(st_d2.get("quota_per_unit") or 500000)
        tp_can, _ = P.topup_price(st_d2 if isinstance(st_d2, dict) else None)
        if tp_can is not None and tp_can > 0:
            wallet_rate = float(tp_can)
        else:
            raw_price = st_d2.get("price")
            try:
                wallet_rate = float(raw_price) if raw_price is not None and float(raw_price) > 0 else 1.0
            except (TypeError, ValueError):
                wallet_rate = 1.0

        pr_data = pricing_r.get("data")
        gr_map = pricing_r.get("group_ratio") or {}
        ug_map = pricing_r.get("usable_group") or {}
        if isinstance(pr_data, dict):
            gr_map = pr_data.get("group_ratio") or gr_map
            ug_map = pr_data.get("usable_group") or ug_map
            pr_data = pr_data.get("data") or []
        if not isinstance(pr_data, list) or len(pr_data) == 0:
            # VoAPI fallback (/api/pricing_new)
            _, pn_r, _ = sess.request_json("GET", "/api/pricing_new")
            pnd = pn_r.get("data") if isinstance(pn_r.get("data"), dict) else pn_r
            if isinstance(pnd, dict) and isinstance(pnd.get("models"), list) and len(pnd["models"]) > 0:
                pr_data = pnd["models"]
                gr_map = pnd.get("groups") or gr_map
        if not isinstance(pr_data, list) or len(pr_data) == 0:
            out["skip_reason"] = "empty_post_login_pricing"
            return out

        tok_d = tok_r.get("data")
        tok_items = tok_d.get("items") if isinstance(tok_d, dict) else (tok_d if isinstance(tok_d, list) else [])
        probe_tok = None
        if isinstance(tok_items, list):
            for t in tok_items:
                if isinstance(t, dict) and (t.get("name") == "proc-v12-probe" or t.get("status") == 1):
                    probe_tok = t
                    if t.get("name") == "proc-v12-probe":
                        break
        if not probe_tok:
            for unlim, rq_amt in ((False, 500000), (True, 0)):
                _, cj, _ = sess.request_json(
                    "POST",
                    "/api/token/",
                    {
                        "name": "proc-v12-probe",
                        "remain_quota": rq_amt,
                        "expired_time": -1,
                        "unlimited_quota": unlim,
                        "model_limits_enabled": False,
                        "model_limits": "",
                        "group": "default",
                    },
                )
                if cj.get("success"):
                    out["token_created"] = True
                    out["token_group"] = "default"
                    break
        else:
            out["token_created"] = True
            out["token_group"] = str(probe_tok.get("group") or "default")

        quota_val = float(self_d.get("quota") or 0.0)
        out["login_ok"] = True
        out["wallet_rate"] = round(wallet_rate, 4)
        out["qpu"] = qpu
        out["balance_cny"] = round((quota_val / qpu) * wallet_rate, 4)
        out["assigned_group"] = str(self_d.get("group") or "default")
        out["visible_groups"] = list(ug_map.keys()) if isinstance(ug_map, dict) else []
        out["pr_items"] = pr_data
        out["gr_map"] = gr_map if isinstance(gr_map, dict) else {}
        out["ug_map"] = ug_map if isinstance(ug_map, dict) else {}
        return out


def _write_redacted_post_login_pack(
    run_dir: Path,
    domain: str,
    slug: str,
    live: dict[str, Any],
    matched: dict[str, Any] | None,
    pre_quote: dict[str, Any],
) -> None:
    """Write or enrich `stage-2.5/<domain>/post-login-pack.json` without overwriting existing screenshots."""
    pdir = run_dir / "stage-2.5" / domain
    pdir.mkdir(parents=True, exist_ok=True)
    ppath = pdir / "post-login-pack.json"
    existing = _load_json(ppath, {}) or {}

    wallet_rate = live["wallet_rate"]
    pre_val = pre_quote.get("call_cny") if pre_quote.get("kind") == "call" else pre_quote.get("input_cny")
    if matched is not None:
        post_val = matched["call_cny"] if matched["kind"] == "call" else matched["in_cny"]
        diff_parts: list[str] = [f"登录实核汇率 {wallet_rate} CNY/USD"]
        if pre_val and post_val and abs(float(post_val) - float(pre_val)) / max(float(pre_val), 1e-6) > 0.08:
            diff_parts.append(f"公开价 ¥{pre_val} -> 登录后实算 ¥{post_val}")
        else:
            diff_parts.append(f"登录后实价一致 ¥{post_val} ({matched['group']})")
        tm_entry = {
            "slug": slug,
            "logged_in_verified": True,
            "logged_in_kind": matched["kind"],
            "logged_in_input_cny": post_val,
            "logged_in_output_cny": matched["out_cny"],
            "logged_in_group_name": matched["group"],
            "logged_in_raw_model_name": matched["raw_model"],
            "diff_note": "；".join(diff_parts),
        }
    else:
        tm_entry = {
            "slug": slug,
            "logged_in_verified": False,
            "logged_in_input_cny": None,
            "logged_in_output_cny": None,
            "logged_in_group_name": None,
            "logged_in_raw_model_name": None,
            "diff_note": f"登录态后台 /api/pricing 未见可用 {slug}（已下架或仅内部组可见）",
        }

    pack = {
        "schema": "procurement.stage25.post_login_pack.v1",
        "domain": domain,
        "verified_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "account": existing.get("account") or {
            "status": "logged_in",
            "assigned_default_group": live["assigned_group"],
            "auth_mode": "session_verified_redacted",
        },
        "console_wallet": {
            **(existing.get("console_wallet") or {}),
            "rate_verified_post_login": True,
            "topup_exchange_rate_cny_per_usd": wallet_rate,
            "observed_balance_cny": live["balance_cny"],
        },
        "console_pricing": {
            "visible_groups": live["visible_groups"][:25],
            "target_models_logged_in": [tm_entry],
        },
        "console_tokens": {
            **(existing.get("console_tokens") or {}),
            "test_key_created": bool(
                live["token_created"] or (existing.get("console_tokens") or {}).get("test_key_created")
            ),
            "key_group": (existing.get("console_tokens") or {}).get("key_group") or live["token_group"] or "default",
            "key_secret_stored_in": "vault-local-only-never-in-repo",
        },
        "screenshots": existing.get("screenshots") or {},
    }
    pack["account"]["status"] = "logged_in"
    ppath.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> None:
    vault = _load_json(VAULT_PATH, {}) or {}
    vault_accts: dict[str, dict[str, Any]] = vault.get("accounts") or {}
    contacts_map = (_load_json(ROOT / "data" / "station-contacts.json", {}) or {}).get("stations") or {}
    deep_map = (_load_json(ROOT / "data" / "deep-enrichment.json", {}) or {}).get("stations") or {}

    compile_only = "--compile-only" in sys.argv
    fast_only = "--fast" in sys.argv
    live_by_domain: dict[str, dict[str, Any]] = {}
    if not compile_only:
        # 1. Collect shortlisted domains across all 13 media tracks to prioritize live post-login verification
        media_domain_freq: dict[str, int] = {}
        media_auto_domains: set[str] = set()
        for tdef in TRACK_DEFS:
            if tdef.get("preserve_existing_pack"):
                continue
            run_dir = RUNS_ROOT / tdef["runId"]
            cands = (_load_json(run_dir / "stage-1" / "candidate-list.json", {}) or {}).get("candidates") or []
            for idx, c in enumerate(cands):
                dom = str(c.get("domain") or "").strip().lower()
                if not dom:
                    continue
                media_domain_freq[dom] = media_domain_freq.get(dom, 0) + 1
                # Top 6 AUTO candidates per track are also eligible for safe zero-CAPTCHA check
                dd = _load_json(run_dir / "stage-2" / f"dd-{dom}.json", {}) or {}
                gate = str((dd.get("onboarding") or {}).get("registration_gate") or c.get("registration_gate") or "AUTO")
                if idx < 6 and gate == "AUTO":
                    media_auto_domains.add(dom)

        probe_targets: list[tuple[str, dict[str, Any] | None, bool]] = []
        seen_targets: set[str] = set()
        # First: all vault domains that appear in any media track
        for dom, cred in vault_accts.items():
            dl = dom.strip().lower()
            if dl in media_domain_freq and dl not in seen_targets:
                seen_targets.add(dl)
                probe_targets.append((dl, cred, False))
        # Second: top multi-track AUTO stations (appear in >=2 media tracks or top-6 of rare tracks)
        for dom in sorted(media_auto_domains, key=lambda d: -media_domain_freq.get(d, 0))[:18]:
            if dom not in seen_targets:
                seen_targets.add(dom)
                probe_targets.append((dom, vault_accts.get(dom), True))
        if S25 is None:
            raise RuntimeError("Live Stage 2.5 probing requires local-only tools/mcp_stage25_onboard.py (use --compile-only in CI)")
        fast_allow = {
            "ai.939593.xyz",
            "us.nikoapi.xyz",
            "wcf.coderapi.vip",
            "api.xcode.best",
            "meinianda.top",
            "ai.opendoor.sbs",
            "easymax.ai",
            "direct.itkk.lol",
            "wukong.support",
            "shendun.vip",
            "botcf.com",
        }
        if fast_only:
            probe_targets = [t for t in probe_targets if t[0] in fast_allow]
        print(f"[1/4] Probing post-login pricing & wallet rate across {len(probe_targets)} multi-media stations...", flush=True)
        new_creds_saved = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            futs = {
                pool.submit(_probe_single_station_post_login, dom, cred, allow_auto): dom
                for dom, cred, allow_auto in probe_targets
            }
            for fut in concurrent.futures.as_completed(futs):
                dom = futs[fut]
                try:
                    res = fut.result()
                except Exception as exc:
                    print(f"  [WARN] {dom:24s} probe error: {exc}", flush=True)
                    continue
                if res.get("login_ok"):
                    live_by_domain[dom] = res
                    if res.get("new_cred"):
                        vault.setdefault("accounts", {})[dom] = res["new_cred"]
                        new_creds_saved += 1
                    print(
                        f"  [VERIFIED] {dom:24s} rate={res['wallet_rate']} CNY/USD | models={len(res['pr_items']):4d} | key={res['token_created']}",
                        flush=True,
                    )
                else:
                    print(f"  [SKIP]     {dom:24s} ({res.get('skip_reason')})", flush=True)

        if new_creds_saved > 0:
            VAULT_PATH.write_text(json.dumps(vault, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"  -> Saved {new_creds_saved} new zero-CAPTCHA accounts to local vault (outside repo).", flush=True)

        # 2. Update Stage 2.5 post-login packs & re-seal manifests
        print("[2/4] Updating Stage 2.5 post-login packs & sealing SOP manifests...", flush=True)
        touched_runs: set[Path] = set()
        for tdef in TRACK_DEFS:
            if tdef.get("preserve_existing_pack"):
                continue
            slug = tdef["modelSlug"]
            run_dir = RUNS_ROOT / tdef["runId"]
            cands = (_load_json(run_dir / "stage-1" / "candidate-list.json", {}) or {}).get("candidates") or []
            for c in cands:
                dom = str(c.get("domain") or "").strip().lower()
                if dom not in live_by_domain:
                    continue
                live = live_by_domain[dom]
                sq = (c.get("selected_quotes") or {}).get(slug) or {}
                pref_grp = str(sq.get("group_name") or "default")
                matched = _match_media_item_post_login(
                    tdef,
                    live["pr_items"],
                    live["gr_map"],
                    live["ug_map"],
                    live["wallet_rate"],
                    pref_grp,
                    qpu=float(live.get("qpu") or 500_000.0),
                )
                _write_redacted_post_login_pack(run_dir, dom, slug, live, matched, sq)
                touched_runs.add(run_dir)

        for rdir in sorted(touched_runs):
            exit_c, _ = _finalize_manifest_action(rdir, ROOT, None)
            if exit_c != 0:
                raise RuntimeError(f"Manifest seal failed for {rdir.name}")
            print(f"  [SEALED] {rdir.name} (leak_check=PASS)", flush=True)
    else:
        print("[1-2/4] --compile-only mode: reusing existing Stage 2.5 packs...", flush=True)

    # Canonical raw-pricing reconciliation cache: ensures EVERY catalog row matches tools/pricing.py
    # (billing_expr priority, quota_per_unit scaling, placeholder 37.5 drop, and FX ambiguity flagging).
    _raw_dir = Path(os.environ.get("RELAYPRICE_BUILD_RAW") or ROOT / "data" / "raw")
    _norm_cache: dict[str, tuple[list[Any], dict[str, Any]] | None] = {}
    _raw_status_cache: dict[str, dict[str, Any]] = {}

    def _get_canonical_norm(dom: str) -> tuple[list[Any], dict[str, Any]] | None:
        if dom in _norm_cache:
            return _norm_cache[dom]
        p = _raw_dir / f"{dom}.json.gz"
        if not p.exists():
            _norm_cache[dom] = None
            _raw_status_cache.setdefault(dom, {})
            return None
        try:
            with gzip.open(p, "rt", encoding="utf-8", errors="replace") as _gf:
                _doc = json.load(_gf)
            _st = _doc.get("status") or _doc.get("status_data") or {}
            if isinstance(_st, dict) and isinstance(_st.get("data"), dict):
                _st = _st["data"]
            _raw_status_cache[dom] = _st if isinstance(_st, dict) else {}
            _pr = _doc.get("pricing") or _doc.get("pricing_data") or {}
            if not isinstance(_pr, dict) or not isinstance(_pr.get("data"), list):
                _norm_cache[dom] = None
                return None
            _norm_cache[dom] = P.normalize_station(dom, _pr, _st if isinstance(_st, dict) else None)
            return _norm_cache[dom]
        except Exception:
            _norm_cache[dom] = None
            _raw_status_cache.setdefault(dom, {})
            return None

    _pl_doc = _load_json(ROOT / "data" / "ops" / "postlogin-l1-l2-facts.json", {}) or {}
    _pl_map = _pl_doc.get("byDomain") if isinstance(_pl_doc.get("byDomain"), dict) else (_pl_doc.get("stations") if isinstance(_pl_doc.get("stations"), dict) else {})

    def _get_raw_status(dom: str) -> dict[str, Any]:
        if dom in _raw_status_cache:
            return _raw_status_cache[dom]
        _get_canonical_norm(dom)
        return _raw_status_cache.get(dom, {})

    def _honest_pay_for_dom(dom: str, pay_list: list[Any]) -> str:
        return _format_honest_pay_methods(dom, pay_list, _pl_map, _get_raw_status(dom))

    def _reconcile_row_canonical(r: dict[str, Any]) -> None:
        dom = str(r.get("domain") or "").lower()
        norm = _get_canonical_norm(dom)
        ev_st_local = ev_stations_map.get(dom) or {}
        st_row_local = stations_by_dom.get(dom)
        st_topup = float(st_row_local[17]) if (st_row_local and len(st_row_local) > 17 and st_row_local[17] is not None) else None
        raw_st = _get_raw_status(dom)
        enr_local = deep_map.get(dom) or {}
        cts_local = contacts_map.get(dom) or {}

        # Always check closed/internal-only notices across ALL untruncated sources (notice, deep-enrichment, contacts, raw status)
        closed_blob = "\n".join(
            str(x or "")
            for x in (
                r.get("notice"),
                enr_local.get("notice_excerpt"),
                cts_local.get("notice_excerpt"),
                raw_st.get("notice"),
            )
            if x
        )
        is_self_use = bool(
            raw_st.get("self_use_mode_enabled") is True
            or (cts_local.get("business") or {}).get("self_use_or_demo") == "self_use"
        )
        if (_CLOSED_NOTICE_RE.search(closed_blob) or is_self_use) and "仅限内部" not in str(r.get("verifiedNote") or ""):
            old_n = str(r.get("verifiedNote") or "").strip()
            r["verifiedNote"] = "⚠️ 公告声明仅限内部/不开放外部客户" + (f" · {old_n}" if old_n else "")

        # Always enforce conservative USD_FX_CONFLICT scaling — EVEN when raw .json.gz or match_q is missing!
        meta = norm[1] if norm else None
        fx_scaled, tp, orig_tp = _apply_fx_conflict_scaling(r, ev_st_local, meta=meta, st_topup=st_topup)

        if not norm:
            if fx_scaled:
                _scale_row_prices_fallback(r, tp, orig_tp)
            elif r.get("walletRate") is None and tp > 0:
                r["walletRate"] = round(float(tp), 4)
            return

        qs, meta = norm
        if tp <= 0:
            return
        raw_m = str(r.get("rawModel") or "").lower()
        grp = str(r.get("group") or "")
        match_q = None
        match_ag = None
        for q in qs:
            if q.model.lower() == raw_m and q.group == grp:
                match_q = q
                break
        if not match_q:
            for q in qs:
                if q.model.lower() == raw_m:
                    for ag in (q.all_groups or []):
                        if ag.get("group") == grp:
                            match_q = q
                            match_ag = ag
                            break
                if match_q:
                    break
        if not match_q:
            if fx_scaled:
                _scale_row_prices_fallback(r, tp, orig_tp)
            elif r.get("walletRate") is None and tp > 0:
                r["walletRate"] = round(float(tp), 4)
            return

        fx_mul = (tp / orig_tp) if (fx_scaled and orig_tp > 0) else 1.0
        if match_ag is not None:
            ckind = match_ag.get("kind")
            if ckind == "call" and match_ag.get("call") is not None and match_ag["call"] > 0:
                r["kind"] = "call"
                r["callCny"] = round(float(match_ag["call"]) * tp, 6)
                r["inCny"] = None
                r["outCny"] = None
                r["walletRate"] = round(float(tp), 4)
            elif ckind == "token" and match_ag.get("in") is not None and match_ag["in"] > 0:
                r["kind"] = "token"
                r["callCny"] = None
                r["inCny"] = round(float(match_ag["in"]) * tp, 4)
                r["outCny"] = round(float(match_ag["out"]) * tp, 4) if match_ag.get("out") is not None else None
                if match_ag.get("cache") is not None:
                    r["cacheCny"] = round(float(match_ag["cache"]) * tp, 4)
                r["walletRate"] = round(float(tp), 4)
            elif fx_scaled:
                _scale_row_prices_fallback(r, tp, orig_tp)
        else:
            if match_q.kind == "call" and match_q.call_cny is not None and match_q.call_cny > 0:
                r["kind"] = "call"
                r["callCny"] = round(float(match_q.call_cny) * fx_mul, 6)
                r["inCny"] = None
                r["outCny"] = None
                r["walletRate"] = round(float(tp), 4)
            elif match_q.kind == "token" and match_q.input_cny is not None and match_q.input_cny > 0:
                r["kind"] = "token"
                r["callCny"] = None
                r["inCny"] = round(float(match_q.input_cny) * fx_mul, 4)
                r["outCny"] = round(float(match_q.output_cny) * fx_mul, 4) if match_q.output_cny is not None else None
                if match_q.cache_cny is not None:
                    r["cacheCny"] = round(float(match_q.cache_cny) * fx_mul, 4)
                r["walletRate"] = round(float(tp), 4)
            elif fx_scaled:
                _scale_row_prices_fallback(r, tp, orig_tp)

    # 3. Compile all SOP runs into `_internal_snap/procurement-catalog.json` (plus active market backfill!)
    print(f"[3/4] Compiling {len(TRACK_DEFS)} SOP projects into `_internal_snap/procurement-catalog.json`...", flush=True)
    # Read-only redacted projection from relay-vault-live.db (booleans ONLY — never reads passwords/keys/tokens/emails!)
    live_vault_proj: dict[str, dict[str, bool]] = {}
    if LIVE_VAULT_DB.exists():
        try:
            _vcon = sqlite3.connect(f"file:{LIVE_VAULT_DB}?mode=ro", uri=True)
            for _row in _vcon.execute(
                "SELECT lower(domain), status, (api_key IS NOT NULL AND api_key != ''), "
                "(access_token IS NOT NULL AND access_token != ''), quota_info FROM stations "
                "WHERE status = 'LOGGED_IN' OR (api_key IS NOT NULL AND api_key != '')"
            ):
                _dom = str(_row[0] or "").strip().lower()
                if not _dom:
                    continue
                _has_bal = False
                _qi = str(_row[4] or "")
                if _qi:
                    try:
                        _qj = json.loads(_qi)
                        if isinstance(_qj, dict) and float(_qj.get("quota") or 0) >= 5000:
                            _has_bal = True
                    except Exception:
                        pass
                live_vault_proj[_dom] = {
                    "logged_in": (_row[1] == "LOGGED_IN") or bool(_row[2]) or bool(_row[3]),
                    "has_key": bool(_row[2]),
                    "has_balance": _has_bal,
                }
            _vcon.close()
            print(f"  -> Loaded read-only redacted vault projection: {len(live_vault_proj)} active accounts (0 secrets read).", flush=True)
        except Exception as _ve:
            print(f"  -> WARN: Failed to read live vault projection: {_ve}", flush=True)

    stations_snap_list = (_load_json(SNAP_DIR / "stations.json", {}) or {}).get("rows") or []
    stations_by_dom = {
        str(r[0]).strip().lower(): r
        for r in stations_snap_list
        if isinstance(r, list) and len(r) > 5 and r[0]
    }
    _ev_doc = _load_json(SNAP_DIR / "evidence-stations.json", {}) or {}
    _ev_raw_map = _ev_doc.get("s") if isinstance(_ev_doc.get("s"), dict) else (_ev_doc.get("stations") or {})
    ev_stations_map: dict[str, dict[str, Any]] = {}
    for _edom, _eval in (_ev_raw_map.items() if isinstance(_ev_raw_map, dict) else ()):
        if isinstance(_eval, dict):
            ev_stations_map[str(_edom).strip().lower()] = _eval
        elif isinstance(_eval, list):
            _rf_mask = int(_eval[8]) if len(_eval) > 8 and isinstance(_eval[8], int) else 0
            ev_stations_map[str(_edom).strip().lower()] = {
                "minTopupCny": _eval[0] if len(_eval) > 0 else None,
                "rateFlag": _eval[5] if len(_eval) > 5 else "",
                "rateExtracted": _eval[6] if len(_eval) > 6 else None,
                "emailVerify": bool(_rf_mask & 4),
                "turnstile": bool(_rf_mask & 8),
                "payMethods": _eval[9] if len(_eval) > 9 and isinstance(_eval[9], list) else [],
                "contactBadges": _eval[20] if len(_eval) > 20 and isinstance(_eval[20], list) else [],
            }
    public_tel_map = (_load_json(SNAP_DIR / "public-telemetry.json", {}) or {}).get("byDomain") or {}
    # Inverted index: slug -> [(domain, tel_entry, model_perf)] avoids 52 x 5,761 full scans
    tel_by_slug: dict[str, list[tuple[str, dict[str, Any], dict[str, Any]]]] = {}
    for _tdom, _tentry in public_tel_map.items():
        if not isinstance(_tentry, dict):
            continue
        _pbm = _tentry.get("perfByModel")
        if not isinstance(_pbm, dict):
            continue
        for _mslug, _mperf in _pbm.items():
            if isinstance(_mperf, dict) and float(_mperf.get("sr") or 0.0) > 0.0:
                tel_by_slug.setdefault(str(_mslug), []).append((str(_tdom), _tentry, _mperf))

    # Canonical shard index for explicit uncensored image tracks without legacy runs/ directories
    _unc_ban_re = re.compile(r"破限.{0,8}封号|封号.{0,8}破限", re.I)
    _models_snap_rows = (_load_json(SNAP_DIR / "models.json", {}) or {}).get("rows") or []
    _site_quote_shards_cache: list[dict[str, Any]] | None = None

    def _collect_uncensored_shard_rows(tdef_local: dict[str, Any]) -> list[dict[str, Any]]:
        nonlocal _site_quote_shards_cache
        pat = tdef_local.get("pattern")
        excl = tdef_local.get("exclude")
        if pat is None or not _models_snap_rows:
            return []
        matched_idx_meta: dict[int, tuple[str, str]] = {}
        for _midx, _mrow in enumerate(_models_snap_rows):
            if not isinstance(_mrow, list) or len(_mrow) < 2:
                continue
            _mslug = str(_mrow[0] or "")
            _mcanon = str(_mrow[1] or "")
            _blob = f"{_mslug} {_mcanon}"
            if not pat.search(_blob):
                continue
            if excl is not None and excl.search(_blob):
                continue
            if not _SD55_UNC_RE.search(_blob) or _unc_ban_re.search(_blob):
                continue
            matched_idx_meta[_midx] = (_mslug, _mcanon)
        if not matched_idx_meta:
            return []
        if _site_quote_shards_cache is None:
            _site_quote_shards_cache = []
            for _sp in sorted(SNAP_DIR.glob("site-quotes-*.json")):
                _sdoc = _load_json(_sp, {}) or {}
                _by = _sdoc.get("byDomain")
                if isinstance(_by, dict):
                    _site_quote_shards_cache.append(_by)

        best_by_dom: dict[str, tuple[float, float, dict[str, Any]]] = {}
        for _by in _site_quote_shards_cache:
            for _dom, _qlist in _by.items():
                _dl = str(_dom or "").strip().lower()
                if not _dl or _dl == "agentied.top":
                    continue
                _st_r = stations_by_dom.get(_dl)
                if not _st_r or str(_st_r[5] or "active") != "active" or (int(_st_r[6] or 0) & 1) != 0:
                    continue
                if not isinstance(_qlist, list):
                    continue
                for _qt in _qlist:
                    if not isinstance(_qt, list) or len(_qt) < 12 or _qt[0] not in matched_idx_meta:
                        continue
                    if int(_qt[11] or 0) == 1 or int(_qt[3] or 0) == 2:
                        continue
                    _grp = str(_qt[1] or "default")
                    _raw_name = matched_idx_meta[_qt[0]][1] or matched_idx_meta[_qt[0]][0]
                    if is_wholesale_trap(_grp, _raw_name):
                        continue
                    _kind = "call" if int(_qt[4] or 0) == 1 else "token"
                    _in_v = float(_qt[5]) if _qt[5] is not None else None
                    _out_v = float(_qt[6]) if _qt[6] is not None else None
                    _cache_v = float(_qt[7]) if _qt[7] is not None else None
                    _call_v = float(_qt[8]) if _qt[8] is not None else None
                    if _kind == "call" and (_call_v is None or _call_v <= 0):
                        continue
                    if _kind == "token" and (_in_v is None or _in_v <= 0):
                        continue
                    _metric = _call_v if _kind == "call" else _in_v
                    assert _metric is not None
                    _score = float(_st_r[3] or 0.0)
                    _prev = best_by_dom.get(_dl)
                    if _prev and (float(_metric), -_score) >= (_prev[0], _prev[1]):
                        continue
                    _ev_st = ev_stations_map.get(_dl) or {}
                    _cts = contacts_map.get(_dl) or {}
                    _enr = deep_map.get(_dl) or {}
                    _contact_str = _format_contacts(_cts)
                    if not _contact_str and _ev_st.get("contactBadges"):
                        _contact_str = " · ".join(str(b) for b in _ev_st["contactBadges"])
                    _rf = str(_ev_st.get("rateFlag") or "")
                    _rg = "L-A" if _rf == "VERIFIED" else ("L-B" if _rf == "MULTI_SOURCE" else ("L-C" if _rf in ("CLAIMED", "NOTICE_EXPLICIT_RATE") else "L-D"))
                    _lv = live_vault_proj.get(_dl)
                    best_by_dom[_dl] = (
                        float(_metric),
                        -_score,
                        {
                            "domain": _dl,
                            "rank": 0,
                            "score": round(_score, 1),
                            "tier": "活跃扩展候选",
                            "kind": _kind,
                            "group": _grp,
                            "rawModel": _raw_name,
                            "callCny": round(_call_v, 6) if _call_v is not None else None,
                            "inCny": round(_in_v, 4) if _in_v is not None else None,
                            "outCny": round(_out_v, 4) if _out_v is not None else None,
                            "cacheCny": round(_cache_v, 4) if _cache_v is not None else None,
                            "rateGrade": _rg,
                            "walletRate": float(_st_r[17]) if _st_r[17] is not None else None,
                            "loggedIn": bool(_lv and _lv["logged_in"]),
                            "modelMissingPostLogin": False,
                            "testKeyReady": bool(_lv and _lv["has_key"]),
                            "testKeyGroup": "",
                            "shotsCaptured": 0,
                            "verifiedNote": "无审查全库收录（待实拍像素与内容边界核验）",
                            "uptime30d": round(float(_st_r[8]), 2) if _st_r[8] is not None else None,
                            "medianMs": int(round(float(_st_r[9]))) if len(_st_r) > 9 and _st_r[9] is not None else None,
                            "domainAgeDays": int(_st_r[13]) if len(_st_r) > 13 and _st_r[13] is not None else None,
                            "modelCount": int(_st_r[22]) if len(_st_r) > 22 and _st_r[22] is not None else None,
                            "trafficRank": int(_st_r[12]) if len(_st_r) > 12 and _st_r[12] is not None else None,
                            "clusterId": str(_st_r[37] or "independent") if len(_st_r) > 37 else "independent",
                            "onboardingGate": "TURNSTILE" if _ev_st.get("turnstile") else ("EMAIL_CODE" if _ev_st.get("emailVerify") else "AUTO"),
                            "minTopupCny": float(_ev_st["minTopupCny"]) if _ev_st.get("minTopupCny") is not None else None,
                            "payMethods": _honest_pay_for_dom(_dl, _ev_st.get("payMethods") or []),
                            "contact": _contact_str,
                            "notice": re.sub(r"\s+", " ", str(_enr.get("notice_excerpt") or _cts.get("notice_excerpt") or "").strip())[:110],
                        },
                    )
        return [x[2] for x in sorted(best_by_dom.values(), key=lambda t: (t[0], t[1]))]

    _unc_re = re.compile(r"uncensor|nsfw|无限制|无审查|成人|破甲", re.I)
    _aux_re = re.compile(r"(?:layers|async|beta|preview|test)$", re.I)
    now_iso = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    projects_out: list[dict[str, Any]] = []

    for tdef in TRACK_DEFS:
        slug = tdef["modelSlug"]
        run_dir = RUNS_ROOT / tdef["runId"]
        cand_doc = _load_json(run_dir / "stage-1" / "candidate-list.json", {}) or {}
        cands = cand_doc.get("candidates") or []
        traps: list[dict[str, str]] = list(tdef.get("base_traps") or [])
        seen_trap_doms = {t["domain"] for t in traps}

        rows_all: list[dict[str, Any]] = []
        if tdef.get("uncensored_mode") is True and not cands:
            rows_all.extend(_collect_uncensored_shard_rows(tdef))
        for rank_idx, c in enumerate(cands, start=1):
            dom = str(c.get("domain") or "").strip().lower()
            if not dom:
                continue
            sq_map = c.get("selected_quotes") or {}
            sq = sq_map.get(slug) or (next(iter(sq_map.values())) if sq_map else {})
            kind = "token" if str(sq.get("kind") or "") == "token" else "call"
            if tdef["category"] == "text":
                kind = "token"

            call_cny = float(sq["call_cny"]) if sq.get("call_cny") is not None else None
            in_cny = float(sq["input_cny"]) if sq.get("input_cny") is not None else None
            out_cny = float(sq["output_cny"]) if sq.get("output_cny") is not None else None
            cache_cny = float(sq["cache_read_cny"]) if sq.get("cache_read_cny") is not None else None
            grp = str(sq.get("group_name") or "default")
            raw_model = str(sq.get("raw_model_name") or slug)
            if is_wholesale_trap(grp, raw_model) or not _matches_track_model(tdef, raw_model):
                clean_q = _pick_clean_canonical_quote(tdef, _get_canonical_norm(dom))
                if not clean_q:
                    continue
                kind = clean_q["kind"]
                grp = clean_q["group"]
                raw_model = clean_q["rawModel"]
                call_cny = clean_q["callCny"]
                in_cny = clean_q["inCny"]
                out_cny = clean_q["outCny"]
                cache_cny = clean_q["cacheCny"]

            dd = _load_json(run_dir / "stage-2" / f"dd-{dom}.json", {}) or {}
            pack = _load_json(run_dir / "stage-2.5" / dom / "post-login-pack.json", {}) or {}
            acct = pack.get("account") or {}
            wallet = pack.get("console_wallet") or {}
            c_pricing = pack.get("console_pricing") or {}
            c_tokens = pack.get("console_tokens") or {}
            shots = pack.get("screenshots") or {}

            pack_logged_in = acct.get("status") == "logged_in"
            lv = live_vault_proj.get(dom)
            logged_in = bool(pack_logged_in or (lv and lv["logged_in"]))
            wallet_rate = (
                float(wallet["topup_exchange_rate_cny_per_usd"])
                if wallet.get("topup_exchange_rate_cny_per_usd") is not None
                else None
            )
            model_missing_post_login = False
            verified_note = ""

            for tm in c_pricing.get("target_models_logged_in") or []:
                if not isinstance(tm, dict):
                    continue
                if tm.get("slug") and tm.get("slug") != slug and tdef["category"] != "text":
                    continue
                if tm.get("logged_in_verified"):
                    tm_grp = str(tm.get("logged_in_group_name") or grp)
                    tm_rm = str(tm.get("logged_in_raw_model_name") or raw_model)
                    if is_wholesale_trap(tm_grp, tm_rm) or not _matches_track_model(tdef, tm_rm):
                        continue
                    v_in = tm.get("logged_in_input_cny")
                    v_out = tm.get("logged_in_output_cny")
                    v_kind = tm.get("logged_in_kind") or kind
                    verified_note = str(tm.get("diff_note") or "")
                    if tm.get("logged_in_group_name"):
                        grp = str(tm["logged_in_group_name"])
                    if tm.get("logged_in_raw_model_name"):
                        raw_model = str(tm["logged_in_raw_model_name"])
                    # Check if post-login revealed a significant upward trap (>45% higher than pre-login quote)
                    pre_ref = call_cny if kind == "call" else in_cny
                    if pre_ref and v_in and float(v_in) > float(pre_ref) * 1.45 and dom not in seen_trap_doms:
                        seen_trap_doms.add(dom)
                        traps.append(
                            {
                                "domain": dom,
                                "surfaceQuote": f"公开快照 ¥{pre_ref}",
                                "realFinding": f"登录实核汇率 {wallet_rate or '?'} / 分组实算价为 ¥{v_in}",
                                "action": "已按登录实算价重排，严禁按表面低价盲采",
                            }
                        )
                    if v_kind == "call" and v_in is not None:
                        kind = "call"
                        call_cny = float(v_in)
                    elif v_kind == "token" and v_in is not None:
                        kind = "token"
                        in_cny = float(v_in)
                        if v_out is not None:
                            out_cny = float(v_out)
                    break
                elif pack_logged_in:
                    model_missing_post_login = True
                    verified_note = str(tm.get("diff_note") or "登录态未见该型号")
                    if dom not in seen_trap_doms:
                        seen_trap_doms.add(dom)
                        pre_ref = call_cny if kind == "call" else in_cny
                        traps.append(
                            {
                                "domain": dom,
                                "surfaceQuote": f"公开快照 ¥{pre_ref}",
                                "realFinding": "登录后后台 /api/pricing 查无此可用模型（已下架或仅限内部组）",
                                "action": "自动标记 trap_rejected 淘汰",
                            }
                        )

            shots_captured = sum(
                1 for s in shots.values() if isinstance(s, dict) and s.get("status") == "captured"
            )
            cts = contacts_map.get(dom) or {}
            enr = deep_map.get(dom) or {}
            contact_str = _format_contacts(cts)
            if not contact_str and c.get("contact_badges"):
                contact_str = " · ".join(str(b) for b in c["contact_badges"])

            if wallet.get("pay_methods_observed"):
                pay_obs = [
                    str(p).strip()
                    for p in wallet["pay_methods_observed"]
                    if str(p or "").strip() and str(p).strip() not in _FAKE_PAY_PLACEHOLDERS
                ]
                pay_str = ", ".join(pay_obs) if pay_obs else "支付待核"
            else:
                pay_list = (dd.get("commercial") or {}).get("pay_methods") or c.get("pay_methods") or []
                pay_str = _honest_pay_for_dom(dom, pay_list)
            min_topup = (
                wallet.get("min_topup_cny")
                if wallet.get("min_topup_cny") is not None
                else c.get("min_topup_cny")
            )
            gate = str((dd.get("onboarding") or {}).get("registration_gate") or c.get("registration_gate") or "AUTO")
            ev_flag = str((ev_stations_map.get(dom) or {}).get("rateFlag") or "")
            if ev_flag == "VERIFIED":
                rate_grade = "L-A"
            elif pack_logged_in and wallet_rate is not None:
                # Login status-page read is backend-stated rate (L-B), NEVER verified topup (L-A)
                rate_grade = "L-B"
            else:
                raw_rg = str(c.get("rate_grade") or "L-B")
                rate_grade = "L-B" if raw_rg == "L-A" else raw_rg

            if model_missing_post_login:
                tier = "登录后已下架"
            elif pack_logged_in:
                tier = "后台已登核价"
            elif rate_grade == "L-A":
                tier = "实付已核入围"
            else:
                tier = "候选池入围"

            if not verified_note and not pack_logged_in and lv and lv["logged_in"]:
                verified_note = (
                    "密码库已有号+余额（可零成本直测）"
                    if lv["has_balance"]
                    else ("密码库已有号+Key（待同组核价）" if lv["has_key"] else "密码库已登录（待同组核价）")
                )

            notice = str(enr.get("notice_excerpt") or cts.get("notice_excerpt") or c.get("notice_excerpt") or "").strip()
            notice = re.sub(r"\s+", " ", notice)[:110]

            rows_all.append(
                {
                    "domain": dom,
                    "rank": rank_idx,
                    "score": round(float(c.get("total_score") or 0.0), 1),
                    "tier": tier,
                    "kind": kind,
                    "group": grp,
                    "rawModel": raw_model,
                    "callCny": round(call_cny, 6) if call_cny is not None else None,
                    "inCny": round(in_cny, 4) if in_cny is not None else None,
                    "outCny": round(out_cny, 4) if out_cny is not None else None,
                    "cacheCny": round(cache_cny, 4) if cache_cny is not None else None,
                    "rateGrade": rate_grade,
                    "walletRate": wallet_rate,
                    "loggedIn": logged_in,
                    "modelMissingPostLogin": model_missing_post_login,
                    "testKeyReady": bool(c_tokens.get("test_key_created") or (lv and lv["has_key"])),
                    "testKeyGroup": str(c_tokens.get("key_group") or ""),
                    "shotsCaptured": shots_captured,
                    "verifiedNote": verified_note,
                    "uptime30d": round(float(c["uptime30d"]), 2) if c.get("uptime30d") is not None else None,
                    "medianMs": int(round(float(c["median_ms"]))) if c.get("median_ms") is not None else None,
                    "domainAgeDays": int(c["domain_age_days"]) if c.get("domain_age_days") is not None else None,
                    "modelCount": int(c["model_count"]) if c.get("model_count") is not None else None,
                    "trafficRank": int(c["traffic_rank"]) if c.get("traffic_rank") is not None else None,
                    "clusterId": str(c.get("cluster_id") or "independent"),
                    "onboardingGate": gate,
                    "minTopupCny": float(min_topup) if min_topup is not None else None,
                    "payMethods": pay_str,
                    "contact": contact_str,
                    "notice": notice,
                }
            )

        # Backfill active non-flagged suppliers from _internal_snap/market-<slug>.json up to MAX_ROWS_PER_PROJECT
        seen_doms_in_proj = {r["domain"] for r in rows_all}
        if len(rows_all) < MAX_ROWS_PER_PROJECT and stations_snap_list:
            mq_doc = _load_json(SNAP_DIR / f"market-{slug}.json", {}) or {}
            em_doc = _load_json(SNAP_DIR / f"evidence-m-{slug}.json", {}) or {}
            elim_doc = _load_json(run_dir / "stage-1" / "eliminated-list.json", {}) or {}
            elim_reason_map: dict[str, list[str]] = {}
            for _rk, _rlist in (elim_doc.get("by_reason") or {}).items():
                if isinstance(_rlist, list):
                    for _rd in _rlist:
                        if isinstance(_rd, str):
                            elim_reason_map.setdefault(_rd.lower(), []).append(_rk)

            best_ext_by_dom: dict[str, tuple[int, float, float, dict[str, Any]]] = {}
            skipped_mismatch_doms: list[tuple[float, str, list[Any]]] = []
            seen_skipped_doms: set[str] = set()
            for tup in mq_doc.get("rows") or []:
                if not isinstance(tup, list) or len(tup) < 12:
                    continue
                s_idx = tup[0]
                if not isinstance(s_idx, int) or s_idx < 0 or s_idx >= len(stations_snap_list):
                    continue
                st_row = stations_snap_list[s_idx]
                if not isinstance(st_row, list) or len(st_row) < 18:
                    continue
                dom = str(st_row[0] or "").strip().lower()
                if not dom or dom in seen_doms_in_proj:
                    continue
                st_status = str(st_row[5] or "active")
                st_flags = int(st_row[6] or 0)
                if st_status != "active" or (st_flags & 1) != 0:
                    continue
                lane_num = int(tup[3] or 0)
                is_free = int(tup[11] or 0)
                if is_free == 1 or lane_num == 2:
                    continue

                ext_grp = str(tup[1] or "default")
                if is_wholesale_trap(ext_grp):
                    continue

                ext_kind = "call" if int(tup[4] or 0) == 1 else "token"
                if tdef["category"] == "text" and ext_kind != "token":
                    continue
                e_in = float(tup[5]) if tup[5] is not None else None
                e_out = float(tup[6]) if tup[6] is not None else None
                e_cache = float(tup[7]) if tup[7] is not None else None
                e_call = float(tup[8]) if tup[8] is not None else None
                e_wr = float(st_row[17]) if st_row[17] is not None else None
                raw_mn = str((em_doc.get(dom) or [slug])[0] if isinstance(em_doc.get(dom), list) and em_doc.get(dom) else slug)

                if is_wholesale_trap(ext_grp, raw_mn) or not _matches_track_model(tdef, raw_mn):
                    if dom not in seen_skipped_doms:
                        seen_skipped_doms.add(dom)
                        skipped_mismatch_doms.append((float(st_row[3] or 0.0), dom, st_row))
                    continue

                unit_metric = e_call if ext_kind == "call" else e_in
                if unit_metric is None or unit_metric <= 0:
                    continue

                st_score = float(st_row[3] or 0.0)
                pref_kind = 0 if (tdef["category"] == "text" or ext_kind == "call") else 1
                cand_key = (pref_kind, float(unit_metric), -st_score)
                prev_ext = best_ext_by_dom.get(dom)
                if prev_ext and cand_key >= prev_ext[:3]:
                    continue

                ev_st = ev_stations_map.get(dom) or {}
                cts = contacts_map.get(dom) or {}
                enr = deep_map.get(dom) or {}
                contact_str = _format_contacts(cts)
                if not contact_str and ev_st.get("contactBadges"):
                    contact_str = " · ".join(str(b) for b in ev_st["contactBadges"])
                rf_val = str(ev_st.get("rateFlag") or "")
                rg = "L-A" if rf_val == "VERIFIED" else ("L-B" if rf_val == "MULTI_SOURCE" else ("L-C" if rf_val in ("CLAIMED", "NOTICE_EXPLICIT_RATE") else "L-D"))
                reasons_list = elim_reason_map.get(dom) or []
                reason_note = f"扩展全库备选（SOP筛除项: {','.join(reasons_list[:2])}）" if reasons_list else "扩展全库活跃候选（待登录复核）"
                gate_ext = "TURNSTILE" if ev_st.get("turnstile") else ("EMAIL_CODE" if ev_st.get("emailVerify") else "AUTO")
                notice_ext = re.sub(r"\s+", " ", str(enr.get("notice_excerpt") or cts.get("notice_excerpt") or "").strip())[:110]

                lv_ext = live_vault_proj.get(dom)
                ext_logged_in = bool(lv_ext and lv_ext["logged_in"])
                ext_has_key = bool(lv_ext and lv_ext["has_key"])
                if ext_logged_in:
                    v_tag = "密码库有号+余额" if (lv_ext and lv_ext["has_balance"]) else ("密码库有号+Key" if ext_has_key else "密码库已登录")
                    reason_note = f"{v_tag} · {reason_note}"

                best_ext_by_dom[dom] = (
                    cand_key[0],
                    cand_key[1],
                    cand_key[2],
                    {
                        "domain": dom,
                        "rank": 0,
                        "score": round(st_score, 1),
                        "tier": "活跃扩展候选",
                        "kind": ext_kind,
                        "group": ext_grp,
                        "rawModel": raw_mn,
                        "callCny": round(e_call, 6) if e_call is not None else None,
                        "inCny": round(e_in, 4) if e_in is not None else None,
                        "outCny": round(e_out, 4) if e_out is not None else None,
                        "cacheCny": round(e_cache, 4) if e_cache is not None else None,
                        "rateGrade": rg,
                        "walletRate": e_wr,
                        "loggedIn": ext_logged_in,
                        "modelMissingPostLogin": False,
                        "testKeyReady": ext_has_key,
                        "testKeyGroup": "",
                        "shotsCaptured": 0,
                        "verifiedNote": reason_note,
                        "uptime30d": round(float(st_row[8]), 2) if st_row[8] is not None else None,
                        "medianMs": int(round(float(st_row[9]))) if len(st_row) > 9 and st_row[9] is not None else None,
                        "domainAgeDays": int(st_row[13]) if len(st_row) > 13 and st_row[13] is not None else None,
                        "modelCount": int(st_row[22]) if len(st_row) > 22 and st_row[22] is not None else None,
                        "trafficRank": int(st_row[12]) if len(st_row) > 12 and st_row[12] is not None else None,
                        "clusterId": str(st_row[37] or "independent") if len(st_row) > 37 else "independent",
                        "onboardingGate": gate_ext,
                        "minTopupCny": float(ev_st["minTopupCny"]) if ev_st.get("minTopupCny") is not None else None,
                        "payMethods": "",
                        "contact": contact_str,
                        "notice": notice_ext,
                    },
                )

            need_cnt = MAX_ROWS_PER_PROJECT - len(rows_all)
            # Only unzip canonical raw files for mismatched mq_doc stations when clean rows don't fill MAX_ROWS_PER_PROJECT
            if len(best_ext_by_dom) < need_cnt and skipped_mismatch_doms:
                skipped_mismatch_doms.sort(key=lambda x: -x[0])
                for st_score, dom, st_row in skipped_mismatch_doms[: max(need_cnt * 2, 120)]:
                    if dom in best_ext_by_dom or dom in seen_doms_in_proj:
                        continue
                    clean_q = _pick_clean_canonical_quote(tdef, _get_canonical_norm(dom))
                    if not clean_q:
                        continue
                    unit_metric = clean_q["callCny"] if clean_q["kind"] == "call" else clean_q["inCny"]
                    if unit_metric is None or unit_metric <= 0:
                        continue
                    pref_kind = 0 if (tdef["category"] == "text" or clean_q["kind"] == "call") else 1
                    ev_st = ev_stations_map.get(dom) or {}
                    cts = contacts_map.get(dom) or {}
                    enr = deep_map.get(dom) or {}
                    contact_str = _format_contacts(cts)
                    if not contact_str and ev_st.get("contactBadges"):
                        contact_str = " · ".join(str(b) for b in ev_st["contactBadges"])
                    rf_val = str(ev_st.get("rateFlag") or "")
                    rg = "L-A" if rf_val == "VERIFIED" else ("L-B" if rf_val == "MULTI_SOURCE" else ("L-C" if rf_val in ("CLAIMED", "NOTICE_EXPLICIT_RATE") else "L-D"))
                    reasons_list = elim_reason_map.get(dom) or []
                    reason_note = f"扩展全库备选（SOP筛除项: {','.join(reasons_list[:2])}）" if reasons_list else "扩展全库活跃候选（待登录复核）"
                    gate_ext = "TURNSTILE" if ev_st.get("turnstile") else ("EMAIL_CODE" if ev_st.get("emailVerify") else "AUTO")
                    notice_ext = re.sub(r"\s+", " ", str(enr.get("notice_excerpt") or cts.get("notice_excerpt") or "").strip())[:110]
                    lv_ext = live_vault_proj.get(dom)
                    ext_logged_in = bool(lv_ext and lv_ext["logged_in"])
                    ext_has_key = bool(lv_ext and lv_ext["has_key"])
                    if ext_logged_in:
                        v_tag = "密码库有号+余额" if (lv_ext and lv_ext["has_balance"]) else ("密码库有号+Key" if ext_has_key else "密码库已登录")
                        reason_note = f"{v_tag} · {reason_note}"
                    best_ext_by_dom[dom] = (
                        pref_kind,
                        float(unit_metric),
                        -st_score,
                        {
                            "domain": dom,
                            "rank": 0,
                            "score": round(st_score, 1),
                            "tier": "活跃扩展候选",
                            "kind": clean_q["kind"],
                            "group": clean_q["group"],
                            "rawModel": clean_q["rawModel"],
                            "callCny": clean_q["callCny"],
                            "inCny": clean_q["inCny"],
                            "outCny": clean_q["outCny"],
                            "cacheCny": clean_q["cacheCny"],
                            "rateGrade": rg,
                            "walletRate": clean_q["walletRate"],
                            "loggedIn": ext_logged_in,
                            "modelMissingPostLogin": False,
                            "testKeyReady": ext_has_key,
                            "testKeyGroup": "",
                            "shotsCaptured": 0,
                            "verifiedNote": reason_note,
                            "uptime30d": round(float(st_row[8]), 2) if st_row[8] is not None else None,
                            "medianMs": int(round(float(st_row[9]))) if len(st_row) > 9 and st_row[9] is not None else None,
                            "domainAgeDays": int(st_row[13]) if len(st_row) > 13 and st_row[13] is not None else None,
                            "modelCount": int(st_row[22]) if len(st_row) > 22 and st_row[22] is not None else None,
                            "trafficRank": int(st_row[12]) if len(st_row) > 12 and st_row[12] is not None else None,
                            "clusterId": str(st_row[37] or "independent") if len(st_row) > 37 else "independent",
                            "onboardingGate": gate_ext,
                            "minTopupCny": float(ev_st["minTopupCny"]) if ev_st.get("minTopupCny") is not None else None,
                            "payMethods": "",
                            "contact": contact_str,
                            "notice": notice_ext,
                        },
                    )

            ext_sorted = sorted(best_ext_by_dom.values(), key=lambda x: (x[0], x[1], x[2]))
            for _, _, _, ext_row in ext_sorted[:need_cnt]:
                ev_st = ev_stations_map.get(ext_row["domain"]) or {}
                ext_row["payMethods"] = _honest_pay_for_dom(ext_row["domain"], ev_st.get("payMethods") or [])
                rows_all.append(ext_row)
                seen_doms_in_proj.add(ext_row["domain"])

        # Incremental discovery from public-telemetry.json via pre-built slug inverted index
        for tel_dom, tel_entry, mperf in tel_by_slug.get(slug, ()):
            if tel_dom in seen_doms_in_proj or tel_dom == "agentied.top":
                continue
            st_row = stations_by_dom.get(tel_dom)
            if st_row and (str(st_row[5] or "active") != "active" or (int(st_row[6] or 0) & 1) != 0):
                continue
            norm_pair = _get_canonical_norm(tel_dom)
            if not norm_pair:
                continue
            best_clean = _pick_clean_canonical_quote(tdef, norm_pair)
            if not best_clean:
                continue
            if tdef["category"] != "text" and best_clean["kind"] != "call":
                continue
            if tdef["category"] == "image" and (best_clean["callCny"] or 0.0) < 0.02:
                continue
            ev_st = ev_stations_map.get(tel_dom) or {}
            cts = contacts_map.get(tel_dom) or {}
            enr = deep_map.get(tel_dom) or {}
            contact_str = _format_contacts(cts)
            if not contact_str and ev_st.get("contactBadges"):
                contact_str = " · ".join(str(b) for b in ev_st["contactBadges"])
            pay_list = ev_st.get("payMethods") or []
            pay_str = _honest_pay_for_dom(tel_dom, pay_list)
            rf_val = str(ev_st.get("rateFlag") or "")
            rg = "L-A" if rf_val == "VERIFIED" else ("L-B" if rf_val == "MULTI_SOURCE" else ("L-C" if rf_val in ("CLAIMED", "NOTICE_EXPLICIT_RATE") else "L-D"))
            gate_inc = "TURNSTILE" if ev_st.get("turnstile") else ("EMAIL_CODE" if ev_st.get("emailVerify") else "AUTO")
            notice_inc = re.sub(r"\s+", " ", str(enr.get("notice_excerpt") or cts.get("notice_excerpt") or "").strip())[:110]
            lv_inc = live_vault_proj.get(tel_dom)
            inc_logged = bool(lv_inc and lv_inc["logged_in"])
            inc_key = bool(lv_inc and lv_inc["has_key"])
            sr_val = round(float(mperf.get("sr") or 0.0), 2)
            req_val = int(mperf.get("reqs") or 0)
            lat_s = round(float(mperf["latMs"]) / 1000.0, 1) if mperf.get("latMs") else None
            wk_tok = tel_entry.get("weekTokens")
            day_b = round(float(wk_tok) / 7.0 / 1e9, 1) if isinstance(wk_tok, (int, float)) and wk_tok > 0 else None
            inc_bits = [f"24h实况 {sr_val}%"]
            if req_val > 0:
                inc_bits.append(f"{req_val}次")
            if lat_s:
                inc_bits.append(f"{lat_s}s")
            if day_b is not None:
                inc_bits.append(f"日吞吐{day_b}B")
            if isinstance(tel_entry.get("annCount"), int):
                inc_bits.append(f"公告{tel_entry['annCount']}条")
            inc_note = "实况增量入围（" + " · ".join(inc_bits) + " · 待Gate2核充值页）"
            rows_all.append(
                {
                    "domain": tel_dom,
                    "rank": 0,
                    "score": round(float(st_row[3] or 0.0), 1) if st_row else 60.0,
                    "tier": "实况增量入围",
                    "kind": best_clean["kind"],
                    "group": best_clean["group"],
                    "rawModel": best_clean["rawModel"],
                    "callCny": best_clean["callCny"],
                    "inCny": best_clean["inCny"],
                    "outCny": best_clean["outCny"],
                    "cacheCny": best_clean["cacheCny"],
                    "rateGrade": rg,
                    "walletRate": best_clean["walletRate"],
                    "loggedIn": inc_logged,
                    "modelMissingPostLogin": False,
                    "testKeyReady": inc_key,
                    "testKeyGroup": "",
                    "shotsCaptured": 0,
                    "verifiedNote": inc_note,
                    "uptime30d": round(float(st_row[8]), 2) if st_row and st_row[8] is not None else None,
                    "medianMs": int(round(float(st_row[9]))) if st_row and len(st_row) > 9 and st_row[9] is not None else None,
                    "domainAgeDays": int(st_row[13]) if st_row and len(st_row) > 13 and st_row[13] is not None else None,
                    "modelCount": int(st_row[22]) if st_row and len(st_row) > 22 and st_row[22] is not None else None,
                    "trafficRank": int(st_row[12]) if st_row and len(st_row) > 12 and st_row[12] is not None else None,
                    "clusterId": str(st_row[37] or "independent") if st_row and len(st_row) > 37 else "independent",
                    "onboardingGate": gate_inc,
                    "minTopupCny": float(ev_st["minTopupCny"]) if ev_st.get("minTopupCny") is not None else None,
                    "payMethods": pay_str,
                    "contact": contact_str,
                    "notice": notice_inc,
                }
            )
            seen_doms_in_proj.add(tel_dom)

        # SOP v2.0: Keep Stage 2.5 verified + live-telemetry incremental winners + top SOP & extended candidates
        def _live_model_sr(dom_s: str) -> float | None:
            te = public_tel_map.get(dom_s)
            if not isinstance(te, dict):
                return None
            mp = (te.get("perfByModel") or {}).get(slug)
            if isinstance(mp, dict) and mp.get("sr") is not None:
                return float(mp["sr"])
            return None

        # Final safety gate: enforce zero self-domain, zero empty/broken pricing, zero trap groups, zero sibling mismatches, zero fake L-A, and canonical FX reconciliation
        cleaned_rows: list[dict[str, Any]] = []
        for _r in rows_all:
            _dom = str(_r.get("domain") or "").strip().lower()
            if not _dom or _dom == "agentied.top":
                continue
            if is_wholesale_trap(str(_r.get("group") or ""), str(_r.get("rawModel") or "")) or _is_model_tier_mismatch(slug, str(_r.get("rawModel") or "")):
                continue
            _reconcile_row_canonical(_r)
            if is_wholesale_trap(str(_r.get("group") or ""), str(_r.get("rawModel") or "")) or _is_model_tier_mismatch(slug, str(_r.get("rawModel") or "")):
                continue
            # Never allow unverified L-A without VERIFIED evidence flag
            _ev_rf = str((ev_stations_map.get(_dom) or {}).get("rateFlag") or "")
            if _r.get("rateGrade") == "L-A" and _ev_rf != "VERIFIED":
                _r["rateGrade"] = "L-B" if _r.get("loggedIn") else "L-C"
            # Purge completely empty-price rows
            if all(_r.get(k) is None for k in ("callCny", "inCny", "outCny", "cacheCny")):
                continue
            # Purge broken token pricing where input > 0 but output == 0 (invalid zero-output quote)
            if _r.get("kind") == "token" and _r.get("outCny") is not None and float(_r["outCny"]) <= 0 and (_r.get("inCny") or 0) > 0:
                continue
            # Purge non-positive call prices
            if _r.get("kind") == "call" and (_r.get("callCny") is None or float(_r["callCny"]) <= 0):
                continue
            if _is_unconfigured_placeholder_price(
                str(_r.get("kind") or ""),
                _r.get("callCny") if _r.get("kind") == "call" else _r.get("inCny"),
                tdef.get("officialCallCny"),
                tdef.get("maxCallCny"),
                _r.get("walletRate"),
            ):
                continue
            _sr = _live_model_sr(_dom)
            if _sr is not None and _sr <= 0.0:
                _warn = "⚠️ 24h广场实况成功率 0%（暂停盲充）"
                _cur_n = str(_r.get("verifiedNote") or "").strip()
                if _warn not in _cur_n:
                    _r["verifiedNote"] = f"{_warn} · {_cur_n}" if _cur_n else _warn
            cleaned_rows.append(_r)
        rows_all = cleaned_rows

        # Sort cleanly: live healthy Stage 2.5 / live-evidence rows first, dead 0% & missing rows last, then unit price
        def _row_sort_key(r: dict[str, Any]) -> tuple[int, int, int, int, float, float]:
            _sr = _live_model_sr(r["domain"])
            dead_flag = 1 if (r["modelMissingPostLogin"] or (_sr is not None and _sr <= 0.0)) else 0
            if r["tier"] in ("后台已登核价", "Stage 2.5 已登核实"):
                tier_prio = 0
            elif r["tier"] == "实况增量入围" or (_sr is not None and _sr >= 95.0):
                tier_prio = 1
            elif r["tier"] != "活跃扩展候选":
                tier_prio = 2
            else:
                tier_prio = 3
            fx_flag = 1 if "⚠️ 汇率歧义" in str(r.get("verifiedNote") or "") else 0
            kind_flag = 0 if (tdef["category"] == "text" or r["kind"] == "call") else 1
            u_price = (
                r["callCny"]
                if r["kind"] == "call" and r["callCny"] is not None
                else (r["inCny"] if r["inCny"] is not None else 999999.0)
            )
            return (dead_flag, tier_prio, fx_flag, kind_flag, float(u_price), -float(r["score"]))

        rows_all.sort(key=_row_sort_key)
        selected_rows = rows_all[:MAX_ROWS_PER_PROJECT]

        meta = {
            "id": tdef["id"],
            "modelSlug": slug,
            "title": tdef["title"],
            "category": tdef["category"],
            "runId": tdef["runId"],
            "unitLabel": tdef["unitLabel"],
            "officialCallCny": tdef["officialCallCny"],
            "officialInputCny": tdef["officialInputCny"],
            "officialOutputCny": tdef["officialOutputCny"],
            "maxCallCny": tdef["maxCallCny"],
            "maxInputCny": tdef["maxInputCny"],
            "maxOutputCny": tdef["maxOutputCny"],
            "monthlyVolume": tdef["monthlyVolume"],
            "agentiedStatus": tdef["agentiedStatus"],
            "retailPriceNote": tdef["retailPriceNote"],
            "notes": tdef["notes"],
            "activeStationsCount": max(int(tdef["activeStationsCount"] or 0), len(rows_all)),
            "traps": traps,
            "isCustom": False,
            "updatedAt": now_iso,
        }
        projects_out.append({"meta": meta, "rows": selected_rows})

    catalog = {
        "schema": 1,
        "generatedAt": now_iso,
        "projects": projects_out,
    }
    raw_text = json.dumps(catalog, ensure_ascii=False, separators=(",", ":"))
    vault_secrets: set[str] = set()
    for _ac in (vault.get("accounts") or {}).values():
        if isinstance(_ac, dict):
            for _k in ("password", "test_key"):
                _v = str(_ac.get(_k) or "").strip()
                if len(_v) >= 6:
                    vault_secrets.add(_v)
    with tempfile.TemporaryDirectory(prefix="cat_scan_") as _scan_td:
        _scan_f = Path(_scan_td) / "procurement-catalog.json"
        _scan_f.write_text(raw_text, encoding="utf-8")
        leaks = scan_dir_for_secret_leaks(Path(_scan_td), extra_secrets=vault_secrets)
    if leaks:
        raise RuntimeError(f"ABORT: Secret leak scanner detected {len(leaks)} finding(s) in procurement-catalog.json!")

    OUT_CATALOG.parent.mkdir(parents=True, exist_ok=True)
    OUT_CATALOG.write_text(raw_text, encoding="utf-8")
    size_kb = round(OUT_CATALOG.stat().st_size / 1024.0, 1)

    print(f"[4/4] Wrote {OUT_CATALOG} ({size_kb} KB, {len(projects_out)} projects, 0 secret leaks).", flush=True)
    print(f"\n=== SUMMARY ACROSS ALL {len(projects_out)} ENTERPRISE PROCUREMENT PROJECTS ===", flush=True)
    for p in projects_out:
        m = p["meta"]
        rs = p["rows"]
        ver_ok = [r for r in rs if r["loggedIn"] and not r["modelMissingPostLogin"]]
        valid_rs = [r for r in rs if not r["modelMissingPostLogin"]]
        if m["category"] == "text":
            best_v = min((r["inCny"] for r in ver_ok if r["inCny"] is not None), default=None)
            best_a = min((r["inCny"] for r in valid_rs if r["inCny"] is not None), default=None)
        else:
            best_v = min((r["callCny"] for r in ver_ok if r["kind"] == "call" and r["callCny"] is not None), default=None)
            best_a = min((r["callCny"] for r in valid_rs if r["kind"] == "call" and r["callCny"] is not None), default=None)
        top_names = ", ".join(
            f"{r['domain']}(¥{r['callCny'] if r['kind']=='call' else r['inCny']}{'*' if r['loggedIn'] else ''})"
            for r in valid_rs[:3]
        )
        print(
            f"  [{m['category']:5s}] {m['id']:24s} | rows={len(rs):2d} | ver={len(ver_ok):2d} | traps={len(m['traps']):2d} "
            f"| min_ver={str(best_v):8s} | min_sop={str(best_a):8s} | top3: {top_names}",
            flush=True,
        )


if __name__ == "__main__":
    main()
