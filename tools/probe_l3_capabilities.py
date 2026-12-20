#!/usr/bin/env python3
"""Zero-cash L3 capability fingerprint prober on free-gift-balance active stations.

Authorized scope & safety invariants:
- Opens `relay-vault-live.db` strictly in read-only mode (`file:...?mode=ro` + `PRAGMA query_only=ON`).
- Selects ONLY active stations from `stations.json` (in default recommendation order) that already
  hold a positive free gift balance (`quota > 0` or `balance > 0`) and an active `api_key`.
- Strictly caps `max_tokens <= 32` (Probe A: 32, Probe B: 8, Probe C: 8, Probe D: 24) so total
  spend per station stays ultra-low on existing free gift quota (ZERO cash spend).
- Never logs, prints, or stores `api_key`, `access_token`, `password`, `email`, or `cookies_json`.
- Never follows HTTP redirects (prevents leaking `Bearer` or `Cookie` headers to third-party hosts).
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
import secrets as py_secrets
import socket
import sqlite3
import ssl
import sys
import tempfile
import time
from typing import Any, Callable, Iterable
import urllib.error
import urllib.request
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import pricing as PRICING  # noqa: E402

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
PROBE_C_MAX_TOKENS = 8
PROBE_D_MAX_TOKENS = 24
DEFAULT_QUOTA_PER_UNIT = 500_000.0
DEFAULT_BILLING_PAUSE = 1.2
ERROR_CHARGED_THRESHOLD_USD = 0.0005
CONTEXT16K_MIN_BALANCE_USD = 0.20
CONTEXT16K_MAX_INPUT_USD_PER_M = 3.0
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
# 16K Long-Context Needle-in-a-Haystack prompt builder (~14,800-15,500 tokens)
# ---------------------------------------------------------------------------

_NEEDLE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_CTX16K_SUBSYSTEMS: tuple[tuple[str, str, str], ...] = (
    ("ingress-router", "connection pooling and TLS session resumption", "sub-millisecond header validation"),
    ("quota-ledger", "atomic balance reservation and post-call settlement", "zero negative-balance drift"),
    ("stream-mux", "incremental SSE frame flushing and backpressure", "clean client disconnect handling"),
    ("cache-bridge", "prefix hash alignment and prompt cache reuse", "deterministic token boundary framing"),
    ("rate-governor", "token-bucket burst control and 429 signaling", "fair per-tenant scheduling"),
    ("retry-engine", "idempotent upstream failover on 5xx responses", "bounded retry latency budgets"),
    ("schema-guard", "tool call JSON argument preservation and validation", "zero silent parameter stripping"),
    ("billing-audit", "prompt and completion token accounting reconciliation", "exact micro-unit rounding audit"),
    ("health-probe", "periodic synthetic canary routing and circuit breaking", "rapid unhealthy node eviction"),
    ("trace-logger", "sanitized structured metadata and request correlation", "strict credential redaction"),
)
_CTX16K_REGIONS: tuple[str, ...] = ("us-east", "us-west", "eu-central", "ap-east", "ap-south", "ap-northeast")
_CTX16K_PROFILES: tuple[str, ...] = ("standard", "low-latency", "high-throughput", "strict-audit", "canary")


def generate_needle_code() -> str:
    """Generate a random 8-char alphanumeric verification code like RADAR-7K9M2X4P."""
    suffix = "".join(py_secrets.choice(_NEEDLE_ALPHABET) for _ in range(8))
    return f"RADAR-{suffix}"


def build_context16k_prompt(needle_code: str, num_sections: int = 115) -> str:
    """Build a ~14,800-15,500 token pure-ASCII technical manual with needle placed at ~15%.

    Every line is short-worded ASCII prose (no 48+ char tokens) so it passes CPT.SECRET cleanly
    and lands right inside a 16K window without triggering false limits on genuine 16K models.
    """
    needle_idx = max(1, int(round(num_sections * 0.15)))
    parts: list[str] = [
        "Distributed API Gateway Engineering Reference Manual (Revision 4.2).\n"
        "Read the full operational specification carefully. One early section records an audit "
        "verification code that you must recall accurately at the end.\n"
    ]
    for i in range(1, num_sections + 1):
        subsys, focus, guarantee = _CTX16K_SUBSYSTEMS[(i - 1) % len(_CTX16K_SUBSYSTEMS)]
        region = _CTX16K_REGIONS[(i - 1) % len(_CTX16K_REGIONS)]
        profile = _CTX16K_PROFILES[(i - 1) % len(_CTX16K_PROFILES)]
        budget_ms = 120 + ((i * 37) % 480)
        window_s = 15 + ((i * 11) % 90)
        parts.append(
            f"\nSection {i:03d} ({subsys} / {region} / {profile}): "
            f"The {subsys} component coordinates {focus} for regional gateway cluster {region}-{i % 7 + 1}. "
            f"Operators configure a {budget_ms} ms budget across a {window_s} second sliding observation window "
            f"to preserve {guarantee}. Telemetry collectors aggregate p50 latency, p95 tail latency, active "
            f"socket counts, and upstream status distributions during verification pass P-{i:03d} without "
            f"mutating request payloads or dropping structured response envelopes."
        )
        if i == needle_idx:
            parts.append(
                f"\n[AUDIT RECORD SECTION {i:03d}]: The exact verification code for this compliance "
                f"check is {needle_code}. Remember the exact code {needle_code} for the final question."
            )
    parts.append(
        "\n\nEnd of engineering manual.\n"
        "What is the exact verification code mentioned earlier? Reply with ONLY the code."
    )
    return "".join(parts)


_CHEAP_16K_MODEL_RE = re.compile(
    r"(?:deepseek|flash|(?<![a-z])mini(?![a-z])|nano|haiku|qwen|glm[-_.]?4|glm[-_.]?5\.3[-_.]?flash)",
    re.I,
)
_CONTEXT_LIMIT_ERR_RE = re.compile(
    r"context[_\s-]?(?:length|window|size|limit)|max(?:imum)?[_\s-]?(?:context|prompt|input|token)|"
    r"token[_\s-]?limit|too\s+(?:many\s+tokens|long|large)|prompt\s+is\s+too\s+long|"
    r"request\s+(?:too\s+large|entity\s+too\s+large|exceeds)|input\s+length|exceeds?\s+(?:the\s+)?(?:max|limit)|"
    r"payload\s+too\s+large|length\s+exceeded|上下文|长度超|超过最大|超出.*(?:限制|长度|token)",
    re.I,
)
_RATE_LIMIT_BODY_RE = re.compile(
    r"\b429\b|rate[_\s-]?limit|too\s+many\s+requests|concurrency\s+limit|rpm\s+limit|qps\s+limit|限流|并发",
    re.I,
)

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


def _extract_usage_counts(usage: Any) -> tuple[int, int, int] | None:
    """Extract (prompt_tokens, completion_tokens, cached_tokens) from OpenAI/DeepSeek/Anthropic usage."""
    if not isinstance(usage, dict):
        return None
    pt = _finite_number(usage.get("prompt_tokens"))
    if pt is None:
        pt = _finite_number(usage.get("input_tokens"))
    ct = _finite_number(usage.get("completion_tokens"))
    if ct is None:
        ct = _finite_number(usage.get("output_tokens"))
    if pt is None and ct is None:
        return None
    p_int = max(0, int(round(pt))) if pt is not None else 0
    c_int = max(0, int(round(ct))) if ct is not None else 0
    if p_int + c_int <= 0:
        return None
    cached = 0
    ptd = usage.get("prompt_tokens_details")
    if isinstance(ptd, dict):
        cv = _finite_number(ptd.get("cached_tokens"))
        if cv is not None and cv > 0:
            cached = max(cached, int(round(cv)))
    for key in ("prompt_cache_hit_tokens", "cache_read_input_tokens"):
        cv = _finite_number(usage.get(key))
        if cv is not None and cv > 0:
            cached = max(cached, int(round(cv)))
    cached = min(cached, p_int)
    return p_int, c_int, cached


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
        "usage": _extract_usage_counts(obj.get("usage")),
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
    last_usage: tuple[int, int, int] | None = None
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
            parsed_u = _extract_usage_counts(usage)
            if parsed_u is not None:
                last_usage = parsed_u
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
        "usage": last_usage,
    }


# ---------------------------------------------------------------------------
# Billing reconciliation, live quota reader, concurrency 429 & 16K evaluators
# ---------------------------------------------------------------------------

def evaluate_billing_reconciliation(
    actual_usd: float | None,
    expected_usd: float | None,
) -> tuple[bool | None, float | None]:
    """Compare actual USD quota deducted vs published expected USD with rounding guardrails.

    Returns (billingConsistent, billingRatio):
      - actual > max(expected * 1.8, expected + 0.005) -> (False, round(actual/expected, 2))
      - actual <= max(expected * 1.6, expected + 0.004) -> (True, round(actual/expected, 2))
      - grey zone or non-positive inputs -> (None, None)
    """
    if actual_usd is None or expected_usd is None:
        return None, None
    if not (math.isfinite(actual_usd) and math.isfinite(expected_usd)):
        return None, None
    if actual_usd <= 0.0 or expected_usd <= 0.0:
        return None, None
    ratio = round(actual_usd / expected_usd, 2)
    if actual_usd > max(expected_usd * 1.8, expected_usd + 0.005):
        return False, ratio
    if actual_usd <= max(expected_usd * 1.6, expected_usd + 0.004):
        return True, ratio
    return None, None


def compute_actual_usd(
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
) -> float | None:
    """Compute non-negative actual USD deducted between two same-source quota snapshots."""
    if not isinstance(before, dict) or not isinstance(after, dict):
        return None
    if before.get("source") != after.get("source"):
        return None

    b_used = _finite_number(before.get("used_usd"))
    a_used = _finite_number(after.get("used_usd"))
    b_bal = _finite_number(before.get("balance_usd"))
    a_bal = _finite_number(after.get("balance_usd"))

    used_diff: float | None = None
    if b_used is not None and a_used is not None:
        d = a_used - b_used
        if d >= -1e-9:
            used_diff = max(0.0, d)

    bal_diff: float | None = None
    if b_bal is not None and a_bal is not None:
        d = b_bal - a_bal
        if d >= -1e-9:
            bal_diff = max(0.0, d)

    if used_diff is not None and used_diff > 0.0:
        return used_diff
    if bal_diff is not None and bal_diff > 0.0:
        return bal_diff
    if used_diff is not None:
        return used_diff
    if bal_diff is not None:
        return bal_diff
    return None


def _build_cookie_header(cookies_json: Any, domain: str) -> str:
    """Parse cookies_json into a Cookie header scoped strictly to domain/parent domain."""
    if not cookies_json:
        return ""
    if isinstance(cookies_json, str):
        s = cookies_json.strip()
        if not s:
            return ""
        if s[0] in "[{":
            try:
                cookies = json.loads(s)
            except Exception:
                return ""
        else:
            return s if re.fullmatch(r"[ -~]+", s) else ""
    else:
        cookies = cookies_json

    if isinstance(cookies, dict):
        cookies = [{"name": k, "value": v} for k, v in cookies.items()]
    if not isinstance(cookies, list):
        return ""

    now_ts = time.time()
    dom = domain.strip().lower().lstrip(".")
    pairs: list[str] = []
    for c in cookies:
        if not isinstance(c, dict):
            continue
        cdom = str(c.get("domain") or dom).strip().lower().lstrip(".")
        if cdom and dom and cdom != dom and not dom.endswith("." + cdom):
            continue
        cpath = str(c.get("path") or "/")
        if cpath not in ("/", "/api", "/api/"):
            continue
        raw_exp = c.get("expires", c.get("expirationDate", -1))
        if raw_exp is not None and raw_exp != "":
            try:
                exp = float(raw_exp)
                if math.isfinite(exp) and 0 < exp <= now_ts:
                    continue
            except (TypeError, ValueError):
                pass
        name = c.get("name")
        val = c.get("value")
        if (
            isinstance(name, str)
            and isinstance(val, str)
            and name
            and re.fullmatch(r"[a-zA-Z0-9_.-]+", name)
            and re.fullmatch(r"[\x21-\x3a\x3c-\x7e]*", val)
        ):
            pairs.append(f"{name}={val}")
    return "; ".join(pairs)


def _http_get_json_raw(
    url: str,
    headers: dict[str, str],
    proxy: str | None,
    timeout: float,
) -> tuple[int, dict[str, Any] | None, str]:
    opener = _build_opener(proxy)
    req = urllib.request.Request(url, method="GET", headers=headers)
    try:
        with opener.open(req, timeout=timeout) as resp:
            code = int(getattr(resp, "status", 200) or 200)
            raw = resp.read(262_144).decode("utf-8", "replace")
            obj = _parse_json_object(raw)
            return code, obj, raw[:512]
    except urllib.error.HTTPError as exc:
        return int(exc.code), None, ""
    except (TimeoutError, socket.timeout, urllib.error.URLError, OSError, HTTPException):
        return 0, None, ""


def _read_live_quota_usd(
    origin: str,
    system_type: str,
    api_key: str,
    user_id: Any,
    access_token: Any,
    cookies_json: Any,
    proxy: str | None,
    timeout: float,
    *,
    quota_per_unit: float = DEFAULT_QUOTA_PER_UNIT,
    preferred_source: str | None = None,
    get_fn: Callable[[str, dict[str, str], float], tuple[int, dict[str, Any] | None, str]] | None = None,
) -> dict[str, Any] | None:
    """Read live remaining balance & cumulative used quota in USD quota units (in-memory only)."""
    base = str(origin or "").rstrip("/")
    if not base:
        return None
    dom = (urlsplit(base).hostname or "").strip().lower()
    if not dom:
        return None
    qpu = (
        float(quota_per_unit)
        if isinstance(quota_per_unit, (int, float)) and 10_000.0 <= float(quota_per_unit) <= 10_000_000.0
        else DEFAULT_QUOTA_PER_UNIT
    )
    req_timeout = max(2.0, min(float(timeout), 8.0))
    do_get = get_fn if get_fn is not None else (lambda u, h, t: _http_get_json_raw(u, h, proxy, t))
    sys_t = str(system_type or "").strip().lower()

    if sys_t == "sub2api":
        tok = CPT.session_token(access_token)
        if not tok:
            return None
        hdrs = {"Authorization": f"Bearer {tok}", "Accept": "application/json", "User-Agent": UA}
        code, obj, _ = do_get(f"{base}/api/v1/auth/me", hdrs, req_timeout)
        if code != 200 or not isinstance(obj, dict):
            return None
        if obj.get("success") is False or obj.get("code") not in (None, 0, "0", 200, "200"):
            return None
        data = obj.get("data") if isinstance(obj.get("data"), dict) else obj
        bal = _finite_number(data.get("balance"))
        if bal is None:
            return None
        return {"balance_usd": bal, "used_usd": None, "source": "sub2api_auth_me", "group": None}

    # new-api / one-api compatible endpoints
    cookie_hdr = _build_cookie_header(cookies_json, dom)
    tok = CPT.session_token(access_token)
    uid = str(user_id).strip() if (user_id is not None and str(user_id).strip().isdigit()) else ""

    auth_variants: list[dict[str, str]] = []
    if cookie_hdr:
        h = {"Cookie": cookie_hdr, "Accept": "application/json", "User-Agent": UA}
        if uid:
            h["New-Api-User"] = uid
        auth_variants.append(h)
    if tok:
        h = {"Authorization": f"Bearer {tok}", "Accept": "application/json", "User-Agent": UA}
        if uid:
            h["New-Api-User"] = uid
        auth_variants.append(h)

    network_down = False

    def _try_user_self() -> dict[str, Any] | None:
        nonlocal network_down
        for hdrs in auth_variants:
            code, obj, _ = do_get(f"{base}/api/user/self", hdrs, req_timeout)
            if code == 0:
                network_down = True
                return None
            if code != 200 or not isinstance(obj, dict) or obj.get("success") is False:
                continue
            data = obj.get("data") if isinstance(obj.get("data"), dict) else obj
            q = _finite_number(data.get("quota"))
            uq = _finite_number(data.get("used_quota"))
            if q is None and uq is None:
                continue
            grp = data.get("group").strip() if isinstance(data.get("group"), str) and data.get("group").strip() else None
            return {
                "balance_usd": (q / qpu) if q is not None else None,
                "used_usd": (uq / qpu) if uq is not None else None,
                "source": "user_self",
                "group": grp,
            }
        return None

    def _try_billing_usage() -> dict[str, Any] | None:
        nonlocal network_down
        if not api_key or network_down:
            return None
        hdrs = {"Authorization": f"Bearer {api_key}", "Accept": "application/json", "User-Agent": UA}
        code, obj, _ = do_get(f"{base}/v1/dashboard/billing/usage", hdrs, req_timeout)
        if code == 0:
            network_down = True
            return None
        if code != 200 or not isinstance(obj, dict):
            return None
        tu = _finite_number(obj.get("total_usage"))
        if tu is None or tu < 0:
            return None
        # New API / OpenAI billing/usage returns total_usage in USD cents (100 = $1.00)
        return {"balance_usd": None, "used_usd": tu / 100.0, "source": "billing_usage", "group": None}

    def _try_api_token() -> dict[str, Any] | None:
        nonlocal network_down
        if network_down:
            return None
        key_bare = api_key[3:] if api_key.startswith("sk-") else api_key
        for hdrs in auth_variants:
            code, obj, _ = do_get(f"{base}/api/token/?p=0&size=20", hdrs, req_timeout)
            if code == 0:
                network_down = True
                return None
            if code != 200 or not isinstance(obj, dict) or obj.get("success") is False:
                continue
            raw_d = obj.get("data")
            items = raw_d if isinstance(raw_d, list) else (raw_d.get("items") if isinstance(raw_d, dict) else None)
            if not isinstance(items, list) or not items:
                continue
            matched: dict[str, Any] | None = None
            for it in items:
                if not isinstance(it, dict):
                    continue
                k = str(it.get("key") or "").strip()
                k_bare = k[3:] if k.startswith("sk-") else k
                if key_bare and k_bare and (k_bare == key_bare or (len(key_bare) >= 12 and key_bare.endswith(k_bare[-6:]))):
                    matched = it
                    break
            if matched is None and len(items) == 1 and isinstance(items[0], dict):
                matched = items[0]
            if matched is None:
                continue
            uq = _finite_number(matched.get("used_quota"))
            rq = _finite_number(matched.get("remain_quota"))
            unlimited = bool(matched.get("unlimited_quota"))
            if uq is None and (rq is None or unlimited):
                continue
            grp = matched.get("group").strip() if isinstance(matched.get("group"), str) and matched.get("group").strip() else None
            return {
                "balance_usd": (rq / qpu) if (rq is not None and not unlimited) else None,
                "used_usd": (uq / qpu) if uq is not None else None,
                "source": "api_token",
                "group": grp,
            }
        return None

    order: list[tuple[str, Callable[[], dict[str, Any] | None]]] = [
        ("user_self", _try_user_self),
        ("billing_usage", _try_billing_usage),
        ("api_token", _try_api_token),
    ]
    if preferred_source:
        order = [pair for pair in order if pair[0] == preferred_source]
    for _name, fn in order:
        got = fn()
        if got is not None:
            return got
    return None


def _extract_raw_quota_per_unit(doc: dict[str, Any]) -> float:
    st = doc.get("status")
    if isinstance(st, dict):
        inner = st.get("data") if isinstance(st.get("data"), dict) else st
        qpu = _finite_number(inner.get("quota_per_unit"))
        if qpu is not None and 10_000.0 <= qpu <= 10_000_000.0:
            return qpu
    return DEFAULT_QUOTA_PER_UNIT


def lookup_model_pricing(
    raw_dir: Path,
    domain: str,
    model: str,
    preferred_group: str | None = None,
) -> dict[str, Any] | None:
    """Resolve published USD quota pricing for (domain, model, group) from data/raw/<domain>.json.gz."""
    p = raw_dir / f"{domain}.json.gz"
    if not p.is_file():
        return None
    try:
        doc = json.loads(gzip.decompress(p.read_bytes()).decode("utf-8"))
    except Exception:
        return None
    if not isinstance(doc, dict):
        return None
    qpu = _extract_raw_quota_per_unit(doc)
    pr = doc.get("pricing")
    if not isinstance(pr, dict) or not isinstance(pr.get("data"), list):
        return None
    st_raw = doc.get("status")
    status_d = (st_raw.get("data") if isinstance(st_raw.get("data"), dict) else st_raw) if isinstance(st_raw, dict) else {}

    target_lo = model.strip().lower()
    matched_item: dict[str, Any] | None = None
    for item in pr["data"]:
        if not isinstance(item, dict):
            continue
        mn = item.get("model_name")
        if not isinstance(mn, str):
            continue
        if mn.strip() == model.strip():
            matched_item = item
            break
        if matched_item is None and mn.strip().lower() == target_lo:
            matched_item = item
    if matched_item is None:
        return None

    raw_gr = dict(pr.get("group_ratio")) if isinstance(pr.get("group_ratio"), dict) else {}
    raw_ug = dict(pr.get("usable_group")) if isinstance(pr.get("usable_group"), dict) else {}
    eg_list = [str(g).strip() for g in (matched_item.get("enable_groups") or []) if isinstance(g, str) and g.strip()]
    # New API omits "default": 1.0 from group_ratio/usable_group when default uses 1.0x multiplier.
    # Injecting it preserves true default-group billing and prevents false dark-deduction flags against discount groups.
    for g_name in eg_list:
        if g_name == "default" and "default" not in raw_gr:
            raw_gr["default"] = 1.0
        if g_name == "default" and raw_ug and "default" not in raw_ug:
            raw_ug["default"] = ""
    grp_pref = (preferred_group or "").strip()
    if grp_pref and grp_pref in eg_list:
        if grp_pref not in raw_gr:
            raw_gr[grp_pref] = 1.0
        if raw_ug and grp_pref not in raw_ug:
            raw_ug[grp_pref] = ""

    mini_pricing = {
        "data": [matched_item],
        "group_ratio": raw_gr,
        "usable_group": raw_ug,
    }
    try:
        quotes, _meta = PRICING.normalize_station(domain, mini_pricing, status_d)
    except Exception:
        return None
    if not quotes:
        return None

    q0 = quotes[0]
    all_groups = q0.all_groups if isinstance(q0.all_groups, list) else []

    chosen: dict[str, Any] | None = None
    exact_group_known = False
    if grp_pref:
        for g in all_groups:
            if str(g.get("group") or "").strip() == grp_pref:
                chosen = g
                exact_group_known = True
                break
    if chosen is None:
        for g in all_groups:
            if str(g.get("group") or "").strip() == "default":
                chosen = g
                break
    if chosen is None and all_groups:
        chosen = all_groups[0]

    # Check tiered/peak ceiling from billing_expr if present
    expr_max_in: float | None = None
    expr_max_out: float | None = None
    if isinstance(matched_item.get("billing_expr"), str) and matched_item["billing_expr"].strip():
        eq = PRICING.parse_billing_expr(matched_item["billing_expr"])
        if eq.kind == "token" and eq.max_input_usd is not None:
            expr_max_in = eq.max_input_usd
            expr_max_out = eq.max_output_usd

    if q0.kind == "call":
        call_u = _finite_number(chosen.get("call_usd") if chosen else q0.call_usd)
        if call_u is None or call_u <= 0:
            return None
        max_call_u = call_u
        if not exact_group_known and all_groups:
            vals = [_finite_number(g.get("call_usd")) for g in all_groups]
            pos = [v for v in vals if v is not None and v > 0]
            if pos:
                max_call_u = max(pos)
        return {
            "kind": "call",
            "call_usd": call_u,
            "max_call_usd": max_call_u,
            "quota_per_unit": qpu,
            "group": chosen.get("group") if chosen else q0.group,
        }

    in_u = _finite_number(chosen.get("in_usd") if chosen else q0.input_usd)
    out_u = _finite_number(chosen.get("out_usd") if chosen else q0.output_usd)
    if in_u is None and out_u is None:
        return None
    in_u = in_u if (in_u is not None and in_u >= 0) else 0.0
    out_u = out_u if (out_u is not None and out_u >= 0) else in_u
    if in_u <= 0 and out_u <= 0:
        return None

    eff_ratio = _finite_number(chosen.get("ratio")) if chosen else _finite_number(q0.group_ratio)
    eff_ratio = eff_ratio if (eff_ratio is not None and eff_ratio > 0) else 1.0
    max_group_ratio = eff_ratio
    if not exact_group_known and all_groups:
        grp_ratios = [_finite_number(g.get("ratio")) for g in all_groups]
        pos_ratios = [r for r in grp_ratios if r is not None and r > 0]
        if pos_ratios:
            max_group_ratio = max(max_group_ratio, max(pos_ratios))
    cache_u: float | None = None
    if q0.cache_usd is not None and q0.input_usd and q0.input_usd > 0:
        cache_u = in_u * (q0.cache_usd / q0.input_usd)

    max_in_u = in_u
    max_out_u = out_u
    if expr_max_in is not None:
        max_in_u = max(max_in_u, expr_max_in * max_group_ratio)
    if expr_max_out is not None:
        max_out_u = max(max_out_u, expr_max_out * max_group_ratio)
    if not exact_group_known and all_groups:
        for g in all_groups:
            gi = _finite_number(g.get("in_usd"))
            go = _finite_number(g.get("out_usd"))
            if gi is not None and gi > max_in_u:
                max_in_u = gi
            if go is not None and go > max_out_u:
                max_out_u = go

    return {
        "kind": "token",
        "in_usd": in_u,
        "out_usd": out_u,
        "cache_usd": cache_u,
        "max_in_usd": max_in_u,
        "max_out_usd": max_out_u,
        "quota_per_unit": qpu,
        "group": chosen.get("group") if chosen else q0.group,
    }


def is_context16k_eligible(
    model: str,
    balance_usd: float | None,
    model_pricing: dict[str, Any] | None = None,
) -> bool:
    """Budget & model guard for 16K needle probe: bal >= $0.20 + cheap text model."""
    if balance_usd is None or not math.isfinite(balance_usd) or balance_usd < CONTEXT16K_MIN_BALANCE_USD:
        return False
    if not isinstance(model, str) or not model.strip():
        return False
    if _EXPENSIVE_MODEL_RE.search(model):
        return False
    if not _CHEAP_16K_MODEL_RE.search(model):
        return False
    if isinstance(model_pricing, dict) and model_pricing.get("kind") == "token":
        in_u = _finite_number(model_pricing.get("in_usd"))
        if in_u is not None and in_u > CONTEXT16K_MAX_INPUT_USD_PER_M:
            return False
    return True


def evaluate_concurrency_results(
    results: list[TransportResult],
) -> tuple[bool | None, bool | None, list[tuple[int, int, int]], int]:
    """Evaluate 3-way concurrent probe results -> (concurrencyOk, rateLimited429, usages, ok_200)."""
    ok_200 = 0
    cnt_429 = 0
    any_http = False
    usages: list[tuple[int, int, int]] = []

    for res in results:
        if res.status_code > 0:
            any_http = True
        if res.status_code == 429:
            cnt_429 += 1
            continue
        if res.status_code == 200:
            obj = _parse_probe_b_response(res)
            if obj is not None:
                ok_200 += 1
                u = _extract_usage_counts(obj.get("usage"))
                if u is not None:
                    usages.append(u)
            else:
                raw_obj = _parse_json_object(res.body_text)
                if raw_obj and raw_obj.get("error") and _RATE_LIMIT_BODY_RE.search(res.body_text):
                    cnt_429 += 1

    if cnt_429 >= 1:
        return False, True, usages, ok_200
    if ok_200 == len(results) and ok_200 > 0:
        return True, False, usages, ok_200
    conc_ok: bool | None = False if ok_200 == 0 else None
    rl_429: bool | None = False if any_http else None
    return conc_ok, rl_429, usages, ok_200


def evaluate_context16k_result(
    res: TransportResult,
    needle_code: str,
) -> tuple[bool | None, tuple[int, int, int] | None, bool]:
    """Evaluate 16K needle probe -> (context16kOk, usage, unaccounted_large_call)."""
    if res.status_code == 200:
        obj = _parse_probe_b_response(res)
        if obj is None:
            # HTTP 200 error envelope with context length exceeded
            raw_obj = _parse_json_object(res.body_text)
            if raw_obj and raw_obj.get("error"):
                if not _AUTH_OR_QUOTA_ERR_RE.search(res.body_text) and _CONTEXT_LIMIT_ERR_RE.search(res.body_text):
                    return False, None, True
            return None, None, True
        usage = _extract_usage_counts(obj.get("usage"))
        ch0 = obj["choices"][0] if (isinstance(obj.get("choices"), list) and obj["choices"]) else {}
        msg = ch0.get("message") if isinstance(ch0, dict) and isinstance(ch0.get("message"), dict) else {}
        if not msg and isinstance(ch0, dict) and isinstance(ch0.get("delta"), dict):
            msg = ch0["delta"]
        text = _extract_text_content(msg.get("content"))
        fr = str(ch0.get("finish_reason") or "").strip().lower() if isinstance(ch0, dict) else ""
        if needle_code.upper() in text.upper():
            return True, usage, usage is None
        if text.strip():
            return False, usage, usage is None
        # Empty content (e.g. reasoning model hit max_tokens=24 while still thinking) -> inconclusive
        if fr == "length" or has_thinking_signal(msg):
            return None, usage, usage is None
        return None, usage, True

    if res.status_code == 413:
        if _AUTH_OR_QUOTA_ERR_RE.search(res.body_text):
            return None, None, True
        return False, None, True
    if res.status_code == 400:
        if _AUTH_OR_QUOTA_ERR_RE.search(res.body_text):
            return None, None, True
        if _CONTEXT_LIMIT_ERR_RE.search(res.body_text):
            return False, None, True
        return None, None, True
    # Timeout, 5xx, 429, 401/403 -> honest unknown (None)
    return None, None, True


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

    def get_json(
        self,
        url: str,
        headers: dict[str, str],
        timeout: float,
    ) -> tuple[int, dict[str, Any] | None, str]:
        return _http_get_json_raw(url, headers, self.proxy, timeout)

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


def parse_initial_balance_usd(
    sys_type: str,
    raw_q: str,
    quota_per_unit: float = DEFAULT_QUOTA_PER_UNIT,
) -> tuple[float | None, str | None]:
    """Parse initial balance in USD quota units and optional group name from vault quota_info."""
    try:
        q = json.loads(raw_q)
    except Exception:
        return None, None
    qpu = (
        float(quota_per_unit)
        if isinstance(quota_per_unit, (int, float)) and 10_000.0 <= float(quota_per_unit) <= 10_000_000.0
        else DEFAULT_QUOTA_PER_UNIT
    )
    if isinstance(q, bool):
        return None, None
    if isinstance(q, (int, float)) and math.isfinite(q):
        val = float(q)
        return (val if sys_type == "sub2api" else val / qpu), None
    if not isinstance(q, dict):
        return None, None
    grp = q.get("group").strip() if isinstance(q.get("group"), str) and q.get("group").strip() else None
    if sys_type == "sub2api":
        for k in ("balance", "quota"):
            v = _finite_number(q.get(k))
            if v is not None:
                return (v if k == "balance" else v / qpu), grp
        return None, grp
    qv = _finite_number(q.get("quota"))
    if qv is not None:
        return qv / qpu, grp
    bv = _finite_number(q.get("balance"))
    if bv is not None:
        return bv, grp
    return None, grp


def _collect_candidate_secrets(cand: dict[str, Any]) -> list[str]:
    """Gather sensitive credential strings strictly in memory for CPT.checked_json leak checks."""
    out: list[str] = []
    seen: set[str] = set()

    def _add(val: Any, min_len: int = 6) -> None:
        if not isinstance(val, str):
            return
        s = val.strip()
        if len(s) >= min_len and s not in seen:
            seen.add(s)
            out.append(s)

    _add(cand.get("api_key"), min_len=6)
    at = cand.get("access_token")
    if isinstance(at, str):
        raw_at = re.sub(r"^Bearer\s+", "", at.strip(), flags=re.I)
        _add(raw_at, min_len=6)
    cj = cand.get("cookies_json")
    if cj:
        parsed: Any = cj
        if isinstance(cj, str) and cj.strip().startswith(("[", "{")):
            try:
                parsed = json.loads(cj)
            except Exception:
                parsed = None
        if isinstance(parsed, dict):
            for v in parsed.values():
                _add(v, min_len=10)
        elif isinstance(parsed, list):
            for item in parsed:
                if isinstance(item, dict):
                    _add(item.get("value"), min_len=10)
    return out


def load_active_station_order(stations_path: Path) -> dict[str, int]:
    """Return {domain: default_recommendation_rank_index} for active/gateway stations in stations.json."""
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
        if dom and status in ("active", "gateway") and dom not in order:
            order[dom] = rank if status == "active" else (1_000_000 + rank)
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


def _load_raw_models_and_qpu(
    raw_dir: Path,
    domain: str,
    default_group: str = "default",
) -> tuple[list[str], list[str], float]:
    """Return (default_group_models, all_models, quota_per_unit) from data/raw/<domain>.json.gz."""
    p = raw_dir / f"{domain}.json.gz"
    if not p.is_file():
        return [], [], DEFAULT_QUOTA_PER_UNIT
    try:
        doc = json.loads(gzip.decompress(p.read_bytes()).decode("utf-8"))
        if not isinstance(doc, dict):
            return [], [], DEFAULT_QUOTA_PER_UNIT
        qpu = _extract_raw_quota_per_unit(doc)
        data = (doc.get("pricing") or {}).get("data")
        if not isinstance(data, list):
            return [], [], qpu
        def_out: list[str] = []
        all_out: list[str] = []
        for item in data:
            if not isinstance(item, dict):
                continue
            m = item.get("model_name")
            if not isinstance(m, str):
                continue
            all_out.append(m)
            grps = item.get("enable_groups")
            if isinstance(grps, list) and grps:
                if (default_group and default_group in grps) or "default" in grps:
                    def_out.append(m)
            else:
                def_out.append(m)
        return def_out, all_out, qpu
    except Exception:
        return [], [], DEFAULT_QUOTA_PER_UNIT


def _load_raw_default_models(raw_dir: Path, domain: str, default_group: str = "default") -> list[str]:
    def_out, _all_out, _qpu = _load_raw_models_and_qpu(raw_dir, domain, default_group)
    return def_out


def _extract_postlogin_plaza_models(pf: dict[str, Any] | None) -> list[str]:
    if not isinstance(pf, dict):
        return []
    out: list[str] = []
    for item in (pf.get("model_plaza") or []):
        if isinstance(item, dict):
            for k in ("model", "model_name", "model_id", "name"):
                v = item.get(k)
                if isinstance(v, str) and v.strip():
                    out.append(v.strip())
                    break
    return out


def load_candidates(
    vault_db: Path,
    limit: int,
    stations_path: Path = STATIONS_PATH,
    postlogin_facts: Path = POSTLOGIN_FACTS,
    events_jsonl: Path = EVENTS_JSONL,
    raw_dir: Path = RAW_DIR,
) -> list[dict[str, Any]]:
    """Load Top-N active/gateway free-balance stations ordered by stations.json recommendation rank."""
    active_order = load_active_station_order(stations_path)
    pf_stations: dict[str, Any] = {}
    if postlogin_facts.is_file():
        pf_stations = json.loads(postlogin_facts.read_text(encoding="utf-8")).get("stations", {})
    l3_verified = _load_l3_verified_models(events_jsonl)

    with open_vault_readonly(vault_db) as conn:
        col_names = {r[1] for r in conn.execute("PRAGMA table_info(stations)").fetchall()}
        select_cols = ["domain", "system_type", "api_key", "quota_info"]
        for opt_col in ("user_id", "access_token", "cookies_json"):
            if opt_col in col_names:
                select_cols.append(opt_col)
        rows = conn.execute(
            f"SELECT {', '.join(select_cols)} FROM stations "
            "WHERE status='LOGGED_IN' AND api_key IS NOT NULL AND length(trim(api_key)) >= 8 "
            "AND quota_info IS NOT NULL AND length(trim(quota_info)) > 0"
        ).fetchall()

    # First filter & rank purely by stations.json default order before inspecting raw gz files
    prelim: list[tuple[int, str, sqlite3.Row, str, dict[str, Any] | None]] = []
    for r in rows:
        dom = str(r["domain"] or "").strip().lower()
        if not dom or dom == "agentied.top" or dom not in active_order or not CPT.valid_host(dom):
            continue
        sys_type = str(r["system_type"] or "").strip().lower()
        if not has_free_balance(sys_type, str(r["quota_info"] or "")):
            continue
        pf = pf_stations.get(dom)
        if isinstance(pf, dict):
            # Skip new-api stations whose key was explicitly rejected with 401/403 on L2
            if pf.get("l2_state") == "key_rejected" and sys_type == "new-api":
                continue
        else:
            pf = None
        prelim.append((active_order[dom], dom, r, sys_type, pf))

    prelim.sort(key=lambda x: (x[0], x[1]))

    cands: list[dict[str, Any]] = []
    for rank, dom, r, sys_type, pf in prelim:
        if len(cands) >= limit:
            break
        raw_q = str(r["quota_info"] or "")
        pf_def_grp = str((pf or {}).get("user_default_group") or "").strip()
        _bal_tmp, q_grp = parse_initial_balance_usd(sys_type, raw_q, DEFAULT_QUOTA_PER_UNIT)
        user_group = q_grp or pf_def_grp or "default"

        l3_list = [l3_verified[dom]] if dom in l3_verified else []
        l2_sample = ((pf.get("l2_models") or {}).get("sample") or []) if isinstance(pf, dict) else []
        picked = pick_target_model(l3_list + list(l2_sample))

        raw_def, raw_all, qpu = _load_raw_models_and_qpu(raw_dir, dom, user_group)
        if not picked:
            picked = pick_target_model(raw_def)
        if not picked:
            picked = pick_target_model(raw_all + _extract_postlogin_plaza_models(pf))
        if not picked and sys_type == "sub2api":
            picked = "claude-haiku-4-5-20251001"
        if not picked:
            continue

        bal_usd, _ = parse_initial_balance_usd(sys_type, raw_q, qpu)
        model_pricing = lookup_model_pricing(raw_dir, dom, picked, user_group)
        row_keys = set(r.keys())
        cands.append(
            {
                "domain": dom,
                "origin": f"https://{dom}",
                "system_type": sys_type or "new-api",
                "api_key": str(r["api_key"]).strip(),
                "user_id": r["user_id"] if "user_id" in row_keys else None,
                "access_token": r["access_token"] if "access_token" in row_keys else None,
                "cookies_json": r["cookies_json"] if "cookies_json" in row_keys else None,
                "model": picked,
                "rank": rank,
                "balance_usd": bal_usd,
                "user_group": user_group,
                "quota_per_unit": qpu,
                "model_pricing": model_pricing,
                "raw_dir": raw_dir,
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


def _compute_expected_usd_bounds(
    model_pricing: dict[str, Any] | None,
    sum_prompt: int,
    sum_completion: int,
    sum_cached: int,
    calls_200: int,
    calls_with_usage: int,
    probe_a_missing_usage: bool,
) -> tuple[float | None, float | None]:
    """Compute (expected_usd, expected_max_usd) from accumulated usage and published pricing."""
    if not isinstance(model_pricing, dict):
        return None, None
    kind = model_pricing.get("kind")
    if kind == "call":
        call_u = _finite_number(model_pricing.get("call_usd"))
        max_call_u = _finite_number(model_pricing.get("max_call_usd"))
        if call_u is None or call_u <= 0 or calls_200 <= 0:
            return None, None
        exp = call_u * calls_200
        exp_max = (max_call_u if (max_call_u is not None and max_call_u >= call_u) else call_u) * calls_200
        return exp, exp_max

    if kind != "token":
        return None, None
    if calls_with_usage <= 0 or (sum_prompt + sum_completion) <= 0:
        return None, None
    in_u = _finite_number(model_pricing.get("in_usd"))
    out_u = _finite_number(model_pricing.get("out_usd"))
    if in_u is None or out_u is None or (in_u <= 0 and out_u <= 0):
        return None, None
    cache_u = _finite_number(model_pricing.get("cache_usd"))
    max_in_u = _finite_number(model_pricing.get("max_in_usd"))
    max_out_u = _finite_number(model_pricing.get("max_out_usd"))
    max_in_u = max_in_u if (max_in_u is not None and max_in_u >= in_u) else in_u
    max_out_u = max_out_u if (max_out_u is not None and max_out_u >= out_u) else out_u

    if cache_u is not None and sum_cached > 0:
        uncached = max(0, sum_prompt - sum_cached)
        exp = (uncached * in_u + sum_cached * cache_u + sum_completion * out_u) / 1_000_000.0
    else:
        exp = (sum_prompt * in_u + sum_completion * out_u) / 1_000_000.0

    extra_p = 80 if probe_a_missing_usage else 0
    extra_c = PROBE_A_MAX_TOKENS if probe_a_missing_usage else 0
    exp_max = ((sum_prompt + extra_p) * max_in_u + (sum_completion + extra_c) * max_out_u) / 1_000_000.0
    if exp <= 0:
        return None, None
    return exp, max(exp, exp_max)


def probe_station(
    cand: dict[str, Any],
    transport: Any,
    timeout: float = 12.0,
    cache_pause: float = 0.4,
    now_fn: Callable[[], datetime] | None = None,
    *,
    billing_pause: float = DEFAULT_BILLING_PAUSE,
    quota_reader: Callable[..., dict[str, Any] | None] | None = None,
    needle_code: str | None = None,
) -> dict[str, Any]:
    """Execute Probe A (tools/model/TTFT/thinking), Probe B (cache), Probe C (3x 429),
    Probe D (16K needle, guarded), and before/after live quota billing reconciliation."""
    dom = str(cand["domain"]).strip().lower()
    model = str(cand["model"]).strip()
    api_key = str(cand["api_key"]).strip()
    origin = str(cand["origin"]).rstrip("/")
    url = f"{origin}/v1/chat/completions"
    sys_type = str(cand.get("system_type") or "new-api").strip().lower()
    qpu = _finite_number(cand.get("quota_per_unit")) or DEFAULT_QUOTA_PER_UNIT
    model_pricing = cand.get("model_pricing") if isinstance(cand.get("model_pricing"), dict) else None
    effective_balance_usd = _finite_number(cand.get("balance_usd"))

    if not CPT.valid_host(dom) or not is_safe_model_name(model):
        return {"domain": dom, "retained": False, "reason": "unsafe_target"}

    # --- Quota snapshot helper (strictly in-memory credentials, zero leaks) ---
    get_json_fn = getattr(transport, "get_json", None)

    def _read_quota(preferred_source: str | None = None) -> dict[str, Any] | None:
        if quota_reader is not None:
            return quota_reader(cand, preferred_source=preferred_source)
        if not callable(get_json_fn):
            return None
        return _read_live_quota_usd(
            origin=origin,
            system_type=sys_type,
            api_key=api_key,
            user_id=cand.get("user_id"),
            access_token=cand.get("access_token"),
            cookies_json=cand.get("cookies_json"),
            proxy=getattr(transport, "proxy", None),
            timeout=timeout,
            quota_per_unit=qpu,
            preferred_source=preferred_source,
            get_fn=get_json_fn,
        )

    before_quota = _read_quota()
    if isinstance(before_quota, dict):
        live_bal = _finite_number(before_quota.get("balance_usd"))
        if live_bal is not None:
            effective_balance_usd = live_bal
        live_grp = before_quota.get("group")
        raw_dir = cand.get("raw_dir")
        if (
            isinstance(live_grp, str)
            and live_grp.strip()
            and live_grp.strip() != str(cand.get("user_group") or "").strip()
            and isinstance(raw_dir, Path)
        ):
            refreshed = lookup_model_pricing(raw_dir, dom, model, live_grp.strip())
            if refreshed is not None:
                model_pricing = refreshed

    # --- Usage accumulators for billing reconciliation ---
    sum_prompt = 0
    sum_completion = 0
    sum_cached = 0
    calls_200 = 0
    calls_with_usage = 0
    probe_a_missing_usage = False
    unaccounted_large_call = False

    def _add_usage(u: tuple[int, int, int] | None) -> None:
        nonlocal sum_prompt, sum_completion, sum_cached, calls_with_usage
        if u is None:
            return
        sum_prompt += u[0]
        sum_completion += u[1]
        sum_cached += u[2]
        calls_with_usage += 1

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
    billing_consistent: bool | None = None
    billing_ratio: float | None = None
    error_still_charged: bool | None = None
    concurrency_ok: bool | None = None
    rate_limited_429: bool | None = None
    context_16k_ok: bool | None = None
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
            calls_200 += 1
            model_match = parsed_a["modelMatch"]
            tool_call_ok = parsed_a["toolCallOk"]
            thinking_ok = parsed_a["thinkingOk"]
            ttft_ms = parsed_a["ttftMs"]
            tps = parsed_a["tps"]
            if parsed_a.get("usage") is not None:
                _add_usage(parsed_a["usage"])
            else:
                probe_a_missing_usage = True
        else:
            reason = "invalid_200_body"
    elif is_tools_unsupported_4xx(res_a.status_code, res_a.body_text):
        tool_call_ok = False
        reason = f"tools_unsupported_http_{res_a.status_code}"
    else:
        reason = res_a.error_kind or f"http_{res_a.status_code}"

    # --- Error-still-charged detection when Probe A explicitly returned HTTP 4xx/5xx ---
    if not probe_a_http_ok and res_a.status_code >= 400 and before_quota is not None:
        if billing_pause > 0:
            time.sleep(billing_pause)
        after_quota_err = _read_quota(preferred_source=before_quota.get("source"))
        err_actual_usd = compute_actual_usd(before_quota, after_quota_err)
        if err_actual_usd is not None:
            if err_actual_usd >= ERROR_CHARGED_THRESHOLD_USD:
                error_still_charged = True
            else:
                error_still_charged = False

    # --- Probes B, C, D & Billing Reconciliation (ONLY when Probe A returned valid HTTP 200) ---
    if probe_a_http_ok:
        # Probe B: 2-round Prompt Cache detection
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
            calls_200 += 1
            u_b1 = _extract_usage_counts(obj_b1.get("usage"))
            if u_b1 is not None:
                _add_usage(u_b1)
            else:
                unaccounted_large_call = True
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
                calls_200 += 1
                u_b2 = _extract_usage_counts(obj_b2.get("usage"))
                if u_b2 is not None:
                    _add_usage(u_b2)
                else:
                    unaccounted_large_call = True
                prompt_cache_hit = extract_prompt_cache_hit(obj_b2.get("usage"))
                if model_match is None and isinstance(obj_b2.get("model"), str):
                    model_match = evaluate_model_match(model, obj_b2.get("model"))
                if thinking_ok is None and obj_b2["choices"] and isinstance(obj_b2["choices"][0], dict):
                    ch0_b2 = obj_b2["choices"][0]
                    if has_thinking_signal(ch0_b2.get("message") or ch0_b2.get("delta")):
                        thinking_ok = True
            else:
                unaccounted_large_call = True
        else:
            unaccounted_large_call = True

        # Probe C: 3-way concurrent 429 probe
        conc_payload = {
            "model": model,
            "messages": [{"role": "user", "content": "Reply OK"}],
            "max_tokens": PROBE_C_MAX_TOKENS,
            "temperature": 0,
            "stream": False,
        }
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as cex:
            cfuts = [
                cex.submit(transport.post_chat, url, api_key, conc_payload, timeout, False)
                for _ in range(3)
            ]
            conc_results = [f.result() for f in cfuts]
        concurrency_ok, rate_limited_429, conc_usages, conc_ok_200 = evaluate_concurrency_results(conc_results)
        calls_200 += conc_ok_200
        for cu in conc_usages:
            _add_usage(cu)

        # Probe D: 16K long-context needle probe (strict budget + cheap model guard)
        if is_context16k_eligible(model, effective_balance_usd, model_pricing):
            code = needle_code or generate_needle_code()
            ctx_payload = {
                "model": model,
                "messages": [{"role": "user", "content": build_context16k_prompt(code)}],
                "max_tokens": PROBE_D_MAX_TOKENS,
                "temperature": 0,
                "stream": False,
            }
            res_d: TransportResult = transport.post_chat(url, api_key, ctx_payload, timeout=timeout, stream=False)
            context_16k_ok, u_d, d_unaccounted = evaluate_context16k_result(res_d, code)
            if res_d.status_code == 200 and not d_unaccounted:
                calls_200 += 1
            if u_d is not None:
                _add_usage(u_d)
            if d_unaccounted:
                unaccounted_large_call = True

        # Billing reconciliation after all probes settle
        if before_quota is not None:
            if billing_pause > 0:
                time.sleep(billing_pause)
            after_quota = _read_quota(preferred_source=before_quota.get("source"))
            actual_usd = compute_actual_usd(before_quota, after_quota)
            expected_usd, expected_max_usd = _compute_expected_usd_bounds(
                model_pricing,
                sum_prompt,
                sum_completion,
                sum_cached,
                calls_200,
                calls_with_usage,
                probe_a_missing_usage,
            )
            bc, br = evaluate_billing_reconciliation(actual_usd, expected_usd)
            if bc is False:
                if unaccounted_large_call:
                    bc, br = None, None
                elif expected_max_usd is not None and expected_usd is not None and expected_max_usd > expected_usd:
                    bc_max, br_max = evaluate_billing_reconciliation(actual_usd, expected_max_usd)
                    bc, br = bc_max, br_max
            billing_consistent, billing_ratio = bc, br

    retained = (
        (model_match is not None)
        or (tool_call_ok is not None)
        or (prompt_cache_hit is not None)
        or (billing_consistent is not None)
        or (error_still_charged is True)
        or (concurrency_ok is not None)
        or (context_16k_ok is not None)
    )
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
        "billingConsistent": billing_consistent,
        "billingRatio": billing_ratio,
        "errorStillCharged": error_still_charged,
        "concurrencyOk": concurrency_ok,
        "rateLimited429": rate_limited_429,
        "context16kOk": context_16k_ok,
        "ttftMs": ttft_ms,
        "tps": tps,
        "source": SOURCE_TAG,
    }
    try:
        CPT.checked_json(record, secrets=_collect_candidate_secrets(cand))
    except ValueError:
        return {"domain": dom, "retained": False, "reason": "secret_guard"}

    return {"domain": dom, "retained": True, "record": record, "reason": reason}


# ---------------------------------------------------------------------------
# Document builder, merge helper & sanitized atomic writer
# ---------------------------------------------------------------------------

_RECORD_DEFAULT_NULL_KEYS: tuple[str, ...] = (
    "modelMatch",
    "toolCallOk",
    "promptCacheHit",
    "thinkingOk",
    "billingConsistent",
    "billingRatio",
    "errorStillCharged",
    "concurrencyOk",
    "rateLimited429",
    "context16kOk",
    "ttftMs",
    "tps",
)


def merge_existing_records(
    existing_by_domain: dict[str, dict[str, Any]],
    new_by_domain: dict[str, dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    """Preserve previously probed domains while overlaying freshly probed records."""
    merged: dict[str, dict[str, Any]] = {}
    for dom, old_rec in existing_by_domain.items():
        if not isinstance(old_rec, dict) or not CPT.valid_host(str(dom).strip().lower()):
            continue
        norm_dom = str(dom).strip().lower()
        rec_copy = dict(old_rec)
        for k in _RECORD_DEFAULT_NULL_KEYS:
            rec_copy.setdefault(k, None)
        merged[norm_dom] = rec_copy
    for dom, new_rec in new_by_domain.items():
        if not isinstance(new_rec, dict) or not CPT.valid_host(str(dom).strip().lower()):
            continue
        merged[str(dom).strip().lower()] = dict(new_rec)
    return merged


def build_output_document(
    attempted: int,
    by_domain: dict[str, dict[str, Any]],
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    ordered = {k: by_domain[k] for k in sorted(by_domain)}
    now = (now_fn() if now_fn else datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)
    vals = list(ordered.values())
    stats = {
        "attempted": int(attempted),
        "probed": len(ordered),
        "toolCallPass": sum(1 for v in vals if v.get("toolCallOk") is True),
        "toolCallFail": sum(1 for v in vals if v.get("toolCallOk") is False),
        "cacheHit": sum(1 for v in vals if v.get("promptCacheHit") is True),
        "cacheMiss": sum(1 for v in vals if v.get("promptCacheHit") is False),
        "modelMatchPass": sum(1 for v in vals if v.get("modelMatch") is True),
        "modelMatchFail": sum(1 for v in vals if v.get("modelMatch") is False),
        "thinkingPass": sum(1 for v in vals if v.get("thinkingOk") is True),
        "billingPass": sum(1 for v in vals if v.get("billingConsistent") is True),
        "billingFail": sum(1 for v in vals if v.get("billingConsistent") is False),
        "errorStillCharged": sum(1 for v in vals if v.get("errorStillCharged") is True),
        "concurrencyPass": sum(1 for v in vals if v.get("concurrencyOk") is True),
        "concurrencyFail": sum(1 for v in vals if v.get("concurrencyOk") is False),
        "rateLimited429": sum(1 for v in vals if v.get("rateLimited429") is True),
        "context16kPass": sum(1 for v in vals if v.get("context16kOk") is True),
        "context16kFail": sum(1 for v in vals if v.get("context16kOk") is False),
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
    *,
    billing_pause: float = DEFAULT_BILLING_PAUSE,
    existing_by_domain: dict[str, dict[str, Any]] | None = None,
    existing_attempted: int = 0,
    quota_reader: Callable[..., dict[str, Any] | None] | None = None,
) -> tuple[dict[str, Any], dict[str, int]]:
    by_domain: dict[str, dict[str, Any]] = {}
    reasons: dict[str, int] = {}
    t_start = time.time()

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, concurrency)) as ex:
        futs = {
            ex.submit(
                probe_station,
                c,
                transport,
                timeout,
                cache_pause,
                now_fn,
                billing_pause=billing_pause,
                quota_reader=quota_reader,
            ): c["domain"]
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
            if done % 25 == 0 or done == len(cands):
                print(
                    f"  cap-probe {done}/{len(cands)} ({time.time() - t_start:.1f}s) | "
                    f"probed={len(by_domain)} | skipped={dict(sorted(reasons.items(), key=lambda kv: -kv[1])[:5])}",
                    flush=True,
                )

    final_by_domain = (
        merge_existing_records(existing_by_domain, by_domain)
        if existing_by_domain
        else by_domain
    )
    attempted = max(int(existing_attempted or 0), len(cands), len(final_by_domain))
    doc = build_output_document(attempted=attempted, by_domain=final_by_domain, now_fn=now_fn)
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
    ap.add_argument("--billing-pause", type=float, default=DEFAULT_BILLING_PAUSE)
    ap.add_argument("--proxy", default=os.environ.get("RP_SWEEP_PROXY", "http://127.0.0.1:7890"))
    ap.add_argument("--domains", default="", help="Optional comma-separated domain allowlist to probe/refresh")
    ap.add_argument("--merge-existing", action="store_true")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    proxy = args.proxy if args.proxy and args.proxy.lower() != "none" else None
    existing_by_domain: dict[str, dict[str, Any]] | None = None
    existing_attempted = 0
    if args.merge_existing and args.out.is_file():
        try:
            old_doc = json.loads(args.out.read_text(encoding="utf-8"))
            if isinstance(old_doc, dict) and isinstance(old_doc.get("byDomain"), dict):
                existing_by_domain = old_doc["byDomain"]
                st_old = old_doc.get("stats")
                if isinstance(st_old, dict) and isinstance(st_old.get("attempted"), int):
                    existing_attempted = st_old["attempted"]
        except Exception:
            existing_by_domain = None

    domain_filter = {d.strip().lower() for d in str(args.domains or "").split(",") if d.strip()}
    cands = load_candidates(
        vault_db=args.vault_db,
        limit=max(1, args.limit),
        stations_path=args.stations_json,
        postlogin_facts=args.postlogin_facts,
        events_jsonl=args.events_jsonl,
        raw_dir=args.raw_dir,
    )
    if domain_filter:
        cands = [c for c in cands if c["domain"] in domain_filter]
    print(
        f"L3 capability candidates: {len(cands)} (limit={args.limit}, concurrency={args.concurrency}, "
        f"timeout={args.timeout}s, proxy={'on' if proxy else 'off'}, "
        f"merge_existing={len(existing_by_domain) if existing_by_domain else 0})",
        flush=True,
    )
    if args.dry_run:
        eligible_16k = sum(1 for c in cands if is_context16k_eligible(c["model"], c.get("balance_usd"), c.get("model_pricing")))
        priced = sum(1 for c in cands if c.get("model_pricing") is not None)
        print(f"  dry-run summary: priced={priced}/{len(cands)}, context16k_eligible={eligible_16k}/{len(cands)}")
        for i, c in enumerate(cands[:20], 1):
            print(f"  [{i:02d}] rank={c['rank']} {c['domain']} ({c['system_type']}) -> {c['model']} bal={c.get('balance_usd')}")
        return

    transport = UrllibTransport(proxy=proxy)
    doc, reasons = run_batch(
        cands=cands,
        transport=transport,
        concurrency=args.concurrency,
        timeout=args.timeout,
        cache_pause=args.cache_pause,
        billing_pause=args.billing_pause,
        existing_by_domain=existing_by_domain,
        existing_attempted=existing_attempted,
    )
    all_secrets: list[str] = []
    for c in cands:
        all_secrets.extend(_collect_candidate_secrets(c))
    write_sanitized_output(doc, args.out, secrets=all_secrets)
    st = doc["stats"]
    by_dom = doc["byDomain"]
    cache_unk = sum(1 for v in by_dom.values() if v.get("promptCacheHit") is None)
    print(
        f"DONE -> {args.out}\n"
        f"  stats={json.dumps(st, ensure_ascii=False)}\n"
        f"  detail: cacheUnknown={cache_unk}, skipped={reasons}",
        flush=True,
    )


if __name__ == "__main__":
    main()
