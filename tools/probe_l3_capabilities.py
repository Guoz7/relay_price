#!/usr/bin/env python3
"""Zero-cash L3 capability fingerprint prober on free-gift-balance active stations.

Authorized scope & safety invariants:
- Opens `relay-vault-live.db` strictly in read-only mode (`file:...?mode=ro` + `PRAGMA query_only=ON`).
- Selects ONLY active stations from `stations.json` (in default recommendation order) that already
  hold a positive free gift balance (`quota > 0` or `balance > 0`) and an active `api_key`.
- Strictly caps `max_tokens <= 32` (Probe A: 32, Probe B: 8) so total spend per station is < ¥0.002
  of existing free gift quota (ZERO cash spend).
- Never logs, prints, or stores `api_key`, `access_token`, `password`, `email`, or `cookies_json`.
- Never follows HTTP redirects (prevents leaking `Bearer` headers to third-party hosts).
- Runs `collect_postlogin_telemetry.checked_json` on every record and the final document (0 leaks).
"""
from __future__ import annotations

import argparse
import concurrent.futures
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import gzip
from http.client import HTTPException
import json
import math
import os
from pathlib import Path
import re
import socket
import sqlite3
import ssl
import sys
import tempfile
import time
from typing import Any, Callable, Iterable
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402

STATIONS_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "stations.json"
POSTLOGIN_FACTS = ROOT / "data" / "ops" / "postlogin-l1-l2-facts.json"
EVENTS_JSONL = ROOT / "data" / "verifications" / "events.jsonl"
RAW_DIR = ROOT / "data" / "raw"
DEFAULT_OUT = ROOT / "data" / "ops" / "capability-fingerprints.json"
DEFAULT_VAULT_DB = Path(r"D:\workspace\中转\procurement-runs\relay-vault\relay-vault-live.db")

SCHEMA_VERSION = "capability_fingerprints_v1"
SOURCE_TAG = "radar_cap_probe"
HARD_MAX_TOKENS_CAP = 32
PROBE_A_MAX_TOKENS = 32
PROBE_B_MAX_TOKENS = 8
TOOL_NAME = "get_server_time"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36"

SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE

TOOL_SPEC: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": TOOL_NAME,
            "description": "Return the current UTC server timestamp.",
            "parameters": {
                "type": "object",
                "properties": {},
                "additionalProperties": False,
            },
        },
    }
]

# ---------------------------------------------------------------------------
# Deterministic ~1,180-token pure ASCII system prefix (> 1,024 cache threshold)
# ---------------------------------------------------------------------------

_CACHE_TOPICS: tuple[tuple[str, str, str], ...] = (
    ("HTTP framing", "Content-Length and chunked transfer boundaries", "strict RFC 9112 parser compliance"),
    ("TLS handshake", "ALPN h2 and http/1.1 negotiation state", "certificate hostname validation"),
    ("JSON decoding", "UTF-8 byte validation and duplicate key handling", "deterministic schema conformance"),
    ("SSE streaming", "event delimiter framing and [DONE] sentinel", "incremental token delta emission"),
    ("Rate limiting", "HTTP 429 Retry-After header semantics", "bounded jittered exponential backoff"),
    ("Timeout budgets", "connect, read, and total deadline isolation", "monotonic clock accounting"),
    ("Usage telemetry", "prompt, completion, and cached counters", "non-negative monotonic integers"),
    ("Quota ledger", "pre-charge deduction and settlement audit", "integer micro-unit precision"),
    ("Route selection", "exact model identifier and alias mapping", "transparent upstream echo"),
    ("Error taxonomy", "separating 4xx client faults from 5xx faults", "structured error envelopes"),
    ("Header hygiene", "stripping hop-by-hop headers cleanly", "zero credential leakage"),
    ("Payload limits", "request body byte caps and output bounds", "graceful truncation reporting"),
)


def build_cache_system_prefix() -> str:
    """Return a deterministic pure-ASCII ~1,200-token reference prefix (> 1,024 tokens).

    Contains zero timestamps, nonces, or secrets so Round 1 and Round 2 share a
    byte-for-byte identical system prefix across OpenAI, DeepSeek, and Anthropic relays.
    """
    header = (
        "You are a deterministic protocol compliance reference assistant for API relay verification. "
        "Consult the numbered engineering specification clauses below and reply concisely with only "
        "the exact clause code requested in the user message. Do not repeat the specification.\n\n"
    )
    clauses: list[str] = []
    for idx in range(1, 12):
        topic, scope, invariant = _CACHE_TOPICS[(idx - 1) % len(_CACHE_TOPICS)]
        tier = ((idx - 1) // len(_CACHE_TOPICS)) + 1
        clauses.append(
            f"Clause R-{idx:03d} [Tier-{tier} / {topic}]: "
            f"Gateway specification segment S-{idx:03d} governs {scope} across multi-region HTTP relays. "
            f"Implementations must uphold {invariant}, emit auditable latency telemetry in milliseconds, "
            f"preserve canonical UTF-8 JSON framing without silent truncation, and map upstream failure "
            f"states to explicit status codes during verification cycle C-{idx:03d}."
        )
    return header + "\n".join(clauses)


CACHE_SYSTEM_PREFIX: str = build_cache_system_prefix()

# ---------------------------------------------------------------------------
# Model selection & normalization
# ---------------------------------------------------------------------------

_LEADING_TAG_RE = re.compile(
    r"^(?:\s*(?:\[[^\]]*\]|【[^】]*】|「[^」]*」|\([^)]*\)|（[^）]*）))+\s*"
)
_VENDOR_PREFIX_RE = re.compile(r"^(?:[^/]+/)+")
_RELAY_PREFIX_RE = re.compile(r"^(?:ais|gck|官逆|逆向|特价|渠道|按量[a-z]?)[-_:：\s]+", re.I)
_DATE_SUFFIX_RE = re.compile(r"(?:-\d{8}|-\d{6}|-\d{4}|-latest|-preview(?:-?\d{2,4})?)$", re.I)

# Ordered by popularity & ultra-low cost per call (avoid expensive flagship models)
MODEL_PREF_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"^deepseek[-_.\s]?v?4[-_.]1[-_.\s]?flash(?:[-_.]\d{4,6})?$", re.I),
    re.compile(r"^deepseek[-_.]?(?:chat|v3\.2|v3)$", re.I),
    re.compile(r"^gpt[-_.]?4o[-_.]?mini(?:[-_.]\d{4,8})?$", re.I),
    re.compile(r"^gemini[-_.]?(?:2\.5|3(?:\.\d+)?)[-_.]?flash(?:[-_.]?lite)?(?:[-_.]nothinking)?$", re.I),
    re.compile(r"^claude[-_.]?(?:3[-_.]?5[-_.]?|3[-_.]?)?haiku(?:[-_.]?(?:5[-_.]5|4[-_.]5|\d{8}))?.*$", re.I),
    re.compile(r"^glm[-_.]?(?:4[-_.]?flash|4\.5[-_.]?air|4\.5|5\.\d+)$", re.I),
    re.compile(r"^qwen[-_.]?(?:2\.5|3(?:\.\d+)?)[-_.]?(?:turbo|flash|plus|max|7b|14b|32b).*$", re.I),
    re.compile(r"^gpt[-_.]?(?:5\.6[-_.]?sol|5\.6[-_.]?luna|4o|5\.4|5\.5|6[-_.]?astra|6[-_.]?sol)$", re.I),
    re.compile(r"^claude[-_.]?sonnet(?:[-_.]?(?:5[-_.]5|4[-_.]5|4[-_.]6|3[-_.]?5|\d{8}))?.*$", re.I),
]

