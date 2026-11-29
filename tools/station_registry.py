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
import csv
import email as _email_mod
from email.header import decode_header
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


def cmd_audit_closed(args: argparse.Namespace) -> None:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    state = _load_json(R.STATE, {})
    targets = collect_401_domains(state)
    if args.limit > 0:
        targets = targets[: args.limit]
    print(f"audit-closed: read-only /api/status check on {len(targets)} HTTP-401 stations (workers={args.workers})", flush=True)
    t0 = time.time()
    results: dict[str, dict[str, Any]] = {}
    with R.nowait_pool(args.workers) as ex:
        futs = {ex.submit(audit_one_status, d, ua, args.timeout): d for d in targets}
        for i, fut in enumerate(R.safe_completed(futs, args.deadline), 1):
            d = futs[fut]
            try:
                results[d] = fut.result()
            except Exception as e:  # noqa: BLE001
                results[d] = {"domain": d, "status_http": None, "status_error": type(e).__name__, "gate": "non_newapi_or_unreachable", "oauth": [], "audited_at": R.now_iso()}
            if i % 100 == 0 or i == len(targets):
                print(f"  {i}/{len(targets)} ({time.time() - t0:.1f}s)", flush=True)
    counts = Counter(v["gate"] for v in results.values())
    doc = {
        "audited_at": R.now_iso(),
        "total": len(results),
        "gate_counts": dict(counts.most_common()),
        "stations": dict(sorted(results.items())),
    }
    AUDIT_FILE.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"audit-closed done in {time.time() - t0:.1f}s: {dict(counts.most_common())} -> {AUDIT_FILE}")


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
    hdrs = {"User-Agent": ua, "Content-Type": "application/json", "Accept": "application/json"}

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
    uname = "radar_" + secrets.token_hex(4)
    pwd = "Rd!" + secrets.token_hex(8)
    st_r, j_r, err_r = _req("POST", "/api/user/register", {"username": uname, "password": pwd})
    if st_r != 200 or not (isinstance(j_r, dict) and j_r.get("success")):
        msg = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
        return {"domain": domain, "ok": False, "step": "register", "reason": msg}
    return _complete_observer_onboard(domain, uname, pwd, ua, timeout, _req)


# ---------------------------------------------------------------- Batch 1B: authorized observer IMAP onboarding
_CAPTCHA_HINT_RE = re.compile(r"turnstile|captcha|cf[-_]?turnstile|人机|图形验证|验证码错误", re.I)
_IMAP_LOCK = threading.Lock()


def load_email_observer() -> dict[str, Any] | None:
    """Load observer IMAP config from `RELAY_EMAIL_OBSERVER_JSON` or gitignored `data/email-observer.local.json`."""
    raw = os.environ.get("RELAY_EMAIL_OBSERVER_JSON", "").strip()
    doc: Any = None
    if raw:
        try:
            doc = json.loads(raw)
        except ValueError:
            doc = None
    elif EMAIL_OBSERVER_FILE.exists():
        doc = _load_json(EMAIL_OBSERVER_FILE, None)
    if not isinstance(doc, dict):
        return None
    if not (doc.get("imap_host") and doc.get("email") and doc.get("password")):
        return None
    return doc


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


def extract_verification_code(subject: str, body: str) -> str | None:
    """Extract a 4-8 character verification code from common Chinese/English verification email templates."""
    plain = re.sub(r"<[^>]+>", " ", f"{subject}\n{body}")
    plain = re.sub(r"https?://\S+", " ", plain)
    plain = re.sub(r"\s+", " ", plain).strip()
    for pat in (
        r"(?:验证码|校验码|动态码|确认码|verification\s+code|verify\s+code|your\s+code|security\s+code|otp)\s*(?:is|for\s+[^:：]{1,30}\s+is)?[:：\s是为]*([A-Za-z0-9]{4,8})\b",
        r"\b([0-9]{6})\b(?=\s*(?:有效期|分钟|min|within))",
        r"(?:code|码)[:：\s]+([0-9]{4,8})\b",
    ):
        m = re.search(pat, plain, re.I)
        if m:
            tok = m.group(1).strip()
            if tok.isdigit() and 2020 <= int(tok) <= 2039:
                continue
            return tok
    for tok in re.findall(r"\b([0-9]{6})\b", plain):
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


