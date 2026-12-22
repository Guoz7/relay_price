#!/usr/bin/env python3
"""Sprint #19-A: Budget-Capped T3 Paid Deep-Verification CLI.

Safe, zero-leak, opt-in deep verification for a SINGLE user-specified domain using
an explicitly supplied API key (`--api-key-env` or `--api-key-file`).

Non-negotiable safety invariants:
- NEVER runs without an explicit `--domain` and explicit API key source (`--api-key-env`
  or `--api-key-file`, except `--dry-run` preview mode).
- NEVER accesses `relay-vault-live.db` or any credential database automatically.
- NEVER prints, logs, or writes API keys, raw headers, or secrets to stdout/stderr/JSON.
- NEVER follows HTTP redirects (prevents leaking `Authorization: Bearer` headers).
- Hard output token caps enforced in the transport layer:
    * Paid-Group Anti-Downgrade (Effort Ladder + IQ): <= 200 tokens
    * 32K Long-Context Needle (`context_hop`): <= 64 tokens
    * Prompt Cache Hit & Discount Pair: <= 64 tokens
    * High-Tier Concurrency Waves (10 -> 20 -> 30): <= 96 tokens
- Strict `--budget-usd` hard stop checked BEFORE launching each check and each concurrency wave.
- Every emitted JSON document passes `collect_postlogin_telemetry.checked_json(..., secrets=...)`
  and explicit secret-substring checks before atomic merge write.
"""
from __future__ import annotations

import argparse
import concurrent.futures
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
import time
from typing import Any, Callable, Iterable
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import probe_enterprise_delivery as EPD  # noqa: E402

SCHEMA_VERSION = "t3_paid_verify_v1"
SOURCE_TAG = "t3_paid_verify_v1"
DEFAULT_OUT = ROOT / "data" / "ops" / "t3-paid-verify-results.json"
DEFAULT_MODEL = "gpt-6.3-astra"
DEFAULT_GROUP = "default"
DEFAULT_BUDGET_USD = 0.50
DEFAULT_WAVES = (10, 20, 30)
DEFAULT_TIMEOUT_SEC = 45.0
RATE_MATCH_MAX_OVERAGE = 0.08  # >8% above claimedRate flags rateMatchesClaimed = False

HARD_NEEDLE_MAX_TOKENS = 64
HARD_CACHE_MAX_TOKENS = 64
HARD_EFFORT_IQ_MAX_TOKENS = EPD.HARD_EFFORT_IQ_MAX_TOKENS  # 200
HARD_STRESS_MAX_TOKENS = EPD.HARD_STRESS_MAX_TOKENS  # 96

# Conservative fallback USD per 1M tokens when station pricing is unknown
DEFAULT_EST_INPUT_USD_PER_M = 2.50
DEFAULT_EST_OUTPUT_USD_PER_M = 10.00
DEFAULT_EST_CACHE_USD_PER_M = 0.25

CACHE_DISCOUNT_MAX_RATIO = 0.88  # req#2 actual cost must be <= 88% of req#1 cold cost
MIN_CONTEXT32K_REPORTED_TOKENS = 16_000
TARGET_CONTEXT32K_RECORDS = 960
NEEDLE_DEPTH_RATIO = 0.65

_NEEDLE_WORDS: tuple[str, ...] = (
    "ALPHA", "BRAVO", "CEDAR", "DELTA", "EMBER", "FLINT", "GROVE", "HAVEN",
    "IVORY", "JASPER", "KESTREL", "LUMEN", "MAPLE", "NEXUS", "ORBIT", "PRISM",
    "QUARTZ", "RIDGE", "SOLAR", "TIMBER", "UMBRA", "VORTEX", "WILLOW", "ZENITH",
)


# ---------------------------------------------------------------------------
# Helpers: domain, key loading, prompts, pricing, billing
# ---------------------------------------------------------------------------


def normalize_domain(raw: str | None) -> str:
    if not isinstance(raw, str):
        raise ValueError("domain is required")
    s = raw.strip().lower()
    if s.startswith(("https://", "http://")):
        s = (urlsplit(s).hostname or "").strip().lower()
    s = s.rstrip(".")
    if not s or "." not in s or not CPT.valid_host(s):
        raise ValueError(f"invalid domain: {raw!r}")
    return s


def parse_waves_arg(raw: str | Iterable[int]) -> list[int]:
    if isinstance(raw, str):
        parts = [p.strip() for p in raw.split(",") if p.strip()]
    else:
        parts = [str(p).strip() for p in raw]
    waves: list[int] = []
    for p in parts:
        try:
            v = int(p)
        except ValueError as exc:
            raise ValueError(f"invalid wave concurrency: {p!r}") from exc
        if v < 1 or v > 200:
            raise ValueError(f"wave concurrency out of range (1..200): {v}")
        if v not in waves:
            waves.append(v)
    if not waves:
        raise ValueError("waves list must not be empty")
    return sorted(waves)


def load_api_key(*, api_key_env: str | None = None, api_key_file: Path | None = None) -> str:
    """Load API key strictly from env var or file; never echoes key value in error messages."""
    if api_key_env and api_key_file:
        raise ValueError("specify only one of --api-key-env or --api-key-file")
    if api_key_env:
        env_name = api_key_env.strip()
        if not env_name or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", env_name):
            raise ValueError(f"invalid env var name: {api_key_env!r}")
        val = (os.environ.get(env_name) or "").strip()
        if not val:
            raise ValueError(f"environment variable {env_name} is unset or empty")
        return val
    if api_key_file is not None:
        p = Path(api_key_file)
        if not p.is_file():
            raise ValueError(f"api key file does not exist: {p}")
        for line in p.read_text(encoding="utf-8-sig").splitlines():
            s = line.strip()
            if s and not s.startswith("#"):
                return s
        raise ValueError(f"api key file is empty: {p}")
    raise ValueError("an explicit API key source (--api-key-env or --api-key-file) is required")


