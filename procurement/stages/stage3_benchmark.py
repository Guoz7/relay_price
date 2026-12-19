"""Stage 3 standardized enterprise PoC benchmark runner (Gate 2 enforced, secret-redacted)."""

from __future__ import annotations

import json
import math
import re
import statistics
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from procurement.lib.gate import check_gate
from procurement.lib.routes import FIELDS, complete, identity, route_key, route_id
from procurement.lib.loader import load_frozen_bundle

_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from tools.probes import (  # noqa: E402
    CACHE_PREFIX,
    TOOL_SCHEMA_ANTHROPIC,
    TOOL_SCHEMA_OPENAI,
    classify_probe_error,
    collect_secrets,
    probe_max_tokens,
    redact_obj,
    redact_text,
)

MAX_TOKENS_CEILING = 64
DEFAULT_EST_COST_PER_CALL_CNY = 0.002

ENTERPRISE_BENCHMARK_CASES: tuple[dict[str, Any], ...] = (
    {
        "id": "connectivity_protocol",
        "name": "基础连通与模型回显",
        "max_tokens": 16,
        "est_calls": 1,
        "description": "Basic connectivity and response.model echo check.",
    },
    {
        "id": "tool_calling_anti_empty",
        "name": "Tool Calling Chat vs Responses 防吞工具对比",
        "max_tokens": 64,
        "est_calls": 2,
        "description": "Compare Chat vs Responses with tool schema to detect stop-with-empty-content.",
    },
    {
        "id": "prompt_cache_hit",
        "name": "Prompt Cache 命中核验",
        "max_tokens": 8,
        "est_calls": 2,
        "description": "Two-turn shared prefix check verifying cached_tokens > 0.",
    },
    {
        "id": "non_default_param_boundary",
        "name": "非默认参数显式边界探测",
        "max_tokens": 16,
        "est_calls": 1,
        "description": "Explicit temperature=0.3 probe; records HTTP 400 rejection without stripping.",
    },
    {
        "id": "mini_concurrency_stability",
        "name": "3 并发短请求稳定性",
        "max_tokens": 16,
        "est_calls": 3,
        "description": "3 concurrent short requests measuring P50/P95 latency and error rate.",
    },
)

GEMINI_WHOLESALE_BENCHMARK_CASES: tuple[dict[str, Any], ...] = (
    {
        "id": "gemini_native_connectivity",
        "name": "Gemini 原生协议连通与 modelVersion 回显",
        "max_tokens": 16,
        "est_calls": 1,
        "description": "Native POST /v1beta/models/{model}:generateContent check with modelVersion echo verification.",
    },
    {
        "id": "gemini_function_calling_integrity",
        "name": "Gemini 原生 Function Calling 与防吞工具核验",
        "max_tokens": 64,
        "est_calls": 1,
        "description": "Native functionDeclarations + toolConfig(ANY) check catching STOP-with-empty-content tool swallowing.",
    },
    {
        "id": "gemini_system_and_cache_accounting",
        "name": "Gemini systemInstruction 与 Context Cache 计数核验",
        "max_tokens": 8,
        "est_calls": 2,
        "description": "Two-turn native systemInstruction + shared prefix check capturing cachedContentTokenCount & usageMetadata.",
    },
    {
        "id": "gemini_param_and_thinking_boundary",
        "name": "Gemini 非默认参数与 thinkingConfig 显式边界探测",
        "max_tokens": 16,
        "est_calls": 1,
        "description": "Explicit temperature=0.3 and thinkingBudget probe; records HTTP 400 rejection without stripping.",
    },
    {
        "id": "gemini_wholesale_burst_stability",
        "name": "Gemini 批发 5 并发突发与限流稳定性",
        "max_tokens": 16,
        "est_calls": 5,
        "description": "5 concurrent native generateContent requests measuring P50/P95, 429 rate-limit count, and 5xx count.",
    },
)

TOOL_SCHEMA_GEMINI: list[dict[str, Any]] = [
    {
        "functionDeclarations": [
            {
                "name": "get_exchange_rate",
                "description": "Look up exchange rate between two ISO currency codes.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "base": {"type": "STRING", "description": "Source ISO currency code, e.g. USD"},
                        "quote": {"type": "STRING", "description": "Target ISO currency code, e.g. CNY"},
                    },
                    "required": ["base", "quote"],
                },
            }
        ]
    }
]


def safe_domain(domain: str) -> str:
    """Return filesystem-safe lowercase domain identifier."""
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", domain.strip().lower()).strip("_")
    return cleaned or "unknown-domain"


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).isoformat()


def read_json(path: Path) -> Any:
    """Read UTF-8 JSON file."""
    return json.loads(path.read_text(encoding="utf-8"))


def write_redacted_json(path: Path, payload: Any, secrets: set[str] | frozenset[str] = frozenset()) -> None:
    """Redact secrets from payload and write deterministically formatted UTF-8 JSON."""
    path.parent.mkdir(parents=True, exist_ok=True)
    clean_obj = redact_obj(payload, secrets)
    raw = json.dumps(clean_obj, ensure_ascii=False, indent=2) + "\n"
    raw = redact_text(raw, secrets)
    path.write_text(raw, encoding="utf-8")


def _case_max_tokens(case_id: str, configured: int) -> int:
    """Enforce enterprise PoC hard ceiling of max_tokens <= 64."""
    probe_mode = {"connectivity_protocol": "check", "tool_calling_anti_empty": "tool", "prompt_cache_hit": "cache"}.get(
        case_id
    )
    ceiling = probe_max_tokens(probe_mode) if probe_mode else MAX_TOKENS_CEILING
    return max(1, min(int(configured), ceiling, MAX_TOKENS_CEILING))


def _gather_all_secrets(obj: Any) -> set[str]:
    """Collect secrets via tools.probes.collect_secrets plus any fallback key-like strings."""
    found = set(collect_secrets(obj))
    _extra_walk(obj, found)
    return found


def _extra_walk(obj: Any, out: set[str]) -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            kl = str(k).lower()
            if isinstance(v, str) and v.strip():
                val = v.strip()
                if any(tok in kl for tok in ("key", "secret", "token", "auth", "password")) and len(val) >= 6:
                    out.add(val)
                    if val.lower().startswith("bearer "):
                        out.add(val[7:].strip())
                elif val.startswith(("sk-", "rk-", "pk-", "ak-", "AIza")) and len(val) >= 10:
                    out.add(val)
            else:
                _extra_walk(v, out)
    elif isinstance(obj, list):
        for item in obj:
            _extra_walk(item, out)


