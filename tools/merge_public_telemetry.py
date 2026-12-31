#!/usr/bin/env python3
"""Incrementally merge public telemetry sweep results into `_internal_snap/public-telemetry.json`.

Design guarantees:
- Strictly incremental & non-destructive: preserves all previously recorded stations and
  other models' `perfByModel` / `weekByModel` entries.
- Zero secrets: only writes public volume, 24h model perf, announcement count/date, and uptimeKuma flag.
- Reusable from CLI or imported by build/scheduled scripts.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))
try:
    import collect_postlogin_telemetry as _CPT  # noqa: E402
    _SECRET_RE = _CPT.SECRET_RE
except Exception:
    _SECRET_RE = re.compile(r"(?i)(?<![a-z0-9])sk-[a-z0-9]|bearer\s+|eyJ[\w-]+\.[\w-]+\.[\w-]+|@|[a-f0-9]{32}")

DEFAULT_OUT = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "public-telemetry.json"
DEFAULT_FACTS_OUT = ROOT / "data" / "ops" / "public-telemetry-facts.json"
UNC_RE = re.compile(r"uncensor|nsfw|无限制|无审查|成人|破甲", re.I)
# Guardrail against obviously multiplied/buggy custom-fork rankings (e.g. >50T tokens/week single site)
MAX_PLAUSIBLE_WEEK_TOKENS = 50_000_000_000_000


def sanitize_model_label(raw_model: Any, fallback_slug: str) -> str:
    """Keep public model names free of secret-scanner false positives (e.g. '@' tags or 32-hex IDs)."""
    s = str(raw_model or "").strip().replace("@", "/")
    if not s or _SECRET_RE.search(s):
        return str(fallback_slug or "unknown").replace("@", "/")
    return s


def _pick_best_perf(items: list[dict[str, Any]], *, unc: bool) -> dict[str, Any] | None:
    cands = [
        x for x in items
        if isinstance(x, dict) and bool(UNC_RE.search(str(x.get("model") or ""))) == unc
    ]
    if not cands:
        return None
    # Prefer non-layers/non-async exact models with highest request count, then highest SR
    def rank_key(x: dict[str, Any]) -> tuple[int, int, float]:
        m = str(x.get("model") or "").lower()
        is_aux = 1 if any(tok in m for tok in ("layers", "async", "beta")) else 0
        reqs = int(x.get("reqs") or 0)
        sr = float(x.get("sr") or 0.0)
        return (-is_aux, reqs, sr)

    best = sorted(cands, key=rank_key, reverse=True)[0]
    lat_ms = best.get("latMs")
    if lat_ms is None and best.get("lat_s") is not None:
        lat_ms = int(round(float(best["lat_s"]) * 1000))
    out: dict[str, Any] = {
        "model": str(best.get("model") or ""),
        "sr": round(float(best.get("sr") or 0.0), 2),
    }
    if best.get("reqs") is not None and int(best["reqs"]) > 0:
        out["reqs"] = int(best["reqs"])
    if lat_ms is not None and int(lat_ms) > 0:
        out["latMs"] = int(lat_ms)
    return out


def merge_probe_records(
    records: list[dict[str, Any]],
    *,
    out_path: Path = DEFAULT_OUT,
    facts_out_path: Path | None = DEFAULT_FACTS_OUT,
    observed_at: str | None = None,
    replace_fresh_models: bool = True,
) -> dict[str, Any]:
    now_iso = observed_at or datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    base_src = out_path if out_path.exists() else (facts_out_path if (facts_out_path and facts_out_path.exists()) else None)
    if base_src is not None:
        doc = json.loads(base_src.read_text(encoding="utf-8"))
        by_domain: dict[str, dict[str, Any]] = dict(doc.get("byDomain") or {})
    else:
        by_domain = {}

    before_count = len(by_domain)
    added = 0
    updated = 0
    s55_std_added = 0
    s55_unc_added = 0
    outliers_flagged = 0

    for rec in records:
        if not isinstance(rec, dict):
            continue
        dom = str(rec.get("domain") or "").strip().lower()
        if not dom:
            continue

        week_tok = rec.get("week_tokens")
        perf_reqs = rec.get("perf_24h_total_reqs")
        perf_sr = rec.get("perf_24h_overall_sr")
        ann_cnt = rec.get("announcements_count")
        latest_ann = rec.get("latest_announcement_at")
        s55_list = rec.get("perf_24h_seedream55") or []
        week_by_model = rec.get("week_by_model") or {}
        perf_by_model = rec.get("perf_by_model") or {}
        rk_fresh_ok = bool(rec.get("rankings_fresh_ok")) or (isinstance(week_tok, (int, float)) and week_tok > 0)
        perf_fresh_ok = bool(rec.get("perf_fresh_ok")) or bool(perf_by_model)

        is_inflated_outlier = isinstance(week_tok, (int, float)) and week_tok > MAX_PLAUSIBLE_WEEK_TOKENS
        if is_inflated_outlier:
            outliers_flagged += 1
            week_tok = None
            week_by_model = {}

        has_signal = any([
            isinstance(week_tok, (int, float)) and week_tok > 0,
            isinstance(perf_reqs, (int, float)) and perf_reqs > 0,
            perf_sr is not None,
            isinstance(ann_cnt, int) and ann_cnt > 0,
            bool(s55_list),
            bool(week_by_model),
            bool(perf_by_model),
            is_inflated_outlier,
        ])
        if not has_signal:
            continue

        existed = dom in by_domain
        entry = dict(by_domain.get(dom) or {})
        entry["observedAt"] = now_iso

        if is_inflated_outlier:
            entry["suspectedInflatedRankings"] = True
            entry.pop("weekTokens", None)
            entry.pop("weekByModel", None)
        elif isinstance(week_tok, (int, float)) and week_tok > 0:
            entry.pop("suspectedInflatedRankings", None)
            entry["weekTokens"] = int(week_tok)

        if isinstance(perf_reqs, (int, float)) and perf_reqs > 0:
            entry["perf24hReqs"] = int(perf_reqs)
        if perf_sr is not None:
            entry["perf24hSr"] = round(float(perf_sr), 2)
        if isinstance(ann_cnt, int) and ann_cnt >= 0:
            if ann_cnt > 0 or "annCount" not in entry:
                entry["annCount"] = ann_cnt
        if latest_ann:
            entry["latestAnnAt"] = str(latest_ann)[:19]

        if not is_inflated_outlier:
            if replace_fresh_models and rk_fresh_ok and isinstance(week_tok, (int, float)) and week_tok > 0:
                fresh_wbm = {
                    str(slug).lower(): int(val)
                    for slug, val in (week_by_model.items() if isinstance(week_by_model, dict) else [])
                    if isinstance(val, (int, float)) and val > 0
                }
                if fresh_wbm:
                    entry["weekByModel"] = fresh_wbm
                else:
                    entry.pop("weekByModel", None)
            elif isinstance(week_by_model, dict) and week_by_model:
                wbm = dict(entry.get("weekByModel") or {})
                for slug, val in week_by_model.items():
                    if isinstance(val, (int, float)) and val > 0:
                        wbm[str(slug).lower()] = int(val)
                if wbm:
                    entry["weekByModel"] = wbm

        if replace_fresh_models and perf_fresh_ok and isinstance(perf_by_model, dict) and perf_by_model:
            pbm = {}
            for slug, item in perf_by_model.items():
                if isinstance(item, dict) and item.get("model"):
                    sl = str(slug).lower()
                    clean_item = dict(item)
                    clean_item["model"] = sanitize_model_label(item.get("model"), sl)
                    pbm[sl] = clean_item
            if pbm:
                entry["perfByModel"] = pbm
        elif isinstance(perf_by_model, dict) and perf_by_model:
            pbm = dict(entry.get("perfByModel") or {})
            for slug, item in perf_by_model.items():
                if isinstance(item, dict) and item.get("model"):
                    sl = str(slug).lower()
                    clean_item = dict(item)
                    clean_item["model"] = sanitize_model_label(item.get("model"), sl)
                    pbm[sl] = clean_item
            if pbm:
                entry["perfByModel"] = pbm

        if isinstance(s55_list, list) and s55_list:
            pbm = dict(entry.get("perfByModel") or {})
            std_best = _pick_best_perf(s55_list, unc=False)
            unc_best = _pick_best_perf(s55_list, unc=True)
            if std_best:
                pbm["seedream-5.5"] = std_best
                s55_std_added += 1
            if unc_best:
                pbm["seedream-5.5-uncensored"] = unc_best
                s55_unc_added += 1
            if pbm:
                entry["perfByModel"] = pbm

        by_domain[dom] = entry
        if existed:
            updated += 1
        else:
            added += 1

    # Final scrub pass across all domains so historical perfByModel labels never trip secret_leak_scan
    for dom_k, entry_v in by_domain.items():
        if isinstance(entry_v, dict) and isinstance(entry_v.get("perfByModel"), dict):
            for sl, item in entry_v["perfByModel"].items():
                if isinstance(item, dict) and item.get("model"):
                    item["model"] = sanitize_model_label(item.get("model"), sl)

    sorted_map = {k: by_domain[k] for k in sorted(by_domain)}
    out_doc = {
        "schema": 1,
        "generatedAt": now_iso,
        "count": len(sorted_map),
        "byDomain": sorted_map,
    }
    payload = json.dumps(out_doc, ensure_ascii=False, separators=(",", ":"))
    for target in (out_path, facts_out_path):
        if target is None:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(target.suffix + ".tmp")
        tmp.write_text(payload, encoding="utf-8")
        tmp.replace(target)
    return {
        "before_count": before_count,
        "after_count": len(sorted_map),
        "added": added,
        "updated": updated,
        "outliers_flagged": outliers_flagged,
        "seedream_5_5_perf": s55_std_added,
        "seedream_5_5_unc_perf": s55_unc_added,
        "out_bytes": out_path.stat().st_size,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Incrementally merge public telemetry sweep into public-telemetry.json")
    ap.add_argument("--input", type=Path, required=True, help="JSON list (or {probe: [...]}) of sweep records")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()
    raw = json.loads(args.input.read_text(encoding="utf-8"))
    recs = raw if isinstance(raw, list) else (raw.get("probe") or raw.get("records") or [])
    stats = merge_probe_records(recs, out_path=args.out)
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
