#!/usr/bin/env python3
"""Sprint #18-A: Live Zero-Cash Automated GPT Anti-Downgrade + Stepped Concurrency & Real TPM Stress-Test Engine.

Authorized scope & non-negotiable safety invariants:
- Opens `relay-vault-live.db` strictly read-only & lock-free (`mode=ro&immutable=1`,
  with temp-copy fallback if SQLite returns an error). NEVER modifies the vault DB.
- NEVER prints, logs, or writes `api_key`, `access_token`, `cookies_json`, `password`,
  `email`, `refresh_token`, or raw headers to stdout, logs, or JSON.
- NEVER follows HTTP redirects (prevents leaking `Bearer` or `Cookie` to third-party hosts).
- Validates every station record and the entire output JSON through
  `collect_postlogin_telemetry.checked_json(...)` before atomic writes.
- ZERO CASH SPENT: probes ONLY active stations with existing free/bonus balance
  (`$0.05 <= bal <= $100,000`) and non-empty `api_key`.
- Hard token caps enforced inside the transport layer:
    * Stage 2 (Effort Ladder & IQ): `max_output_tokens` / `max_completion_tokens` / `max_tokens` <= 200
    * Stage 3 (Stress Waves): `max_tokens` / `max_output_tokens` / `max_completion_tokens` <= 96
- Stepped concurrency gating:
    * Wave 1: n=3 parallel streaming requests
    * Wave 2: n=8 ONLY if Wave 1 achieved 100% HTTP 200 (3/3) AND bal >= $0.10
    * Wave 3: n=15 ONLY if Wave 2 achieved >= 87.5% HTTP 200 (>= 7/8) AND bal >= $0.25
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
import shutil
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

SNAP_DIR = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
RAW_DIR = ROOT / "data" / "raw"
DEFAULT_OUT = ROOT / "data" / "ops" / "enterprise-stress-results.json"
DEFAULT_VAULT_DB = Path(r"D:\workspace\中转\procurement-runs\relay-vault\relay-vault-live.db")
DEFAULT_PROXY = "http://127.0.0.1:7890"

SCHEMA_VERSION = "enterprise_delivery_stress_v1"
SOURCE_TAG = "enterprise_stress_probe_v1"

# Strict budget & token guardrails
MIN_BALANCE_USD = 0.05
MAX_BALANCE_USD = 100_000.0
WAVE2_MIN_BALANCE_USD = 0.10
WAVE3_MIN_BALANCE_USD = 0.25
HARD_EFFORT_IQ_MAX_TOKENS = 200
HARD_STRESS_MAX_TOKENS = 96
DEFAULT_QUOTA_PER_UNIT = 500_000.0
DEFAULT_BILLING_PAUSE_SEC = 1.5
WAVE_COOLDOWN_SEC = 0.5
ERROR_CHARGED_THRESHOLD_USD = 0.0005
BILLING_EXPECTED_MIN_USD = 0.0005
BILLING_CONSISTENT_MAX_RATIO = 1.45

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36"

SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE


# ---------------------------------------------------------------------------
# Deterministic Prompts & Exact Python Ground-Truth Answers
# ---------------------------------------------------------------------------

EFFORT_DEDUCTION_PROMPT = (
    "Four tasks P, Q, R, and S execute in positions 1 to 4. "
    "Clues: (1) Q runs immediately after P. "
    "(2) R is neither first nor last. "
    "(3) S runs before P. "
    "Determine the unique order from position 1 to 4 and explain briefly in one short sentence."
)

IQ_Q1_PROMPT = (
    "Trace this Python snippet carefully and reply with ONLY the final printed integer (no other text):\n"
    "x=7; for i in range(1,6): x = (x*3 + i) % 97 if i%2 else (x + i*i) % 97; print(x)"
)

IQ_Q2_PROMPT = (
    "Find the smallest integer n > 200 such that n % 7 == 3 and n % 11 == 5. "
    "Reply with ONLY the integer."
)


def compute_iq_q1_answer() -> int:
    """Dynamically compute Q1 ground truth in Python (100% bug-free)."""
    x = 7
    for i in range(1, 6):
        x = (x * 3 + i) % 97 if i % 2 else (x + i * i) % 97
    return x


def compute_iq_q2_answer() -> int:
    """Dynamically compute Q2 ground truth in Python (100% bug-free)."""
    n = 201
    while not (n % 7 == 3 and n % 11 == 5):
        n += 1
    return n


IQ_Q1_EXPECTED: int = compute_iq_q1_answer()
IQ_Q2_EXPECTED: int = compute_iq_q2_answer()


def build_stress_prompt() -> str:
    """Deterministic ~350-token pure-ASCII prompt for stepped concurrency & TPM stress waves.

    Contains zero secrets, URLs, emails, or 48+ char tokens so it passes CPT.SECRET cleanly.
    """
    items = [
        "1. Ingress TLS: terminate TLS 1.3 at edge nodes, enforce strict ALPN framing, and track handshake latency p95.",
        "2. Upstream Pooling: maintain keep-alive HTTP connections with bounded idle TTL and automatic stale socket eviction.",
        "3. Token Accounting: reconcile input, output, reasoning, and cached token counters against quota ledger entries.",
        "4. Stream Framing: flush SSE delta events immediately without buffering entire completions or dropping terminal usage.",
        "5. Rate Control: return explicit HTTP 429 with Retry-After headers rather than silent stalls or malformed 200 errors.",
        "6. Failover Routing: isolate unhealthy upstream channels within three consecutive 5xx faults and re-probe gradually.",
        "7. Model Integrity: echo the exact served model identifier and preserve reasoning effort settings without silent downgrade.",
        "8. Timeout Budgets: separate connect, first-token, and total stream deadlines so slow workers cannot exhaust pools.",
        "9. Billing Safety: never deduct quota on HTTP 4xx or 5xx failures and verify settlement rounding within tight tolerance.",
        "10. Telemetry Hygiene: redact credentials, session cookies, and private user fields from all logs and public reports.",
        "11. Concurrency Isolation: bound per-tenant bursts with token buckets while keeping tail latency predictable at peak load.",
        "12. Release Gating: require automated unit tests and live canary checks before promoting routing changes to production.",
    ]
    return (
        "Summarize the following technical checklist in exactly 3 bullet points under 60 words total:\n\n"
        + "\n".join(items)
    )


STRESS_PROMPT: str = build_stress_prompt()


# ---------------------------------------------------------------------------
# Sanitizers, Error Classifiers & Model Mismatch Detection
# ---------------------------------------------------------------------------

_WEAKER_OR_OTHER_FAMILY_RE = re.compile(
    r"(?:gpt[-_.]?4o[-_.]?mini|gpt[-_.]?4\.1[-_.]?(?:mini|nano)|gpt[-_.]?3\.5|gpt[-_.]?4o(?![-_.]?6)|"
    r"gpt[-_.]?4[-_.]?(?:turbo|0\d{3}|32k)|deepseek|claude|sonnet|haiku|opus|fable|"
    r"qwen|gemini|llama|mistral|mixtral|glm[-_.]?\d|kimi|minimax|doubao)",
    re.I,
)

_MODEL_NOT_FOUND_RE = re.compile(
    r"model[_\s-]?not[_\s-]?found|does\s+not\s+exist|no\s+available\s+channel|"
    r"无可用渠道|模型不存在|未找到模型|不支持该模型|not\s+available\s+for\s+this\s+group|"
    r"invalid[_\s-]?model|unknown\s+model|当前分组.*无可用|分组.*不可用",
    re.I,
)

_ENDPOINT_UNSUPPORTED_RE = re.compile(
    r"invalid\s+url|not\s+found|404\s+page|not\s+implemented|method\s+not\s+allowed|"
    r"unsupported\s+(?:endpoint|path|route|api)|/v1/responses|unknown\s+endpoint|"
    r"does\s+not\s+support\s+responses|unsupported\s+parameter.*(?:input|max_output_tokens)",
    re.I,
)

_AUTH_OR_QUOTA_ERR_RE = re.compile(
    r"unauthorized|invalid[_\s-]?api[_\s-]?key|incorrect\s+api\s+key|invalid\s+token|"
    r"insufficient[_\s-]?(?:quota|balance|credit)|余额不足|额度不足|quota\s+exceeded|"
    r"account\s+deactivated|banned|expired|forbidden|access\s+denied",
    re.I,
)

_RATE_LIMIT_BODY_RE = re.compile(
    r"\b429\b|rate[_\s-]?limit|too\s+many\s+requests|concurrency\s+limit|"
    r"rpm\s+limit|tpm\s+limit|qps\s+limit|限流|并发超限|请求过于频繁",
    re.I,
)

_CHALLENGE_BODY_RE = re.compile(
    r"turnstile|captcha|cf-chl|challenge-platform|just\s+a\s+moment|cf-mitigated",
    re.I,
)


def _finite_number(val: Any) -> float | None:
    if isinstance(val, bool):
        return None
    if isinstance(val, (int, float)) and math.isfinite(val):
        return float(val)
    if isinstance(val, str):
        s = val.strip()
        if re.fullmatch(r"-?\d{1,12}(?:\.\d{1,12})?", s):
            f = float(s)
            if math.isfinite(f):
                return f
    return None


def sanitize_label(val: Any, max_len: int = 45) -> str | None:
    """Return a clean public-safe label guaranteed not to trigger CPT.SECRET."""
    if not isinstance(val, str):
        return None
    s = val.strip().replace("\r", " ").replace("\n", " ")
    s = re.sub(r"\s+", " ", s)
    if not s or "@" in s:
        return None
    if len(s) > max_len:
        s = s[:max_len].rstrip()
    if not s or CPT.SECRET.search(s):
        return None
    return s


def sanitize_error_code(status_code: int, error_kind: str | None = None, body_text: str = "") -> str:
    """Map HTTP status / transport fault / error body to a concise public-safe error code."""
    if error_kind in ("timeout", "network", "redirect", "insufficient_balance", "invalid_body"):
        return error_kind
    body = body_text[:1000] if isinstance(body_text, str) else ""
    if _CHALLENGE_BODY_RE.search(body):
        return "cf_challenge"
    if status_code == 429 or (status_code == 200 and _RATE_LIMIT_BODY_RE.search(body)):
        return "http_429"
    if _AUTH_OR_QUOTA_ERR_RE.search(body):
        if re.search(r"quota|balance|credit|余额|额度", body, re.I):
            return "quota_exhausted"
        return f"http_{status_code}" if status_code in (401, 403) else "auth_error"
    if _MODEL_NOT_FOUND_RE.search(body):
        return "model_not_found"
    if status_code > 0:
        return f"http_{status_code}"
    return "network"


def is_model_mismatch(tested_model: str, echo_model: str | None) -> bool:
    """Return True if echo_model clearly indicates a weaker or different model family."""
    if not isinstance(echo_model, str) or not echo_model.strip():
        return False
    echo_lo = echo_model.strip().lower()
    req_lo = tested_model.strip().lower()
    if echo_lo == req_lo or echo_lo.startswith(req_lo + "-") or req_lo.startswith(echo_lo + "-"):
        return False
    # Check explicit weaker/other family match (unless requested model itself was that family)
    if _WEAKER_OR_OTHER_FAMILY_RE.search(echo_lo) and not _WEAKER_OR_OTHER_FAMILY_RE.search(req_lo):
        return True
    return False


def verify_exact_int_answer(text: str, expected: int) -> bool:
    """Strictly verify a deterministic integer reply without accepting hallucinated numbers."""
    if not isinstance(text, str) or not text.strip():
        return False
    cleaned = text.strip()
    # Strip fenced code / inline backticks / bold markers
    cleaned = re.sub(r"```[a-zA-Z]*\s*", "", cleaned).replace("```", "")
    cleaned = cleaned.replace("`", "").replace("**", "").strip()
    if not cleaned:
        return False

    # Case 1: bare integer (optionally followed by trailing period/punctuation)
    m_bare = re.fullmatch(r"(-?\d+)[.,;!?]?", cleaned)
    if m_bare:
        return int(m_bare.group(1)) == expected

    # Case 2: explicit final-answer label ("answer is 269", "output: 5", "n = 269")
    explicit = re.findall(
        r"(?:final\s+answer|answer|result|output|prints?|printed|value|integer|n)\s*(?:is|=|:|->|=>)\s*(-?\d+)(?![0-9])",
        cleaned,
        re.I,
    )
    if explicit:
        return int(explicit[-1]) == expected

    # Case 3: starts immediately with integer followed by explanation ("269, because 269 % 7 = 3...")
    m_lead = re.match(r"^\s*(-?\d+)(?:\s*(?:[.,;:]|\(|because|since|as\b|where\b|$))", cleaned, re.I)
    if m_lead:
        return int(m_lead.group(1)) == expected

    # Case 4: multi-line trace where final non-empty line carries the final integer
    lines = [ln.strip() for ln in cleaned.splitlines() if ln.strip()]
    if lines:
        last_nums = re.findall(r"(?<![0-9])-?\d+(?![0-9])", lines[-1])
        if last_nums:
            return int(last_nums[-1]) == expected
    return False


def evaluate_anti_downgrade(
    *,
    tested_model: str,
    echo_model: str | None,
    rt_low: int | None,
    rt_high: int | None,
    iq_passed: int,
    iq_total: int,
    iq_valid_replies: int,
    any_http_200: bool,
    error_code: str | None,
) -> dict[str, Any]:
    """Compute anti-downgrade verdict matching exact specification."""
    mismatch = is_model_mismatch(tested_model, echo_model)
    effort_delta = (rt_high - rt_low) if (rt_low is not None and rt_high is not None) else None

    if not any_http_200:
        status = "error"
    elif (
        mismatch
        or (rt_low is not None and rt_high is not None and rt_high == 0 and (rt_low > 0 or iq_passed < 2))
        or (iq_passed == 0 and iq_valid_replies > 0)
    ):
        status = "fail"
    elif (
        not mismatch
        and iq_passed == iq_total
        and iq_total > 0
        and (rt_high is None or rt_high > (rt_low or 0) or rt_high >= 15)
    ):
        status = "pass"
    elif (
        iq_passed == 1
        or (rt_low is not None and rt_high is not None and rt_high <= rt_low and rt_high < 15)
    ):
        status = "suspect"
    elif iq_valid_replies == 0 and error_code:
        status = "error"
    else:
        status = "suspect"

    return {
        "status": status,
        "modelMismatch": mismatch,
        "rtLow": rt_low,
        "rtHigh": rt_high,
        "effortDelta": effort_delta,
        "iqPassed": iq_passed,
        "iqTotal": iq_total,
        "errorCode": error_code if status == "error" else None,
    }


def percentile_int(values: list[int], pct: float) -> int | None:
    """Compute linear-interpolated integer percentile over a non-empty list."""
    if not values:
        return None
    s = sorted(values)
    if len(s) == 1:
        return int(s[0])
    idx = (len(s) - 1) * (pct / 100.0)
    lo = int(math.floor(idx))
    hi = int(math.ceil(idx))
    if lo == hi:
        return int(s[lo])
    frac = idx - lo
    return int(round(s[lo] + (s[hi] - s[lo]) * frac))


# ---------------------------------------------------------------------------
# Unified Responses + Chat Response/SSE Parsers
# ---------------------------------------------------------------------------

def _parse_json_object(text: str) -> dict[str, Any] | None:
    if not isinstance(text, str) or not text.strip():
        return None
    try:
        obj = json.loads(text)
    except Exception:
        return None
    return obj if isinstance(obj, dict) else None


def _extract_reasoning_tokens(usage: Any) -> int | None:
    if not isinstance(usage, dict):
        return None
    for detail_key in ("output_tokens_details", "completion_tokens_details"):
        det = usage.get(detail_key)
        if isinstance(det, dict) and "reasoning_tokens" in det:
            v = _finite_number(det.get("reasoning_tokens"))
            if v is not None and v >= 0:
                return int(round(v))
    if "reasoning_tokens" in usage:
        v = _finite_number(usage.get("reasoning_tokens"))
        if v is not None and v >= 0:
            return int(round(v))
    return None


def _extract_usage_dict(usage: Any) -> dict[str, int | None] | None:
    """Extract normalized token counts + reasoning_tokens from Responses or Chat usage."""
    if not isinstance(usage, dict):
        return None
    inp = _finite_number(usage.get("input_tokens"))
    if inp is None:
        inp = _finite_number(usage.get("prompt_tokens"))
    out = _finite_number(usage.get("output_tokens"))
    if out is None:
        out = _finite_number(usage.get("completion_tokens"))
    tot = _finite_number(usage.get("total_tokens"))
    rt = _extract_reasoning_tokens(usage)
    cached = 0
    for dk in ("input_tokens_details", "prompt_tokens_details"):
        det = usage.get(dk)
        if isinstance(det, dict):
            cv = _finite_number(det.get("cached_tokens"))
            if cv is not None and cv > 0:
                cached = max(cached, int(round(cv)))
    for ck in ("prompt_cache_hit_tokens", "cache_read_input_tokens"):
        cv = _finite_number(usage.get(ck))
        if cv is not None and cv > 0:
            cached = max(cached, int(round(cv)))

    if inp is None and out is None and tot is None and rt is None:
        return None
    inp_i = max(0, int(round(inp))) if inp is not None else 0
    out_i = max(0, int(round(out))) if out is not None else 0
    tot_i = max(inp_i + out_i, int(round(tot))) if tot is not None else (inp_i + out_i)
    if inp_i == 0 and out_i == 0 and tot_i == 0 and rt is None:
        return None
    return {
        "input_tokens": inp_i,
        "output_tokens": out_i,
        "total_tokens": tot_i,
        "cached_tokens": min(cached, inp_i) if inp_i > 0 else 0,
        "reasoning_tokens": rt,
    }


def _extract_text_from_responses_obj(obj: dict[str, Any]) -> str:
    parts: list[str] = []
    if isinstance(obj.get("output_text"), str) and obj["output_text"]:
        parts.append(obj["output_text"])
    out_items = obj.get("output")
    if isinstance(out_items, list):
        for item in out_items:
            if not isinstance(item, dict):
                continue
            itype = str(item.get("type") or "").lower()
            if itype == "message" or "content" in item:
                content = item.get("content")
                if isinstance(content, str) and content:
                    parts.append(content)
                elif isinstance(content, list):
                    for blk in content:
                        if isinstance(blk, str) and blk:
                            parts.append(blk)
                        elif isinstance(blk, dict):
                            btype = str(blk.get("type") or "text").lower()
                            if btype in ("output_text", "text"):
                                t = blk.get("text") or blk.get("content")
                                if isinstance(t, str) and t:
                                    parts.append(t)
    return "\n".join(parts).strip()


def _extract_text_from_chat_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for blk in content:
            if isinstance(blk, str):
                parts.append(blk)
            elif isinstance(blk, dict) and str(blk.get("type") or "text").lower() in ("text", "output_text"):
                t = blk.get("text") or blk.get("content")
                if isinstance(t, str):
                    parts.append(t)
        return "".join(parts)
    return ""


def parse_llm_response(res: TransportResult) -> dict[str, Any]:
    """Parse HTTP 200 Responses or Chat completion (SSE or JSON) into a unified result dict."""
    elapsed_ms = max(1, int(round((res.end_t - res.t0) * 1000))) if res.end_t >= res.t0 else 1
    if res.status_code != 200:
        return {
            "ok": False,
            "is_rate_limit": res.status_code == 429,
            "status_code": res.status_code,
            "elapsed_ms": elapsed_ms,
            "ttft_ms": None,
            "text": "",
            "echo_model": None,
            "usage": None,
            "error_code": sanitize_error_code(res.status_code, res.error_kind, res.body_text),
        }

    # Path A: SSE events (either streamed directly or SSE text inside body_text)
    sse_events = res.sse_events
    if sse_events is None and isinstance(res.body_text, str) and res.body_text.lstrip().startswith(("data:", "event:")):
        sse_events = []
        for raw_line in res.body_text.splitlines():
            ln = raw_line.strip()
            if not ln.startswith("data:"):
                continue
            ds = ln[5:].strip()
            if not ds or ds == "[DONE]":
                break
            obj = _parse_json_object(ds)
            if obj is not None:
                sse_events.append((obj, res.end_t))

    if sse_events is not None:
        echo_model: str | None = None
        usage: dict[str, int | None] | None = None
        delta_parts: list[str] = []
        completed_text: str = ""
        first_tok_t: float | None = None
        seen_valid_frame = False
        seen_error_msg = ""

        for obj, ts in sse_events:
            if not isinstance(obj, dict):
                continue
            if obj.get("error") and not seen_valid_frame:
                err_v = obj.get("error")
                seen_error_msg = json.dumps(err_v, ensure_ascii=False)[:300] if not isinstance(err_v, str) else err_v[:300]
                continue

            etype = str(obj.get("type") or "").lower()
            # Responses API SSE frames
            if etype.startswith("response.") or isinstance(obj.get("response"), dict):
                resp_inner = obj.get("response") if isinstance(obj.get("response"), dict) else {}
                if not echo_model:
                    m = resp_inner.get("model") or obj.get("model")
                    if isinstance(m, str) and m.strip():
                        echo_model = sanitize_label(m)
                if etype in ("response.completed", "response.incomplete", "response.done"):
                    seen_valid_frame = True
                    u = _extract_usage_dict(resp_inner.get("usage") or obj.get("usage"))
                    if u is not None:
                        usage = u
                    ct = _extract_text_from_responses_obj(resp_inner)
                    if ct:
                        completed_text = ct
                elif etype == "response.output_text.delta":
                    seen_valid_frame = True
                    d = obj.get("delta")
                    if isinstance(d, str) and d:
                        if first_tok_t is None:
                            first_tok_t = ts
                        delta_parts.append(d)
                elif etype in ("response.reasoning_text.delta", "response.reasoning_summary_text.delta"):
                    seen_valid_frame = True
                    if first_tok_t is None:
                        first_tok_t = ts
                elif etype in ("response.output_text.done",):
                    seen_valid_frame = True
                    t = obj.get("text")
                    if isinstance(t, str) and t and not delta_parts:
                        delta_parts.append(t)
                        if first_tok_t is None:
                            first_tok_t = ts
                elif etype in ("response.created", "response.in_progress", "response.output_item.added", "response.content_part.added"):
                    if etype in ("response.output_item.added", "response.content_part.added"):
                        seen_valid_frame = True
                elif etype == "response.failed":
                    err_v = resp_inner.get("error") or obj.get("error") or "response_failed"
                    seen_error_msg = json.dumps(err_v, ensure_ascii=False)[:300]
                continue

            # Chat Completions SSE frames
            if not echo_model and isinstance(obj.get("model"), str) and obj["model"].strip():
                echo_model = sanitize_label(obj["model"])
            u = _extract_usage_dict(obj.get("usage"))
            if u is not None:
                usage = u
            choices = obj.get("choices")
            if isinstance(choices, list) and choices and isinstance(choices[0], dict):
                seen_valid_frame = True
                ch0 = choices[0]
                delta = ch0.get("delta") if isinstance(ch0.get("delta"), dict) else {}
                msg = ch0.get("message") if isinstance(ch0.get("message"), dict) else {}
                piece = _extract_text_from_chat_content(delta.get("content"))
                if not piece and msg:
                    piece = _extract_text_from_chat_content(msg.get("content"))
                r_piece = delta.get("reasoning_content") or delta.get("reasoning") or msg.get("reasoning_content")
                if piece:
                    if first_tok_t is None:
                        first_tok_t = ts
                    delta_parts.append(piece)
                elif isinstance(r_piece, str) and r_piece:
                    if first_tok_t is None:
                        first_tok_t = ts

        if seen_error_msg and not seen_valid_frame:
            is_rl = bool(_RATE_LIMIT_BODY_RE.search(seen_error_msg))
            return {
                "ok": False,
                "is_rate_limit": is_rl,
                "status_code": 429 if is_rl else 200,
                "elapsed_ms": elapsed_ms,
                "ttft_ms": None,
                "text": "",
                "echo_model": echo_model,
                "usage": usage,
                "error_code": sanitize_error_code(429 if is_rl else 200, None, seen_error_msg),
            }

        text = "".join(delta_parts).strip() or completed_text
        if not seen_valid_frame and not text and usage is None:
            return {
                "ok": False,
                "is_rate_limit": False,
                "status_code": 200,
                "elapsed_ms": elapsed_ms,
                "ttft_ms": None,
                "text": "",
                "echo_model": echo_model,
                "usage": None,
                "error_code": "invalid_body",
            }
        ttft_ms = max(1, int(round((first_tok_t - res.t0) * 1000))) if first_tok_t is not None else elapsed_ms
        return {
            "ok": True,
            "is_rate_limit": False,
            "status_code": 200,
            "elapsed_ms": elapsed_ms,
            "ttft_ms": ttft_ms,
            "text": text,
            "echo_model": echo_model,
            "usage": usage,
            "error_code": None,
        }

    # Path B: Non-streaming JSON
    obj = _parse_json_object(res.body_text)
    if obj is None:
        return {
            "ok": False,
            "is_rate_limit": False,
            "status_code": 200,
            "elapsed_ms": elapsed_ms,
            "ttft_ms": None,
            "text": "",
            "echo_model": None,
            "usage": None,
            "error_code": sanitize_error_code(200, "invalid_body", res.body_text),
        }
    if obj.get("error"):
        err_s = json.dumps(obj["error"], ensure_ascii=False)[:400]
        is_rl = bool(_RATE_LIMIT_BODY_RE.search(err_s))
        return {
            "ok": False,
            "is_rate_limit": is_rl,
            "status_code": 429 if is_rl else 200,
            "elapsed_ms": elapsed_ms,
            "ttft_ms": None,
            "text": "",
            "echo_model": sanitize_label(obj.get("model")),
            "usage": None,
            "error_code": sanitize_error_code(429 if is_rl else 200, None, err_s),
        }

    # Responses JSON
    if "output" in obj or "output_text" in obj:
        text = _extract_text_from_responses_obj(obj)
        echo_model = sanitize_label(obj.get("model"))
        usage = _extract_usage_dict(obj.get("usage"))
        return {
            "ok": True,
            "is_rate_limit": False,
            "status_code": 200,
            "elapsed_ms": elapsed_ms,
            "ttft_ms": elapsed_ms,
            "text": text,
            "echo_model": echo_model,
            "usage": usage,
            "error_code": None,
        }

    # Chat JSON
    choices = obj.get("choices")
    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
        msg = choices[0].get("message") if isinstance(choices[0].get("message"), dict) else {}
        text = _extract_text_from_chat_content(msg.get("content")).strip()
        echo_model = sanitize_label(obj.get("model"))
        usage = _extract_usage_dict(obj.get("usage"))
        return {
            "ok": True,
            "is_rate_limit": False,
            "status_code": 200,
            "elapsed_ms": elapsed_ms,
            "ttft_ms": elapsed_ms,
            "text": text,
            "echo_model": echo_model,
            "usage": usage,
            "error_code": None,
        }

    return {
        "ok": False,
        "is_rate_limit": False,
        "status_code": 200,
        "elapsed_ms": elapsed_ms,
        "ttft_ms": None,
        "text": "",
        "echo_model": sanitize_label(obj.get("model")),
        "usage": None,
        "error_code": "invalid_body",
    }


# ---------------------------------------------------------------------------
# Transport Layer (No Redirects, Hard Token Caps, Proxy Auto-Fallback)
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
    used_proxy: bool = False


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def is_proxy_reachable(proxy_url: str | None, timeout: float = 1.0) -> bool:
    if not proxy_url:
        return False
    parsed = urlsplit(proxy_url)
    host = parsed.hostname
    port = parsed.port
    if not host or not port:
        return False
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        sock.connect((host, int(port)))
        return True
    except OSError:
        return False
    finally:
        sock.close()


def _build_opener(proxy: str | None) -> urllib.request.OpenerDirector:
    handlers: list[Any] = [
        urllib.request.HTTPSHandler(context=SSL_CTX),
        _NoRedirect(),
    ]
    if proxy:
        handlers.insert(0, urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    else:
        handlers.insert(0, urllib.request.ProxyHandler({}))
    return urllib.request.build_opener(*handlers)


def enforce_payload_token_cap(payload: dict[str, Any], cap: int) -> None:
    """Strictly validate every token limit field in payload against hard cap."""
    found = False
    for key in ("max_output_tokens", "max_completion_tokens", "max_tokens"):
        if key in payload:
            val = payload[key]
            if not isinstance(val, int) or isinstance(val, bool) or val <= 0 or val > cap:
                raise ValueError(f"{key} must be an int in 1..{cap}, got {val!r}")
            found = True
    if not found:
        raise ValueError(f"payload missing explicit token cap (<= {cap})")


class UrllibTransport:
    """Stdlib HTTPS transport with proxy auto-fallback, no redirects, and hard token caps."""

    def __init__(self, proxy: str | None = None) -> None:
        self.proxy = proxy if (proxy and is_proxy_reachable(proxy)) else None

    def _route_order(self, prefer_proxy: bool | None) -> list[str | None]:
        if not self.proxy:
            return [None]
        if prefer_proxy is False:
            return [None, self.proxy]
        return [self.proxy, None]

    def get_json(
        self,
        url: str,
        headers: dict[str, str],
        timeout: float,
        prefer_proxy: bool | None = True,
    ) -> tuple[int, dict[str, Any] | None, str]:
        req_timeout = max(2.0, min(float(timeout), 10.0))
        for pxy in self._route_order(prefer_proxy):
            opener = _build_opener(pxy)
            req = urllib.request.Request(url, method="GET", headers=headers)
            try:
                with opener.open(req, timeout=req_timeout) as resp:
                    code = int(getattr(resp, "status", 200) or 200)
                    raw = resp.read(262_144).decode("utf-8", "replace")
                    return code, _parse_json_object(raw), raw[:512]
            except urllib.error.HTTPError as exc:
                return int(exc.code), None, ""
            except (TimeoutError, socket.timeout, urllib.error.URLError, OSError, HTTPException):
                continue
        return 0, None, ""

    def post_llm(
        self,
        url: str,
        api_key: str,
        payload: dict[str, Any],
        timeout: float,
        *,
        stream: bool = True,
        token_cap: int = HARD_EFFORT_IQ_MAX_TOKENS,
        prefer_proxy: bool | None = True,
        allow_fallback: bool = True,
    ) -> TransportResult:
        enforce_payload_token_cap(payload, token_cap)
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream, application/json" if stream else "application/json",
            "User-Agent": UA,
        }
        routes = self._route_order(prefer_proxy)
        if not allow_fallback:
            routes = routes[:1]

        last_res = TransportResult(status_code=0, error_kind="network")
        for r_idx, pxy in enumerate(routes):
            attempt_timeout = timeout if r_idx == 0 else min(float(timeout), 12.0)
            opener = _build_opener(pxy)
            req = urllib.request.Request(url, data=body, method="POST", headers=headers)
            t0 = time.perf_counter()
            try:
                with opener.open(req, timeout=attempt_timeout) as resp:
                    code = int(getattr(resp, "status", 200) or 200)
                    ctype = (resp.headers.get("content-type") or "").lower()
                    if stream and "text/event-stream" in ctype:
                        events: list[tuple[dict[str, Any], float]] = []
                        for raw_line in resp:
                            now = time.perf_counter()
                            if now - t0 > timeout + 5.0:
                                break
                            line = raw_line.decode("utf-8", "replace").strip()
                            if not line.startswith("data:"):
                                continue
                            data_s = line[5:].strip()
                            if not data_s or data_s == "[DONE]":
                                break
                            obj = _parse_json_object(data_s)
                            if obj is not None:
                                events.append((obj, now))
                        return TransportResult(
                            status_code=code,
                            content_type=ctype,
                            sse_events=events,
                            t0=t0,
                            end_t=time.perf_counter(),
                            used_proxy=bool(pxy),
                        )
                    raw = resp.read(262_144).decode("utf-8", "replace")
                    return TransportResult(
                        status_code=code,
                        content_type=ctype,
                        body_text=raw,
                        t0=t0,
                        end_t=time.perf_counter(),
                        used_proxy=bool(pxy),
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
                    used_proxy=bool(pxy),
                )
            except (TimeoutError, socket.timeout):
                last_res = TransportResult(
                    status_code=0,
                    t0=t0,
                    end_t=time.perf_counter(),
                    error_kind="timeout",
                    used_proxy=bool(pxy),
                )
                continue
            except (urllib.error.URLError, OSError, HTTPException) as exc:
                kind = "timeout" if isinstance(getattr(exc, "reason", None), (TimeoutError, socket.timeout)) else "network"
                last_res = TransportResult(
                    status_code=0,
                    t0=t0,
                    end_t=time.perf_counter(),
                    error_kind=kind,
                    used_proxy=bool(pxy),
                )
                continue
        return last_res


# ---------------------------------------------------------------------------
# Balance & Billing Helpers (New-API + Sub2API, Strictly In-Memory Auth)
# ---------------------------------------------------------------------------

def _build_cookie_header(cookies_json: Any, domain: str) -> str:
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


def read_live_quota_usd(
    *,
    origin: str,
    system_type: str,
    api_key: str,
    user_id: Any,
    access_token: Any,
    cookies_json: Any,
    transport: Any,
    timeout: float,
    quota_per_unit: float = DEFAULT_QUOTA_PER_UNIT,
    preferred_source: str | None = None,
    prefer_proxy: bool | None = True,
) -> dict[str, Any] | None:
    """Read live remaining balance & cumulative used quota in USD quota units (best-effort)."""
    get_fn = getattr(transport, "get_json", None)
    if not callable(get_fn):
        return None
    base = str(origin or "").rstrip("/")
    dom = (urlsplit(base).hostname or "").strip().lower()
    if not base or not dom:
        return None
    qpu = (
        float(quota_per_unit)
        if isinstance(quota_per_unit, (int, float)) and 10_000.0 <= float(quota_per_unit) <= 10_000_000.0
        else DEFAULT_QUOTA_PER_UNIT
    )
    req_timeout = max(2.0, min(float(timeout), 8.0))
    sys_t = str(system_type or "").strip().lower()

    def _call_get(u: str, h: dict[str, str]) -> tuple[int, dict[str, Any] | None, str]:
        try:
            return get_fn(u, h, req_timeout, prefer_proxy=prefer_proxy)
        except TypeError:
            return get_fn(u, h, req_timeout)

    if sys_t == "sub2api":
        tok = CPT.session_token(access_token)
        if not tok:
            return None
        hdrs = {"Authorization": f"Bearer {tok}", "Accept": "application/json", "User-Agent": UA}
        code, obj, _ = _call_get(f"{base}/api/v1/auth/me", hdrs)
        if code != 200 or not isinstance(obj, dict):
            return None
        if obj.get("success") is False or obj.get("code") not in (None, 0, "0", 200, "200"):
            return None
        data = obj.get("data") if isinstance(obj.get("data"), dict) else obj
        bal = _finite_number(data.get("balance"))
        if bal is None:
            return None
        return {"balance_usd": bal, "used_usd": None, "source": "sub2api_auth_me", "group": None}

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
            code, obj, _ = _call_get(f"{base}/api/user/self", hdrs)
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
        code, obj, _ = _call_get(f"{base}/v1/dashboard/billing/usage", hdrs)
        if code == 0:
            network_down = True
            return None
        if code != 200 or not isinstance(obj, dict):
            return None
        tu = _finite_number(obj.get("total_usage"))
        if tu is None or tu < 0:
            return None
        return {"balance_usd": None, "used_usd": tu / 100.0, "source": "billing_usage", "group": None}

    order = [
        ("user_self", _try_user_self),
        ("billing_usage", _try_billing_usage),
    ]
    if preferred_source:
        order = [p for p in order if p[0] == preferred_source]
    for _name, fn in order:
        got = fn()
        if got is not None:
            return got
    return None


def compute_actual_spend_usd(
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
) -> float | None:
    """Compute non-negative actual USD deducted between two same-source quota snapshots."""
    if not isinstance(before, dict) or not isinstance(after, dict):
        return None
    if before.get("source") != after.get("source"):
        return None

    b_bal = _finite_number(before.get("balance_usd"))
    a_bal = _finite_number(after.get("balance_usd"))
    b_used = _finite_number(before.get("used_usd"))
    a_used = _finite_number(after.get("used_usd"))

    bal_diff = max(0.0, b_bal - a_bal) if (b_bal is not None and a_bal is not None and b_bal - a_bal >= -1e-9) else None
    used_diff = max(0.0, a_used - b_used) if (b_used is not None and a_used is not None and a_used - b_used >= -1e-9) else None

    if bal_diff is not None and bal_diff > 0.0:
        return round(bal_diff, 6)
    if used_diff is not None and used_diff > 0.0:
        return round(used_diff, 6)
    if bal_diff is not None:
        return round(bal_diff, 6)
    if used_diff is not None:
        return round(used_diff, 6)
    return None


def lookup_model_pricing_usd(
    raw_dir: Path,
    domain: str,
    model: str,
    preferred_group: str | None = None,
    market_quote: dict[str, Any] | None = None,
    topup_price: float | None = None,
) -> dict[str, Any] | None:
    """Resolve USD quota unit pricing for (domain, model) from raw snapshot or market fallback."""
    p = raw_dir / f"{domain}.json.gz"
    if p.is_file():
        try:
            doc = json.loads(gzip.decompress(p.read_bytes()).decode("utf-8"))
            if isinstance(doc, dict):
                pr = doc.get("pricing")
                st_raw = doc.get("status")
                status_d = (
                    (st_raw.get("data") if isinstance(st_raw.get("data"), dict) else st_raw)
                    if isinstance(st_raw, dict)
                    else {}
                )
                qpu = _finite_number(status_d.get("quota_per_unit"))
                if qpu is None or not (10_000.0 <= qpu <= 10_000_000.0):
                    qpu = DEFAULT_QUOTA_PER_UNIT
                if isinstance(pr, dict) and isinstance(pr.get("data"), list):
                    target_lo = model.strip().lower()
                    matched = None
                    for item in pr["data"]:
                        if not isinstance(item, dict):
                            continue
                        mn = item.get("model_name")
                        if not isinstance(mn, str):
                            continue
                        if mn.strip() == model.strip():
                            matched = item
                            break
                        if matched is None and mn.strip().lower() == target_lo:
                            matched = item
                    if matched is not None:
                        raw_gr = dict(pr.get("group_ratio")) if isinstance(pr.get("group_ratio"), dict) else {}
                        raw_ug = dict(pr.get("usable_group")) if isinstance(pr.get("usable_group"), dict) else {}
                        eg_list = [str(g).strip() for g in (matched.get("enable_groups") or []) if isinstance(g, str) and g.strip()]
                        for g_name in eg_list:
                            if g_name == "default" and "default" not in raw_gr:
                                raw_gr["default"] = 1.0
                            if g_name == "default" and raw_ug and "default" not in raw_ug:
                                raw_ug["default"] = ""
                        grp_pref = (preferred_group or "").strip()
                        if grp_pref and grp_pref in eg_list and grp_pref not in raw_gr:
                            raw_gr[grp_pref] = 1.0
                        quotes, _ = PRICING.normalize_station(
                            domain,
                            {"data": [matched], "group_ratio": raw_gr, "usable_group": raw_ug},
                            status_d,
                        )
                        if quotes:
                            q0 = quotes[0]
                            all_groups = q0.all_groups if isinstance(q0.all_groups, list) else []
                            chosen = None
                            if grp_pref:
                                chosen = next((g for g in all_groups if str(g.get("group") or "").strip() == grp_pref), None)
                            if chosen is None:
                                chosen = next((g for g in all_groups if str(g.get("group") or "").strip() == "default"), None)
                            if chosen is None and all_groups:
                                chosen = all_groups[0]
                            if q0.kind == "call":
                                cu = _finite_number(chosen.get("call_usd") if chosen else q0.call_usd)
                                if cu is not None and cu > 0:
                                    return {"kind": "call", "call_usd": cu, "quota_per_unit": qpu}
                            else:
                                in_u = _finite_number(chosen.get("in_usd") if chosen else q0.input_usd)
                                out_u = _finite_number(chosen.get("out_usd") if chosen else q0.output_usd)
                                if in_u is not None or out_u is not None:
                                    in_u = in_u if (in_u is not None and in_u >= 0) else 0.0
                                    out_u = out_u if (out_u is not None and out_u >= 0) else in_u
                                    if in_u > 0 or out_u > 0:
                                        cache_u = None
                                        if q0.cache_usd is not None and q0.input_usd and q0.input_usd > 0:
                                            cache_u = in_u * (q0.cache_usd / q0.input_usd)
                                        return {
                                            "kind": "token",
                                            "in_usd": in_u,
                                            "out_usd": out_u,
                                            "cache_usd": cache_u,
                                            "quota_per_unit": qpu,
                                        }
        except Exception:
            pass

    # Fallback: market-<slug>.json CNY price / topupPrice
    if isinstance(market_quote, dict) and topup_price is not None and topup_price > 0:
        if market_quote.get("kind") == 1:
            cc = _finite_number(market_quote.get("callCny"))
            if cc is not None and cc > 0:
                return {"kind": "call", "call_usd": cc / topup_price, "quota_per_unit": DEFAULT_QUOTA_PER_UNIT}
        else:
            ic = _finite_number(market_quote.get("inCny"))
            oc = _finite_number(market_quote.get("outCny"))
            if ic is not None and oc is not None and (ic > 0 or oc > 0):
                cc = _finite_number(market_quote.get("cacheCny"))
                return {
                    "kind": "token",
                    "in_usd": ic / topup_price,
                    "out_usd": oc / topup_price,
                    "cache_usd": (cc / topup_price) if (cc is not None and cc >= 0) else None,
                    "quota_per_unit": DEFAULT_QUOTA_PER_UNIT,
                }
    return None


def compute_expected_spend_usd(
    model_pricing: dict[str, Any] | None,
    total_input_tokens: int,
    total_output_tokens: int,
    total_cached_tokens: int,
    calls_200: int,
) -> float | None:
    if not isinstance(model_pricing, dict) or calls_200 <= 0:
        return None
    if model_pricing.get("kind") == "call":
        cu = _finite_number(model_pricing.get("call_usd"))
        return round(cu * calls_200, 6) if (cu is not None and cu > 0) else None
    if model_pricing.get("kind") == "token":
        if total_input_tokens + total_output_tokens <= 0:
            return None
        in_u = _finite_number(model_pricing.get("in_usd")) or 0.0
        out_u = _finite_number(model_pricing.get("out_usd")) or 0.0
        cache_u = _finite_number(model_pricing.get("cache_usd"))
        if cache_u is not None and total_cached_tokens > 0:
            uncached = max(0, total_input_tokens - total_cached_tokens)
            usd = (uncached * in_u + total_cached_tokens * cache_u + total_output_tokens * out_u) / 1_000_000.0
        else:
            usd = (total_input_tokens * in_u + total_output_tokens * out_u) / 1_000_000.0
        return round(usd, 6) if usd > 0 else None
    return None


def evaluate_billing(
    *,
    before_quota: dict[str, Any] | None,
    after_quota: dict[str, Any] | None,
    expected_spend_usd: float | None,
    calls_200: int,
    had_http_error: bool,
    total_input_tokens: int,
    total_output_tokens: int,
    total_cached_tokens: int,
) -> dict[str, Any]:
    actual_spend = compute_actual_spend_usd(before_quota, after_quota)
    bal_before = _finite_number(before_quota.get("balance_usd")) if isinstance(before_quota, dict) else None
    bal_after = _finite_number(after_quota.get("balance_usd")) if isinstance(after_quota, dict) else None

    ratio: float | None = None
    consistent: bool | None = None
    if (
        actual_spend is not None
        and expected_spend_usd is not None
        and expected_spend_usd >= BILLING_EXPECTED_MIN_USD
    ):
        ratio = round(actual_spend / expected_spend_usd, 2)
        consistent = ratio <= BILLING_CONSISTENT_MAX_RATIO

    error_charged: bool | None = None
    if calls_200 == 0 and had_http_error and actual_spend is not None:
        error_charged = actual_spend >= ERROR_CHARGED_THRESHOLD_USD

    return {
        "balBeforeUsd": round(bal_before, 4) if bal_before is not None else None,
        "balAfterUsd": round(bal_after, 4) if bal_after is not None else None,
        "actualSpendUsd": actual_spend,
        "expectedSpendUsd": expected_spend_usd,
        "actualBillingRatio": ratio,
        "billingConsistent": consistent,
        "errorCharged": error_charged,
        "billingSource": before_quota.get("source") if isinstance(before_quota, dict) else None,
        "totalInputTokens": int(total_input_tokens),
        "totalOutputTokens": int(total_output_tokens),
        "totalCachedTokens": int(total_cached_tokens),
    }


# ---------------------------------------------------------------------------
# Vault DB & Snapshot Candidate Loader (Strictly Read-Only & Lock-Free)
# ---------------------------------------------------------------------------

@contextmanager
def open_vault_readonly(vault_db: Path):
    """Open relay-vault-live.db strictly read-only & lock-free, with temp-copy fallback."""
    resolved = vault_db.resolve()
    uri = f"file:{resolved.as_posix()}?mode=ro&immutable=1"
    conn: sqlite3.Connection | None = None
    tmp_dir: tempfile.TemporaryDirectory[str] | None = None
    try:
        try:
            conn = sqlite3.connect(uri, uri=True, timeout=15.0)
            conn.row_factory = sqlite3.Row
            conn.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone()
        except sqlite3.Error:
            if conn is not None:
                conn.close()
                conn = None
            tmp_dir = tempfile.TemporaryDirectory(prefix="vault_ro_")
            dst = Path(tmp_dir.name) / resolved.name
            shutil.copy2(resolved, dst)
            for suf in ("-wal", "-shm"):
                side = Path(str(resolved) + suf)
                if side.is_file():
                    try:
                        shutil.copy2(side, Path(str(dst) + suf))
                    except OSError:
                        pass
            conn = sqlite3.connect(f"file:{dst.as_posix()}?mode=ro&immutable=1", uri=True, timeout=15.0)
            conn.row_factory = sqlite3.Row
        yield conn
    finally:
        if conn is not None:
            conn.close()
        if tmp_dir is not None:
            tmp_dir.cleanup()


def parse_vault_balance_usd(
    system_type: str,
    raw_quota_info: Any,
    quota_per_unit: float = DEFAULT_QUOTA_PER_UNIT,
) -> tuple[float | None, str | None]:
    """Parse USD balance and optional group name from vault quota_info JSON."""
    if raw_quota_info is None:
        return None, None
    if isinstance(raw_quota_info, str):
        try:
            q = json.loads(raw_quota_info)
        except Exception:
            return None, None
    else:
        q = raw_quota_info
    qpu = (
        float(quota_per_unit)
        if isinstance(quota_per_unit, (int, float)) and 10_000.0 <= float(quota_per_unit) <= 10_000_000.0
        else DEFAULT_QUOTA_PER_UNIT
    )
    if isinstance(q, bool):
        return None, None
    if isinstance(q, (int, float)) and math.isfinite(q):
        val = float(q)
        return (val if system_type == "sub2api" else val / qpu), None
    if not isinstance(q, dict):
        return None, None
    grp = q.get("group").strip() if isinstance(q.get("group"), str) and q.get("group").strip() else None
    if system_type == "sub2api":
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


def _load_market_map(
    snap_dir: Path,
    filename: str,
    idx_to_domain: dict[int, str],
) -> dict[str, dict[str, Any]]:
    p = snap_dir / filename
    if not p.is_file():
        return {}
    doc = json.loads(p.read_text(encoding="utf-8"))
    rows = doc.get("rows") if isinstance(doc, dict) else None
    if not isinstance(rows, list):
        return {}
    by_dom: dict[str, dict[str, Any]] = {}
    for t in rows:
        if not isinstance(t, list) or len(t) < 12:
            continue
        dom = idx_to_domain.get(t[0])
        if not dom:
            continue
        in_cny = _finite_number(t[5])
        out_cny = _finite_number(t[6])
        cache_cny = _finite_number(t[7])
        call_cny = _finite_number(t[8])
        prev = by_dom.get(dom)
        # Prefer token billing (kind==0) with lowest non-null inCny
        is_tok = (t[4] == 0)
        prev_tok = (prev["kind"] == 0) if prev else False
        if prev is None or (is_tok and not prev_tok) or (
            is_tok == prev_tok and in_cny is not None and (prev["inCny"] is None or in_cny < prev["inCny"])
        ):
            by_dom[dom] = {
                "group": str(t[1] or ""),
                "ratio": _finite_number(t[2]),
                "lane": t[3],
                "kind": t[4],
                "inCny": in_cny,
                "outCny": out_cny,
                "cacheCny": cache_cny,
                "callCny": call_cny,
            }
    return by_dom


def _load_evidence_raw_models(snap_dir: Path, filename: str) -> dict[str, str]:
    p = snap_dir / filename
    if not p.is_file():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(doc, dict):
        return {}
    out: dict[str, str] = {}
    for dom, val in doc.items():
        if isinstance(val, list) and val and isinstance(val[0], str):
            lbl = sanitize_label(val[0])
            if lbl:
                out[str(dom).strip().lower()] = lbl
    return out


def _collect_candidate_secrets(cand: dict[str, Any]) -> list[str]:
    """Gather all sensitive credential strings in memory strictly for leak assertions."""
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
        parsed = cj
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


def load_candidates(
    *,
    vault_db: Path = DEFAULT_VAULT_DB,
    snap_dir: Path = SNAP_DIR,
    raw_dir: Path = RAW_DIR,
    max_stations: int = 80,
    skip_domains: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Join stations.json + market-gpt-6.3-astra.json + market-gpt-6-astra.json with funded vault accounts.

    Sort priority: gpt-6.3-astra first -> trafficRank ASC -> bal DESC -> score DESC.
    """
    st_path = snap_dir / "stations.json"
    st_doc = json.loads(st_path.read_text(encoding="utf-8"))
    st_rows = st_doc.get("rows") if isinstance(st_doc, dict) else []

    idx_to_dom: dict[int, str] = {}
    dom_info: dict[str, dict[str, Any]] = {}
    for i, r in enumerate(st_rows):
        if not isinstance(r, list) or len(r) < 18:
            continue
        dom = str(r[0] or "").strip().lower()
        if not dom:
            continue
        idx_to_dom[i] = dom
        tr_raw = _finite_number(r[12])
        traffic_rank = int(tr_raw) if (tr_raw is not None and tr_raw > 0) else None
        dom_info[dom] = {
            "domain": dom,
            "score": float(_finite_number(r[3]) or 0.0),
            "status": str(r[5] or "").strip().lower(),
            "trafficRank": traffic_rank,
            "topupPrice": _finite_number(r[17]),
        }

    m63 = _load_market_map(snap_dir, "market-gpt-6.3-astra.json", idx_to_dom)
    m6 = _load_market_map(snap_dir, "market-gpt-6-astra.json", idx_to_dom)
    ev63 = _load_evidence_raw_models(snap_dir, "evidence-m-gpt-6.3-astra.json")
    ev6 = _load_evidence_raw_models(snap_dir, "evidence-m-gpt-6-astra.json")

    with open_vault_readonly(vault_db) as conn:
        col_names = {r[1] for r in conn.execute("PRAGMA table_info(stations)").fetchall()}
        select_cols = ["domain", "origin", "system_type", "api_key", "quota_info"]
        for opt_col in ("user_id", "access_token", "cookies_json"):
            if opt_col in col_names:
                select_cols.append(opt_col)
        sql = (
            f"SELECT {', '.join(select_cols)} FROM stations "
            "WHERE status='LOGGED_IN' AND api_key IS NOT NULL AND length(trim(api_key)) >= 8 "
            "AND quota_info IS NOT NULL AND length(trim(quota_info)) > 0"
        )
        vrows = conn.execute(sql).fetchall()

    skip = {d.strip().lower() for d in (skip_domains or set()) if d}
    cands: list[dict[str, Any]] = []
    for r in vrows:
        dom = str(r["domain"] or "").strip().lower()
        if not dom or dom == "agentied.top" or dom in skip or not CPT.valid_host(dom):
            continue
        st = dom_info.get(dom)
        if not st or st["status"] not in ("active", "gateway"):
            continue
        has63 = dom in m63
        has6 = dom in m6
        if not (has63 or has6):
            continue

        sys_t = str(r["system_type"] or "new-api").strip().lower() or "new-api"
        bal_usd, q_grp = parse_vault_balance_usd(sys_t, r["quota_info"], DEFAULT_QUOTA_PER_UNIT)
        if bal_usd is None or not (MIN_BALANCE_USD <= bal_usd <= MAX_BALANCE_USD):
            continue

        raw_origin = str(r["origin"] or "").strip().rstrip("/")
        if raw_origin.startswith(("https://", "http://")) and (urlsplit(raw_origin).hostname or "").lower() == dom:
            origin = raw_origin
        else:
            origin = f"https://{dom}"

        # Build prioritized fallback model list (deduped)
        model_chain: list[str] = []
        raw_m63 = ev63.get(dom)
        raw_m6 = ev6.get(dom)
        for m_cand in (raw_m63 if has63 else None, "gpt-6.3-astra", raw_m6 if has6 else None, "gpt-6-astra", "gpt-6.2-astra"):
            if m_cand and m_cand not in model_chain:
                model_chain.append(m_cand)

        row_keys = set(r.keys())
        cands.append(
            {
                "domain": dom,
                "origin": origin,
                "system_type": sys_t,
                "api_key": str(r["api_key"]).strip(),
                "user_id": r["user_id"] if "user_id" in row_keys else None,
                "access_token": r["access_token"] if "access_token" in row_keys else None,
                "cookies_json": r["cookies_json"] if "cookies_json" in row_keys else None,
                "balance_usd": round(bal_usd, 6),
                "user_group": q_grp or "default",
                "has_63": has63,
                "has_6": has6,
                "trafficRank": st["trafficRank"],
                "score": st["score"],
                "topupPrice": st["topupPrice"],
                "market_quote_63": m63.get(dom),
                "market_quote_6": m6.get(dom),
                "model_chain": model_chain[:4],
                "raw_dir": raw_dir,
            }
        )

    cands.sort(
        key=lambda c: (
            0 if c["has_63"] else 1,
            c["trafficRank"] if c["trafficRank"] is not None else 999_999_999,
            -float(c["balance_usd"]),
            -float(c["score"]),
            c["domain"],
        )
    )
    return cands[: max(1, int(max_stations))]