def _normalize_targets(secrets_cfg: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    """Parse targets from list-based or dict-based secret configuration."""
    out: dict[str, dict[str, Any]] = {}
    if not isinstance(secrets_cfg, dict):
        return out
    if isinstance(secrets_cfg.get("targets"), list):
        for item in secrets_cfg["targets"]:
            if isinstance(item, dict) and item.get("domain"):
                dom = str(item["domain"]).strip().lower()
                if dom in out:
                    raise ValueError("One target per domain. Put each group and protocol in routes.")
                out[dom] = dict(item)
        return out
    stations = secrets_cfg.get("stations") if isinstance(secrets_cfg.get("stations"), dict) else secrets_cfg
    for dom, cfg in stations.items():
        if isinstance(cfg, dict) and ("api_key" in cfg or "base_url" in cfg or "routes" in cfg):
            out[str(dom).strip().lower()] = {"domain": str(dom).strip().lower(), **cfg}
    return out


def _resolve_models(run_dir: Path, target_cfg: dict[str, Any] | None) -> list[str]:
    """Resolve models to probe from target routes, RFQ spec, or frozen bundle."""
    if isinstance(target_cfg, dict):
        if isinstance(target_cfg.get("routes"), list) and target_cfg["routes"]:
            models = [str(r.get("model") or r.get("canonical")).strip() for r in target_cfg["routes"] if isinstance(r, dict)]
            models = [m for m in models if m]
            if models:
                return models
        if isinstance(target_cfg.get("models"), list) and target_cfg["models"]:
            return [str(m).strip() for m in target_cfg["models"] if str(m).strip()]

    rfq_path = run_dir / "stage-0" / "rfq-spec.json"
    if rfq_path.is_file():
        rfq = read_json(rfq_path)
        slugs = [str(m.get("slug") or "").strip() for m in (rfq.get("models") or []) if isinstance(m, dict)]
        slugs = [s for s in slugs if s]
        if slugs:
            return slugs

    frozen_path = run_dir / "inputs" / "frozen-bundle.json"
    if frozen_path.is_file():
        bundle = load_frozen_bundle(run_dir)
        if bundle.market_quotes:
            return sorted(bundle.market_quotes.keys())[:3]

    return ["deepseek-v4.1-flash"]


def _http_post_json(
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout: float = 30.0,
) -> tuple[int, Any, float]:
    """Execute HTTP JSON POST using stdlib urllib and return (status, parsed_json_or_error, latency_ms)."""
    t0 = time.perf_counter()
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
            ms = round((time.perf_counter() - t0) * 1000.0, 2)
            try:
                return int(getattr(resp, "status", 200)), json.loads(raw), ms
            except ValueError:
                return int(getattr(resp, "status", 200)), {"raw": raw[:300]}, ms
    except urllib.error.HTTPError as exc:
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        body = exc.read().decode("utf-8", "replace")[:300]
        try:
            parsed = json.loads(body)
        except ValueError:
            parsed = {"error": body}
        return int(exc.code), parsed, ms
    except Exception as exc:  # noqa: BLE001
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return 0, {"error": f"{type(exc).__name__}: {exc}"}, ms


def _openai_headers(api_key: str, extra: dict[str, str] | None = None) -> dict[str, str]:
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "User-Agent": "RelayProcurementPoC/1.1",
    }
    if extra:
        headers.update(extra)
    return headers


def _anthropic_headers(api_key: str, extra: dict[str, str] | None = None) -> dict[str, str]:
    headers = {
        "x-api-key": api_key,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
        "User-Agent": "RelayProcurementPoC/1.1",
    }
    if extra:
        headers.update(extra)
    return headers


def _gemini_headers(api_key: str, extra: dict[str, str] | None = None) -> dict[str, str]:
    """Build native Gemini API headers using `x-goog-api-key` (never putting keys in URL query strings)."""
    headers = {
        "x-goog-api-key": api_key,
        "Content-Type": "application/json",
        "User-Agent": "RelayProcurementPoC/1.2-Wholesale",
    }
    if extra:
        headers.update(extra)
    return headers


def _gemini_generate_url(base_url: str, model: str) -> str:
    """Resolve native `/v1beta/models/{model}:generateContent` endpoint from a station base_url."""
    b = base_url.strip().rstrip("/")
    if b.endswith("/v1beta"):
        root = b
    elif b.endswith("/v1"):
        root = b[:-3] + "/v1beta"
    else:
        root = b + "/v1beta"
    clean_model = model.strip()
    if clean_model.startswith("models/"):
        clean_model = clean_model[len("models/") :]
    return f"{root}/models/{clean_model}:generateContent"


def _extract_gemini_parts(data: Any) -> tuple[str, list[dict[str, Any]], str | None, str | None, dict[str, Any]]:
    if not isinstance(data, dict):
        return "", [], None, None, {}
    cands = data.get("candidates") or []
    first = cands[0] if cands and isinstance(cands[0], dict) else {}
    finish_reason = first.get("finishReason")
    content = first.get("content") if isinstance(first.get("content"), dict) else {}
    parts = content.get("parts") or []
    texts: list[str] = []
    fn_calls: list[dict[str, Any]] = []
    for part in parts:
        if not isinstance(part, dict):
            continue
        if isinstance(part.get("text"), str) and part.get("text"):
            texts.append(part["text"])
        if isinstance(part.get("functionCall"), dict):
            fn_calls.append(part["functionCall"])
    echoed_model = data.get("modelVersion") or data.get("model")
    usage = data.get("usageMetadata") if isinstance(data.get("usageMetadata"), dict) else {}
    return "".join(texts).strip(), fn_calls, finish_reason, echoed_model, usage


def _run_gemini_native_connectivity_case(base_url: str, api_key: str, model: str) -> dict[str, Any]:
    max_tok = _case_max_tokens("gemini_native_connectivity", 16)
    url = _gemini_generate_url(base_url, model)
    code, data, ms = _http_post_json(
        url,
        _gemini_headers(api_key),
        {
            "contents": [{"role": "user", "parts": [{"text": "Reply with OK only."}]}],
            "generationConfig": {"maxOutputTokens": max_tok},
        },
    )
    text, _, finish_reason, echoed, usage = _extract_gemini_parts(data)
    echo_match = bool(echoed) and model == echoed
    err = None if code == 200 and text else (_extract_error_msg(data) or "empty_response")
    return {
        "case_id": "gemini_native_connectivity",
        "ok": code == 200 and bool(text) and echo_match,
        "http_status": code,
        "latency_ms": ms,
        "max_tokens": max_tok,
        "requested_model": model,
        "echoed_model": echoed,
        "model_echo_match": echo_match,
        "first_content_ms": ms if code == 200 and echo_match and text else None,
        "finish_reason": finish_reason,
        "usage_metadata": {
            "promptTokenCount": usage.get("promptTokenCount"),
            "candidatesTokenCount": usage.get("candidatesTokenCount"),
            "thoughtsTokenCount": usage.get("thoughtsTokenCount"),
            "totalTokenCount": usage.get("totalTokenCount"),
        },
        "error": err or (None if echo_match else "model_echo_mismatch"),
        "error_kind": None if code == 200 else classify_probe_error(code, err),
        "calls": 1,
    }


