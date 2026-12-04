"""Full-fleet station maintenance ledger & read-only closed-station registration-gate auditor.

Maintains visibility across ALL seeded relays (Stage 1 public pricing + Stage 0 closed/login-gated/
Sub2API/custom API gateways) and safely manages gitignored read-only auth credentials in
`data/auth-targets.local.json` (never committed to git, never written into snapshots or dist/).

Usage:
  py -3.12 tools/station_registry.py audit-closed --workers 96   # read-only /api/status gate audit of all 401 stations
  py -3.12 tools/station_registry.py export                      # emit data/ops/station-ledger.csv & summary JSON
  py -3.12 tools/station_registry.py verify-auth                 # test configured entries in data/auth-targets.local.json
"""
from __future__ import annotations

import argparse
import concurrent.futures
import csv
import email as _email_mod
from datetime import datetime
from email.header import decode_header
from email.utils import getaddresses, parsedate_to_datetime
import html as _html_mod
import http.cookiejar
import imaplib
import json
import os
import re
import secrets
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
import refresh as R  # noqa: E402

DATA = R.DATA
OPS_DIR = DATA / "ops"
AUDIT_FILE = DATA / "closed-auth-audit.json"
SOURCES_FILE = DATA / "mine-sources.json"
INTEL_FILE = DATA / "intel.json"
EMAIL_OBSERVER_FILE = DATA / "email-observer.local.json"  # strictly gitignored


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def _flag(v: Any) -> bool | None:
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)) and v in (0, 1):
        return bool(v)
    if isinstance(v, str) and v.strip().lower() in ("true", "false", "1", "0"):
        return v.strip().lower() in ("true", "1")
    return None


def classify_gate(status: dict[str, Any] | None, http_code: int | None) -> str:
    """Classify a login-gated (401) station by its public /api/status registration requirements."""
    if http_code != 200 or not isinstance(status, dict):
        return "non_newapi_or_unreachable"
    if not any(k in status for k in ("system_name", "version", "quota_per_unit", "price", "email_verification", "turnstile_check", "register_enabled")):
        return "non_newapi_or_unreachable"
    reg = _flag(status.get("register_enabled"))
    pwd_reg = _flag(status.get("password_register_enabled"))
    if reg is False or pwd_reg is False:
        return "oauth_or_closed_reg"
    turnstile = _flag(status.get("turnstile_check"))
    if turnstile is True:
        return "turnstile_or_captcha"
    email_v = _flag(status.get("email_verification"))
    if email_v is True:
        return "email_only_no_turnstile"
    return "open_no_verify"


def audit_one_status(domain: str, ua: str, timeout: float) -> dict[str, Any]:
    """Read-only GET `/api/status` to inspect public registration flags (zero login, zero bypass)."""
    code, body, err = R._get(f"https://{domain}/api/status", ua, timeout)
    j = R._json(body) if body else None
    st = (j.get("data") if isinstance(j.get("data"), dict) else j) if isinstance(j, dict) else None
    gate = classify_gate(st, code)
    oauth = []
    if isinstance(st, dict):
        for k, lbl in (
            ("github_oauth", "GitHub"),
            ("linuxdo_oauth", "Linux.do"),
            ("telegram_oauth", "Telegram"),
            ("wechat_login", "WeChat"),
            ("oidc_enabled", "OIDC"),
            ("discord_oauth", "Discord"),
        ):
            if _flag(st.get(k)) is True:
                oauth.append(lbl)
    sn = str((st or {}).get("system_name") or "").strip()[:40] if isinstance(st, dict) else ""
    if sn.lower() in R._GENERIC_SITE_NAMES:
        sn = ""
    return {
        "domain": domain,
        "status_http": code,
        "status_error": err if code != 200 else None,
        "gate": gate,
        "site_name": sn or None,
        "version": str((st or {}).get("version") or "")[:32] or None if isinstance(st, dict) else None,
        "price": (st or {}).get("price") if isinstance(st, dict) else None,
        "register_enabled": _flag((st or {}).get("register_enabled")) if isinstance(st, dict) else None,
        "password_register_enabled": _flag((st or {}).get("password_register_enabled")) if isinstance(st, dict) else None,
        "email_verification": _flag((st or {}).get("email_verification")) if isinstance(st, dict) else None,
        "turnstile_check": _flag((st or {}).get("turnstile_check")) if isinstance(st, dict) else None,
        "oauth": oauth,
        "audited_at": R.now_iso(),
    }


def collect_401_domains(state: dict[str, Any]) -> list[str]:
    """Return sorted Stage 0 domains whose pricing endpoint returned HTTP 401 (login-gated)."""
    out = []
    for d, v in state.items():
        if v.get("last_success_at"):
            continue
        if v.get("last_pricing_http") == 401:
            out.append(d)
    return sorted(out)


def collect_all_stage0_domains(state: dict[str, Any]) -> list[str]:
    """Return all sorted non-priced reachable Stage 0 domains (401/403/404/200/gateway_ok) not yet in Sub2API audit."""
    sub_doc = _load_json(SUB2API_AUDIT_FILE, {})
    sub_map = sub_doc.get("stations") if isinstance(sub_doc, dict) and isinstance(sub_doc.get("stations"), dict) else {}
    out = []
    for d, v in state.items():
        if not isinstance(v, dict) or v.get("last_success_at"):
            continue
        if v.get("last_pricing_http") == 401 or (v.get("last_gateway_ok") and d not in sub_map):
            out.append(d)
    return sorted(out)


def _audit_closed_or_sub2api(domain: str, gw_url: str | None, ua: str, timeout: float, detect_sub2api: bool) -> tuple[dict[str, Any], dict[str, Any] | None]:
    res = audit_one_status(domain, ua, timeout)
    if detect_sub2api and res.get("gate") == "non_newapi_or_unreachable":
        sub_r = _audit_one_sub2api(domain, gw_url, ua, timeout)
        if sub_r.get("ok"):
            return res, sub_r
    return res, None


def cmd_audit_closed(args: argparse.Namespace) -> None:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    state = _load_json(R.STATE, {})
    all_s0 = bool(getattr(args, "all_stage0", False))
    targets = collect_all_stage0_domains(state) if all_s0 else collect_401_domains(state)
    if args.limit > 0:
        targets = targets[: args.limit]
    print(f"audit-closed: read-only /api/status check on {len(targets)} Stage-0 stations (all_stage0={all_s0}, workers={args.workers})", flush=True)
    t0 = time.time()
    results: dict[str, dict[str, Any]] = {}
    new_subs: dict[str, dict[str, Any]] = {}
    with R.nowait_pool(args.workers) as ex:
        futs = {
            ex.submit(_audit_closed_or_sub2api, d, (state.get(d) or {}).get("last_gateway_url"), ua, args.timeout, all_s0): d
            for d in targets
        }
        for i, fut in enumerate(R.safe_completed(futs, args.deadline), 1):
            d = futs[fut]
            try:
                res, sub_r = fut.result()
                results[d] = res
                if isinstance(sub_r, dict):
                    new_subs[d] = sub_r
            except Exception as e:  # noqa: BLE001
                results[d] = {"domain": d, "status_http": None, "status_error": type(e).__name__, "gate": "non_newapi_or_unreachable", "oauth": [], "audited_at": R.now_iso()}
            if i % 200 == 0 or i == len(targets):
                print(f"  {i}/{len(targets)} (sub2api_discovered={len(new_subs)}, {time.time() - t0:.1f}s)", flush=True)
    counts = Counter(v["gate"] for v in results.values())
    doc = {
        "audited_at": R.now_iso(),
        "total": len(results),
        "gate_counts": dict(counts.most_common()),
        "stations": dict(sorted(results.items())),
    }
    AUDIT_FILE.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    if new_subs:
        sdoc = _load_json(SUB2API_AUDIT_FILE, {})
        sst = sdoc.get("stations") if isinstance(sdoc, dict) and isinstance(sdoc.get("stations"), dict) else {}
        sst.update(new_subs)
        ok_rows = [v for v in sst.values() if isinstance(v, dict) and v.get("ok")]
        sdoc = {
            "audited_at": R.now_iso(),
            "total_targets": len(sst),
            "reachable": len(ok_rows),
            "gate_counts": dict(Counter(v.get("gate") for v in ok_rows).most_common()),
            "oauth_counts": dict(Counter(p for v in ok_rows for p in (v.get("oauth") or [])).most_common()),
            "stations": dict(sorted(sst.items())),
        }
        SUB2API_AUDIT_FILE.write_text(json.dumps(sdoc, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    print(f"audit-closed done in {time.time() - t0:.1f}s: {dict(counts.most_common())} (sub2api_merged={len(new_subs)}) -> {AUDIT_FILE}")


def build_ledger_rows(
    seeds: list[str],
    state: dict[str, Any],
    endpoints: dict[str, str],
    sources: dict[str, Any],
    intel: dict[str, Any],
    audit_map: dict[str, dict[str, Any]],
    auth_domains: set[str],
) -> list[dict[str, Any]]:
    """Build normalized maintenance rows across all public + closed + unverified stations."""
    rows: list[dict[str, Any]] = []
    all_doms = sorted(set(seeds) | set(state.keys()))
    for d in all_doms:
        st = state.get(d) or {}
        au = audit_map.get(d) or {}
        src_entry = sources.get(d) or {}
        n_src = sum(len(v) for k, v in src_entry.items() if isinstance(v, list))
        it = intel.get(d) or {}
        age_days = it.get("domain_age_days")
        has_public = bool(st.get("last_success_at"))
        code = st.get("last_pricing_http")
        sysn = st.get("last_system") or ("new-api" if has_public else "unknown")
        gw_ok = bool(st.get("last_gateway_ok"))

        if has_public:
            tier = "stage1_public"
            bucket = "public_pricing"
        elif code == 401:
            tier = "stage0_401_login"
            bucket = au.get("gate") or "401_unaudited"
        elif sysn == "sub2api":
            tier = "stage0_sub2api"
            bucket = "sub2api_no_plaza"
        elif sysn == "api-gateway":
            tier = "stage0_api_gateway"
            bucket = "custom_api_gateway"
        elif code == 403 or sysn == "waf-or-closed":
            tier = "stage0_waf_403"
            bucket = "waf_or_403"
        elif gw_ok:
            tier = "stage0_other_live"
            bucket = f"live_{sysn}"
        else:
            tier = "dead_or_unverified"
            bucket = str(st.get("last_error") or "unverified")[:40]

        name = au.get("site_name") or st.get("last_site_name") or ""
        if str(name).strip().lower() in R._GENERIC_SITE_NAMES:
            name = ""
        # Priority score for onboarding closed stations (external directory authority + domain age + ease of onboarding)
        prio = n_src * 10
        if isinstance(age_days, (int, float)) and age_days >= 365:
            prio += 8
        elif isinstance(age_days, (int, float)) and age_days >= 180:
            prio += 4
        if bucket == "open_no_verify":
            prio += 6
        elif bucket == "email_only_no_turnstile":
            prio += 4

        rows.append({
            "priority": prio,
            "tier": tier,
            "bucket": bucket,
            "domain": d,
            "site_name": name or d,
            "system": sysn,
            "http_status": "" if code is None else code,
            "auth_configured": "yes" if d in auth_domains else "no",
            "register_enabled": "" if au.get("register_enabled") is None else ("yes" if au["register_enabled"] else "no"),
            "email_verify": "" if au.get("email_verification") is None else ("yes" if au["email_verification"] else "no"),
            "turnstile": "" if au.get("turnstile_check") is None else ("yes" if au["turnstile_check"] else "no"),
            "oauth": ",".join(au.get("oauth") or []),
            "sources_count": n_src,
            "domain_age_days": "" if age_days is None else int(age_days),
            "pricing_url": endpoints.get(d) or (f"https://{d}/api/pricing" if has_public else ""),
            "gateway_url": st.get("last_gateway_url") or "",
            "last_success_at": st.get("last_success_at") or "",
            "last_attempt_at": st.get("last_attempt_at") or "",
        })
    rows.sort(key=lambda r: (r["tier"], -r["priority"], r["domain"]))
    return rows


def cmd_export(args: argparse.Namespace) -> None:
    seeds = R.read_seeds()
    state = _load_json(R.STATE, {})
    endpoints = R.load_endpoints()
    sources = _load_json(SOURCES_FILE, {})
    intel = _load_json(INTEL_FILE, {})
    audit_doc = _load_json(AUDIT_FILE, {})
    audit_map = audit_doc.get("stations") or {}
    auth_domains = set(R.load_auth_targets().keys())

    rows = build_ledger_rows(seeds, state, endpoints, sources, intel, audit_map, auth_domains)
    OPS_DIR.mkdir(parents=True, exist_ok=True)
    csv_path = OPS_DIR / "station-ledger.csv"
    cols = [
        "priority", "tier", "bucket", "domain", "site_name", "system", "http_status",
        "auth_configured", "register_enabled", "email_verify", "turnstile", "oauth",
        "sources_count", "domain_age_days", "pricing_url", "gateway_url",
        "last_success_at", "last_attempt_at",
    ]
    with csv_path.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)

    tier_cnt = Counter(r["tier"] for r in rows)
    bucket_401 = Counter(r["bucket"] for r in rows if r["tier"] == "stage0_401_login")
    summary = {
        "exported_at": R.now_iso(),
        "total_tracked": len(rows),
        "auth_configured_count": len(auth_domains),
        "tier_counts": dict(tier_cnt.most_common()),
        "login_401_buckets": dict(bucket_401.most_common()),
        "csv_path": str(csv_path),
    }
    sum_path = OPS_DIR / "station-ledger-summary.json"
    sum_path.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


def _make_station_req(domain: str, ua: str, timeout: float):
    cj = http.cookiejar.CookieJar()
    R._get_opener()
    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=R._SSL_CTX),
        urllib.request.HTTPCookieProcessor(cj),
    )
    hdrs = {
        "User-Agent": ua,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": f"https://{domain}",
        "Referer": f"https://{domain}/register",
    }

    def _req(method: str, path: str, payload: dict[str, Any] | None = None, extra: dict[str, str] | None = None) -> tuple[int, Any, str]:
        h = {**hdrs, **(extra or {})}
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(f"https://{domain}{path}", data=data, headers=h, method=method)
        try:
            with opener.open(req, timeout=timeout) as r:
                raw = r.read(131072).decode("utf-8", "replace")
                try:
                    return r.status, json.loads(raw), ""
                except ValueError:
                    return r.status, None, "non-json"
        except urllib.error.HTTPError as e:
            raw = ""
            try:
                raw = e.read(16384).decode("utf-8", "replace")
            except Exception:  # noqa: BLE001
                pass
            try:
                return e.code, json.loads(raw), f"HTTP {e.code}"
            except ValueError:
                return e.code, None, f"HTTP {e.code}"
        except Exception as e:  # noqa: BLE001
            return 0, None, type(e).__name__

    return _req


