"""Stage 0: RFQ ingestion, validation, and deterministic snapshot freezing."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from procurement.lib.loader import (
    DEFAULT_REPO_ROOT,
    DEFAULT_RUNS_ROOT,
    SnapshotBundle,
    freeze_inputs,
    load_snapshot_bundle,
)
from procurement.lib.manifest import sha256_file
from procurement.lib.rfq import generate_run_id, load_rfq, validate_rfq


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def _extract_official_map(bundle: SnapshotBundle) -> dict[str, Any]:
    raw = bundle.official_prices or {}
    if isinstance(raw, dict) and isinstance(raw.get("models"), dict):
        return raw["models"]
    return raw if isinstance(raw, dict) else {}


def _collect_stage0_warnings(rfq_norm: dict[str, Any], bundle: SnapshotBundle) -> list[str]:
    warnings: list[str] = []
    if not bundle.stations:
        warnings.append("Snapshot bundle contains zero stations; Stage 1 will yield 0 candidates.")

    official_map = _extract_official_map(bundle)
    for model_spec in rfq_norm.get("models") or []:
        slug = str(model_spec.get("slug") or "").strip()
        if not slug:
            continue
        quotes = bundle.market_quotes.get(slug) or []
        if not quotes:
            warnings.append(f"Model '{slug}' has zero market quotes in current snapshot.")
        if slug not in official_map:
            warnings.append(f"Model '{slug}' has no official price baseline in official_prices.")
    return warnings


def run_stage0(
    rfq_path: Path,
    runs_dir: Path = DEFAULT_RUNS_ROOT,
    repo_root: Path = DEFAULT_REPO_ROOT,
) -> dict[str, Any]:
    """Load and validate an RFQ, freeze local snapshot inputs, and persist Stage 0 outputs."""
    rfq_file = Path(rfq_path)
    runs_root = Path(runs_dir)
    repo_path = Path(repo_root)

    raw_rfq = load_rfq(rfq_file)
    ok, errors, rfq_norm = validate_rfq(raw_rfq)
    if not ok:
        joined = "; ".join(str(err) for err in errors)
        raise ValueError(f"RFQ validation failed ({len(errors)} errors): {joined}")

    run_id, rfq_hash = generate_run_id(rfq_norm)
    run_dir = runs_root / run_id
    run_dir.mkdir(parents=True, exist_ok=True)

    models = [
        str(m["slug"]).strip()
        for m in (rfq_norm.get("models") or [])
        if isinstance(m, dict) and str(m.get("slug") or "").strip()
    ]
    bundle = load_snapshot_bundle(repo_path, models=models)
    frozen_hashes = freeze_inputs(bundle, run_dir, models)

    warnings = _collect_stage0_warnings(rfq_norm, bundle)

    stage0_dir = run_dir / "stage-0"
    stage0_dir.mkdir(parents=True, exist_ok=True)

    rfq_spec_path = stage0_dir / "rfq-spec.json"
    _write_json(rfq_spec_path, rfq_norm)

    report_path = stage0_dir / "spec-validation-report.json"
    report_payload: dict[str, Any] = {
        "schema_version": "1.1",
        "run_id": run_id,
        "rfq_content_hash": rfq_hash,
        "rfq_source_path": str(rfq_file.resolve()),
        "data_version": bundle.data_version,
        "snapshot_updated_at": bundle.updated_at,
        "validated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "models_requested": models,
        "input_pool_size": len(bundle.stations),
        "frozen_hashes": frozen_hashes,
        "source_hashes": bundle.source_hashes,
        "rfq_spec_sha256": sha256_file(rfq_spec_path),
        "warnings": warnings,
    }
    _write_json(report_path, report_payload)

    return {
        "run_id": run_id,
        "run_dir": str(run_dir),
        "rfq_content_hash": rfq_hash,
        "data_version": bundle.data_version,
        "input_pool_size": len(bundle.stations),
        "models": models,
        "frozen_hashes": frozen_hashes,
        "warnings": warnings,
        "rfq_spec_path": str(rfq_spec_path),
        "validation_report_path": str(report_path),
    }
