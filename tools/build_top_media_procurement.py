#!/usr/bin/env python3
"""Unified snapshot builder + Standard SOP runner for all Top-Tier Image & Video models.

Scans `data/raw/*.json.gz` across all 8,560 active stations ONCE in parallel (12 workers),
emitting `_internal_snap/market-<slug>.json` + `evidence-m-<slug>.json` for 11 flagship
media models (in addition to `seedream-5.5` and `seedream-5.5-uncensored`), then executes
`procurement.cli.run --stage all-offline` deterministically for each track.

Strict pricing & anti-trap rules:
  - Separates `call` (per-image / per-video) from `token` (per-1M tokens); never converts between them.
  - Parses New API `billing_expr` (`fixed(...)`, `image_count * X`, `seconds * X`, `tier(...)`) so
    dummy `model_price` / `37.5` placeholders never masquerade as fake ultra-low prices.
  - Rejects unconfigured New API default `model_ratio == 37.5` when no valid `billing_expr` exists.
"""
from __future__ import annotations

import concurrent.futures
import gzip
import json
import math
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

import channel_tags as CT  # noqa: E402
import pricing as P  # noqa: E402

SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
RAW_DIR = ROOT / "data" / "raw"
RUNS_ROOT = ROOT.parent / "procurement-runs"

PAT_WELFARE = re.compile(r"(?:公益|福利|免费|白嫖|体验|试用|测试|(?<![a-z])(?:free|test)(?![a-z]))", re.I)
PAT_CAVEAT = re.compile(r"(?:特惠|特价|限时|促销|低价|混池|打野|(?<![a-z])promo(?![a-z]))", re.I)
PAT_NOUSE = re.compile(r"(?:禁止使用|禁用|勿用|不要用|请勿使用|停用|已下线|废弃|内部使用|仅限内部)")

_EXPR_UNIT_RE = re.compile(
    r"(?:fixed\(\s*([0-9]+(?:\.[0-9]+)?)\s*\)|"
    r"tier\(\s*\"按次\"\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*\)|"
    r"(?:img_n|image_count|images_[a-z0-9_]+|\bn\b)\s*\*\s*([0-9]+(?:\.[0-9]+)?)|"
    r"([0-9]+(?:\.[0-9]+)?)\s*\*\s*(?:img_n|image_count|images_[a-z0-9_]+|\bn\b)|"
    r"u\(\s*\"seconds\"\s*\)\s*\*\s*([0-9]+(?:\.[0-9]+)?))",
    re.I,
)