def _complete_observer_onboard(domain: str, uname: str, pwd: str, ua: str, timeout: float, _req) -> dict[str, Any]:
    """Shared login -> mint permanent token (or fallback login flow + logout) -> live pricing check."""
    st_l, j_l, err_l = _req("POST", "/api/user/login", {"username": uname, "password": pwd})
    if st_l != 200 or not (isinstance(j_l, dict) and j_l.get("success")):
        msg = str((j_l or {}).get("message") or err_l or f"HTTP {st_l}")[:100]
        return {"domain": domain, "ok": False, "step": "login", "reason": msg}
    ldata = j_l.get("data") if isinstance(j_l.get("data"), dict) else {}
    uobj = ldata.get("user") if isinstance(ldata.get("user"), dict) else ldata
    uid = uobj.get("id")
    jwt = str(ldata.get("access_token") or ldata.get("token") or "").strip()
    extra: dict[str, str] = {}
    if uid is not None:
        extra["New-Api-User"] = str(uid)
    if jwt:
        extra["Authorization"] = jwt if jwt.lower().startswith("bearer ") else f"Bearer {jwt}"

    token = None
    try:
        for m_tok in ("GET", "POST"):
            st_t, j_t, _ = _req(m_tok, "/api/user/token", None if m_tok == "GET" else {}, extra)
            if st_t == 200 and isinstance(j_t, dict) and j_t.get("success") and isinstance(j_t.get("data"), str):
                cand = j_t["data"].strip()
                if len(cand) >= 8 and not cand.startswith("eyJ"):
                    token = cand
                    break
    finally:
        for m_lo in ("POST", "GET"):
            st_lo, _, _ = _req(m_lo, "/api/user/logout", {} if m_lo == "POST" else None, extra)
            if st_lo not in (404, 405):
                break

    auth: dict[str, Any] = {}
    auth_kind = "token"
    if token:
        auth["access_token"] = token
        if uid is not None:
            auth["user_id"] = uid
    else:
        auth_kind = "login"
        auth["username"] = uname
        auth["password"] = pwd
        if uid is not None:
            auth["user_id"] = uid

    res = R.fetch_one(domain, ua, timeout, auth=auth)
    pr = res.get("pricing")
    n_models = len((pr or {}).get("data") or []) if isinstance(pr, dict) else 0
    if pr is None or n_models < 3:
        if auth_kind == "token":
            auth2 = {"username": uname, "password": pwd, **({"user_id": uid} if uid is not None else {})}
            res2 = R.fetch_one(domain, ua, timeout, auth=auth2)
            pr2 = res2.get("pricing")
            n2 = len((pr2 or {}).get("data") or []) if isinstance(pr2, dict) else 0
            if pr2 is not None and n2 >= 3:
                return {"domain": domain, "ok": True, "auth_kind": "login", "models": n2, "system": res2.get("system"), "auth": auth2}
        return {"domain": domain, "ok": False, "step": "pricing", "reason": f"http={res.get('pricing_http')} models={n_models} err={res.get('pricing_error')}"}

    return {"domain": domain, "ok": True, "auth_kind": auth_kind, "models": n_models, "system": res.get("system"), "auth": auth}


def _onboard_one_open(domain: str, ua: str, timeout: float) -> dict[str, Any]:
    """Register ONE user-authorized read-only observer account on an open_no_verify New API 401 station.

    Never bypasses CAPTCHA/Turnstile/WAF/email gates: if the server requests any verification or rejects
    registration, stops immediately and returns the exact reason. Credentials are returned in-memory only
    for saving into gitignored `data/auth-targets.local.json`.
    """
    _req = _make_station_req(domain, ua, timeout)
    uname = "rd" + secrets.token_hex(4)
    pwd = "Rd!" + secrets.token_hex(6)
    st_r, j_r, err_r = _req("POST", "/api/user/register", {"username": uname, "password": pwd, "password2": pwd})
    if st_r != 200 or not (isinstance(j_r, dict) and j_r.get("success")):
        msg = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
        return {"domain": domain, "ok": False, "step": "register", "reason": msg}
    return _complete_observer_onboard(domain, uname, pwd, ua, timeout, _req)


# ---------------------------------------------------------------- Batch 1B: authorized observer IMAP onboarding
_CAPTCHA_HINT_RE = re.compile(r"turnstile|captcha|cf[-_]?turnstile|go_captcha|geetest|slider|验证未通过|人机|图形验证|滑块|验证码错误", re.I)
_PLUS_REJECT_RE = re.compile(r"格式|invalid\s*(?:email|address)|illegal|\+|不支持.*\+|不能包含|特殊字符|特殊符号|别名|alias", re.I)
_DOMAIN_REJECT_RE = re.compile(r"白名单|whitelist|后缀|域名|domain|gmail|qq\.com|不支持.*邮箱|仅支持|allowed|not\s+allow|restricted|禁止", re.I)
_EXISTS_REJECT_RE = re.compile(r"already\s+(?:exists|in\s+use)|已存在|已注册|已被注册|已被占用|重复注册", re.I)
_IMAP_LOCK = threading.Lock()
_QQ_SERIAL_LOCK = threading.Lock()
_DOT_COUNTER_LOCK = threading.Lock()
_DOT_COUNTER = 0


_STOP_CODE_WORDS = frozenset({
    "CODE", "HERE", "YOUR", "THIS", "THAT", "WILL", "WITH", "FROM",
    "NONE", "NULL", "TRUE", "FAIL", "HTML", "HTTP", "HTTPS", "MAIL",
    "EMAIL", "HELLO", "TOKEN", "VERIFY", "USER", "PASS", "LOGIN", "SIGN",
    "SENT", "PLEASE", "IGNORE", "EXPIRES", "MINUTES", "ACCOUNT", "SUB2API",
    "VALID", "WITHIN",
})


def _normalize_email_observer(doc: Any) -> dict[str, Any] | None:
    if not isinstance(doc, dict):
        return None
    mode = str(doc.get("mode") or "imap").strip().lower()
    if mode == "email_mcp":
        tok = str(doc.get("token") or "").strip()
        tok_file = str(doc.get("token_file") or "").strip()
        has_tok = bool(tok) or (bool(tok_file) and Path(tok_file).is_file())
        if not (doc.get("runtime_url") and doc.get("email") and has_tok):
            return None
        out = dict(doc)
        out["mode"] = "email_mcp"
        out.setdefault("connection", "qq")
        out.setdefault("folders", ["INBOX", "Junk"])
        fb = out.get("fallback")
        if isinstance(fb, dict):
            fb_norm = _normalize_email_observer({
                "mode": fb.get("mode") or out["mode"],
                "runtime_url": fb.get("runtime_url") or out.get("runtime_url"),
                "token": fb.get("token") or out.get("token"),
                "token_file": fb.get("token_file") or out.get("token_file"),
                **fb,
            })
            out["fallback"] = fb_norm
        return out
    if not (doc.get("imap_host") and doc.get("email") and doc.get("password")):
        return None
    return doc


def load_email_observer() -> dict[str, Any] | None:
    """Load observer config from `RELAY_EMAIL_OBSERVER_JSON` or gitignored `data/email-observer.local.json`."""
    raw = os.environ.get("RELAY_EMAIL_OBSERVER_JSON", "").strip()
    doc: Any = None
    if raw:
        try:
            doc = json.loads(raw)
        except ValueError:
            doc = None
    elif EMAIL_OBSERVER_FILE.exists():
        doc = _load_json(EMAIL_OBSERVER_FILE, None)
    return _normalize_email_observer(doc)


def gmail_dot_variant(base_email: str, index: int) -> str | None:
    """Generate the `index`-th unique dotted Gmail local-part alias (1 <= index < 2**(len-1))."""
    base = str(base_email or "").strip()
    if "@" not in base:
        return None
    local_raw, host = base.split("@", 1)
    clean = re.sub(r"\.", "", local_raw.split("+", 1)[0])
    n_gaps = len(clean) - 1
    if n_gaps <= 0:
        return None
    max_variants = (1 << min(n_gaps, 12)) - 1
    if index < 1:
        return None
    mask = ((index - 1) % max_variants) + 1
    chars = [clean[0]]
    for j in range(n_gaps):
        if (mask >> j) & 1:
            chars.append(".")
        chars.append(clean[j + 1])
    cand = f"{''.join(chars)}@{host}"
    if cand.lower() == base.lower():
        mask2 = (mask % max_variants) + 1
        if mask2 == mask:
            return None
        chars = [clean[0]]
        for j in range(n_gaps):
            if (mask2 >> j) & 1:
                chars.append(".")
            chars.append(clean[j + 1])
        cand = f"{''.join(chars)}@{host}"
    return cand


def next_gmail_dot_variant(base_email: str) -> str | None:
    global _DOT_COUNTER
    with _DOT_COUNTER_LOCK:
        _DOT_COUNTER += 1
        idx = _DOT_COUNTER
    return gmail_dot_variant(base_email, idx)


def observer_email_for(cfg: dict[str, Any], domain: str, tag: str) -> str:
    """Derive a per-station observer address using plus-aliasing or catch-all domain when enabled."""
    base = str(cfg.get("email") or "").strip()
    clean_tag = re.sub(r"[^a-z0-9]", "", tag.lower())[:12] or "obs"
    catchall = str(cfg.get("catchall_domain") or "").strip().lstrip("@")
    if catchall:
        dom_slug = re.sub(r"[^a-z0-9]", "", domain.lower())[:16]
        return f"obs.{dom_slug}.{clean_tag}@{catchall}"
    if cfg.get("plus_alias") and "@" in base:
        local, host = base.split("@", 1)
        local = local.split("+", 1)[0]
        return f"{local}+obs{clean_tag}@{host}"
    return base


def _clean_email_plain(raw: str) -> str:
    cleaned = _html_mod.unescape(raw or "")
    cleaned = re.sub(r"<(?:style|script)[^>]*>.*?</(?:style|script)>", " ", cleaned, flags=re.I | re.S)
    plain = re.sub(r"<[^>]+>", " ", cleaned)
    plain = re.sub(r"https?://\S+", " ", plain)
    return re.sub(r"\s+", " ", plain).strip()


def extract_verification_code(subject: str, body: str) -> str | None:
    """Extract a 4-8 character verification code from common Chinese/English verification email templates."""
    parts = [p for p in (_clean_email_plain(body), _clean_email_plain(subject)) if p]
    for plain in parts:
        for pat in (
            r"(?:验证码|校验码|动态码|确认码|verification\s+code|verify\s+code|your\s+code|security\s+code|otp)\s*(?:(?:如下方|如下所示|如下|是|为|is|for\s+[^:：]{1,30}\s+is)\s*)?[:：\s是为]*([A-Za-z0-9]{4,8})(?![A-Za-z0-9])",
            r"(?<![A-Za-z0-9])([0-9]{6})(?![A-Za-z0-9])(?=\s*(?:有效期|分钟|min|within))",
            r"(?:code|码)[:：\s]+([0-9]{4,8})(?![A-Za-z0-9])",
        ):
            for m in re.finditer(pat, plain, re.I):
                tok = m.group(1).strip()
                if tok.isdigit() and 2020 <= int(tok) <= 2039:
                    continue
                if tok.isalpha() and (not tok.isupper() or tok.upper() in _STOP_CODE_WORDS):
                    continue
                return tok
    for plain in parts:
        for tok in re.findall(r"(?<![A-Za-z0-9])([0-9]{6})(?![A-Za-z0-9])", plain):
            if 202000 <= int(tok) <= 203912:
                continue
            return tok
    return None


def _decode_mime(val: str | None) -> str:
    if not val:
        return ""
    parts = []
    for chunk, cs in decode_header(val):
        if isinstance(chunk, bytes):
            parts.append(chunk.decode(cs or "utf-8", "replace"))
        else:
            parts.append(str(chunk))
    return "".join(parts)