_SKIP_MODEL_RE = re.compile(
    r"embed|tts|whisper|dall|image|video|sora|veo|kling|hailuo|midjourney|flux|"
    r"seedream|seedance|audio|moderation|rerank|bge|ocr|voice|realtime|transcribe|"
    r"computer-use|mj_|babbage|davinci|ada\b|guard|search|nanobanana|banana|vl\b",
    re.I,
)
_EXPENSIVE_MODEL_RE = re.compile(
    r"\bopus\b|o1[-_.]?pro|o3[-_.]?pro|gpt[-_.]?4[-_.]?32k|gpt[-_.]?4\.5|deep[-_.]?research|abliterated",
    re.I,
)

_KNOWN_FAMILIES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("deepseek", re.compile(r"(?:^|-)deepseek(?:-|$)|^ds(?:-|$)")),
    ("claude", re.compile(r"(?:^|-)(?:claude|sonnet|haiku|opus|fable)(?:-|$)")),
    ("gpt", re.compile(r"(?:^|-)(?:gpt|chatgpt|codex)(?:-|$)")),
    ("gemini", re.compile(r"(?:^|-)gemini(?:-|$)")),
    ("qwen", re.compile(r"(?:^|-)qwen\d*(?:-|$)")),
    ("glm", re.compile(r"(?:^|-)(?:chat)?glm(?:-|$)")),
    ("kimi", re.compile(r"(?:^|-)(?:kimi|moonshot)(?:-|$)")),
    ("grok", re.compile(r"(?:^|-)grok(?:-|$)")),
    ("doubao", re.compile(r"(?:^|-)doubao(?:-|$)")),
    ("minimax", re.compile(r"(?:^|-)minimax(?:-|$)")),
    ("llama", re.compile(r"(?:^|-)llama(?:-|$)")),
    ("mistral", re.compile(r"(?:^|-)(?:mistral|mixtral)(?:-|$)")),
    ("gemma", re.compile(r"(?:^|-)gemma(?:-|$)")),
    ("o-series", re.compile(r"^o[134](?:-|$)")),
)

_AUTH_OR_QUOTA_ERR_RE = re.compile(
    r"unauthorized|invalid[_\s-]?api[_\s-]?key|incorrect api key|quota|insufficient|"
    r"balance|credit|billing|model[_\s-]?not[_\s-]?found|no available channel|"
    r"无可用渠道|余额不足|额度不足|rate[_\s-]?limit|too many requests|"
    r"turnstile|captcha|cf-chl|cloudflare|just a moment|access denied|forbidden|expired",
    re.I,
)
_TOOLS_UNSUPPORTED_ERR_RE = re.compile(
    r"(?:does\s+not\s+support|not\s+support(?:ed)?|unsupported|unrecognized|unknown|invalid|disabled|not\s+allowed)"
    r".{0,40}(?:tool(?:s|_calls|_choice)?|function(?:s|_call)?)|"
    r"(?:tool(?:s|_calls|_choice)?|function(?:s|_call)?)"
    r".{0,40}(?:not\s+support(?:ed)?|unsupported|unrecognized|unknown|invalid|disabled|not\s+allowed|is\s+not\s+supported)|"
    r"不支持.{0,12}(?:工具|tool|function)",
    re.I | re.S,
)
_THINK_TAG_RE = re.compile(r"<think>(.*?)</think>", re.I | re.S)


def is_safe_model_name(model: Any) -> bool:
    if not isinstance(model, str):
        return False
    s = model.strip()
    if not (2 <= len(s) <= 47):
        return False
    if "@" in s or "\n" in s or "\r" in s:
        return False
    if CPT.SECRET.search(s):
        return False
    return True


def strip_model_decorators(raw: str) -> str:
    s = raw.strip()
    s = _LEADING_TAG_RE.sub("", s)
    s = _VENDOR_PREFIX_RE.sub("", s)
    s = _RELAY_PREFIX_RE.sub("", s)
    return s.strip()


def normalize_model_name(raw: str) -> str:
    s = strip_model_decorators(raw).lower()
    s = re.sub(r"@.*$", "", s)
    s = re.sub(r"[\s_.]+", "-", s)
    s = re.sub(r"-+", "-", s).strip("-")
    return s


def extract_model_family(raw: str) -> str | None:
    norm = normalize_model_name(raw)
    if not norm:
        return None
    for fam, pat in _KNOWN_FAMILIES:
        if pat.search(norm):
            return fam
    head = norm.split("-")[0]
    return head or None


