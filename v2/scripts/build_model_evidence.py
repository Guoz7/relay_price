#!/usr/bin/env python3
"""Extract compact, per-model & per-station 100% factual 7-Gate evidence snapshots
into split files under v2/apps/web/public/_internal_snap/:

- evidence-stations.json:
  { schema: 3, updatedAt, trackedModels, s: { domain: [
      0: minTopupCny (float|null),
      1: fetchedAt (str|null),
      2: gate1Policy ("OPEN"|"COMPANION"|"BLOCKED"|"CF_SHIELD"|"REDIRECT"|"TIMEOUT"|"UNKNOWN"),
      3: gate1Detail (str|null),
      4: gate1ProbedAt (str|null),
      5: rateFlag ("VERIFIED"|"MULTI_SOURCE"|"CLAIMED"|"SUSPECTED_DEFAULT_73"|"AMBIGUOUS_73"|"LIKELY_TRUE_USD"|"USD_FX_CONFLICT"|"NULL_RATE"),
      6: rateExtracted (float|null),
      7: trialGrade ("FREE"|"CARD_KEY"|"LOW_ENTRY"|"MID_ENTRY"|"HIGH_ENTRY"|"UNKNOWN"),
      8: regFlags (int bitmask: 1=regKnown, 2=regEnabled, 4=emailVerify, 8=turnstile),
      9: payMethods (list[str]),
     10: supportGrade ("FULL"|"BASIC"|"DOCS_ONLY"|"NONE"),
     11: supportSummary (str|null),
     12: statusPageUrl (str|null),
     13: enrichedAt (str|null),
     14: correctedTopupCny (float|null),
     15: channelMask (int 15-bit channel-source taxonomy bitmask),
     16: featureFlags (int 11-bit station feature bitmask),
     17: systemLabel (str|null, <=24 chars),
     18: noticeExcerpt (str|null, <=120 chars),
     19: lastAnnouncementAt (str|null, YYYY-MM-DD),
     20: contactBadges (list[str], <=5 items, each <=22 chars),
     21: groupSummary (list[[groupName, ratio, mask, shortDesc]], <=6 items),
     22: rateEvidence (str|null, <=120 chars: verbatim site-own rate quote, or short anchor note such as
         "anchor:2fam@7.3"),
     23: statusPageMeta, 24: infraSummary,
     25: postLoginGroupsCount (positive int|null),
     26: keyVerifiedModels ([count, protocols, observedAt]|null; directory listing, not generation),
     27: signupBonus ([observedUsd, declaredUsd, checkinEnabled, observedAt]|null),
     28: overallStability ([uptime7d, samples30d, stableDays, liveStatusMs, cfChallenged]|null),
  ] } }

  rateFlag additionally allows (P1 conservative corroboration, see `refine_rate_*` helpers):
    "NOTICE_EXPLICIT_RATE" -- explicit CNY/USD rate quoted in the station's OWN public text (notice/about/home/
                              announcements; never our auto-generated topup_note), single-source -> L-C, L-B only
                              when the interface price corroborates it (graded in the Worker).
    "ANCHOR_INFERRED_73"   -- ONLY ever derived from AMBIGUOUS_73 and ONLY toward the conservative 7.3-USD reading
                              (never toward 1:1 CNY, never from USD_FX_CONFLICT); capped at L-C.
- evidence-m-<slug>.json:
  { domain: [rawModelName, defaultGroupAvailable(1|0|null), protocols, modelChannelMask, modelGroups] }
- Also promotes `deepseek-v3.2` into `core.json` flagships and builds `market-deepseek-v3.2.json`
  if not yet present so `/?model=deepseek-v3.2` opens natively on the homepage!

Zero guessing, zero fabricated activity or free-trial data.
"""
from __future__ import annotations

import csv
import glob
import gzip
import html as html_mod
import io
import ipaddress
import json
import math
import os
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlsplit

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import channel_tags as CT  # noqa: E402
import collect_postlogin_telemetry as CPT  # noqa: E402
from collect_postlogin_telemetry import SECRET_RE  # noqa: E402
import enrich_rate_and_topup as ERT  # noqa: E402
import pricing as P  # noqa: E402
import pricing_math as PM  # noqa: E402
import psl as PSL  # noqa: E402

DATA_DIR = ROOT / "data"
POSTLOGIN_FACTS_FILE = DATA_DIR / "ops" / "postlogin-l1-l2-facts.json"
SIGNUP_BONUS_FACTS_FILE = DATA_DIR / "ops" / "signup-bonus-facts.json"
OVERALL_STABILITY_FACTS_FILE = DATA_DIR / "ops" / "overall-stability-facts.json"
PUBLIC_TELEMETRY_FACTS_FILE = DATA_DIR / "ops" / "public-telemetry-facts.json"
MODEL_TRAFFIC_FACTS_FILE = DATA_DIR / "ops" / "model-traffic-facts.json"
PIPELINE_MANIFEST_FILE = DATA_DIR / "ops" / "pipeline-manifest.json"
EXTERNAL_MONITORS_FACTS_FILE = DATA_DIR / "ops" / "external-monitors-facts.json"
RAW_DIR = Path(os.environ.get("RELAYPRICE_BUILD_RAW") or DATA_DIR / "raw")
SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"

MIN_TOPUP_RE = re.compile(
    r"(?:最低(?:充值|起充)?|起充(?:门槛)?|满)\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|CNY|RMB)?|"
    r"[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块)\s*(?:起充|起步)",
    re.I,
)

CNY_SIGNAL_RE = re.compile(r"[¥￥]|人民币|RMB|CNY|元起充|充值\s*\d+\s*元|支付宝|微信", re.I)

CNY_RATE_PATTERNS = [
    re.compile(r"1\s*(?:美元|刀|USD|\$)\s*[=≈约:：]\s*([0-9]+(?:\.[0-9]+)?)\s*(?:元|人民币|CNY|RMB)?", re.I),
    re.compile(r"(?:充值)?汇率\s*[：:=]\s*([0-9]+(?:\.[0-9]+)?)", re.I),
    re.compile(r"([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|RMB|CNY)\s*[=/]\s*1\s*(?:美元|刀|USD|\$)", re.I),
    re.compile(r"[¥￥]\s*([0-9]+(?:\.[0-9]+)?)\s*[=/]\s*\$?\s*1\b", re.I),
]

FREE_TRIAL_NOTICE_RE = re.compile(
    r"(?:注册(?:即)?(?:送|赠)|新用户(?:送|赠|免费)|免费(?:额度|试用|体验)|赠(?:送)?\s*[¥￥$]\s*[0-9.]+)",
    re.I,
)

RMB_1TO1_PROOF_RE = re.compile(
    r"(?:1\s*[元块]\s*[=＝/]\s*1\s*(?:美元|刀|\$|USD)|1[:：]1\s*(?:人民币|RMB|充值)|一元(?:模型|中转|API)|¥\s*1\s*[=＝/]\s*\$\s*1)",
    re.I,
)

EXTRA_TRACKED_SLUGS = {
    "deepseek-v3.2",
    "deepseek-v3.2-exp",
    "deepseek-v4.1-flash",
    "deepseek-v4",
    "deepseek-r1",
    "deepseek-chat",
    "deepseek-reasoner",
    "claude-sonnet-5-5",
    "claude-opus-5-5",
    "claude-fable-5-2",
    "claude-haiku-5-5",
    "gpt-6-astra",
    "gpt-6.1-sol",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-5.5",
    "gemini-4-carbon",
    "gemini-4-argon",
    "gemini-3.8-flash",
    "qwen3-235b-a22b",
    "glm-4.5",
    "kimi-k2",
}


