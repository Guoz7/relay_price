"""V2A micro-probe runner & rolling 7-day Stage 2 aggregator (stdlib only).

Implements the exact Experiment 4 low-cost probe specification:
- check (~80 in + 60 out): streaming connectivity, TTFT, TPOT, finish_reason
- tool  (~350 in + 120 out): function-calling JSON conformance + optional pre/post quota billing drift
- cache (2-turn ~1,200-token prefix): verifies actual prompt cache hit tokens

Authenticity & intelligence modes reuse tools/verify_model.py directly (fresh seeded challenges per run):
- auth    (tier l1_auth): fingerprint + thinking signature round-trip/tamper + dynamic tool + dynamic cache
- iq      (iq_trace + iq_logic + iq_constraints): deterministic, programmatically graded anti-downgrade checks
- context (context_hop): RULER-style 3-hop chain at 15% / 52% / 87% depth, flags silent truncation

Budget circuit breaker: --max-calls caps upstream calls per run; each target's daily_call_cap (default
DEFAULT_DAILY_CALL_CAP) caps calls per station per UTC day, counting calls already logged in today's jsonl.
Dual window: every bucket reports a recent 24h window next to the rolling 7d window, so a station that swaps
to a downgraded pool late in the window raises downgrade_alert immediately.

Usage:
  python tools/probes.py --config data/probe-targets.local.json --mode check
  python tools/probes.py --config data/probe-targets.local.json --mode all --dry-run
  python tools/probes.py --config data/probe-targets.local.json --mode auth --max-calls 120
  python tools/probes.py --config data/probe-targets.local.json --mode iq
  python tools/probes.py --aggregate
"""

from __future__ import annotations

import argparse
import copy
import os
import gzip
import json
import math
import random
import re
import statistics
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"
RUNS_DIR = DATA / "probe-runs"
OUT_PATH = DATA / "probes.json"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))
import verify_model as VM  # noqa: E402

STAGE2_MIN_SAMPLES = 20
STAGE2_MIN_SUCCESS = 0.90
STAGE2_MAX_DRIFT_PCT = 15.0

AUTH_MIN_PASS = 0.85
IQ_MIN_PASS = 0.65
CONTEXT_MIN_PASS = 0.65
DUAL_WINDOW_HOURS = 24
DUAL_WINDOW_MIN_SAMPLES = 2
DUAL_WINDOW_MAX_DROP = 0.25
DEFAULT_DAILY_CALL_CAP = 200

# --- Minimal-cost, identity-neutral liveness policy -------------------------------------------------------------
# Every upstream call is a tiny, ordinary customer-style request: default group (no priority / sandbox lane, no
# special headers), hard-capped output tokens. The probe budget is independent of any sandbox and of the station's
# regular customers. The code below NEVER branches on a domain name: self-operated and third-party stations are
# just targets in the config (PROBE_TARGETS_JSON / PROBE_TARGETS_EXTRA_JSON / --extra-config).
PROBE_MAX_TOKENS: dict[str, int] = {"check": 16, "tool": 64, "cache": 8}
PROBE_MAX_TOKENS_HARD_CAP = 64
# Targets merged from an *extra* config only run these (cheapest) modes unless a route declares `modes` itself.
EXTRA_DEFAULT_MODES: tuple[str, ...] = ("check",)
EXTRA_ENV_VAR = "PROBE_TARGETS_EXTRA_JSON"


def probe_max_tokens(mode: str) -> int:
    """Output-token ceiling for a legacy probe mode (never above the hard cap)."""
    return max(1, min(int(PROBE_MAX_TOKENS.get(mode, 16)), PROBE_MAX_TOKENS_HARD_CAP))


# --- Secret hygiene: nothing written to data/probe-runs, data/probes.json or data/verifications may hold a key ---
_SECRET_CFG_KEY_RE = re.compile(r"^(api[_-]?key|balance[_-]?token|token|secret|password|authorization|x-api-key)$", re.I)
_KEY_LIKE_RE = re.compile(r"\b(?:sk|rk|pk|ak)-[A-Za-z0-9_\-]{8,}|\bBearer\s+[A-Za-z0-9._\-]{8,}", re.I)
REDACTED = "[REDACTED]"


def collect_secrets(obj: Any, _out: set[str] | None = None) -> set[str]:
    """Gather every credential-looking string value in a probe config (any depth)."""
    out: set[str] = _out if _out is not None else set()
    if isinstance(obj, dict):
        for k, v in obj.items():
            if isinstance(v, str) and _SECRET_CFG_KEY_RE.match(str(k)) and len(v.strip()) >= 6:
                out.add(v.strip())
                if v.strip().lower().startswith("bearer "):
                    out.add(v.strip()[7:].strip())
            else:
                collect_secrets(v, out)
    elif isinstance(obj, list):
        for v in obj:
            collect_secrets(v, out)
    return out


def redact_text(s: str, secrets: set[str] | frozenset[str] = frozenset()) -> str:
    for sec in sorted(secrets, key=len, reverse=True):
        if sec and sec in s:
            s = s.replace(sec, REDACTED)
    return _KEY_LIKE_RE.sub(REDACTED, s)


def redact_obj(obj: Any, secrets: set[str] | frozenset[str] = frozenset()) -> Any:
    """Deep-copy `obj` with configured secrets and key-shaped tokens replaced (keys of dicts are scrubbed too)."""
    if isinstance(obj, str):
        return redact_text(obj, secrets)
    if isinstance(obj, dict):
        return {redact_text(k, secrets) if isinstance(k, str) else k: redact_obj(v, secrets) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact_obj(v, secrets) for v in obj]
    return obj


# --- Generic target merging (no identity branch: all targets are equal) ---------------------------------------------
def _route_key(r: dict[str, Any]) -> tuple[str, str, str]:
    return (str(r.get("model") or ""), str(r.get("protocol") or "openai"), str(r.get("group") or ""))


def merge_probe_configs(base: dict[str, Any] | None, *extras: dict[str, Any] | None) -> dict[str, Any]:
    """Merge extra target docs into a base doc, de-duplicated by domain.

    The base target always wins on scalar fields and credentials. For a domain present in both, only routes not
    already present (model, protocol, group) are appended; they keep the extra target's own api_key. Routes that
    come from an extra doc and declare no `modes` are limited to EXTRA_DEFAULT_MODES (liveness only).
    """
    base = base if isinstance(base, dict) else {}
    out: dict[str, Any] = {k: copy.deepcopy(v) for k, v in base.items() if k != "targets"}
    ordered: dict[str, dict[str, Any]] = {}
    for t in base.get("targets") or []:
        if isinstance(t, dict) and str(t.get("domain") or "").strip():
            ordered.setdefault(str(t["domain"]).strip().lower(), copy.deepcopy(t))
    for ex in extras:
        if not isinstance(ex, dict):
            continue
        for k, v in ex.items():
            if k != "targets" and k not in out and not str(k).startswith("_"):
                out[k] = copy.deepcopy(v)
        for t in ex.get("targets") or []:
            if not isinstance(t, dict) or not str(t.get("domain") or "").strip():
                continue
            dom = str(t["domain"]).strip().lower()
            nt = copy.deepcopy(t)
            routes: list[dict[str, Any]] = []
            for r in nt.get("routes") or []:
                if not isinstance(r, dict) or not r.get("model"):
                    continue
                if not r.get("modes"):
                    r["modes"] = list(EXTRA_DEFAULT_MODES)
                if nt.get("api_key") and not r.get("api_key"):
                    r["api_key"] = nt["api_key"]
                routes.append(r)
            nt["routes"] = routes
            if dom not in ordered:
                ordered[dom] = nt
                continue
            have = {_route_key(r) for r in ordered[dom].get("routes") or [] if isinstance(r, dict)}
            cur = ordered[dom].setdefault("routes", [])
            for r in routes:
                if _route_key(r) not in have:
                    have.add(_route_key(r))
                    if not r.get("api_key") and ordered[dom].get("api_key"):
                        r["api_key"] = ordered[dom]["api_key"]
                    cur.append(r)
    out["targets"] = list(ordered.values())
    return out


