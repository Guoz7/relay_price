#!/usr/bin/env python3
"""Scan & package ALL remaining flagship models (including gpt-6.3-astra, deepseek-v3.2, and all domestic CN models)
and run Standard SOP v1.2 in-process at full speed (~1-2s per track, zero subprocess overhead).

Also performs a safe read-only live `/api/pricing` sweep across top active + vault stations to capture
brand-new post-12/10 models like `gpt-6.3-astra` that did not exist during the earlier bulk crawl.
"""
from __future__ import annotations

import concurrent.futures
import gzip
import json
import math
import re
import sys
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

import build_full_procurement_suite as BFS  # noqa: E402
import build_top_media_procurement as BTM  # noqa: E402
import channel_tags as CT  # noqa: E402
import pricing as P  # noqa: E402
import procurement.lib.loader as _LDR  # noqa: E402
import procurement.stages.stage0_rfq as _S0_MOD  # noqa: E402
import procurement.stages.stage1_shortlist as _S1_MOD  # noqa: E402
import procurement.stages.stage2_dd as _S2_MOD  # noqa: E402
import procurement.stages.stage4_portfolio as _S4_MOD  # noqa: E402
from procurement.cli.run import _finalize_manifest_action  # noqa: E402
from procurement.stages.stage0_rfq import run_stage0  # noqa: E402
from procurement.stages.stage1_shortlist import run_stage1  # noqa: E402
from procurement.stages.stage2_dd import run_stage2  # noqa: E402
from procurement.stages.stage25_onboarding import init_stage25_onboarding  # noqa: E402
from procurement.stages.stage4_portfolio import run_stage4_portfolio  # noqa: E402

SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
RAW_DIR = ROOT / "data" / "raw"
RUNS_ROOT = ROOT.parent / "procurement-runs"
VAULT_PATH = RUNS_ROOT / "vault-local.json"