# ---------------------------------------------------------------------------
# Per-Station 4-Stage Automated Stress & Anti-Downgrade Suite
# ---------------------------------------------------------------------------

def _call_model_endpoint(
    *,
    transport: Any,
    origin: str,
    api_key: str,
    model: str,
    prompt: str,
    protocol: str,
    effort: str | None,
    max_tokens: int,
    token_cap: int,
    timeout: float,
    stream: bool = True,
    prefer_proxy: bool | None = True,
    allow_fallback: bool = True,
    include_stream_options: bool = True,
) -> tuple[dict[str, Any], TransportResult]:
    """Call either /v1/responses or /v1/chat/completions with clean parameter compatibility fallbacks."""
    if protocol == "responses":
        url = f"{origin}/v1/responses"
        payload: dict[str, Any] = {
            "model": model,
            "input": prompt,
            "max_output_tokens": max_tokens,
            "stream": stream,
        }
        if effort:
            payload["reasoning"] = {"effort": effort}
        res = transport.post_llm(
            url,
            api_key,
            payload,
            timeout=timeout,
            stream=stream,
            token_cap=token_cap,
            prefer_proxy=prefer_proxy,
            allow_fallback=allow_fallback,
        )
        # Some relays reject stream=True on /v1/responses (or require stream=True)
        if res.status_code == 400 and stream and re.search(r"stream.*not\s+supported|stream.*false", res.body_text, re.I):
            payload["stream"] = False
            res = transport.post_llm(
                url,
                api_key,
                payload,
                timeout=timeout,
                stream=False,
                token_cap=token_cap,
                prefer_proxy=res.used_proxy,
                allow_fallback=False,
            )
        return parse_llm_response(res), res

    # /v1/chat/completions
    url = f"{origin}/v1/chat/completions"
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": stream,
    }
    if token_cap == HARD_EFFORT_IQ_MAX_TOKENS:
        payload["max_completion_tokens"] = max_tokens
    else:
        payload["max_tokens"] = max_tokens
    if effort:
        payload["reasoning_effort"] = effort
    if stream and include_stream_options:
        payload["stream_options"] = {"include_usage": True}

    res = transport.post_llm(
        url,
        api_key,
        payload,
        timeout=timeout,
        stream=stream,
        token_cap=token_cap,
        prefer_proxy=prefer_proxy,
        allow_fallback=allow_fallback,
    )
    # Parameter compatibility retry on HTTP 400 (stream_options / reasoning_effort / max_completion_tokens)
    if res.status_code == 400 and not _MODEL_NOT_FOUND_RE.search(res.body_text) and not _AUTH_OR_QUOTA_ERR_RE.search(res.body_text):
        retry_payload = dict(payload)
        changed = False
        if "stream_options" in retry_payload and re.search(r"stream_options", res.body_text, re.I):
            retry_payload.pop("stream_options", None)
            changed = True
        if "reasoning_effort" in retry_payload and re.search(r"reasoning_effort", res.body_text, re.I):
            retry_payload.pop("reasoning_effort", None)
            changed = True
        if "max_completion_tokens" in retry_payload and re.search(r"max_completion_tokens", res.body_text, re.I):
            retry_payload.pop("max_completion_tokens", None)
            retry_payload["max_tokens"] = max_tokens
            changed = True
        elif "max_tokens" in retry_payload and re.search(r"max_completion_tokens|unsupported.*max_tokens", res.body_text, re.I):
            retry_payload.pop("max_tokens", None)
            retry_payload["max_completion_tokens"] = max_tokens
            changed = True
        if changed:
            res = transport.post_llm(
                url,
                api_key,
                retry_payload,
                timeout=timeout,
                stream=stream,
                token_cap=token_cap,
                prefer_proxy=res.used_proxy,
                allow_fallback=False,
            )
    return parse_llm_response(res), res


