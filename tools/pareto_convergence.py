#!/usr/bin/env python3
"""Pareto 80/20 convergence & OAuth fast-lane classifier for closed/unpriced relay stations.

Reads strictly non-secret metadata from:
  - relay-vault-live.db (read-only: domain, system_type, auth_gate, status, priority, models_count, has_session flags)
  - data/ops/station-states.json
  - data/ops/station-business-profile.csv
  - data/ops/station-contacts.csv
  - data/raw/*.json.gz (public /api/status OAuth switches & pricing coverage)

Produces actionable non-secret convergence queues in data/ops/:
  - data/ops/pareto-closed-convergence.json
  - data/ops/pareto-top500-closed.csv
  - data/ops/pareto-oauth-fastlane.csv
  - data/ops/pareto-session-backfill.csv

Never modifies relay-vault-live.db credentials, never solves/bypasses any CAPTCHA,
and never writes cookies, access_tokens, API keys, passwords, or emails.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import re
import sqlite3
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
ROOT = TOOLS_DIR.parent
DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
OPS_DIR = DATA_DIR / "ops"
DEFAULT_VAULT_DB = ROOT.parent / "procurement-runs" / "relay-vault" / "relay-vault-live.db"

_HOST_RE = re.compile(r"^(?=.{1,253}$)(?:[a-z0-9-]{1,63}\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$")
_EXCLUDED_STATUSES = frozenset({"CLOSED_OR_DEAD", "UNREACHABLE", "NON_RELAY_SITE", "SKIPPED"})
_EXCLUDED_GATES = frozenset({"non_relay", "unreachable", "reg_closed", "reg_declined", "invite_only"})


def _valid_host(domain: str) -> bool:
    d = str(domain or "").strip().lower()
    return bool(_HOST_RE.fullmatch(d)) and not d.endswith((".local", ".localhost"))


def _parse_iso_age_hours(ts: str | None, now: datetime) -> float | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return max(0.0, (now - dt).total_seconds() / 3600.0)
    except Exception:
        return None


def _inspect_raw_file(path: Path) -> tuple[str, dict[str, Any]] | None:
    domain = path.name[:-8].lower() if path.name.endswith(".json.gz") else path.stem.lower()
    if not _valid_host(domain):
        return None
    try:
        doc = json.loads(gzip.decompress(path.read_bytes()).decode("utf-8", "replace"))
    except Exception:
        return None
    if not isinstance(doc, dict):
        return None
    st_obj = doc.get("status") if isinstance(doc.get("status"), dict) else {}
    st_data = st_obj.get("data") if isinstance(st_obj.get("data"), dict) else st_obj
    if not isinstance(st_data, dict):
        st_data = {}
    pr = doc.get("pricing")
    pr_count = 0
    if isinstance(pr, dict):
        pd = pr.get("data")
        if isinstance(pd, (list, dict)):
            pr_count = len(pd)
    elif isinstance(pr, list):
        pr_count = len(pr)
    oauth_providers = [
        name
        for name, keys in (
            ("github", ("github_oauth", "github_oauth_enabled")),
            ("linuxdo", ("linuxdo_oauth", "linux_do_oauth", "linuxdo_oauth_enabled")),
            ("oidc", ("oidc_enabled",)),
            ("wechat", ("wechat_login",)),
        )
        if any(bool(st_data.get(k)) for k in keys)
    ]
    return domain, {
        "fetched_at": doc.get("fetched_at") or doc.get("run_at"),
        "system": doc.get("system"),
        "pricing_count": pr_count,
        "has_status": bool(st_data),
        "oauth_providers": oauth_providers,
        "turnstile_check": st_data.get("turnstile_check"),
        "email_verification": st_data.get("email_verification"),
        "register_enabled": st_data.get("register_enabled"),
    }


def load_raw_index(raw_dir: Path, workers: int = 12) -> dict[str, dict[str, Any]]:
    if not raw_dir.is_dir():
        return {}
    files = sorted(raw_dir.glob("*.json.gz"))
    out: dict[str, dict[str, Any]] = {}
    if not files:
        return out
    with ThreadPoolExecutor(max_workers=max(1, min(workers, 16))) as pool:
        for res in pool.map(_inspect_raw_file, files):
            if res is not None:
                out[res[0]] = res[1]
    return out


def load_station_states(ops_dir: Path) -> dict[str, dict[str, Any]]:
    p = ops_dir / "station-states.json"
    if not p.is_file():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
        st = doc.get("stations")
        return {str(k).lower(): v for k, v in st.items() if isinstance(v, dict)} if isinstance(st, dict) else {}
    except Exception:
        return {}


def load_business_profiles(ops_dir: Path) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    bp = ops_dir / "station-business-profile.csv"
    if bp.is_file():
        with bp.open("r", encoding="utf-8-sig", errors="replace", newline="") as fh:
            for row in csv.DictReader(fh):
                d = str(row.get("domain") or "").strip().lower()
                if _valid_host(d):
                    out[d] = dict(row)
    cp = ops_dir / "station-contacts.csv"
    if cp.is_file():
        with cp.open("r", encoding="utf-8-sig", errors="replace", newline="") as fh:
            for row in csv.DictReader(fh):
                d = str(row.get("domain") or "").strip().lower()
                if not _valid_host(d):
                    continue
                cur = out.setdefault(d, {"domain": d})
                for k in ("telegram", "wechat", "recommended_qq_groups", "docs_urls", "shop_urls", "status_page_url"):
                    if not cur.get(k) and row.get(k):
                        cur[k] = row[k]
    return out


def load_vault_metadata(vault_db: Path) -> list[dict[str, Any]]:
    if not vault_db.is_file():
        raise FileNotFoundError(f"vault db not found: {vault_db}")
    con = sqlite3.connect(str(vault_db), timeout=15)
    con.execute("PRAGMA query_only = ON")
    con.row_factory = sqlite3.Row
    try:
        sql = """
            SELECT
                domain,
                coalesce(system_type, 'unknown') AS system_type,
                coalesce(auth_gate, 'unknown') AS auth_gate,
                coalesce(status, '') AS status,
                coalesce(priority, 1000) AS priority,
                coalesce(models_count, 0) AS models_count,
                coalesce(groups_count, 0) AS groups_count,
                coalesce(proxy_port, 0) AS proxy_port,
                coalesce(session_saved, 0) AS session_saved,
                CASE WHEN length(trim(coalesce(cookies_json, ''))) > 2 THEN 1 ELSE 0 END AS has_cookies,
                CASE WHEN length(trim(coalesce(access_token, ''))) > 5 THEN 1 ELSE 0 END AS has_token,
                CASE WHEN length(trim(coalesce(api_key, ''))) > 3 THEN 1 ELSE 0 END AS has_api_key,
                last_verified_at,
                updated_at
            FROM stations
        """
        rows: list[dict[str, Any]] = []
        for r in con.execute(sql):
            d = str(r["domain"] or "").strip().lower()
            if not _valid_host(d):
                continue
            rows.append(dict(r) | {"domain": d})
        return rows
    finally:
        con.close()


def score_station(
    row: dict[str, Any],
    raw_meta: dict[str, Any] | None,
    biz: dict[str, Any] | None,
    st_state: dict[str, Any] | None,
) -> tuple[int, list[str]]:
    """Compute transparent traffic/reputation/infrastructure value score (higher = better)."""
    score = 0
    reasons: list[str] = []

    prio = int(row.get("priority") or 1000)
    if prio <= 50:
        score += 35
        reasons.append("top_priority<=50")
    elif prio <= 300:
        score += 25
        reasons.append("priority<=300")
    elif prio <= 600:
        score += 15
        reasons.append("priority<=600")
    elif prio <= 1000:
        score += 8
        reasons.append("priority<=1000")

    state_name = str((st_state or {}).get("state") or "")
    if state_name == "ACTIVE_VERIFIED":
        score += 30
        reasons.append("state=ACTIVE_VERIFIED")
    elif state_name == "ACTIVE_ENRICHED":
        score += 20
        reasons.append("state=ACTIVE_ENRICHED")
    elif state_name == "ACTIVE_LIGHT":
        score += 12
        reasons.append("state=ACTIVE_LIGHT")
    elif state_name == "DEGRADED":
        score -= 25
    elif state_name in ("ISOLATED", "ARCHIVED", "FLAGGED"):
        score -= 50

    consec_fail = int((st_state or {}).get("consec_fail") or 0)
    if consec_fail >= 3:
        score -= 20

    age_raw = str((biz or {}).get("domain_age_days") or "").strip()
    if age_raw.isdigit():
        age_days = int(age_raw)
        if age_days >= 365:
            score += 18
            reasons.append("domain>=1y")
        elif age_days >= 180:
            score += 12
            reasons.append("domain>=180d")
        elif age_days >= 60:
            score += 6

    if biz:
        for field, pts, tag in (
            ("telegram", 8, "has_tg"),
            ("recommended_qq_groups", 8, "has_qq"),
            ("docs_urls", 6, "has_docs"),
            ("status_page_url", 6, "has_status_page"),
            ("pay_methods", 6, "has_pay"),
            ("invoice_supported", 6, "invoice"),
            ("icp_no", 6, "icp"),
        ):
            if str(biz.get(field) or "").strip():
                score += pts
                reasons.append(tag)

    sys_type = row.get("system_type") or ""
    if sys_type in ("new-api", "sub2api"):
        score += 10
    elif sys_type in ("custom-relay", "anthropic-relay"):
        score += 5

    if int(row.get("models_count") or 0) > 0:
        score += 10
        reasons.append("has_models")

    if raw_meta and raw_meta.get("oauth_providers"):
        score += 8
        reasons.append("oauth=" + "+".join(raw_meta["oauth_providers"]))

    return score, reasons


def build_convergence_plan(
    vault_rows: list[dict[str, Any]],
    raw_index: dict[str, dict[str, Any]],
    states_map: dict[str, dict[str, Any]],
    biz_map: dict[str, dict[str, Any]],
    *,
    top_closed_n: int = 500,
    stale_hours: float = 72.0,
    now: datetime | None = None,
) -> dict[str, Any]:
    now_dt = now or datetime.now(timezone.utc)
    session_backfill: list[dict[str, Any]] = []
    oauth_fastlane: list[dict[str, Any]] = []
    closed_candidates: list[dict[str, Any]] = []
    excluded_counts: Counter[str] = Counter()
    policy_counts: Counter[str] = Counter()

    for row in vault_rows:
        domain = row["domain"]
        status = row["status"]
        sys_type = row["system_type"]
        gate = row["auth_gate"]
        raw_meta = raw_index.get(domain)
        biz = biz_map.get(domain)
        st_state = states_map.get(domain)
        score, reasons = score_station(row, raw_meta, biz, st_state)

        raw_pricing_cnt = int((raw_meta or {}).get("pricing_count") or 0)
        age_h = _parse_iso_age_hours((raw_meta or {}).get("fetched_at"), now_dt)
        is_raw_stale = age_h is None or age_h > stale_hours
        oauth_providers = list((raw_meta or {}).get("oauth_providers") or [])
        if (status == "PENDING_OAUTH" or gate == "oauth_only") and not oauth_providers:
            oauth_providers = ["panel_oauth"]

        base = {
            "domain": domain,
            "score": score,
            "system_type": sys_type,
            "auth_gate": gate,
            "status": status,
            "priority": int(row.get("priority") or 1000),
            "models_count": int(row.get("models_count") or 0),
            "raw_pricing_count": raw_pricing_cnt,
            "state": (st_state or {}).get("state") or "UNKNOWN",
            "oauth_providers": oauth_providers,
            "reasons": reasons[:8],
        }

        if status == "LOGGED_IN" and (row["has_cookies"] or row["has_token"]):
            need_backfill = raw_pricing_cnt == 0 or base["models_count"] == 0 or is_raw_stale
            if need_backfill:
                policy_counts["session_backfill_needed"] += 1
                session_backfill.append(
                    base
                    | {
                        "backfill_reason": (
                            "missing_raw_pricing"
                            if raw_pricing_cnt == 0
                            else ("zero_models" if base["models_count"] == 0 else "stale_gt_72h")
                        )
                    }
                )
            else:
                policy_counts["session_fresh_and_priced"] += 1
            continue

        if status in _EXCLUDED_STATUSES or gate in _EXCLUDED_GATES:
            excluded_counts[f"{status}:{gate}"] += 1
            continue

        if oauth_providers:
            policy_counts["oauth_fastlane"] += 1
            channel_source = "status_alt_oauth" if status in ("PENDING_SEMI_AUTO", "PENDING_EMAIL") else "oauth_only"
            oauth_fastlane.append(base | {"oauth_source": channel_source})
            continue

        if status in ("PENDING_SEMI_AUTO", "PENDING_EMAIL"):
            if gate == "waf_blocked":
                excluded_counts["waf_blocked_hold"] += 1
                continue
            closed_candidates.append(base)
        else:
            policy_counts[f"other:{status}"] += 1

    # Prioritize missing raw pricing & high value score first in session backfill
    session_backfill.sort(
        key=lambda x: (
            0 if x["raw_pricing_count"] == 0 else (1 if x["models_count"] == 0 else 2),
            -x["score"],
            x["priority"],
            x["domain"],
        )
    )
    oauth_fastlane.sort(
        key=lambda x: (
            0 if x["oauth_source"] == "status_alt_oauth" else 1,
            -x["score"],
            x["priority"],
            x["domain"],
        )
    )
    closed_candidates.sort(key=lambda x: (-x["score"], x["priority"], x["domain"]))

    top_closed = closed_candidates[: max(0, top_closed_n)]
    long_tail_closed = closed_candidates[max(0, top_closed_n) :]
    policy_counts["top_closed_semi_auto"] = len(top_closed)
    policy_counts["long_tail_price_undisclosed"] = len(long_tail_closed)

    return {
        "schema": 1,
        "generated_at": now_dt.isoformat(timespec="seconds"),
        "policy": {
            "top_closed_limit": top_closed_n,
            "long_tail_display_label": "价格未公开",
            "stale_hours": stale_hours,
        },
        "summary": {
            "vault_total": len(vault_rows),
            "raw_snapshots_indexed": len(raw_index),
            "session_backfill_total": len(session_backfill),
            "session_missing_raw_pricing": sum(1 for x in session_backfill if x["raw_pricing_count"] == 0),
            "oauth_fastlane_total": len(oauth_fastlane),
            "oauth_from_turnstile_or_email_queue": sum(1 for x in oauth_fastlane if x["oauth_source"] == "status_alt_oauth"),
            "top_closed_semi_auto_total": len(top_closed),
            "long_tail_price_undisclosed_total": len(long_tail_closed),
            "policy_counts": dict(policy_counts),
            "excluded_top": dict(excluded_counts.most_common(12)),
        },
        "session_backfill": session_backfill,
        "oauth_fastlane": oauth_fastlane,
        "top_closed_semi_auto": top_closed,
        "long_tail_sample": long_tail_closed[:50],
    }


def _write_csv(path: Path, rows: list[dict[str, Any]], cols: tuple[str, ...]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(cols)
        for r in rows:
            vals = []
            for c in cols:
                v = r.get(c, "")
                if isinstance(v, list):
                    v = "|".join(str(x) for x in v)
                vals.append(v)
            w.writerow(vals)
    tmp.replace(path)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--vault-db", type=Path, default=DEFAULT_VAULT_DB)
    ap.add_argument("--raw-dir", type=Path, default=RAW_DIR)
    ap.add_argument("--ops-dir", type=Path, default=OPS_DIR)
    ap.add_argument("--top-n", type=int, default=500)
    ap.add_argument("--workers", type=int, default=12)
    args = ap.parse_args()

    vault_rows = load_vault_metadata(args.vault_db)
    raw_index = load_raw_index(args.raw_dir, workers=args.workers)
    states_map = load_station_states(args.ops_dir)
    biz_map = load_business_profiles(args.ops_dir)
    plan = build_convergence_plan(
        vault_rows,
        raw_index,
        states_map,
        biz_map,
        top_closed_n=args.top_n,
    )

    args.ops_dir.mkdir(parents=True, exist_ok=True)
    out_json = args.ops_dir / "pareto-closed-convergence.json"
    compact = {
        "schema": plan["schema"],
        "generated_at": plan["generated_at"],
        "policy": plan["policy"],
        "summary": plan["summary"],
        "top_closed_semi_auto_top50": plan["top_closed_semi_auto"][:50],
        "oauth_fastlane_top50": plan["oauth_fastlane"][:50],
        "session_backfill_top50": plan["session_backfill"][:50],
    }
    tmp = out_json.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(compact, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(out_json)

    _write_csv(
        args.ops_dir / "pareto-top500-closed.csv",
        plan["top_closed_semi_auto"],
        ("domain", "score", "system_type", "auth_gate", "status", "priority", "state", "models_count", "reasons"),
    )
    _write_csv(
        args.ops_dir / "pareto-oauth-fastlane.csv",
        plan["oauth_fastlane"],
        ("domain", "score", "oauth_source", "oauth_providers", "system_type", "auth_gate", "status", "priority", "state"),
    )
    _write_csv(
        args.ops_dir / "pareto-session-backfill.csv",
        plan["session_backfill"],
        ("domain", "score", "backfill_reason", "system_type", "raw_pricing_count", "models_count", "priority", "state"),
    )

    print(json.dumps(plan["summary"], ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
