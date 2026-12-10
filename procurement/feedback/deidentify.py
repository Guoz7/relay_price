"""Strict allow-list de-identified L-A rate feedback exporter."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from procurement.stages.stage3_benchmark import read_json, safe_domain, utc_now_iso, write_redacted_json

ALLOWED_FEEDBACK_KEYS: tuple[str, ...] = (
    "domain",
    "verified_topup_cny",
    "observed_at",
    "evidence_kind",
    "grade",
)
_FORBIDDEN_OUTPUT_NAMES = ("_internal_snap", "evidence-stations.json", "stations.json")


def _build_allowlisted_record(raw: dict[str, Any]) -> dict[str, Any] | None:
    """Return strictly allow-listed L-A rate record or None if evidence is unverified."""
    if raw.get("tri_match_complete") is not True:
        return None
    if str(raw.get("tri_match_status") or "") == "UNVERIFIED_EVIDENCE":
        return None
    if str(raw.get("verdict") or "") not in ("PASS", "CONDITIONAL"):
        return None

    dom = str(raw.get("domain") or "").strip().lower()
    fx = raw.get("effective_fx_cny_per_usd")
    if not dom or not isinstance(fx, (int, float)) or float(fx) <= 0:
        return None

    observed_at = str(raw.get("observed_at") or utc_now_iso()).strip()
    record = {
        "domain": dom,
        "verified_topup_cny": round(float(fx), 4),
        "observed_at": observed_at,
        "evidence_kind": "procurement_bill_xray",
        "grade": "L-A",
    }
    # Defense-in-depth: assert only allow-listed keys exist.
    return {k: record[k] for k in ALLOWED_FEEDBACK_KEYS}


def export_deidentified_feedback(run_dir: Path, output_dir: Path) -> Path:
    """Export tri-match-verified L-A rate records via strict allow-list without leaking private procurement data."""
    run_dir = Path(run_dir)
    output_dir = Path(output_dir)

    if any(part in _FORBIDDEN_OUTPUT_NAMES for part in output_dir.parts):
        raise ValueError(f"Refusing to write feedback into protected build artifact path: {output_dir}")

    stage3_dir = run_dir / "stage-3"
    records: list[dict[str, Any]] = []
    if stage3_dir.is_dir():
        for xray_path in sorted(stage3_dir.glob("bill-xray-*.json")):
            try:
                raw = read_json(xray_path)
            except (OSError, ValueError):
                continue
            if not isinstance(raw, dict):
                continue
            clean = _build_allowlisted_record(raw)
            if clean is not None:
                records.append(clean)

    records.sort(key=lambda r: (r["domain"], r["observed_at"]))

    run_slug = safe_domain(run_dir.name)
    out_path = output_dir / f"procurement-feedback-{run_slug}.json"
    if out_path.name in _FORBIDDEN_OUTPUT_NAMES:
        raise ValueError(f"Refusing to overwrite protected build artifact: {out_path}")

    payload = {
        "schema_version": "1.1",
        "generated_at": utc_now_iso(),
        "evidence_kind": "procurement_bill_xray",
        "allowlisted_fields": list(ALLOWED_FEEDBACK_KEYS),
        "records": records,
    }
    write_redacted_json(out_path, payload)

    # Verify serialized file contains zero secret-like patterns.
    written = out_path.read_text(encoding="utf-8")
    if re.search(r"\b(?:sk|rk|pk|ak)-[A-Za-z0-9_\-]{12,}|\bBearer\s+[A-Za-z0-9._\-]{12,}", written, re.I):
        out_path.unlink(missing_ok=True)
        raise ValueError("Secret-like pattern detected in feedback output; aborted write")

    return out_path
