#!/usr/bin/env python3
"""
Builds compact internal read-replica JSON snapshots under `v2/apps/web/public/_internal_snap/`
from a local SQLite replica of Cloudflare D1.

Security note:
  External HTTP requests to `/_internal_snap/*` are strictly rejected with HTTP 403 in Worker `index.ts`.
  Only the Worker itself reads these files via `env.ASSETS.fetch(...)` and caches them in isolate memory,
  eliminating >99.8% of D1 row reads and keeping the entire portal online even if D1 free tier hits quota.
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import sys
from pathlib import Path

ROOT = Path(r"d:\workspace\中转\relay-compare")
LOCAL_D1 = (
    ROOT
    / r"v2\apps\worker\.wrangler\state\v3\d1\miniflare-D1DatabaseObject"
    / "7871a176a648c653b28683888eaf9c7559256af5ec5f7930b0f801ac84f0b445.sqlite"
)
SCRATCH = Path(
    r"C:\Users\54736\.gemini\antigravity\brain\3b010921-c90c-4799-be59-11d81c678415\scratch"
)
DELTA_DIR = SCRATCH / "d1_delta_w6"
MIGRATIONS_DIR = ROOT / r"v2\apps\worker\migrations"
SELF_ADS_SQL = SCRATCH / "update_self_ads.sql"
WORK_DB = SCRATCH / "snap_source_prod_parity.sqlite"
OUT_DIR = ROOT / r"v2\apps\web\public\_internal_snap"


def apply_sql_file(con: sqlite3.Connection, path: Path) -> None:
    if not path.exists():
        print(f"  [skip missing] {path}")
        return
    sql = path.read_text(encoding="utf-8-sig")
    try:
        con.executescript(sql)
        print(f"  [applied] {path.name} ({path.stat().st_size:,} bytes)")
    except sqlite3.OperationalError as e:
        # Handle idempotent migration errors (e.g. duplicate column/index) gracefully
        print(f"  [partial/warn] {path.name}: {e}")


def round_opt(v: object, digits: int = 4) -> float | None:
    if v is None:
        return None
    try:
        f = float(v)
        if not (f == f):  # NaN
            return None
        return round(f, digits)
    except (TypeError, ValueError):
        return None


def write_json(path: Path, data: object) -> int:
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    path.write_bytes(raw)
    print(f"  -> {path.name}: {len(raw):,} bytes ({len(raw)/1024:.1f} KB)")
    return len(raw)


def main() -> None:
    if not LOCAL_D1.exists():
        sys.exit(f"Missing local D1 sqlite: {LOCAL_D1}")

    print(f"1. Copying local D1 replica -> {WORK_DB}")
    shutil.copy2(LOCAL_D1, WORK_DB)

    con = sqlite3.connect(str(WORK_DB))
    con.row_factory = sqlite3.Row

    print("2. Applying production parity deltas & migrations...")
    for mig in [
        MIGRATIONS_DIR / "0002_intel_submissions.sql",
        MIGRATIONS_DIR / "0003_user_vault.sql",
        MIGRATIONS_DIR / "0004_station_governance.sql",
        MIGRATIONS_DIR / "0005_ad_slots.sql",
        MIGRATIONS_DIR / "0006_shield_clicks.sql",
    ]:
        apply_sql_file(con, mig)

    if DELTA_DIR.exists():
        for sql_file in sorted(DELTA_DIR.glob("*.sql")):
            apply_sql_file(con, sql_file)

    if SELF_ADS_SQL.exists():
        apply_sql_file(con, SELF_ADS_SQL)

    con.commit()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for old in OUT_DIR.glob("*.json"):
        old.unlink()

    cur = con.cursor()

    # Meta
    meta_map = {r["key"]: r["value"] for r in cur.execute("SELECT key, value FROM meta").fetchall()}

    # Corpus stats
    corpus_row = cur.execute(
        """
        SELECT
          COUNT(*) AS total_indexed,
          SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 THEN 1 ELSE 0 END) AS active_gateways,
          SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND (claude_mon IS NOT NULL OR gpt_mon IS NOT NULL OR ds_mon IS NOT NULL) THEN 1 ELSE 0 END) AS priced_stations,
          SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 AND verif_level IN ('L2+', 'L4+') THEN 1 ELSE 0 END) AS verified_stations,
          SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_stations,
          SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND has_free = 1 THEN 1 ELSE 0 END) AS free_stations
        FROM stations
        """
    ).fetchone()

    # Models (all station_count > 0)
    model_rows = cur.execute(
        """
        SELECT slug, canonical, display_name, family, is_flagship, flagship_order,
               official_in_cny, official_out_cny, official_cache_cny,
               station_count, median_monthly_cny, cheapest_monthly_cny,
               cheapest_domain, recommended_domain
        FROM models
        WHERE station_count > 0
        ORDER BY is_flagship DESC, flagship_order ASC, station_count DESC, canonical ASC
        """
    ).fetchall()

    fam_counts: dict[str, int] = {}
    models_compact = []
    flagships = []
    for r in model_rows:
        fam = r["family"] or "other"
        fam_counts[fam] = fam_counts.get(fam, 0) + 1
        models_compact.append(
            [
                r["slug"],
                r["canonical"],
                r["display_name"],
                fam,
                1 if r["is_flagship"] else 0,
                round_opt(r["official_in_cny"], 4),
                round_opt(r["official_out_cny"], 4),
                round_opt(r["official_cache_cny"], 4),
                int(r["station_count"] or 0),
                round_opt(r["median_monthly_cny"], 2),
                round_opt(r["cheapest_monthly_cny"], 2),
                r["cheapest_domain"] or None,
                r["recommended_domain"] or None,
            ]
        )
        if r["is_flagship"] and len(flagships) < 8:
            flagships.append(
                {
                    "slug": r["slug"],
                    "canonical": r["canonical"],
                    "displayName": r["display_name"],
                    "family": fam,
                    "stationCount": int(r["station_count"] or 0),
                    "officialInCny": round_opt(r["official_in_cny"], 4),
                    "officialOutCny": round_opt(r["official_out_cny"], 4),
                    "officialCacheCny": round_opt(r["official_cache_cny"], 4),
                    "medianMonthlyCny": round_opt(r["median_monthly_cny"], 2),
                }
            )

    families_sorted = sorted(
        [{"id": k, "count": v} for k, v in fam_counts.items()],
        key=lambda x: (-x["count"], x["id"]),
    )
    total_models = len(model_rows)

    # Ad slots
    ad_rows = cur.execute(
        """
        SELECT id, placement, badge, title, subtitle, target_url, station_domain,
               promo_code, cta_label, accent, priority, is_active, starts_at, ends_at, updated_at
        FROM ad_slots
        WHERE is_active = 1
        ORDER BY priority ASC, id ASC
        """
    ).fetchall()
    ad_slots = [
        {
            "id": int(r["id"]),
            "placement": r["placement"],
            "badge": r["badge"],
            "title": r["title"],
            "subtitle": r["subtitle"],
            "targetUrl": r["target_url"],
            "stationDomain": r["station_domain"],
            "promoCode": r["promo_code"],
            "ctaLabel": r["cta_label"],
            "accent": r["accent"],
            "priority": int(r["priority"] or 100),
            "isActive": bool(r["is_active"]),
            "startsAt": r["starts_at"],
            "endsAt": r["ends_at"],
            "updatedAt": r["updated_at"],
        }
        for r in ad_rows
    ]

    # Price changes (all valid rows, typically ~1,992 rows)
    change_rows = cur.execute(
        """
        SELECT id, station_domain, station_name, model_slug, model_name, change_type,
               old_in_cny, new_in_cny, pct_delta, occurred_at
        FROM price_changes
        WHERE (COALESCE(old_in_cny, 0) > 0 OR COALESCE(new_in_cny, 0) > 0)
        ORDER BY occurred_at DESC, id DESC
        LIMIT 2500
        """
    ).fetchall()
    changes_compact = [
        [
            int(r["id"]),
            r["station_domain"],
            r["station_name"],
            r["model_slug"],
            r["model_name"],
            r["change_type"],
            round_opt(r["old_in_cny"], 6),
            round_opt(r["new_in_cny"], 6),
            round_opt(r["pct_delta"], 2),
            r["occurred_at"],
        ]
        for r in change_rows
    ]

    # Governance overrides
    gov_map: dict[str, str] = {}
    try:
        for r in cur.execute("SELECT domain, brand_cluster FROM station_governance WHERE brand_cluster IS NOT NULL").fetchall():
            if r["brand_cluster"]:
                gov_map[r["domain"]] = r["brand_cluster"]
    except sqlite3.OperationalError:
        pass

    # Reviews aggregates
    rev_map: dict[str, tuple[int, float | None]] = {}
    try:
        for r in cur.execute("SELECT station_domain, COUNT(*) AS cnt, AVG(rating) AS avg_r FROM reviews GROUP BY station_domain").fetchall():
            rev_map[r["station_domain"]] = (int(r["cnt"]), round_opt(r["avg_r"], 2))
    except sqlite3.OperationalError:
        pass

    # Stations: ALL active/verified/flagged + top 600 gateways (by score, traffic_rank)
    st_rows = cur.execute(
        """
        SELECT s.domain, s.name, s.grade, s.score, s.stage, s.status, s.is_flagged, s.flag_reason,
               s.uptime_30d, s.median_ms, s.p90_ms, s.hb_strip, s.traffic_rank, s.domain_age_days,
               s.stability_score, s.off_pct, s.cheaper_pct, s.topup_price, s.verif_level,
               s.verif_tps, s.verif_ttft_ms, s.verif_cache_rate, s.model_count, s.group_count,
               s.has_free, s.has_web_chat, s.has_caveat_groups, s.has_anthropic, s.cache_coverage,
               s.claude_mon, s.claude_in, s.claude_out,
               s.gpt_mon, s.gpt_in, s.gpt_out,
               s.ds_mon, s.ds_in, s.ds_out,
               s.dims_compact, s.fetched_at, s.updated_at,
               d.server_address, d.topup_note
        FROM stations s
        LEFT JOIN station_details d ON d.domain = s.domain
        WHERE (s.status = 'active' AND s.is_flagged = 0)
           OR s.is_flagged = 1
           OR s.verif_level IN ('L2+', 'L4+')
        ORDER BY s.score DESC, COALESCE(s.traffic_rank, 99999999) ASC, s.domain ASC
        """
    ).fetchall()

    seen_domains = {r["domain"] for r in st_rows}

    gw_rows = cur.execute(
        """
        SELECT s.domain, s.name, s.grade, s.score, s.stage, s.status, s.is_flagged, s.flag_reason,
               s.uptime_30d, s.median_ms, s.p90_ms, s.hb_strip, s.traffic_rank, s.domain_age_days,
               s.stability_score, s.off_pct, s.cheaper_pct, s.topup_price, s.verif_level,
               s.verif_tps, s.verif_ttft_ms, s.verif_cache_rate, s.model_count, s.group_count,
               s.has_free, s.has_web_chat, s.has_caveat_groups, s.has_anthropic, s.cache_coverage,
               s.claude_mon, s.claude_in, s.claude_out,
               s.gpt_mon, s.gpt_in, s.gpt_out,
               s.ds_mon, s.ds_in, s.ds_out,
               s.dims_compact, s.fetched_at, s.updated_at,
               d.server_address, d.topup_note
        FROM stations s
        LEFT JOIN station_details d ON d.domain = s.domain
        WHERE s.status IN ('active', 'gateway') AND s.is_flagged = 0
          AND s.claude_mon IS NULL AND s.gpt_mon IS NULL AND s.ds_mon IS NULL
        ORDER BY CASE WHEN s.traffic_rank IS NOT NULL THEN 0 ELSE 1 END ASC,
                 s.score DESC, COALESCE(s.traffic_rank, 99999999) ASC, s.domain ASC
        LIMIT 800
        """
    ).fetchall()

    all_st_rows = list(st_rows)
    for r in gw_rows:
        if r["domain"] not in seen_domains:
            seen_domains.add(r["domain"])
            all_st_rows.append(r)

    # Compact station tuple format (42 elements, documented in v2/apps/worker/src/lib/snapshot.ts)
    stations_compact = []
    domain_to_idx: dict[str, int] = {}
    for idx, r in enumerate(all_st_rows):
        dom = r["domain"]
        domain_to_idx[dom] = idx
        rv = rev_map.get(dom, (0, None))
        flags = (
            (1 if r["is_flagged"] else 0)
            | ((1 if r["has_free"] else 0) << 1)
            | ((1 if r["has_web_chat"] else 0) << 2)
            | ((1 if r["has_caveat_groups"] else 0) << 3)
            | ((1 if r["has_anthropic"] else 0) << 4)
        )
        # Compact server_address only if it differs from https://<dom>
        srv = (r["server_address"] or "").strip().rstrip("/")
        if srv.lower() in ("", f"https://{dom}", f"http://{dom}"):
            srv = ""
        stations_compact.append(
            [
                dom,                                    # 0
                r["name"],                              # 1
                r["grade"],                             # 2
                round_opt(r["score"], 2) or 0,          # 3
                int(r["stage"] or 1),                   # 4
                r["status"],                            # 5
                flags,                                  # 6 bitmask: flagged|free|web|caveat|anthropic
                r["flag_reason"] or "",                 # 7
                round_opt(r["uptime_30d"], 2),          # 8
                int(r["median_ms"]) if r["median_ms"] is not None else None,  # 9
                int(r["p90_ms"]) if r["p90_ms"] is not None else None,        # 10
                r["hb_strip"] or "............",        # 11
                int(r["traffic_rank"]) if r["traffic_rank"] is not None else None,      # 12
                int(r["domain_age_days"]) if r["domain_age_days"] is not None else None,# 13
                int(r["stability_score"] if r["stability_score"] is not None else 100), # 14
                round_opt(r["off_pct"], 2),             # 15
                round_opt(r["cheaper_pct"], 2),         # 16
                round_opt(r["topup_price"], 3),         # 17
                r["verif_level"] or "L0",               # 18
                round_opt(r["verif_tps"], 2),           # 19
                int(r["verif_ttft_ms"]) if r["verif_ttft_ms"] is not None else None,    # 20
                round_opt(r["verif_cache_rate"], 4),    # 21
                int(r["model_count"] or 0),             # 22
                int(r["group_count"] or 1),             # 23
                int(r["cache_coverage"]) if r["cache_coverage"] is not None else None,  # 24
                round_opt(r["claude_mon"], 2),          # 25
                round_opt(r["claude_in"], 4),           # 26
                round_opt(r["claude_out"], 4),          # 27
                round_opt(r["gpt_mon"], 2),             # 28
                round_opt(r["gpt_in"], 4),              # 29
                round_opt(r["gpt_out"], 4),             # 30
                round_opt(r["ds_mon"], 2),              # 31
                round_opt(r["ds_in"], 4),               # 32
                round_opt(r["ds_out"], 4),              # 33
                r["dims_compact"] or "50,50,50,50,50,50,50",  # 34
                r["fetched_at"] or "",                  # 35
                r["updated_at"] or "",                  # 36
                gov_map.get(dom, ""),                   # 37 brand_cluster override
                rv[0],                                  # 38 review_count
                rv[1],                                  # 39 review_avg
                srv,                                    # 40 custom server_address (if != https://dom)
                (r["topup_note"] or "")[:120],          # 41 topup_note
            ]
        )

    # Top verifications map (for /sites/:domain fallback)
    verif_rows = cur.execute(
        """
        SELECT station_domain, tier, verdict, model_slug, uptime_24h, ttft_ms, tps,
               cache_hit_rate, iq_passed, iq_total, source_name, summary, proof_url, verified_at
        FROM verifications
        ORDER BY verified_at DESC
        """
    ).fetchall()
    verifs_by_dom: dict[str, list] = {}
    for r in verif_rows:
        d = r["station_domain"]
        lst = verifs_by_dom.setdefault(d, [])
        if len(lst) >= 6:
            continue
        lst.append(
            [
                r["tier"],
                r["verdict"],
                r["model_slug"],
                round_opt(r["uptime_24h"], 2),
                int(r["ttft_ms"]) if r["ttft_ms"] is not None else None,
                round_opt(r["tps"], 2),
                round_opt(r["cache_hit_rate"], 4),
                int(r["iq_passed"]) if r["iq_passed"] is not None else None,
                int(r["iq_total"]) if r["iq_total"] is not None else None,
                r["source_name"],
                r["summary"] or None,
                r["proof_url"] or None,
                r["verified_at"],
            ]
        )

    print("\n3. Writing internal snapshot files...")
    total_bytes = 0

    core_payload = {
        "schema": 1,
        "dataVersion": meta_map.get("data_version", "snap-v1"),
        "updatedAt": meta_map.get("last_ingest_at", ""),
        "corpus": {
            "totalIndexed": int(corpus_row["total_indexed"] or 0),
            "activeGateways": int(corpus_row["active_gateways"] or 0),
            "pricedStations": int(corpus_row["priced_stations"] or 0),
            "totalModels": total_models,
            "verifiedStations": int(corpus_row["verified_stations"] or 0),
            "flaggedStations": int(corpus_row["flagged_stations"] or 0),
            "freeStations": int(corpus_row["free_stations"] or 0),
        },
        "flagships": flagships,
        "families": families_sorted,
        "adSlots": ad_slots,
        "changes": changes_compact,
        "verifications": verifs_by_dom,
    }
    total_bytes += write_json(OUT_DIR / "core.json", core_payload)
    total_bytes += write_json(OUT_DIR / "stations.json", {"schema": 1, "rows": stations_compact})
    total_bytes += write_json(OUT_DIR / "models.json", {"schema": 1, "rows": models_compact})

    # Market quote snapshots for all 6 flagship models
    # Lane enum: 0=standard, 1=caveat, 2=welfare; Kind enum: 0=token, 1=call
    lane_id = {"standard": 0, "caveat": 1, "welfare": 2}
    kind_id = {"token": 0, "call": 1}

    for f in flagships:
        slug = f["slug"]
        q_rows = cur.execute(
            """
            SELECT q.station_domain, q.group_name, q.group_ratio, q.lane, q.kind,
                   q.input_cny, q.output_cny, q.cache_cny, q.call_cny,
                   q.monthly_cny, q.savings_pct, q.is_free
            FROM quotes q
            JOIN stations s ON s.domain = q.station_domain
            WHERE q.model_slug = ? AND q.is_anomaly = 0
              AND s.status = 'active' AND s.is_flagged = 0
            ORDER BY q.station_domain ASC, COALESCE(q.monthly_cny, q.call_cny, q.input_cny, 999999) ASC
            """,
            (slug,),
        ).fetchall()
        compact_q = []
        for r in q_rows:
            s_idx = domain_to_idx.get(r["station_domain"])
            if s_idx is None:
                continue
            compact_q.append(
                [
                    s_idx,                                  # 0 station index into stations.json
                    r["group_name"] or "default",           # 1
                    round_opt(r["group_ratio"], 4) or 1.0,  # 2
                    lane_id.get(r["lane"] or "standard", 0),# 3
                    kind_id.get(r["kind"] or "token", 0),   # 4
                    round_opt(r["input_cny"], 4),           # 5
                    round_opt(r["output_cny"], 4),          # 6
                    round_opt(r["cache_cny"], 4),           # 7
                    round_opt(r["call_cny"], 4),            # 8
                    round_opt(r["monthly_cny"], 2),         # 9
                    round_opt(r["savings_pct"], 1),         # 10
                    1 if r["is_free"] else 0,               # 11
                ]
            )
        total_bytes += write_json(OUT_DIR / f"market-{slug}.json", {"schema": 1, "slug": slug, "rows": compact_q})

    con.close()
    print(f"\nDONE! Total snapshot bundle: {total_bytes:,} bytes ({total_bytes / (1024*1024):.2f} MB)")
    print("Corpus:", core_payload["corpus"])
    print("Flagships:", [f["slug"] for f in flagships])
    print("Stations indexed in snapshot:", len(stations_compact))
    print("Models indexed in snapshot:", len(models_compact))
    print("Ads in snapshot:", [(a["placement"], a["title"], a["targetUrl"]) for a in ad_slots])


if __name__ == "__main__":
    main()
