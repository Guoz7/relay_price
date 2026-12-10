#!/usr/bin/env python3
"""Phase B1: 4-Step Deterministic True-Key Verification Probe for RelayPrice.

Verifies real-world relay station claims per `(domain, model)` target using
deterministic, zero-secret, reproducible probes:

  Step 1 (Gate 2) — Exact Model & Alias Route Check (`GET {base_url}/v1/models`)
  Step 2 (Gate 5) — True Prompt Caching 2-Round Identical-Prefix Probe (~1,500 tok)
  Step 3 (Gate 3) — Balance-Diff Reverse Rate Calculation (`GET /api/user/self`)
  Step 4 (Gate 5) — Streaming Latency P50/P95, TPS & 429 Rate Check

Zero hardcoded API keys or secrets. Stdlib-only (`urllib.request`) out of the
box, with optional `httpx` acceleration when installed.

Usage:
  py -3.12 tools/probe_model_truth.py --config data/probe-targets.local.json --dry-run
  py -3.12 tools/probe_model_truth.py --config data/probe-targets.local.json --model deepseek-v3.2
  py -3.12 tools/probe_model_truth.py --config data/probe-targets.local.json --samples 5 --concurrency 4 --out data/model-truth-receipts.json
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import os
import re
import secrets
import statistics
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Protocol
from urllib.parse import urlsplit

try:
    import httpx as _httpx  # type: ignore[import-not-found]
except ImportError:  # pragma: no cover - stdlib fallback is the primary path
    _httpx = None

PROBE_VERSION = "1.0.0"
SCHEMA_VERSION = 1
DEFAULT_OUT_PATH = Path("data/model-truth-receipts.json")
DEFAULT_QUOTA_PER_UNIT = 500_000.0
DEFAULT_TTL_HOURS = 48
DEFAULT_SAMPLES = 5
DEFAULT_SLEEP_SEC = 2.0
DEFAULT_TIMEOUT_SEC = 30.0
DEFAULT_CONCURRENCY = 4
CACHE_HIT_MIN_TOKENS = 100
RATE_MATCH_TOLERANCE_PCT = 5.0
USER_AGENT = "RelayPriceTruthProbe/1.0"

_PREFIX_TAG_RE = re.compile(r"^\s*(?:\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）)\s*")
_SUFFIX_TAG_RE = re.compile(r"\s*(?:\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）)\s*$")
_ENV_REF_RE = re.compile(r"^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$")
_SECRET_BEARER_RE = re.compile(r"(?i)(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}")
_SECRET_SK_RE = re.compile(r"\bsk-[A-Za-z0-9._-]{8,}\b")
_SECRET_XAPI_RE = re.compile(r"(?i)(x-api-key[\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9._~+/=-]{6,}")


# ---------------------------------------------------------------------------
# Deterministic ~1,500-token non-sensitive technical reference system prefix
# ---------------------------------------------------------------------------

_TECH_TOPICS: tuple[tuple[str, str, str], ...] = (
    ("HTTP framing", "Content-Length and chunked transfer boundaries", "strict RFC 9112 parser compliance"),
    ("TLS negotiation", "ALPN h2 and http/1.1 handshake state", "certificate hostname verification"),
    ("JSON decoding", "UTF-8 byte validation and duplicate key policy", "deterministic schema conformance"),
    ("SSE streaming", "event delimiter handling and [DONE] sentinel", "incremental token delta emission"),
    ("Rate limiting", "HTTP 429 Retry-After header semantics", "bounded jittered exponential backoff"),
    ("Timeout budgets", "connect, read, and total deadline isolation", "monotonic clock accounting"),
    ("Token usage", "prompt, completion, and cached token integers", "non-negative monotonic counters"),
    ("Quota ledger", "pre-charge deduction and settlement reconciliation", "integer micro-unit precision"),
    ("Route selection", "exact model identifier and alias resolution", "transparent upstream echo"),
    ("Error taxonomy", "distinguishing 4xx client faults from 5xx upstream faults", "structured error envelopes"),
    ("Header hygiene", "stripping hop-by-hop headers and preserving trace IDs", "zero credential leakage"),
    ("Payload limits", "request body byte caps and max_tokens enforcement", "graceful truncation reporting"),
)


def build_cache_system_prefix() -> str:
    """Return an exact, deterministic ~1,500-token non-sensitive technical reference prefix.

    NEVER embeds probe_id, nonces, or timestamps so Round 1 and Round 2 share a
    byte-for-byte identical system prompt for true upstream prefix cache testing.
    """
    header = (
        "You are a deterministic protocol compliance reference engine for API relay verification. "
        "Consult the numbered engineering specification clauses below and reply concisely with only "
        "the exact clause code requested in the user message. Do not repeat the specification.\n\n"
    )
    clauses: list[str] = []
    for idx in range(1, 17):
        topic, scope, invariant = _TECH_TOPICS[(idx - 1) % len(_TECH_TOPICS)]
        tier = ((idx - 1) // len(_TECH_TOPICS)) + 1
        clauses.append(
            f"Clause R-{idx:03d} [Tier-{tier} / {topic}]: "
            f"Gateway specification segment S-{idx:03d} governs {scope} across multi-region HTTP relays. "
            f"Implementations must uphold {invariant}, emit auditable latency telemetry in milliseconds, "
            f"preserve canonical UTF-8 JSON framing without silent truncation, and map upstream failure "
            f"states to explicit status codes during verification cycle C-{idx:03d}."
        )
    return header + "\n".join(clauses)


CACHE_SYSTEM_PREFIX: str = build_cache_system_prefix()


def estimate_tokens(text: str) -> int:
    """Rough deterministic BPE token estimate (~4 chars/token for English technical prose)."""
    if not text:
        return 0
    return max(1, round(len(text) / 4.0))


# ---------------------------------------------------------------------------
# Errors & Data Models
# ---------------------------------------------------------------------------

class ConfigValidationError(ValueError):
    """Raised when probe configuration is invalid or missing required fields."""


@dataclass
class ProbeTarget:
    domain: str
    base_url: str
    api_key: str
    model_slug: str
    raw_model: str
    protocol: str = "openai"
    group: str | None = None
    aliases: list[str] = field(default_factory=list)
    claimed_input_per_m: float | None = None
    claimed_output_per_m: float | None = None
    claimed_topup_price: float | None = None
    claimed_cache_discount: bool = False
    quota_per_unit: float = DEFAULT_QUOTA_PER_UNIT
    balance_url: str | None = None
    balance_token: str | None = None
    balance_user_id: str | None = None
    enabled: bool = True

    @property
    def origin_url(self) -> str:
        return strip_v1_suffix(self.base_url)

    @property
    def v1_base_url(self) -> str:
        return f"{self.origin_url}/v1"

    @property
    def effective_balance_url(self) -> str:
        if self.balance_url:
            return self.balance_url.rstrip("/")
        return f"{self.origin_url}/api/user/self"

    @property
    def secrets_to_redact(self) -> list[str]:
        out: list[str] = []
        if self.api_key:
            out.append(self.api_key)
        if self.balance_token:
            out.append(self.balance_token)
        return out


@dataclass
class HttpResponse:
    status_code: int
    body_json: Any = None
    body_text: str = ""
    ttft_ms: float | None = None
    total_ms: float = 0.0
    stream_chunks: int = 0
    stream_text_len: int = 0
    usage: dict[str, Any] | None = None
    error: str | None = None


class HttpTransport(Protocol):
    def request_json(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SEC,
    ) -> HttpResponse: ...

    def request_stream(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SEC,
        protocol: str = "openai",
    ) -> HttpResponse: ...


# ---------------------------------------------------------------------------
# Pure Helpers: URLs, Model Normalization, Usage Parsing, Math, Redaction
# ---------------------------------------------------------------------------

def utc_now_iso(now: datetime | None = None) -> str:
    dt = now or datetime.now(timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def strip_v1_suffix(base_url: str) -> str:
    """Normalize base URL to origin/prefix without trailing `/v1` or endpoint paths."""
    u = str(base_url or "").strip().rstrip("/")
    u = re.sub(r"/v1/(?:chat/completions|messages|models|responses)$", "", u, flags=re.I)
    u = re.sub(r"/v1$", "", u, flags=re.I)
    return u.rstrip("/")


def detect_protocol(model: str, explicit: str | None = None) -> str:
    p = str(explicit or "").strip().lower()
    if p in ("openai", "anthropic"):
        return p
    m = str(model or "").lower().rsplit("/", 1)[-1]
    if "claude" in m or "fable" in m:
        return "anthropic"
    return "openai"


def normalize_model_alias(name: str, *, fold_dots: bool = False) -> str:
    """Normalize model IDs across vendor prefixes, casing, and wrapper tags.

    Examples:
      - `deepseek-ai/DeepSeek-V3.2` -> `deepseek-v3.2`
      - `Pro/deepseek-ai/DeepSeek-V3.2` -> `deepseek-v3.2`
      - `[官转] deepseek-ai/DeepSeek-V3.2` -> `deepseek-v3.2`
      - `anthropic/claude-sonnet-5.5` (fold_dots=True) -> `claude-sonnet-5-5`
    """
    n = str(name or "").strip()
    if not n:
        return ""
    for _ in range(3):
        n2 = _PREFIX_TAG_RE.sub("", n)
        n2 = _SUFFIX_TAG_RE.sub("", n2)
        if n2 == n:
            break
        n = n2
    n = n.lower().strip()
    n = re.sub(r"^models/", "", n)
    if "/" in n:
        n = n.rsplit("/", 1)[-1]
    n = re.sub(r"^(?:[a-z]{2}\.)?anthropic\.", "", n)
    n = re.sub(r"[\s_:]+", "-", n)
    n = re.sub(r"-{2,}", "-", n).strip("-")
    if fold_dots:
        n = n.replace(".", "-")
        n = re.sub(r"-{2,}", "-", n).strip("-")
    return n


def match_model_in_catalog(
    raw_model: str,
    model_slug: str,
    available_models: list[str],
    extra_aliases: list[str] | None = None,
) -> tuple[bool, str, str]:
    """Match target model against `/v1/models` IDs in strict priority order.

    Returns `(models_endpoint_hit, matched_model_id, match_type)`.
    `match_type` is one of: `"exact"`, `"case_insensitive"`, `"alias"`, `"none"`.
    """
    cleaned = [str(m).strip() for m in available_models if str(m).strip()]
    if not cleaned:
        return False, "", "none"

    raw = str(raw_model or "").strip()
    slug = str(model_slug or "").strip()
    aliases = [str(a).strip() for a in (extra_aliases or []) if str(a).strip()]

    # 1. Exact case-sensitive match on raw_model
    for mid in cleaned:
        if mid == raw:
            return True, mid, "exact"

    # 2. Case-insensitive exact match on raw_model
    raw_l = raw.lower()
    for mid in cleaned:
        if mid.lower() == raw_l:
            return True, mid, "case_insensitive"

    # 3. Exact or case-insensitive match on model_slug / explicit aliases
    exact_alias_set = {x.lower() for x in ([slug] + aliases) if x}
    for mid in cleaned:
        if mid.lower() in exact_alias_set:
            return True, mid, "alias"

    # 4. Canonical normalized alias match (preserves dots so v3.2 != v3-2 unless needed,
    #    strips vendor namespaces like `deepseek-ai/DeepSeek-V3.2` -> `deepseek-v3.2`)
    want_canon = {
        normalize_model_alias(x, fold_dots=False)
        for x in ([raw, slug] + aliases)
        if normalize_model_alias(x, fold_dots=False)
    }
    for mid in cleaned:
        if normalize_model_alias(mid, fold_dots=False) in want_canon:
            return True, mid, "alias"

    # 5. Dot/hyphen folded alias match (e.g. `claude-sonnet-5.5` <-> `claude-sonnet-5-5`)
    want_folded = {
        normalize_model_alias(x, fold_dots=True)
        for x in ([raw, slug] + aliases)
        if normalize_model_alias(x, fold_dots=True)
    }
    for mid in cleaned:
        if normalize_model_alias(mid, fold_dots=True) in want_folded:
            return True, mid, "alias"

    return False, "", "none"


def extract_model_ids_from_response(data: Any) -> list[str]:
    """Extract model ID strings from standard OpenAI `/v1/models` (or common relay variants)."""
    items: list[Any] = []
    if isinstance(data, dict):
        if isinstance(data.get("data"), list):
            items = data["data"]
        elif isinstance(data.get("models"), list):
            items = data["models"]
    elif isinstance(data, list):
        items = data

    ids: list[str] = []
    seen: set[str] = set()
    for item in items:
        mid = ""
        if isinstance(item, str):
            mid = item.strip()
        elif isinstance(item, dict):
            for key in ("id", "model_name", "name"):
                v = item.get(key)
                if isinstance(v, str) and v.strip():
                    mid = v.strip()
                    break
        if mid and mid not in seen:
            seen.add(mid)
            ids.append(mid)
    return ids


def _safe_nonneg_int(val: Any) -> int:
    if isinstance(val, bool) or val is None:
        return 0
    try:
        n = int(val)
        return n if n > 0 else 0
    except (TypeError, ValueError):
        return 0


def extract_usage_metrics(usage: dict[str, Any] | None) -> dict[str, Any]:
    """Normalize token usage & prompt-cache hit fields across OpenAI, Anthropic, and DeepSeek.

    Reads the max of:
      - OpenAI: `usage.prompt_tokens_details.cached_tokens` (and `input_tokens_details.cached_tokens`)
      - Anthropic: `usage.cache_read_input_tokens`
      - DeepSeek: `usage.prompt_cache_hit_tokens`
    """
    u = usage if isinstance(usage, dict) else {}
    ptd = u.get("prompt_tokens_details") if isinstance(u.get("prompt_tokens_details"), dict) else {}
    itd = u.get("input_tokens_details") if isinstance(u.get("input_tokens_details"), dict) else {}

    cached_openai = _safe_nonneg_int(ptd.get("cached_tokens"))
    cached_responses = _safe_nonneg_int(itd.get("cached_tokens"))
    cached_anthropic = _safe_nonneg_int(u.get("cache_read_input_tokens"))
    cached_deepseek = _safe_nonneg_int(u.get("prompt_cache_hit_tokens"))
    cache_creation = _safe_nonneg_int(u.get("cache_creation_input_tokens"))

    candidates = [
        ("openai_prompt_tokens_details", cached_openai),
        ("anthropic_cache_read_input_tokens", cached_anthropic),
        ("deepseek_prompt_cache_hit_tokens", cached_deepseek),
        ("openai_input_tokens_details", cached_responses),
    ]
    best_source, cached_tokens = max(candidates, key=lambda kv: kv[1])
    if cached_tokens <= 0:
        best_source = "none"

    if "prompt_tokens" in u and u.get("prompt_tokens") is not None:
        prompt_tokens = max(_safe_nonneg_int(u.get("prompt_tokens")), cached_tokens)
    elif "input_tokens" in u and u.get("input_tokens") is not None:
        # Anthropic `input_tokens` excludes `cache_read_input_tokens` and `cache_creation_input_tokens`
        raw_in = _safe_nonneg_int(u.get("input_tokens"))
        if cached_anthropic > 0 or cache_creation > 0:
            prompt_tokens = raw_in + cached_anthropic + cache_creation
        else:
            prompt_tokens = max(raw_in, cached_tokens)
    else:
        prompt_tokens = cached_tokens

    completion_tokens = _safe_nonneg_int(u.get("completion_tokens"))
    if completion_tokens == 0 and u.get("output_tokens") is not None:
        completion_tokens = _safe_nonneg_int(u.get("output_tokens"))

    return {
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "cached_tokens": cached_tokens,
        "cache_creation_tokens": cache_creation,
        "cache_field_source": best_source,
        "cached_openai": cached_openai,
        "cached_anthropic": cached_anthropic,
        "cached_deepseek": cached_deepseek,
    }


def extract_quota_from_user_self(data: Any) -> float | None:
    """Extract numeric `quota` field from New API `GET /api/user/self` response."""
    if not isinstance(data, dict):
        return None
    inner = data.get("data") if isinstance(data.get("data"), dict) else data
    q = inner.get("quota")
    if isinstance(q, bool) or not isinstance(q, (int, float)):
        return None
    return float(q)


def percentile(values: list[float], pct: float) -> float | None:
    """Linear-interpolated percentile (R-7 / NumPy default), returning None on empty input."""
    if not values:
        return None
    xs = sorted(float(v) for v in values)
    if len(xs) == 1:
        return round(xs[0], 2)
    p = max(0.0, min(100.0, float(pct)))
    rank = (p / 100.0) * (len(xs) - 1)
    lo = math.floor(rank)
    hi = math.ceil(rank)
    if lo == hi:
        return round(xs[lo], 2)
    val = xs[lo] + (xs[hi] - xs[lo]) * (rank - lo)
    return round(val, 2)


def redact_text(text: str, secret_values: Iterable[str] = ()) -> str:
    """Strictly redact all explicit secret strings plus common Bearer/sk- patterns."""
    out = str(text)
    for secret in sorted({s for s in secret_values if isinstance(s, str) and len(s) >= 4}, key=len, reverse=True):
        out = out.replace(secret, "[REDACTED]")
    out = _SECRET_BEARER_RE.sub(r"\1[REDACTED]", out)
    out = _SECRET_SK_RE.sub("sk-[REDACTED]", out)
    out = _SECRET_XAPI_RE.sub(r"\1[REDACTED]", out)
    return out


def redact_obj(obj: Any, secret_values: Iterable[str] = ()) -> Any:
    """Recursively redact secrets in any JSON-serializable object and drop secret key names."""
    secrets_tuple = tuple(s for s in secret_values if isinstance(s, str) and len(s) >= 4)
    if isinstance(obj, str):
        return redact_text(obj, secrets_tuple)
    if isinstance(obj, list):
        return [redact_obj(v, secrets_tuple) for v in obj]
    if isinstance(obj, dict):
        cleaned: dict[str, Any] = {}
        for k, v in obj.items():
            kl = str(k).lower()
            if kl in ("api_key", "balance_token", "authorization", "x-api-key", "secret", "token"):
                continue
            cleaned[k] = redact_obj(v, secrets_tuple)
        return cleaned
    return obj


# ---------------------------------------------------------------------------
# SSE Parser & HTTP Transports (Stdlib urllib primary + optional httpx)
# ---------------------------------------------------------------------------

def parse_sse_lines(
    lines: Iterable[str],
    t0: float,
    protocol: str = "openai",
    clock: Callable[[], float] = time.perf_counter,
) -> tuple[float | None, int, int, dict[str, Any]]:
    """Parse OpenAI or Anthropic SSE `data:` lines into `(ttft_ms, chunks, text_len, usage)`."""
    ttft_ms: float | None = None
    chunks = 0
    text_len = 0
    usage: dict[str, Any] = {}
    in_tok_anth: int | None = None
    out_tok_anth: int | None = None
    cache_read_anth: int | None = None
    cache_create_anth: int | None = None

    for raw in lines:
        line = raw.strip()
        if not line.startswith("data:"):
            continue
        part = line[5:].strip()
        if not part or part == "[DONE]":
            if part == "[DONE]":
                break
            continue
        try:
            ev = json.loads(part)
        except ValueError:
            continue
        if not isinstance(ev, dict):
            continue

        if protocol == "anthropic":
            et = ev.get("type")
            if et == "message_start":
                u = (ev.get("message") or {}).get("usage")
                if isinstance(u, dict):
                    if u.get("input_tokens") is not None:
                        in_tok_anth = _safe_nonneg_int(u.get("input_tokens"))
                    if u.get("cache_read_input_tokens") is not None:
                        cache_read_anth = _safe_nonneg_int(u.get("cache_read_input_tokens"))
                    if u.get("cache_creation_input_tokens") is not None:
                        cache_create_anth = _safe_nonneg_int(u.get("cache_creation_input_tokens"))
            elif et == "content_block_delta":
                delta = ev.get("delta") or {}
                piece = delta.get("text") or delta.get("thinking") or ""
                if piece:
                    if ttft_ms is None:
                        ttft_ms = (clock() - t0) * 1000.0
                    chunks += 1
                    text_len += len(piece)
            elif et == "message_delta":
                u = ev.get("usage")
                if isinstance(u, dict) and u.get("output_tokens") is not None:
                    out_tok_anth = _safe_nonneg_int(u.get("output_tokens"))
        else:
            if isinstance(ev.get("usage"), dict) and ev["usage"]:
                usage = ev["usage"]
            choices = ev.get("choices") or []
            if choices and isinstance(choices[0], dict):
                delta = choices[0].get("delta") or {}
                piece = delta.get("content") or delta.get("reasoning_content") or ""
                if piece:
                    if ttft_ms is None:
                        ttft_ms = (clock() - t0) * 1000.0
                    chunks += 1
                    text_len += len(piece)

    if protocol == "anthropic":
        if in_tok_anth is not None:
            usage["input_tokens"] = in_tok_anth
        if out_tok_anth is not None:
            usage["output_tokens"] = out_tok_anth
        if cache_read_anth is not None:
            usage["cache_read_input_tokens"] = cache_read_anth
        if cache_create_anth is not None:
            usage["cache_creation_input_tokens"] = cache_create_anth

    return ttft_ms, chunks, text_len, usage


class UrllibTransport:
    """Zero-dependency Python 3.12 stdlib HTTP transport (`urllib.request`)."""

    def request_json(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SEC,
    ) -> HttpResponse:
        t0 = time.perf_counter()
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", "replace")
                ms = (time.perf_counter() - t0) * 1000.0
                parsed = None
                try:
                    parsed = json.loads(raw) if raw.strip() else None
                except ValueError:
                    parsed = None
                return HttpResponse(
                    status_code=int(resp.status),
                    body_json=parsed,
                    body_text=raw[:2000],
                    ttft_ms=round(ms, 2),
                    total_ms=round(ms, 2),
                    usage=parsed.get("usage") if isinstance(parsed, dict) and isinstance(parsed.get("usage"), dict) else None,
                )
        except urllib.error.HTTPError as e:
            ms = (time.perf_counter() - t0) * 1000.0
            raw = e.read().decode("utf-8", "replace")[:1000]
            parsed = None
            try:
                parsed = json.loads(raw) if raw.strip() else None
            except ValueError:
                parsed = None
            return HttpResponse(
                status_code=int(e.code),
                body_json=parsed,
                body_text=raw,
                ttft_ms=None,
                total_ms=round(ms, 2),
                error=f"HTTP {e.code}: {raw[:300]}",
            )
        except Exception as e:  # noqa: BLE001
            ms = (time.perf_counter() - t0) * 1000.0
            return HttpResponse(
                status_code=0,
                body_json=None,
                body_text="",
                ttft_ms=None,
                total_ms=round(ms, 2),
                error=f"{type(e).__name__}: {e}",
            )

    def request_stream(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SEC,
        protocol: str = "openai",
    ) -> HttpResponse:
        t0 = time.perf_counter()
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                status = int(resp.status)
                ctype = str(resp.headers.get("Content-Type") or "").lower()
                if "application/json" in ctype and "text/event-stream" not in ctype:
                    raw = resp.read().decode("utf-8", "replace")
                    total_ms = (time.perf_counter() - t0) * 1000.0
                    parsed = None
                    try:
                        parsed = json.loads(raw)
                    except ValueError:
                        parsed = None
                    text_len = _extract_nonstream_text_len(parsed, protocol)
                    usage = parsed.get("usage") if isinstance(parsed, dict) and isinstance(parsed.get("usage"), dict) else {}
                    return HttpResponse(
                        status_code=status,
                        body_json=parsed,
                        body_text=raw[:1000],
                        ttft_ms=round(total_ms, 2),
                        total_ms=round(total_ms, 2),
                        stream_chunks=1 if text_len > 0 else 0,
                        stream_text_len=text_len,
                        usage=usage,
                    )

                def _iter_lines() -> Iterable[str]:
                    for raw_line in resp:
                        yield raw_line.decode("utf-8", "replace")

                ttft_ms, chunks, text_len, usage = parse_sse_lines(_iter_lines(), t0, protocol=protocol)
                total_ms = (time.perf_counter() - t0) * 1000.0
                return HttpResponse(
                    status_code=status,
                    ttft_ms=round(ttft_ms, 2) if ttft_ms is not None else None,
                    total_ms=round(total_ms, 2),
                    stream_chunks=chunks,
                    stream_text_len=text_len,
                    usage=usage,
                )
        except urllib.error.HTTPError as e:
            ms = (time.perf_counter() - t0) * 1000.0
            raw = e.read().decode("utf-8", "replace")[:1000]
            return HttpResponse(
                status_code=int(e.code),
                body_text=raw,
                ttft_ms=None,
                total_ms=round(ms, 2),
                error=f"HTTP {e.code}: {raw[:300]}",
            )
        except Exception as e:  # noqa: BLE001
            ms = (time.perf_counter() - t0) * 1000.0
            return HttpResponse(
                status_code=0,
                ttft_ms=None,
                total_ms=round(ms, 2),
                error=f"{type(e).__name__}: {e}",
            )


class HttpxTransport:
    """Optional `httpx` HTTP transport; falls back cleanly to UrllibTransport if unavailable."""

    def __init__(self) -> None:
        if _httpx is None:
            raise RuntimeError("httpx is not installed")

    def request_json(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SEC,
    ) -> HttpResponse:
        t0 = time.perf_counter()
        try:
            with _httpx.Client(timeout=timeout) as client:
                resp = client.request(method.upper(), url, headers=headers, json=payload)
                ms = (time.perf_counter() - t0) * 1000.0
                raw = resp.text
                parsed = None
                try:
                    parsed = resp.json()
                except ValueError:
                    parsed = None
                err = None if 200 <= resp.status_code < 300 else f"HTTP {resp.status_code}: {raw[:300]}"
                return HttpResponse(
                    status_code=int(resp.status_code),
                    body_json=parsed,
                    body_text=raw[:2000],
                    ttft_ms=round(ms, 2) if 200 <= resp.status_code < 300 else None,
                    total_ms=round(ms, 2),
                    usage=parsed.get("usage") if isinstance(parsed, dict) and isinstance(parsed.get("usage"), dict) else None,
                    error=err,
                )
        except Exception as e:  # noqa: BLE001
            ms = (time.perf_counter() - t0) * 1000.0
            return HttpResponse(status_code=0, ttft_ms=None, total_ms=round(ms, 2), error=f"{type(e).__name__}: {e}")

    def request_stream(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SEC,
        protocol: str = "openai",
    ) -> HttpResponse:
        t0 = time.perf_counter()
        try:
            with _httpx.Client(timeout=timeout) as client:
                with client.stream(method.upper(), url, headers=headers, json=payload) as resp:
                    status = int(resp.status_code)
                    if status >= 400:
                        raw = resp.read().decode("utf-8", "replace")[:1000]
                        ms = (time.perf_counter() - t0) * 1000.0
                        return HttpResponse(
                            status_code=status,
                            body_text=raw,
                            ttft_ms=None,
                            total_ms=round(ms, 2),
                            error=f"HTTP {status}: {raw[:300]}",
                        )
                    ctype = str(resp.headers.get("content-type") or "").lower()
                    if "application/json" in ctype and "text/event-stream" not in ctype:
                        raw = resp.read().decode("utf-8", "replace")
                        total_ms = (time.perf_counter() - t0) * 1000.0
                        parsed = None
                        try:
                            parsed = json.loads(raw)
                        except ValueError:
                            parsed = None
                        text_len = _extract_nonstream_text_len(parsed, protocol)
                        usage = parsed.get("usage") if isinstance(parsed, dict) and isinstance(parsed.get("usage"), dict) else {}
                        return HttpResponse(
                            status_code=status,
                            body_json=parsed,
                            body_text=raw[:1000],
                            ttft_ms=round(total_ms, 2),
                            total_ms=round(total_ms, 2),
                            stream_chunks=1 if text_len > 0 else 0,
                            stream_text_len=text_len,
                            usage=usage,
                        )
                    ttft_ms, chunks, text_len, usage = parse_sse_lines(resp.iter_lines(), t0, protocol=protocol)
                    total_ms = (time.perf_counter() - t0) * 1000.0
                    return HttpResponse(
                        status_code=status,
                        ttft_ms=round(ttft_ms, 2) if ttft_ms is not None else None,
                        total_ms=round(total_ms, 2),
                        stream_chunks=chunks,
                        stream_text_len=text_len,
                        usage=usage,
                    )
        except Exception as e:  # noqa: BLE001
            ms = (time.perf_counter() - t0) * 1000.0
            return HttpResponse(status_code=0, ttft_ms=None, total_ms=round(ms, 2), error=f"{type(e).__name__}: {e}")


def create_default_transport(prefer_httpx: bool = False) -> HttpTransport:
    if prefer_httpx and _httpx is not None:
        return HttpxTransport()
    return UrllibTransport()


def _extract_nonstream_text_len(parsed: Any, protocol: str) -> int:
    if not isinstance(parsed, dict):
        return 0
    if protocol == "anthropic":
        total = 0
        for blk in parsed.get("content") or []:
            if isinstance(blk, dict):
                total += len(str(blk.get("text") or blk.get("thinking") or ""))
        return total
    choices = parsed.get("choices") or []
    if choices and isinstance(choices[0], dict):
        msg = choices[0].get("message") or {}
        if isinstance(msg, dict):
            return len(str(msg.get("content") or msg.get("reasoning_content") or ""))
    return 0


# ---------------------------------------------------------------------------
# Protocol Request Builders
# ---------------------------------------------------------------------------

def _completion_request(
    target: ProbeTarget,
    model_id: str,
    user_content: str,
    *,
    system_content: str | None = None,
    max_tokens: int = 16,
    stream: bool = False,
    ephemeral_cache: bool = False,
) -> tuple[str, dict[str, str], dict[str, Any]]:
    if target.protocol == "anthropic":
        url = f"{target.v1_base_url}/messages"
        headers = {
            "x-api-key": target.api_key,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
        }
        payload: dict[str, Any] = {
            "model": model_id,
            "max_tokens": max_tokens,
            "stream": stream,
            "messages": [{"role": "user", "content": user_content}],
        }
        if system_content is not None:
            if ephemeral_cache:
                payload["system"] = [
                    {
                        "type": "text",
                        "text": system_content,
                        "cache_control": {"type": "ephemeral"},
                    }
                ]
            else:
                payload["system"] = system_content
        return url, headers, payload

    url = f"{target.v1_base_url}/chat/completions"
    headers = {
        "Authorization": f"Bearer {target.api_key}",
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
    }
    messages: list[dict[str, str]] = []
    if system_content is not None:
        messages.append({"role": "system", "content": system_content})
    messages.append({"role": "user", "content": user_content})
    payload = {
        "model": model_id,
        "max_tokens": max_tokens,
        "stream": stream,
        "messages": messages,
    }
    if stream:
        payload["stream_options"] = {"include_usage": True}
    return url, headers, payload


# ---------------------------------------------------------------------------
# 4-Step Deterministic Verification Suite
# ---------------------------------------------------------------------------

def step1_route_check(
    target: ProbeTarget,
    transport: HttpTransport,
    timeout: float = DEFAULT_TIMEOUT_SEC,
) -> dict[str, Any]:
    """Step 1 (Gate 2): GET {base_url}/v1/models with Bearer Key and match exact/alias model ID."""
    url = f"{target.v1_base_url}/models"
    headers = {
        "Authorization": f"Bearer {target.api_key}",
        "User-Agent": USER_AGENT,
    }
    resp = transport.request_json("GET", url, headers, payload=None, timeout=timeout)
    if resp.status_code != 200:
        return {
            "models_endpoint_hit": False,
            "matched_model_id": "",
            "match_type": "none",
            "alias_mismatch": False,
            "http_status": resp.status_code,
            "available_model_count": 0,
            "latency_ms": resp.total_ms,
            "error": redact_text(resp.error or f"HTTP {resp.status_code}", target.secrets_to_redact),
        }

    model_ids = extract_model_ids_from_response(resp.body_json)
    hit, matched_id, match_type = match_model_in_catalog(
        target.raw_model,
        target.model_slug,
        model_ids,
        extra_aliases=target.aliases,
    )
    return {
        "models_endpoint_hit": hit,
        "matched_model_id": matched_id,
        "match_type": match_type,
        "alias_mismatch": bool(hit and matched_id != target.raw_model),
        "http_status": resp.status_code,
        "available_model_count": len(model_ids),
        "latency_ms": resp.total_ms,
        "error": None if hit else f"model_not_in_catalog:{target.raw_model}",
    }


def step2_prompt_cache_probe(
    target: ProbeTarget,
    model_id: str,
    transport: HttpTransport,
    *,
    probe_id: str,
    sleep_sec: float = DEFAULT_SLEEP_SEC,
    sleep_fn: Callable[[float], None] = time.sleep,
    timeout: float = DEFAULT_TIMEOUT_SEC,
) -> dict[str, Any]:
    """Step 2 (Gate 5): 2-Round Identical-Prefix Prompt Caching Probe.

    System prefix is byte-for-byte identical (~1,500 tokens, non-sensitive).
    `probe_id` appears ONLY in the final short user message, NEVER in the system prefix.
    """
    system_prefix = CACHE_SYSTEM_PREFIX
    user_r1 = f"Verification probe {probe_id}-r1: Reply with only R-001."
    user_r2 = f"Verification probe {probe_id}-r2: Reply with only R-002."

    url1, hdr1, pay1 = _completion_request(
        target,
        model_id,
        user_r1,
        system_content=system_prefix,
        max_tokens=16,
        stream=False,
        ephemeral_cache=True,
    )
    r1 = transport.request_json("POST", url1, hdr1, payload=pay1, timeout=timeout)
    u1 = extract_usage_metrics(r1.usage or (r1.body_json.get("usage") if isinstance(r1.body_json, dict) else None))
    r1_ok = r1.status_code == 200
    ttft_r1 = r1.ttft_ms if r1.ttft_ms is not None else (r1.total_ms if r1_ok else None)

    if not r1_ok:
        return {
            "ok": False,
            "system_prefix_chars": len(system_prefix),
            "system_prefix_est_tokens": estimate_tokens(system_prefix),
            "sleep_sec": sleep_sec,
            "http_status_r1": r1.status_code,
            "http_status_r2": None,
            "ttft_ms_r1": ttft_r1,
            "ttft_ms_r2": None,
            "ttft_speedup_ratio": None,
            "prompt_tokens_r1": u1["prompt_tokens"],
            "completion_tokens_r1": u1["completion_tokens"],
            "cached_tokens_r1": u1["cached_tokens"],
            "cache_creation_tokens_r1": u1["cache_creation_tokens"],
            "prompt_tokens_r2": 0,
            "completion_tokens_r2": 0,
            "cached_tokens_r2": 0,
            "cache_field_source": "none",
            "cache_hit": False,
            "cache_hit_rate": 0.0,
            "claimed_cache_discount": target.claimed_cache_discount,
            "is_fake_cache": False,
            "error": redact_text(r1.error or f"round1_http_{r1.status_code}", target.secrets_to_redact),
        }

    if sleep_sec > 0:
        sleep_fn(sleep_sec)

    url2, hdr2, pay2 = _completion_request(
        target,
        model_id,
        user_r2,
        system_content=system_prefix,
        max_tokens=16,
        stream=False,
        ephemeral_cache=True,
    )
    r2 = transport.request_json("POST", url2, hdr2, payload=pay2, timeout=timeout)
    u2 = extract_usage_metrics(r2.usage or (r2.body_json.get("usage") if isinstance(r2.body_json, dict) else None))
    r2_ok = r2.status_code == 200
    ttft_r2 = r2.ttft_ms if r2.ttft_ms is not None else (r2.total_ms if r2_ok else None)

    cached_r2 = u2["cached_tokens"]
    prompt_r2 = u2["prompt_tokens"]
    cache_hit = bool(r2_ok and cached_r2 >= CACHE_HIT_MIN_TOKENS)
    cache_hit_rate = round(cached_r2 / max(prompt_r2, 1), 4) if r2_ok else 0.0
    is_fake_cache = bool(r2_ok and target.claimed_cache_discount and not cache_hit)

    speedup: float | None = None
    if r1_ok and r2_ok and ttft_r1 is not None and ttft_r2 is not None and ttft_r2 > 0:
        speedup = round(ttft_r1 / ttft_r2, 3)

    return {
        "ok": r2_ok,
        "system_prefix_chars": len(system_prefix),
        "system_prefix_est_tokens": estimate_tokens(system_prefix),
        "sleep_sec": sleep_sec,
        "http_status_r1": r1.status_code,
        "http_status_r2": r2.status_code,
        "ttft_ms_r1": round(ttft_r1, 2) if ttft_r1 is not None else None,
        "ttft_ms_r2": round(ttft_r2, 2) if ttft_r2 is not None else None,
        "ttft_speedup_ratio": speedup,
        "prompt_tokens_r1": u1["prompt_tokens"],
        "completion_tokens_r1": u1["completion_tokens"],
        "cached_tokens_r1": u1["cached_tokens"],
        "cache_creation_tokens_r1": u1["cache_creation_tokens"],
        "prompt_tokens_r2": prompt_r2,
        "completion_tokens_r2": u2["completion_tokens"],
        "cached_tokens_r2": cached_r2,
        "cache_field_source": u2["cache_field_source"],
        "cache_hit": cache_hit,
        "cache_hit_rate": cache_hit_rate,
        "claimed_cache_discount": target.claimed_cache_discount,
        "is_fake_cache": is_fake_cache,
        "error": None if r2_ok else redact_text(r2.error or f"round2_http_{r2.status_code}", target.secrets_to_redact),
    }


def _query_user_self_quota(
    target: ProbeTarget,
    transport: HttpTransport,
    timeout: float,
) -> tuple[int, float | None, str | None]:
    tok = target.balance_token or target.api_key
    headers = {
        "Authorization": f"Bearer {tok}",
        "User-Agent": USER_AGENT,
    }
    if target.balance_user_id:
        headers["New-Api-User"] = str(target.balance_user_id)
    resp = transport.request_json("GET", target.effective_balance_url, headers, payload=None, timeout=timeout)
    if resp.status_code != 200:
        return resp.status_code, None, redact_text(resp.error or f"HTTP {resp.status_code}", target.secrets_to_redact)
    q = extract_quota_from_user_self(resp.body_json)
    if q is None:
        return resp.status_code, None, "missing_quota_field"
    return resp.status_code, q, None


def step3_balance_diff_probe(
    target: ProbeTarget,
    model_id: str,
    transport: HttpTransport,
    *,
    probe_id: str,
    timeout: float = DEFAULT_TIMEOUT_SEC,
) -> dict[str, Any]:
    """Step 3 (Gate 3): Balance-Diff Reverse Rate Calculation via `/api/user/self`."""
    base_result: dict[str, Any] = {
        "rate_verdict": "UNAVAILABLE",
        "balance_endpoint_status_before": None,
        "balance_endpoint_status_after": None,
        "completion_http_status": None,
        "quota_per_unit": target.quota_per_unit,
        "quota_before": None,
        "quota_after": None,
        "actual_deducted_quota": None,
        "actual_quota_cost_units": None,
        "claimed_topup_price": target.claimed_topup_price,
        "claimed_input_per_m": target.claimed_input_per_m,
        "claimed_output_per_m": target.claimed_output_per_m,
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "actual_cny_cost": None,
        "expected_cny_cost": None,
        "implied_topup_price": None,
        "effective_multiplier": None,
        "deviation_pct": None,
        "error": None,
    }

    st_before, q_before, err_before = _query_user_self_quota(target, transport, timeout)
    base_result["balance_endpoint_status_before"] = st_before
    base_result["quota_before"] = q_before
    if q_before is None:
        base_result["error"] = err_before or f"balance_before_http_{st_before}"
        return base_result

    # Unique non-cached short prompt (~160 tokens) so integer quota rounding stays < 1%
    nonce = f"{probe_id}-bal"
    user_msg = (
        f"Nonce {nonce}: Summarize why monotonic request identifiers, explicit timeout accounting, "
        f"UTF-8 JSON validation, structured HTTP error envelopes, and non-negative token usage fields "
        f"matter for API gateway billing reconciliation. Keep your reply under 24 words. "
        f"Unique verification tag: {nonce}-end."
    )
    url, headers, payload = _completion_request(
        target,
        model_id,
        user_msg,
        system_content=f"Billing audit session {nonce}. Reply concisely in plain English.",
        max_tokens=32,
        stream=False,
        ephemeral_cache=False,
    )
    comp = transport.request_json("POST", url, headers, payload=payload, timeout=timeout)
    base_result["completion_http_status"] = comp.status_code
    if comp.status_code != 200:
        base_result["error"] = redact_text(comp.error or f"completion_http_{comp.status_code}", target.secrets_to_redact)
        return base_result

    usage = extract_usage_metrics(comp.usage or (comp.body_json.get("usage") if isinstance(comp.body_json, dict) else None))
    p_tok = usage["prompt_tokens"]
    c_tok = usage["completion_tokens"]
    base_result["prompt_tokens"] = p_tok
    base_result["completion_tokens"] = c_tok

    st_after, q_after, err_after = _query_user_self_quota(target, transport, timeout)
    base_result["balance_endpoint_status_after"] = st_after
    base_result["quota_after"] = q_after
    if q_after is None:
        base_result["error"] = err_after or f"balance_after_http_{st_after}"
        return base_result

    deducted = q_before - q_after
    base_result["actual_deducted_quota"] = round(deducted, 4)
    if deducted < 0:
        base_result["error"] = "negative_quota_diff_concurrent_topup"
        return base_result

    qpu = target.quota_per_unit if target.quota_per_unit > 0 else DEFAULT_QUOTA_PER_UNIT
    actual_units = deducted / qpu
    base_result["actual_quota_cost_units"] = round(actual_units, 8)

    in_rate = target.claimed_input_per_m
    out_rate = target.claimed_output_per_m
    topup = target.claimed_topup_price
    if in_rate is None or out_rate is None or topup is None or topup <= 0:
        base_result["error"] = "missing_claimed_pricing_or_topup"
        return base_result

    if p_tok == 0 and c_tok == 0:
        base_result["error"] = "missing_completion_usage"
        return base_result

    actual_cny = actual_units * topup
    expected_cny = (p_tok * in_rate + c_tok * out_rate) / 1_000_000.0
    base_result["actual_cny_cost"] = round(actual_cny, 8)
    base_result["expected_cny_cost"] = round(expected_cny, 8)

    if actual_units > 0 and expected_cny > 0:
        base_result["implied_topup_price"] = round(expected_cny / actual_units, 4)

    if expected_cny <= 0:
        if actual_cny == 0:
            base_result["effective_multiplier"] = 1.0
            base_result["deviation_pct"] = 0.0
            base_result["rate_verdict"] = "MATCH"
        else:
            base_result["deviation_pct"] = 100.0
            base_result["rate_verdict"] = "DEVIATION"
        return base_result

    effective_mult = actual_cny / expected_cny
    deviation_pct = round(((actual_cny - expected_cny) / expected_cny) * 100.0, 2)
    base_result["effective_multiplier"] = round(effective_mult, 4)
    base_result["deviation_pct"] = deviation_pct
    base_result["rate_verdict"] = "MATCH" if abs(deviation_pct) <= RATE_MATCH_TOLERANCE_PCT else "DEVIATION"
    return base_result


def step4_latency_probe(
    target: ProbeTarget,
    model_id: str,
    transport: HttpTransport,
    *,
    probe_id: str,
    samples: int = DEFAULT_SAMPLES,
    timeout: float = DEFAULT_TIMEOUT_SEC,
) -> dict[str, Any]:
    """Step 4 (Gate 5): Streaming Latency P50/P95, TPS & 429 Check across N non-cached samples."""
    n_samples = max(1, int(samples))
    sample_rows: list[dict[str, Any]] = []
    ttfts: list[float] = []
    tps_list: list[float] = []
    count_429 = 0
    success_count = 0

    for idx in range(n_samples):
        nonce = f"{probe_id}-s{idx}-{secrets.token_hex(4)}"
        user_msg = f"Sample {nonce}: Give 10 plain words explaining HTTP status 200."
        url, headers, payload = _completion_request(
            target,
            model_id,
            user_msg,
            system_content=f"Latency sample {nonce}. Be brief.",
            max_tokens=32,
            stream=True,
            ephemeral_cache=False,
        )
        resp = transport.request_stream("POST", url, headers, payload=payload, timeout=timeout, protocol=target.protocol)
        if resp.status_code == 429:
            count_429 += 1

        usage = extract_usage_metrics(resp.usage)
        out_tokens = usage["completion_tokens"] or resp.stream_chunks
        ok = resp.status_code == 200 and (out_tokens > 0 or resp.stream_text_len > 0)

        ttft_val = resp.ttft_ms if (ok and resp.ttft_ms is not None) else (resp.total_ms if ok else None)
        tps_val: float | None = None
        if ok and out_tokens > 0:
            if ttft_val is not None and out_tokens > 1 and resp.total_ms > ttft_val:
                decode_sec = (resp.total_ms - ttft_val) / 1000.0
                if decode_sec > 0:
                    tps_val = round((out_tokens - 1) / decode_sec, 2)
            if tps_val is None and resp.total_ms > 0:
                tps_val = round(out_tokens / (resp.total_ms / 1000.0), 2)

        if ok:
            success_count += 1
            if ttft_val is not None:
                ttfts.append(ttft_val)
            if tps_val is not None:
                tps_list.append(tps_val)

        sample_rows.append(
            {
                "index": idx,
                "ok": ok,
                "http_status": resp.status_code,
                "ttft_ms": round(ttft_val, 2) if ttft_val is not None else None,
                "total_ms": round(resp.total_ms, 2),
                "output_tokens": out_tokens,
                "tps": tps_val,
                "error": None if ok else redact_text(resp.error or f"http_{resp.status_code}", target.secrets_to_redact),
            }
        )

    return {
        "samples_requested": n_samples,
        "samples_completed": len(sample_rows),
        "success_count": success_count,
        "count_429": count_429,
        "ttft_p50_ms": percentile(ttfts, 50.0),
        "ttft_p95_ms": percentile(ttfts, 95.0),
        "tps_median": round(statistics.median(tps_list), 2) if tps_list else None,
        "rate_429": round(count_429 / n_samples, 4),
        "success_rate": round(success_count / n_samples, 4),
        "samples": sample_rows,
    }


# ---------------------------------------------------------------------------
# Grade Evaluation & Single-Target Orchestration
# ---------------------------------------------------------------------------

def _grade_receipt(
    step1: dict[str, Any],
    step2: dict[str, Any],
    step3: dict[str, Any],
    step4: dict[str, Any],
) -> dict[str, str]:
    any_completion_ok = bool(
        step2.get("ok")
        or step3.get("completion_http_status") == 200
        or (step4.get("success_count") or 0) > 0
    )

    # Gate 2: Model & Alias Routing
    if step1["models_endpoint_hit"] and any_completion_ok:
        g2_grade, g2_status = "L-A", "pass"
    elif step1["http_status"] == 200 and not step1["models_endpoint_hit"] and not any_completion_ok:
        g2_grade, g2_status = "L-A", "fail"
    elif step1["models_endpoint_hit"] and not any_completion_ok:
        g2_grade, g2_status = "L-A", "fail"
    elif any_completion_ok:
        g2_grade, g2_status = "L-B", "warn"
    else:
        g2_grade, g2_status = "L-D", "unknown"

    # Gate 3: Balance-Diff Reverse Rate
    verdict = step3["rate_verdict"]
    if verdict == "MATCH":
        g3_grade, g3_status = "L-A", "pass"
    elif verdict == "DEVIATION":
        g3_grade, g3_status = "L-A", "fail"
    else:
        g3_grade, g3_status = "L-D", "unknown"

    # Gate 5: Cache & Latency Performance
    sr = float(step4.get("success_rate") or 0.0)
    r429 = float(step4.get("rate_429") or 0.0)
    if not any_completion_ok:
        g5_grade, g5_status = "L-D", "fail"
    elif step2.get("is_fake_cache") or sr < 0.5 or r429 >= 0.5:
        g5_grade, g5_status = "L-A", "fail"
    elif (not step2.get("ok")) or sr < 1.0 or r429 > 0.0:
        g5_grade, g5_status = "L-A", "warn"
    else:
        g5_grade, g5_status = "L-A", "pass"

    return {
        "gate2_grade": g2_grade,
        "gate2_status": g2_status,
        "gate3_grade": g3_grade,
        "gate3_status": g3_status,
        "gate5_grade": g5_grade,
        "gate5_status": g5_status,
    }


def probe_target(
    target: ProbeTarget,
    transport: HttpTransport,
    *,
    samples: int = DEFAULT_SAMPLES,
    sleep_sec: float = DEFAULT_SLEEP_SEC,
    sleep_fn: Callable[[float], None] = time.sleep,
    timeout: float = DEFAULT_TIMEOUT_SEC,
    ttl_hours: int = DEFAULT_TTL_HOURS,
    probe_id: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Run the full 4-step deterministic verification suite for one `(domain, model)` target."""
    pid = probe_id or secrets.token_hex(6)

    s1 = step1_route_check(target, transport, timeout=timeout)
    active_model_id = s1["matched_model_id"] or target.raw_model

    s2 = step2_prompt_cache_probe(
        target,
        active_model_id,
        transport,
        probe_id=pid,
        sleep_sec=sleep_sec,
        sleep_fn=sleep_fn,
        timeout=timeout,
    )
    s3 = step3_balance_diff_probe(
        target,
        active_model_id,
        transport,
        probe_id=pid,
        timeout=timeout,
    )
    s4 = step4_latency_probe(
        target,
        active_model_id,
        transport,
        probe_id=pid,
        samples=samples,
        timeout=timeout,
    )

    grades = _grade_receipt(s1, s2, s3, s4)
    verified_at = utc_now_iso(now)

    receipt: dict[str, Any] = {
        "domain": target.domain,
        "model_slug": target.model_slug,
        "raw_model": target.raw_model,
        "protocol": target.protocol,
        "group": target.group,
        "verified_at": verified_at,
        "ttl_hours": int(ttl_hours),
        "probe_id": pid,
        **grades,
        # Top-level summary fields for fast downstream indexing
        "models_endpoint_hit": s1["models_endpoint_hit"],
        "matched_model_id": s1["matched_model_id"],
        "cache_hit": s2["cache_hit"],
        "cache_hit_rate": s2["cache_hit_rate"],
        "is_fake_cache": s2["is_fake_cache"],
        "ttft_speedup_ratio": s2["ttft_speedup_ratio"],
        "rate_verdict": s3["rate_verdict"],
        "deviation_pct": s3["deviation_pct"],
        "ttft_p50_ms": s4["ttft_p50_ms"],
        "ttft_p95_ms": s4["ttft_p95_ms"],
        "tps_median": s4["tps_median"],
        "rate_429": s4["rate_429"],
        "success_rate": s4["success_rate"],
        # Detailed per-step audit evidence
        "step1_route": s1,
        "step2_cache": s2,
        "step3_balance": s3,
        "step4_latency": s4,
    }
    return redact_obj(receipt, target.secrets_to_redact)


