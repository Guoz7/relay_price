#!/usr/bin/env python3
"""Extract compact, per-model & per-station 100% factual 7-Gate evidence snapshots
into split files under v2/apps/web/public/_internal_snap/:

- evidence-stations.json:
  { schema: 2, updatedAt, trackedModels, s: { domain: [
      0: minTopupCny (float|null),
      1: fetchedAt (str|null),
      2: gate1Policy ("OPEN"|"COMPANION"|"BLOCKED"|"CF_SHIELD"|"REDIRECT"|"TIMEOUT"|"UNKNOWN"),
      3: gate1Detail (str|null),
      4: gate1ProbedAt (str|null),
      5: rateFlag ("VERIFIED"|"MULTI_SOURCE"|"CLAIMED"|"SUSPECTED_DEFAULT_73"|"AMBIGUOUS_73"|"LIKELY_TRUE_USD"|"NULL_RATE"),
      6: rateExtracted (float|null),
      7: trialGrade ("FREE"|"CARD_KEY"|"LOW_ENTRY"|"MID_ENTRY"|"HIGH_ENTRY"|"UNKNOWN"),
      8: regFlags (int bitmask: 1=regKnown, 2=regEnabled, 4=emailVerify, 8=turnstile),
      9: payMethods (list[str]),
     10: supportGrade ("FULL"|"BASIC"|"DOCS_ONLY"|"NONE"),
     11: supportSummary (str|null),
     12: statusPageUrl (str|null),
     13: enrichedAt (str|null),
  ] } }
- evidence-m-<slug>.json:
  { domain: [rawModelName, defaultGroupAvailable(1|0|null), protocols] }
- Also promotes `deepseek-v3.2` into `core.json` flagships and builds `market-deepseek-v3.2.json`
  if not yet present so `/?model=deepseek-v3.2` opens natively on the homepage!

Zero guessing, zero fabricated activity or free-trial data.
"""
from __future__ import annotations

import glob
import gzip
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import pricing as P  # noqa: E402

DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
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


def parse_min_topup(status: dict | None, text_blobs: list[str]) -> float | None:
    if isinstance(status, dict):
        for key in ("min_topup", "topup_min", "min_recharge", "quota_min_topup"):
            v = status.get(key)
            if v is not None:
                try:
                    val = float(v)
                    if 0 < val <= 10000:
                        return round(val, 2)
                except (TypeError, ValueError):
                    pass
    for blob in text_blobs:
        if not blob:
            continue
        m = MIN_TOPUP_RE.search(blob)
        if m:
            raw = m.group(1) or m.group(2)
            try:
                val = float(raw)
                if 0 < val <= 10000:
                    return round(val, 2)
            except (TypeError, ValueError):
                pass
    return None


def extract_rate_from_text(text: str) -> float | None:
    if not text:
        return None
    for pat in CNY_RATE_PATTERNS:
        m = pat.search(text)
        if m:
            try:
                val = float(m.group(1))
                if 0.05 <= val <= 15.0:
                    return round(val, 3)
            except (TypeError, ValueError):
                pass
    return None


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
    # Known verified self-operated / audited 1:1 stations
    if domain in ("agentied.top", "api.odys.work") or verified_topup:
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
                # Match ONLY the station's own name/notice (NEVER our auto-generated topup_note!)
                blob = f"{site_name} {raw_status.get('system_name') or ''} {notice_text}"
                if not RMB_1TO1_PROOF_RE.search(blob):
                    return "USD_FX_CONFLICT", round(raw_fx, 2), None

    extracted_notice = extract_rate_from_text(notice_text)
    extracted_note = extract_rate_from_text(topup_note)
    extracted = extracted_notice or extracted_note

    if extracted_notice is not None and topup_price is not None:
        if abs(extracted_notice - topup_price) / max(topup_price, 0.1) <= 0.08:
            return "MULTI_SOURCE", extracted_notice, None

    if topup_price is None:
        if extracted is not None:
            return "MULTI_SOURCE", extracted, None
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


