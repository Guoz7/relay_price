#!/usr/bin/env python3
"""Build _internal_snap market & evidence files for Seedream 5.5 (standard & uncensored).

Strict truth & anti-trap rules:
  1. Never merge censored standard/dola models with uncensored/NSFW variants.
  2. Never merge layer-decomposition utility endpoints into text/image-to-image quotes.
  3. Never treat New API default `model_ratio == 37.5` (without a valid per-image billing_expr)
     as a real token quote.
  4. When `billing_expr` defines per-image pixel/resolution tiers (e.g. 0.13 / 0.23) while
     `model_price` holds a dummy fraction (e.g. 0.01857143 = 0.13/7), use the real base-tier
     per-image price from `billing_expr`.
  5. Keep `call` (per-image) and `token` (per-1M-token) strictly separate (`kind_id` 1 vs 0).
"""
from __future__ import annotations

import gzip
import json
import math
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

import channel_tags as CT  # noqa: E402

SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
RAW_DIR = ROOT / "data" / "raw"

OFFICIAL_CALL_CNY = 0.13  # Volcengine Ark <= 2.61M px text-to-image official RMB baseline
MONTHLY_REF_IMAGES = 1500.0  # Matches stage1_shortlist.py per-call monthly baseline

PAT_SD55 = re.compile(r"seedr(?:ea|a)m[-_.\s/]*v?5[-_.\s]?5", re.I)
PAT_UNCENSORED = re.compile(r"(?:uncensored|nsfw|无限制|无审查|破限)", re.I)
PAT_EXCLUDE_TASK = re.compile(r"(?:layer[-_\s]?decomposition|[-_/\s]layers?\b|3k[-_]|4k[-_])", re.I)
PAT_WELFARE = re.compile(r"(?:公益|福利|免费|白嫖|体验|试用|测试|(?<![a-z])(?:free|test)(?![a-z]))", re.I)
PAT_CAVEAT = re.compile(r"(?:特惠|特价|限时|促销|低价|混池|打野|(?<![a-z])promo(?![a-z]))", re.I)
PAT_NOUSE = re.compile(r"(?:禁止使用|禁用|勿用|不要用|请勿使用|停用|已下线|废弃|内部使用|仅限内部)")

_EXPR_NUM_RE = re.compile(
    r"(?:fixed\(\s*([0-9]+(?:\.[0-9]+)?)\s*\)|"
    r"(?:img_n|image_count|images_[a-z0-9_]+|\bn\b)\s*\*\s*([0-9]+(?:\.[0-9]+)?)|"
    r"([0-9]+(?:\.[0-9]+)?)\s*\*\s*(?:img_n|image_count|images_[a-z0-9_]+|\bn\b))",
    re.I,
)


def extract_expr_base_image_usd(expr: str) -> float | None:
    """Extract positive base-tier per-image USD quota from New API tiered billing_expr."""
    if not expr or not isinstance(expr, str):
        return None
    vals: list[float] = []
    for m in _EXPR_NUM_RE.finditer(expr):
        raw = m.group(1) or m.group(2) or m.group(3)
        if raw is not None:
            v = float(raw)
            if 0.02 <= v <= 10.0:
                vals.append(v)
    return min(vals) if vals else None


def norm_protos(raw_list: Any) -> list[str]:
    if not isinstance(raw_list, list):
        return ["openai"]
    out: list[str] = []
    for x in raw_list:
        s = str(x or "").strip().lower()
        if s and s not in out:
            out.append(s)
    return out or ["openai"]