def _finite_float(val: Any) -> float | None:
    if isinstance(val, bool) or val is None:
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def build_32k_needle_prompt(domain: str, *, salt: str = "t3-32k", num_records: int = TARGET_CONTEXT32K_RECORDS) -> tuple[str, str]:
    """Construct a ~32,000-token structured document with a deterministic passphrase at ~65% depth.

    Pure ASCII, zero URLs/emails/48+ char tokens so CPT.SECRET stays clean.
    """
    digest = hashlib.sha256(f"{domain}:{salt}".encode("utf-8")).digest()
    n1 = ((digest[0] << 8) | digest[1]) % 9000 + 1000
    w1 = _NEEDLE_WORDS[digest[2] % len(_NEEDLE_WORDS)]
    n2 = ((digest[3] << 8) | digest[4]) % 9000 + 1000
    passphrase = f"NEEDLE-{n1}-{w1}-{n2}"

    total = max(20, int(num_records))
    needle_idx = max(1, min(total - 1, int(round(total * NEEDLE_DEPTH_RATIO))))

    regions = ("us-east", "us-west", "eu-central", "ap-tokyo", "ap-singapore", "sa-east")
    services = ("gateway", "router", "ledger", "stream", "cache", "scheduler")
    lines: list[str] = [
        "Below is a structured multi-region operations audit archive. Read all entries carefully.",
        "",
    ]
    for idx in range(1, total + 1):
        if idx == needle_idx:
            lines.append(
                f"Record {idx:04d} [AUDIT-CHECKPOINT]: The unique verification passphrase for this audit "
                f"document is {passphrase}. Retain this exact phrase verbatim."
            )
        else:
            reg = regions[(idx * 7 + digest[5]) % len(regions)]
            svc = services[(idx * 11 + digest[6]) % len(services)]
            lat = 110 + ((idx * 37 + digest[7]) % 420)
            qps = 80 + ((idx * 29 + digest[8]) % 910)
            sr = 99.1 + ((idx % 9) * 0.1)
            lines.append(
                f"Record {idx:04d} [{reg}/{svc}]: Window health summary steady; median latency {lat} ms, "
                f"throughput {qps} req/min, success rate {sr:.1f} pct, pool utilization nominal."
            )
    lines.append("")
    lines.append(
        "Question: Locate the AUDIT-CHECKPOINT record in the archive above and reply with ONLY "
        "the exact verification passphrase (format NEEDLE-NNNN-WORD-NNNN), with no extra words."
    )
    return "\n".join(lines), passphrase


def build_cache_prefix_prompt(domain: str, *, run_tag: str = "r1") -> str:
    """Construct a deterministic >2,500-token (~11,500 char) pure-ASCII prompt for cache testing."""
    safe_tag = re.sub(r"[^A-Za-z0-9_-]", "", str(run_tag))[:16] or "r1"
    digest = hashlib.sha256(f"{domain}:{safe_tag}".encode("utf-8")).digest()
    header = (
        f"System Specification Reference Edition {safe_tag} (Checksum {digest[0]:02x}{digest[1]:02x}).\n"
        "Review the following enterprise gateway delivery handbook sections carefully:\n\n"
    )
    topics = (
        "connection pooling", "TLS termination", "SSE streaming flush", "rate-limit backoff",
        "circuit breaker isolation", "quota ledger settlement", "prompt cache reuse",
        "context window integrity", "reasoning effort preservation", "tail latency p95 monitoring",
    )
    sections: list[str] = []
    for i in range(1, 46):
        topic = topics[(i - 1) % len(topics)]
        sec_ms = 120 + ((i * 23 + digest[2]) % 300)
        cap_pct = 70 + ((i * 5) % 25)
        sections.append(
            f"Section {i:02d} ({topic}): Production relays must sustain deterministic behavior across "
            f"sustained tenant bursts while keeping median response time below {sec_ms} ms and queue "
            f"saturation under {cap_pct} pct. Every gateway node logs structured latency percentiles, "
            f"verifies upstream model identity, and rejects malformed chunks without silent fallback."
        )
    footer = (
        "\n\nTask: State how many numbered sections appear in the handbook above. "
        "Reply with ONLY the integer."
    )
    return header + "\n".join(sections) + footer


def audit_topup_rate(
    *,
    topup_cny: float | None,
    credited_usd: float | None,
    claimed_rate: float | None,
    max_overage: float = RATE_MATCH_MAX_OVERAGE,
) -> dict[str, Any]:
    """Check 1: Compute effective CNY/USD recharge rate and flag hidden >8% overcharges."""
    tc = _finite_float(topup_cny)
    cu = _finite_float(credited_usd)
    cr = _finite_float(claimed_rate)

    if tc is not None and tc <= 0:
        tc = None
    if cu is not None and cu <= 0:
        cu = None
    if cr is not None and cr <= 0:
        cr = None

    eff: float | None = None
    drift_pct: float | None = None
    matches: bool | None = None
    if tc is not None and cu is not None:
        eff = round(tc / cu, 4)
        if cr is not None:
            drift_pct = round(((eff - cr) / cr) * 100.0, 2)
            matches = eff <= cr * (1.0 + max_overage + 1e-9)

    return {
        "topupCny": round(tc, 4) if tc is not None else None,
        "creditedUsd": round(cu, 4) if cu is not None else None,
        "claimedRateCnyPerUsd": round(cr, 4) if cr is not None else None,
        "effectiveRateCnyPerUsd": eff,
        "rateDriftPct": drift_pct,
        "rateMatchesClaimed": matches,
    }