def _onboard_one_email(domain: str, email_cfg: dict[str, Any], ua: str, timeout: float, code_timeout: float = 45.0) -> dict[str, Any]:
    """Onboard ONE email_only_no_turnstile 401 station via authorized observer IMAP. Strictly aborts on any CAPTCHA."""
    _req = _make_station_req(domain, ua, timeout)
    tag = secrets.token_hex(3)
    recip = observer_email_for(email_cfg, domain, tag)
    q_email = urllib.parse.quote(recip, safe="")
    st_v, j_v, err_v = _req("GET", f"/api/verification?email={q_email}")
    msg_v = str((j_v or {}).get("message") or err_v or f"HTTP {st_v}")
    if _CAPTCHA_HINT_RE.search(msg_v):
        return {"domain": domain, "ok": False, "step": "verification", "reason": f"skipped_captcha: {msg_v[:80]}"}
    if st_v != 200 or not (isinstance(j_v, dict) and j_v.get("success")):
        return {"domain": domain, "ok": False, "step": "verification", "reason": msg_v[:100]}

    code = poll_imap_code(email_cfg, recip, domain, timeout_s=code_timeout)
    if not code:
        return {"domain": domain, "ok": False, "step": "imap_timeout", "reason": "no verification email received in window"}

    uname = "radar_" + secrets.token_hex(4)
    pwd = "Rd!" + secrets.token_hex(8)
    st_r, j_r, err_r = _req("POST", "/api/user/register", {
        "username": uname,
        "password": pwd,
        "email": recip,
        "verification_code": code,
    })
    if st_r != 200 or not (isinstance(j_r, dict) and j_r.get("success")):
        msg_r = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
        return {"domain": domain, "ok": False, "step": "register", "reason": msg_r}
    return _complete_observer_onboard(domain, uname, pwd, ua, timeout, _req)


def cmd_onboard_email(args: argparse.Namespace) -> None:
    """Batch-onboard `email_only_no_turnstile` 401 stations using an authorized observer IMAP inbox."""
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
    existing = _load_json(R.AUTH_TARGETS, {})
    if not isinstance(existing, dict):
        existing = {}
    targets = sorted(
        d for d, v in stations.items()
        if isinstance(v, dict) and v.get("gate") == "email_only_no_turnstile" and d not in existing
    )
    if args.only:
        want = {R.norm_domain(x) for x in args.only if R.norm_domain(x)}
        targets = sorted(want - set(existing))
    if args.limit > 0:
        targets = targets[: args.limit]
    if not targets:
        print(f"onboard-email: 0 new targets (already configured: {len(existing)})")
        return
    print(f"onboard-email: onboarding {len(targets)} email_only_no_turnstile stations (workers={args.workers})", flush=True)
    t0 = time.time()
    ok_list: list[dict[str, Any]] = []
    fail_list: list[dict[str, Any]] = []
    with R.nowait_pool(args.workers) as ex:
        futs = {ex.submit(_onboard_one_email, d, email_cfg, ua, args.timeout, args.code_timeout): d for d in targets}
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
    for dom, auth in sorted(targets.items()):
        res = R.fetch_one(dom, ua, args.timeout, auth=auth)
        ok = res.get("pricing") is not None
        n_models = len((res.get("pricing") or {}).get("data") or []) if ok else 0
        print(f"  {dom}: ok={ok} http={res.get('pricing_http')} system={res.get('system')} models={n_models} err={res.get('pricing_error')}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    au = sub.add_parser("audit-closed")
    au.add_argument("--workers", type=int, default=96)
    au.add_argument("--timeout", type=float, default=5.0)
    au.add_argument("--deadline", type=float, default=300.0)
    au.add_argument("--limit", type=int, default=0)
    au.set_defaults(func=cmd_audit_closed)

    ex = sub.add_parser("export")
    ex.set_defaults(func=cmd_export)

    va = sub.add_parser("verify-auth")
    va.add_argument("--timeout", type=float, default=10.0)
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

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