# 11 new flagship media tracks (seedream-5.5 & seedream-5.5-uncensored already built & SOP-run)
MEDIA_SPECS: list[dict[str, Any]] = [
    {
        "slug": "gpt-image-2.6",
        "title": "GPT Image 2.6（Flare / Sunburst 旗舰生图·改图）",
        "category": "image",
        "official_call_cny": 0.04,
        "monthly_calls": 50000,
        "max_call_cny": 0.08,
        "max_input_cny": 20.0,
        "max_output_cny": 80.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"gpt-image-2\.6(?:-(?:flare|sunburst))?$", re.I),
        "exclude": re.compile(r"4k", re.I),
        "agentied_status": "在售 ¥0.02/张（#110 Quna 403 故障，依赖 #139 YYAPI，急需低价热备）",
    },
    {
        "slug": "nano-banana-3",
        "title": "Nano Banana 3（Google Gemini 最新顶级生图）",
        "category": "image",
        "official_call_cny": 0.15,
        "monthly_calls": 30000,
        "max_call_cny": 0.25,
        "max_input_cny": 30.0,
        "max_output_cny": 120.0,
        "allowed_rates": ["L-A", "L-B", "L-C"],
        "require_open_reg": False,
        "min_age": 30,
        "pattern": re.compile(r"(?:gemini-)?nano-?banana-?3(?:\b|[-_](?:pro|as|c)\b)", re.I),
        "exclude": re.compile(r"8k", re.I),
        "agentied_status": "今日新上 ¥0.15/张（现仅 #139 YYAPI ¥0.12/张单点供货，缺异构热备）",
    },
    {
        "slug": "gemini-3-pro-image",
        "title": "Gemini 3 Pro Image / Nano Banana Pro（专业高分生图）",
        "category": "image",
        "official_call_cny": 0.28,
        "monthly_calls": 20000,
        "max_call_cny": 0.35,
        "max_input_cny": 25.0,
        "max_output_cny": 120.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"(?:gemini-3-pro-image(?:-preview)?|nano-banana-pro)$", re.I),
        "exclude": None,
        "agentied_status": "在售 nano-banana-pro（#114 近 7 日无记账，需稳定新主力）",
    },
    {
        "slug": "flux-2-pro",
        "title": "Flux.2 Pro / Kontext Pro（欧美商业视觉与局部重绘旗舰）",
        "category": "image",
        "official_call_cny": 0.32,
        "monthly_calls": 20000,
        "max_call_cny": 0.35,
        "max_input_cny": 35.0,
        "max_output_cny": 95.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"(?:black-forest-labs/)?(?:flux[-_.]2[-_.](?:pro|max)|flux[-_.]kontext[-_.](?:pro|max))$", re.I),
        "exclude": None,
        "agentied_status": "未上架（图片通用组商业设计补强候选）",
    },
    {
        "slug": "grok-imagine-image-2.0",
        "title": "Grok Imagine Image 2.0（xAI 旗舰生图）",
        "category": "image",
        "official_call_cny": 0.15,
        "monthly_calls": 20000,
        "max_call_cny": 0.20,
        "max_input_cny": 20.0,
        "max_output_cny": 60.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"grok-imagine-image(?:-2\.0)?$", re.I),
        "exclude": None,
        "agentied_status": "未上架（xAI 图像生成品类储备）",
    },
    {
        "slug": "seedance-2.5",
        "title": "Seedance 2.5（字节豆包旗舰视频生成）",
        "category": "video",
        "official_call_cny": 10.0,
        "monthly_calls": 1500,
        "max_call_cny": 14.0,
        "max_input_cny": 35.0,
        "max_output_cny": 130.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"(?:doubao-)?seedance-2[-_.]5(?:-(?:260628|flash(?:-261115)?))?$", re.I),
        "exclude": re.compile(r"draft", re.I),
        "agentied_status": "在售 ¥14–¥37.5/次（#75 403 失效，#113 余额预警，急需补源）",
    },
    {
        "slug": "veo-3.1",
        "title": "Google Veo 3.1（原生音画同出旗舰视频）",
        "category": "video",
        "official_call_cny": 2.0,
        "monthly_calls": 2000,
        "max_call_cny": 2.0,
        "max_input_cny": 45.0,
        "max_output_cny": 160.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"veo[-_.]?3[-_.]1(?:-(?:fast|generate-preview|fast-generate-preview))?$", re.I),
        "exclude": None,
        "agentied_status": "在售 ¥2.0/次（需筛选 <=¥1.5/次 异构直连主备）",
    },
    {
        "slug": "sora-2",
        "title": "OpenAI Sora 2 / Sora 2 Pro（顶级物理世界视频）",
        "category": "video",
        "official_call_cny": 2.5,
        "monthly_calls": 1500,
        "max_call_cny": 3.0,
        "max_input_cny": 50.0,
        "max_output_cny": 180.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"sora[-_.]2(?:-(?:pro|hd))?$", re.I),
        "exclude": None,
        "agentied_status": "未上架（视频组高优上新品类）",
    },
    {
        "slug": "grok-imagine-video-1.5",
        "title": "Grok Imagine Video 1.5（xAI 高普及视频生成）",
        "category": "video",
        "official_call_cny": 1.6,
        "monthly_calls": 2000,
        "max_call_cny": 2.0,
        "max_input_cny": 35.0,
        "max_output_cny": 120.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"grok-imagine-video(?:-1\.5(?:-preview)?)?$", re.I),
        "exclude": None,
        "agentied_status": "在售 ¥0.32/秒（5秒约 ¥1.60，筛选低价按次/按秒源）",
    },
    {
        "slug": "minimax-h3",
        "title": "MiniMax Hailuo H3（海螺 H3 主力视频生成）",
        "category": "video",
        "official_call_cny": 1.5,
        "monthly_calls": 2000,
        "max_call_cny": 2.0,
        "max_input_cny": 30.0,
        "max_output_cny": 95.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"(?:minimax-h3(?:-特惠)?|hailuo-02(?:-pro)?)$", re.I),
        "exclude": None,
        "agentied_status": "在售 ¥0.054–0.276/秒（原 #75 失效后需新稳定上游）",
    },
    {
        "slug": "kling-v2.6",
        "title": "可灵 Kling v2.6 / v2.5 Turbo（快手旗舰视频）",
        "category": "video",
        "official_call_cny": 2.5,
        "monthly_calls": 1500,
        "max_call_cny": 3.0,
        "max_input_cny": 40.0,
        "max_output_cny": 130.0,
        "allowed_rates": ["L-A", "L-B"],
        "require_open_reg": True,
        "min_age": 60,
        "pattern": re.compile(r"kling[-_.]v?2[-_.](?:6|5-turbo)(?:[-_.](?:std|pro))?$", re.I),
        "exclude": re.compile(r"inkling", re.I),
        "agentied_status": "未上架（国产旗舰视频补强候选）",
    },
]