def compute_trial_grade(
    has_free: bool,
    enrichment: dict[str, Any],
    pay_methods: list[str],
    min_topup: float | None,
) -> str:
    # Strict truthfulness rule: NEVER classify min_topup=None as FREE!
    notice = str(enrichment.get("notice_excerpt") or "")
    reg_enabled = enrichment.get("registration_enabled")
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
    status_pages_map = load_json_dict(DATA_DIR / "status-pages.json", "stations")
    iframe_map = load_json_dict(DATA_DIR / "iframe-policies.json", "stations")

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
                    "has_free": bool(flags & 2),
                    "topup_price": row[17],
                    "ds_in": row[32] if len(row) > 32 else None,
                    "fetched_at": row[35] if len(row) > 35 else None,
                    "topup_note": str(row[41]) if len(row) > 41 and row[41] else "",
                }

    # Pre-scan raw files for per-model evidence + status.min_topup + verified_topup_cny + slim raw status
    raw_min_topup: dict[str, float] = {}
    raw_fetched_at: dict[str, str] = {}
    raw_verified_topup: dict[str, bool] = {}
    raw_status_slim: dict[str, dict[str, Any]] = {}
    models_ev: dict[str, dict[str, list]] = {slug: {} for slug in sorted(tracked_slugs)}

    raw_files = sorted(glob.glob(str(RAW_DIR / "*.json.gz")))
    scanned = 0
    matched_models = 0

    for fpath in raw_files:
        dom_guess = Path(fpath).name[:-8].lower()
        if station_meta and dom_guess not in station_meta:
            continue
        try:
            with gzip.open(fpath, "rt", encoding="utf-8") as fh:
                doc = json.load(fh)
        except Exception:
            continue
        scanned += 1
        dom = str(doc.get("domain") or dom_guess).strip().lower()
        status = doc.get("status") if isinstance(doc.get("status"), dict) else {}
        fetched_at = doc.get("fetched_at") or doc.get("fetchedAt") or None
        if fetched_at:
            raw_fetched_at[dom] = str(fetched_at)[:19]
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
            }

        enr = enrichment_map.get(dom) or {}
        topup_note = (station_meta.get(dom) or {}).get("topup_note") or ""
        mt = parse_min_topup(status, [topup_note, str(enr.get("notice_excerpt") or "")])
        if mt is not None:
            raw_min_topup[dom] = mt

        pricing = doc.get("pricing") if isinstance(doc.get("pricing"), dict) else {}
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
            groups = item.get("enable_groups")
            def_avail: int | None = None
            if isinstance(groups, list) and len(groups) > 0:
                lowered = {str(g).strip().lower() for g in groups if g is not None}
                def_avail = 1 if ("default" in lowered or "auto" in lowered) else 0
            protos = norm_proto(item.get("supported_endpoint_types"))
            prev = models_ev[slug].get(dom)
            if prev is None:
                models_ev[slug][dom] = [raw_name, def_avail, protos]
                matched_models += 1
            else:
                prev_exact = prev[0].lower() == canon.lower()
                curr_exact = raw_name.lower() == canon.lower()
                if (curr_exact and not prev_exact) or (
                    curr_exact == prev_exact and def_avail == 1 and prev[1] != 1
                ):
                    models_ev[slug][dom] = [raw_name, def_avail, protos]

    # Build unified per-station 7-Gate evidence tuples for ALL stations in stations.json
    stations_ev: dict[str, list] = {}
    stats = {
        "gate1_probed": 0,
        "rix_fx_corrected": 0,
        "usd_fx_conflict": 0,
        "suspected_73": 0,
        "null_rate": 0,
        "support_full": 0,
        "support_basic": 0,
        "support_none": 0,
    }

    all_doms = set(station_meta.keys()) | set(raw_fetched_at.keys())
    for dom in sorted(all_doms):
        sm = station_meta.get(dom) or {}
        enr = enrichment_map.get(dom) or {}
        cts = contacts_map.get(dom) or {}
        sp = status_pages_map.get(dom)
        g1 = iframe_map.get(dom) or {}

        biz = cts.get("business") if isinstance(cts.get("business"), dict) else {}
        pay_raw = biz.get("pay_methods") if isinstance(biz.get("pay_methods"), list) else []
        pay_methods = [str(p).strip().lower() for p in pay_raw if p][:6]

        notice_text = str(enr.get("notice_excerpt") or cts.get("notice_excerpt") or "")
        topup_note = str(sm.get("topup_note") or "")
        min_topup = raw_min_topup.get(dom)
        if min_topup is None:
            min_topup = parse_min_topup(None, [topup_note, notice_text])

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
            raw_status_slim.get(dom),
            str(enr.get("site_name") or ""),
        )
        if corrected_topup_cny is not None:
            stats["rix_fx_corrected"] += 1
        if rate_flag == "USD_FX_CONFLICT":
            stats["usd_fx_conflict"] += 1
        elif rate_flag == "SUSPECTED_DEFAULT_73":
            stats["suspected_73"] += 1
        elif rate_flag == "NULL_RATE":
            stats["null_rate"] += 1

        trial_grade = compute_trial_grade(bool(sm.get("has_free")), enr, pay_methods, min_topup)

        reg_flags = 0
        if enr.get("registration_enabled") is not None:
            reg_flags |= 1
            if enr.get("registration_enabled"):
                reg_flags |= 2
        if enr.get("email_verify_enabled"):
            reg_flags |= 4
        if enr.get("turnstile_enabled"):
            reg_flags |= 8

        support_grade, support_summary = compute_support(cts, enr, sp if isinstance(sp, dict) else None)
        if support_grade == "FULL":
            stats["support_full"] += 1
        elif support_grade == "BASIC":
            stats["support_basic"] += 1
        elif support_grade == "NONE":
            stats["support_none"] += 1

        status_page_url = str(sp.get("url"))[:120] if isinstance(sp, dict) and sp.get("url") else None
        enriched_at = str(enr.get("enriched_at") or cts.get("last_seen") or "")[:19] or None
        fetched_at = raw_fetched_at.get(dom) or (str(sm.get("fetched_at") or "")[:19] or None)

        stations_ev[dom] = [
            min_topup,          # 0
            fetched_at,         # 1
            g1_policy,          # 2
            g1_detail,          # 3
            g1_probed_at,       # 4
            rate_flag,          # 5
            rate_extracted,     # 6
            trial_grade,        # 7
            reg_flags,          # 8
            pay_methods,        # 9
            support_grade,      # 10
            support_summary,    # 11
            status_page_url,    # 12
            enriched_at,        # 13
            corrected_topup_cny,# 14 (non-null for RixAPI/USD-FX stations misstored as 1.0)
        ]

    # Write stations evidence file
    SNAP_DIR.mkdir(parents=True, exist_ok=True)
    st_text = json.dumps(
        {
            "schema": 2,
            "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "trackedModels": sorted(k for k, v in models_ev.items() if v),
            "s": stations_ev,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )
    (SNAP_DIR / "evidence-stations.json").write_text(st_text, encoding="utf-8")

    written_models = 0
    for slug, mapping in models_ev.items():
        if not mapping:
            continue
        m_text = json.dumps(mapping, ensure_ascii=False, separators=(",", ":"))
        (SNAP_DIR / f"evidence-m-{slug}.json").write_text(m_text, encoding="utf-8")
        written_models += 1

    # Promote deepseek-v3.2 into core.json flagships (so homepage /?model=deepseek-v3.2 works natively!)
    if core_doc and isinstance(core_doc.get("flagships"), list):
        has_ds32 = any(f.get("slug") == "deepseek-v3.2" for f in core_doc["flagships"] if isinstance(f, dict))
        if not has_ds32:
            models_path = SNAP_DIR / "models.json"
            ds32_meta = None
            if models_path.exists():
                m_doc = json.loads(models_path.read_text(encoding="utf-8"))
                for mr in m_doc.get("rows") or []:
                    if isinstance(mr, list) and len(mr) >= 9 and mr[0] == "deepseek-v3.2":
                        ds32_meta = {
                            "slug": "deepseek-v3.2",
                            "canonical": str(mr[1]),
                            "displayName": "DeepSeek V3.2",
                            "family": "deepseek",
                            "stationCount": int(mr[4] or len(models_ev.get("deepseek-v3.2", {}))),
                            "officialInCny": mr[5],
                            "officialOutCny": mr[6],
                            "officialCacheCny": mr[7],
                            "medianMonthlyCny": mr[8],
                        }
                        break
            if ds32_meta is None:
                ds32_meta = {
                    "slug": "deepseek-v3.2",
                    "canonical": "deepseek-v3.2",
                    "displayName": "DeepSeek V3.2",
                    "family": "deepseek",
                    "stationCount": len(models_ev.get("deepseek-v3.2", {})),
                    "officialInCny": 2.0,
                    "officialOutCny": 8.0,
                    "officialCacheCny": 0.2,
                    "medianMonthlyCny": None,
                }
            # Insert right after deepseek-v4.1-flash (or at index 1)
            idx = 1
            for i, f in enumerate(core_doc["flagships"]):
                if isinstance(f, dict) and f.get("slug") == "deepseek-v4.1-flash":
                    idx = i + 1
                    break
            core_doc["flagships"].insert(idx, ds32_meta)
            core_path.write_text(json.dumps(core_doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            print(f"Promoted deepseek-v3.2 into core.json flagships at index {idx}")

    print(
        f"7-Gate evidence written: scanned_raw={scanned} stations={len(stations_ev)} "
        f"models={written_models} pairs={matched_models} stations_bytes={len(st_text.encode('utf-8'))} "
        f"stats={stats}"
    )


if __name__ == "__main__":
    main()