def _run_gemini_function_calling_case(base_url: str, api_key: str, model: str) -> dict[str, Any]:
    max_tok = _case_max_tokens("gemini_function_calling_integrity", 64)
    url = _gemini_generate_url(base_url, model)
    code, data, ms = _http_post_json(
        url,
        _gemini_headers(api_key),
        {
            "contents": [{"role": "user", "parts": [{"text": "Call get_exchange_rate for USD to CNY."}]}],
            "tools": TOOL_SCHEMA_GEMINI,
            "toolConfig": {
                "functionCallingConfig": {
                    "mode": "ANY",
                    "allowedFunctionNames": ["get_exchange_rate"],
                }
            },
            "generationConfig": {"maxOutputTokens": max_tok},
        },
    )
    text, fn_calls, finish_reason, _, _ = _extract_gemini_parts(data)
    tool_ok = code == 200 and any(fc.get("name") == "get_exchange_rate" for fc in fn_calls)
    swallowed = code == 200 and str(finish_reason or "").upper() == "STOP" and not text and not fn_calls
    err = (
        "gemini_stop_empty_with_tools"
        if swallowed
        else (None if tool_ok else (_extract_error_msg(data) or "missing_gemini_function_call"))
    )
    return {
        "case_id": "gemini_function_calling_integrity",
        "ok": tool_ok and not swallowed,
        "http_status": code,
        "latency_ms": ms,
        "max_tokens": max_tok,
        "tool_call_ok": tool_ok,
        "chat_swallowed_tools": swallowed,
        "finish_reason": finish_reason,
        "error": err,
        "calls": 1,
    }


def _run_gemini_system_and_cache_case(base_url: str, api_key: str, model: str) -> dict[str, Any]:
    max_tok = _case_max_tokens("gemini_system_and_cache_accounting", 8)
    url = _gemini_generate_url(base_url, model)

    def send_turn(query: str) -> tuple[int, Any, float]:
        return _http_post_json(
            url,
            _gemini_headers(api_key),
            {
                "systemInstruction": {"parts": [{"text": CACHE_PREFIX}]},
                "contents": [{"role": "user", "parts": [{"text": query}]}],
                "generationConfig": {"maxOutputTokens": max_tok},
            },
        )

    c1, d1, m1 = send_turn("Reply only: G-001")
    if c1 != 200:
        err = _extract_error_msg(d1) or f"http_{c1}"
        return {
            "case_id": "gemini_system_and_cache_accounting",
            "ok": False,
            "http_status": c1,
            "latency_ms": m1,
            "max_tokens": max_tok,
            "cached_tokens": 0,
            "cache_hit": False,
            "system_instruction_accepted": False,
            "error": err,
            "calls": 1,
        }
    c2, d2, m2 = send_turn("Reply only: G-002")
    _, _, _, _, usage2 = _extract_gemini_parts(d2)
    cached = int(usage2.get("cachedContentTokenCount") or 0)
    err2 = None if c2 == 200 else (_extract_error_msg(d2) or f"http_{c2}")
    return {
        "case_id": "gemini_system_and_cache_accounting",
        "ok": c2 == 200 and cached > 0,
        "http_status": c2,
        "latency_ms": round(m1 + m2, 2),
        "max_tokens": max_tok,
        "cached_tokens": cached,
        "cache_hit": cached > 0,
        "system_instruction_accepted": c1 == 200 and c2 == 200,
        "usage_metadata": {
            "promptTokenCount": usage2.get("promptTokenCount"),
            "cachedContentTokenCount": cached,
            "candidatesTokenCount": usage2.get("candidatesTokenCount"),
            "thoughtsTokenCount": usage2.get("thoughtsTokenCount"),
        },
        "error": err2 or (None if cached > 0 else "cached_content_tokens_zero"),
        "calls": 2,
    }


def _run_gemini_param_and_thinking_case(base_url: str, api_key: str, model: str) -> dict[str, Any]:
    max_tok = _case_max_tokens("gemini_param_and_thinking_boundary", 16)
    url = _gemini_generate_url(base_url, model)
    explicit_temp = 0.3
    thinking_budget = 128
    code, data, ms = _http_post_json(
        url,
        _gemini_headers(api_key),
        {
            "contents": [{"role": "user", "parts": [{"text": "Say hi."}]}],
            "generationConfig": {
                "maxOutputTokens": max_tok,
                "temperature": explicit_temp,
                "thinkingConfig": {"thinkingBudget": thinking_budget},
            },
        },
    )
    rejected_400 = code == 400
    _, _, _, _, usage = _extract_gemini_parts(data)
    err = None if code == 200 else (_extract_error_msg(data) or f"http_{code}")
    return {
        "case_id": "gemini_param_and_thinking_boundary",
        "ok": code == 200,
        "http_status": code,
        "latency_ms": ms,
        "max_tokens": max_tok,
        "probed_temperature": explicit_temp,
        "probed_thinking_budget": thinking_budget,
        "thoughts_token_count": usage.get("thoughtsTokenCount"),
        "param_stripped": False,
        "rejected_non_default_param": rejected_400,
        "error": err,
        "calls": 1,
    }


def _run_gemini_wholesale_burst_case(base_url: str, api_key: str, model: str, concurrency: int = 5) -> dict[str, Any]:
    max_tok = _case_max_tokens("gemini_wholesale_burst_stability", 16)
    url = _gemini_generate_url(base_url, model)

    def single_call(idx: int) -> tuple[int, float, str | None]:
        c, d, ms = _http_post_json(
            url,
            _gemini_headers(api_key),
            {
                "contents": [{"role": "user", "parts": [{"text": f"Reply B{idx}"}]}],
                "generationConfig": {"maxOutputTokens": max_tok},
            },
        )
        if c == 200 and not _extract_gemini_parts(d)[0]:
            return 0, ms, "empty_response"
        return c, ms, None if c == 200 else (_extract_error_msg(d) or f"http_{c}")

    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        results = list(pool.map(single_call, range(concurrency)))

    latencies = sorted(ms for _, ms, _ in results)
    ok_count = sum(1 for c, _, _ in results if c == 200)
    rate_limited_429 = sum(1 for c, _, _ in results if c == 429)
    server_5xx = sum(1 for c, _, _ in results if 500 <= c < 600)
    err_rate = round((concurrency - ok_count) / concurrency, 4)
    p50 = round(statistics.median(latencies), 2) if latencies else None
    p95 = _percentile(latencies, 0.95)
    errors = [err for _, _, err in results if err]
    return {
        "case_id": "gemini_wholesale_burst_stability",
        "ok": ok_count == concurrency,
        "concurrency": concurrency,
        "max_tokens": max_tok,
        "ok_count": ok_count,
        "total_count": concurrency,
        "rate_limited_429_count": rate_limited_429,
        "server_5xx_count": server_5xx,
        "error_rate": err_rate,
        "p50_ms": p50,
        "p95_ms": p95,
        "latencies_ms": latencies,
        "first_content_samples_ms": [ms for c, ms, _ in results if c == 200],
        "error": errors[0] if errors else None,
        "calls": concurrency,
    }


