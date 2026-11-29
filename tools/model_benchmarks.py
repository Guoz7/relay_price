"""Sync verifiable AI model leaderboards & developer market-share data from public registries:
- OpenRouter Rankings (https://openrouter.ai/rankings):
  * Weekly model token volume & request count (top 20)
  * 30-day task-level spend share & token share across 40 tasks (provable top-10 floor + top scenarios)
  * Live P50 throughput (tok/s), P50 latency (ms), & request count (170+ models)
  * Vals Index scores & OpenRouter-curated Artificial Analysis slug mapping
- Artificial Analysis Models Leaderboard (https://artificialanalysis.ai/leaderboards/models):
  * Intelligence Index, Omniscience, FrontierCode 2.0, GPQA Diamond, HLE, output speed & TTFT
- LiveBench (https://github.com/LiveBench/livebench.github.io):
  * Contamination-free benchmark global & category averages (CSV + categories JSON)

Stores a compact normalized JSON in `data/model-benchmarks.json` so static builds never block on network
and never invent or extrapolate undisclosed rankings.

Usage:
  python tools/model_benchmarks.py       # fetch & update data/model-benchmarks.json
"""

from __future__ import annotations

import csv
import io
import json
import re
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"
OUT = DATA / "model-benchmarks.json"

OPENROUTER_RANKINGS_URL = "https://openrouter.ai/rankings"
AA_LEADERBOARD_URL = "https://artificialanalysis.ai/leaderboards/models"
LIVEBENCH_CONTENTS_URL = "https://api.github.com/repos/LiveBench/livebench.github.io/contents/public"
LIVEBENCH_RAW_BASE = "https://raw.githubusercontent.com/LiveBench/livebench.github.io/main/public"

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

TASK_LABELS_ZH: dict[str, str] = {
    "software.implementation": "代码实现",
    "software.debugging": "代码调试",
    "software.code_review": "代码审查",
    "software.testing_verification": "测试验证",
    "software.security_assessment": "安全审计",
    "software.infrastructure_devops": "运维/基建",
    "software.architecture_requirements_planning": "架构规划",
    "software.code_explanation_documentation": "代码讲解",
    "software.refactoring_optimization": "重构优化",
    "software.database_sql": "数据库 SQL",
    "data.classification_tagging": "分类标注",
    "data.evaluation": "数据评估",
    "data.extraction": "信息抽取",
    "data.analysis": "数据分析",
    "data.transformation": "格式转换",
    "information.context_grounded_qa": "长文/知识库问答",
    "information.research_synthesis": "资料调研综合",
    "information.factual_qa": "事实问答",
    "information.planning_decision_support": "决策规划",
    "information.math_logic": "数学逻辑推理",
    "information.explanation_tutoring": "教学答疑",
    "writing.drafting": "文案/长文起草",
    "writing.rewriting_editing": "润色改写",
    "writing.summarization": "摘要总结",
    "writing.translation_localization": "翻译本地化",
    "creative.interactive_roleplay": "角色扮演/对话",
    "creative.creative_writing": "创意写作",
    "assistance.service_issue_resolution": "客服排障",
    "assistance.transactional_assistance": "事务辅助",
    "assistance.workflow_control": "流程自动化",
    "assistance.casual_conversation": "日常闲聊",
    "assistance.advice_coaching": "建议辅导",
    "media.image_generation_editing": "图片生成/编辑",
    "media.video_generation": "视频生成",
    "media.speech_transcription": "语音转写",
    "media.speech_synthesis": "语音合成",
}

_DATE_TAIL_RE = re.compile(r"-(?:20\d{2}-?\d{2}-?\d{2}|20\d{6}|\d{4})$")
_AA_PARENS_RE = re.compile(r"\s*\([^)]*\)\s*$")
_DOT_VER_RE = re.compile(r"(\d+)\.(\d+)")
_DASH_VER_RE = re.compile(r"(claude-[a-z]+-)(\d+)-(\d+)")
_VARIANT_SUFFIX_RE = re.compile(
    r"-(?:max|xhigh|high|medium|low|minimal|thinking|non-reasoning|reasoning|adaptive|fast|free|exacto|nitro|extended)$"
)