EXTRA_SCAN_SPECS: list[dict[str, Any]] = [
    {
        "slug": "gpt-6.3-astra",
        "title": "GPT-6.3 Astra（OpenAI 最新一代满血旗舰 · 实网热采）",
        "category": "text",
        "official_in_cny": 10.0,
        "official_out_cny": 50.0,
        "monthly_input_m": 120.0,
        "monthly_output_m": 25.0,
        "max_input_cny": 2.0,
        "max_output_cny": 10.0,
        "pattern": re.compile(r"(?:^|/)gpt-6\.3(?:-(?:astra|sol|codex|pro))?$", re.I),
        "exclude": None,
        "agentied_status": "gpt pro 0.10/0.15倍率在售最新型号（2026-12 新上，全网热扫 + 高稳大站实时探价）",
        "retail_note": "优先锁定 Relaycore / 高信誉大站 0.06x–0.12x 满血源，严禁降智伪冒",
        "live_probe": True,
    },
    {
        "slug": "deepseek-v3.2",
        "title": "DeepSeek V3.2（经典高性价比满血推理与工具版）",
        "category": "text",
        "official_in_cny": 2.0,
        "official_out_cny": 3.0,
        "monthly_input_m": 200.0,
        "monthly_output_m": 40.0,
        "max_input_cny": 0.4,
        "max_output_cny": 0.8,
        "pattern": re.compile(r"(?:^|/)deepseek-v3\.2(?:-exp|-thinking|-fast)?$", re.I),
        "exclude": None,
        "agentied_status": "国模 0.11x 组在售（DS 经典高稳主力，全网 587+ 站覆盖）",
        "retail_note": "对标 <= 0.10x 官方人民币基准，重点核查 Odys/直连工具调用成功率",
    },
    {
        "slug": "glm-5.4",
        "title": "智谱 GLM-5.4（Zhipu 最新旗舰编程与长程推理）",
        "category": "text",
        "official_in_cny": 2.5,
        "official_out_cny": 10.0,
        "monthly_input_m": 200.0,
        "monthly_output_m": 40.0,
        "max_input_cny": 1.2,
        "max_output_cny": 5.0,
        "pattern": re.compile(r"(?:^|/)glm-5\.4$", re.I),
        "exclude": None,
        "agentied_status": "国模 0.11x 组在售最新旗舰（全网 946+ 站）",
        "retail_note": "进货 <= 0.10x 官网人民币价",
    },
    {
        "slug": "kimi-k3.1-pro",
        "title": "月之暗面 Kimi K3.1 Pro（超长上下文旗舰思考版）",
        "category": "text",
        "official_in_cny": 5.0,
        "official_out_cny": 20.0,
        "monthly_input_m": 150.0,
        "monthly_output_m": 30.0,
        "max_input_cny": 2.5,
        "max_output_cny": 10.0,
        "pattern": re.compile(r"(?:^|/)kimi-k3\.1-pro(?:-highspeed)?$", re.I),
        "exclude": None,
        "agentied_status": "国模 0.11x 组在售高阶型号（全网 2,658+ 站）",
        "retail_note": "优先高并发 & 完整 tool_calls 通道",
    },
    {
        "slug": "qwen4-max",
        "title": "通义千问 Qwen 4 Max（阿里最新一代旗舰推理与编码）",
        "category": "text",
        "official_in_cny": 10.0,
        "official_out_cny": 30.0,
        "monthly_input_m": 200.0,
        "monthly_output_m": 40.0,
        "max_input_cny": 5.0,
        "max_output_cny": 15.0,
        "pattern": re.compile(r"(?:^|/)qwen[-_.]?4(?:\.0)?[-_.]max(?:-preview)?$", re.I),
        "exclude": re.compile(r"(?:uncensored|nsfw|abliterated|free|破)", re.I),
        "agentied_status": "阿里最新旗舰文本（全网 1,251+ 站已上线，国模旗舰采购重点）",
        "retail_note": "对标阿里云百炼官方 ¥10/¥30 每百万 token，优先锁定 <= 0.15x–0.30x 高稳满血通道",
    },
    {
        "slug": "qwen3.8-flash",
        "title": "通义千问 Qwen 3.8 Flash（阿里高并发低延迟主力）",
        "category": "text",
        "official_in_cny": 0.5,
        "official_out_cny": 2.0,
        "monthly_input_m": 400.0,
        "monthly_output_m": 80.0,
        "max_input_cny": 0.4,
        "max_output_cny": 1.6,
        "pattern": re.compile(r"(?:^|/)qwen3\.8-flash$", re.I),
        "exclude": None,
        "agentied_status": "国模 0.11x 组高流量核心（全网 1,567+ 站）",
        "retail_note": "进货严控 <= 0.10x 阿里云百炼基准",
    },
    {
        "slug": "minimax-m4",
        "title": "MiniMax M4（最新 Agent 高速编码专项）",
        "category": "text",
        "official_in_cny": 3.0,
        "official_out_cny": 12.0,
        "monthly_input_m": 150.0,
        "monthly_output_m": 30.0,
        "max_input_cny": 1.5,
        "max_output_cny": 6.0,
        "pattern": re.compile(r"(?:^|/)minimax-m4$", re.I),
        "exclude": None,
        "agentied_status": "国模组按 0.12x 单独定价（全网 538+ 站）",
        "retail_note": "必须严守 <= 0.10x 成本以保障国模组利润",
    },
    {
        "slug": "hy4",
        "title": "腾讯混元 HY4 / HY4 Preview（Tencent 旗舰国模）",
        "category": "text",
        "official_in_cny": 2.0,
        "official_out_cny": 8.0,
        "monthly_input_m": 150.0,
        "monthly_output_m": 30.0,
        "max_input_cny": 1.0,
        "max_output_cny": 4.0,
        "pattern": re.compile(r"(?:^|/)hy4(?:-preview|-flash|flash)?$", re.I),
        "exclude": None,
        "agentied_status": "国模 0.11x 组在售 hy3 / hy4 / hy4flash",
        "retail_note": "进货 <= 0.10x 腾讯云官方价",
    },
    {
        "slug": "mimo-v2.6-pro",
        "title": "小米 MiMo V2.6 Pro / Flash（高性价比国产编程）",
        "category": "text",
        "official_in_cny": 1.5,
        "official_out_cny": 6.0,
        "monthly_input_m": 200.0,
        "monthly_output_m": 40.0,
        "max_input_cny": 0.8,
        "max_output_cny": 3.2,
        "pattern": re.compile(r"(?:^|/)mimo-v2\.6-(?:pro|flash)$", re.I),
        "exclude": None,
        "agentied_status": "国模 0.11x 组在售（全网 1,104+ 站）",
        "retail_note": "优先 L-A 实核低价大站",
    },
    {
        "slug": "step-5",
        "title": "阶跃星辰 Step 5 / Preview（多模态理解与长程思考）",
        "category": "text",
        "official_in_cny": 3.0,
        "official_out_cny": 12.0,
        "monthly_input_m": 100.0,
        "monthly_output_m": 20.0,
        "max_input_cny": 1.5,
        "max_output_cny": 6.0,
        "pattern": re.compile(r"(?:^|/)step-5(?:-preview)?$", re.I),
        "exclude": None,
        "agentied_status": "国模 0.11x 组在售 step-5（全网 359+ 站）",
        "retail_note": "进货 <= 0.10x",
    },
    {
        "slug": "doubao-seed-2.0",
        "title": "豆包 Seed 2.0 / 2.1 Pro（字节跳动旗舰推理文本）",
        "category": "text",
        "official_in_cny": 1.5,
        "official_out_cny": 6.0,
        "monthly_input_m": 250.0,
        "monthly_output_m": 50.0,
        "max_input_cny": 0.8,
        "max_output_cny": 3.2,
        "pattern": re.compile(r"(?:^|/)doubao-seed-2[-.]?[01]-(?:pro|turbo)(?:-\d{6})?$", re.I),
        "exclude": None,
        "agentied_status": "字节全系文本储备（与 Seedream/Seedance 协同采购）",
        "retail_note": "优先火山方舟直连或 0.1x–0.3x 低折稳定通道",
    },
]