def evaluate_model_match(requested: str, returned: str | None) -> bool | None:
    """Compare requested model vs response.model after normalization.

    Returns:
      - True: same normalized model or same model family without obvious downgrade.
      - False: different model family or clear downgrade (e.g. gpt-4/5/6 -> gpt-3.5).
      - None: response.model missing/empty.
    """
    if not isinstance(returned, str) or not returned.strip():
        return None
    req_norm = normalize_model_name(requested)
    ret_norm = normalize_model_name(returned)
    if not req_norm or not ret_norm:
        return None

    if req_norm == ret_norm or ret_norm.startswith(req_norm + "-") or req_norm.startswith(ret_norm + "-"):
        return True

    req_base = _DATE_SUFFIX_RE.sub("", req_norm)
    ret_base = _DATE_SUFFIX_RE.sub("", ret_norm)
    if req_base and ret_base and (
        req_base == ret_base or ret_base.startswith(req_base + "-") or req_base.startswith(ret_base + "-")
    ):
        return True

    req_fam = extract_model_family(requested)
    ret_fam = extract_model_family(returned)
    if req_fam and ret_fam:
        if req_fam != ret_fam:
            return False
        # Catch classic GPT-4/5/6 -> GPT-3.5 substitution
        if req_fam == "gpt" and re.search(r"(?:^|-)gpt-3(?:-|$)", ret_norm) and not re.search(
            r"(?:^|-)gpt-3(?:-|$)", req_norm
        ):
            return False
        return True

    return req_norm.split("-")[0] == ret_norm.split("-")[0]


def pick_target_model(model_ids: Iterable[str]) -> str | None:
    """Pick 1 cheap mainstream text model from a station's available model list."""
    cleaned: list[str] = []
    seen: set[str] = set()
    for m in model_ids:
        if not is_safe_model_name(m):
            continue
        s = m.strip()
        if s in seen:
            continue
        seen.add(s)
        cleaned.append(s)

    if not cleaned:
        return None

    # Pass 1: plain untagged preferred models; Pass 2: tagged/vendor-prefixed preferred models
    for allow_decorated in (False, True):
        for pat in MODEL_PREF_PATTERNS:
            for m in cleaned:
                if _SKIP_MODEL_RE.search(m) or _EXPENSIVE_MODEL_RE.search(m):
                    continue
                is_decorated = bool(_LEADING_TAG_RE.match(m) or "/" in m or _RELAY_PREFIX_RE.match(m))
                if not allow_decorated and is_decorated:
                    continue
                core = strip_model_decorators(m)
                if pat.match(core):
                    return m

    # Fallback: any non-expensive text chat model
    for allow_decorated in (False, True):
        for m in cleaned:
            if _SKIP_MODEL_RE.search(m) or _EXPENSIVE_MODEL_RE.search(m):
                continue
            is_decorated = bool(_LEADING_TAG_RE.match(m) or "/" in m or _RELAY_PREFIX_RE.match(m))
            if not allow_decorated and is_decorated:
                continue
            fam = extract_model_family(m)
            if fam in ("deepseek", "gpt", "claude", "gemini", "qwen", "glm", "kimi", "grok", "minimax"):
                return m
    return None


# ---------------------------------------------------------------------------
# Response parsers (Probe A & Probe B)
# ---------------------------------------------------------------------------

def has_thinking_signal(obj: Any) -> bool:
    """Detect non-empty reasoning_content / reasoning / thinking blocks."""
    if not isinstance(obj, dict):
        return False
    for key in ("reasoning_content", "reasoning", "thinking"):
        val = obj.get(key)
        if isinstance(val, str) and val.strip():
            return True
        if isinstance(val, list):
            for item in val:
                if isinstance(item, str) and item.strip():
                    return True
                if isinstance(item, dict):
                    for subk in ("thinking", "text", "content", "reasoning"):
                        sv = item.get(subk)
                        if isinstance(sv, str) and sv.strip():
                            return True
        if isinstance(val, dict):
            for subk in ("thinking", "text", "content"):
                sv = val.get(subk)
                if isinstance(sv, str) and sv.strip():
                    return True

    content = obj.get("content")
    if isinstance(content, list):
        for blk in content:
            if isinstance(blk, dict) and str(blk.get("type") or "").lower() in ("thinking", "reasoning"):
                for subk in ("thinking", "text", "content", "reasoning"):
                    sv = blk.get(subk)
                    if isinstance(sv, str) and sv.strip():
                        return True
    elif isinstance(content, str) and "<think>" in content.lower():
        m = _THINK_TAG_RE.search(content)
        if m and m.group(1).strip():
            return True
    return False


def _extract_text_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for blk in content:
            if isinstance(blk, str):
                parts.append(blk)
            elif isinstance(blk, dict) and str(blk.get("type") or "text").lower() in ("text", "output_text"):
                txt = blk.get("text") or blk.get("content")
                if isinstance(txt, str):
                    parts.append(txt)
        return "".join(parts)
    return ""


def _extract_tool_names_from_message(msg: dict[str, Any]) -> list[str]:
    names: list[str] = []
    tcs = msg.get("tool_calls")
    if isinstance(tcs, list):
        for tc in tcs:
            if not isinstance(tc, dict):
                continue
            fn = tc.get("function")
            if isinstance(fn, dict) and isinstance(fn.get("name"), str) and fn["name"].strip():
                names.append(fn["name"].strip())
            elif isinstance(tc.get("name"), str) and tc["name"].strip():
                names.append(tc["name"].strip())
    fc = msg.get("function_call")
    if isinstance(fc, dict) and isinstance(fc.get("name"), str) and fc["name"].strip():
        names.append(fc["name"].strip())
    # Anthropic-style tool_use blocks inside content list
    content = msg.get("content")
    if isinstance(content, list):
        for blk in content:
            if isinstance(blk, dict) and str(blk.get("type") or "").lower() == "tool_use":
                nm = blk.get("name")
                if isinstance(nm, str) and nm.strip():
                    names.append(nm.strip())
    return names