def _is_model_fallback_eligible(res: TransportResult) -> bool:
    if res.status_code == 404:
        return True
    if res.status_code in (400, 403, 503) and _MODEL_NOT_FOUND_RE.search(res.body_text):
        return True
    if res.status_code == 200 and _MODEL_NOT_FOUND_RE.search(res.body_text):
        return True
    return False


def _is_responses_fallback_to_chat(res: TransportResult) -> bool:
    if res.status_code in (404, 405, 501):
        return True
    if res.status_code == 200 and (
        "text/html" in (res.content_type or "").lower()
        or (res.body_text or "").lstrip().lower().startswith(("<!doctype", "<html"))
    ):
        return True
    if res.status_code in (400, 500, 502) and _ENDPOINT_UNSUPPORTED_RE.search(res.body_text):
        return True
    return False


def _run_stress_wave(
    *,
    n: int,
    transport: Any,
    origin: str,
    api_key: str,
    model: str,
    protocol: str,
    timeout: float,
    prefer_proxy: bool,
) -> tuple[dict[str, Any], list[dict[str, int | None]]]:
    """Execute one parallel streaming stress wave of size n."""
    t_wave0 = time.perf_counter()

    def _one(_idx: int) -> dict[str, Any]:
        parsed, _raw = _call_model_endpoint(
            transport=transport,
            origin=origin,
            api_key=api_key,
            model=model,
            prompt=STRESS_PROMPT,
            protocol=protocol,
            effort="low" if protocol == "responses" else None,
            max_tokens=HARD_STRESS_MAX_TOKENS,
            token_cap=HARD_STRESS_MAX_TOKENS,
            timeout=timeout,
            stream=True,
            prefer_proxy=prefer_proxy,
            allow_fallback=False,
        )
        return parsed

    with concurrent.futures.ThreadPoolExecutor(max_workers=n) as ex:
        futs = [ex.submit(_one, i) for i in range(n)]
        results = [f.result() for f in futs]

    wall_ms = max(1, int(round((time.perf_counter() - t_wave0) * 1000)))
    ok_cnt = 0
    rate429_cnt = 0
    err_cnt = 0
    latencies: list[int] = []
    ttfts: list[int] = []
    in_toks = 0
    out_toks = 0
    tot_toks = 0
    usages_collected: list[dict[str, int | None]] = []
    est_prompt = max(1, int(round(len(STRESS_PROMPT) / 4.0)))

    for r in results:
        if r.get("ok"):
            ok_cnt += 1
            latencies.append(int(r["elapsed_ms"]))
            if r.get("ttft_ms") is not None:
                ttfts.append(int(r["ttft_ms"]))
            u = r.get("usage")
            if isinstance(u, dict) and (u.get("total_tokens") or 0) > 0:
                usages_collected.append(u)
                in_toks += int(u.get("input_tokens") or 0)
                out_toks += int(u.get("output_tokens") or 0)
                tot_toks += int(u.get("total_tokens") or 0)
            else:
                # Fallback token accounting only when upstream omits SSE usage
                est_out = max(1, int(round(len(str(r.get("text") or "")) / 4.0)))
                in_toks += est_prompt
                out_toks += est_out
                tot_toks += est_prompt + est_out
        elif r.get("is_rate_limit") or r.get("status_code") == 429 or r.get("error_code") == "http_429":
            rate429_cnt += 1
        else:
            err_cnt += 1

    wall_sec = wall_ms / 1000.0
    agg_tps = round(out_toks / wall_sec, 1) if (ok_cnt > 0 and out_toks > 0) else 0.0
    measured_tpm = int(round((tot_toks / wall_sec) * 60.0)) if (ok_cnt > 0 and tot_toks > 0) else 0

    wave_rec = {
        "n": n,
        "ok": ok_cnt,
        "rate429": rate429_cnt,
        "err": err_cnt,
        "wallMs": wall_ms,
        "p50Ms": percentile_int(latencies, 50.0),
        "p95Ms": percentile_int(latencies, 95.0),
        "ttftP50Ms": percentile_int(ttfts, 50.0),
        "inputTokens": in_toks,
        "outputTokens": out_toks,
        "totalTokens": tot_toks,
        "aggTps": agg_tps,
        "measuredTpm": measured_tpm,
    }
    return wave_rec, usages_collected


