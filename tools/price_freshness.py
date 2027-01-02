"""Price observation times and the refresh queue for the published Top 1000."""
from __future__ import annotations

import gzip
import json
import math
import re
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

import pricing
import station_state as SS


T0_SIZE = 150
T01_SIZE = 1000
T0_HOURS = 24.0
T01_HOURS = 72.0

# The collector writes domain, then fetched_at. Older layouts still get a full JSON read.
_RAW_HEADER = re.compile(rb'^\s*\{\s*"domain"\s*:\s*"[^"\\]*"\s*,\s*"fetched_at"\s*:\s*"([0-9TtZz:.+ -]+)"')
_RAW_FILENAME_DOMAIN = re.compile(r"[a-z0-9_.-]+")


def ranked_active_rows(rows: Iterable[Any]) -> list[tuple[str, list[Any]]]:
    """Return each published active station once in SLO order (score, then domain)."""
    best: dict[str, tuple[float, list[Any]]] = {}
    for row in rows:
        if not isinstance(row, list) or len(row) < 6 or row[5] != "active":
            continue
        domain = str(row[0] or "").strip().lower()
        if not domain:
            continue
        try:
            score = float(row[3] or 0.0)
        except (TypeError, ValueError, OverflowError):
            score = 0.0
        if not math.isfinite(score):
            score = 0.0
        if domain not in best or score > best[domain][0]:
            best[domain] = (score, row)
    return [(d, best[d][1]) for d in sorted(best, key=lambda d: (-best[d][0], d))]


def ranked_active_domains(rows: Iterable[Any]) -> list[str]:
    return [domain for domain, _ in ranked_active_rows(rows)]


def published_price_time(row: list[Any] | None, now: datetime) -> tuple[datetime | None, str]:
    # Exported stations.fetched_at belongs to the raw snapshot which produced the quotes.
    # Station updated_at, enrichment, successful contact, or report build time do not.
    if row and len(row) > 22 and (row[4] == 0 or row[22] == 0):
        return None, "no_published_quotes"
    value = row[35] if row and len(row) > 35 else None
    if value is None or value == "":
        return None, "missing_timestamp"
    observed = SS.parse_iso_dt(value)
    if observed is None:
        return None, "invalid_timestamp"
    if observed > now:
        return None, "future_timestamp"
    return observed, "observed"


def has_usable_price(domain: str, payload: Any, status: Any = None) -> bool:
    """Use the same normalizer as the publisher; a model directory is insufficient."""
    if not isinstance(payload, dict) or not isinstance(payload.get("data"), list):
        return False
    records = payload["data"]
    site_status = status if isinstance(status, dict) else None
    # Short-circuit large catalogs after one small batch yields a priced model.
    for start in range(0, len(records), 16):
        sample = {**payload, "data": records[start:start + 16]}
        try:
            quotes, _ = pricing.normalize_station(domain, sample, site_status)
        except (TypeError, ValueError, ArithmeticError, AttributeError, LookupError, RecursionError):
            continue
        for quote in quotes:
            amounts = (quote.call_usd,) if quote.kind == "call" else (quote.input_usd, quote.output_usd)
            if all(v is not None and math.isfinite(v) and v >= 0 for v in amounts):
                if quote.free or any(v > 0 for v in amounts):
                    return True
    return False


def _recent_raw_price(
    raw_dir: Path, domain: str, oldest: datetime, now: datetime,
) -> datetime | None:
    if not _RAW_FILENAME_DOMAIN.fullmatch(domain):
        return None
    try:
        with gzip.open(raw_dir / f"{domain}.json.gz", "rb") as stream:
            prefix = stream.read(512)
            header = _RAW_HEADER.match(prefix)
            if header:
                stamp = SS.parse_iso_dt(header[1].decode("ascii"))
                if stamp is None or not oldest <= stamp <= now:
                    return None
            raw = json.loads(prefix + stream.read())
    except (OSError, EOFError, ValueError, zlib.error, RecursionError):
        return None
    if not isinstance(raw, dict) or str(raw.get("domain") or "").strip().lower() != domain:
        return None
    observed = SS.parse_iso_dt(raw.get("fetched_at"))
    if observed is None or not oldest <= observed <= now:
        return None
    if not has_usable_price(domain, raw.get("pricing"), raw.get("status")):
        return None
    return observed


def prioritize_price_refresh(
    rows: Iterable[Any],
    station_state: dict[str, Any],
    *,
    now: datetime | str | float | None = None,
    raw_dir: Path | None = None,
    limit: int = T01_SIZE,
    lookahead_hours: float = 3.0,
) -> list[str]:
    """Select overdue stations, then stations expiring before the next collection.

    A newer, usable price in raw/ can avoid an unnecessary fetch while awaiting
    publication. last_attempt_at is used only for fair retry ordering. A state
    success timestamp, a file mtime and an HTTP 200 cannot renew a price.
    """
    if limit <= 0:
        return []
    if not math.isfinite(lookahead_hours) or lookahead_hours < 0:
        raise ValueError("lookahead_hours must be finite and non-negative")
    if isinstance(now, (int, float)):
        now_dt = datetime.fromtimestamp(now, timezone.utc)
    else:
        now_dt = SS.now_utc(now)
    next_refresh = now_dt + timedelta(hours=lookahead_hours)
    oldest_attempt = datetime.min.replace(tzinfo=timezone.utc)
    candidates: list[tuple[bool, bool, datetime, datetime, int, str]] = []
    for rank, (domain, row) in enumerate(ranked_active_rows(rows)[:T01_SIZE]):
        in_t0 = rank < T0_SIZE
        ttl = timedelta(hours=T0_HOURS if in_t0 else T01_HOURS)
        observed, _ = published_price_time(row, now_dt)
        if observed is not None and observed + ttl > next_refresh:
            continue
        if raw_dir is not None:
            local = _recent_raw_price(raw_dir, domain, now_dt - ttl, now_dt)
            if local is not None and (observed is None or local > observed):
                observed = local
                if observed + ttl > next_refresh:
                    continue
        due_soon = observed is not None and observed + ttl > now_dt
        expires_at = observed + ttl if observed is not None else oldest_attempt
        state = station_state.get(domain)
        attempt = SS.parse_iso_dt(state.get("last_attempt_at")) if isinstance(state, dict) else None
        # Retry overdue stations fairly. For upcoming expirations use the earliest deadline.
        priority_time = expires_at if due_soon else attempt or oldest_attempt
        candidates.append((due_soon, not in_t0, priority_time, expires_at, rank, domain))
    candidates.sort()
    return [item[-1] for item in candidates[:limit]]
