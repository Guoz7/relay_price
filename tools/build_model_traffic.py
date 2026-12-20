"""Offline standard model traffic & heat aggregator (zero network, read-only inputs).

Aggregates five already-collected signals into one compact JSON document:

1. OpenRouter global demand        -> data/model-benchmarks.json
2. Relay public first-party telemetry -> data/ops/public-telemetry-facts.json
3. Key-verified callable stations  -> data/ops/postlogin-l1-l2-facts.json
4. External / self truth checks    -> data/verifications/latest.json
5. Optional raw embedded usage & logged-in catalog -> data/raw/*.json.gz, data/closed-catalog.json

Every model name is normalized with ``pricing.canonical_model``.  Missing values are
represented as ``None`` internally and omitted from the emitted JSON (never fabricated
as zero).  ``heatScore`` (0..100) is a weighted percentile rank over available layers:
OpenRouter demand 40%, relay measured traffic 35%, key-verified coverage 25%.  Missing
layers are dropped and the remaining weights are renormalized, so a model is never
penalized for a source that simply did not report it.

Output is validated with ``collect_postlogin_telemetry.checked_json`` (secret scan) and
must stay below 2 MiB.  No credentials, network calls or writes outside the two output
paths occur.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
import gzip
import hashlib
import json
import math
from pathlib import Path
import statistics
import sys
import time
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import collect_postlogin_telemetry as CPT  # noqa: E402
import pricing  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]

SCHEMA = "model_traffic_v1"
OR_WEIGHT = 0.40
RELAY_WEIGHT = 0.35
KEY_WEIGHT = 0.25

PASS_VERDICTS = frozenset({"authentic", "verified_live"})
FAIL_VERDICTS = frozenset({"suspect", "downgraded", "fake"})
VERDICT_VALID = PASS_VERDICTS | FAIL_VERDICTS
# A verification event older than this relative to latest.json reduced_at is stale.
VERIF_STALE_DAYS = 30

MAX_OUTPUT_BYTES = 2 * 1024 * 1024
# Safety bounds for the optional HDD-unfriendly data/raw scan.
RAW_SCAN_MAX_FILES = 400
RAW_SCAN_TIME_BUDGET = 5.0
RAW_SCAN_MAX_FILE_BYTES = 2_000_000

OR_FIELDS = (
    "orWeeklyTokens",
    "orWeeklyReqs",
    "orWeeklyChangePct",
    "orSpendSharePct",
    "orTokenSharePct",
    "orProdReqs",
)
RELAY_24H_FIELDS = ("relay24hSr", "relay24hReqs", "relay24hLatMs", "relay24hSites")
VERIF_FIELDS = ("verifStations", "verifPassRate", "verifMedianTtftMs", "verifMedianTps")

# Stable, human-friendly field order inside each bySlug row.
FIELD_ORDER = (
    "orWeeklyTokens",
    "orWeeklyReqs",
    "orWeeklyChangePct",
    "orSpendSharePct",
    "orTokenSharePct",
    "orProdReqs",
    "relayWeekTokens",
    "relayWeekSites",
    "dedupSites",
    "relay24hSr",
    "relay24hReqs",
    "relay24hLatMs",
    "relay24hSites",
    "keyVerifiedStations",
    "loginCatalogStations",
    "raw30dTokens",
    "raw30dReqs",
    "raw24hReqs",
    "verifStations",
    "verifPassRate",
    "verifMedianTtftMs",
    "verifMedianTps",
    "heatScore",
)


# ---------------------------------------------------------------------------
# small numeric / naming helpers
# ---------------------------------------------------------------------------


def _num(value: Any) -> float | None:
    """Return a finite int/float, else None (booleans are not numbers here)."""
    if type(value) in (int, float) and math.isfinite(value):
        return value
    return None


def _clean(value: float | None, ndigits: int = 2) -> float | int | None:
    """Round floats and emit whole numbers as int for compact JSON."""
    if value is None:
        return None
    rounded = round(float(value), ndigits)
    if rounded.is_integer():
        return int(rounded)
    return rounded


def _canon(name: Any) -> str:
    if not isinstance(name, str) or not name.strip():
        return ""
    return pricing.canonical_model(name.strip())


def _safe_slug(slug: str) -> bool:
    """Drop model names that would trip the output secret scanner.

    Slugs are emitted as JSON object keys, so test the exact quoted-key context
    (a slug such as ``banana-2-token`` would otherwise match ``token":``).
    """
    if not slug:
        return False
    quoted_key = json.dumps(slug, ensure_ascii=False) + ":"
    return not CPT.SECRET_RE.search(quoted_key)


def _load_json(path: Path) -> Any:
    if not path.is_file():
        return None
    try:
        with path.open(encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def _row(by_slug: dict[str, dict[str, Any]], slug: str) -> dict[str, Any]:
    return by_slug.setdefault(slug, {})


def _set_if_absent(row: dict[str, Any], key: str, value: Any) -> None:
    if value is not None and row.get(key) is None:
        row[key] = value


def _add_int(row: dict[str, Any], key: str, value: float | int | None) -> None:
    if value is None:
        return
    if value <= 0:
        return
    row[key] = int(row.get(key, 0)) + int(round(value))


# ---------------------------------------------------------------------------
# 1. OpenRouter global demand (data/model-benchmarks.json)
# ---------------------------------------------------------------------------


def aggregate_benchmarks(doc: Any, by_slug: dict[str, dict[str, Any]]) -> None:
    if not isinstance(doc, dict):
        return
    models = doc.get("models")
    if not isinstance(models, dict):
        return
    for raw_name, body in models.items():
        if not isinstance(body, dict):
            continue
        orr = body.get("openrouter")
        if not isinstance(orr, dict):
            continue
        slug = _canon(raw_name)
        if not _safe_slug(slug):
            continue
        fields: dict[str, Any] = {}

        tokens_b = _num(orr.get("weekly_tokens_b"))
        if tokens_b is not None and tokens_b >= 0:
            # Source stores billions; expose raw token count for consistency with relay tokens.
            fields["orWeeklyTokens"] = int(round(tokens_b * 1_000_000_000))

        requests = _num(orr.get("weekly_requests"))
        if requests is not None and requests >= 0:
            fields["orWeeklyReqs"] = _clean(requests, 0)

        change = _num(orr.get("weekly_change_pct"))
        if change is not None:
            fields["orWeeklyChangePct"] = _clean(change, 2)

        spend = _num(orr.get("spend_share_min_pct"))
        if spend is not None and spend >= 0:
            fields["orSpendSharePct"] = _clean(spend, 4)

        token_share = _num(orr.get("token_share_min_pct"))
        if token_share is not None and token_share >= 0:
            fields["orTokenSharePct"] = _clean(token_share, 4)

        prod = _num(orr.get("p50_requests"))
        if prod is not None and prod >= 0:
            fields["orProdReqs"] = _clean(prod, 0)

        if not fields:
            continue
        row = _row(by_slug, slug)
        for key, value in fields.items():
            _set_if_absent(row, key, value)


# ---------------------------------------------------------------------------
# 2. Relay public telemetry (data/ops/public-telemetry-facts.json)
# ---------------------------------------------------------------------------


def _canonical_week_map(raw: Any) -> dict[str, int | float]:
    out: dict[str, int | float] = {}
    if not isinstance(raw, dict):
        return out
    for name, value in raw.items():
        n = _num(value)
        if n is None or n <= 0:
            continue
        slug = _canon(name)
        if not _safe_slug(slug):
            continue
        out[slug] = out.get(slug, 0) + n
    return out


def _week_signature(week_tokens: Any, week_map: dict[str, int | float]) -> str:
    wt = _num(week_tokens)
    payload = [
        _clean(wt, 4) if wt is not None else None,
        [[slug, _clean(val, 4)] for slug, val in sorted(week_map.items())],
    ]
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _canonical_perf_map(raw: Any) -> dict[str, list[dict[str, float]]]:
    out: dict[str, list[dict[str, float]]] = defaultdict(list)
    if not isinstance(raw, dict):
        return {}
    for name, body in raw.items():
        if not isinstance(body, dict):
            continue
        slug = _canon(name)
        if not _safe_slug(slug):
            continue
        entry: dict[str, float] = {}
        sr = _num(body.get("sr"))
        if sr is not None and 0 <= sr <= 100:
            entry["sr"] = sr
        lat = _num(body.get("latMs"))
        if lat is not None and lat > 0:
            entry["lat"] = lat
        reqs = _num(body.get("reqs"))
        if reqs is not None and reqs > 0:
            entry["reqs"] = reqs
        if entry:
            out[slug].append(entry)
    return dict(out)


def aggregate_public_telemetry(doc: Any, by_slug: dict[str, dict[str, Any]]) -> None:
    if not isinstance(doc, dict):
        return
    by_domain = doc.get("byDomain")
    if not isinstance(by_domain, dict):
        return

    week_maps: dict[str, dict[str, int | float]] = {}
    perf_maps: dict[str, dict[str, list[dict[str, float]]]] = {}
    groups: dict[str, list[str]] = defaultdict(list)

    for domain, row in by_domain.items():
        if not isinstance(row, dict):
            continue
        week_map = _canonical_week_map(row.get("weekByModel"))
        if week_map:
            week_maps[domain] = week_map
            groups[_week_signature(row.get("weekTokens"), week_map)].append(domain)
        perf_map = _canonical_perf_map(row.get("perfByModel"))
        if perf_map:
            perf_maps[domain] = perf_map

    # Mandatory mirror dedup: identical (weekTokens + canonical weekByModel) signatures
    # count once.  The kept representative prefers a domain that also has 24h perf data.
    excluded: set[str] = set()
    kept: list[str] = []
    dropped_for_model: dict[str, int] = defaultdict(int)
    for domains in groups.values():
        ordered = sorted(domains, key=lambda d: (0 if d in perf_maps else 1, d))
        representative = ordered[0]
        kept.append(representative)
        duplicates = ordered[1:]
        if not duplicates:
            continue
        excluded.update(duplicates)
        for dup in duplicates:
            dup_models = set(week_maps.get(dup, ())) | set(perf_maps.get(dup, ()))
            for slug in dup_models:
                dropped_for_model[slug] += 1

    for domain in sorted(kept):
        for slug, tokens in week_maps[domain].items():
            row = _row(by_slug, slug)
            row["relayWeekTokens"] = row.get("relayWeekTokens", 0) + tokens
            row["relayWeekSites"] = row.get("relayWeekSites", 0) + 1
    for slug, dropped in dropped_for_model.items():
        if dropped and slug in by_slug:
            by_slug[slug]["dedupSites"] = dropped

    # 24h stability: per-model entries from perfByModel only (station-level perf24hSr has no
    # model attribution and is never spread across models).  Dropped mirror domains are skipped.
    totals: dict[str, dict[str, Any]] = {}
    for domain, perf_map in perf_maps.items():
        if domain in excluded:
            continue
        for slug, entries in perf_map.items():
            acc = totals.setdefault(
                slug,
                {"sites": set(), "reqs": 0.0, "has_reqs": False, "sr_num": 0.0, "sr_den": 0.0,
                 "lats": []},
            )
            acc["sites"].add(domain)
            for entry in entries:
                reqs = entry.get("reqs")
                weight = reqs if reqs is not None else 1.0
                if reqs is not None:
                    acc["reqs"] += reqs
                    acc["has_reqs"] = True
                sr = entry.get("sr")
                if sr is not None:
                    acc["sr_num"] += sr * weight
                    acc["sr_den"] += weight
                lat = entry.get("lat")
                if lat is not None:
                    acc["lats"].append(lat)

    for slug, acc in totals.items():
        row = _row(by_slug, slug)
        if acc["sites"]:
            row["relay24hSites"] = len(acc["sites"])
        if acc["has_reqs"]:
            row["relay24hReqs"] = int(round(acc["reqs"]))
        if acc["sr_den"] > 0:
            row["relay24hSr"] = _clean(acc["sr_num"] / acc["sr_den"], 2)
        if acc["lats"]:
            row["relay24hLatMs"] = int(round(statistics.median(acc["lats"])))


# ---------------------------------------------------------------------------
# 3. Key-verified callable stations (data/ops/postlogin-l1-l2-facts.json)
# ---------------------------------------------------------------------------


def aggregate_postlogin(doc: Any, by_slug: dict[str, dict[str, Any]]) -> None:
    if not isinstance(doc, dict):
        return
    stations = doc.get("stations")
    if not isinstance(stations, dict):
        return
    sites_per_model: dict[str, set[str]] = defaultdict(set)
    for domain, row in stations.items():
        if not isinstance(row, dict) or row.get("l2_state") != "ok":
            continue
        l2 = row.get("l2_models")
        if not isinstance(l2, dict):
            continue
        slugs: set[str] = set()
        for key in ("flagships", "sample"):
            values = l2.get(key)
            if not isinstance(values, list):
                continue
            for name in values:
                slug = _canon(name)
                if _safe_slug(slug):
                    slugs.add(slug)
        for slug in slugs:
            sites_per_model[slug].add(domain)
    for slug, domains in sites_per_model.items():
        if domains:
            row = _row(by_slug, slug)
            # Union of flagships/sample within one station counts once.
            row["keyVerifiedStations"] = len(domains)


# ---------------------------------------------------------------------------
# 4. Verification truth checks (data/verifications/latest.json)
# ---------------------------------------------------------------------------


def _parse_date(value: Any) -> date | None:
    if not isinstance(value, str) or len(value) < 10:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def _reference_date(doc: dict[str, Any]) -> date:
    ref = _parse_date(doc.get("reduced_at"))
    if ref is not None:
        return ref
    latest: date | None = None
    stations = doc.get("stations")
    if isinstance(stations, dict):
        for row in stations.values():
            if not isinstance(row, dict):
                continue
            models = row.get("models")
            if not isinstance(models, dict):
                continue
            for body in models.values():
                if not isinstance(body, dict):
                    continue
                history = body.get("history")
                if not isinstance(history, list):
                    continue
                for item in history:
                    if isinstance(item, (list, tuple)) and len(item) >= 2:
                        d = _parse_date(item[1])
                        if d is not None and (latest is None or d > latest):
                            latest = d
    return latest or datetime.now(timezone.utc).date()


def _valid_metric(value: Any) -> float | None:
    n = _num(value)
    if n is None or n <= 0:
        return None
    return float(n)


def aggregate_verifications(doc: Any, by_slug: dict[str, dict[str, Any]]) -> None:
    if not isinstance(doc, dict):
        return
    stations = doc.get("stations")
    if not isinstance(stations, dict):
        return
    ref_date = _reference_date(doc)
    cutoff = ref_date - timedelta(days=VERIF_STALE_DAYS)

    # slug -> domain -> latest (date, order, verdict)
    latest_verdict: dict[str, dict[str, tuple[date, int, str]]] = defaultdict(dict)
    ttfts: dict[str, list[float]] = defaultdict(list)
    tpss: dict[str, list[float]] = defaultdict(list)
    order = 0

    for domain, row in stations.items():
        if not isinstance(row, dict):
            continue
        models = row.get("models")
        if not isinstance(models, dict):
            continue
        for raw_name, body in models.items():
            if not isinstance(body, dict):
                continue
            slug = _canon(raw_name)
            if not _safe_slug(slug):
                continue
            history = body.get("history")
            if not isinstance(history, list):
                continue
            for item in history:
                order += 1
                if not isinstance(item, (list, tuple)) or len(item) < 2:
                    continue
                verdict = str(item[0]).strip().lower()
                if verdict not in VERDICT_VALID:
                    continue
                event_date = _parse_date(item[1])
                if event_date is None or event_date < cutoff:
                    continue  # stale or invalid date
                previous = latest_verdict[slug].get(domain)
                if previous is None or (event_date, order) >= (previous[0], previous[1]):
                    latest_verdict[slug][domain] = (event_date, order, verdict)
                if len(item) > 3:
                    ttft = _valid_metric(item[3])
                    if ttft is not None:
                        ttfts[slug].append(ttft)
                if len(item) > 4:
                    tps = _valid_metric(item[4])
                    if tps is not None:
                        tpss[slug].append(tps)

    for slug, per_site in latest_verdict.items():
        if not per_site:
            continue
        verdicts = [entry[2] for entry in per_site.values()]
        passed = sum(1 for verdict in verdicts if verdict in PASS_VERDICTS)
        row = _row(by_slug, slug)
        row["verifStations"] = len(per_site)
        if verdicts:
            row["verifPassRate"] = _clean(100.0 * passed / len(verdicts), 2)
        if ttfts.get(slug):
            row["verifMedianTtftMs"] = _clean(statistics.median(ttfts[slug]), 1)
        if tpss.get(slug):
            row["verifMedianTps"] = _clean(statistics.median(tpss[slug]), 1)


# ---------------------------------------------------------------------------
# 5. Logged-in catalog + optional bounded raw embedded usage
# ---------------------------------------------------------------------------


def aggregate_closed_catalog(doc: Any, by_slug: dict[str, dict[str, Any]]) -> None:
    if not isinstance(doc, dict):
        return
    stations = doc.get("stations")
    if not isinstance(stations, dict):
        return
    sites_per_model: dict[str, set[str]] = defaultdict(set)
    for domain, row in stations.items():
        if not isinstance(row, dict):
            continue
        for name in row.get("models") or []:
            slug = _canon(name)
            if _safe_slug(slug):
                sites_per_model[slug].add(domain)
    for slug, domains in sites_per_model.items():
        if domains:
            row = _row(by_slug, slug)
            row["loginCatalogStations"] = len(domains)


def _raw_usage_rows(blob: bytes) -> list[dict[str, Any]]:
    doc = json.loads(blob.decode("utf-8"))
    if not isinstance(doc, dict):
        return []
    pricing_doc = doc.get("pricing")
    if isinstance(pricing_doc, dict):
        rows = pricing_doc.get("data")
    else:
        rows = pricing_doc
    if not isinstance(rows, list):
        return []
    return [item for item in rows if isinstance(item, dict)]


def scan_raw_usage(
    root: Path,
    by_slug: dict[str, dict[str, Any]],
    *,
    max_files: int = RAW_SCAN_MAX_FILES,
    time_budget: float = RAW_SCAN_TIME_BUDGET,
) -> int:
    """Bounded scan of data/raw/*.json.gz for explicit embedded usage fields.

    Only ``usage_stats`` with an explicit 30-day window and ``model_group_status``
    groups with an explicit 1440-minute window are consumed.  Files are ordered by
    compressed size (richer catalogs first), capped by both file count and wall time.
    """
    raw_dir = Path(root) / "data" / "raw"
    if not raw_dir.is_dir() or max_files <= 0 or time_budget <= 0:
        return 0
    candidates = []
    try:
        for path in raw_dir.glob("*.json.gz"):
            if not path.is_file():
                continue
            try:
                candidates.append((path.stat().st_size, path))
            except OSError:
                continue
    except OSError:
        return 0
    candidates.sort(key=lambda item: (-item[0], item[1].name))

    started = time.monotonic()
    scanned = 0
    for size, path in candidates:
        if scanned >= max_files:
            break
        if time.monotonic() - started >= time_budget:
            break
        if size > RAW_SCAN_MAX_FILE_BYTES:
            continue
        scanned += 1
        try:
            with gzip.open(path, "rb") as fh:
                blob = fh.read(RAW_SCAN_MAX_FILE_BYTES + 1)
            if len(blob) > RAW_SCAN_MAX_FILE_BYTES:
                continue
            rows = _raw_usage_rows(blob)
        except (OSError, EOFError, ValueError, UnicodeDecodeError):
            continue

        for item in rows:
            slug = _canon(item.get("model_name"))
            if not _safe_slug(slug):
                continue

            usage = item.get("usage_stats")
            if isinstance(usage, dict):
                window = _num(usage.get("window_days"))
                if window is not None and window == 30:
                    tokens = _num(usage.get("token_used"))
                    requests = _num(usage.get("request_count"))
                    if tokens is not None and tokens > 0:
                        _add_int(_row(by_slug, slug), "raw30dTokens", tokens)
                    if requests is not None and requests > 0:
                        _add_int(_row(by_slug, slug), "raw30dReqs", requests)

            status = item.get("model_group_status")
            if isinstance(status, dict):
                reqs = 0.0
                for group_status in status.values():
                    if not isinstance(group_status, dict):
                        continue
                    window = _num(group_status.get("window_minutes"))
                    if window is None or window != 1440:
                        continue
                    request_count = _num(group_status.get("request_count"))
                    if request_count is not None and request_count > 0:
                        reqs += request_count
                if reqs > 0:
                    _add_int(_row(by_slug, slug), "raw24hReqs", reqs)
    return scanned


# ---------------------------------------------------------------------------
# heat score + document assembly
# ---------------------------------------------------------------------------


def percentile_scores(values: dict[str, float]) -> dict[str, float]:
    """Mid-rank percentile (0..100) for the given non-empty mapping."""
    items = sorted(values.items(), key=lambda kv: kv[1])
    total = len(items)
    out: dict[str, float] = {}
    if not total:
        return out
    i = 0
    while i < total:
        j = i
        while j < total and items[j][1] == items[i][1]:
            j += 1
        score = 100.0 * (i + 0.5 * (j - i)) / total
        for k in range(i, j):
            out[items[k][0]] = score
        i = j
    return out


def _or_layer_value(row: dict[str, Any]) -> float | None:
    for key in ("orWeeklyTokens", "orProdReqs", "orSpendSharePct", "orTokenSharePct", "orWeeklyReqs"):
        value = _num(row.get(key))
        if value is not None:
            return float(value)
    return None


def _relay_layer_value(row: dict[str, Any]) -> float | None:
    for key in ("relayWeekTokens", "relay24hReqs"):
        value = _num(row.get(key))
        if value is not None:
            return float(value)
    return None


def compute_heat(by_slug: dict[str, dict[str, Any]]) -> None:
    or_values: dict[str, float] = {}
    relay_values: dict[str, float] = {}
    key_values: dict[str, float] = {}
    for slug, row in by_slug.items():
        value = _or_layer_value(row)
        if value is not None:
            or_values[slug] = value
        value = _relay_layer_value(row)
        if value is not None:
            relay_values[slug] = value
        value = _num(row.get("keyVerifiedStations"))
        if value is not None:
            key_values[slug] = float(value)

    or_scores = percentile_scores(or_values)
    relay_scores = percentile_scores(relay_values)
    key_scores = percentile_scores(key_values)

    for slug, row in by_slug.items():
        numerator = 0.0
        weight_sum = 0.0
        if slug in or_scores:
            numerator += or_scores[slug] * OR_WEIGHT
            weight_sum += OR_WEIGHT
        if slug in relay_scores:
            numerator += relay_scores[slug] * RELAY_WEIGHT
            weight_sum += RELAY_WEIGHT
        if slug in key_scores:
            numerator += key_scores[slug] * KEY_WEIGHT
            weight_sum += KEY_WEIGHT
        if weight_sum > 0:
            row["heatScore"] = _clean(numerator / weight_sum, 1)


def _prune_and_order(by_slug: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for slug in sorted(by_slug):
        row = {key: value for key, value in by_slug[slug].items() if value is not None}
        if not row:
            continue
        ordered: dict[str, Any] = {}
        for key in FIELD_ORDER:
            if key in row:
                ordered[key] = row[key]
        for key in sorted(row):
            if key not in ordered:
                ordered[key] = row[key]
        out[slug] = ordered
    return out


def _build_stats(by_slug: dict[str, dict[str, Any]]) -> dict[str, int]:
    stats = {
        "totalModels": len(by_slug),
        "withOr": 0,
        "withRelayWeek": 0,
        "withRelay24h": 0,
        "withKeyVerified": 0,
        "withVerif": 0,
    }
    for row in by_slug.values():
        if any(row.get(key) is not None for key in OR_FIELDS):
            stats["withOr"] += 1
        if row.get("relayWeekTokens") is not None:
            stats["withRelayWeek"] += 1
        if any(row.get(key) is not None for key in RELAY_24H_FIELDS):
            stats["withRelay24h"] += 1
        if row.get("keyVerifiedStations") is not None:
            stats["withKeyVerified"] += 1
        if any(row.get(key) is not None for key in VERIF_FIELDS):
            stats["withVerif"] += 1
    return stats


def build_document(
    root: Path | str = ROOT,
    *,
    skip_raw_scan: bool = False,
    now: datetime | None = None,
    raw_scan_max_files: int = RAW_SCAN_MAX_FILES,
    raw_scan_time_budget: float = RAW_SCAN_TIME_BUDGET,
) -> dict[str, Any]:
    root = Path(root)
    by_slug: dict[str, dict[str, Any]] = {}

    aggregate_benchmarks(_load_json(root / "data" / "model-benchmarks.json"), by_slug)
    aggregate_public_telemetry(
        _load_json(root / "data" / "ops" / "public-telemetry-facts.json"), by_slug
    )
    aggregate_postlogin(
        _load_json(root / "data" / "ops" / "postlogin-l1-l2-facts.json"), by_slug
    )
    aggregate_verifications(
        _load_json(root / "data" / "verifications" / "latest.json"), by_slug
    )
    aggregate_closed_catalog(_load_json(root / "data" / "closed-catalog.json"), by_slug)
    if not skip_raw_scan:
        scan_raw_usage(
            root,
            by_slug,
            max_files=raw_scan_max_files,
            time_budget=raw_scan_time_budget,
        )

    by_slug = _prune_and_order(by_slug)
    compute_heat(by_slug)
    # Keep the stable field order after heatScore insertion.
    by_slug = _prune_and_order(by_slug)

    stamp = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return {
        "schema": SCHEMA,
        "generatedAt": stamp.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "stats": _build_stats(by_slug),
        "bySlug": by_slug,
    }


def compact_json(doc: dict[str, Any]) -> str:
    """Serialize compactly and enforce zero-secret output validation."""
    return CPT.checked_json(doc)


def write_outputs(
    doc: dict[str, Any],
    out_facts: Path | str,
    out_snap: Path | str,
) -> int:
    raw = compact_json(doc)
    payload = raw.encode("utf-8")
    if len(payload) >= MAX_OUTPUT_BYTES:
        raise ValueError(f"model traffic output too large: {len(payload)} bytes")
    for target in (out_facts, out_snap):
        path = Path(target)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload)
    return len(payload)


def _resolve(path: str) -> Path:
    p = Path(path)
    return p if p.is_absolute() else ROOT / p


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--out-facts",
        default="data/ops/model-traffic-facts.json",
        help="path for the canonical facts JSON",
    )
    parser.add_argument(
        "--out-snap",
        default="v2/apps/web/public/_internal_snap/model-traffic.json",
        help="path for the web internal snapshot JSON",
    )
    parser.add_argument(
        "--skip-raw-scan",
        action="store_true",
        help="skip bounded data/raw/*.json.gz embedded usage scan",
    )
    args = parser.parse_args(argv)

    doc = build_document(ROOT, skip_raw_scan=args.skip_raw_scan)
    out_facts = _resolve(args.out_facts)
    out_snap = _resolve(args.out_snap)
    size = write_outputs(doc, out_facts, out_snap)
    stats = doc["stats"]
    print(
        "model_traffic_v1: "
        f"{stats['totalModels']} models "
        f"(or={stats['withOr']}, relayWeek={stats['withRelayWeek']}, "
        f"relay24h={stats['withRelay24h']}, keyVerified={stats['withKeyVerified']}, "
        f"verif={stats['withVerif']}); {size} bytes -> {out_facts} & {out_snap}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