def summarize_stress_waves(waves: list[dict[str, Any]]) -> dict[str, Any]:
    """Summarize stepped concurrency waves into peak passing concurrency, 429 breakpoint & TPM."""
    if not waves:
        return {
            "maxConcurrencyTested": 0,
            "maxConcurrencyPassed": 0,
            "rateLimit429At": None,
            "measuredTpm": None,
            "measuredAggTps": None,
            "p50Ms": None,
            "p95Ms": None,
            "ttftP50Ms": None,
            "waves": [],
        }

    max_tested = max(int(w["n"]) for w in waves)
    passing = [
        w for w in waves
        if int(w["n"]) > 0 and (int(w["ok"]) / int(w["n"])) >= 0.85 and int(w["rate429"]) == 0
    ]
    rl_waves = [int(w["n"]) for w in waves if int(w["rate429"]) > 0]
    rl_at = min(rl_waves) if rl_waves else None

    if passing:
        highest_pass = max(passing, key=lambda w: int(w["n"]))
        max_passed = int(highest_pass["n"])
        measured_tpm = max(int(w["measuredTpm"]) for w in passing)
        measured_agg_tps = max(float(w["aggTps"]) for w in passing)
        p50_ms = highest_pass["p50Ms"]
        p95_ms = highest_pass["p95Ms"]
        ttft_p50_ms = highest_pass["ttftP50Ms"]
    else:
        max_passed = 0
        measured_tpm = None
        measured_agg_tps = None
        p50_ms = None
        p95_ms = None
        ttft_p50_ms = None

    return {
        "maxConcurrencyTested": max_tested,
        "maxConcurrencyPassed": max_passed,
        "rateLimit429At": rl_at,
        "measuredTpm": measured_tpm,
        "measuredAggTps": measured_agg_tps,
        "p50Ms": p50_ms,
        "p95Ms": p95_ms,
        "ttftP50Ms": ttft_p50_ms,
        "waves": waves,
    }


