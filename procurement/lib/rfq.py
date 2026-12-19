"""RFQ loader, schema validator, normalizer, and deterministic run ID generator."""
from __future__ import annotations

import copy
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from procurement.lib.manifest import sha256_json

VALID_RATE_GRADES = frozenset({"L-A", "L-B", "L-C", "L-D"})
VALID_SUPPORT_GRADES = frozenset({"FULL", "BASIC", "DOCS_ONLY", "NONE"})
VALID_PROCUREMENT_MODES = frozenset({"enterprise", "wholesale"})
VALID_WHOLESALE_TRACKS = frozenset(
    {
        "track_a_official_enterprise",
        "track_b_aistudio_pool",
        "track_c_reverse_discount",
        "unclassified",
    }
)


def _strip_yaml_comment(line: str) -> str:
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(line):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and in_double:
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or line[idx - 1].isspace():
                return line[:idx].rstrip()
    return line.rstrip()


def _split_top_level(s: str, sep: str = ",") -> list[str]:
    parts: list[str] = []
    cur: list[str] = []
    depth_sq = 0
    depth_brace = 0
    in_single = False
    in_double = False
    escaped = False
    for ch in s:
        if escaped:
            cur.append(ch)
            escaped = False
            continue
        if ch == "\\" and in_double:
            cur.append(ch)
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif not in_single and not in_double:
            if ch == "[":
                depth_sq += 1
            elif ch == "]":
                depth_sq = max(0, depth_sq - 1)
            elif ch == "{":
                depth_brace += 1
            elif ch == "}":
                depth_brace = max(0, depth_brace - 1)
            elif ch == sep and depth_sq == 0 and depth_brace == 0:
                parts.append("".join(cur).strip())
                cur = []
                continue
        cur.append(ch)
    tail = "".join(cur).strip()
    if tail:
        parts.append(tail)
    return parts


def _parse_scalar(raw: str) -> Any:
    s = raw.strip()
    if s == "" or s in ("null", "Null", "NULL", "~"):
        return None
    if s in ("true", "True", "TRUE"):
        return True
    if s in ("false", "False", "FALSE"):
        return False
    if (s.startswith('"') and s.endswith('"') and len(s) >= 2):
        try:
            return json.loads(s)
        except ValueError:
            return s[1:-1]
    if s.startswith("'") and s.endswith("'") and len(s) >= 2:
        return s[1:-1].replace("''", "'")
    if s.startswith("[") and s.endswith("]"):
        inner = s[1:-1].strip()
        if not inner:
            return []
        return [_parse_scalar(item) for item in _split_top_level(inner)]
    if s.startswith("{") and s.endswith("}"):
        inner = s[1:-1].strip()
        if not inner:
            return {}
        out: dict[str, Any] = {}
        for item in _split_top_level(inner):
            if ":" not in item:
                raise ValueError(f"Invalid inline mapping entry: {item!r}")
            k, v = item.split(":", 1)
            out[str(_parse_scalar(k))] = _parse_scalar(v)
        return out
    if re.fullmatch(r"[+-]?\d+", s):
        return int(s)
    if re.fullmatch(r"[+-]?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?", s):
        return float(s)
    return s


def _split_kv(text: str) -> tuple[str, str] | None:
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(text):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and in_double:
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == ":" and not in_single and not in_double:
            if idx + 1 == len(text) or text[idx + 1].isspace():
                key = text[:idx].strip()
                val = text[idx + 1 :].strip()
                if (key.startswith('"') and key.endswith('"')) or (key.startswith("'") and key.endswith("'")):
                    key = str(_parse_scalar(key))
                return key, val
    return None