def load_probe_config(
    config_path: Path | None,
    extra_config_paths: list[Path] | tuple[Path, ...] | None = None,
    extra_json: str | None = None,
) -> dict[str, Any]:
    """Load the base config (optional) and merge generic extra targets from files and/or a JSON string.

    Parse errors never echo file/JSON content (it may contain keys).
    """
    base: dict[str, Any] = {}
    if config_path is not None and Path(config_path).exists():
        base = json.loads(Path(config_path).read_text(encoding="utf-8"))
    extras: list[dict[str, Any]] = []
    for p in extra_config_paths or []:
        p = Path(p)
        if not p.exists():
            continue
        try:
            extras.append(json.loads(p.read_text(encoding="utf-8")))
        except ValueError as e:
            raise ValueError(f"extra probe config {p.name} is not valid JSON ({type(e).__name__})") from None
    if extra_json and extra_json.strip():
        try:
            extras.append(json.loads(extra_json))
        except ValueError as e:
            raise ValueError(f"{EXTRA_ENV_VAR} is not valid JSON ({type(e).__name__})") from None
    return merge_probe_configs(base, *extras)

LEGACY_MODES = ["check", "tool", "cache"]
SUITE_MODES: dict[str, dict[str, Any]] = {
    "auth": {"tier": "l1_auth", "checks": None},
    "iq": {"tier": None, "checks": ["iq_trace", "iq_logic", "iq_constraints"]},
    "context": {"tier": None, "checks": ["context_hop"]},
}
ALL_MODES = LEGACY_MODES + list(SUITE_MODES) + ["all"]
EST_CALLS = {"check": 1, "tool": 1, "cache": 2, "auth": 7, "iq": 3, "context": 1}

# ~1,200-token deterministic prompt prefix used for 2-turn prompt cache hit probes.
CACHE_PREFIX = (
    "You are a strict compliance auditor reviewing API relay technical specifications. "
    "Memorize the following numbered policy clauses and answer only with the requested clause code.\n"
    + "\n".join(
        f"Clause {i:03d}: Relay gateway route R-{i:03d} enforces UTF-8 JSON framing, monotonic request IDs, "
        f"explicit timeout accounting in milliseconds, non-negative token usage fields, and deterministic error codes."
        for i in range(1, 56)
    )
)

TOOL_SCHEMA_OPENAI = [
    {
        "type": "function",
        "function": {
            "name": "get_exchange_rate",
            "description": "Look up the exchange rate between two ISO currency codes.",
            "parameters": {
                "type": "object",
                "properties": {
                    "base": {"type": "string", "description": "Source currency code, e.g. USD"},
                    "target": {"type": "string", "description": "Target currency code, e.g. CNY"},
                },
                "required": ["base", "target"],
            },
        },
    }
]

TOOL_SCHEMA_ANTHROPIC = [
    {
        "name": "get_exchange_rate",
        "description": "Look up the exchange rate between two ISO currency codes.",
        "input_schema": {
            "type": "object",
            "properties": {
                "base": {"type": "string", "description": "Source currency code, e.g. USD"},
                "target": {"type": "string", "description": "Target currency code, e.g. CNY"},
            },
            "required": ["base", "target"],
        },
    }
]


def load_probe_summary(data_dir: Path | None = None) -> dict[str, dict[str, Any]]:
    """Safely load aggregated Stage 2 probe summary from data/probes.json."""
    p = (data_dir or DATA) / "probes.json"
    if not p.exists():
        return {}
    try:
        obj = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}
    stations = obj.get("stations") if isinstance(obj, dict) else None
    return stations if isinstance(stations, dict) else {}


def _http_json(url: str, headers: dict[str, str], payload: dict[str, Any] | None = None, timeout: float = 35.0) -> tuple[int, Any, float]:
    t0 = time.perf_counter()
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=body, headers=headers, method="POST" if body is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
            ms = (time.perf_counter() - t0) * 1000.0
            return resp.status, json.loads(raw), ms
    except urllib.error.HTTPError as e:
        ms = (time.perf_counter() - t0) * 1000.0
        txt = e.read().decode("utf-8", "replace")[:300]
        return e.code, {"error": txt}, ms
    except Exception as e:  # noqa: BLE001
        ms = (time.perf_counter() - t0) * 1000.0
        return 0, {"error": f"{type(e).__name__}: {e}"}, ms


def _fetch_quota_cny(target: dict[str, Any]) -> float | None:
    """Optional New API /api/user/self balance reader for real billing reconciliation."""
    b_url = target.get("balance_url")
    b_tok = target.get("balance_token")
    if not b_url or not b_tok:
        return None
    headers = {"Authorization": f"Bearer {b_tok}", "User-Agent": "RelayPriceProbe/1.0"}
    if target.get("balance_user_id"):
        headers["New-Api-User"] = str(target["balance_user_id"])
    code, data, _ = _http_json(b_url, headers, None, timeout=15.0)
    if code != 200 or not isinstance(data, dict):
        return None
    inner = data.get("data") if isinstance(data.get("data"), dict) else data
    quota = inner.get("quota")
    if not isinstance(quota, (int, float)):
        return None
    quota_per_usd = float(target.get("quota_per_usd", 500000.0))
    topup_cny = float(target.get("topup_cny", 1.0))
    return (float(quota) / quota_per_usd) * topup_cny