def poll_imap_code(
    cfg: dict[str, Any],
    recipient_email: str,
    domain: str,
    *,
    timeout_s: float = 45.0,
    poll_interval: float = 3.5,
) -> str | None:
    """Read-only IMAP poll (`INBOX` `readonly=True`) for the observer's verification code."""
    host = str(cfg["imap_host"])
    port = int(cfg.get("imap_port") or 993)
    user = str(cfg.get("imap_user") or cfg["email"])
    pwd = str(cfg["password"])
    folder = str(cfg.get("folder") or "INBOX")
    recip_l = recipient_email.lower()
    dom_l = domain.lower()
    root_lbl = dom_l.rsplit(".", 2)[-2] if dom_l.count(".") >= 1 else dom_l
    deadline = time.monotonic() + max(5.0, timeout_s)
    seen_uids: set[bytes] = set()

    while time.monotonic() < deadline:
        with _IMAP_LOCK:
            try:
                M = imaplib.IMAP4_SSL(host, port, timeout=12)
                try:
                    M.login(user, pwd)
                    M.select(folder, readonly=True)
                    status, data = M.search(None, "ALL")
                    if status == "OK" and data and data[0]:
                        ids = data[0].split()[-20:]
                        for msg_id in reversed(ids):
                            if msg_id in seen_uids:
                                continue
                            seen_uids.add(msg_id)
                            st_f, msg_data = M.fetch(msg_id, "(RFC822)")
                            if st_f != "OK" or not msg_data or not isinstance(msg_data[0], tuple):
                                continue
                            msg = _email_mod.message_from_bytes(msg_data[0][1])
                            to_hdr = _decode_mime(msg.get("To")).lower()
                            from_hdr = _decode_mime(msg.get("From")).lower()
                            subj = _decode_mime(msg.get("Subject"))
                            body_parts: list[str] = []
                            if msg.is_multipart():
                                for part in msg.walk():
                                    if part.get_content_type() in ("text/plain", "text/html"):
                                        pl = part.get_payload(decode=True)
                                        if pl:
                                            body_parts.append(pl.decode(part.get_content_charset() or "utf-8", "replace"))
                            else:
                                pl = msg.get_payload(decode=True)
                                if pl:
                                    body_parts.append(pl.decode(msg.get_content_charset() or "utf-8", "replace"))
                            body = "\n".join(body_parts)
                            hay = f"{to_hdr} {from_hdr} {subj} {body}".lower()
                            alias_match = ("+" in recip_l and recip_l in hay) or recip_l.split("@")[0] in to_hdr
                            if not (alias_match or dom_l in hay or (len(root_lbl) >= 4 and root_lbl in hay)):
                                continue
                            code = extract_verification_code(subj, body)
                            if code:
                                return code
                finally:
                    try:
                        M.logout()
                    except Exception:  # noqa: BLE001
                        pass
            except Exception:  # noqa: BLE001
                pass
        if time.monotonic() + poll_interval >= deadline:
            break
        time.sleep(poll_interval)
    return None


def _email_mcp_token(cfg: dict[str, Any]) -> str:
    tok = str(cfg.get("token") or "").strip()
    if tok:
        return tok
    tf = str(cfg.get("token_file") or "").strip()
    if tf:
        try:
            return Path(tf).read_text(encoding="utf-8").strip()
        except OSError:
            return ""
    return ""


def _email_mcp_action(
    cfg: dict[str, Any],
    action: str,
    inp: dict[str, Any],
    timeout: float = 25.0,
) -> dict[str, Any] | None:
    """Invoke a local read-only email-mcp runtime action without proxy interference."""
    tok = _email_mcp_token(cfg)
    base = str(cfg.get("runtime_url") or "").rstrip("/")
    if not tok or not base:
        return None
    conn = str(cfg.get("connection") or "").strip()
    url = f"{base}/v1/actions/{action}"
    if conn:
        url += f"?connectionName={urllib.parse.quote(conn, safe='')}"
    req = urllib.request.Request(
        url,
        data=json.dumps({"input": inp}).encode("utf-8"),
        method="POST",
        headers={"authorization": f"Bearer {tok}", "Content-Type": "application/json"},
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=timeout) as r:
            res = json.loads(r.read(2 * 1024 * 1024).decode("utf-8", "replace"))
        return res if isinstance(res, dict) else None
    except Exception:  # noqa: BLE001
        return None


def _extract_mcp_msgs(res: Any) -> list[dict[str, Any]]:
    raw = (res or {}).get("data") if isinstance(res, dict) else None
    if isinstance(raw, list):
        return [m for m in raw if isinstance(m, dict)]
    if isinstance(raw, dict):
        return [m for m in (raw.get("messages") or raw.get("emails") or []) if isinstance(m, dict)]
    return []


def _to_addresses_lower(to_hdr: str) -> set[str]:
    return {addr.strip().lower() for _, addr in getaddresses([to_hdr or ""]) if addr and "@" in addr}


def _snapshot_email_mcp_uids(cfg: dict[str, Any]) -> dict[str, set[str]]:
    """Record current visible message IDs/UIDs so only newly arriving codes are inspected."""
    folders = list(cfg.get("folders") or ["INBOX", "Junk"])
    conn = str(cfg.get("connection") or "qq").lower()
    seen: dict[str, set[str]] = {f: set() for f in folders}
    with _IMAP_LOCK:
        if conn == "gmail" or cfg.get("action_prefix") == "gmail":
            res = _email_mcp_action(
                cfg,
                "gmail.fetch_emails",
                {"maxResults": 30, "includeSpamTrash": True, "detail": "ids"},
            )
            box = seen.setdefault("INBOX", set())
            for m in _extract_mcp_msgs(res):
                mid = m.get("messageId") or m.get("id")
                if mid:
                    box.add(str(mid))
            return seen
        if conn == "outlook" or cfg.get("action_prefix") == "outlook":
            res = _email_mcp_action(cfg, "outlook.list_messages", {"top": 20})
            box = seen.setdefault("INBOX", set())
            for m in _extract_mcp_msgs(res):
                if m.get("id"):
                    box.add(str(m["id"]))
            return seen
        for folder in folders:
            res = _email_mcp_action(cfg, "generic_imap.search_emails", {"folder": folder, "limit": 12})
            mails = ((res or {}).get("data") or {}).get("emails") or []
            box = seen.setdefault(folder, set())
            for m in mails:
                if isinstance(m, dict) and m.get("uid") is not None:
                    box.add(str(m["uid"]))
    return seen


_GENERIC_SITE_NAMES = frozenset({
    "sub2api", "new api", "one api", "done hub", "veloera",
    "api", "ai", "openai", "claude", "gemini", "llm", "gpt",
})


def _compact_token(s: str) -> str:
    return re.sub(r"[\s\-_·.!！?？\[\]【】()（）]+", "", (s or "").lower())


def _sender_text_and_dom(frm: Any) -> tuple[str, str]:
    if isinstance(frm, dict):
        name = str(frm.get("name") or "").strip()
        email_s = str(frm.get("email") or frm.get("address") or "").strip()
        txt = f"{name} {email_s}".strip()
    else:
        txt = str(frm or "").strip()
        email_s = txt
    m = re.search(r"@([a-z0-9.-]+\.[a-z]{2,})", email_s.lower())
    return txt, (m.group(1) if m else "")


def _match_hint_score(
    hay: str,
    recip_l: str,
    dom_l: str,
    root_lbl: str,
    site_l: str,
    *,
    sender_dom: str = "",
) -> int:
    score = 0
    if ("+" in recip_l or recip_l) and recip_l in hay:
        score += 10
    if sender_dom and dom_l and (
        sender_dom == dom_l or dom_l.endswith("." + sender_dom) or sender_dom.endswith("." + dom_l)
    ):
        score += 8
    if dom_l and dom_l in hay:
        score += 6
    if len(root_lbl) >= 4 and root_lbl in hay:
        score += 3
    if site_l and site_l not in _GENERIC_SITE_NAMES and (len(site_l) >= 3 or any(ord(c) > 127 for c in site_l)):
        if site_l in hay:
            score += 5
        else:
            cs = _compact_token(site_l)
            if len(cs) >= 2 and cs in _compact_token(hay):
                score += 4
    return score


def _gmail_fields(m: dict[str, Any]) -> tuple[str, str, str, str, str]:
    mid = str(m.get("messageId") or m.get("id") or "")
    sender = str(m.get("sender") or m.get("from") or "")
    to_hdr = str(m.get("to") or "")
    subj = str(m.get("subject") or "")
    prev = m.get("preview")
    prev_body = prev.get("body") if isinstance(prev, dict) else ""
    body = str(m.get("messageText") or m.get("body") or m.get("text") or prev_body or m.get("snippet") or m.get("html") or "")
    return mid, sender, to_hdr, subj, body


def poll_email_mcp_code(
    cfg: dict[str, Any],
    recipient_email: str,
    domain: str,
    *,
    timeout_s: float = 24.0,
    poll_interval: float = 2.0,
    known_uids: dict[str, set[str]] | None = None,
    site_name: str = "",
    initial_delay: float = 2.0,
) -> tuple[str | None, list[str]]:
    """Read-only email-mcp poll (`generic_imap` INBOX/Junk, `gmail`, or `outlook`) returning (best_code, backups)."""
    folders = list(cfg.get("folders") or ["INBOX", "Junk"])
    conn = str(cfg.get("connection") or "qq").lower()
    is_gmail = conn == "gmail" or cfg.get("action_prefix") == "gmail"
    is_outlook = conn == "outlook" or cfg.get("action_prefix") == "outlook"
    recip_l = recipient_email.lower()
    base_l = str(cfg.get("email") or "").strip().lower()
    strict_alias = bool(recip_l and base_l and (recip_l != base_l or "+" in recip_l))
    dom_l = domain.lower()
    root_lbl = dom_l.rsplit(".", 2)[-2] if dom_l.count(".") >= 1 else dom_l
    site_l = (site_name or "").strip().lower()
    if known_uids is None:
        known_uids = _snapshot_email_mcp_uids(cfg)

    deadline = time.monotonic() + max(4.0, timeout_s)
    if initial_delay > 0:
        time.sleep(min(initial_delay, max(0.0, deadline - time.monotonic())))

    while True:
        found: list[tuple[int, str]] = []
        with _IMAP_LOCK:
            if is_gmail:
                res = _email_mcp_action(
                    cfg,
                    "gmail.fetch_emails",
                    {"maxResults": 10, "includeSpamTrash": True, "detail": "full"},
                )
                box = known_uids.setdefault("INBOX", set())
                for m in _extract_mcp_msgs(res):
                    mid, sender, to_hdr, subj, body = _gmail_fields(m)
                    if not mid or mid in box:
                        continue
                    to_addrs = _to_addresses_lower(to_hdr)
                    if strict_alias and to_hdr and recip_l not in to_addrs and recip_l not in to_hdr.lower():
                        continue
                    box.add(mid)
                    if not body:
                        det = _email_mcp_action(cfg, "gmail.get_message", {"messageId": mid})
                        d = (det or {}).get("data") if isinstance((det or {}).get("data"), dict) else {}
                        subj = str(d.get("subject") or subj)
                        body = str(d.get("body") or d.get("messageText") or "")
                        sender = str(d.get("from") or d.get("sender") or sender)
                        to_hdr = str(d.get("to") or to_hdr)
                    code = extract_verification_code(subj, body)
                    if code:
                        sc = _match_hint_score(f"{to_hdr} {sender} {subj} {body}".lower(), recip_l, dom_l, root_lbl, site_l)
                        found.append((sc, code))
            elif is_outlook:
                res = _email_mcp_action(cfg, "outlook.list_messages", {"top": 12})
                box = known_uids.setdefault("INBOX", set())
                for m in _extract_mcp_msgs(res):
                    mid = str(m.get("id") or "")
                    if not mid or mid in box:
                        continue
                    box.add(mid)
                    subj = str(m.get("subject") or "")
                    sender = str((((m.get("from") or {}).get("emailAddress") or {}).get("address")) or "")
                    to_hdr = " ".join(
                        str(((r or {}).get("emailAddress") or {}).get("address") or "")
                        for r in (m.get("toRecipients") or [])
                        if isinstance(r, dict)
                    )
                    bobj = m.get("body")
                    body = str((bobj.get("content") if isinstance(bobj, dict) else "") or m.get("bodyPreview") or "")
                    code = extract_verification_code(subj, body)
                    if code:
                        sc = _match_hint_score(f"{to_hdr} {sender} {subj} {body}".lower(), recip_l, dom_l, root_lbl, site_l)
                        found.append((sc, code))
            else:
                candidates: list[tuple[int, str, dict[str, Any]]] = []
                for folder in folders:
                    res = _email_mcp_action(cfg, "generic_imap.search_emails", {"folder": folder, "limit": 10})
                    mails = ((res or {}).get("data") or {}).get("emails") or []
                    box = known_uids.setdefault(folder, set())
                    for m in mails:
                        if not isinstance(m, dict) or m.get("uid") is None:
                            continue
                        uid_str = str(m["uid"])
                        if uid_str in box:
                            continue
                        sc = _match_hint_score(f"{m.get('from','')} {m.get('subject','')}".lower(), recip_l, dom_l, root_lbl, site_l)
                        candidates.append((sc, folder, m))
                candidates.sort(key=lambda item: -item[0])
                for sc_hdr, folder, m in candidates:
                    known_uids.setdefault(folder, set()).add(str(m["uid"]))
                    det = _email_mcp_action(cfg, "generic_imap.get_email", {"folder": folder, "uid": m["uid"]})
                    d = (det or {}).get("data") or {}
                    subj = str(d.get("subject") or m.get("subject") or "")
                    body = f"{d.get('text') or ''}\n{d.get('html') or ''}"
                    code = extract_verification_code(subj, body)
                    if code:
                        sc = max(sc_hdr, _match_hint_score(f"{d.get('from','')} {subj} {body}".lower(), recip_l, dom_l, root_lbl, site_l))
                        found.append((sc, code))
        if found:
            found.sort(key=lambda item: -item[0])
            codes: list[str] = []
            for _, c in found:
                if c not in codes:
                    codes.append(c)
            return codes[0], codes[1:]
        rem = deadline - time.monotonic()
        if rem <= 0.2:
            break
        time.sleep(min(poll_interval, rem))
    return None, []