def read_subscription_credited_usd(
    *,
    origin: str,
    api_key: str,
    transport: Any,
    timeout: float = 10.0,
) -> float | None:
    """Read granted USD quota from OpenAI-compatible /v1/dashboard/billing/subscription."""
    get_fn = getattr(transport, "get_json", None)
    if not callable(get_fn) or not api_key:
        return None
    hdrs = {"Authorization": f"Bearer {api_key}", "Accept": "application/json", "User-Agent": EPD.UA}
    url = f"{origin.rstrip('/')}/v1/dashboard/billing/subscription"
    try:
        code, obj, _ = get_fn(url, hdrs, min(float(timeout), 10.0))
    except TypeError:
        code, obj, _ = get_fn(url, hdrs, min(float(timeout), 10.0))
    if code != 200 or not isinstance(obj, dict):
        return None
    data = obj.get("data") if isinstance(obj.get("data"), dict) else obj
    for key in ("hard_limit_usd", "system_hard_limit_usd", "soft_limit_usd", "balance"):
        v = _finite_float(data.get(key))
        if v is not None and v > 0:
            return round(v, 4)
    return None


def read_billing_usage_usd(
    *,
    origin: str,
    api_key: str,
    transport: Any,
    timeout: float = 10.0,
) -> float | None:
    """Read cumulative USD usage from /v1/dashboard/billing/usage (total_usage is in cents)."""
    get_fn = getattr(transport, "get_json", None)
    if not callable(get_fn) or not api_key:
        return None
    hdrs = {"Authorization": f"Bearer {api_key}", "Accept": "application/json", "User-Agent": EPD.UA}
    url = f"{origin.rstrip('/')}/v1/dashboard/billing/usage"
    try:
        code, obj, _ = get_fn(url, hdrs, min(float(timeout), 10.0))
    except TypeError:
        code, obj, _ = get_fn(url, hdrs, min(float(timeout), 10.0))
    if code != 200 or not isinstance(obj, dict):
        return None
    data = obj.get("data") if isinstance(obj.get("data"), dict) else obj
    tu = _finite_float(data.get("total_usage"))
    if tu is not None and tu >= 0:
        return round(tu / 100.0, 6)
    return None


def estimate_tokens_cost_usd(
    input_tokens: int,
    output_tokens: int,
    cached_tokens: int = 0,
    *,
    in_usd_per_m: float = DEFAULT_EST_INPUT_USD_PER_M,
    out_usd_per_m: float = DEFAULT_EST_OUTPUT_USD_PER_M,
    cache_usd_per_m: float = DEFAULT_EST_CACHE_USD_PER_M,
) -> float:
    uncached = max(0, int(input_tokens) - max(0, int(cached_tokens)))
    cached = min(max(0, int(input_tokens)), max(0, int(cached_tokens)))
    out_t = max(0, int(output_tokens))
    return (uncached * in_usd_per_m + cached * cache_usd_per_m + out_t * out_usd_per_m) / 1_000_000.0


def verify_needle_reply(text: str, passphrase: str) -> bool:
    if not isinstance(text, str) or not passphrase:
        return False
    return passphrase.upper() in text.strip().upper()


# ---------------------------------------------------------------------------
# Core 5-Check T3 Paid Deep-Verification Runner
# ---------------------------------------------------------------------------