# ---------------------------------------------------------------------------
# Config Loading, Validation & Dry-Run Plan
# ---------------------------------------------------------------------------

def _resolve_secret_value(raw_val: Any, env_key: Any = None, environ: dict[str, str] | None = None) -> str:
    env = os.environ if environ is None else environ
    if isinstance(env_key, str) and env_key.strip():
        return str(env.get(env_key.strip(), "")).strip()
    if not isinstance(raw_val, str):
        return ""
    s = raw_val.strip()
    m = _ENV_REF_RE.match(s)
    if m:
        return str(env.get(m.group(1), "")).strip()
    return s


def _opt_float(val: Any, field_name: str, *, allow_zero: bool = True) -> float | None:
    if val is None or val == "":
        return None
    if isinstance(val, bool):
        raise ConfigValidationError(f"Field '{field_name}' must be numeric, got bool")
    try:
        num = float(val)
    except (TypeError, ValueError) as exc:
        raise ConfigValidationError(f"Field '{field_name}' must be numeric, got {val!r}") from exc
    if math.isnan(num) or math.isinf(num):
        raise ConfigValidationError(f"Field '{field_name}' must be finite")
    if allow_zero:
        if num < 0:
            raise ConfigValidationError(f"Field '{field_name}' must be >= 0")
    else:
        if num <= 0:
            raise ConfigValidationError(f"Field '{field_name}' must be > 0")
    return num