class GmailInboxRouter:
    """Shared read-only background poller that routes Gmail alias codes to concurrent workers by exact `To:`."""

    def __init__(
        self,
        cfg: dict[str, Any],
        poll_interval: float = 2.0,
        action_fn=None,
    ) -> None:
        self.cfg = dict(cfg)
        self.poll_interval = max(0.05, float(poll_interval))
        self._action_fn = action_fn or _email_mcp_action
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._seen_ids: set[str] = set()
        self._waiters: dict[str, dict[str, Any]] = {}
        self._thread: threading.Thread | None = None
        self._dot_idx = 0

    def __enter__(self) -> "GmailInboxRouter":
        self.start()
        return self

    def __exit__(self, *_exc: Any) -> None:
        self.stop()

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        res = self._action_fn(
            self.cfg,
            "gmail.fetch_emails",
            {"maxResults": 100, "includeSpamTrash": True, "detail": "ids"},
        )
        with self._lock:
            for m in _extract_mcp_msgs(res):
                mid = m.get("messageId") or m.get("id")
                if mid:
                    self._seen_ids.add(str(mid))
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="gmail-inbox-router", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=3.0)
            self._thread = None

    def next_dot_alias(self) -> str | None:
        with self._lock:
            self._dot_idx += 1
            idx = self._dot_idx
        return gmail_dot_variant(str(self.cfg.get("email") or ""), idx)

    def register_waiter(self, recipient_email: str, domain: str = "", site_name: str = "") -> None:
        key = recipient_email.strip().lower()
        with self._lock:
            self._waiters[key] = {"event": threading.Event(), "codes": []}

    def unregister_waiter(self, recipient_email: str, domain: str = "") -> None:
        key = recipient_email.strip().lower()
        with self._lock:
            self._waiters.pop(key, None)

    def wait_code(
        self,
        recipient_email: str,
        domain: str = "",
        timeout_s: float = 45.0,
        *,
        exclude: set[str] | None = None,
    ) -> tuple[str | None, list[str]]:
        key = recipient_email.strip().lower()
        deadline = time.monotonic() + max(1.0, float(timeout_s))
        excl = exclude or set()
        while True:
            with self._lock:
                slot = self._waiters.get(key)
                if not slot:
                    return None, []
                avail = [c for c in slot["codes"] if c not in excl]
                if avail:
                    return avail[0], avail[1:]
                slot["event"].clear()
            rem = deadline - time.monotonic()
            if rem <= 0:
                return None, []
            slot["event"].wait(timeout=rem)

    def poll_once(self) -> None:
        with self._lock:
            if not self._waiters:
                return
            active_keys = set(self._waiters.keys())

        res = self._action_fn(
            self.cfg,
            "gmail.fetch_emails",
            {"maxResults": 100, "includeSpamTrash": True, "detail": "summary"},
        )
        msgs = _extract_mcp_msgs(res)
        if not msgs:
            return

        to_fetch: list[tuple[str, list[str], str]] = []
        with self._lock:
            active_keys = set(self._waiters.keys())
            for m in msgs:
                mid = str(m.get("messageId") or m.get("id") or "")
                if not mid or mid in self._seen_ids:
                    continue
                self._seen_ids.add(mid)
                to_hdr = str(m.get("to") or "").lower()
                addrs = _to_addresses_lower(to_hdr)
                matched = [k for k in active_keys if k in addrs or (to_hdr and k in to_hdr)]
                if matched:
                    to_fetch.append((mid, matched, str(m.get("subject") or "")))

        if not to_fetch:
            return

        def _fetch_and_wake(item: tuple[str, list[str], str]) -> None:
            mid, matched_keys, sum_subj = item
            det = self._action_fn(self.cfg, "gmail.get_message", {"messageId": mid})
            d = (det or {}).get("data") if isinstance((det or {}).get("data"), dict) else {}
            subj = str(d.get("subject") or sum_subj or "")
            body = str(d.get("body") or d.get("messageText") or d.get("text") or d.get("snippet") or "")
            code = extract_verification_code(subj, body)
            if not code:
                return
            with self._lock:
                for k in matched_keys:
                    slot = self._waiters.get(k)
                    if slot is not None:
                        if code not in slot["codes"]:
                            slot["codes"].append(code)
                        slot["event"].set()

        if len(to_fetch) == 1:
            _fetch_and_wake(to_fetch[0])
        else:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(to_fetch))) as fx:
                list(fx.map(_fetch_and_wake, to_fetch))

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.poll_once()
            except Exception:  # noqa: BLE001
                pass
            self._stop.wait(self.poll_interval)


def _parse_mail_epoch(date_val: Any) -> float | None:
    s = str(date_val or "").strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt.timestamp()
    except Exception:  # noqa: BLE001
        pass
    try:
        return parsedate_to_datetime(s).timestamp()
    except Exception:  # noqa: BLE001
        return None


class ImapInboxRouter:
    """Shared read-only IMAP background poller enabling concurrent multi-site registration over one shared inbox."""

    def __init__(
        self,
        cfg: dict[str, Any],
        poll_interval: float = 1.2,
        action_fn=None,
        unclaimed_delay: float = 15.0,
    ) -> None:
        self.cfg = dict(cfg)
        self.folders = list(cfg.get("folders") or ["INBOX", "Junk"])
        self.poll_interval = max(0.05, float(poll_interval))
        self.unclaimed_delay = max(0.05, float(unclaimed_delay))
        self._action_fn = action_fn or _email_mcp_action
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._seen: dict[str, set[str]] = {f: set() for f in self.folders}
        self._waiters: dict[str, dict[str, Any]] = {}
        self._unclaimed: list[dict[str, Any]] = []
        self._ord_seq = 0
        self._thread: threading.Thread | None = None

    def __enter__(self) -> "ImapInboxRouter":
        self.start()
        return self

    def __exit__(self, *_exc: Any) -> None:
        self.stop()

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        with _IMAP_LOCK:
            for folder in self.folders:
                res = self._action_fn(self.cfg, "generic_imap.search_emails", {"folder": folder, "limit": 35})
                mails = ((res or {}).get("data") or {}).get("emails") or []
                box = self._seen.setdefault(folder, set())
                for m in mails:
                    if isinstance(m, dict) and m.get("uid") is not None:
                        box.add(str(m["uid"]))
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="imap-inbox-router", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=3.0)
            self._thread = None

    def register_waiter(self, recipient_email: str, domain: str = "", site_name: str = "") -> None:
        dom_l = domain.strip().lower() or recipient_email.strip().lower()
        root_lbl = dom_l.rsplit(".", 2)[-2] if dom_l.count(".") >= 1 else dom_l
        with self._lock:
            self._ord_seq += 1
            self._waiters[dom_l] = {
                "event": threading.Event(),
                "codes": [],
                "recip": recipient_email.strip().lower(),
                "dom": dom_l,
                "root": root_lbl,
                "site": (site_name or "").strip().lower(),
                "started_at": time.monotonic(),
                "wall_ts": time.time(),
                "ord": self._ord_seq,
            }

    def unregister_waiter(self, recipient_email: str, domain: str = "") -> None:
        dom_l = domain.strip().lower() or recipient_email.strip().lower()
        with self._lock:
            self._waiters.pop(dom_l, None)

    def wait_code(
        self,
        recipient_email: str,
        domain: str = "",
        timeout_s: float = 45.0,
        *,
        exclude: set[str] | None = None,
    ) -> tuple[str | None, list[str]]:
        dom_l = domain.strip().lower() or recipient_email.strip().lower()
        deadline = time.monotonic() + max(1.0, float(timeout_s))
        excl = exclude or set()
        while True:
            with self._lock:
                slot = self._waiters.get(dom_l)
                if not slot:
                    return None, []
                avail = [c for c in slot["codes"] if c not in excl]
                if avail:
                    return avail[0], avail[1:]
                slot["event"].clear()
            rem = deadline - time.monotonic()
            if rem <= 0:
                return None, []
            slot["event"].wait(timeout=rem)

    def poll_once(self) -> None:
        with self._lock:
            if not self._waiters:
                return
            waiters_snap = {
                k: {"dom": s["dom"], "root": s["root"], "site": s["site"], "has_code": bool(s["codes"]), "wall_ts": s["wall_ts"]}
                for k, s in self._waiters.items()
            }
        earliest_wall = min(v["wall_ts"] for v in waiters_snap.values())

        matched_q: list[tuple[int, str, Any, dict[str, Any]]] = []
        other_q: list[tuple[str, Any, dict[str, Any]]] = []
        matched_waiters: set[str] = set()
        with _IMAP_LOCK:
            for folder in self.folders:
                res = self._action_fn(self.cfg, "generic_imap.search_emails", {"folder": folder, "limit": 35})
                mails = ((res or {}).get("data") or {}).get("emails") or []
                box = self._seen.setdefault(folder, set())
                for m in mails:
                    if not isinstance(m, dict) or m.get("uid") is None:
                        continue
                    uid_str = str(m["uid"])
                    if uid_str in box:
                        continue
                    m_epoch = _parse_mail_epoch(m.get("date"))
                    if m_epoch is not None and m_epoch < earliest_wall - 12.0:
                        box.add(uid_str)
                        continue
                    subj = str(m.get("subject") or "")
                    from_txt, s_dom = _sender_text_and_dom(m.get("from"))
                    hay_hdr = f"{from_txt} {subj}".lower()
                    best_sc, best_k = 0, ""
                    for k, sl in waiters_snap.items():
                        sc = _match_hint_score(hay_hdr, "", sl["dom"], sl["root"], sl["site"], sender_dom=s_dom)
                        if sc > best_sc:
                            best_sc, best_k = sc, k
                    if best_sc >= 3:
                        box.add(uid_str)
                        matched_q.append((best_sc, folder, m["uid"], m))
                        matched_waiters.add(best_k)
                    else:
                        other_q.append((folder, m["uid"], m))

        unmatched_pending = [k for k, sl in waiters_snap.items() if not sl["has_code"] and k not in matched_waiters]
        matched_q.sort(key=lambda x: -x[0])
        fetch_batch: list[tuple[str, Any, dict[str, Any]]] = [(f, u, m) for _, f, u, m in matched_q]
        if unmatched_pending:
            cap_other = min(len(other_q), max(4, len(unmatched_pending) * 2))
            for f, u, m in other_q[:cap_other]:
                self._seen.setdefault(f, set()).add(str(u))
                fetch_batch.append((f, u, m))

        parsed: list[tuple[str, str, str]] = []
        for folder, uid_val, m in fetch_batch:
            with _IMAP_LOCK:
                det = self._action_fn(self.cfg, "generic_imap.get_email", {"folder": folder, "uid": uid_val})
            d = (det or {}).get("data") or {}
            subj = str(d.get("subject") or m.get("subject") or "")
            from_txt, s_dom = _sender_text_and_dom(d.get("from") or m.get("from"))
            body = f"{d.get('text') or ''}\n{d.get('html') or ''}"
            code = extract_verification_code(subj, body)
            if code:
                hay = f"{from_txt} {subj} {body}".lower()
                parsed.append((code, hay, s_dom))

        now = time.monotonic()
        with self._lock:
            self._unclaimed = [u for u in self._unclaimed if (now - u["ts"]) <= 28.0]
            for code, hay, s_dom in parsed:
                scored: list[tuple[int, str]] = []
                for k, slot in self._waiters.items():
                    sc = _match_hint_score(
                        hay, "", slot["dom"], slot["root"], slot["site"], sender_dom=s_dom,
                    )
                    if sc > 0:
                        scored.append((sc, k))
                scored.sort(key=lambda x: -x[0])
                unique_winner = (
                    scored
                    and scored[0][0] >= 3
                    and (len(scored) == 1 or scored[0][0] > scored[1][0])
                )
                if unique_winner:
                    slot = self._waiters[scored[0][1]]
                    if code not in slot["codes"]:
                        slot["codes"].insert(0, code)
                    slot["event"].set()
                else:
                    self._unclaimed.append({"code": code, "ts": now, "used_by": set()})
                    if len(self._unclaimed) > 50:
                        self._unclaimed = self._unclaimed[-50:]

            pending = [k for k, slot in self._waiters.items() if not slot["codes"]]
            for k in pending:
                slot = self._waiters[k]
                if (now - slot["started_at"]) < self.unclaimed_delay:
                    continue
                avail = [u for u in self._unclaimed if u["ts"] >= slot["started_at"] - 2.0 and k not in u["used_by"]]
                if not avail:
                    continue
                n = len(avail)
                rot = slot["ord"] % n if n > 1 else 0
                ordered = avail[rot:] + avail[:rot]
                for u in ordered[:4]:
                    if u["code"] not in slot["codes"]:
                        slot["codes"].append(u["code"])
                    u["used_by"].add(k)
                if n == 1 and len(pending) == 1:
                    self._unclaimed.remove(avail[0])
                slot["event"].set()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.poll_once()
            except Exception:  # noqa: BLE001
                pass
            self._stop.wait(self.poll_interval)