def _extract_error_msg(data: Any) -> str | None:
    if not isinstance(data, dict):
        return None
    err = data.get("error")
    if isinstance(err, dict):
        return str(err.get("message") or err)[:240]
    if err is not None:
        return str(err)[:240]
    return None


def _reasoning_tokens(data):
    usage = (data.get("usage") or {}) if isinstance(data, dict) else {}
    details = usage.get("completion_tokens_details") or usage.get("output_tokens_details") or {}
    return details.get("reasoning_tokens", usage.get("reasoning_tokens"))


def _openai_post(base_url, api_key, protocol, payload):
    """Use the declared endpoint for all five tests, including concurrency and cache."""
    if protocol != "responses":
        return _http_post_json(base_url.rstrip("/") + "/chat/completions", _openai_headers(api_key), payload)
    body = dict(payload)
    body["input"] = body.pop("messages")
    body["max_output_tokens"] = body.pop("max_tokens")
    code, doc, ms = _http_post_json(base_url.rstrip("/") + "/responses", _openai_headers(api_key), body)
    if code == 200 and isinstance(doc, dict):
        text = "".join(str(part.get("text") or "") for msg in doc.get("output", [])
                       for part in msg.get("content", []) if part.get("type") == "output_text")
        doc = dict(doc, choices=[{"message": {"content": text}}])
    return code, doc, ms


def _run_connectivity_case(base_url: str, api_key: str, model: str, protocol: str) -> dict[str, Any]:
    max_tok = _case_max_tokens("connectivity_protocol", 16)
    if protocol == "anthropic":
        code, data, ms = _http_post_json(
            base_url.rstrip("/") + "/messages",
            _anthropic_headers(api_key),
            {"model": model, "max_tokens": max_tok, "messages": [{"role": "user", "content": "Reply with OK only."}]},
        )
        echoed = data.get("model") if isinstance(data, dict) else None
        content = ""
        if isinstance(data, dict):
            content = "".join(
                str(b.get("text") or "") for b in (data.get("content") or []) if isinstance(b, dict)
            ).strip()
    else:
        code, data, ms = _openai_post(base_url, api_key, protocol,
            {"model": model, "max_tokens": max_tok, "messages": [{"role": "user", "content": "Reply with OK only."}]},
        )
        echoed = data.get("model") if isinstance(data, dict) else None
        choices = (data.get("choices") or []) if isinstance(data, dict) else []
        msg = (choices[0].get("message") or {}) if choices and isinstance(choices[0], dict) else {}
        content = str(msg.get("content") or "").strip()

    echo_match = bool(echoed) and model == echoed
    err = None if code == 200 and content else (_extract_error_msg(data) or "empty_response")
    return {
        "case_id": "connectivity_protocol",
        "ok": code == 200 and bool(content) and echo_match,
        "reasoning_tokens": _reasoning_tokens(data),
        "http_status": code,
        "latency_ms": ms,
        "max_tokens": max_tok,
        "requested_model": model,
        "echoed_model": echoed,
        "model_echo_match": echo_match,
        "first_content_ms": ms if code == 200 and echo_match and content else None,
        "error": err or (None if echo_match else "model_echo_mismatch"),
        "error_kind": None if code == 200 else classify_probe_error(code, err),
        "calls": 1,
    }


def _evaluate_chat_tool_response(code: int, data: Any) -> dict[str, Any]:
    if code != 200 or not isinstance(data, dict):
        err = _extract_error_msg(data) or f"http_{code}"
        return {"ok": False, "http_status": code, "tool_call_ok": False, "swallowed_tools": False, "finish_reason": None, "error": err}
    choices = data.get("choices") or []
    first = choices[0] if choices and isinstance(choices[0], dict) else {}
    finish_reason = first.get("finish_reason")
    msg = first.get("message") or {}
    content = str(msg.get("content") or "").strip()
    tool_calls = msg.get("tool_calls") or []
    tool_ok = False
    for tc in tool_calls:
        fn = (tc.get("function") or {}) if isinstance(tc, dict) else {}
        if fn.get("name") == "get_exchange_rate":
            tool_ok = True
            break
    # Catch Odys-class bug: upstream accepts tool schema but returns finish_reason="stop" with empty content & no tool_calls.
    swallowed = (finish_reason == "stop") and (not content) and (not tool_calls)
    return {
        "ok": code == 200 and tool_ok and not swallowed,
        "http_status": code,
        "tool_call_ok": tool_ok,
        "swallowed_tools": swallowed,
        "finish_reason": finish_reason,
        "error": "chat_stop_empty_with_tools" if swallowed else (None if tool_ok else "missing_tool_call"),
    }


def _evaluate_responses_tool_response(code: int, data: Any) -> dict[str, Any]:
    if code != 200 or not isinstance(data, dict):
        err = _extract_error_msg(data) or f"http_{code}"
        return {"ok": False, "http_status": code, "tool_call_ok": False, "error": err}
    outputs = data.get("output") or []
    tool_ok = any(
        isinstance(item, dict) and item.get("type") == "function_call" and item.get("name") == "get_exchange_rate"
        for item in outputs
    )
    return {
        "ok": code == 200 and tool_ok,
        "http_status": code,
        "tool_call_ok": tool_ok,
        "error": None if tool_ok else "missing_responses_function_call",
    }