def _validate_http_url(url: str, field_name: str) -> str:
    u = str(url or "").strip()
    if not u:
        raise ConfigValidationError(f"Missing required URL field '{field_name}'")
    parts = urlsplit(u)
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise ConfigValidationError(f"Invalid URL for '{field_name}': {u!r}")
    return u.rstrip("/")


def parse_config_dict(
    data: dict[str, Any],
    *,
    environ: dict[str, str] | None = None,
) -> list[ProbeTarget]:
    """Parse either flat target configs OR nested `probe-targets.example.json` configs."""
    if not isinstance(data, dict):
        raise ConfigValidationError("Config root must be a JSON object")
    raw_targets = data.get("targets")
    if not isinstance(raw_targets, list) or not raw_targets:
        raise ConfigValidationError("Config must contain a non-empty 'targets' list")

    targets: list[ProbeTarget] = []
    for idx, entry in enumerate(raw_targets):
        if not isinstance(entry, dict):
            raise ConfigValidationError(f"targets[{idx}] must be an object")
        if entry.get("enabled") is False:
            continue

        base_url = _validate_http_url(entry.get("base_url") or "", f"targets[{idx}].base_url")
        domain = str(entry.get("domain") or urlsplit(base_url).hostname or "").strip().lower()
        if not domain:
            raise ConfigValidationError(f"targets[{idx}].domain is required")

        entry_api_key = _resolve_secret_value(entry.get("api_key"), entry.get("api_key_env"), environ)
        balance_token = _resolve_secret_value(entry.get("balance_token"), entry.get("balance_token_env"), environ) or None
        balance_user_id = str(entry.get("balance_user_id") or "").strip() or None
        balance_url_raw = entry.get("balance_url")
        balance_url = _validate_http_url(balance_url_raw, f"targets[{idx}].balance_url") if balance_url_raw else None

        qpu_val = _opt_float(
            entry.get("quota_per_unit") if entry.get("quota_per_unit") is not None else entry.get("quota_per_usd"),
            f"targets[{idx}].quota_per_unit",
            allow_zero=False,
        )
        quota_per_unit = qpu_val if qpu_val is not None else DEFAULT_QUOTA_PER_UNIT

        topup_val = _opt_float(
            entry.get("claimed_topup_price")
            if entry.get("claimed_topup_price") is not None
            else (entry.get("topup_cny") if entry.get("topup_cny") is not None else entry.get("topup_price")),
            f"targets[{idx}].claimed_topup_price",
            allow_zero=False,
        )

        routes = entry.get("routes")
        if isinstance(routes, list):
            if not routes:
                raise ConfigValidationError(f"targets[{idx}].routes must not be empty")
            for r_idx, route in enumerate(routes):
                if not isinstance(route, dict):
                    raise ConfigValidationError(f"targets[{idx}].routes[{r_idx}] must be an object")
                if route.get("enabled") is False:
                    continue
                route_key = _resolve_secret_value(route.get("api_key"), route.get("api_key_env"), environ) or entry_api_key
                if not route_key:
                    raise ConfigValidationError(f"targets[{idx}].routes[{r_idx}] missing api_key")

                raw_model = str(route.get("raw_model") or route.get("model") or route.get("model_slug") or "").strip()
                if not raw_model:
                    raise ConfigValidationError(f"targets[{idx}].routes[{r_idx}] missing model / raw_model")
                model_slug = str(
                    route.get("model_slug") or route.get("canonical") or normalize_model_alias(raw_model)
                ).strip()
                r_topup = _opt_float(
                    route.get("claimed_topup_price") if route.get("claimed_topup_price") is not None else route.get("topup_cny"),
                    f"targets[{idx}].routes[{r_idx}].claimed_topup_price",
                    allow_zero=False,
                )
                r_qpu = _opt_float(
                    route.get("quota_per_unit") if route.get("quota_per_unit") is not None else route.get("quota_per_usd"),
                    f"targets[{idx}].routes[{r_idx}].quota_per_unit",
                    allow_zero=False,
                )
                in_m = _opt_float(
                    route.get("claimed_input_per_m") if route.get("claimed_input_per_m") is not None else route.get("listed_in_cny"),
                    f"targets[{idx}].routes[{r_idx}].claimed_input_per_m",
                )
                out_m = _opt_float(
                    route.get("claimed_output_per_m") if route.get("claimed_output_per_m") is not None else route.get("listed_out_cny"),
                    f"targets[{idx}].routes[{r_idx}].claimed_output_per_m",
                )
                aliases = [str(a).strip() for a in (route.get("aliases") or []) if str(a).strip()]
                claimed_cache = bool(route.get("claimed_cache_discount", entry.get("claimed_cache_discount", False)))

                targets.append(
                    ProbeTarget(
                        domain=domain,
                        base_url=base_url,
                        api_key=route_key,
                        model_slug=model_slug,
                        raw_model=raw_model,
                        protocol=detect_protocol(raw_model, route.get("protocol") or entry.get("protocol")),
                        group=str(route.get("group") or entry.get("group") or "").strip() or None,
                        aliases=aliases,
                        claimed_input_per_m=in_m,
                        claimed_output_per_m=out_m,
                        claimed_topup_price=r_topup if r_topup is not None else topup_val,
                        claimed_cache_discount=claimed_cache,
                        quota_per_unit=r_qpu if r_qpu is not None else quota_per_unit,
                        balance_url=balance_url,
                        balance_token=balance_token,
                        balance_user_id=balance_user_id,
                    )
                )
        else:
            if not entry_api_key:
                raise ConfigValidationError(f"targets[{idx}] missing api_key")
            raw_model = str(entry.get("raw_model") or entry.get("model") or entry.get("model_slug") or "").strip()
            if not raw_model:
                raise ConfigValidationError(f"targets[{idx}] missing raw_model / model")
            model_slug = str(
                entry.get("model_slug") or entry.get("canonical") or normalize_model_alias(raw_model)
            ).strip()
            in_m = _opt_float(
                entry.get("claimed_input_per_m") if entry.get("claimed_input_per_m") is not None else entry.get("listed_in_cny"),
                f"targets[{idx}].claimed_input_per_m",
            )
            out_m = _opt_float(
                entry.get("claimed_output_per_m") if entry.get("claimed_output_per_m") is not None else entry.get("listed_out_cny"),
                f"targets[{idx}].claimed_output_per_m",
            )
            aliases = [str(a).strip() for a in (entry.get("aliases") or []) if str(a).strip()]
            targets.append(
                ProbeTarget(
                    domain=domain,
                    base_url=base_url,
                    api_key=entry_api_key,
                    model_slug=model_slug,
                    raw_model=raw_model,
                    protocol=detect_protocol(raw_model, entry.get("protocol")),
                    group=str(entry.get("group") or "").strip() or None,
                    aliases=aliases,
                    claimed_input_per_m=in_m,
                    claimed_output_per_m=out_m,
                    claimed_topup_price=topup_val,
                    claimed_cache_discount=bool(entry.get("claimed_cache_discount", False)),
                    quota_per_unit=quota_per_unit,
                    balance_url=balance_url,
                    balance_token=balance_token,
                    balance_user_id=balance_user_id,
                )
            )

    if not targets:
        raise ConfigValidationError("No enabled probe targets found in configuration")
    return targets