def _stream_check_openai(base_url: str, api_key: str, model: str, timeout: float = 35.0) -> dict[str, Any]:
    url = base_url.rstrip("/") + "/chat/completions"
    payload = {
        "model": model,
        "stream": True,
        "stream_options": {"include_usage": True},
        "max_tokens": probe_max_tokens("check"),
        "messages": [
            {"role": "system", "content": "Be concise."},
            {"role": "user", "content": "List 3 primary colors in one short sentence."},
        ],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json", "User-Agent": "RelayPriceProbe/1.0"},
        method="POST",
    )
    t0 = time.perf_counter()
    ttft_ms: float | None = None
    chunks = 0
    finish_reason = None
    usage: dict[str, Any] = {}
    text_len = 0
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = resp.status
            for raw_line in resp:
                line = raw_line.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                part = line[5:].strip()
                if part == "[DONE]":
                    break
                try:
                    ev = json.loads(part)
                except ValueError:
                    continue
                if isinstance(ev.get("usage"), dict) and ev["usage"]:
                    usage = ev["usage"]
                choices = ev.get("choices") or []
                if choices and isinstance(choices[0], dict):
                    delta = choices[0].get("delta") or {}
                    piece = delta.get("content") or delta.get("reasoning_content") or ""
                    if piece:
                        if ttft_ms is None:
                            ttft_ms = (time.perf_counter() - t0) * 1000.0
                        chunks += 1
                        text_len += len(piece)
                    if choices[0].get("finish_reason"):
                        finish_reason = choices[0]["finish_reason"]
            total_ms = (time.perf_counter() - t0) * 1000.0
            out_tok = int(usage.get("completion_tokens") or max(1, chunks))
            tpot_ms = ((total_ms - ttft_ms) / max(1, out_tok - 1)) if (ttft_ms is not None and out_tok > 1) else None
            return {
                "ok": status == 200 and (text_len > 0 or out_tok > 0),
                "http_status": status,
                "ttft_ms": round(ttft_ms, 1) if ttft_ms is not None else None,
                "total_ms": round(total_ms, 1),
                "tpot_ms": round(tpot_ms, 1) if tpot_ms is not None else None,
                "finish_reason": finish_reason,
                "prompt_tokens": usage.get("prompt_tokens"),
                "completion_tokens": usage.get("completion_tokens"),
                "error": None if (status == 200 and text_len > 0) else "empty_stream",
            }
    except urllib.error.HTTPError as e:
        return {
            "ok": False, "http_status": e.code, "ttft_ms": None,
            "total_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "tpot_ms": None, "finish_reason": None, "error": e.read().decode("utf-8", "replace")[:200],
        }
    except Exception as e:  # noqa: BLE001
        return {
            "ok": False, "http_status": 0, "ttft_ms": None,
            "total_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "tpot_ms": None, "finish_reason": None, "error": f"{type(e).__name__}: {e}",
        }


def _stream_check_anthropic(base_url: str, api_key: str, model: str, timeout: float = 35.0) -> dict[str, Any]:
    url = base_url.rstrip("/") + "/messages"
    payload = {
        "model": model,
        "max_tokens": probe_max_tokens("check"),
        "stream": True,
        "messages": [{"role": "user", "content": "List 3 primary colors in one short sentence."}],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
            "User-Agent": "RelayPriceProbe/1.0",
        },
        method="POST",
    )
    t0 = time.perf_counter()
    ttft_ms: float | None = None
    chunks = 0
    finish_reason = None
    in_tok = out_tok = None
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = resp.status
            for raw_line in resp:
                line = raw_line.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                try:
                    ev = json.loads(line[5:].strip())
                except ValueError:
                    continue
                et = ev.get("type")
                if et == "message_start":
                    u = (ev.get("message") or {}).get("usage") or {}
                    in_tok = u.get("input_tokens")
                elif et == "content_block_delta":
                    delta = ev.get("delta") or {}
                    if delta.get("text") or delta.get("thinking"):
                        if ttft_ms is None:
                            ttft_ms = (time.perf_counter() - t0) * 1000.0
                        chunks += 1
                elif et == "message_delta":
                    finish_reason = (ev.get("delta") or {}).get("stop_reason")
                    u = ev.get("usage") or {}
                    if u.get("output_tokens") is not None:
                        out_tok = u.get("output_tokens")
            total_ms = (time.perf_counter() - t0) * 1000.0
            eff_out = int(out_tok or max(1, chunks))
            tpot_ms = ((total_ms - ttft_ms) / max(1, eff_out - 1)) if (ttft_ms is not None and eff_out > 1) else None
            return {
                "ok": status == 200 and chunks > 0,
                "http_status": status,
                "ttft_ms": round(ttft_ms, 1) if ttft_ms is not None else None,
                "total_ms": round(total_ms, 1),
                "tpot_ms": round(tpot_ms, 1) if tpot_ms is not None else None,
                "finish_reason": finish_reason,
                "prompt_tokens": in_tok,
                "completion_tokens": out_tok,
                "error": None if (status == 200 and chunks > 0) else "empty_stream",
            }
    except urllib.error.HTTPError as e:
        return {
            "ok": False, "http_status": e.code, "ttft_ms": None,
            "total_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "tpot_ms": None, "finish_reason": None, "error": e.read().decode("utf-8", "replace")[:200],
        }
    except Exception as e:  # noqa: BLE001
        return {
            "ok": False, "http_status": 0, "ttft_ms": None,
            "total_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "tpot_ms": None, "finish_reason": None, "error": f"{type(e).__name__}: {e}",
        }


def _tool_and_billing_probe(target: dict[str, Any], route: dict[str, Any]) -> dict[str, Any]:
    proto = route.get("protocol", "openai")
    model = route["model"]
    api_key = route.get("api_key") or target["api_key"]
    before_cny = _fetch_quota_cny(target)
    if proto == "anthropic":
        url = target["base_url"].rstrip("/") + "/messages"
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
            "User-Agent": "RelayPriceProbe/1.0",
        }
        payload = {
            "model": model,
            "max_tokens": probe_max_tokens("tool"),
            "tools": TOOL_SCHEMA_ANTHROPIC,
            "tool_choice": {"type": "tool", "name": "get_exchange_rate"},
            "messages": [{"role": "user", "content": "What is the USD to CNY exchange rate? Call get_exchange_rate."}],
        }
        code, data, ms = _http_json(url, headers, payload)
        tool_ok = False
        in_tok = out_tok = None
        if code == 200 and isinstance(data, dict):
            u = data.get("usage") or {}
            in_tok, out_tok = u.get("input_tokens"), u.get("output_tokens")
            for blk in data.get("content") or []:
                if isinstance(blk, dict) and blk.get("type") == "tool_use" and blk.get("name") == "get_exchange_rate":
                    inp = blk.get("input") or {}
                    if isinstance(inp, dict) and inp.get("base") and inp.get("target"):
                        tool_ok = True
                        break
    else:
        url = target["base_url"].rstrip("/") + "/chat/completions"
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "RelayPriceProbe/1.0",
        }
        payload = {
            "model": model,
            "max_tokens": probe_max_tokens("tool"),
            "tools": TOOL_SCHEMA_OPENAI,
            "tool_choice": {"type": "function", "function": {"name": "get_exchange_rate"}},
            "messages": [{"role": "user", "content": "What is the USD to CNY exchange rate? Call get_exchange_rate."}],
        }
        code, data, ms = _http_json(url, headers, payload)
        tool_ok = False
        in_tok = out_tok = None
        if code == 200 and isinstance(data, dict):
            u = data.get("usage") or {}
            in_tok, out_tok = u.get("prompt_tokens"), u.get("completion_tokens")
            choices = data.get("choices") or []
            if choices and isinstance(choices[0], dict):
                tcs = (choices[0].get("message") or {}).get("tool_calls") or []
                for tc in tcs:
                    fn = (tc.get("function") or {}) if isinstance(tc, dict) else {}
                    if fn.get("name") == "get_exchange_rate":
                        try:
                            args = json.loads(fn.get("arguments") or "{}")
                            if isinstance(args, dict) and args.get("base") and args.get("target"):
                                tool_ok = True
                                break
                        except ValueError:
                            pass

    after_cny = _fetch_quota_cny(target) if before_cny is not None else None
    actual_cny = (before_cny - after_cny) if (before_cny is not None and after_cny is not None and before_cny >= after_cny) else None
    drift_pct = None
    in_price = route.get("listed_in_cny")
    out_price = route.get("listed_out_cny")
    if actual_cny is not None and in_tok and out_tok and in_price and out_price:
        expected_cny = (in_tok * float(in_price) + out_tok * float(out_price)) / 1_000_000.0
        if expected_cny > 1e-7:
            drift_pct = round(((actual_cny - expected_cny) / expected_cny) * 100.0, 2)
    return {
        "ok": code == 200,
        "http_status": code,
        "total_ms": round(ms, 1),
        "tool_call_ok": tool_ok,
        "prompt_tokens": in_tok,
        "completion_tokens": out_tok,
        "actual_cny": round(actual_cny, 6) if actual_cny is not None else None,
        "billing_drift_pct": drift_pct,
        "error": None if code == 200 else str((data or {}).get("error", ""))[:200],
    }


