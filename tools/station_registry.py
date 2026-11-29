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
    uname = "radar" + secrets.token_hex(4)
    pwd = "Rd!" + secrets.token_hex(8)
    st_r, j_r, err_r = _req("POST", "/api/user/register", {"username": uname, "password": pwd})
    if st_r != 200 or not (isinstance(j_r, dict) and j_r.get("success")):
        msg = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
        return {"domain": domain, "ok": False, "step": "register", "reason": msg}
    return _complete_observer_onboard(domain, uname, pwd, ua, timeout, _req)


# ---------------------------------------------------------------- Batch 1B: authorized observer IMAP onboarding
_CAPTCHA_HINT_RE = re.compile(r"turnstile|captcha|cf[-_]?turnstile|人机|图形验证|验证码错误", re.I)
_IMAP_LOCK = threading.Lock()


_STOP_CODE_WORDS = frozenset({
    "CODE", "HERE", "YOUR", "THIS", "THAT", "WILL", "WITH", "FROM",
    "NONE", "NULL", "TRUE", "FAIL", "HTML", "HTTP", "HTTPS", "MAIL",
})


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
        return out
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
    cleaned = _html_mod.unescape(f"{subject}\n{body}")
    cleaned = re.sub(r"<(?:style|script)[^>]*>.*?</(?:style|script)>", " ", cleaned, flags=re.I | re.S)
    plain = re.sub(r"<[^>]+>", " ", cleaned)
    plain = re.sub(r"https?://\S+", " ", plain)
    plain = re.sub(r"\s+", " ", plain).strip()
    for pat in (
        r"(?:验证码|校验码|动态码|确认码|verification\s+code|verify\s+code|your\s+code|security\s+code|otp)\s*(?:(?:如下方|如下所示|如下|是|为|is|for\s+[^:：]{1,30}\s+is)\s*)?[:：\s是为]*([A-Za-z0-9]{4,8})(?![A-Za-z0-9])",
        r"(?<![A-Za-z0-9])([0-9]{6})(?![A-Za-z0-9])(?=\s*(?:有效期|分钟|min|within))",
        r"(?:code|码)[:：\s]+([0-9]{4,8})(?![A-Za-z0-9])",
    ):
        for m in re.finditer(pat, plain, re.I):
            tok = m.group(1).strip()
            if tok.isdigit() and 2020 <= int(tok) <= 2039:
                continue
            if tok.isalpha() and (tok.islower() or tok.upper() in _STOP_CODE_WORDS):
                continue
            return tok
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
                {"maxResults": 15, "includeSpamTrash": True, "detail": "metadata"},
            )
            msgs = (res or {}).get("data") if isinstance((res or {}).get("data"), list) else ((res or {}).get("data") or {}).get("messages") or []
            box = seen.setdefault("INBOX", set())
            for m in msgs:
                if isinstance(m, dict) and m.get("id"):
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


