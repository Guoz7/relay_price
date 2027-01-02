#!/usr/bin/env python3
"""
Builds compact internal read-replica JSON snapshots under `v2/apps/web/public/_internal_snap/`
from a SQLite replica of Cloudflare D1 (or generates one via `tools/ingest_d1.py`).

Security note:
  External HTTP requests to `/_internal_snap/*` are strictly rejected with HTTP 403 in Worker `index.ts`.
  Only the Worker itself reads these files via `env.ASSETS.fetch(...)` and caches them in isolate memory,
  eliminating >99.8% of D1 row reads and keeping the entire portal online even if D1 free tier hits quota.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
import math
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = REPO_ROOT / "v2" / "apps" / "worker" / "migrations"
DEFAULT_AD_SLOTS = REPO_ROOT / "data" / "ad_slots.json"
DEFAULT_OUT_DIR = REPO_ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
INGEST_SCRIPT = REPO_ROOT / "tools" / "ingest_d1.py"

MAX_BUNDLE_SHOT_BYTES = 500 * 1024  # 500 KB per bundled screenshot
SITE_QUOTES_SHARD_COUNT = 32
MAX_QUOTES_PER_STATION = 500
_SAFE_DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,252}$")
_SAFE_SHOT_FILE_RE = re.compile(r"^[A-Za-z0-9._-]+\.(?:webp|png|jpe?g)$", re.I)
_VALID_SHOT_KINDS = {"home", "pricing", "status", "console", "archive"}

CHARITY_NON_FREE_GRP_RE = re.compile(
    r"(?:禁止|禁用|勿用|停用|已下线|废弃|内部|包月|包年|周卡|月卡|日卡|套餐|订阅|企业|"
    r"按次|假流式|特殊渠道|专属|测试|不要选择|特惠|特价|官转|官key|"
    r"(?<![a-z])(?:admin|root|owner|token[\s_-]*plan|vip|svip|ssvip|enterprise|plus|pro|max|team|test|codex|claude-?code)(?![a-z]))",
    re.I,
)
CHARITY_EXPLICIT_FREE_SLUG_RE = re.compile(r"(?:[-_:/\s]free(?:$|[-_:/\s])|免费)", re.I)
CHARITY_ULTRA_FLAGSHIP_RE = re.compile(
    r"(?:(?<![a-z0-9])(?:o1-pro|o1-all|o1-pro-all|o3-pro)(?![a-z0-9])|claude-opus|gpt-6-pro|gpt-5-pro)",
    re.I,
)
CHARITY_FREE_GRP_HINT_RE = re.compile(
    r"(?:免费|公益|福利|白嫖|公共|社区|迎新|(?<![a-z])(?:free|fairuse|openrouter|charity|public|gongyi|mianfei|fuli|baipiao)(?![a-z]))",
    re.I,
)
CHARITY_FLAGSHIP_FREE_RE = re.compile(
    r"(?:claude-(?:opus|sonnet|haiku)|gpt-6|gpt-5(?!-mini|-nano)|gpt-4o(?!-mini)|"
    r"deepseek-v4|deepseek-v3|deepseek-r1(?!-distill)|deepseek-chat|deepseek-reasoner|deepseek-flash|"
    r"gemini-(?:4|3\.[5-9]|2\.5)|grok-(?:4|3)|glm-5|kimi-k3|minimax-m3)",
    re.I,
)
CHARITY_TINY_FREE_RE = re.compile(
    r"(?:glm-4(?:\.\d)?v?-flash|qwen.*-(?:0\.5|1\.5|3|4|7|8)b|gemma|llama-3\.[12]-[138]b|"
    r"nemotron|(?<![a-z])(?:mini|lite|nano)(?![a-z]))",
    re.I,
)
CHARITY_MEDIA_UTIL_RE = re.compile(
    r"(?:mj_|midjourney|inpaint|zoom|imagine|image|flux|dall-?e|ideogram|seedream|imagen|banana|"
    r"video|sora|kling|seedance|minimax-h|hailuo|runway|vidu|wan\d|happywan|happyhorse|magi-|"
    r"upscale|sd-\d|jimeng|pixverse|eleven_|moderation|embed|rerank|bge-|whisper|audio|speech|"
    r"suno|realtime|3d-|transcri|dummy|vector|lyric|music|gemini-omni|"
    r"(?<![a-z])(?:mj|img|veo|luma|pika|muse|tts|ocr|asr|test|demo|ping|check|health|search|fetch)(?![a-z]))",
    re.I,
)
CHARITY_LLM_FAM_RE = re.compile(
    r"(?:gpt-|(?<![a-z0-9])(?:o1|o3|o4)(?:$|[-_.\s/:])|claude|deepseek|gemini|qwen|glm-|llama|"
    r"mistral|mixtral|kimi|moonshot|yi-|doubao|ernie|hunyuan|spark|minimax-m|minimax-text|"
    r"abab|step-|baichuan|grok-|command-|gemma|phi-|internlm|nemotron)",
    re.I,
)


def _fnv1a32(text: str) -> int:
    h = 0x811C9DC5
    for b in text.encode("utf-8"):
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h


def site_quotes_shard_name(domain: str) -> str:
    dom = str(domain or "").strip().lower()
    idx = _fnv1a32(dom) & (SITE_QUOTES_SHARD_COUNT - 1)
    return f"site-quotes-{idx:02x}.json"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build RelayPrice v2 internal read-replica JSON snapshots with circuit-breaker checks."
    )
    parser.add_argument(
        "--db-path",
        type=Path,
        default=None,
        help="Path to existing SQLite/D1 database. If omitted, builds a temporary SQLite via tools/ingest_d1.py.",
    )
    parser.add_argument(
        "--ad-slots",
        type=Path,
        default=DEFAULT_AD_SLOTS,
        help=f"Path to version-controlled ad_slots.json (default: {DEFAULT_AD_SLOTS}).",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=DEFAULT_OUT_DIR,
        help=f"Output snapshot directory (default: {DEFAULT_OUT_DIR}).",
    )
    parser.add_argument(
        "--min-stations",
        type=int,
        default=500,
        help="Minimum required corpus.pricedStations in core.json (default: 500).",
    )
    parser.add_argument(
        "--min-models",
        type=int,
        default=100,
        help="Minimum required corpus.totalModels in core.json (default: 100).",
    )
    parser.add_argument(
        "--max-file-mb",
        type=float,
        default=20.0,
        help="Maximum allowed JSON file size in MiB (default: 20.0, below Cloudflare Pages 25MiB limit).",
    )
    parser.add_argument(
        "--skip-procurement",
        action="store_true",
        help="Skip incremental procurement-catalog.json refresh after building snapshots.",
    )
    parser.add_argument("--skip-charity", action="store_true", help="Defer to the later charity-only step in a multi-stage build")
    parser.add_argument("--skip-analytics", action="store_true", help="Defer analytics until all input facts have been built")
    parser.add_argument(
        "--charity-only",
        action="store_true",
        help="Only rebuild charity-proof.json from existing _internal_snap/ models, site-quotes shards, and evidence-stations.json.",
    )
    return parser.parse_args(argv)


def apply_sql_file(con: sqlite3.Connection, path: Path) -> None:
    if not path.exists():
        raise FileNotFoundError(f"Missing migration SQL file: {path}")
    sql = path.read_text(encoding="utf-8-sig")
    try:
        con.executescript(sql)
        print(f"  [applied] {path.name} ({path.stat().st_size:,} bytes)")
    except sqlite3.OperationalError as exc:
        msg = str(exc).lower()
        if "duplicate column" in msg or "already exists" in msg:
            print(f"  [partial/warn] {path.name}: {exc}")
        else:
            raise


def load_ad_slots_json(ad_slots_path: Path) -> list[dict[str, Any]]:
    if not ad_slots_path.exists():
        raise FileNotFoundError(f"Missing ad_slots.json file: {ad_slots_path}")
    raw = json.loads(ad_slots_path.read_text(encoding="utf-8-sig"))
    if isinstance(raw, dict) and isinstance(raw.get("slots"), list):
        items = raw["slots"]
    elif isinstance(raw, list):
        items = raw
    else:
        raise ValueError(f"Invalid ad_slots JSON structure in {ad_slots_path}: expected array")

    if not items:
        raise ValueError(f"ad_slots JSON file is empty: {ad_slots_path}")

    normalized: list[dict[str, Any]] = []
    for idx, item in enumerate(items, start=1):
        if not isinstance(item, dict):
            raise ValueError(f"Invalid ad_slots entry #{idx}: expected object")
        title = str(item.get("title") or "").strip()
        raw_target = item.get("target_url") if "target_url" in item else item.get("targetUrl")
        target_url = str(raw_target or "").strip()
        if not title or not target_url:
            raise ValueError(f"ad_slots entry #{idx} must define non-empty title and target_url")

        raw_station = item.get("station_domain") if "station_domain" in item else item.get("stationDomain")
        station_domain = str(raw_station).strip() if raw_station not in (None, "") else None

        raw_promo = item.get("promo_code") if "promo_code" in item else item.get("promoCode")
        promo_code = str(raw_promo).strip() if raw_promo not in (None, "") else None

        raw_cta = item.get("cta_label") if "cta_label" in item else item.get("ctaLabel")
        cta_label = str(raw_cta or "立即查看").strip()

        raw_active = item.get("is_active") if "is_active" in item else item.get("isActive", 1)
        is_active = 1 if raw_active else 0

        raw_starts = item.get("starts_at") if "starts_at" in item else item.get("startsAt")
        starts_at = str(raw_starts).strip() if raw_starts not in (None, "") else None

        raw_ends = item.get("ends_at") if "ends_at" in item else item.get("endsAt")
        ends_at = str(raw_ends).strip() if raw_ends not in (None, "") else None

        slot_id = int(item["id"]) if item.get("id") is not None else idx
        normalized.append(
            {
                "id": slot_id,
                "placement": str(item.get("placement") or "hero_spotlight").strip(),
                "badge": str(item.get("badge") or "精选推荐").strip(),
                "title": title,
                "subtitle": str(item.get("subtitle") or "").strip(),
                "target_url": target_url,
                "station_domain": station_domain,
                "promo_code": promo_code,
                "cta_label": cta_label,
                "accent": str(item.get("accent") or "blue").strip(),
                "priority": int(item.get("priority") if item.get("priority") is not None else 100),
                "is_active": is_active,
                "starts_at": starts_at,
                "ends_at": ends_at,
                "created_at": str(item.get("created_at") or "").strip() or None,
                "updated_at": str(item.get("updated_at") or item.get("updatedAt") or "").strip() or None,
            }
        )
    return normalized


def sync_ad_slots(con: sqlite3.Connection, ad_slots_path: Path) -> int:
    slots = load_ad_slots_json(ad_slots_path)
    now_ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    with con:
        con.execute("DELETE FROM ad_slots")
        con.executemany(
            """
            INSERT INTO ad_slots (
                id, placement, badge, title, subtitle, target_url, station_domain,
                promo_code, cta_label, accent, priority, is_active, starts_at, ends_at,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    s["id"],
                    s["placement"],
                    s["badge"],
                    s["title"],
                    s["subtitle"],
                    s["target_url"],
                    s["station_domain"],
                    s["promo_code"],
                    s["cta_label"],
                    s["accent"],
                    s["priority"],
                    s["is_active"],
                    s["starts_at"],
                    s["ends_at"],
                    s["created_at"] or now_ts,
                    s["updated_at"] or now_ts,
                )
                for s in slots
            ],
        )
    print(f"  [ad_slots] synced {len(slots)} slot(s) from {ad_slots_path}")
    return len(slots)


