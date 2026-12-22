#!/usr/bin/env python3
"""Cold-sync benchmark and full numeric reconciliation for the Stage 1C shadow fact store.

Strictly READ-ONLY on `--root` (NEVER modifies any file inside `--root`).
Syncs upstream inputs into an isolated shadow SQLite DB, benchmarks cold sync & SQL query
latency, and reconciles `quote_facts`, `station_decisions`, `station_raw_meta`, and
`catalog_models` against `v2/apps/web/public/_internal_snap/procurement-catalog.json` and
`stations.json` (read-only comparison ONLY).
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
import math
from pathlib import Path
import sqlite3
import sys
import time
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import fact_store as FS  # noqa: E402


def _finite(v: Any) -> float | None:
    if isinstance(v, bool) or v is None:
        return None
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _price_close(a: float | None, b: float | None, *, abs_tol: float = 2e-4, rel_tol: float = 1e-3) -> bool:
    if a is None and b is None:
        return True
    if a is None or b is None:
        return False
    return abs(a - b) <= max(abs_tol, rel_tol * max(abs(a), abs(b)))


def _remove_db_files(db_path: Path) -> None:
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(db_path) + suffix)
        if p.exists():
            p.unlink()


def _audit_zero_secrets(con: sqlite3.Connection) -> dict[str, int]:
    """Verify zero secret/email/host-path strings exist in sampled/full text columns of the shadow DB."""
    violations: Counter[str] = Counter()
    checks = [
        ("station_identity", "SELECT domain, canonical_domain, system_type FROM station_identity"),
        ("station_alias", "SELECT alias_domain, canonical_domain, merge_reason FROM station_alias"),
        ("station_raw_meta", "SELECT domain, system_name, display_name, currency, all_groups_json FROM station_raw_meta"),
        ("catalog_models", "SELECT domain, group_name, model_name, source FROM catalog_models"),
        ("station_decisions", "SELECT domain, canonical_domain, decision, reason FROM station_decisions"),
        (
            "quote_facts_distinct",
            "SELECT DISTINCT domain, raw_model, model_slug, group_name, fx_source FROM quote_facts",
        ),
    ]
    for tbl, sql in checks:
        for row in con.execute(sql):
            for val in row:
                if isinstance(val, str) and val and not FS._is_safe_text(val):
                    violations[tbl] += 1
                    break
    return dict(violations)


def _compare_pair(
    pc_row: dict[str, Any],
    qf_row: dict[str, Any],
) -> tuple[bool, list[str], float]:
    """Compare (inCny, outCny, callCny) between a procurement-catalog row and a quote_facts row.

    Returns `(is_match, mismatched_fields, max_rel_diff)`.
    """
    pc_kind = str(pc_row.get("kind") or "").strip().lower()
    qf_kind = str(qf_row.get("kind") or "").strip().lower()
    pc_in = _finite(pc_row.get("inCny"))
    pc_out = _finite(pc_row.get("outCny"))
    pc_call = _finite(pc_row.get("callCny"))
    qf_in = _finite(qf_row.get("input_cny"))
    qf_out = _finite(qf_row.get("output_cny"))
    qf_call = _finite(qf_row.get("call_cny"))

    diffs: list[str] = []
    max_rel = 0.0

    def _chk(name: str, a: float | None, b: float | None, atol: float) -> None:
        nonlocal max_rel
        if not _price_close(a, b, abs_tol=atol, rel_tol=1e-3):
            diffs.append(name)
            if a is not None and b is not None and max(abs(a), abs(b)) > 0:
                max_rel = max(max_rel, abs(a - b) / max(abs(a), abs(b)))
            else:
                max_rel = max(max_rel, 1.0)

    if pc_kind and qf_kind and pc_kind != qf_kind:
        diffs.append("kind")
        max_rel = 1.0

    if pc_kind == "call" or (pc_call is not None and pc_in is None):
        _chk("callCny", pc_call, qf_call, 1e-5)
    else:
        _chk("inCny", pc_in, qf_in, 2e-4)
        # Note: procurement-catalog backfills missing output price with input price when output is null
        eff_qf_out = qf_out if qf_out is not None else qf_in
        if pc_out is not None or qf_out is not None:
            if not _price_close(pc_out, qf_out, abs_tol=2e-4, rel_tol=1e-3):
                # Still flag if genuinely different even after null-output compatibility check
                if not (qf_out is None and _price_close(pc_out, eff_qf_out, abs_tol=2e-4, rel_tol=1e-3)):
                    _chk("outCny", pc_out, qf_out, 2e-4)

    return len(diffs) == 0, diffs, round(max_rel, 6)


def _classify_price_delta(
    pc_row: dict[str, Any],
    qf_row: dict[str, Any],
    raw_meta: dict[str, Any] | None,
    mismatched_fields: list[str],
) -> tuple[str, str]:
    note = str(pc_row.get("verifiedNote") or "")
    logged_in = bool(pc_row.get("loggedIn"))
    pc_wr = _finite(pc_row.get("walletRate"))
    rm_tp = _finite((raw_meta or {}).get("topup_price"))
    fx_amb = bool((raw_meta or {}).get("fx_ambiguous"))

    if "kind" in mismatched_fields:
        return (
            "kind_mismatch",
            f"pc kind={pc_row.get('kind')} vs fact_store kind={qf_row.get('kind')}",
        )
    if (
        str(qf_row.get("fx_source") or "") == "unknown_topup_price"
        and _finite(qf_row.get("input_cny")) is None
        and _finite(qf_row.get("call_cny")) is None
    ):
        return (
            "unknown_topup_price_null_cny_in_raw",
            f"raw snapshot lacks valid status.price (fx_source=unknown_topup_price -> NULL CNY in fact_store, whereas pc retained {pc_row.get('callCny') or pc_row.get('inCny')})",
        )
    if fx_amb or ("汇率歧义" in note) or ("保守折算" in note):
        return (
            "fx_conflict_conservative_scale",
            f"procurement-catalog applied conservative USD_FX_CONFLICT scaling (walletRate={pc_wr} vs raw topup_price={rm_tp})",
        )
    if logged_in and ("登录实核" in note or "登录后" in note or (pc_wr is not None and rm_tp is not None and not _price_close(pc_wr, rm_tp, abs_tol=1e-3))):
        return (
            "post_login_rate_or_price_override",
            f"loggedIn=true post-login override (pc walletRate={pc_wr} vs public topup_price={rm_tp})",
        )
    if int(qf_row.get("is_primary_in_lane") or 0) == 0:
        return (
            "non_primary_group_stale_in_pc",
            f"non-primary group `{qf_row.get('group_name')}` in all_groups: fact_store computed canonical pricing.py price while build_procurement_catalog.py:1411-1428 skipped updating non-primary all_groups (or upstream changed)",
        )
    if pc_wr is not None and rm_tp is not None and not _price_close(pc_wr, rm_tp, abs_tol=1e-3):
        return (
            "wallet_rate_drift_since_sop_run",
            f"pc walletRate={pc_wr} vs current raw topup_price={rm_tp}",
        )
    return (
        "upstream_price_drift_or_rounding",
        f"fields={','.join(mismatched_fields)} (raw snapshot updated since earlier SOP run)",
    )


def _select_best_qf_match(
    pc_row: dict[str, Any],
    cands: list[dict[str, Any]],
) -> dict[str, Any]:
    if len(cands) == 1:
        return cands[0]
    pc_kind = str(pc_row.get("kind") or "").strip().lower()
    same_kind = [c for c in cands if str(c.get("kind") or "").lower() == pc_kind]
    pool = same_kind or cands
    # Prefer exact price match if multiple lanes/tiers exist, else primary in lane
    for c in pool:
        ok, _, _ = _compare_pair(pc_row, c)
        if ok:
            return c
    pool.sort(key=lambda c: (-int(c.get("is_primary_in_lane") or 0), str(c.get("lane") or "")))
    return pool[0]


def reconcile(
    root: Path,
    db_path: Path,
    *,
    out_path: Path | None = None,
    run_id: str | None = None,
    keep_existing: bool = False,
) -> dict[str, Any]:
    root = Path(root)
    db_path = Path(db_path)
    target_out = Path(out_path) if out_path else (db_path.parent / "fact_store_reconciliation.json")
    target_out.parent.mkdir(parents=True, exist_ok=True)

    if not keep_existing:
        _remove_db_files(db_path)

    # 1. Cold sync benchmark
    t_sync0 = time.perf_counter()
    sync_summary = FS.sync_from_repo(root, db_path=db_path, run_id=run_id)
    cold_sync_seconds = round(time.perf_counter() - t_sync0, 4)
    rid = sync_summary["runId"]

    db_size_bytes = db_path.stat().st_size if db_path.exists() else 0

    # 2. Read-only SQL queries & timing
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    sql_timings_ms: dict[str, float] = {}
    t_sql_total0 = time.perf_counter()

    try:
        t0 = time.perf_counter()
        counts = {
            "rawFilesScanned": int(sync_summary["rawFilesScanned"]),
            "identities": int(con.execute("SELECT COUNT(*) FROM station_identity").fetchone()[0]),
            "identitiesListed": int(con.execute("SELECT COUNT(*) FROM station_identity WHERE unlisted = 0").fetchone()[0]),
            "identitiesUnlisted": int(con.execute("SELECT COUNT(*) FROM station_identity WHERE unlisted = 1").fetchone()[0]),
            "aliases": int(con.execute("SELECT COUNT(*) FROM station_alias").fetchone()[0]),
            "aliasesByReason": dict(
                con.execute("SELECT merge_reason, COUNT(*) FROM station_alias GROUP BY merge_reason").fetchall()
            ),
            "observations": int(con.execute("SELECT COUNT(*) FROM observations").fetchone()[0]),
            "stationRawMetaRows": int(con.execute("SELECT COUNT(*) FROM station_raw_meta").fetchone()[0]),
            "stationRawMetaUnlisted": int(con.execute("SELECT COUNT(*) FROM station_raw_meta WHERE unlisted = 1").fetchone()[0]),
            "stationRawMetaBySchema": dict(
                con.execute("SELECT pricing_schema, COUNT(*) FROM station_raw_meta GROUP BY pricing_schema").fetchall()
            ),
            "publicQuoteRowsTotal": int(
                con.execute("SELECT COUNT(*) FROM quote_facts WHERE visibility = 'public'").fetchone()[0]
            ),
            "publicQuoteRowsNonAnomaly": int(con.execute("SELECT COUNT(*) FROM v_public_quotes").fetchone()[0]),
            "publicQuoteRowsPrimaryInLane": int(
                con.execute("SELECT COUNT(*) FROM quote_facts WHERE visibility = 'public' AND is_primary_in_lane = 1").fetchone()[0]
            ),
            "publicQuoteRowsAlternateGroups": int(
                con.execute("SELECT COUNT(*) FROM quote_facts WHERE visibility = 'public' AND is_primary_in_lane = 0").fetchone()[0]
            ),
            "distinctDomainsInQuoteFacts": int(
                con.execute("SELECT COUNT(DISTINCT domain) FROM quote_facts WHERE visibility = 'public'").fetchone()[0]
            ),
            "distinctDomainsInPublicQuotesView": int(
                con.execute("SELECT COUNT(DISTINCT domain) FROM v_public_quotes").fetchone()[0]
            ),
            "catalogModelRowsTotal": int(con.execute("SELECT COUNT(*) FROM catalog_models").fetchone()[0]),
            "catalogModelRowsByVisibility": dict(
                con.execute("SELECT visibility, COUNT(*) FROM catalog_models GROUP BY visibility").fetchall()
            ),
            "catalogModelRowsWithGroup": int(
                con.execute("SELECT COUNT(*) FROM catalog_models WHERE group_name != ''").fetchone()[0]
            ),
            "multiGroupCatalogModelsDistinct": int(
                con.execute(
                    """SELECT COUNT(*) FROM (
                         SELECT domain, model_name, visibility
                         FROM catalog_models
                         WHERE group_name != ''
                         GROUP BY domain, model_name, visibility
                         HAVING COUNT(DISTINCT group_name) >= 2
                       )"""
                ).fetchone()[0]
            ),
            "multiGroupCatalogRows": int(
                con.execute(
                    """SELECT COALESCE(SUM(cnt), 0) FROM (
                         SELECT COUNT(*) AS cnt
                         FROM catalog_models
                         WHERE group_name != ''
                         GROUP BY domain, model_name, visibility
                         HAVING COUNT(DISTINCT group_name) >= 2
                       )"""
                ).fetchone()[0]
            ),
            "catalogOnlyDomains": int(con.execute("SELECT COUNT(*) FROM v_catalog_only_domains").fetchone()[0]),
            "screenedUnsafeItems": int(sync_summary.get("screenedUnsafeItems") or 0),
        }
        sql_timings_ms["summaryCountsMs"] = round((time.perf_counter() - t0) * 1000.0, 2)

        t0 = time.perf_counter()
        dec_by_decision: dict[str, int] = dict(
            con.execute(
                "SELECT decision, COUNT(*) FROM station_decisions WHERE run_id = ? GROUP BY decision",
                (rid,),
            ).fetchall()
        )
        dec_by_reason_nested: dict[str, dict[str, int]] = defaultdict(dict)
        dec_map: dict[str, dict[str, Any]] = {}
        for row in con.execute(
            "SELECT domain, canonical_domain, decision, reason, is_flagged, quote_count, model_count FROM station_decisions WHERE run_id = ?",
            (rid,),
        ):
            d = row["domain"]
            dec = row["decision"]
            rsn = row["reason"]
            dec_by_reason_nested[dec][rsn] = dec_by_reason_nested[dec].get(rsn, 0) + 1
            dec_map[d] = dict(row)
        sql_timings_ms["decisionsQueryMs"] = round((time.perf_counter() - t0) * 1000.0, 2)

        t0 = time.perf_counter()
        alias_map: dict[str, tuple[str, str]] = {
            row["alias_domain"]: (row["canonical_domain"], row["merge_reason"])
            for row in con.execute("SELECT alias_domain, canonical_domain, merge_reason FROM station_alias")
        }
        raw_meta_map: dict[str, dict[str, Any]] = {
            row["domain"]: dict(row)
            for row in con.execute(
                "SELECT domain, price, topup_price, usd_exchange_rate, currency, fx_ambiguous, self_use_mode, pricing_schema, unlisted FROM station_raw_meta"
            )
        }
        sql_timings_ms["aliasAndRawMetaQueryMs"] = round((time.perf_counter() - t0) * 1000.0, 2)

        # Load procurement-catalog.json & stations.json (READ-ONLY for comparison ONLY!)
        snap_dir = root / "v2" / "apps" / "web" / "public" / "_internal_snap"
        pc_path = snap_dir / "procurement-catalog.json"
        st_path = snap_dir / "stations.json"

        pc_doc = json.loads(pc_path.read_text(encoding="utf-8")) if pc_path.is_file() else {"projects": []}
        pc_rows_flat: list[tuple[str, dict[str, Any]]] = []
        target_doms: set[str] = set()
        for proj in pc_doc.get("projects") or []:
            pid = str((proj.get("meta") or {}).get("id") or "")
            for r in proj.get("rows") or []:
                dom = str(r.get("domain") or "").strip().lower()
                if not dom:
                    continue
                pc_rows_flat.append((pid, r))
                target_doms.add(dom)
                if dom in alias_map:
                    target_doms.add(alias_map[dom][0])

        # Batch SQL query for all target domains' quote_facts (measuring real SQL query performance!)
        t0 = time.perf_counter()
        qf_by_exact: dict[tuple[str, str, str], list[dict[str, Any]]] = defaultdict(list)
        qf_by_lower: dict[tuple[str, str, str], list[dict[str, Any]]] = defaultdict(list)
        qf_groups_by_dom_model: dict[tuple[str, str], set[str]] = defaultdict(set)
        qf_doms_present: set[str] = set()

        dom_list = sorted(target_doms)
        chunk_sz = 500
        for i in range(0, len(dom_list), chunk_sz):
            chunk = dom_list[i : i + chunk_sz]
            placeholders = ",".join("?" * len(chunk))
            for row in con.execute(
                f"""SELECT domain, raw_model, model_slug, group_name, lane, kind,
                           input_cny, output_cny, cache_cny, call_cny,
                           group_ratio, is_primary_in_lane, fx_source, is_anomaly
                    FROM quote_facts
                    WHERE visibility = 'public' AND domain IN ({placeholders})""",
                chunk,
            ):
                d_row = dict(row)
                dom = d_row["domain"]
                grp = d_row["group_name"]
                rm = d_row["raw_model"]
                rm_l = rm.lower()
                qf_doms_present.add(dom)
                qf_by_exact[(dom, grp, rm)].append(d_row)
                qf_by_lower[(dom, grp, rm_l)].append(d_row)
                qf_groups_by_dom_model[(dom, rm_l)].add(grp)
        sql_timings_ms["procurementQuoteLookupMs"] = round((time.perf_counter() - t0) * 1000.0, 2)

        t0 = time.perf_counter()
        unpriced_cat_by_dom_model: set[tuple[str, str]] = set()
        for i in range(0, len(dom_list), chunk_sz):
            chunk = dom_list[i : i + chunk_sz]
            placeholders = ",".join("?" * len(chunk))
            for row in con.execute(
                f"SELECT DISTINCT domain, LOWER(model_name) FROM catalog_models WHERE domain IN ({placeholders})",
                chunk,
            ):
                unpriced_cat_by_dom_model.add((row[0], row[1]))
        sql_timings_ms["catalogLookupMs"] = round((time.perf_counter() - t0) * 1000.0, 2)

        sql_query_seconds = round(time.perf_counter() - t_sql_total0, 4)

        # Zero-secret audit (separate from reconciliation SQL latency)
        t_aud0 = time.perf_counter()
        secret_violations = _audit_zero_secrets(con)
        sql_timings_ms["zeroSecretAuditMs"] = round((time.perf_counter() - t_aud0) * 1000.0, 2)
    finally:
        con.close()

    # 3. Compare stations.json (read-only) vs station_decisions
    stations_comparison: dict[str, Any] = {"available": False}
    if st_path.is_file():
        st_doc = json.loads(st_path.read_text(encoding="utf-8"))
        st_rows = st_doc.get("rows") or []
        snap_active = {str(r[0]).lower() for r in st_rows if isinstance(r, list) and len(r) > 6 and r[5] == "active"}
        snap_flagged = {
            str(r[0]).lower(): str(r[7] or "")
            for r in st_rows
            if isinstance(r, list) and len(r) > 7 and r[5] == "active" and (int(r[6] or 0) & 1)
        }
        snap_gateway = {str(r[0]).lower() for r in st_rows if isinstance(r, list) and len(r) > 5 and r[5] == "gateway"}

        fs_active = {d for d, r in dec_map.items() if r["decision"] in ("priced", "flagged")}
        fs_flagged = {d: r["reason"] for d, r in dec_map.items() if r["decision"] == "flagged"}
        fs_gateway = {d for d, r in dec_map.items() if r["decision"] == "gateway_only"}

        only_fs_flagged = sorted(set(fs_flagged.keys()) - set(snap_flagged.keys()))
        only_snap_flagged = sorted(set(snap_flagged.keys()) - set(fs_flagged.keys()))
        only_fs_active = sorted(fs_active - snap_active)
        only_snap_active = sorted(snap_active - fs_active)

        stations_comparison = {
            "available": True,
            "stationsJsonActive": len(snap_active),
            "factStoreActive": len(fs_active),
            "activeOverlap": len(snap_active & fs_active),
            "onlyInFactStoreActive": len(only_fs_active),
            "onlyInStationsJsonActive": len(only_snap_active),
            "onlyInFactStoreActiveSample": only_fs_active[:10],
            "onlyInStationsJsonActiveSample": [
                {"domain": d, "factStoreDecision": (dec_map.get(d) or {}).get("decision"), "reason": (dec_map.get(d) or {}).get("reason")}
                for d in only_snap_active[:10]
            ],
            "stationsJsonFlagged": len(snap_flagged),
            "factStoreFlagged": len(fs_flagged),
            "flaggedOverlap": len(set(snap_flagged.keys()) & set(fs_flagged.keys())),
            "onlyInFactStoreFlagged": len(only_fs_flagged),
            "onlyInStationsJsonFlagged": len(only_snap_flagged),
            "onlyInFactStoreFlaggedSample": [
                {"domain": d, "factStoreReason": fs_flagged[d]} for d in only_fs_flagged[:10]
            ],
            "onlyInStationsJsonFlaggedSample": [
                {
                    "domain": d,
                    "snapReason": snap_flagged[d],
                    "factStoreDecision": (dec_map.get(d) or {}).get("decision"),
                    "factStoreReason": (dec_map.get(d) or {}).get("reason"),
                }
                for d in only_snap_flagged[:10]
            ],
            "stationsJsonGateway": len(snap_gateway),
            "factStoreGatewayOnly": len(fs_gateway),
            "gatewayOverlap": len(snap_gateway & fs_gateway),
        }

    # 4. Full numeric reconciliation against procurement-catalog.json
    def _eval_entries(entries: list[tuple[str, dict[str, Any]]]) -> dict[str, Any]:
        exact_matches = 0
        exact_matches_primary_group = 0
        exact_matches_alternate_group = 0
        price_deltas = 0
        missing_count = 0
        mirror_canonical_matches = 0
        delta_by_reason: Counter[str] = Counter()
        concrete_diffs: list[dict[str, Any]] = []

        for pid, r in entries:
            dom = str(r.get("domain") or "").strip().lower()
            grp = str(r.get("group") or "").strip() or "default"
            rm = str(r.get("rawModel") or "").strip()
            rm_l = rm.lower()

            cands = qf_by_exact.get((dom, grp, rm)) or qf_by_lower.get((dom, grp, rm_l))
            if cands:
                qf = _select_best_qf_match(r, cands)
                ok, mismatch_fields, max_rel = _compare_pair(r, qf)
                if ok:
                    exact_matches += 1
                    if int(qf.get("is_primary_in_lane") or 0) == 1:
                        exact_matches_primary_group += 1
                    else:
                        exact_matches_alternate_group += 1
                else:
                    price_deltas += 1
                    rsn, detail = _classify_price_delta(r, qf, raw_meta_map.get(dom), mismatch_fields)
                    delta_by_reason[rsn] += 1
                    concrete_diffs.append({
                        "projectId": pid,
                        "domain": dom,
                        "group": grp,
                        "rawModel": rm,
                        "deltaType": "price_delta",
                        "reason": rsn,
                        "detail": detail,
                        "maxRelDiff": max_rel,
                        "loggedIn": bool(r.get("loggedIn")),
                        "pcPrices": {
                            "kind": r.get("kind"),
                            "inCny": _finite(r.get("inCny")),
                            "outCny": _finite(r.get("outCny")),
                            "callCny": _finite(r.get("callCny")),
                            "walletRate": _finite(r.get("walletRate")),
                        },
                        "factStorePrices": {
                            "kind": qf.get("kind"),
                            "inCny": _finite(qf.get("input_cny")),
                            "outCny": _finite(qf.get("output_cny")),
                            "callCny": _finite(qf.get("call_cny")),
                            "lane": qf.get("lane"),
                            "isPrimaryInLane": int(qf.get("is_primary_in_lane") or 0),
                            "fxSource": qf.get("fx_source"),
                        },
                    })
                continue

            # Not found directly under (dom, grp, rm)
            missing_count += 1
            dec = dec_map.get(dom)
            if dom in alias_map:
                canon_dom, merge_rsn = alias_map[dom]
                canon_cands = qf_by_exact.get((canon_dom, grp, rm)) or qf_by_lower.get((canon_dom, grp, rm_l))
                canon_match = False
                if canon_cands:
                    cqf = _select_best_qf_match(r, canon_cands)
                    canon_match, _, _ = _compare_pair(r, cqf)
                if canon_match:
                    mirror_canonical_matches += 1
                    rsn = "mirror_alias_matched_on_canonical"
                    detail = f"domain merged into canonical `{canon_dom}` ({merge_rsn}); price matches exactly on canonical host"
                else:
                    rsn = "mirror_alias_domain"
                    detail = f"domain merged into canonical `{canon_dom}` ({merge_rsn})"
            elif dec and dec["decision"] == "dropped":
                rsn = f"dropped_{dec['reason']}"
                detail = f"station_decisions={dec['decision']} ({dec['reason']})"
            elif dec and dec["decision"] == "gateway_only":
                rsn = f"gateway_only_{dec['reason']}"
                detail = f"station_decisions=gateway_only ({dec['reason']})"
            elif dom in qf_doms_present:
                avail_grps = sorted(qf_groups_by_dom_model.get((dom, rm_l), ()))
                if avail_grps:
                    rsn = "upstream_group_renamed_or_removed"
                    detail = f"model exists on `{dom}` under groups {avail_grps[:5]} instead of `{grp}`"
                elif (dom, rm_l) in unpriced_cat_by_dom_model:
                    rsn = "unpriced_or_placeholder_in_raw"
                    detail = f"model present in catalog_models only (unpriced/placeholder 37.5 or dropped by pricing.py)"
                elif bool(r.get("loggedIn")):
                    rsn = "post_login_only_or_delisted_in_public_raw"
                    detail = f"loggedIn=true row not present in current public data/raw/{dom}.json.gz"
                else:
                    rsn = "upstream_model_removed_from_raw"
                    detail = f"active station `{dom}` no longer lists `{rm}` in current data/raw"
            else:
                rsn = "domain_not_in_raw_or_active"
                detail = f"domain missing from quote_facts (decision={(dec or {}).get('decision')})"

            delta_by_reason[rsn] += 1
            concrete_diffs.append({
                "projectId": pid,
                "domain": dom,
                "group": grp,
                "rawModel": rm,
                "deltaType": "missing_from_quote_facts",
                "reason": rsn,
                "detail": detail,
                "maxRelDiff": 1.0,
                "loggedIn": bool(r.get("loggedIn")),
                "pcPrices": {
                    "kind": r.get("kind"),
                    "inCny": _finite(r.get("inCny")),
                    "outCny": _finite(r.get("outCny")),
                    "callCny": _finite(r.get("callCny")),
                    "walletRate": _finite(r.get("walletRate")),
                },
                "factStorePrices": None,
            })

        # Sort concrete diffs so genuine numeric deltas appear first (largest rel diff first),
        # and pick top-10 diverse concrete diffs (max 1 per domain) so multiple concrete failure modes are visible.
        reason_prio = {
            "non_primary_group_stale_in_pc": 0,
            "upstream_price_drift_or_rounding": 1,
            "fx_conflict_conservative_scale": 2,
            "kind_mismatch": 3,
            "post_login_rate_or_price_override": 4,
            "unknown_topup_price_null_cny_in_raw": 5,
        }
        concrete_diffs.sort(
            key=lambda d: (
                0 if d["deltaType"] == "price_delta" else 1,
                reason_prio.get(d["reason"], 9),
                -float(d.get("maxRelDiff") or 0.0),
                d["domain"],
                d["rawModel"],
            )
        )
        top10_overall: list[dict[str, Any]] = []
        seen_diff_doms: set[str] = set()
        seen_reasons_cap: Counter[str] = Counter()
        for d in concrete_diffs:
            if d["domain"] in seen_diff_doms or seen_reasons_cap[d["reason"]] >= 3:
                continue
            top10_overall.append(d)
            seen_diff_doms.add(d["domain"])
            seen_reasons_cap[d["reason"]] += 1
            if len(top10_overall) >= 10:
                break
        if len(top10_overall) < 10:
            for d in concrete_diffs:
                if d not in top10_overall:
                    top10_overall.append(d)
                    if len(top10_overall) >= 10:
                        break
        top10_price_deltas = [d for d in concrete_diffs if d["deltaType"] == "price_delta"][:10]
        return {
            "totalCompared": len(entries),
            "exactMatchCount": exact_matches,
            "exactMatchPrimaryGroup": exact_matches_primary_group,
            "exactMatchAlternateGroup": exact_matches_alternate_group,
            "deltaCount": price_deltas + missing_count,
            "priceDeltaCount": price_deltas,
            "missingCount": missing_count,
            "mirrorAliasCanonicalMatches": mirror_canonical_matches,
            "effectiveMatchIncludingMirrorCanonical": exact_matches + mirror_canonical_matches,
            "deltaByReason": dict(delta_by_reason.most_common()),
            "top10ConcreteDiffs": top10_overall,
            "top10PriceDeltas": top10_price_deltas,
        }

    # Unique (domain, group, rawModel) keys (preserving first occurrence)
    seen_keys: set[tuple[str, str, str]] = set()
    unique_entries: list[tuple[str, dict[str, Any]]] = []
    for pid, r in pc_rows_flat:
        k = (str(r.get("domain") or "").strip().lower(), str(r.get("group") or "").strip() or "default", str(r.get("rawModel") or "").strip())
        if k not in seen_keys:
            seen_keys.add(k)
            unique_entries.append((pid, r))

    recon_unique = _eval_entries(unique_entries)
    recon_all_rows = _eval_entries(pc_rows_flat)

    summary = {
        "schema": "fact_store_reconciliation_v1",
        "runId": rid,
        "parserVersion": FS.PARSER_VERSION,
        "timing": {
            "coldSyncSeconds": cold_sync_seconds,
            "coldSyncPhasesSeconds": sync_summary.get("phaseTimingSeconds") or {},
            "sqlQuerySeconds": sql_query_seconds,
            "sqlBreakdownMs": sql_timings_ms,
            "dbSizeBytes": db_size_bytes,
            "dbSizeMiB": round(db_size_bytes / (1024 * 1024), 2),
        },
        "counts": counts,
        "decisions": {
            "byDecision": dec_by_decision,
            "byDecisionAndReason": {k: dict(sorted(v.items(), key=lambda kv: (-kv[1], kv[0]))) for k, v in sorted(dec_by_reason_nested.items())},
        },
        "zeroSecretAudit": {
            "passed": len(secret_violations) == 0,
            "violationsByTable": secret_violations,
        },
        "stationsJsonComparison": stations_comparison,
        "procurementCatalogReconciliation": {
            "projectsCount": len(pc_doc.get("projects") or []),
            "totalCatalogRows": len(pc_rows_flat),
            "uniqueDomainGroupRawModelKeys": len(unique_entries),
            "byUniqueKey": recon_unique,
            "byAllRows": {
                k: v
                for k, v in recon_all_rows.items()
                if k not in ("top10ConcreteDiffs", "top10PriceDeltas")
            },
        },
    }

    target_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Benchmark & reconcile shadow fact store against live local snapshots.")
    parser.add_argument("--root", type=Path, default=ROOT, help="Read-only source repository root.")
    parser.add_argument("--db", type=Path, default=FS.DEFAULT_DB, help="Target shadow SQLite DB path.")
    parser.add_argument("--out", type=Path, default=None, help="Output JSON summary path (default: <db_dir>/fact_store_reconciliation.json).")
    parser.add_argument("--run-id", type=str, default=None, help="Explicit run ID.")
    parser.add_argument("--keep-existing", action="store_true", help="Do not delete existing shadow DB before syncing.")
    args = parser.parse_args(argv)

    rep = reconcile(
        args.root,
        args.db,
        out_path=args.out,
        run_id=args.run_id,
        keep_existing=args.keep_existing,
    )
    compact_stdout = {
        "runId": rep["runId"],
        "timing": rep["timing"],
        "counts": rep["counts"],
        "decisions": rep["decisions"]["byDecision"],
        "zeroSecretAudit": rep["zeroSecretAudit"],
        "stationsJsonComparison": {
            k: v
            for k, v in rep["stationsJsonComparison"].items()
            if not k.endswith("Sample")
        },
        "procurementUniqueKey": {
            k: v
            for k, v in rep["procurementCatalogReconciliation"]["byUniqueKey"].items()
            if k not in ("top10ConcreteDiffs", "top10PriceDeltas")
        },
        "outJson": str(args.out if args.out else (Path(args.db).parent / "fact_store_reconciliation.json")),
    }
    print(json.dumps(compact_stdout, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