def _cache_probe(target: dict[str, Any], route: dict[str, Any]) -> dict[str, Any]:
    proto = route.get("protocol", "openai")
    model = route["model"]
    api_key = route.get("api_key") or target["api_key"]

    def turn(q: str) -> tuple[int, Any, float]:
        if proto == "anthropic":
            url = target["base_url"].rstrip("/") + "/messages"
            headers = {
                "x-api-key": api_key,
                "anthropic-version": "2023-06-01",
                "Content-Type": "application/json",
                "User-Agent": "RelayPriceProbe/1.0",
            }
            payload = {
                "model": model,
                "max_tokens": probe_max_tokens("cache"),
                "system": [{"type": "text", "text": CACHE_PREFIX, "cache_control": {"type": "ephemeral"}}],
                "messages": [{"role": "user", "content": q}],
            }
            return _http_json(url, headers, payload)
        url = target["base_url"].rstrip("/") + "/chat/completions"
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "RelayPriceProbe/1.0",
        }
        payload = {
            "model": model,
            "max_tokens": probe_max_tokens("cache"),
            "messages": [{"role": "system", "content": CACHE_PREFIX}, {"role": "user", "content": q}],
        }
        return _http_json(url, headers, payload)

    c1, d1, m1 = turn("Reply only: R-001")
    if c1 != 200:
        return {"ok": False, "http_status": c1, "total_ms": round(m1, 1), "cache_hit": False, "cached_tokens": 0, "error": str((d1 or {}).get("error", ""))[:200]}
    time.sleep(2.5)
    c2, d2, m2 = turn("Reply only: R-002")
    cached = 0
    if c2 == 200 and isinstance(d2, dict):
        u = d2.get("usage") or {}
        if proto == "anthropic":
            cached = int(u.get("cache_read_input_tokens") or 0)
        else:
            det = u.get("prompt_tokens_details") or {}
            cached = int(det.get("cached_tokens") or u.get("prompt_cache_hit_tokens") or 0)
    return {
        "ok": c2 == 200,
        "http_status": c2,
        "total_ms": round(m2, 1),
        "cache_hit": cached > 0,
        "cached_tokens": cached,
        "error": None if c2 == 200 else str((d2 or {}).get("error", ""))[:200],
    }


_LOW_BALANCE_RE = re.compile(
    r"(?:http\s*402\b|\b402\b|insufficient[\w\s-]{0,16}(?:quota|balance|credit|fund)|quota[_\s-]?exhausted|"
    r"exceeded\s+your\s+current\s+quota|余额不足|额度不足|额度已用尽|账户欠费|请充值)",
    re.I,
)
_TRANSIENT_ERR_RE = re.compile(
    r"(?:http\s*(?:429|500|502|503|504)\b|\b(?:429|502|503|504)\b|rate[_\s-]?limit|too\s+many\s+requests|"
    r"timed?\s*out|timeout|connection\s+reset|temporarily\s+unavailable|bad\s+gateway|service\s+unavailable|"
    r"upstream\s+error|overloaded)",
    re.I,
)


def classify_probe_error(http_status: Any = None, error: Any = None) -> str | None:
    """Classify non-authenticity operational failures so empty wallets or 429/503 never trigger fake verdicts."""
    try:
        code = int(http_status) if http_status is not None else None
    except (TypeError, ValueError):
        code = None
    msg = str(error or "")
    if code == 402 or (msg and _LOW_BALANCE_RE.search(msg)):
        return "low_balance"
    if code in (0, 429, 500, 502, 503, 504) or (msg and _TRANSIENT_ERR_RE.search(msg)):
        return "transient"
    return None


def _suite_probe(target: dict[str, Any], route: dict[str, Any], mode: str, seed: Any = None) -> dict[str, Any]:
    """Run an authenticity / IQ / context suite through verify_model.run_suite (zero duplicated logic)."""
    spec = SUITE_MODES[mode]
    ctx_tokens = route.get("context_tokens") or target.get("context_tokens") or VM.CLI_CONTEXT_TOKENS["def"]
    try:
        rep = VM.run_suite(
            target["base_url"], route.get("api_key") or target["api_key"], route["model"],
            protocol=route.get("protocol", "openai"), checks=spec["checks"], tier=spec["tier"],
            seed=seed, context_tokens=ctx_tokens,
        )
    except ValueError as e:
        return {"ok": False, "calls": 0, "error": f"ValueError: {e}"}
    return suite_record(mode, rep)


def suite_record(mode: str, rep: dict[str, Any]) -> dict[str, Any]:
    """Flatten a run_suite report into one probe-run record (no prompts, no keys, no raw upstream text)."""
    results = rep.get("results") or []
    by_id = {x.get("id"): x.get("status") for x in results}
    auth_st = [by_id[c] for c in VM.AUTH_CHECKS if c in by_id]
    iq_st = [by_id[c] for c in ("iq_trace", "iq_logic", "iq_constraints") if c in by_id]
    tamper = bool(rep.get("tamper_accepted"))
    ff = rep.get("fail_fast")
    ev_errors = [
        str(x["evidence"].get("error") or "")
        for x in results
        if isinstance(x.get("evidence"), dict) and x["evidence"].get("error")
    ]
    ev_codes = [
        x["evidence"].get("http_status") or x["evidence"].get("status")
        for x in results
        if isinstance(x.get("evidence"), dict) and (x["evidence"].get("http_status") or x["evidence"].get("status"))
    ]
    err_blob = " | ".join([str(ff or "")] + ev_errors).strip(" |")
    is_ok = not ff and bool(results) and not all(
        isinstance(x.get("evidence"), dict) and "error" in x["evidence"] for x in results
    )
    err_kind = None
    if not is_ok and not tamper:
        for c in ev_codes:
            err_kind = classify_probe_error(c, err_blob)
            if err_kind:
                break
        if not err_kind:
            err_kind = classify_probe_error(None, err_blob)
    rec: dict[str, Any] = {
        "ok": is_ok,
        "calls": int(rep.get("upstream_calls") or 0),
        "seed": rep.get("seed"),
        "tier": rep.get("tier"),
        "checks": rep.get("checks"),
        "score": rep.get("score"),
        "auth_score": rep.get("auth_score"),
        "iq_score": rep.get("iq_score"),
        "level": rep.get("level"),
        "veto": rep.get("veto") or [],
        "tamper_accepted": tamper,
        "statuses": by_id,
        "error": ff or (ev_errors[0][:200] if (not is_ok and ev_errors) else None),
    }
    if err_kind == "low_balance":
        rec["low_balance"] = True
    elif err_kind == "transient":
        rec["transient_error"] = True

    # Never emit auth_pass/iq_pass/context_ok when fail_fast or operational errors stopped execution before grading.
    if (is_ok or tamper) and not (err_kind in ("low_balance", "transient") and not tamper):
        if auth_st:
            rec["auth_pass"] = (not tamper) and all(st != "fail" for st in auth_st)
        if iq_st:
            rec["iq_pass"] = all(st != "fail" for st in iq_st)
        if "context_hop" in by_id:
            rec["context_ok"] = by_id["context_hop"] == "pass"
            ev = next((x.get("evidence") for x in results if x.get("id") == "context_hop"), None)
            if isinstance(ev, dict):
                for k in ("prompt_tokens", "est_tokens", "token_ratio_pct", "token_flag"):
                    if k in ev:
                        rec[k] = ev[k]
    rec["verified_tier"] = record_tier(mode, rec)
    return rec