def norm_proto(raw_list: list | None) -> list[str]:
    if not isinstance(raw_list, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw_list:
        s = str(item or "").strip().lower()
        if not s:
            continue
        if s in ("openai", "openai-chat", "chat", "chat/completions"):
            tag = "openai"
        elif "response" in s:
            tag = "responses"
        elif "anthropic" in s or "claude" in s:
            tag = "anthropic"
        elif "gemini" in s:
            tag = "gemini"
        elif "image" in s or "dalle" in s:
            tag = "image"
        else:
            continue
        if tag not in seen:
            seen.add(tag)
            out.append(tag)
    return out


def _valid_min_topup(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or not (0 < val <= 10000):
        return None
    return round(val, 2)


def parse_min_topup(status: dict | None, text_blobs: list[str]) -> float | None:
    """Delegate strictly to ERT's context-guarded extractor (eliminates '年满18周岁'/'满21天'/'最低1折起' FPs)."""
    text_sources = [(f"blob{i}", b) for i, b in enumerate(text_blobs) if b and isinstance(b, str)]
    facts = ERT.extract_min_topup_candidates(
        status if isinstance(status, dict) else None,
        text_sources,
        observed_at="2026-01-01T00:00:00Z",
    )
    for f in facts:
        val = _valid_min_topup(f.value)
        if val is not None:
            return val
    return None


_PAY_IGNORED_KEYS = frozenset({"default_provider", "recommended_provider"})
_CARD_SHOP_LINK_RE = re.compile(
    r"(?:ldxp\.cn|catfk\.com|dujiaoka|yunmao|wzyp|faka|fk\.|(^|://)shop\.|/shop/|/store\b)",
    re.I,
)


def _match_canonical_pay(text: str, out: list[str], *, preserve_exact_wechat: bool = False) -> None:
    low = text.strip().lower()
    if not low or low in _PAY_IGNORED_KEYS or low.endswith(("_sort_order", "_fee", "_rate")):
        return
    if low.startswith("{") and ("'paymethodcountrylist'" in low or '"paymethodcountrylist"' in low):
        low = low.split("paymethodcountrylist", 1)[0]
    if low.startswith("{") and any(x in low for x in ("'disabled': true", '"disabled": true', "'maintain': true", '"maintain": true', "'enabled': false", '"enabled": false')):
        return

    def _add(code: str) -> None:
        if code == "wechat_pay" and "wechat" in out:
            return
        if code == "wechat" and "wechat_pay" in out:
            return
        if code not in out:
            out.append(code)

    if preserve_exact_wechat and low == "wechat":
        _add("wechat")
        return
    if any(k in low for k in ("alipay", "zfb", "支付宝", "antom")):
        _add("alipay")
    if any(k in low for k in ("wechat", "wxpay", "weixin", "tenpay", "微信")):
        _add("wechat_pay")
    if re.search(r"\bstripe\b", low):
        _add("stripe")
    if re.search(r"\busdt\b|trc20|erc20|crypto|monero|加密货币|数字货币", low):
        _add("usdt")
    if re.search(r"card_shop|exchange_code|\bcdk\b|发卡|卡密|兑换码|独角数卡|云猫|ldxp|catfk|wzyp", low):
        _add("card_shop")
    if re.search(r"\bepay\b|易支付|码支付|suixingpay", low):
        _add("epay")
    if re.search(r"bank_transfer|对公转账|银行转账|对公打款|公户", low):
        _add("bank_transfer")
    if "paypal" in low:
        _add("paypal")
    if re.search(r"\bonline\b|在线支付|在线充值", low):
        _add("online")


def _extract_pay_tokens(raw: Any, out: list[str], depth: int = 0, *, preserve_exact_wechat: bool = False) -> None:
    if raw is None or depth > 3:
        return
    if isinstance(raw, str):
        s = raw.strip()
        if not s:
            return
        if s[0] in ("[", "{"):
            try:
                parsed = json.loads(s)
                _extract_pay_tokens(parsed, out, depth + 1, preserve_exact_wechat=preserve_exact_wechat)
                return
            except Exception:
                pass
        _match_canonical_pay(s, out, preserve_exact_wechat=preserve_exact_wechat)
        return
    if isinstance(raw, list):
        for item in raw[:32]:
            _extract_pay_tokens(item, out, depth + 1, preserve_exact_wechat=preserve_exact_wechat)
        return
    if isinstance(raw, dict):
        if raw.get("disabled") is True or raw.get("maintain") is True or raw.get("enabled") is False:
            return
        label_keys = ("type", "id", "key", "name", "label", "title", "channel")
        if any(k in raw for k in label_keys):
            for lk in label_keys:
                val = raw.get(lk)
                if isinstance(val, str) and val.strip():
                    _match_canonical_pay(val, out, preserve_exact_wechat=preserve_exact_wechat)
            return
        for k, v in raw.items():
            kl = str(k or "").strip().lower()
            if not kl or kl in _PAY_IGNORED_KEYS or kl.endswith(("_sort_order", "_fee", "_rate")):
                continue
            if v is False or v == 0 or v is None or v == "":
                continue
            if isinstance(v, dict) and (v.get("disabled") is True or v.get("maintain") is True or v.get("enabled") is False):
                continue
            _match_canonical_pay(kl, out, preserve_exact_wechat=preserve_exact_wechat)
            if isinstance(v, (str, dict)):
                _extract_pay_tokens(v, out, depth + 1, preserve_exact_wechat=preserve_exact_wechat)


def _postlogin_topup_info(pl_facts: dict | None) -> dict:
    ti = pl_facts.get("topup_info") if isinstance(pl_facts, dict) else None
    return ti if isinstance(ti, dict) else {}


def _fold_mirror_postlogin(
    stations: set[str], postlogin: dict[str, Any], state: dict[str, Any], names: dict[str, str]
) -> int:
    """Prefer explicit aliases, else match a unique same-root brand or successful pricing hash."""
    by_root: dict[str, list[str]] = {}
    for domain in stations:
        by_root.setdefault(PSL.registrable_root(domain), []).append(domain)

    def brand(value: Any) -> str:
        # Catalog display names already fall back to domain for generic software names.
        return re.sub(r"\s+", "", str(value or "")).casefold()

    def price_hash(info: dict) -> str | None:
        return info.get("pricing_sha256") if info.get("last_pricing_http") == 200 else None

    folded = 0
    for mirror, source in sorted(postlogin.items()):
        if mirror in stations or not isinstance(source, dict):
            continue
        if not (source.get("l2_models") or source.get("selectable_groups") or _postlogin_topup_info(source).get("min_topup")):
            continue
        info = state.get(mirror) if isinstance(state.get(mirror), dict) else {}
        primary = str(info.get("mirror_of") or "").strip().lower()
        if not primary:
            candidates = by_root.get(PSL.registrable_root(mirror))
            if not candidates or not re.fullmatch(r"[a-z0-9.-]+", mirror):
                continue
            labels = {brand(info.get(k)) for k in ("last_site_name", "site_name")}
            try:
                with gzip.open(RAW_DIR / f"{mirror}.json.gz", "rt", encoding="utf-8") as fh:
                    raw = json.load(fh)
                if isinstance(raw, dict) and isinstance(raw.get("status"), dict):
                    labels.add(brand(raw["status"].get("system_name")))
            except (OSError, ValueError, EOFError):
                pass
            labels.discard("")
            digest = price_hash(info)
            hits = [d for d in candidates if (
                (names.get(d) != d and brand(names.get(d)) in labels)
                or (digest and isinstance(state.get(d), dict) and price_hash(state[d]) == digest)
            )]
            if len(hits) != 1:
                continue
            primary = hits[0]
        if not primary or primary not in stations:
            continue
        existing = postlogin.get(primary)
        target = dict(existing) if isinstance(existing, dict) else {}
        changed = False
        src_models = source.get("l2_models")
        if (
            not target.get("l2_models")
            and source.get("l2_state") == "ok"
            and isinstance(src_models, dict)
            and type(src_models.get("count")) is int
            and src_models["count"] > 0
        ):
            target["l2_models"] = src_models
            target["l2_state"] = "ok"
            # Preserve the L2 sample's own timestamp, not the primary's L1 timestamp.
            target["_l2_observed_at"] = source.get("observed_at")
            changed = True
        groups = source.get("selectable_groups")
        l1_ok = source.get("l1_state") in (None, "ok")
        if l1_ok and not target.get("selectable_groups") and isinstance(groups, list) and groups:
            target["selectable_groups"] = groups
            changed = True
        ti = _postlogin_topup_info(target)
        mt = _valid_min_topup(_postlogin_topup_info(source).get("min_topup"))
        if l1_ok and mt is not None and _valid_min_topup(ti.get("min_topup")) is None and not target.get("_mirror_min_topup"):
            target["_mirror_min_topup"] = mt
            # Count this mirror only if no primary source supplies the checkout minimum.
            target["_mirror_topup_only"] = not changed
        if changed or target.get("_mirror_min_topup"):
            postlogin[primary] = target
        if changed:
            folded += 1
    return folded


def build_pay_methods(
    cts: dict[str, Any] | None,
    enr: dict[str, Any] | None,
    st_slim: dict[str, Any] | None,
    pl_facts: dict | None = None,
) -> list[str]:
    """Merge authenticated checkout and public hints into canonical codes[:6]."""
    found: list[str] = []

    def _add(code: str) -> None:
        if code == "wechat_pay" and "wechat" in found:
            return
        if code not in found:
            found.append(code)

    cts_d = cts if isinstance(cts, dict) else {}
    enr_d = enr if isinstance(enr, dict) else {}
    st_d = st_slim if isinstance(st_slim, dict) else {}

    ti = _postlogin_topup_info(pl_facts)
    pl_pay: list[str] = []
    _extract_pay_tokens(ti.get("pay_methods"), pl_pay, preserve_exact_wechat=True)
    if ti.get("enable_stripe_topup") is True:
        _add("stripe")
    for c in pl_pay:
        _add(c)
    if ti.get("enable_online_topup") is True:
        _add("online")

    biz = cts_d.get("business") if isinstance(cts_d.get("business"), dict) else {}
    _extract_pay_tokens(biz.get("pay_methods"), found, preserve_exact_wechat=True)
    enr_pay: list[str] = []
    _extract_pay_tokens(enr_d.get("pay_methods_raw"), enr_pay)
    for c in enr_pay:
        _add(c)

    custom_pay: list[str] = []
    _extract_pay_tokens(st_d.get("CustomAvailablePayMethods"), custom_pay)

    # New API `/api/status` ships with default `stripe_unit_price: 8.0` even when
    # Stripe is disabled; legacy crawlers erroneously tagged `payment_methods: ['stripe']`.
    # Explicit False vetoes legacy tags; otherwise retain `stripe` only when backed by an
    # explicit enable flag or live custom/enrichment config.
    stripe_explicit_false = (
        ti.get("enable_stripe_topup") is False
        or enr_d.get("enable_stripe_topup") is False
        or st_d.get("enable_stripe_topup") is False
        or st_d.get("stripe_enabled") is False
    )
    stripe_authoritative = (not stripe_explicit_false) and (
        ti.get("enable_stripe_topup") is True
        or "stripe" in pl_pay
        or enr_d.get("enable_stripe_topup") is True
        or st_d.get("enable_stripe_topup") is True
        or st_d.get("stripe_enabled") is True
        or ("stripe" in enr_pay)
        or ("stripe" in custom_pay)
    )

    if enr_d.get("enable_stripe_topup") is True:
        _add("stripe")
    if enr_d.get("enable_online_topup") is True:
        _add("online")
    enr_tu = str(enr_d.get("status_topup_link") or "").strip()
    if enr_tu.lower().startswith(("http://", "https://")):
        _add("card_shop" if _CARD_SHOP_LINK_RE.search(enr_tu) else "online")

    _extract_pay_tokens(st_d.get("payment_methods"), found)
    for c in custom_pay:
        _add(c)
    if st_d.get("enable_stripe_topup") is True or st_d.get("stripe_enabled") is True:
        _add("stripe")
    if st_d.get("AlipayFaceToFaceEnabled") is True:
        _add("alipay")
    if _valid_min_topup(st_d.get("customUsdtRate")) is not None:
        _add("usdt")
    if _valid_min_topup(st_d.get("customPayPalUsdRate")) is not None:
        _add("paypal")
    tu_link = str(st_d.get("top_up_link") or "").strip()
    if tu_link.lower().startswith(("http://", "https://")):
        _add("card_shop" if _CARD_SHOP_LINK_RE.search(tu_link) else "online")
    if st_d.get("pay_online") is True or st_d.get("enable_online_topup") is True:
        _add("online")

    if not stripe_authoritative and "stripe" in found:
        found = [c for c in found if c != "stripe"]

    ordered = [c for c in found if c != "online"]
    if "online" in found:
        ordered.append("online")
    return ordered[:6]


def extract_reg_flags(enr: dict[str, Any] | None, st_slim: dict[str, Any] | None) -> int:
    """Compute 4-bit regFlags (1=regKnown, 2=regEnabled, 4=emailVerify, 8=turnstile)."""
    enr_d = enr if isinstance(enr, dict) else {}
    st_d = st_slim if isinstance(st_slim, dict) else {}

    def _pick(*vals: Any) -> Any:
        for v in vals:
            if v is not None:
                return v
        return None

    reg_en = _pick(
        enr_d.get("registration_enabled"),
        enr_d.get("register_enabled"),
        st_d.get("register_enabled"),
    )
    email_ver = _pick(
        enr_d.get("email_verify_enabled"),
        enr_d.get("email_verification"),
        st_d.get("email_verification"),
    )
    turnstile = _pick(
        enr_d.get("turnstile_enabled"),
        enr_d.get("turnstile_check"),
        st_d.get("turnstile_check"),
    )
    reg_flags = 0
    if reg_en is not None:
        reg_flags |= 1
        if bool(reg_en):
            reg_flags |= 2
    if email_ver:
        reg_flags |= 4
    if turnstile:
        reg_flags |= 8
    return reg_flags


def resolve_min_topup(
    dom: str,
    raw_min_topup: dict[str, float],
    enr: dict[str, Any] | None,
    st_slim: dict[str, Any] | None,
    topup_note: str,
    notice_text: str,
    rtf_dict: dict[str, Any] | None,
    pl_facts: dict | None = None,
) -> tuple[float | None, bool]:
    """Prefer authenticated checkout, then raw/enrichment/text; the bool marks the rate-topup fallback."""
    mt = _valid_min_topup(_postlogin_topup_info(pl_facts).get("min_topup"))
    if mt is not None:
        return mt, False
    mt = raw_min_topup.get(dom)
    if mt is not None:
        return mt, False
    enr_d = enr if isinstance(enr, dict) else {}
    mt = _valid_min_topup(enr_d.get("min_topup"))
    if mt is not None:
        return mt, False
    mt = parse_min_topup(st_slim, [topup_note, notice_text])
    if mt is not None:
        return mt, False
    if isinstance(rtf_dict, dict) and rtf_dict:
        rtf_mt = rtf_dict.get("min_topup_cny")
        rtf_mt_grade = str(rtf_dict.get("min_topup_grade") or "").upper()
        if rtf_mt is not None and rtf_mt_grade in ("L-A", "L-B"):
            mt_val = _valid_min_topup(rtf_mt)
            if mt_val is not None:
                return mt_val, True
    return None, False


def extract_rate_from_text(text: str) -> float | None:
    return ERT.extract_rate_from_text(text)


def classify_rate(
    domain: str,
    topup_price: float | None,
    verified_topup: bool,
    notice_text: str,
    pay_methods: list[str],
    topup_note: str,
    sample_ds_in: float | None,
    raw_status: dict[str, Any] | None = None,
    site_name: str = "",
) -> tuple[str, float | None, float | None]:
    """Return (rate_flag, rate_extracted, corrected_topup_cny)."""
    # Identity-neutral: `domain` is NEVER consulted. Self-operated and third-party stations go through the very
    # same rules; VERIFIED is only earned by an audited `verified_topup_cny` status fact (same for everyone).
    if verified_topup:
        return "VERIFIED", topup_price, None

    # 1. Commercial USD-settlement engines (e.g. RixAPI / OpenLux / QuickRouter / 4Z API / Quanzil)
    # where /api/status price=1 means $1 USD = $1 quota and checkout charges price * usd_exchange_rate
    if isinstance(raw_status, dict):
        raw_p = raw_status.get("price")
        try:
            raw_pf = float(raw_p) if raw_p is not None else None
        except (TypeError, ValueError):
            raw_pf = None
        if raw_pf is not None:
            usd_fx_hit = P._usd_priced_commercial_effective_cny(raw_status, raw_pf)
            if usd_fx_hit is not None:
                eff_cny, _fx = usd_fx_hit
                return "MULTI_SOURCE", round(eff_cny, 2), round(eff_cny, 4)

            # 2. Standard New API conflict: price <= 3 AND usd_exchange_rate >= 5 AND quota_display_type in (USD, '')
            # without explicit 1:1 RMB confirmation -> high risk of real USD billing!
            raw_fx_val = raw_status.get("usd_exchange_rate")
            try:
                raw_fx = float(raw_fx_val) if raw_fx_val is not None else None
            except (TypeError, ValueError):
                raw_fx = None
            qdt = str(raw_status.get("quota_display_type") or "").strip().upper()
            if 0 < raw_pf <= 3.0 and raw_fx is not None and raw_fx >= 5.0 and qdt in ("USD", ""):
                # Match ONLY the station's own name/notice/about/home (NEVER our auto-generated topup_note!)
                blob = f"{site_name} {raw_status.get('system_name') or ''} {notice_text}"
                has_1to1 = ERT.has_explicit_1to1_proof(blob) and abs(raw_pf - 1.0) <= 0.08
                ext_own = ERT.extract_rate_from_text(notice_text)
                has_match_own = ext_own is not None and abs(ext_own - raw_pf) / max(raw_pf, 0.05) <= 0.08
                if not has_1to1 and not has_match_own:
                    return "USD_FX_CONFLICT", round(raw_fx, 2), None

    extracted_notice = extract_rate_from_text(notice_text)
    extracted_note = extract_rate_from_text(topup_note)
    extracted = extracted_notice or extracted_note

    if extracted_notice is not None and topup_price is not None:
        if abs(extracted_notice - topup_price) / max(topup_price, 0.1) <= 0.08:
            return "MULTI_SOURCE", extracted_notice, None

    if topup_price is None:
        # Single-source explicit text from the station's OWN public text only -> L-C (NOTICE_EXPLICIT_RATE),
        # never L-B. Our auto-generated topup_note is circular and is NOT evidence.
        if extracted_notice is not None:
            return "NOTICE_EXPLICIT_RATE", extracted_notice, None
        return "NULL_RATE", None, None

    # High-risk 7.3 factory default triage (Opus Gate 3B)
    if abs(topup_price - 7.3) < 0.05:
        cny_signals = 0
        if CNY_SIGNAL_RE.search(notice_text) or CNY_SIGNAL_RE.search(topup_note):
            cny_signals += 1
        if any(p in ("alipay", "wechat", "wxpay") for p in pay_methods):
            cny_signals += 1
        # If DeepSeek input is suspiciously high (>¥12/M when multiplied by 7.3, normal is ¥0.5–¥4/M)
        if sample_ds_in is not None and sample_ds_in > 12.0:
            cny_signals += 1
        if extracted is not None and abs(extracted - 7.3) > 0.5:
            cny_signals += 2
        if cny_signals >= 2:
            return "SUSPECTED_DEFAULT_73", extracted, None
        if cny_signals == 0:
            return "LIKELY_TRUE_USD", extracted, None
        return "AMBIGUOUS_73", extracted, None

    return "CLAIMED", extracted, None


def adopt_postlogin_fx(
    rate_flag: str, rate_extracted: float | None, topup_price: float | None, pl_facts: dict | None
) -> tuple[str, float | None]:
    """Use successful authenticated L1 exchange-rate evidence only for missing/ambiguous rates."""
    facts = pl_facts if isinstance(pl_facts, dict) else {}
    fx = facts.get("usd_to_cny_rate")
    if rate_flag not in ("NULL_RATE", "AMBIGUOUS_73") or facts.get("l1_state") != "ok":
        return rate_flag, rate_extracted
    if type(fx) not in (int, float) or not 0.05 <= fx <= 30.0:
        return rate_flag, rate_extracted
    corroborated = (
        rate_flag == "AMBIGUOUS_73"
        and topup_price is not None and topup_price > 0
        and abs(fx - topup_price) <= 0.08 * topup_price + 1e-12  # inclusive decimal boundary
    )
    return ("MULTI_SOURCE" if corroborated else "CLAIMED"), round(fx, 4)


# ---------------------------------------------------------------------------
# P1 conservative, ASYMMETRIC rate corroboration (Gate-A red lines)
#   1. never infer 1:1 CNY from price anchors alone;
#   2. anchor inference only for AMBIGUOUS_73, only toward 7.3 USD, graded at most L-C;
#   3. never touch USD_FX_CONFLICT;
#   4. explicit-rate quotes come only from the station's own public text.
# ---------------------------------------------------------------------------
RATE_EVIDENCE_MAX = 120
ANCHOR_FAMILIES = ("claude", "gpt", "deepseek", "gemini")
ANCHOR_MIN_FAMILIES = 2
ANCHOR_1TO1_ABSURD_BELOW = 0.05  # at 1:1 every representative would cost < 5% of the official API price
ANCHOR_73_RANGE = (0.15, 2.5)  # at 7.3 every representative lands in a plausible 0.15x-2.5x of official
ANCHOR_REVIEW_73_ABOVE = 6.0  # 7.3 reading > 6x official ...
ANCHOR_REVIEW_1TO1_RANGE = (0.05, 1.2)  # ... while 1:1 sits at 0.05x-1.2x -> needs human / explicit-text review

_RATE_GLOSS_CTX = ("官方", "官网", "折", "(", "（")
# promo / historical / group-specific wording: the quoted figure is not a standing, site-wide recharge rate
_RATE_NOISE_CTX = ("调整前", "调整后", "调价", "降价", "涨价", "限时", "活动期间", "临时", "分组价格", "原价")


def _rate_match_spans(text: str, rate: float) -> list[tuple[int, int]]:
    """Spans of the guarded extractor's own regexes that, on their own, yield `rate`."""
    pats = [ERT.RMB_1TO1_PROOF_RE, *ERT.CNY_PER_USD_PATTERNS, ERT.CNY_EQ_USD_PAIR_RE, ERT.USD_EQ_CNY_PAIR_RE]
    spans: list[tuple[int, int]] = []
    for pat in pats:
        for m in pat.finditer(text):
            got = ERT.extract_rate_from_text(m.group(0))
            if got is not None and abs(got - rate) <= 1e-6:
                spans.append((m.start(), m.end()))
    spans.sort()
    return spans


def extract_explicit_rate_evidence(text: str) -> tuple[float, str] | None:
    """Strictly extract an explicit CNY-per-USD recharge rate + a verbatim <=120-char excerpt from site-own text.

    Reuses the guarded extractor (negation words like 警惕/并非, official-FX glosses such as `官方...1美金≈7.3元`)
    and additionally rejects promo / before-after-adjustment / group-specific wording. The excerpt is centred on
    the matched statement and must itself re-extract to the same rate, otherwise the evidence is dropped.
    """
    if not text or not isinstance(text, str):
        return None
    text = re.sub(r"\s+", " ", text)
    rate = ERT.extract_rate_from_text(text)
    if rate is None:
        return None

    def _ok(ex: str | None) -> bool:
        if not ex:
            return False
        got = ERT.extract_rate_from_text(ex)
        if got is None or abs(got - rate) > 1e-6:
            return False
        if any(k in ex for k in _RATE_NOISE_CTX):
            return False
        if 6.8 <= rate <= 7.5 and ("≈" in ex or "约" in ex) and any(k in ex for k in _RATE_GLOSS_CTX):
            return False  # official-FX gloss, not the station's own recharge rate
        return True

    for s, e in _rate_match_spans(text, rate):
        ex = clean_single_line_text(text[max(0, s - 36) : min(len(text), e + 60)], RATE_EVIDENCE_MAX)
        if _ok(ex):
            return rate, ex
    return None


def load_official_prices(models_json: Path) -> dict[str, tuple[float, float]]:
    """canonical model -> (official_in_cny, official_out_cny) from the local models snapshot."""
    out: dict[str, tuple[float, float]] = {}
    if not models_json.exists():
        return out
    try:
        doc = json.loads(models_json.read_text(encoding="utf-8"))
    except Exception:
        return out
    for row in doc.get("rows") or []:
        if not (isinstance(row, list) and len(row) > 6):
            continue
        o_in, o_out = row[5], row[6]
        if isinstance(o_in, (int, float)) and isinstance(o_out, (int, float)) and o_in > 0 and o_out > 0:
            for key in (row[0], row[1]):
                if key:
                    out[str(key).lower()] = (float(o_in), float(o_out))
    return out


def collect_anchor_samples(
    quotes: list[Any],
    official: dict[str, tuple[float, float]],
) -> dict[str, dict[str, Any]]:
    """Per-family anchor ratio `u = station USD blend / official CNY blend` (rate-independent).

    The cost under a recharge-rate hypothesis x (CNY per $1 quota) is `u * x` times the official API price.
    Only regular paid token quotes of the default group or group_ratio <= 1 count; welfare/free/caveat/per-call
    groups are excluded. One representative per family (median over that family's models, each model taking
    its priciest eligible quote so the test stays conservative).
    """
    per_model: dict[str, tuple[str, float]] = {}
    for q in quotes:
        if getattr(q, "kind", None) != "token" or getattr(q, "lane", "standard") != "standard":
            continue
        if getattr(q, "free", False) or getattr(q, "welfare", False) or getattr(q, "caveats", None):
            continue
        gname = str(getattr(q, "group", None) or "").strip().lower()
        gr = getattr(q, "group_ratio", None)
        if not (gname == "default" or (isinstance(gr, (int, float)) and 0 < gr <= 1.0)):
            continue
        canon = str(getattr(q, "canonical", "") or "").lower()
        fam = str(getattr(q, "family", None) or P.classify_family(canon))
        if fam not in ANCHOR_FAMILIES:
            continue
        off = official.get(canon)
        pi, po = getattr(q, "input_usd", None), getattr(q, "output_usd", None)
        if off is None or not isinstance(pi, (int, float)) or pi <= 0:
            continue
        st_blend = PM.blend_chat(float(pi), float(po) if isinstance(po, (int, float)) and po > 0 else None)
        of_blend = PM.blend_chat(off[0], off[1])
        if not st_blend or not of_blend or of_blend <= 0:
            continue
        u = st_blend / of_blend
        if canon not in per_model or u > per_model[canon][1]:
            per_model[canon] = (fam, u)
    by_fam: dict[str, list[float]] = {}
    for fam, u in per_model.values():
        by_fam.setdefault(fam, []).append(u)
    out: dict[str, dict[str, Any]] = {}
    for fam, us in by_fam.items():
        us.sort()
        mid = len(us) // 2
        med = us[mid] if len(us) % 2 else 0.5 * (us[mid - 1] + us[mid])
        out[fam] = {"u": round(med, 5), "n": len(us)}
    return out


def evaluate_anchor_73(samples: dict[str, dict[str, Any]] | None) -> tuple[str, str] | None:
    """Asymmetric anchor verdict for an AMBIGUOUS_73 station -> ("infer73"|"review", evidence) or None.

    infer73: >=2 distinct families, and for EVERY family 1:1 would be absurdly cheap (< 0.05x official) while
             7.3 lands in 0.15x-2.5x. Moves the reading toward the more expensive 7.3-USD side; max L-C.
    review : every family at 7.3 costs > 6x official while 1:1 sits at 0.05x-1.2x. NEVER promoted to 1:1 from
             prices alone; stays AMBIGUOUS_73 (L-D) with a human / explicit-text review note.
    """
    fams = {f: s for f, s in (samples or {}).items() if f in ANCHOR_FAMILIES}
    if len(fams) < ANCHOR_MIN_FAMILIES:
        return None
    us = [float(s["u"]) for s in fams.values()]
    lo73, hi73 = ANCHOR_73_RANGE
    if all(u * 1.0 < ANCHOR_1TO1_ABSURD_BELOW and lo73 <= u * 7.3 <= hi73 for u in us):
        return "infer73", f"anchor:{len(us)}fam@7.3"
    lo1, hi1 = ANCHOR_REVIEW_1TO1_RANGE
    if all(u * 7.3 > ANCHOR_REVIEW_73_ABOVE and lo1 <= u * 1.0 <= hi1 for u in us):
        return "review", "review:7.3价>6x官价而1:1≈官价,待明文复核(未按1:1处理)"
    return None


def refine_rate_with_evidence(
    rate_flag: str,
    rate_extracted: float | None,
    notice_text: str,
    anchor_samples: dict[str, dict[str, Any]] | None,
) -> tuple[str, float | None, str | None, str | None]:
    """Post-classification P1 pass -> (rate_flag, rate_extracted, rate_evidence, note).

    Never changes VERIFIED / USD_FX_CONFLICT / SUSPECTED_DEFAULT_73 / LIKELY_TRUE_USD; only attaches the verbatim
    quote that supports an already-corroborated rate, or applies the asymmetric 7.3 anchor to AMBIGUOUS_73.
    """
    if rate_flag in ("MULTI_SOURCE", "NOTICE_EXPLICIT_RATE"):
        hit = extract_explicit_rate_evidence(notice_text)
        if hit and rate_extracted is not None and abs(hit[0] - rate_extracted) / max(hit[0], 0.1) <= 0.08:
            return rate_flag, rate_extracted, hit[1], None
        if rate_flag == "NOTICE_EXPLICIT_RATE":
            # no verifiable verbatim quote -> do not keep the upgrade
            return "NULL_RATE", None, None, "notice-rate-unverifiable"
        return rate_flag, rate_extracted, None, None
    if rate_flag == "AMBIGUOUS_73":
        verdict = evaluate_anchor_73(anchor_samples)
        if verdict is None:
            return rate_flag, rate_extracted, None, None
        kind, text = verdict
        if kind == "infer73":
            return "ANCHOR_INFERRED_73", 7.3, text, "anchor-inferred"
        return rate_flag, rate_extracted, text, "anchor-review"
    return rate_flag, rate_extracted, None, None


def compute_trial_grade(
    has_free: bool,
    enrichment: dict[str, Any],
    pay_methods: list[str],
    min_topup: float | None,
) -> str:
    # Strict truthfulness rule: NEVER classify min_topup=None as FREE!
    notice = str(enrichment.get("notice_excerpt") or "")
    reg_enabled = (
        enrichment.get("registration_enabled")
        if enrichment.get("registration_enabled") is not None
        else enrichment.get("register_enabled")
    )
    has_free_notice = bool(reg_enabled is not False and FREE_TRIAL_NOTICE_RE.search(notice))
    if has_free or has_free_notice:
        return "FREE"
    if min_topup is not None:
        if min_topup <= 10:
            return "LOW_ENTRY"
        if min_topup <= 50:
            return "MID_ENTRY"
        return "HIGH_ENTRY"
    if any(p in ("card_shop", "exchange_code", "cdk") for p in pay_methods):
        return "CARD_KEY"
    return "UNKNOWN"


def compute_support(
    contacts: dict[str, Any],
    enrichment: dict[str, Any],
    status_page: dict[str, Any] | None,
) -> tuple[str, str]:
    human_labels: list[str] = []
    if contacts.get("qq_groups") or enrichment.get("qq_groups"):
        human_labels.append("QQ群")
    if contacts.get("wechat"):
        human_labels.append("微信")
    if contacts.get("telegram") or enrichment.get("telegram"):
        human_labels.append("TG")
    if contacts.get("discord"):
        human_labels.append("Discord")
    if contacts.get("emails"):
        human_labels.append("邮箱")
    if contacts.get("qq_accounts") or contacts.get("support_urls") or enrichment.get("contact_info"):
        if not human_labels:
            human_labels.append("客服联系")

    has_human = len(human_labels) > 0
    has_docs = bool(contacts.get("docs_urls") or enrichment.get("doc_url"))
    has_status = bool(status_page and status_page.get("url"))
    has_notice = bool(enrichment.get("notice_excerpt") or contacts.get("notice_excerpt"))
    has_shop = bool(contacts.get("shop_urls"))

    parts = list(human_labels[:2])
    if has_docs:
        parts.append("文档")
    if has_status:
        parts.append("状态页")

    if has_human and has_docs and has_status:
        return "FULL", " · ".join(parts)
    if has_human and (has_docs or has_notice or has_status):
        return "BASIC", " · ".join(parts)
    if has_human:
        return "BASIC", " · ".join(parts)
    if has_docs or has_notice or has_shop or has_status:
        return "DOCS_ONLY", " · ".join(parts) if parts else "仅公告/文档（无人工客服）"
    return "NONE", "三无站点（无群/无客服/无文档）"


def load_json_dict(path: Path, inner_key: str | None = None) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
        if inner_key and isinstance(doc, dict):
            val = doc.get(inner_key)
            return val if isinstance(val, dict) else {}
        return doc if isinstance(doc, dict) else {}
    except Exception:
        return {}


_HTML_TAG_RE = re.compile(r"<[^>]+>")
_HTML_SCRIPT_STYLE_RE = re.compile(r"<(?:script|style)\b[^>]*>[\s\S]*?</(?:script|style)>", re.I)
_HTML_BLOCK_TAG_RE = re.compile(r"</?(?:br|p|div|li|ul|ol|tr|td|th|h[1-6]|blockquote|section|article|hr)\b[^>]*>", re.I)
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_URL_RE = re.compile(r"https?://\S+", re.I)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_KV_SECRET_RE = re.compile(
    r'(?i)\b(?:cookies?(?:_json)?|authorization|(?:(?:access|refresh|auth)[_-]?)?token|session(?:_id)?|'
    r'api[_-]?key|password|accountSecret)"?\s*[:=]\s*[^\s,;，；。!！?？]{1,120}'
)
_SK_SECRET_RE = re.compile(r"(?i)(?<![a-z0-9])sk-[a-z0-9_-]{4,}")
_BEARER_SECRET_RE = re.compile(r"(?i)\bbearer\s+[a-z0-9._-]{4,}")
_JWT_SECRET_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b")
_LONG_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{48,}")
_SECRET_RE = re.compile(
    r"\b(?:sk-[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{12,})\b"
)
_SECRET_QUERY_KEY_RE = re.compile(
    r"(?:^|[_-])(?:token|key|secret|auth|authkey|password|passwd|pwd|cookie|session|sig|signature|jwt|apikey|access[_-]?token|refresh[_-]?token)$",
    re.I,
)
_PRIVATE_HOST_SUFFIXES = (".local", ".localhost", ".internal", ".lan", ".home", ".home.arpa", ".arpa")
_TG_ALLOWED_HOSTS = frozenset({"t.me", "telegram.me", "telegram.dog"})
_DISCORD_ALLOWED_HOSTS = frozenset({"discord.gg", "discord.com", "discordapp.com"})
_WECHAT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{3,32}$")
_WECHAT_PREFIX_RE = re.compile(r"^(?:vx|wx|wechat|微信(?:号|客服)?)\s*[:：]\s*", re.I)
_NOTICE_CLAUSE_SPLIT_RE = re.compile(r"[。！!；;\n,，]+")
_PAY_NEGATION_RE = re.compile(r"(?:暂不支持|不支持|停止|停用|已关闭|关闭|取消|禁止|无法使用|未开通|不可用)")
_PAY_POSITIVE_OVERRIDE_RE = re.compile(r"(?:已恢复|现支持|仅支持|改用|请使用|目前支持|恢复支持)")
_NOTICE_PAY_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("alipay", re.compile(r"(支付宝|(?<![a-z0-9])(?:alipay|zfb)(?![a-z0-9]))", re.I)),
    (
        "wechat_pay",
        re.compile(
            r"(微信支付|微信充值|微信付款|微信收款|微信扫码付|(?<![a-z0-9])(?:wxpay|wechat[\s_-]?pay)(?![a-z0-9]))|"
            r"支付宝\s*[、/与和及+]\s*(微信)(?!客服|群|号|联系|公众号)|"
            r"(微信)\s*[、/与和及+]\s*支付宝|"
            r"(?<![不未暂无非])(?:支持|开通|可用|支付方式|充值方式)[^。！!；;\n,，]{0,16}(微信)(?!客服|群|号|联系|公众号)",
            re.I,
        ),
    ),
    (
        "usdt",
        re.compile(
            r"((?<![a-z0-9])(?:usdt|trc[-_]?20|erc[-_]?20)(?![a-z0-9])|泰达币|数字货币(?:支付|充值)?|加密货币(?:支付|充值)?)",
            re.I,
        ),
    ),
    (
        "card",
        re.compile(
            r"(发卡网?|卡密(?:充值|兑换|购买)?|兑换码|(?<![a-z0-9])(?:cdk|visa|mastercard|unionpay)(?![a-z0-9])|银行卡|信用卡|银联)",
            re.I,
        ),
    ),
)
DOSSIER_EXTRA_MAX_BYTES = 12 * 1024 * 1024
_MD_NOISE_RE = re.compile(r"[#>*`~]+")
_BOILERPLATE_STRIP_RE = re.compile(r"[\s!！。.,，~～\-—·:：\"'“”‘’()（）\[\]【】]+")
_BOILERPLATE_NOTICES = frozenset({
    "",
    "欢迎使用",
    "欢迎",
    "welcome",
    "暂无公告",
    "无公告",
    "暂无",
    "公告",
    "test",
    "测试",
    "hello",
})
_SEMVER_RE = re.compile(r"(v?\d+\.\d+(?:\.\d+)?(?:-rc\.\d+)?)", re.I)
_ISO_DATE_RE = re.compile(r"(?<!\d)(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)")
_QQ_DIGITS_RE = re.compile(r"\b([1-9]\d{4,11})\b")
_TG_HANDLE_RE = re.compile(r"(?:https?://)?(?:t\.me|telegram\.me)/([A-Za-z0-9_+][A-Za-z0-9_-]{1,63})", re.I)
_PROMO_WELFARE_BITS = CT.CHANNEL_TAG_BITS["promo_mix"] | CT.CHANNEL_TAG_BITS["welfare_free"]


def _truncate(text: str, max_len: int) -> str:
    if len(text) <= max_len:
        return text
    if max_len <= 1:
        return text[:max_len]
    return text[: max_len - 1].rstrip() + "…"


def clean_single_line_text(raw: Any, max_len: int) -> str | None:
    if raw is None:
        return None
    s = str(raw)
    if not s.strip():
        return None
    s = html_mod.unescape(s)
    s = _MD_LINK_RE.sub(r"\1", s)
    s = _HTML_TAG_RE.sub(" ", s)
    s = _SECRET_RE.sub("", s)
    s = _URL_RE.sub("", s)
    s = _MD_NOISE_RE.sub(" ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return None
    return _truncate(s, max_len)


def clean_notice_excerpt(candidates: list[Any], max_len: int = 120) -> str | None:
    for cand in candidates:
        cleaned = clean_single_line_text(cand, max_len=max_len)
        if not cleaned:
            continue
        bare = _BOILERPLATE_STRIP_RE.sub("", cleaned).lower()
        if bare in _BOILERPLATE_NOTICES:
            continue
        return cleaned
    return None


def _is_private_or_invalid_host(host: str) -> bool:
    h = host.strip().lower().rstrip(".")
    if not h or h == "localhost" or "." not in h:
        return True
    if any(h.endswith(suf) for suf in _PRIVATE_HOST_SUFFIXES):
        return True
    if any(ch.isspace() or ord(ch) < 32 for ch in h):
        return True
    bare_ip = h[1:-1] if (h.startswith("[") and h.endswith("]")) else h
    try:
        ip = ipaddress.ip_address(bare_ip)
        return not ip.is_global
    except ValueError:
        pass
    return not bool(re.fullmatch(r"[a-z0-9.-]{3,253}", h))


def sanitize_public_url(raw: Any, max_len: int = 240) -> str | None:
    """Validate and return a clean public http(s) URL; reject javascript:/private/secret-bearing URLs."""
    if not isinstance(raw, str):
        return None
    s = raw.strip().strip("\"'<>()（）[]【】").rstrip(".,;，。；)）]】")
    if not s or len(s) > max_len or "@" in s:
        return None
    try:
        parsed = urlsplit(s)
    except ValueError:
        return None
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("https", "http"):
        return None
    if parsed.username or parsed.password:
        return None
    host = parsed.hostname or ""
    if _is_private_or_invalid_host(host):
        return None
    for k, v in parse_qsl(parsed.query, keep_blank_values=True):
        if _SECRET_QUERY_KEY_RE.search(k.strip()):
            return None
        if CPT.SECRET_RE.search(v):
            return None
    if parsed.fragment and CPT.SECRET_RE.search(parsed.fragment):
        return None
    if CPT.SECRET_RE.search(s):
        return None
    return s


def _split_url_candidates(raw: Any) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, list):
        out: list[str] = []
        for item in raw:
            out.extend(_split_url_candidates(item))
        return out
    if not isinstance(raw, str):
        return []
    parts = re.split(r"[;\n|\s]+", raw.strip())
    return [p for p in parts if p]


def pick_public_url(*sources: Any) -> str | None:
    """Pick the best valid public URL across sources, strictly preferring https:// over http://."""
    http_fallback: str | None = None
    for src in sources:
        for cand in _split_url_candidates(src):
            clean = sanitize_public_url(cand)
            if not clean:
                continue
            if clean.lower().startswith("https://"):
                return clean
            if http_fallback is None:
                http_fallback = clean
    return http_fallback


def _strip_html_to_text(raw: Any) -> str:
    if raw is None:
        return ""
    s = html_mod.unescape(str(raw))
    s = _HTML_SCRIPT_STYLE_RE.sub(" ", s)
    s = _HTML_BLOCK_TAG_RE.sub(" ", s)
    s = _MD_LINK_RE.sub(r"\1", s)
    s = _HTML_TAG_RE.sub(" ", s)
    return s


def clean_full_notice(candidates: list[Any], max_len: int = 600) -> str | None:
    """Clean HTML/markdown notice text up to max_len chars while strictly scrubbing secrets/emails."""
    for cand in candidates:
        if cand is None:
            continue
        s = _strip_html_to_text(cand)
        if not s.strip():
            continue
        s = _EMAIL_RE.sub("[已脱敏]", s)
        s = _JWT_SECRET_RE.sub("[已脱敏]", s)
        s = _SK_SECRET_RE.sub("[已脱敏]", s)
        s = _BEARER_SECRET_RE.sub("[已脱敏]", s)
        s = _KV_SECRET_RE.sub("[已脱敏]", s)
        s = _LONG_TOKEN_RE.sub("[已脱敏]", s)
        # Strip any remaining CPT.SECRET_RE hits (e.g. bare '@' or partial keywords)
        s = CPT.SECRET_RE.sub(" ", s)
        s = _MD_NOISE_RE.sub(" ", s)
        s = re.sub(r"(?:\[已脱敏\]\s*){2,}", "[已脱敏] ", s)
        s = re.sub(r"\s+", " ", s).strip()
        if not s:
            continue
        # Ensure removing redaction markers still leaves meaningful non-boilerplate text
        without_redacted = s.replace("[已脱敏]", "")
        bare = _BOILERPLATE_STRIP_RE.sub("", without_redacted).lower()
        if bare in _BOILERPLATE_NOTICES:
            continue
        cleaned = _truncate(s, max_len)
        if CPT.SECRET_RE.search(cleaned):
            cleaned = re.sub(r"\s+", " ", CPT.SECRET_RE.sub(" ", cleaned)).strip()
        if not cleaned or CPT.SECRET_RE.search(cleaned):
            continue
        return cleaned
    return None


def _extract_qq_groups(raw: Any, limit: int = 2) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    items = raw if isinstance(raw, list) else ([raw] if isinstance(raw, str) else [])
    for item in items:
        for part in re.split(r"[;,\n|/、]+", str(item or "")):
            s = part.strip()
            if not s or "http://" in s.lower() or "https://" in s.lower() or CPT.SECRET_RE.search(s):
                continue
            for m in _QQ_DIGITS_RE.finditer(s):
                num = m.group(1)
                if num not in seen:
                    seen.add(num)
                    out.append(num)
                    if len(out) >= limit:
                        return out
    return out


def _extract_telegram_links(raw: Any, limit: int = 2) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    items = raw if isinstance(raw, list) else ([raw] if isinstance(raw, str) else [])
    for item in items:
        for part in re.split(r"[;,\n|\s]+", str(item or "")):
            s = part.strip().rstrip(".,;，。；)）")
            if not s:
                continue
            if s.startswith("@") and re.fullmatch(r"@[A-Za-z][A-Za-z0-9_]{2,31}", s):
                s = f"https://t.me/{s[1:]}"
            elif re.match(r"^(?:t\.me|telegram\.me|telegram\.dog)/", s, re.I):
                s = f"https://{s}"
            clean = sanitize_public_url(s)
            if not clean:
                continue
            host = (urlsplit(clean).hostname or "").lower()
            if host not in _TG_ALLOWED_HOSTS:
                continue
            key = clean.lower()
            if key not in seen:
                seen.add(key)
                out.append(clean)
                if len(out) >= limit:
                    return out
    return out


def _extract_wechat_ids(raw: Any, limit: int = 2) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    items = raw if isinstance(raw, list) else ([raw] if isinstance(raw, str) else [])
    for item in items:
        for part in re.split(r"[;,\n|/、]+", str(item or "")):
            s = _WECHAT_PREFIX_RE.sub("", part.strip()).strip()
            if not s or "http://" in s.lower() or "https://" in s.lower() or "@" in s:
                continue
            if CPT.SECRET_RE.search(s) or not _WECHAT_ID_RE.fullmatch(s):
                continue
            key = s.lower()
            if key not in seen:
                seen.add(key)
                out.append(s)
                if len(out) >= limit:
                    return out
    return out


def _extract_discord_url(raw: Any) -> str | None:
    items = raw if isinstance(raw, list) else ([raw] if isinstance(raw, str) else [])
    for item in items:
        for part in re.split(r"[;,\n|\s]+", str(item or "")):
            s = part.strip().rstrip(".,;，。；)）")
            if not s:
                continue
            if re.match(r"^(?:discord\.gg|discord\.com/invite|discordapp\.com/invite)/", s, re.I):
                s = f"https://{s}"
            clean = sanitize_public_url(s)
            if not clean:
                continue
            host = (urlsplit(clean).hostname or "").lower()
            if host in _DISCORD_ALLOWED_HOSTS:
                return clean
    return None


def load_station_contacts_csv(path: Path) -> dict[str, dict[str, Any]]:
    """Safely read station-contacts.csv (utf-8-sig, NUL-cleaned) and extract public business fields only.

    Never emits personal `emails` or `qq_accounts` to prevent privacy leakage.
    """
    if not path.is_file():
        return {}
    raw_text = path.read_text(encoding="utf-8-sig", errors="replace").replace("\x00", "")
    result: dict[str, dict[str, Any]] = {}
    reader = csv.DictReader(io.StringIO(raw_text))
    for row in reader:
        if not isinstance(row, dict):
            continue
        dom = str(row.get("domain") or "").strip().lower()
        if not dom or "." not in dom or CPT.SECRET_RE.search(dom):
            continue
        docs_url = pick_public_url(row.get("docs_urls"))
        shop_url = pick_public_url(row.get("shop_urls"))
        support_url = pick_public_url(row.get("support_urls"))
        qq_groups = _extract_qq_groups(row.get("qq_groups"), limit=2)
        telegram = _extract_telegram_links(row.get("telegram"), limit=2)
        wechat = _extract_wechat_ids(row.get("wechat"), limit=2)
        discord = _extract_discord_url(row.get("discord"))
        notice_excerpt = clean_full_notice([row.get("notice_excerpt")], max_len=600)
        entry: dict[str, Any] = {
            "docsUrl": docs_url,
            "shopUrl": shop_url,
            "supportUrl": support_url,
            "qqGroups": qq_groups,
            "telegram": telegram,
            "wechat": wechat,
            "discord": discord,
            "noticeExcerpt": notice_excerpt,
        }
        result[dom] = entry
    return result


def extract_login_methods(
    status: dict[str, Any] | None,
    enrichment: dict[str, Any] | None = None,
) -> list[str]:
    """Merge OAuth / OIDC / email login methods from station status flags."""
    st = status if isinstance(status, dict) else {}
    enr = enrichment if isinstance(enrichment, dict) else {}
    has_any_signal = bool(st) or any(
        enr.get(k) is not None
        for k in ("github_oauth", "linuxdo_oauth", "telegram_oauth", "wechat_login", "oidc_enabled", "email_verification", "email_verify_enabled", "register_enabled", "registration_enabled")
    )
    if not has_any_signal:
        return []

    methods: list[str] = []

    def _add(m: str) -> None:
        if m not in methods:
            methods.append(m)

    email_ver = st.get("email_verification") or enr.get("email_verification") or enr.get("email_verify_enabled")
    pwd_disabled = st.get("password_login_enabled") is False
    reg_disabled = st.get("register_enabled") is False and enr.get("registration_enabled") is not True
    if email_ver or (bool(st) and not pwd_disabled and not reg_disabled):
        _add("email")
    if st.get("github_oauth") or enr.get("github_oauth"):
        _add("github")
    if st.get("linuxdo_oauth") or st.get("linuxdo_oauth_enabled") or enr.get("linuxdo_oauth"):
        _add("linuxdo")
    if st.get("telegram_oauth") or enr.get("telegram_oauth"):
        _add("telegram")
    if st.get("wechat_login") or enr.get("wechat_login"):
        _add("wechat")
    if st.get("oidc_enabled") or enr.get("oidc_enabled"):
        _add("oidc")
    return methods


def derive_token_path(
    raw_system: Any,
    status: dict[str, Any] | None = None,
    system_label: str | None = None,
) -> str:
    """Derive API key creation deep-link path by station engine."""
    st = status if isinstance(status, dict) else {}
    probes = (
        str(raw_system or ""),
        str(system_label or ""),
        str(st.get("version") or ""),
        str(st.get("system_name") or ""),
    )
    if any("sub2api" in p.lower() for p in probes):
        return "/keys"
    return "/console/token"


def extract_pay_methods_from_notice(text: Any) -> list[str]:
    """Extract canonical pay methods (alipay/wechat_pay/usdt/card) from cleaned notice/footer text.

    Skips any mention preceded in the same clause by negation phrases (不支持/暂不支持/停止/...).
    """
    if not text:
        return []
    plain = _strip_html_to_text(text)
    plain = re.sub(r"\s+", " ", plain).strip()
    if not plain:
        return []
    found: list[str] = []
    for clause in _NOTICE_CLAUSE_SPLIT_RE.split(plain):
        c = clause.strip()
        if not c:
            continue
        for code, pat in _NOTICE_PAY_PATTERNS:
            if code in found:
                continue
            for m in pat.finditer(c):
                # Anchor prefix before the actual payment keyword group (not a leading verb like "支持")
                anchor = m.start()
                for gi in range(1, len(m.groups()) + 1):
                    if m.group(gi) is not None:
                        anchor = m.start(gi)
                        break
                prefix = c[max(0, anchor - 32) : anchor]
                neg = list(_PAY_NEGATION_RE.finditer(prefix))
                if neg:
                    tail_after_neg = prefix[neg[-1].end() :]
                    if not _PAY_POSITIVE_OVERRIDE_RE.search(tail_after_neg):
                        continue
                found.append(code)
                break
    order = {code: idx for idx, (code, _) in enumerate(_NOTICE_PAY_PATTERNS)}
    found.sort(key=lambda code: order.get(code, 99))
    return found


def load_station_intel_dimensions(path: Path) -> dict[str, dict[str, Any]]:
    """Load offline 4-dimension station intel snapshot; return {} safely when absent."""
    if not path.is_file():
        return {}
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(doc, dict):
        return {}
    mapping = doc.get("byDomain") if isinstance(doc.get("byDomain"), dict) else doc.get("stations")
    if not isinstance(mapping, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for raw_dom, rec in mapping.items():
        dom = str(raw_dom or "").strip().lower()
        if not dom or CPT.SECRET_RE.search(dom) or not isinstance(rec, dict) or not rec:
            continue
        out[dom] = rec
    return out


def _clean_intel_str_list(raw: Any, *, max_items: int = 8, max_len: int = 64) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        s = re.sub(r"\s+", " ", item).strip()
        if not s or len(s) > max_len or CPT.SECRET_RE.search(s):
            continue
        if s not in seen:
            seen.add(s)
            out.append(s)
            if len(out) >= max_items:
                break
    return out


def _sanitize_intel_policy(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    redlines = _clean_intel_str_list(raw.get("redlines"), max_items=10, max_len=32)
    perks = _clean_intel_str_list(raw.get("perks"), max_items=10, max_len=32)
    if not redlines and not perks:
        return None
    out: dict[str, Any] = {}
    if redlines:
        out["redlines"] = redlines
        ex = raw.get("excerpt")
        if isinstance(ex, str):
            ex_clean = _truncate(re.sub(r"\s+", " ", ex).strip(), 150)
            if ex_clean and not CPT.SECRET_RE.search(ex_clean):
                out["excerpt"] = ex_clean
    if perks:
        out["perks"] = perks
    return out


def _sanitize_intel_owner_cluster(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    cid = str(raw.get("clusterId") or "").strip()
    size = raw.get("size")
    if not cid or len(cid) > 48 or CPT.SECRET_RE.search(cid):
        return None
    if type(size) is not int or size < 2:
        return None
    out: dict[str, Any] = {"clusterId": cid, "size": size}
    signals = _clean_intel_str_list(raw.get("signals"), max_items=8, max_len=24)
    if signals:
        out["signals"] = signals
    siblings = [
        s for s in _clean_intel_str_list(raw.get("siblings"), max_items=5, max_len=128)
        if "." in s and "@" not in s
    ]
    if siblings:
        out["siblings"] = siblings
    return out


def _sanitize_intel_time_of_day(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}

    def _rate(val: Any) -> float | None:
        if val is None:
            return None
        if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val)):
            f = float(val)
            if 0.0 <= f <= 100.0:
                return round(f, 1)
        return None

    def _nonneg_int(val: Any) -> int | None:
        if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val)) and float(val) >= 0:
            return int(round(float(val)))
        return None

    has_ts = any(k in raw for k in ("peakSamples", "daySamples", "offpeakSamples"))
    if has_ts:
        p_s = _nonneg_int(raw.get("peakSamples")) or 0
        d_s = _nonneg_int(raw.get("daySamples")) or 0
        o_s = _nonneg_int(raw.get("offpeakSamples")) or 0
        if p_s > 0 or d_s > 0 or o_s > 0:
            p_rate = _rate(raw.get("peakRate")) if p_s >= 3 else None
            d_rate = _rate(raw.get("dayRate")) if d_s >= 3 else None
            o_rate = _rate(raw.get("offpeakRate")) if o_s >= 3 else None
            p_ms = _nonneg_int(raw.get("peakMedianMs")) if p_s >= 3 else None
            out["peakRate"] = p_rate
            out["peakSamples"] = p_s
            if p_ms is not None:
                out["peakMedianMs"] = p_ms
            out["dayRate"] = d_rate
            out["daySamples"] = d_s
            out["offpeakRate"] = o_rate
            out["offpeakSamples"] = o_s

    for key in ("priceHikes90d", "priceDrops90d", "modelsRemoved90d"):
        cnt = _nonneg_int(raw.get(key))
        if cnt is not None and cnt > 0:
            out[key] = cnt

    return out if out else None


