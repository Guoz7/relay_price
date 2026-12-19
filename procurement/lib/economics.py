"""Explicit observed costs and capacity, with no best-discount extrapolation."""
from collections import defaultdict
from decimal import Decimal
from math import isfinite

DIMENSIONS = ("quality", "margin", "capacity_recovery", "independence", "capital_operations")
WEIGHTS = {"primary": [40, 20, 15, 15, 10], "overflow": [20, 40, 20, 5, 15],
           "hot_backup": [20, 10, 25, 35, 10]}


def number(value):
    return type(value) in (int, float) and isfinite(value) and value >= 0


def contribution_margin_per_1k_requests(requests):
    """One record per original (including failed requests), all its settled attempts."""
    seen = set()
    total = Decimal(0)
    for row in requests:
        rid = row.get("request_id")
        if not rid or rid in seen or not row.get("attempts"):
            return None
        seen.add(rid)
        revenue, compensation = row.get("net_revenue_cny"), row.get("compensation_cny", 0)
        costs = [attempt.get("net_cost_cny") for attempt in row["attempts"]]
        if not all(number(x) for x in [revenue, compensation, *costs]):
            return None
        total += Decimal(str(revenue)) - Decimal(str(compensation)) - sum(Decimal(str(x)) for x in costs)
    return float(total * 1000 / len(seen)) if seen else None


def exposure(wallet, limit):
    cash = wallet.get("unspent_paid_cny")
    pending = wallet.get("non_overlapping_pending_refund_cny")
    burn = wallet.get("daily_net_burn_cny")
    days, status = None, "unknown"
    if all(number(x) for x in (cash, pending, burn, limit)):
        if not burn:
            status = "zero_burn"
        else:
            days = (cash + pending) / burn
            status = "over_limit" if days > limit else "within_limit"
    return dict(prepaid_exposure_days=days, exposure_status=status,
                large_topup_blocked=status != "within_limit")


def route_metrics(data, wallet, limit):
    result = exposure(wallet, limit)
    margin = contribution_margin_per_1k_requests(data.get("requests") or [])
    result["contribution_margin_per_1k_requests"] = margin
    capacity = data.get("sustainable_rpm")
    result["sustainable_rpm"] = capacity if number(capacity) else None
    scores = dict(data.get("scores") or {})
    target = data.get("target_margin_per_1k")
    scores["margin"] = (max(0, min(100, 100 * margin / target))
                        if margin is not None and number(target) and target else None)
    if result["large_topup_blocked"]:
        scores["capital_operations"] = 0
    ready = all(number(scores.get(k)) and scores[k] <= 100 for k in DIMENSIONS)
    result["role_scores"] = {
        role: round(sum(scores[k] * w for k, w in zip(DIMENSIONS, weights)) / 100, 3) if ready else None
        for role, weights in WEIGHTS.items()
    }
    return result


def stress_case(allocation):
    """Per-model N-1 at measured sustainable RPM. Compare contribution at full capacity."""
    pools = defaultdict(float)
    rows = [allocation[r] for r in WEIGHTS if allocation.get(r)]
    unknown = dict(model=allocation["model"], removed_pool=None, remaining_rpm=None, margin_gap_cny_min=None)
    if not rows or any(row.get("observation_only") or not row.get("supply_pool")
                       or row.get("sustainable_rpm") is None for row in rows):
        return unknown
    for row in rows:
        pools[row["supply_pool"]] += row["sustainable_rpm"]
    largest = max(sorted(pools), key=pools.get)
    survivors = [r for r in rows if r["supply_pool"] != largest and r["guaranteed_independent"]]
    removed = [r for r in rows if r not in survivors]
    gap = None
    if all(r["contribution_margin_per_1k_requests"] is not None for r in removed):
        gap = sum(r["sustainable_rpm"] * r["contribution_margin_per_1k_requests"] for r in removed) / 1000
    return dict(model=allocation["model"], removed_pool=largest,
                remaining_rpm=sum(r["sustainable_rpm"] for r in survivors), margin_gap_cny_min=gap)