def evaluate_tool_call_ok(
    tool_names: list[str],
    finish_reason: str | None,
    content_text: str,
    thinking_detected: bool,
) -> bool | None:
    """Evaluate toolCallOk from parsed Probe A completion fields."""
    if any(n.strip().lower() == TOOL_NAME for n in tool_names):
        return True
    fr = (finish_reason or "").strip().lower()
    if fr in ("tool_calls", "function_call"):
        return False
    if fr == "length":
        # Truncated by tiny max_tokens=32 (e.g. reasoning model still thinking) -> inconclusive
        return None
    if fr == "stop":
        # Classic swallowed tool call (empty content) or relay stripped tools (plain text reply)
        return False
    if not fr and not content_text.strip() and not thinking_detected:
        return None
    return None


def is_tools_unsupported_4xx(status_code: int, error_body: str) -> bool:
    """Return True only when a 4xx/501 response explicitly rejects tools/functions."""
    if status_code not in (400, 403, 422, 501):
        return False
    if not isinstance(error_body, str) or not error_body.strip():
        return False
    if _AUTH_OR_QUOTA_ERR_RE.search(error_body):
        return False
    return bool(_TOOLS_UNSUPPORTED_ERR_RE.search(error_body))


def _finite_number(val: Any) -> float | None:
    if isinstance(val, bool):
        return None
    if isinstance(val, (int, float)) and math.isfinite(val):
        return float(val)
    return None


def extract_prompt_cache_hit(usage: Any) -> bool | None:
    """Check Round-2 usage for prompt cache hit across OpenAI / DeepSeek / Anthropic fields.

    Returns:
      - True if any recognized cache-read field > 0
      - False if at least one recognized cache-read field is explicitly present and all are 0
      - None if upstream omits all cache fields (honest unknown)
    """
    if not isinstance(usage, dict):
        return None
    seen: list[float] = []
    ptd = usage.get("prompt_tokens_details")
    if isinstance(ptd, dict) and "cached_tokens" in ptd:
        v = _finite_number(ptd.get("cached_tokens"))
        if v is not None:
            seen.append(v)
    for key in ("prompt_cache_hit_tokens", "cache_read_input_tokens"):
        if key in usage:
            v = _finite_number(usage.get(key))
            if v is not None:
                seen.append(v)
    if not seen:
        return None
    return any(v > 0 for v in seen)


def parse_probe_a_json(obj: Any, requested_model: str, elapsed_ms: int) -> dict[str, Any] | None:
    """Parse a non-streaming JSON chat completion response from Probe A."""
    if not isinstance(obj, dict):
        return None
    choices = obj.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return None
    ch0 = choices[0]
    msg = ch0.get("message")
    if not isinstance(msg, dict):
        msg = {}
    resp_model = obj.get("model") if isinstance(obj.get("model"), str) else None
    finish_reason = ch0.get("finish_reason") if isinstance(ch0.get("finish_reason"), str) else None
    tool_names = _extract_tool_names_from_message(msg)
    content_text = _extract_text_content(msg.get("content"))
    thinking = has_thinking_signal(msg)
    return {
        "valid": True,
        "response_model": resp_model.strip()[:80] if resp_model else None,
        "modelMatch": evaluate_model_match(requested_model, resp_model),
        "toolCallOk": evaluate_tool_call_ok(tool_names, finish_reason, content_text, thinking),
        "thinkingOk": True if thinking else None,
        "ttftMs": max(1, int(round(elapsed_ms))),
        "tps": None,
    }


def parse_probe_a_sse_events(
    events: Iterable[tuple[dict[str, Any], float]],
    requested_model: str,
    t0: float,
    end_t: float,
) -> dict[str, Any] | None:
    """Parse streamed SSE JSON chunks paired with monotonic timestamps."""
    resp_model: str | None = None
    finish_reason: str | None = None
    first_tok_t: float | None = None
    last_tok_t: float | None = None
    chunks = 0
    comp_tokens: int | None = None
    content_parts: list[str] = []
    thinking = False
    seen_choice = False

    # Reassemble streamed tool calls keyed by index
    tc_names_by_idx: dict[int, list[str]] = {}
    direct_tool_names: list[str] = []
    fc_name_parts: list[str] = []

    for obj, ts in events:
        if not isinstance(obj, dict):
            continue
        if not resp_model and isinstance(obj.get("model"), str) and obj["model"].strip():
            resp_model = obj["model"].strip()[:80]
        usage = obj.get("usage")
        if isinstance(usage, dict):
            ct = _finite_number(usage.get("completion_tokens"))
            if ct is not None and ct > 0:
                comp_tokens = int(ct)
        choices = obj.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            continue
        seen_choice = True
        ch0 = choices[0]
        fr = ch0.get("finish_reason")
        if isinstance(fr, str) and fr.strip():
            finish_reason = fr.strip()

        delta = ch0.get("delta")
        msg = ch0.get("message")
        payload = delta if isinstance(delta, dict) else (msg if isinstance(msg, dict) else {})
        if not payload:
            continue

        if has_thinking_signal(payload):
            thinking = True

        emitted = False
        piece = _extract_text_content(payload.get("content"))
        if piece:
            emitted = True
            if len(content_parts) < 64:
                content_parts.append(piece)

        for rkey in ("reasoning_content", "reasoning"):
            rv = payload.get(rkey)
            if isinstance(rv, str) and rv:
                emitted = True

        tcs = payload.get("tool_calls")
        if isinstance(tcs, list) and tcs:
            emitted = True
            for pos, tc in enumerate(tcs):
                if not isinstance(tc, dict):
                    continue
                idx = tc.get("index") if isinstance(tc.get("index"), int) else pos
                fn = tc.get("function")
                if isinstance(fn, dict) and isinstance(fn.get("name"), str) and fn["name"]:
                    tc_names_by_idx.setdefault(idx, []).append(fn["name"])
                elif isinstance(tc.get("name"), str) and tc["name"]:
                    tc_names_by_idx.setdefault(idx, []).append(tc["name"])

        fc = payload.get("function_call")
        if isinstance(fc, dict) and isinstance(fc.get("name"), str) and fc["name"]:
            emitted = True
            fc_name_parts.append(fc["name"])

        if isinstance(msg, dict) and msg is not delta:
            direct_tool_names.extend(_extract_tool_names_from_message(msg))

        if emitted:
            if first_tok_t is None:
                first_tok_t = ts
            last_tok_t = ts
            chunks += 1

    if not seen_choice:
        return None

    tool_names = ["".join(parts).strip() for _, parts in sorted(tc_names_by_idx.items()) if "".join(parts).strip()]
    if fc_name_parts:
        tool_names.append("".join(fc_name_parts).strip())
    tool_names.extend(direct_tool_names)

    content_text = "".join(content_parts)
    if not thinking and "<think>" in content_text.lower():
        m = _THINK_TAG_RE.search(content_text)
        if m and m.group(1).strip():
            thinking = True

    total_ms = max(1, int(round((end_t - t0) * 1000)))
    ttft_ms = max(1, int(round((first_tok_t - t0) * 1000))) if first_tok_t is not None else total_ms
    tps: float | None = None
    if chunks >= 2 and first_tok_t is not None and last_tok_t is not None:
        gen_sec = last_tok_t - first_tok_t
        if gen_sec >= 0.05:
            toks = comp_tokens if (comp_tokens and comp_tokens > 0) else chunks
            tps = round(min(400.0, toks / gen_sec), 1)

    return {
        "valid": True,
        "response_model": resp_model,
        "modelMatch": evaluate_model_match(requested_model, resp_model),
        "toolCallOk": evaluate_tool_call_ok(tool_names, finish_reason, content_text, thinking),
        "thinkingOk": True if thinking else None,
        "ttftMs": ttft_ms,
        "tps": tps,
    }