def _fetch_text(url: str, timeout: float = 30.0, max_bytes: int = 12_000_000) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept": "text/html,application/json,text/csv,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read(max_bytes).decode("utf-8", errors="replace")


def decode_next_f_chunks(html_text: str) -> str:
    """Decode Next.js RSC `self.__next_f.push([1,"..."])` chunks into plain text."""
    chunks = re.findall(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)', html_text, re.S)
    parts: list[str] = []
    for c in chunks:
        try:
            parts.append(json.loads(f'"{c}"'))
        except Exception:  # noqa: BLE001
            continue
    return "\n".join(parts)


def strip_aa_variant(name: str) -> tuple[str, str]:
    """Return `(base_display_name, variant_tag)` from Artificial Analysis display names."""
    s = (name or "").strip()
    variants: list[str] = []
    while True:
        m = _AA_PARENS_RE.search(s)
        if not m:
            break
        inner = m.group(0).strip().strip("()").strip()
        # Simplify "(Max, Default Fallback)" -> "Max"
        head = inner.split(",")[0].strip()
        if head:
            variants.append(head)
        s = s[: m.start()].strip()
    return s, ", ".join(reversed(variants))


def slugify_model_name(name: str) -> str:
    """Convert display name or provider/slug into lowercase hyphenated key."""
    s = (name or "").strip().lower()
    if "/" in s:
        s = s.rsplit("/", 1)[-1]
    s = s.split(":", 1)[0]
    s = re.sub(r"\s+", "-", s)
    s = re.sub(r"[^a-z0-9._-]+", "-", s)
    return re.sub(r"-{2,}", "-", s).strip("-.")


def normalize_base_key(raw: str) -> str:
    """Normalize a provider/model string to undated base key (preserving version dots where used)."""
    s = slugify_model_name(raw)
    # Strip trailing date tag (-20260921, -2026-09-21, -0921, etc.)
    for _ in range(2):
        s2 = _DATE_TAIL_RE.sub("", s)
        if s2 == s:
            break
        s = s2
    # LiveBench style `-thinking-64k-high-effort` / `-xhigh-effort`
    s = re.sub(r"-(?:thinking(?:-\d+k|-auto)?-)?(?:xhigh|high|medium|low)-effort$", "", s)
    s = re.sub(r"-(?:thinking|non-reasoning)$", "", s)
    # Anthropic Claude family consistently uses hyphenated versions (claude-opus-5-5, claude-fable-5-2)
    # across Relay Compare's catalog; normalize dot versions for claude-* to match site canonical slugs.
    s = _DASH_VER_RE.sub(r"\1\2-\3", s)
    if s.startswith("claude-"):
        s = _DOT_VER_RE.sub(r"\1-\2", s)
    # GPT/DeepSeek/Qwen/GLM/Gemini dot versions kept intact; normalize kimi k3-1 -> k3.1 if needed
    return s.strip("-.")


def lookup_candidates(canon: str) -> list[str]:
    """Generate ordered lookup keys for matching site canonical slugs to `data/model-benchmarks.json`."""
    c = (canon or "").strip().lower().rsplit("/", 1)[-1]
    if not c:
        return []
    out: list[str] = []

    def add(k: str) -> None:
        k = k.strip("-.")
        if k and k not in out:
            out.append(k)

    add(c)
    b = normalize_base_key(c)
    add(b)
    # Dot <-> dash conversion for x.y version tokens
    add(_DOT_VER_RE.sub(r"\1-\2", b))
    if b.startswith("claude-"):
        add(re.sub(r"(claude-[a-z]+-)(\d+)-(\d+)", r"\1\2.\3", b))
    # Strip thinking/effort suffixes on site variants (e.g. gpt-6.2-astra-high -> gpt-6.2-astra)
    trimmed = b
    for _ in range(3):
        nxt = _VARIANT_SUFFIX_RE.sub("", trimmed)
        nxt = _DATE_TAIL_RE.sub("", nxt)
        if nxt == trimmed:
            break
        trimmed = nxt
        add(trimmed)
        add(_DOT_VER_RE.sub(r"\1-\2", trimmed))
    return out