def prepare_working_db(db_path: Path | None, work_db: Path) -> None:
    if db_path is not None:
        resolved = db_path.expanduser().resolve()
        if not resolved.exists():
            raise FileNotFoundError(f"SQLite database not found at --db-path: {resolved}")
        print(f"1. Copying SQLite database via backup API: {resolved} -> {work_db}")
        src_con = sqlite3.connect(str(resolved))
        dst_con = sqlite3.connect(str(work_db))
        try:
            src_con.backup(dst_con)
        finally:
            dst_con.close()
            src_con.close()
        return

    if not INGEST_SCRIPT.exists():
        raise FileNotFoundError(f"Missing ingestor script to build temp SQLite: {INGEST_SCRIPT}")
    print(f"1. --db-path not provided; generating temporary SQLite via {INGEST_SCRIPT.name} -> {work_db}")
    subprocess.run(
        [sys.executable, str(INGEST_SCRIPT), "--sqlite", str(work_db)],
        cwd=str(REPO_ROOT),
        check=True,
    )


def round_opt(v: object, digits: int = 4) -> float | None:
    if v is None:
        return None
    try:
        f = float(v)
        if not (f == f):  # NaN
            return None
        return round(f, digits)
    except (TypeError, ValueError):
        return None


def write_json(path: Path, data: object) -> int:
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    path.write_bytes(raw)
    print(f"  -> {path.name}: {len(raw):,} bytes ({len(raw) / 1024:.1f} KB)")
    return len(raw)


