#!/usr/bin/env python3
"""Merge Sprint #9 multi-dimensional harvests into canonical secret-free fact files.

Inputs (from --harvest-dir, e.g. E:\\tmp-relayprice\\s9-harvest):
  - shard-0.json .. shard-9.json   (10-shard /api/status + /api/rankings + /api/perf-metrics sweep)
  - vault-bonus.json               (strict read-only fresh-signup observed bonus)
  - sub2api-l1-refreshed.json      (zero-CAPTCHA in-memory Sub2API L1 FX/groups/monitors)
  - l3-free-events.jsonl           (authorized zero-cash L3 free-balance streaming verifications)
  - data/timeseries.json.gz        (existing 19-day hourly stability ledger)

Outputs (all secret-scanned through CPT.checked_json, zero credentials):
  1. data/ops/signup-bonus-facts.json          (two-state: observed_usd vs declared_usd + checkin)
  2. data/ops/public-telemetry-facts.json      (canonical git-tracked mirror of public-telemetry)
     + v2/apps/web/public/_internal_snap/public-telemetry.json (merged via merge_public_telemetry)
  3. data/ops/overall-stability-facts.json     (7d/30d uptime, sampleCount, stableDays, p50/p90 ms, cf)
  4. data/ops/postlogin-l1-l2-facts.json       (merged with fresh Sub2API L1 FX/groups/monitors)
     + data/postlogin-l1.json                  (merged Sub2API channel_monitors/concurrency)
  5. data/verifications/events.jsonl           (appended deduplicated L3 verified_live events)
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
DATA = ROOT / "data"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import merge_public_telemetry as MPT  # noqa: E402


def _percentile(vals: list[int], q: float) -> int | None:
    if not vals:
        return None
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(math.ceil(q * len(s)) - 1)))
    return int(s[idx])


def _compute_timeseries_stability() -> dict[str, dict[str, Any]]:
    """Extract 7d/30d uptime, sample count, and consecutive stable days from data/timeseries.json.gz.

    Schema: {"v": ..., "s": {domain: [[ts_iso, alive_0_or_1, latency_ms, models_cnt, ...], ...]}}
    """
    ts_path = DATA / "timeseries.json.gz"
    if not ts_path.exists():
        return {}
    doc = json.loads(gzip.decompress(ts_path.read_bytes()).decode("utf-8"))
    stations = doc.get("s") or doc.get("stations") or doc.get("by_domain") or {}
    if not isinstance(stations, dict):
        return {}

    now_dt = datetime.now(timezone.utc)
    out: dict[str, dict[str, Any]] = {}
    for raw_dom, pts in stations.items():
        dom = str(raw_dom).strip().lower()
        if not dom or not isinstance(pts, list) or not pts:
            continue

        day_ok: dict[str, list[bool]] = {}
        ok_7 = tot_7 = ok_30 = tot_30 = 0
        lats: list[int] = []

        for p in pts:
            if isinstance(p, list) and len(p) >= 2:
                ts_str = str(p[0] or "")
                alive = p[1]
                lat = p[2] if len(p) >= 3 else None
            elif isinstance(p, dict):
                ts_str = str(p.get("ts") or p.get("t") or "")
                alive = p.get("ok") if p.get("ok") is not None else p.get("alive")
                lat = p.get("ms") or p.get("latency_ms")
            else:
                continue

            if len(ts_str) < 10 or alive is None:
                continue
            day = ts_str[:10]
            try:
                dt = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                age_days = (now_dt - dt).total_seconds() / 86400.0
            except Exception:
                continue
            if age_days > 31.0 or age_days < -1.0:
                continue

            is_ok = bool(int(alive)) if isinstance(alive, (int, float)) else bool(alive)
            tot_30 += 1
            if is_ok:
                ok_30 += 1
            if age_days <= 7.5:
                tot_7 += 1
                if is_ok:
                    ok_7 += 1
            day_ok.setdefault(day, []).append(is_ok)
            if isinstance(lat, (int, float)) and 1 <= lat <= 60000:
                lats.append(int(round(lat)))

        if tot_30 == 0:
            continue

        sorted_days = sorted(day_ok.keys(), reverse=True)
        stable_days = 0
        for d in sorted_days:
            vals = day_ok[d]
            if vals and sum(1 for x in vals if x) / len(vals) >= 0.8:
                stable_days += 1
            else:
                break

        rec: dict[str, Any] = {
            "uptime30d": round(100.0 * ok_30 / tot_30, 1),
            "samples30d": tot_30,
            "daysObserved": len(day_ok),
        }
        if tot_7 > 0:
            rec["uptime7d"] = round(100.0 * ok_7 / tot_7, 1)
            rec["samples7d"] = tot_7
        if stable_days > 0:
            rec["stableDays"] = stable_days
        if lats:
            rec["p50Ms"] = _percentile(lats, 0.50)
            rec["p90Ms"] = _percentile(lats, 0.90)
        out[dom] = rec
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description="Merge Sprint #9 multi-dimensional harvests")
    ap.add_argument("--harvest-dir", type=Path, default=Path(r"E:\tmp-relayprice\s9-harvest"))
    args = ap.parse_args()
    hdir = args.harvest_dir
    now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")

    # 1. Load all 10 multi-dim shards
    shard_records: list[dict[str, Any]] = []
    loaded_shards = 0
    for i in range(10):
        sp = hdir / f"shard-{i}.json"
        if not sp.exists():
            continue
        doc = json.loads(sp.read_text(encoding="utf-8"))
        recs = doc.get("records") or []
        shard_records.extend(r for r in recs if isinstance(r, dict) and r.get("domain"))
        loaded_shards += 1
    print(f"[1/5] Loaded {loaded_shards}/10 shards -> {len(shard_records)} station records", flush=True)

    # 2. Merge Signup Bonus Facts (two-state: observed_usd vs declared_usd + checkin)
    # Apply DS-S9-01 anti-false-positive rules: $0.05 <= usd <= $100, honor per-station quota_per_unit
    qpu_by_dom: dict[str, float] = {}
    for rec in shard_records:
        dom = str(rec.get("domain") or "").strip().lower()
        bs = rec.get("bonus_status")
        if dom and isinstance(bs, dict) and isinstance(bs.get("quota_per_unit"), (int, float)) and bs["quota_per_unit"] > 0:
            qpu_by_dom[dom] = float(bs["quota_per_unit"])

    bonus_stations: dict[str, dict[str, Any]] = {}
    vb_path = hdir / "vault-bonus.json"
    if vb_path.exists():
        vb = json.loads(vb_path.read_text(encoding="utf-8")).get("stations") or {}
        for dom, info in vb.items():
            if not isinstance(info, dict):
                continue
            dl = str(dom).strip().lower()
            if not CPT.valid_host(dl):
                continue
            obs = info.get("observed_usd")
            if not isinstance(obs, (int, float)):
                continue
            # Re-normalize new-api observed_usd if station uses non-500k quota_per_unit (e.g. 1,000,000)
            if info.get("system_type") == "new-api" and dl in qpu_by_dom and abs(qpu_by_dom[dl] - 500000.0) > 1.0:
                obs = round(obs * (500000.0 / qpu_by_dom[dl]), 4)
            # Filter out tiny noise (<$0.05) and fake test-account defaults (>$100 or exact 10,000,000 quota = $20?)
            if obs < 0.05 or obs > 100.0:
                continue
            bonus_stations[dl] = {
                "observed_usd": round(float(obs), 4),
                "observed_at": info.get("observed_at") or now_iso,
            }

    for rec in shard_records:
        dom = str(rec.get("domain") or "").strip().lower()
        bs = rec.get("bonus_status")
        if not dom or not isinstance(bs, dict):
            continue
        dec = bs.get("declared_new_user_usd")
        dec_ok = isinstance(dec, (int, float)) and 0.05 <= dec <= 100.0
        has_any = any([
            dec_ok,
            bs.get("declared_inviter_usd") is not None,
            bs.get("checkin_enabled") is True,
            bs.get("checkin_min_usd") is not None,
            bs.get("checkin_max_usd") is not None,
        ])
        if not has_any:
            continue
        cur = bonus_stations.setdefault(dom, {})
        if dec_ok:
            cur["declared_usd"] = round(float(dec), 4)
            cur["declared_at"] = now_iso
        if bs.get("declared_inviter_usd") is not None:
            cur["inviter_usd"] = bs["declared_inviter_usd"]
        if bs.get("checkin_enabled") is True:
            cur["checkin_enabled"] = True
        if bs.get("checkin_min_usd") is not None:
            cur["checkin_min_usd"] = bs["checkin_min_usd"]
        if bs.get("checkin_max_usd") is not None:
            cur["checkin_max_usd"] = bs["checkin_max_usd"]

    bonus_stats = {
        "total_stations": len(bonus_stations),
        "observed_count": sum(1 for v in bonus_stations.values() if v.get("observed_usd")),
        "declared_count": sum(1 for v in bonus_stations.values() if v.get("declared_usd")),
        "checkin_count": sum(1 for v in bonus_stations.values() if v.get("checkin_enabled")),
    }
    bonus_doc = {
        "schema": "signup_bonus_facts_v1",
        "generated_at": now_iso,
        "stats": bonus_stats,
        "stations": dict(sorted(bonus_stations.items())),
    }
    bonus_txt = CPT.checked_json(bonus_doc)
    (DATA / "ops" / "signup-bonus-facts.json").write_text(bonus_txt, encoding="utf-8")
    print(f"[2/5] Wrote data/ops/signup-bonus-facts.json ({len(bonus_txt)}B) | {bonus_stats}", flush=True)

    # 3. Merge Public Telemetry (site traffic + per-model traffic + 24h stability + total_users)
    m_stats = MPT.merge_probe_records(shard_records, out_path=MPT.DEFAULT_OUT, observed_at=now_iso)
    # Also attach public total_users / active_users if captured in /api/status, and mirror to git-tracked data/ops/
    tel_doc = json.loads(MPT.DEFAULT_OUT.read_text(encoding="utf-8"))
    by_dom: dict[str, dict[str, Any]] = tel_doc.get("byDomain") or {}
    users_attached = 0
    for rec in shard_records:
        dom = str(rec.get("domain") or "").strip().lower()
        tu = rec.get("total_users")
        au = rec.get("active_users") or rec.get("online_users")
        if not dom or (not tu and not au):
            continue
        ent = by_dom.setdefault(dom, {"observedAt": now_iso})
        if isinstance(tu, int) and tu > 0:
            ent["totalUsers"] = tu
            users_attached += 1
        if isinstance(au, int) and au > 0:
            ent["activeUsers"] = au
    # Sanitize any legacy pre-existing model display name matching SECRET_RE (e.g. >=48-char slug)
    for dom, ent in list(by_dom.items()):
        if not isinstance(ent, dict):
            continue
        for subk in ("perfByModel", "seedream55"):
            sub = ent.get(subk)
            if isinstance(sub, dict):
                for mk, mv in sub.items():
                    if isinstance(mv, dict) and isinstance(mv.get("model"), str) and CPT.SECRET_RE.search(mv["model"]):
                        mv["model"] = str(mk)
    tel_doc["byDomain"] = by_dom
    tel_doc["count"] = len(by_dom)
    tel_doc["generatedAt"] = now_iso
    tel_txt = CPT.checked_json(tel_doc)
    MPT.DEFAULT_OUT.write_text(tel_txt, encoding="utf-8")
    (DATA / "ops" / "public-telemetry-facts.json").write_text(tel_txt, encoding="utf-8")
    tel_summary = {
        "domains": len(by_dom),
        "weekTokens": sum(1 for v in by_dom.values() if v.get("weekTokens")),
        "perf24hSr": sum(1 for v in by_dom.values() if v.get("perf24hSr") is not None),
        "perfByModel": sum(1 for v in by_dom.values() if v.get("perfByModel")),
        "weekByModel": sum(1 for v in by_dom.values() if v.get("weekByModel")),
        "totalUsers": users_attached,
    }
    print(f"[3/5] Merged public-telemetry ({len(tel_txt)}B) | merge={m_stats} | summary={tel_summary}", flush=True)

    # 4. Compute Overall Stability Facts (timeseries 7d/30d + stableDays + live /api/status RTT & CF)
    # Scope to harvested active/evidence domains (and drop any 48+ char domain tripping SECRET_RE)
    target_doms = {str(r.get("domain") or "").strip().lower() for r in shard_records if r.get("domain")}
    stab_map = {
        k: v
        for k, v in _compute_timeseries_stability().items()
        if (k in target_doms) and CPT.valid_host(k) and not CPT.SECRET_RE.search(k)
    }
    live_hb_cnt = cf_cnt = 0
    for rec in shard_records:
        dom = str(rec.get("domain") or "").strip().lower()
        if not dom or not CPT.valid_host(dom) or CPT.SECRET_RE.search(dom):
            continue
        st_code = int(rec.get("status_http") or 0)
        st_ms = int(rec.get("status_ms") or 0)
        cf = bool(rec.get("cf_challenged"))
        ent = stab_map.setdefault(dom, {})
        if st_code > 0:
            ent["liveStatusHttp"] = st_code
            if 1 <= st_ms <= 60000:
                ent["liveStatusMs"] = st_ms
                if "p50Ms" not in ent:
                    ent["p50Ms"] = st_ms
            if st_code == 200:
                live_hb_cnt += 1
        if cf:
            ent["cfChallenged"] = True
            cf_cnt += 1
        if ent:
            ent["observedAt"] = now_iso
        else:
            stab_map.pop(dom, None)

    stab_stats = {
        "total_stations": len(stab_map),
        "with_uptime7d": sum(1 for v in stab_map.values() if v.get("uptime7d") is not None),
        "with_uptime30d": sum(1 for v in stab_map.values() if v.get("uptime30d") is not None),
        "with_stableDays_ge2": sum(1 for v in stab_map.values() if (v.get("stableDays") or 0) >= 2),
        "with_live_200": live_hb_cnt,
        "with_p50Ms": sum(1 for v in stab_map.values() if v.get("p50Ms") is not None),
        "cf_challenged": cf_cnt,
    }
    stab_doc = {
        "schema": "overall_stability_facts_v1",
        "generated_at": now_iso,
        "stats": stab_stats,
        "stations": dict(sorted(stab_map.items())),
    }
    stab_txt = CPT.checked_json(stab_doc)
    (DATA / "ops" / "overall-stability-facts.json").write_text(stab_txt, encoding="utf-8")
    print(f"[4/5] Wrote data/ops/overall-stability-facts.json ({len(stab_txt)}B) | {stab_stats}", flush=True)

    # 5. Merge Sub2API Refreshed L1 into data/ops/postlogin-l1-l2-facts.json + data/postlogin-l1.json
    sub_path = hdir / "sub2api-l1-refreshed.json"
    if sub_path.exists():
        sub_doc = json.loads(sub_path.read_text(encoding="utf-8"))
        sub_st = sub_doc.get("stations") or {}
        pl_path = DATA / "ops" / "postlogin-l1-l2-facts.json"
        pl_doc = json.loads(pl_path.read_text(encoding="utf-8")) if pl_path.exists() else {"schema": "postlogin_l1_l2_facts_v1", "stations": {}}
        pl_map = pl_doc.get("stations") or {}
        merged_fx = merged_grp = merged_mon = merged_ok = 0
        for dom, srec in sub_st.items():
            if not isinstance(srec, dict):
                continue
            dl = str(dom).strip().lower()
            cur = dict(pl_map.get(dl) or {"domain": dl, "system_type": "sub2api"})
            if srec.get("l1_state") == "ok":
                cur["l1_state"] = "ok"
                cur["observed_at"] = srec.get("observed_at") or now_iso
                merged_ok += 1
            if isinstance(srec.get("topup_info"), dict) and srec["topup_info"]:
                cur_ti = dict(cur.get("topup_info") or {})
                cur_ti.update(srec["topup_info"])
                cur["topup_info"] = cur_ti
                if srec["topup_info"].get("usd_to_cny_rate") is not None:
                    merged_fx += 1
            if srec.get("selectable_groups"):
                cur["selectable_groups"] = srec["selectable_groups"]
                merged_grp += 1
            if srec.get("channel_monitors"):
                # Keep full monitor payloads in data/postlogin-l1.json; store lean count in facts to keep repo light
                cur["channel_monitors_count"] = len(srec["channel_monitors"])
                merged_mon += 1
            if srec.get("concurrency") is not None:
                cur["concurrency"] = srec["concurrency"]
            pl_map[dl] = cur
        pl_doc["stations"] = pl_map
        pl_doc["generated_at"] = now_iso
        pl_path.write_text(CPT.checked_json(pl_doc), encoding="utf-8")

        # Also merge full channel_monitors & concurrency into data/postlogin-l1.json (cap timeline to keep size reasonable)
        l1_path = DATA / "postlogin-l1.json"
        l1_existing = (json.loads(l1_path.read_text(encoding="utf-8")).get("stations") or {}) if l1_path.exists() else {}
        added_l1 = 0
        for dom, srec in sub_st.items():
            if not isinstance(srec, dict):
                continue
            dl = str(dom).strip().lower()
            mons = srec.get("channel_monitors") or []
            conc = srec.get("concurrency")
            if not mons and conc is None:
                continue
            slim_mons = []
            for m in mons[:40]:
                if isinstance(m, dict):
                    m2 = dict(m)
                    if isinstance(m2.get("timeline"), list) and len(m2["timeline"]) > 48:
                        m2["timeline"] = m2["timeline"][-48:]
                    slim_mons.append(m2)
            l1_existing[dl] = {
                "source_type": "site_self_monitor",
                "tier": "L1",
                "label": "站方自报",
                "observed_at": srec.get("observed_at") or now_iso,
                "channel_monitors": slim_mons,
                "concurrency": conc,
            }
            added_l1 += 1
        l1_path.write_text(CPT.checked_json({"stations": dict(sorted(l1_existing.items()))}) + "\n", encoding="utf-8")
        print(
            f"[5a/5] Merged Sub2API L1 | ok={merged_ok} fx={merged_fx} groups={merged_grp} mons={merged_mon} | postlogin-l1.json={len(l1_existing)} (+{added_l1})",
            flush=True,
        )

    # 6. Append Zero-Cash L3 Free-Balance Verifications into data/verifications/events.jsonl
    l3_path = hdir / "l3-free-events.jsonl"
    if l3_path.exists():
        ev_file = DATA / "verifications" / "events.jsonl"
        existing_ids: set[str] = set()
        if ev_file.exists():
            for line in ev_file.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                try:
                    existing_ids.add(str(json.loads(line).get("event_id") or ""))
                except Exception:
                    pass
        to_append: list[str] = []
        for line in l3_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            obj = json.loads(line)
            eid = str(obj.get("event_id") or "")
            if eid and eid not in existing_ids:
                existing_ids.add(eid)
                to_append.append(CPT.checked_json(obj))
        if to_append:
            with ev_file.open("a", encoding="utf-8") as fh:
                fh.write("\n".join(to_append) + "\n")
        print(f"[5b/5] Appended {len(to_append)} new zero-cash L3 verified_live events -> {ev_file}", flush=True)


if __name__ == "__main__":
    main()