def _parse_yaml_lite(text: str) -> Any:
    """Pure-Python lightweight YAML subset parser (fallback when PyYAML is absent)."""
    stripped = text.lstrip("\ufeff").strip()
    if not stripped:
        return {}
    if stripped[0] in ("{", "["):
        return json.loads(stripped)

    tokens: list[tuple[int, str]] = []
    for raw_line in text.lstrip("\ufeff").splitlines():
        clean = _strip_yaml_comment(raw_line)
        if not clean.strip():
            continue
        if clean.strip() in ("---", "..."):
            continue
        indent = len(clean) - len(clean.lstrip(" "))
        tokens.append((indent, clean.strip()))

    if not tokens:
        return {}

    def parse_block(idx: int, min_indent: int) -> tuple[Any, int]:
        if idx >= len(tokens):
            return {}, idx
        indent, content = tokens[idx]
        if content.startswith("- ") or content == "-":
            return parse_list(idx, indent)
        return parse_dict(idx, indent)

    def parse_list(idx: int, list_indent: int) -> tuple[list[Any], int]:
        out: list[Any] = []
        while idx < len(tokens):
            indent, content = tokens[idx]
            if indent < list_indent or not (content.startswith("- ") or content == "-"):
                break
            if indent > list_indent:
                break
            rest = content[1:].strip()
            if not rest:
                idx += 1
                if idx < len(tokens) and tokens[idx][0] > indent:
                    val, idx = parse_block(idx, tokens[idx][0])
                    out.append(val)
                else:
                    out.append(None)
                continue

            kv = _split_kv(rest)
            if kv is not None:
                k, v = kv
                item_dict: dict[str, Any] = {}
                item_indent = indent + 2
                if v == "":
                    idx += 1
                    if idx < len(tokens) and tokens[idx][0] > item_indent:
                        sub_val, idx = parse_block(idx, tokens[idx][0])
                        item_dict[k] = sub_val
                    else:
                        item_dict[k] = None
                else:
                    item_dict[k] = _parse_scalar(v)
                    idx += 1
                if idx < len(tokens) and tokens[idx][0] > indent:
                    more_indent = tokens[idx][0]
                    if not (tokens[idx][1].startswith("- ") or tokens[idx][1] == "-"):
                        extra, idx = parse_dict(idx, more_indent)
                        item_dict.update(extra)
                out.append(item_dict)
            else:
                out.append(_parse_scalar(rest))
                idx += 1
        return out, idx

    def parse_dict(idx: int, dict_indent: int) -> tuple[dict[str, Any], int]:
        out: dict[str, Any] = {}
        while idx < len(tokens):
            indent, content = tokens[idx]
            if indent < dict_indent:
                break
            if indent > dict_indent:
                break
            if content.startswith("- ") or content == "-":
                break
            kv = _split_kv(content)
            if kv is None:
                raise ValueError(f"Invalid YAML line: {content!r}")
            k, v = kv
            idx += 1
            if v == "":
                if idx < len(tokens) and tokens[idx][0] > indent:
                    val, idx = parse_block(idx, tokens[idx][0])
                    out[k] = val
                elif idx < len(tokens) and tokens[idx][0] == indent and (
                    tokens[idx][1].startswith("- ") or tokens[idx][1] == "-"
                ):
                    val, idx = parse_list(idx, tokens[idx][0])
                    out[k] = val
                else:
                    out[k] = None
            else:
                out[k] = _parse_scalar(v)
        return out, idx

    parsed, _ = parse_block(0, tokens[0][0])
    return parsed


def load_yaml_or_json(path: Path) -> Any:
    """Load YAML (PyYAML with pure-Python fallback) or JSON from `path`."""
    p = Path(path)
    text = p.read_text(encoding="utf-8-sig")
    ext = p.suffix.lower()
    if ext == ".json":
        return json.loads(text)
    if ext in (".yaml", ".yml"):
        try:
            import yaml  # type: ignore

            data = yaml.safe_load(text)
            return {} if data is None else data
        except ImportError:
            return _parse_yaml_lite(text)
    try:
        return json.loads(text)
    except ValueError:
        try:
            import yaml  # type: ignore

            data = yaml.safe_load(text)
            return {} if data is None else data
        except ImportError:
            return _parse_yaml_lite(text)


def load_rfq(path: Path) -> dict[str, Any]:
    """Load an RFQ specification from a YAML or JSON file."""
    data = load_yaml_or_json(path)
    if not isinstance(data, dict):
        raise ValueError(f"RFQ file must decode to a mapping/dict, got {type(data).__name__}")
    return data


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool)