def record_tier(mode: str, rec: dict[str, Any]) -> str:
    if mode == "auth":
        return "L1" if rec.get("auth_pass") else "L0"
    if mode == "iq":
        return "L2" if rec.get("iq_pass") else "L0"
    if mode == "context":
        return "L3" if rec.get("context_ok") else "L0"
    return "L0"


def calls_logged_today(runs_dir: Path, day: str) -> dict[str, int]:
    """Upstream calls already spent per station in today's jsonl (budget circuit breaker input)."""
    spent: dict[str, int] = defaultdict(int)
    f = runs_dir / f"{day}.jsonl"
    if not f.exists():
        return spent
    for line in f.read_text(encoding="utf-8").splitlines():
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if not isinstance(rec, dict) or rec.get("dry_run") or not rec.get("domain"):
            continue
        n = rec.get("calls")
        spent[rec["domain"]] += int(n) if isinstance(n, int) and n >= 0 else EST_CALLS.get(str(rec.get("mode")), 1)
    return spent


def _suite_failed_fidelity(mode: str, res: dict[str, Any]) -> bool:
    if res.get("low_balance") or res.get("transient_error"):
        return False
    if mode == "auth":
        return res.get("auth_pass") is False
    if mode == "iq":
        return res.get("iq_pass") is False
    if mode == "context":
        return res.get("context_ok") is False
    return False


def run_probes(
    config_path: Path,
    mode: str,
    dry_run: bool = False,
    runs_dir: Path | None = None,
    max_calls: int | None = None,
    confirm_failures: bool = False,
    confirm_delay: float = 5.0,
    jitter_max: float = 0.0,
    extra_config_paths: list[Path] | tuple[Path, ...] | None = None,
    extra_json: str | None = None,
) -> list[dict[str, Any]]:
    cfg = load_probe_config(config_path, extra_config_paths, extra_json)
    secrets = collect_secrets(cfg)
    targets = cfg.get("targets") or []
    if mode not in ALL_MODES:
        raise ValueError(f"mode 仅支持 {' / '.join(ALL_MODES)}")
    modes = list(LEGACY_MODES) if mode == "all" else [mode]
    if not dry_run and jitter_max > 0:
        time.sleep(random.uniform(0.0, float(jitter_max)))
    now = datetime.now(timezone.utc)
    out_dir = runs_dir or RUNS_DIR
    records: list[dict[str, Any]] = []
    spent_today = calls_logged_today(out_dir, now.strftime("%Y-%m-%d"))
    default_cap = int(cfg.get("daily_call_cap") or DEFAULT_DAILY_CALL_CAP)
    run_calls = 0

    for tgt in targets:
        if not tgt.get("enabled", True):
            continue
        dom = tgt["domain"]
        cap = int(tgt.get("daily_call_cap") or default_cap)
        for rt in tgt.get("routes") or []:
            canon = rt.get("canonical") or rt["model"]
            proto = rt.get("protocol", "openai")
            for m in modes:
                allowed = rt.get("modes") or tgt.get("modes")
                if allowed and m not in allowed:
                    continue
                est = EST_CALLS.get(m, 1)
                skip = None
                if max_calls is not None and run_calls + est > max_calls:
                    skip = f"本轮预算 --max-calls={max_calls} 已用尽"
                elif spent_today[dom] + est > cap:
                    skip = f"站点当日调用上限 daily_call_cap={cap} 已用尽"
                if skip:
                    records.append({
                        "ts": now.isoformat(), "domain": dom, "canonical": canon, "model": rt["model"],
                        "protocol": proto, "mode": m, "ok": False, "budget_skipped": True, "skip_reason": skip,
                        **({"dry_run": True} if dry_run else {}),
                    })
                    continue
                if dry_run:
                    run_calls += est
                    spent_today[dom] += est
                    planned: dict[str, Any] = {
                        "ts": now.isoformat(), "domain": dom, "canonical": canon,
                        "model": rt["model"], "protocol": proto, "mode": m, "dry_run": True, "est_calls": est,
                    }
                    if m in SUITE_MODES:
                        planned["planned_checks"] = VM.parse_checks(SUITE_MODES[m]["checks"], SUITE_MODES[m]["tier"] or VM.DEFAULT_TIER)
                    records.append(planned)
                    continue
                if m in SUITE_MODES:
                    res = _suite_probe(tgt, rt, m)
                    if res.get("tamper_accepted"):
                        res["confirmed_failure"] = True
                        res["confirm_reprobe"] = "tamper_immediate"
                    elif confirm_failures and _suite_failed_fidelity(m, res):
                        c1 = int(res.get("calls") or est)
                        within_max = max_calls is None or (run_calls + c1 + est <= max_calls)
                        within_cap = spent_today[dom] + c1 + est <= cap
                        if within_max and within_cap:
                            if confirm_delay > 0:
                                time.sleep(confirm_delay)
                            retry_seed = random.SystemRandom().randrange(1, 2**31 - 1)
                            res2 = _suite_probe(tgt, rt, m, seed=retry_seed)
                            total_calls = c1 + int(res2.get("calls") or 0)
                            if res2.get("tamper_accepted"):
                                res = {**res2, "calls": total_calls, "confirmed_failure": True, "confirm_reprobe": "confirmed_tamper"}
                            elif not _suite_failed_fidelity(m, res2) and not res2.get("low_balance") and not res2.get("transient_error"):
                                res = {**res2, "calls": total_calls, "flaky_recovered": True, "confirm_reprobe": "recovered"}
                            elif res2.get("low_balance") or res2.get("transient_error"):
                                # Keep first result untouched if retry hit operational blip
                                res["calls"] = total_calls
                                res["confirm_reprobe"] = "retry_operational_error"
                            else:
                                res = {**res2, "calls": total_calls, "confirmed_failure": True, "confirm_reprobe": "confirmed"}
                elif m == "check":
                    rk = rt.get("api_key") or tgt["api_key"]
                    res = (
                        _stream_check_anthropic(tgt["base_url"], rk, rt["model"])
                        if proto == "anthropic"
                        else _stream_check_openai(tgt["base_url"], rk, rt["model"])
                    )
                elif m == "tool":
                    res = _tool_and_billing_probe(tgt, rt)
                else:
                    res = _cache_probe(tgt, rt)
                if m not in SUITE_MODES and not res.get("ok"):
                    ek = classify_probe_error(res.get("http_status"), res.get("error"))
                    if ek == "low_balance":
                        res["low_balance"] = True
                    elif ek == "transient":
                        res["transient_error"] = True
                if not isinstance(res.get("calls"), int):
                    res["calls"] = 2 if (m == "cache" and res.get("ok")) else 1
                run_calls += res["calls"]
                spent_today[dom] += res["calls"]
                rec = {
                    "ts": datetime.now(timezone.utc).isoformat(),
                    "domain": dom,
                    "canonical": canon,
                    "model": rt["model"],
                    "group": rt.get("group"),
                    "protocol": proto,
                    "mode": m,
                    **({"max_tokens": probe_max_tokens(m)} if m in PROBE_MAX_TOKENS else {}),
                    **res,
                }
                records.append(redact_obj(rec, secrets))

    records = redact_obj(records, secrets)
    to_write = [r for r in records if not r.get("budget_skipped")]
    if not dry_run and to_write:
        out_dir.mkdir(parents=True, exist_ok=True)
        day_file = out_dir / f"{now.strftime('%Y-%m-%d')}.jsonl"
        with day_file.open("a", encoding="utf-8") as fh:
            for rec in to_write:
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    return records


