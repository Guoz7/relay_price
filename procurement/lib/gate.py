"""Human approval gates (Gate 2: pilot budget auth; Gate 3: production sign-off)."""
from __future__ import annotations

from datetime import date, datetime
import json
import re
from pathlib import Path
from typing import Any

from procurement.lib.rfq import load_yaml_or_json

SUPPORTED_GATES = frozenset({2, 3})
_PLACEHOLDER_RE = re.compile(r"^(?:<[^>]+>|TODO|TBD|FILL_ME)$", re.I)


def _is_non_empty_str(val: Any) -> bool:
    if not isinstance(val, str):
        return False
    s = val.strip()
    if not s or _PLACEHOLDER_RE.match(s):
        return False
    return True


def _normalize_approved_at(val: Any) -> str | None:
    if isinstance(val, (datetime, date)):
        return val.isoformat()
    if isinstance(val, str):
        s = val.strip()
        if s and not _PLACEHOLDER_RE.match(s):
            return s
    return None


def _is_domain_list(val: Any) -> bool:
    return (
        isinstance(val, list)
        and len(val) > 0
        and all(isinstance(d, str) and d.strip() and not _PLACEHOLDER_RE.match(d.strip()) for d in val)
    )


def _find_signed_gate_file(gates_dir: Path, gate_num: int) -> Path | None:
    for ext in (".yaml", ".yml", ".json"):
        cand = gates_dir / f"gate-{gate_num}{ext}"
        if cand.is_file():
            return cand
    return None


def check_gate(run_dir: Path, gate_num: int) -> tuple[bool, dict[str, Any] | None, list[str]]:
    """Verify whether Gate 2 or Gate 3 has a valid human sign-off under `run_dir / 'gates'`."""
    if gate_num not in SUPPORTED_GATES:
        return False, None, [f"Unsupported gate_num={gate_num}; only gates 2 and 3 exist in v1.1"]

    gates_dir = Path(run_dir) / "gates"
    signed_path = _find_signed_gate_file(gates_dir, gate_num)
    if signed_path is None:
        pending_yaml = gates_dir / f"gate-{gate_num}-pending.yaml"
        pending_json = gates_dir / f"gate-{gate_num}-pending.json"
        if pending_yaml.is_file() or pending_json.is_file():
            return (
                False,
                None,
                [
                    f"Gate {gate_num} not signed yet: found pending template in {gates_dir}, "
                    f"save signed approval to gates/gate-{gate_num}.yaml (or .json)"
                ],
            )
        return False, None, [f"Gate {gate_num} file missing: expected {gates_dir / f'gate-{gate_num}.yaml'}"]

    try:
        data = load_yaml_or_json(signed_path)
    except Exception as exc:  # noqa: BLE001
        return False, None, [f"Failed to parse {signed_path.name}: {exc}"]

    if not isinstance(data, dict):
        return False, None, [f"{signed_path.name} must decode to a mapping/dict"]

    errors: list[str] = []
    if data.get("approved") is not True:
        errors.append("approved must be boolean true")
    if not _is_non_empty_str(data.get("approver")):
        errors.append("approver must be a non-empty string")
    norm_approved_at = _normalize_approved_at(data.get("approved_at"))
    if norm_approved_at is None:
        errors.append("approved_at must be a non-empty timestamp/date string")
    else:
        data["approved_at"] = norm_approved_at

    if gate_num == 2:
        budget = data.get("authorized_pilot_budget_cny")
        if not isinstance(budget, (int, float)) or isinstance(budget, bool) or float(budget) <= 0:
            errors.append("authorized_pilot_budget_cny must be a number > 0")
        if not _is_domain_list(data.get("approved_domains")):
            errors.append("approved_domains must be a non-empty list of domain strings")
    elif gate_num == 3:
        if not _is_domain_list(data.get("approved_portfolio_domains")):
            errors.append("approved_portfolio_domains must be a non-empty list of domain strings")

    return len(errors) == 0, data, errors