def _validate_image_magic(raw: bytes) -> str | None:
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    if len(raw) >= 4 and raw[:4] == b"\x89PNG":
        return "image/png"
    if len(raw) >= 3 and raw[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    return None


def _infer_shot_kind(raw_kind: object, filename: str) -> str:
    k = str(raw_kind or "").strip().lower()
    if k in _VALID_SHOT_KINDS:
        return k
    low = filename.lower()
    if any(tok in low for tok in ("pricing", "price", "models")):
        return "pricing"
    if any(tok in low for tok in ("console", "dashboard")):
        return "console"
    if "status" in low:
        return "status"
    if any(tok in low for tok in ("home", "entry", "login", "index")):
        return "home"
    return "archive"


def bundle_internal_shots(
    out_dir: Path,
    shots_src_dir: Path = REPO_ROOT / "data" / "shots",
) -> tuple[int, int]:
    """Copy validated screenshots from data/shots/ into _internal_snap/shots/ with normalized manifest."""
    shots_out_dir = out_dir / "shots"
    if shots_out_dir.exists():
        shutil.rmtree(shots_out_dir)

    manifest_path = shots_src_dir / "manifest.json"
    if not manifest_path.is_file():
        print(f"  [shots] Notice: {manifest_path} not found; skipping internal shots bundle.")
        return 0, 0

    try:
        src_doc = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        print(f"  [shots] Warning: failed to parse {manifest_path}: {exc}; skipping.")
        return 0, 0

    raw_stations = src_doc.get("stations") if isinstance(src_doc, dict) else None
    if not isinstance(raw_stations, dict):
        print(f"  [shots] Warning: invalid manifest structure in {manifest_path}; skipping.")
        return 0, 0

    shots_out_dir.mkdir(parents=True, exist_ok=True)
    src_root = shots_src_dir.resolve()
    out_root = shots_out_dir.resolve()

    normalized_stations: dict[str, dict[str, Any]] = {}
    bundled_files = 0
    skipped_files = 0

    for raw_dom, ent in raw_stations.items():
        if not isinstance(ent, dict):
            continue
        dom = str(raw_dom or "").strip().lower()
        if not dom or "." not in dom or ".." in dom or "/" in dom or "\\" in dom or not _SAFE_DOMAIN_RE.match(dom):
            continue
        raw_shots = ent.get("shots")
        if not isinstance(raw_shots, list) or not raw_shots:
            continue

        station_captured_at = str(ent.get("captured_at") or ent.get("capturedAt") or "").strip()
        norm_shots: list[dict[str, Any]] = []

        for sh in raw_shots:
            if not isinstance(sh, dict):
                continue
            raw_file = str(sh.get("file") or "").strip().replace("\\", "/")
            if not raw_file or raw_file.startswith("/") or ".." in raw_file:
                skipped_files += 1
                continue

            parts = [p for p in raw_file.split("/") if p]
            if len(parts) == 1:
                filename = parts[0]
                candidate = shots_src_dir / dom / filename
            elif len(parts) == 2 and parts[0].lower() == dom:
                filename = parts[1]
                candidate = shots_src_dir / parts[0] / filename
            else:
                skipped_files += 1
                continue

            if not _SAFE_SHOT_FILE_RE.match(filename):
                skipped_files += 1
                continue

            try:
                src_file = candidate.resolve()
            except OSError:
                skipped_files += 1
                continue

            if not src_file.is_relative_to(src_root) or not src_file.is_file():
                skipped_files += 1
                continue

            raw_bytes = src_file.read_bytes()
            if not raw_bytes or len(raw_bytes) > MAX_BUNDLE_SHOT_BYTES:
                skipped_files += 1
                continue
            if _validate_image_magic(raw_bytes) is None:
                skipped_files += 1
                continue

            safe_filename = filename.lower()
            dst_dir = (shots_out_dir / dom).resolve()
            dst_file = (dst_dir / safe_filename).resolve()
            if not dst_file.is_relative_to(out_root):
                skipped_files += 1
                continue

            dst_dir.mkdir(parents=True, exist_ok=True)
            dst_file.write_bytes(raw_bytes)

            sha256_hex = hashlib.sha256(raw_bytes).hexdigest()
            kind = _infer_shot_kind(sh.get("kind"), safe_filename)
            captured_at = str(sh.get("captured_at") or sh.get("capturedAt") or station_captured_at or "").strip()
            login_wall = bool(sh.get("login_wall") if "login_wall" in sh else sh.get("loginWallDetected", False))
            if "has_pricing_content" in sh:
                has_pricing = bool(sh["has_pricing_content"])
            elif "hasPricingContent" in sh:
                has_pricing = bool(sh["hasPricingContent"])
            else:
                has_pricing = (not login_wall) and kind in ("pricing", "console")

            norm_shots.append(
                {
                    "kind": kind,
                    "file": safe_filename,
                    "bytes": len(raw_bytes),
                    "sha256": sha256_hex,
                    "captured_at": captured_at,
                    "login_wall": login_wall,
                    "has_pricing_content": has_pricing,
                }
            )
            bundled_files += 1

        if norm_shots:
            normalized_stations[dom] = {
                "captured_at": station_captured_at or norm_shots[0]["captured_at"],
                "shots": norm_shots,
            }

    manifest_out = {
        "schema": 1,
        "updated_at": str(src_doc.get("updated_at") or datetime.now(timezone.utc).replace(microsecond=0).isoformat()),
        "stations": normalized_stations,
    }
    write_json(shots_out_dir / "manifest.json", manifest_out)
    print(
        f"  [shots] bundled {bundled_files} file(s) across {len(normalized_stations)} station(s)"
        + (f" (skipped {skipped_files})" if skipped_files else "")
    )
    return len(normalized_stations), bundled_files


def _charity_model_rank(slug: str) -> tuple[int, int, int, str]:
    s = slug.strip().lower()
    if CHARITY_FLAGSHIP_FREE_RE.search(s) and not CHARITY_TINY_FREE_RE.search(s):
        fam_pri = 5
        if "claude" in s:
            fam_pri = 0
        elif "gpt-6" in s or "gpt-5" in s:
            fam_pri = 1
        elif "deepseek" in s:
            fam_pri = 2
        elif "gemini" in s:
            fam_pri = 3
        elif "grok" in s:
            fam_pri = 4
        return (0, fam_pri, len(s), s)
    if CHARITY_TINY_FREE_RE.search(s):
        return (2, 0, len(s), s)
    return (1, 0, len(s), s)


def _extract_raw_charity_proof(raw_path: Path) -> tuple[list[str], list[str], bool]:
    """Verify real $0 token-billed chat models & usable 0-ratio charity groups straight from raw `/api/pricing`.

    Returns `(free_models, free_groups, verified_from_raw)`.
    When `register_enabled === false`, returns `([], [], True)` so closed stations are strictly excluded.
    """
    try:
        raw = json.loads(gzip.open(raw_path, "rt", encoding="utf-8").read())
    except Exception:
        return [], [], False

    st = raw.get("status") if isinstance(raw, dict) else None
    if isinstance(st, dict) and st.get("register_enabled") is False:
        return [], [], True

    pr = raw.get("pricing") if isinstance(raw, dict) else None
    if not isinstance(pr, dict):
        return [], [], True

    gr = pr.get("group_ratio") if isinstance(pr.get("group_ratio"), dict) else {}
    ug = pr.get("usable_group") if isinstance(pr.get("usable_group"), dict) else {}
    ug_keys = {str(k).strip() for k in ug.keys() if str(k).strip()}

    usable_zero_grps: list[str] = []
    seen_g: set[str] = set()
    for raw_g, ratio in gr.items():
        gname = str(raw_g or "").strip()
        if not gname or gname in seen_g:
            continue
        if not (isinstance(ratio, (int, float)) and not isinstance(ratio, bool) and math.isfinite(ratio) and ratio == 0):
            continue
        if ug_keys and gname not in ug_keys:
            continue
        gdesc = str(ug.get(raw_g) or "").strip() if isinstance(ug, dict) else ""
        text = f"{gname} {gdesc}"
        if CHARITY_NON_FREE_GRP_RE.search(text):
            continue
        if not CHARITY_FREE_GRP_HINT_RE.search(text):
            continue
        seen_g.add(gname)
        usable_zero_grps.append(gname)

    usable_zero_set = set(usable_zero_grps)
    raw_models = pr.get("data") if isinstance(pr.get("data"), list) else []

    explicit_zero_outside_grp = 0
    total_token_models = 0
    for m in raw_models:
        if not isinstance(m, dict) or m.get("quota_type") != 0:
            continue
        total_token_models += 1
        egrps = [str(g or "").strip() for g in (m.get("enable_groups") or []) if str(g or "").strip()]
        if any(g in usable_zero_set for g in egrps):
            continue
        mr = m.get("model_ratio")
        mp = m.get("model_price")
        if mr == 0 and (mp is None or mp == 0):
            explicit_zero_outside_grp += 1
    is_bulk_unpriced = explicit_zero_outside_grp >= 40 or (
        total_token_models >= 12 and (explicit_zero_outside_grp / total_token_models) >= 0.55
    )

    candidates: list[str] = []
    seen_slug_l: set[str] = set()
    for m in raw_models:
        if not isinstance(m, dict):
            continue
        if m.get("quota_type") != 0:
            continue
        mn = str(m.get("model_name") or "").strip()
        if not mn:
            continue
        if CHARITY_MEDIA_UTIL_RE.search(mn) or not CHARITY_LLM_FAM_RE.search(mn):
            continue
        egrps = [str(g or "").strip() for g in (m.get("enable_groups") or []) if str(g or "").strip()]
        in_usable_zero = any(g in usable_zero_set for g in egrps)
        mr = m.get("model_ratio")
        mp = m.get("model_price")
        explicit_zero_model = (
            isinstance(mr, (int, float))
            and not isinstance(mr, bool)
            and mr == 0
            and (mp is None or (isinstance(mp, (int, float)) and not isinstance(mp, bool) and mp == 0))
        )
        if explicit_zero_model and not in_usable_zero:
            if ug_keys:
                reachable_grps = [g for g in egrps if g in ug_keys and not CHARITY_NON_FREE_GRP_RE.search(g)]
                if not reachable_grps:
                    continue
            elif egrps and all(CHARITY_NON_FREE_GRP_RE.search(g) for g in egrps):
                continue
            has_explicit_free = bool(CHARITY_EXPLICIT_FREE_SLUG_RE.search(mn))
            if not has_explicit_free and (is_bulk_unpriced or CHARITY_ULTRA_FLAGSHIP_RE.search(mn)):
                continue

        if not (in_usable_zero or explicit_zero_model):
            continue

        key_l = mn.lower()
        if key_l in seen_slug_l:
            continue
        seen_slug_l.add(key_l)
        candidates.append(mn)

    candidates.sort(key=_charity_model_rank)
    return candidates[:6], usable_zero_grps[:3], True


def build_charity_proof(out_dir: Path) -> tuple[Path, int, dict[str, list[list[str]]]]:
    """Build strict `charity-proof.json` verified against `data/raw/*.json.gz` (fallback to snapshot shards).

    Tuple format per domain: `[freeModels (max 6 explicit $0 token chat LLMs, flagship-first), freeGroups (max 3 usable ratio===0 charity groups)]`.
    """
    models_path = out_dir / "models.json"
    if not models_path.is_file():
        raise FileNotFoundError(f"Missing models.json for charity proof extraction: {models_path}")
    models_doc = json.loads(models_path.read_text(encoding="utf-8"))
    models_rows = models_doc.get("rows") if isinstance(models_doc, dict) else []
    if not isinstance(models_rows, list):
        models_rows = []

    raw_dir = Path(os.environ.get("RELAYPRICE_BUILD_RAW") or REPO_ROOT / "data" / "raw")
    free_groups_by_dom: dict[str, list[str]] = {}
    free_models_by_dom: dict[str, list[str]] = {}
    verified_raw_doms: set[str] = set()

    stations_path = out_dir / "stations.json"
    active_doms: set[str] = set()
    if stations_path.is_file():
        st_doc = json.loads(stations_path.read_text(encoding="utf-8"))
        for row in (st_doc.get("rows") or []):
            if isinstance(row, list) and row:
                d = str(row[0] or "").strip().lower()
                if d:
                    active_doms.add(d)

    if raw_dir.is_dir() and active_doms:
        from concurrent.futures import ThreadPoolExecutor

        def read_proof(dom_l):
            return _extract_raw_charity_proof(raw_dir / f"{dom_l}.json.gz")

        ordered = sorted(active_doms)
        with ThreadPoolExecutor(max_workers=8) as pool:
            for start in range(0, len(ordered), 128):
                batch = ordered[start:start+128]
                for dom_l, (fmodels, fgrps, ok) in zip(batch, pool.map(read_proof, batch)):
                    if ok:
                        verified_raw_doms.add(dom_l)
                        if fmodels:
                            free_models_by_dom[dom_l] = fmodels
                        if fgrps:
                            free_groups_by_dom[dom_l] = fgrps

    ev_path = out_dir / "evidence-stations.json"
    if ev_path.is_file():
        ev_doc = json.loads(ev_path.read_text(encoding="utf-8"))
        ev_map = ev_doc.get("s") if isinstance(ev_doc, dict) else None
        if isinstance(ev_map, dict):
            for dom, tup in ev_map.items():
                dom_l = str(dom or "").strip().lower()
                if not dom_l or dom_l in verified_raw_doms:
                    continue
                if not isinstance(tup, list) or len(tup) <= 21 or not isinstance(tup[21], list):
                    continue
                fgrps_fb: list[str] = []
                seen_g: set[str] = set()
                for g in tup[21]:
                    if not isinstance(g, list) or len(g) < 2:
                        continue
                    gname = str(g[0] or "").strip()
                    ratio = g[1]
                    gdesc = str(g[3] or "").strip() if len(g) > 3 and g[3] is not None else ""
                    if not gname or gname in seen_g:
                        continue
                    if not (
                        isinstance(ratio, (int, float))
                        and not isinstance(ratio, bool)
                        and math.isfinite(ratio)
                        and ratio == 0
                    ):
                        continue
                    text = f"{gname} {gdesc}"
                    if CHARITY_NON_FREE_GRP_RE.search(text):
                        continue
                    if not CHARITY_FREE_GRP_HINT_RE.search(text):
                        continue
                    seen_g.add(gname)
                    fgrps_fb.append(gname)
                    if len(fgrps_fb) >= 3:
                        break
                if fgrps_fb:
                    free_groups_by_dom[dom_l] = fgrps_fb

    for shard_path in sorted(out_dir.glob("site-quotes-*.json")):
        shard_doc = json.loads(shard_path.read_text(encoding="utf-8"))
        by_dom = shard_doc.get("byDomain") if isinstance(shard_doc, dict) else None
        if not isinstance(by_dom, dict):
            continue
        for dom, qs in by_dom.items():
            dom_l = str(dom or "").strip().lower()
            if not dom_l or dom_l in verified_raw_doms or not isinstance(qs, list):
                continue
            total_q = len(qs)
            zero_q = sum(1 for q in qs if isinstance(q, list) and len(q) >= 12 and q[11] == 1)
            is_bulk_zero = zero_q >= 40 or (total_q >= 10 and (zero_q / total_q) >= 0.5)
            free_zero_grp_set = {g.strip().lower() for g in free_groups_by_dom.get(dom_l, ())}
            found: list[str] = []
            seen: set[str] = set()
            for q in qs:
                if not isinstance(q, list) or len(q) < 12:
                    continue
                if q[11] != 1 or q[4] != 0:
                    continue
                gr = q[2]
                if gr is not None and (
                    not isinstance(gr, (int, float)) or isinstance(gr, bool) or not math.isfinite(gr) or gr > 1.0
                ):
                    continue
                gname = str(q[1] or "").strip()
                if gname and CHARITY_NON_FREE_GRP_RE.search(gname):
                    continue
                pub_nums = [
                    v for v in (q[5], q[6], q[7], q[8])
                    if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                ]
                if not pub_nums or not all(v == 0 for v in pub_nums):
                    continue
                midx = q[0]
                if not isinstance(midx, int) or midx < 0 or midx >= len(models_rows):
                    continue
                mrow = models_rows[midx]
                slug = str(mrow[0] or "").strip() if isinstance(mrow, list) and mrow else ""
                if not slug or slug in seen:
                    continue
                if CHARITY_MEDIA_UTIL_RE.search(slug) or not CHARITY_LLM_FAM_RE.search(slug):
                    continue
                in_zero_grp = (gname.lower() in free_zero_grp_set) or (
                    gr == 0 and bool(CHARITY_FREE_GRP_HINT_RE.search(gname))
                )
                has_explicit_free = bool(CHARITY_EXPLICIT_FREE_SLUG_RE.search(slug))
                if not in_zero_grp and not has_explicit_free:
                    if is_bulk_zero:
                        continue
                    if (gr is None or gr > 0) and CHARITY_ULTRA_FLAGSHIP_RE.search(slug):
                        continue
                seen.add(slug)
                found.append(slug)
            if found:
                found.sort(key=_charity_model_rank)
                free_models_by_dom[dom_l] = found[:6]

    all_doms = sorted(set(free_models_by_dom) | set(free_groups_by_dom))
    by_domain_out: dict[str, list[list[str]]] = {
        d: [free_models_by_dom.get(d, []), free_groups_by_dom.get(d, [])]
        for d in all_doms
    }
    payload = {
        "schema": 1,
        "updatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "byDomain": by_domain_out,
    }
    out_path = out_dir / "charity-proof.json"
    size = write_json(out_path, payload)
    print(
        f"  [charity-proof] {len(all_doms):,} domain(s) "
        f"({len(free_models_by_dom):,} with freeModels, {len(free_groups_by_dom):,} with freeGroups, "
        f"rawVerified={len(verified_raw_doms):,})"
    )
    return out_path, size, by_domain_out


def validate_snapshots(
    out_dir: Path,
    written_files: list[Path],
    *,
    min_stations: int,
    min_models: int,
    max_file_mb: float,
) -> None:
    failures: list[str] = []
    max_bytes = int(max_file_mb * 1024 * 1024)

    core_path = out_dir / "core.json"
    if not core_path.exists():
        failures.append(f"Missing required snapshot file: {core_path}")
    else:
        core_data = json.loads(core_path.read_text(encoding="utf-8"))
        corpus = core_data.get("corpus") or {}
        priced_stations = int(corpus.get("pricedStations") or 0)
        total_models = int(corpus.get("totalModels") or 0)
        ad_slots = core_data.get("adSlots") or []

        if priced_stations < min_stations:
            failures.append(
                f"corpus.pricedStations={priced_stations} < --min-stations={min_stations}"
            )
        if total_models < min_models:
            failures.append(
                f"corpus.totalModels={total_models} < --min-models={min_models}"
            )
        if len(ad_slots) < 2:
            failures.append(
                f"len(core.adSlots)={len(ad_slots)} < 2 (ad slots must not be wiped)"
            )

    for file_path in written_files:
        if not file_path.exists():
            failures.append(f"Expected snapshot file missing: {file_path}")
            continue
        size = file_path.stat().st_size
        if size <= 0:
            failures.append(f"Generated snapshot file is empty: {file_path.name}")
        elif size > max_bytes:
            failures.append(
                f"Snapshot file {file_path.name} is {size / (1024 * 1024):.2f} MiB > --max-file-mb={max_file_mb:.2f} MiB"
            )

    if failures:
        raise RuntimeError("Snapshot validation failed:\n  - " + "\n  - ".join(failures))


def build_snapshots(args: argparse.Namespace) -> None:
    ad_slots_path = args.ad_slots.expanduser().resolve()
    out_dir = args.out_dir.expanduser().resolve()

    if not MIGRATIONS_DIR.exists():
        raise FileNotFoundError(f"Missing migrations directory: {MIGRATIONS_DIR}")

    with tempfile.TemporaryDirectory(prefix="rp_snap_") as tmp_dir:
        work_db = Path(tmp_dir) / "snap_work.sqlite"
        prepare_working_db(args.db_path, work_db)

        con = sqlite3.connect(str(work_db))
        con.row_factory = sqlite3.Row
        try:
            print("2. Applying migrations & version-controlled ad_slots...")
            migration_files = sorted(MIGRATIONS_DIR.glob("*.sql"))
            if not migration_files:
                raise FileNotFoundError(f"No migration SQL files found in {MIGRATIONS_DIR}")
            for mig in migration_files:
                apply_sql_file(con, mig)

            sync_ad_slots(con, ad_slots_path)
            con.commit()

            out_dir.mkdir(parents=True, exist_ok=True)
            preserved_market_slugs: list[str] = []
            for old in out_dir.glob("market-*.json"):
                slug_name = old.stem[len("market-") :].strip()
                if slug_name:
                    preserved_market_slugs.append(slug_name)
                old.unlink()
            for old_sq in out_dir.glob("site-quotes-*.json"):
                old_sq.unlink()
            for owned in ("core.json", "stations.json", "models.json"):
                owned_path = out_dir / owned
                if owned_path.exists():
                    owned_path.unlink()

            cur = con.cursor()

            # Meta
            meta_map = {
                r["key"]: r["value"] for r in cur.execute("SELECT key, value FROM meta").fetchall()
            }

            # Corpus stats (single source of truth shared across homepage and admin overview)
            corpus_row = cur.execute(
                """
                SELECT
                  COUNT(*) AS total_indexed,
                  SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 THEN 1 ELSE 0 END) AS active_gateways,
                  SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND (model_count > 0 OR claude_mon IS NOT NULL OR gpt_mon IS NOT NULL OR ds_mon IS NOT NULL) THEN 1 ELSE 0 END) AS priced_stations,
                  SUM(CASE WHEN is_flagged = 0 AND (status = 'gateway' OR (status = 'active' AND COALESCE(model_count, 0) <= 0 AND claude_mon IS NULL AND gpt_mon IS NULL AND ds_mon IS NULL)) THEN 1 ELSE 0 END) AS gateway_only,
                  SUM(CASE WHEN is_flagged = 0 AND (status = 'gateway' OR (status = 'active' AND COALESCE(model_count, 0) <= 0 AND claude_mon IS NULL AND gpt_mon IS NULL AND ds_mon IS NULL)) AND COALESCE(group_count, 0) > 0 THEN 1 ELSE 0 END) AS gateway_with_groups,
                  SUM(CASE WHEN status NOT IN ('active', 'gateway') THEN 1 ELSE 0 END) AS closed_or_hidden,
                  SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 AND verif_level IN ('L2+', 'L4+') THEN 1 ELSE 0 END) AS verified_stations,
                  SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_stations,
                  SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND has_free = 1 THEN 1 ELSE 0 END) AS free_stations
                FROM stations
                """
            ).fetchone()
            anom_row = cur.execute("SELECT COUNT(*) AS cnt FROM quotes WHERE is_anomaly = 1").fetchone()

            # Models (all station_count > 0)
            model_rows = cur.execute(
                """
                SELECT slug, canonical, display_name, family, is_flagship, flagship_order,
                       official_in_cny, official_out_cny, official_cache_cny,
                       station_count, median_monthly_cny, cheapest_monthly_cny,
                       cheapest_domain, recommended_domain
                FROM models
                WHERE station_count > 0
                ORDER BY is_flagship DESC, flagship_order ASC, station_count DESC, canonical ASC
                """
            ).fetchall()

            # Load curated first-party official prices so native-CNY overrides always win over stale USD*FX
            official_reg: dict[str, dict[str, Any]] = {}
            official_cny_fn = None
            try:
                tools_dir = str(REPO_ROOT / "tools")
                if tools_dir not in sys.path:
                    sys.path.insert(0, tools_dir)
                import model_specs as _MS  # type: ignore[import-not-found]
                official_reg = _MS.load_official_prices(REPO_ROOT / "data" / "official-prices.json")
                official_cny_fn = _MS.official_cny
            except Exception:
                official_reg = {}

            fam_counts: dict[str, int] = {}
            models_compact = []
            flagships = []
            for r in model_rows:
                fam = r["family"] or "other"
                fam_counts[fam] = fam_counts.get(fam, 0) + 1
                off_in = r["official_in_cny"]
                off_out = r["official_out_cny"]
                off_cache = r["official_cache_cny"]
                if official_reg and official_cny_fn is not None:
                    spec = (
                        official_reg.get(str(r["slug"] or "").strip().lower())
                        or official_reg.get(str(r["canonical"] or "").strip().lower())
                    )
                    if spec:
                        ov_in, ov_out, ov_cache = official_cny_fn(spec, 6.67)
                        if ov_in is not None:
                            off_in = ov_in
                        if ov_out is not None:
                            off_out = ov_out
                        if ov_cache is not None:
                            off_cache = ov_cache
                models_compact.append(
                    [
                        r["slug"],
                        r["canonical"],
                        r["display_name"],
                        fam,
                        1 if r["is_flagship"] else 0,
                        round_opt(off_in, 4),
                        round_opt(off_out, 4),
                        round_opt(off_cache, 4),
                        int(r["station_count"] or 0),
                        round_opt(r["median_monthly_cny"], 2),
                        round_opt(r["cheapest_monthly_cny"], 2),
                        r["cheapest_domain"] or None,
                        r["recommended_domain"] or None,
                    ]
                )
                if r["is_flagship"] and len(flagships) < 8:
                    flagships.append(
                        {
                            "slug": r["slug"],
                            "canonical": r["canonical"],
                            "displayName": r["display_name"],
                            "family": fam,
                            "stationCount": int(r["station_count"] or 0),
                            "officialInCny": round_opt(off_in, 4),
                            "officialOutCny": round_opt(off_out, 4),
                            "officialCacheCny": round_opt(off_cache, 4),
                            "medianMonthlyCny": round_opt(r["median_monthly_cny"], 2),
                        }
                    )

            families_sorted = sorted(
                [{"id": k, "count": v} for k, v in fam_counts.items()],
                key=lambda x: (-x["count"], x["id"]),
            )
            total_models = len(model_rows)

            # Ad slots
            ad_rows = cur.execute(
                """
                SELECT id, placement, badge, title, subtitle, target_url, station_domain,
                       promo_code, cta_label, accent, priority, is_active, starts_at, ends_at, updated_at
                FROM ad_slots
                WHERE is_active = 1
                ORDER BY priority ASC, id ASC
                """
            ).fetchall()
            ad_slots = [
                {
                    "id": int(r["id"]),
                    "placement": r["placement"],
                    "badge": r["badge"],
                    "title": r["title"],
                    "subtitle": r["subtitle"],
                    "targetUrl": r["target_url"],
                    "stationDomain": r["station_domain"],
                    "promoCode": r["promo_code"],
                    "ctaLabel": r["cta_label"],
                    "accent": r["accent"],
                    "priority": int(r["priority"] or 100),
                    "isActive": bool(r["is_active"]),
                    "startsAt": r["starts_at"],
                    "endsAt": r["ends_at"],
                    "updatedAt": r["updated_at"],
                }
                for r in ad_rows
            ]

            # Price changes (all valid rows, typically ~1,992 rows)
            change_rows = cur.execute(
                """
                SELECT id, station_domain, station_name, model_slug, model_name, change_type,
                       old_in_cny, new_in_cny, pct_delta, occurred_at
                FROM price_changes
                WHERE (COALESCE(old_in_cny, 0) > 0 OR COALESCE(new_in_cny, 0) > 0)
                ORDER BY occurred_at DESC, id DESC
                LIMIT 2500
                """
            ).fetchall()
            changes_compact = [
                [
                    int(r["id"]),
                    r["station_domain"],
                    r["station_name"],
                    r["model_slug"],
                    r["model_name"],
                    r["change_type"],
                    round_opt(r["old_in_cny"], 6),
                    round_opt(r["new_in_cny"], 6),
                    round_opt(r["pct_delta"], 2),
                    r["occurred_at"],
                ]
                for r in change_rows
            ]

            # Governance overrides
            gov_map: dict[str, str] = {}
            try:
                for r in cur.execute(
                    "SELECT domain, brand_cluster FROM station_governance WHERE brand_cluster IS NOT NULL"
                ).fetchall():
                    if r["brand_cluster"]:
                        gov_map[r["domain"]] = r["brand_cluster"]
            except sqlite3.OperationalError:
                pass

            # Reviews aggregates
            rev_map: dict[str, tuple[int, float | None]] = {}
            try:
                for r in cur.execute(
                    "SELECT station_domain, COUNT(*) AS cnt, AVG(rating) AS avg_r FROM reviews GROUP BY station_domain"
                ).fetchall():
                    rev_map[r["station_domain"]] = (int(r["cnt"]), round_opt(r["avg_r"], 2))
            except sqlite3.OperationalError:
                pass

            # Stations: ALL active/verified/flagged + top 800 gateways (by score, traffic_rank)
            st_rows = cur.execute(
                """
                SELECT s.domain, s.name, s.grade, s.score, s.stage, s.status, s.is_flagged, s.flag_reason,
                       s.uptime_30d, s.median_ms, s.p90_ms, s.hb_strip, s.traffic_rank, s.domain_age_days,
                       s.stability_score, s.off_pct, s.cheaper_pct, s.topup_price, s.verif_level,
                       s.verif_tps, s.verif_ttft_ms, s.verif_cache_rate, s.model_count, s.group_count,
                       s.has_free, s.has_web_chat, s.has_caveat_groups, s.has_anthropic, s.cache_coverage,
                       s.claude_mon, s.claude_in, s.claude_out,
                       s.gpt_mon, s.gpt_in, s.gpt_out,
                       s.ds_mon, s.ds_in, s.ds_out,
                       s.dims_compact, s.fetched_at, s.updated_at,
                       d.server_address, d.topup_note
                FROM stations s
                LEFT JOIN station_details d ON d.domain = s.domain
                WHERE (s.status = 'active' AND s.is_flagged = 0)
                   OR s.is_flagged = 1
                   OR s.verif_level IN ('L2+', 'L4+')
                ORDER BY s.score DESC, COALESCE(s.traffic_rank, 99999999) ASC, s.domain ASC
                """
            ).fetchall()

            seen_domains = {r["domain"] for r in st_rows}

            gw_rows = cur.execute(
                """
                SELECT s.domain, s.name, s.grade, s.score, s.stage, s.status, s.is_flagged, s.flag_reason,
                       s.uptime_30d, s.median_ms, s.p90_ms, s.hb_strip, s.traffic_rank, s.domain_age_days,
                       s.stability_score, s.off_pct, s.cheaper_pct, s.topup_price, s.verif_level,
                       s.verif_tps, s.verif_ttft_ms, s.verif_cache_rate, s.model_count, s.group_count,
                       s.has_free, s.has_web_chat, s.has_caveat_groups, s.has_anthropic, s.cache_coverage,
                       s.claude_mon, s.claude_in, s.claude_out,
                       s.gpt_mon, s.gpt_in, s.gpt_out,
                       s.ds_mon, s.ds_in, s.ds_out,
                       s.dims_compact, s.fetched_at, s.updated_at,
                       d.server_address, d.topup_note
                FROM stations s
                LEFT JOIN station_details d ON d.domain = s.domain
                WHERE s.status = 'gateway' AND s.is_flagged = 0
                ORDER BY CASE WHEN COALESCE(s.group_count, 0) > 0 THEN 0 ELSE 1 END ASC,
                         COALESCE(s.group_count, 0) DESC,
                         CASE WHEN s.traffic_rank IS NOT NULL THEN 0 ELSE 1 END ASC,
                         s.score DESC, COALESCE(s.traffic_rank, 99999999) ASC, s.domain ASC
                LIMIT 3200
                """
            ).fetchall()

            all_st_rows = list(st_rows)
            for r in gw_rows:
                if r["domain"] not in seen_domains:
                    seen_domains.add(r["domain"])
                    all_st_rows.append(r)

            # Compact station tuple format (42 elements, documented in v2/apps/worker/src/lib/snapshot.ts)
            stations_compact = []
            domain_to_idx: dict[str, int] = {}
            for idx, r in enumerate(all_st_rows):
                dom = r["domain"]
                domain_to_idx[dom] = idx
                rv = rev_map.get(dom, (0, None))
                flags = (
                    (1 if r["is_flagged"] else 0)
                    | ((1 if r["has_free"] else 0) << 1)
                    | ((1 if r["has_web_chat"] else 0) << 2)
                    | ((1 if r["has_caveat_groups"] else 0) << 3)
                    | ((1 if r["has_anthropic"] else 0) << 4)
                )
                # Compact server_address only if it differs from https://<dom>
                srv = (r["server_address"] or "").strip().rstrip("/")
                if srv.lower() in ("", f"https://{dom}", f"http://{dom}"):
                    srv = ""
                stations_compact.append(
                    [
                        dom,                                    # 0
                        r["name"],                              # 1
                        r["grade"],                             # 2
                        round_opt(r["score"], 2) or 0,          # 3
                        int(r["stage"] or 1),                   # 4
                        r["status"],                            # 5
                        flags,                                  # 6 bitmask: flagged|free|web|caveat|anthropic
                        r["flag_reason"] or "",                 # 7
                        round_opt(r["uptime_30d"], 2),          # 8
                        int(r["median_ms"]) if r["median_ms"] is not None else None,  # 9
                        int(r["p90_ms"]) if r["p90_ms"] is not None else None,        # 10
                        r["hb_strip"] or "............",        # 11
                        int(r["traffic_rank"]) if r["traffic_rank"] is not None else None,      # 12
                        int(r["domain_age_days"]) if r["domain_age_days"] is not None else None,# 13
                        int(r["stability_score"] if r["stability_score"] is not None else 100), # 14
                        round_opt(r["off_pct"], 2),             # 15
                        round_opt(r["cheaper_pct"], 2),         # 16
                        round_opt(r["topup_price"], 3),         # 17
                        r["verif_level"] or "L0",               # 18
                        round_opt(r["verif_tps"], 2),           # 19
                        int(r["verif_ttft_ms"]) if r["verif_ttft_ms"] is not None else None,    # 20
                        round_opt(r["verif_cache_rate"], 4),    # 21
                        int(r["model_count"] or 0),             # 22
                        int(r["group_count"] if r["group_count"] is not None else (0 if r["status"] != "active" else 1)),  # 23
                        int(r["cache_coverage"]) if r["cache_coverage"] is not None else None,  # 24
                        round_opt(r["claude_mon"], 2),          # 25
                        round_opt(r["claude_in"], 4),           # 26
                        round_opt(r["claude_out"], 4),          # 27
                        round_opt(r["gpt_mon"], 2),             # 28
                        round_opt(r["gpt_in"], 4),              # 29
                        round_opt(r["gpt_out"], 4),             # 30
                        round_opt(r["ds_mon"], 2),              # 31
                        round_opt(r["ds_in"], 4),               # 32
                        round_opt(r["ds_out"], 4),              # 33
                        r["dims_compact"] or "50,50,50,50,50,50,50",  # 34
                        r["fetched_at"] or "",                  # 35
                        r["updated_at"] or "",                  # 36
                        gov_map.get(dom, ""),                   # 37 brand_cluster override
                        rv[0],                                  # 38 review_count
                        rv[1],                                  # 39 review_avg
                        srv,                                    # 40 custom server_address (if != https://dom)
                        (r["topup_note"] or "")[:120],          # 41 topup_note
                    ]
                )

            # Top verifications map (for /sites/:domain fallback)
            verif_rows = cur.execute(
                """
                SELECT station_domain, tier, verdict, model_slug, uptime_24h, ttft_ms, tps,
                       cache_hit_rate, iq_passed, iq_total, source_name, summary, proof_url, verified_at
                FROM verifications
                ORDER BY verified_at DESC
                """
            ).fetchall()
            verifs_by_dom: dict[str, list] = {}
            for r in verif_rows:
                d = r["station_domain"]
                lst = verifs_by_dom.setdefault(d, [])
                if len(lst) >= 6:
                    continue
                lst.append(
                    [
                        r["tier"],
                        r["verdict"],
                        r["model_slug"],
                        round_opt(r["uptime_24h"], 2),
                        int(r["ttft_ms"]) if r["ttft_ms"] is not None else None,
                        round_opt(r["tps"], 2),
                        round_opt(r["cache_hit_rate"], 4),
                        int(r["iq_passed"]) if r["iq_passed"] is not None else None,
                        int(r["iq_total"]) if r["iq_total"] is not None else None,
                        r["source_name"],
                        r["summary"] or None,
                        r["proof_url"] or None,
                        r["verified_at"],
                    ]
                )

            print("\n3. Writing internal snapshot files...")
            total_bytes = 0
            written_files: list[Path] = []

            core_payload = {
                "schema": 1,
                "dataVersion": meta_map.get("data_version", "snap-v1"),
                "updatedAt": meta_map.get("last_ingest_at", ""),
                "corpus": {
                    "totalIndexed": int(corpus_row["total_indexed"] or 0),
                    "activeGateways": int(corpus_row["active_gateways"] or 0),
                    "pricedStations": int(corpus_row["priced_stations"] or 0),
                    "gatewayOnly": int(corpus_row["gateway_only"] or 0),
                    "gatewayWithGroups": int(corpus_row["gateway_with_groups"] or 0),
                    "closedStations": int(corpus_row["closed_or_hidden"] or 0),
                    "totalModels": total_models,
                    "verifiedStations": int(corpus_row["verified_stations"] or 0),
                    "flaggedStations": int(corpus_row["flagged_stations"] or 0),
                    "freeStations": int(corpus_row["free_stations"] or 0),
                    "anomalyQuotes": int(anom_row["cnt"] or 0) if anom_row else 0,
                },
                "flagships": flagships,
                "families": families_sorted,
                "adSlots": ad_slots,
                "changes": changes_compact,
                "verifications": verifs_by_dom,
            }

            core_path = out_dir / "core.json"
            stations_path = out_dir / "stations.json"
            models_path = out_dir / "models.json"
            total_bytes += write_json(core_path, core_payload)
            written_files.append(core_path)
            total_bytes += write_json(stations_path, {"schema": 1, "rows": stations_compact})
            written_files.append(stations_path)
            total_bytes += write_json(models_path, {"schema": 1, "rows": models_compact})
            written_files.append(models_path)

            # Market quote snapshots for flagship + hot/procurement models
            # Lane enum: 0=standard, 1=caveat, 2=welfare; Kind enum: 0=token, 1=call
            lane_id = {"standard": 0, "caveat": 1, "welfare": 2}
            kind_id = {"token": 0, "call": 1}

            available_model_slugs = {r["slug"] for r in model_rows}
            extra_hot_slugs = [
                "deepseek-v4.1-flash-1214",
                "gemini-4-argon",
                "gpt-6.3-astra",
                "gpt-6.2-astra",
                "claude-fable-5-2",
                "claude-haiku-5-5",
                "qwen4-max",
                "qwen3.8-max",
                "qwen3.8-flash",
                "qwen-image-3.0",
                "seedream-5.5",
                "doubao-seedream-5-5-261028",
            ]
            # Always include all canonical procurement track slugs so clean CI runs never drop them
            try:
                if str(REPO_ROOT / "tools") not in sys.path:
                    sys.path.insert(0, str(REPO_ROOT / "tools"))
                import build_procurement_catalog as _bpc  # noqa: E402
                for _td in getattr(_bpc, "TRACK_DEFS", []):
                    _ms = str(_td.get("modelSlug") or "").strip()
                    if _ms and _ms not in extra_hot_slugs:
                        extra_hot_slugs.append(_ms)
            except Exception as _bpc_err:
                print(f"  [warn] unable to load procurement track slugs (non-fatal): {_bpc_err}")
            market_slugs_ordered: list[str] = []
            seen_mslugs: set[str] = set()
            for slug_cand in (
                [f["slug"] for f in flagships]
                + extra_hot_slugs
                + sorted(preserved_market_slugs)
            ):
                if slug_cand in available_model_slugs and slug_cand not in seen_mslugs:
                    seen_mslugs.add(slug_cand)
                    market_slugs_ordered.append(slug_cand)

            for slug in market_slugs_ordered:
                q_rows = cur.execute(
                    """
                    SELECT q.station_domain, q.group_name, q.group_ratio, q.lane, q.kind,
                           q.input_cny, q.output_cny, q.cache_cny, q.call_cny,
                           q.monthly_cny, q.savings_pct, q.is_free
                    FROM quotes q
                    JOIN stations s ON s.domain = q.station_domain
                    WHERE q.model_slug = ? AND q.is_anomaly = 0
                      AND s.status = 'active' AND s.is_flagged = 0
                    ORDER BY q.station_domain ASC, COALESCE(q.monthly_cny, q.call_cny, q.input_cny, 999999) ASC
                    """,
                    (slug,),
                ).fetchall()
                compact_q = []
                for r in q_rows:
                    s_idx = domain_to_idx.get(r["station_domain"])
                    if s_idx is None:
                        continue
                    _gr_m = round_opt(r["group_ratio"], 4)
                    compact_q.append(
                        [
                            s_idx,                                  # 0 station index into stations.json
                            r["group_name"] or "default",           # 1
                            _gr_m if _gr_m is not None else 1.0,    # 2
                            lane_id.get(r["lane"] or "standard", 0),# 3
                            kind_id.get(r["kind"] or "token", 0),   # 4
                            round_opt(r["input_cny"], 4),           # 5
                            round_opt(r["output_cny"], 4),          # 6
                            round_opt(r["cache_cny"], 4),           # 7
                            round_opt(r["call_cny"], 4),            # 8
                            round_opt(r["monthly_cny"], 2),         # 9
                            round_opt(r["savings_pct"], 1),         # 10
                            1 if r["is_free"] else 0,               # 11
                        ]
                    )
                mq_path = out_dir / f"market-{slug}.json"
                total_bytes += write_json(mq_path, {"schema": 1, "slug": slug, "rows": compact_q})
                written_files.append(mq_path)

            # Per-station full quote shards (32 deterministic FNV-1a shards, capped at 500 rows/station)
            slug_to_model_idx = {row[0]: idx for idx, row in enumerate(models_compact)}
            domain_lower_set = {d.strip().lower() for d in domain_to_idx}
            site_quote_shards: list[dict[str, list[list[Any]]]] = [
                {} for _ in range(SITE_QUOTES_SHARD_COUNT)
            ]
            site_q_cursor = cur.execute(
                """
                SELECT q.station_domain, q.model_slug, q.group_name, q.group_ratio, q.lane, q.kind,
                       q.input_cny, q.output_cny, q.cache_cny, q.call_cny,
                       q.monthly_cny, q.savings_pct, q.is_free
                FROM quotes q
                JOIN models m ON m.slug = q.model_slug
                WHERE q.is_anomaly = 0
                ORDER BY q.station_domain ASC,
                         m.is_flagship DESC,
                         m.flagship_order ASC,
                         m.station_count DESC,
                         COALESCE(q.monthly_cny, q.call_cny, q.input_cny, 999999) ASC,
                         q.group_name ASC
                """
            )
            for r in site_q_cursor:
                dom_raw = str(r["station_domain"] or "").strip()
                dom_lower = dom_raw.lower()
                if dom_raw not in domain_to_idx and dom_lower not in domain_lower_set:
                    continue
                m_idx = slug_to_model_idx.get(r["model_slug"])
                if m_idx is None:
                    continue
                shard_idx = _fnv1a32(dom_lower) & (SITE_QUOTES_SHARD_COUNT - 1)
                bucket = site_quote_shards[shard_idx]
                dom_rows = bucket.get(dom_lower)
                if dom_rows is None:
                    dom_rows = []
                    bucket[dom_lower] = dom_rows
                if len(dom_rows) >= MAX_QUOTES_PER_STATION:
                    continue
                _gr_s = round_opt(r["group_ratio"], 4)
                dom_rows.append(
                    [
                        m_idx,                                  # 0 model index into models.json
                        r["group_name"] or "default",           # 1
                        _gr_s if _gr_s is not None else 1.0,    # 2
                        lane_id.get(r["lane"] or "standard", 0),# 3
                        kind_id.get(r["kind"] or "token", 0),   # 4
                        round_opt(r["input_cny"], 4),           # 5
                        round_opt(r["output_cny"], 4),          # 6
                        round_opt(r["cache_cny"], 4),           # 7
                        round_opt(r["call_cny"], 4),            # 8
                        round_opt(r["monthly_cny"], 2),         # 9
                        round_opt(r["savings_pct"], 1),         # 10
                        1 if r["is_free"] else 0,               # 11
                    ]
                )

            total_sq_stations = 0
            total_sq_rows = 0
            for shard_idx in range(SITE_QUOTES_SHARD_COUNT):
                shard_hex = f"{shard_idx:02x}"
                by_domain = site_quote_shards[shard_idx]
                total_sq_stations += len(by_domain)
                total_sq_rows += sum(len(rows) for rows in by_domain.values())
                sq_path = out_dir / f"site-quotes-{shard_hex}.json"
                total_bytes += write_json(
                    sq_path,
                    {"schema": 1, "shard": shard_hex, "byDomain": by_domain},
                )
                written_files.append(sq_path)
            print(
                f"  [site-quotes] wrote {SITE_QUOTES_SHARD_COUNT} shards: "
                f"{total_sq_rows:,} quotes across {total_sq_stations:,} station(s)"
            )
            if not getattr(args, "skip_charity", False):
                charity_path, charity_bytes, _ = build_charity_proof(out_dir)
                total_bytes += charity_bytes
                written_files.append(charity_path)
        finally:
            con.close()

    print("\n4. Running circuit-breaker snapshot validations...")
    validate_snapshots(
        out_dir,
        written_files,
        min_stations=args.min_stations,
        min_models=args.min_models,
        max_file_mb=args.max_file_mb,
    )

    print("\n5. Bundling internal station screenshots...")
    shot_stations, shot_files = bundle_internal_shots(out_dir)

    if not getattr(args, "skip_procurement", False):
        proc_builder = REPO_ROOT / "tools" / "build_procurement_catalog.py"
        if proc_builder.exists():
            print("\n6. Incrementally refreshing procurement-catalog.json...")
            try:
                subprocess.run(
                    [sys.executable, "-B", str(proc_builder), "--compile-only"],
                    cwd=str(REPO_ROOT),
                    check=True,
                )
            except Exception as _pe:
                print(f"  [warn] incremental procurement refresh failed (non-fatal): {_pe}")

    analytics_builder = REPO_ROOT / "v2" / "scripts" / "build_analytics_snapshot.py"
    if analytics_builder.exists() and not getattr(args, "skip_analytics", False):
        print("\n7. Refreshing control-panel analytics-atlas.json...")
        try:
            subprocess.run(
                [sys.executable, "-B", str(analytics_builder), "--snap-dir", str(out_dir)],
                cwd=str(REPO_ROOT),
                check=True,
            )
        except Exception as _ae:
            print(f"  [warn] analytics-atlas refresh failed (non-fatal): {_ae}")

    print(f"\nDONE! Total snapshot bundle: {total_bytes:,} bytes ({total_bytes / (1024 * 1024):.2f} MB)")
    print("Corpus:", core_payload["corpus"])
    print("Flagships:", [f["slug"] for f in flagships])
    print("Stations indexed in snapshot:", len(stations_compact))
    print("Models indexed in snapshot:", len(models_compact))
    print("Ads in snapshot:", [(a["placement"], a["title"], a["targetUrl"]) for a in ad_slots])
    print(f"Internal shots bundled: {shot_files} file(s) across {shot_stations} station(s)")


def main() -> None:
    args = parse_args()
    try:
        if args.charity_only:
            out_dir = args.out_dir.expanduser().resolve()
            build_charity_proof(out_dir)
            return
        build_snapshots(args)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