def validate_rfq(rfq: dict[str, Any]) -> tuple[bool, list[str], dict[str, Any]]:
    """Validate and normalize an enterprise procurement RFQ specification."""
    errors: list[str] = []
    if not isinstance(rfq, dict):
        return False, ["RFQ must be a dict"], {}

    norm: dict[str, Any] = copy.deepcopy(rfq)

    title = rfq.get("title")
    if not isinstance(title, str) or not title.strip():
        errors.append("title must be a non-empty string")
    else:
        norm["title"] = title.strip()

    # Models
    raw_models = rfq.get("models")
    norm_models: list[dict[str, Any]] = []
    if not isinstance(raw_models, list) or len(raw_models) == 0:
        errors.append("models must be a non-empty list of model specs")
    else:
        for i, m in enumerate(raw_models):
            if not isinstance(m, dict):
                errors.append(f"models[{i}] must be a dict")
                continue
            slug = m.get("slug")
            if not isinstance(slug, str) or not slug.strip():
                errors.append(f"models[{i}].slug must be a non-empty string")
                continue
            weight_val = m.get("monthly_weight")
            if weight_val is None:
                weight_val = m.get("weight")
            if weight_val is None:
                weight_val = m.get("monthly_tokens_m")
            if weight_val is None and _is_num(m.get("monthly_input_m")) and _is_num(m.get("monthly_output_m")):
                weight_val = float(m["monthly_input_m"]) + float(m["monthly_output_m"])
            if not _is_num(weight_val) or float(weight_val) <= 0:
                errors.append(f"models[{i}].monthly_weight must be a positive number")
                continue
            m_norm = dict(m)
            m_norm["slug"] = slug.strip().lower()
            m_norm["monthly_weight"] = float(weight_val)
            m_norm["required"] = bool(m.get("required", True))
            if "protocols" in m and isinstance(m["protocols"], list):
                m_norm["protocols"] = [str(p).strip().lower() for p in m["protocols"] if str(p).strip()]
            norm_models.append(m_norm)
    norm["models"] = norm_models

    # Budget
    budget = rfq.get("budget")
    if not isinstance(budget, dict):
        errors.append("budget must be a dict")
    else:
        b_norm = dict(budget)
        mcap = budget.get("monthly_cap_cny")
        if not _is_num(mcap) or float(mcap) <= 0:
            errors.append("budget.monthly_cap_cny must be > 0")
        else:
            b_norm["monthly_cap_cny"] = float(mcap)
        pilot = budget.get("pilot_per_station_cny")
        if not _is_num(pilot) or float(pilot) <= 0:
            errors.append("budget.pilot_per_station_cny must be > 0")
        else:
            b_norm["pilot_per_station_cny"] = float(pilot)
        norm["budget"] = b_norm

    # SLA
    sla = rfq.get("sla")
    if not isinstance(sla, dict):
        errors.append("sla must be a dict")
    else:
        s_norm = dict(sla)
        up = sla.get("min_uptime30d")
        if not _is_num(up) or not (0.0 <= float(up) <= 100.0):
            errors.append("sla.min_uptime30d must be a number in [0, 100]")
        else:
            s_norm["min_uptime30d"] = float(up)
        if sla.get("max_median_ms") is not None:
            if not _is_num(sla["max_median_ms"]) or float(sla["max_median_ms"]) <= 0:
                errors.append("sla.max_median_ms must be > 0 when specified")
            else:
                s_norm["max_median_ms"] = float(sla["max_median_ms"])
        norm["sla"] = s_norm

    # Compliance
    comp = rfq.get("compliance")
    if not isinstance(comp, dict):
        errors.append("compliance must be a dict")
    else:
        c_norm = dict(comp)
        grades = comp.get("allowed_rate_grades")
        if not isinstance(grades, list) or len(grades) == 0:
            errors.append("compliance.allowed_rate_grades must be a non-empty list")
        else:
            clean_grades: list[str] = []
            for g in grades:
                gs = str(g).strip().upper()
                if gs not in VALID_RATE_GRADES:
                    errors.append(f"compliance.allowed_rate_grades contains invalid grade: {g!r}")
                else:
                    clean_grades.append(gs)
            c_norm["allowed_rate_grades"] = clean_grades

        banned = comp.get("banned_channel_tags")
        if not isinstance(banned, list):
            errors.append("compliance.banned_channel_tags must be a list")
        else:
            c_norm["banned_channel_tags"] = [str(t).strip().lower() for t in banned if str(t).strip()]

        req_inv = comp.get("require_invoice")
        if not isinstance(req_inv, bool):
            errors.append("compliance.require_invoice must be a boolean")
        else:
            c_norm["require_invoice"] = req_inv

        age = comp.get("min_domain_age_days")
        if not _is_num(age) or float(age) < 0:
            errors.append("compliance.min_domain_age_days must be >= 0")
        else:
            c_norm["min_domain_age_days"] = int(age) if isinstance(age, int) else float(age)

        sup = comp.get("min_support_grade")
        if not isinstance(sup, str) or sup.strip().upper() not in VALID_SUPPORT_GRADES:
            errors.append("compliance.min_support_grade must be one of FULL, BASIC, DOCS_ONLY, NONE")
        else:
            c_norm["min_support_grade"] = sup.strip().upper()

        topup = comp.get("max_min_topup_cny")
        if not _is_num(topup) or float(topup) < 0:
            errors.append("compliance.max_min_topup_cny must be >= 0")
        else:
            c_norm["max_min_topup_cny"] = float(topup)

        hike = comp.get("max_price_hike_30d_pct")
        if not _is_num(hike) or float(hike) < 0:
            errors.append("compliance.max_price_hike_30d_pct must be >= 0")
        else:
            c_norm["max_price_hike_30d_pct"] = float(hike)

        tag_scope = comp.get("channel_tag_scope", "quote")
        if not isinstance(tag_scope, str) or tag_scope.strip().lower() not in ("quote", "station"):
            errors.append("compliance.channel_tag_scope must be 'quote' or 'station'")
        else:
            c_norm["channel_tag_scope"] = tag_scope.strip().lower()

        req_open_reg = comp.get("require_open_registration", True)
        if not isinstance(req_open_reg, bool):
            errors.append("compliance.require_open_registration must be a boolean")
        else:
            c_norm["require_open_registration"] = req_open_reg

        if comp.get("max_traffic_rank") is not None:
            mtr = comp.get("max_traffic_rank")
            if not _is_num(mtr) or float(mtr) <= 0:
                errors.append("compliance.max_traffic_rank must be > 0 when specified")
            else:
                c_norm["max_traffic_rank"] = int(mtr)

        if comp.get("min_model_count") is not None:
            mmc = comp.get("min_model_count")
            if not _is_num(mmc) or float(mmc) < 0:
                errors.append("compliance.min_model_count must be >= 0 when specified")
            else:
                c_norm["min_model_count"] = int(mmc)

        norm["compliance"] = c_norm

    # Portfolio
    port = rfq.get("portfolio")
    if not isinstance(port, dict):
        errors.append("portfolio must be a dict")
    else:
        p_norm = dict(port)
        pc = port.get("primary_count")
        if not isinstance(pc, int) or isinstance(pc, bool) or pc < 1:
            errors.append("portfolio.primary_count must be an integer >= 1")
        hb = port.get("hot_backup_count")
        if not isinstance(hb, int) or isinstance(hb, bool) or hb < 0:
            errors.append("portfolio.hot_backup_count must be an integer >= 0")
        het = port.get("require_heterogeneous")
        if not isinstance(het, bool):
            errors.append("portfolio.require_heterogeneous must be a boolean")
        p_norm.setdefault("overflow_count", 1)
        norm["portfolio"] = p_norm

    # Optional wholesale mode configuration (omitted in legacy enterprise RFQs to keep hash parity)
    if "procurement_mode" in rfq and rfq.get("procurement_mode") is not None:
        pm = str(rfq.get("procurement_mode")).strip().lower()
        if pm not in VALID_PROCUREMENT_MODES:
            errors.append(f"procurement_mode must be one of {sorted(VALID_PROCUREMENT_MODES)}")
        else:
            norm["procurement_mode"] = pm

    if "wholesale" in rfq and rfq.get("wholesale") is not None:
        wh = rfq.get("wholesale")
        if not isinstance(wh, dict):
            errors.append("wholesale must be a dict when specified")
        else:
            w_norm = dict(wh)
            if "enabled" in wh and not isinstance(wh["enabled"], bool):
                errors.append("wholesale.enabled must be a boolean")
            else:
                w_norm.setdefault("enabled", True)
            if "dual_track" in wh and not isinstance(wh["dual_track"], bool):
                errors.append("wholesale.dual_track must be a boolean")
            else:
                w_norm.setdefault("dual_track", True)
            if "allowed_tracks" in wh and wh["allowed_tracks"] is not None:
                if not isinstance(wh["allowed_tracks"], list) or len(wh["allowed_tracks"]) == 0:
                    errors.append("wholesale.allowed_tracks must be a non-empty list")
                else:
                    clean_tracks: list[str] = []
                    for tr in wh["allowed_tracks"]:
                        trs = str(tr).strip().lower()
                        if trs not in VALID_WHOLESALE_TRACKS:
                            errors.append(f"wholesale.allowed_tracks contains invalid track: {tr!r}")
                        else:
                            clean_tracks.append(trs)
                    w_norm["allowed_tracks"] = clean_tracks
            for ratio_key in ("track_a_max_price_ratio_vs_official", "track_b_max_price_ratio_vs_official"):
                if ratio_key in wh and wh[ratio_key] is not None:
                    rv = wh[ratio_key]
                    if not _is_num(rv) or float(rv) <= 0:
                        errors.append(f"wholesale.{ratio_key} must be > 0 when specified")
                    else:
                        w_norm[ratio_key] = float(rv)
            for bool_key in ("ignore_retail_monthly_cap_for_track_a", "detect_build_version_spof"):
                if bool_key in wh and not isinstance(wh[bool_key], bool):
                    errors.append(f"wholesale.{bool_key} must be a boolean")
            norm["wholesale"] = w_norm

    return len(errors) == 0, errors, norm


def generate_run_id(rfq_norm: dict[str, Any], now: datetime | None = None) -> tuple[str, str]:
    """Generate deterministic `(run_id, rfq_content_hash)` from normalized RFQ."""
    rfq_hash = sha256_json(rfq_norm)
    dt = now if now is not None else datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    ts = dt.strftime("%Y%m%dT%H%M%SZ")
    run_id = f"proc-{ts}-{rfq_hash[:8]}"
    return run_id, rfq_hash