def probe_station(
    cand: dict[str, Any],
    transport: Any,
    *,
    timeout: float = 25.0,
    billing_pause: float = DEFAULT_BILLING_PAUSE_SEC,
    wave_cooldown: float = WAVE_COOLDOWN_SEC,
    now_fn: Callable[[], datetime] | None = None,
    quota_reader: Callable[..., dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    """Execute full 4-stage Enterprise GPT Anti-Downgrade + Stress + Billing verification."""
    dom = str(cand["domain"]).strip().lower()
    origin = str(cand["origin"]).rstrip("/")
    api_key = str(cand["api_key"]).strip()
    sys_t = str(cand.get("system_type") or "new-api").strip().lower()
    raw_dir = cand.get("raw_dir") if isinstance(cand.get("raw_dir"), Path) else RAW_DIR
    model_chain = list(cand.get("model_chain") or ["gpt-6.3-astra", "gpt-6-astra", "gpt-6.2-astra"])

    # Determine quota_per_unit & initial pricing from raw snapshot if available
    init_pricing = lookup_model_pricing_usd(
        raw_dir,
        dom,
        model_chain[0],
        cand.get("user_group"),
        cand.get("market_quote_63") or cand.get("market_quote_6"),
        cand.get("topupPrice"),
    )
    qpu = float(init_pricing["quota_per_unit"]) if (init_pricing and init_pricing.get("quota_per_unit")) else DEFAULT_QUOTA_PER_UNIT

    def _read_q(preferred_source: str | None = None, prefer_proxy: bool | None = True) -> dict[str, Any] | None:
        if quota_reader is not None:
            return quota_reader(cand, preferred_source=preferred_source)
        return read_live_quota_usd(
            origin=origin,
            system_type=sys_t,
            api_key=api_key,
            user_id=cand.get("user_id"),
            access_token=cand.get("access_token"),
            cookies_json=cand.get("cookies_json"),
            transport=transport,
            timeout=timeout,
            quota_per_unit=qpu,
            preferred_source=preferred_source,
            prefer_proxy=prefer_proxy,
        )

    # ---------------- Stage 1 · Live Balance Before ----------------
    before_quota = _read_q()
    effective_bal = float(cand.get("balance_usd") or 0.0)
    live_group = str(cand.get("user_group") or "default")
    if isinstance(before_quota, dict):
        lb = _finite_number(before_quota.get("balance_usd"))
        if lb is not None:
            effective_bal = lb
        if isinstance(before_quota.get("group"), str) and before_quota["group"].strip():
            live_group = before_quota["group"].strip()

    now = (now_fn() if now_fn else datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)
    probed_at = now.isoformat().replace("+00:00", "Z")

    # Enforce live zero-cash floor if live balance dropped below $0.05
    if effective_bal < MIN_BALANCE_USD:
        rec = {
            "domain": dom,
            "probedAt": probed_at,
            "systemType": sanitize_label(sys_t) or "new-api",
            "trafficRank": cand.get("trafficRank"),
            "score": round(float(cand.get("score") or 0.0), 1),
            "testedModel": sanitize_label(model_chain[0]),
            "echoModel": None,
            "protocol": None,
            "antiDowngrade": {
                "status": "error",
                "modelMismatch": False,
                "rtLow": None,
                "rtHigh": None,
                "effortDelta": None,
                "ttftLowMs": None,
                "ttftHighMs": None,
                "iqPassed": 0,
                "iqTotal": 2,
                "iqQ1Ok": None,
                "iqQ2Ok": None,
                "errorCode": "insufficient_balance",
            },
            "stress": summarize_stress_waves([]),
            "billing": evaluate_billing(
                before_quota=before_quota,
                after_quota=before_quota,
                expected_spend_usd=None,
                calls_200=0,
                had_http_error=False,
                total_input_tokens=0,
                total_output_tokens=0,
                total_cached_tokens=0,
            ),
            "source": SOURCE_TAG,
        }
        CPT.checked_json(rec, secrets=_collect_candidate_secrets(cand))
        return rec

    # Usage accumulators across all calls
    total_in = 0
    total_out = 0
    total_cached = 0
    calls_200 = 0
    had_http_error = False

    def _acc_usage(u: dict[str, int | None] | None) -> None:
        nonlocal total_in, total_out, total_cached
        if not isinstance(u, dict):
            return
        total_in += int(u.get("input_tokens") or 0)
        total_out += int(u.get("output_tokens") or 0)
        total_cached += int(u.get("cached_tokens") or 0)

    # ---------------- Stage 2 · GPT Anti-Downgrade Suite ----------------
    tested_model: str = model_chain[0]
    chosen_protocol: str | None = None
    working_proxy: bool = bool(getattr(transport, "proxy", None))
    low_parsed: dict[str, Any] | None = None
    last_error_code: str | None = None
    echo_model: str | None = None

    # 2A-low: Resolve working (model, protocol) with effort=low
    for m_idx, m_try in enumerate(model_chain):
        tested_model = m_try
        p_resp, raw_resp = _call_model_endpoint(
            transport=transport,
            origin=origin,
            api_key=api_key,
            model=m_try,
            prompt=EFFORT_DEDUCTION_PROMPT,
            protocol="responses",
            effort="low",
            max_tokens=HARD_EFFORT_IQ_MAX_TOKENS,
            token_cap=HARD_EFFORT_IQ_MAX_TOKENS,
            timeout=timeout,
            stream=True,
            prefer_proxy=working_proxy if m_idx > 0 else True,
        )
        if raw_resp.status_code >= 400:
            had_http_error = True
        if p_resp["ok"]:
            chosen_protocol = "responses"
            working_proxy = raw_resp.used_proxy
            low_parsed = p_resp
            break

        last_error_code = p_resp["error_code"]
        # Fall back to /v1/chat/completions if /v1/responses endpoint is not supported (404/405/501)
        if _is_responses_fallback_to_chat(raw_resp):
            p_chat, raw_chat = _call_model_endpoint(
                transport=transport,
                origin=origin,
                api_key=api_key,
                model=m_try,
                prompt=EFFORT_DEDUCTION_PROMPT,
                protocol="chat",
                effort="low",
                max_tokens=HARD_EFFORT_IQ_MAX_TOKENS,
                token_cap=HARD_EFFORT_IQ_MAX_TOKENS,
                timeout=timeout,
                stream=True,
                prefer_proxy=raw_resp.used_proxy,
            )
            if raw_chat.status_code >= 400:
                had_http_error = True
            if p_chat["ok"]:
                chosen_protocol = "chat"
                working_proxy = raw_chat.used_proxy
                low_parsed = p_chat
                break
            last_error_code = p_chat["error_code"]
            if _is_model_fallback_eligible(raw_chat) and m_idx + 1 < len(model_chain):
                continue
            break

        if _is_model_fallback_eligible(raw_resp) and m_idx + 1 < len(model_chain):
            continue
        break

    rt_low: int | None = None
    rt_high: int | None = None
    ttft_low_ms: int | None = None
    ttft_high_ms: int | None = None
    iq_q1_ok: bool | None = None
    iq_q2_ok: bool | None = None
    iq_passed = 0
    iq_valid_replies = 0
    waves_out: list[dict[str, Any]] = []

    if low_parsed is not None and chosen_protocol is not None:
        calls_200 += 1
        _acc_usage(low_parsed.get("usage"))
        echo_model = low_parsed.get("echo_model") or echo_model
        ttft_low_ms = low_parsed.get("ttft_ms")
        if isinstance(low_parsed.get("usage"), dict):
            rt_low = low_parsed["usage"].get("reasoning_tokens")

        # 2A-high: effort=high
        p_high, raw_high = _call_model_endpoint(
            transport=transport,
            origin=origin,
            api_key=api_key,
            model=tested_model,
            prompt=EFFORT_DEDUCTION_PROMPT,
            protocol=chosen_protocol,
            effort="high",
            max_tokens=HARD_EFFORT_IQ_MAX_TOKENS,
            token_cap=HARD_EFFORT_IQ_MAX_TOKENS,
            timeout=timeout,
            stream=True,
            prefer_proxy=working_proxy,
            allow_fallback=False,
        )
        if raw_high.status_code >= 400:
            had_http_error = True
        if p_high["ok"]:
            calls_200 += 1
            _acc_usage(p_high.get("usage"))
            echo_model = echo_model or p_high.get("echo_model")
            ttft_high_ms = p_high.get("ttft_ms")
            if isinstance(p_high.get("usage"), dict):
                rt_high = p_high["usage"].get("reasoning_tokens")

        # 2B: Deterministic Code-Tracing (Q1) + Modular Math (Q2)
        for q_key, q_prompt, q_expected in (
            ("q1", IQ_Q1_PROMPT, IQ_Q1_EXPECTED),
            ("q2", IQ_Q2_PROMPT, IQ_Q2_EXPECTED),
        ):
            p_iq, raw_iq = _call_model_endpoint(
                transport=transport,
                origin=origin,
                api_key=api_key,
                model=tested_model,
                prompt=q_prompt,
                protocol=chosen_protocol,
                effort="low" if chosen_protocol == "responses" else None,
                max_tokens=HARD_EFFORT_IQ_MAX_TOKENS,
                token_cap=HARD_EFFORT_IQ_MAX_TOKENS,
                timeout=timeout,
                stream=True,
                prefer_proxy=working_proxy,
                allow_fallback=False,
            )
            if raw_iq.status_code >= 400:
                had_http_error = True
            if p_iq["ok"]:
                calls_200 += 1
                _acc_usage(p_iq.get("usage"))
                echo_model = echo_model or p_iq.get("echo_model")
                reply_txt = str(p_iq.get("text") or "").strip()
                if reply_txt:
                    iq_valid_replies += 1
                    passed = verify_exact_int_answer(reply_txt, q_expected)
                    if passed:
                        iq_passed += 1
                    if q_key == "q1":
                        iq_q1_ok = passed
                    else:
                        iq_q2_ok = passed

        # ---------------- Stage 3 · Stepped Concurrency & Real TPM Stress Test ----------------
        # Wave 1: n=3
        w1, u1 = _run_stress_wave(
            n=3,
            transport=transport,
            origin=origin,
            api_key=api_key,
            model=tested_model,
            protocol=chosen_protocol,
            timeout=timeout,
            prefer_proxy=working_proxy,
        )
        waves_out.append(w1)
        calls_200 += int(w1["ok"])
        for u in u1:
            _acc_usage(u)

        # Wave 2: n=8 ONLY if Wave 1 ok == 3 (100%) AND bal >= $0.10
        if int(w1["ok"]) == 3 and effective_bal >= WAVE2_MIN_BALANCE_USD:
            if wave_cooldown > 0:
                time.sleep(wave_cooldown)
            w2, u2 = _run_stress_wave(
                n=8,
                transport=transport,
                origin=origin,
                api_key=api_key,
                model=tested_model,
                protocol=chosen_protocol,
                timeout=timeout,
                prefer_proxy=working_proxy,
            )
            waves_out.append(w2)
            calls_200 += int(w2["ok"])
            for u in u2:
                _acc_usage(u)

            # Wave 3: n=15 ONLY if Wave 2 ok >= 7 (>= 87.5%) AND bal >= $0.25
            if int(w2["ok"]) >= 7 and effective_bal >= WAVE3_MIN_BALANCE_USD:
                if wave_cooldown > 0:
                    time.sleep(wave_cooldown)
                w3, u3 = _run_stress_wave(
                    n=15,
                    transport=transport,
                    origin=origin,
                    api_key=api_key,
                    model=tested_model,
                    protocol=chosen_protocol,
                    timeout=timeout,
                    prefer_proxy=working_proxy,
                )
                waves_out.append(w3)
                calls_200 += int(w3["ok"])
                for u in u3:
                    _acc_usage(u)

    # ---------------- Stage 4 · Live Balance After & Billing Ratio ----------------
    after_quota: dict[str, Any] | None = None
    if before_quota is not None and (calls_200 > 0 or had_http_error):
        if billing_pause > 0:
            time.sleep(billing_pause)
        after_quota = _read_q(preferred_source=before_quota.get("source"), prefer_proxy=working_proxy)

    final_pricing = lookup_model_pricing_usd(
        raw_dir,
        dom,
        tested_model,
        live_group,
        cand.get("market_quote_63") if "6.3" in tested_model else (cand.get("market_quote_6") or cand.get("market_quote_63")),
        cand.get("topupPrice"),
    )
    expected_spend = compute_expected_spend_usd(final_pricing, total_in, total_out, total_cached, calls_200)

    ad = evaluate_anti_downgrade(
        tested_model=tested_model,
        echo_model=echo_model,
        rt_low=rt_low,
        rt_high=rt_high,
        iq_passed=iq_passed,
        iq_total=2,
        iq_valid_replies=iq_valid_replies,
        any_http_200=(low_parsed is not None),
        error_code=last_error_code,
    )
    ad["ttftLowMs"] = ttft_low_ms
    ad["ttftHighMs"] = ttft_high_ms
    ad["iqQ1Ok"] = iq_q1_ok
    ad["iqQ2Ok"] = iq_q2_ok

    record: dict[str, Any] = {
        "domain": dom,
        "probedAt": probed_at,
        "systemType": sanitize_label(sys_t) or "new-api",
        "trafficRank": cand.get("trafficRank"),
        "score": round(float(cand.get("score") or 0.0), 1),
        "testedModel": sanitize_label(tested_model),
        "echoModel": sanitize_label(echo_model),
        "protocol": chosen_protocol,
        "antiDowngrade": ad,
        "stress": summarize_stress_waves(waves_out),
        "billing": evaluate_billing(
            before_quota=before_quota,
            after_quota=after_quota,
            expected_spend_usd=expected_spend,
            calls_200=calls_200,
            had_http_error=had_http_error,
            total_input_tokens=total_in,
            total_output_tokens=total_out,
            total_cached_tokens=total_cached,
        ),
        "source": SOURCE_TAG,
    }
    CPT.checked_json(record, secrets=_collect_candidate_secrets(cand))
    return record


# ---------------------------------------------------------------------------
# Output Document Builder & Sanitized Atomic Writer
# ---------------------------------------------------------------------------

def build_output_document(
    by_domain: dict[str, dict[str, Any]],
    *,
    config_meta: dict[str, Any] | None = None,
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    ordered = {k: by_domain[k] for k in sorted(by_domain)}
    vals = list(ordered.values())
    now = (now_fn() if now_fn else datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)

    def _ad(v: dict[str, Any]) -> dict[str, Any]:
        return v.get("antiDowngrade") if isinstance(v.get("antiDowngrade"), dict) else {}

    def _st(v: dict[str, Any]) -> dict[str, Any]:
        return v.get("stress") if isinstance(v.get("stress"), dict) else {}

    def _bl(v: dict[str, Any]) -> dict[str, Any]:
        return v.get("billing") if isinstance(v.get("billing"), dict) else {}

    tpm_ranked = sorted(
        [
            {
                "domain": v["domain"],
                "testedModel": v.get("testedModel"),
                "measuredTpm": int(_st(v)["measuredTpm"]),
                "measuredAggTps": _st(v).get("measuredAggTps"),
                "maxConcurrencyPassed": int(_st(v).get("maxConcurrencyPassed") or 0),
                "p50Ms": _st(v).get("p50Ms"),
                "antiDowngradeStatus": _ad(v).get("status"),
            }
            for v in vals
            if isinstance(_st(v).get("measuredTpm"), (int, float)) and _st(v)["measuredTpm"] > 0
        ],
        key=lambda x: (-x["measuredTpm"], x["domain"]),
    )

    stats = {
        "probed": len(ordered),
        "http200Stations": sum(1 for v in vals if v.get("protocol") is not None),
        "antiDowngradePass": sum(1 for v in vals if _ad(v).get("status") == "pass"),
        "antiDowngradeSuspect": sum(1 for v in vals if _ad(v).get("status") == "suspect"),
        "antiDowngradeFail": sum(1 for v in vals if _ad(v).get("status") == "fail"),
        "antiDowngradeError": sum(1 for v in vals if _ad(v).get("status") == "error"),
        "modelMismatchCount": sum(1 for v in vals if _ad(v).get("modelMismatch") is True),
        "wave3Passed": sum(1 for v in vals if int(_st(v).get("maxConcurrencyPassed") or 0) >= 3),
        "wave8Passed": sum(1 for v in vals if int(_st(v).get("maxConcurrencyPassed") or 0) >= 8),
        "wave15Passed": sum(1 for v in vals if int(_st(v).get("maxConcurrencyPassed") or 0) >= 15),
        "rateLimited429Stations": sum(1 for v in vals if _st(v).get("rateLimit429At") is not None),
        "billingMeasured": sum(1 for v in vals if _bl(v).get("actualBillingRatio") is not None),
        "billingConsistent": sum(1 for v in vals if _bl(v).get("billingConsistent") is True),
        "billingOvercharged": sum(1 for v in vals if _bl(v).get("billingConsistent") is False),
        "errorChargedStations": sum(1 for v in vals if _bl(v).get("errorCharged") is True),
        "peakMeasuredTpm": tpm_ranked[0]["measuredTpm"] if tpm_ranked else 0,
        "topByTpm": tpm_ranked[:10],
    }

    return {
        "schema": SCHEMA_VERSION,
        "generatedAt": now.isoformat().replace("+00:00", "Z"),
        "config": config_meta or {
            "effortIqMaxTokens": HARD_EFFORT_IQ_MAX_TOKENS,
            "stressMaxTokens": HARD_STRESS_MAX_TOKENS,
            "waves": [3, 8, 15],
        },
        "stats": stats,
        "byDomain": ordered,
    }


def write_sanitized_output(
    doc: dict[str, Any],
    out_path: Path,
    secrets: Iterable[str] = (),
) -> str:
    """Validate entire output JSON through CPT.checked_json (0 leaks) and write atomically."""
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


def load_existing_results(out_path: Path) -> dict[str, dict[str, Any]]:
    if not out_path.is_file():
        return {}
    try:
        doc = json.loads(out_path.read_text(encoding="utf-8"))
        by_dom = doc.get("byDomain") if isinstance(doc, dict) else None
        if isinstance(by_dom, dict):
            return {
                str(k).strip().lower(): v
                for k, v in by_dom.items()
                if isinstance(v, dict) and CPT.valid_host(str(k).strip().lower())
            }
    except Exception:
        return {}
    return {}


def run_batch(
    *,
    cands: list[dict[str, Any]],
    transport: Any,
    workers: int = 16,
    timeout: float = 25.0,
    out_path: Path | None = None,
    save_every: int = 10,
    existing_by_domain: dict[str, dict[str, Any]] | None = None,
    billing_pause: float = DEFAULT_BILLING_PAUSE_SEC,
    wave_cooldown: float = WAVE_COOLDOWN_SEC,
    now_fn: Callable[[], datetime] | None = None,
    quota_reader: Callable[..., dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    merged: dict[str, dict[str, Any]] = dict(existing_by_domain or {})
    all_secrets: list[str] = []
    for c in cands:
        all_secrets.extend(_collect_candidate_secrets(c))

    cfg_meta = {
        "maxStations": len(cands) + len(existing_by_domain or {}),
        "workers": int(workers),
        "timeoutSec": float(timeout),
        "effortIqMaxTokens": HARD_EFFORT_IQ_MAX_TOKENS,
        "stressMaxTokens": HARD_STRESS_MAX_TOKENS,
        "waves": [3, 8, 15],
    }

    t_start = time.time()
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, int(workers))) as ex:
        futs = {
            ex.submit(
                probe_station,
                c,
                transport,
                timeout=timeout,
                billing_pause=billing_pause,
                wave_cooldown=wave_cooldown,
                now_fn=now_fn,
                quota_reader=quota_reader,
            ): c["domain"]
            for c in cands
        }
        for fut in concurrent.futures.as_completed(futs):
            done += 1
            dom = futs[fut]
            try:
                rec = fut.result()
                merged[dom] = rec
                ad = rec["antiDowngrade"]
                st = rec["stress"]
                print(
                    f"  [{done:02d}/{len(cands)}] {dom} | mdl={rec['testedModel']} proto={rec['protocol']} "
                    f"| ad={ad['status']} iq={ad['iqPassed']}/2 rt={ad['rtLow']}->{ad['rtHigh']} "
                    f"| conc={st['maxConcurrencyPassed']}/{st['maxConcurrencyTested']} tpm={st['measuredTpm']} "
                    f"| err={ad['errorCode']}",
                    flush=True,
                )
            except Exception as exc:
                print(f"  [{done:02d}/{len(cands)}] {dom} | internal_err={type(exc).__name__}", flush=True)

            if out_path is not None and save_every > 0 and (done % save_every == 0 or done == len(cands)):
                doc_inc = build_output_document(merged, config_meta=cfg_meta, now_fn=now_fn)
                write_sanitized_output(doc_inc, out_path, secrets=all_secrets)
                st_inc = doc_inc["stats"]
                print(
                    f"  >> checkpoint saved ({time.time() - t_start:.1f}s): probed={st_inc['probed']} "
                    f"pass={st_inc['antiDowngradePass']} suspect={st_inc['antiDowngradeSuspect']} "
                    f"fail={st_inc['antiDowngradeFail']} err={st_inc['antiDowngradeError']} "
                    f"w3={st_inc['wave3Passed']} w8={st_inc['wave8Passed']} w15={st_inc['wave15Passed']} "
                    f"peakTPM={st_inc['peakMeasuredTpm']}",
                    flush=True,
                )

    final_doc = build_output_document(merged, config_meta=cfg_meta, now_fn=now_fn)
    if out_path is not None:
        write_sanitized_output(final_doc, out_path, secrets=all_secrets)
    return final_doc


def main() -> None:
    ap = argparse.ArgumentParser(
        description="Sprint #18-A: Zero-Cash GPT Anti-Downgrade + Stepped Concurrency & Real TPM Stress-Test Engine"
    )
    ap.add_argument("--vault-db", type=Path, default=DEFAULT_VAULT_DB)
    ap.add_argument("--snap-dir", type=Path, default=SNAP_DIR)
    ap.add_argument("--raw-dir", type=Path, default=RAW_DIR)
    ap.add_argument("--max-stations", type=int, default=80)
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--timeout", type=float, default=25.0)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--resume", action="store_true", help="Skip domains already present in --out")
    ap.add_argument("--proxy", default=os.environ.get("RP_SWEEP_PROXY", DEFAULT_PROXY))
    ap.add_argument("--save-every", type=int, default=10)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    existing: dict[str, dict[str, Any]] = load_existing_results(args.out) if args.resume else {}
    skip_domains = set(existing.keys()) if args.resume else set()
    remaining_slots = max(0, int(args.max_stations) - len(existing)) if args.resume else max(1, int(args.max_stations))
    if args.resume and remaining_slots == 0:
        print(f"Resume target already satisfied ({len(existing)} >= {args.max_stations}); nothing to probe.", flush=True)
        return

    cands = load_candidates(
        vault_db=args.vault_db,
        snap_dir=args.snap_dir,
        raw_dir=args.raw_dir,
        max_stations=remaining_slots,
        skip_domains=skip_domains,
    )
    proxy_arg = args.proxy if (args.proxy and str(args.proxy).lower() != "none") else None
    transport = UrllibTransport(proxy=proxy_arg)

    print(
        f"Enterprise GPT Stress Engine: candidates={len(cands)} (existing={len(existing)}, "
        f"workers={args.workers}, timeout={args.timeout}s, proxy={'on' if transport.proxy else 'off'})",
        flush=True,
    )
    if args.dry_run:
        for i, c in enumerate(cands[:30], 1):
            print(
                f"  [{i:02d}] {c['domain']} ({c['system_type']}) 6.3={c['has_63']} "
                f"rank={c['trafficRank']} bal=${c['balance_usd']:.2f} score={c['score']:.1f} chain={c['model_chain']}"
            )
        return

    doc = run_batch(
        cands=cands,
        transport=transport,
        workers=args.workers,
        timeout=args.timeout,
        out_path=args.out,
        save_every=args.save_every,
        existing_by_domain=existing,
    )
    print(f"DONE -> {args.out}\n  stats={json.dumps(doc['stats'], ensure_ascii=False)}", flush=True)


if __name__ == "__main__":
    main()