def _yaml_scalar(val: Any) -> str:
    if val is None:
        return "null"
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return str(val)
    return json.dumps(str(val), ensure_ascii=False)


def _dump_yaml_simple(data: dict[str, Any]) -> str:
    lines: list[str] = []
    for k, v in data.items():
        if isinstance(v, list):
            if not v:
                lines.append(f"{k}: []")
            else:
                lines.append(f"{k}:")
                for item in v:
                    if isinstance(item, dict):
                        first = True
                        for sk, sv in item.items():
                            prefix = "  - " if first else "    "
                            lines.append(f"{prefix}{sk}: {_yaml_scalar(sv)}")
                            first = False
                    else:
                        lines.append(f"  - {_yaml_scalar(item)}")
        elif isinstance(v, dict):
            if not v:
                lines.append(f"{k}: {{}}")
            else:
                lines.append(f"{k}:")
                for sk, sv in v.items():
                    lines.append(f"  {sk}: {_yaml_scalar(sv)}")
        else:
            lines.append(f"{k}: {_yaml_scalar(v)}")
    return "\n".join(lines) + "\n"


def write_gate_template(run_dir: Path, gate_num: int, context: dict[str, Any]) -> Path:
    """Write a pre-filled pending Gate 2 or Gate 3 approval template under `run_dir / 'gates'`."""
    if gate_num not in SUPPORTED_GATES:
        raise ValueError(f"Unsupported gate_num={gate_num}; only gates 2 and 3 exist in v1.1")

    ctx = context if isinstance(context, dict) else {}
    fmt = str(ctx.get("format") or "yaml").strip().lower()
    gates_dir = Path(run_dir) / "gates"
    gates_dir.mkdir(parents=True, exist_ok=True)

    run_id = str(ctx.get("run_id") or Path(run_dir).name)

    if gate_num == 2:
        approved_domains = [
            str(d).strip() for d in (ctx.get("approved_domains") or ctx.get("candidate_domains") or []) if str(d).strip()
        ]
        budget = ctx.get("authorized_pilot_budget_cny")
        if budget is None:
            per_station = ctx.get("pilot_per_station_cny")
            if isinstance(per_station, (int, float)) and not isinstance(per_station, bool) and approved_domains:
                budget = round(float(per_station) * len(approved_domains), 2)
            else:
                budget = 0.0
        payload: dict[str, Any] = {
            "gate": 2,
            "gate_name": "pilot_recharge_authorization",
            "run_id": run_id,
            "approved": False,
            "approver": "",
            "approved_at": "",
            "authorized_pilot_budget_cny": budget,
            "approved_domains": approved_domains,
            "notes": str(ctx.get("notes") or "Review Stage 2 DD dossiers, set approved: true, fill approver & approved_at, then save as gate-2.yaml."),
        }
    else:
        portfolio_domains = [
            str(d).strip()
            for d in (ctx.get("approved_portfolio_domains") or ctx.get("portfolio_domains") or [])
            if str(d).strip()
        ]
        payload = {
            "gate": 3,
            "gate_name": "production_acceptance_signoff",
            "run_id": run_id,
            "approved": False,
            "approver": "",
            "approved_at": "",
            "approved_portfolio_domains": portfolio_domains,
            "approved_route_ids": list(ctx.get("approved_route_ids") or []),
            "provisional_pre_pilot": bool(ctx.get("provisional_pre_pilot", False)),
            "notes": str(ctx.get("notes") or "Verify Stage 3 benchmarks & Bill X-Ray tri-match + invoice/contract checks, set approved: true, then save as gate-3.yaml."),
        }

    if fmt == "json":
        out_path = gates_dir / f"gate-{gate_num}-pending.json"
        out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return out_path

    out_path = gates_dir / f"gate-{gate_num}-pending.yaml"
    header = (
        f"# Enterprise AI API Procurement - Gate {gate_num} Approval Template\n"
        f"# Fill approver / approved_at, set approved: true, and save as gates/gate-{gate_num}.yaml\n"
    )
    out_path.write_text(header + _dump_yaml_simple(payload), encoding="utf-8")
    return out_path