def _run_tool_anti_empty_case(base_url: str, api_key: str, model: str, protocol: str) -> dict[str, Any]:
    max_tok = _case_max_tokens("tool_calling_anti_empty", 64)
    if protocol == "anthropic":
        code, data, ms = _http_post_json(
            base_url.rstrip("/") + "/messages",
            _anthropic_headers(api_key),
            {
                "model": model,
                "max_tokens": max_tok,
                "tools": TOOL_SCHEMA_ANTHROPIC,
                "tool_choice": {"type": "tool", "name": "get_exchange_rate"},
                "messages": [{"role": "user", "content": "Call get_exchange_rate for USD to CNY."}],
            },
        )
        tool_ok = code == 200 and isinstance(data, dict) and any(
            isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") == "get_exchange_rate"
            for b in (data.get("content") or [])
        )
        return {
            "case_id": "tool_calling_anti_empty",
            "ok": tool_ok,
            "max_tokens": max_tok,
            "latency_ms": ms,
            "chat_result": {"ok": tool_ok, "http_status": code, "swallowed_tools": False},
            "responses_result": None,
            "chat_swallowed_tools": False,
            "recommend_responses_routing": False,
            "error": None if tool_ok else (_extract_error_msg(data) or "anthropic_tool_failed"),
            "calls": 1,
        }

    chat_code, chat_data, chat_ms = _http_post_json(
        base_url.rstrip("/") + "/chat/completions",
        _openai_headers(api_key),
        {
            "model": model,
            "max_tokens": max_tok,
            "tools": TOOL_SCHEMA_OPENAI,
            "tool_choice": {"type": "function", "function": {"name": "get_exchange_rate"}},
            "messages": [{"role": "user", "content": "Call get_exchange_rate for USD to CNY."}],
        },
    )
    chat_res = _evaluate_chat_tool_response(chat_code, chat_data)

    resp_tools = [
        {
            "type": "function",
            "name": "get_exchange_rate",
            "description": "Look up exchange rate between two ISO currency codes.",
            "parameters": TOOL_SCHEMA_OPENAI[0]["function"]["parameters"],
        }
    ]
    resp_code, resp_data, resp_ms = _http_post_json(
        base_url.rstrip("/") + "/responses",
        _openai_headers(api_key),
        {
            "model": model,
            "max_output_tokens": max_tok,
            "tools": resp_tools,
            "input": "Call get_exchange_rate for USD to CNY.",
        },
    )
    resp_res = _evaluate_responses_tool_response(resp_code, resp_data)

    recommend_responses = bool(chat_res["swallowed_tools"] and resp_res["ok"])
    overall_ok = bool(chat_res["ok"] and resp_res["ok"])
    return {
        "case_id": "tool_calling_anti_empty",
        "ok": overall_ok,
        "max_tokens": max_tok,
        "latency_ms": round(chat_ms + resp_ms, 2),
        "chat_result": chat_res,
        "responses_result": resp_res,
        "chat_swallowed_tools": chat_res["swallowed_tools"],
        "recommend_responses_routing": recommend_responses,
        "error": chat_res["error"] or resp_res["error"],
        "calls": 2,
    }


def _extract_cached_tokens(data: Any, protocol: str) -> int:
    if not isinstance(data, dict):
        return 0
    usage = data.get("usage") or {}
    if not isinstance(usage, dict):
        return 0
    if protocol == "anthropic":
        return int(usage.get("cache_read_input_tokens") or 0)
    details = usage.get("prompt_tokens_details") or usage.get("input_tokens_details") or {}
    if not isinstance(details, dict):
        details = {}
    return int(details.get("cached_tokens") or usage.get("prompt_cache_hit_tokens") or 0)


def _run_prompt_cache_case(base_url: str, api_key: str, model: str, protocol: str) -> dict[str, Any]:
    max_tok = _case_max_tokens("prompt_cache_hit", 8)

    def send_turn(query: str) -> tuple[int, Any, float]:
        if protocol == "anthropic":
            return _http_post_json(
                base_url.rstrip("/") + "/messages",
                _anthropic_headers(api_key),
                {
                    "model": model,
                    "max_tokens": max_tok,
                    "system": [{"type": "text", "text": CACHE_PREFIX, "cache_control": {"type": "ephemeral"}}],
                    "messages": [{"role": "user", "content": query}],
                },
            )
        return _openai_post(base_url, api_key, protocol,
            {
                "model": model,
                "max_tokens": max_tok,
                "messages": [{"role": "system", "content": CACHE_PREFIX}, {"role": "user", "content": query}],
            },
        )

    c1, d1, m1 = send_turn("Reply only: R-001")
    if c1 != 200:
        err = _extract_error_msg(d1) or f"http_{c1}"
        return {
            "case_id": "prompt_cache_hit",
            "ok": False,
            "http_status": c1,
            "latency_ms": m1,
            "max_tokens": max_tok,
            "cached_tokens": 0,
            "cache_hit": False,
            "error": err,
            "calls": 1,
        }
    c2, d2, m2 = send_turn("Reply only: R-002")
    cached = _extract_cached_tokens(d2, protocol) if c2 == 200 else 0
    err2 = None if c2 == 200 else (_extract_error_msg(d2) or f"http_{c2}")
    return {
        "case_id": "prompt_cache_hit",
        "ok": c2 == 200 and cached > 0,
        "http_status": c2,
        "latency_ms": round(m1 + m2, 2),
        "max_tokens": max_tok,
        "cached_tokens": cached,
        "cache_hit": cached > 0,
        "error": err2 or (None if cached > 0 else "cached_tokens_zero"),
        "calls": 2,
    }


def _run_non_default_param_case(base_url: str, api_key: str, model: str, protocol: str) -> dict[str, Any]:
    max_tok = _case_max_tokens("non_default_param_boundary", 16)
    explicit_temp = 0.3
    if protocol == "anthropic":
        code, data, ms = _http_post_json(
            base_url.rstrip("/") + "/messages",
            _anthropic_headers(api_key),
            {
                "model": model,
                "max_tokens": max_tok,
                "temperature": explicit_temp,
                "messages": [{"role": "user", "content": "Say hi."}],
            },
        )
    else:
        code, data, ms = _openai_post(base_url, api_key, protocol,
            {
                "model": model,
                "max_tokens": max_tok,
                "temperature": explicit_temp,
                "messages": [{"role": "user", "content": "Say hi."}],
            },
        )
    rejected_400 = code == 400
    err = None if code == 200 else (_extract_error_msg(data) or f"http_{code}")
    return {
        "case_id": "non_default_param_boundary",
        "ok": code == 200,
        "http_status": code,
        "latency_ms": ms,
        "max_tokens": max_tok,
        "probed_temperature": explicit_temp,
        "param_stripped": False,
        "rejected_non_default_temperature": rejected_400,
        "error": err,
        "calls": 1,
    }


def _percentile(sorted_vals: list[float], pct: float) -> float | None:
    if not sorted_vals:
        return None
    idx = min(len(sorted_vals) - 1, max(0, math.ceil(len(sorted_vals) * pct) - 1))
    return round(sorted_vals[idx], 2)


def _run_mini_concurrency_case(base_url: str, api_key: str, model: str, protocol: str) -> dict[str, Any]:
    max_tok = _case_max_tokens("mini_concurrency_stability", 16)
    concurrency = 3

    def single_call(idx: int) -> tuple[int, float, str | None]:
        if protocol == "anthropic":
            c, d, ms = _http_post_json(
                base_url.rstrip("/") + "/messages",
                _anthropic_headers(api_key),
                {"model": model, "max_tokens": max_tok, "messages": [{"role": "user", "content": f"Reply P{idx}"}]},
            )
        else:
            c, d, ms = _openai_post(base_url, api_key, protocol,
                {"model": model, "max_tokens": max_tok, "messages": [{"role": "user", "content": f"Reply P{idx}"}]},
            )
        if c == 200:
            if protocol == "anthropic":
                valid = any(str(part.get("text") or "").strip() for part in d.get("content", []))
            else:
                valid = any(str((choice.get("message") or {}).get("content") or "").strip()
                            for choice in d.get("choices", []))
            if not valid:
                return 0, ms, "empty_response"
        return c, ms, None if c == 200 else (_extract_error_msg(d) or f"http_{c}")

    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        results = list(pool.map(single_call, range(concurrency)))

    latencies = sorted(ms for _, ms, _ in results)
    ok_count = sum(1 for c, _, _ in results if c == 200)
    err_rate = round((concurrency - ok_count) / concurrency, 4)
    p50 = round(statistics.median(latencies), 2) if latencies else None
    p95 = _percentile(latencies, 0.95)
    errors = [err for _, _, err in results if err]
    return {
        "case_id": "mini_concurrency_stability",
        "rate_limited_429_count": sum(c == 429 for c, _, _ in results),
        "ok": ok_count == concurrency,
        "concurrency": concurrency,
        "max_tokens": max_tok,
        "ok_count": ok_count,
        "total_count": concurrency,
        "error_rate": err_rate,
        "p50_ms": p50,
        "p95_ms": p95,
        "latencies_ms": latencies,
        "first_content_samples_ms": [ms for c, ms, _ in results if c == 200],
        "error": errors[0] if errors else None,
        "calls": concurrency,
    }