def _post_register_with_code(
    _req,
    recip: str,
    code: str,
    backups: list[str],
    *,
    poll_retry_fn=None,
) -> tuple[bool, str, str, str]:
    uname = "rd" + secrets.token_hex(4)
    pwd = "Rd!" + secrets.token_hex(6)
    reg_payload = {
        "username": uname,
        "password": pwd,
        "password2": pwd,
        "email": recip,
        "verification_code": code,
    }
    st_r, j_r, err_r = _req("POST", "/api/user/register", reg_payload)
    if st_r == 200 and isinstance(j_r, dict) and j_r.get("success"):
        return True, uname, pwd, ""
    msg_r = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
    tried = {code}
    if "验证码" in msg_r or "code" in msg_r.lower():
        for rc in [b for b in backups[:3] if b and b not in tried]:
            tried.add(rc)
            reg_payload["verification_code"] = rc
            st_r2, j_r2, err_r2 = _req("POST", "/api/user/register", reg_payload)
            if st_r2 == 200 and isinstance(j_r2, dict) and j_r2.get("success"):
                return True, uname, pwd, ""
            msg_r = str((j_r2 or {}).get("message") or err_r2 or f"HTTP {st_r2}")[:100]
            if not ("验证码" in msg_r or "code" in msg_r.lower()):
                return False, uname, pwd, msg_r
        if poll_retry_fn:
            retry_code = poll_retry_fn(tried)
            if retry_code and retry_code not in tried:
                reg_payload["verification_code"] = retry_code
                st_r2, j_r2, err_r2 = _req("POST", "/api/user/register", reg_payload)
                if st_r2 == 200 and isinstance(j_r2, dict) and j_r2.get("success"):
                    return True, uname, pwd, ""
                msg_r = str((j_r2 or {}).get("message") or err_r2 or f"HTTP {st_r2}")[:100]
    return False, uname, pwd, msg_r


def register_with_email_observer(
    domain: str,
    email_cfg: dict[str, Any],
    ua: str,
    timeout: float,
    code_timeout: float = 45.0,
    *,
    known_uids: dict[str, set[str]] | None = None,
    site_name: str = "",
    refresh_snapshot: bool = False,
    email_router: GmailInboxRouter | ImapInboxRouter | None = None,
    req_fn=None,
) -> dict[str, Any]:
    """Send verification email, wait for OTP via authorized observer inbox (+ fallback), and register account."""
    _req = req_fn or _make_station_req(domain, ua, timeout)
    is_mcp = str(email_cfg.get("mode") or "").lower() == "email_mcp"
    fallback_cfg = email_cfg.get("fallback") if isinstance(email_cfg.get("fallback"), dict) else None

    def _try_primary(recip: str) -> dict[str, Any]:
        nonlocal known_uids
        if is_mcp and email_router is None:
            if known_uids is None:
                known_uids = _snapshot_email_mcp_uids(email_cfg)
            elif refresh_snapshot:
                fresh = _snapshot_email_mcp_uids(email_cfg)
                for k, vals in fresh.items():
                    known_uids.setdefault(k, set()).update(vals)

        is_imap_r = isinstance(email_router, ImapInboxRouter)
        if email_router is not None:
            if is_imap_r:
                email_router.register_waiter(recip, domain=domain, site_name=site_name)
            else:
                email_router.register_waiter(recip)
        try:
            q_email = urllib.parse.quote(recip, safe="")
            st_v, j_v, err_v = _req("GET", f"/api/verification?email={q_email}")
            msg_v = str((j_v or {}).get("message") or err_v or f"HTTP {st_v}")
            if _CAPTCHA_HINT_RE.search(msg_v):
                return {"domain": domain, "ok": False, "step": "verification", "skipped_captcha": True, "reason": f"skipped_captcha: {msg_v[:80]}"}
            if st_v != 200 or not (isinstance(j_v, dict) and j_v.get("success")):
                return {"domain": domain, "ok": False, "step": "verification", "reason": msg_v[:100]}

            backups: list[str] = []
            if email_router is not None:
                if is_imap_r:
                    code, backups = email_router.wait_code(recip, domain=domain, timeout_s=code_timeout)
                else:
                    code, backups = email_router.wait_code(recip, timeout_s=code_timeout)
            elif is_mcp:
                code, backups = poll_email_mcp_code(
                    email_cfg, recip, domain, timeout_s=code_timeout, known_uids=known_uids, site_name=site_name,
                )
            else:
                code = poll_imap_code(email_cfg, recip, domain, timeout_s=code_timeout)
            if not code:
                return {"domain": domain, "ok": False, "step": "imap_timeout", "reason": "no verification email received in window"}

            def _retry_fn(old_codes: set[str]) -> str | None:
                if email_router is not None:
                    if isinstance(email_router, ImapInboxRouter):
                        c2, _ = email_router.wait_code(recip, domain=domain, timeout_s=6.0, exclude=old_codes)
                    elif isinstance(email_router, GmailInboxRouter):
                        c2, _ = email_router.wait_code(recip, timeout_s=6.0, exclude=old_codes)
                    else:
                        c2, _ = email_router.wait_code(recip, timeout_s=6.0)
                    return c2 if c2 and c2 not in old_codes else None
                if is_mcp:
                    c2, _ = poll_email_mcp_code(
                        email_cfg, recip, domain, timeout_s=8.0, poll_interval=2.0,
                        known_uids=known_uids, site_name=site_name, initial_delay=1.5,
                    )
                    return c2 if c2 and c2 not in old_codes else None
                return None

            reg_ok, uname, pwd, msg_r = _post_register_with_code(_req, recip, code, backups, poll_retry_fn=_retry_fn if is_mcp else None)
            if not reg_ok:
                if _CAPTCHA_HINT_RE.search(msg_r):
                    return {"domain": domain, "ok": False, "step": "register", "skipped_captcha": True, "reason": f"skipped_captcha: {msg_r}"}
                return {"domain": domain, "ok": False, "step": "register", "reason": msg_r}
            return {
                "domain": domain, "ok": True, "username": uname, "password": pwd,
                "email": recip, "inbox": str(email_cfg.get("connection") or email_cfg.get("mode") or "imap"),
                "_req": _req,
            }
        finally:
            if email_router is not None:
                if is_imap_r:
                    email_router.unregister_waiter(recip, domain=domain)
                else:
                    email_router.unregister_waiter(recip)

    tag = secrets.token_hex(3)
    recip1 = observer_email_for(email_cfg, domain, tag)
    res1 = _try_primary(recip1)
    if res1.get("ok") or res1.get("skipped_captcha"):
        return res1

    reason1 = str(res1.get("reason") or "")
    tried_fallback = False

    # If relay specifically rejects `+alias` syntax, try unique Gmail dot-variant on same router
    if (
        res1.get("step") == "verification"
        and "+" in recip1
        and email_cfg.get("dot_alias_fallback")
        and _PLUS_REJECT_RE.search(reason1)
        and not _DOMAIN_REJECT_RE.search(reason1)
    ):
        dot_recip = email_router.next_dot_alias() if email_router is not None else next_gmail_dot_variant(str(email_cfg.get("email") or ""))
        if dot_recip:
            res_dot = _try_primary(dot_recip)
            if res_dot.get("ok") or res_dot.get("skipped_captcha"):
                return res_dot
            res1 = res_dot
            reason1 = str(res_dot.get("reason") or "")

    # If primary domain/syntax rejected or already registered, serialize onto configured fallback (e.g. QQ)
    if (
        res1.get("step") == "verification"
        and fallback_cfg is not None
        and (_DOMAIN_REJECT_RE.search(reason1) or _PLUS_REJECT_RE.search(reason1) or _EXISTS_REJECT_RE.search(reason1))
    ):
        tried_fallback = True
        fb_is_mcp = str(fallback_cfg.get("mode") or "").lower() == "email_mcp"
        fb_recip = observer_email_for(fallback_cfg, domain, secrets.token_hex(3))
        with _QQ_SERIAL_LOCK:
            fb_uids = _snapshot_email_mcp_uids(fallback_cfg) if fb_is_mcp else None
            q_fb = urllib.parse.quote(fb_recip, safe="")
            st_v, j_v, err_v = _req("GET", f"/api/verification?email={q_fb}")
            msg_v = str((j_v or {}).get("message") or err_v or f"HTTP {st_v}")
            if _CAPTCHA_HINT_RE.search(msg_v):
                return {"domain": domain, "ok": False, "step": "verification", "skipped_captcha": True, "reason": f"skipped_captcha: {msg_v[:80]}"}
            if st_v != 200 or not (isinstance(j_v, dict) and j_v.get("success")):
                return {"domain": domain, "ok": False, "step": "verification", "reason": msg_v[:100]}
            fb_backups: list[str] = []
            if fb_is_mcp:
                fb_code, fb_backups = poll_email_mcp_code(
                    fallback_cfg, fb_recip, domain, timeout_s=min(float(code_timeout), 35.0),
                    known_uids=fb_uids, site_name=site_name,
                )
            else:
                fb_code = poll_imap_code(fallback_cfg, fb_recip, domain, timeout_s=min(float(code_timeout), 35.0))
            if not fb_code:
                return {"domain": domain, "ok": False, "step": "imap_timeout", "reason": "no verification email received on fallback inbox"}

            def _fb_retry(old_code: str) -> str | None:
                if not fb_is_mcp:
                    return None
                c2, _ = poll_email_mcp_code(
                    fallback_cfg, fb_recip, domain, timeout_s=8.0, poll_interval=2.0,
                    known_uids=fb_uids, site_name=site_name, initial_delay=1.5,
                )
                return c2 if c2 and c2 != old_code else None

            reg_ok, uname, pwd, msg_r = _post_register_with_code(_req, fb_recip, fb_code, fb_backups, poll_retry_fn=_fb_retry)
            if not reg_ok:
                if _CAPTCHA_HINT_RE.search(msg_r):
                    return {"domain": domain, "ok": False, "step": "register", "skipped_captcha": True, "reason": f"skipped_captcha: {msg_r}"}
                return {"domain": domain, "ok": False, "step": "register", "reason": msg_r}
            return {
                "domain": domain, "ok": True, "username": uname, "password": pwd,
                "email": fb_recip, "inbox": str(fallback_cfg.get("connection") or fallback_cfg.get("mode") or "fallback"),
                "_req": _req,
            }

    if tried_fallback:
        return res1
    return res1


def _onboard_one_email(
    domain: str,
    email_cfg: dict[str, Any],
    ua: str,
    timeout: float,
    code_timeout: float = 45.0,
    *,
    known_uids: dict[str, set[str]] | None = None,
    site_name: str = "",
    refresh_snapshot: bool = False,
    email_router: GmailInboxRouter | None = None,
) -> dict[str, Any]:
    """Onboard ONE email_only_no_turnstile 401 station via authorized observer email. Strictly aborts on any CAPTCHA."""
    reg = register_with_email_observer(
        domain, email_cfg, ua, timeout, code_timeout,
        known_uids=known_uids, site_name=site_name, refresh_snapshot=refresh_snapshot,
        email_router=email_router,
    )
    if not reg.get("ok"):
        return {k: v for k, v in reg.items() if k != "_req"}
    return _complete_observer_onboard(domain, reg["username"], reg["password"], ua, timeout, reg["_req"])