# ---------------------------------------------------------------------------
# Transport layer (stdlib urllib, zero redirects, mockable for offline tests)
# ---------------------------------------------------------------------------

@dataclass
class TransportResult:
    status_code: int
    content_type: str = ""
    body_text: str = ""
    sse_events: list[tuple[dict[str, Any], float]] | None = None
    t0: float = 0.0
    end_t: float = 0.0
    error_kind: str | None = None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def _build_opener(proxy: str | None) -> urllib.request.OpenerDirector:
    handlers: list[Any] = [
        urllib.request.HTTPSHandler(context=SSL_CTX),
        _NoRedirect(),
    ]
    if proxy:
        handlers.insert(0, urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener(*handlers)


class UrllibTransport:
    """Minimal stdlib HTTP transport with strict token cap and no-redirect guard."""

    def __init__(self, proxy: str | None = None) -> None:
        self.proxy = proxy

    def post_chat(
        self,
        url: str,
        api_key: str,
        payload: dict[str, Any],
        timeout: float,
        stream: bool,
    ) -> TransportResult:
        max_toks = payload.get("max_tokens")
        if not isinstance(max_toks, int) or max_toks <= 0 or max_toks > HARD_MAX_TOKENS_CAP:
            raise ValueError(f"max_tokens must be in 1..{HARD_MAX_TOKENS_CAP}")

        opener = _build_opener(self.proxy)
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "Accept": "text/event-stream, application/json" if stream else "application/json",
                "User-Agent": UA,
            },
        )
        t0 = time.perf_counter()
        try:
            with opener.open(req, timeout=timeout) as resp:
                code = int(getattr(resp, "status", 200) or 200)
                ctype = (resp.headers.get("content-type") or "").lower()
                if stream and "text/event-stream" in ctype:
                    events: list[tuple[dict[str, Any], float]] = []
                    for raw_line in resp:
                        now = time.perf_counter()
                        if now - t0 > timeout + 4.0:
                            break
                        line = raw_line.decode("utf-8", "replace").strip()
                        if not line.startswith("data:"):
                            continue
                        data_s = line[5:].strip()
                        if not data_s or data_s == "[DONE]":
                            break
                        try:
                            obj = json.loads(data_s)
                        except Exception:
                            continue
                        if isinstance(obj, dict):
                            events.append((obj, now))
                    return TransportResult(
                        status_code=code,
                        content_type=ctype,
                        sse_events=events,
                        t0=t0,
                        end_t=time.perf_counter(),
                    )
                raw = resp.read(262_144).decode("utf-8", "replace")
                return TransportResult(
                    status_code=code,
                    content_type=ctype,
                    body_text=raw,
                    t0=t0,
                    end_t=time.perf_counter(),
                )
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read(4096).decode("utf-8", "replace")
            except Exception:
                err_body = ""
            return TransportResult(
                status_code=int(exc.code),
                content_type=(exc.headers.get("content-type") or "").lower() if exc.headers else "",
                body_text=err_body,
                t0=t0,
                end_t=time.perf_counter(),
                error_kind="redirect" if 300 <= exc.code < 400 else None,
            )
        except (TimeoutError, socket.timeout):
            return TransportResult(status_code=0, t0=t0, end_t=time.perf_counter(), error_kind="timeout")
        except (urllib.error.URLError, OSError, HTTPException) as exc:
            kind = "timeout" if isinstance(getattr(exc, "reason", None), (TimeoutError, socket.timeout)) else "network"
            return TransportResult(status_code=0, t0=t0, end_t=time.perf_counter(), error_kind=kind)


# ---------------------------------------------------------------------------
# Candidate loading (strictly read-only DB + active stations.json rank order)
# ---------------------------------------------------------------------------

def has_free_balance(sys_type: str, raw_q: str) -> bool:
    try:
        q = json.loads(raw_q)
    except Exception:
        return False
    if isinstance(q, bool):
        return False
    if isinstance(q, (int, float)):
        return math.isfinite(q) and float(q) > 0
    if not isinstance(q, dict):
        return False
    keys = ("balance", "quota") if sys_type == "sub2api" else ("quota", "balance")
    for k in keys:
        v = q.get(k)
        if v is None or isinstance(v, bool):
            continue
        try:
            fv = float(v)
            if math.isfinite(fv) and fv > 0:
                return True
        except Exception:
            continue
    return False


@contextmanager
def open_vault_readonly(vault_db: Path):
    uri = vault_db.resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=15.0)) as conn:
        conn.execute("PRAGMA query_only = ON")
        conn.row_factory = sqlite3.Row
        yield conn


