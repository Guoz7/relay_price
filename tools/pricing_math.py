"""Single source of truth for blended unit pricing and monthly cost estimation.

Mirrored verbatim in `assets/app.js` (`window.RCPricing`) so homepage, `/site/`, `/model/`,
`/scenes/`, and the interactive Pricing Simulator Modal always agree to the penny.
"""
from __future__ import annotations

# Standard dialogue blend: 75% input + 25% output (3:1)
CHAT_W_IN: float = 3.0
CHAT_W_OUT: float = 1.0

# Coding / Agent prompt-cache blend: 70% cache read + 20% uncached input + 10% output (7:2:1)
CACHE_W_READ: float = 0.7
CACHE_W_IN: float = 0.2
CACHE_W_OUT: float = 0.1

# Default monthly estimate baseline (50 rounds/day * 30 days = 3.6M input + 0.9M output, 50% cache hit)
DEFAULT_ROUNDS_PER_DAY: int = 50
DEFAULT_IN_TOK_PER_ROUND: int = 2400
DEFAULT_OUT_TOK_PER_ROUND: int = 600
DEFAULT_CACHE_HIT_PCT: float = 50.0
FALLBACK_CACHE_RATIO: float = 0.1


def blend_chat(pi: float | None, po: float | None) -> float | None:
    """Standard 3:1 dialogue blended price per 1M tokens."""
    if pi is None or pi < 0:
        return None
    o = float(po) if (po is not None and po >= 0) else float(pi)
    return (CHAT_W_IN * float(pi) + CHAT_W_OUT * o) / (CHAT_W_IN + CHAT_W_OUT)


def blend_cache(
    pi: float | None,
    po: float | None,
    pc: float | None = None,
    *,
    allow_fallback: bool = True,
) -> float | None:
    """True 7:2:1 coding/agent cache-heavy blended price per 1M tokens.

    Uses the station's real published cache-read price when available; when `pc` is missing,
    returns None if `allow_fallback=False`, or falls back to `FALLBACK_CACHE_RATIO * pi` (10%).
    """
    if pi is None or pi < 0:
        return None
    i_val = float(pi)
    o_val = float(po) if (po is not None and po >= 0) else i_val
    if pc is not None and pc >= 0:
        c_val = float(pc)
    elif allow_fallback:
        c_val = i_val * FALLBACK_CACHE_RATIO
    else:
        return None
    return CACHE_W_READ * c_val + CACHE_W_IN * i_val + CACHE_W_OUT * o_val


def monthly_estimate_cny(
    pi: float | None,
    po: float | None,
    pc: float | None = None,
    *,
    rounds: int = DEFAULT_ROUNDS_PER_DAY,
    cache_pct: float = DEFAULT_CACHE_HIT_PCT,
) -> float | None:
    """Estimated monthly spend in CNY for a standard daily workload using real cache pricing."""
    if pi is None or pi < 0:
        return None
    i_val = float(pi)
    o_val = float(po) if (po is not None and po >= 0) else i_val
    c_val = float(pc) if (pc is not None and pc >= 0) else (i_val * FALLBACK_CACHE_RATIO)
    m_in = (max(1, int(rounds)) * 30 * DEFAULT_IN_TOK_PER_ROUND) / 1_000_000.0
    m_out = (max(1, int(rounds)) * 30 * DEFAULT_OUT_TOK_PER_ROUND) / 1_000_000.0
    hit = max(0.0, min(0.95, float(cache_pct) / 100.0))
    cost = m_in * ((1.0 - hit) * i_val + hit * c_val) + m_out * o_val
    return max(0.01, cost)


def savings_pct(station_val: float | None, official_val: float | None) -> int | None:
    """Rounded percentage savings vs official reference (positive = cheaper, negative = pricier)."""
    if station_val is None or official_val is None or official_val <= 0:
        return None
    return int(round((1.0 - float(station_val) / float(official_val)) * 100.0))