def _save_auth_targets(existing: dict[str, Any]) -> None:
    R.AUTH_TARGETS.parent.mkdir(parents=True, exist_ok=True)
    R.AUTH_TARGETS.write_text(json.dumps(existing, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")


def cmd_onboard_email(args: argparse.Namespace) -> None:
    """Batch-onboard `email_only_no_turnstile` 401 stations using an authorized observer email inbox."""
    email_cfg = load_email_observer()
    if not email_cfg:
        print(json.dumps({
            "configured": False,
            "message": f"未检测到邮箱授权配置，请在 gitignored {EMAIL_OBSERVER_FILE} 或环境变量 RELAY_EMAIL_OBSERVER_JSON 中配置只读观测邮箱：",
            "example_schema": {
                "imap_host": "imap.example.com",
                "imap_port": 993,
                "email": "observer+radar@example.com",
                "password": "<IMAP 授权码>",
                "plus_alias": True,
                "catchall_domain": "",
                "folder": "INBOX",
            },
        }, ensure_ascii=False, indent=2))
        return
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    audit_doc = _load_json(AUDIT_FILE, {})
    stations = audit_doc.get("stations") or {}
    sources = _load_json(SOURCES_FILE, {})
    intel = _load_json(INTEL_FILE, {})
    existing = _load_json(R.AUTH_TARGETS, {})
    if not isinstance(existing, dict):
        existing = {}

    def _prio_key(dom: str) -> tuple[int, int, str]:
        se = sources.get(dom) or {}
        n_src = sum(len(v) for v in se.values() if isinstance(v, list)) if isinstance(se, dict) else 0
        age = (intel.get(dom) or {}).get("domain_age_days")
        return (-n_src, -int(age) if isinstance(age, (int, float)) else 0, dom)

    targets = sorted(
        (d for d, v in stations.items() if isinstance(v, dict) and v.get("gate") == "email_only_no_turnstile" and d not in existing),
        key=_prio_key,
    )
    if args.only:
        want = {R.norm_domain(x) for x in args.only if R.norm_domain(x)}
        targets = sorted(want - set(existing), key=_prio_key)
    if args.limit > 0:
        targets = targets[: args.limit]
    if not targets:
        print(f"onboard-email: 0 new targets (already configured: {len(existing)})")
        return

    is_mcp = str(email_cfg.get("mode") or "").lower() == "email_mcp"
    conn = str(email_cfg.get("connection") or "").lower()
    is_gmail_mcp = is_mcp and (conn == "gmail" or email_cfg.get("action_prefix") == "gmail")
    is_imap_mcp = is_mcp and not is_gmail_mcp and conn != "outlook" and email_cfg.get("action_prefix") != "outlook"
    single_inbox = (
        is_mcp
        and not is_imap_mcp
        and not email_cfg.get("plus_alias")
        and not str(email_cfg.get("catchall_domain") or "").strip()
    )
    eff_workers = 1 if single_inbox else max(1, min(args.workers, 48 if is_gmail_mcp else 16))
    if single_inbox and args.workers > 1:
        print(f"onboard-email: single plain inbox mode ({email_cfg.get('connection')}), forcing workers=1", flush=True)
    print(f"onboard-email: onboarding {len(targets)} email_only_no_turnstile stations (workers={eff_workers}, mode={email_cfg.get('mode', 'imap')}, conn={email_cfg.get('connection', 'imap')})", flush=True)

    t0 = time.time()
    ok_list: list[dict[str, Any]] = []
    fail_list: list[dict[str, Any]] = []
    save_lock = threading.Lock()

    if single_inbox:
        known_uids = _snapshot_email_mcp_uids(email_cfg)
        prev_timed_out = False
        for i, d in enumerate(targets, 1):
            if args.deadline > 0 and (time.time() - t0) >= args.deadline:
                print(f"  deadline reached ({args.deadline}s) after {i - 1}/{len(targets)}", flush=True)
                break
            st_info = stations.get(d) if isinstance(stations.get(d), dict) else {}
            sname = str((st_info or {}).get("site_name") or "")
            try:
                r = _onboard_one_email(
                    d,
                    email_cfg,
                    ua,
                    args.timeout,
                    args.code_timeout,
                    known_uids=known_uids,
                    site_name=sname,
                    refresh_snapshot=prev_timed_out,
                )
            except Exception as e:  # noqa: BLE001
                r = {"domain": d, "ok": False, "step": "exception", "reason": type(e).__name__}
            prev_timed_out = r.get("step") == "imap_timeout"
            if r.get("ok"):
                with save_lock:
                    existing[d] = r["auth"]
                    _save_auth_targets(existing)
                ok_list.append({k: v for k, v in r.items() if k != "auth"})
                print(f"  [{i}/{len(targets)}] {d} -> OK ({r['models']} models, {r['auth_kind']})", flush=True)
            else:
                fail_list.append(r)
                print(f"  [{i}/{len(targets)}] {d} -> FAIL ({r.get('step')}: {str(r.get('reason'))[:60]})", flush=True)
    elif is_gmail_mcp or is_imap_mcp:
        router_ctx = GmailInboxRouter(email_cfg) if is_gmail_mcp else ImapInboxRouter(email_cfg, poll_interval=1.5)
        with router_ctx as router:
            with R.nowait_pool(eff_workers) as ex:
                futs = {
                    ex.submit(
                        _onboard_one_email,
                        d, email_cfg, ua, args.timeout, args.code_timeout,
                        site_name=str(((stations.get(d) or {}).get("site_name") or "")),
                        email_router=router,
                    ): d
                    for d in targets
                }
                done_n = 0
                for fut in R.safe_completed(futs, args.deadline):
                    done_n += 1
                    d = futs[fut]
                    try:
                        r = fut.result()
                    except Exception as e:  # noqa: BLE001
                        r = {"domain": d, "ok": False, "step": "exception", "reason": type(e).__name__}
                    if r.get("ok"):
                        with save_lock:
                            existing[d] = r["auth"]
                            _save_auth_targets(existing)
                        ok_list.append({k: v for k, v in r.items() if k != "auth"})
                        print(f"  [{done_n}/{len(targets)}] {d} -> OK ({r['models']} models, {r['auth_kind']})", flush=True)
                    else:
                        fail_list.append(r)
                        print(f"  [{done_n}/{len(targets)}] {d} -> FAIL ({r.get('step')}: {str(r.get('reason'))[:60]})", flush=True)
    else:
        with R.nowait_pool(eff_workers) as ex:
            futs = {ex.submit(_onboard_one_email, d, email_cfg, ua, args.timeout, args.code_timeout): d for d in targets}
            for fut in R.safe_completed(futs, args.deadline):
                d = futs[fut]
                try:
                    r = fut.result()
                except Exception as e:  # noqa: BLE001
                    r = {"domain": d, "ok": False, "step": "exception", "reason": type(e).__name__}
                if r.get("ok"):
                    with save_lock:
                        existing[d] = r["auth"]
                        _save_auth_targets(existing)
                    ok_list.append({k: v for k, v in r.items() if k != "auth"})
                else:
                    fail_list.append(r)

    reasons = Counter(f"{x.get('step')}: {x.get('reason')}" for x in fail_list)
    print(json.dumps({
        "elapsed_s": round(time.time() - t0, 1),
        "attempted": len(ok_list) + len(fail_list),
        "remaining": max(0, len(targets) - len(ok_list) - len(fail_list)),
        "onboarded_ok": len(ok_list),
        "total_auth_targets": len(existing),
        "total_unlocked_models": sum(int(x.get("models") or 0) for x in ok_list),
        "onboarded_domains": [(x["domain"], x["models"], x["auth_kind"]) for x in sorted(ok_list, key=lambda z: -z["models"])],
        "failed_count": len(fail_list),
        "top_fail_reasons": reasons.most_common(12),
    }, ensure_ascii=False, indent=2))


def cmd_onboard_open(args: argparse.Namespace) -> None:
    """Concurrently onboard all audited `open_no_verify` 401 stations into gitignored `data/auth-targets.local.json`."""
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    audit_doc = _load_json(AUDIT_FILE, {})
    stations = audit_doc.get("stations") or {}
    existing = _load_json(R.AUTH_TARGETS, {})
    if not isinstance(existing, dict):
        existing = {}
    def _is_expiring(v: Any) -> bool:
        if not isinstance(v, dict):
            return False
        if v.get("oauth_provider") or v.get("refresh_token") or str(v.get("system") or "").lower() == "sub2api":
            return False
        tok = str(v.get("access_token") or "")
        return tok.startswith("eyJ") or (bool(v.get("cookie")) and not tok and not v.get("username"))

    replace_jwt = bool(getattr(args, "replace_jwt", False))
    targets = sorted(
        d for d, v in stations.items()
        if isinstance(v, dict) and v.get("gate") == "open_no_verify"
        and (d not in existing or (replace_jwt and _is_expiring(existing.get(d))))
    )
    if args.only:
        want = {R.norm_domain(x) for x in args.only if R.norm_domain(x)}
        targets = sorted(d for d in want if d not in existing or (replace_jwt and _is_expiring(existing.get(d))))
    if args.limit > 0:
        targets = targets[: args.limit]
    if not targets:
        print(f"onboard-open: 0 new open_no_verify targets (already configured: {len(existing)})")
        return
    print(f"onboard-open: onboarding {len(targets)} open_no_verify stations (workers={args.workers})", flush=True)
    t0 = time.time()
    ok_list: list[dict[str, Any]] = []
    fail_list: list[dict[str, Any]] = []
    with R.nowait_pool(args.workers) as ex:
        futs = {ex.submit(_onboard_one_open, d, ua, args.timeout): d for d in targets}
        for fut in R.safe_completed(futs, args.deadline):
            d = futs[fut]
            try:
                r = fut.result()
            except Exception as e:  # noqa: BLE001
                r = {"domain": d, "ok": False, "step": "exception", "reason": type(e).__name__}
            if r.get("ok"):
                existing[d] = r["auth"]
                ok_list.append({k: v for k, v in r.items() if k != "auth"})
            else:
                fail_list.append(r)
    if ok_list:
        R.AUTH_TARGETS.parent.mkdir(parents=True, exist_ok=True)
        R.AUTH_TARGETS.write_text(json.dumps(existing, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    reasons = Counter(f"{x.get('step')}: {x.get('reason')}" for x in fail_list)
    print(json.dumps({
        "elapsed_s": round(time.time() - t0, 1),
        "attempted": len(targets),
        "onboarded_ok": len(ok_list),
        "total_auth_targets": len(existing),
        "token_vs_cookie": dict(Counter(x.get("auth_kind") for x in ok_list)),
        "total_unlocked_models": sum(int(x.get("models") or 0) for x in ok_list),
        "onboarded_domains": [(x["domain"], x["models"], x["auth_kind"]) for x in sorted(ok_list, key=lambda z: -z["models"])],
        "failed_count": len(fail_list),
        "top_fail_reasons": reasons.most_common(12),
    }, ensure_ascii=False, indent=2))


def cmd_verify_auth(args: argparse.Namespace) -> None:
    """Verify every domain configured in `data/auth-targets.local.json` or `RELAY_AUTH_TARGETS_JSON`."""
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    targets = R.load_auth_targets()
    if not targets:
        print("verify-auth: no targets configured in data/auth-targets.local.json or RELAY_AUTH_TARGETS_JSON")
        return
    workers = max(1, int(getattr(args, "workers", 16) or 16))
    rows: list[tuple[str, bool, Any, Any, int, Any]] = []
    with R.nowait_pool(workers) as ex:
        futs = {
            ex.submit(
                R.fetch_one, dom, ua, args.timeout,
                auth=auth, prev_gateway_url=auth.get("gateway_url"),
            ): dom
            for dom, auth in sorted(targets.items())
        }
        for fut in R.safe_completed(futs, max(180.0, len(targets) * 0.6, args.timeout * 8)):
            dom = futs[fut]
            try:
                res = fut.result()
                ok = res.get("pricing") is not None
                n_models = len((res.get("pricing") or {}).get("data") or []) if ok else 0
                rows.append((dom, ok, res.get("pricing_http"), res.get("system"), n_models, res.get("pricing_error")))
            except Exception as e:  # noqa: BLE001
                rows.append((dom, False, None, None, 0, type(e).__name__))

    rows.sort(key=lambda r: r[0])
    failed: list[str] = []
    total_models = 0
    for dom, ok, http_code, sysn, n_models, err in rows:
        if ok:
            total_models += n_models
        else:
            failed.append(dom)
        print(f"  {dom}: ok={ok} http={http_code} system={sysn} models={n_models} err={err}")

    if getattr(args, "prune_failed", False) and failed and R.AUTH_TARGETS.exists():
        raw_local = _load_json(R.AUTH_TARGETS, {})
        if isinstance(raw_local, dict):
            pruned = [d for d in failed if d in raw_local]
            for d in pruned:
                raw_local.pop(d, None)
            if pruned:
                _save_auth_targets(raw_local)
                print(f"verify-auth pruned {len(pruned)} failing targets from {R.AUTH_TARGETS}: {pruned}")

    print(f"verify-auth summary: verified_ok={len(rows) - len(failed)}/{len(rows)} failed={len(failed)} total_models={total_models}")


# ---------------------------------------------------------------- Sub2API audit, onboarding & OAuth preservation
SUB2API_AUDIT_FILE = DATA / "sub2api-auth-audit.json"
_PRESERVE_AUTH_KEYS = (
    "oauth_provider", "oauth_email", "oauth_user", "refresh_token",
    "expires_in", "token_type", "cookie", "real_topup_cny_per_usd",
)


def merge_auth_record(old: dict[str, Any] | None, new: dict[str, Any]) -> dict[str, Any]:
    """Merge new credentials while preserving existing OAuth / refresh / billing metadata."""
    out = dict(new)
    if isinstance(old, dict):
        for k in _PRESERVE_AUTH_KEYS:
            if k in old and old[k] not in (None, "") and k not in out:
                out[k] = old[k]
    return out


def classify_sub2api_gate(dd: dict[str, Any] | None) -> str:
    if not isinstance(dd, dict):
        return "unreachable"
    if dd.get("registration_enabled") is not True:
        return "reg_closed"
    if dd.get("invitation_code_enabled") is True:
        return "invite_only"
    if any(dd.get(k) is True for k in ("turnstile_enabled", "tencent_captcha_enabled", "aliyun_captcha_enabled", "captcha_enabled")):
        return "turnstile_or_captcha"
    if dd.get("email_verify_enabled") is True:
        return "email_only_no_turnstile"
    return "open_no_verify"


def _make_origin_req(origin: str, ua: str, timeout: float):
    base = origin.rstrip("/")
    cj = http.cookiejar.CookieJar()
    R._get_opener()
    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=R._SSL_CTX),
        urllib.request.HTTPCookieProcessor(cj),
    )
    hdrs = {
        "User-Agent": ua,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": base,
        "Referer": f"{base}/register",
    }

    def _req(method: str, path: str, payload: dict[str, Any] | None = None, extra: dict[str, str] | None = None) -> tuple[int, Any, str]:
        h = {**hdrs, **(extra or {})}
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(f"{base}{path}", data=data, headers=h, method=method)
        try:
            with opener.open(req, timeout=timeout) as r:
                raw = r.read(262144).decode("utf-8", "replace")
                try:
                    return r.status, json.loads(raw), ""
                except ValueError:
                    return r.status, None, "non-json"
        except urllib.error.HTTPError as e:
            raw = ""
            try:
                raw = e.read(16384).decode("utf-8", "replace")
            except Exception:  # noqa: BLE001
                pass
            try:
                return e.code, json.loads(raw), f"HTTP {e.code}"
            except ValueError:
                return e.code, None, f"HTTP {e.code}"
        except Exception as e:  # noqa: BLE001
            return 0, None, type(e).__name__

    return _req


def _audit_one_sub2api(domain: str, gw_url: str | None, ua: str, timeout: float) -> dict[str, Any]:
    origin = (gw_url or f"https://{domain}").rstrip("/")
    _req = _make_origin_req(origin, ua, timeout)
    st, j, err = _req("GET", "/api/v1/settings/public")
    if st != 200 or not (isinstance(j, dict) and j.get("code") == 0 and isinstance(j.get("data"), dict)):
        if gw_url and origin != f"https://{domain}":
            origin = f"https://{domain}"
            st, j, err = _make_origin_req(origin, ua, timeout)("GET", "/api/v1/settings/public")
        if st != 200 or not (isinstance(j, dict) and j.get("code") == 0 and isinstance(j.get("data"), dict)):
            return {"domain": domain, "gateway_url": origin, "ok": False, "gate": "unreachable", "http": st, "err": err}
    dd = j["data"]
    oauth = [
        lbl for lbl, k in (
            ("Google", "google_oauth_enabled"),
            ("GitHub", "github_oauth_enabled"),
            ("LinuxDo", "linuxdo_oauth_enabled"),
            ("WeChat", "wechat_oauth_enabled"),
            ("OIDC", "oidc_oauth_enabled"),
        )
        if dd.get(k) is True
    ]
    return {
        "domain": domain,
        "gateway_url": origin,
        "ok": True,
        "gate": classify_sub2api_gate(dd),
        "site_name": str(dd.get("site_name") or "").strip()[:60],
        "registration_enabled": dd.get("registration_enabled"),
        "invitation_code_enabled": dd.get("invitation_code_enabled"),
        "email_verify_enabled": dd.get("email_verify_enabled"),
        "turnstile_enabled": dd.get("turnstile_enabled"),
        "tencent_captcha_enabled": dd.get("tencent_captcha_enabled"),
        "aliyun_captcha_enabled": dd.get("aliyun_captcha_enabled"),
        "model_plaza_enabled": bool(dd.get("model_plaza_enabled")),
        "model_plaza_require_auth": bool(dd.get("model_plaza_require_auth")),
        "pricing_models_enabled": bool(dd.get("pricing_models_enabled")),
        "available_channels_enabled": bool(dd.get("available_channels_enabled")),
        "channel_monitor_enabled": bool(dd.get("channel_monitor_enabled")),
        "oauth": oauth,
    }


def cmd_audit_sub2api(args: argparse.Namespace) -> None:
    """Read-only Sub2API `/api/v1/settings/public` gate + OAuth + pricing-feature audit."""
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    state = _load_json(R.STATE, {})
    subs = sorted(
        d for d, v in state.items()
        if isinstance(v, dict) and v.get("last_system") == "sub2api" and v.get("last_gateway_ok")
    )
    if args.limit > 0:
        subs = subs[: args.limit]
    t0 = time.time()
    out: dict[str, dict[str, Any]] = {}
    with R.nowait_pool(args.workers) as ex:
        futs = {ex.submit(_audit_one_sub2api, d, (state.get(d) or {}).get("last_gateway_url"), ua, args.timeout): d for d in subs}
        for i, fut in enumerate(R.safe_completed(futs, args.deadline), 1):
            d = futs[fut]
            try:
                out[d] = fut.result()
            except Exception as e:  # noqa: BLE001
                out[d] = {"domain": d, "ok": False, "gate": "unreachable", "err": type(e).__name__}
            if i % 250 == 0 or i == len(subs):
                print(f"  sub2api audited {i}/{len(subs)} ({time.time() - t0:.1f}s)", flush=True)
    ok_rows = [v for v in out.values() if v.get("ok")]
    gate_cnt = Counter(v.get("gate") for v in ok_rows)
    oauth_cnt = Counter(p for v in ok_rows for p in (v.get("oauth") or []))
    doc = {
        "audited_at": R.now_iso(),
        "total_targets": len(subs),
        "reachable": len(ok_rows),
        "gate_counts": dict(gate_cnt.most_common()),
        "oauth_counts": dict(oauth_cnt.most_common()),
        "stations": out,
    }
    SUB2API_AUDIT_FILE.parent.mkdir(parents=True, exist_ok=True)
    SUB2API_AUDIT_FILE.write_text(json.dumps(doc, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    print(json.dumps({k: v for k, v in doc.items() if k != "stations"}, ensure_ascii=False, indent=2))


def _pack_sub2api_auth(
    domain: str,
    gw_origin: str,
    email: str,
    pwd: str | None,
    rdata: dict[str, Any],
    auth_method: str,
    ua: str,
    timeout: float,
    *,
    oauth_provider: str | None = None,
    require_pricing: bool = True,
) -> dict[str, Any]:
    tok = str(rdata.get("access_token") or rdata.get("token") or "").strip()
    rt = str(rdata.get("refresh_token") or "").strip()
    if not tok and email and pwd:
        login_res = R._sub2api_obtain_jwt(gw_origin, {"email": email, "password": pwd}, ua, timeout)
        if isinstance(login_res, dict):
            tok = str(login_res.get("access_token") or "").strip()
            rt = rt or str(login_res.get("refresh_token") or "").strip()
            rdata = {**rdata, **{k: v for k, v in login_res.items() if v is not None}}
    if not tok:
        return {"domain": domain, "ok": False, "step": "token", "reason": "missing access_token in register response"}
    auth: dict[str, Any] = {
        "system": "sub2api",
        "gateway_url": gw_origin,
        "access_token": tok,
        "auth_method": auth_method,
    }
    if rt:
        auth["refresh_token"] = rt
    if rdata.get("expires_in"):
        auth["expires_in"] = rdata["expires_in"]
    if rdata.get("token_type"):
        auth["token_type"] = rdata["token_type"]
    if email:
        auth["email"] = email
    if pwd:
        auth["password"] = pwd
    if oauth_provider:
        auth["oauth_provider"] = oauth_provider
    uobj = rdata.get("user") if isinstance(rdata.get("user"), dict) else None
    if uobj and uobj.get("id") is not None:
        auth["user_id"] = uobj["id"]

    res = R.fetch_one(domain, ua, timeout, auth=auth, prev_gateway_url=gw_origin)
    pr = res.get("pricing")
    n_models = len((pr or {}).get("data") or []) if isinstance(pr, dict) else 0
    if pr is None or n_models < 1:
        if require_pricing:
            return {
                "domain": domain, "ok": False, "step": "pricing",
                "reason": f"http={res.get('pricing_http')} models={n_models} err={res.get('pricing_error')}",
            }
        return {
            "domain": domain,
            "ok": True,
            "auth_kind": auth_method,
            "models": 0,
            "system": "sub2api",
            "auth": auth,
        }
    auth["pricing_url"] = res.get("pricing_url") or f"{gw_origin}/api/v1/model-plaza"
    return {
        "domain": domain,
        "ok": True,
        "auth_kind": auth_method,
        "models": n_models,
        "system": "sub2api",
        "auth": auth,
    }


def _onboard_one_sub2api_open(domain: str, gw_origin: str, ua: str, timeout: float) -> dict[str, Any]:
    _req = _make_origin_req(gw_origin, ua, timeout)
    uname = f"radar_{secrets.token_hex(4)}"
    email = f"{uname}@qq.com"
    pwd = f"Rd!{secrets.token_hex(8)}"
    st_r, j_r, err_r = _req("POST", "/api/v1/auth/register", {"email": email, "password": pwd})
    if st_r != 200 and isinstance(j_r, dict) and "Username" in str(j_r.get("message") or ""):
        st_r, j_r, err_r = _req("POST", "/api/v1/auth/register", {"email": email, "username": uname, "password": pwd})
    if st_r != 200 or not (isinstance(j_r, dict) and j_r.get("code") == 0 and isinstance(j_r.get("data"), dict)):
        msg = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
        if _CAPTCHA_HINT_RE.search(msg):
            return {"domain": domain, "ok": False, "step": "register", "skipped_captcha": True, "reason": f"skipped_captcha: {msg}"}
        return {"domain": domain, "ok": False, "step": "register", "reason": msg}
    return _pack_sub2api_auth(domain, gw_origin, email, pwd, j_r["data"], "sub2api_open", ua, timeout)


def _sub2api_send_and_register(
    domain: str,
    gw_origin: str,
    email_cfg: dict[str, Any],
    ua: str,
    timeout: float,
    code_timeout: float = 45.0,
    *,
    known_uids: dict[str, set[str]] | None = None,
    site_name: str = "",
    refresh_snapshot: bool = False,
    email_router: GmailInboxRouter | ImapInboxRouter | None = None,
    req_fn=None,
    require_pricing: bool = True,
) -> dict[str, Any]:
    _req = req_fn or _make_origin_req(gw_origin, ua, timeout)
    is_mcp = str(email_cfg.get("mode") or "").lower() == "email_mcp"
    fallback_cfg = email_cfg.get("fallback") if isinstance(email_cfg.get("fallback"), dict) else None

    def _run_inbox(cfg: dict[str, Any], recip: str, router: GmailInboxRouter | ImapInboxRouter | None, uids: dict[str, set[str]] | None) -> dict[str, Any]:
        mcp = str(cfg.get("mode") or "").lower() == "email_mcp"
        if mcp and router is None:
            if uids is None:
                uids = _snapshot_email_mcp_uids(cfg)
            elif refresh_snapshot:
                fresh = _snapshot_email_mcp_uids(cfg)
                for k, vals in fresh.items():
                    uids.setdefault(k, set()).update(vals)
        is_imap_r = isinstance(router, ImapInboxRouter)
        if router is not None:
            if is_imap_r:
                router.register_waiter(recip, domain=domain, site_name=site_name)
            else:
                router.register_waiter(recip)
        try:
            st_v, j_v, err_v = _req("POST", "/api/v1/auth/send-verify-code", {"email": recip})
            msg_v = str((j_v or {}).get("message") or err_v or f"HTTP {st_v}")
            if _CAPTCHA_HINT_RE.search(msg_v):
                return {"domain": domain, "ok": False, "step": "verification", "skipped_captcha": True, "reason": f"skipped_captcha: {msg_v[:80]}"}
            if st_v != 200 or not (isinstance(j_v, dict) and j_v.get("code") == 0):
                return {"domain": domain, "ok": False, "step": "verification", "reason": msg_v[:100]}

            backups: list[str] = []
            if router is not None:
                if is_imap_r:
                    code, backups = router.wait_code(recip, domain=domain, timeout_s=code_timeout)
                else:
                    code, backups = router.wait_code(recip, timeout_s=code_timeout)
            elif mcp:
                code, backups = poll_email_mcp_code(cfg, recip, domain, timeout_s=code_timeout, known_uids=uids, site_name=site_name)
            else:
                code = poll_imap_code(cfg, recip, domain, timeout_s=code_timeout)
            if not code:
                return {"domain": domain, "ok": False, "step": "imap_timeout", "reason": "no verification email received in window"}

            uname = f"radar_{secrets.token_hex(4)}"
            pwd = f"Rd!{secrets.token_hex(8)}"
            need_uname = False

            def _try_reg(vc: str) -> tuple[int, Any, str]:
                nonlocal need_uname
                pl = {"email": recip, "password": pwd, "verify_code": vc}
                if need_uname:
                    pl["username"] = uname
                s, j, e = _req("POST", "/api/v1/auth/register", pl)
                if s != 200 and isinstance(j, dict) and "Username" in str(j.get("message") or "") and not need_uname:
                    need_uname = True
                    pl["username"] = uname
                    s, j, e = _req("POST", "/api/v1/auth/register", pl)
                return s, j, e

            st_r, j_r, err_r = _try_reg(code)
            tried = {code}
            if not (st_r == 200 and isinstance(j_r, dict) and j_r.get("code") == 0 and isinstance(j_r.get("data"), dict)):
                msg_r = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
                if "code" in msg_r.lower() or "验证码" in msg_r:
                    for rc in [b for b in backups[:3] if b and b not in tried]:
                        tried.add(rc)
                        st_r, j_r, err_r = _try_reg(rc)
                        if st_r == 200 and isinstance(j_r, dict) and j_r.get("code") == 0 and isinstance(j_r.get("data"), dict):
                            break
                        msg_r = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
                        if not ("code" in msg_r.lower() or "验证码" in msg_r):
                            break
                    if not (st_r == 200 and isinstance(j_r, dict) and j_r.get("code") == 0 and isinstance(j_r.get("data"), dict)) and ("code" in msg_r.lower() or "验证码" in msg_r):
                        if is_imap_r:
                            late = router.wait_code(recip, domain=domain, timeout_s=6.0, exclude=tried)[0]
                        elif isinstance(router, GmailInboxRouter):
                            late = router.wait_code(recip, timeout_s=6.0, exclude=tried)[0]
                        elif router is not None:
                            late = router.wait_code(recip, timeout_s=6.0)[0]
                        elif mcp:
                            late = poll_email_mcp_code(cfg, recip, domain, timeout_s=8.0, poll_interval=2.0, known_uids=uids, site_name=site_name, initial_delay=1.5)[0]
                        else:
                            late = None
                        if late and late not in tried:
                            st_r, j_r, err_r = _try_reg(late)
            if st_r == 200 and isinstance(j_r, dict) and j_r.get("code") == 0 and isinstance(j_r.get("data"), dict):
                return _pack_sub2api_auth(domain, gw_origin, recip, pwd, j_r["data"], "sub2api_email", ua, timeout, require_pricing=require_pricing)
            msg_r = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
            if _CAPTCHA_HINT_RE.search(msg_r):
                return {"domain": domain, "ok": False, "step": "register", "skipped_captcha": True, "reason": f"skipped_captcha: {msg_r}"}
            return {"domain": domain, "ok": False, "step": "register", "reason": msg_r}
        finally:
            if router is not None:
                if is_imap_r:
                    router.unregister_waiter(recip, domain=domain)
                else:
                    router.unregister_waiter(recip)

    recip1 = observer_email_for(email_cfg, domain, secrets.token_hex(3))
    res1 = _run_inbox(email_cfg, recip1, email_router, known_uids)
    if res1.get("ok") or res1.get("skipped_captcha"):
        return res1
    reason1 = str(res1.get("reason") or "")
    if (
        res1.get("step") == "verification"
        and "+" in recip1
        and email_cfg.get("dot_alias_fallback")
        and _PLUS_REJECT_RE.search(reason1)
        and not _DOMAIN_REJECT_RE.search(reason1)
    ):
        dot_recip = email_router.next_dot_alias() if email_router is not None else next_gmail_dot_variant(str(email_cfg.get("email") or ""))
        if dot_recip:
            res_dot = _run_inbox(email_cfg, dot_recip, email_router, known_uids)
            if res_dot.get("ok") or res_dot.get("skipped_captcha"):
                return res_dot
            res1, reason1 = res_dot, str(res_dot.get("reason") or "")
    if (
        res1.get("step") == "verification"
        and fallback_cfg is not None
        and (_DOMAIN_REJECT_RE.search(reason1) or _PLUS_REJECT_RE.search(reason1) or _EXISTS_REJECT_RE.search(reason1))
    ):
        fb_recip = observer_email_for(fallback_cfg, domain, secrets.token_hex(3))
        with _QQ_SERIAL_LOCK:
            return _run_inbox(fallback_cfg, fb_recip, None, None)
    return res1


def cmd_onboard_sub2api(args: argparse.Namespace) -> None:
    """Onboard open and/or email-verified Sub2API stations with model-plaza/pricing-models enabled (skipping CAPTCHA)."""
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    audit_doc = _load_json(SUB2API_AUDIT_FILE, {})
    stations = audit_doc.get("stations") or {}
    if not stations:
        sys.exit(f"missing {SUB2API_AUDIT_FILE}; run audit-sub2api first")
    existing = _load_json(R.AUTH_TARGETS, {})
    if not isinstance(existing, dict):
        existing = {}
    mode = str(getattr(args, "mode", "all") or "all").lower()
    want = {R.norm_domain(x) for x in (args.only or []) if R.norm_domain(x)} if getattr(args, "only", None) else None

    open_targets: list[tuple[str, str]] = []
    email_targets: list[tuple[str, str, str]] = []
    for d, v in sorted(stations.items()):
        if not isinstance(v, dict) or not v.get("ok") or d in existing:
            continue
        if want is not None and d not in want:
            continue
        if not (v.get("model_plaza_enabled") or v.get("pricing_models_enabled") or v.get("available_channels_enabled")):
            continue
        gw = str(v.get("gateway_url") or f"https://{d}").rstrip("/")
        g = v.get("gate")
        if g == "open_no_verify" and mode in ("all", "open"):
            open_targets.append((d, gw))
        elif g == "email_only_no_turnstile" and mode in ("all", "email"):
            email_targets.append((d, gw, str(v.get("site_name") or "")))

    if args.limit > 0:
        open_targets = open_targets[: args.limit]
        rem_lim = max(0, args.limit - len(open_targets))
        email_targets = email_targets[: rem_lim if mode == "all" else args.limit]

    t0 = time.time()
    ok_list: list[dict[str, Any]] = []
    fail_list: list[dict[str, Any]] = []
    save_lock = threading.Lock()

    if open_targets:
        print(f"onboard-sub2api[open]: onboarding {len(open_targets)} stations (workers={args.workers})", flush=True)
        with R.nowait_pool(args.workers) as ex:
            futs = {ex.submit(_onboard_one_sub2api_open, d, gw, ua, args.timeout): d for d, gw in open_targets}
            for fut in R.safe_completed(futs, args.deadline):
                d = futs[fut]
                try:
                    r = fut.result()
                except Exception as e:  # noqa: BLE001
                    r = {"domain": d, "ok": False, "step": "exception", "reason": type(e).__name__}
                if r.get("ok"):
                    with save_lock:
                        existing[d] = merge_auth_record(existing.get(d), r["auth"])
                        _save_auth_targets(existing)
                    ok_list.append({k: v for k, v in r.items() if k != "auth"})
                    print(f"  [open] {d} -> OK ({r['models']} models)", flush=True)
                else:
                    fail_list.append(r)
                    print(f"  [open] {d} -> FAIL ({r.get('step')}: {r.get('reason')})", flush=True)

    if email_targets and (time.time() - t0) < args.deadline:
        email_cfg = load_email_observer()
        if not email_cfg:
            print("onboard-sub2api[email]: skipped (no email observer configured)")
        else:
            is_mcp = str(email_cfg.get("mode") or "").lower() == "email_mcp"
            conn = str(email_cfg.get("connection") or "").lower()
            is_gmail_mcp = is_mcp and (conn == "gmail" or email_cfg.get("action_prefix") == "gmail")
            is_imap_mcp = is_mcp and not is_gmail_mcp and conn != "outlook" and email_cfg.get("action_prefix") != "outlook"
            single_inbox = (
                is_mcp
                and not is_imap_mcp
                and not email_cfg.get("plus_alias")
                and not str(email_cfg.get("catchall_domain") or "").strip()
            )
            eff_workers = 1 if single_inbox else max(1, min(args.workers, 48 if is_gmail_mcp else 16))
            print(f"onboard-sub2api[email]: onboarding {len(email_targets)} stations (workers={eff_workers}, conn={email_cfg.get('connection', 'imap')})", flush=True)
            rem_deadline = max(20.0, args.deadline - (time.time() - t0))
            if is_gmail_mcp or is_imap_mcp:
                router_ctx = GmailInboxRouter(email_cfg, poll_interval=2.0) if is_gmail_mcp else ImapInboxRouter(email_cfg, poll_interval=1.5)
                with router_ctx as router:
                    with R.nowait_pool(eff_workers) as ex:
                        futs = {
                            ex.submit(_sub2api_send_and_register, d, gw, email_cfg, ua, args.timeout, args.code_timeout, site_name=sn, email_router=router): d
                            for d, gw, sn in email_targets
                        }
                        done_n = 0
                        for fut in R.safe_completed(futs, rem_deadline):
                            done_n += 1
                            d = futs[fut]
                            try:
                                r = fut.result() if not fut.cancelled() else {"domain": d, "ok": False, "step": "deadline", "reason": "deadline"}
                            except Exception as e:  # noqa: BLE001
                                r = {"domain": d, "ok": False, "step": "exception", "reason": str(e)[:80] or type(e).__name__}
                            if r.get("ok"):
                                with save_lock:
                                    existing[d] = merge_auth_record(existing.get(d), r["auth"])
                                    _save_auth_targets(existing)
                                ok_list.append({k: v for k, v in r.items() if k != "auth"})
                                print(f"  [{done_n}/{len(email_targets)}] {d} -> OK ({r['models']} models)", flush=True)
                            else:
                                fail_list.append(r)
                                print(f"  [{done_n}/{len(email_targets)}] {d} -> FAIL ({r.get('step')}: {r.get('reason')})", flush=True)
            else:
                known_uids = _snapshot_email_mcp_uids(email_cfg) if is_mcp else None
                stop_at = time.monotonic() + rem_deadline
                for idx, (d, gw, sn) in enumerate(email_targets, 1):
                    if time.monotonic() >= stop_at:
                        print(f"  deadline reached after {idx - 1}/{len(email_targets)}", flush=True)
                        break
                    r = _sub2api_send_and_register(
                        d, gw, email_cfg, ua, args.timeout, args.code_timeout,
                        known_uids=known_uids, site_name=sn, refresh_snapshot=(idx > 1),
                    )
                    if r.get("ok"):
                        with save_lock:
                            existing[d] = merge_auth_record(existing.get(d), r["auth"])
                            _save_auth_targets(existing)
                        ok_list.append({k: v for k, v in r.items() if k != "auth"})
                        print(f"  [{idx}/{len(email_targets)}] {d} -> OK ({r['models']} models)", flush=True)
                    else:
                        fail_list.append(r)
                        print(f"  [{idx}/{len(email_targets)}] {d} -> FAIL ({r.get('step')}: {r.get('reason')})", flush=True)

    reasons = Counter(f"{x.get('step')}: {x.get('reason')}" for x in fail_list)
    print(json.dumps({
        "elapsed_s": round(time.time() - t0, 1),
        "onboarded_ok": len(ok_list),
        "total_auth_targets": len(existing),
        "total_unlocked_models": sum(int(x.get("models") or 0) for x in ok_list),
        "onboarded_domains": [(x["domain"], x["models"], x["auth_kind"]) for x in sorted(ok_list, key=lambda z: -z["models"])],
        "failed_count": len(fail_list),
        "top_fail_reasons": reasons.most_common(12),
    }, ensure_ascii=False, indent=2))


def cmd_import_oauth(args: argparse.Namespace) -> None:
    """Preserve user-authorized OAuth credentials/tokens from a local gitignored JSON file into `data/auth-targets.local.json`."""
    in_path = Path(args.input)
    payload = _load_json(in_path, None)
    if not isinstance(payload, dict):
        sys.exit(f"invalid OAuth import JSON: {in_path}")
    existing = _load_json(R.AUTH_TARGETS, {})
    if not isinstance(existing, dict):
        existing = {}
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    imported = 0
    verified = 0
    for raw_dom, rec in sorted(payload.items()):
        dom = R.norm_domain(raw_dom)
        if not dom or not isinstance(rec, dict):
            continue
        merged = merge_auth_record(existing.get(dom), rec)
        res = R.fetch_one(dom, ua, args.timeout, auth=merged, prev_gateway_url=merged.get("gateway_url"))
        if res.get("pricing") is not None:
            merged["pricing_url"] = res.get("pricing_url") or merged.get("pricing_url")
            if res.get("system"):
                merged.setdefault("system", res["system"])
            verified += 1
        existing[dom] = merged
        imported += 1
    if imported:
        _save_auth_targets(existing)
    print(json.dumps({"imported": imported, "verified_pricing": verified, "total_auth_targets": len(existing)}, indent=2))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    au = sub.add_parser("audit-closed")
    au.add_argument("--workers", type=int, default=96)
    au.add_argument("--timeout", type=float, default=5.0)
    au.add_argument("--deadline", type=float, default=300.0)
    au.add_argument("--limit", type=int, default=0)
    au.add_argument("--all-stage0", action="store_true", help="audit all non-priced gateway_ok Stage 0 stations (including api-gateway/200/404) & detect hidden Sub2API hosts")
    au.set_defaults(func=cmd_audit_closed)

    asu = sub.add_parser("audit-sub2api")
    asu.add_argument("--workers", type=int, default=96)
    asu.add_argument("--timeout", type=float, default=6.0)
    asu.add_argument("--deadline", type=float, default=300.0)
    asu.add_argument("--limit", type=int, default=0)
    asu.set_defaults(func=cmd_audit_sub2api)

    ex = sub.add_parser("export")
    ex.set_defaults(func=cmd_export)

    va = sub.add_parser("verify-auth")
    va.add_argument("--workers", type=int, default=16)
    va.add_argument("--timeout", type=float, default=10.0)
    va.add_argument("--prune-failed", action="store_true", help="remove entries that fail pricing check from local auth targets")
    va.set_defaults(func=cmd_verify_auth)

    ob = sub.add_parser("onboard-open")
    ob.add_argument("--workers", type=int, default=24)
    ob.add_argument("--timeout", type=float, default=10.0)
    ob.add_argument("--deadline", type=float, default=180.0)
    ob.add_argument("--limit", type=int, default=0)
    ob.add_argument("--only", nargs="*")
    ob.add_argument("--replace-jwt", action="store_true", help="re-onboard expiring JWT/cookie entries into permanent credentials")
    ob.set_defaults(func=cmd_onboard_open)

    oe = sub.add_parser("onboard-email")
    oe.add_argument("--workers", type=int, default=6)
    oe.add_argument("--timeout", type=float, default=10.0)
    oe.add_argument("--code-timeout", type=float, default=45.0)
    oe.add_argument("--deadline", type=float, default=420.0)
    oe.add_argument("--limit", type=int, default=0)
    oe.add_argument("--only", nargs="*")
    oe.set_defaults(func=cmd_onboard_email)

    osub = sub.add_parser("onboard-sub2api")
    osub.add_argument("--mode", choices=("all", "open", "email"), default="all")
    osub.add_argument("--workers", type=int, default=12)
    osub.add_argument("--timeout", type=float, default=10.0)
    osub.add_argument("--code-timeout", type=float, default=45.0)
    osub.add_argument("--deadline", type=float, default=420.0)
    osub.add_argument("--limit", type=int, default=0)
    osub.add_argument("--only", nargs="*")
    osub.set_defaults(func=cmd_onboard_sub2api)

    ioa = sub.add_parser("import-oauth")
    ioa.add_argument("--input", required=True, help="gitignored local JSON {domain: {oauth_provider, access_token, ...}}")
    ioa.add_argument("--timeout", type=float, default=10.0)
    ioa.set_defaults(func=cmd_import_oauth)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