_IMAGE_PX_RE = re.compile(r"^\s*(\d{1,5})\s*[xX×*]\s*(\d{1,5})\s*$")


def _sanitize_intel_capability(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    probed_at = str(raw.get("probedAt") or "").strip()
    if not probed_at or len(probed_at) > 40 or CPT.SECRET_RE.search(probed_at):
        return None

    image_model_raw = raw.get("imageModel")
    image_model: str | None = None
    if isinstance(image_model_raw, str):
        im_clean = re.sub(r"\s+", " ", image_model_raw).strip()
        if im_clean and len(im_clean) <= 80 and im_clean.lower() != "unknown" and not CPT.SECRET_RE.search(im_clean):
            image_model = im_clean

    model = re.sub(r"\s+", " ", str(raw.get("model") or "")).strip()
    if not model or model.lower() == "unknown":
        model = image_model or ""
    if not model or len(model) > 80 or CPT.SECRET_RE.search(model):
        return None

    out: dict[str, Any] = {"probedAt": probed_at, "model": model}
    metrics = 0
    for key in (
        "modelMatch",
        "toolCallOk",
        "promptCacheHit",
        "thinkingOk",
        "billingConsistent",
        "errorStillCharged",
        "concurrencyOk",
        "rateLimited429",
        "context16kOk",
    ):
        val = raw.get(key)
        if isinstance(val, bool):
            out[key] = val
            metrics += 1

    br = raw.get("billingRatio")
    if isinstance(br, (int, float)) and not isinstance(br, bool) and math.isfinite(float(br)) and 0.0 <= float(br) <= 10000.0:
        out["billingRatio"] = round(float(br), 4)
        metrics += 1

    if image_model:
        out["imageModel"] = image_model

    px_raw = raw.get("imageActualPx")
    if isinstance(px_raw, str) and not CPT.SECRET_RE.search(px_raw):
        px_m = _IMAGE_PX_RE.fullmatch(px_raw)
        if px_m:
            w, h = int(px_m.group(1)), int(px_m.group(2))
            if 1 <= w <= 65536 and 1 <= h <= 65536:
                out["imageActualPx"] = f"{w}x{h}"
                metrics += 1

    img_lat = raw.get("imageLatencyMs")
    if (
        isinstance(img_lat, (int, float))
        and not isinstance(img_lat, bool)
        and math.isfinite(float(img_lat))
        and 0.0 <= float(img_lat) <= 600_000.0
    ):
        out["imageLatencyMs"] = int(round(float(img_lat)))
        metrics += 1

    ttft = raw.get("ttftMs")
    if isinstance(ttft, (int, float)) and not isinstance(ttft, bool) and math.isfinite(float(ttft)) and 0.0 <= float(ttft) <= 600_000.0:
        out["ttftMs"] = int(round(float(ttft)))
        metrics += 1
    tps = raw.get("tps")
    if isinstance(tps, (int, float)) and not isinstance(tps, bool) and math.isfinite(float(tps)) and 0.0 <= float(tps) <= 100_000.0:
        out["tps"] = round(float(tps), 2)
        metrics += 1
    if metrics == 0:
        return None
    src = str(raw.get("source") or "").strip()
    if src and len(src) <= 48 and not CPT.SECRET_RE.search(src):
        out["source"] = src
    return out


def build_station_dossier_extra_entry(
    *,
    full_notice: str | None,
    docs_url: str | None,
    shop_url: str | None,
    support_url: str | None,
    qq_groups: list[str],
    telegram: list[str],
    wechat: list[str],
    discord: str | None,
    login_methods: list[str],
    token_path: str | None,
    policy: dict[str, Any] | None = None,
    owner_cluster: dict[str, Any] | None = None,
    time_of_day: dict[str, Any] | None = None,
    capability: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Assemble a compact, secret-free per-station dossier-extra record."""
    entry: dict[str, Any] = {}
    if full_notice and not CPT.SECRET_RE.search(full_notice):
        entry["fullNotice"] = _truncate(full_notice, 600)
    if docs_url and not CPT.SECRET_RE.search(docs_url):
        entry["docsUrl"] = docs_url
    if shop_url and not CPT.SECRET_RE.search(shop_url):
        entry["shopUrl"] = shop_url
    if support_url and not CPT.SECRET_RE.search(support_url):
        entry["supportUrl"] = support_url
    if qq_groups:
        entry["qqGroups"] = qq_groups[:2]
    if telegram:
        entry["telegram"] = telegram[:2]
    if wechat:
        entry["wechat"] = wechat[:2]
    if discord and not CPT.SECRET_RE.search(discord):
        entry["discord"] = discord
    if login_methods:
        entry["loginMethods"] = login_methods
    if token_path and re.fullmatch(r"/[A-Za-z0-9/_-]{1,64}", token_path):
        entry["tokenPath"] = token_path
    clean_policy = _sanitize_intel_policy(policy)
    if clean_policy:
        entry["policy"] = clean_policy
    clean_cluster = _sanitize_intel_owner_cluster(owner_cluster)
    if clean_cluster:
        entry["ownerCluster"] = clean_cluster
    clean_tod = _sanitize_intel_time_of_day(time_of_day)
    if clean_tod:
        entry["timeOfDay"] = clean_tod
    clean_cap = _sanitize_intel_capability(capability)
    if clean_cap:
        entry["capability"] = clean_cap
    return entry


def serialize_station_dossier_extra(
    by_domain: dict[str, dict[str, Any]],
    generated_at: str | None = None,
    max_bytes: int = DOSSIER_EXTRA_MAX_BYTES,
) -> str:
    """Serialize station-dossier-extra.json through CPT.checked_json with a strict <= 6 MiB ceiling."""
    stamp = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    clean_map: dict[str, dict[str, Any]] = {}
    for dom, rec in sorted(by_domain.items()):
        if not dom or CPT.SECRET_RE.search(dom) or not isinstance(rec, dict) or not rec:
            continue
        clean_map[dom] = dict(rec)

    def _encode(mapping: dict[str, dict[str, Any]]) -> str:
        return CPT.checked_json(
            {
                "schema": "station_dossier_extra_v1",
                "generatedAt": stamp,
                "byDomain": mapping,
            }
        )

    raw = _encode(clean_map)
    if len(raw.encode("utf-8")) <= max_bytes:
        return raw

    # Step 1: Trim low-priority policy excerpts & empty/null nested keys first
    trimmed: dict[str, dict[str, Any]] = {}
    for dom, rec in clean_map.items():
        copy = dict(rec)
        if isinstance(copy.get("policy"), dict):
            pol = {k: v for k, v in copy["policy"].items() if k != "excerpt" and v not in (None, [], "")}
            if pol:
                copy["policy"] = pol
            else:
                copy.pop("policy", None)
        if isinstance(copy.get("timeOfDay"), dict):
            tod = {k: v for k, v in copy["timeOfDay"].items() if v is not None}
            if tod:
                copy["timeOfDay"] = tod
            else:
                copy.pop("timeOfDay", None)
        trimmed[dom] = copy
    raw = _encode(trimmed)
    if len(raw.encode("utf-8")) <= max_bytes:
        return raw

    # Step 2: Trim fullNotice progressively if snapshot still approaches ceiling
    for cap in (400, 260, 160):
        step_map: dict[str, dict[str, Any]] = {}
        for dom, rec in trimmed.items():
            copy = dict(rec)
            fn = copy.get("fullNotice")
            if isinstance(fn, str) and len(fn) > cap:
                copy["fullNotice"] = _truncate(fn, cap)
            step_map[dom] = copy
        trimmed = step_map
        raw = _encode(trimmed)
        if len(raw.encode("utf-8")) <= max_bytes:
            return raw

    # Step 3: Drop bare default-only entries (only tokenPath == "/console/token")
    pruned = {
        dom: rec
        for dom, rec in trimmed.items()
        if not (len(rec) == 1 and rec.get("tokenPath") == "/console/token")
    }
    raw = _encode(pruned)
    if len(raw.encode("utf-8")) <= max_bytes:
        return raw

    # Step 4: Drop low-sample timeOfDay entries that carry no >=3 rate and no 90d counts
    slimmed: dict[str, dict[str, Any]] = {}
    for dom, rec in pruned.items():
        copy = dict(rec)
        tod = copy.get("timeOfDay")
        if isinstance(tod, dict):
            has_signal = any(
                tod.get(k) is not None
                for k in ("peakRate", "dayRate", "offpeakRate", "priceHikes90d", "priceDrops90d", "modelsRemoved90d")
            )
            if not has_signal:
                copy.pop("timeOfDay", None)
        if copy:
            slimmed[dom] = copy
    raw = _encode(slimmed)
    if len(raw.encode("utf-8")) > max_bytes:
        raise ValueError(f"station-dossier-extra.json exceeds {max_bytes} bytes ({len(raw.encode('utf-8'))})")
    return raw


def _parse_date_value(val: Any) -> str | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        ts = float(val)
        if ts > 1e12:
            ts /= 1000.0
        if 1_500_000_000 <= ts <= 2_500_000_000:
            return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d")
        return None
    s = str(val).strip()
    if not s:
        return None
    m = _ISO_DATE_RE.search(s)
    if not m:
        return None
    year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if 2015 <= year <= 2035 and 1 <= month <= 12 and 1 <= day <= 31:
        return f"{year:04d}-{month:02d}-{day:02d}"
    return None


def parse_last_announcement_at(
    status: dict[str, Any] | None,
    shots_entry: dict[str, Any] | None = None,
) -> str | None:
    st = status if isinstance(status, dict) else {}
    direct = _parse_date_value(st.get("last_announcement_at"))
    if direct:
        return direct

    for source in (st.get("announcements"), (shots_entry or {}).get("announcements") if isinstance(shots_entry, dict) else None):
        if not isinstance(source, list):
            continue
        dates: list[str] = []
        for item in source[:10]:
            if not isinstance(item, dict):
                continue
            for key in ("publishDate", "publish_date", "date", "created_at", "createdAt", "updated_at"):
                parsed = _parse_date_value(item.get(key))
                if parsed:
                    dates.append(parsed)
                    break
        if dates:
            return max(dates)
    return None


def extract_announcement_texts(
    status: dict[str, Any] | None,
    shots_entry: dict[str, Any] | None = None,
) -> list[str]:
    out: list[str] = []
    for source in (
        (status or {}).get("announcements") if isinstance(status, dict) else None,
        (shots_entry or {}).get("announcements") if isinstance(shots_entry, dict) else None,
    ):
        if not isinstance(source, list):
            continue
        for item in source[:3]:
            if not isinstance(item, dict):
                continue
            for key in ("excerpt", "title", "content"):
                val = item.get(key)
                if isinstance(val, str) and val.strip():
                    out.append(val)
    return out


def build_system_label(
    raw_system: Any,
    enrichment: dict[str, Any] | None,
    status: dict[str, Any] | None,
) -> str | None:
    st = status if isinstance(status, dict) else {}
    enr = enrichment if isinstance(enrichment, dict) else {}
    sys_raw = str(raw_system or enr.get("system") or "").strip().lower()
    ver = str(st.get("version") or "").strip()
    ver_low = ver.lower()
    sname_low = str(st.get("system_name") or "").strip().lower()

    engine: str | None = None
    if "rix" in ver_low or "rix" in sys_raw or "rixapi" in sname_low or "rix api" in sname_low:
        engine = "RixAPI"
    elif sys_raw == "sub2api" or "sub2api" in ver_low:
        engine = "Sub2API"
    elif sys_raw == "voapi" or "voapi" in ver_low:
        engine = "VoAPI"
    elif sys_raw in ("one-api", "oneapi") or "one-api" in ver_low:
        engine = "One API"
    elif sys_raw in ("new-api", "newapi"):
        engine = "New API"
    elif sys_raw == "api-gateway":
        engine = "API Gateway"
    elif _SEMVER_RE.search(ver):
        engine = "New API"

    if not engine:
        return None

    short_ver: str | None = None
    if ver and ver_low not in ("v0.0.0", "0.0.0", "dev", "unknown", "latest"):
        m = _SEMVER_RE.search(ver)
        if m:
            sv = m.group(1)
            if not sv.lower().startswith("v"):
                sv = f"v{sv}"
            if sv.lower() not in ("v0.0.0", "v0.0"):
                short_ver = sv

    if short_ver:
        candidate = f"{engine} {short_ver}"
        if len(candidate) <= 24:
            return candidate
    return _truncate(engine, 24)


def build_contact_badges(
    contacts: dict[str, Any] | None,
    enrichment: dict[str, Any] | None,
    status_page: dict[str, Any] | None,
) -> list[str]:
    cts = contacts if isinstance(contacts, dict) else {}
    enr = enrichment if isinstance(enrichment, dict) else {}
    badges: list[str] = []
    seen: set[str] = set()

    def add(label: str) -> None:
        item = _truncate(label.strip(), 22)
        if item and item not in seen:
            seen.add(item)
            badges.append(item)

    # 1. QQ group
    qq_val: str | None = None
    for src in (cts.get("qq_groups"), enr.get("qq_groups")):
        if isinstance(src, list):
            for entry in src:
                m = _QQ_DIGITS_RE.search(str(entry or ""))
                if m:
                    qq_val = m.group(1)
                    break
        elif isinstance(src, str):
            m = _QQ_DIGITS_RE.search(src)
            if m:
                qq_val = m.group(1)
        if qq_val:
            break
    if qq_val:
        add(f"QQ群:{qq_val}")

    # 2. Telegram
    tg_badge: str | None = None
    for src in (cts.get("telegram"), enr.get("telegram")):
        items = src if isinstance(src, list) else ([src] if isinstance(src, str) else [])
        for entry in items:
            s = str(entry or "").strip()
            if not s:
                continue
            m = _TG_HANDLE_RE.search(s)
            if m:
                handle = m.group(1).strip("/")
                if handle.startswith("+") or handle.lower() == "joinchat":
                    tg_badge = tg_badge or "TG群"
                else:
                    tg_badge = f"TG:@{handle}"
                    break
            elif s.startswith("@") and len(s) > 2:
                tg_badge = f"TG:{s}"
                break
            else:
                tg_badge = tg_badge or "TG群"
        if tg_badge and tg_badge.startswith("TG:@"):
            break
    if tg_badge:
        add(tg_badge)

    # 3. WeChat
    if cts.get("wechat"):
        add("微信客服")

    # 4. Discord
    if cts.get("discord"):
        add("Discord")

    # 5. Email
    if cts.get("emails"):
        add("邮箱客服")

    # 6. Fallback generic human contact
    if not badges and (cts.get("qq_accounts") or cts.get("support_urls") or enr.get("contact_info")):
        add("在线客服")

    # 7. Docs / Card shop / Status page
    if cts.get("docs_urls") or enr.get("doc_url"):
        add("文档")
    if cts.get("shop_urls"):
        add("发卡网")
    if isinstance(status_page, dict) and status_page.get("url"):
        add("状态页")

    return badges[:5]


def _parse_ratio(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
        if math.isfinite(val) and 0 <= val <= 10000:
            return round(val, 4)
    except (TypeError, ValueError):
        pass
    return None


def _clean_group_desc(group_name: str, raw_desc: Any, max_len: int = 36) -> str | None:
    desc = clean_single_line_text(raw_desc, max_len=max_len)
    if not desc:
        return None
    if desc.lower() == group_name.strip().lower():
        return None
    return desc


def _group_sort_key(
    group_name: str,
    ratio: float | None,
    mask: int,
    short_desc: str | None,
    prioritize_default: bool = False,
) -> tuple[Any, ...]:
    is_default = group_name.strip().lower() == "default"
    has_specific_mask = bool(mask & ~_PROMO_WELFARE_BITS)
    if prioritize_default:
        if has_specific_mask:
            tier = 0
        elif is_default:
            tier = 1
        elif mask != 0:
            tier = 2
        else:
            tier = 3
    else:
        if has_specific_mask:
            tier = 0
        elif mask != 0:
            tier = 1
        elif is_default:
            tier = 2
        else:
            tier = 3
    return (
        tier,
        -mask.bit_count(),
        0 if short_desc else 1,
        ratio if ratio is not None else 9999.0,
        group_name.lower(),
    )


_CLOSED_PLAT_LABEL = {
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


def build_closed_catalog_group_summary(
    groups_list: Any,
    limit: int = 8,
) -> tuple[int, list[list[Any]]]:
    """Convert verified closed-catalog / postlogin group list into (channel_mask, group_summary tuples)."""
    if not isinstance(groups_list, list) or not groups_list:
        return 0, []
    total_mask = 0
    rows: list[tuple[tuple[Any, ...], list[Any], str]] = []
    seen: set[str] = set()
    for item in groups_list[:40]:
        if not isinstance(item, dict):
            continue
        raw_g = str(item.get("name") or "").strip()
        if not raw_g or SECRET_RE.search(raw_g):
            continue
        low = raw_g.lower()
        if low in seen:
            continue
        seen.add(low)
        plat = str(item.get("platform") or "").strip().lower()
        plat_lbl = _CLOSED_PLAT_LABEL.get(plat, plat.upper() if plat and len(plat) <= 8 else "")
        sub_t = str(item.get("subscription_type") or "").strip().lower()
        raw_desc = str(item.get("desc") or "").strip()
        if raw_desc and SECRET_RE.search(raw_desc):
            raw_desc = ""
        desc_parts: list[str] = []
        if plat_lbl:
            desc_parts.append(plat_lbl)
        if sub_t == "subscription":
            desc_parts.append("套餐")
        if raw_desc and raw_desc.lower() != low:
            desc_parts.append(_truncate(raw_desc, 22))
        short_desc = _truncate(" · ".join(desc_parts), 36) if desc_parts else None
        ratio = _parse_ratio(item.get("ratio") if item.get("ratio") is not None else item.get("rate_multiplier"))
        mask = CT.extract_channel_mask(f"{raw_g} {plat} {short_desc or ''}")
        total_mask |= mask
        g_label = _truncate(raw_g, 28)
        sort_k = _group_sort_key(raw_g, ratio, mask, short_desc, prioritize_default=False)
        rows.append((sort_k, [g_label, ratio, mask, short_desc], g_label.lower()))
    rows.sort(key=lambda x: x[0])
    out: list[list[Any]] = []
    seen_out: set[str] = set()
    for _, entry, key_low in rows:
        if key_low in seen_out:
            continue
        seen_out.add(key_low)
        out.append(entry)
        if len(out) >= limit:
            break
    return total_mask, out


def build_group_summary(
    usable_group: dict[str, Any] | None,
    group_ratio: dict[str, Any] | None,
    limit: int = 6,
) -> tuple[int, list[list[Any]]]:
    """Return (union_channel_mask_across_all_groups, top_group_summary_tuples)."""
    ug = usable_group if isinstance(usable_group, dict) else {}
    gr = group_ratio if isinstance(group_ratio, dict) else {}

    all_names: list[str] = []
    seen_raw: set[str] = set()
    for src in (ug, gr):
        for k in src.keys():
            g = str(k or "").strip()
            if g and g not in seen_raw:
                seen_raw.add(g)
                all_names.append(g)

    total_mask = 0
    rows: list[tuple[tuple[Any, ...], list[Any], str]] = []
    for raw_g in all_names:
        raw_desc = ug.get(raw_g)
        mask = CT.extract_channel_mask(f"{raw_g} {raw_desc or ''}")
        total_mask |= mask
        ratio = _parse_ratio(gr.get(raw_g))
        short_desc = _clean_group_desc(raw_g, raw_desc, max_len=36)
        g_label = _truncate(raw_g, 28)
        sort_k = _group_sort_key(raw_g, ratio, mask, short_desc, prioritize_default=False)
        rows.append((sort_k, [g_label, ratio, mask, short_desc], g_label.lower()))

    rows.sort(key=lambda x: x[0])
    out: list[list[Any]] = []
    seen_out: set[str] = set()
    for _, entry, key_low in rows:
        if key_low in seen_out:
            continue
        seen_out.add(key_low)
        out.append(entry)
        if len(out) >= limit:
            break
    return total_mask, out


def build_model_groups(
    enable_groups: Any,
    usable_group: dict[str, Any] | None,
    group_ratio: dict[str, Any] | None,
    limit: int = 5,
) -> tuple[int, list[list[Any]]]:
    """Return (union_channel_mask_across_enable_groups, top_model_group_tuples)."""
    if not isinstance(enable_groups, list) or not enable_groups:
        return 0, []
    ug = usable_group if isinstance(usable_group, dict) else {}
    gr = group_ratio if isinstance(group_ratio, dict) else {}
    ug_ci = {str(k).strip().lower(): v for k, v in ug.items() if k is not None}
    gr_ci = {str(k).strip().lower(): v for k, v in gr.items() if k is not None}

    groups_mask = 0
    rows: list[tuple[tuple[Any, ...], list[Any], str]] = []
    seen_raw: set[str] = set()
    for item in enable_groups:
        raw_g = str(item or "").strip()
        if not raw_g:
            continue
        low = raw_g.lower()
        if low in seen_raw:
            continue
        seen_raw.add(low)
        raw_desc = ug.get(raw_g) if raw_g in ug else ug_ci.get(low)
        raw_ratio = gr.get(raw_g) if raw_g in gr else gr_ci.get(low)
        mask = CT.extract_channel_mask(f"{raw_g} {raw_desc or ''}")
        groups_mask |= mask
        ratio = _parse_ratio(raw_ratio)
        short_desc = _clean_group_desc(raw_g, raw_desc, max_len=36)
        g_label = _truncate(raw_g, 28)
        sort_k = _group_sort_key(raw_g, ratio, mask, short_desc, prioritize_default=True)
        rows.append((sort_k, [g_label, ratio, mask, short_desc], g_label.lower()))

    rows.sort(key=lambda x: x[0])
    out: list[list[Any]] = []
    seen_out: set[str] = set()
    for _, entry, key_low in rows:
        if key_low in seen_out:
            continue
        seen_out.add(key_low)
        out.append(entry)
        if len(out) >= limit:
            break
    return groups_mask, out


def _signup_bonus_tuple(facts: Any) -> list[Any] | None:
    if not isinstance(facts, dict):
        return None

    def amount(value: Any) -> float | None:
        return value if type(value) in (int, float) and 0.05 <= value <= 100 else None

    observed = amount(facts.get("observed_usd"))
    declared = amount(facts.get("declared_usd"))
    checkin = facts.get("checkin_enabled") is True
    if observed is None and declared is None and not checkin:
        return None  # A timestamp alone is not evidence of a bonus.
    stamp = facts.get("observed_at")
    observed_at = stamp[:20] or None if isinstance(stamp, str) and not SECRET_RE.search(stamp) else None
    return [observed, declared, int(checkin), observed_at]


def _overall_stability_tuple(facts: Any) -> list[Any] | None:
    if not isinstance(facts, dict):
        return None

    def count(value: Any) -> int | None:
        return value if type(value) is int and 0 <= value <= 2**53 - 1 else None

    uptime = facts.get("uptime7d")
    latency = facts.get("liveStatusMs")
    metrics = [
        uptime if type(uptime) in (int, float) and 0 <= uptime <= 100 else None,
        count(facts.get("samples30d")),
        count(facts.get("stableDays")),
        latency if type(latency) is int and 1 <= latency <= 60000 else None,
    ]
    challenged = facts.get("cfChallenged") is True
    if not challenged and all(metric is None for metric in metrics):
        return None
    return [*metrics, int(challenged)]


def main() -> None:
    tracked_slugs = set(EXTRA_TRACKED_SLUGS)
    core_path = SNAP_DIR / "core.json"
    core_doc: dict[str, Any] = {}
    if core_path.exists():
        core_doc = json.loads(core_path.read_text(encoding="utf-8"))
        for f in core_doc.get("flagships") or []:
            if isinstance(f, dict) and f.get("slug"):
                tracked_slugs.add(str(f["slug"]).lower())

    # Load deterministic local assets
    enrichment_map = load_json_dict(DATA_DIR / "deep-enrichment.json", "stations")
    contacts_map = load_json_dict(DATA_DIR / "station-contacts.json", "stations")
    csv_contacts_map = load_station_contacts_csv(DATA_DIR / "ops" / "station-contacts.csv")
    intel_dims_map = load_station_intel_dimensions(DATA_DIR / "ops" / "station-intel-dimensions.json")
    status_pages_map = load_json_dict(DATA_DIR / "status-pages.json", "stations")
    infra_profile_map = load_json_dict(DATA_DIR / "infra-profile.json", "stations")
    iframe_map = load_json_dict(DATA_DIR / "iframe-policies.json", "stations")
    rate_topup_facts_map = load_json_dict(DATA_DIR / "ops" / "rate-topup-facts.json", "stations")
    postlogin_map = load_json_dict(POSTLOGIN_FACTS_FILE, "stations")
    closed_catalog_map = load_json_dict(DATA_DIR / "closed-catalog.json", "stations")
    signup_bonus_map = load_json_dict(SIGNUP_BONUS_FACTS_FILE, "stations")
    overall_stability_map = load_json_dict(OVERALL_STABILITY_FACTS_FILE, "stations")
    monitors_doc = load_json_dict(EXTERNAL_MONITORS_FACTS_FILE)
    external_monitors_map = monitors_doc.get("monitors") or monitors_doc.get("stations") or monitors_doc.get("byDomain")
    if not isinstance(external_monitors_map, dict) or monitors_doc.get("scope") not in (None, "station_external"):
        external_monitors_map = {}
    shots_manifest_raw = load_json_dict(DATA_DIR / "shots" / "manifest.json", "stations")
    shots_map: dict[str, dict[str, Any]] = {
        str(k).strip().lower(): v
        for k, v in shots_manifest_raw.items()
        if isinstance(v, dict)
    }
    shots_with_images: set[str] = {
        dom
        for dom, ent in shots_map.items()
        if isinstance(ent.get("shots"), list) and len(ent["shots"]) > 0
    }

    # Station metadata from stations.json (for topup_price, has_free, ds_in, topup_note)
    station_meta: dict[str, dict[str, Any]] = {}
    stations_path = SNAP_DIR / "stations.json"
    if stations_path.exists():
        st_doc = json.loads(stations_path.read_text(encoding="utf-8"))
        for row in st_doc.get("rows") or []:
            if isinstance(row, list) and len(row) > 17 and row[0]:
                dom = str(row[0]).lower()
                flags = int(row[6] or 0)
                station_meta[dom] = {
                    "name": str(row[1] or dom),
                    "has_free": bool(flags & 2),
                    "status": row[5],
                    "topup_price": row[17],
                    "ds_in": row[32] if len(row) > 32 else None,
                    "fetched_at": row[35] if len(row) > 35 else None,
                    "topup_note": str(row[41]) if len(row) > 41 and row[41] else "",
                }

    # Pre-scan raw files for per-model evidence + status.min_topup + verified_topup_cny + Schema 3 fields
    raw_min_topup: dict[str, float] = {}
    raw_fetched_at: dict[str, str] = {}
    raw_verified_topup: dict[str, bool] = {}
    raw_status_slim: dict[str, dict[str, Any]] = {}
    raw_system_map: dict[str, str] = {}
    raw_channel_mask: dict[str, int] = {}
    raw_group_summary: dict[str, list[list[Any]]] = {}
    raw_ann_texts: dict[str, list[str]] = {}
    raw_last_ann: dict[str, str] = {}
    raw_full_notice: dict[str, str] = {}
    raw_footer_text: dict[str, str] = {}
    official_prices = load_official_prices(SNAP_DIR / "models.json")
    raw_anchor_samples: dict[str, dict[str, dict[str, Any]]] = {}
    models_ev: dict[str, dict[str, list]] = {slug: {} for slug in sorted(tracked_slugs)}

    raw_files = sorted(glob.glob(str(RAW_DIR / "*.json.gz")))
    scanned = 0
    matched_models = 0

    def read_receipt(fpath):
        dom_guess = Path(fpath).name[:-8].lower()
        if station_meta and dom_guess not in station_meta:
            return None
        try:
            with gzip.open(fpath, "rt", encoding="utf-8") as fh:
                return dom_guess, json.load(fh)
        except Exception:
            return None

    def ordered_receipts():
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=8) as pool:
            for start in range(0, len(raw_files), 32):
                yield from pool.map(read_receipt, raw_files[start:start+32])

    for result in ordered_receipts():
        if result is None:
            continue
        dom_guess, doc = result
        scanned += 1
        dom = str(doc.get("domain") or dom_guess).strip().lower()
        status = doc.get("status") if isinstance(doc.get("status"), dict) else {}
        fetched_at = doc.get("fetched_at") or doc.get("fetchedAt") or None
        if fetched_at:
            raw_fetched_at[dom] = str(fetched_at)[:19]
        if doc.get("system"):
            raw_system_map[dom] = str(doc.get("system"))
        if isinstance(status, dict) and status.get("verified_topup_cny"):
            raw_verified_topup[dom] = True
        if isinstance(status, dict):
            raw_status_slim[dom] = {
                "price": status.get("price"),
                "usd_exchange_rate": status.get("usd_exchange_rate"),
                "quota_display_type": status.get("quota_display_type"),
                "version": status.get("version"),
                "pay_online": status.get("pay_online"),
                "payment_methods": status.get("payment_methods"),
                "system_name": status.get("system_name"),
                "verified_topup_cny": status.get("verified_topup_cny"),
                "github_oauth": status.get("github_oauth"),
                "linuxdo_oauth": status.get("linuxdo_oauth"),
                "linuxdo_oauth_enabled": status.get("linuxdo_oauth_enabled"),
                "telegram_oauth": status.get("telegram_oauth"),
                "wechat_login": status.get("wechat_login"),
                "oidc_enabled": status.get("oidc_enabled"),
                "password_login_enabled": status.get("password_login_enabled"),
                "checkin_enabled": status.get("checkin_enabled"),
                "web_playground": status.get("web_playground"),
                "enable_drawing": status.get("enable_drawing"),
                "enable_task": status.get("enable_task"),
                "purchase_subscription_enabled": status.get("purchase_subscription_enabled"),
                "subscription_enabled": status.get("subscription_enabled"),
                "self_use_mode_enabled": status.get("self_use_mode_enabled"),
                "register_enabled": status.get("register_enabled") if status.get("register_enabled") is not None else status.get("RegisterEnabled"),
                "email_verification": status.get("email_verification"),
                "turnstile_check": status.get("turnstile_check"),
                "min_topup": status.get("min_topup"),
                "topup_min": status.get("topup_min"),
                "min_recharge": status.get("min_recharge"),
                "quota_min_topup": status.get("quota_min_topup"),
                "enable_online_topup": status.get("enable_online_topup"),
                "enable_stripe_topup": status.get("enable_stripe_topup"),
                "stripe_enabled": status.get("stripe_enabled"),
                "stripe_min_topup": status.get("stripe_min_topup"),
                "stripe_unit_price": status.get("stripe_unit_price"),
                "top_up_link": status.get("top_up_link"),
                "CustomAvailablePayMethods": status.get("CustomAvailablePayMethods"),
                "AlipayFaceToFaceEnabled": status.get("AlipayFaceToFaceEnabled"),
                "customUsdtRate": status.get("customUsdtRate"),
                "customPayPalUsdRate": status.get("customPayPalUsdRate"),
                "docs_link": status.get("docs_link"),
            }
            ann_texts = extract_announcement_texts(status, shots_map.get(dom))
            if ann_texts:
                raw_ann_texts[dom] = ann_texts
            last_ann = parse_last_announcement_at(status, shots_map.get(dom))
            if last_ann:
                raw_last_ann[dom] = last_ann
            st_full_notice = clean_full_notice([status.get("notice"), status.get("system_notice")], max_len=600)
            if st_full_notice:
                raw_full_notice[dom] = st_full_notice
            footer_parts = [
                _strip_html_to_text(x).strip()
                for x in (status.get("footer_html"), status.get("footer_excerpt"))
                if isinstance(x, str) and x.strip()
            ]
            if footer_parts:
                raw_footer_text[dom] = " ".join(footer_parts)[:600]

        enr = enrichment_map.get(dom) or {}
        topup_note = (station_meta.get(dom) or {}).get("topup_note") or ""
        mt = parse_min_topup(status, [topup_note, str(enr.get("notice_excerpt") or "")])
        if mt is not None:
            raw_min_topup[dom] = mt

        pricing = doc.get("pricing") if isinstance(doc.get("pricing"), dict) else {}
        usable_group = pricing.get("usable_group") if isinstance(pricing.get("usable_group"), dict) else {}
        group_ratio = pricing.get("group_ratio") if isinstance(pricing.get("group_ratio"), dict) else {}

        # P1: rate-independent price anchors, only for stations whose interface rate is the ambiguous 7.3 default
        tp_meta = (station_meta.get(dom) or {}).get("topup_price")
        if official_prices and isinstance(tp_meta, (int, float)) and abs(float(tp_meta) - 7.3) < 0.05:
            try:
                anchor_quotes, _ = P.normalize_station(dom, pricing, status)
                raw_anchor_samples[dom] = collect_anchor_samples(anchor_quotes, official_prices)
            except Exception:
                pass

        station_mask, group_summary = build_group_summary(usable_group, group_ratio, limit=6)
        raw_group_summary[dom] = group_summary

        items = pricing.get("data") if isinstance(pricing.get("data"), list) else []
        for item in items:
            if not isinstance(item, dict):
                continue
            raw_name = str(item.get("model_name") or "").strip()
            if not raw_name:
                continue
            canon = P.canonical_model(raw_name)
            slug = P.slugify(canon)
            if slug not in models_ev:
                continue
            name_mask = CT.extract_channel_mask(raw_name)
            station_mask |= name_mask

            groups = item.get("enable_groups")
            def_avail: int | None = None
            if isinstance(groups, list) and len(groups) > 0:
                lowered = {str(g).strip().lower() for g in groups if g is not None}
                def_avail = 1 if ("default" in lowered or "auto" in lowered) else 0
            protos = norm_proto(item.get("supported_endpoint_types"))
            groups_mask, model_groups = build_model_groups(groups, usable_group, group_ratio, limit=5)
            model_mask = name_mask | groups_mask

            prev = models_ev[slug].get(dom)
            if prev is None:
                models_ev[slug][dom] = [raw_name, def_avail, protos, model_mask, model_groups]
                matched_models += 1
            else:
                prev_exact = prev[0].lower() == canon.lower()
                curr_exact = raw_name.lower() == canon.lower()
                if raw_name.lower() == prev[0].lower():
                    # Same model name casing duplicate: union protocols, masks & groups
                    merged_protos = list(prev[2])
                    for pr in protos:
                        if pr not in merged_protos:
                            merged_protos.append(pr)
                    merged_def = 1 if (prev[1] == 1 or def_avail == 1) else (prev[1] if prev[1] is not None else def_avail)
                    merged_mask = int(prev[3]) | model_mask
                    by_g: dict[str, list[Any]] = {}
                    for entry in list(prev[4]) + list(model_groups):
                        gk = str(entry[0]).lower()
                        if gk not in by_g:
                            by_g[gk] = entry
                    merged_groups = sorted(
                        by_g.values(),
                        key=lambda e: _group_sort_key(
                            str(e[0]), e[1], int(e[2]), e[3], prioritize_default=True
                        ),
                    )[:5]
                    models_ev[slug][dom] = [prev[0], merged_def, merged_protos, merged_mask, merged_groups]
                elif (curr_exact and not prev_exact) or (
                    curr_exact == prev_exact and def_avail == 1 and prev[1] != 1
                ):
                    models_ev[slug][dom] = [raw_name, def_avail, protos, model_mask, model_groups]

        raw_channel_mask[dom] = station_mask

    # Build unified per-station 7-Gate + Schema 3 dossier tuples for ALL stations in stations.json
    stations_ev: dict[str, list] = {}
    dossier_extra_by_domain: dict[str, dict[str, Any]] = {}
    stats = {
        "gate1_probed": 0,
        "rix_fx_corrected": 0,
        "usd_fx_conflict": 0,
        "suspected_73": 0,
        "null_rate": 0,
        "support_full": 0,
        "support_basic": 0,
        "support_none": 0,
        "topup_facts_adopted": 0,
        "rate_facts_adopted": 0,
        "l1_min_topup_adopted": 0,
        "l1_pay_adopted": 0,
        "l1_groups_attached": 0,
        "l2_models_attached": 0,
        "notice_explicit_rate": 0,
        "anchor_inferred_73": 0,
        "anchor_review_73": 0,
        "rate_evidence_attached": 0,
        "signup_bonus_attached": 0,
        "overall_stability_attached": 0,
        "notice_pay_backfilled": 0,
        "dossier_extra_count": 0,
        "intel_dimensions_attached": 0,
    }
    rate_audit: dict[str, dict[str, Any]] = {}
    channel_tag_hits: dict[str, int] = {tag: 0 for tag in CT.CHANNEL_TAG_ORDER}
    feature_flag_hits: dict[str, int] = {flag: 0 for flag in CT.FEATURE_FLAG_ORDER}

    all_doms = set(station_meta.keys()) | set(raw_fetched_at.keys())
    station_state = load_json_dict(DATA_DIR / "stations-state.json")
    stats["l2_mirror_folded"] = _fold_mirror_postlogin(
        all_doms, postlogin_map, station_state, {d: sm["name"] for d, sm in station_meta.items()}
    )
    for dom in sorted(all_doms):
        sm = station_meta.get(dom) or {}
        enr = enrichment_map.get(dom) or {}
        cts = contacts_map.get(dom) or {}
        csv_c = csv_contacts_map.get(dom) or {}
        sp = status_pages_map.get(dom)
        g1 = iframe_map.get(dom) or {}
        shot_ent = shots_map.get(dom)
        st_slim = raw_status_slim.get(dom)
        pl_facts = postlogin_map.get(dom)
        if not isinstance(pl_facts, dict):
            pl_facts = {}

        if not isinstance(sp, dict) and isinstance(enr.get("built_in_uptime"), dict):
            bu = enr["built_in_uptime"]
            bu_mons = bu.get("monitors")
            bu_url = str(bu.get("url") or "").strip()
            if (
                isinstance(bu_mons, (int, float))
                and not isinstance(bu_mons, bool)
                and int(bu_mons) > 0
                and bu_url.startswith(("http://", "https://"))
            ):
                sp = {
                    "url": bu_url,
                    "engine": "new-api-uptime",
                    "monitorCount": int(bu_mons),
                    "upCount": bu.get("upCount"),
                    "uptime24h": bu.get("uptime24h"),
                }

        pay_methods = build_pay_methods(cts, enr, st_slim, pl_facts)
        ti = _postlogin_topup_info(pl_facts)
        # Count stations whose public payment labels changed, including a Stripe removal.
        if ti and pay_methods != build_pay_methods(cts, enr, st_slim):
            stats["l1_pay_adopted"] += 1

        full_notice = clean_full_notice(
            [
                raw_full_notice.get(dom),
                csv_c.get("noticeExcerpt"),
                cts.get("notice_excerpt"),
                enr.get("notice_excerpt"),
                *(raw_ann_texts.get(dom) or []),
            ],
            max_len=600,
        )
        if not any(p != "online" for p in pay_methods):
            notice_pay_blob = " ".join(p for p in (full_notice, raw_footer_text.get(dom)) if p)
            inferred_pay = extract_pay_methods_from_notice(notice_pay_blob)
            if inferred_pay:
                has_online = "online" in pay_methods
                merged_pay = [p for p in pay_methods if p != "online"]
                for code in inferred_pay:
                    if code == "wechat_pay" and "wechat" in merged_pay:
                        continue
                    if code not in merged_pay:
                        merged_pay.append(code)
                if has_online:
                    merged_pay.append("online")
                pay_methods = merged_pay[:6]
                stats["notice_pay_backfilled"] += 1

        own_text_parts = [
            str(enr.get("notice_excerpt") or ""),
            str(enr.get("about_excerpt") or ""),
            str(enr.get("home_excerpt") or ""),
            str(cts.get("notice_excerpt") or ""),
            " ".join(raw_ann_texts.get(dom) or []),
        ]
        notice_text = " ".join(p.strip() for p in own_text_parts if p and p.strip())
        topup_note = str(sm.get("topup_note") or "")
        rtf = rate_topup_facts_map.get(dom)
        rtf_dict = rtf if isinstance(rtf, dict) else {}
        min_topup, adopted_topup_fact = resolve_min_topup(
            dom, raw_min_topup, enr, st_slim, topup_note, notice_text, rtf_dict, pl_facts
        )
        if min_topup is None:
            min_topup = _valid_min_topup(pl_facts.get("_mirror_min_topup"))
            if min_topup is not None:
                stats["l1_min_topup_adopted"] += 1
                if pl_facts.get("_mirror_topup_only"):
                    stats["l2_mirror_folded"] += 1
        elif _valid_min_topup(ti.get("min_topup")) is not None:
            stats["l1_min_topup_adopted"] += 1
        if adopted_topup_fact:
            stats["topup_facts_adopted"] += 1

        g1_policy = str(g1.get("policy") or "UNKNOWN").upper()
        if g1_policy not in ("OPEN", "COMPANION", "BLOCKED", "CF_SHIELD", "REDIRECT", "TIMEOUT", "UNKNOWN"):
            g1_policy = "UNKNOWN"
        g1_detail = str(g1.get("detail") or "")[:80] or None
        g1_probed_at = str(g1.get("probed_at") or "")[:19] or None
        if g1_policy != "UNKNOWN":
            stats["gate1_probed"] += 1

        rate_flag, rate_extracted, corrected_topup_cny = classify_rate(
            dom,
            sm.get("topup_price"),
            raw_verified_topup.get(dom, False),
            notice_text,
            pay_methods,
            topup_note,
            sm.get("ds_in"),
            st_slim,
            str(enr.get("site_name") or ""),
        )
        # Adopt disambiguated L-A/L-B MULTI_SOURCE (and LIKELY_TRUE_USD for AMBIGUOUS_73)
        # from rate-topup-facts.json (never override VERIFIED, USD_FX_CONFLICT, or pending_arbitration!)
        if rate_flag in ("CLAIMED", "AMBIGUOUS_73", "NULL_RATE", "SUSPECTED_DEFAULT_73", "NOTICE_EXPLICIT_RATE") and rtf_dict:
            rtf_flag = str(rtf_dict.get("rate_flag") or "").upper()
            rtf_grade = str(rtf_dict.get("rate_grade") or "").upper()
            rtf_conflict = str(rtf_dict.get("conflict_status") or "clean").lower()
            rtf_rate = rtf_dict.get("rate_cny")
            if rtf_conflict != "pending_arbitration":
                if (
                    rtf_flag == "MULTI_SOURCE"
                    and rtf_grade in ("L-A", "L-B")
                    and rtf_rate is not None
                    and rate_flag != "MULTI_SOURCE"
                ):
                    try:
                        rf_val = float(rtf_rate)
                        if 0.05 <= rf_val <= 20.0:
                            rate_flag = "MULTI_SOURCE"
                            rate_extracted = round(rf_val, 3)
                            stats["rate_facts_adopted"] += 1
                    except (TypeError, ValueError):
                        pass
                elif rate_flag == "AMBIGUOUS_73" and rtf_flag == "LIKELY_TRUE_USD":
                    rate_flag = "LIKELY_TRUE_USD"
                    if rtf_rate is not None:
                        try:
                            rate_extracted = round(float(rtf_rate), 3)
                        except (TypeError, ValueError):
                            pass
                    stats["rate_facts_adopted"] += 1
        if corrected_topup_cny is not None:
            stats["rix_fx_corrected"] += 1
        rate_flag, rate_extracted = adopt_postlogin_fx(rate_flag, rate_extracted, sm.get("topup_price"), pl_facts)
        flag_before_refine = rate_flag
        rate_flag, rate_extracted, rate_evidence, refine_note = refine_rate_with_evidence(
            rate_flag,
            rate_extracted,
            notice_text,
            raw_anchor_samples.get(dom),
        )
        if rate_flag == "NOTICE_EXPLICIT_RATE":
            stats["notice_explicit_rate"] += 1
        elif rate_flag == "ANCHOR_INFERRED_73":
            stats["anchor_inferred_73"] += 1
        if refine_note == "anchor-review":
            stats["anchor_review_73"] += 1
        if rate_evidence and flag_before_refine in ("MULTI_SOURCE", "NOTICE_EXPLICIT_RATE"):
            stats["rate_evidence_attached"] += 1
        if os.environ.get("RELAY_RATE_AUDIT_OUT") and (rate_evidence or refine_note):
            rate_audit[dom] = {
                "flagBeforeRefine": flag_before_refine,
                "flag": rate_flag,
                "rate": rate_extracted,
                "topupPrice": sm.get("topup_price"),
                "evidence": rate_evidence,
                "note": refine_note,
                "anchor": raw_anchor_samples.get(dom),
            }
        if rate_flag == "USD_FX_CONFLICT":
            stats["usd_fx_conflict"] += 1
        elif rate_flag == "SUSPECTED_DEFAULT_73":
            stats["suspected_73"] += 1
        elif rate_flag == "NULL_RATE":
            stats["null_rate"] += 1

        trial_grade = compute_trial_grade(bool(sm.get("has_free")), enr, pay_methods, min_topup)

        reg_flags = extract_reg_flags(enr, st_slim)

        support_grade, support_summary = compute_support(cts, enr, sp if isinstance(sp, dict) else None)
        if support_grade == "FULL":
            stats["support_full"] += 1
        elif support_grade == "BASIC":
            stats["support_basic"] += 1
        elif support_grade == "NONE":
            stats["support_none"] += 1

        def _norm_utc_iso(raw_ts: Any) -> str | None:
            s = str(raw_ts or "").strip()
            if len(s) < 10:
                return None
            if "T" not in s and " " in s:
                s = s.replace(" ", "T", 1)
            if len(s) >= 19 and not re.search(r"(?:[zZ]|[+-]\d{2}:?\d{2})$", s):
                s = s + "Z"
            return s

        status_page_url = str(sp.get("url"))[:120] if isinstance(sp, dict) and sp.get("url") else None
        status_page_meta = None
        if isinstance(sp, dict):
            sp_up = sp.get("uptime24h")
            sp_up_val: float | None = None
            if isinstance(sp_up, (int, float)) and not isinstance(sp_up, bool) and 0.0 <= float(sp_up) <= 100.0:
                sp_up_val = round(float(sp_up), 2)
            sp_status = str(sp.get("status") or "").strip().lower()[:24] or None
            sp_engine = str(sp.get("engine") or "").strip().lower()[:32] or None
            sp_checked = _norm_utc_iso(sp.get("checkedAt"))
            if any(x is not None for x in (sp_up_val, sp_status, sp_engine)):
                status_page_meta = [sp_up_val, sp_status, sp_engine, sp_checked]
        if status_page_meta is None and sm.get("status") == "active":
            ext = external_monitors_map.get(dom)
            if isinstance(ext, dict) and ext.get("scope") in (None, "station_external"):
                # A monitor's unspecified uptime window is not an uptime24h measurement.
                uptime = ext.get("uptime24h")
                uptime = round(float(uptime), 2) if type(uptime) in (int, float) and 0 <= uptime <= 100 else None
                status = str(ext.get("status") or "").strip().lower()[:24] or None
                if status not in {"up", "down", "online", "offline", "operational", "degraded", "maintenance", "partial"}:
                    status = None
                if status is None and type(ext.get("online")) is bool:
                    status = "up" if ext["online"] else "down"
                checked_at = _norm_utc_iso(ext.get("checkedAt") or ext.get("observed_at"))
                if checked_at and not re.fullmatch(r"\d{4}-\d{2}-\d{2}T[\d:.+-]+Z?", checked_at):
                    checked_at = None
                if uptime is not None or status is not None:
                    status_page_meta = [uptime, status, "external_monitor", checked_at]

        infra_rec = infra_profile_map.get(dom)
        infra_summary = None
        if isinstance(infra_rec, dict):
            _CC_ZH = {
                "US": "美国", "SG": "新加坡", "HK": "中国香港", "CN": "中国大陆",
                "JP": "日本", "KR": "韩国", "TW": "中国台湾", "DE": "德国",
                "GB": "英国", "FR": "法国", "CA": "加拿大", "NL": "荷兰",
                "PL": "波兰", "AE": "阿联酋", "RU": "俄罗斯", "SC": "塞舌尔",
                "AU": "澳大利亚", "IN": "印度", "MY": "马来西亚", "FI": "芬兰",
            }
            raw_cc = str(infra_rec.get("countryLabel") or infra_rec.get("country") or "").strip()
            cc_zh = _CC_ZH.get(raw_cc.upper(), raw_cc)[:16] or None
            cdn_val = str(infra_rec.get("cdn") or "").strip()[:28] or None
            tls_v = infra_rec.get("tlsValid")
            tls_valid_flag = 1 if tls_v is True else (0 if tls_v is False else None)
            tls_d = infra_rec.get("tlsDays")
            tls_days_val = int(tls_d) if isinstance(tls_d, (int, float)) and not isinstance(tls_d, bool) else None
            h3_v = infra_rec.get("h3")
            h3_flag = 1 if h3_v is True else (0 if h3_v is False else None)
            if any(x is not None for x in (cc_zh, cdn_val, tls_valid_flag, h3_flag)):
                infra_summary = [cc_zh, cdn_val, tls_valid_flag, tls_days_val, h3_flag]
        fetch_ts = [
            ts
            for ts in (
                _norm_utc_iso(raw_fetched_at.get(dom)),
                _norm_utc_iso(sm.get("fetched_at")),
            )
            if ts
        ]
        fetched_at = max(fetch_ts) if fetch_ts else None
        obs_ts = [
            ts
            for ts in (
                _norm_utc_iso(enr.get("enriched_at")),
                _norm_utc_iso(cts.get("last_seen")),
                fetched_at,
            )
            if ts
        ]
        enriched_at = max(obs_ts) if obs_ts else None

        # Schema 3 fields (indices 15..21)
        cc_entry = closed_catalog_map.get(dom) if isinstance(closed_catalog_map.get(dom), dict) else None
        cc_groups = cc_entry.get("groups") if (cc_entry and isinstance(cc_entry.get("groups"), list)) else None
        channel_mask = raw_channel_mask.get(dom, 0)
        feature_flags = CT.compute_feature_flags(st_slim, enr, has_shot=(dom in shots_with_images))
        system_label = build_system_label(
            raw_system_map.get(dom) or (str(cc_entry["system"]) if cc_entry and cc_entry.get("system") else None),
            enr,
            st_slim,
        )
        notice_candidates: list[Any] = [enr.get("notice_excerpt")]
        notice_candidates.extend(raw_ann_texts.get(dom) or [])
        notice_candidates.append(cts.get("notice_excerpt"))
        if isinstance(shot_ent, dict):
            notice_candidates.append(shot_ent.get("notice_excerpt"))
        notice_excerpt = clean_notice_excerpt(notice_candidates, max_len=120)
        last_announcement_at = raw_last_ann.get(dom) or parse_last_announcement_at(None, shot_ent)
        contact_badges = build_contact_badges(cts, enr, sp if isinstance(sp, dict) else None)
        group_summary = raw_group_summary.get(dom) or []
        if not group_summary:
            fallback_src = cc_groups if cc_groups else pl_facts.get("selectable_groups")
            if isinstance(fallback_src, list) and fallback_src:
                cc_mask, cc_summary = build_closed_catalog_group_summary(fallback_src, limit=8)
                if cc_summary:
                    group_summary = cc_summary
                    channel_mask |= cc_mask
                    stats["closed_groups_attached"] = stats.get("closed_groups_attached", 0) + 1

        signup_bonus = _signup_bonus_tuple(signup_bonus_map.get(dom))
        if signup_bonus is not None:
            stats["signup_bonus_attached"] += 1
        overall_stability = _overall_stability_tuple(overall_stability_map.get(dom))
        if overall_stability is not None:
            stats["overall_stability_attached"] += 1

        groups = pl_facts.get("selectable_groups")
        post_login_groups_count = (
            len(cc_groups)
            if isinstance(cc_groups, list) and cc_groups
            else (len(groups) if isinstance(groups, list) and groups else None)
        )
        if post_login_groups_count is not None:
            stats["l1_groups_attached"] += 1

        key_verified_models = None
        models = pl_facts.get("l2_models")
        if pl_facts.get("l2_state") == "ok" and isinstance(models, dict):
            count = models.get("count")
            if type(count) is int and count > 0:
                endpoints = models.get("endpoints")
                protocols = [
                    s for s in endpoints[:8] if isinstance(s, str) and not SECRET_RE.search(s)
                ] if isinstance(endpoints, list) else []
                observed = pl_facts.get("_l2_observed_at", pl_facts.get("observed_at"))
                probed_at = observed[:24] if isinstance(observed, str) and not SECRET_RE.search(observed) else None
                key_verified_models = [count, protocols, probed_at]
                stats["l2_models_attached"] += 1

        for tag in CT.mask_to_tags(channel_mask):
            channel_tag_hits[tag] += 1
        for flag in CT.decode_feature_flags(feature_flags):
            feature_flag_hits[flag] += 1

        stations_ev[dom] = [
            min_topup,             # 0
            fetched_at,            # 1
            g1_policy,             # 2
            g1_detail,             # 3
            g1_probed_at,          # 4
            rate_flag,             # 5
            rate_extracted,        # 6
            trial_grade,           # 7
            reg_flags,             # 8
            pay_methods,           # 9
            support_grade,         # 10
            support_summary,       # 11
            status_page_url,       # 12
            enriched_at,           # 13
            corrected_topup_cny,   # 14 (non-null for RixAPI/USD-FX stations misstored as 1.0)
            channel_mask,          # 15 (15-bit channel-source taxonomy mask)
            feature_flags,         # 16 (11-bit station feature flags)
            system_label,          # 17 (concise engine + version, <=24 chars)
            notice_excerpt,        # 18 (cleaned single-line announcement excerpt, <=120 chars)
            last_announcement_at,  # 19 (YYYY-MM-DD or null)
            contact_badges,        # 20 (up to 5 concise verified contact/resource badges)
            group_summary,         # 21 (up to 6 [groupName, ratio, mask, shortDesc])
            rate_evidence,         # 22 (<=120 chars verbatim site-own rate quote / short anchor note)
            status_page_meta,      # 23 ([uptime24h, status, engine, checkedAt] or null)
            infra_summary,         # 24 ([countryLabel, cdn, tlsValid(1/0), tlsDays, h3(1/0)] or null)
            post_login_groups_count,  # 25
            key_verified_models,      # 26 (only aggregate directory evidence; never key/model samples)
            signup_bonus,             # 27 (optional S9 signup bonus facts)
            overall_stability,        # 28 (optional S9 stability facts)
        ]

        # Build compact sidecar entry for station-dossier-extra.json (never touches 29-tuple length)
        extra_docs_url = pick_public_url(
            csv_c.get("docsUrl"),
            (st_slim or {}).get("docs_link") if isinstance(st_slim, dict) else None,
            cts.get("docs_urls"),
            enr.get("doc_url"),
        )
        extra_shop_url = pick_public_url(
            (st_slim or {}).get("top_up_link") if isinstance(st_slim, dict) else None,
            csv_c.get("shopUrl"),
            cts.get("shop_urls"),
            enr.get("status_topup_link"),
        )
        extra_support_url = pick_public_url(
            csv_c.get("supportUrl"),
            cts.get("support_urls"),
        )
        extra_qq = list(csv_c.get("qqGroups") or [])
        if len(extra_qq) < 2:
            for num in _extract_qq_groups([cts.get("qq_groups"), enr.get("qq_groups")], limit=2):
                if num not in extra_qq:
                    extra_qq.append(num)
                if len(extra_qq) >= 2:
                    break
        extra_tg = list(csv_c.get("telegram") or [])
        if len(extra_tg) < 2:
            for link in _extract_telegram_links([cts.get("telegram"), enr.get("telegram")], limit=2):
                if link.lower() not in {x.lower() for x in extra_tg}:
                    extra_tg.append(link)
                if len(extra_tg) >= 2:
                    break
        extra_wx = list(csv_c.get("wechat") or [])
        if len(extra_wx) < 2:
            for wid in _extract_wechat_ids(cts.get("wechat"), limit=2):
                if wid.lower() not in {x.lower() for x in extra_wx}:
                    extra_wx.append(wid)
                if len(extra_wx) >= 2:
                    break
        extra_discord = csv_c.get("discord") or _extract_discord_url(cts.get("discord"))
        extra_login = extract_login_methods(st_slim, enr)
        extra_token_path = derive_token_path(raw_system_map.get(dom) or enr.get("system"), st_slim, system_label)
        intel_rec = intel_dims_map.get(dom) or {}
        extra_entry = build_station_dossier_extra_entry(
            full_notice=full_notice,
            docs_url=extra_docs_url,
            shop_url=extra_shop_url,
            support_url=extra_support_url,
            qq_groups=extra_qq,
            telegram=extra_tg,
            wechat=extra_wx,
            discord=extra_discord,
            login_methods=extra_login,
            token_path=extra_token_path,
            policy=intel_rec.get("policy"),
            owner_cluster=intel_rec.get("ownerCluster"),
            time_of_day=intel_rec.get("timeOfDay"),
            capability=intel_rec.get("capability"),
        )
        if extra_entry:
            dossier_extra_by_domain[dom] = extra_entry
            stats["dossier_extra_count"] += 1
            if any(k in extra_entry for k in ("policy", "ownerCluster", "timeOfDay", "capability")):
                stats["intel_dimensions_attached"] += 1

    # Write stations evidence file
    SNAP_DIR.mkdir(parents=True, exist_ok=True)
    # Restore a missing or thinner CI snapshot without replacing an equally complete one.
    telemetry_path = SNAP_DIR / "public-telemetry.json"
    telemetry_domains = load_json_dict(PUBLIC_TELEMETRY_FACTS_FILE).get("byDomain")
    if isinstance(telemetry_domains, dict) and (
        not telemetry_path.is_file() or len(load_json_dict(telemetry_path, "byDomain")) < len(telemetry_domains)
    ):
        shutil.copyfile(PUBLIC_TELEMETRY_FACTS_FILE, telemetry_path)
    for source, filename in (
        (MODEL_TRAFFIC_FACTS_FILE, "model-traffic.json"),
        (PIPELINE_MANIFEST_FILE, "pipeline-manifest.json"),
    ):
        if source.is_file():
            shutil.copyfile(source, SNAP_DIR / filename)
    st_text = json.dumps(
        {
            "schema": 3,
            "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "trackedModels": sorted(k for k, v in models_ev.items() if v),
            "s": stations_ev,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )
    (SNAP_DIR / "evidence-stations.json").write_text(st_text, encoding="utf-8")

    dossier_extra_text = serialize_station_dossier_extra(dossier_extra_by_domain)
    (SNAP_DIR / "station-dossier-extra.json").write_text(dossier_extra_text, encoding="utf-8")

    written_models = 0
    total_model_bytes = 0
    for slug, mapping in models_ev.items():
        if not mapping:
            continue
        m_text = json.dumps(mapping, ensure_ascii=False, separators=(",", ":"))
        (SNAP_DIR / f"evidence-m-{slug}.json").write_text(m_text, encoding="utf-8")
        total_model_bytes += len(m_text.encode("utf-8"))
        written_models += 1

    # Overlay authoritative curated official prices (data/official-prices.json) onto models.json & core.json,
    # and promote/refresh deepseek-v3.2 in core.json flagships with accurate indices (mr[8]=stationCount, mr[9]=medianMonthlyCny).
    official_reg: dict[str, dict[str, Any]] = {}
    try:
        import model_specs as MS  # type: ignore[import-not-found]
        official_reg = MS.load_official_prices(DATA_DIR / "official-prices.json")
    except Exception:
        official_reg = {}

    def _resolve_official_cny(slug_key: str) -> tuple[float | None, float | None, float | None] | None:
        spec = official_reg.get((slug_key or "").strip().lower())
        if not spec:
            return None
        try:
            import model_specs as MS  # type: ignore[import-not-found]
            return MS.official_cny(spec, 6.67)
        except Exception:
            return None

    models_path = SNAP_DIR / "models.json"
    m_doc: dict[str, Any] | None = None
    if models_path.exists():
        m_doc = json.loads(models_path.read_text(encoding="utf-8"))
        m_changed = False
        if official_reg and isinstance(m_doc.get("rows"), list):
            for mr in m_doc["rows"]:
                if not isinstance(mr, list) or len(mr) < 10:
                    continue
                ov = _resolve_official_cny(str(mr[0] or "")) or _resolve_official_cny(str(mr[1] or ""))
                if not ov:
                    continue
                o_in, o_out, o_cache = ov
                if o_in is not None and mr[5] != round(o_in, 4):
                    mr[5] = round(o_in, 4)
                    m_changed = True
                if o_out is not None and mr[6] != round(o_out, 4):
                    mr[6] = round(o_out, 4)
                    m_changed = True
                if o_cache is not None and mr[7] != round(o_cache, 4):
                    mr[7] = round(o_cache, 4)
                    m_changed = True
        if m_changed:
            models_path.write_text(json.dumps(m_doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    if core_doc and isinstance(core_doc.get("flagships"), list):
        core_changed = False
        # First refresh authoritative official prices on all existing flagships
        if official_reg:
            for fl in core_doc["flagships"]:
                if not isinstance(fl, dict):
                    continue
                ov = _resolve_official_cny(str(fl.get("slug") or "")) or _resolve_official_cny(str(fl.get("canonical") or ""))
                if not ov:
                    continue
                o_in, o_out, o_cache = ov
                if o_in is not None and fl.get("officialInCny") != round(o_in, 4):
                    fl["officialInCny"] = round(o_in, 4)
                    core_changed = True
                if o_out is not None and fl.get("officialOutCny") != round(o_out, 4):
                    fl["officialOutCny"] = round(o_out, 4)
                    core_changed = True
                if o_cache is not None and fl.get("officialCacheCny") != round(o_cache, 4):
                    fl["officialCacheCny"] = round(o_cache, 4)
                    core_changed = True

        # Build accurate deepseek-v3.2 flagship metadata (mr[8]=stationCount, mr[9]=medianMonthlyCny!)
        ds32_meta = None
        if m_doc and isinstance(m_doc.get("rows"), list):
            for mr in m_doc["rows"]:
                if isinstance(mr, list) and len(mr) >= 10 and mr[0] == "deepseek-v3.2":
                    ds32_meta = {
                        "slug": "deepseek-v3.2",
                        "canonical": str(mr[1]),
                        "displayName": "DeepSeek V3.2",
                        "family": "deepseek",
                        "stationCount": int(mr[8] or len(models_ev.get("deepseek-v3.2", {}))),
                        "officialInCny": mr[5],
                        "officialOutCny": mr[6],
                        "officialCacheCny": mr[7],
                        "medianMonthlyCny": mr[9],
                    }
                    break
        if ds32_meta is None:
            ds32_ov = _resolve_official_cny("deepseek-v3.2") or (2.0, 3.0, 0.2)
            ds32_meta = {
                "slug": "deepseek-v3.2",
                "canonical": "deepseek-v3.2",
                "displayName": "DeepSeek V3.2",
                "family": "deepseek",
                "stationCount": len(models_ev.get("deepseek-v3.2", {})),
                "officialInCny": round(ds32_ov[0], 4) if ds32_ov[0] is not None else 2.0,
                "officialOutCny": round(ds32_ov[1], 4) if ds32_ov[1] is not None else 3.0,
                "officialCacheCny": round(ds32_ov[2], 4) if ds32_ov[2] is not None else 0.2,
                "medianMonthlyCny": None,
            }

        existing_ds32_idx = next(
            (i for i, f in enumerate(core_doc["flagships"]) if isinstance(f, dict) and f.get("slug") == "deepseek-v3.2"),
            None,
        )
        if existing_ds32_idx is not None:
            if core_doc["flagships"][existing_ds32_idx] != ds32_meta:
                core_doc["flagships"][existing_ds32_idx] = ds32_meta
                core_changed = True
                print(f"Refreshed deepseek-v3.2 in core.json flagships at index {existing_ds32_idx}")
        else:
            idx = 1
            for i, f in enumerate(core_doc["flagships"]):
                if isinstance(f, dict) and f.get("slug") == "deepseek-v4.1-flash":
                    idx = i + 1
                    break
            core_doc["flagships"].insert(idx, ds32_meta)
            core_changed = True
            print(f"Promoted deepseek-v3.2 into core.json flagships at index {idx}")

        if core_changed:
            core_path.write_text(json.dumps(core_doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # Merge fresh external/self verification events from data/verifications/latest.json into core.json
    verif_latest_path = DATA_DIR / "verifications" / "latest.json"
    if core_doc and verif_latest_path.is_file():
        try:
            vdoc = json.loads(verif_latest_path.read_text(encoding="utf-8"))
            vstations = vdoc.get("stations") if isinstance(vdoc, dict) else None
            if isinstance(vstations, dict) and vstations:
                existing_verifs = core_doc.get("verifications")
                merged_verifs: dict[str, list[Any]] = dict(existing_verifs) if isinstance(existing_verifs, dict) else {}

                def _fin_num(val: Any) -> bool:
                    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val))

                updated_doms = 0
                alias_matched = 0
                for dom_raw, vr in vstations.items():
                    if not isinstance(vr, dict):
                        continue
                    dom = str(dom_raw or "").strip().lower()
                    if not dom:
                        continue
                    ev_list = vr.get("recent_events")
                    if not isinstance(ev_list, list) or not ev_list:
                        continue
                    # Resolve same-owner host alias (api./www./ai.) when verification host differs from catalog host
                    target_doms = [dom]
                    if dom not in all_doms:
                        dom_root = PSL.registrable_root(dom)
                        cands = [f"api.{dom}", f"www.{dom}", f"ai.{dom}"]
                        if dom.startswith(("api.", "www.", "ai.")):
                            cands.append(dom.split(".", 1)[1])
                        for cand in cands:
                            if cand in all_doms and cand not in target_doms and PSL.registrable_root(cand) == dom_root and not PSL.shared_host_of(cand):
                                target_doms.append(cand)
                                alias_matched += 1
                    for tdom in target_doms:
                        by_key: dict[tuple[str, str], list[Any]] = {}
                        # Seed with existing core tuples
                        for old_t in merged_verifs.get(tdom) or []:
                            if isinstance(old_t, list) and len(old_t) >= 13:
                                k = (str(old_t[9] or "").lower(), str(old_t[2] or "unknown").lower())
                                prev = by_key.get(k)
                                if prev is None or str(old_t[12] or "") > str(prev[12] or ""):
                                    by_key[k] = old_t
                        # Merge fresh events from latest.json
                        for ev in ev_list:
                            if not isinstance(ev, dict):
                                continue
                            vsrc = str(ev.get("source_name") or vr.get("source_name") or "unknown").strip().lower()
                            vmod = P.slugify(str(ev.get("model") or "unknown"))
                            # latest.json flattens metrics, while original events nest them.
                            met = ev.get("metrics") if isinstance(ev.get("metrics"), dict) else ev
                            lat_val = met.get("ttft_ms") if _fin_num(met.get("ttft_ms")) else (met.get("latency_ms") if _fin_num(met.get("latency_ms")) else None)
                            up_val = (
                                met.get("uptime_24h")
                                if _fin_num(met.get("uptime_24h"))
                                else (
                                    met.get("uptime_7d")
                                    if _fin_num(met.get("uptime_7d"))
                                    else (float(met["pass_rate"]) * 100.0 if _fin_num(met.get("pass_rate")) else None)
                                )
                            )
                            v_at = str(ev.get("verified_at") or vr.get("verified_at") or "").strip()
                            if not v_at:
                                continue
                            raw_tier = str(ev.get("tier") or "").strip()
                            verdict = str(ev.get("verdict") or vr.get("verdict") or "authentic")
                            event_tier = raw_tier or ("L4" if ev.get("source_type") == "self_probe" else "L2")
                            # Streaming/TTFT evidence is not an authenticity test. Keep lower external tiers.
                            if raw_tier == "L3_free_balance":
                                event_tier = "L3"
                                if verdict == "authentic":
                                    verdict = "verified_live"
                            elif verdict == "verified_live" and event_tier.startswith("L4"):
                                event_tier = "L3"
                            tup = [
                                event_tier,
                                verdict,
                                vmod,
                                round(float(up_val), 2) if _fin_num(up_val) else None,
                                int(round(float(lat_val))) if _fin_num(lat_val) else None,
                                round(float(met["tps"]), 2) if _fin_num(met.get("tps")) else None,
                                round(float(met["cache_hit_rate"]), 4) if _fin_num(met.get("cache_hit_rate")) else None,
                                int(met["iq_passed"]) if isinstance(met.get("iq_passed"), int) else None,
                                int(met["iq_total"]) if isinstance(met.get("iq_total"), int) else None,
                                vsrc,
                                str(ev.get("summary") or "")[:240] or None,
                                str(ev.get("proof_url") or "")[:240] or None,
                                v_at,
                            ]
                            k = (vsrc, vmod)
                            prev = by_key.get(k)
                            if prev is None or v_at >= str(prev[12] or ""):
                                by_key[k] = tup
                        if by_key:
                            sorted_tuples = sorted(by_key.values(), key=lambda t: str(t[12] or ""), reverse=True)[:10]
                            merged_verifs[tdom] = sorted_tuples
                            updated_doms += 1
                if updated_doms > 0:
                    core_doc["verifications"] = merged_verifs
                    core_path.write_text(json.dumps(core_doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
                    print(f"Merged fresh verifications into core.json ({updated_doms} domains updated, {alias_matched} host-alias matches, {len(merged_verifs)} total)")
        except Exception as exc:
            print(f"Warning: failed to merge verifications into core.json: {exc}")

    # Emit compact slo-report.json into _internal_snap/ when available
    slo_src = DATA_DIR / "ops" / "slo-report.json"
    if slo_src.is_file():
        try:
            slo_doc = json.loads(slo_src.read_text(encoding="utf-8"))
            (SNAP_DIR / "slo-report.json").write_text(
                json.dumps(slo_doc, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )
        except Exception:
            pass

    print(
        f"7-Gate evidence (schema=3) written: scanned_raw={scanned} stations={len(stations_ev)} "
        f"models={written_models} pairs={matched_models} "
        f"stations_bytes={len(st_text.encode('utf-8'))} models_bytes={total_model_bytes} "
        f"stats={stats}"
    )
    print(f"Channel tag station hits: {channel_tag_hits}")
    audit_out = os.environ.get("RELAY_RATE_AUDIT_OUT")
    if audit_out:
        Path(audit_out).write_text(json.dumps(rate_audit, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Feature flag station hits: {feature_flag_hits}")


if __name__ == "__main__":
    main()