def run_t3_paid_verify(
    *,
    domain: str,
    api_key: str,
    transport: Any,
    model: str = DEFAULT_MODEL,
    group: str = DEFAULT_GROUP,
    origin: str | None = None,
    topup_cny: float | None = None,
    credited_usd: float | None = None,
    claimed_rate: float | None = None,
    budget_usd: float = DEFAULT_BUDGET_USD,
    waves: Iterable[int] = DEFAULT_WAVES,
    timeout: float = DEFAULT_TIMEOUT_SEC,
    billing_pause: float = 0.0,
    wave_cooldown: float = 0.5,
    run_tag: str | None = None,
    needle_records: int = TARGET_CONTEXT32K_RECORDS,
    in_usd_per_m: float = DEFAULT_EST_INPUT_USD_PER_M,
    out_usd_per_m: float = DEFAULT_EST_OUTPUT_USD_PER_M,
    cache_usd_per_m: float = DEFAULT_EST_CACHE_USD_PER_M,
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    """Execute all 5 T3 Paid Deep-Verification checks with strict budget enforcement."""
    dom = normalize_domain(domain)
    if not api_key or not api_key.strip():
        raise ValueError("api_key must not be empty")
    clean_key = api_key.strip()
    base_origin = (origin or f"https://{dom}").rstrip("/")
    parsed_host = (urlsplit(base_origin).hostname or "").strip().lower()
    if parsed_host != dom:
        raise ValueError(f"origin host {parsed_host!r} does not match domain {dom!r}")

    wave_list = parse_waves_arg(waves)
    budget_cap = max(0.0, float(budget_usd))
    now = (now_fn() if now_fn else datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)
    probed_at = now.isoformat().replace("+00:00", "Z")
    tag = run_tag or now.strftime("%Y%m%d%H%M%S")

    # ---------------- Check 1 · Real Topup Rate Audit ----------------
    eff_credited_usd = credited_usd
    if eff_credited_usd is None:
        eff_credited_usd = read_subscription_credited_usd(
            origin=base_origin,
            api_key=clean_key,
            transport=transport,
            timeout=timeout,
        )
    rate_audit = audit_topup_rate(
        topup_cny=topup_cny,
        credited_usd=eff_credited_usd,
        claimed_rate=claimed_rate,
    )

    # Track live & estimated USD spend
    usage_start = read_billing_usage_usd(
        origin=base_origin,
        api_key=clean_key,
        transport=transport,
        timeout=timeout,
    )
    est_spend_usd = 0.0
    actual_spend_usd: float | None = 0.0 if usage_start is not None else None
    total_in = 0
    total_out = 0
    total_cached = 0

    def _acc_usage(u: dict[str, int | None] | None, fallback_in: int = 0, fallback_out: int = 0) -> None:
        nonlocal est_spend_usd, total_in, total_out, total_cached
        if isinstance(u, dict) and ((u.get("input_tokens") or 0) > 0 or (u.get("output_tokens") or 0) > 0):
            it = int(u.get("input_tokens") or 0)
            ot = int(u.get("output_tokens") or 0)
            ct = int(u.get("cached_tokens") or 0)
        else:
            it = max(0, int(fallback_in))
            ot = max(0, int(fallback_out))
            ct = 0
        total_in += it
        total_out += ot
        total_cached += ct
        est_spend_usd += estimate_tokens_cost_usd(
            it, ot, ct,
            in_usd_per_m=in_usd_per_m,
            out_usd_per_m=out_usd_per_m,
            cache_usd_per_m=cache_usd_per_m,
        )

    def _refresh_actual_spend() -> float:
        nonlocal actual_spend_usd
        if usage_start is not None:
            cur = read_billing_usage_usd(
                origin=base_origin,
                api_key=clean_key,
                transport=transport,
                timeout=timeout,
            )
            if cur is not None and cur >= usage_start - 1e-9:
                actual_spend_usd = round(max(0.0, cur - usage_start), 6)
            else:
                # Never rely solely on a stale usage snapshot if follow-up billing read failed
                actual_spend_usd = round(max(actual_spend_usd or 0.0, est_spend_usd), 6)
        return round(max(actual_spend_usd or 0.0, est_spend_usd), 6)

    def _current_spend_usd() -> float:
        return round(max(actual_spend_usd or 0.0, est_spend_usd), 6)

    budget_stopped = False
    budget_stopped_stage: str | None = None
    budget_stopped_wave: int | None = None

    # Pre-flight budget guard BEFORE sending any paid model inference calls
    est_anti_probe_cost = estimate_tokens_cost_usd(
        600,
        2400,
        0,
        in_usd_per_m=in_usd_per_m,
        out_usd_per_m=out_usd_per_m,
        cache_usd_per_m=cache_usd_per_m,
    )
    if budget_cap <= 0 or est_anti_probe_cost > budget_cap:
        budget_stopped = True
        budget_stopped_stage = "anti_downgrade_preflight"

    # ---------------- Check 2 · Paid-Group Anti-Downgrade ----------------
    chosen_protocol: str | None = None
    working_proxy: bool = bool(getattr(transport, "proxy", None))
    echo_model: str | None = None
    rt_low: int | None = None
    rt_high: int | None = None
    iq_passed = 0
    iq_valid_replies = 0
    iq_q1_ok: bool | None = None
    iq_q2_ok: bool | None = None
    last_error_code: str | None = None
    any_http_200 = False

    # 2A-low: resolve protocol (/v1/responses -> /v1/chat/completions fallback)
    if not budget_stopped:
        p_low, raw_low = EPD._call_model_endpoint(
            transport=transport,
            origin=base_origin,
            api_key=clean_key,
            model=model,
            prompt=EPD.EFFORT_DEDUCTION_PROMPT,
            protocol="responses",
            effort="low",
            max_tokens=HARD_EFFORT_IQ_MAX_TOKENS,
            token_cap=HARD_EFFORT_IQ_MAX_TOKENS,
            timeout=timeout,
            stream=True,
            prefer_proxy=True,
        )
        if p_low["ok"]:
            chosen_protocol = "responses"
            working_proxy = raw_low.used_proxy
            any_http_200 = True
        elif EPD._is_responses_fallback_to_chat(raw_low):
            p_low, raw_low = EPD._call_model_endpoint(
                transport=transport,
                origin=base_origin,
                api_key=clean_key,
                model=model,
                prompt=EPD.EFFORT_DEDUCTION_PROMPT,
                protocol="chat",
                effort="low",
                max_tokens=HARD_EFFORT_IQ_MAX_TOKENS,
                token_cap=HARD_EFFORT_IQ_MAX_TOKENS,
                timeout=timeout,
                stream=True,
                prefer_proxy=raw_low.used_proxy,
            )
            if p_low["ok"]:
                chosen_protocol = "chat"
                working_proxy = raw_low.used_proxy
                any_http_200 = True
            else:
                last_error_code = p_low["error_code"]
        else:
            last_error_code = p_low["error_code"]

        if any_http_200 and chosen_protocol is not None:
            _acc_usage(p_low.get("usage"), fallback_in=60, fallback_out=60)
            echo_model = p_low.get("echo_model") or echo_model
            if isinstance(p_low.get("usage"), dict):
                rt_low = p_low["usage"].get("reasoning_tokens")

            if _current_spend_usd() >= budget_cap:
                budget_stopped = True
                budget_stopped_stage = "anti_downgrade_high"
            else:
                # 2A-high: effort=high
                p_high, _raw_high = EPD._call_model_endpoint(
                    transport=transport,
                    origin=base_origin,
                    api_key=clean_key,
                    model=model,
                    prompt=EPD.EFFORT_DEDUCTION_PROMPT,
                    protocol=chosen_protocol,
                    effort="high",
                    max_tokens=HARD_EFFORT_IQ_MAX_TOKENS,
                    token_cap=HARD_EFFORT_IQ_MAX_TOKENS,
                    timeout=timeout,
                    stream=True,
                    prefer_proxy=working_proxy,
                    allow_fallback=False,
                )
                if p_high["ok"]:
                    _acc_usage(p_high.get("usage"), fallback_in=60, fallback_out=140)
                    echo_model = echo_model or p_high.get("echo_model")
                    if isinstance(p_high.get("usage"), dict):
                        rt_high = p_high["usage"].get("reasoning_tokens")

            # 2B: 2 deterministic Python-computed IQ questions
            if not budget_stopped:
                for q_key, q_prompt, q_expected in (
                    ("q1", EPD.IQ_Q1_PROMPT, EPD.IQ_Q1_EXPECTED),
                    ("q2", EPD.IQ_Q2_PROMPT, EPD.IQ_Q2_EXPECTED),
                ):
                    if _current_spend_usd() >= budget_cap:
                        budget_stopped = True
                        budget_stopped_stage = f"anti_downgrade_{q_key}"
                        break
                    p_iq, _raw_iq = EPD._call_model_endpoint(
                        transport=transport,
                        origin=base_origin,
                        api_key=clean_key,
                        model=model,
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
                    if p_iq["ok"]:
                        _acc_usage(p_iq.get("usage"), fallback_in=55, fallback_out=35)
                        echo_model = echo_model or p_iq.get("echo_model")
                        reply_txt = str(p_iq.get("text") or "").strip()
                        if reply_txt:
                            iq_valid_replies += 1
                            passed = EPD.verify_exact_int_answer(reply_txt, q_expected)
                            if passed:
                                iq_passed += 1
                            if q_key == "q1":
                                iq_q1_ok = passed
                            else:
                                iq_q2_ok = passed

    anti_res = EPD.evaluate_anti_downgrade(
        tested_model=model,
        echo_model=echo_model,
        rt_low=rt_low,
        rt_high=rt_high,
        iq_passed=iq_passed,
        iq_total=2,
        iq_valid_replies=iq_valid_replies,
        any_http_200=any_http_200,
        error_code=last_error_code,
    )

    # ---------------- Check 3 · 32K Long-Context Needle (`context_hop`) ----------------
    context32k_ok: bool | None = None
    context32k_input_tokens: int | None = None
    if chosen_protocol is not None and not budget_stopped:
        spent_now = _refresh_actual_spend()
        needle_prompt, passphrase = build_32k_needle_prompt(dom, salt=f"t3-{tag}", num_records=needle_records)
        est_needle_in = max(1, int(round(len(needle_prompt) / 4.0)))
        est_needle_cost = estimate_tokens_cost_usd(
            est_needle_in,
            HARD_NEEDLE_MAX_TOKENS,
            0,
            in_usd_per_m=in_usd_per_m,
            out_usd_per_m=out_usd_per_m,
            cache_usd_per_m=cache_usd_per_m,
        )
        if spent_now + est_needle_cost > budget_cap:
            budget_stopped = True
            budget_stopped_stage = "context32k"
        else:
            p_needle, _raw_needle = EPD._call_model_endpoint(
                transport=transport,
                origin=base_origin,
                api_key=clean_key,
                model=model,
                prompt=needle_prompt,
                protocol=chosen_protocol,
                effort="low" if chosen_protocol == "responses" else None,
                max_tokens=HARD_NEEDLE_MAX_TOKENS,
                token_cap=HARD_NEEDLE_MAX_TOKENS,
                timeout=max(float(timeout), 60.0),
                stream=True,
                prefer_proxy=working_proxy,
                allow_fallback=False,
            )
            if p_needle["ok"]:
                u_n = p_needle.get("usage")
                _acc_usage(u_n, fallback_in=est_needle_in, fallback_out=24)
                if isinstance(u_n, dict) and u_n.get("input_tokens"):
                    context32k_input_tokens = int(u_n["input_tokens"])
                phrase_found = verify_needle_reply(str(p_needle.get("text") or ""), passphrase)
                min_tok_ok = (
                    context32k_input_tokens is None
                    or needle_records < 500
                    or context32k_input_tokens >= MIN_CONTEXT32K_REPORTED_TOKENS
                )
                context32k_ok = bool(phrase_found and min_tok_ok)
            else:
                context32k_ok = False

    # ---------------- Check 4 · Prompt Cache Hit & Discount Verification ----------------
    cache_hit_verified: bool | None = None
    cache_cached_tokens: int | None = None
    cache_billing_discount_ok: bool | None = None
    if chosen_protocol is not None and not budget_stopped:
        spent_now = _refresh_actual_spend()
        cache_prompt = build_cache_prefix_prompt(dom, run_tag=tag)
        est_cache_in = max(1, int(round(len(cache_prompt) / 4.0)))
        est_pair_cost = estimate_tokens_cost_usd(
            est_cache_in * 2,
            HARD_CACHE_MAX_TOKENS * 2,
            0,
            in_usd_per_m=in_usd_per_m,
            out_usd_per_m=out_usd_per_m,
            cache_usd_per_m=cache_usd_per_m,
        )
        if spent_now + est_pair_cost > budget_cap:
            budget_stopped = True
            budget_stopped_stage = "prompt_cache"
        else:
            u_before_c1 = read_billing_usage_usd(
                origin=base_origin, api_key=clean_key, transport=transport, timeout=timeout
            )
            p_c1, _ = EPD._call_model_endpoint(
                transport=transport,
                origin=base_origin,
                api_key=clean_key,
                model=model,
                prompt=cache_prompt,
                protocol=chosen_protocol,
                effort="low" if chosen_protocol == "responses" else None,
                max_tokens=HARD_CACHE_MAX_TOKENS,
                token_cap=HARD_CACHE_MAX_TOKENS,
                timeout=timeout,
                stream=True,
                prefer_proxy=working_proxy,
                allow_fallback=False,
            )
            if p_c1["ok"]:
                _acc_usage(p_c1.get("usage"), fallback_in=est_cache_in, fallback_out=16)
            if billing_pause > 0:
                time.sleep(billing_pause)
            u_after_c1 = read_billing_usage_usd(
                origin=base_origin, api_key=clean_key, transport=transport, timeout=timeout
            )

            p_c2, _ = EPD._call_model_endpoint(
                transport=transport,
                origin=base_origin,
                api_key=clean_key,
                model=model,
                prompt=cache_prompt,
                protocol=chosen_protocol,
                effort="low" if chosen_protocol == "responses" else None,
                max_tokens=HARD_CACHE_MAX_TOKENS,
                token_cap=HARD_CACHE_MAX_TOKENS,
                timeout=timeout,
                stream=True,
                prefer_proxy=working_proxy,
                allow_fallback=False,
            )
            if p_c2["ok"]:
                u_c2 = p_c2.get("usage")
                _acc_usage(u_c2, fallback_in=est_cache_in, fallback_out=16)
                ct2 = int((u_c2 or {}).get("cached_tokens") or 0) if isinstance(u_c2, dict) else 0
                cache_cached_tokens = ct2
                cache_hit_verified = ct2 > 0
            else:
                cache_hit_verified = False

            if billing_pause > 0:
                time.sleep(billing_pause)
            u_after_c2 = read_billing_usage_usd(
                origin=base_origin, api_key=clean_key, transport=transport, timeout=timeout
            )
            if (
                u_before_c1 is not None
                and u_after_c1 is not None
                and u_after_c2 is not None
            ):
                cost1 = round(max(0.0, u_after_c1 - u_before_c1), 6)
                cost2 = round(max(0.0, u_after_c2 - u_after_c1), 6)
                if cost1 >= 0.00005:
                    if cache_hit_verified:
                        cache_billing_discount_ok = cost2 <= cost1 * CACHE_DISCOUNT_MAX_RATIO
                    else:
                        cache_billing_discount_ok = False

    # ---------------- Check 5 · Stepped Sustained Concurrency & TPM ----------------
    waves_out: list[dict[str, Any]] = []
    if chosen_protocol is not None and not budget_stopped:
        est_wave_prompt_toks = max(1, int(round(len(EPD.STRESS_PROMPT) / 4.0)))
        est_per_req_cost = estimate_tokens_cost_usd(
            est_wave_prompt_toks,
            HARD_STRESS_MAX_TOKENS,
            0,
            in_usd_per_m=in_usd_per_m,
            out_usd_per_m=out_usd_per_m,
            cache_usd_per_m=cache_usd_per_m,
        )
        observed_per_req_cost: float | None = None

        for w_idx, n_conc in enumerate(wave_list):
            spent_before_wave = _refresh_actual_spend()
            unit_cost = max(est_per_req_cost, observed_per_req_cost or 0.0)
            est_wave_cost = n_conc * unit_cost
            if spent_before_wave + est_wave_cost > budget_cap:
                budget_stopped = True
                budget_stopped_stage = "stress_wave"
                budget_stopped_wave = n_conc
                break

            if w_idx > 0 and wave_cooldown > 0:
                time.sleep(wave_cooldown)

            w_rec, w_usages = EPD._run_stress_wave(
                n=n_conc,
                transport=transport,
                origin=base_origin,
                api_key=clean_key,
                model=model,
                protocol=chosen_protocol,
                timeout=timeout,
                prefer_proxy=working_proxy,
            )
            waves_out.append(w_rec)
            for u in w_usages:
                _acc_usage(u)
            if not w_usages and int(w_rec["ok"]) > 0:
                _acc_usage(
                    None,
                    fallback_in=int(w_rec["inputTokens"]),
                    fallback_out=int(w_rec["outputTokens"]),
                )

            spent_after_wave = _refresh_actual_spend()
            wave_actual_delta = max(0.0, spent_after_wave - spent_before_wave)
            if wave_actual_delta > 0 and int(w_rec["ok"]) > 0:
                observed_per_req_cost = wave_actual_delta / int(w_rec["ok"])

            # Stop escalating waves if current wave hit 429 or failed < 85% success
            ok_ratio = int(w_rec["ok"]) / max(1, int(w_rec["n"]))
            if int(w_rec["rate429"]) > 0 or ok_ratio < 0.85:
                break

    final_spend_usd = round(_refresh_actual_spend(), 6)
    stress_sum = EPD.summarize_stress_waves(waves_out)

    # ---------------- Overall T3 Status Verdict ----------------
    anti_status = anti_res["status"]
    max_conc_passed = int(stress_sum["maxConcurrencyPassed"] or 0)
    max_conc_tested = int(stress_sum["maxConcurrencyTested"] or 0)
    rl_429_at = stress_sum["rateLimit429At"]

    hard_fail = (
        rate_audit["rateMatchesClaimed"] is False
        or anti_status in ("fail", "error")
        or context32k_ok is False
        or (cache_hit_verified is True and cache_billing_discount_ok is False)
        or (rl_429_at is not None and rl_429_at <= 3)
        or (max_conc_tested > 0 and max_conc_passed == 0)
    )
    if hard_fail:
        overall_status = "fail"
    elif (
        not budget_stopped
        and anti_status == "pass"
        and context32k_ok is True
        and rate_audit["rateMatchesClaimed"] is True
        and (cache_hit_verified is not True or cache_billing_discount_ok is True)
        and max_conc_passed >= wave_list[0]
    ):
        overall_status = "pass"
    else:
        overall_status = "warn"

    record: dict[str, Any] = {
        "domain": dom,
        "status": overall_status,
        "probedAt": probed_at,
        "model": EPD.sanitize_label(model) or DEFAULT_MODEL,
        "echoModel": EPD.sanitize_label(echo_model),
        "protocol": chosen_protocol,
        "group": EPD.sanitize_label(group) or DEFAULT_GROUP,
        "topupCny": rate_audit["topupCny"],
        "creditedUsd": rate_audit["creditedUsd"],
        "claimedRateCnyPerUsd": rate_audit["claimedRateCnyPerUsd"],
        "effectiveRateCnyPerUsd": rate_audit["effectiveRateCnyPerUsd"],
        "rateDriftPct": rate_audit["rateDriftPct"],
        "rateMatchesClaimed": rate_audit["rateMatchesClaimed"],
        "antiDowngradeStatus": anti_status,
        "modelMismatch": anti_res["modelMismatch"],
        "rtLow": anti_res["rtLow"],
        "rtHigh": anti_res["rtHigh"],
        "iqPassed": anti_res["iqPassed"],
        "iqTotal": anti_res["iqTotal"],
        "iqQ1Ok": iq_q1_ok,
        "iqQ2Ok": iq_q2_ok,
        "context32kOk": context32k_ok,
        "context32kInputTokens": context32k_input_tokens,
        "cacheHitVerified": cache_hit_verified,
        "cacheCachedTokens": cache_cached_tokens,
        "cacheBillingDiscountOk": cache_billing_discount_ok,
        "maxConcurrencyPassed": max_conc_passed,
        "maxConcurrencyTested": max_conc_tested,
        "rateLimit429At": rl_429_at,
        "sustainedTpm": stress_sum["measuredTpm"],
        "sustainedAggTps": stress_sum["measuredAggTps"],
        "p50Ms": stress_sum["p50Ms"],
        "p95Ms": stress_sum["p95Ms"],
        "ttftP50Ms": stress_sum["ttftP50Ms"],
        "spendUsd": final_spend_usd,
        "budgetUsd": round(budget_cap, 4),
        "budgetStopped": budget_stopped,
        "budgetStoppedStage": budget_stopped_stage,
        "budgetStoppedAtWave": budget_stopped_wave,
        "totalInputTokens": int(total_in),
        "totalOutputTokens": int(total_out),
        "totalCachedTokens": int(total_cached),
        "waves": stress_sum["waves"],
        "source": SOURCE_TAG,
    }
    CPT.checked_json(record, secrets=[clean_key])
    return record


# ---------------------------------------------------------------------------
# Atomic Sanitized Merge Writer
# ---------------------------------------------------------------------------


def load_existing_t3_results(out_path: Path) -> dict[str, dict[str, Any]]:
    if not out_path.is_file():
        return {}
    try:
        doc = json.loads(out_path.read_text(encoding="utf-8-sig"))
    except Exception:
        return {}
    by_dom = doc.get("byDomain") if isinstance(doc, dict) else None
    if not isinstance(by_dom, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for k, v in by_dom.items():
        dom = str(k or "").strip().lower()
        if dom and CPT.valid_host(dom) and isinstance(v, dict):
            out[dom] = v
    return out


def build_t3_output_document(
    by_domain: dict[str, dict[str, Any]],
    *,
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    ordered = {k: by_domain[k] for k in sorted(by_domain)}
    vals = list(ordered.values())
    now = (now_fn() if now_fn else datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)
    return {
        "schema": SCHEMA_VERSION,
        "generatedAt": now.isoformat().replace("+00:00", "Z"),
        "stats": {
            "total": len(ordered),
            "passed": sum(1 for v in vals if v.get("status") == "pass"),
            "warned": sum(1 for v in vals if v.get("status") == "warn"),
            "failed": sum(1 for v in vals if v.get("status") == "fail"),
            "context32kPassed": sum(1 for v in vals if v.get("context32kOk") is True),
            "cacheHitVerified": sum(1 for v in vals if v.get("cacheHitVerified") is True),
            "totalSpendUsd": round(sum(float(v.get("spendUsd") or 0.0) for v in vals), 4),
        },
        "byDomain": ordered,
    }


def atomic_merge_write_t3_result(
    record: dict[str, Any],
    out_path: Path,
    *,
    secrets: Iterable[str] = (),
    now_fn: Callable[[], datetime] | None = None,
) -> tuple[dict[str, Any], str]:
    """Merge a single verified domain record into out_path with strict secret scrubbing."""
    dom = normalize_domain(record.get("domain"))
    secret_list = [s for s in secrets if isinstance(s, str) and s]

    existing = load_existing_t3_results(out_path)
    existing[dom] = record
    doc = build_t3_output_document(existing, now_fn=now_fn)

    # Validate compact & pretty serialization via CPT.checked_json + explicit secret guard
    CPT.checked_json(doc, secrets=secret_list)
    pretty = json.dumps(doc, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if CPT.SECRET.search(pretty) or any(s in pretty for s in secret_list):
        raise ValueError("unsafe output blocked: secret pattern detected")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{out_path.name}.", suffix=".tmp", dir=str(out_path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(pretty.encode("utf-8"))
        os.replace(tmp_path, out_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise
    return doc, pretty


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description=(
            "T3 Paid Deep-Verification Runner (strictly opt-in, budget-capped, zero vault access). "
            "Requires explicit --domain and --api-key-env or --api-key-file."
        )
    )
    p.add_argument("--domain", required=True, help="Target station domain (e.g. relay.example.com)")
    p.add_argument("--origin", default=None, help="Optional explicit origin matching --domain (default https://<domain>)")
    p.add_argument("--model", default=DEFAULT_MODEL, help=f"Model to verify (default: {DEFAULT_MODEL})")
    p.add_argument("--group", default=DEFAULT_GROUP, help=f"Paid group label (default: {DEFAULT_GROUP})")
    p.add_argument("--api-key-env", default=None, help="Environment variable holding the API key")
    p.add_argument("--api-key-file", type=Path, default=None, help="Path to file holding the API key")
    p.add_argument("--topup-cny", type=float, default=None, help="Actual RMB paid by user")
    p.add_argument("--credited-usd", type=float, default=None, help="Credited USD balance (optional; queried if omitted)")
    p.add_argument("--claimed-rate", type=float, default=None, help="Claimed CNY per USD topup rate")
    p.add_argument("--budget-usd", type=float, default=DEFAULT_BUDGET_USD, help=f"Hard USD spend cap (default: {DEFAULT_BUDGET_USD})")
    p.add_argument("--waves", default=",".join(str(w) for w in DEFAULT_WAVES), help="Comma-separated concurrency waves (default: 10,20,30)")
    p.add_argument("--proxy", default=None, help="Optional HTTP proxy (e.g. http://127.0.0.1:7890)")
    p.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_SEC, help="Per-request timeout in seconds")
    p.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"Output JSON file (default: {DEFAULT_OUT})")
    p.add_argument("--dry-run", action="store_true", help="Print plan and rate math without sending live API requests")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    dom = normalize_domain(args.domain)
    wave_list = parse_waves_arg(args.waves)

    if args.dry_run:
        rate_preview = audit_topup_rate(
            topup_cny=args.topup_cny,
            credited_usd=args.credited_usd,
            claimed_rate=args.claimed_rate,
        )
        plan = {
            "dryRun": True,
            "domain": dom,
            "model": EPD.sanitize_label(args.model) or DEFAULT_MODEL,
            "group": EPD.sanitize_label(args.group) or DEFAULT_GROUP,
            "budgetUsd": round(max(0.0, float(args.budget_usd)), 4),
            "waves": wave_list,
            "out": str(args.out),
            "rateAuditPreview": rate_preview,
            "keySource": "env" if args.api_key_env else ("file" if args.api_key_file else "missing"),
        }
        print(json.dumps(plan, ensure_ascii=False, indent=2))
        return 0

    api_key = load_api_key(api_key_env=args.api_key_env, api_key_file=args.api_key_file)
    transport = EPD.UrllibTransport(proxy=args.proxy)
    record = run_t3_paid_verify(
        domain=dom,
        api_key=api_key,
        transport=transport,
        model=args.model,
        group=args.group,
        origin=args.origin,
        topup_cny=args.topup_cny,
        credited_usd=args.credited_usd,
        claimed_rate=args.claimed_rate,
        budget_usd=args.budget_usd,
        waves=wave_list,
        timeout=args.timeout,
    )
    _doc, _pretty = atomic_merge_write_t3_result(record, args.out, secrets=[api_key])

    summary = {
        "domain": record["domain"],
        "status": record["status"],
        "model": record["model"],
        "group": record["group"],
        "effectiveRateCnyPerUsd": record["effectiveRateCnyPerUsd"],
        "rateMatchesClaimed": record["rateMatchesClaimed"],
        "antiDowngradeStatus": record["antiDowngradeStatus"],
        "context32kOk": record["context32kOk"],
        "cacheHitVerified": record["cacheHitVerified"],
        "cacheBillingDiscountOk": record["cacheBillingDiscountOk"],
        "maxConcurrencyPassed": record["maxConcurrencyPassed"],
        "sustainedTpm": record["sustainedTpm"],
        "spendUsd": record["spendUsd"],
        "budgetStopped": record["budgetStopped"],
        "out": str(args.out),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