def load_active_station_order(stations_path: Path) -> dict[str, int]:
    """Return {domain: default_recommendation_rank_index} for active stations in stations.json."""
    if not stations_path.is_file():
        return {}
    doc = json.loads(stations_path.read_text(encoding="utf-8"))
    rows = doc.get("rows") if isinstance(doc, dict) else None
    if not isinstance(rows, list):
        return {}
    cols = doc.get("columns") if isinstance(doc.get("columns"), list) else None
    idx_dom = cols.index("domain") if (cols and "domain" in cols) else 0
    idx_status = cols.index("status") if (cols and "status" in cols) else 5

    order: dict[str, int] = {}
    for rank, row in enumerate(rows):
        if isinstance(row, dict):
            dom = str(row.get("domain") or "").strip().lower()
            status = str(row.get("status") or "active").strip().lower()
        elif isinstance(row, list) and len(row) > idx_dom:
            dom = str(row[idx_dom] or "").strip().lower()
            status = str(row[idx_status] or "").strip().lower() if len(row) > idx_status else "active"
        else:
            continue
        if dom and status == "active" and dom not in order:
            order[dom] = rank
    return order


def _load_l3_verified_models(events_jsonl: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not events_jsonl.is_file():
        return out
    try:
        for line in events_jsonl.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            obj = json.loads(line)
            if (
                isinstance(obj, dict)
                and obj.get("tier") == "L3_free_balance"
                and obj.get("verdict") == "verified_live"
            ):
                dom = str(obj.get("domain") or "").strip().lower()
                mdl = str(obj.get("model") or "").strip()
                if dom and is_safe_model_name(mdl):
                    out[dom] = mdl
    except Exception:
        return out
    return out


def _load_raw_default_models(raw_dir: Path, domain: str, default_group: str = "default") -> list[str]:
    p = raw_dir / f"{domain}.json.gz"
    if not p.is_file():
        return []
    try:
        doc = json.loads(gzip.decompress(p.read_bytes()).decode("utf-8"))
        data = (doc.get("pricing") or {}).get("data") if isinstance(doc, dict) else None
        if not isinstance(data, list):
            return []
        out: list[str] = []
        for item in data:
            if not isinstance(item, dict):
                continue
            m = item.get("model_name")
            if not isinstance(m, str):
                continue
            grps = item.get("enable_groups")
            if isinstance(grps, list) and grps:
                if (default_group and default_group in grps) or "default" in grps:
                    out.append(m)
            else:
                out.append(m)
        return out
    except Exception:
        return []


def load_candidates(
    vault_db: Path,
    limit: int,
    stations_path: Path = STATIONS_PATH,
    postlogin_facts: Path = POSTLOGIN_FACTS,
    events_jsonl: Path = EVENTS_JSONL,
    raw_dir: Path = RAW_DIR,
) -> list[dict[str, Any]]:
    """Load Top-N active free-balance stations ordered by stations.json recommendation rank."""
    active_order = load_active_station_order(stations_path)
    pf_stations: dict[str, Any] = {}
    if postlogin_facts.is_file():
        pf_stations = json.loads(postlogin_facts.read_text(encoding="utf-8")).get("stations", {})
    l3_verified = _load_l3_verified_models(events_jsonl)

    with open_vault_readonly(vault_db) as conn:
        rows = conn.execute(
            "SELECT domain, system_type, api_key, quota_info FROM stations "
            "WHERE status='LOGGED_IN' AND api_key IS NOT NULL AND length(trim(api_key)) >= 8 "
            "AND quota_info IS NOT NULL AND length(trim(quota_info)) > 0"
        ).fetchall()

    # First filter & rank purely by stations.json default order before inspecting raw gz files
    prelim: list[tuple[int, str, str, str, dict[str, Any] | None]] = []
    for r in rows:
        dom = str(r["domain"] or "").strip().lower()
        if not dom or dom == "agentied.top" or dom not in active_order or not CPT.valid_host(dom):
            continue
        sys_type = str(r["system_type"] or "").strip().lower()
        if not has_free_balance(sys_type, str(r["quota_info"] or "")):
            continue
        pf = pf_stations.get(dom)
        if isinstance(pf, dict):
            # Skip stations whose key already failed L2 check
            if pf.get("l2_state") != "ok":
                continue
        else:
            pf = None
        prelim.append((active_order[dom], dom, str(r["api_key"]).strip(), sys_type, pf))

    prelim.sort(key=lambda x: (x[0], x[1]))

    cands: list[dict[str, Any]] = []
    for rank, dom, api_key, _sys_type, pf in prelim:
        if len(cands) >= limit:
            break
        l3_list = [l3_verified[dom]] if dom in l3_verified else []
        l2_sample = ((pf.get("l2_models") or {}).get("sample") or []) if isinstance(pf, dict) else []
        picked = pick_target_model(l3_list + list(l2_sample))
        if not picked:
            def_grp = str((pf or {}).get("user_default_group") or "default")
            picked = pick_target_model(_load_raw_default_models(raw_dir, dom, def_grp))
        if not picked:
            continue
        cands.append(
            {
                "domain": dom,
                "origin": f"https://{dom}",
                "api_key": api_key,
                "model": picked,
                "rank": rank,
            }
        )
    return cands


# ---------------------------------------------------------------------------
# Probe A + Probe B execution
# ---------------------------------------------------------------------------

def _parse_json_object(text: str) -> dict[str, Any] | None:
    try:
        obj = json.loads(text)
    except Exception:
        return None
    return obj if isinstance(obj, dict) else None


def _parse_sse_text_events(text: str, ts: float) -> list[tuple[dict[str, Any], float]]:
    events: list[tuple[dict[str, Any], float]] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line.startswith("data:"):
            continue
        data_s = line[5:].strip()
        if not data_s or data_s == "[DONE]":
            break
        obj = _parse_json_object(data_s)
        if obj is not None:
            events.append((obj, ts))
    return events


def _parse_probe_b_response(res: TransportResult) -> dict[str, Any] | None:
    """Parse Probe B JSON response (with fallback if a relay streams SSE despite stream=False)."""
    if res.status_code != 200:
        return None
    obj = _parse_json_object(res.body_text)
    if obj is not None and isinstance(obj.get("choices"), list):
        return obj
    if res.body_text.lstrip().startswith("data:"):
        events = _parse_sse_text_events(res.body_text, res.end_t)
        if not events:
            return None
        merged: dict[str, Any] = {"choices": []}
        for chunk, _ in events:
            if isinstance(chunk.get("model"), str) and not merged.get("model"):
                merged["model"] = chunk["model"]
            if isinstance(chunk.get("usage"), dict):
                merged["usage"] = chunk["usage"]
            if isinstance(chunk.get("choices"), list) and chunk["choices"]:
                merged["choices"] = chunk["choices"]
        return merged if merged["choices"] else None
    return None


def probe_station(
    cand: dict[str, Any],
    transport: Any,
    timeout: float = 12.0,
    cache_pause: float = 0.4,
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    """Execute Probe A (tools + modelMatch + TTFT + thinking) and conditional Probe B (cache)."""
    dom = str(cand["domain"]).strip().lower()
    model = str(cand["model"]).strip()
    api_key = str(cand["api_key"]).strip()
    url = f"{cand['origin'].rstrip('/')}/v1/chat/completions"

    if not CPT.valid_host(dom) or not is_safe_model_name(model):
        return {"domain": dom, "retained": False, "reason": "unsafe_target"}

    # --- Probe A: Tool call + modelMatch + TTFT + thinkingOk ---
    probe_a_payload: dict[str, Any] = {
        "model": model,
        "messages": [{"role": "user", "content": "Call get_server_time now."}],
        "tools": TOOL_SPEC,
        "tool_choice": "auto",
        "max_tokens": PROBE_A_MAX_TOKENS,
        "temperature": 0,
        "stream": True,
    }
    res_a: TransportResult = transport.post_chat(url, api_key, probe_a_payload, timeout=timeout, stream=True)

    probe_a_http_ok = False
    model_match: bool | None = None
    tool_call_ok: bool | None = None
    thinking_ok: bool | None = None
    prompt_cache_hit: bool | None = None
    ttft_ms: int | None = None
    tps: float | None = None
    reason = "ok"

    if res_a.status_code == 200:
        parsed_a: dict[str, Any] | None = None
        if res_a.sse_events is not None:
            parsed_a = parse_probe_a_sse_events(res_a.sse_events, model, res_a.t0, res_a.end_t)
        elif res_a.body_text.lstrip().startswith("data:"):
            sse_fallback = _parse_sse_text_events(res_a.body_text, res_a.end_t)
            parsed_a = parse_probe_a_sse_events(sse_fallback, model, res_a.t0, res_a.end_t)
        else:
            obj_a = _parse_json_object(res_a.body_text)
            elapsed_ms = max(1, int(round((res_a.end_t - res_a.t0) * 1000)))
            parsed_a = parse_probe_a_json(obj_a, model, elapsed_ms) if obj_a is not None else None

        if parsed_a and parsed_a.get("valid"):
            probe_a_http_ok = True
            model_match = parsed_a["modelMatch"]
            tool_call_ok = parsed_a["toolCallOk"]
            thinking_ok = parsed_a["thinkingOk"]
            ttft_ms = parsed_a["ttftMs"]
            tps = parsed_a["tps"]
        else:
            reason = "invalid_200_body"
    elif is_tools_unsupported_4xx(res_a.status_code, res_a.body_text):
        tool_call_ok = False
        reason = f"tools_unsupported_http_{res_a.status_code}"
    else:
        reason = res_a.error_kind or f"http_{res_a.status_code}"

    # --- Probe B: 2-round Prompt Cache detection (ONLY when Probe A returned valid HTTP 200) ---
    if probe_a_http_ok:
        r1_payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": CACHE_SYSTEM_PREFIX},
                {"role": "user", "content": "Reply with only: R-001"},
            ],
            "max_tokens": PROBE_B_MAX_TOKENS,
            "temperature": 0,
            "stream": False,
        }
        res_b1: TransportResult = transport.post_chat(url, api_key, r1_payload, timeout=timeout, stream=False)
        obj_b1 = _parse_probe_b_response(res_b1)
        if obj_b1 is not None:
            if cache_pause > 0:
                time.sleep(cache_pause)
            r2_payload = {
                "model": model,
                "messages": [
                    {"role": "system", "content": CACHE_SYSTEM_PREFIX},
                    {"role": "user", "content": "Reply with only: R-002"},
                ],
                "max_tokens": PROBE_B_MAX_TOKENS,
                "temperature": 0,
                "stream": False,
            }
            res_b2: TransportResult = transport.post_chat(url, api_key, r2_payload, timeout=timeout, stream=False)
            obj_b2 = _parse_probe_b_response(res_b2)
            if obj_b2 is not None:
                prompt_cache_hit = extract_prompt_cache_hit(obj_b2.get("usage"))
                if model_match is None and isinstance(obj_b2.get("model"), str):
                    model_match = evaluate_model_match(model, obj_b2.get("model"))
                if thinking_ok is None and obj_b2["choices"] and isinstance(obj_b2["choices"][0], dict):
                    ch0_b2 = obj_b2["choices"][0]
                    if has_thinking_signal(ch0_b2.get("message") or ch0_b2.get("delta")):
                        thinking_ok = True

    retained = (model_match is not None) or (tool_call_ok is not None) or (prompt_cache_hit is not None)
    if not retained:
        return {"domain": dom, "retained": False, "reason": reason}

    now = (now_fn() if now_fn else datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)
    record: dict[str, Any] = {
        "probedAt": now.isoformat().replace("+00:00", "Z"),
        "model": model,
        "modelMatch": model_match,
        "toolCallOk": tool_call_ok,
        "promptCacheHit": prompt_cache_hit,
        "thinkingOk": thinking_ok,
        "billingConsistent": None,
        "ttftMs": ttft_ms,
        "tps": tps,
        "source": SOURCE_TAG,
    }
    try:
        CPT.checked_json(record, secrets=(api_key,))
    except ValueError:
        return {"domain": dom, "retained": False, "reason": "secret_guard"}

    return {"domain": dom, "retained": True, "record": record, "reason": reason}