def _simulate_dry_run_cases(domain: str, model: str, protocol: str) -> list[dict[str, Any]]:
    """Build deterministic simulated benchmark traces marked explicitly with dry_run=True."""
    base_ms = 120.0 + (sum(ord(ch) for ch in domain) % 40)
    traces: list[dict[str, Any]] = []
    cases_spec = GEMINI_WHOLESALE_BENCHMARK_CASES if protocol == "gemini" else ENTERPRISE_BENCHMARK_CASES
    for case in cases_spec:
        cid = case["id"]
        max_tok = _case_max_tokens(cid, int(case["max_tokens"]))
        rec: dict[str, Any] = {
            "case_id": cid,
            "name": case["name"],
            "model": model,
            "protocol": protocol,
            "max_tokens": max_tok,
            "dry_run": True,
            "evidence_status": "DRY_RUN_SIMULATED",
            "ok": True,
            "http_status": 200,
            "latency_ms": round(base_ms, 2),
            "calls": int(case["est_calls"]),
            "error": None,
        }
        if cid in ("connectivity_protocol", "gemini_native_connectivity"):
            rec.update({"requested_model": model, "echoed_model": model, "model_echo_match": True})
        elif cid == "tool_calling_anti_empty":
            rec.update(
                {
                    "chat_swallowed_tools": False,
                    "recommend_responses_routing": False,
                    "chat_result": {"ok": True, "http_status": 200, "swallowed_tools": False},
                    "responses_result": {"ok": True, "http_status": 200, "tool_call_ok": True},
                }
            )
        elif cid == "gemini_function_calling_integrity":
            rec.update({"tool_call_ok": True, "chat_swallowed_tools": False, "finish_reason": "STOP"})
        elif cid == "prompt_cache_hit":
            rec.update({"cached_tokens": 1024, "cache_hit": True})
        elif cid == "gemini_system_and_cache_accounting":
            rec.update(
                {
                    "cached_tokens": 1024,
                    "cache_hit": True,
                    "system_instruction_accepted": True,
                }
            )
        elif cid == "non_default_param_boundary":
            rec.update({"probed_temperature": 0.3, "param_stripped": False, "rejected_non_default_temperature": False})
        elif cid == "gemini_param_and_thinking_boundary":
            rec.update(
                {
                    "probed_temperature": 0.3,
                    "probed_thinking_budget": 128,
                    "param_stripped": False,
                    "rejected_non_default_param": False,
                }
            )
        elif cid == "mini_concurrency_stability":
            rec.update(
                {
                    "concurrency": 3,
                    "ok_count": 3,
                    "total_count": 3,
                    "error_rate": 0.0,
                    "p50_ms": round(base_ms, 2),
                    "p95_ms": round(base_ms * 1.15, 2),
                }
            )
        elif cid == "gemini_wholesale_burst_stability":
            rec.update(
                {
                    "concurrency": 5,
                    "ok_count": 5,
                    "total_count": 5,
                    "rate_limited_429_count": 0,
                    "server_5xx_count": 0,
                    "error_rate": 0.0,
                    "p50_ms": round(base_ms, 2),
                    "p95_ms": round(base_ms * 1.2, 2),
                }
            )
        traces.append(rec)
    return traces


def _run_live_cases(target_cfg: dict[str, Any], model: str, protocol: str) -> list[dict[str, Any]]:
    base_url = str(target_cfg.get("base_url") or f"https://{target_cfg['domain']}/v1").strip()
    api_key = str(target_cfg.get("api_key") or "").strip()
    cases_spec = GEMINI_WHOLESALE_BENCHMARK_CASES if protocol == "gemini" else ENTERPRISE_BENCHMARK_CASES
    if not api_key:
        return [
            {
                "case_id": c["id"],
                "model": model,
                "protocol": protocol,
                "max_tokens": _case_max_tokens(c["id"], int(c["max_tokens"])),
                "dry_run": False,
                "ok": False,
                "error": "missing_api_key",
                "calls": 0,
            }
            for c in cases_spec
        ]

    if protocol == "gemini":
        burst_c = int(target_cfg.get("gemini_burst_concurrency") or 5)
        gemini_runners = (
            lambda: _run_gemini_native_connectivity_case(base_url, api_key, model),
            lambda: _run_gemini_function_calling_case(base_url, api_key, model),
            lambda: _run_gemini_system_and_cache_case(base_url, api_key, model),
            lambda: _run_gemini_param_and_thinking_case(base_url, api_key, model),
            lambda: _run_gemini_wholesale_burst_case(base_url, api_key, model, concurrency=burst_c),
        )
        out_g: list[dict[str, Any]] = []
        for fn in gemini_runners:
            res = fn()
            res["model"] = model
            res["protocol"] = protocol
            res["dry_run"] = False
            res["evidence_status"] = "LIVE_HTTP_PROBE"
            out_g.append(res)
        return out_g

    runners = (
        _run_connectivity_case,
        _run_tool_anti_empty_case,
        _run_prompt_cache_case,
        _run_non_default_param_case,
        _run_mini_concurrency_case,
    )
    out: list[dict[str, Any]] = []
    for fn in runners:
        res = fn(base_url, api_key, model, protocol)
        res["model"] = model
        res["protocol"] = protocol
        res["dry_run"] = False
        res["evidence_status"] = "LIVE_HTTP_PROBE"
        out.append(res)
    return out


