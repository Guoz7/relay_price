"""Read-only refresh of public New API endpoints for every seeded station.

Only two public GET requests per station: `/api/status` and `/api/pricing`.
No login, no keys, no challenge solving. Stations that block or fail keep their
previous snapshot, which the site then labels as stale.

Usage:
  python tools/refresh.py seed-from-hub          # add domains from priceai-research relay-hub DB
  python tools/refresh.py fetch                  # refresh all seeds (concurrent)
  python tools/refresh.py fetch --only a.com b.com
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import http.cookiejar
import json
import sqlite3
import ssl
import sys
import time
import urllib.error
from urllib.parse import urlsplit
import urllib.request
import zlib
import contextlib
import os
from concurrent.futures import Future, ThreadPoolExecutor, as_completed
from concurrent.futures import TimeoutError as FuturesTimeout
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
import adapters  # noqa: E402
import l0_probe_policy  # noqa: E402

DATA = ROOT / "data"
RAW = DATA / "raw"
SEEDS = ROOT / "seeds.txt"
STATE = DATA / "stations-state.json"
RUNS = DATA / "fetch-runs"
ENDPOINTS = DATA / "endpoints.json"  # domain -> pricing URL when it is not https://<domain>/api/pricing
AUTH_TARGETS = DATA / "auth-targets.local.json"  # local-only (.gitignored) authenticated targets (never committed)
HUB_DB = ROOT.parent / "priceai-research" / "data" / "relay-hub.sqlite3"
CONFIG = ROOT / "config.json"

MAX_BYTES = 12_000_000
_OPENER_LOCK = __import__("threading").Lock()
_SSL_CTX: ssl.SSLContext | None = None
_OPENER: urllib.request.OpenerDirector | None = None


def _get_opener() -> urllib.request.OpenerDirector:
    global _SSL_CTX, _OPENER
    if _OPENER is None:
        with _OPENER_LOCK:
            if _OPENER is None:
                _SSL_CTX = ssl.create_default_context()
                _OPENER = urllib.request.build_opener(urllib.request.HTTPSHandler(context=_SSL_CTX))
    return _OPENER


@contextlib.contextmanager
def nowait_pool(workers: int):
    """Thread pool that never blocks on exit: hung sockets (e.g. stuck DNS) must not hang the whole refresh."""
    ex = ThreadPoolExecutor(max_workers=workers)
    try:
        yield ex
    finally:
        ex.shutdown(wait=False, cancel_futures=True)


def safe_completed(futs: dict, overall: float):
    """as_completed() with an overall deadline; unfinished jobs are reported as failed instead of waited on."""
    try:
        for f in as_completed(futs, timeout=overall):
            yield f
    except FuturesTimeout:
        for f in list(futs):
            if not f.done():
                ff: Future = Future()
                ff.set_exception(TimeoutError("整体时限内未完成"))
                futs[ff] = futs[f]
                yield ff


def load_config() -> dict[str, Any]:
    return json.loads(CONFIG.read_text(encoding="utf-8"))


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def norm_domain(s: str) -> str:
    s = s.strip().lower()
    if not s or s.startswith("#"):
        return ""
    for p in ("https://", "http://"):
        if s.startswith(p):
            s = s[len(p):]
    s = s.split("/")[0].split("?")[0].split("#")[0].split(":")[0]
    if s.startswith("www."):
        s = s[4:]
    return s


def read_seeds() -> list[str]:
    if not SEEDS.exists():
        return []
    out, seen = [], set()
    for line in SEEDS.read_text(encoding="utf-8").splitlines():
        d = norm_domain(line.split("#", 1)[0])
        if d and d not in seen:
            seen.add(d)
            out.append(d)
    return out


def cmd_seed_from_hub(args: argparse.Namespace) -> None:
    if not HUB_DB.exists():
        sys.exit(f"relay-hub DB not found: {HUB_DB}")
    con = sqlite3.connect(f"file:{HUB_DB.as_posix()}?mode=ro", uri=True)
    tiers = tuple(args.tiers)
    q = f"SELECT domain FROM stations WHERE verification_tier IN ({','.join('?' * len(tiers))}) ORDER BY domain"
    hub = [norm_domain(r[0]) for r in con.execute(q, tiers)]
    con.close()
    existing = read_seeds()
    extra = [d for d in hub if d and d not in set(existing)]
    lines = SEEDS.read_text(encoding="utf-8").splitlines() if SEEDS.exists() else [
        "# 每行一个站点域名；# 后为注释。refresh.py fetch 会只读拉取 /api/status 与 /api/pricing。",
    ]
    if extra:
        lines.append(f"# --- seed-from-hub {now_iso()} tiers={','.join(tiers)} ---")
        lines.extend(extra)
    SEEDS.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"seeds: {len(existing)} existing + {len(extra)} new from hub = {len(existing) + len(extra)}")


def _get(url: str, ua: str, timeout: float, extra_headers: dict[str, str] | None = None) -> tuple[int | None, bytes, str | None]:
    hdrs = {"User-Agent": ua, "Accept": "application/json"}
    if extra_headers:
        hdrs.update(extra_headers)
    req = urllib.request.Request(url, headers=hdrs)
    opener = _get_opener()
    try:
        deadline = time.time() + timeout * 4  # hard cap for slow-drip responses
        with opener.open(req, timeout=timeout) as r:
            chunks, size = [], 0
            while True:
                if time.time() > deadline:
                    return r.status, b"", "下载超时"
                b = r.read(65536)
                if not b:
                    break
                chunks.append(b)
                size += len(b)
                if size > MAX_BYTES:
                    return r.status, b"", "响应过大"
            return r.status, b"".join(chunks), None
    except urllib.error.HTTPError as e:
        try:
            body = e.read(65536) or b""
        except Exception:  # noqa: BLE001
            body = b""
        return e.code, body, f"HTTP {e.code}"
    except Exception as e:  # noqa: BLE001
        reason = getattr(e, "reason", None)
        if isinstance(reason, BaseException):
            return None, b"", "URLError:" + type(reason).__name__
        return None, b"", type(e).__name__


def _json(body: bytes) -> Any:
    try:
        return json.loads(body.decode("utf-8", errors="replace"))
    except Exception:  # noqa: BLE001
        return None


def _classify_l0_outcome(
    status_code: int | None,
    body_bytes: bytes | None,
    err_str: str | None,
) -> tuple[str, bool]:
    """Semantically classify an HTTP probe outcome via `l0_probe_policy.classify_http_probe`.

    Returns `(probe_status, waf_blocked)` where `probe_status` is one of:
      `"alive" | "waf_blocked" | "auth_required" | "down" | "timeout"`.
    """
    err_low = str(err_str or "").strip().lower()
    if err_low == "waf_blocked":
        return "waf_blocked", True

    if isinstance(body_bytes, (bytes, bytearray)):
        body_snippet = body_bytes[:4096].decode("utf-8", errors="replace")
    else:
        body_snippet = str(body_bytes or "")[:4096]

    is_timeout = (
        "timeout" in err_low
        or "timed out" in err_low
        or "超时" in err_low
    )

    cls = l0_probe_policy.classify_http_probe(
        "GET",
        int(status_code or 0),
        body_snippet if body_snippet else str(err_str or ""),
    )

    if cls.category == "waf_blocked":
        return "waf_blocked", True
    if cls.category == "login_redirect":
        return "auth_required", False
    if cls.category == "alive_protocol":
        if status_code in (401, 403):
            return "auth_required", False
        return "alive", False
    if cls.category == "down_or_gateway_error":
        return ("timeout", False) if is_timeout else ("down", False)

    if is_timeout:
        return "timeout", False
    if status_code == 401:
        return "auth_required", False
    if status_code is not None and 200 <= status_code < 300:
        return "alive", False
    return "down", False


def load_endpoints() -> dict[str, str]:
    return json.loads(ENDPOINTS.read_text(encoding="utf-8")) if ENDPOINTS.exists() else {}


def load_auth_targets() -> dict[str, dict[str, Any]]:
    """Optional secret-free-at-rest auth config (local gitignored file or RELAY_AUTH_TARGETS_JSON env var).

    Format: {domain: {access_token, user_id?, cookie?, pricing_url?, real_topup_cny_per_usd?}}
    Credentials are sent in HTTP headers only and NEVER written into snapshots, logs or dist/.
    """
    raw = os.environ.get("RELAY_AUTH_TARGETS_JSON", "").strip()
    doc: Any = None
    if raw:
        try:
            doc = json.loads(raw)
        except ValueError:
            doc = None
    elif AUTH_TARGETS.exists():
        try:
            doc = json.loads(AUTH_TARGETS.read_text(encoding="utf-8"))
        except ValueError:
            doc = None
    if not isinstance(doc, dict):
        return {}
    return {norm_domain(k): v for k, v in doc.items() if norm_domain(k) and isinstance(v, dict)}


def select_hot_domains(domains: list[str], state: dict[str, Any], top_n: int) -> list[str]:
    """Pick the top N active stations for fast hourly refresh (recently healthy & earliest-seeded first)."""
    if top_n <= 0 or top_n >= len(domains):
        return domains
    seed_pos = {d: i for i, d in enumerate(domains)}

    def rank(d: str) -> tuple:
        st = state.get(d) or {}
        fails = int(st.get("consecutive_failures") or 0)
        has_ok = 0 if st.get("last_success_at") else 1
        return (has_ok, 0 if fails == 0 else (1 if fails < 3 else 2), seed_pos.get(d, 999999))

    return sorted(domains, key=rank)[:top_n]


_GENERIC_SITE_NAMES = frozenset({
    "sub2api", "new api", "new-api", "newapi", "one api", "one-api", "oneapi",
    "one hub", "one-hub", "onehub", "done hub", "done-hub", "donehub",
    "voapi", "rix api", "rix-api", "rixapi", "veloera", "api", "ai",
})


def _sub2api_status(origin: str, ua: str, timeout: float) -> dict[str, Any] | None:
    """Read-only fetch of Sub2API `/api/v1/settings/public` mapped to slim status keys."""
    code, body, _ = _get(f"{origin}/api/v1/settings/public", ua, timeout)
    if code != 200 or not body:
        return None
    j = _json(body)
    if not (isinstance(j, dict) and j.get("code") == 0 and isinstance(j.get("data"), dict)):
        return None
    d = j["data"]
    out: dict[str, Any] = {}
    for nk in ("site_name", "site_title", "brand_name"):
        sn = str(d.get(nk) or "").strip()[:40]
        if sn and sn.lower() not in _GENERIC_SITE_NAMES:
            out["system_name"] = sn
            break
    if d.get("version"):
        out["version"] = str(d["version"])[:40]
    for src_k, dst_k in (("email_verify_enabled", "email_verification"), ("turnstile_enabled", "turnstile_check"),
                         ("github_oauth_enabled", "github_oauth"), ("linuxdo_oauth_enabled", "linuxdo_oauth"),
                         ("register_enabled", "register_enabled")):
        if src_k in d and isinstance(d[src_k], bool):
            out[dst_k] = d[src_k]
    return out


_GATEWAY_ERR_RE = __import__("re").compile(
    r"api_key|apikey|api\s*key|api\s*token|invalid_api_key|API_KEY_REQUIRED|Invalid token|Token is missing|No API key|"
    r"AUTH_MISSING|auth_error|unauthorized|无效的令牌|缺少.*(?:令牌|密钥|token|key)|API\s*密钥|未授权|"
    r"new_api_error|rix_api_error|one_api_error|authentication_error",
    __import__("re").I,
)


def _detect_v1_system(body_str: str, default: str = "api-gateway") -> str:
    low = body_str.lower()
    if "new_api_error" in low:
        return "new-api"
    if "rix_api_error" in low:
        return "rix-api"
    if "api_key_required" in low:
        return "sub2api"
    return default


def verify_gateway(
    domain: str,
    ua: str,
    timeout: float,
    first_res: dict[str, Any] | None = None,
    extra_hosts: list[str] | None = None,
    dead_hosts: set[str] | None = None,
) -> dict[str, Any] | None:
    """Confirm whether a non-priced domain is a real live AI API relay (for Stage 0 archive)."""
    first_res = first_res or {}
    pr_code = first_res.get("pricing_http")
    st_code = first_res.get("status_http")
    st_obj = first_res.get("status")
    first_waf = bool(first_res.get("waf_blocked"))
    waf_fallback: dict[str, Any] | None = None
    if pr_code in (401, 403):
        is_waf_pr = first_waf or (pr_code == 403 and first_res.get("pricing_error") == "waf_blocked")
        if isinstance(st_obj, dict) and any(k in st_obj for k in ("system_name", "version", "quota_per_unit", "price")):
            return {
                "system": "new-api",
                "gateway_url": f"https://{domain}",
                "http_status": pr_code,
                "site_name": str(st_obj.get("system_name") or "")[:40] or None,
                "probe_status": "waf_blocked" if is_waf_pr else "auth_required",
                "waf_blocked": is_waf_pr,
            }
        fallback_waf = first_waf or pr_code == 403
        waf_fallback = {
            "system": "waf-or-closed",
            "gateway_url": f"https://{domain}",
            "http_status": pr_code,
            "site_name": None,
            "probe_status": "waf_blocked" if fallback_waf else "auth_required",
            "waf_blocked": fallback_waf,
        }
    if st_code == 200 and isinstance(st_obj, dict) and any(k in st_obj for k in ("system_name", "version", "quota_per_unit", "price")):
        return {
            "system": "new-api",
            "gateway_url": f"https://{domain}",
            "http_status": pr_code or 404,
            "site_name": str(st_obj.get("system_name") or "")[:40] or None,
            "probe_status": "waf_blocked" if first_waf else "alive",
            "waf_blocked": first_waf,
        }
    dead: set[str] = {h.lower() for h in (dead_hosts or ()) if h}
    if st_code is None and pr_code is None and (first_res.get("status_error") or first_res.get("pricing_error")):
        dead.add(domain.lower())
    t_gw = min(float(timeout), 4.0)
    hosts = list(dict.fromkeys([*(extra_hosts or [])[:3], domain, f"api.{domain}"]))
    for h in hosts:
        if not h or h.lower() in dead:
            continue
        sc, sb, s_err = _get(f"https://{h}/api/v1/settings/public", ua, t_gw)
        if sc is None:
            dead.add(h.lower())
            continue
        if sc == 200 and sb:
            sj = _json(sb)
            if isinstance(sj, dict) and sj.get("code") == 0 and isinstance(sj.get("data"), dict):
                sn = str(sj["data"].get("site_name") or "").strip()[:40]
                return {
                    "system": "sub2api",
                    "gateway_url": f"https://{h}",
                    "http_status": 404 if pr_code in (None, 404) else pr_code,
                    "site_name": sn if sn and sn.lower() not in _GENERIC_SITE_NAMES else None,
                    "probe_status": "alive",
                    "waf_blocked": False,
                }
        mc, mb, m_err = _get(f"https://{h}/v1/models", ua, t_gw)
        if mc in (200, 400, 401, 403) and mb:
            bs = mb[:1000].decode("utf-8", errors="replace")
            mj = _json(mb)
            if isinstance(mj, dict) and (_GATEWAY_ERR_RE.search(bs) or (mc == 200 and isinstance(mj.get("data"), list))):
                m_status, m_waf = _classify_l0_outcome(mc, mb, m_err)
                return {
                    "system": _detect_v1_system(bs),
                    "gateway_url": f"https://{h}",
                    "http_status": mc,
                    "site_name": None,
                    "probe_status": m_status,
                    "waf_blocked": m_waf,
                }
        if waf_fallback is not None and not waf_fallback.get("waf_blocked"):
            _, sc_waf = _classify_l0_outcome(sc, sb, s_err)
            _, mc_waf = _classify_l0_outcome(mc, mb, m_err)
            if sc_waf or mc_waf:
                waf_fallback["waf_blocked"] = True
                waf_fallback["probe_status"] = "waf_blocked"
    return waf_fallback


def _session_fetch_pricing(
    origin: str,
    pricing_url: str,
    ua: str,
    timeout: float,
    username: str,
    password: str,
) -> tuple[int | None, bytes, str | None]:
    """Login with an observer-only account, fetch pricing, and logout in finally (zero session buildup)."""
    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=_SSL_CTX),
        urllib.request.HTTPCookieProcessor(cj),
    )
    base_hdrs = {
        "User-Agent": ua,
        "Accept": "application/json, text/plain, */*",
        "Origin": origin,
        "Referer": f"{origin}/",
    }
    auth_hdrs: dict[str, str] = {}
    logged_in = False
    try:
        lreq = urllib.request.Request(
            f"{origin}/api/user/login",
            data=json.dumps({"username": username, "password": password}).encode("utf-8"),
            headers={**base_hdrs, "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with opener.open(lreq, timeout=timeout) as r:
                lj = _json(r.read(65536))
        except urllib.error.HTTPError as e:
            return e.code, e.read(65536), f"login HTTP {e.code}"
        except Exception as e:  # noqa: BLE001
            return None, b"", f"login {type(e).__name__}"
        if not (isinstance(lj, dict) and lj.get("success")):
            return 401, b"", "login failed"
        logged_in = True
        ldata = lj.get("data") if isinstance(lj.get("data"), dict) else {}
        uobj = ldata.get("user") if isinstance(ldata.get("user"), dict) else ldata
        uid = uobj.get("id")
        jwt = str(ldata.get("access_token") or ldata.get("token") or "").strip()
        if uid is not None:
            auth_hdrs["New-Api-User"] = str(uid)
        if jwt:
            auth_hdrs["Authorization"] = jwt if jwt.lower().startswith("bearer ") else f"Bearer {jwt}"
        preq = urllib.request.Request(pricing_url, headers={**base_hdrs, **auth_hdrs})
        try:
            with opener.open(preq, timeout=timeout) as r:
                return r.status, r.read(16 * 1024 * 1024), None
        except urllib.error.HTTPError as e:
            body = b""
            try:
                body = e.read(65536)
            except Exception:  # noqa: BLE001
                pass
            return e.code, body, f"HTTP {e.code}"
        except Exception as e:  # noqa: BLE001
            return None, b"", type(e).__name__
    finally:
        if logged_in:
            lout_to = min(timeout, 4.0)
            for method in ("POST", "GET"):
                try:
                    req = urllib.request.Request(
                        f"{origin}/api/user/logout",
                        data=(b"{}" if method == "POST" else None),
                        headers={**base_hdrs, **auth_hdrs, **({"Content-Type": "application/json"} if method == "POST" else {})},
                        method=method,
                    )
                    with opener.open(req, timeout=lout_to) as r:
                        r.read(1024)
                    break
                except urllib.error.HTTPError as e:
                    if e.code not in (404, 405):
                        break
                except Exception:  # noqa: BLE001
                    break


def _sub2api_obtain_jwt(origin: str, ua: str, timeout: float, auth: dict[str, Any]) -> str | None:
    """Refresh or login on Sub2API (`/api/v1/auth/refresh` -> `/api/v1/auth/login`) returning a fresh Bearer JWT."""
    opener = _get_opener()
    base_hdrs = {
        "User-Agent": ua,
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Origin": origin,
        "Referer": f"{origin}/",
    }

    def _post(path: str, payload: dict[str, Any]) -> str | None:
        req = urllib.request.Request(
            f"{origin}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers=base_hdrs,
            method="POST",
        )
        try:
            with opener.open(req, timeout=timeout) as r:
                j = _json(r.read(65536))
        except Exception:  # noqa: BLE001
            return None
        if not isinstance(j, dict):
            return None
        d = j.get("data") if isinstance(j.get("data"), dict) else j
        tok = str(d.get("access_token") or d.get("token") or "").strip()
        return tok or None

    rt = str(auth.get("refresh_token") or "").strip()
    if rt:
        tok = _post("/api/v1/auth/refresh", {"refresh_token": rt})
        if tok:
            return tok
    email = str(auth.get("email") or auth.get("username") or "").strip()
    pwd = str(auth.get("password") or "").strip()
    if email and pwd:
        return _post("/api/v1/auth/login", {"email": email, "password": pwd})
    return None


def _sub2api_session_fetch_pricing(
    origin: str,
    pricing_url: str,
    ua: str,
    timeout: float,
    auth: dict[str, Any],
    extra: dict[str, str],
) -> tuple[int | None, bytes, str | None]:
    tok = _sub2api_obtain_jwt(origin, ua, timeout, auth)
    if not tok:
        return 401, b"", "sub2api auth failed"
    hdrs = {**extra, "Authorization": tok if tok.lower().startswith("bearer ") else f"Bearer {tok}"}
    return _get(pricing_url, ua, timeout, hdrs)


def fetch_one(
    domain: str,
    ua: str,
    timeout: float,
    pricing_url: str | None = None,
    auth: dict[str, Any] | None = None,
    prev_gateway_url: str | None = None,
    *, known_priced: bool = False,
) -> dict[str, Any]:
    auth = auth or {}
    default_url = f"https://{domain}/api/pricing"
    pricing_url = auth.get("pricing_url") or pricing_url or default_url
    sp = urlsplit(pricing_url)
    origin = f"{sp.scheme}://{sp.netloc}"
    extra: dict[str, str] = {}
    if auth.get("access_token"):
        tok = str(auth["access_token"]).strip()
        extra["Authorization"] = tok if tok.lower().startswith("bearer ") else f"Bearer {tok}"
    if auth.get("user_id") is not None and str(auth["user_id"]).strip():
        extra["New-Api-User"] = str(auth["user_id"]).strip()
    if auth.get("cookie"):
        extra["Cookie"] = str(auth["cookie"]).strip()
    is_sub2_auth = str(auth.get("system") or "").lower() == "sub2api" or "/api/v1/" in pricing_url
    has_login = bool(str(auth.get("username") or "").strip() and str(auth.get("password") or "").strip())
    has_sub2_login = bool(
        str(auth.get("refresh_token") or "").strip()
        or (str(auth.get("email") or auth.get("username") or "").strip() and str(auth.get("password") or "").strip())
    )
    t0 = time.time()
    st_code, st_body, st_err = _get(f"{origin}/api/status", ua, timeout)
    st_probe_status, st_waf_blocked = _classify_l0_outcome(st_code, st_body, st_err)
    status = None
    sj = _json(st_body) if st_body else None
    if isinstance(sj, dict):
        status = sj.get("data") if isinstance(sj.get("data"), dict) else sj
    pricing_fetched = False
    if st_waf_blocked and not auth and not prev_gateway_url:
        pr_code, pr_body, pr_err = st_code, b"", "waf_blocked"
    elif st_code is None and known_priced and not auth:
        # Public status and pricing are independent. A transport failure on the
        # former does not prove the pricing endpoint is unavailable.
        pricing_fetched = True
        pr_code, pr_body, pr_err = _get(pricing_url, ua, timeout)
    elif st_code is None and not auth and not prev_gateway_url and ((st_err or "").startswith("URLError:") or st_err in ("URLError", "TimeoutError", "SSLError", "SSLCertVerificationError", "ConnectionRefusedError", "OSError")):
        pr_code, pr_body, pr_err = None, b"", st_err
    elif is_sub2_auth:
        pricing_fetched = True
        if extra:
            pr_code, pr_body, pr_err = _get(pricing_url, ua, timeout, extra)
            if pr_code == 401 and has_sub2_login:
                pr_code, pr_body, pr_err = _sub2api_session_fetch_pricing(origin, pricing_url, ua, timeout, auth, extra)
        elif has_sub2_login:
            pr_code, pr_body, pr_err = _sub2api_session_fetch_pricing(origin, pricing_url, ua, timeout, auth, extra)
        else:
            pr_code, pr_body, pr_err = _get(pricing_url, ua, timeout)
    elif not extra and has_login:
        pricing_fetched = True
        pr_code, pr_body, pr_err = _session_fetch_pricing(
            origin, pricing_url, ua, timeout, str(auth["username"]), str(auth["password"])
        )
    else:
        pricing_fetched = True
        pr_code, pr_body, pr_err = _get(pricing_url, ua, timeout, extra) if extra else _get(pricing_url, ua, timeout)
        if pr_code == 401 and has_login:
            pr_code, pr_body, pr_err = _session_fetch_pricing(
                origin, pricing_url, ua, timeout, str(auth["username"]), str(auth["password"])
            )
    pricing = None
    system = None
    pj = _json(pr_body) if pr_body else None
    ad = adapters.adapt(pj) if pj is not None else None
    if ad is None and pricing_fetched and (
        is_sub2_auth
        or (
            pricing_url == default_url
            and (
                pr_code in (None, 404)
                or (
                    pr_code == 200
                    and (
                        pj is None
                        or (
                            isinstance(pj, dict)
                            and (not isinstance(pj.get("data"), list) or not pj.get("data"))
                        )
                    )
                )
                or prev_gateway_url is not None
            )
        )
    ):
        cand_origins = [origin]
        safe_gw = _safe_public_url(prev_gateway_url)
        if safe_gw:
            gsp = urlsplit(safe_gw)
            gorig = f"{gsp.scheme}://{gsp.netloc}"
            if gorig not in cand_origins:
                cand_origins.append(gorig)
        for cand_orig in cand_origins:
            for ep_path in ("/api/public/pricing", "/api/v1/model-plaza", "/api/v1/pricing/models", "/api/v1/channels/available", "/api/ratio_config", "/api/available_model", "/api/pricing_new"):
                cand_url = f"{cand_orig}{ep_path}"
                if cand_url == pricing_url:
                    continue
                pc2, pb2, pe2 = _get(cand_url, ua, timeout, extra) if extra else _get(cand_url, ua, timeout)
                if pc2 == 401 and (has_sub2_login or is_sub2_auth):
                    pc2, pb2, pe2 = _sub2api_session_fetch_pricing(cand_orig, cand_url, ua, timeout, auth, extra)
                pj2 = _json(pb2) if pb2 else None
                ad2 = adapters.adapt(pj2) if pj2 is not None else None
                if ad2 is not None:
                    ad = ad2
                    pr_code, pr_body, pr_err = pc2, pb2, pe2
                    pricing_url = cand_url
                    origin = cand_orig
                    break
            if ad is not None:
                break
    if ad is not None:
        pricing, st_override, system = ad
        if system == "sub2api" and not status:
            status = _sub2api_status(origin, ua, timeout) or status
        if st_override:
            status = {**(status or {}), **st_override}
        real_topup = auth.get("real_topup_cny_per_usd")
        if isinstance(real_topup, (int, float)) and not isinstance(real_topup, bool) and 0.05 <= real_topup <= 20.0:
            status = {**(status or {}), "price": float(real_topup), "verified_topup_cny": True}
    elif pr_code == 200 and not pr_err:
        if pj is None:
            pr_err = "非 JSON 响应"  # usually an HTML page (SPA fallback) served on /api/pricing
        elif isinstance(pj, dict) and pj.get("data") in ([], {}):
            pr_err = "价格表为空"
        else:
            code = pj.get("code") if isinstance(pj, dict) else None
            msg = " ".join(str(pj.get(k) or "") for k in ("message", "msg", "error", "detail")).lower() if isinstance(pj, dict) else ""
            if isinstance(pj, dict) and (
                code in (401, 403, 1001)
                or pj.get("success") is False
                or any(k in msg for k in ("login", "auth", "api key", "apikey", "unauthorized", "认证失败", "校验未通过", "过期", "login expired"))
            ):
                pr_err = "鉴权/错误 JSON"
            elif isinstance(pj, dict) and (
                "project" in pj
                or "features" in pj
                or str(pj.get("status") or "").lower() in ("maintenance", "error", "down")
                or ("data" in pj and isinstance(pj["data"], dict) and any(k in pj["data"] for k in ("subscription_plans", "enable_epay_topup")))
            ):
                pr_err = "非价格 JSON（维护/站点信息/设置）"
            else:
                pr_err = "未支持的价格格式"
    if pricing_fetched:
        pr_probe_status, pr_waf_blocked = _classify_l0_outcome(pr_code, pr_body, pr_err)
        if pr_waf_blocked:
            probe_status, waf_blocked = "waf_blocked", True
        elif pr_probe_status in ("alive", "auth_required", "timeout"):
            probe_status, waf_blocked = pr_probe_status, False
        elif st_probe_status == "alive" and pr_code in (404, 405):
            probe_status, waf_blocked = "alive", False
        else:
            probe_status, waf_blocked = pr_probe_status, pr_waf_blocked
    else:
        probe_status, waf_blocked = st_probe_status, st_waf_blocked
    return {
        "domain": domain,
        "fetched_at": now_iso(),
        "elapsed_ms": int((time.time() - t0) * 1000),
        "status_sha256": receipt(st_body),
        "pricing_sha256": receipt(pr_body),
        "status_http": st_code,
        "pricing_http": pr_code,
        "status_error": st_err,
        "pricing_error": pr_err,
        "status": status,
        "pricing": pricing,
        "system": system,
        "pricing_url": pricing_url,
        "probe_status": probe_status,
        "waf_blocked": waf_blocked,
    }


def receipt(body: bytes | None) -> str | None:
    """First 16 hex chars of SHA-256 over the raw HTTP response bytes (tamper-evident content receipt)."""
    return hashlib.sha256(body).hexdigest()[:16] if body else None


def _flag(v: Any) -> bool | None:
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)) and v in (0, 1):
        return bool(v)
    if isinstance(v, str) and v.strip().lower() in ("true", "false", "1", "0"):
        return v.strip().lower() in ("true", "1")
    return None


def _first_flag(status: dict[str, Any], keys: tuple[str, ...]) -> bool | None:
    """True if any present key is truthy, False if keys are present but all false, None when none is published."""
    vals = [f for f in (_flag(status.get(k)) for k in keys if k in status) if f is not None]
    return any(vals) if vals else None


def _int_or_none(v: Any) -> int | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)) and float(v).is_integer():
        return int(v)
    if isinstance(v, str) and v.strip().lstrip("-").isdigit():
        return int(v.strip())
    return None


def _sidebar_playground(raw: Any) -> bool | None:
    """SidebarModulesAdmin (dict or JSON string): chat section enabled with a playground / chat module switched on."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return None
    chat = raw.get("chat") if isinstance(raw, dict) else None
    if not isinstance(chat, dict):
        return None
    if _flag(chat.get("enabled")) is False:
        return False
    vals = [f for f in (_flag(chat.get(k)) for k in ("playground", "chat") if k in chat) if f is not None]
    return any(vals) if vals else None