# ---------------------------------------------------------------------------
# Document builder & sanitized atomic writer
# ---------------------------------------------------------------------------

def build_output_document(
    attempted: int,
    by_domain: dict[str, dict[str, Any]],
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    ordered = {k: by_domain[k] for k in sorted(by_domain)}
    now = (now_fn() if now_fn else datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)
    stats = {
        "attempted": int(attempted),
        "probed": len(ordered),
        "toolCallPass": sum(1 for v in ordered.values() if v.get("toolCallOk") is True),
        "toolCallFail": sum(1 for v in ordered.values() if v.get("toolCallOk") is False),
        "cacheHit": sum(1 for v in ordered.values() if v.get("promptCacheHit") is True),
        "modelMatchPass": sum(1 for v in ordered.values() if v.get("modelMatch") is True),
    }
    return {
        "schema": SCHEMA_VERSION,
        "generatedAt": now.isoformat().replace("+00:00", "Z"),
        "stats": stats,
        "byDomain": ordered,
    }


def write_sanitized_output(doc: dict[str, Any], out_path: Path, secrets: Iterable[str] = ()) -> str:
    """Validate document with CPT.checked_json (0 secret leaks) and write atomically."""
    secret_list = [s for s in secrets if isinstance(s, str) and s]
    CPT.checked_json(doc, secrets=secret_list)
    CPT.checked_json(doc)
    pretty = json.dumps(doc, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if CPT.SECRET.search(pretty) or any(s in pretty for s in secret_list):
        raise ValueError("unsafe output blocked")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile(dir=out_path.parent, delete=False, suffix=".tmp")
    tmp_path = Path(tmp.name)
    try:
        with tmp:
            tmp.write(pretty.encode("utf-8"))
        tmp_path.replace(out_path)
    finally:
        tmp_path.unlink(missing_ok=True)
    return pretty


def run_batch(
    cands: list[dict[str, Any]],
    transport: Any,
    concurrency: int = 6,
    timeout: float = 12.0,
    cache_pause: float = 0.4,
    now_fn: Callable[[], datetime] | None = None,
) -> tuple[dict[str, Any], dict[str, int]]:
    by_domain: dict[str, dict[str, Any]] = {}
    reasons: dict[str, int] = {}
    t_start = time.time()

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, concurrency)) as ex:
        futs = {
            ex.submit(probe_station, c, transport, timeout, cache_pause, now_fn): c["domain"]
            for c in cands
        }
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            done += 1
            dom = futs[fut]
            try:
                res = fut.result()
            except Exception as exc:
                res = {"domain": dom, "retained": False, "reason": type(exc).__name__}
            if res.get("retained") and isinstance(res.get("record"), dict):
                by_domain[dom] = res["record"]
            else:
                r = str(res.get("reason") or "err")
                reasons[r] = reasons.get(r, 0) + 1
            if done % 15 == 0 or done == len(cands):
                print(
                    f"  cap-probe {done}/{len(cands)} ({time.time() - t_start:.1f}s) | "
                    f"probed={len(by_domain)} | skipped={dict(sorted(reasons.items(), key=lambda kv: -kv[1])[:5])}",
                    flush=True,
                )

    doc = build_output_document(attempted=len(cands), by_domain=by_domain, now_fn=now_fn)
    return doc, reasons