def load_targets(
    config_path: Path | str | None = None,
    *,
    environ: dict[str, str] | None = None,
) -> list[ProbeTarget]:
    """Load probe targets from `--config <path>`, `PROBE_TRUTH_CONFIG`, `PROBE_TARGETS_JSON`, or single-target env vars."""
    env = os.environ if environ is None else environ

    resolved_path: Path | None = None
    if config_path:
        resolved_path = Path(config_path)
    elif env.get("PROBE_TRUTH_CONFIG"):
        resolved_path = Path(env["PROBE_TRUTH_CONFIG"])

    if resolved_path is not None:
        if not resolved_path.exists():
            raise ConfigValidationError(f"Config file not found: {resolved_path}")
        try:
            raw_obj = json.loads(resolved_path.read_text(encoding="utf-8-sig"))
        except json.JSONDecodeError as exc:
            raise ConfigValidationError(f"Invalid JSON in {resolved_path}: {exc}") from exc
        return parse_config_dict(raw_obj, environ=env)

    if env.get("PROBE_TARGETS_JSON"):
        try:
            raw_obj = json.loads(env["PROBE_TARGETS_JSON"])
        except json.JSONDecodeError as exc:
            raise ConfigValidationError(f"Invalid JSON in PROBE_TARGETS_JSON: {exc}") from exc
        return parse_config_dict(raw_obj, environ=env)

    # Single-target env var fallback
    if env.get("PROBE_BASE_URL") or env.get("PROBE_API_KEY") or env.get("PROBE_MODEL"):
        single: dict[str, Any] = {
            "domain": env.get("PROBE_DOMAIN") or "",
            "base_url": env.get("PROBE_BASE_URL") or "",
            "api_key": env.get("PROBE_API_KEY") or "",
            "raw_model": env.get("PROBE_MODEL") or "",
            "model_slug": env.get("PROBE_MODEL_SLUG") or "",
            "protocol": env.get("PROBE_PROTOCOL") or "",
            "claimed_topup_price": env.get("PROBE_TOPUP_PRICE") or None,
            "claimed_input_per_m": env.get("PROBE_INPUT_PER_M") or None,
            "claimed_output_per_m": env.get("PROBE_OUTPUT_PER_M") or None,
            "quota_per_unit": env.get("PROBE_QUOTA_PER_UNIT") or None,
            "balance_url": env.get("PROBE_BALANCE_URL") or None,
            "balance_token": env.get("PROBE_BALANCE_TOKEN") or None,
            "balance_user_id": env.get("PROBE_BALANCE_USER_ID") or None,
            "claimed_cache_discount": str(env.get("PROBE_CLAIMED_CACHE_DISCOUNT") or "").lower() in ("1", "true", "yes"),
        }
        return parse_config_dict({"targets": [single]}, environ=env)

    raise ConfigValidationError(
        "No probe config provided. Pass --config <json_path> or set PROBE_TRUTH_CONFIG / PROBE_TARGETS_JSON / PROBE_BASE_URL."
    )