def _pay_methods(v: Any) -> int | None:
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except ValueError:
            return None
    if isinstance(v, (list, dict)):
        return len(v)
    return _int_or_none(v)


def _safe_public_url(raw: Any, cap: int = 200) -> str | None:
    s = str(raw or "").strip()
    if not s or "{" in s or "}" in s or any(ch.isspace() for ch in s):
        return None
    try:
        p = urlsplit(s)
    except ValueError:
        return None
    if p.scheme.lower() not in ("http", "https") or not p.hostname or "." not in p.hostname:
        return None
    h = p.hostname.lower()
    if h in ("localhost", "0.0.0.0", "127.0.0.1") or h.startswith(("127.", "10.", "192.168.", "172.16.")):
        return None
    return s[:cap]


def _pos_num(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    try:
        x = float(v)
        return round(x, 6) if x > 0 else None
    except (TypeError, ValueError):
        return None


def _extract_payment_methods(st: dict[str, Any], pay_online: bool | None) -> list[str]:
    re_ = __import__("re")
    methods: list[str] = []

    def _add(m: str) -> None:
        if m not in methods:
            methods.append(m)

    if _flag(st.get("AlipayFaceToFaceEnabled")) is True:
        _add("alipay")
    if _flag(st.get("SuixingpayEnabled")) is True:
        _add("suixingpay")
    if _flag(st.get("BuiltinMoneroPaymentEnabled")) is True:
        _add("monero")
    if _flag(st.get("enable_stripe_topup")) is True or _flag(st.get("stripe_enabled")) is True:
        _add("stripe")
    if _pos_num(st.get("customUsdtRate")) is not None:
        _add("usdt")
    if _pos_num(st.get("customPayPalUsdRate")) is not None or _pos_num(st.get("PayPalMinimumFee")) is not None:
        _add("paypal")

    raw_pm = st.get("CustomAvailablePayMethods")
    if isinstance(raw_pm, str):
        try:
            raw_pm = json.loads(raw_pm)
        except ValueError:
            raw_pm = None
    tokens: list[str] = []
    if isinstance(raw_pm, dict):
        for k, v in raw_pm.items():
            if v is not False:
                tokens.append(f"{k} {v}")
    elif isinstance(raw_pm, list):
        for it in raw_pm[:20]:
            tokens.append(str(it))
    joined = " ".join(tokens).lower()
    if joined:
        if re_.search(r"alipay|zfb|支付宝", joined):
            _add("alipay")
        if re_.search(r"wxpay|wechat|wx|微信", joined):
            _add("wechat_pay")
        if "stripe" in joined:
            _add("stripe")
        if re_.search(r"usdt|trc|erc|crypto|monero|xmr", joined):
            _add("usdt")
        if "paypal" in joined:
            _add("paypal")
    if pay_online and not methods:
        _add("online")
    return methods[:10]


def _slim_status(status: dict[str, Any] | None) -> dict[str, Any] | None:
    """Small, secret-free subset of /api/status, normalized across New API (snake_case) and One/Done-Hub (PascalCase)."""
    if not isinstance(status, dict):
        return None
    re_ = __import__("re")
    html_mod = __import__("html")
    keep = (
        "system_name", "price", "usd_exchange_rate", "quota_per_unit", "quota_display_type",
        "display_in_currency", "custom_currency_symbol", "custom_currency_exchange_rate",
        "model_plaza_quota_display", "version",
        "linuxdo_oauth", "github_oauth", "telegram_oauth", "email_verification", "turnstile_check",
        "top_up_link", "server_address", "docs_link",
        # public site settings (read-only, never user/admin secrets)
        "enable_online_topup", "enable_stripe_topup", "stripe_enabled",
        "AlipayFaceToFaceEnabled", "customUsdtRate", "customPayPalUsdRate", "payment_enabled",
        "min_topup", "quota_for_new_user", "aff_enabled", "wechat_login", "oidc_enabled",
        "uptime_kuma", "uptime_kuma_enabled",
    )
    out = {k: status.get(k) for k in keep if k in status and not isinstance(status.get(k), (dict, list))}
    chats = status.get("chats")
    if isinstance(chats, list):  # keep client names only; drop link templates that may embed {key}/{address}
        names = [str(k)[:40] for c in chats if isinstance(c, dict) for k in c.keys()]
        if names:
            out["chats"] = names[:12]
    ck = _first_flag(status, ("checkin_enabled", "CheckinEnabled", "enable_checkin"))
    if ck is not None:
        out["checkin_enabled"] = ck
    cq = status.get("CheckinQuota", status.get("checkin_quota"))
    if isinstance(cq, (int, float)) and not isinstance(cq, bool) and cq >= 0:
        out["checkin_quota"] = cq
    pg = [f for f in (_first_flag(status, ("demo_site_enabled", "GuestChatPageEnabled")),
                      _sidebar_playground(status.get("SidebarModulesAdmin"))) if f is not None]
    if pg:
        out["web_playground"] = any(pg)
    tl = _int_or_none(status.get("linuxdo_minimum_trust_level"))
    if _flag(status.get("linuxdo_oauth")) is True and tl is not None and tl >= 0:
        out["linuxdo_min_tl"] = tl
    for key, aliases in (("discord_oauth", ("discord_oauth",)), ("enable_drawing", ("enable_drawing",)),
                         ("enable_task", ("enable_task",))):
        f = _first_flag(status, aliases)
        if f is not None:
            out[key] = f
    pay = _first_flag(status, ("enable_online_topup", "EnableOnlineTopUp", "AlipayFaceToFaceEnabled"))
    methods = _pay_methods(status.get("CustomAvailablePayMethods")) if "CustomAvailablePayMethods" in status else None
    if methods is not None:
        pay = bool(pay) or methods > 0
    if pay is not None:
        out["pay_online"] = pay

    # P0 enrichment scalars & normalized summaries (absent stays absent, zero secrets)
    for dst_k, aliases in (
        ("register_enabled", ("register_enabled", "RegisterEnabled", "password_register_enabled", "PasswordRegisterEnabled")),
        ("self_use_mode_enabled", ("self_use_mode_enabled",)),
        ("demo_site_enabled", ("demo_site_enabled",)),
        ("mainland_ip_block", ("MainlandIPBlock", "mainland_ip_block")),
        ("quota_expire_enabled", ("QuotaExpireEnabled", "quota_expire_enabled")),
        ("transfer_enabled", ("TransferEnabled", "transfer_enabled")),
        ("unsubscribe_enabled", ("UnsubscribeEnabled", "unsubscribe_enabled")),
        ("token_fallback_enabled", ("TokenFallbackGroupEnabled",)),
        ("log_model_mapping_visible", ("UserLogModelMappingVisibleEnabled",)),
        ("log_error_visible", ("UserLogDownstreamErrorVisibleEnabled",)),
    ):
        fv = _first_flag(status, aliases)
        if fv is not None:
            out[dst_k] = fv

    st_ts = _int_or_none(status.get("start_time"))
    if st_ts is not None and 1_500_000_000 <= st_ts <= 2_200_000_000:
        out["start_time"] = st_ts

    for dst_k, raw_v in (
        ("quota_expire_days", status.get("QuotaExpireDays")),
        ("log_max_range_days", status.get("log_max_range_days")),
    ):
        iv = _int_or_none(raw_v)
        if iv is not None and iv > 0:
            out[dst_k] = iv

    auto_g = status.get("AutoGroups")
    if isinstance(auto_g, list) and auto_g:
        out["auto_groups_enabled"] = True
    elif _flag(status.get("default_use_auto_group")) is True:
        out["auto_groups_enabled"] = True

    for dst_k, src_k in (
        ("stripe_unit_price", "stripe_unit_price"),
        ("stripe_fee_rate", "stripe_fee_rate"),
        ("custom_usdt_rate", "customUsdtRate"),
        ("custom_paypal_rate", "customPayPalUsdRate"),
    ):
        nv = _pos_num(status.get(src_k))
        if nv is not None:
            out[dst_k] = nv

    for dst_k, aliases in (
        ("status_page_url", ("StatusPageUrl", "status_page_url")),
        ("logo", ("logo",)),
        ("wechat_qrcode", ("wechat_qrcode",)),
    ):
        for ak in aliases:
            su = _safe_public_url(status.get(ak))
            if su:
                out[dst_k] = su
                break

    bot = str(status.get("telegram_bot_name") or status.get("TelegramBotName") or "").strip().lstrip("@")
    if bot and len(bot) <= 64 and not any(ch.isspace() for ch in bot):
        out["telegram_bot_name"] = bot

    footer_raw = status.get("footer_html")
    if isinstance(footer_raw, str) and footer_raw.strip():
        ft = re_.sub(r"<[^>]+>", " ", re_.sub(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>", " ", footer_raw, flags=re_.I | re_.S))
        ft = re_.sub(r"\s+", " ", html_mod.unescape(ft)).strip()
        if ft:
            out["footer_excerpt"] = ft[:160]

    pm_list = _extract_payment_methods(status, pay)
    if pm_list:
        out["payment_methods"] = pm_list

    api_info = status.get("api_info")
    if isinstance(api_info, list):
        routes: list[dict[str, str]] = []
        for it in api_info:
            if not isinstance(it, dict):
                continue
            u = _safe_public_url(it.get("url"))
            if not u:
                continue
            r_obj: dict[str, str] = {"url": u}
            rn = str(it.get("route") or "").strip()[:48]
            desc = str(it.get("description") or "").strip()[:100]
            if rn:
                r_obj["route"] = rn
            if desc:
                r_obj["desc"] = desc
            routes.append(r_obj)
            if len(routes) >= 6:
                break
        if routes:
            out["api_routes"] = routes

    ann = status.get("announcements")
    if isinstance(ann, list):
        def _clean_ann_txt(raw: Any, limit: int) -> str:
            s = str(raw or "")
            if not s:
                return ""
            s = html_mod.unescape(s)
            s = re_.sub(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>", " ", s, flags=re_.I | re_.S)
            s = re_.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
            s = re_.sub(r"<[^>]+>", " ", s)
            s = re_.sub(r"\b(?:sk-[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{12,})\b", "[已脱敏]", s)
            s = re_.sub(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", "[已脱敏]", s)
            s = re_.sub(r"https?://\S+", "", s, flags=re_.I)
            s = re_.sub(r"[#>*`~_]+", " ", s)
            s = re_.sub(r"\s+", " ", s).strip()
            return (s[: limit - 1].rstrip() + "…") if len(s) > limit else s

        dates: list[str] = []
        ann_items: list[tuple[str, dict[str, str]]] = []
        for it in ann:
            if not isinstance(it, dict):
                continue
            pd = str(it.get("publishDate") or it.get("publish_date") or it.get("date") or "").strip()
            m_dt = re_.match(r"^(20[2-3]\d-\d{2}-\d{2})(?:$|[^0-9])", pd)
            dt_s = m_dt.group(1) if m_dt else ""
            if dt_s:
                dates.append(dt_s)
            title = _clean_ann_txt(it.get("title") or "", 80)
            excerpt = _clean_ann_txt(it.get("content") or it.get("excerpt") or "", 180)
            if not title and not excerpt:
                continue
            kind = str(it.get("type") or "info").lower()
            if kind not in ("warning", "danger", "error", "success", "info", "ongoing"):
                kind = "info"
            ann_items.append((dt_s, {"date": dt_s, "title": title or excerpt[:48], "excerpt": excerpt, "type": kind}))
        if dates:
            out["last_announcement_at"] = max(dates)
        if ann_items:
            ann_items.sort(key=lambda pair: pair[0], reverse=True)
            out["announcements"] = [obj for _, obj in ann_items[:3]]

    faq = status.get("faq")
    if isinstance(faq, list) and faq:
        out["faq_count"] = len(faq)

    return out


def _fetch_one_with_gateway(
    domain: str,
    ua: str,
    timeout: float,
    pricing_url: str | None = None,
    auth: dict[str, Any] | None = None,
    prev_gateway_ok: bool = False,
    prev_gateway_url: str | None = None,
) -> dict[str, Any]:
    res = fetch_one(domain, ua, timeout, pricing_url, auth, prev_gateway_url=prev_gateway_url)
    if res.get("pricing") is None and res.get("pricing_http") not in (401, 403) and prev_gateway_ok:
        gw_host = urlsplit(str(prev_gateway_url or "")).hostname
        res["gateway"] = verify_gateway(domain, ua, timeout, first_res=res, extra_hosts=[gw_host] if gw_host else None)
    return res


def _parse_shard(spec: str | None) -> tuple[int, int] | None:
    if not spec:
        return None
    parts = str(spec).strip().split("/")
    if len(parts) != 2:
        raise ValueError(f"invalid --shard {spec!r}; expected I/N (e.g. 0/8)")
    idx, total = int(parts[0]), int(parts[1])
    if total < 1 or not (0 <= idx < total):
        raise ValueError(f"invalid --shard {spec!r}; require 0 <= I < N")
    return idx, total


def _select_shard_domains(domains: list[str], shard: tuple[int, int]) -> list[str]:
    idx, total = shard
    return [d for d in domains if int.from_bytes(hashlib.sha256(d.encode("utf-8")).digest()[:4], "big") % total == idx]


def cmd_fetch(args: argparse.Namespace) -> None:
    cfg = load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    domains = [norm_domain(d) for d in args.only] if args.only else read_seeds()
    domains = [d for d in domains if d]
    if not domains:
        sys.exit("no seeds; run seed-from-hub or edit seeds.txt")
    RAW.mkdir(parents=True, exist_ok=True)
    RUNS.mkdir(parents=True, exist_ok=True)
    state: dict[str, Any] = json.loads(STATE.read_text(encoding="utf-8")) if STATE.exists() else {}
    auth_targets = load_auth_targets()
    top_n = int(getattr(args, "top", 0) or 0)
    if not args.only and top_n > 0:
        hot = select_hot_domains(domains, state, top_n)
        for d in auth_targets:
            if d in domains and d not in hot:
                hot.append(d)
        domains = hot
    shard = _parse_shard(getattr(args, "shard", None))
    if shard is not None:
        domains = _select_shard_domains(domains, shard)
        print(f"shard {shard[0]}/{shard[1]}: selected {len(domains)} domains", flush=True)
    run_at = now_iso()
    ok = fail = 0
    log: list[dict[str, Any]] = []
    updated_domains: dict[str, Any] = {}
    written_raw: list[str] = []
    t0 = time.time()
    endpoints = load_endpoints()
    with nowait_pool(args.workers) as ex:
        futs = {
            ex.submit(
                _fetch_one_with_gateway,
                d, ua, args.timeout, endpoints.get(d), auth_targets.get(d),
                bool((state.get(d) or {}).get("last_gateway_ok")),
                (state.get(d) or {}).get("last_gateway_url"),
            ): d
            for d in domains
        }
        for i, fut in enumerate(safe_completed(futs, args.deadline), 1):
            d = futs[fut]
            try:
                res = fut.result()
            except Exception as e:  # noqa: BLE001
                res = {"domain": d, "fetched_at": now_iso(), "pricing": None, "pricing_error": type(e).__name__}
            st = state.setdefault(d, {})
            st["last_attempt_at"] = res["fetched_at"]
            st["last_status_http"] = res.get("status_http")
            st["last_pricing_http"] = res.get("pricing_http")
            st["status_sha256"] = res.get("status_sha256")
            st["pricing_sha256"] = res.get("pricing_sha256")
            if res.get("pricing") is not None:
                ok += 1
                st["last_success_at"] = res["fetched_at"]
                st["consecutive_failures"] = 0
                st["last_error"] = None
                st.pop("last_gateway_ok", None)
                pr_data = res["pricing"].get("data")
                if isinstance(pr_data, (list, dict)):
                    st["models_count"] = len(pr_data)
                if auth_targets.get(d):
                    st["auth_required"] = True
                else:
                    st.pop("auth_required", None)
                pu = str(res.get("pricing_url") or "")
                if pu:
                    psp = urlsplit(pu)
                    if psp.hostname and norm_domain(psp.hostname) != norm_domain(d):
                        st["last_gateway_url"] = f"{psp.scheme}://{psp.netloc}"
                snap = {
                    "domain": d,
                    "fetched_at": res["fetched_at"],
                    "run_at": run_at,
                    "status_sha256": res.get("status_sha256"),
                    "pricing_sha256": res.get("pricing_sha256"),
                    "status": _slim_status(res.get("status")),
                    "pricing": {k: res["pricing"].get(k) for k in ("data", "group_ratio", "usable_group") if k in res["pricing"]},
                    "system": res.get("system"),
                    "pricing_url": res.get("pricing_url"),
                }
                with gzip.open(RAW / f"{d}.json.gz", "wt", encoding="utf-8") as fh:
                    json.dump(snap, fh, ensure_ascii=False, separators=(",", ":"))
                written_raw.append(f"{d}.json.gz")
            else:
                fail += 1
                st["consecutive_failures"] = int(st.get("consecutive_failures") or 0) + 1
                st["last_error"] = res.get("pricing_error") or res.get("status_error") or "unknown"
                if res.get("pricing_http") in (401, 403):
                    st["last_gateway_ok"] = True
                elif st.get("last_gateway_ok"):
                    gw = res.get("gateway")
                    if gw:
                        st["last_gateway_ok"] = True
                        st["last_system"] = gw.get("system") or st.get("last_system")
                        st["last_gateway_url"] = gw.get("gateway_url") or st.get("last_gateway_url")
                        if gw.get("site_name"):
                            st["last_site_name"] = gw["site_name"]
            updated_domains[d] = st
            log.append({k: res.get(k) for k in ("domain", "status_http", "pricing_http", "pricing_error", "elapsed_ms")} | {"ok": res.get("pricing") is not None})
            if i % 25 == 0 or i == len(domains):
                print(f"  {i}/{len(domains)}  ok={ok} fail={fail}  {time.time() - t0:.0f}s", flush=True)
    shard_out = getattr(args, "shard_state_out", "") or ""
    if shard_out:
        out_p = Path(shard_out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(
            json.dumps(
                {
                    "run_at": run_at,
                    "shard": getattr(args, "shard", None),
                    "ok": ok,
                    "fail": fail,
                    "domains": len(domains),
                    "written_raw": written_raw,
                    "state_updates": updated_domains,
                    "log": log,
                },
                ensure_ascii=False,
                separators=(",", ":"),
            ),
            encoding="utf-8",
        )
        print(f"shard done: ok={ok} fail={fail} of {len(domains)} in {time.time() - t0:.0f}s -> {out_p}")
        return
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    run_file = RUNS / f"{run_at.replace(':', '').replace('-', '')[:15]}Z.json"
    run_file.write_text(json.dumps({"run_at": run_at, "ok": ok, "fail": fail, "domains": len(domains), "log": log}, ensure_ascii=False, indent=1), encoding="utf-8")
    (DATA / "last-run.json").write_text(json.dumps({"run_at": run_at, "ok": ok, "fail": fail, "domains": len(domains)}, ensure_ascii=False), encoding="utf-8")
    print(f"done: ok={ok} fail={fail} of {len(domains)} in {time.time() - t0:.0f}s -> {run_file.name}")


def cmd_merge_shards(args: argparse.Namespace) -> None:
    """Merge parallel shard state JSONs from `fetch --shard I/N --shard-state-out` into data/stations-state.json."""
    sdir = Path(args.shards_dir)
    files = sorted(sdir.rglob("state-*.json"))
    if not files:
        sys.exit(f"merge-shards: no state-*.json files found in {sdir}")
    RUNS.mkdir(parents=True, exist_ok=True)
    state: dict[str, Any] = json.loads(STATE.read_text(encoding="utf-8")) if STATE.exists() else {}
    total_ok = total_fail = total_domains = 0
    combined_log: list[dict[str, Any]] = []
    run_at = now_iso()
    for p in files:
        doc = json.loads(p.read_text(encoding="utf-8"))
        total_ok += int(doc.get("ok") or 0)
        total_fail += int(doc.get("fail") or 0)
        total_domains += int(doc.get("domains") or 0)
        if isinstance(doc.get("state_updates"), dict):
            state.update(doc["state_updates"])
        if isinstance(doc.get("log"), list):
            combined_log.extend(doc["log"])
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    run_file = RUNS / f"{run_at.replace(':', '').replace('-', '')[:15]}Z.json"
    run_file.write_text(
        json.dumps({"run_at": run_at, "ok": total_ok, "fail": total_fail, "domains": total_domains, "shards": len(files), "log": combined_log}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    (DATA / "last-run.json").write_text(
        json.dumps({"run_at": run_at, "ok": total_ok, "fail": total_fail, "domains": total_domains}, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"merge-shards done: {len(files)} shards -> ok={total_ok} fail={total_fail} of {total_domains} -> {run_file.name}")


def cmd_discover(args: argparse.Namespace) -> None:
    """One-off read-only probe of hub domains that are not seeds yet; successes are appended to seeds.txt."""
    cfg = load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    con = sqlite3.connect(f"file:{HUB_DB.as_posix()}?mode=ro", uri=True)
    tiers = tuple(args.tiers)
    hub = [norm_domain(r[0]) for r in con.execute(
        f"SELECT domain FROM stations WHERE verification_tier IN ({','.join('?' * len(tiers))})", tiers)]
    con.close()
    seeds = set(read_seeds())
    todo = sorted({d for d in hub if d and d not in seeds})
    print(f"discover: probing {len(todo)} hub domains not yet in seeds (tiers={','.join(tiers)})", flush=True)
    RAW.mkdir(parents=True, exist_ok=True)
    found, reasons = [], {}
    run_at = now_iso()
    t0 = time.time()
    with nowait_pool(args.workers) as ex:
        futs = {ex.submit(fetch_one, d, ua, args.timeout): d for d in todo}
        for i, fut in enumerate(safe_completed(futs, args.deadline), 1):
            d = futs[fut]
            try:
                res = fut.result()
            except Exception as e:  # noqa: BLE001
                res = {"domain": d, "pricing": None, "pricing_error": type(e).__name__}
            if res.get("pricing") is not None:
                found.append(d)
                snap = {
                    "domain": d, "fetched_at": res["fetched_at"], "run_at": run_at,
                    "status": _slim_status(res.get("status")),
                    "pricing": {k: res["pricing"].get(k) for k in ("data", "group_ratio", "usable_group") if k in res["pricing"]},
                    "system": res.get("system"),
                    "pricing_url": res.get("pricing_url"),
                }
                with gzip.open(RAW / f"{d}.json.gz", "wt", encoding="utf-8") as fh:
                    json.dump(snap, fh, ensure_ascii=False, separators=(",", ":"))
            else:
                k = res.get("pricing_error") or f"HTTP {res.get('pricing_http')}"
                reasons[k] = reasons.get(k, 0) + 1
            if i % 100 == 0 or i == len(todo):
                print(f"  {i}/{len(todo)}  found={len(found)}  {time.time() - t0:.0f}s", flush=True)
    if found:
        with SEEDS.open("a", encoding="utf-8") as fh:
            fh.write(f"# --- discover {run_at} ---\n" + "\n".join(sorted(found)) + "\n")
    (DATA / "discover-last.json").write_text(json.dumps({"run_at": run_at, "probed": len(todo), "found": sorted(found), "fail_reasons": reasons}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"discover done: {len(found)} new stations with public pricing; fail reasons: {sorted(reasons.items(), key=lambda x: -x[1])[:8]}")


def cmd_adopt_alt(args: argparse.Namespace) -> None:
    """Try the alternative pricing URLs found by tools/alt_probe.py; keep the ones an adapter can parse."""
    cfg = load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    res = json.loads((DATA / "alt-probe.json").read_text(encoding="utf-8"))
    cands: list[tuple[str, str]] = []
    for r in res:
        urls = [f["url"] for f in r.get("found") or [] if any(f["url"].endswith(p) for p in ("/api/pricing", "/api/public/pricing"))]
        for u in urls:
            cands.append((r["domain"], u))
    print(f"adopt-alt: testing {len(cands)} candidate URLs", flush=True)
    endpoints = load_endpoints()
    seeds = set(read_seeds())
    adopted: dict[str, str] = {}
    systems: dict[str, int] = {}
    with nowait_pool(args.workers) as ex:
        futs = {ex.submit(fetch_one, d, ua, args.timeout, u): (d, u) for d, u in cands}
        for fut in safe_completed(futs, args.deadline):
            d, u = futs[fut]
            try:
                out = fut.result()
            except Exception:  # noqa: BLE001
                continue
            if out.get("pricing") is None or d in adopted:
                continue
            adopted[d] = u
            systems[out.get("system") or "?"] = systems.get(out.get("system") or "?", 0) + 1
            snap = {"domain": d, "fetched_at": out["fetched_at"], "run_at": now_iso(),
                    "status_sha256": out.get("status_sha256"), "pricing_sha256": out.get("pricing_sha256"),
                    "status": _slim_status(out.get("status")),
                    "pricing": out["pricing"], "system": out.get("system"), "pricing_url": u}
            with gzip.open(RAW / f"{d}.json.gz", "wt", encoding="utf-8") as fh:
                json.dump(snap, fh, ensure_ascii=False, separators=(",", ":"))
    for d, u in adopted.items():
        if u != f"https://{d}/api/pricing":
            endpoints[d] = u
    ENDPOINTS.write_text(json.dumps(endpoints, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    new = sorted(d for d in adopted if d not in seeds)
    if new:
        with SEEDS.open("a", encoding="utf-8") as fh:
            fh.write(f"# --- adopt-alt {now_iso()} ---\n" + "\n".join(new) + "\n")
    print(f"adopt-alt: adopted {len(adopted)} ({len(new)} new seeds), endpoint overrides {len(endpoints)}; systems {systems}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("seed-from-hub")
    s.add_argument("--tiers", nargs="+", default=["tier_a_pricing", "tier_b1_gateway", "legacy_catalog"])
    s.set_defaults(func=cmd_seed_from_hub)
    f = sub.add_parser("fetch")
    f.add_argument("--only", nargs="*")
    f.add_argument("--top", type=int, default=0, help="refresh only top N active stations (fast hourly mode)")
    f.add_argument("--shard", default="", help="deterministic shard I/N for parallel matrix refresh (e.g. 0/8)")
    f.add_argument("--shard-state-out", default="", help="write shard delta JSON instead of global stations-state.json")
    f.add_argument("--workers", type=int, default=24)
    f.add_argument("--timeout", type=float, default=10.0)
    f.set_defaults(func=cmd_fetch)
    ms = sub.add_parser("merge-shards")
    ms.add_argument("--shards-dir", required=True, help="directory containing state-*.json shard outputs")
    ms.set_defaults(func=cmd_merge_shards)
    al = sub.add_parser("adopt-alt")
    al.add_argument("--workers", type=int, default=24)
    al.add_argument("--timeout", type=float, default=15.0)
    al.set_defaults(func=cmd_adopt_alt)
    dsc = sub.add_parser("discover")
    dsc.add_argument("--tiers", nargs="+", default=["directory_unprobed", "tier_b2_web", "web_live", "models_json", "pricing_json", "unreachable"])
    dsc.add_argument("--workers", type=int, default=32)
    dsc.add_argument("--timeout", type=float, default=8.0)
    dsc.set_defaults(func=cmd_discover)
    for sp in (f, dsc, al):
        sp.add_argument("--deadline", type=float, default=900.0, help="overall seconds before abandoning unfinished sites")
    args = ap.parse_args()
    args.func(args)
    sys.stdout.flush()
    os._exit(0)  # do not wait for abandoned worker threads


if __name__ == "__main__":
    main()