def _rate(flags: list[bool]) -> float | None:
    return round(sum(flags) / len(flags), 4) if flags else None


def _fidelity(rows: list[dict[str, Any]]) -> dict[str, Any]:
    auth = [bool(r["auth_pass"]) for r in rows if isinstance(r.get("auth_pass"), bool)]
    iq = [bool(r["iq_pass"]) for r in rows if isinstance(r.get("iq_pass"), bool)]
    ctx = [bool(r["context_ok"]) for r in rows if isinstance(r.get("context_ok"), bool)]
    return {
        "auth_samples": len(auth),
        "auth_pass_rate": _rate(auth),
        "iq_samples": len(iq),
        "iq_pass_rate": _rate(iq),
        "context_samples": len(ctx),
        "context_pass_rate": _rate(ctx),
        "tamper_accepted_count": sum(1 for r in rows if r.get("tamper_accepted") is True),
    }


def verified_tier(f: dict[str, Any]) -> str:
    """Highest verification tier the bucket currently holds: L0 (none) / L1 auth / L2 +IQ / L3 +long context."""
    a, q, c = f.get("auth_pass_rate"), f.get("iq_pass_rate"), f.get("context_pass_rate")
    if f.get("tamper_accepted_count") or a is None or a < AUTH_MIN_PASS:
        return "L0"
    if q is None or q < IQ_MIN_PASS:
        return "L1"
    if c is None or c < CONTEXT_MIN_PASS:
        return "L2"
    return "L3"


def downgrade_signals(week: dict[str, Any], recent: dict[str, Any]) -> list[str]:
    """Dual-window check: a sudden pool swap in the last 24h must surface even if the 7d average still looks fine."""
    reasons: list[str] = []
    if recent.get("tamper_accepted_count"):
        reasons.append(f"近 {DUAL_WINDOW_HOURS}h 篡改签名被接受 {recent['tamper_accepted_count']} 次")
    for key, n_key, floor, label in (
        ("auth_pass_rate", "auth_samples", AUTH_MIN_PASS, "真伪"),
        ("iq_pass_rate", "iq_samples", IQ_MIN_PASS, "智商"),
        ("context_pass_rate", "context_samples", CONTEXT_MIN_PASS, "长文多跳"),
    ):
        r = recent.get(key)
        if r is None or recent.get(n_key, 0) < DUAL_WINDOW_MIN_SAMPLES:
            continue
        w = week.get(key)
        if r < floor:
            reasons.append(f"近 {DUAL_WINDOW_HOURS}h {label}通过率 {r:.0%}（低于 {floor:.0%}）")
        elif w is not None and w - r >= DUAL_WINDOW_MAX_DROP:
            reasons.append(f"近 {DUAL_WINDOW_HOURS}h {label}通过率 {r:.0%}，较 7 天均值 {w:.0%} 骤降")
    return reasons


def _summarize_bucket(rows: list[dict[str, Any]], window_days: int, now: datetime | None = None) -> dict[str, Any]:
    total = len(rows)
    ok_n = sum(1 for r in rows if r.get("ok"))
    sr = ok_n / total if total else 0.0
    ttfts = sorted(float(r["ttft_ms"]) for r in rows if isinstance(r.get("ttft_ms"), (int, float)))
    tpots = sorted(float(r["tpot_ms"]) for r in rows if isinstance(r.get("tpot_ms"), (int, float)))
    tools = [bool(r.get("tool_call_ok")) for r in rows if r.get("mode") == "tool" and r.get("ok")]
    caches = [bool(r.get("cache_hit")) for r in rows if r.get("mode") == "cache" and r.get("ok")]
    drifts = [float(r["billing_drift_pct"]) for r in rows if type(r.get("billing_drift_pct")) in (int, float)
              and math.isfinite(r["billing_drift_pct"])]

    by_day: dict[str, list[bool]] = defaultdict(list)
    for r in rows:
        day = str(r.get("ts") or "")[:10]
        if day:
            by_day[day].append(bool(r.get("ok")))
    daily = [[d, sum(v), len(v)] for d, v in sorted(by_day.items())[-window_days:]]

    med_drift = round(statistics.median(drifts), 2) if drifts else None
    fid_rows = [
        r for r in rows
        if (r.get("ok") or r.get("tamper_accepted"))
        and not r.get("low_balance")
        and not r.get("transient_error")
    ]
    fid = _fidelity(fid_rows)
    ref_now = now or datetime.now(timezone.utc)
    recent_cut = (ref_now - timedelta(hours=DUAL_WINDOW_HOURS)).isoformat()
    recent_rows = [r for r in rows if str(r.get("ts") or "") >= recent_cut]
    recent_fid_rows = [
        r for r in recent_rows
        if (r.get("ok") or r.get("tamper_accepted"))
        and not r.get("low_balance")
        and not r.get("transient_error")
    ]
    recent = _fidelity(recent_fid_rows)
    recent["samples"] = len(recent_rows)

    lb_rows = [r for r in rows if r.get("low_balance")]
    recent_lb_ts = max((str(r.get("ts") or "") for r in recent_rows if r.get("low_balance")), default="")
    recent_ok_ts = max((str(r.get("ts") or "") for r in recent_rows if r.get("ok")), default="")
    low_balance_alert = bool(recent_lb_ts and recent_lb_ts >= recent_ok_ts)

    alerts = downgrade_signals(fid, recent)
    fidelity_ok = (
        not fid["tamper_accepted_count"]
        and (fid["auth_pass_rate"] is None or fid["auth_pass_rate"] >= AUTH_MIN_PASS)
        and (fid["iq_pass_rate"] is None or fid["iq_pass_rate"] >= IQ_MIN_PASS)
        and not alerts
    )
    passed = (
        total >= STAGE2_MIN_SAMPLES
        and sr >= STAGE2_MIN_SUCCESS
        and med_drift is not None and abs(med_drift) <= STAGE2_MAX_DRIFT_PCT
        and fidelity_ok
    )
    return {
        "window_days": window_days,
        "total_samples": total,
        "ok_samples": ok_n,
        "success_rate": round(sr, 4),
        "avg_ttft_ms": round(statistics.median(ttfts), 1) if ttfts else None,
        "p95_ttft_ms": round(ttfts[min(len(ttfts) - 1, int(len(ttfts) * 0.95))], 1) if ttfts else None,
        "avg_tpot_ms": round(statistics.median(tpots), 1) if tpots else None,
        "tool_call_pass_rate": round(sum(tools) / len(tools), 4) if tools else None,
        "cache_hit_rate": round(sum(caches) / len(caches), 4) if caches else None,
        "billing_drift_pct": med_drift,
        "billing_samples": len(drifts),
        **fid,
        "verified_tier": verified_tier(fid),
        "window_24h": recent,
        "downgrade_alert": bool(alerts),
        "downgrade_reasons": alerts,
        "low_balance_count": len(lb_rows),
        "low_balance_alert": low_balance_alert,
        "passed_stage2": passed,
        "last_probed_at": max((str(r.get("ts") or "") for r in rows), default=""),
        "daily": daily,
    }