def filter_targets(
    targets: list[ProbeTarget],
    *,
    model_filter: str | None = None,
    domain_filter: str | None = None,
) -> list[ProbeTarget]:
    out = list(targets)
    if domain_filter:
        df = domain_filter.strip().lower()
        out = [t for t in out if t.domain.lower() == df]
    if model_filter:
        mf = model_filter.strip().lower()
        mf_norm = normalize_model_alias(mf)
        out = [
            t
            for t in out
            if t.model_slug.lower() == mf
            or t.raw_model.lower() == mf
            or normalize_model_alias(t.model_slug) == mf_norm
            or normalize_model_alias(t.raw_model) == mf_norm
        ]
    return out


def build_dry_run_plan(
    targets: list[ProbeTarget],
    *,
    samples: int = DEFAULT_SAMPLES,
    sleep_sec: float = DEFAULT_SLEEP_SEC,
    concurrency: int = DEFAULT_CONCURRENCY,
    out_path: Path | str = DEFAULT_OUT_PATH,
) -> dict[str, Any]:
    """Build a secret-free execution plan for `--dry-run` (zero network calls)."""
    est_calls_per_target = 1 + 2 + 3 + max(1, int(samples))  # models + 2 cache + (bal, comp, bal) + N samples
    items: list[dict[str, Any]] = []
    warnings: list[str] = []
    for t in targets:
        if "replace_me" in t.api_key.lower() or t.api_key.lower() in ("sk-test", "test"):
            warnings.append(f"{t.domain}/{t.model_slug}: api_key looks like a placeholder")
        items.append(
            {
                "domain": t.domain,
                "model_slug": t.model_slug,
                "raw_model": t.raw_model,
                "protocol": t.protocol,
                "group": t.group,
                "v1_models_url": f"{t.v1_base_url}/models",
                "balance_url": t.effective_balance_url,
                "api_key_configured": bool(t.api_key),
                "balance_token_configured": bool(t.balance_token),
                "claimed_topup_price": t.claimed_topup_price,
                "claimed_input_per_m": t.claimed_input_per_m,
                "claimed_output_per_m": t.claimed_output_per_m,
                "claimed_cache_discount": t.claimed_cache_discount,
                "quota_per_unit": t.quota_per_unit,
                "steps": [
                    "step1_route_models",
                    "step2_prompt_cache_2round",
                    "step3_balance_diff_rate",
                    f"step4_latency_{max(1, int(samples))}_samples",
                ],
                "est_http_calls": est_calls_per_target,
            }
        )

    plan = {
        "dry_run": True,
        "schema": SCHEMA_VERSION,
        "probe_version": PROBE_VERSION,
        "target_count": len(items),
        "total_est_http_calls": len(items) * est_calls_per_target,
        "concurrency": max(1, int(concurrency)),
        "samples": max(1, int(samples)),
        "sleep_sec": float(sleep_sec),
        "out_path": str(out_path),
        "cache_prefix_est_tokens": estimate_tokens(CACHE_SYSTEM_PREFIX),
        "warnings": warnings,
        "plan": items,
    }
    all_secrets = [s for t in targets for s in t.secrets_to_redact]
    return redact_obj(plan, all_secrets)


