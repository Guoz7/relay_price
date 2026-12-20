#!/usr/bin/env python3
"""Zero-cost L0/L2 Rate & Min-Topup Disambiguator for RelayPrice Data & Trust OS.

Purely offline / zero-API-cost scanner over local corpus assets:
  - data/raw/*.json.gz (/api/status, announcements, footer_excerpt, pricing.data)
  - data/deep-enrichment.json (notice_excerpt, about_excerpt, home_excerpt, site_name)
  - data/station-contacts.json (notice_excerpt, shop_urls, business.pay_methods)
  - v2/apps/web/public/_internal_snap/stations.json (when present)

Strict truthfulness rules:
  1. Never guess a rate or min top-up.
  2. Never treat New API's untouched factory-default `stripe_unit_price=8.0` as configured Stripe pricing.
  3. Only upgrade a rate to `L-B` / `MULTI_SOURCE` when >= 2 independent signals agree.
  4. Never suppress `USD_FX_CONFLICT` without explicit 1:1 RMB proof from the station itself.
  5. Every extracted fact passes through `station_state.arbitrate_fact(...)`.

Writes compact `data/ops/rate-topup-facts.json`.
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
ROOT = TOOLS_DIR.parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import pricing as P  # noqa: E402
import station_state as SS  # noqa: E402

DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
OPS_DIR = DATA_DIR / "ops"
SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
OUT_PATH = OPS_DIR / "rate-topup-facts.json"

DEFAULT_USD_FALLBACK_FX = 7.2
FACTORY_STRIPE_UNIT_PRICE = 8.0

# ============================================================================
# Tightened Bilingual Min-Topup Regexes
# ============================================================================

# Reject numbers immediately followed by discount/rate/token/bonus/age units
_TOPUP_BAD_SUFFIX = r"(?!\s*(?:折|%|％|/|每|百万|[mkMK]\b|token|tokens|次|张|条|天|小时|分钟|秒|个|人|位|群|倍|减|送|赠|返|岁|周岁|起退|起开|起售|起租|起提|起价))"

# Context veto around matched min-topup span: reject age, invoice, withdraw, VIP, promo bonus, latency, discount
_TOPUP_FP_CTX_RE = re.compile(
    r"(?:年满|周岁|发票|开票|提现|起退|起开|起售|起租|起提|起价|幸运值|抽奖|邀请|满\s*\d+(?:\.\d+)?\s*(?:天|小时|日|周|月|元?\s*(?:赠|送|返|减))|"
    r"折起|折扣|倍率|延迟|套餐最低|VIP\s*(?:门槛|等级|分组)|入\s*VIP|累计充值)",
    re.I,
)

# Explicit CNY minimum top-up patterns (high precision -> L-B when from station text)
MIN_TOPUP_CNY_PATTERNS: tuple[re.Pattern[str], ...] = (
    # e.g. 最低起充10元, 最低充值 20 元, 最低充值金额: ¥5, 最小充值金额 20元, 起充金额¥10, 起充门槛 5 块
    re.compile(
        r"(?:单[次笔])?(?:最低|最小)(?:充值|起充|入账|续费)(?:金额|额度|门槛)?\s*[：:=为是]?\s*[¥￥]\s*(\d+(?:\.\d+)?)"
        + _TOPUP_BAD_SUFFIX,
        re.I,
    ),
    re.compile(
        r"(?:单[次笔])?(?:最低|最小)(?:充值|起充|入账|续费)(?:金额|额度|门槛)?\s*[：:=为是]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|RMB|CNY|人民币)"
        + _TOPUP_BAD_SUFFIX,
        re.I,
    ),
    # e.g. 起充¥5, 起充 10元, 起充门槛10元, 充值门槛 20元, 首充最低10元
    re.compile(
        r"(?:起充(?:金额|门槛|额度)?|充值门槛|首充最低)\s*[：:=为是]?\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|RMB|CNY|人民币)"
        + _TOPUP_BAD_SUFFIX,
        re.I,
    ),
    re.compile(
        r"(?:起充(?:金额|门槛|额度)?|充值门槛)\s*[：:=为是]?\s*[¥￥]\s*(\d+(?:\.\d+)?)"
        + _TOPUP_BAD_SUFFIX,
        re.I,
    ),
    # e.g. 满10元起充, 满 20 块起步 (MUST have 起充/起步/起购, never 满100送20!)
    re.compile(
        r"满\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|RMB|CNY)\s*(?:起充|起步|起购|可充)",
        re.I,
    ),
    # e.g. ¥5起充, 10元起充, 5块起步, 低至1元起充
    re.compile(
        r"(?<![0-9.])(?:[¥￥]\s*(\d+(?:\.\d+)?)\s*(?:起充|起步)|(\d+(?:\.\d+)?)\s*(?:元|块|RMB|CNY)\s*(?:起充|起步))",
        re.I,
    ),
    # e.g. 在线充值（最低 5 元）, 充值最低10元
    re.compile(
        r"(?:在线)?充值\s*[（(\[：:=]?\s*(?:最低|最小)\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|RMB|CNY)"
        + _TOPUP_BAD_SUFFIX,
        re.I,
    ),
    # e.g. 充 5 元起 / 支付宝充值,1元起 / 客服充值 1 元起 / 购买额度卡（1 元起）
    re.compile(
        r"(?:(?:支付宝|微信|在线|客服)?充(?:值)?|额度卡)\s*[（(\[，,：:=\s]?\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|RMB|CNY)\s*起(?!退|开|售|租|提|价)",
        re.I,
    ),
    # e.g. min top-up ¥10 / minimum recharge 20 CNY
    re.compile(
        r"\bmin(?:imum)?\s*(?:top[- ]?up|recharge|deposit)(?:\s+amount)?\s*(?:is|:|=)?\s*(?:[¥￥]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:CNY|RMB))"
        + _TOPUP_BAD_SUFFIX,
        re.I,
    ),
)

CHINESE_ONE_YUAN_TOPUP_RE = re.compile(r"(?:一元起充|一块起充|最低一元|一元起步|(?:充值|起充|额度卡)[^。！？!\n]{0,6}(?:一元起|一块起)(?!退|开|售|租|提|价))")

# Unitless Chinese minimum top-up (e.g. 最小充值金额 20, 最低起充 10) -> L-C (could be CNY or quota units)
MIN_TOPUP_UNITLESS_RE = re.compile(
    r"(?:(?:最低|最小)(?:充值|起充)(?:金额|门槛)?|起充金额|起充门槛)\s*[：:=为是]\s*(\d+(?:\.\d+)?)(?!\s*(?:\$|USD|美元|美金|刀|元|块|RMB|CNY|折|%|％|/|百万|token|次|张|倍|送|赠))",
    re.I,
)

# Explicit USD minimum top-up patterns (FX-aware!)
MIN_TOPUP_USD_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"(?:(?:最低|最小)(?:充值|起充)(?:金额|门槛)?|起充(?:金额|门槛)?)\s*[：:=为是]?\s*(?:\$|USD\s*)(\d+(?:\.\d+)?)"
        + _TOPUP_BAD_SUFFIX,
        re.I,
    ),
    re.compile(
        r"(?<![0-9.])(?:\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:美元|美金|刀|USD))\s*(?:起充|起步)",
        re.I,
    ),
    re.compile(
        r"\bmin(?:imum)?\s*(?:top[- ]?up|recharge|deposit)(?:\s+amount)?\s*(?:is|:|=)?\s*(?:\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*USD)"
        + _TOPUP_BAD_SUFFIX,
        re.I,
    ),
)

# ============================================================================
# Tightened Bilingual Rate Extraction Regexes
# ============================================================================

# Negative-context guard: reject warning/anti-scam phrases, official price parity claims, and aspect ratios
_RATE_NEG_PREFIX_RE = re.compile(
    r"(?:警惕|谨防|小心|切勿|勿信|不要相信|不要轻信|并非|不是|假冒|仿冒|严防|切忌|避免|杜绝|有的站|有些站|其他站|别的站|"
    r"与官方价|官方价|原厂|不加价|倍率展示|专属绑定|图片比例|分辨率|宽高比)[^。！？!\n]{0,14}$",
    re.I,
)
_RATE_NEG_SUFFIX_RE = re.compile(
    r"^[^。！？!\n]{0,12}(?:不加价|对齐官方|倍率展示|专属绑定|对应美元|分辨率|宽高)",
    re.I,
)

RMB_1TO1_PROOF_RE = re.compile(
    r"(?:"
    r"1\s*(?:元|块|r|rmb|cny|￥|¥)(?:\s*(?:rmb|cny|人民币))?\s*(?:[=＝/:：]|兑(?:换)?|换|充(?:值)?|抵)\s*1\s*(?:美元|美金|美刀|刀|\$|USD)"
    r"|1\s*(?:美元|美金|美刀|刀|\$|USD)\s*(?:[=＝/:：]|兑(?:换)?|换)\s*1\s*(?:元|块|r|rmb|cny|￥|¥)"
    r"|1\s*[:：]\s*1\s*(?:人民币|RMB|CNY|充值|兑换|比例)"
    r"|(?:充值|兑换|站内)?比例\s*(?:为|是|[:：=])?\s*1\s*[:：]\s*1(?!\s*(?:专属|绑定|倍率|不加价|对应美元))"
    r"|(?:人民币|RMB|CNY)\s*1\s*[:：]\s*1"
    r"|一元一刀|1元一刀|1元1刀|1块1刀|一块一刀|1块一刀"
    r"|一元(?:模型|中转|API|站)"
    r"|[¥￥]\s*1(?:\.0+)?\s*[=＝/:：]\s*\$\s*1(?:\.0+)?\b"
    r"|\$\s*1(?:\.0+)?\s*[=＝/:：]\s*[¥￥]\s*1(?:\.0+)?\b"
    r")",
    re.I,
)

# Explicit CNY per 1 USD quota statements
CNY_PER_USD_PATTERNS: tuple[re.Pattern[str], ...] = (
    # 1刀=2元, 1美元 = 1.5元, $1 = ¥3.5, 1 USD ≈ 7.2 CNY
    re.compile(
        r"(?<![0-9.])1\s*(?:美元|美金|美刀|刀|USD|\$)\s*(?:[=＝≈约:：]|仅需|只需)\s*[¥￥]?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|人民币|CNY|RMB|r)?\b",
        re.I,
    ),
    # $1 = ¥2.5 / $1=2元
    re.compile(
        r"\$\s*1(?:\.0+)?\s*[=＝≈约:：]\s*(?:[¥￥]\s*([0-9]+(?:\.[0-9]+)?)|([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|人民币|CNY|RMB))",
        re.I,
    ),
    # 2元/刀, 0.6元一刀, 1.5元=1刀, 1.2元兑换1美金, 1.5 元 RMB 兑换 1 刀, 2 RMB / USD, 仅需 0.5 元 即可充值 1 美元
    re.compile(
        r"(?<![0-9.])([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|人民币|RMB|CNY|r)(?:\s*(?:RMB|CNY|人民币))?\s*(?:[=＝/每:：]|兑(?:换)?|即可(?:充值|兑换)|换|一)\s*1?\s*(?:美元|美金|美刀|刀|USD|\$)",
        re.I,
    ),
    # ¥2.5 = $1, ¥ 0.6 = $ 1, ¥1.5/1$
    re.compile(
        r"[¥￥]\s*([0-9]+(?:\.[0-9]+)?)\s*[=＝/:：]\s*(?:\$\s*1(?:\.0+)?|1\s*(?:\$|美元|美金|刀|USD))\b",
        re.I,
    ),
    # 充值汇率 1.5, 站内汇率：2, 汇率=7.2 (guard against percentages/dates)
    re.compile(
        r"(?:充值|站内|当前|结算|平台)?汇率\s*[：:=为是]\s*[¥￥]?\s*([0-9]+(?:\.[0-9]+)?)(?!\s*(?:%|％|年|月|日))",
        re.I,
    ),
)

# Explicit N CNY = M USD (e.g. 10元=5刀 -> 2.0; 1元充值10刀 -> 0.1; 1:10充值兑换比例 -> 0.1; ¥1=$5 -> 0.2)
CNY_EQ_USD_PAIR_RE = re.compile(
    r"(?:"
    r"(?<![0-9.])([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|RMB|CNY|r|￥|¥)(?:\s*(?:RMB|CNY|人民币))?\s*(?:[=＝:：]|兑(?:换)?|换|充(?:值)?)\s*(?:\$\s*)?([0-9]+(?:\.[0-9]+)?)\s*(?:美元|美金|美刀|刀|USD|\$)"
    r"|[¥￥]\s*([0-9]+(?:\.[0-9]+)?)\s*(?:[=＝:：]|兑(?:换)?)\s*\$\s*([0-9]+(?:\.[0-9]+)?)"
    r"|(?<![0-9.])(1)\s*[:：]\s*([0-9]+(?:\.[0-9]+)?)\s*(?:充值)?兑换(?:美元)?(?:比例|额度)"
    r")",
    re.I,
)
USD_EQ_CNY_PAIR_RE = re.compile(
    r"(?:"
    r"(?<![0-9.])([0-9]+(?:\.[0-9]+)?)\s*(?:美元|美金|美刀|刀|USD|\$)\s*(?:[=＝:：]|兑(?:换)?|换)\s*[¥￥]?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:元|块|RMB|CNY|人民币)"
    r"|\$\s*([0-9]+(?:\.[0-9]+)?)\s*(?:[=＝:：]|兑(?:换)?)\s*[¥￥]\s*([0-9]+(?:\.[0-9]+)?)"
    r")",
    re.I,
)

CNY_CONTEXT_RE = re.compile(r"[¥￥]|人民币|RMB|CNY|支付宝|微信支付|微信|元起充|发卡", re.I)

# ============================================================================
# Anchor Models for Cross-Model Sanity Check on AMBIGUOUS_73 Stations
# ============================================================================
# Official input prices (per 1M tokens) used ONLY to distinguish:
#   - True USD pricing at 7.3x (base_in * 7.3 stays within ~0.25x..2.8x official CNY)
#   - Untouched default 7.3 on a 1:1 RMB station (base_in * 7.3 explodes to > 5.0x official CNY!)

ANCHOR_MODELS: dict[str, dict[str, float]] = {
    "deepseek-v4.1-flash": {"official_cny_in": 1.0, "official_usd_in": 0.15},
    "deepseek-v3.2": {"official_cny_in": 2.0, "official_usd_in": 0.28},
    "deepseek-v3": {"official_cny_in": 2.0, "official_usd_in": 0.28},
    "deepseek-chat": {"official_cny_in": 2.0, "official_usd_in": 0.28},
    "claude-sonnet-5-5": {"official_cny_in": 21.9, "official_usd_in": 3.0},
    "gpt-6-astra": {"official_cny_in": 18.25, "official_usd_in": 2.5},
}

ANCHOR_ALIAS_MAP: dict[str, str] = {
    "deepseek-v4.1-flash": "deepseek-v4.1-flash",
    "deepseek-v4-1-flash": "deepseek-v4.1-flash",
    "deepseek-v3.2": "deepseek-v3.2",
    "deepseek-v3-2": "deepseek-v3.2",
    "deepseek-v3": "deepseek-v3",
    "deepseek-v3-0324": "deepseek-v3",
    "deepseek-v3-250324": "deepseek-v3",
    "deepseek-chat": "deepseek-chat",
    "claude-sonnet-5-5": "claude-sonnet-5-5",
    "claude-sonnet-5.5": "claude-sonnet-5-5",
    "gpt-6-astra": "gpt-6-astra",
}


def _to_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return f if f == f else None
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return None
        try:
            f = float(s)
            return f if f == f else None
        except ValueError:
            return None
    return None


def _same_clause(text: str, start: int, end: int) -> str:
    """Return the clause containing [start, end) bounded by sentence/clause punctuation (max +-24 chars)."""
    left = max(0, start - 24)
    right = min(len(text), end + 24)
    before = text[left:start]
    after = text[end:right]
    # Trim across clause separators so e.g. "满20元起充，支持开票。" never rejects the top-up clause
    b_parts = re.split(r"[，,。！？!；;\n]", before)
    a_parts = re.split(r"[，,。！？!；;\n]", after)
    return (b_parts[-1] if b_parts else "") + text[start:end] + (a_parts[0] if a_parts else "")


def extract_min_topup_candidates(
    status: dict[str, Any] | None,
    text_sources: list[tuple[str, str]],
    *,
    known_rate_cny: float | None = None,
    observed_at: str,
) -> list[SS.FieldFact]:
    """Extract all candidate min_topup_cny FieldFacts from status + bilingual text sources."""
    facts: list[SS.FieldFact] = []
    st = status if isinstance(status, dict) else {}

    # 1. Structured /api/status fields
    qdt = str(st.get("quota_display_type") or "").strip().upper()
    for key in ("min_topup", "topup_min", "min_recharge", "quota_min_topup"):
        val = _to_float(st.get(key))
        if val is not None and 0 < val <= 10000:
            # In New API, min_topup is usually CNY or 1:1 quota; keep exact reported figure
            cny_val = round(val, 2)
            facts.append(
                SS.FieldFact(
                    field="min_topup_cny",
                    value=cny_val,
                    grade="L-B",
                    source=f"status:{key}",
                    observed_at=observed_at,
                    ttl_hours=336.0,
                )
            )
            break

    # stripe_min_topup (only when Stripe is explicitly enabled or stripe_unit_price is customized)
    stripe_min = _to_float(st.get("stripe_min_topup"))
    stripe_up = _to_float(st.get("stripe_unit_price"))
    stripe_active = bool(
        st.get("enable_stripe_topup") is True
        or (stripe_up is not None and abs(stripe_up - FACTORY_STRIPE_UNIT_PRICE) > 1e-6 and 0.05 <= stripe_up <= 20.0)
    )
    if stripe_min is not None and 0 < stripe_min <= 10000 and stripe_active:
        if qdt == "CNY":
            cny_val = round(stripe_min, 2)
            grade = "L-B"
        elif stripe_up is not None and 0.05 <= stripe_up <= 20.0:
            cny_val = round(stripe_min * stripe_up, 2)
            grade = "L-B"
        elif known_rate_cny is not None and 0.05 <= known_rate_cny <= 20.0:
            cny_val = round(stripe_min * known_rate_cny, 2)
            grade = "L-B"
        else:
            cny_val = round(stripe_min * DEFAULT_USD_FALLBACK_FX, 2)
            grade = "L-C"
        if 0 < cny_val <= 10000:
            facts.append(
                SS.FieldFact(
                    field="min_topup_cny",
                    value=cny_val,
                    grade=grade,
                    source="status:stripe_min_topup",
                    observed_at=observed_at,
                    ttl_hours=336.0,
                )
            )

    # 2. Bilingual text extraction from announcements / footer / deep-enrichment / contacts
    for src_name, raw_text in text_sources:
        if not raw_text or not isinstance(raw_text, str):
            continue
        txt = raw_text.strip()
        if not txt:
            continue

        matched_cny = False
        for pat in MIN_TOPUP_CNY_PATTERNS:
            for m in pat.finditer(txt):
                ctx = _same_clause(txt, m.start(), m.end())
                if _TOPUP_FP_CTX_RE.search(ctx):
                    continue
                num_str = next((g for g in m.groups() if g is not None), None)
                val = _to_float(num_str)
                if val is not None and 0.1 <= val <= 10000:
                    facts.append(
                        SS.FieldFact(
                            field="min_topup_cny",
                            value=round(val, 2),
                            grade="L-B",
                            source=f"text_cny:{src_name}",
                            observed_at=observed_at,
                            ttl_hours=336.0,
                        )
                    )
                    matched_cny = True
                    break
            if matched_cny:
                break
        if matched_cny:
            continue

        m_one = CHINESE_ONE_YUAN_TOPUP_RE.search(txt)
        if m_one and not _TOPUP_FP_CTX_RE.search(_same_clause(txt, m_one.start(), m_one.end())):
            facts.append(
                SS.FieldFact(
                    field="min_topup_cny",
                    value=1.0,
                    grade="L-B",
                    source=f"text_cny:{src_name}",
                    observed_at=observed_at,
                    ttl_hours=336.0,
                )
            )
            continue

        # Explicit USD minimum top-up ($1起充, min top-up $5) with FX awareness
        matched_usd = False
        for pat in MIN_TOPUP_USD_PATTERNS:
            m = pat.search(txt)
            if not m:
                continue
            num_str = next((g for g in m.groups() if g is not None), None)
            usd_val = _to_float(num_str)
            if usd_val is not None and 0.1 <= usd_val <= 2000:
                if known_rate_cny is not None and 0.05 <= known_rate_cny <= 15.0:
                    cny_val = round(usd_val * known_rate_cny, 2)
                    grade = "L-B"
                    src = f"text_usd_fx:{src_name}"
                elif RMB_1TO1_PROOF_RE.search(txt):
                    cny_val = round(usd_val, 2)
                    grade = "L-B"
                    src = f"text_usd_1to1:{src_name}"
                else:
                    cny_val = round(usd_val * DEFAULT_USD_FALLBACK_FX, 2)
                    grade = "L-C"
                    src = f"text_usd_est:{src_name}"
                if 0.1 <= cny_val <= 10000:
                    facts.append(
                        SS.FieldFact(
                            field="min_topup_cny",
                            value=cny_val,
                            grade=grade,
                            source=src,
                            observed_at=observed_at,
                            ttl_hours=336.0,
                        )
                    )
                    matched_usd = True
                    break
        if matched_usd:
            continue

        # Unitless Chinese minimum top-up (e.g. 最小充值金额：20)
        m_u = MIN_TOPUP_UNITLESS_RE.search(txt)
        if m_u and not _TOPUP_FP_CTX_RE.search(_same_clause(txt, m_u.start(), m_u.end())):
            val = _to_float(m_u.group(1))
            if val is not None and 1.0 <= val <= 10000:
                # Only upgrade to L-B if text itself clearly uses CNY context
                grade = "L-B" if CNY_CONTEXT_RE.search(txt) else "L-C"
                facts.append(
                    SS.FieldFact(
                        field="min_topup_cny",
                        value=round(val, 2),
                        grade=grade,
                        source=f"text_unitless:{src_name}",
                        observed_at=observed_at,
                        ttl_hours=336.0,
                    )
                )

    return facts


def _is_negated_match(text: str, start: int, end: int | None = None) -> bool:
    prefix = text[max(0, start - 20) : start]
    if _RATE_NEG_PREFIX_RE.search(prefix):
        return True
    if end is not None:
        suffix = text[end : min(len(text), end + 16)]
        if _RATE_NEG_SUFFIX_RE.search(suffix):
            return True
    return False


def has_explicit_1to1_proof(text: str) -> bool:
    """True only when text explicitly confirms 1:1 RMB/USD outside negative warnings."""
    if not text or not isinstance(text, str):
        return False
    for m in RMB_1TO1_PROOF_RE.finditer(text):
        if not _is_negated_match(text, m.start(), m.end()):
            return True
    return False


def extract_rate_from_text(text: str) -> float | None:
    """Extract explicit CNY-per-USD-quota recharge rate from station text (with negative-context & gloss guards)."""
    if not text or not isinstance(text, str):
        return None
    candidates: list[tuple[int, int, float]] = []  # (priority_rank, start_pos, rate)

    def _is_official_fx_gloss(start: int, matched_str: str, val: float) -> bool:
        # Ignore parenthetical official FX explanations like "官方1.4折（1美金≈7.3元）"
        if 6.8 <= val <= 7.5:
            before = text[max(0, start - 24) : start]
            if ("≈" in matched_str or "约" in matched_str) and any(
                k in before for k in ("(", "（", "官方", "官网", "折")
            ):
                return True
        return False

    for m in RMB_1TO1_PROOF_RE.finditer(text):
        if not _is_negated_match(text, m.start()):
            candidates.append((0, m.start(), 1.0))

    for pat in CNY_PER_USD_PATTERNS:
        for m in pat.finditer(text):
            if _is_negated_match(text, m.start()):
                continue
            num_str = next((g for g in m.groups() if g is not None), None)
            val = _to_float(num_str)
            if val is not None and 0.05 <= val <= 15.0:
                prio = 2 if _is_official_fx_gloss(m.start(), m.group(0), val) else 1
                candidates.append((prio, m.start(), round(val, 3)))

    for m_pair in CNY_EQ_USD_PAIR_RE.finditer(text):
        if _is_negated_match(text, m_pair.start(), m_pair.end()):
            continue
        cny = _to_float(m_pair.group(1) or m_pair.group(3) or m_pair.group(5))
        usd = _to_float(m_pair.group(2) or m_pair.group(4) or m_pair.group(6))
        if cny and usd and usd > 0:
            rate = cny / usd
            if 0.05 <= rate <= 15.0:
                prio = 2 if _is_official_fx_gloss(m_pair.start(), m_pair.group(0), rate) else 1
                candidates.append((prio, m_pair.start(), round(rate, 3)))

    for m_rev in USD_EQ_CNY_PAIR_RE.finditer(text):
        if _is_negated_match(text, m_rev.start()):
            continue
        usd = _to_float(m_rev.group(1) or m_rev.group(3))
        cny = _to_float(m_rev.group(2) or m_rev.group(4))
        if cny and usd and usd > 0:
            rate = cny / usd
            if 0.05 <= rate <= 15.0:
                prio = 2 if _is_official_fx_gloss(m_rev.start(), m_rev.group(0), rate) else 1
                candidates.append((prio, m_rev.start(), round(rate, 3)))

    if not candidates:
        return None
    # Prefer non-gloss explicit rate statements; break ties by earliest appearance in text
    non_gloss = [c for c in candidates if c[0] < 2]
    pool = non_gloss if non_gloss else candidates
    pool.sort(key=lambda c: (c[1], c[0]))
    return pool[0][2]


def analyze_anchor_pricing_for_73(pricing: dict[str, Any] | None) -> dict[str, Any]:
    """Cross-model anchor sanity check for stations with status.price == 7.3.

    Computes what input CNY/1M each anchor model would cost under price=7.3 vs official CNY:
      - If anchor input @ 7.3 is > 5.0x official CNY (e.g. DeepSeek input becomes > ¥10/M
        or Claude Sonnet input becomes > ¥110/M), the station's base ratios are already in
        CNY-1:1 units and `price=7.3` is an untouched factory default (`implied_cny_1to1`).
      - If anchor input @ 7.3 is within [0.25x, 2.8x] official CNY (and base_in matches USD scale),
        the station's ratios are in real USD units (`implied_true_usd`).

    Returns:
      {
        "verdict": "implied_cny_1to1" | "implied_true_usd" | "inconclusive",
        "anchors_checked": int,
        "over5x_count": int,
        "usd_like_count": int,
        "samples": list[tuple[str, float, float]],  # (model, cny_at_73, ratio_vs_official)
      }
    """
    if not isinstance(pricing, dict):
        return {"verdict": "inconclusive", "anchors_checked": 0, "over5x_count": 0, "usd_like_count": 0, "samples": []}

    data = pricing.get("data")
    if not isinstance(data, list) or not data:
        return {"verdict": "inconclusive", "anchors_checked": 0, "over5x_count": 0, "usd_like_count": 0, "samples": []}

    group_ratio = pricing.get("group_ratio") if isinstance(pricing.get("group_ratio"), dict) else {}
    default_gr = _to_float(group_ratio.get("default"))
    if default_gr is None or default_gr <= 0:
        default_gr = 1.0

    seen_anchors: dict[str, float] = {}
    for item in data:
        if not isinstance(item, dict):
            continue
        raw_name = str(item.get("model_name") or "").strip()
        if not raw_name:
            continue
        canon = P.canonical_model(raw_name).lower()
        anchor_key = ANCHOR_ALIAS_MAP.get(canon) or ANCHOR_ALIAS_MAP.get(raw_name.lower())
        if not anchor_key or anchor_key in seen_anchors:
            continue

        qt = item.get("quota_type")
        if qt in (1, "1"):
            continue
        mr = _to_float(item.get("model_ratio"))
        if mr is None or mr <= 0 or abs(mr - P.PLACEHOLDER_RATIO) < 1e-6:
            continue
        # Check group multiplier for this model
        egs = item.get("enable_groups")
        gr = default_gr
        if isinstance(egs, list) and egs:
            if "default" in egs and _to_float(group_ratio.get("default")):
                gr = float(group_ratio["default"])
            else:
                valid_grs = [float(group_ratio[g]) for g in egs if _to_float(group_ratio.get(g)) and float(group_ratio[g]) > 0]
                if valid_grs:
                    gr = min(valid_grs)

        base_in_usd = mr * 2.0 * gr
        if base_in_usd <= 0:
            continue
        seen_anchors[anchor_key] = base_in_usd

    over5x = 0
    usd_like = 0
    samples: list[tuple[str, float, float]] = []
    for akey, base_in in seen_anchors.items():
        off_cny = ANCHOR_MODELS[akey]["official_cny_in"]
        cny_at_73 = base_in * 7.3
        ratio = cny_at_73 / off_cny
        samples.append((akey, round(cny_at_73, 3), round(ratio, 2)))
        if ratio > 5.0:
            over5x += 1
        elif 0.25 <= ratio <= 2.8:
            usd_like += 1

    checked = len(seen_anchors)
    if checked == 0:
        verdict = "inconclusive"
    elif over5x >= 1 and usd_like == 0:
        verdict = "implied_cny_1to1"
    elif usd_like >= 2 and over5x == 0:
        verdict = "implied_true_usd"
    elif usd_like == 1 and over5x == 0 and checked == 1:
        verdict = "implied_true_usd"
    else:
        verdict = "inconclusive"

    return {
        "verdict": verdict,
        "anchors_checked": checked,
        "over5x_count": over5x,
        "usd_like_count": usd_like,
        "samples": samples,
    }


def disambiguate_station_facts(
    domain: str,
    *,
    status: dict[str, Any] | None = None,
    pricing: dict[str, Any] | None = None,
    enrichment: dict[str, Any] | None = None,
    contacts: dict[str, Any] | None = None,
    station_meta: dict[str, Any] | None = None,
    now_iso: str | None = None,
) -> dict[str, Any]:
    """Disambiguate rate & min_topup facts for one station via FieldFact arbitration."""
    dom = str(domain or "").strip().lower()
    now_str = now_iso or SS.to_iso_z(SS.now_utc())
    st = status if isinstance(status, dict) else {}
    enr = enrichment if isinstance(enrichment, dict) else {}
    cts = contacts if isinstance(contacts, dict) else {}
    sm = station_meta if isinstance(station_meta, dict) else {}

    # Collect text blobs with provenance labels
    text_sources: list[tuple[str, str]] = []
    anns = st.get("announcements")
    if isinstance(anns, list):
        ann_chunks: list[str] = []
        for item in anns[:5]:
            if isinstance(item, dict):
                for k in ("title", "excerpt", "content"):
                    v = item.get(k)
                    if isinstance(v, str) and v.strip():
                        ann_chunks.append(v.strip())
        if ann_chunks:
            text_sources.append(("announcements", " ".join(ann_chunks)))

    footer = st.get("footer_excerpt") or st.get("footer_html")
    if isinstance(footer, str) and footer.strip():
        text_sources.append(("footer", footer.strip()))

    for key in ("notice_excerpt", "about_excerpt", "home_excerpt"):
        v = enr.get(key)
        if isinstance(v, str) and v.strip():
            text_sources.append((f"enrichment:{key}", v.strip()))

    c_notice = cts.get("notice_excerpt")
    if isinstance(c_notice, str) and c_notice.strip():
        text_sources.append(("contacts:notice_excerpt", c_notice.strip()))

    shop_urls = cts.get("shop_urls")
    has_shop_urls = isinstance(shop_urls, list) and len(shop_urls) > 0
    biz = cts.get("business") if isinstance(cts.get("business"), dict) else {}
    pay_methods = [str(p).strip().lower() for p in (biz.get("pay_methods") or []) if p]

    # ------------------------------------------------------------------
    # Part 1: Rate Disambiguation
    # ------------------------------------------------------------------
    rate_fact: dict[str, Any] | None = None
    rate_flag: str | None = None
    conflict_status = "clean"

    raw_price = _to_float(st.get("price"))
    if raw_price is not None and not (P.PRICE_MIN_PLAUSIBLE <= raw_price <= P.PRICE_MAX_PLAUSIBLE):
        raw_price = None
    raw_fx = _to_float(st.get("usd_exchange_rate"))
    raw_ccr = _to_float(st.get("custom_currency_exchange_rate"))
    raw_sym = str(st.get("custom_currency_symbol") or "").strip()
    qdt = str(st.get("quota_display_type") or "").strip().upper()
    stripe_up = _to_float(st.get("stripe_unit_price"))
    # Guard against BOTH New API factory defaults: 8.0 (legacy default) AND 1.0 on USD/FX>=5 stations ($1/unit Stripe default)
    stripe_is_usd_unit_default = (
        stripe_up is not None
        and abs(stripe_up - 1.0) <= 1e-6
        and qdt in ("USD", "")
        and raw_fx is not None
        and raw_fx >= 5.0
    )
    stripe_custom = (
        stripe_up
        if (
            stripe_up is not None
            and P.PRICE_MIN_PLAUSIBLE <= stripe_up <= P.PRICE_MAX_PLAUSIBLE
            and not stripe_is_usd_unit_default
            and (st.get("enable_stripe_topup") is True or abs(stripe_up - FACTORY_STRIPE_UNIT_PRICE) > 1e-6)
        )
        else None
    )

    own_text_joined = " ".join(t for _, t in text_sources)
    site_name = str(enr.get("site_name") or st.get("system_name") or "")
    has_1to1_proof = has_explicit_1to1_proof(f"{site_name} {own_text_joined}")

    # Extract explicit rates per independent text source
    text_rate_hits: list[tuple[str, float]] = []
    for src_name, blob in text_sources:
        r_txt = extract_rate_from_text(blob)
        if r_txt is not None:
            text_rate_hits.append((src_name, r_txt))

    has_matching_text_proof = (
        raw_price is not None
        and any(abs(r_txt - raw_price) / max(raw_price, 0.05) <= 0.08 for _, r_txt in text_rate_hits)
    )

    # Case 1: Verified ground truth (L-A) — strictly from verified top-up evidence, never by domain identity
    if bool(st.get("verified_topup_cny")):
        val = raw_price if raw_price is not None else _to_float(sm.get("topup_price"))
        if val is not None:
            rate_fact = SS.arbitrate_fact(
                None,
                SS.FieldFact(
                    field="rate_cny",
                    value=round(val, 3),
                    grade="L-A",
                    source="verified_ground_truth",
                    observed_at=now_str,
                    ttl_hours=720.0,
                ),
                now_str,
            )
            rate_flag = "VERIFIED"

    # Case 2: Commercial USD-settlement engines (RixAPI / OpenLux etc.)
    if rate_fact is None and raw_price is not None:
        usd_fx_hit = P._usd_priced_commercial_effective_cny(st, raw_price)
        if usd_fx_hit is not None:
            eff_cny, _fx = usd_fx_hit
            rate_fact = SS.arbitrate_fact(
                None,
                SS.FieldFact(
                    field="rate_cny",
                    value=round(eff_cny, 2),
                    grade="L-B",
                    source="status:commercial_usd_fx",
                    observed_at=now_str,
                    ttl_hours=168.0,
                ),
                now_str,
            )
            rate_flag = "MULTI_SOURCE"

    # Case 3: USD_FX_CONFLICT guard (never mask without explicit 1:1 proof or station text explicitly confirming raw_price!)
    if (
        rate_fact is None
        and raw_price is not None
        and 0 < raw_price <= 3.0
        and raw_fx is not None
        and raw_fx >= 5.0
        and qdt in ("USD", "")
        and not (has_1to1_proof and abs(raw_price - 1.0) <= 0.08)
        and not has_matching_text_proof
    ):
        rate_fact = SS.arbitrate_fact(
            None,
            SS.FieldFact(
                field="rate_cny",
                value=round(raw_fx, 2),
                grade="L-C",
                source="status:usd_fx_conflict",
                observed_at=now_str,
                ttl_hours=168.0,
            ),
            now_str,
        )
        rate_flag = "USD_FX_CONFLICT"

    # Case 4: Multi-signal disambiguation & arbitration
    if rate_fact is None:
        # Collect independent signals as (source_tag, value, grade_if_solo)
        signals: list[tuple[str, float, str]] = []

        # 4a. Status price (non-7.3 vs 7.3)
        is_default_73 = raw_price is not None and abs(raw_price - 7.3) < 0.05
        untouched_73_cny = bool(raw_price is not None and P._is_untouched_default_73_on_cny_1to1(st, raw_price))
        if untouched_73_cny:
            signals.append(("status_cny_1to1_vs_default73", 1.0, "L-C"))
        elif raw_price is not None and not is_default_73:
            signals.append(("status_price", round(raw_price, 3), "L-C"))

        # 4b. Independent status display FX corroboration (must NOT be factory defaults or double-count untouched_73_cny!)
        if not untouched_73_cny:
            if qdt == "CNY" and raw_fx is not None and 0.05 <= raw_fx <= 15.0 and abs(raw_fx - 7.3) >= 0.05:
                signals.append(("status_usd_fx_cny", round(raw_fx, 3), "L-C"))
            elif (
                qdt == "CUSTOM"
                and raw_sym in ("¥", "￥", "元", "RMB", "CNY")
                and raw_ccr is not None
                and 0.05 <= raw_ccr <= 15.0
                and not (is_default_73 and abs(raw_ccr - 1.0) < 1e-6 and (raw_fx is None or abs(raw_fx - 7.3) < 0.05))
            ):
                signals.append(("status_custom_currency_fx", round(raw_ccr, 3), "L-C"))

        # 4c. Non-default / enabled Stripe unit price
        if stripe_custom is not None:
            signals.append(("status_stripe_unit_price", round(stripe_custom, 3), "L-C"))

        # 4d. Explicit text mentions (deduplicated by source family)
        for src_name, r_txt in text_rate_hits:
            signals.append((f"text:{src_name}", r_txt, "L-C"))

        # 4e. Cross-model anchor sanity check for 7.3 stations
        anchor_info: dict[str, Any] = {"verdict": "inconclusive", "anchors_checked": 0}
        if is_default_73:
            anchor_info = analyze_anchor_pricing_for_73(pricing)
            if anchor_info["verdict"] == "implied_cny_1to1":
                signals.append(("anchor_over5x_cny1to1", 1.0, "L-C"))
            elif anchor_info["verdict"] == "implied_true_usd":
                signals.append(("anchor_true_usd_73", 7.3, "L-C"))

        # Find best agreeing cluster (>= 2 independent source families within <= 8%)
        def _family(tag: str) -> str:
            if tag.startswith("text:"):
                return "text_self_claim"  # Multiple text excerpts on one station are NOT independent corroboration
            return tag

        best_cluster: list[tuple[str, float, str]] = []
        for i, (tag_i, val_i, gr_i) in enumerate(signals):
            cluster = [(tag_i, val_i, gr_i)]
            seen_fams = {_family(tag_i)}
            for j, (tag_j, val_j, gr_j) in enumerate(signals):
                if i == j:
                    continue
                fam_j = _family(tag_j)
                if fam_j in seen_fams:
                    continue
                if abs(val_j - val_i) / max(val_i, 0.1) <= 0.08:
                    cluster.append((tag_j, val_j, gr_j))
                    seen_fams.add(fam_j)
            if len(cluster) > len(best_cluster):
                best_cluster = cluster

        # Arbitrate ALL gathered signals to detect >20% conflicts faithfully
        arb_fact: dict[str, Any] | None = None
        if len(best_cluster) >= 2:
            # >= 2 independent signals agree -> upgrade cluster consensus to L-B MULTI_SOURCE!
            # Prefer explicit text value if in cluster, else first value in cluster
            chosen_val = round(best_cluster[0][1], 3)
            for t_name, v_val, _ in best_cluster:
                if t_name.startswith("text:") or t_name == "status_price":
                    chosen_val = round(v_val, 3)
                    break
            src_label = "+".join(t for t, _, _ in best_cluster[:3])
            arb_fact = SS.arbitrate_fact(
                None,
                SS.FieldFact(
                    field="rate_cny",
                    value=chosen_val,
                    grade="L-B",
                    source=src_label,
                    observed_at=now_str,
                    ttl_hours=168.0,
                ),
                now_str,
            )
            rate_flag = "MULTI_SOURCE"

            # Check if any OTHER independent signal strongly contradicts (>20%) at same L-B level
            # (e.g., two different explicit text notices claiming conflicting rates!)
            text_vals = [(t, v) for t, v in text_rate_hits]
            for t_name, t_val in text_vals:
                if abs(t_val - chosen_val) / max(chosen_val, 0.1) > SS.NUMERIC_CONFLICT_RATIO:
                    arb_fact = SS.arbitrate_fact(
                        arb_fact,
                        SS.FieldFact(
                            field="rate_cny",
                            value=t_val,
                            grade="L-B",
                            source=f"text:{t_name}",
                            observed_at=now_str,
                            ttl_hours=168.0,
                        ),
                        now_str,
                    )
                    break
            rate_fact = arb_fact
        else:
            # Fewer than 2 agreeing signals: run all L-C signals through arbitrate_fact
            for tag, val, gr in signals:
                arb_fact = SS.arbitrate_fact(
                    arb_fact,
                    SS.FieldFact(
                        field="rate_cny",
                        value=round(val, 3),
                        grade=gr,
                        source=tag,
                        observed_at=now_str,
                        ttl_hours=168.0,
                    ),
                    now_str,
                )
            if arb_fact is not None and arb_fact.get("value") is not None:
                rate_fact = arb_fact
                if is_default_73:
                    if anchor_info["verdict"] == "implied_cny_1to1" or untouched_73_cny or (
                        text_rate_hits and abs(text_rate_hits[0][1] - 7.3) > 0.5
                    ):
                        rate_flag = "SUSPECTED_DEFAULT_73"
                    elif anchor_info["verdict"] == "implied_true_usd":
                        rate_flag = "LIKELY_TRUE_USD"
                    else:
                        rate_flag = "AMBIGUOUS_73"
                elif raw_price is None:
                    rate_flag = "CLAIMED"
                else:
                    rate_flag = "CLAIMED"
            elif is_default_73:
                # Plain ambiguous 7.3 with no corroboration
                cny_clues = int(bool(CNY_CONTEXT_RE.search(own_text_joined))) + int(
                    any(p in ("alipay", "wechat", "wxpay") for p in pay_methods)
                ) + int(has_shop_urls)
                rate_flag = "SUSPECTED_DEFAULT_73" if cny_clues >= 2 else "AMBIGUOUS_73"
                rate_fact = SS.FieldFact(
                    field="rate_cny",
                    value=7.3,
                    grade="L-D",
                    source="status:default_73",
                    observed_at=now_str,
                    ttl_hours=168.0,
                ).to_dict()
            else:
                rate_flag = "NULL_RATE"

    if rate_fact is not None and rate_fact.get("conflict_status") == "pending_arbitration":
        conflict_status = "pending_arbitration"

    known_rate_for_fx: float | None = None
    if rate_fact is not None and rate_fact.get("value") is not None and rate_flag in ("VERIFIED", "MULTI_SOURCE", "CLAIMED"):
        known_rate_for_fx = _to_float(rate_fact.get("value"))
    elif raw_price is not None and abs(raw_price - 7.3) >= 0.05:
        known_rate_for_fx = raw_price

    # ------------------------------------------------------------------
    # Part 2: Min-Topup Extraction & Arbitration
    # ------------------------------------------------------------------
    topup_candidates = extract_min_topup_candidates(
        st,
        text_sources,
        known_rate_cny=known_rate_for_fx,
        observed_at=now_str,
    )
    topup_fact: dict[str, Any] | None = None
    for cand in topup_candidates:
        topup_fact = SS.arbitrate_fact(topup_fact, cand, now_str)

    if topup_fact is not None and topup_fact.get("conflict_status") == "pending_arbitration":
        conflict_status = "pending_arbitration"

    return {
        "min_topup_cny": topup_fact.get("value") if topup_fact else None,
        "min_topup_grade": topup_fact.get("grade") if topup_fact else None,
        "min_topup_source": topup_fact.get("source") if topup_fact else None,
        "rate_cny": rate_fact.get("value") if rate_fact else None,
        "rate_flag": rate_flag,
        "rate_grade": rate_fact.get("grade") if rate_fact else None,
        "rate_source": rate_fact.get("source") if rate_fact else None,
        "conflict_status": conflict_status,
    }


def _load_json_map(path: Path, inner_key: str | None = None) -> dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
        if inner_key and isinstance(doc, dict):
            val = doc.get(inner_key)
            return val if isinstance(val, dict) else {}
        return doc if isinstance(doc, dict) else {}
    except Exception:
        return {}


def _load_station_meta(snap_dir: Path) -> dict[str, dict[str, Any]]:
    st_path = snap_dir / "stations.json"
    if not st_path.is_file():
        return {}
    try:
        doc = json.loads(st_path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    out: dict[str, dict[str, Any]] = {}
    for row in doc.get("rows") or []:
        if isinstance(row, list) and len(row) > 17 and row[0]:
            dom = str(row[0]).strip().lower()
            out[dom] = {
                "score": row[3],
                "status": row[5],
                "topup_price": row[17],
                "ds_in": row[32] if len(row) > 32 else None,
                "topup_note": str(row[41]) if len(row) > 41 and row[41] else "",
            }
    return out


def _read_raw_compact(fpath: str) -> tuple[str, dict[str, Any] | None, dict[str, Any] | None]:
    dom_guess = Path(fpath).name[:-8].lower()
    try:
        raw_bytes = Path(fpath).read_bytes()
        doc = json.loads(gzip.decompress(raw_bytes).decode("utf-8", "replace"))
    except Exception:
        return dom_guess, None, None
    if not isinstance(doc, dict):
        return dom_guess, None, None
    dom = str(doc.get("domain") or dom_guess).strip().lower()
    st = doc.get("status") if isinstance(doc.get("status"), dict) else None
    pr = doc.get("pricing") if isinstance(doc.get("pricing"), dict) else None
    return dom, st, pr


def run_enrichment(
    *,
    raw_dir: Path = RAW_DIR,
    data_dir: Path = DATA_DIR,
    snap_dir: Path = SNAP_DIR,
    out_path: Path = OUT_PATH,
    workers: int = 8,
    now_iso: str | None = None,
) -> dict[str, Any]:
    """Run offline zero-cost rate & min-topup disambiguation across the local corpus."""
    t0 = time.monotonic()
    now_str = now_iso or SS.to_iso_z(SS.now_utc())

    enrichment_map = {
        str(k).strip().lower(): v
        for k, v in _load_json_map(data_dir / "deep-enrichment.json", "stations").items()
        if isinstance(v, dict)
    }
    contacts_map = {
        str(k).strip().lower(): v
        for k, v in _load_json_map(data_dir / "station-contacts.json", "stations").items()
        if isinstance(v, dict)
    }
    station_meta = _load_station_meta(snap_dir)

    raw_paths: list[str] = []
    if raw_dir.is_dir():
        with os.scandir(raw_dir) as it:
            for ent in it:
                if ent.name.endswith(".json.gz") and ent.is_file():
                    raw_paths.append(ent.path)
        raw_paths.sort()

    raw_domains_done: set[str] = set()
    stations_out: dict[str, dict[str, Any]] = {}
    rate_flag_counts: Counter[str] = Counter()
    rate_grade_counts: Counter[str] = Counter()
    topup_grade_counts: Counter[str] = Counter()
    conflict_count = 0

    def _record(dom: str, fact: dict[str, Any]) -> None:
        nonlocal conflict_count
        has_topup = fact["min_topup_cny"] is not None
        has_useful_rate = (
            fact["rate_cny"] is not None
            and fact["rate_flag"] not in (None, "NULL_RATE")
        )
        if not has_topup and not has_useful_rate:
            return
        if fact["rate_flag"]:
            rate_flag_counts[fact["rate_flag"]] += 1
        if fact["rate_grade"]:
            rate_grade_counts[fact["rate_grade"]] += 1
        if fact["min_topup_grade"]:
            topup_grade_counts[fact["min_topup_grade"]] += 1
        if fact["conflict_status"] == "pending_arbitration":
            conflict_count += 1
        # Keep output compact: only emit stations with actionable facts
        # (known min_topup_cny, or L-A/L-B rate, or conflict, or non-trivial 7.3 disambiguation)
        if (
            has_topup
            or fact["rate_grade"] in ("L-A", "L-B")
            or fact["rate_flag"] in ("VERIFIED", "MULTI_SOURCE", "SUSPECTED_DEFAULT_73", "LIKELY_TRUE_USD", "USD_FX_CONFLICT")
            or fact["conflict_status"] == "pending_arbitration"
        ):
            stations_out[dom] = fact

    # Process raw files in parallel (keeps peak RAM tiny since raw pricing dicts are discarded right away)
    def _process_raw_file(fp: str) -> tuple[str, dict[str, Any]]:
        dom, st, pr = _read_raw_compact(fp)
        fact = disambiguate_station_facts(
            dom,
            status=st,
            pricing=pr,
            enrichment=enrichment_map.get(dom),
            contacts=contacts_map.get(dom),
            station_meta=station_meta.get(dom),
            now_iso=now_str,
        )
        return dom, fact

    if raw_paths:
        max_w = max(1, min(workers, 24))
        if max_w == 1:
            for fp in raw_paths:
                dom, fact = _process_raw_file(fp)
                raw_domains_done.add(dom)
                _record(dom, fact)
        else:
            with ThreadPoolExecutor(max_workers=max_w) as pool:
                for dom, fact in pool.map(_process_raw_file, raw_paths, chunksize=32):
                    raw_domains_done.add(dom)
                    _record(dom, fact)

    # Also process non-raw domains present in deep-enrichment, contacts, or stations.json
    extra_domains = (set(enrichment_map.keys()) | set(contacts_map.keys()) | set(station_meta.keys())) - raw_domains_done
    for dom in sorted(extra_domains):
        fact = disambiguate_station_facts(
            dom,
            status=None,
            pricing=None,
            enrichment=enrichment_map.get(dom),
            contacts=contacts_map.get(dom),
            station_meta=station_meta.get(dom),
            now_iso=now_str,
        )
        _record(dom, fact)

    sorted_stations = {k: stations_out[k] for k in sorted(stations_out.keys())}
    stats = {
        "raw_scanned": len(raw_paths),
        "extra_scanned": len(extra_domains),
        "emitted_stations": len(sorted_stations),
        "min_topup_known": sum(1 for v in sorted_stations.values() if v["min_topup_cny"] is not None),
        "min_topup_ab": sum(1 for v in sorted_stations.values() if v["min_topup_cny"] is not None and v["min_topup_grade"] in ("L-A", "L-B")),
        "rate_multi_source_ab": sum(1 for v in sorted_stations.values() if v["rate_grade"] in ("L-A", "L-B") and v["rate_flag"] in ("VERIFIED", "MULTI_SOURCE")),
        "conflicts_pending": conflict_count,
        "rate_flags": dict(rate_flag_counts),
        "rate_grades": dict(rate_grade_counts),
        "topup_grades": dict(topup_grade_counts),
        "elapsed_s": round(time.monotonic() - t0, 2),
    }
    payload = {
        "schema": 1,
        "generated_at": now_str,
        "stats": stats,
        "stations": sorted_stations,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    out_path.write_text(text, encoding="utf-8")
    stats["bytes"] = len(text.encode("utf-8"))
    stats["out_path"] = str(out_path)
    return stats


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Zero-cost L0/L2 Rate & Min-Topup Disambiguator")
    ap.add_argument("--workers", type=int, default=16, help="Thread pool workers for reading data/raw/*.json.gz")
    ap.add_argument("--out", type=Path, default=OUT_PATH, help="Output JSON path")
    args = ap.parse_args(argv)
    stats = run_enrichment(workers=args.workers, out_path=args.out)
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
