#!/usr/bin/env python3
"""Batch snapshot builder & Standard SOP v1.2 runner for 23 additional Flagship Image, Video/Audio & Text/Coding models.

Expands the 比价网 Enterprise Procurement Center from 15 tracks -> 39 tracks:
  - Image (+6 -> 13): nano-banana-2.1, gpt-image-2.5, qwen-image-3.0, wan2.7-image, z-image, midjourney
  - Video & Audio (+4 -> 10): wan3.0-video, seedance-2.0, viduq3, suno-music
  - Text / Coding / Domestic (+14 -> 16): claude-opus-5-5 (existing run), claude-sonnet-5-5, claude-fable-5-2,
    claude-haiku-5-5, deepseek-v4.1-flash, deepseek-v4-pro, gpt-6.1-sol, gpt-6.2-astra, gemini-4-hydrogen,
    glm-5.3, kimi-k3, qwen3.8-max, minimax-m3, grok-4.7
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

import build_top_media_procurement as BTM  # noqa: E402
import channel_tags as CT  # noqa: E402
import pricing as P  # noqa: E402

SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
RAW_DIR = ROOT / "data" / "raw"
RUNS_ROOT = ROOT.parent / "procurement-runs"

# 20 models needing fresh market-<slug>.json from data/raw/*.json.gz
NEW_SCAN_SPECS: list[dict[str, Any]] = [
    # --- Image (+6) ---
    {
        "slug": "nano-banana-2.1",
        "title": "Nano Banana 2.1（Gemini 图像日常主力）",
        "category": "image",
        "official_call_cny": 0.12,
        "monthly_calls": 40000,
        "max_call_cny": 0.25,
        "max_input_cny": 20.0,
        "max_output_cny": 80.0,
        "pattern": re.compile(r"(?:gemini-)?nano-?banana-?2(?:\.1)?(?:-[a-z0-9]+)*$", re.I),
        "exclude": re.compile(r"4k|8k|edit", re.I),
        "agentied_status": "图片通用在售 ¥0.08/张（需高频高稳热备）",
        "retail_note": "站内零售 ¥0.08/张，进货建议 <= ¥0.05/张",
    },
    {
        "slug": "gpt-image-2.5",
        "title": "GPT Image 2 / 2.5（OpenAI 经典生图系列）",
        "category": "image",
        "official_call_cny": 0.04,
        "monthly_calls": 50000,
        "max_call_cny": 0.08,
        "max_input_cny": 15.0,
        "max_output_cny": 60.0,
        "pattern": re.compile(r"gpt-image-2(?:\.5(?:-(?:flare|sunburst))?)?$", re.I),
        "exclude": None,
        "agentied_status": "图片分组在售 ¥0.024/张（#125 渠道供货，备用补强）",
        "retail_note": "图片组固定 ¥0.024/张，进货 <= ¥0.018/张",
    },
    {
        "slug": "qwen-image-3.0",
        "title": "Qwen Image 3.0 / Max（阿里通义中文海报生图）",
        "category": "image",
        "official_call_cny": 0.20,
        "monthly_calls": 15000,
        "max_call_cny": 0.35,
        "max_input_cny": 20.0,
        "max_output_cny": 60.0,
        "pattern": re.compile(r"qwen[-_.]image[-_.](?:3\.0(?:-pro)?|max|2\.0(?:-pro)?)$", re.I),
        "exclude": None,
        "agentied_status": "国产生图补强候选（无审查组另有 Qwen-2.1 #162 故障）",
        "retail_note": "建议零售 ¥0.12–0.20/张，进货 <= ¥0.10/张",
    },
    {
        "slug": "wan2.7-image",
        "title": "通义万相 Wan 2.7 Image（阿里旗舰图像生成）",
        "category": "image",
        "official_call_cny": 0.20,
        "monthly_calls": 15000,
        "max_call_cny": 0.35,
        "max_input_cny": 20.0,
        "max_output_cny": 60.0,
        "pattern": re.compile(r"wan2\.[567]-image(?:-pro)?$", re.I),
        "exclude": None,
        "agentied_status": "图片通用组国模矩阵储备",
        "retail_note": "进货建议 <= ¥0.12/张",
    },
    {
        "slug": "z-image",
        "title": "Z-Image / Turbo（阿里通义开源生图 · 审核策略以各站实测为准）",
        "category": "image",
        "official_call_cny": 0.30,
        "monthly_calls": 10000,
        "max_call_cny": 0.45,
        "max_input_cny": 25.0,
        "max_output_cny": 80.0,
        "pattern": re.compile(r"(?:^|--)z-image(?:-(?:turbo|pro|uncensored|spicy|intl-pro))?$", re.I),
        "exclude": None,
        "agentied_status": "开源生图备选（仅匹配标准 Z-Image 型号；是否带安全审核需逐站实测）",
        "retail_note": "优先选 <= ¥0.15/次 1:1 源；标准 z-image 多数经官方/代理带安全过滤，不能直接等同无审查源",
    },
    {
        "slug": "midjourney",
        "title": "Midjourney V7 / V8.2 / MJ Imagine（商业视觉）",
        "category": "image",
        "official_call_cny": 0.35,
        "monthly_calls": 20000,
        "max_call_cny": 0.60,
        "max_input_cny": 30.0,
        "max_output_cny": 100.0,
        "pattern": re.compile(r"(?:midjourney(?:-v[678]\.[12])?|mj_imagine)$", re.I),
        "exclude": None,
        "agentied_status": "设计类商业客群刚需上新候选",
        "retail_note": "fast 模式进货 <= ¥0.25/次，relax <= ¥0.10/次",
    },
    # --- Video & Audio (+4) ---
    {
        "slug": "wan3.0-video",
        "title": "通义万相 Wan 3.0 Video（阿里旗舰视频生成）",
        "category": "video",
        "official_call_cny": 2.0,
        "monthly_calls": 2000,
        "max_call_cny": 3.0,
        "max_input_cny": 30.0,
        "max_output_cny": 90.0,
        "pattern": re.compile(r"wan3\.0-video(?:-prime)?(?:-p)?$", re.I),
        "exclude": None,
        "agentied_status": "视频组在售 wan3.0 系列（需稳定国产低价源）",
        "retail_note": "进货严控 <= ¥1.0–1.5/次，留意按秒 vs 按段区别",
    },
    {
        "slug": "seedance-2.0",
        "title": "Seedance 2.0（字节豆包主力视频系列）",
        "category": "video",
        "official_call_cny": 4.0,
        "monthly_calls": 2500,
        "max_call_cny": 6.0,
        "max_input_cny": 25.0,
        "max_output_cny": 80.0,
        "pattern": re.compile(r"(?:doubao-)?seedance-2\.0(?:-(?:fast|mini|plus|720p))?$", re.I),
        "exclude": None,
        "agentied_status": "视频组在售 15+ 变体（需低成本按次/按秒热备）",
        "retail_note": "配合 agentied_media 核对按分辨率秒单价",
    },
    {
        "slug": "viduq3",
        "title": "Vidu Q3 Pro / Turbo（生数科技音画视频）",
        "category": "video",
        "official_call_cny": 2.0,
        "monthly_calls": 1500,
        "max_call_cny": 3.5,
        "max_input_cny": 30.0,
        "max_output_cny": 90.0,
        "pattern": re.compile(r"vidu(?:q3-(?:pro|turbo)|q4-preview|q2-(?:pro|turbo))$", re.I),
        "exclude": None,
        "agentied_status": "视频组国模动画与首尾帧上新候选",
        "retail_note": "进货 <= ¥1.2/次（含音效版本单核）",
    },
    {
        "slug": "suno-music",
        "title": "Suno V6 / Music（AI 音乐与人声歌曲生成）",
        "category": "video",
        "official_call_cny": 0.40,
        "monthly_calls": 15000,
        "max_call_cny": 0.80,
        "max_input_cny": 20.0,
        "max_output_cny": 60.0,
        "pattern": re.compile(r"(?:suno[-_]v6(?:-mini)?|suno_music(?:_open)?)$", re.I),
        "exclude": None,
        "agentied_status": "音视频矩阵扩展上新候选",
        "retail_note": "单首进货 <= ¥0.25/次",
    },
    # --- Text / Coding / Domestic (+10 new scans; plus 3 existing-snap models & claude-opus-5-5) ---
    {
        "slug": "claude-fable-5-2",
        "title": "Claude Fable 5.2（Anthropic 叙事与推理旗舰）",
        "category": "text",
        "official_in_cny": 53.36,
        "official_out_cny": 266.8,
        "monthly_input_m": 40.0,
        "monthly_output_m": 8.0,
        "max_input_cny": 10.0,
        "max_output_cny": 50.0,
        "pattern": re.compile(r"claude-fable-5-2$", re.I),
        "exclude": None,
        "agentied_status": "Claude Max #117 独立供货 0.8x（¥6.4/¥32），寻找 <0.75x 备份",
        "retail_note": "保留原 temperature 边界，严禁 Kiro/逆向混充",
    },
    {
        "slug": "claude-haiku-5-5",
        "title": "Claude Haiku 5.5（高频低延编程与路由轻量版）",
        "category": "text",
        "official_in_cny": 0.667,
        "official_out_cny": 3.335,
        "monthly_input_m": 150.0,
        "monthly_output_m": 30.0,
        "max_input_cny": 5.0,
        "max_output_cny": 25.0,
        "pattern": re.compile(r"(?:^|/)claude-haiku-5[-.]5$", re.I),
        "exclude": None,
        "agentied_status": "Claude Max 组在售（严谨严把不可降格替代成 Sonnet）",
        "retail_note": "目标 <= 0.7x 官方价，保留 prompt cache 实扣检验",
    },
    {
        "slug": "deepseek-v4-pro",
        "title": "DeepSeek V4 Pro（深度求索满血推理旗舰）",
        "category": "text",
        "official_in_cny": 4.5,
        "official_out_cny": 13.5,
        "monthly_input_m": 300.0,
        "monthly_output_m": 60.0,
        "max_input_cny": 1.0,
        "max_output_cny": 4.0,
        "pattern": re.compile(r"deepseek-v4(?:-pro)?$", re.I),
        "exclude": None,
        "agentied_status": "DS 0.10倍率组主营大单（Odys Chat 工具需转 Responses）",
        "retail_note": "进货严控 <= 0.08x 官方人民币基准",
    },
    {
        "slug": "gpt-6.2-astra",
        "title": "GPT-6.2 Astra / Sol（OpenAI 最新一代满血旗舰）",
        "category": "text",
        "official_in_cny": 53.36,
        "official_out_cny": 266.8,
        "monthly_input_m": 100.0,
        "monthly_output_m": 20.0,
        "max_input_cny": 1.8,
        "max_output_cny": 9.0,
        "pattern": re.compile(r"(?:^|/)gpt-6\.2-astra$", re.I),
        "exclude": None,
        "agentied_status": "gpt pro 0.10/0.15 倍率与 GPT 周卡席位主力",
        "retail_note": "需验证 reasoning + responses 全协议兼容不降质",
    },
    {
        "slug": "gemini-4-hydrogen",
        "title": "Gemini 4 Hydrogen（Google 性价比与抗截断主力）",
        "category": "text",
        "official_in_cny": 10.005,
        "official_out_cny": 50.025,
        "monthly_input_m": 120.0,
        "monthly_output_m": 25.0,
        "max_input_cny": 8.0,
        "max_output_cny": 40.0,
        "pattern": re.compile(r"gemini-4-hydrogen$", re.I),
        "exclude": None,
        "agentied_status": "Gemini Ultra 0.42x 与 Gemini 破甲抗截断组主力",
        "retail_note": "优先支持原生 Gemini 协议与高并发抗截断通道",
    },
    {
        "slug": "glm-5.3",
        "title": "智谱 GLM-5.3 / GLM-5.4（国模编程与推理主力）",
        "category": "text",
        "official_in_cny": 8.0,
        "official_out_cny": 28.0,
        "monthly_input_m": 250.0,
        "monthly_output_m": 50.0,
        "max_input_cny": 1.0,
        "max_output_cny": 4.0,
        "pattern": re.compile(r"(?:^|/)glm-5\.3$", re.I),
        "exclude": None,
        "agentied_status": "国模 0.11x 特惠组核心型号",
        "retail_note": "进货 <= 0.10x 官网人民币价格",
    },
    {
        "slug": "kimi-k3",
        "title": "月之暗面 Kimi K3 / K3.1 Pro（超长上下文旗舰）",
        "category": "text",
        "official_in_cny": 20.0,
        "official_out_cny": 100.0,
        "monthly_input_m": 200.0,
        "monthly_output_m": 40.0,
        "max_input_cny": 2.0,
        "max_output_cny": 8.0,
        "pattern": re.compile(r"kimi-k3(?:\.1-pro)?$", re.I),
        "exclude": None,
        "agentied_status": "国模组高耗量长文本主力",
        "retail_note": "进货 <= 0.10x 且须支持完整工具调用",
    },
    {
        "slug": "qwen3.8-max",
        "title": "通义千问 Qwen 3.8 Max / 3.7 Max（阿里旗舰编码）",
        "category": "text",
        "official_in_cny": 12.0,
        "official_out_cny": 36.0,
        "monthly_input_m": 200.0,
        "monthly_output_m": 40.0,
        "max_input_cny": 1.5,
        "max_output_cny": 6.0,
        "pattern": re.compile(r"qwen3\.[78]-max$", re.I),
        "exclude": None,
        "agentied_status": "国模 0.11x 组核心（含 qwen3.8-flash 协同）",
        "retail_note": "进货 <= 0.10x 阿里云百炼人民币官方价",
    },
    {
        "slug": "minimax-m3",
        "title": "MiniMax M3 / M4（海螺 Agent 高速编程大模型）",
        "category": "text",
        "official_in_cny": 2.1,
        "official_out_cny": 8.4,
        "monthly_input_m": 200.0,
        "monthly_output_m": 40.0,
        "max_input_cny": 1.2,
        "max_output_cny": 5.0,
        "pattern": re.compile(r"minimax-m[34]$", re.I),
        "exclude": None,
        "agentied_status": "国模组按 0.12x 单独定价（需稳定高并发源）",
        "retail_note": "严控 <= 0.10x 进货成本以维持国模组毛利",
    },
    {
        "slug": "grok-4.7",
        "title": "xAI Grok 4.7 / 4.6（实时检索与无拘束推理旗舰）",
        "category": "text",
        "official_in_cny": 13.34,
        "official_out_cny": 40.02,
        "monthly_input_m": 100.0,
        "monthly_output_m": 20.0,
        "max_input_cny": 3.0,
        "max_output_cny": 12.0,
        "pattern": re.compile(r"grok-4\.[67]$", re.I),
        "exclude": None,
        "agentied_status": "通用高阶推理补强候选",
        "retail_note": "进货 <= ¥1.5 / ¥4.5 每百万 token",
    },
]

# Additional 3 models whose market-<slug>.json ALREADY exist in _internal_snap/
EXISTING_SNAP_SPECS: list[dict[str, Any]] = [
    {
        "slug": "claude-sonnet-5-5",
        "title": "Claude Sonnet 5.5（Anthropic 编程主力防降质版）",
        "category": "text",
        "official_in_cny": 13.34,
        "official_out_cny": 66.7,
        "monthly_input_m": 120.0,
        "monthly_output_m": 24.0,
        "max_input_cny": 8.0,
        "max_output_cny": 40.0,
        "pattern": re.compile(r"(?:^|/)claude-sonnet-5[-.]5$", re.I),
        "exclude": None,
        "agentied_status": "Claude Max 满血组 0.9x（严禁 Kiro/官逆掺假池）",
        "retail_note": "对齐 Relaycore 0.8x 直供成本基准，储备 <= 0.75x 备用",
    },
    {
        "slug": "deepseek-v4.1-flash",
        "title": "DeepSeek V4.1 Flash（全站第一主营高并发文字模型）",
        "category": "text",
        "official_in_cny": 1.0,
        "official_out_cny": 4.0,
        "monthly_input_m": 500.0,
        "monthly_output_m": 100.0,
        "max_input_cny": 0.4,
        "max_output_cny": 0.8,
        "pattern": re.compile(r"(?:^|/)deepseek-v4\.1-flash(?:-\d{4})?$", re.I),
        "exclude": None,
        "agentied_status": "Agentied API 第一主营（DS 0.10x 与 PriceAI 主推）",
        "retail_note": "须保持空闲/高峰两档与 Odys Chat->Responses 兼容",
    },
    {
        "slug": "gpt-6.1-sol",
        "title": "GPT-6.1 Sol（OpenAI 高频主力推理与编码）",
        "category": "text",
        "official_in_cny": 13.34,
        "official_out_cny": 66.7,
        "monthly_input_m": 250.0,
        "monthly_output_m": 50.0,
        "max_input_cny": 0.4,
        "max_output_cny": 2.0,
        "pattern": re.compile(r"(?:^|/)gpt-6\.1-sol$", re.I),
        "exclude": None,
        "agentied_status": "gpt pro 0.10/0.15 倍率高频主力",
        "retail_note": "对齐 <= 0.10x 满血不降质成本线",
    },
]

QUICK_KWS = (
    "nano-banana-2",
    "banana-2",
    "gpt-image-2",
    "qwen-image",
    "qwen_image",
    "wan2.",
    "wan3.0",
    "z-image",
    "midjourney",
    "mj_imagine",
    "seedance-2.0",
    "vidu",
    "suno",
    "claude-fable-5-2",
    "claude-haiku-",
    "deepseek-v4",
    "gpt-6.2-",
    "gemini-4-hydrogen",
    "glm-5.",
    "kimi-k3",
    "qwen3.",
    "minimax-m",
    "grok-4.",
)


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

    market_rows: dict[str, list[list[Any]]] = {sp["slug"]: [] for sp in NEW_SCAN_SPECS}
    evidence_map: dict[str, dict[str, list[Any]]] = {sp["slug"]: {} for sp in NEW_SCAN_SPECS}
    lane_id = {"standard": 0, "caveat": 1, "welfare": 2}
    kind_id = {"token": 0, "call": 1}

    def _scan_one_station(dom: str):
        gz = RAW_DIR / f"{dom}.json.gz"
        if not gz.is_file():
            return None
        try:
            txt = gzip.open(gz, "rt", encoding="utf-8").read()
            low = txt.lower()
            if not any(kw in low for kw in QUICK_KWS):
                return None
            doc = json.loads(txt)
        except Exception:
            return None

        pricing = doc.get("pricing") if isinstance(doc.get("pricing"), dict) else {}
        items = pricing.get("data") if isinstance(pricing.get("data"), list) else []
        if not items:
            return None
        st_doc = doc.get("status") if isinstance(doc.get("status"), dict) else {}
        if isinstance(st_doc.get("data"), dict):
            st_doc = st_doc["data"]
        qpu = P._num(st_doc.get("quota_per_unit")) if isinstance(st_doc, dict) else None
        tp_can, _ = P.topup_price(st_doc if isinstance(st_doc, dict) else None)
        gr_map = pricing.get("group_ratio") if isinstance(pricing.get("group_ratio"), dict) else {}
        ug_map = pricing.get("usable_group") if isinstance(pricing.get("usable_group"), dict) else {}
        raw_topup = float(tp_can) if (tp_can is not None and tp_can > 0) else domain_to_topup[dom]
        s_idx = domain_to_idx[dom]
        is_dom_active = dom in domain_active

        per_slug_offers: dict[str, list[tuple[float, list[Any]]]] = {}
        local_ev: dict[str, list[Any]] = {}

        for it in items:
            if not isinstance(it, dict):
                continue
            mn = str(it.get("model_name") or "").strip()
            if not mn:
                continue

            matched_sp: dict[str, Any] | None = None
            for sp in NEW_SCAN_SPECS:
                if sp["pattern"].search(mn):
                    if sp["exclude"] is not None and sp["exclude"].search(mn):
                        continue
                    matched_sp = sp
                    break
            if matched_sp is None:
                continue

            slug = matched_sp["slug"]
            cat = matched_sp["category"]
            is_video = cat == "video"
            eff_kind, base_in_usd, base_out_usd, base_call_usd, _used_expr = P.resolve_item_base_usd(it, qpu=qpu)
            if eff_kind is None and cat != "text":
                expr_usd = BTM.extract_expr_call_usd(str(it.get("billing_expr") or ""), is_video=is_video)
                if expr_usd is not None:
                    eff_kind, base_call_usd = "call", expr_usd
            if eff_kind is None:
                continue

            eg_raw = it.get("enable_groups")
            groups = (
                [str(g) for g in eg_raw if str(g).strip()]
                if isinstance(eg_raw, list) and eg_raw
                else ([str(k) for k in gr_map.keys()] or ["default"])
            )
            def_avail = 1 if any(g.strip().lower() in ("default", "auto") for g in groups) else 0
            protos = BTM.norm_protos(it.get("supported_endpoint_types"))
            name_mask = CT.extract_channel_mask(mn)

            model_groups_ev: list[list[Any]] = []
            groups_mask = 0
            for g in groups:
                desc = str(ug_map.get(g) or "").strip()
                if BTM.PAT_NOUSE.search(f"{g} {desc}"):
                    continue
                g_val = gr_map.get(g, 1.0)
                if not isinstance(g_val, (int, float)) or not math.isfinite(float(g_val)) or float(g_val) < 0:
                    continue
                g_ratio = float(g_val)
                g_mask = CT.extract_channel_mask(f"{g} {desc}")
                groups_mask |= g_mask
                if len(model_groups_ev) < 5:
                    model_groups_ev.append([g, round(g_ratio, 4), g_mask, desc[:36] if desc else None])

                if not is_dom_active:
                    continue

                is_free = g_ratio == 0.0
                blob = f"{g} {desc} {mn}"
                if is_free or BTM.PAT_WELFARE.search(blob):
                    lane = "welfare"
                elif BTM.PAT_CAVEAT.search(blob):
                    lane = "caveat"
                else:
                    lane = "standard"

                if eff_kind == "call" and base_call_usd is not None:
                    call_cny = round(base_call_usd * g_ratio * raw_topup, 4)
                    if not is_free and call_cny < (0.01 if is_video else 0.002):
                        continue
                    mon_cny = round(call_cny * 1500.0, 2)
                    off_c = float(matched_sp.get("official_call_cny") or 0)
                    sav = round((1.0 - call_cny / off_c) * 100.0, 1) if off_c > 0 else None
                    per_slug_offers.setdefault(slug, []).append(
                        (
                            call_cny if not is_free else 999999.0,
                            [s_idx, g, round(g_ratio, 4), lane_id[lane], kind_id["call"], None, None, None, call_cny, mon_cny, sav, 1 if is_free else 0],
                        )
                    )
                elif eff_kind == "token" and base_in_usd is not None and base_out_usd is not None:
                    in_cny = round(base_in_usd * g_ratio * raw_topup, 4)
                    out_cny = round(base_out_usd * g_ratio * raw_topup, 4)
                    if not is_free and in_cny <= 0:
                        continue
                    mon_cny = round(in_cny * 3.6 + out_cny * 0.9, 2)
                    off_i = float(matched_sp.get("official_in_cny") or 0)
                    sav = round((1.0 - in_cny / off_i) * 100.0, 1) if off_i > 0 else None
                    per_slug_offers.setdefault(slug, []).append(
                        (
                            mon_cny if not is_free else 999999.0,
                            [s_idx, g, round(g_ratio, 4), lane_id[lane], kind_id["token"], in_cny, out_cny, None, None, mon_cny, sav, 1 if is_free else 0],
                        )
                    )

            if model_groups_ev and slug not in local_ev:
                local_ev[slug] = [mn, def_avail, protos, int(name_mask | groups_mask), model_groups_ev]

        if not per_slug_offers and not local_ev:
            return None

        compact_offers: dict[str, list[list[Any]]] = {}
        for slug, offers in per_slug_offers.items():
            offers.sort(key=lambda pair: pair[0])
            seen_gk: set[tuple[str, int]] = set()
            kept: list[list[Any]] = []
            for _, r_comp in offers:
                gk = (str(r_comp[1]).lower(), int(r_comp[4]))
                if gk in seen_gk:
                    continue
                seen_gk.add(gk)
                kept.append(r_comp)
            compact_offers[slug] = kept
        return dom, compact_offers, local_ev

    print(f"[1/3] Streaming scan across {len(domain_to_idx)} stations for 20 flagship tracks...", flush=True)
    processed = 0
    matched_stns = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(_scan_one_station, sorted(domain_to_idx.keys())):
            processed += 1
            if processed % 1500 == 0:
                print(f"      scanned {processed}/{len(domain_to_idx)} stations (matched={matched_stns})...", flush=True)
            if res is None:
                continue
            matched_stns += 1
            dom, compact_offers, local_ev = res
            for slug, kept in compact_offers.items():
                market_rows[slug].extend(kept)
            for slug, ev_val in local_ev.items():
                evidence_map[slug][dom] = ev_val
    print(f"      Finished scanning {processed} stations; matched {matched_stns} stations.", flush=True)

    print("[2/3] Writing snapshots & RFQs, then running SOP all-offline (--top-k 60) across 6 parallel workers...", flush=True)
    all_specs = NEW_SCAN_SPECS + EXISTING_SNAP_SPECS
    prep_tasks: list[tuple[dict[str, Any], int, Path]] = []

    for sp in all_specs:
        slug = sp["slug"]
        mq_path = SNAP_DIR / f"market-{slug}.json"
        if slug in market_rows:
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
        else:
            existing_mq = json.loads(mq_path.read_text(encoding="utf-8"))
            dom_cnt = len({r[0] for r in existing_mq.get("rows") or []})

        is_text = sp["category"] == "text"
        model_spec: dict[str, Any] = {
            "slug": slug,
            "required": True,
            "monthly_weight": 1.0,
            "max_input_cny": sp["max_input_cny"],
            "max_output_cny": sp["max_output_cny"],
            "protocols": ["anthropic"] if slug.startswith("claude-") else [],
        }
        if is_text:
            model_spec["monthly_input_m"] = sp["monthly_input_m"]
            model_spec["monthly_output_m"] = sp["monthly_output_m"]
            model_spec["monthly_cache_m"] = round(sp["monthly_input_m"] * 0.6, 1)
            cap_cny = round(
                sp["monthly_input_m"] * sp["max_input_cny"] + sp["monthly_output_m"] * sp["max_output_cny"], 2
            )
        else:
            model_spec["monthly_calls"] = sp["monthly_calls"]
            model_spec["max_call_cny"] = sp["max_call_cny"]
            cap_cny = round(float(sp["monthly_calls"]) * float(sp["max_call_cny"]), 2)

        rfq_obj = {
            "title": f"{sp['title']} 企业进货采购（全系扩展 SOP）",
            "requester": "full-catalog-procurement-lead",
            "environment": "production",
            "models": [model_spec],
            "budget": {
                "monthly_cap_cny": max(500.0, cap_cny),
                "pilot_per_station_cny": 20.0,
            },
            "sla": {"min_uptime30d": 95.0, "max_median_ms": 4500.0},
            "compliance": {
                "allowed_rate_grades": ["L-A", "L-B", "L-C"] if is_text or slug in ("z-image", "midjourney", "viduq3", "suno-music") else ["L-A", "L-B"],
                "banned_channel_tags": ["kiro", "official_reverse", "welfare_free", "promo_mix"] if slug.startswith(("claude-", "gpt-")) else ["welfare_free"],
                "channel_tag_scope": "quote",
                "require_open_registration": slug not in ("claude-fable-5-2", "viduq3", "suno-music"),
                "min_model_count": 5,
                "require_invoice": False,
                "min_domain_age_days": 45,
                "min_support_grade": "NONE",
                "max_min_topup_cny": 500.0,
                "max_price_hike_30d_pct": 40.0,
            },
            "portfolio": {"primary_count": 2, "hot_backup_count": 2, "overflow_count": 1, "require_heterogeneous": True},
        }
        rfq_path = RUNS_ROOT / f"rfq-ext-{slug}-20261214.json"
        rfq_path.write_text(json.dumps(rfq_obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        prep_tasks.append((sp, dom_cnt, rfq_path))

    def _run_one_sop(task_item: tuple[dict[str, Any], int, Path]) -> dict[str, Any]:
        sp, dom_cnt, rfq_path = task_item
        slug = sp["slug"]
        proc = subprocess.run(
            ["py", "-3.12", "-X", "utf8", "-m", "procurement.cli.run", "--rfq", str(rfq_path), "--stage", "all-offline", "--top-k", "60", "--json"],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if proc.returncode != 0:
            raise RuntimeError(f"SOP failed for {slug}: {proc.stderr or proc.stdout}")
        out_txt = proc.stdout.strip()
        j_start = out_txt.find("{")
        res_json = json.loads(out_txt[j_start:]) if j_start >= 0 else {}
        run_id = res_json.get("run_id") or ""
        shortlist_cnt = ((res_json.get("stages") or {}).get("stage1") or {}).get("shortlist_count", 0)
        leak_ok = bool((res_json.get("key_leak_check") or {}).get("passed"))
        print(f"  [SOP] {slug:22s} | stns={dom_cnt:4d} | shortlisted={shortlist_cnt:4d} | run={run_id} | leak={leak_ok}", flush=True)
        return {
            "slug": slug,
            "title": sp["title"],
            "category": sp["category"],
            "run_id": run_id,
            "rfq_file": rfq_path.name,
            "active_stations": dom_cnt,
            "shortlisted": shortlist_cnt,
            "official_call_cny": sp.get("official_call_cny"),
            "official_in_cny": sp.get("official_in_cny"),
            "official_out_cny": sp.get("official_out_cny"),
            "max_call_cny": sp.get("max_call_cny"),
            "max_input_cny": sp["max_input_cny"],
            "max_output_cny": sp["max_output_cny"],
            "monthly_volume": sp.get("monthly_calls") or round((sp.get("monthly_input_m", 100) + sp.get("monthly_output_m", 20)), 1),
            "agentied_status": sp["agentied_status"],
            "retail_note": sp["retail_note"],
            "pattern_source": "extended",
        }

    run_registry: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for entry in ex.map(_run_one_sop, prep_tasks):
            run_registry.append(entry)

    ext_out = RUNS_ROOT / "extended-suite-runs-20261214.json"
    ext_out.write_text(json.dumps(run_registry, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[3/3] Saved {len(run_registry)} extended SOP runs to {ext_out}", flush=True)


if __name__ == "__main__":
    main()