QUICK_KEYWORDS = (
    "gpt-image-2.6",
    "banana-3",
    "banana3",
    "gemini-3-pro-image",
    "nano-banana-pro",
    "flux-2",
    "flux.2",
    "flux-kontext",
    "grok-imagine",
    "seedance-2",
    "veo-3.1",
    "veo3.1",
    "sora-2",
    "minimax-h3",
    "hailuo-02",
    "kling-",
)


def extract_expr_call_usd(expr: str, is_video: bool) -> float | None:
    if not expr or not isinstance(expr, str):
        return None
    vals: list[float] = []
    for m in _EXPR_UNIT_RE.finditer(expr):
        if m.group(5) is not None:
            # u("seconds") * rate -> normalize to 5-second standard video clip
            sec_rate = float(m.group(5))
            if 0.005 <= sec_rate <= 10.0:
                vals.append(sec_rate * (5.0 if is_video else 1.0))
        else:
            raw = m.group(1) or m.group(2) or m.group(3) or m.group(4)
            if raw is not None:
                v = float(raw)
                if 0.005 <= v <= 100.0:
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
        if status == "active" and (flags & 1) == 0:
            domain_active.add(dom)

    market_rows: dict[str, list[list[Any]]] = {sp["slug"]: [] for sp in MEDIA_SPECS}
    evidence_map: dict[str, dict[str, list[Any]]] = {sp["slug"]: {} for sp in MEDIA_SPECS}

    lane_id = {"standard": 0, "caveat": 1, "welfare": 2}
    kind_id = {"token": 0, "call": 1}

    def _load_if_media(dom: str) -> tuple[str, dict[str, Any]] | None:
        gz = RAW_DIR / f"{dom}.json.gz"
        if not gz.is_file():
            return None
        try:
            text = gzip.open(gz, "rt", encoding="utf-8").read()
            low = text.lower()
            if not any(kw in low for kw in QUICK_KEYWORDS):
                return None
            return dom, json.loads(text)
        except Exception:
            return None

    print(f"Scanning {len(domain_to_idx)} stations in parallel for 11 top media models...", flush=True)
    loaded_docs: list[tuple[str, dict[str, Any]]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(_load_if_media, sorted(domain_to_idx.keys())):
            if res is not None:
                loaded_docs.append(res)
    print(f"Loaded {len(loaded_docs)} stations containing target media keywords.", flush=True)

    for dom, doc in loaded_docs:
        pricing = doc.get("pricing") if isinstance(doc.get("pricing"), dict) else {}
        items = pricing.get("data") if isinstance(pricing.get("data"), list) else []
        if not items:
            continue
        st_doc = doc.get("status") if isinstance(doc.get("status"), dict) else {}
        if isinstance(st_doc.get("data"), dict):
            st_doc = st_doc["data"]
        qpu = P._num(st_doc.get("quota_per_unit")) if isinstance(st_doc, dict) else None
        tp_can, _ = P.topup_price(st_doc if isinstance(st_doc, dict) else None)
        gr_map = pricing.get("group_ratio") if isinstance(pricing.get("group_ratio"), dict) else {}
        ug_map = pricing.get("usable_group") if isinstance(pricing.get("usable_group"), dict) else {}
        raw_topup = float(tp_can) if (tp_can is not None and tp_can > 0) else domain_to_topup[dom]
        s_idx = domain_to_idx[dom]

        per_slug_offers: dict[str, list[tuple[float, list[Any]]]] = {sp["slug"]: [] for sp in MEDIA_SPECS}

        for it in items:
            if not isinstance(it, dict):
                continue
            mn = str(it.get("model_name") or "").strip()
            if not mn:
                continue

            matched_spec: dict[str, Any] | None = None
            for sp in MEDIA_SPECS:
                if sp["pattern"].search(mn):
                    if sp["exclude"] is not None and sp["exclude"].search(mn):
                        continue
                    matched_spec = sp
                    break
            if matched_spec is None:
                continue

            slug = matched_spec["slug"]
            is_video = matched_spec["category"] == "video"
            off_call = float(matched_spec["official_call_cny"])
            ref_calls = float(matched_spec["monthly_calls"])

            eff_kind, base_in_usd, base_out_usd, base_call_usd, _used_expr = P.resolve_item_base_usd(it, qpu=qpu)
            if eff_kind is None:
                expr_usd = extract_expr_call_usd(str(it.get("billing_expr") or ""), is_video=is_video)
                if expr_usd is not None:
                    eff_kind, base_call_usd = "call", expr_usd
            if eff_kind is None:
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
                    if not is_free and call_cny < (0.01 if is_video else 0.002):
                        continue
                    mon_cny = round(call_cny * 1500.0, 2)
                    sav = round((1.0 - call_cny / off_call) * 100.0, 1) if off_call > 0 else None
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
            seen_gk: set[tuple[str, int]] = set()
            for _, r_comp in offers:
                gk = (str(r_comp[1]).lower(), int(r_comp[4]))
                if gk in seen_gk:
                    continue
                seen_gk.add(gk)
                market_rows[slug].append(r_comp)

    run_registry: list[dict[str, Any]] = []
    for sp in MEDIA_SPECS:
        slug = sp["slug"]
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
        print(f"[SNAP] {slug:24s}: rows={len(market_rows[slug]):4d} (call={call_cnt:4d}, tok={tok_cnt:4d}) stations={dom_cnt:4d}", flush=True)

        # Write RFQ & execute Standard SOP all-offline
        rfq_obj = {
            "title": f"{sp['title']} 企业进货采购（SOP 标准选源）",
            "requester": "media-procurement-lead",
            "environment": "production",
            "models": [
                {
                    "slug": slug,
                    "required": True,
                    "monthly_weight": 1.0,
                    "monthly_calls": sp["monthly_calls"],
                    "max_call_cny": sp["max_call_cny"],
                    "max_input_cny": sp["max_input_cny"],
                    "max_output_cny": sp["max_output_cny"],
                    "protocols": [],
                }
            ],
            "budget": {
                "monthly_cap_cny": round(float(sp["monthly_calls"]) * float(sp["max_call_cny"]), 2),
                "pilot_per_station_cny": 20.0,
            },
            "sla": {
                "min_uptime30d": 95.0,
                "max_median_ms": 4500.0,
            },
            "compliance": {
                "allowed_rate_grades": sp["allowed_rates"],
                "banned_channel_tags": ["welfare_free"],
                "channel_tag_scope": "quote",
                "require_open_registration": sp["require_open_reg"],
                "min_model_count": 5,
                "require_invoice": False,
                "min_domain_age_days": sp["min_age"],
                "min_support_grade": "NONE",
                "max_min_topup_cny": 300.0,
                "max_price_hike_30d_pct": 40.0,
            },
            "portfolio": {
                "primary_count": 2,
                "hot_backup_count": 2,
                "overflow_count": 1,
                "require_heterogeneous": True,
            },
        }
        rfq_path = RUNS_ROOT / f"rfq-media-{slug}-20261214.json"
        rfq_path.write_text(json.dumps(rfq_obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        proc = subprocess.run(
            [
                "py",
                "-3.12",
                "-X",
                "utf8",
                "-m",
                "procurement.cli.run",
                "--rfq",
                str(rfq_path),
                "--stage",
                "all-offline",
                "--json",
            ],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if proc.returncode != 0:
            print(f"[ERR] SOP failed for {slug}: {proc.stderr or proc.stdout}", flush=True)
            sys.exit(proc.returncode)

        # Parse run_id from JSON output
        out_txt = proc.stdout.strip()
        json_start = out_txt.find("{")
        res_json = json.loads(out_txt[json_start:]) if json_start >= 0 else {}
        run_id = res_json.get("run_id") or ""
        shortlist_cnt = ((res_json.get("stages") or {}).get("stage1") or {}).get("shortlist_count", 0)
        leak_ok = bool((res_json.get("key_leak_check") or {}).get("passed"))
        print(f"[SOP ] {slug:24s} -> run_id={run_id} shortlisted={shortlist_cnt:3d} leak_check={leak_ok}", flush=True)

        run_registry.append(
            {
                "slug": slug,
                "title": sp["title"],
                "category": sp["category"],
                "run_id": run_id,
                "rfq_file": rfq_path.name,
                "active_stations": dom_cnt,
                "market_rows": len(market_rows[slug]),
                "call_rows": call_cnt,
                "token_rows": tok_cnt,
                "shortlisted": shortlist_cnt,
                "official_call_cny": sp["official_call_cny"],
                "max_call_cny": sp["max_call_cny"],
                "monthly_calls": sp["monthly_calls"],
                "agentied_status": sp["agentied_status"],
            }
        )

    reg_out = RUNS_ROOT / "top-media-runs-20261214.json"
    reg_out.write_text(json.dumps(run_registry, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\n[DONE] Saved media procurement run registry to {reg_out}", flush=True)


if __name__ == "__main__":
    main()