def route_quality(cases: list[dict], observations: list[dict], require_iq: bool) -> dict:
    # JSON probes produce one complete message. Never use elapsed time for failed HTTP calls.
    delays = []
    first_ok = rescued = limited = 0
    sources, recoveries = set(), []
    reasoning, iq, pelican = [], [], []
    for sample in [*cases, *observations]:
        delays.extend(v for v in sample.get("first_content_samples_ms", [])
                      if isinstance(v, (int, float)) and math.isfinite(v) and v >= 0)
        delay = sample.get("first_content_ms")
        if isinstance(delay, (int, float)) and math.isfinite(delay) and delay >= 0:
            delays.append(delay)
        count = int(sample.get("rate_limited_429_count", int(sample.get("http_status") == 429)))
        limited += count
        if count:
            source = sample.get("source_429")
            sources.add(source if source in {"gateway", "upstream", "client", "provider"} else "unknown")
            if sample.get("recovery_ms") is not None:
                recoveries.append(float(sample["recovery_ms"]))
        if "first_attempt_ok" in sample or "retried" in sample:
            first_ok += int(sample.get("first_attempt_ok") is True and not sample.get("retried"))
            rescued += int(bool(sample.get("retried")) and sample.get("ok") is True)
        elif sample.get("case_id") in ("connectivity_protocol", "gemini_native_connectivity"):
            first_ok += int(sample["ok"] is True)
        rt = sample.get("reasoning_tokens", (sample.get("usage_metadata") or {}).get("thoughtsTokenCount"))
        if rt is not None:
            reasoning.append(int(rt))
        for k, dst in (("iq_status", iq), ("pelican_status", pelican)):
            if k in sample:
                dst.append(str(sample[k]).upper())
    def status(values):
        return "PASS" if values and all(v == "PASS" for v in values) else "FAIL" if values else "UNKNOWN"
    reasoning_min = min(reasoning, default=None)
    degraded = (reasoning_min is not None and reasoning_min <= 0 and require_iq) or "FAIL" in (status(iq), status(pelican))
    iq_ready = bool(reasoning_min and reasoning_min > 0 and status(iq) == status(pelican) == "PASS")
    stall = any(v > 20000 for v in delays)
    return dict(first_content_p95_ms=_percentile(sorted(delays), .95), first_content_samples=len(delays),
                first_content_stall=stall, first_attempt_successes=first_ok, retry_rescued=rescued,
                rate_limited_429_count=limited, source_429=sorted(sources), recovery_ms=max(recoveries, default=None),
                reasoning_tokens=reasoning_min, iq_status=status(iq), pelican_status=status(pelican),
                quality_passed=bool(delays and not stall and not degraded and (not require_iq or iq_ready)))


def _benchmark_route(route, cases, dry_run, observations, require_iq):
    key = route_key(route)
    samples = [o for o in observations if complete(key) and route_key(o) == key]
    relevant = [c.get(key[3]+"_result") or c if c["case_id"] == "tool_calling_anti_empty" else c
                for c in cases]
    quality = route_quality(relevant, samples, require_iq)
    def case_ok(case):
        if case["case_id"] == "tool_calling_anti_empty" and key[3] in ("chat", "responses"):
            return (case.get(key[3] + "_result") or {}).get("ok") is True
        return case.get("ok") is True
    passed = (not dry_run and complete(key) and len(cases) == 5 and all(map(case_ok, cases))
              and quality["quality_passed"] and cases[0].get("model_echo_match") is True)
    return {**identity(route), **quality, "passed": passed, "dry_run": dry_run,
            "model_echo_match": cases[0].get("model_echo_match", False) if cases else False}


def refresh_acceptance_summary(run_dir: Path) -> dict[str, Any]:
    """Merge stage-3 benchmark-*.json and bill-xray-*.json into stage-3/acceptance-summary.json."""
    stage3_dir = run_dir / "stage-3"
    stage3_dir.mkdir(parents=True, exist_ok=True)
    benchmarks, bills = {}, {}
    for path in sorted(stage3_dir.glob("benchmark-*.json")):
        if path.name == "benchmark-summary.json":
            continue
        doc = read_json(path)
        dom = route_key(doc)[0]
        for row in doc.get("routes") or [doc]:
            key = route_key(row)
            live = (doc.get("dry_run") is False and doc.get("evidence_status") == "LIVE_HTTP_PROBE"
                    and key[0] == dom and row.get("dry_run") is False and row.get("passed") is True
                    and row.get("quality_passed") is True and row.get("model_echo_match") is True)
            benchmarks[key] = (row, live)
    for path in sorted(stage3_dir.glob("bill-xray-*.json")):
        doc = read_json(path)
        bills[route_key(doc)] = doc
    routes, stations = [], {}
    for key in sorted(set(benchmarks) | set(bills)):
        bm, live = benchmarks.get(key, ({}, False))
        bill = bills.get(key, {})
        eligible = (complete(key) and live and bill.get("verdict") in ("PASS", "CONDITIONAL")
                    and bill.get("tri_match_complete") is True and bill.get("ledger_matched") is True
                    and bill.get("payment_verified") is True)
        info = dict(**identity(bm or bill), benchmark_present=bool(bm), benchmark_dry_run=bm.get("dry_run"),
                    benchmark_passed=bm.get("passed"), has_live_benchmark=live, bill_xray_present=bool(bill),
                    bill_xray_verdict=bill.get("verdict"), tri_match_status=bill.get("tri_match_status"),
                    drift_pct=bill.get("drift_pct"), effective_fx_cny_per_usd=bill.get("effective_fx_cny_per_usd"),
                    quoted_rates_cny_per_m=bill.get("quoted_rates_cny_per_m"), observation_only=not eligible,
                    overall_verdict=bill["verdict"] if eligible else "observation_only",
                    eligible_for_live_portfolio=eligible, route_id=route_id(bm or bill))
        routes.append(info)
        # Legacy station summary is display-only. Stage 4 reads routes exclusively.
        if key[0] not in stations or eligible:
            stations[key[0]] = info
    summary = dict(schema_version="2.0", generated_at=utc_now_iso(), stations=stations, routes=routes,
                   observation_only=[r for r in routes if r["observation_only"]],
                   accepted_domains=[d for d, r in stations.items() if r["eligible_for_live_portfolio"]],
                   failed_domains=[d for d, r in stations.items() if not r["eligible_for_live_portfolio"]])
    write_redacted_json(stage3_dir / "acceptance-summary.json", summary)
    return summary


