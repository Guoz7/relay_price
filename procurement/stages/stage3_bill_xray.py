"""Stage 3 Bill X-Ray reconciliation with tri-match anti-fraud verification."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from procurement.lib.gate import write_gate_template
from procurement.stages.stage3_benchmark import (
    _gather_all_secrets,
    refresh_acceptance_summary,
    safe_domain,
    utc_now_iso,
    write_redacted_json,
)

REQUIRED_TRI_MATCH_KEYS: tuple[str, ...] = (
    "pre_topup_shot_sha256",
    "payment_receipt_sha256",
    "post_probe_shot_sha256",
)
CONDITIONAL_DRIFT_CEILING_PCT = 30.0


def _nonempty_str(val: Any) -> bool:
    return isinstance(val, str) and bool(val.strip()) and val.strip().lower() not in ("null", "none", "missing")


def _evaluate_tri_match(evidence: dict[str, Any]) -> tuple[bool, str, list[str]]:
    api_verified = evidence.get("balance_api_verified") is True
    hashes = evidence.get("tri_match_hashes")
    hash_dict = hashes if isinstance(hashes, dict) else {}
    missing = [k for k in REQUIRED_TRI_MATCH_KEYS if not _nonempty_str(hash_dict.get(k))]

    if api_verified and not missing:
        return True, "TRI_MATCH_AND_API_VERIFIED", []
    if api_verified:
        return True, "API_VERIFIED", missing
    if not missing:
        return True, "TRI_MATCH_VERIFIED", []
    return False, "UNVERIFIED_EVIDENCE", missing


def _compute_expected_cost_cny(usage: dict[str, Any], rates: dict[str, Any], prompt_includes_cached: bool) -> dict[str, Any]:
    prompt_tokens = max(0, int(usage.get("prompt_tokens") or 0))
    completion_tokens = max(0, int(usage.get("completion_tokens") or 0))
    cached_tokens = max(0, int(usage.get("cached_tokens") or 0))

    if prompt_includes_cached and prompt_tokens >= cached_tokens:
        uncached_prompt = prompt_tokens - cached_tokens
    else:
        uncached_prompt = prompt_tokens

    rate_in = float(rates.get("input") or 0.0)
    rate_out = float(rates.get("output") or 0.0)
    rate_cache = float(rates.get("cache") or 0.0)

    expected_cny = (
        uncached_prompt * rate_in + completion_tokens * rate_out + cached_tokens * rate_cache
    ) / 1_000_000.0

    return {
        "prompt_tokens": prompt_tokens,
        "uncached_prompt_tokens": uncached_prompt,
        "completion_tokens": completion_tokens,
        "cached_tokens": cached_tokens,
        "quoted_rates_cny_per_m": {
            "input": rate_in,
            "output": rate_out,
            "cache": rate_cache,
        },
        "expected_cost_cny": round(expected_cny, 8),
    }


def reconcile_bill_xray(
    run_dir: Path,
    domain: str,
    evidence: dict[str, Any],
    max_drift_pct: float = 15.0,
) -> dict[str, Any]:
    """Reconcile actual balance delta against quoted token rates with tri-match anti-fraud check."""
    run_dir = Path(run_dir)
    dom = str(domain or "").strip().lower()
    if not dom:
        raise ValueError("domain is required for Bill X-Ray reconciliation")
    if not isinstance(evidence, dict):
        raise ValueError("evidence must be a dictionary")

    tri_ok, tri_status, missing_docs = _evaluate_tri_match(evidence)

    actual_topup_cny = float(evidence.get("actual_topup_cny") or 0.0)
    credited_quota = float(evidence.get("credited_usd_or_quota") or 0.0)
    effective_fx = float(evidence.get("effective_fx_cny_per_usd") or 0.0)
    pre_raw = float(evidence.get("pre_probe_balance_raw") or 0.0)
    post_raw = float(evidence.get("post_probe_balance_raw") or 0.0)
    raw_unit_divisor = float(evidence.get("raw_unit_divisor") or 1.0)
    if raw_unit_divisor <= 0:
        raise ValueError("raw_unit_divisor must be > 0")

    raw_delta = pre_raw - post_raw
    actual_cost_cny = (raw_delta / raw_unit_divisor) * effective_fx

    usage = evidence.get("observed_usage") if isinstance(evidence.get("observed_usage"), dict) else {}
    rates = evidence.get("quoted_rates_cny_per_m") if isinstance(evidence.get("quoted_rates_cny_per_m"), dict) else {}
    prompt_includes_cached = bool(evidence.get("prompt_tokens_includes_cached", True))
    cost_breakdown = _compute_expected_cost_cny(usage, rates, prompt_includes_cached)
    expected_cost_cny = cost_breakdown["expected_cost_cny"]

    if expected_cost_cny > 1e-9:
        signed_drift = ((actual_cost_cny - expected_cost_cny) / expected_cost_cny) * 100.0
    elif abs(actual_cost_cny) <= 1e-9:
        signed_drift = 0.0
    else:
        signed_drift = 999.99

    drift_pct = round(abs(signed_drift), 2)
    signed_drift_pct = round(signed_drift, 2)

    derived_fx = (actual_topup_cny / credited_quota) if credited_quota > 0 else None
    fx_mismatch_warning = (
        derived_fx is not None
        and effective_fx > 0
        and abs(derived_fx - effective_fx) / effective_fx > 0.05
    )

    small_sample_warning = actual_cost_cny < 1.0
    small_sample_note = "小样本外推，含取整与最低扣费影响" if small_sample_warning else None

    if not tri_ok:
        verdict = "FAIL"
        verdict_reason = f"Missing tri-match evidence: {', '.join(missing_docs)}"
    elif raw_delta < 0 or actual_cost_cny < 0 or effective_fx <= 0:
        verdict = "FAIL"
        verdict_reason = "Invalid negative balance delta or non-positive effective FX rate"
    elif drift_pct <= float(max_drift_pct):
        verdict = "PASS"
        verdict_reason = f"Tri-match verified and drift {drift_pct}% <= {max_drift_pct}%"
    elif drift_pct <= CONDITIONAL_DRIFT_CEILING_PCT:
        verdict = "CONDITIONAL"
        verdict_reason = f"Tri-match verified; drift {drift_pct}% within conditional ceiling ({CONDITIONAL_DRIFT_CEILING_PCT}%)"
    else:
        verdict = "FAIL"
        verdict_reason = f"Billing drift {drift_pct}% exceeds {CONDITIONAL_DRIFT_CEILING_PCT}%"

    observed_at = str(evidence.get("observed_at") or utc_now_iso())
    hashes_in = evidence.get("tri_match_hashes") if isinstance(evidence.get("tri_match_hashes"), dict) else {}

    record: dict[str, Any] = {
        "schema_version": "1.1",
        "domain": dom,
        "observed_at": observed_at,
        "actual_topup_cny": round(actual_topup_cny, 6),
        "credited_usd_or_quota": credited_quota,
        "effective_fx_cny_per_usd": effective_fx,
        "derived_fx_cny_per_usd": round(derived_fx, 6) if derived_fx is not None else None,
        "fx_mismatch_warning": fx_mismatch_warning,
        "pre_probe_balance_raw": pre_raw,
        "post_probe_balance_raw": post_raw,
        "raw_delta": round(raw_delta, 8),
        "raw_unit_divisor": raw_unit_divisor,
        "balance_api_verified": evidence.get("balance_api_verified") is True,
        "tri_match_hashes": {
            k: str(hashes_in[k]).strip() for k in REQUIRED_TRI_MATCH_KEYS if _nonempty_str(hashes_in.get(k))
        },
        "missing_tri_match_docs": missing_docs,
        "tri_match_complete": tri_ok,
        "tri_match_status": tri_status,
        **cost_breakdown,
        "actual_cost_cny": round(actual_cost_cny, 8),
        "drift_pct": drift_pct,
        "signed_drift_pct": signed_drift_pct,
        "max_drift_pct": float(max_drift_pct),
        "small_sample_extrapolation_warning": small_sample_warning,
        "small_sample_warning_note": small_sample_note,
        "verdict": verdict,
        "verdict_reason": verdict_reason,
    }

    secrets = _gather_all_secrets(evidence)
    out_path = run_dir / "stage-3" / f"bill-xray-{safe_domain(dom)}.json"
    write_redacted_json(out_path, record, secrets)

    summary = refresh_acceptance_summary(run_dir)
    write_gate_template(
        run_dir,
        3,
        {
            "approved_portfolio_domains": summary.get("accepted_domains", []),
            "accepted_domains": summary.get("accepted_domains", []),
            "failed_domains": summary.get("failed_domains", []),
            "latest_bill_xray": {
                "domain": dom,
                "verdict": verdict,
                "drift_pct": drift_pct,
                "tri_match_status": tri_status,
            },
        },
    )
    return record