def lookup_benchmark(canon: str, doc: dict[str, Any] | None) -> dict[str, Any] | None:
    """Resolve canonical model name against loaded `model-benchmarks.json` doc."""
    if not isinstance(doc, dict):
        return None
    models = doc.get("models")
    if not isinstance(models, dict):
        return None
    aliases = doc.get("aliases") if isinstance(doc.get("aliases"), dict) else {}
    for cand in lookup_candidates(canon):
        if cand in models and isinstance(models[cand], dict):
            return models[cand]
        ali = aliases.get(cand)
        if isinstance(ali, str) and ali in models and isinstance(models[ali], dict):
            return models[ali]
    return None


def load_model_benchmarks(data_dir: Path | None = None) -> dict[str, Any]:
    p = (data_dir or DATA) / "model-benchmarks.json"
    if not p.exists():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
        return doc if isinstance(doc, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def parse_openrouter_rankings(html_text: str) -> dict[str, Any]:
    """Parse React Query dehydrated leaderboard/market-share caches from openrouter.ai/rankings."""
    decoded = decode_next_f_chunks(html_text)
    dec = json.JSONDecoder()
    queries: dict[str, Any] = {}
    model_links: dict[str, Any] = {}

    for m in re.finditer(r'\{"dehydratedAt":', decoded):
        try:
            obj, _ = dec.raw_decode(decoded, m.start())
        except Exception:  # noqa: BLE001
            continue
        qk = obj.get("queryKey")
        st = (obj.get("state") or {}).get("data")
        if qk is not None:
            queries[json.dumps(qk, sort_keys=True)] = st

    ml_idx = decoded.find('"modelLinks":')
    if ml_idx != -1:
        brace = decoded.find("{", ml_idx)
        if brace != -1:
            try:
                ml_obj, _ = dec.raw_decode(decoded, brace)
                if isinstance(ml_obj, dict):
                    model_links = ml_obj
            except Exception:  # noqa: BLE001
                pass

    perf = queries.get(json.dumps(["rankings", "performance"], sort_keys=True)) or []
    task_spend = queries.get(json.dumps(["rankings", "taskSpend"], sort_keys=True)) or {}
    models_week = queries.get(json.dumps(["rankings", "models", {"view": "week"}], sort_keys=True)) or []
    benchmarks = queries.get(json.dumps(["rankings", "benchmarks"], sort_keys=True)) or {}

    return {
        "performance": perf if isinstance(perf, list) else [],
        "task_spend": task_spend if isinstance(task_spend, dict) else {},
        "models_week": models_week if isinstance(models_week, list) else [],
        "aa_data": (benchmarks.get("aaData") or {}) if isinstance(benchmarks, dict) else {},
        "vals_index": ((benchmarks.get("valsIndex") or {}).get("models") or []) if isinstance(benchmarks, dict) else [],
        "model_links": model_links,
    }


def parse_artificial_analysis(html_text: str) -> list[dict[str, Any]]:
    """Extract full model array from artificialanalysis.ai/leaderboards/models RSC payload."""
    decoded = decode_next_f_chunks(html_text)
    idx = decoded.find('"intelligenceIndex":')
    if idx == -1:
        return []
    start = decoded.rfind("[{", 0, idx)
    if start == -1:
        return []
    try:
        arr, _ = json.JSONDecoder().raw_decode(decoded, start)
        return arr if isinstance(arr, list) else []
    except Exception:  # noqa: BLE001
        return []


def parse_livebench_csv(csv_text: str, categories_json: dict[str, Any] | None = None, version: str = "") -> list[dict[str, Any]]:
    """Parse LiveBench table CSV into normalized per-model rows with mean & category averages."""
    reader = csv.DictReader(io.StringIO(csv_text))
    cat_map: dict[str, list[str]] = {}
    if isinstance(categories_json, dict):
        for cname, tasks in categories_json.items():
            if isinstance(tasks, list):
                cat_map[cname] = [str(t) for t in tasks]

    rows: list[dict[str, Any]] = []
    for r in reader:
        model_raw = (r.get("model") or "").strip()
        if not model_raw:
            continue
        numeric: dict[str, float] = {}
        for k, v in r.items():
            if k == "model" or v in (None, ""):
                continue
            try:
                numeric[k] = float(v)
            except ValueError:
                continue
        if not numeric:
            continue
        # Match LiveBench's equal-category global average if category map is present, else mean of columns
        cat_avgs: dict[str, float] = {}
        for cname, tasks in cat_map.items():
            vals = [numeric[t] for t in tasks if t in numeric]
            if vals:
                cat_avgs[cname] = round(sum(vals) / len(vals), 2)
        if cat_avgs:
            global_avg = round(sum(cat_avgs.values()) / len(cat_avgs), 2)
        else:
            global_avg = round(sum(numeric.values()) / len(numeric), 2)
        rows.append(
            {
                "raw_name": model_raw,
                "key": normalize_base_key(model_raw),
                "avg": global_avg,
                "coding": cat_avgs.get("Coding"),
                "agentic_coding": cat_avgs.get("Agentic Coding"),
                "math": cat_avgs.get("Mathematics"),
                "reasoning": cat_avgs.get("Reasoning"),
                "version": version,
            }
        )
    rows.sort(key=lambda x: x["avg"], reverse=True)
    for i, item in enumerate(rows, 1):
        item["rank"] = i
    return rows


def _round(v: Any, nd: int = 2) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return round(float(v), nd)


def build_benchmark_doc(
    or_data: dict[str, Any] | None,
    aa_rows: list[dict[str, Any]] | None,
    lb_rows: list[dict[str, Any]] | None,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Assemble compact normalized `model-benchmarks.json` from all fetched sources."""
    now = now or datetime.now(timezone.utc)
    models: dict[str, dict[str, Any]] = {}
    aliases: dict[str, str] = {}

    def ensure_entry(key: str) -> dict[str, Any]:
        if key not in models:
            models[key] = {}
        return models[key]

    def register_alias(alias_raw: str, canonical_key: str) -> None:
        a = slugify_model_name(alias_raw)
        b = normalize_base_key(alias_raw)
        for cand in (a, b, _DOT_VER_RE.sub(r"\1-\2", b)):
            if cand and cand != canonical_key and cand not in models:
                aliases.setdefault(cand, canonical_key)

    or_data = or_data or {}
    aa_rows = aa_rows or []
    lb_rows = lb_rows or []

    # 1. Artificial Analysis (map AA display names using OpenRouter aaData slug table first)
    aa_name_to_slug: dict[str, str] = {}
    aa_list_from_or = (or_data.get("aa_data") or {}).get("intelligenceIndex") or []
    if isinstance(aa_list_from_or, list):
        for row in aa_list_from_or:
            if not isinstance(row, dict):
                continue
            aa_name = str(row.get("aa_name") or "").strip()
            or_slug = str(row.get("openrouter_slug") or row.get("permaslug") or "").strip()
            if aa_name and or_slug:
                aa_name_to_slug[aa_name] = or_slug
                base_aa, _ = strip_aa_variant(aa_name)
                if base_aa:
                    aa_name_to_slug.setdefault(base_aa, or_slug)

    # Collapse AA rows by normalized base model key, choosing highest Intelligence Index variant
    aa_best: dict[str, dict[str, Any]] = {}
    for item in aa_rows:
        if not isinstance(item, dict):
            continue
        raw_name = str(item.get("name") or "").strip()
        if not raw_name:
            continue
        base_disp, variant = strip_aa_variant(raw_name)
        mapped_slug = aa_name_to_slug.get(raw_name) or aa_name_to_slug.get(base_disp)
        base_key = normalize_base_key(mapped_slug or base_disp)
        if not base_key:
            continue
        ii = _round(item.get("intelligenceIndex"), 1)
        scores = item.get("scores") if isinstance(item.get("scores"), dict) else {}
        omniscience = _round(item.get("omniscience"), 1)
        speed = _round(item.get("outputSpeed"), 1)
        ttft = _round(item.get("timeToFirstToken"), 2)
        fc2 = _round((scores.get("frontiercode-2-0") or scores.get("frontiercode") or 0) * 100, 1) if (scores.get("frontiercode-2-0") or scores.get("frontiercode")) else None
        hle = _round((scores.get("hle-diamond") or scores.get("humanitys-last-exam") or 0) * 100, 1) if (scores.get("hle-diamond") or scores.get("humanitys-last-exam")) else None
        gpqa = _round((scores.get("gpqa-diamond") or 0) * 100, 1) if scores.get("gpqa-diamond") else None
        cand_rec = {
            "key": base_key,
            "display": base_disp,
            "creator": str(item.get("modelCreatorName") or "").strip(),
            "ii": ii,
            "variant": variant,
            "omniscience": omniscience,
            "speed_tps": speed,
            "ttft_s": ttft,
            "coding": fc2,
            "hle": hle,
            "gpqa": gpqa,
            "open_weights": bool(item.get("isOpenWeights")),
            "reasoning": bool(item.get("isReasoning")),
            "mapped_slug": mapped_slug or "",
        }
        prev = aa_best.get(base_key)
        # Prefer entries with actual intelligenceIndex, highest II, then speed
        if prev is None or (ii or -1) > (prev.get("ii") or -1):
            aa_best[base_key] = cand_rec
        # Prefer speed from non-Max / moderate latency variant when available on same base
        elif prev and speed and (not prev.get("speed_tps") or ("Max" in (prev.get("variant") or "") and "Max" not in variant)):
            prev["speed_tps"] = speed
            prev["ttft_s"] = ttft

    for k, rec in aa_best.items():
        if rec["ii"] is None and rec["omniscience"] is None and rec["speed_tps"] is None:
            continue
        ent = ensure_entry(k)
        ent["display"] = rec["display"]
        if rec["creator"]:
            ent["creator"] = rec["creator"]
        aa_obj: dict[str, Any] = {}
        if rec["ii"] is not None:
            aa_obj["intelligence_index"] = rec["ii"]
            if rec["variant"]:
                aa_obj["variant"] = rec["variant"]
        if rec["omniscience"] is not None:
            aa_obj["omniscience"] = rec["omniscience"]
        if rec["coding"] is not None:
            aa_obj["coding"] = rec["coding"]
        if rec["hle"] is not None:
            aa_obj["hle"] = rec["hle"]
        if rec["gpqa"] is not None:
            aa_obj["gpqa"] = rec["gpqa"]
        if rec["speed_tps"] is not None:
            aa_obj["speed_tps"] = rec["speed_tps"]
        if rec["ttft_s"] is not None and rec["ttft_s"] < 600:
            aa_obj["ttft_s"] = rec["ttft_s"]
        if aa_obj:
            ent["aa"] = aa_obj
        if rec["mapped_slug"]:
            register_alias(rec["mapped_slug"], k)
        register_alias(rec["display"], k)

    # Also backfill from OpenRouter's aaData list if any OpenRouter-mapped model missed AA HTML match
    if isinstance(aa_list_from_or, list):
        for row in aa_list_from_or:
            if not isinstance(row, dict):
                continue
            slug = str(row.get("openrouter_slug") or row.get("permaslug") or "").strip()
            sc = _round(row.get("score"), 1)
            if not slug or sc is None:
                continue
            k = normalize_base_key(slug)
            ent = ensure_entry(k)
            base_aa, variant = strip_aa_variant(str(row.get("aa_name") or ""))
            if base_aa and "display" not in ent:
                ent["display"] = base_aa
            if "aa" not in ent or ent["aa"].get("intelligence_index") is None:
                aa_obj = ent.setdefault("aa", {})
                aa_obj["intelligence_index"] = sc
                if variant and "variant" not in aa_obj:
                    aa_obj["variant"] = variant
            register_alias(slug, k)

    # Single-pass ranking across all models with verified Artificial Analysis Intelligence Index
    aa_ranked_keys = sorted(
        [k for k, ent in models.items() if (ent.get("aa") or {}).get("intelligence_index") is not None],
        key=lambda k: (-float(models[k]["aa"]["intelligence_index"]), k),
    )
    for rank_i, k in enumerate(aa_ranked_keys, 1):
        models[k]["aa"]["rank"] = rank_i
        models[k]["aa"]["total_ranked"] = len(aa_ranked_keys)

    # 2. Vals Index (OpenRouter benchmarks.valsIndex)
    vals_list = or_data.get("vals_index") or []
    if isinstance(vals_list, list) and vals_list:
        sorted_vals = sorted(
            [v for v in vals_list if isinstance(v, dict) and v.get("permaslug") and isinstance(v.get("score"), (int, float))],
            key=lambda x: -float(x["score"]),
        )
        for idx_v, v in enumerate(sorted_vals, 1):
            k = normalize_base_key(str(v["permaslug"]))
            ent = ensure_entry(k)
            lbl = re.sub(r"\s+\d{4}$", "", str(v.get("vals_model_label") or k)).strip()
            ent.setdefault("display", lbl or k)
            ent["vals"] = {
                "score": _round(v["score"], 1),
                "rank": idx_v,
                "total_ranked": len(sorted_vals),
            }
            register_alias(str(v["permaslug"]), k)

    # 3. OpenRouter Rankings: Weekly Tokens, Performance P50, and 30-day Task Market Share
    # 3a) Weekly tokens (top 20 list on openrouter.ai/rankings)
    models_week = or_data.get("models_week") or []
    week_rows: list[tuple[str, float, int, float | None, str]] = []
    week_date = ""
    for row in models_week:
        if not isinstance(row, dict):
            continue
        ps = str(row.get("model_permaslug") or "").strip()
        if not ps:
            continue
        tot = float(row.get("total_prompt_tokens") or 0) + float(row.get("total_completion_tokens") or 0)
        reqs = int(row.get("count") or 0)
        chg = _round(float(row["change"]) * 100, 1) if isinstance(row.get("change"), (int, float)) else None
        if not week_date and row.get("date"):
            week_date = str(row["date"])[:10]
        if tot > 0:
            week_rows.append((ps, tot, reqs, chg, normalize_base_key(ps)))
    week_rows.sort(key=lambda x: -x[1])
    # Multiple dated snapshots (e.g. deepseek-v4.1-flash-20261017 & -20260910) share a base key;
    # keep top ranked release for the base key and register exact permaslug alias too.
    for w_rank, (ps, tot, reqs, chg, k) in enumerate(week_rows, 1):
        ent = ensure_entry(k)
        or_obj = ent.setdefault("openrouter", {})
        if "weekly_rank" not in or_obj:
            or_obj["weekly_rank"] = w_rank
            or_obj["weekly_tokens_b"] = round(tot / 1e9, 1)
            or_obj["weekly_requests"] = reqs
            if chg is not None:
                or_obj["weekly_change_pct"] = chg
            if week_date:
                or_obj["weekly_date"] = week_date
        register_alias(ps, k)

    # 3b) 30-day Task Market Share (spend & tokens across 40 tasks)
    task_spend = or_data.get("task_spend") or {}
    spend_totals: dict[str, float] = {}
    token_totals: dict[str, float] = {}
    top_tasks_by_key: dict[str, list[dict[str, Any]]] = {}

    for mode_key, target_map in (("spend", spend_totals), ("tokens", token_totals)):
        block = task_spend.get(mode_key) or {}
        for task in block.get("tasks") or []:
            if not isinstance(task, dict):
                continue
            tag = str(task.get("tag") or "")
            w = float(task.get("spendShareOfTotal") or 0)
            for pos, mr in enumerate(task.get("models") or [], 1):
                if not isinstance(mr, dict):
                    continue
                mslug = str(mr.get("model") or "").strip()
                sh = float(mr.get("share") or 0)
                if not mslug or sh <= 0:
                    continue
                k = normalize_base_key(mslug)
                target_map[k] = target_map.get(k, 0.0) + w * sh
                register_alias(mslug, k)
                if mode_key == "spend":
                    top_tasks_by_key.setdefault(k, []).append(
                        {
                            "tag": tag,
                            "label": TASK_LABELS_ZH.get(tag, tag.split(".")[-1].replace("_", " ")),
                            "rank": pos,
                            "share_pct": round(sh * 100, 1),
                            "task_weight_pct": round(w * 100, 1),
                        }
                    )

    spend_ranked = sorted(spend_totals.items(), key=lambda kv: -kv[1])
    token_ranked = sorted(token_totals.items(), key=lambda kv: -kv[1])
    spend_rank_map = {k: i for i, (k, _) in enumerate(spend_ranked, 1)}
    token_rank_map = {k: i for i, (k, _) in enumerate(token_ranked, 1)}

    for k in set(spend_totals.keys()) | set(token_totals.keys()):
        ent = ensure_entry(k)
        or_obj = ent.setdefault("openrouter", {})
        if k in spend_totals and spend_totals[k] >= 0.001:
            or_obj["spend_share_min_pct"] = round(spend_totals[k] * 100, 2)
            or_obj["spend_rank"] = spend_rank_map[k]
        if k in token_totals and token_totals[k] >= 0.001:
            or_obj["token_share_min_pct"] = round(token_totals[k] * 100, 2)
            or_obj["token_rank"] = token_rank_map[k]
        if k in top_tasks_by_key:
            # Sort strongest scene rank first, then largest task weight
            scenes = sorted(
                top_tasks_by_key[k],
                key=lambda x: (x["rank"], -x["share_pct"], -x["task_weight_pct"]),
            )[:3]
            or_obj["top_scenes"] = scenes

    # 3c) Live P50 Latency & Throughput (170+ models)
    for row in or_data.get("performance") or []:
        if not isinstance(row, dict):
            continue
        rid = str(row.get("id") or row.get("slug") or "").strip()
        if not rid:
            continue
        k = normalize_base_key(rid)
        req_cnt = int(row.get("request_count") or 0)
        lat = _round(row.get("p50_latency"), 0)
        tps = _round(row.get("p50_throughput"), 1)
        if req_cnt <= 0 and lat is None and tps is None:
            continue
        ent = ensure_entry(k)
        or_obj = ent.setdefault("openrouter", {})
        # If multiple snapshots map to same base, prefer the one with higher request_count
        if req_cnt >= int(or_obj.get("p50_requests") or 0):
            if lat is not None:
                or_obj["p50_latency_ms"] = int(lat)
            if tps is not None:
                or_obj["p50_throughput_tps"] = tps
            if req_cnt > 0:
                or_obj["p50_requests"] = req_cnt
        register_alias(rid, k)

    # 4. LiveBench CSV
    lb_ver = ""
    for row in lb_rows:
        k = row["key"]
        if not k:
            continue
        lb_ver = row.get("version") or lb_ver
        ent = ensure_entry(k)
        if "livebench" not in ent:
            ent["livebench"] = {
                "avg": row["avg"],
                "rank": row["rank"],
                "total_ranked": len(lb_rows),
                **({"coding": row["coding"]} if row.get("coding") is not None else {}),
                **({"math": row["math"]} if row.get("math") is not None else {}),
                **({"version": row["version"]} if row.get("version") else {}),
            }
        register_alias(row["raw_name"], k)

    # Prune empty shells and populate compact global leaderboards
    models = {k: v for k, v in sorted(models.items()) if v}
    aa_top = [
        {
            "key": k,
            "display": models[k].get("display") or k,
            "score": models[k]["aa"]["intelligence_index"],
            "rank": models[k]["aa"]["rank"],
            "variant": models[k]["aa"].get("variant") or "",
        }
        for k in aa_ranked_keys[:10]
        if k in models and "aa" in models[k]
    ]
    or_spend_top = [
        {
            "key": k,
            "display": models[k].get("display") or k,
            "share_pct": models[k]["openrouter"]["spend_share_min_pct"],
            "rank": models[k]["openrouter"]["spend_rank"],
        }
        for k, _ in spend_ranked[:10]
        if k in models and "openrouter" in models[k] and "spend_share_min_pct" in models[k]["openrouter"]
    ]
    or_token_top = [
        {
            "key": k,
            "display": models[k].get("display") or k,
            "share_pct": models[k]["openrouter"]["token_share_min_pct"],
            "rank": models[k]["openrouter"]["token_rank"],
        }
        for k, _ in token_ranked[:10]
        if k in models and "openrouter" in models[k] and "token_share_min_pct" in models[k]["openrouter"]
    ]
    or_weekly_top = [
        {
            "key": k,
            "display": (models.get(k) or {}).get("display") or k,
            "tokens_b": round(tot / 1e9, 1),
            "permaslug": ps,
            "rank": i,
        }
        for i, (ps, tot, _, _, k) in enumerate(week_rows[:10], 1)
    ]

    return {
        "updated_at": now.isoformat(),
        "sources": {
            "openrouter_rankings": OPENROUTER_RANKINGS_URL,
            "artificial_analysis": AA_LEADERBOARD_URL,
            "livebench": f"https://livebench.ai/ ({lb_ver or 'latest'})",
        },
        "counts": {
            "total_models": len(models),
            "aa_scored": len(aa_ranked_keys),
            "vals_scored": len(vals_list) if isinstance(vals_list, list) else 0,
            "or_perf": len(or_data.get("performance") or []),
            "or_spend_ranked": len(spend_ranked),
            "livebench": len(lb_rows),
        },
        "leaderboards": {
            "aa_top": aa_top,
            "or_spend_top": or_spend_top,
            "or_token_top": or_token_top,
            "or_weekly_top": or_weekly_top,
        },
        "aliases": dict(sorted(aliases.items())),
        "models": models,
    }


def _fetch_latest_livebench() -> tuple[str | None, dict[str, Any] | None, str]:
    files = json.loads(_fetch_text(LIVEBENCH_CONTENTS_URL))
    names = sorted(x["name"] for x in files if isinstance(x, dict) and isinstance(x.get("name"), str))
    csvs = [n for n in names if n.startswith("table_") and n.endswith(".csv")]
    if not csvs:
        return None, None, ""
    latest_csv = csvs[-1]
    ver = latest_csv.removeprefix("table_").removesuffix(".csv").replace("_", "-")
    csv_txt = _fetch_text(f"{LIVEBENCH_RAW_BASE}/{latest_csv}")
    cat_name = latest_csv.replace("table_", "categories_").replace(".csv", ".json")
    cats = None
    if cat_name in names:
        try:
            cats = json.loads(_fetch_text(f"{LIVEBENCH_RAW_BASE}/{cat_name}"))
        except Exception:  # noqa: BLE001
            cats = None
    return csv_txt, cats, ver


def main() -> None:
    or_data = None
    aa_rows: list[dict[str, Any]] = []
    lb_rows: list[dict[str, Any]] = []

    try:
        or_html = _fetch_text(OPENROUTER_RANKINGS_URL)
        or_data = parse_openrouter_rankings(or_html)
    except Exception as e:  # noqa: BLE001
        print(f"warn: openrouter rankings fetch failed: {e}", file=sys.stderr)

    try:
        aa_html = _fetch_text(AA_LEADERBOARD_URL)
        aa_rows = parse_artificial_analysis(aa_html)
    except Exception as e:  # noqa: BLE001
        print(f"warn: artificial analysis fetch failed: {e}", file=sys.stderr)

    try:
        csv_txt, cats, ver = _fetch_latest_livebench()
        if csv_txt:
            lb_rows = parse_livebench_csv(csv_txt, cats, version=ver)
    except Exception as e:  # noqa: BLE001
        print(f"warn: livebench fetch failed: {e}", file=sys.stderr)

    if not or_data and not aa_rows and not lb_rows:
        sys.exit("error: all benchmark sources failed; keeping previous data/model-benchmarks.json")

    doc = build_benchmark_doc(or_data, aa_rows, lb_rows)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"counts": doc["counts"], "out": str(OUT), "size_kb": round(OUT.stat().st_size / 1024, 1)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