def run_stage3_benchmark(
    run_dir: Path,
    secrets_config_path: Path | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Run Stage 3 PoC benchmark after verifying Gate 2 approval and enforcing budget & secret redaction."""
    run_dir = Path(run_dir)
    ok, gate_doc, gate_errors = check_gate(run_dir, 2)
    if not ok or not isinstance(gate_doc, dict):
        detail = "; ".join(gate_errors) if gate_errors else "Gate 2 not signed"
        raise PermissionError(f"Gate 2 authorization required before Stage 3 benchmark: {detail}")

    approved_domains = [str(d).strip().lower() for d in (gate_doc.get("approved_domains") or []) if str(d).strip()]
    if not approved_domains:
        raise PermissionError("Gate 2 approved_domains is empty")

    budget_cap = float(gate_doc.get("authorized_pilot_budget_cny") or 0.0)
    if budget_cap <= 0:
        raise PermissionError("Gate 2 authorized_pilot_budget_cny must be > 0")

    secrets_cfg: dict[str, Any] = {}
    if secrets_config_path is not None:
        cfg_path = Path(secrets_config_path)
        if not cfg_path.is_file():
            raise FileNotFoundError(f"Secrets config not found: {cfg_path}")
        secrets_cfg = read_json(cfg_path)
    elif not dry_run:
        default_sec = run_dir / "secrets" / "pilot-keys.json"
        if not default_sec.is_file():
            raise FileNotFoundError(
                f"secrets_config_path is required for live Stage 3 benchmark (or create {default_sec})"
            )
        secrets_cfg = read_json(default_sec)

    secrets = _gather_all_secrets(secrets_cfg)
    targets_by_dom = _normalize_targets(secrets_cfg)
    skipped_unapproved = sorted(d for d in targets_by_dom if d not in set(approved_domains))

    stage3_dir = run_dir / "stage-3"
    stage3_dir.mkdir(parents=True, exist_ok=True)

    spent_cny = 0.0
    budget_tripped = False
    results_by_domain: dict[str, dict[str, Any]] = {}
    artifacts: list[str] = []

    rfq_path = run_dir / "stage-0" / "rfq-spec.json"
    rfq_wholesale_mode = False
    rfq_doc = {}
    if rfq_path.is_file():
        try:
            rfq_doc = read_json(rfq_path)
            rfq_wholesale_mode = (
                str(rfq_doc.get("procurement_mode") or "").strip().lower() == "wholesale"
                or bool((rfq_doc.get("wholesale") or {}).get("enabled") is True)
            )
        except Exception:
            rfq_wholesale_mode = False

    for dom in approved_domains:
        tgt = targets_by_dom.get(dom, {"domain": dom})
        models = _resolve_models(run_dir, tgt)
        tgt_default_proto = str(tgt.get("protocol") or "").strip().lower() or None

        configs = tgt.get("routes") or [{"model": m} for m in models]
        model_protos = []
        for rt in configs:
            model = str(rt.get("model") or rt.get("canonical") or "").strip()
            default = "anthropic" if model.startswith("claude-") else (
                "gemini" if rfq_wholesale_mode and model.startswith("gemini-") else "openai")
            proto = str(rt.get("protocol") or tgt_default_proto or default).lower()
            model_protos.append((model, proto))
        keys = [route_key(dict(domain=dom, model=m, protocol=proto,
                               group=rt.get("group", rt.get("group_name", tgt.get("group", tgt.get("group_name")))),
                               price_version=rt.get("price_version", tgt.get("price_version"))))
                for (m, proto), rt in zip(model_protos, configs)]
        if len(set(keys)) != len(keys) or any(key[3] not in ("chat","responses","gemini","anthropic") for key in keys):
            raise ValueError("Duplicate benchmark route or unsupported protocol")
        total_est_calls = sum(
            sum(
                int(c["est_calls"])
                for c in (GEMINI_WHOLESALE_BENCHMARK_CASES if proto == "gemini" else ENTERPRISE_BENCHMARK_CASES)
            )
            for _, proto in model_protos
        )
        per_call_est = float(tgt.get("est_cost_per_call_cny", DEFAULT_EST_COST_PER_CALL_CNY))
        declared_spend = float(tgt.get("estimated_cost_cny") or 0.0)
        est_dom_cost = declared_spend if declared_spend > 0 else (total_est_calls * per_call_est)

        if spent_cny + est_dom_cost > budget_cap:
            budget_tripped = True
            dom_doc = {
                "schema_version": "1.1",
                "domain": dom,
                "tested_at": utc_now_iso(),
                "dry_run": dry_run,
                "evidence_status": "DRY_RUN_SIMULATED" if dry_run else "BUDGET_CIRCUIT_BREAKER",
                "budget_cap_cny": budget_cap,
                "spent_before_cny": round(spent_cny, 6),
                "estimated_domain_cost_cny": round(est_dom_cost, 6),
                "circuit_breaker_triggered": True,
                "passed": False,
                "cases": [],
                "error": f"Budget cap exceeded ({spent_cny + est_dom_cost:.4f} > {budget_cap:.4f} CNY)",
            }
            out_path = stage3_dir / f"benchmark-{safe_domain(dom)}.json"
            write_redacted_json(out_path, dom_doc, secrets)
            results_by_domain[dom] = redact_obj(dom_doc, secrets)
            artifacts.append(str(out_path.relative_to(run_dir)))
            continue

        all_cases: list[dict[str, Any]] = []
        routes = []
        for (model, proto), rt, key in zip(model_protos, configs, keys):
            config = {**tgt, **rt}
            route = dict(zip(FIELDS, key))
            proto = route["protocol"] if proto != "openai" else proto
            cases = (_simulate_dry_run_cases(dom, model, proto) if dry_run
                     else _run_live_cases(config, model, proto))
            spec = next((m for m in rfq_doc.get("models", []) if m["slug"] == model), {})
            strict = model == "gpt-6.3-astra" or bool(spec.get("require_anti_degradation"))
            routes.append(_benchmark_route(route, cases, dry_run, config.get("observations", []), strict))
            all_cases.extend({**c, "group": route["group"], "price_version": route["price_version"]} for c in cases)

        spent_cny += est_dom_cost
        chat_swallowed = any(bool(c.get("chat_swallowed_tools")) for c in all_cases)
        passed = bool(routes) and all(r["passed"] for r in routes)

        dom_doc = {
            "schema_version": "2.0",
            "domain": dom,
            "tested_at": utc_now_iso(),
            "dry_run": dry_run,
            "evidence_status": "DRY_RUN_SIMULATED" if dry_run else "LIVE_HTTP_PROBE",
            "gate_2_approver": gate_doc.get("approver"),
            "budget_cap_cny": budget_cap,
            "estimated_domain_cost_cny": round(est_dom_cost, 6),
            "circuit_breaker_triggered": False,
            "models_tested": models,
            "routes": routes,
            "passed": passed,
            "chat_swallowed_tools_detected": chat_swallowed,
            "cases": all_cases,
        }
        out_path = stage3_dir / f"benchmark-{safe_domain(dom)}.json"
        write_redacted_json(out_path, dom_doc, secrets)
        results_by_domain[dom] = read_json(out_path)
        artifacts.append(str(out_path.relative_to(run_dir)))

    summary_doc = {
        "schema_version": "1.1",
        "generated_at": utc_now_iso(),
        "dry_run": dry_run,
        "approved_domains": approved_domains,
        "skipped_unapproved_domains": skipped_unapproved,
        "budget_summary": {
            "authorized_pilot_budget_cny": budget_cap,
            "estimated_spent_cny": round(spent_cny, 6),
            "circuit_breaker_triggered": budget_tripped,
        },
        "tested_domains": list(results_by_domain.keys()),
        "results_by_domain": results_by_domain,
        "artifacts": artifacts,
    }
    summary_path = stage3_dir / "benchmark-summary.json"
    write_redacted_json(summary_path, summary_doc, secrets)
    refresh_acceptance_summary(run_dir)
    return read_json(summary_path)