EXTRA_KWS = (
    "gpt-6.3",
    "gpt6.3",
    "deepseek-v3.2",
    "glm-5.4",
    "kimi-k3.1",
    "qwen4-max",
    "qwen-4-max",
    "qwen4_max",
    "qwen3.8-flash",
    "minimax-m4",
    "hy4",
    "mimo-v2.6",
    "step-5",
    "doubao-seed-2",
)


def _fetch_live_pricing(dom: str) -> tuple[str, dict[str, Any]] | None:
    try:
        req = urllib.request.Request(
            f"https://{dom}/api/pricing",
            headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            if resp.status != 200:
                return None
            txt = resp.read().decode("utf-8", errors="ignore")
            if "gpt-6.3" not in txt.lower():
                return None
            parsed = json.loads(txt)
            if isinstance(parsed, dict) and isinstance(parsed.get("data"), (list, dict)):
                return dom, {"pricing": parsed}
    except Exception:
        return None
    return None


def main() -> None:
    stations_doc = json.loads((SNAP_DIR / "stations.json").read_text(encoding="utf-8"))
    domain_to_idx: dict[str, int] = {}
    domain_to_topup: dict[str, float] = {}
    domain_active: set[str] = set()
    active_ranked: list[tuple[float, str]] = []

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
        score = float(row[3] or 0.0)
        if status == "active" and (flags & 1) == 0:
            domain_active.add(dom)
            active_ranked.append((score, dom))

    market_rows: dict[str, list[list[Any]]] = {sp["slug"]: [] for sp in EXTRA_SCAN_SPECS}
    evidence_map: dict[str, dict[str, list[Any]]] = {sp["slug"]: {} for sp in EXTRA_SCAN_SPECS}
    lane_id = {"standard": 0, "caveat": 1, "welfare": 2}
    kind_id = {"token": 0, "call": 1}

    def _process_pricing_doc(dom: str, doc: dict[str, Any], active_specs: list[dict[str, Any]] = EXTRA_SCAN_SPECS) -> tuple[str, dict[str, list[list[Any]]], dict[str, list[Any]]] | None:
        pricing = doc.get("pricing") if isinstance(doc.get("pricing"), dict) else {}
        items = pricing.get("data")
        gr_map = pricing.get("group_ratio") if isinstance(pricing.get("group_ratio"), dict) else {}
        ug_map = pricing.get("usable_group") if isinstance(pricing.get("usable_group"), dict) else {}
        if isinstance(items, dict):
            gr_map = items.get("group_ratio") or gr_map
            ug_map = items.get("usable_group") or ug_map
            items = items.get("data") or []
        if not isinstance(items, list) or not items:
            return None

        st_doc = doc.get("status") if isinstance(doc.get("status"), dict) else {}
        if isinstance(st_doc.get("data"), dict):
            st_doc = st_doc["data"]
        qpu = P._num(st_doc.get("quota_per_unit")) if isinstance(st_doc, dict) else None
        tp_can, _ = P.topup_price(st_doc if isinstance(st_doc, dict) else None)
        raw_topup = float(tp_can) if (tp_can is not None and tp_can > 0) else domain_to_topup.get(dom, 1.0)
        s_idx = domain_to_idx.get(dom)
        if s_idx is None:
            return None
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
            for sp in active_specs:
                if sp["pattern"].search(mn):
                    if sp["exclude"] is not None and sp["exclude"].search(mn):
                        continue
                    matched_sp = sp
                    break
            if matched_sp is None:
                continue

            slug = matched_sp["slug"]
            eff_kind, base_in_usd, base_out_usd, base_call_usd, _used_expr = P.resolve_item_base_usd(it, qpu=qpu)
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
                lane = "welfare" if (is_free or BTM.PAT_WELFARE.search(blob)) else ("caveat" if BTM.PAT_CAVEAT.search(blob) else "standard")
                if eff_kind == "token" and base_in_usd is not None and base_out_usd is not None:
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
                elif eff_kind == "call" and base_call_usd is not None:
                    call_cny = round(base_call_usd * g_ratio * raw_topup, 4)
                    if not is_free and call_cny < 0.001:
                        continue
                    mon_cny = round(call_cny * 1500.0, 2)
                    per_slug_offers.setdefault(slug, []).append(
                        (
                            call_cny if not is_free else 999999.0,
                            [s_idx, g, round(g_ratio, 4), lane_id[lane], kind_id["call"], None, None, None, call_cny, mon_cny, None, 1 if is_free else 0],
                        )
                    )
            if model_groups_ev and slug not in local_ev:
                local_ev[slug] = [mn, def_avail, protos, int(name_mask | groups_mask), model_groups_ev]

        if not per_slug_offers and not local_ev:
            return None
        compact: dict[str, list[list[Any]]] = {}
        for slug, offers in per_slug_offers.items():
            offers.sort(key=lambda pair: pair[0])
            seen_gk: set[tuple[str, int]] = set()
            kept: list[list[Any]] = []
            for _, rc in offers:
                gk = (str(rc[1]).lower(), int(rc[4]))
                if gk not in seen_gk:
                    seen_gk.add(gk)
                    kept.append(rc)
            compact[slug] = kept
        return dom, compact, local_ev

    def _scan_one(dom: str):
        gz = RAW_DIR / f"{dom}.json.gz"
        if not gz.is_file():
            return None
        try:
            txt = gzip.open(gz, "rt", encoding="utf-8").read()
            low = txt.lower()
            if not any(kw in low for kw in EXTRA_KWS):
                return None
            doc = json.loads(txt)
        except Exception:
            return None
        return _process_pricing_doc(dom, doc)

    all_new_specs = BFS.NEW_SCAN_SPECS + BFS.EXISTING_SNAP_SPECS + EXTRA_SCAN_SPECS
    missing_snaps = [sp for sp in EXTRA_SCAN_SPECS if not (SNAP_DIR / f"market-{sp['slug']}.json").is_file()]
    scan_specs = EXTRA_SCAN_SPECS if "--rescan" in sys.argv else missing_snaps
    if scan_specs:
        scan_slugs = {sp["slug"] for sp in scan_specs}
        kw_by_slug = {
            "gpt-6.3-astra": ("gpt-6.3", "gpt6.3"),
            "deepseek-v3.2": ("deepseek-v3.2",),
            "glm-5.4": ("glm-5.4",),
            "kimi-k3.1-pro": ("kimi-k3.1",),
            "qwen4-max": ("qwen4-max", "qwen-4-max", "qwen4_max", "qwen4.0-max"),
            "qwen3.8-flash": ("qwen3.8-flash",),
            "minimax-m4": ("minimax-m4",),
            "hy4": ("hy4",),
            "mimo-v2.6-pro": ("mimo-v2.6",),
            "step-5": ("step-5",),
            "doubao-seed-2.0": ("doubao-seed-2",),
        }
        active_kws = tuple(k for sl in scan_slugs for k in kw_by_slug.get(sl, (sl,)))

        def _scan_one_targeted(dom: str):
            gz = RAW_DIR / f"{dom}.json.gz"
            if not gz.is_file():
                return None
            try:
                txt = gzip.open(gz, "rt", encoding="utf-8").read()
                low = txt.lower()
                if not any(kw in low for kw in active_kws):
                    return None
                doc = json.loads(txt)
            except Exception:
                return None
            return _process_pricing_doc(dom, doc, scan_specs)

        print(f"[1/4] Scanning {len(domain_to_idx)} local snapshots for {sorted(scan_slugs)}...", flush=True)
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
            for res in ex.map(_scan_one_targeted, sorted(domain_to_idx.keys())):
                if res is None:
                    continue
                dom, comp, ev = res
                for sl, rows in comp.items():
                    if sl in scan_slugs:
                        market_rows[sl].extend(rows)
                for sl, val in ev.items():
                    if sl in scan_slugs:
                        evidence_map[sl][dom] = val

        # 2. Live HTTP /api/pricing sweep on top 80 active + vault stations for brand-new gpt-6.3-astra
        if "gpt-6.3-astra" in scan_slugs:
            print("[2/4] Live-sweeping top 80 active + vault stations for brand-new `gpt-6.3-astra`...", flush=True)
            vault_doms = list(((json.loads(VAULT_PATH.read_text(encoding="utf-8")) if VAULT_PATH.is_file() else {}).get("accounts") or {}).keys())
            active_ranked.sort(key=lambda x: -x[0])
            probe_doms = list(dict.fromkeys([d.lower() for d in vault_doms] + [d for _, d in active_ranked[:80]]))[:90]
            live_hits_63 = 0
            with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
                for res in ex.map(_fetch_live_pricing, probe_doms):
                    if res is None:
                        continue
                    dom, doc = res
                    parsed = _process_pricing_doc(dom, doc)
                    if parsed:
                        _, comp, ev = parsed
                        if comp.get("gpt-6.3-astra"):
                            market_rows["gpt-6.3-astra"].extend(comp["gpt-6.3-astra"])
                            live_hits_63 += 1
                        if ev.get("gpt-6.3-astra"):
                            evidence_map["gpt-6.3-astra"][dom] = ev["gpt-6.3-astra"]
            print(f"      Found {live_hits_63} live stations currently listing `gpt-6.3-astra`!", flush=True)
        else:
            print("[2/4] Skipping gpt-6.3-astra live sweep (not in target scan specs).", flush=True)

        for sp in scan_specs:
            slug = sp["slug"]
            (SNAP_DIR / f"market-{slug}.json").write_text(
                json.dumps({"schema": 1, "slug": slug, "rows": market_rows[slug]}, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )
            (SNAP_DIR / f"evidence-m-{slug}.json").write_text(
                json.dumps(evidence_map[slug], ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )
            st_cnt = len({r[0] for r in market_rows[slug]})
            print(f"  [SNAP] {slug:18s}: rows={len(market_rows[slug]):5d} stations={st_cnt:4d}", flush=True)
    else:
        print("[1-2/4] Extra snapshots already present on disk; skipping crawl.", flush=True)

    # 3. Combine previous completed runs + run SOP in-process with shared snapshot cache
    completed_by_slug: dict[str, dict[str, Any]] = {}
    ext_reg_path = RUNS_ROOT / "extended-suite-runs-20261214.json"
    if ext_reg_path.is_file():
        for it in json.loads(ext_reg_path.read_text(encoding="utf-8")):
            if (RUNS_ROOT / it["run_id"] / "manifest.json").is_file():
                completed_by_slug[it["slug"]] = it
    for rdir in list(RUNS_ROOT.glob("proc-20261213T17*")) + list(RUNS_ROOT.glob("proc-20261213T18*")):
        if (rdir / "manifest.json").is_file() and (rdir / "stage-0" / "rfq-spec.json").is_file():
            rfq_d = json.loads((rdir / "stage-0" / "rfq-spec.json").read_text(encoding="utf-8"))
            mslug = rfq_d["models"][0]["slug"]
            cand_cnt = len(json.loads((rdir / "stage-1" / "candidate-list.json").read_text(encoding="utf-8")).get("candidates") or [])
            completed_by_slug[mslug] = {"slug": mslug, "run_id": rdir.name, "shortlisted": cand_cnt}

    pending_slugs = [sp["slug"] for sp in all_new_specs if sp["slug"] not in completed_by_slug]
    if pending_slugs:
        print(f"[3/4] Preloading shared SnapshotBundle once for {len(pending_slugs)} tracks...", flush=True)
        master_bundle = _LDR.load_snapshot_bundle(ROOT, models=pending_slugs)
        _frozen_cache: dict[Path, _LDR.SnapshotBundle] = {}

        def _cached_load_snapshot(repo_root: Path, models: list[str] | None = None):
            wanted = models or []
            return _LDR.SnapshotBundle(
                data_version=master_bundle.data_version,
                updated_at=master_bundle.updated_at,
                stations=master_bundle.stations,
                market_quotes={m: master_bundle.market_quotes.get(m, []) for m in wanted},
                official_prices=master_bundle.official_prices,
                source_hashes=master_bundle.source_hashes,
            )

        def _cached_load_frozen(run_dir: Path):
            key = Path(run_dir).resolve()
            if key not in _frozen_cache:
                doc = json.loads((key / "inputs" / "frozen-bundle.json").read_text(encoding="utf-8"))
                _frozen_cache[key] = _LDR.SnapshotBundle(
                    data_version=str(doc.get("data_version") or ""),
                    updated_at=str(doc.get("updated_at") or ""),
                    stations=dict(doc.get("stations") or {}),
                    market_quotes=dict(doc.get("market_quotes") or {}),
                    official_prices=dict(doc.get("official_prices") or {}),
                    source_hashes=dict(doc.get("source_hashes") or {}),
                )
            return _frozen_cache[key]

        _S0_MOD.load_snapshot_bundle = _cached_load_snapshot
        _S1_MOD.load_frozen_bundle = _cached_load_frozen
        _S2_MOD.load_frozen_bundle = _cached_load_frozen
        _S4_MOD.load_frozen_bundle = _cached_load_frozen
    print(f"[3/4] Running fast in-process SOP v1.2 for {len(all_new_specs)} extended/new tracks...", flush=True)
    registry_out: list[dict[str, Any]] = []

    for sp in all_new_specs:
        slug = sp["slug"]
        mq_file = SNAP_DIR / f"market-{slug}.json"
        prev = completed_by_slug.get(slug)
        if mq_file.is_file():
            mq_data = json.loads(mq_file.read_text(encoding="utf-8"))
            dom_cnt = len({r[0] for r in mq_data.get("rows") or []})
        else:
            dom_cnt = int((prev or {}).get("active_stations") or 0)

        if prev and (RUNS_ROOT / prev["run_id"] / "manifest.json").is_file():
            run_id = prev["run_id"]
            shortlist_cnt = prev["shortlisted"]
            rfq_name = prev.get("rfq_file") or f"rfq-ext-{slug}-20261214.json"
            print(f"  [SKIP] {slug:22s} already completed -> {run_id} (shortlisted={shortlist_cnt})", flush=True)
        else:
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
                cap_cny = round(sp["monthly_input_m"] * sp["max_input_cny"] + sp["monthly_output_m"] * sp["max_output_cny"], 2)
            else:
                model_spec["monthly_calls"] = sp["monthly_calls"]
                model_spec["max_call_cny"] = sp["max_call_cny"]
                cap_cny = round(float(sp["monthly_calls"]) * float(sp["max_call_cny"]), 2)

            rfq_obj = {
                "title": f"{sp['title']} 企业进货采购（全系扩展 SOP）",
                "requester": "full-catalog-procurement-lead",
                "environment": "production",
                "models": [model_spec],
                "budget": {"monthly_cap_cny": max(500.0, cap_cny), "pilot_per_station_cny": 20.0},
                "sla": {"min_uptime30d": 95.0, "max_median_ms": 4500.0},
                "compliance": {
                    "allowed_rate_grades": ["L-A", "L-B", "L-C"] if is_text or slug in ("z-image", "midjourney", "viduq3", "suno-music") else ["L-A", "L-B"],
                    "banned_channel_tags": ["kiro", "official_reverse", "welfare_free", "promo_mix"] if slug.startswith(("claude-", "gpt-")) else ["welfare_free"],
                    "channel_tag_scope": "quote",
                    "require_open_registration": slug not in ("claude-fable-5-2", "viduq3", "suno-music", "gpt-6.3-astra"),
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
            rfq_name = rfq_path.name

            s0 = run_stage0(rfq_path, RUNS_ROOT, ROOT)
            run_id = str(s0["run_id"])
            run_dir = Path(str(s0.get("run_dir") or (RUNS_ROOT / run_id)))
            s1 = run_stage1(run_dir, replay=False)
            run_stage2(run_dir, top_k=35)
            init_stage25_onboarding(run_dir, top_k=5)
            run_stage4_portfolio(run_dir, require_gate3=False)
            exit_c, _ = _finalize_manifest_action(run_dir, ROOT, s0)
            _frozen_cache.clear()
            if exit_c != 0:
                raise RuntimeError(f"Secret leak or manifest fail in {run_id} ({slug})")
            shortlist_cnt = int(s1.get("shortlist_count") or 0)
            print(f"  [DONE] {slug:22s} | stns={dom_cnt:4d} | shortlisted={shortlist_cnt:4d} | run={run_id}", flush=True)

        registry_out.append(
            {
                "slug": slug,
                "title": sp["title"],
                "category": sp["category"],
                "run_id": run_id,
                "rfq_file": rfq_name,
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
            }
        )

    ext_reg_path.write_text(json.dumps(registry_out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[4/4] Saved ALL {len(registry_out)} tracks to {ext_reg_path}", flush=True)


if __name__ == "__main__":
    main()
