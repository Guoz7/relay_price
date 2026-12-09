"""L0 strict GET-first probe cascade, semantic HTTP classifier & anti-ban policy (stdlib only).

Implements hardened L0 gateway liveness probing rules:
  1. Strict cascade priority (`L0_CASCADE`):
       GET /api/status -> GET /v1/models -> GET /api/pricing -> POST /v1/chat/completions
     Any side-effect-free GET endpoint providing clear liveness evidence short-circuits
     immediately and NEVER sends a fake-key POST.
  2. Semantic HTTP classification (`classify_http_probe`):
     Distinguishes `alive_protocol`, `waf_blocked` (NEVER marked dead), `login_redirect`
     (gateway alive, login required), `down_or_gateway_error`, and `inconclusive`.
  3. Anti-fail2ban & rotating egress guardrails:
     - Per-domain 6-hour (21,600s) persistent POST cooldown ledger (`PostProbeCooldownLedger`)
     - Format-compliant random 51-char `sk-...` fake keys (`generate_compliant_fake_key`)
     - Realistic browser & SDK User-Agent rotation pool (`pick_realistic_ua`)
     - Residential rotating proxy pool selection (`--proxy-pool` / `L0_PROXY_POOL`);
       POST fake-key probing is disabled by default without a rotating proxy pool
       (`skip_reason="no_rotating_proxy"`) to protect shared GitHub Actions egress IPs.
     - Randomized 10-120s backoff jitter (`compute_jitter_seconds`).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import re
import secrets
import string
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence

L0_CASCADE: tuple[str, ...] = (
    "GET /api/status",
    "GET /v1/models",
    "GET /api/pricing",
    "POST /v1/chat/completions",
)

L0_GET_STEPS: tuple[str, ...] = L0_CASCADE[:3]
L0_POST_STEP: str = L0_CASCADE[3]

POST_COOLDOWN_SECONDS: float = 6 * 3600.0  # 21,600 seconds (6 hours)
DEFAULT_JITTER_MIN_S: float = 10.0
DEFAULT_JITTER_MAX_S: float = 120.0
FAKE_KEY_PREFIX: str = "sk-"
FAKE_KEY_SUFFIX_LEN: int = 48
FAKE_KEY_TOTAL_LEN: int = len(FAKE_KEY_PREFIX) + FAKE_KEY_SUFFIX_LEN  # 51 chars
PROXY_POOL_ENV_VAR: str = "L0_PROXY_POOL"

_ALNUM = string.ascii_letters + string.digits
_SYS_RNG = secrets.SystemRandom()

REALISTIC_USER_AGENTS: tuple[str, ...] = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:132.0) Gecko/20100101 Firefox/132.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    "OpenAI/Python 1.58.1",
    "OpenAI/Python 1.55.3",
    "OpenAI/JS 4.77.0",
    "Anthropic/Python 0.42.0",
    "Anthropic/JS 0.32.1",
)

_WAF_MARKERS_RE = re.compile(
    r"(?:just a moment|checking your browser|cf-browser-verification|cf-chl-|__cf_chl|"
    r"challenges\.cloudflare\.com|attention required!\s*\|\s*cloudflare|cloudflare ray id|"
    r"managed challenge|challenge-platform|ddos-guard|sucuri website firewall|"
    r"incapsula incident|imperva|aws waf|safeline|雷池|长亭|宝塔防火墙|阿里云盾|"
    r"access denied.*(?:akamai|edgesuite|cloudflare)|enable javascript and cookies to continue)",
    re.I,
)

_LOGIN_REDIRECT_RE = re.compile(
    r"(?:/login|/signin|/sign-in|/auth|/oauth|/sso|/console|/panel|/register|登录|login)",
    re.I,
)

_HTML_SNIPPET_RE = re.compile(r"^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b)", re.I)

_GATEWAY_DOWN_CODES: frozenset[int] = frozenset({502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530})
_REDIRECT_CODES: frozenset[int] = frozenset({301, 302, 303, 307, 308})
_PROTOCOL_ERROR_CODES: frozenset[int] = frozenset({400, 401, 402, 422, 429})

_API_ERROR_KEYS: frozenset[str] = frozenset(
    {"error", "message", "msg", "detail", "type", "code", "success", "err"}
)
_API_SUCCESS_KEYS: frozenset[str] = frozenset(
    {
        "success",
        "data",
        "object",
        "choices",
        "id",
        "version",
        "system_name",
        "quota_per_unit",
        "group_ratio",
        "usable_group",
        "models",
        "code",
        "status",
    }
)


@dataclass(frozen=True)
class ProbeClassification:
    """Semantic classification result for a single HTTP probe response."""

    category: str  # alive_protocol | waf_blocked | login_redirect | down_or_gateway_error | inconclusive
    alive: bool | None
    is_dead: bool
    requires_login: bool
    reason: str
    method: str
    status_code: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class ProxySelection:
    """Result of selecting a rotating egress proxy for POST fake-key probing."""

    proxy: str | None
    allowed: bool
    skip_reason: str | None = None
    pool_size: int = 0
    slot_index: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class L0ProbeDecision:
    """End-to-end decision from running the strict GET-first L0 probe cascade."""

    domain: str
    category: str
    alive: bool | None
    is_dead: bool
    decided_by: str | None
    post_attempted: bool
    skip_reason: str | None = None
    proxy_used: str | None = None
    cooldown_remaining_s: float = 0.0
    steps: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def normalize_domain(domain: str) -> str:
    """Normalize a hostname or URL to a lowercase bare domain."""
    s = str(domain or "").strip().lower()
    if "://" in s:
        parsed = urllib.parse.urlsplit(s)
        s = parsed.hostname or ""
    else:
        s = s.split("/", 1)[0].split(":", 1)[0]
    return s.strip(".")


def _try_parse_json(body_text: str) -> tuple[bool, Any]:
    text = (body_text or "").strip()
    if not text or text[0] not in ("{", "["):
        return False, None
    try:
        return True, json.loads(text)
    except (ValueError, TypeError):
        return False, None


def _looks_like_html(body_text: str, content_type: str) -> bool:
    ct = (content_type or "").lower()
    if "text/html" in ct or "application/xhtml" in ct:
        return True
    return bool(_HTML_SNIPPET_RE.search(body_text or ""))


def _is_structured_api_error_json(obj: Any) -> bool:
    if not isinstance(obj, dict) or not obj:
        return False
    # OpenAI: {"error": {"message": ..., "type": ..., "code": ...}} or {"error": "..."}
    # Anthropic: {"type": "error", "error": {"type": "authentication_error", "message": ...}}
    # New-API / One-API / Sub2API: {"success": false, "message": ...} or {"code": ..., "msg": ...}
    err_val = obj.get("error")
    if isinstance(err_val, dict) and any(k in err_val for k in ("message", "type", "code", "param")):
        return True
    if isinstance(err_val, str) and err_val.strip():
        return True
    if obj.get("type") == "error":
        return True
    if obj.get("success") is False and ("message" in obj or "msg" in obj or "error" in obj):
        return True
    return any(k in obj for k in _API_ERROR_KEYS)


def _is_structured_api_success_json(obj: Any) -> bool:
    if isinstance(obj, list):
        return True
    if not isinstance(obj, dict):
        return False
    if not obj:
        return False
    if any(k in obj for k in _API_SUCCESS_KEYS):
        return True
    # Any non-empty structured JSON object on 200 API endpoint counts as protocol JSON
    return True


def classify_http_probe(
    method: str,
    status_code: int,
    body_text: str,
    content_type: str = "",
    *,
    location: str = "",
) -> ProbeClassification:
    """Semantically classify an HTTP probe response without misclassifying WAF/login as dead.

    Categories:
      - `alive_protocol`: 200 structured JSON or OpenAI/Anthropic/New-API JSON 401/400/422 error
      - `waf_blocked`: 403 Cloudflare/JS Challenge/HTML block page (NEVER marked dead)
      - `login_redirect`: 301/302/303/307/308 redirect (gateway alive, login required)
      - `down_or_gateway_error`: 502/503/504/522/network reset/timeout (status <= 0)
      - `inconclusive`: reachable HTTP response without definitive API/WAF/login evidence (e.g. 404/405/SPA HTML)
    """
    norm_method = (method or "GET").strip().upper()
    code = int(status_code or 0)
    body = body_text or ""
    ct = (content_type or "").strip().lower()
    loc = (location or "").strip()

    is_json, parsed = _try_parse_json(body)
    is_html = _looks_like_html(body, ct)
    has_waf_marker = bool(_WAF_MARKERS_RE.search(body))

    # 1. Transport-level failures (timeout / connection reset / DNS / TLS)
    if code <= 0:
        return ProbeClassification(
            category="down_or_gateway_error",
            alive=False,
            is_dead=True,
            requires_login=False,
            reason=body.strip()[:160] or "connection_error_or_timeout",
            method=norm_method,
            status_code=code,
        )

    # 2. HTTP redirects (301/302/303/307/308) -> gateway alive, login redirect
    if code in _REDIRECT_CODES:
        target = loc or body[:200]
        reason = "login_redirect" if _LOGIN_REDIRECT_RE.search(target) else f"http_redirect_{code}"
        return ProbeClassification(
            category="login_redirect",
            alive=True,
            is_dead=False,
            requires_login=True,
            reason=reason,
            method=norm_method,
            status_code=code,
        )

    # 3. 2xx responses
    if 200 <= code < 300:
        if is_json and _is_structured_api_success_json(parsed):
            return ProbeClassification(
                category="alive_protocol",
                alive=True,
                is_dead=False,
                requires_login=False,
                reason=f"structured_json_{code}",
                method=norm_method,
                status_code=code,
            )
        if has_waf_marker:
            return ProbeClassification(
                category="waf_blocked",
                alive=None,
                is_dead=False,
                requires_login=False,
                reason="js_challenge_on_200",
                method=norm_method,
                status_code=code,
            )
        return ProbeClassification(
            category="inconclusive",
            alive=None,
            is_dead=False,
            requires_login=False,
            reason="non_json_2xx_html" if is_html else f"non_json_{code}",
            method=norm_method,
            status_code=code,
        )

    # 4. 403 Forbidden: WAF/Cloudflare/HTML block MUST NOT be misclassified as dead
    if code == 403:
        if has_waf_marker or is_html:
            return ProbeClassification(
                category="waf_blocked",
                alive=None,
                is_dead=False,
                requires_login=False,
                reason="waf_or_cf_challenge_403" if has_waf_marker else "html_forbidden_403",
                method=norm_method,
                status_code=code,
            )
        if is_json and _is_structured_api_error_json(parsed):
            return ProbeClassification(
                category="alive_protocol",
                alive=True,
                is_dead=False,
                requires_login=False,
                reason="structured_api_error_403",
                method=norm_method,
                status_code=code,
            )
        return ProbeClassification(
            category="waf_blocked",
            alive=None,
            is_dead=False,
            requires_login=False,
            reason="forbidden_403",
            method=norm_method,
            status_code=code,
        )

    # 5. OpenAI / Anthropic / New-API JSON business error codes (401/400/422/402/429)
    if code in _PROTOCOL_ERROR_CODES:
        if is_json and _is_structured_api_error_json(parsed):
            return ProbeClassification(
                category="alive_protocol",
                alive=True,
                is_dead=False,
                requires_login=False,
                reason=f"protocol_error_json_{code}",
                method=norm_method,
                status_code=code,
            )
        if has_waf_marker:
            return ProbeClassification(
                category="waf_blocked",
                alive=None,
                is_dead=False,
                requires_login=False,
                reason=f"waf_challenge_{code}",
                method=norm_method,
                status_code=code,
            )
        return ProbeClassification(
            category="inconclusive",
            alive=None,
            is_dead=False,
            requires_login=False,
            reason=f"non_json_client_error_{code}",
            method=norm_method,
            status_code=code,
        )

    # 6. Gateway / upstream failure codes (502/503/504/520-526/530)
    if code in _GATEWAY_DOWN_CODES:
        if code == 503 and has_waf_marker:
            return ProbeClassification(
                category="waf_blocked",
                alive=None,
                is_dead=False,
                requires_login=False,
                reason="waf_js_challenge_503",
                method=norm_method,
                status_code=code,
            )
        return ProbeClassification(
            category="down_or_gateway_error",
            alive=False,
            is_dead=True,
            requires_login=False,
            reason=f"gateway_error_{code}",
            method=norm_method,
            status_code=code,
        )

    # 7. 500 Internal Server Error
    if code >= 500:
        if is_json and _is_structured_api_error_json(parsed):
            return ProbeClassification(
                category="alive_protocol",
                alive=True,
                is_dead=False,
                requires_login=False,
                reason=f"protocol_error_json_{code}",
                method=norm_method,
                status_code=code,
            )
        return ProbeClassification(
            category="down_or_gateway_error",
            alive=False,
            is_dead=True,
            requires_login=False,
            reason=f"server_error_{code}",
            method=norm_method,
            status_code=code,
        )

    # 8. Remaining 4xx (e.g. 404, 405, 410) -> inconclusive so cascade can check next endpoint
    return ProbeClassification(
        category="inconclusive",
        alive=None,
        is_dead=False,
        requires_login=False,
        reason=f"http_{code}",
        method=norm_method,
        status_code=code,
    )


class PostProbeCooldownLedger:
    """Persistent per-domain JSON ledger enforcing at most 1 POST fake-key probe per 6 hours."""

    def __init__(
        self,
        ledger_path: Path | str,
        cooldown_seconds: float = POST_COOLDOWN_SECONDS,
    ) -> None:
        if cooldown_seconds <= 0:
            raise ValueError("cooldown_seconds must be positive")
        self.path = Path(ledger_path)
        self.cooldown_seconds = float(cooldown_seconds)
        self._lock = threading.Lock()
        self._entries: dict[str, float] = {}
        self.load()

    def load(self) -> dict[str, float]:
        with self._lock:
            if not self.path.is_file():
                self._entries = {}
                return dict(self._entries)
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                self._entries = {}
                return dict(self._entries)
            records = raw.get("domains") if isinstance(raw, dict) and isinstance(raw.get("domains"), dict) else raw
            parsed: dict[str, float] = {}
            if isinstance(records, dict):
                for k, v in records.items():
                    dom = normalize_domain(str(k))
                    if dom and isinstance(v, (int, float)) and not isinstance(v, bool):
                        parsed[dom] = float(v)
            self._entries = parsed
            return dict(self._entries)

    def _save_locked(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "schema": 1,
            "cooldown_seconds": self.cooldown_seconds,
            "domains": dict(sorted(self._entries.items())),
        }
        tmp = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)

    def save(self) -> None:
        with self._lock:
            self._save_locked()

    def last_probed_at(self, domain: str) -> float | None:
        dom = normalize_domain(domain)
        if not dom:
            return None
        with self._lock:
            return self._entries.get(dom)

    def remaining_seconds(self, domain: str, now: float | None = None) -> float:
        dom = normalize_domain(domain)
        if not dom:
            return 0.0
        ts = time.time() if now is None else float(now)
        with self._lock:
            last = self._entries.get(dom)
            if last is None:
                return 0.0
            rem = self.cooldown_seconds - (ts - last)
            return round(rem, 3) if rem > 0 else 0.0

    def can_probe(self, domain: str, now: float | None = None) -> bool:
        return self.remaining_seconds(domain, now=now) <= 0.0

    def record_probe(self, domain: str, now: float | None = None) -> float:
        dom = normalize_domain(domain)
        if not dom:
            raise ValueError("domain is required")
        ts = time.time() if now is None else float(now)
        retention = max(self.cooldown_seconds * 4.0, 86400.0)
        with self._lock:
            self._entries[dom] = ts
            cutoff = ts - retention
            self._entries = {d: t for d, t in self._entries.items() if t >= cutoff}
            self._save_locked()
        return ts


def generate_compliant_fake_key() -> str:
    """Generate a format-compliant random 51-character `sk-...` key with zero probe fingerprints."""
    suffix = "".join(secrets.choice(_ALNUM) for _ in range(FAKE_KEY_SUFFIX_LEN))
    return f"{FAKE_KEY_PREFIX}{suffix}"


def pick_realistic_ua(rng: random.Random | None = None) -> str:
    """Pick a realistic modern browser or official SDK User-Agent string."""
    chooser = rng if rng is not None else _SYS_RNG
    return chooser.choice(REALISTIC_USER_AGENTS)


def parse_proxy_pool(
    proxy_pool: Sequence[str] | Iterable[str] | str | None = None,
    *,
    env_var: str = PROXY_POOL_ENV_VAR,
) -> list[str]:
    """Parse a comma/newline-separated proxy pool string or iterable into clean proxy URLs."""
    raw_items: list[str] = []
    if proxy_pool is None:
        env_val = os.environ.get(env_var, "")
        raw_items = re.split(r"[\s,;]+", env_val)
    elif isinstance(proxy_pool, str):
        raw_items = re.split(r"[\s,;]+", proxy_pool)
    else:
        for item in proxy_pool:
            if isinstance(item, str):
                raw_items.extend(re.split(r"[\s,;]+", item))

    cleaned: list[str] = []
    seen: set[str] = set()
    for entry in raw_items:
        s = entry.strip()
        if not s:
            continue
        if "://" not in s:
            s = f"http://{s}"
        parsed = urllib.parse.urlsplit(s)
        if not parsed.hostname:
            continue
        if s not in seen:
            seen.add(s)
            cleaned.append(s)
    return cleaned


def pick_rotating_proxy(
    proxy_pool: Sequence[str] | Iterable[str] | str | None,
    domain: str,
    *,
    env_var: str = PROXY_POOL_ENV_VAR,
    rotation_slot: int = 0,
) -> ProxySelection:
    """Select a rotating residential egress proxy for `domain`.

    If no proxy pool is supplied (neither via argument nor `L0_PROXY_POOL`), POST fake-key
    probing is disabled by default and returns `skip_reason="no_rotating_proxy"`.
    """
    proxies = parse_proxy_pool(proxy_pool, env_var=env_var)
    if not proxies:
        return ProxySelection(
            proxy=None,
            allowed=False,
            skip_reason="no_rotating_proxy",
            pool_size=0,
            slot_index=None,
        )
    dom = normalize_domain(domain) or str(domain or "")
    digest = hashlib.sha256(f"{dom}|{int(rotation_slot)}".encode("utf-8")).digest()
    idx = int.from_bytes(digest[:4], "big") % len(proxies)
    return ProxySelection(
        proxy=proxies[idx],
        allowed=True,
        skip_reason=None,
        pool_size=len(proxies),
        slot_index=idx,
    )


def compute_jitter_seconds(
    min_s: float = DEFAULT_JITTER_MIN_S,
    max_s: float = DEFAULT_JITTER_MAX_S,
    *,
    rng: random.Random | None = None,
) -> float:
    """Compute a randomized backoff jitter delay in `[min_s, max_s]` seconds."""
    lo = float(min_s)
    hi = float(max_s)
    if lo < 0 or hi < lo:
        raise ValueError(f"Invalid jitter bounds: min_s={min_s}, max_s={max_s}")
    chooser = rng if rng is not None else _SYS_RNG
    return round(chooser.uniform(lo, hi), 3)


def add_proxy_pool_argument(parser: argparse.ArgumentParser) -> None:
    """Attach standard `--proxy-pool` CLI flag backed by `L0_PROXY_POOL`."""
    parser.add_argument(
        "--proxy-pool",
        default=os.environ.get(PROXY_POOL_ENV_VAR, ""),
        help=f"Comma-separated residential egress proxy URLs for L0 POST fallback (env: {PROXY_POOL_ENV_VAR})",
    )


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        return None


def default_http_requester(
    method: str,
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any] | None = None,
    proxy: str | None = None,
    timeout_s: float = 10.0,
) -> tuple[int, str, str, str]:
    """Stdlib-only HTTP transport returning `(status_code, body_text, content_type, location)`."""
    handlers: list[urllib.request.BaseHandler] = [_NoRedirectHandler()]
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    opener = urllib.request.build_opener(*handlers)
    body_bytes = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=body_bytes, headers=headers, method=method)
    try:
        with opener.open(req, timeout=timeout_s) as resp:
            raw = resp.read(65536).decode("utf-8", "replace")
            ct = resp.headers.get("Content-Type", "")
            loc = resp.headers.get("Location", "")
            return int(resp.status), raw, ct, loc
    except urllib.error.HTTPError as e:
        raw = ""
        try:
            raw = e.read(65536).decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            raw = str(e)
        ct = e.headers.get("Content-Type", "") if e.headers else ""
        loc = e.headers.get("Location", "") if e.headers else ""
        return int(e.code), raw, ct, loc
    except Exception as e:  # noqa: BLE001
        return 0, f"{type(e).__name__}: {e}", "", ""


def _parse_cascade_step(step: str) -> tuple[str, str]:
    method, path = step.split(" ", 1)
    return method.strip().upper(), path.strip()


def _normalize_requester_result(res: Any) -> tuple[int, str, str, str]:
    if isinstance(res, dict):
        return (
            int(res.get("status_code", res.get("status", 0)) or 0),
            str(res.get("body_text", res.get("body", "")) or ""),
            str(res.get("content_type", "") or ""),
            str(res.get("location", "") or ""),
        )
    if isinstance(res, tuple):
        if len(res) >= 4:
            return int(res[0] or 0), str(res[1] or ""), str(res[2] or ""), str(res[3] or "")
        if len(res) == 3:
            return int(res[0] or 0), str(res[1] or ""), str(res[2] or ""), ""
        if len(res) == 2:
            return int(res[0] or 0), str(res[1] or ""), "", ""
    raise TypeError(f"Unsupported requester response: {res!r}")


def run_l0_cascade_probe(
    domain: str,
    *,
    requester: Callable[..., Any] | None = None,
    cooldown_ledger: PostProbeCooldownLedger | None = None,
    proxy_pool: Sequence[str] | Iterable[str] | str | None = None,
    allow_post_without_proxy: bool = False,
    now: float | None = None,
    rotation_slot: int = 0,
    model: str = "gpt-4o-mini",
    timeout_s: float = 10.0,
    sleep_fn: Callable[[float], None] | None = None,
    jitter_min_s: float = DEFAULT_JITTER_MIN_S,
    jitter_max_s: float = DEFAULT_JITTER_MAX_S,
    rng: random.Random | None = None,
) -> L0ProbeDecision:
    """Execute the strict GET-first L0 cascade probe for `domain`.

    Order is strictly `L0_CASCADE`:
      1. `GET /api/status`
      2. `GET /v1/models`
      3. `GET /api/pricing`
      4. `POST /v1/chat/completions` (ONLY if all 3 GETs are inconclusive AND rotating proxy + 6h cooldown allow)
    """
    dom = normalize_domain(domain)
    if not dom:
        raise ValueError("domain is required")

    transport = requester or default_http_requester
    ua = pick_realistic_ua(rng=rng)
    steps_log: list[dict[str, Any]] = []
    login_step: str | None = None
    waf_step: str | None = None
    get_down_count = 0

    for step in L0_GET_STEPS:
        method, path = _parse_cascade_step(step)
        url = f"https://{dom}{path}"
        headers = {
            "User-Agent": ua,
            "Accept": "application/json, text/plain, */*",
        }
        raw_res = transport(method, url, headers, None, None, timeout_s)
        code, body, ct, loc = _normalize_requester_result(raw_res)
        cls = classify_http_probe(method, code, body, ct, location=loc)
        steps_log.append(
            {
                "step": step,
                "url": url,
                "status_code": cls.status_code,
                "category": cls.category,
                "reason": cls.reason,
            }
        )

        # Any side-effect-free GET yielding clear protocol liveness stops IMMEDIATELY!
        if cls.category == "alive_protocol":
            return L0ProbeDecision(
                domain=dom,
                category="alive_protocol",
                alive=True,
                is_dead=False,
                decided_by=step,
                post_attempted=False,
                skip_reason=None,
                steps=steps_log,
            )

        if cls.category == "login_redirect" and login_step is None:
            login_step = step
        elif cls.category == "waf_blocked" and waf_step is None:
            waf_step = step
        elif cls.category == "down_or_gateway_error":
            get_down_count += 1

    # Non-POST liveness / protection conclusions from the 3 GET steps
    if login_step is not None:
        return L0ProbeDecision(
            domain=dom,
            category="login_redirect",
            alive=True,
            is_dead=False,
            decided_by=login_step,
            post_attempted=False,
            skip_reason="get_evidence_sufficient",
            steps=steps_log,
        )

    if waf_step is not None:
        return L0ProbeDecision(
            domain=dom,
            category="waf_blocked",
            alive=None,
            is_dead=False,
            decided_by=waf_step,
            post_attempted=False,
            skip_reason="waf_blocked",
            steps=steps_log,
        )

    if get_down_count == len(L0_GET_STEPS):
        return L0ProbeDecision(
            domain=dom,
            category="down_or_gateway_error",
            alive=False,
            is_dead=True,
            decided_by=L0_GET_STEPS[-1],
            post_attempted=False,
            skip_reason="get_down",
            steps=steps_log,
        )

    # Step 4: POST /v1/chat/completions (guarded by rotating proxy pool + 6h cooldown ledger)
    proxy_sel = pick_rotating_proxy(proxy_pool, dom, rotation_slot=rotation_slot)
    if not proxy_sel.allowed and not allow_post_without_proxy:
        return L0ProbeDecision(
            domain=dom,
            category="inconclusive",
            alive=None,
            is_dead=False,
            decided_by=None,
            post_attempted=False,
            skip_reason=proxy_sel.skip_reason or "no_rotating_proxy",
            proxy_used=None,
            steps=steps_log,
        )

    if cooldown_ledger is not None:
        rem = cooldown_ledger.remaining_seconds(dom, now=now)
        if rem > 0:
            return L0ProbeDecision(
                domain=dom,
                category="inconclusive",
                alive=None,
                is_dead=False,
                decided_by=None,
                post_attempted=False,
                skip_reason="cooldown_active",
                proxy_used=proxy_sel.proxy,
                cooldown_remaining_s=rem,
                steps=steps_log,
            )

    if sleep_fn is not None:
        sleep_fn(compute_jitter_seconds(jitter_min_s, jitter_max_s, rng=rng))

    post_method, post_path = _parse_cascade_step(L0_POST_STEP)
    post_url = f"https://{dom}{post_path}"
    fake_key = generate_compliant_fake_key()
    post_headers = {
        "User-Agent": pick_realistic_ua(rng=rng),
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Authorization": f"Bearer {fake_key}",
    }
    post_payload = {
        "model": model,
        "messages": [{"role": "user", "content": "hi"}],
        "max_tokens": 1,
    }

    if cooldown_ledger is not None:
        cooldown_ledger.record_probe(dom, now=now)

    raw_post = transport(post_method, post_url, post_headers, post_payload, proxy_sel.proxy, timeout_s)
    p_code, p_body, p_ct, p_loc = _normalize_requester_result(raw_post)
    p_cls = classify_http_probe(post_method, p_code, p_body, p_ct, location=p_loc)
    steps_log.append(
        {
            "step": L0_POST_STEP,
            "url": post_url,
            "status_code": p_cls.status_code,
            "category": p_cls.category,
            "reason": p_cls.reason,
            "proxy_used": bool(proxy_sel.proxy),
        }
    )
    return L0ProbeDecision(
        domain=dom,
        category=p_cls.category,
        alive=p_cls.alive,
        is_dead=p_cls.is_dead,
        decided_by=L0_POST_STEP,
        post_attempted=True,
        skip_reason=None,
        proxy_used=proxy_sel.proxy,
        steps=steps_log,
    )