def _match_hint_score(hay: str, recip_l: str, dom_l: str, root_lbl: str, site_l: str) -> int:
    score = 0
    if "+" in recip_l and recip_l in hay:
        score += 10
    if dom_l and dom_l in hay:
        score += 6
    if len(root_lbl) >= 4 and root_lbl in hay:
        score += 3
    if len(site_l) >= 2 and site_l in hay:
        score += 2
    return score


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
    """Read-only email-mcp poll (`generic_imap` INBOX/Junk or `gmail`) returning (best_code, backups)."""
    folders = list(cfg.get("folders") or ["INBOX", "Junk"])
    conn = str(cfg.get("connection") or "qq").lower()
    is_gmail = conn == "gmail" or cfg.get("action_prefix") == "gmail"
    recip_l = recipient_email.lower()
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
                msgs = (res or {}).get("data") if isinstance((res or {}).get("data"), list) else ((res or {}).get("data") or {}).get("messages") or []
                box = known_uids.setdefault("INBOX", set())
                for m in msgs:
                    if not isinstance(m, dict) or not m.get("id"):
                        continue
                    mid = str(m["id"])
                    if mid in box:
                        continue
                    box.add(mid)
                    subj = str(m.get("subject") or "")
                    body = str(m.get("text") or m.get("body") or m.get("snippet") or m.get("html") or "")
                    code = extract_verification_code(subj, body)
                    if code:
                        sc = _match_hint_score(f"{m.get('from','')} {subj} {body}".lower(), recip_l, dom_l, root_lbl, site_l)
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
) -> dict[str, Any]:
    """Onboard ONE email_only_no_turnstile 401 station via authorized observer email. Strictly aborts on any CAPTCHA."""
    is_mcp = str(email_cfg.get("mode") or "").lower() == "email_mcp"
    if is_mcp:
        if known_uids is None:
            known_uids = _snapshot_email_mcp_uids(email_cfg)
        elif refresh_snapshot:
            fresh = _snapshot_email_mcp_uids(email_cfg)
            for k, vals in fresh.items():
                known_uids.setdefault(k, set()).update(vals)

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

    backups: list[str] = []
    if is_mcp:
        code, backups = poll_email_mcp_code(
            email_cfg,
            recip,
            domain,
            timeout_s=code_timeout,
            known_uids=known_uids,
            site_name=site_name,
        )
    else:
        code = poll_imap_code(email_cfg, recip, domain, timeout_s=code_timeout)
    if not code:
        return {"domain": domain, "ok": False, "step": "imap_timeout", "reason": "no verification email received in window"}

    uname = "radar" + secrets.token_hex(4)
    pwd = "Rd!" + secrets.token_hex(8)
    reg_payload = {
        "username": uname,
        "password": pwd,
        "password2": pwd,
        "email": recip,
        "verification_code": code,
    }
    st_r, j_r, err_r = _req("POST", "/api/user/register", reg_payload)
    if st_r != 200 or not (isinstance(j_r, dict) and j_r.get("success")):
        msg_r = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
        if is_mcp and ("验证码" in msg_r or "code" in msg_r.lower()):
            retry_code = backups[0] if backups else None
            if not retry_code:
                c2, _ = poll_email_mcp_code(
                    email_cfg,
                    recip,
                    domain,
                    timeout_s=8.0,
                    poll_interval=2.0,
                    known_uids=known_uids,
                    site_name=site_name,
                    initial_delay=1.5,
                )
                if c2 and c2 != code:
                    retry_code = c2
            if retry_code:
                reg_payload["verification_code"] = retry_code
                st_r, j_r, err_r = _req("POST", "/api/user/register", reg_payload)
                if not (st_r == 200 and isinstance(j_r, dict) and j_r.get("success")):
                    msg_r = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
                    return {"domain": domain, "ok": False, "step": "register", "reason": msg_r}
                return _complete_observer_onboard(domain, uname, pwd, ua, timeout, _req)
        return {"domain": domain, "ok": False, "step": "register", "reason": msg_r}
    return _complete_observer_onboard(domain, uname, pwd, ua, timeout, _req)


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
    single_inbox = is_mcp and not email_cfg.get("plus_alias") and not str(email_cfg.get("catchall_domain") or "").strip()
    eff_workers = 1 if single_inbox else max(1, args.workers)
    if single_inbox and args.workers > 1:
        print(f"onboard-email: single plain inbox mode ({email_cfg.get('connection')}), forcing workers=1", flush=True)
    print(f"onboard-email: onboarding {len(targets)} email_only_no_turnstile stations (workers={eff_workers}, mode={email_cfg.get('mode', 'imap')})", flush=True)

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
        futs = {ex.submit(R.fetch_one, dom, ua, args.timeout, auth=auth): dom for dom, auth in sorted(targets.items())}
        for fut in R.safe_completed(futs, max(60.0, args.timeout * 8)):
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

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
