#!/usr/bin/env python3
"""Low-frequency session heartbeat & authenticated pricing backfill for LOGGED_IN relay stations.

Reads persisted cookies / Bearer JWT / user_id from relay-vault-live.db (strictly read-only)
and routes requests through bound residential or worker proxies to:
  1. Verify session health (ok / auth_expired / challenge_stop / redirect_stop / forbidden / unavailable)
  2. Backfill missing or stale data/raw/<domain>.json.gz pricing for closed stations whose
     public /api/pricing was blocked anonymously.

Strict safety rules:
  - NEVER bypasses, solves, or retries Cloudflare Turnstile / anti-bot challenges.
  - Strictly enforces low-frequency cooldown per domain (`--min-age-hours`, default 12h).
  - Never mutates relay-vault-live.db credentials or leaks cookies/tokens/API keys into data/.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import json
import math
import re
import sqlite3
import tempfile
import urllib.error
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from http.client import HTTPException
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
ROOT = TOOLS_DIR.parent
DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
OPS_DIR = DATA_DIR / "ops"
DEFAULT_VAULT_DB = ROOT.parent / "procurement-runs" / "relay-vault" / "relay-vault-live.db"
STATE_PATH = OPS_DIR / "session-heartbeat-state.json"
REPORT_PATH = OPS_DIR / "session-heartbeat-report.json"

import sys
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))
import adapters as A  # noqa: E402
import collect_postlogin_telemetry as PL  # noqa: E402
import refresh as R  # noqa: E402

_USER_HEADER_FORKS = ("New-Api-User", "Rix-Api-User", "Veloera-User", "One-Api-User")
_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"


def build_session_headers(
    row: dict[str, Any], domain: str
) -> tuple[dict[str, str], dict[str, str], str, list[str]]:
    """Build API headers + auth-refresh-scoped cookies + optional LS refresh_token cleanly."""
    headers = {"Accept": "application/json, text/plain, */*", "User-Agent": _USER_AGENT}
    secrets_list: list[str] = []

    raw_tok = row.get("access_token") or row.get("token") or ""
    token = PL.session_token(raw_tok)
    has_expired_jwt = bool(
        isinstance(raw_tok, str) and raw_tok.strip().startswith("eyJ") and raw_tok.count(".") == 2 and not token
    )
    if token:
        headers["Authorization"] = f"Bearer {token}"
        secrets_list.append(token)

    ls_refresh_token = ""
    ls_raw = row.get("local_storage_json")
    if isinstance(ls_raw, str) and ls_raw.strip():
        try:
            ls_obj = json.loads(ls_raw)
        except Exception:
            ls_obj = {}
    elif isinstance(ls_raw, dict):
        ls_obj = ls_raw
    else:
        ls_obj = {}
    if isinstance(ls_obj, dict):
        for k in ("refresh_token", "refreshToken"):
            v = ls_obj.get(k)
            if isinstance(v, str) and len(v.strip()) >= 8:
                ls_refresh_token = v.strip()
                secrets_list.append(ls_refresh_token)
                break
        if not token and not has_expired_jwt:
            for k in ("auth_token", "sub2api_token", "token", "access_token"):
                v = ls_obj.get(k)
                t = PL.session_token(v)
                if t:
                    token = t
                    headers["Authorization"] = f"Bearer {t}"
                    secrets_list.append(t)
                    break

    cookies = row.get("cookies_json") or row.get("cookies") or []
    if isinstance(cookies, str):
        try:
            cookies = json.loads(cookies)
        except (ValueError, RecursionError):
            cookies = []
    if isinstance(cookies, dict):
        cookies = [{"name": k, "value": v} for k, v in cookies.items()]

    general_pairs: list[str] = []
    refresh_pairs: list[str] = []
    now_ts = datetime.now(timezone.utc).timestamp()
    if isinstance(cookies, list):
        for c in cookies:
            if not isinstance(c, dict):
                continue
            cdom = str(c.get("domain") or domain).strip().lower().lstrip(".")
            if not cdom or (cdom != domain and not domain.endswith("." + cdom)):
                continue
            cpath = str(c.get("path") or "/")
            exp_raw = c.get("expires", c.get("expirationDate"))
            if exp_raw not in (None, "", 0, -1):
                try:
                    expiry = float(exp_raw)
                except (ValueError, TypeError, OverflowError):
                    continue
                if not math.isfinite(expiry) or (expiry > 0 and expiry <= now_ts):
                    continue
            cname = c.get("name")
            cval = c.get("value")
            if (
                isinstance(cname, str)
                and isinstance(cval, str)
                and re.fullmatch(r"[a-zA-Z0-9_.-]+", cname)
                and re.fullmatch(r"[\x21-\x3a\x3c-\x7e]+", cval)
            ):
                pair = f"{cname}={cval}"
                if cpath in ("/", "/api", "/api/"):
                    general_pairs.append(pair)
                if cpath.startswith("/api/user/auth") or cpath in ("/", "/api", "/api/"):
                    refresh_pairs.append(pair)
                secrets_list.append(cval)

    raw_cookie = row.get("cookie") or "; ".join(general_pairs)
    if isinstance(raw_cookie, str) and raw_cookie and re.fullmatch(r"[ -~]+", raw_cookie):
        headers["Cookie"] = raw_cookie

    refresh_headers: dict[str, str] = {"Accept": "application/json, text/plain, */*", "User-Agent": _USER_AGENT}
    if refresh_pairs:
        refresh_cookie = "; ".join(refresh_pairs)
        if re.fullmatch(r"[ -~]+", refresh_cookie):
            refresh_headers["Cookie"] = refresh_cookie

    uid = str(row.get("user_id") or "").strip()
    sys_type = str(row.get("system_type") or row.get("system") or "").lower()
    if uid.isdigit() and sys_type != "sub2api":
        for hdr_name in _USER_HEADER_FORKS:
            headers[hdr_name] = uid

    pw = str(row.get("password") or "")
    if len(pw) >= 6:
        secrets_list.append(pw)

    if has_expired_jwt and not ls_refresh_token and "new_api_refresh" not in refresh_headers.get("Cookie", "") and "Cookie" not in headers:
        headers["_JWT_EXPIRED_NO_REFRESH"] = "1"

    return headers, refresh_headers, ls_refresh_token, [s for s in secrets_list if len(s) >= 6]


def resolve_proxy(row: dict[str, Any], proxy_mode: str, fallback_proxy: str | None) -> str | None:
    if proxy_mode == "none":
        return None
    if proxy_mode == "worker":
        return fallback_proxy
    # proxy_mode == "bound"
    port = int(row.get("proxy_port") or 0)
    if port > 0:
        return f"http://127.0.0.1:{port}"
    return fallback_proxy


def fetch_http(
    url: str,
    headers: dict[str, str],
    proxy: str | None,
    timeout: float,
    *,
    method: str = "GET",
    body_bytes: bytes | None = None,
) -> tuple[int, str]:
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy else {}),
        PL.NoRedirect(),
    )
    req = urllib.request.Request(url, data=body_bytes, headers=headers, method=method)
    try:
        resp = opener.open(req, timeout=timeout)
    except urllib.error.HTTPError as exc:
        resp = exc
    with resp:
        code = int(resp.code)
        if 300 <= code < 400:
            return code, ""
        if resp.headers.get("cf-mitigated") == "challenge":
            return code, "cf-mitigated"
        body = resp.read(4_194_304).decode("utf-8", "replace")
        return code, body


def _parse_age_hours(ts: str | None, now: datetime) -> float | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return max(0.0, (now - dt).total_seconds() / 3600.0)
    except Exception:
        return None


def _read_existing_raw(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        doc = json.loads(gzip.decompress(path.read_bytes()).decode("utf-8", "replace"))
        return doc if isinstance(doc, dict) else None
    except Exception:
        return None


def _count_raw_pricing(doc: dict[str, Any] | None) -> int:
    if not isinstance(doc, dict):
        return 0
    pr = doc.get("pricing")
    if isinstance(pr, dict) and isinstance(pr.get("data"), (list, dict)):
        return len(pr["data"])
    if isinstance(pr, list):
        return len(pr)
    return 0


_RAW_SECRET_RE = re.compile(
    r"(?i)(?:sk-[a-z0-9]{12,}|bearer\s+[a-z0-9._~+/-]{8,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{8,}|"
    r'"(?:cookies?(?:_json)?|access_token|refresh_token|auth_token|api_key|password|accountSecret)"\s*:)'
)


def _checked_snapshot_json(obj: Any, secrets_list: list[str] | tuple[str, ...] = ()) -> str:
    raw = json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if _RAW_SECRET_RE.search(raw):
        raise ValueError("unsafe output blocked: secret pattern")
    for s in secrets_list:
        if isinstance(s, str) and len(s) >= 6 and s in raw:
            raise ValueError("unsafe output blocked: literal secret")
    return raw


def _atomic_write_gz_json(path: Path, doc: dict[str, Any], secrets_list: list[str]) -> None:
    raw_txt = _checked_snapshot_json(doc, secrets_list)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile(dir=path.parent, delete=False, suffix=".tmp")
    tmp_path = Path(tmp.name)
    try:
        tmp.close()
        with gzip.open(tmp_path, "wt", encoding="utf-8") as fh:
            fh.write(raw_txt)
        tmp_path.replace(path)
    finally:
        tmp_path.unlink(missing_ok=True)


def _atomic_write_json(path: Path, obj: Any) -> None:
    txt = _checked_snapshot_json(obj)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(txt + "\n", encoding="utf-8")
    tmp.replace(path)


def probe_one_station(
    row: dict[str, Any],
    *,
    raw_dir: Path,
    proxy_mode: str,
    fallback_proxy: str | None,
    timeout: float,
    backfill_raw: bool,
    refresh_existing_pricing: bool,
    relogin: bool = False,
    request=fetch_http,
    now: datetime | None = None,
) -> dict[str, Any]:
    now_dt = now or datetime.now(timezone.utc)
    now_iso = now_dt.isoformat(timespec="seconds")
    domain = str(row.get("domain") or "").strip().lower()
    if not PL.valid_host(domain):
        raise ValueError(f"invalid host: {domain}")
    sys_type = str(row.get("system_type") or "unknown").lower()
    origin = f"https://{domain}"
    headers, refresh_headers, ls_refresh_token, secrets_list = build_session_headers(row, domain)
    proxy = resolve_proxy(row, proxy_mode, fallback_proxy)

    result: dict[str, Any] = {
        "domain": domain,
        "system_type": sys_type,
        "checked_at": now_iso,
        "session_state": "not_collected",
        "refreshed": False,
        "heartbeat_http": None,
        "pricing_http": None,
        "pricing_url": None,
        "pricing_rows": 0,
        "raw_backfilled": False,
        "raw_updated": False,
    }

    ag = str(row.get("auth_gate") or "").lower()
    can_relogin = bool(
        relogin
        and "turnstile" not in ag
        and "captcha" not in ag
        and str(row.get("username") or "").strip()
        and str(row.get("password") or "").strip()
    )

    def _try_password_relogin() -> str:
        if not can_relogin:
            return "none"
        uname = str(row.get("username") or "").strip()
        pwd = str(row.get("password") or "").strip()
        if pw := pwd:
            secrets_list.append(pw)
        login_path = "/api/v1/auth/login" if sys_type == "sub2api" else "/api/user/login"
        payload = (
            {"email": uname, "password": pwd}
            if sys_type == "sub2api"
            else {"username": uname, "password": pwd}
        )
        lh = {
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/json",
            "User-Agent": _USER_AGENT,
            "Origin": origin,
            "Referer": f"{origin}/",
        }
        try:
            lc, lb = request(origin + login_path, lh, proxy, timeout, method="POST", body_bytes=json.dumps(payload).encode("utf-8"))
        except TypeError:
            return "none"
        except (OSError, HTTPException, ValueError):
            return "unavailable"
        if PL.CHALLENGE.search(lb or ""):
            return "challenge_stop"
        if lc != 200 or not lb:
            return "none"
        try:
            lj = json.loads(lb)
        except Exception:
            return "none"
        if not isinstance(lj, dict):
            return "none"
        d = lj.get("data") if isinstance(lj.get("data"), dict) else lj
        tok_new = str((d.get("access_token") or d.get("token") or "") if isinstance(d, dict) else "").strip()
        if not tok_new:
            return "none"
        headers["Authorization"] = tok_new if tok_new.lower().startswith("bearer ") else f"Bearer {tok_new}"
        secrets_list.append(tok_new)
        uobj = d.get("user") if isinstance(d.get("user"), dict) else d
        new_uid = str(uobj.get("id") or "").strip() if isinstance(uobj, dict) else ""
        if new_uid.isdigit() and sys_type != "sub2api":
            for hdr_name in _USER_HEADER_FORKS:
                headers[hdr_name] = new_uid
        result["refreshed"] = True
        return "ok"

    jwt_expired_flag = headers.pop("_JWT_EXPIRED_NO_REFRESH", None) == "1"
    if jwt_expired_flag:
        rl_state = _try_password_relogin()
        if rl_state == "challenge_stop":
            result["session_state"] = "challenge_stop"
            return result
        if rl_state != "ok":
            result["session_state"] = "jwt_expired_no_refresh"
            return result

    has_newapi_refresh = "new_api_refresh=" in refresh_headers.get("Cookie", "")

    def _try_silent_refresh() -> bool:
        if sys_type != "sub2api" and has_newapi_refresh:
            try:
                rc, rb = request(origin + "/api/user/auth/refresh", refresh_headers, proxy, timeout, method="POST", body_bytes=b"")
            except TypeError:
                return False
            except (OSError, HTTPException, ValueError):
                return False
            if rc == 200 and rb and not PL.CHALLENGE.search(rb):
                try:
                    rj = json.loads(rb)
                    rt = (rj.get("data") or {}).get("access_token") if isinstance(rj.get("data"), dict) else rj.get("access_token")
                    if isinstance(rt, str) and rt.strip():
                        tok_new = rt.strip()
                        headers["Authorization"] = f"Bearer {tok_new}"
                        secrets_list.append(tok_new)
                        result["refreshed"] = True
                        return True
                except Exception:
                    pass
        if sys_type == "sub2api" and ls_refresh_token:
            rh = dict(refresh_headers)
            rh["Content-Type"] = "application/json"
            body = json.dumps({"refresh_token": ls_refresh_token}).encode("utf-8")
            try:
                rc, rb = request(origin + "/api/v1/auth/refresh", rh, proxy, timeout, method="POST", body_bytes=body)
            except TypeError:
                return False
            except (OSError, HTTPException, ValueError):
                return False
            if rc == 200 and rb and not PL.CHALLENGE.search(rb):
                try:
                    rj = json.loads(rb)
                    d = rj.get("data") if isinstance(rj.get("data"), dict) else rj
                    rt = d.get("access_token") or d.get("token") if isinstance(d, dict) else None
                    if isinstance(rt, str) and rt.strip():
                        tok_new = rt.strip()
                        headers["Authorization"] = f"Bearer {tok_new}"
                        secrets_list.append(tok_new)
                        result["refreshed"] = True
                        return True
                except Exception:
                    pass
        return False

    if "Cookie" not in headers and "Authorization" not in headers:
        if has_newapi_refresh or ls_refresh_token:
            if not _try_silent_refresh():
                rl_state = _try_password_relogin()
                if rl_state == "challenge_stop":
                    result["session_state"] = "challenge_stop"
                    return result
                if rl_state != "ok":
                    result["session_state"] = "auth_expired"
                    return result
        else:
            rl_state = _try_password_relogin()
            if rl_state == "challenge_stop":
                result["session_state"] = "challenge_stop"
                return result
            if rl_state != "ok":
                result["session_state"] = "auth_required"
                return result

    # Step 1: Lightweight session heartbeat
    hb_path = "/api/v1/auth/me" if sys_type == "sub2api" else "/api/user/self"
    try:
        hb_code, hb_body = request(origin + hb_path, headers, proxy, timeout)
    except (OSError, HTTPException, ValueError) as exc:
        result["session_state"] = "unavailable"
        result["error"] = type(exc).__name__
        return result

    if hb_code == 401 and ((has_newapi_refresh or ls_refresh_token) and _try_silent_refresh() or _try_password_relogin() == "ok"):
        try:
            hb_code, hb_body = request(origin + hb_path, headers, proxy, timeout)
        except (OSError, HTTPException, ValueError) as exc:
            result["session_state"] = "unavailable"
            result["error"] = type(exc).__name__
            return result

    result["heartbeat_http"] = hb_code
    if hb_code == 401:
        result["session_state"] = "auth_expired"
        return result
    if 300 <= hb_code < 400:
        result["session_state"] = "redirect_stop"
        return result
    if PL.CHALLENGE.search(hb_body):
        result["session_state"] = "challenge_stop"
        return result
    if hb_code in (403, 429):
        result["session_state"] = "forbidden"
        return result
    if hb_code != 200:
        result["session_state"] = "partial"
        return result

    try:
        hb_json = json.loads(hb_body)
    except Exception:
        result["session_state"] = "invalid_response"
        return result

    if isinstance(hb_json, dict):
        if str(hb_json.get("code")) == "401":
            result["session_state"] = "auth_expired"
            return result
        if hb_json.get("success") is False or hb_json.get("code") not in (None, 0, "0", 200, "200"):
            msg = str(hb_json.get("message") or hb_json.get("msg") or "")
            result["session_state"] = "auth_expired" if re.search(r"login|auth|unauthoriz|过期|未登录", msg, re.I) else "partial"
            return result
        user_payload = hb_json.get("data", hb_json)
        if isinstance(user_payload, dict) and isinstance(user_payload.get("user"), dict):
            user_payload = user_payload["user"]
        if not isinstance(user_payload, dict) or not any(k in user_payload for k in ("id", "username", "email", "display_name")):
            result["session_state"] = "invalid_response"
            return result

    result["session_state"] = "ok_refreshed" if result["refreshed"] else "ok"

    # Step 2: Backfill authenticated pricing into data/raw/<domain>.json.gz if needed
    raw_path = raw_dir / f"{domain}.json.gz"
    existing = _read_existing_raw(raw_path)
    existing_cnt = _count_raw_pricing(existing)
    result["pricing_rows"] = existing_cnt
    if not backfill_raw or (existing_cnt > 0 and not refresh_existing_pricing):
        return result

    pr_paths = (
        ("/api/v1/model-plaza", "/api/v1/pricing/models", "/api/v1/channels/available")
        if sys_type == "sub2api"
        else ("/api/pricing", "/api/available_model")
    )
    adapted_pricing: dict[str, Any] | None = None
    adapted_sys: str | None = None
    hit_url: str | None = None
    pr_raw_bytes = b""

    for p in pr_paths:
        url = origin + p
        try:
            code, body = request(url, headers, proxy, timeout)
        except (OSError, HTTPException, ValueError):
            continue
        result["pricing_http"] = code
        if code == 401:
            result["session_state"] = "auth_expired"
            return result
        if PL.CHALLENGE.search(body):
            result["session_state"] = "challenge_stop"
            return result
        if code != 200 or not body:
            continue
        try:
            pj = json.loads(body)
        except Exception:
            continue
        adapted = A.adapt(pj)
        if adapted is not None and isinstance(adapted[0], dict) and adapted[0].get("data"):
            adapted_pricing = adapted[0]
            adapted_sys = adapted[2]
            hit_url = url
            pr_raw_bytes = body.encode("utf-8", errors="replace")
            break

    if adapted_pricing is None:
        return result

    status_obj = (existing or {}).get("status")
    status_sha = (existing or {}).get("status_sha256")
    if status_obj is None:
        st_path = "/api/v1/settings/public" if sys_type == "sub2api" else "/api/status"
        try:
            sc, sb = request(origin + st_path, {"Accept": "application/json", "User-Agent": _USER_AGENT}, proxy, timeout)
            if sc == 200 and sb and not PL.CHALLENGE.search(sb):
                sj = json.loads(sb)
                if isinstance(sj, dict):
                    raw_sd = sj.get("data") if (sys_type == "sub2api" and isinstance(sj.get("data"), dict)) else sj
                    status_obj = R._slim_status(raw_sd)
                    status_sha = hashlib.sha256(sb.encode("utf-8", errors="replace")).hexdigest()
        except Exception:
            pass

    snap = {
        "domain": domain,
        "fetched_at": now_iso,
        "run_at": now_iso,
        "status_sha256": status_sha,
        "pricing_sha256": hashlib.sha256(pr_raw_bytes).hexdigest(),
        "status": status_obj,
        "pricing": {k: adapted_pricing.get(k) for k in ("data", "group_ratio", "usable_group") if k in adapted_pricing},
        "system": adapted_sys or sys_type,
        "pricing_url": hit_url,
        "source": "session_heartbeat_backfill",
    }
    _atomic_write_gz_json(raw_path, snap, secrets_list)
    result["pricing_url"] = hit_url
    result["pricing_rows"] = len(adapted_pricing.get("data") or [])
    result["raw_backfilled"] = existing_cnt == 0
    result["raw_updated"] = True
    return result


def load_logged_in_rows(
    vault_db: Path,
    *,
    raw_dir: Path,
    state_map: dict[str, Any],
    priority_domains: list[str] | None = None,
    min_age_hours: float = 12.0,
    force: bool = False,
    limit: int = 0,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    now_dt = now or datetime.now(timezone.utc)
    con = sqlite3.connect(str(vault_db), timeout=15)
    con.execute("PRAGMA query_only = ON")
    con.row_factory = sqlite3.Row
    try:
        sql = """
            SELECT
                domain, system_type, auth_gate, status, priority, models_count,
                user_id, username, password, access_token, cookies_json, local_storage_json, proxy_port
            FROM stations
            WHERE status = 'LOGGED_IN'
              AND (
                length(trim(coalesce(cookies_json, ''))) > 2
                OR length(trim(coalesce(access_token, ''))) > 5
                OR length(trim(coalesce(local_storage_json, ''))) > 2
                OR (length(trim(coalesce(username, ''))) > 0 AND length(trim(coalesce(password, ''))) > 0)
              )
        """
        by_domain: dict[str, dict[str, Any]] = {}
        for r in con.execute(sql):
            d = str(r["domain"] or "").strip().lower()
            if PL.valid_host(d):
                by_domain[d] = dict(r) | {"domain": d}
    finally:
        con.close()

    prio_rank = {d: i for i, d in enumerate(priority_domains or [])}
    selected: list[dict[str, Any]] = []
    for d, row in by_domain.items():
        if priority_domains is not None and d not in prio_rank:
            continue
        prev = state_map.get(d) or {}
        if not force and min_age_hours > 0:
            age_h = _parse_age_hours(prev.get("checked_at"), now_dt)
            if age_h is not None and age_h < min_age_hours:
                continue
        has_raw = (raw_dir / f"{d}.json.gz").is_file()
        row["_rank"] = (
            prio_rank.get(d, 999999),
            0 if not has_raw else 1,
            0 if int(row.get("models_count") or 0) == 0 else 1,
            int(row.get("priority") or 1000),
            d,
        )
        selected.append(row)

    selected.sort(key=lambda r: r["_rank"])
    if limit > 0:
        selected = selected[:limit]
    return selected


def _load_priority_csv(path: Path) -> list[str]:
    if not path.is_file():
        return []
    out: list[str] = []
    with path.open("r", encoding="utf-8", errors="replace", newline="") as fh:
        for row in csv.DictReader(fh):
            d = str(row.get("domain") or "").strip().lower()
            if PL.valid_host(d):
                out.append(d)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--vault-db", type=Path, default=DEFAULT_VAULT_DB)
    ap.add_argument("--raw-dir", type=Path, default=RAW_DIR)
    ap.add_argument("--ops-dir", type=Path, default=OPS_DIR)
    ap.add_argument("--mode", choices=("backfill", "heartbeat", "all"), default="backfill")
    ap.add_argument("--targets-csv", type=Path, default=OPS_DIR / "pareto-session-backfill.csv")
    ap.add_argument("--proxy-mode", choices=("bound", "worker", "none"), default="bound")
    ap.add_argument("--fallback-proxy", default="http://127.0.0.1:7890")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--timeout", type=float, default=10.0)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--min-age-hours", type=float, default=12.0)
    ap.add_argument("--missing-only", action="store_true", help="Only process rows lacking data/raw/<domain>.json.gz")
    ap.add_argument("--refresh-existing-pricing", action="store_true")
    ap.add_argument("--relogin", action="store_true", help="Safely relogin zero-CAPTCHA accounts with saved credentials when JWT/session expired")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    state_doc: dict[str, Any] = {}
    state_file = args.ops_dir / "session-heartbeat-state.json"
    if state_file.is_file():
        try:
            loaded = json.loads(state_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and isinstance(loaded.get("stations"), dict):
                state_doc = loaded["stations"]
        except Exception:
            state_doc = {}

    prio_domains = _load_priority_csv(args.targets_csv) if args.mode == "backfill" else None
    rows = load_logged_in_rows(
        args.vault_db,
        raw_dir=args.raw_dir,
        state_map=state_doc,
        priority_domains=prio_domains,
        min_age_hours=args.min_age_hours,
        force=args.force,
        limit=0 if args.missing_only else args.limit,
    )
    if args.missing_only:
        rows = [r for r in rows if not (args.raw_dir / f"{r['domain']}.json.gz").is_file()]
        if args.limit > 0:
            rows = rows[: args.limit]

    states: Counter[str] = Counter()
    results: list[dict[str, Any]] = []
    backfilled_domains: list[str] = []
    expired_domains: list[str] = []

    with ThreadPoolExecutor(max_workers=max(1, min(args.workers, 32))) as pool:
        futs = [
            pool.submit(
                probe_one_station,
                r,
                raw_dir=args.raw_dir,
                proxy_mode=args.proxy_mode,
                fallback_proxy=args.fallback_proxy,
                timeout=args.timeout,
                backfill_raw=True,
                refresh_existing_pricing=args.refresh_existing_pricing or args.mode == "backfill",
                relogin=args.relogin,
            )
            for r in rows
        ]
        for i, fut in enumerate(as_completed(futs), 1):
            res = fut.result()
            results.append(res)
            states[res["session_state"]] += 1
            if res.get("raw_backfilled"):
                backfilled_domains.append(res["domain"])
            if res.get("session_state") == "auth_expired":
                expired_domains.append(res["domain"])
            state_doc[res["domain"]] = {
                "checked_at": res["checked_at"],
                "session_state": res["session_state"],
                "pricing_rows": res["pricing_rows"],
                "raw_updated": res["raw_updated"],
            }
            if i % 100 == 0 or i == len(rows):
                print(
                    f"  [{i}/{len(rows)}] ok={states['ok'] + states['ok_refreshed']} (refreshed={states['ok_refreshed']}) "
                    f"jwt_expired={states['jwt_expired_no_refresh']} expired={states['auth_expired']} "
                    f"backfilled={len(backfilled_domains)} challenge={states['challenge_stop']}",
                    flush=True,
                )
            if i % 200 == 0:
                cp_ts = datetime.now(timezone.utc).isoformat(timespec="seconds")
                _atomic_write_json(state_file, {"schema": 1, "updated_at": cp_ts, "stations": dict(sorted(state_doc.items()))})

    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
    _atomic_write_json(state_file, {"schema": 1, "updated_at": now_iso, "stations": dict(sorted(state_doc.items()))})

    report = {
        "schema": 1,
        "generated_at": now_iso,
        "mode": args.mode,
        "proxy_mode": args.proxy_mode,
        "checked": len(results),
        "session_states": dict(states),
        "raw_backfilled_new": len(backfilled_domains),
        "raw_updated_total": sum(1 for r in results if r.get("raw_updated")),
        "backfilled_domains": sorted(backfilled_domains),
        "auth_expired_domains": sorted(expired_domains)[:200],
    }
    _atomic_write_json(args.ops_dir / "session-heartbeat-report.json", report)
    print(json.dumps({k: v for k, v in report.items() if k != "auth_expired_domains"}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