def main() -> None:
    stations_doc = json.loads((SNAP_DIR / "stations.json").read_text(encoding="utf-8"))
    domain_to_idx: dict[str, int] = {}
    domain_to_topup: dict[str, float] = {}
    domain_active: set[str] = set()

    for idx, row in enumerate(stations_doc.get("rows") or []):
        if not isinstance(row, list) or len(row) < 18:
            continue
        dom = str(row[0] or "").strip().lower()
        if not dom:
            continue
        domain_to_idx[dom] = idx
        tp = row[17]
        domain_to_topup[dom] = float(tp) if isinstance(tp, (int, float)) and tp > 0 else 1.0
        status = str(row[5] or "active")
        flags = int(row[6] or 0)
        is_flagged = (flags & 1) != 0
        if status == "active" and not is_flagged:
            domain_active.add(dom)

    market_rows: dict[str, list[list[Any]]] = {
        "seedream-5.5": [],
        "seedream-5.5-uncensored": [],
    }
    evidence_map: dict[str, dict[str, list[Any]]] = {
        "seedream-5.5": {},
        "seedream-5.5-uncensored": {},
    }

    lane_id = {"standard": 0, "caveat": 1, "welfare": 2}
    kind_id = {"token": 0, "call": 1}

    import concurrent.futures

    def _load_raw_if_sd55(dom: str) -> tuple[str, dict[str, Any]] | None:
        gz = RAW_DIR / f"{dom}.json.gz"
        if not gz.is_file():
            return None
        try:
            text = gzip.open(gz, "rt", encoding="utf-8").read()
            if "seedr" not in text.lower() and "seedram" not in text.lower():
                return None
            return dom, json.loads(text)
        except Exception:
            return None

    loaded_docs: list[tuple[str, dict[str, Any]]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(_load_raw_if_sd55, sorted(domain_to_idx.keys())):
            if res is not None:
                loaded_docs.append(res)

    for dom, doc in loaded_docs:
        pricing = doc.get("pricing") if isinstance(doc.get("pricing"), dict) else {}
        items = pricing.get("data") if isinstance(pricing.get("data"), list) else []
        if not items:
            continue
        gr_map = pricing.get("group_ratio") if isinstance(pricing.get("group_ratio"), dict) else {}
        ug_map = pricing.get("usable_group") if isinstance(pricing.get("usable_group"), dict) else {}
        raw_topup = domain_to_topup[dom]
        s_idx = domain_to_idx[dom]

        per_slug_offers: dict[str, list[tuple[float, list[Any]]]] = {
            "seedream-5.5": [],
            "seedream-5.5-uncensored": [],
        }

        for it in items:
            if not isinstance(it, dict):
                continue
            mn = str(it.get("model_name") or "").strip()
            if not mn or not PAT_SD55.search(mn):
                continue
            if PAT_EXCLUDE_TASK.search(mn):
                continue
            slug = "seedream-5.5-uncensored" if PAT_UNCENSORED.search(mn) else "seedream-5.5"

            qt = it.get("quota_type")
            mp = it.get("model_price")
            mr = it.get("model_ratio")
            cr = it.get("completion_ratio")
            be = str(it.get("billing_expr") or "")
            expr_usd = extract_expr_base_image_usd(be)

            # Resolve effective billing kind & base USD unit
            eff_kind: str | None = None
            base_call_usd: float | None = None
            base_in_usd: float | None = None
            base_out_usd: float | None = None

            if expr_usd is not None:
                # Tiered per-image billing_expr overrides dummy model_price / 37.5 ratio
                eff_kind = "call"
                base_call_usd = expr_usd
            elif qt == 1 and isinstance(mp, (int, float)) and float(mp) > 0:
                eff_kind = "call"
                base_call_usd = float(mp)
            elif qt == 0 and isinstance(mr, (int, float)) and float(mr) > 0:
                # Reject New API unconfigured 37.5 default placeholder
                if abs(float(mr) - 37.5) < 1e-6:
                    continue
                eff_kind = "token"
                base_in_usd = float(mr) * 2.0
                eff_cr = float(cr) if isinstance(cr, (int, float)) and float(cr) > 0 else 1.0
                base_out_usd = base_in_usd * eff_cr
            else:
                continue

            eg_raw = it.get("enable_groups")
            groups = [str(g) for g in eg_raw if str(g).strip()] if isinstance(eg_raw, list) and eg_raw else (
                [str(k) for k in gr_map.keys()] or ["default"]
            )
            def_avail = 1 if any(g.strip().lower() in ("default", "auto") for g in groups) else 0
            protos = norm_protos(it.get("supported_endpoint_types"))
            name_mask = CT.extract_channel_mask(mn)

            model_groups_ev: list[list[Any]] = []
            groups_mask = 0
            for g in groups:
                desc = str(ug_map.get(g) or "").strip()
                if PAT_NOUSE.search(f"{g} {desc}"):
                    continue
                g_val = gr_map.get(g, 1.0)
                if not isinstance(g_val, (int, float)) or not math.isfinite(float(g_val)) or float(g_val) < 0:
                    continue
                g_ratio = float(g_val)
                g_mask = CT.extract_channel_mask(f"{g} {desc}")
                groups_mask |= g_mask
                if len(model_groups_ev) < 5:
                    model_groups_ev.append([g, round(g_ratio, 4), g_mask, desc[:36] if desc else None])

                if dom not in domain_active:
                    continue

                is_free = g_ratio == 0.0
                blob = f"{g} {desc} {mn}"
                if is_free or PAT_WELFARE.search(blob):
                    lane = "welfare"
                elif PAT_CAVEAT.search(blob):
                    lane = "caveat"
                else:
                    lane = "standard"

                if eff_kind == "call" and base_call_usd is not None:
                    call_cny = round(base_call_usd * g_ratio * raw_topup, 4)
                    if not is_free and call_cny < 0.005:
                        continue
                    mon_cny = round(call_cny * MONTHLY_REF_IMAGES, 2)
                    sav = round((1.0 - call_cny / OFFICIAL_CALL_CNY) * 100.0, 1) if OFFICIAL_CALL_CNY > 0 else None
                    row_compact = [
                        s_idx,
                        g,
                        round(g_ratio, 4),
                        lane_id[lane],
                        kind_id["call"],
                        None,
                        None,
                        None,
                        call_cny,
                        mon_cny,
                        sav,
                        1 if is_free else 0,
                    ]
                    per_slug_offers[slug].append((call_cny if not is_free else 999999.0, row_compact))
                elif eff_kind == "token" and base_in_usd is not None and base_out_usd is not None:
                    in_cny = round(base_in_usd * g_ratio * raw_topup, 4)
                    out_cny = round(base_out_usd * g_ratio * raw_topup, 4)
                    if not is_free and in_cny <= 0:
                        continue
                    mon_cny = round((in_cny * 3.6 + out_cny * 0.9), 2)
                    row_compact = [
                        s_idx,
                        g,
                        round(g_ratio, 4),
                        lane_id[lane],
                        kind_id["token"],
                        in_cny,
                        out_cny,
                        None,
                        None,
                        mon_cny,
                        None,
                        1 if is_free else 0,
                    ]
                    per_slug_offers[slug].append((mon_cny if not is_free else 999999.0, row_compact))

            if model_groups_ev and dom not in evidence_map[slug]:
                evidence_map[slug][dom] = [
                    mn,
                    def_avail,
                    protos,
                    int(name_mask | groups_mask),
                    model_groups_ev,
                ]

        for slug, offers in per_slug_offers.items():
            if not offers:
                continue
            offers.sort(key=lambda pair: pair[0])
            # Deduplicate by (group_name, kind_id) keeping lowest valid price
            seen_gk: set[tuple[str, int]] = set()
            for _, r_comp in offers:
                gk = (str(r_comp[1]).lower(), int(r_comp[4]))
                if gk in seen_gk:
                    continue
                seen_gk.add(gk)
                market_rows[slug].append(r_comp)

    for slug in ("seedream-5.5", "seedream-5.5-uncensored"):
        mq_path = SNAP_DIR / f"market-{slug}.json"
        em_path = SNAP_DIR / f"evidence-m-{slug}.json"
        mq_path.write_text(
            json.dumps({"schema": 1, "slug": slug, "rows": market_rows[slug]}, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        em_path.write_text(
            json.dumps(evidence_map[slug], ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        dom_cnt = len({r[0] for r in market_rows[slug]})
        call_cnt = sum(1 for r in market_rows[slug] if r[4] == 1)
        tok_cnt = sum(1 for r in market_rows[slug] if r[4] == 0)
        print(
            f"[OK] {slug}: market_rows={len(market_rows[slug])} (call={call_cnt}, token={tok_cnt}) "
            f"across {dom_cnt} active stations; evidence_domains={len(evidence_map[slug])}"
        )


if __name__ == "__main__":
    main()