# ---------------------------------------------------------------------------
# Suite Execution & Atomic Output Writer
# ---------------------------------------------------------------------------

def run_probe_suite(
    targets: list[ProbeTarget],
    transport: HttpTransport | None = None,
    *,
    samples: int = DEFAULT_SAMPLES,
    sleep_sec: float = DEFAULT_SLEEP_SEC,
    sleep_fn: Callable[[float], None] = time.sleep,
    timeout: float = DEFAULT_TIMEOUT_SEC,
    concurrency: int = DEFAULT_CONCURRENCY,
    ttl_hours: int = DEFAULT_TTL_HOURS,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Run probes grouped by domain so balance-diff calls on the same domain never collide."""
    tx = transport or create_default_transport()
    by_domain: dict[str, list[ProbeTarget]] = {}
    for t in targets:
        by_domain.setdefault(t.domain, []).append(t)

    def _run_domain(domain_targets: list[ProbeTarget]) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        for tgt in domain_targets:
            results.append(
                probe_target(
                    tgt,
                    tx,
                    samples=samples,
                    sleep_sec=sleep_sec,
                    sleep_fn=sleep_fn,
                    timeout=timeout,
                    ttl_hours=ttl_hours,
                    now=now,
                )
            )
        return results

    all_receipts: list[dict[str, Any]] = []
    workers = max(1, min(int(concurrency), max(1, len(by_domain))))
    if workers <= 1 or len(by_domain) <= 1:
        for dom in sorted(by_domain):
            all_receipts.extend(_run_domain(by_domain[dom]))
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            futs = {pool.submit(_run_domain, by_domain[dom]): dom for dom in sorted(by_domain)}
            for fut in concurrent.futures.as_completed(futs):
                all_receipts.extend(fut.result())

    nested: dict[str, dict[str, dict[str, Any]]] = {}
    for rec in sorted(all_receipts, key=lambda r: (r["domain"], r["model_slug"])):
        nested.setdefault(rec["domain"], {})[rec["model_slug"]] = rec

    summary = {
        "total_targets": len(all_receipts),
        "completed": len(all_receipts),
        "gate2_pass": sum(1 for r in all_receipts if r["gate2_status"] == "pass"),
        "gate3_match": sum(1 for r in all_receipts if r["rate_verdict"] == "MATCH"),
        "gate3_deviation": sum(1 for r in all_receipts if r["rate_verdict"] == "DEVIATION"),
        "gate3_unavailable": sum(1 for r in all_receipts if r["rate_verdict"] == "UNAVAILABLE"),
        "cache_hit_count": sum(1 for r in all_receipts if r["cache_hit"]),
        "fake_cache_count": sum(1 for r in all_receipts if r["is_fake_cache"]),
    }

    doc = {
        "schema": SCHEMA_VERSION,
        "generated_at": utc_now_iso(now),
        "probe_version": PROBE_VERSION,
        "summary": summary,
        "receipts": nested,
    }
    all_secrets = [s for t in targets for s in t.secrets_to_redact]
    return redact_obj(doc, all_secrets)


def write_receipts_atomic(doc: dict[str, Any], out_path: Path | str) -> Path:
    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + f".tmp-{os.getpid()}")
    payload = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    tmp_path.write_text(payload, encoding="utf-8")
    os.replace(tmp_path, path)
    return path


# ---------------------------------------------------------------------------
# CLI Entry Point
# ---------------------------------------------------------------------------

def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="RelayPrice Phase B1: 4-Step Deterministic True-Key Verification Probe"
    )
    p.add_argument("--config", type=str, default=None, help="Path to probe targets JSON config (or use env vars)")
    p.add_argument("--dry-run", action="store_true", help="Validate config and print probe plan with zero network calls")
    p.add_argument("--model", type=str, default=None, help="Filter targets by canonical model slug or raw model name")
    p.add_argument("--domain", type=str, default=None, help="Optional filter by station domain")
    p.add_argument("--concurrency", type=int, default=DEFAULT_CONCURRENCY, help=f"Parallel domain workers (default {DEFAULT_CONCURRENCY})")
    p.add_argument("--out", type=str, default=str(DEFAULT_OUT_PATH), help=f"Output JSON path (default {DEFAULT_OUT_PATH})")
    p.add_argument("--samples", type=int, default=DEFAULT_SAMPLES, help=f"Latency probe samples in Step 4 (default {DEFAULT_SAMPLES})")
    p.add_argument("--sleep-sec", type=float, default=DEFAULT_SLEEP_SEC, help=f"Wait seconds between cache rounds (default {DEFAULT_SLEEP_SEC})")
    p.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_SEC, help=f"HTTP request timeout seconds (default {DEFAULT_TIMEOUT_SEC})")
    p.add_argument("--ttl-hours", type=int, default=DEFAULT_TTL_HOURS, help=f"Receipt TTL hours (default {DEFAULT_TTL_HOURS})")
    p.add_argument("--prefer-httpx", action="store_true", help="Use httpx when installed (falls back to stdlib urllib)")
    return p


def main(
    argv: list[str] | None = None,
    *,
    transport: HttpTransport | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    environ: dict[str, str] | None = None,
) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.samples < 1:
        print("Error: --samples must be >= 1", file=sys.stderr)
        return 2
    if args.concurrency < 1:
        print("Error: --concurrency must be >= 1", file=sys.stderr)
        return 2
    if args.sleep_sec < 0:
        print("Error: --sleep-sec must be >= 0", file=sys.stderr)
        return 2
    if args.timeout <= 0:
        print("Error: --timeout must be > 0", file=sys.stderr)
        return 2

    try:
        targets = load_targets(args.config, environ=environ)
    except ConfigValidationError as exc:
        print(f"Config error: {exc}", file=sys.stderr)
        return 2

    filtered = filter_targets(targets, model_filter=args.model, domain_filter=args.domain)
    if not filtered:
        print("Config error: No targets matched the given --model / --domain filters", file=sys.stderr)
        return 2

    if args.dry_run:
        plan = build_dry_run_plan(
            filtered,
            samples=args.samples,
            sleep_sec=args.sleep_sec,
            concurrency=args.concurrency,
            out_path=args.out,
        )
        print(json.dumps(plan, ensure_ascii=False, indent=2))
        return 0

    tx = transport or create_default_transport(prefer_httpx=args.prefer_httpx)
    doc = run_probe_suite(
        filtered,
        transport=tx,
        samples=args.samples,
        sleep_sec=args.sleep_sec,
        sleep_fn=sleep_fn,
        timeout=args.timeout,
        concurrency=args.concurrency,
        ttl_hours=args.ttl_hours,
    )
    out_written = write_receipts_atomic(doc, args.out)
    print(
        json.dumps(
            {
                "ok": True,
                "out": str(out_written),
                "summary": doc["summary"],
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
