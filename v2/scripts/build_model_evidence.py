#!/usr/bin/env python3
"""Extract compact, per-model 100% factual evidence from data/raw/*.json.gz
into split files under v2/apps/web/public/_internal_snap/:
- evidence-stations.json: { schema: 1, s: { domain: [minTopupCny | null, fetchedAt | null] } }
- evidence-m-<slug>.json: { domain: [rawModelName, defaultGroupAvailable(1/0/null), protocols] }

Splitting per model keeps every Worker isolate parse <150 KB (<3ms).
Zero guessing, zero fabricated activity data.
"""
from __future__ import annotations

import glob
import gzip
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import pricing as P  # noqa: E402

RAW_DIR = ROOT / "data" / "raw"
SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"

MIN_TOPUP_RE = re.compile(
    r"(?:最低(?:充值|起充)?|起充(?:门槛)?|满)\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|CNY|RMB)?|"
    r"[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元|块)\s*(?:起充|起步)",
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


def parse_min_topup(status: dict | None, topup_note: str | None) -> float | None:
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
    if topup_note:
        m = MIN_TOPUP_RE.search(topup_note)
        if m:
            raw = m.group(1) or m.group(2)
            try:
                val = float(raw)
                if 0 < val <= 10000:
                    return round(val, 2)
            except (TypeError, ValueError):
                pass
    return None


def main() -> None:
    tracked_slugs = set(EXTRA_TRACKED_SLUGS)
    core_path = SNAP_DIR / "core.json"
    if core_path.exists():
        core = json.loads(core_path.read_text(encoding="utf-8"))
        for f in core.get("flagships") or []:
            if isinstance(f, dict) and f.get("slug"):
                tracked_slugs.add(str(f["slug"]).lower())

    active_domains: set[str] = set()
    stations_note_map: dict[str, str] = {}
    stations_path = SNAP_DIR / "stations.json"
    if stations_path.exists():
        st_doc = json.loads(stations_path.read_text(encoding="utf-8"))
        for row in st_doc.get("rows") or []:
            if isinstance(row, list) and len(row) > 0 and row[0]:
                dom = str(row[0]).lower()
                active_domains.add(dom)
                if len(row) > 41 and row[41]:
                    stations_note_map[dom] = str(row[41])

    stations_ev: dict[str, list] = {}
    models_ev: dict[str, dict[str, list]] = {slug: {} for slug in sorted(tracked_slugs)}

    raw_files = sorted(glob.glob(str(RAW_DIR / "*.json.gz")))
    scanned = 0
    matched_models = 0
    min_topup_hits = 0

    for fpath in raw_files:
        dom_guess = Path(fpath).name[:-8].lower()
        if active_domains and dom_guess not in active_domains:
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
        min_topup = parse_min_topup(status, stations_note_map.get(dom))
        if min_topup is not None:
            min_topup_hits += 1
        if min_topup is not None or fetched_at:
            stations_ev[dom] = [min_topup, str(fetched_at)[:19] if fetched_at else None]

        pricing = doc.get("pricing") if isinstance(doc.get("pricing"), dict) else {}
        items = pricing.get("data") if isinstance(pricing.get("data"), list) else []
        if not items:
            continue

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

    # Remove old monolithic file if present
    old_mono = SNAP_DIR / "model-evidence.json"
    if old_mono.exists():
        old_mono.unlink()

    SNAP_DIR.mkdir(parents=True, exist_ok=True)
    # Write stations file
    st_text = json.dumps(
        {"schema": 1, "trackedModels": sorted(k for k, v in models_ev.items() if v), "s": stations_ev},
        ensure_ascii=False,
        separators=(",", ":"),
    )
    (SNAP_DIR / "evidence-stations.json").write_text(st_text, encoding="utf-8")

    max_model_bytes = 0
    written_models = 0
    for slug, mapping in models_ev.items():
        if not mapping:
            continue
        m_text = json.dumps(mapping, ensure_ascii=False, separators=(",", ":"))
        (SNAP_DIR / f"evidence-m-{slug}.json").write_text(m_text, encoding="utf-8")
        written_models += 1
        b = len(m_text.encode("utf-8"))
        if b > max_model_bytes:
            max_model_bytes = b

    print(
        f"Split evidence written: scanned={scanned} stations={len(stations_ev)} "
        f"min_topup_hits={min_topup_hits} models={written_models} pairs={matched_models} "
        f"stations_bytes={len(st_text.encode('utf-8'))} max_model_bytes={max_model_bytes}"
    )


if __name__ == "__main__":
    main()