def aggregate_runs(runs_dir: Path | None = None, out_path: Path | None = None, window_days: int = 7, now: datetime | None = None) -> dict[str, Any]:
    rdir = runs_dir or RUNS_DIR
    now = now or datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=window_days)).isoformat()
    by_station: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_route = defaultdict(lambda: defaultdict(list))
    by_group = defaultdict(lambda: defaultdict(list))
    if rdir.exists():
        for f in sorted(rdir.glob("*.jsonl")):
            for line in f.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                if rec.get("dry_run") or rec.get("budget_skipped") or str(rec.get("ts") or "") < cutoff:
                    continue
                dom = rec.get("domain")
                canon = rec.get("canonical") or rec.get("model")
                if not dom:
                    continue
                by_station[dom].append(rec)
                if canon:
                    by_route[dom][canon].append(rec)
                    by_group[dom][str(rec.get("group") or "").strip(), canon].append(rec)

    stations_out: dict[str, Any] = {}
    for dom, rows in sorted(by_station.items()):
        s_sum = _summarize_bucket(rows, window_days, now)
        routes_out = {}
        for canon, r_rows in sorted(by_route[dom].items()):
            routes_out[canon] = _summarize_bucket(r_rows, window_days, now)
        # Keep legacy model totals, but never certify a mixture of different routes.
        grouped: dict[str, dict[str, Any]] = {}
        for (group, model), bucket in sorted(by_group[dom].items()):
            grouped.setdefault(group, {})[model] = _summarize_bucket(bucket, window_days, now)
        for model, summary in routes_out.items():
            if sum(model in models for models in grouped.values()) > 1:
                summary["passed_stage2"] = False
        if len(by_group[dom]) != 1 or sum(map(len, by_group[dom].values())) != len(rows):
            s_sum["passed_stage2"] = False
        s_sum["group_routes"] = grouped
        s_sum["routes"] = routes_out
        stations_out[dom] = s_sum

    doc = {
        "generated_at": now.isoformat(),
        "window_days": window_days,
        "stations": stations_out,
    }
    target_out = out_path or OUT_PATH
    target_out.parent.mkdir(parents=True, exist_ok=True)
    target_out.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return doc


_PREFERRED_PROBE_MODELS: tuple[str, ...] = (
    "claude-sonnet-5-5",
    "claude-opus-5-5",
    "gpt-6.1-sol",
    "gpt-6-astra",
    "gemini-4-carbon",
    "gemini-3.8-flash",
    "deepseek-v4.1-flash",
    "deepseek-chat",
    "gpt-4o-mini",
    "claude-haiku-5-5",
)


def _pick_routes_for_domain(data_dir: Path, dom: str, key_meta: dict[str, Any], max_routes: int = 2) -> list[dict[str, Any]]:
    """Choose up to `max_routes` high-signal chat routes, prioritizing already-verified `tested_model` and group-enabled models."""
    grp = str(key_meta.get("group") or "default")
    raw_file = data_dir / "raw" / f"{dom}.json.gz"
    models_found: list[str] = []
    if raw_file.is_file():
        try:
            snap = json.loads(gzip.decompress(raw_file.read_bytes()).decode("utf-8", "replace"))
            pr = snap.get("pricing") if isinstance(snap, dict) else None
            rows = pr.get("data") if isinstance(pr, dict) and isinstance(pr.get("data"), list) else []
            for r in rows:
                if not isinstance(r, dict) or not r.get("model_name"):
                    continue
                egs = r.get("enable_groups")
                if isinstance(egs, list) and egs and grp not in egs:
                    continue
                models_found.append(str(r["model_name"]).strip())
        except Exception:
            pass
    by_lower = {m.lower(): m for m in models_found}
    chosen: list[str] = []
    tested = str(key_meta.get("tested_model") or "").strip()
    if tested:
        chosen.append(tested)
    for pref in _PREFERRED_PROBE_MODELS:
        if len(chosen) >= max_routes:
            break
        if pref in by_lower and by_lower[pref] not in chosen:
            chosen.append(by_lower[pref])
    if not chosen and models_found:
        chosen.append(models_found[0])
    routes: list[dict[str, Any]] = []
    for m in chosen[:max_routes]:
        proto = "anthropic" if m.lower().startswith("claude-") else "openai"
        routes.append({"canonical": m, "model": m, "protocol": proto, "group": grp})
    return routes


