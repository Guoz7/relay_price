#!/usr/bin/env python3
"""Standardized data-factory pipeline runner, manifest and non-regression gates.

Stages (canonical order):

- external:     tools/verifications.py sync-external
                -> optional tools/harvest_external_monitors.py (when present)
                -> tools/verifications.py reduce
- benchmarks:   tools/model_benchmarks.py (outer anti-regression circuit breaker)
- model-traffic:tools/build_model_traffic.py --skip-raw-scan (when present)
- evidence:     v2/scripts/build_model_evidence.py
- gate:         five hard quality gates (scale, traffic coverage, snapshot size,
                secret leak scan, PSL domain hygiene)

`--skip-network` keeps only offline rebuilds (`verifications.py reduce`,
`build_model_traffic.py`, `build_model_evidence.py`) and the gate stage.
The emitted `pipeline-manifest.json` is validated with
`collect_postlogin_telemetry.checked_json` before writing and contains no
absolute host paths, e-mail addresses or credentials.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence

ROOT = Path(__file__).resolve().parents[1]
TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import collect_postlogin_telemetry as CPT  # noqa: E402
import psl as PSL  # noqa: E402

SCHEMA = "pipeline_manifest_v1"
STAGE_ORDER = ("external", "benchmarks", "model-traffic", "evidence", "gate")
MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024  # hard red line (< 16 MiB; 4 MiB below Pages 20 MiB)
MODEL_TRAFFIC_MIN_MODELS = 150

# Item 1 of the gate stage: core scale non-regression floors.
# The three camelCase evidence counts are active evidence-library coverage in
# `evidence-stations.json` (tuple slots 0/27/28), not just raw input rows.
# Calibrated for GitHub Actions US runners where mirror folding (~1.8k mirrors)
# and flagged-station exclusion (~650+ fake/suspect) yield ~7.4k priced stations
# and ~7.6k+ overallStability from a healthy ~10.4k-ok crawl.
CORE_SCALE_FLOORS: dict[str, int] = {
    "pricedStations": 6500,
    "evidenceStationsTotal": 7000,
    "minTopup": 900,
    "signupBonus": 1000,
    "overallStability": 6500,
    "publicTelemetry": 5000,
    "verifiedStations": 900,
    "aaOpenWeights": 10,
}

# Per-substep default timeouts (seconds); tests pass fast fake scripts.
DEFAULT_TIMEOUTS: dict[str, int] = {
    "external_sync": 900,
    "external_harvest": 900,
    "external_reduce": 300,
    "benchmarks": 900,
    "model_traffic": 300,
    "evidence": 900,
}

_MAX_DETAIL_LEN = 400
_GUARD_NAMES = (
    "core_scale_non_regression",
    "model_traffic_coverage",
    "snapshot_size_redline",
    "secret_leak_scan",
    "psl_domain_hygiene",
)


# ---------------------------------------------------------------------------
# generic helpers
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def snap_dir(root: Path) -> Path:
    return Path(root) / "v2" / "apps" / "web" / "public" / "_internal_snap"


def _safe_name(name: Any) -> str:
    text = str(name or "")
    return text if re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", text) else "<file>"


def _public_text(text: Any, max_len: int = _MAX_DETAIL_LEN) -> str:
    """One-line public-safe text: no newlines, no SECRET_RE matches, bounded length."""
    value = re.sub(r"[\r\n\t]+", " ", str(text if text is not None else "")).strip()
    if CPT.SECRET_RE.search(value):
        return "details redacted"
    if len(value) > max_len:
        value = value[: max_len - 3].rstrip() + "..."
    if CPT.SECRET_RE.search(value):
        return "details redacted"
    return value


def _to_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    if isinstance(value, str) and re.fullmatch(r"-?\d{1,15}", value.strip()):
        return int(value.strip())
    return None


def _dig(obj: Any, *keys: str) -> Any:
    cur = obj
    for key in keys:
        if not isinstance(cur, dict) or key not in cur:
            return None
        cur = cur[key]
    return cur


def _load_json(path: Path) -> tuple[Any, str | None]:
    """Return (document, error) where error is a short public-safe code."""
    try:
        return json.loads(Path(path).read_text(encoding="utf-8")), None
    except FileNotFoundError:
        return None, "missing"
    except json.JSONDecodeError:
        return None, "invalid JSON"
    except UnicodeDecodeError:
        return None, "invalid encoding"
    except OSError:
        return None, "unreadable"


def _read_bytes(path: Path) -> bytes | None:
    try:
        return Path(path).read_bytes()
    except OSError:
        return None


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _atomic_write_text(path: Path, text: str) -> None:
    _atomic_write_bytes(Path(path), text.encode("utf-8"))


def _rel(root: Path, path: Path) -> str:
    try:
        return Path(path).relative_to(Path(root)).as_posix()
    except ValueError:
        return _safe_name(Path(path).name)


def _guard(name: str, passed: bool, detail: str) -> dict[str, Any]:
    return {"name": name, "passed": bool(passed), "detail": _public_text(detail, _MAX_DETAIL_LEN)}


def _slot(value: Any, index: int) -> Any:
    if isinstance(value, list) and len(value) > index:
        return value[index]
    return None


# ---------------------------------------------------------------------------
# metric readers (missing/invalid -> None; never fabricated as numeric zero)
# ---------------------------------------------------------------------------


def _core_metric(root: Path) -> tuple[int | None, str | None]:
    doc, err = _load_json(snap_dir(root) / "core.json")
    if err:
        return None, None
    if not isinstance(doc, dict):
        return None, None
    value = _to_int(_dig(doc, "corpus", "pricedStations"))
    updated = doc.get("updatedAt")
    return value, updated if isinstance(updated, str) else None


def _evidence_metrics(root: Path) -> dict[str, int | None]:
    doc, err = _load_json(snap_dir(root) / "evidence-stations.json")
    out: dict[str, int | None] = {
        "total": None,
        "min_topup": None,
        "signup_bonus": None,
        "overall_stability": None,
    }
    if err or not isinstance(doc, dict) or not isinstance(doc.get("s"), dict):
        return out
    rows = doc["s"]
    out["total"] = len(rows)
    out["min_topup"] = sum(1 for row in rows.values() if _slot(row, 0) is not None)
    out["signup_bonus"] = sum(1 for row in rows.values() if _slot(row, 27) is not None)
    out["overall_stability"] = sum(1 for row in rows.values() if _slot(row, 28) is not None)
    return out


def _facts_stations_count(doc: Any, stats_key: str | None = None) -> int | None:
    if not isinstance(doc, dict):
        return None
    if stats_key:
        value = _to_int(_dig(doc, "stats", stats_key))
        if value is not None:
            return value
    stations = doc.get("stations")
    if isinstance(stations, dict):
        return len(stations)
    return None


def _signup_bonus_metric(root: Path) -> tuple[int | None, str | None]:
    doc, err = _load_json(Path(root) / "data" / "ops" / "signup-bonus-facts.json")
    if err:
        return None, None
    count = _facts_stations_count(doc, "total_stations")
    updated = doc.get("generated_at") if isinstance(doc, dict) else None
    return count, updated if isinstance(updated, str) else None


def _public_telemetry_metric(root: Path) -> tuple[int | None, str | None]:
    snap_doc, snap_err = _load_json(snap_dir(root) / "public-telemetry.json")
    if not snap_err and isinstance(snap_doc, dict):
        count = _to_int(snap_doc.get("count"))
        if count is None and isinstance(snap_doc.get("byDomain"), dict):
            count = len(snap_doc["byDomain"])
        if count is not None:
            updated = snap_doc.get("generatedAt")
            return count, updated if isinstance(updated, str) else None
    facts_doc, facts_err = _load_json(Path(root) / "data" / "ops" / "public-telemetry-facts.json")
    if facts_err or not isinstance(facts_doc, dict):
        return None, None
    count = _to_int(facts_doc.get("count"))
    if count is None and isinstance(facts_doc.get("byDomain"), dict):
        count = len(facts_doc["byDomain"])
    updated = facts_doc.get("generatedAt") or facts_doc.get("generated_at")
    return count, updated if isinstance(updated, str) else None


def _overall_stability_metric(root: Path) -> tuple[int | None, str | None]:
    doc, err = _load_json(Path(root) / "data" / "ops" / "overall-stability-facts.json")
    if err:
        return None, None
    count = _facts_stations_count(doc, "total_stations")
    updated = doc.get("generated_at") if isinstance(doc, dict) else None
    return count, updated if isinstance(updated, str) else None


def _postlogin_l1_l2_metric(root: Path) -> tuple[int | None, str | None]:
    doc, err = _load_json(Path(root) / "data" / "ops" / "postlogin-l1-l2-facts.json")
    if err:
        return None, None
    count = _facts_stations_count(doc, "total")
    updated = doc.get("generated_at") if isinstance(doc, dict) else None
    return count, updated if isinstance(updated, str) else None


def _verifications_metric(root: Path) -> tuple[int | None, str | None]:
    doc, err = _load_json(Path(root) / "data" / "verifications" / "latest.json")
    if err or not isinstance(doc, dict):
        return None, None
    count = _to_int(doc.get("verified_stations"))
    if count is None and isinstance(doc.get("stations"), dict):
        count = len(doc["stations"])
    updated = doc.get("reduced_at")
    return count, updated if isinstance(updated, str) else None


def _status_pages_metric(root: Path) -> tuple[int | None, str | None]:
    doc, err = _load_json(Path(root) / "data" / "status-pages.json")
    if err:
        return None, None
    count = _to_int(doc.get("station_count")) if isinstance(doc, dict) else None
    if count is None and isinstance(doc, dict) and isinstance(doc.get("stations"), dict):
        count = len(doc["stations"])
    updated = doc.get("generated_at") if isinstance(doc, dict) else None
    return count, updated if isinstance(updated, str) else None


def _model_traffic_metric(root: Path) -> tuple[int | None, str | None, str | None]:
    path = snap_dir(root) / "model-traffic.json"
    if not path.exists():
        return None, None, "missing"
    doc, err = _load_json(path)
    if err:
        return None, None, err
    if not isinstance(doc, dict):
        return None, None, "invalid JSON"
    total = _to_int(_dig(doc, "stats", "totalModels"))
    if total is None:
        total = _to_int(doc.get("totalModels"))
    if total is None:
        return None, None, "totalModels missing"
    updated = doc.get("generatedAt")
    return total, updated if isinstance(updated, str) else None, None


def _benchmark_counts(root: Path) -> tuple[dict[str, Any] | None, str | None]:
    doc, err = _load_json(Path(root) / "data" / "model-benchmarks.json")
    if err:
        return None, err
    if not isinstance(doc, dict):
        return None, "invalid JSON"
    counts = doc.get("counts")
    if not isinstance(counts, dict):
        return None, "counts missing"
    return counts, None


def _aa_open_weights_metric(root: Path) -> int | None:
    counts, _err = _benchmark_counts(root)
    return _to_int(counts.get("aa_open_weights")) if counts else None


# ---------------------------------------------------------------------------
# gate 1-5
# ---------------------------------------------------------------------------


def gate_core_scale(root: Path) -> dict[str, Any]:
    root = Path(root)
    priced, _ = _core_metric(root)
    ev = _evidence_metrics(root)
    telemetry, _ = _public_telemetry_metric(root)
    verified, _ = _verifications_metric(root)
    aa_open = _aa_open_weights_metric(root)

    checks: list[tuple[str, int | None, int]] = [
        ("pricedStations", priced, CORE_SCALE_FLOORS["pricedStations"]),
        ("evidenceStationsTotal", ev["total"], CORE_SCALE_FLOORS["evidenceStationsTotal"]),
        ("minTopup", ev["min_topup"], CORE_SCALE_FLOORS["minTopup"]),
        ("signupBonus", ev["signup_bonus"], CORE_SCALE_FLOORS["signupBonus"]),
        ("overallStability", ev["overall_stability"], CORE_SCALE_FLOORS["overallStability"]),
        ("publicTelemetry", telemetry, CORE_SCALE_FLOORS["publicTelemetry"]),
        ("verifiedStations", verified, CORE_SCALE_FLOORS["verifiedStations"]),
        ("aaOpenWeights", aa_open, CORE_SCALE_FLOORS["aaOpenWeights"]),
    ]
    failures: list[str] = []
    parts: list[str] = []
    for name, actual, floor in checks:
        shown = "missing" if actual is None else str(actual)
        if actual is None:
            failures.append(f"{name}={shown}<{floor}")
        elif actual < floor:
            failures.append(f"{name}={shown}<{floor}")
        parts.append(f"{name}={shown}/{floor}")
    passed = not failures
    if passed:
        detail = "all thresholds met: " + "; ".join(parts)
    else:
        detail = "degraded: " + ", ".join(failures) + " | " + "; ".join(parts)
    return _guard("core_scale_non_regression", passed, detail)


def gate_model_traffic(root: Path) -> dict[str, Any]:
    total, _updated, err = _model_traffic_metric(Path(root))
    if err == "missing":
        return _guard(
            "model_traffic_coverage",
            True,
            "v2/apps/web/public/_internal_snap/model-traffic.json absent; coverage check skipped",
        )
    if err:
        return _guard("model_traffic_coverage", False, f"model-traffic.json {err}")
    floor = MODEL_TRAFFIC_MIN_MODELS
    passed = total is not None and total >= floor
    detail = f"totalModels={total if total is not None else 'missing'}/{floor}"
    if not passed:
        detail = "degraded: " + detail
    return _guard("model_traffic_coverage", passed, detail)


def gate_snapshot_sizes(root: Path) -> dict[str, Any]:
    directory = snap_dir(Path(root))
    if not directory.is_dir():
        return _guard(
            "snapshot_size_redline",
            False,
            "v2/apps/web/public/_internal_snap directory missing",
        )
    files = sorted(p for p in directory.iterdir() if p.is_file() and p.suffix.lower() == ".json")
    if not files:
        return _guard("snapshot_size_redline", False, "snapshot directory has no JSON files")
    oversized: list[str] = []
    max_name = ""
    max_size = 0
    for path in files:
        try:
            size = path.stat().st_size
        except OSError:
            return _guard("snapshot_size_redline", False, f"unreadable snapshot {_safe_name(path.name)}")
        name = _safe_name(path.name)
        if size > max_size:
            max_size = size
            max_name = name
        if size >= MAX_SNAPSHOT_BYTES:
            oversized.append(f"{name}={size}B")
    base = (
        f"files={len(files)} max={max_name or '<none>'}:{max_size}B "
        f"limit={MAX_SNAPSHOT_BYTES}B"
    )
    if oversized:
        detail = f"over limit: " + ", ".join(oversized[:5]) + " | " + base
        return _guard("snapshot_size_redline", False, detail)
    return _guard("snapshot_size_redline", True, base)


def gate_secret_scan(root: Path) -> dict[str, Any]:
    root = Path(root)
    ops_dir = root / "data" / "ops"
    targets: list[Path] = []
    if ops_dir.is_dir():
        targets.extend(sorted(p for p in ops_dir.glob("*-facts.json") if p.is_file()))
    required_rels = ("data/postlogin-l1.json", "data/verifications/events.jsonl")
    missing: list[str] = []
    for rel in required_rels:
        path = root / rel
        if path.is_file():
            targets.append(path)
        else:
            missing.append(rel)
    if not targets:
        return _guard(
            "secret_leak_scan",
            False,
            "no scannable files found (data/ops/*-facts.json, data/postlogin-l1.json, "
            "data/verifications/events.jsonl)",
        )
    scanned = 0
    total_hits = 0
    hit_files: list[str] = []
    unreadable: list[str] = []
    for path in targets:
        rel = _rel(root, path)
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            unreadable.append(rel)
            continue
        scanned += 1
        hits = len(CPT.SECRET_RE.findall(text))
        if hits:
            total_hits += hits
            hit_files.append(f"{rel}:{hits}")
    passed = total_hits == 0 and not unreadable
    parts = [f"scanned={scanned}", f"files={len(targets)}", f"hits={total_hits}"]
    if hit_files:
        parts.append("leaked=" + ",".join(hit_files))
    if unreadable:
        parts.append("unreadable=" + ",".join(unreadable))
    if missing:
        parts.append(f"missingRequired={len(missing)}")
    detail = ("FAILED " if not passed else "") + " ".join(parts)
    return _guard("secret_leak_scan", passed, detail)


def gate_psl_hygiene(root: Path) -> dict[str, Any]:
    path = Path(root) / "data" / "intel.json"
    doc, err = _load_json(path)
    if err:
        return _guard("psl_domain_hygiene", False, f"data/intel.json {err}")
    if not isinstance(doc, dict):
        return _guard("psl_domain_hygiene", False, "data/intel.json is not an object")
    try:
        clean = PSL.sanitize_intel(doc)
    except Exception:  # noqa: BLE001 - fail closed, never crash the gate stage
        return _guard("psl_domain_hygiene", False, "PSL sanitize_intel failed")
    removed = sorted(set(doc) - set(clean))
    changed = sorted(d for d in clean if clean[d] != doc.get(d))
    polluted = len(removed) + len(changed)
    base = f"domains={len(doc)} polluted={polluted} removed={len(removed)} changed={len(changed)}"
    if polluted:
        samples = (removed + changed)[:5]
        detail = "FAILED shared-domain pollution: " + base + " sample=" + ",".join(samples)
        return _guard("psl_domain_hygiene", False, detail)
    return _guard("psl_domain_hygiene", True, base)


def run_gates(root: Path) -> list[dict[str, Any]]:
    """Run the five hard gates in fixed order; guard exceptions fail closed."""
    funcs: tuple[Callable[[Path], dict[str, Any]], ...] = (
        gate_core_scale,
        gate_model_traffic,
        gate_snapshot_sizes,
        gate_secret_scan,
        gate_psl_hygiene,
    )
    guards: list[dict[str, Any]] = []
    for func, expected_name in zip(funcs, _GUARD_NAMES):
        try:
            guards.append(func(Path(root)))
        except Exception as exc:  # noqa: BLE001 - a gate must never abort the whole manifest
            guards.append(_guard(expected_name, False, f"guard error: {type(exc).__name__}"))
    return guards


# ---------------------------------------------------------------------------
# manifest datasets
# ---------------------------------------------------------------------------


def _dataset_status(value: int | None, floor: int | None = None) -> str:
    if value is None:
        return "missing"
    if floor is not None and value < floor:
        return "degraded"
    return "ok"


def _dataset(key: str, label: str, count: int | None, updated_at: str | None, floor: int | None) -> dict[str, Any]:
    return {
        "key": key,
        "label": label,
        "count": int(count) if count is not None else 0,
        "updatedAt": updated_at if isinstance(updated_at, str) else None,
        "status": _dataset_status(count, floor),
    }


def collect_datasets(root: Path) -> list[dict[str, Any]]:
    root = Path(root)
    priced, priced_at = _core_metric(root)
    signup, signup_at = _signup_bonus_metric(root)
    telemetry, telemetry_at = _public_telemetry_metric(root)
    stability, stability_at = _overall_stability_metric(root)
    postlogin, postlogin_at = _postlogin_l1_l2_metric(root)
    verifications, verifications_at = _verifications_metric(root)
    status_pages, status_pages_at = _status_pages_metric(root)
    traffic, traffic_at, _traffic_err = _model_traffic_metric(root)

    return [
        _dataset("priced_stations", "活跃比价站点", priced, priced_at, CORE_SCALE_FLOORS["pricedStations"]),
        _dataset("signup_bonus", "注册赠金与签到", signup, signup_at, CORE_SCALE_FLOORS["signupBonus"]),
        _dataset("public_telemetry", "站点与模型公开流量", telemetry, telemetry_at, CORE_SCALE_FLOORS["publicTelemetry"]),
        _dataset("overall_stability", "全站整体稳定性", stability, stability_at, CORE_SCALE_FLOORS["overallStability"]),
        _dataset("postlogin_l1_l2", "登录态起充与实测目录", postlogin, postlogin_at, None),
        _dataset("verifications", "验真与流式实测", verifications, verifications_at, CORE_SCALE_FLOORS["verifiedStations"]),
        _dataset("status_pages", "独立公开状态页", status_pages, status_pages_at, None),
        _dataset("model_traffic", "全网与中转模型热度", traffic, traffic_at, MODEL_TRAFFIC_MIN_MODELS),
    ]


# ---------------------------------------------------------------------------
# subprocess + stage execution
# ---------------------------------------------------------------------------


def _run_cmd(cmd: Sequence[str], root: Path, timeout: float) -> dict[str, Any]:
    env = os.environ.copy()
    env.setdefault("PYTHONIOENCODING", "utf-8")
    try:
        proc = subprocess.run(
            list(cmd),
            cwd=str(root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            env=env,
        )
        return {"ok": proc.returncode == 0, "code": proc.returncode, "timeout": False}
    except subprocess.TimeoutExpired:
        return {"ok": False, "code": None, "timeout": True}
    except FileNotFoundError:
        return {"ok": False, "code": None, "timeout": False, "missing": True}
    except OSError:
        return {"ok": False, "code": None, "timeout": False, "spawn_error": True}


def _stage_record(name: str, status: str, started: float, note: str) -> dict[str, Any]:
    return {
        "name": name,
        "status": status,
        "durationSec": round(max(0.0, time.monotonic() - started), 3),
        "note": _public_text(note, 240),
    }


def _result_note(label: str, result: dict[str, Any]) -> str:
    if result.get("ok"):
        return f"{label}=ok"
    if result.get("timeout"):
        return f"{label}=timeout"
    if result.get("missing"):
        return f"{label}=missing-command"
    if result.get("spawn_error"):
        return f"{label}=spawn-error"
    code = result.get("code")
    return f"{label}=failed(exit={code})"


def _execute_external(root: Path, skip_network: bool, py: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    started = time.monotonic()
    root = Path(root)
    verifications = root / "tools" / "verifications.py"
    harvest = root / "tools" / "harvest_external_monitors.py"
    parts: list[str] = []
    ran = 0
    failed = False

    def run_substep(label: str, cmd: list[str], timeout: float) -> None:
        nonlocal ran, failed
        ran += 1
        result = _run_cmd(cmd, root, timeout)
        parts.append(_result_note(label, result))
        if not result.get("ok"):
            failed = True

    if skip_network:
        parts.append("network skipped")
    else:
        if verifications.is_file():
            run_substep(
                "sync-external",
                [py, str(verifications), "sync-external"],
                float(DEFAULT_TIMEOUTS["external_sync"]),
            )
        else:
            parts.append("sync-external=script-absent")
        if harvest.is_file():
            run_substep(
                "harvest_external_monitors",
                [py, str(harvest)],
                float(DEFAULT_TIMEOUTS["external_harvest"]),
            )
        else:
            parts.append("harvest_external_monitors=absent")

    # `reduce` is always offline: rebuild latest.json from the append-only ledger.
    if verifications.is_file():
        run_substep(
            "reduce",
            [py, str(verifications), "reduce"],
            float(DEFAULT_TIMEOUTS["external_reduce"]),
        )
    else:
        parts.append("reduce=script-absent")

    if ran == 0:
        status = "skipped"
    elif failed:
        status = "failed"
    else:
        status = "ok"
    return _stage_record("external", status, started, "; ".join(parts)), []


def _benchmark_cliff_reasons(prev_doc: Any, new_doc: Any) -> list[str]:
    reasons: list[str] = []
    if not isinstance(new_doc, dict):
        return ["output not a JSON object"]
    counts = new_doc.get("counts")
    if not isinstance(counts, dict):
        return ["counts missing"]

    aa = _to_int(counts.get("aa_open_weights"))
    if aa is None or aa < CORE_SCALE_FLOORS["aaOpenWeights"]:
        reasons.append(f"aa_open_weights={aa if aa is not None else 'missing'}<{CORE_SCALE_FLOORS['aaOpenWeights']}")
    total = _to_int(counts.get("total_models"))
    if total is None or total < MODEL_TRAFFIC_MIN_MODELS:
        reasons.append(f"total_models={total if total is not None else 'missing'}<{MODEL_TRAFFIC_MIN_MODELS}")

    prev_counts = _dig(prev_doc, "counts") if isinstance(prev_doc, dict) else None
    if isinstance(prev_counts, dict):
        for key in ("aa_open_weights", "aa_scored", "vals_scored", "or_perf", "swebench_verified", "aider_polyglot"):
            prev_val = _to_int(prev_counts.get(key))
            new_val = _to_int(counts.get(key))
            if prev_val is not None and prev_val >= 10:
                floor = int(prev_val * 0.5)
                if new_val is None or new_val < floor:
                    reasons.append(f"{key}={new_val if new_val is not None else 'missing'}<cliff({floor} from {prev_val})")
        prev_total = _to_int(prev_counts.get("total_models"))
        new_total = _to_int(counts.get("total_models"))
        if prev_total is not None and prev_total >= 100:
            floor = int(prev_total * 0.7)
            if new_total is None or new_total < floor:
                reasons.append(f"total_models={new_total if new_total is not None else 'missing'}<cliff({floor} from {prev_total})")
    return reasons


def _execute_benchmarks(root: Path, skip_network: bool, py: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    started = time.monotonic()
    root = Path(root)
    script = root / "tools" / "model_benchmarks.py"
    if skip_network:
        return _stage_record("benchmarks", "skipped", started, "skip-network; existing benchmarks preserved"), []
    if not script.is_file():
        return _stage_record("benchmarks", "skipped", started, "model_benchmarks.py not present; skipped"), []

    out_path = root / "data" / "model-benchmarks.json"
    prev_bytes = _read_bytes(out_path)
    prev_doc: Any = None
    if prev_bytes is not None:
        try:
            prev_doc = json.loads(prev_bytes.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            prev_doc = None

    result = _run_cmd([py, str(script)], root, float(DEFAULT_TIMEOUTS["benchmarks"]))
    if not result.get("ok"):
        # If a failed run still damaged the file, restore the last healthy document.
        new_doc, new_err = _load_json(out_path)
        reasons = ([f"output {new_err}"] if new_err else _benchmark_cliff_reasons(prev_doc, new_doc))
        if prev_bytes is not None and reasons:
            _atomic_write_bytes(out_path, prev_bytes)
            note = _result_note("model_benchmarks", result) + "; restored previous benchmarks"
            return _stage_record("benchmarks", "failed", started, note), []
        return _stage_record("benchmarks", "failed", started, _result_note("model_benchmarks", result)), []

    new_doc, new_err = _load_json(out_path)
    reasons = [f"output {new_err}"] if new_err else _benchmark_cliff_reasons(prev_doc, new_doc)
    if reasons:
        if prev_bytes is not None:
            _atomic_write_bytes(out_path, prev_bytes)
            note = "circuit breaker restored previous benchmarks: " + "; ".join(reasons)
            return _stage_record("benchmarks", "failed", started, note), []
        try:
            out_path.unlink(missing_ok=True)
        except OSError:
            pass
        note = "circuit breaker rejected new benchmarks: " + "; ".join(reasons)
        return _stage_record("benchmarks", "failed", started, note), []

    counts = new_doc.get("counts", {}) if isinstance(new_doc, dict) else {}
    note = (
        f"total_models={_to_int(counts.get('total_models'))}; "
        f"aa_open_weights={_to_int(counts.get('aa_open_weights'))}; "
        f"aa_scored={_to_int(counts.get('aa_scored'))}"
    )
    degraded = new_doc.get("degraded_sources") if isinstance(new_doc, dict) else None
    if isinstance(degraded, list) and degraded:
        safe_sources = [_safe_name(item) for item in degraded[:6]]
        note += "; guard restored degraded_sources=" + ",".join(safe_sources)
    return _stage_record("benchmarks", "ok", started, note), []


def _execute_model_traffic(root: Path, py: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    started = time.monotonic()
    root = Path(root)
    script = root / "tools" / "build_model_traffic.py"
    if not script.is_file():
        return _stage_record("model-traffic", "skipped", started, "build_model_traffic.py not present; skipped"), []
    result = _run_cmd(
        [py, str(script), "--skip-raw-scan"],
        root,
        float(DEFAULT_TIMEOUTS["model_traffic"]),
    )
    if not result.get("ok"):
        return _stage_record("model-traffic", "failed", started, _result_note("build_model_traffic", result)), []
    total, _updated, err = _model_traffic_metric(root)
    if err:
        return _stage_record(
            "model-traffic",
            "failed",
            started,
            f"build_model_traffic finished but model-traffic.json {err}",
        ), []
    return _stage_record(
        "model-traffic",
        "ok",
        started,
        f"totalModels={total}; arguments=--skip-raw-scan",
    ), []


def _execute_evidence(root: Path, py: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    started = time.monotonic()
    root = Path(root)
    script = root / "v2" / "scripts" / "build_model_evidence.py"
    if not script.is_file():
        return _stage_record("evidence", "skipped", started, "build_model_evidence.py not present; skipped"), []
    result = _run_cmd([py, str(script)], root, float(DEFAULT_TIMEOUTS["evidence"]))
    if not result.get("ok"):
        return _stage_record("evidence", "failed", started, _result_note("build_model_evidence", result)), []
    total = _evidence_metrics(root)["total"]
    return _stage_record("evidence", "ok", started, f"evidence_stations_total={total}"), []


def _execute_gate(root: Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    started = time.monotonic()
    guards = run_gates(Path(root))
    passed = sum(1 for guard in guards if guard.get("passed"))
    status = "ok" if guards and passed == len(guards) else "failed"
    failed_names = [str(g.get("name")) for g in guards if not g.get("passed")]
    note = f"guards={passed}/{len(guards)}"
    if failed_names:
        note += "; failed=" + ",".join(_safe_name(name) for name in failed_names)
    return _stage_record("gate", status, started, note), guards


def _execute_stage(name: str, root: Path, *, skip_network: bool, py: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    if name == "external":
        return _execute_external(root, skip_network, py)
    if name == "benchmarks":
        return _execute_benchmarks(root, skip_network, py)
    if name == "model-traffic":
        return _execute_model_traffic(root, py)
    if name == "evidence":
        return _execute_evidence(root, py)
    if name == "gate":
        return _execute_gate(root)
    raise ValueError(f"unknown stage: {name}")


# ---------------------------------------------------------------------------
# manifest assembly, validation and writing
# ---------------------------------------------------------------------------


def _overall_status(
    stages: Sequence[dict[str, Any]],
    guards: Sequence[dict[str, Any]],
    datasets: Sequence[dict[str, Any]],
) -> str:
    if any(not guard.get("passed") for guard in guards) or any(stage.get("status") == "failed" for stage in stages):
        return "failed"
    if any(stage.get("status") == "skipped" for stage in stages) or any(d.get("status") != "ok" for d in datasets):
        return "degraded"
    return "healthy"


def build_manifest(
    root: Path,
    stages: Sequence[dict[str, Any]],
    guards: Sequence[dict[str, Any]],
    generated_at: str | None = None,
) -> dict[str, Any]:
    datasets = collect_datasets(Path(root))
    return {
        "schema": SCHEMA,
        "generatedAt": generated_at or _now_iso(),
        "overallStatus": _overall_status(stages, guards, datasets),
        "stages": list(stages),
        "datasets": datasets,
        "guards": list(guards),
    }


def validate_manifest_public(manifest: dict[str, Any]) -> str:
    """Run `checked_json` and reject any absolute host path. Returns serialized JSON."""
    raw = CPT.checked_json(manifest)
    if re.search(r"[A-Za-z]:[\\/]", raw):
        raise ValueError("manifest contains drive-letter path")
    if re.search(r"(?:/Users/|/home/|/root/|\\\\[A-Za-z0-9_.-]+\\\\)", raw):
        raise ValueError("manifest contains absolute host path")
    return raw


def write_manifest(
    manifest: dict[str, Any],
    manifest_out: Path | str,
    root: Path | None = None,
) -> list[Path]:
    validate_manifest_public(manifest)
    text = json.dumps(manifest, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    out = Path(manifest_out)
    _atomic_write_text(out, text)
    written = [out]
    if root is not None:
        mirror_dir = snap_dir(Path(root))
        if mirror_dir.is_dir():
            mirror = mirror_dir / "pipeline-manifest.json"
            try:
                same = mirror.resolve() == out.resolve()
            except OSError:
                same = False
            if not same:
                _atomic_write_text(mirror, text)
                written.append(mirror)
    return written


def run_pipeline(
    root: Path,
    stages: Sequence[str],
    *,
    skip_network: bool = False,
    py: str | None = None,
) -> dict[str, Any]:
    root = Path(root)
    interpreter = py or sys.executable or "python"
    stage_records: list[dict[str, Any]] = []
    guards: list[dict[str, Any]] = []
    for name in stages:
        record, stage_guards = _execute_stage(name, root, skip_network=skip_network, py=interpreter)
        stage_records.append(record)
        if name == "gate":
            guards = stage_guards
    return build_manifest(root, stage_records, guards)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def expand_stages(raw: Iterable[str] | None) -> list[str]:
    tokens: list[str] = []
    for item in raw or []:
        for part in str(item).split(","):
            value = part.strip().lower()
            if value:
                tokens.append(value)
    if not tokens:
        tokens = ["gate"]
    selected: set[str] = set()
    for token in tokens:
        if token == "all":
            selected.update(STAGE_ORDER)
        elif token in STAGE_ORDER:
            selected.add(token)
        else:
            raise ValueError(f"unknown stage: {token}")
    return [stage for stage in STAGE_ORDER if stage in selected]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="run_standard_pipeline.py",
        description="Standardized data-factory pipeline runner, manifest and non-regression gates.",
    )
    parser.add_argument(
        "--stage",
        action="append",
        metavar="STAGE",
        help="Stage to run, repeatable or comma-separated: all, external, benchmarks, "
        "model-traffic, evidence, gate (default: gate). `all` runs every stage in order.",
    )
    parser.add_argument(
        "--skip-network",
        action="store_true",
        help="Run only offline rebuilds (reduce/model-traffic/evidence) and the gate stage.",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Exit non-zero when any hard gate or executed stage fails.",
    )
    parser.add_argument(
        "--manifest-out",
        default=None,
        metavar="PATH",
        help="Manifest output path (default: data/ops/pipeline-manifest.json; also mirrored "
        "to _internal_snap/pipeline-manifest.json when that snapshot directory exists).",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    try:
        stages = expand_stages(args.stage)
    except ValueError as exc:
        parser.error(str(exc))

    root = ROOT
    if args.manifest_out:
        manifest_out = Path(args.manifest_out).expanduser()
        if not manifest_out.is_absolute():
            manifest_out = Path.cwd() / manifest_out
    else:
        manifest_out = root / "data" / "ops" / "pipeline-manifest.json"

    manifest = run_pipeline(root, stages, skip_network=args.skip_network)
    try:
        written = write_manifest(manifest, manifest_out, root=root)
    except Exception as exc:  # noqa: BLE001 - fail closed on unsafe/unwritable manifest
        summary = {
            "schema": SCHEMA,
            "error": f"manifest write blocked: {type(exc).__name__}",
            "manifest": str(manifest_out),
        }
        print(json.dumps(summary, ensure_ascii=True), file=sys.stderr)
        return 1

    guards = manifest.get("guards", [])
    passed = sum(1 for guard in guards if guard.get("passed"))
    summary = {
        "schema": manifest.get("schema"),
        "overallStatus": manifest.get("overallStatus"),
        "stages": [f"{s.get('name')}:{s.get('status')}" for s in manifest.get("stages", [])],
        "guards": f"{passed}/{len(guards)}",
        "manifest": str(written[0]),
        "mirror": str(written[1]) if len(written) > 1 else None,
    }
    print(json.dumps(summary, ensure_ascii=True))
    if args.strict and manifest.get("overallStatus") == "failed":
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
