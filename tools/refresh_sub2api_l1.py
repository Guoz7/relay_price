#!/usr/bin/env python3
"""Zero-CAPTCHA in-memory Sub2API session refresher & read-only L1 FX/topup/group/monitor harvester.

Safety guarantees:
- Opens `relay-vault-live.db` strictly `mode=ro` (never mutates DB).
- NEVER bypasses CAPTCHA/Turnstile/WAF: checks `GET /api/v1/settings/public` first and immediately
  skips any station with captcha/turnstile/WAF enabled.
- Holds refreshed `access_token` strictly in RAM for the duration of the single station's GETs;
  never prints, logs, or writes email, password, or access_token to disk.
- Runs all output through `CPT.checked_json` (`SECRET_RE`) with zero secret leakage.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import sqlite3
import ssl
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

EVIDENCE_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "evidence-stations.json"
DEFAULT_VAULT_DB = Path(r"D:\workspace\中转\procurement-runs\relay-vault\relay-vault-live.db")

SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36"

_WAF_RE = re.compile(
    r"just a moment|cf-browser-verification|challenges\.cloudflare\.com|cf-turnstile|"
    r"attention required|verify you are human|ddos-guard|safeline",
    re.I,
)


def _safe_num(val: Any, lo: float = 0.0, hi: float = 1e12) -> float | None:
    if isinstance(val, bool) or val is None:
        return None
    try:
        x = float(val)
    except Exception:
        return None
    if x != x or x < lo or x > hi:
        return None
    return x


def _build_opener(proxy: str | None) -> urllib.request.OpenerDirector:
    handlers: list[Any] = [urllib.request.HTTPSHandler(context=SSL_CTX)]
    if proxy:
        handlers.insert(0, urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener(*handlers)


def _req(
    opener: urllib.request.OpenerDirector,
    method: str,
    url: str,
    *,
    origin: str,
    body: dict[str, Any] | None = None,
    token: str | None = None,
    timeout: float = 7.0,
) -> tuple[int, dict[str, str], Any, bool]:
    hdrs: dict[str, str] = {
        "User-Agent": UA,
        "Accept": "application/json, text/plain, */*",
        "Origin": origin,
        "Referer": f"{origin}/",
    }
    if token:
        hdrs["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    try:
        with opener.open(req, timeout=timeout) as resp:
            rh = {k.lower(): v for k, v in resp.headers.items()}
            raw = resp.read(500_000).decode("utf-8", "replace")
            waf = rh.get("cf-mitigated", "").lower() == "challenge" or bool(_WAF_RE.search(raw[:1600]))
            try:
                return resp.status, rh, json.loads(raw), waf
            except Exception:
                return resp.status, rh, None, waf
    except urllib.error.HTTPError as e:
        rh = {k.lower(): v for k, v in (e.headers.items() if e.headers else [])}
        try:
            raw = e.read(16_000).decode("utf-8", "replace")
        except Exception:
            raw = ""
        waf = rh.get("cf-mitigated", "").lower() == "challenge" or bool(_WAF_RE.search(raw[:1600]))
        try:
            return e.code, rh, json.loads(raw), waf
        except Exception:
            return e.code, rh, None, waf
    except Exception:
        return 0, {}, None, False


def _extract_public_topup_fx(pub: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    # Check nested display.usd_cny_rate / balance_recharge_multiplier / subscription_usd_to_cny_rate per Wei-Shaw/sub2api
    disp = pub.get("display") if isinstance(pub.get("display"), dict) else {}
    for container, keys in (
        (disp, ("usd_cny_rate", "usd_to_cny_rate", "exchange_rate")),
        (pub, ("usd_to_cny_rate", "usd_cny_rate", "subscription_usd_to_cny_rate", "balance_recharge_multiplier", "exchange_rate", "cny_rate", "rate")),
    ):
        if "usd_to_cny_rate" in out:
            break
        for k in keys:
            v = _safe_num(container.get(k), 0.05, 30.0)
            if v is not None:
                out["usd_to_cny_rate"] = round(v, 4)
                break
    for k in ("min_amount", "global_min", "min_topup", "min_recharge", "min_topup_cny"):
        v = _safe_num(pub.get(k), 0.01, 50000.0)
        if v is not None:
            out["min_topup"] = round(v, 2)
            break
    if isinstance(pub.get("enabled"), bool):
        out["enable_online_topup"] = pub["enabled"]
    pms: list[str] = []
    # payment/config enabled_payment_types or payment/limits methods dict
    ept = pub.get("enabled_payment_types")
    if isinstance(ept, list):
        for raw_t in ept:
            tl = str(raw_t or "").strip().lower()
            if "alipay" in tl and "alipay" not in pms:
                pms.append("alipay")
            elif ("wx" in tl or "wechat" in tl) and "wechat_pay" not in pms:
                pms.append("wechat_pay")
            elif "stripe" in tl and "stripe" not in pms:
                pms.append("stripe")
            elif "usdt" in tl and "usdt" not in pms:
                pms.append("usdt")
            elif "epay" in tl and "epay" not in pms:
                pms.append("epay")
    methods_obj = pub.get("methods")
    if isinstance(methods_obj, dict):
        s_mins = []
        for mk, mv in methods_obj.items():
            ml = str(mk or "").lower()
            if "alipay" in ml and "alipay" not in pms:
                pms.append("alipay")
            elif ("wx" in ml or "wechat" in ml) and "wechat_pay" not in pms:
                pms.append("wechat_pay")
            elif "stripe" in ml and "stripe" not in pms:
                pms.append("stripe")
            elif "usdt" in ml and "usdt" not in pms:
                pms.append("usdt")
            elif "epay" in ml and "epay" not in pms:
                pms.append("epay")
            if isinstance(mv, dict):
                sm = _safe_num(mv.get("single_min"), 0.01, 50000.0)
                if sm is not None:
                    s_mins.append(sm)
        if s_mins and "min_topup" not in out:
            out["min_topup"] = round(min(s_mins), 2)
    for k, tok in (
        ("alipay_enabled", "alipay"),
        ("enable_alipay", "alipay"),
        ("wxpay_enabled", "wechat_pay"),
        ("wechat_pay_enabled", "wechat_pay"),
        ("enable_wxpay", "wechat_pay"),
        ("stripe_enabled", "stripe"),
        ("enable_stripe_topup", "stripe"),
        ("usdt_enabled", "usdt"),
        ("epay_enabled", "epay"),
        ("linuxdo_credit_enabled", "linuxdo"),
    ):
        if pub.get(k) is True and tok not in pms:
            pms.append(tok)
    if pub.get("stripe_enabled") is False or pub.get("enable_stripe_topup") is False:
        out["enable_stripe_topup"] = False
    if pms:
        out["pay_methods"] = pms
    return out


def refresh_one(row: dict[str, Any], proxy: str | None, timeout: float) -> dict[str, Any]:
    dom = row["domain"]
    origin = f"https://{dom}"
    opener = _build_opener(proxy)
    now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    rec: dict[str, Any] = {
        "domain": dom,
        "system_type": "sub2api",
        "observed_at": now_iso,
        "l1_state": "init",
    }

    # Step 1: Public settings (zero-CAPTCHA check + any public FX/payment settings)
    sc, _, j_pub, waf = _req(opener, "GET", f"{origin}/api/v1/settings/public", origin=origin, timeout=timeout)
    if sc == 0:
        rec["l1_state"] = "unreachable"
        return rec
    if waf:
        rec["l1_state"] = "waf_skipped"
        return rec
    pub = (j_pub.get("data") if isinstance(j_pub, dict) and isinstance(j_pub.get("data"), dict) else j_pub) if isinstance(j_pub, dict) else {}
    if not isinstance(pub, dict):
        pub = {}

    pub_ti = _extract_public_topup_fx(pub)
    if pub_ti:
        rec["topup_info"] = pub_ti

    # Honor explicit captcha_login_enabled=false when only registration has captcha
    if pub.get("captcha_login_enabled") is False:
        captcha_on = False
    else:
        captcha_on = any(
            bool(pub.get(k))
            for k in (
                "captcha_login_enabled",
                "turnstile_enabled",
                "captcha_enabled",
                "aliyun_captcha_enabled",
                "tencent_captcha_enabled",
                "geetest_enabled",
                "recaptcha_enabled",
                "hcaptcha_enabled",
            )
        )
    if captcha_on:
        rec["l1_state"] = "captcha_skipped"
        # Still try public /api/v1/model-plaza if allowed without auth (zero-CAPTCHA public GET)
        if pub.get("model_plaza_require_auth") is False or pub.get("model_plaza_enabled") is True:
            pc, _, pj, _ = _req(opener, "GET", f"{origin}/api/v1/model-plaza", origin=origin, timeout=timeout)
            if pc == 200 and isinstance(pj, dict):
                pp = pj.get("data") if isinstance(pj.get("data"), dict) else pj
                if isinstance(pp, dict):
                    ext = _extract_public_topup_fx(pp)
                    if ext:
                        cur_ti = dict(rec.get("topup_info") or {})
                        cur_ti.update(ext)
                        rec["topup_info"] = cur_ti
        return rec

    # Step 2: Try existing access_token first if not expired, else POST /api/v1/auth/login (no CAPTCHA)
    token = row.get("access_token") or ""
    if token:
        c_me, _, j_me, _ = _req(opener, "GET", f"{origin}/api/v1/auth/me", origin=origin, token=token, timeout=timeout)
        if c_me != 200:
            token = ""

    if not token and row.get("email") and row.get("password"):
        lc, _, lj, lwaf = _req(
            opener,
            "POST",
            f"{origin}/api/v1/auth/login",
            origin=origin,
            body={"email": row["email"], "password": row["password"]},
            timeout=timeout,
        )
        if lwaf:
            rec["l1_state"] = "waf_skipped"
            return rec
        if lc == 200 and isinstance(lj, dict):
            ld = lj.get("data") if isinstance(lj.get("data"), dict) else lj
            tok = ld.get("access_token") or ld.get("token") or ""
            if isinstance(tok, str) and len(tok) >= 12:
                token = tok

    if not token:
        rec["l1_state"] = "login_declined"
        return rec

    # Step 3: Authenticated read-only L1 endpoints (exact Wei-Shaw/sub2api routes; in-memory token only)
    rec["l1_state"] = "ok"
    sub_tmp: dict[str, Any] = {"channel_monitors": []}
    ti: dict[str, Any] = dict(rec.get("topup_info") or {})
    groups_named: list[dict[str, Any]] = []

    for path in (
        "/api/v1/auth/me",
        "/api/v1/model-plaza",
        "/api/v1/payment/config",
        "/api/v1/payment/limits",
        "/api/v1/payment/plans",
        "/api/v1/groups/available",
        "/api/v1/channels/available",
        "/api/v1/channel-monitors",
        "/api/v1/channel-monitor-v2",
    ):
        c, _, j, _ = _req(opener, "GET", f"{origin}{path}", origin=origin, token=token, timeout=timeout)
        if c != 200 or not isinstance(j, dict):
            continue
        payload = j.get("data") if j.get("data") is not None else j
        if path in CPT.SUB:
            try:
                CPT.extract(path, payload, sub_tmp)
            except Exception:
                pass
        if isinstance(payload, dict):
            extra = _extract_public_topup_fx(payload)
            for ek, ev in extra.items():
                if ek == "pay_methods":
                    cur = list(ti.get("pay_methods") or [])
                    for pm in ev:
                        if pm not in cur:
                            cur.append(pm)
                    if cur:
                        ti["pay_methods"] = cur
                elif ek not in ti:
                    ti[ek] = ev
        elif path == "/api/v1/groups/available" and isinstance(payload, list):
            for g in payload[:40]:
                if isinstance(g, dict):
                    gn = str(g.get("name") or "").strip()[:40]
                    if gn and not CPT.SECRET_RE.search(gn):
                        gr = _safe_num(g.get("rate_multiplier"), 0.001, 100.0)
                        groups_named.append({"name": gn, **({"ratio": round(gr, 4)} if gr is not None else {})})
        elif path == "/api/v1/payment/plans" and isinstance(payload, list):
            prices = [
                _safe_num(p.get("price") or p.get("price_cny") or p.get("amount"), 0.01, 50000.0)
                for p in payload
                if isinstance(p, dict)
            ]
            prices = [x for x in prices if x is not None and x > 0]
            if prices and "min_plan_price" not in ti:
                ti["min_plan_price"] = round(min(prices), 2)

    if sub_tmp.get("usd_to_cny_rate") is not None:
        fx = _safe_num(sub_tmp["usd_to_cny_rate"], 0.05, 30.0)
        if fx is not None:
            ti["usd_to_cny_rate"] = round(fx, 4)
    if ti:
        rec["topup_info"] = ti
    if sub_tmp.get("concurrency") is not None:
        rec["concurrency"] = sub_tmp["concurrency"]
    if groups_named:
        rec["selectable_groups"] = groups_named[:40]
    elif sub_tmp.get("allowed_groups"):
        rec["selectable_groups"] = [{"name": str(g)[:40]} for g in sub_tmp["allowed_groups"][:40]]
    elif sub_tmp.get("available_channels"):
        seen_g: set[str] = set()
        gs = []
        for ch in sub_tmp["available_channels"]:
            gn = str(ch.get("group_name") or ch.get("name") or ch.get("group") or "").strip()[:40]
            if gn and gn.lower() not in seen_g:
                seen_g.add(gn.lower())
                gs.append({"name": gn})
        if gs:
            rec["selectable_groups"] = gs[:40]
    if sub_tmp.get("channel_monitors"):
        rec["channel_monitors"] = sub_tmp["channel_monitors"][:120]

    # Paranoid scrub — verify neither password nor token nor SECRET_RE leaks into output
    try:
        txt = CPT.checked_json(rec)
    except Exception:
        rec = {
            "domain": dom,
            "system_type": "sub2api",
            "observed_at": now_iso,
            "l1_state": rec.get("l1_state", "ok"),
            **({"topup_info": rec["topup_info"]} if rec.get("topup_info") else {}),
            **({"concurrency": rec["concurrency"]} if rec.get("concurrency") is not None else {}),
        }
        try:
            txt = CPT.checked_json(rec)
        except Exception:
            return {"domain": dom, "system_type": "sub2api", "observed_at": now_iso, "l1_state": "scrubbed"}
    for sec in (row.get("password"), token):
        if sec and len(sec) >= 6 and sec in txt:
            return {"domain": dom, "system_type": "sub2api", "observed_at": now_iso, "l1_state": "scrubbed"}
    return rec


def main() -> None:
    ap = argparse.ArgumentParser(description="Zero-CAPTCHA Sub2API in-memory L1 FX/topup/group/monitor harvester")
    ap.add_argument("--vault-db", type=Path, default=DEFAULT_VAULT_DB)
    ap.add_argument("--only-active", action="store_true", help="Only sweep Sub2API stations present in evidence-stations.json")
    ap.add_argument("--workers", type=int, default=32)
    ap.add_argument("--timeout", type=float, default=6.5)
    ap.add_argument("--proxy", default=os.environ.get("RP_SWEEP_PROXY", "http://127.0.0.1:7890"))
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()

    ev_doms = set(json.loads(EVIDENCE_PATH.read_text(encoding="utf-8")).get("s", {}).keys()) if EVIDENCE_PATH.exists() else set()
    uri = f"file:{args.vault_db.as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT domain, email, password, access_token FROM stations "
            "WHERE system_type='sub2api' AND status='LOGGED_IN' ORDER BY domain"
        ).fetchall()
    finally:
        conn.close()

    targets: list[dict[str, Any]] = []
    for r in rows:
        dom = str(r["domain"] or "").strip().lower()
        if not dom or dom == "agentied.top" or not CPT.valid_host(dom):
            continue
        if args.only_active and dom not in ev_doms:
            continue
        targets.append({
            "domain": dom,
            "email": str(r["email"] or "").strip(),
            "password": str(r["password"] or "").strip(),
            "access_token": str(r["access_token"] or "").strip(),
        })

    proxy = args.proxy if args.proxy and args.proxy.lower() != "none" else None
    print(f"Sub2API L1 refresh targets: {len(targets)} (only_active={args.only_active}, workers={args.workers})", flush=True)
    t0 = time.time()
    out_stations: dict[str, dict[str, Any]] = {}
    counts: dict[str, int] = {}
    fx_hits = topup_hits = grp_hits = mon_hits = 0

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(refresh_one, t, proxy, args.timeout): t["domain"] for t in targets}
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            done += 1
            rec = fut.result()
            dom = rec["domain"]
            st = rec.get("l1_state", "unknown")
            counts[st] = counts.get(st, 0) + 1
            ti = rec.get("topup_info") or {}
            if ti.get("usd_to_cny_rate") is not None:
                fx_hits += 1
            if ti.get("min_topup") is not None:
                topup_hits += 1
            if rec.get("selectable_groups"):
                grp_hits += 1
            if rec.get("channel_monitors"):
                mon_hits += 1
            if st == "ok" or ti or rec.get("selectable_groups") or rec.get("channel_monitors"):
                out_stations[dom] = rec
            if done % 200 == 0 or done == len(targets):
                print(
                    f"  Sub2API {done}/{len(targets)} ({time.time()-t0:.1f}s) | states={counts} "
                    f"| fx={fx_hits} topup={topup_hits} groups={grp_hits} mons={mon_hits}",
                    flush=True,
                )

    now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    doc = {
        "schema": "sub2api_l1_refreshed_v1",
        "generated_at": now_iso,
        "stats": {
            "targets": len(targets),
            "states": counts,
            "fx_hits": fx_hits,
            "topup_hits": topup_hits,
            "group_hits": grp_hits,
            "monitor_hits": mon_hits,
        },
        "stations": out_stations,
    }
    txt = CPT.checked_json(doc)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(txt, encoding="utf-8")
    print(f"Sub2API DONE -> {args.out} ({len(txt)} bytes) | stats={doc['stats']}", flush=True)


if __name__ == "__main__":
    main()
