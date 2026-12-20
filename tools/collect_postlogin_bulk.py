#!/usr/bin/env python3
"""High-concurrency, read-only, secret-free L1 (logged-in dashboard) + L2 (/v1/models) bulk collector.

Safety invariants:
  - Opens relay-vault-live.db strictly read-only (`mode=ro`, `PRAGMA query_only = ON`).
  - Strictly read-only HTTP GETs, zero paid model generations, zero logins/key creation, no redirects.
  - Never prints, logs, or writes any access_token, api_key, cookie, password, email, or username.
  - Every serialized record passes SECRET_RE + per-station raw secret scrubbing before disk write.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402

VAULT_DB = ROOT.parent / "procurement-runs" / "relay-vault" / "relay-vault-live.db"
OUT_FACTS = ROOT / "data" / "ops" / "postlogin-l1-l2-facts.json"
OUT_L1 = ROOT / "data" / "postlogin-l1.json"

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"

TRACKED_FLAGSHIP_RE = re.compile(
    r"(?:claude-(?:sonnet|opus|haiku|fable)|gpt-(?:6(?:\.[123])?-(?:astra|sol)|5\.6|image-2\.[56])|"
    r"deepseek-(?:v4(?:\.1)?-(?:flash|pro)|v3\.2|r1)|gemini-(?:4-(?:carbon|argon|hydrogen)|3\.8-flash)|"
    r"glm-5\.[34]|qwen(?:4|3\.8)-max|minimax-m[34]|kimi-k3|grok-4)",
    re.I,
)


def _fetch_ro(url: str, headers: dict[str, str], proxy: str | None, timeout: float) -> tuple[int, str, int]:
    hdrs = {"User-Agent": UA, "Accept": "application/json", **headers}
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({"https": proxy, "http": proxy} if proxy else {}),
        CPT.NoRedirect(),
    )
    t0 = time.perf_counter()
    try:
        resp = opener.open(urllib.request.Request(url, headers=hdrs, method="GET"), timeout=timeout)
    except urllib.error.HTTPError as exc:
        resp = exc
    with resp:
        ms = int(round((time.perf_counter() - t0) * 1000))
        code = int(getattr(resp, "code", 0) or 0)
        if code == 401 or 300 <= code < 400:
            return code, "", ms
        if resp.headers.get("cf-mitigated") == "challenge":
            return code, "cf-mitigated", ms
        body = resp.read(2_097_152).decode("utf-8", "replace")
        return code, body, ms


def _safe_num(v: Any, lo: float = 0.0, hi: float = 1e9) -> float | None:
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(f) or f < lo or f > hi:
        return None
    return round(f, 4)


def _safe_label(v: Any, max_len: int = 64) -> str | None:
    if not isinstance(v, str):
        return None
    s = v.strip()
    if not s or len(s) > max_len or CPT.SECRET_RE.search(s):
        return None
    return s


def _extract_newapi_groups(payload: Any) -> list[dict[str, Any]]:
    data = payload.get("data") if isinstance(payload, dict) else payload
    if not isinstance(data, dict):
        return []
    out: list[dict[str, Any]] = []
    for gname, meta in list(data.items())[:40]:
        gn = _safe_label(str(gname), 48)
        if not gn:
            continue
        item: dict[str, Any] = {"name": gn}
        if isinstance(meta, dict):
            r = _safe_num(meta.get("ratio"), 0.0, 1000.0)
            if r is not None:
                item["ratio"] = r
            desc = _safe_label(meta.get("desc"), 80)
            if desc:
                item["desc"] = desc
        out.append(item)
    return out


def _extract_newapi_topup(payload: Any) -> dict[str, Any]:
    data = payload.get("data") if isinstance(payload, dict) else payload
    if not isinstance(data, dict):
        return {}
    out: dict[str, Any] = {}
    mt = _safe_num(data.get("min_topup"), 0.01, 50000.0)
    if mt is not None:
        out["min_topup"] = mt
    smt = _safe_num(data.get("stripe_min_topup"), 0.01, 50000.0)
    if smt is not None:
        out["stripe_min_topup"] = smt
    for bk in ("enable_online_topup", "enable_stripe_topup", "enable_creem_topup"):
        if isinstance(data.get(bk), bool):
            out[bk] = data[bk]
    pms = data.get("pay_methods")
    if isinstance(pms, list):
        clean_pms: list[str] = []
        for pm in pms[:16]:
            if isinstance(pm, str):
                lbl = _safe_label(pm, 32)
                if lbl and lbl not in clean_pms:
                    clean_pms.append(lbl)
            elif isinstance(pm, dict):
                if pm.get("disabled") is True or pm.get("enabled") is False:
                    continue
                for k in ("type", "id", "name", "label"):
                    lbl = _safe_label(pm.get(k), 32)
                    if lbl and lbl not in clean_pms:
                        clean_pms.append(lbl)
                        break
        if clean_pms:
            out["pay_methods"] = clean_pms
    ao = data.get("amount_options")
    if isinstance(ao, list):
        nums = sorted({n for x in ao[:12] if (n := _safe_num(x, 0.01, 100000.0)) is not None})
        if nums:
            out["amount_options"] = nums[:10]
    return out


def _extract_l2_models(payload: Any) -> dict[str, Any]:
    items = None
    if isinstance(payload, dict):
        if isinstance(payload.get("data"), list):
            items = payload["data"]
        elif isinstance(payload.get("models"), list):
            items = payload["models"]
    elif isinstance(payload, list):
        items = payload
    if not isinstance(items, list):
        return {}
    ids: list[str] = []
    seen: set[str] = set()
    endpoints: set[str] = set()
    flagships: list[str] = []
    for it in items[:4000]:
        if isinstance(it, str):
            mid = _safe_label(it, 80)
            eps = []
        elif isinstance(it, dict):
            mid = _safe_label(it.get("id") or it.get("model") or it.get("name"), 80)
            eps = it.get("supported_endpoint_types") if isinstance(it.get("supported_endpoint_types"), list) else []
        else:
            continue
        if not mid:
            continue
        ml = mid.lower()
        if ml not in seen:
            seen.add(ml)
            ids.append(mid)
            if TRACKED_FLAGSHIP_RE.search(ml) and len(flagships) < 40:
                flagships.append(mid)
        for ep in eps[:8]:
            epl = _safe_label(ep, 32)
            if epl:
                endpoints.add(epl.lower())
    return {
        "count": len(ids),
        "flagships": flagships,
        "endpoints": sorted(endpoints)[:12],
        "sample": ids[:25],
    }


def _collect_one(row: dict[str, Any], proxy: str | None, timeout: float) -> dict[str, Any]:
    dom = str(row.get("domain") or "").strip().lower()
    sys_type = str(row.get("system_type") or "unknown").strip().lower()
    origin = f"https://{dom}"
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    rec: dict[str, Any] = {
        "domain": dom,
        "system_type": sys_type,
        "observed_at": now_iso,
        "l1_state": "skipped",
        "l2_state": "no_key",
    }
    raw_secrets: list[str] = []
    api_key = str(row.get("api_key") or "").strip()
    if api_key:
        raw_secrets.append(api_key)

    # --- L1: Read-only logged-in session telemetry ---
    try:
        hdrs = CPT.headers_for(row, dom)
    except Exception:
        hdrs = {}
    has_auth = "Authorization" in hdrs or "Cookie" in hdrs
    if hdrs.get("Authorization"):
        raw_secrets.append(hdrs["Authorization"][7:])
    if hdrs.get("Cookie"):
        for part in hdrs["Cookie"].split(";"):
            val = part.partition("=")[2].strip()
            if len(val) >= 6:
                raw_secrets.append(val)

    l1_monitors: list[dict[str, Any]] = []
    if has_auth and sys_type == "new-api":
        rec["l1_state"] = "ok"
        for path in ("/api/user/self/groups", "/api/user/topup/info", "/api/uptime/status", "/api/user/self"):
            try:
                code, body, _ = _fetch_ro(origin + path, hdrs, proxy, timeout)
            except Exception:
                continue
            if code == 401:
                rec["l1_state"] = "auth_expired"
                break
            if 300 <= code < 400:
                rec["l1_state"] = "redirect_stop"
                break
            if CPT.CHALLENGE.search(body):
                rec["l1_state"] = "challenge_stop"
                break
            if code != 200 or not body:
                continue
            try:
                j = json.loads(body)
            except Exception:
                continue
            if isinstance(j, dict) and j.get("success") is False:
                continue
            if path == "/api/user/self/groups":
                grps = _extract_newapi_groups(j)
                if grps:
                    rec["selectable_groups"] = grps
            elif path == "/api/user/topup/info":
                ti = _extract_newapi_topup(j)
                if ti:
                    rec["topup_info"] = ti
            elif path == "/api/uptime/status":
                tmp: dict[str, Any] = {"channel_monitors": []}
                try:
                    CPT.extract("/api/uptime/status", j.get("data", j) if isinstance(j, dict) else j, tmp)
                    if tmp["channel_monitors"]:
                        l1_monitors.extend(tmp["channel_monitors"][:40])
                except Exception:
                    pass
            elif path == "/api/user/self":
                d = j.get("data") if isinstance(j, dict) else None
                if isinstance(d, dict):
                    ug = _safe_label(d.get("group"), 32)
                    if ug:
                        rec["user_default_group"] = ug
    elif has_auth and sys_type == "sub2api":
        rec["l1_state"] = "ok"
        sub_tmp: dict[str, Any] = {"channel_monitors": []}
        for path in CPT.SUB[:5]:
            try:
                code, body, _ = _fetch_ro(origin + path, hdrs, proxy, timeout)
            except Exception:
                continue
            if code == 401:
                rec["l1_state"] = "auth_expired"
                break
            if 300 <= code < 400:
                rec["l1_state"] = "redirect_stop"
                break
            if CPT.CHALLENGE.search(body):
                rec["l1_state"] = "challenge_stop"
                break
            if code != 200 or not body:
                continue
            try:
                j = json.loads(body)
            except Exception:
                continue
            if isinstance(j, dict) and (str(j.get("code")) == "401" or j.get("success") is False):
                if str(j.get("code")) == "401":
                    rec["l1_state"] = "auth_expired"
                    break
                continue
            payload = j.get("data", j) if isinstance(j, dict) else j
            try:
                CPT.extract(path, payload, sub_tmp)
            except Exception:
                pass
        if sub_tmp.get("usd_to_cny_rate") is not None:
            r_fx = _safe_num(sub_tmp["usd_to_cny_rate"], 0.05, 30.0)
            if r_fx is not None:
                rec["usd_to_cny_rate"] = r_fx
        if sub_tmp.get("concurrency") is not None:
            c_v = _safe_num(sub_tmp["concurrency"], 0.0, 100000.0)
            if c_v is not None:
                rec["concurrency"] = int(c_v)
        if sub_tmp.get("allowed_groups"):
            rec["selectable_groups"] = [{"name": g} for g in sub_tmp["allowed_groups"][:40] if _safe_label(g, 48)]
        if sub_tmp.get("model_plaza"):
            mp_groups: dict[str, dict[str, Any]] = {}
            for item in sub_tmp["model_plaza"]:
                gn = _safe_label(item.get("group_name") or item.get("group") or item.get("name"), 48)
                if not gn:
                    continue
                ent = mp_groups.setdefault(gn, {"name": gn})
                rm = _safe_num(item.get("rate_multiplier") or item.get("user_rate_multiplier"), 0.0, 1000.0)
                if rm is not None and "ratio" not in ent:
                    ent["ratio"] = rm
                if item.get("is_exclusive") is True:
                    ent["exclusive"] = True
            if mp_groups:
                rec["selectable_groups"] = list(mp_groups.values())[:40]
        if sub_tmp.get("channel_monitors"):
            l1_monitors.extend(sub_tmp["channel_monitors"][:40])

    if l1_monitors:
        rec["channel_monitors"] = l1_monitors

    # --- L2: Read-only GET /v1/models with existing API Key (0 token cost!) ---
    if api_key and not CPT.SECRET_RE.search(dom):
        try:
            c2, b2, ms2 = _fetch_ro(
                origin + "/v1/models",
                {"Authorization": "Bearer " + api_key},
                proxy,
                timeout,
            )
            rec["l2_http"] = c2
            rec["l2_ms"] = ms2
            if c2 == 200 and b2:
                try:
                    j2 = json.loads(b2)
                    l2 = _extract_l2_models(j2)
                    if l2 and l2.get("count", 0) > 0:
                        rec["l2_state"] = "ok"
                        rec["l2_models"] = l2
                    else:
                        rec["l2_state"] = "empty"
                except Exception:
                    rec["l2_state"] = "invalid_json"
            elif c2 in (401, 403):
                rec["l2_state"] = "key_rejected"
            elif 300 <= c2 < 400:
                rec["l2_state"] = "redirect_stop"
            else:
                rec["l2_state"] = f"http_{c2}"
        except Exception:
            rec["l2_state"] = "unreachable"

    # Final hard secret check before returning
    try:
        CPT.checked_json(rec, raw_secrets)
    except ValueError:
        # Strip any unexpectedly offending text fields while keeping safe numeric summary
        rec = {
            "domain": dom,
            "system_type": sys_type,
            "observed_at": now_iso,
            "l1_state": "redacted",
            "l2_state": rec.get("l2_state", "redacted"),
            "l2_count": (rec.get("l2_models") or {}).get("count"),
        }
        CPT.checked_json(rec, raw_secrets)
    return rec


def load_vault_rows(vault_db: Path, shard_idx: int, shard_total: int) -> list[dict[str, Any]]:
    con = sqlite3.connect(f"file:{vault_db.resolve()}?mode=ro", uri=True)
    con.execute("PRAGMA query_only = ON")
    con.row_factory = sqlite3.Row
    rows = [
        dict(r)
        for r in con.execute(
            """
            SELECT domain, origin, system_type, user_id, access_token, cookies_json, api_key, status
            FROM stations
            WHERE (status = 'LOGGED_IN' OR (api_key IS NOT NULL AND api_key != ''))
              AND domain IS NOT NULL AND domain != ''
            ORDER BY models_count DESC, domain ASC
            """
        )
    ]
    con.close()
    valid = [r for r in rows if CPT.valid_host(str(r.get("domain") or "").strip().lower())]
    return [r for i, r in enumerate(valid) if i % shard_total == shard_idx]


def run_shard(args: argparse.Namespace) -> None:
    idx, total = (int(x) for x in args.shard.split("/"))
    rows = load_vault_rows(args.vault_db, idx, total)
    t0 = time.perf_counter()
    print(f"[shard {idx}/{total}] loaded {len(rows)} target stations (workers={args.workers})", flush=True)
    results: dict[str, dict[str, Any]] = {}
    l1_ok = l2_ok = topup_ok = grp_ok = fx_ok = mon_ok = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(_collect_one, r, args.proxy, args.timeout): r["domain"] for r in rows}
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            done += 1
            try:
                rec = fut.result()
            except Exception:
                continue
            results[rec["domain"]] = rec
            if rec.get("l1_state") == "ok":
                l1_ok += 1
            if rec.get("l2_state") == "ok":
                l2_ok += 1
            if rec.get("topup_info"):
                topup_ok += 1
            if rec.get("selectable_groups"):
                grp_ok += 1
            if rec.get("usd_to_cny_rate") is not None:
                fx_ok += 1
            if rec.get("channel_monitors"):
                mon_ok += 1
            if done % 200 == 0 or done == len(rows):
                print(
                    f"[shard {idx}/{total}] {done}/{len(rows)} ({time.perf_counter()-t0:.1f}s) "
                    f"l1_ok={l1_ok} l2_ok={l2_ok} topup={topup_ok} groups={grp_ok} fx={fx_ok} mon={mon_ok}",
                    flush=True,
                )
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "shard": args.shard,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "stats": {
            "total": len(results),
            "l1_ok": l1_ok,
            "l2_ok": l2_ok,
            "topup_info": topup_ok,
            "selectable_groups": grp_ok,
            "usd_to_cny_rate": fx_ok,
            "channel_monitors": mon_ok,
        },
        "stations": results,
    }
    out_path.write_text(CPT.checked_json(payload), encoding="utf-8")
    print(f"[shard {idx}/{total} DONE] wrote {out_path} ({out_path.stat().st_size:,} bytes)", flush=True)


def merge_shards(args: argparse.Namespace) -> None:
    shard_dir = Path(args.merge_dir)
    merged: dict[str, dict[str, Any]] = {}
    for p in sorted(shard_dir.glob("shard-*.json")):
        doc = json.loads(p.read_text(encoding="utf-8"))
        for dom, rec in (doc.get("stations") or {}).items():
            if CPT.valid_host(dom) and isinstance(rec, dict):
                merged[dom] = rec

    stats = {
        "total": len(merged),
        "l1_ok": sum(1 for r in merged.values() if r.get("l1_state") == "ok"),
        "l2_ok": sum(1 for r in merged.values() if r.get("l2_state") == "ok"),
        "topup_info": sum(1 for r in merged.values() if r.get("topup_info")),
        "min_topup_known": sum(1 for r in merged.values() if (r.get("topup_info") or {}).get("min_topup") is not None),
        "pay_methods_known": sum(1 for r in merged.values() if (r.get("topup_info") or {}).get("pay_methods")),
        "selectable_groups": sum(1 for r in merged.values() if r.get("selectable_groups")),
        "usd_to_cny_rate": sum(1 for r in merged.values() if r.get("usd_to_cny_rate") is not None),
        "channel_monitors": sum(1 for r in merged.values() if r.get("channel_monitors")),
    }
    OUT_FACTS.parent.mkdir(parents=True, exist_ok=True)
    facts_doc = {
        "schema": 1,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "stats": stats,
        "stations": dict(sorted(merged.items())),
    }
    OUT_FACTS.write_text(CPT.checked_json(facts_doc), encoding="utf-8")

    # Also merge fresh channel_monitors + concurrency into data/postlogin-l1.json (preserving existing entries!)
    existing_l1: dict[str, Any] = {}
    if OUT_L1.exists():
        try:
            existing_l1 = (json.loads(OUT_L1.read_text(encoding="utf-8")).get("stations") or {})
        except Exception:
            existing_l1 = {}
    added_l1 = 0
    for dom, rec in merged.items():
        if rec.get("channel_monitors") or rec.get("concurrency") is not None:
            existing_l1[dom] = {
                "source_type": "site_self_monitor",
                "tier": "L1",
                "label": "站方自报",
                "observed_at": rec.get("observed_at"),
                "channel_monitors": rec.get("channel_monitors") or [],
                "concurrency": rec.get("concurrency"),
            }
            added_l1 += 1
    OUT_L1.write_text(CPT.checked_json({"stations": dict(sorted(existing_l1.items()))}) + "\n", encoding="utf-8")
    print(f"[MERGE DONE] facts={OUT_FACTS} ({OUT_FACTS.stat().st_size:,} bytes) stats={stats} | postlogin-l1.json={len(existing_l1)} (+{added_l1} refreshed)", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--vault-db", type=Path, default=VAULT_DB)
    ap.add_argument("--shard", type=str, default="", help="Shard spec e.g. 0/10")
    ap.add_argument("--out", type=str, default="")
    ap.add_argument("--merge-dir", type=str, default="")
    ap.add_argument("--proxy", type=str, default="http://127.0.0.1:7890")
    ap.add_argument("--workers", type=int, default=40)
    ap.add_argument("--timeout", type=float, default=5.0)
    args = ap.parse_args()
    if args.merge_dir:
        merge_shards(args)
    elif args.shard and args.out:
        run_shard(args)
    else:
        ap.error("Provide either --shard i/n --out <file> OR --merge-dir <dir>")


if __name__ == "__main__":
    main()