def sync_probe_targets(
    data_dir: Path = DATA,
    out_path: Path | None = None,
    *,
    top_n: int = 30,
    max_auto_targets: int = 25,
    daily_call_cap: int = 60,
) -> dict[str, Any]:
    """Build or update gitignored `probe-targets.local.json` from existing manual entries + `probe-keys.local.json`.

    Manual targets already in `out_path` are always preserved verbatim. Raw API keys are NEVER printed.
    """
    target_file = out_path or (data_dir / "probe-targets.local.json")
    existing_doc: dict[str, Any] = {}
    if target_file.is_file():
        try:
            existing_doc = json.loads(target_file.read_text(encoding="utf-8"))
        except Exception:
            existing_doc = {}
    existing_targets = existing_doc.get("targets") if isinstance(existing_doc.get("targets"), list) else []
    by_dom: dict[str, dict[str, Any]] = {}
    manual_count = 0
    for t in existing_targets:
        if isinstance(t, dict) and t.get("domain"):
            d = str(t["domain"]).strip().lower()
            by_dom[d] = t
            if not t.get("auto_synced"):
                manual_count += 1

    # Load ranking order from dist/station-index.json if available, else stations-state.json
    ranked_domains: list[str] = []
    idx_models: dict[str, int] = {}
    idx_file = data_dir.parent / "dist" / "station-index.json"
    if idx_file.is_file():
        try:
            idx_doc = json.loads(idx_file.read_text(encoding="utf-8"))
            for r in (idx_doc.get("rows") or []):
                if isinstance(r, dict) and r.get("d"):
                    dom_l = str(r["d"]).lower()
                    ranked_domains.append(dom_l)
                    if isinstance(r.get("m"), int):
                        idx_models[dom_l] = r["m"]
        except Exception:
            pass
    st_file = data_dir / "stations-state.json"
    st_map: dict[str, Any] = {}
    if st_file.is_file():
        try:
            st_map = json.loads(st_file.read_text(encoding="utf-8"))
        except Exception:
            st_map = {}
    rank_pos = {d: i for i, d in enumerate(ranked_domains)}

    keys_file = data_dir / "probe-keys.local.json"
    pkeys: dict[str, Any] = {}
    if keys_file.is_file():
        try:
            pkeys = json.loads(keys_file.read_text(encoding="utf-8"))
        except Exception:
            pkeys = {}

    candidates: list[tuple[int, str, dict[str, Any]]] = []
    for dom, km in pkeys.items():
        if not isinstance(km, dict):
            continue
        d = str(dom).strip().lower()
        key = str(km.get("api_key") or "").strip()
        quota = km.get("quota")
        if not key or key == "sk-REPLACE_ME" or (isinstance(quota, (int, float)) and quota <= 0):
            continue
        if d in by_dom and not by_dom[d].get("auto_synced"):
            continue
        candidates.append((rank_pos.get(d, 999999), d, km))
    candidates.sort(key=lambda x: (x[0], x[1]))

    added_auto = 0
    for _, d, km in candidates[:max_auto_targets]:
        routes = _pick_routes_for_domain(data_dir, d, km, max_routes=2)
        if not routes:
            continue
        base = str(km.get("base_url") or f"https://{d}").rstrip("/")
        if not base.endswith("/v1"):
            base = base + "/v1"
        by_dom[d] = {
            "domain": d,
            "enabled": True,
            "auto_synced": True,
            "base_url": base,
            "api_key": str(km["api_key"]).strip(),
            "daily_call_cap": daily_call_cap,
            "routes": routes,
        }
        added_auto += 1

    ordered_targets = sorted(by_dom.values(), key=lambda t: (rank_pos.get(str(t["domain"]).lower(), 999999), str(t["domain"]).lower()))
    out_doc = {
        "_comment": "Auto-synced local sentinel targets (gitignored). Manual targets are preserved; paste into GitHub Secret PROBE_TARGETS_JSON to activate cloud v2-probes.",
        "daily_call_cap": int(existing_doc.get("daily_call_cap") or daily_call_cap),
        "targets": ordered_targets,
    }
    target_file.parent.mkdir(parents=True, exist_ok=True)
    target_file.write_text(json.dumps(out_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    top_gaps: list[dict[str, Any]] = []
    for d in ranked_domains[:top_n]:
        if d in by_dom and by_dom[d].get("enabled", True):
            continue
        meta = st_map.get(d) if isinstance(st_map, dict) else None
        top_gaps.append({
            "domain": d,
            "rank": rank_pos.get(d, 0) + 1,
            "models": idx_models.get(d) or (meta or {}).get("parsed") or (meta or {}).get("models_count"),
        })

    return {
        "out": str(target_file),
        "total_targets": len(ordered_targets),
        "manual_preserved": manual_count,
        "auto_synced": added_auto,
        "top_n": top_n,
        "top_covered": top_n - len(top_gaps),
        "top_gaps_sample": top_gaps[:15],
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="V2A micro-probe runner & Stage 2 aggregator")
    ap.add_argument("--config", type=Path, default=DATA / "probe-targets.local.json")
    ap.add_argument("--extra-config", type=Path, action="append", default=[],
                    help="Extra target config merged (de-duplicated by domain) into --config; repeatable. Extra routes run "
                         "liveness-only (check) unless they declare `modes`. Also reads env PROBE_TARGETS_EXTRA_JSON.")
    ap.add_argument("--mode", choices=ALL_MODES, default="check",
                    help="check/tool/cache/all = 连通与计费; auth = L1 真伪; iq = 智商抽检; context = 长文多跳防截断")
    ap.add_argument("--max-calls", type=int, default=None, help="Budget circuit breaker: max upstream calls this run")
    ap.add_argument("--confirm-failures", action="store_true",
                    help="Re-probe once with a fresh random seed before confirming auth/iq/context failures")
    ap.add_argument("--confirm-delay", type=float, default=5.0, help="Cooldown seconds before confirmation re-probe")
    ap.add_argument("--jitter-max", type=float, default=0.0, help="Optional random startup jitter in seconds (anti-detection)")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--aggregate", action="store_true", help="Only aggregate existing probe-runs/*.jsonl -> data/probes.json")
    ap.add_argument("--sync-targets", action="store_true",
                    help="Sync active local keys from data/probe-keys.local.json into --config (preserving manual targets)")
    ap.add_argument("--top-n", type=int, default=30, help="Top-N ranked stations to audit for sentinel target coverage")
    ap.add_argument("--window-days", type=int, default=7)
    args = ap.parse_args()

    if args.sync_targets:
        rep = sync_probe_targets(DATA, args.config, top_n=args.top_n)
        print(json.dumps(rep, ensure_ascii=False, indent=2))
        return

    if args.aggregate:
        doc = aggregate_runs(window_days=args.window_days)
        print(json.dumps({"stations": len(doc["stations"]), "out": str(OUT_PATH)}, ensure_ascii=False))
        return

    extra_json = os.environ.get(EXTRA_ENV_VAR) or None
    if not args.config.exists() and not args.extra_config and not extra_json:
        sys.exit(f"probe target config not found: {args.config} (copy data/probe-targets.example.json first)")
    try:
        recs = run_probes(
            args.config,
            args.mode,
            dry_run=args.dry_run,
            max_calls=args.max_calls,
            confirm_failures=args.confirm_failures,
            confirm_delay=args.confirm_delay,
            jitter_max=args.jitter_max,
            extra_config_paths=args.extra_config,
            extra_json=extra_json,
        )
    except ValueError as e:  # config parse errors never echo content (may hold keys)
        sys.exit(str(e))
    skipped = sum(1 for r in recs if r.get("budget_skipped"))
    if args.dry_run:
        print(json.dumps({"dry_run_planned": len(recs), "sample": recs[:5]}, ensure_ascii=False, indent=2))
        return
    doc = aggregate_runs(window_days=args.window_days)
    ok_n = sum(1 for r in recs if r.get("ok"))
    lb_n = sum(1 for r in recs if r.get("low_balance"))
    print(json.dumps({"probed": len(recs) - skipped, "budget_skipped": skipped, "ok": ok_n,
                      "low_balance": lb_n, "stations_aggregated": len(doc["stations"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()