def main() -> None:
    ap = argparse.ArgumentParser(description="Zero-cash L3 capability fingerprint prober on free-balance active stations")
    ap.add_argument("--vault-db", type=Path, default=DEFAULT_VAULT_DB)
    ap.add_argument("--stations-json", type=Path, default=STATIONS_PATH)
    ap.add_argument("--postlogin-facts", type=Path, default=POSTLOGIN_FACTS)
    ap.add_argument("--events-jsonl", type=Path, default=EVENTS_JSONL)
    ap.add_argument("--raw-dir", type=Path, default=RAW_DIR)
    ap.add_argument("--limit", type=int, default=60)
    ap.add_argument("--concurrency", type=int, default=6)
    ap.add_argument("--timeout", type=float, default=12.0)
    ap.add_argument("--cache-pause", type=float, default=0.4)
    ap.add_argument("--proxy", default=os.environ.get("RP_SWEEP_PROXY", "http://127.0.0.1:7890"))
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    proxy = args.proxy if args.proxy and args.proxy.lower() != "none" else None
    cands = load_candidates(
        vault_db=args.vault_db,
        limit=max(1, args.limit),
        stations_path=args.stations_json,
        postlogin_facts=args.postlogin_facts,
        events_jsonl=args.events_jsonl,
        raw_dir=args.raw_dir,
    )
    print(
        f"L3 capability candidates: {len(cands)} (limit={args.limit}, concurrency={args.concurrency}, "
        f"timeout={args.timeout}s, proxy={'on' if proxy else 'off'})",
        flush=True,
    )
    if args.dry_run:
        for i, c in enumerate(cands[:20], 1):
            print(f"  [{i:02d}] rank={c['rank']} {c['domain']} -> {c['model']}")
        return

    transport = UrllibTransport(proxy=proxy)
    doc, reasons = run_batch(
        cands=cands,
        transport=transport,
        concurrency=args.concurrency,
        timeout=args.timeout,
        cache_pause=args.cache_pause,
    )
    secrets = [c["api_key"] for c in cands]
    write_sanitized_output(doc, args.out, secrets=secrets)
    st = doc["stats"]
    by_dom = doc["byDomain"]
    cache_miss = sum(1 for v in by_dom.values() if v.get("promptCacheHit") is False)
    cache_unk = sum(1 for v in by_dom.values() if v.get("promptCacheHit") is None)
    model_fail = sum(1 for v in by_dom.values() if v.get("modelMatch") is False)
    thinking_pass = sum(1 for v in by_dom.values() if v.get("thinkingOk") is True)
    print(
        f"DONE -> {args.out}\n"
        f"  stats={json.dumps(st, ensure_ascii=False)}\n"
        f"  detail: cacheMiss={cache_miss}, cacheUnknown={cache_unk}, "
        f"modelMatchFail={model_fail}, thinkingPass={thinking_pass}, skipped={reasons}",
        flush=True,
    )


if __name__ == "__main__":
    main()
