#!/usr/bin/env python3
"""Zero-cash L3 multimodal image truth prober (real pixel dimensions + generation latency).

Authorized scope & safety invariants:
- Opens `relay-vault-live.db` strictly in read-only mode (`file:...?mode=ro` + `PRAGMA query_only=ON`).
- Selects ONLY active stations from `stations.json` (in default recommendation order) that already
  hold a positive free gift balance (`bal >= 0.25`) and an active `api_key`.
- Sends at most 1 cheap standard `1024x1024` `/v1/images/generations` call per station (`n=1`,
  skipping expensive 4K/8K/ultra/video models) — ZERO cash spend.
- Never follows HTTP redirects on `/v1/images/generations` (prevents leaking `Bearer` api_key).
- Enforces strict SSRF protection on returned `data[0].url` image URLs: public `https://` only,
  blocks private/loopback/link-local/CGNAT/reserved/non-global IPv4 & IPv6 targets (including
  DNS resolution & redirect hops), sends zero credentials, reads strictly <= 64KB.
- Pure-Python zero-dependency binary header parser for PNG, JPEG (SOF0/SOF1/SOF2+), WebP
  (VP8/VP8L/VP8X), and GIF.
- Never logs, prints, or stores `api_key`, `access_token`, `cookies_json`, `password`, `email`,
  or signed image URLs. Runs `collect_postlogin_telemetry.checked_json` before writing output.
"""
from __future__ import annotations

import argparse
import base64
import concurrent.futures
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import gzip
from http.client import HTTPException
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import socket
import sqlite3
import ssl
import struct
import sys
import tempfile
import time
from typing import Any, Callable, Iterable
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402

STATIONS_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "stations.json"
POSTLOGIN_FACTS = ROOT / "data" / "ops" / "postlogin-l1-l2-facts.json"
RAW_DIR = ROOT / "data" / "raw"
DEFAULT_OUT = ROOT / "data" / "ops" / "image-truth-fingerprints.json"
DEFAULT_VAULT_DB = Path(r"D:\workspace\中转\procurement-runs\relay-vault\relay-vault-live.db")

SCHEMA_VERSION = "image_truth_fingerprints_v1"
PROMPT = "a minimal blue cube on clean white background"
REQUESTED_W = 1024
REQUESTED_H = 1024
REQUESTED_PX = f"{REQUESTED_W}x{REQUESTED_H}"
MIN_BALANCE_USD = 0.25
MAX_IMAGE_BYTES = 65_536
MAX_GEN_RESPONSE_BYTES = 8 * 1024 * 1024
MAX_REDIRECT_HOPS = 2
MAX_VALID_DIMENSION = 65_536
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36"

SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE

_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")
_BENCHMARK_NET = ipaddress.ip_network("198.18.0.0/15")
_BLOCKED_HOST_SUFFIXES = (
    ".localhost",
    ".local",
    ".internal",
    ".lan",
    ".home.arpa",
    ".localdomain",
)

# ---------------------------------------------------------------------------
# Pure-Python binary image header parser (PNG / JPEG / WebP / GIF)
# ---------------------------------------------------------------------------

_JPEG_SOF_MARKERS = frozenset(
    {
        0xC0, 0xC1, 0xC2, 0xC3,
        0xC5, 0xC6, 0xC7,
        0xC9, 0xCA, 0xCB,
        0xCD, 0xCE, 0xCF,
    }
)
_JPEG_STANDALONE_MARKERS = frozenset({0x00, 0x01, 0xD0, 0xD1, 0xD2, 0xD3, 0xD4, 0xD5, 0xD6, 0xD7, 0xD8})


def _valid_dims(w: int, h: int) -> tuple[int, int] | None:
    if 1 <= w <= MAX_VALID_DIMENSION and 1 <= h <= MAX_VALID_DIMENSION:
        return (int(w), int(h))
    return None


def _parse_png(data: bytes) -> tuple[int, int] | None:
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    w, h = struct.unpack_from(">II", data, 16)
    return _valid_dims(w, h)


def _parse_gif(data: bytes) -> tuple[int, int] | None:
    if len(data) < 10 or data[:6] not in (b"GIF87a", b"GIF89a"):
        return None
    w, h = struct.unpack_from("<HH", data, 6)
    return _valid_dims(w, h)


def _parse_webp(data: bytes) -> tuple[int, int] | None:
    n = len(data)
    if n < 16 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return None
    pos = 12
    while pos + 8 <= n:
        fourcc = data[pos : pos + 4]
        chunk_size = struct.unpack_from("<I", data, pos + 4)[0]
        d = pos + 8
        if fourcc == b"VP8X":
            if chunk_size >= 10 and d + 10 <= n:
                w = (data[d + 4] | (data[d + 5] << 8) | (data[d + 6] << 16)) + 1
                h = (data[d + 7] | (data[d + 8] << 8) | (data[d + 9] << 16)) + 1
                return _valid_dims(w, h)
            return None
        if fourcc == b"VP8 ":
            if d + 10 <= n:
                # Keyframe check (bit 0 of 3-byte frame tag == 0) + VP8 start code 0x9d 0x01 0x2a
                if (data[d] & 1) == 0 and data[d + 3 : d + 6] == b"\x9d\x01\x2a":
                    raw_w, raw_h = struct.unpack_from("<HH", data, d + 6)
                    return _valid_dims(raw_w & 0x3FFF, raw_h & 0x3FFF)
            return None
        if fourcc == b"VP8L":
            if d + 5 <= n and data[d] == 0x2F:
                bits = struct.unpack_from("<I", data, d + 1)[0]
                w = (bits & 0x3FFF) + 1
                h = ((bits >> 14) & 0x3FFF) + 1
                return _valid_dims(w, h)
            return None
        step = 8 + chunk_size + (chunk_size & 1)
        if step <= 0:
            break
        pos += step
    return None


def _parse_jpeg(data: bytes) -> tuple[int, int] | None:
    n = len(data)
    if n < 4 or data[:2] != b"\xff\xd8":
        return None
    pos = 2
    while pos < n:
        if data[pos] != 0xFF:
            break
        while pos < n and data[pos] == 0xFF:
            pos += 1
        if pos >= n:
            break
        marker = data[pos]
        pos += 1
        if marker in _JPEG_STANDALONE_MARKERS:
            continue
        if marker in (0xD9, 0xDA):  # EOI or Start of Scan (SOF precedes SOS)
            break
        if pos + 2 > n:
            break
        seg_len = struct.unpack_from(">H", data, pos)[0]
        if seg_len < 2:
            break
        if marker in _JPEG_SOF_MARKERS:
            if seg_len >= 7 and pos + 7 <= n:
                h, w = struct.unpack_from(">HH", data, pos + 3)
                dims = _valid_dims(w, h)
                if dims is not None:
                    return dims
            return None
        pos += seg_len
    return None


def detect_image_dimensions(raw_bytes: bytes) -> tuple[int, int] | None:
    """Parse real pixel dimensions (width, height) from PNG, JPEG, WebP, or GIF header bytes."""
    if isinstance(raw_bytes, (bytearray, memoryview)):
        data = bytes(raw_bytes)
    elif isinstance(raw_bytes, bytes):
        data = raw_bytes
    else:
        return None
    if len(data) < 10:
        return None
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return _parse_png(data)
    if data[:2] == b"\xff\xd8":
        return _parse_jpeg(data)
    if data[:4] == b"RIFF" and len(data) >= 12 and data[8:12] == b"WEBP":
        return _parse_webp(data)
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return _parse_gif(data)
    return None


def classify_resolution(
    width: int,
    height: int,
    req_w: int = REQUESTED_W,
    req_h: int = REQUESTED_H,
) -> str:
    """Classify actual dimensions against requested 1024x1024 -> exact1024 | downscaled | higherRes."""
    if width == req_w and height == req_h:
        return "exact1024"
    if (width * height) < (req_w * req_h):
        return "downscaled"
    return "higherRes"


def decode_b64_image_head(b64_text: str, max_bytes: int = MAX_IMAGE_BYTES) -> bytes | None:
    """Decode up to `max_bytes` (default 64KB) from a base64 string or data:image URI."""
    if not isinstance(b64_text, str) or not b64_text.strip():
        return None
    s = b64_text.strip()
    if s.lower().startswith("data:"):
        comma = s.find(",")
        if comma < 0 or ";base64" not in s[:comma].lower():
            return None
        s = s[comma + 1 :]

    # Collect just enough non-whitespace base64 characters to decode max_bytes
    need_chars = ((max_bytes + 2) // 3) * 4
    cleaned = re.sub(r"\s+", "", s[: need_chars + 4096])[:need_chars]
    if len(cleaned) < 16:
        return None
    # If truncated mid-stream, drop trailing partial quantum (don't pad cut stream when > need_chars)
    if len(s) > len(cleaned) and (len(cleaned) % 4) != 0:
        cleaned = cleaned[: (len(cleaned) // 4) * 4]
    elif (len(cleaned) % 4) != 0:
        cleaned += "=" * (4 - (len(cleaned) % 4))

    try:
        if "-" in cleaned or "_" in cleaned:
            raw = base64.urlsafe_b64decode(cleaned)
        else:
            raw = base64.b64decode(cleaned, validate=False)
    except Exception:
        return None
    return raw[:max_bytes] if raw else None


# ---------------------------------------------------------------------------
# Strict SSRF guard for returned image URLs (public https:// only)
# ---------------------------------------------------------------------------

class SSRFBlockedError(ValueError):
    """Raised when an image URL fails public-HTTPS or non-private-IP SSRF checks."""


def is_public_ip(ip_str: str) -> bool:
    """Return True iff `ip_str` is a globally routable public IPv4/IPv6 address."""
    if not isinstance(ip_str, str) or not ip_str.strip():
        return False
    clean_ip = ip_str.strip().split("%", 1)[0]
    try:
        addr = ipaddress.ip_address(clean_ip)
    except ValueError:
        return False

    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped is not None:
            return is_public_ip(str(addr.ipv4_mapped))
        if addr.sixtofour is not None and not is_public_ip(str(addr.sixtofour)):
            return False
        if addr.teredo is not None and not all(is_public_ip(str(x)) for x in addr.teredo):
            return False

    if (
        not addr.is_global
        or addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
    ):
        return False

    if isinstance(addr, ipaddress.IPv4Address):
        if addr in _CGNAT_NET or addr in _BENCHMARK_NET:
            return False
    return True


def validate_public_https_url(
    url: str,
    resolver: Callable[..., list[Any]] = socket.getaddrinfo,
) -> str:
    """Validate that `url` is a public `https://` URL resolving strictly to public global IPs."""
    if not isinstance(url, str):
        raise SSRFBlockedError("non-string url")
    s = url.strip()
    if not s or len(s) > 4096 or any(ord(ch) < 32 or ch.isspace() for ch in s):
        raise SSRFBlockedError("malformed url")

    parsed = urllib.parse.urlsplit(s)
    if parsed.scheme.lower() != "https":
        raise SSRFBlockedError(f"scheme must be https, got {parsed.scheme!r}")
    if parsed.username is not None or parsed.password is not None:
        raise SSRFBlockedError("userinfo not allowed in url")
    try:
        port = parsed.port
    except ValueError as exc:
        raise SSRFBlockedError("invalid port") from exc
    if port not in (None, 443):
        raise SSRFBlockedError(f"non-standard port blocked: {port}")

    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        raise SSRFBlockedError("missing hostname")
    if host == "localhost" or host.endswith(_BLOCKED_HOST_SUFFIXES):
        raise SSRFBlockedError(f"local hostname blocked: {host}")

    # Direct IP literal check first (rejects 127.0.0.1, 10.x, 169.254.169.254, ::1, fc00::1, etc.)
    try:
        ipaddress.ip_address(host)
        is_literal = True
    except ValueError:
        is_literal = False

    if is_literal:
        if not is_public_ip(host):
            raise SSRFBlockedError(f"non-public ip literal blocked: {host}")
        return s

    # Reject ambiguous numeric/hex/octal host shorthand or invalid labels, then DNS-resolve
    try:
        infos = resolver(host, 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise SSRFBlockedError(f"dns resolution failed for {host}") from exc

    resolved_ips = {info[4][0] for info in (infos or []) if info and len(info) >= 5 and info[4]}
    if not resolved_ips:
        raise SSRFBlockedError(f"no dns records for {host}")
    for ip_str in resolved_ips:
        if not is_public_ip(ip_str):
            raise SSRFBlockedError(f"host resolved to non-public ip: {ip_str}")
    return s


# ---------------------------------------------------------------------------
# Model selection (cheap standard image models; skip 4K/8K/ultra/video)
# ---------------------------------------------------------------------------

_LEADING_TAG_RE = re.compile(
    r"^(?:\s*(?:\[[^\]]*\]|【[^】]*】|「[^」]*」|\([^)]*\)|（[^）]*）))+\s*"
)
_VENDOR_PREFIX_RE = re.compile(r"^(?:[^/]+/)+")
_RELAY_PREFIX_RE = re.compile(
    r"^(?:ais|gck|ca|官逆|逆向|特价|渠道|按量[a-z]?|熊猫[-a-z0-9]*|最强生图|生图)[-_:：\s]+",
    re.I,
)

_SKIP_IMAGE_RE = re.compile(
    r"video|4k|8k|超分|ultra|pro[-_.\s]?max|flux[-_.]?2[-_.]?max|"
    r"sora|veo|kling|hailuo|seedance|runway|pika|luma|wan2?\.?\d?[-_.]?(?:t2v|i2v|video)|"
    r"edit|inpaint|upscale|outpaint|variation|controlnet|canny|depth|redux|fill|"
    r"audio|tts|embed|rerank|whisper|realtime|transcribe|voice|moderation|ocr|"
    r"\bvip\b|[-_]vip(?:$|[-_])|enterprise[-_]?4k|企业级4k",
    re.I,
)

# Priority order matching spec:
# flux-schnell > z-image-turbo > kolors > cogview-3-flash > gpt-image-2 > flux > seedream > dall-e-3 > cheap fallbacks
IMAGE_MODEL_PREF_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"^(?:flux[-_.]?(?:1[-_.]?)?(?:fast[-_.]?)?schnell|flux[-_.]?schnell)(?:[-_.]?\w+)?$", re.I),
    re.compile(r"^z[-_.]?image[-_.]?turbo(?:[-_.]?\w+)?$", re.I),
    re.compile(r"^z[-_.]?image(?:[-_.]?(?:fast|lite|std))?$", re.I),
    re.compile(r"^kolors(?:[-_.]?\w+)?$", re.I),
    re.compile(r"^cogview[-_.]?3[-_.]?flash(?:[-_.]?\w+)?$", re.I),
    re.compile(r"^cogview[-_.]?(?:3|4(?:[-_.]?6b)?)(?:[-_.]?plus)?$", re.I),
    re.compile(r"^gpt[-_.]?image[-_.]?2(?:[-_.]?1k|[-_.]?c|[-_.]?\d{4}[-_]?\d{2}[-_]?\d{2})?$", re.I),
    re.compile(r"^gpt[-_.]?image[-_.]?1(?:[-_.]?mini)?$", re.I),
    re.compile(r"^gpt[-_.]?image[-_.]?1\.5$", re.I),
    re.compile(r"^gpt[-_.]?image[-_.]?2\.[156](?:[-_.]?(?:flare|sunburst))?(?:[-_.]?(?:1k|c|stable|medium))?$", re.I),
    re.compile(r"^chatgpt[-_.]?image[-_.]?latest$", re.I),
    re.compile(r"^flux(?:[-_.]?(?:dev|1[-_.]?dev|klein|3[-_.]?(?:image|klein)|2[-_.]?flex|1\.1[-_.]?pro|pro))?$", re.I),
    re.compile(r"^(?:doubao[-_.]?)?seedream(?:[-_.]?image)?[-_.]?v?[345](?:[-_.]?\d)?(?:[-_.]?(?:lite|flash|pro|x|\d{6}))*$", re.I),
    re.compile(r"^dall[-_.]?e[-_.]?3$", re.I),
    re.compile(r"^dall[-_.]?e[-_.]?2$", re.I),
    re.compile(r"^qwen[-_.]?image(?:[-_.]?[\d.]+)?$", re.I),
    re.compile(r"^imagen[-_.]?[34](?:[-_.]?(?:fast|generate))?(?:[-_.]?\d{3})?$", re.I),
    re.compile(r"^grok[-_.]?imagine(?:[-_.]?image)?(?:[-_.]?(?:lite|2\.0|quality))?$", re.I),
    re.compile(r"^(?:sdxl|sd3(?:\.5)?|stable[-_.]?diffusion(?:[-_.]?xl)?|ideogram|image[-_.]?01)(?:[-_.]?\w+)?$", re.I),
    re.compile(r"^gpt[-_.]?5(?:\.\d)?[-_.]?image(?:[-_.]?(?:mini|2))?$", re.I),
    re.compile(r"^(?:gemini[-_.]?)?nano[-_.]?banana(?:[-_.]?[123](?:\.\d)?)?$", re.I),
]


def is_safe_model_name(model: Any) -> bool:
    if not isinstance(model, str):
        return False
    s = model.strip()
    if not (2 <= len(s) <= 47):
        return False
    if "@" in s or "\n" in s or "\r" in s:
        return False
    if CPT.SECRET.search(s):
        return False
    return True


def is_expensive_or_video_model(model: str) -> bool:
    if not isinstance(model, str):
        return True
    return bool(_SKIP_IMAGE_RE.search(model))


def strip_model_decorators(raw: str) -> str:
    s = raw.strip()
    s = _LEADING_TAG_RE.sub("", s)
    s = _VENDOR_PREFIX_RE.sub("", s)
    # Strip trailing square-bracket numeric slot suffixes like `gpt-image-2[7]`? Keep exact in core check
    s = re.sub(r"\[\d+\]$", "", s)
    for _ in range(3):
        nxt = _RELAY_PREFIX_RE.sub("", s)
        if nxt == s:
            break
        s = nxt
    return s.strip()


def pick_image_model(
    model_ids: Iterable[str],
    model_prices: dict[str, float] | None = None,
    max_per_call_cost: float | None = None,
) -> str | None:
    """Pick 1 cheap standard image model from a station's catalog, skipping 4K/video/expensive models."""
    cleaned: list[str] = []
    seen: set[str] = set()
    for m in model_ids:
        if not is_safe_model_name(m):
            continue
        s = m.strip()
        if s in seen or is_expensive_or_video_model(s):
            continue
        if model_prices and s in model_prices and max_per_call_cost is not None:
            if model_prices[s] > max_per_call_cost:
                continue
        seen.add(s)
        cleaned.append(s)

    if not cleaned:
        return None

    # Pass 1: plain untagged models; Pass 2: vendor/tag-decorated models
    for allow_decorated in (False, True):
        for pat in IMAGE_MODEL_PREF_PATTERNS:
            for m in cleaned:
                is_decorated = bool(
                    _LEADING_TAG_RE.match(m)
                    or "/" in m
                    or _RELAY_PREFIX_RE.match(m)
                    or re.search(r"\[\d+\]$", m)
                )
                if not allow_decorated and is_decorated:
                    continue
                core = strip_model_decorators(m)
                if pat.match(core):
                    return m
    return None


# ---------------------------------------------------------------------------
# Transport layer (stdlib urllib, zero redirects on gen, SSRF-guarded URL fetch)
# ---------------------------------------------------------------------------

@dataclass
class GenTransportResult:
    status_code: int
    content_type: str = ""
    body_bytes: bytes = b""
    t0: float = 0.0
    end_t: float = 0.0
    error_kind: str | None = None


@dataclass
class ImageFetchResult:
    ok: bool
    status_code: int = 0
    data: bytes = b""
    error_kind: str | None = None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def _build_opener(proxy: str | None) -> urllib.request.OpenerDirector:
    handlers: list[Any] = [
        urllib.request.HTTPSHandler(context=SSL_CTX),
        _NoRedirect(),
    ]
    if proxy:
        handlers.insert(0, urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener(*handlers)


class UrllibImageTransport:
    """Minimal stdlib HTTP transport with strict single-image cap, _NoRedirect, and SSRF guard."""

    def __init__(
        self,
        proxy: str | None = None,
        resolver: Callable[..., list[Any]] = socket.getaddrinfo,
    ) -> None:
        self.proxy = proxy
        self.resolver = resolver

    def post_image_generation(
        self,
        url: str,
        api_key: str,
        payload: dict[str, Any],
        timeout: float,
    ) -> GenTransportResult:
        if payload.get("n") != 1:
            raise ValueError("n must be strictly 1")
        if payload.get("size") != REQUESTED_PX:
            raise ValueError(f"size must be strictly {REQUESTED_PX}")
        model = payload.get("model")
        if not is_safe_model_name(model) or is_expensive_or_video_model(str(model)):
            raise ValueError("unsafe or disallowed image model")

        opener = _build_opener(self.proxy)
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": UA,
            },
        )
        t0 = time.perf_counter()
        try:
            with opener.open(req, timeout=timeout) as resp:
                code = int(getattr(resp, "status", 200) or 200)
                ctype = (resp.headers.get("content-type") or "").lower()
                raw = resp.read(MAX_GEN_RESPONSE_BYTES)
                return GenTransportResult(
                    status_code=code,
                    content_type=ctype,
                    body_bytes=raw,
                    t0=t0,
                    end_t=time.perf_counter(),
                )
        except urllib.error.HTTPError as exc:
            err_bytes = b""
            try:
                err_bytes = exc.read(4096)
            except Exception:
                err_bytes = b""
            return GenTransportResult(
                status_code=int(exc.code),
                content_type=(exc.headers.get("content-type") or "").lower() if exc.headers else "",
                body_bytes=err_bytes,
                t0=t0,
                end_t=time.perf_counter(),
                error_kind="redirect" if 300 <= exc.code < 400 else None,
            )
        except (TimeoutError, socket.timeout):
            return GenTransportResult(status_code=0, t0=t0, end_t=time.perf_counter(), error_kind="timeout")
        except (urllib.error.URLError, OSError, HTTPException) as exc:
            kind = "timeout" if isinstance(getattr(exc, "reason", None), (TimeoutError, socket.timeout)) else "network"
            return GenTransportResult(status_code=0, t0=t0, end_t=time.perf_counter(), error_kind=kind)

    def fetch_image_head(
        self,
        url: str,
        timeout: float,
        max_bytes: int = MAX_IMAGE_BYTES,
    ) -> ImageFetchResult:
        """Download at most `max_bytes` (<= 64KB) from a strictly validated public `https://` URL."""
        cap = max(1, min(int(max_bytes), MAX_IMAGE_BYTES))
        current_url = url
        opener = _build_opener(self.proxy)

        for hop in range(MAX_REDIRECT_HOPS + 1):
            try:
                safe_url = validate_public_https_url(current_url, resolver=self.resolver)
            except SSRFBlockedError:
                return ImageFetchResult(ok=False, status_code=0, error_kind="ssrf_blocked")

            req = urllib.request.Request(
                safe_url,
                method="GET",
                headers={
                    "Range": f"bytes=0-{cap - 1}",
                    "Accept": "image/*,*/*;q=0.8",
                    "User-Agent": UA,
                },
            )
            try:
                with opener.open(req, timeout=timeout) as resp:
                    code = int(getattr(resp, "status", 200) or 200)
                    raw = resp.read(cap)
                    return ImageFetchResult(ok=True, status_code=code, data=raw[:cap])
            except urllib.error.HTTPError as exc:
                code = int(exc.code)
                if code in (301, 302, 303, 307, 308) and hop < MAX_REDIRECT_HOPS:
                    loc = exc.headers.get("location") if exc.headers else None
                    if isinstance(loc, str) and loc.strip():
                        current_url = urllib.parse.urljoin(safe_url, loc.strip())
                        continue
                return ImageFetchResult(ok=False, status_code=code, error_kind=f"img_http_{code}")
            except (TimeoutError, socket.timeout):
                return ImageFetchResult(ok=False, status_code=0, error_kind="img_timeout")
            except (urllib.error.URLError, OSError, HTTPException) as exc:
                kind = (
                    "img_timeout"
                    if isinstance(getattr(exc, "reason", None), (TimeoutError, socket.timeout))
                    else "img_network"
                )
                return ImageFetchResult(ok=False, status_code=0, error_kind=kind)

        return ImageFetchResult(ok=False, status_code=0, error_kind="img_too_many_redirects")


# ---------------------------------------------------------------------------
# Candidate loading (strictly read-only DB + active stations.json rank order)
# ---------------------------------------------------------------------------

def parse_usd_balance(sys_type: str, raw_q: str, quota_per_unit: float = 500_000.0) -> float | None:
    """Parse free-gift balance in USD-equivalent units from vault `quota_info`."""
    qpu = quota_per_unit if (isinstance(quota_per_unit, (int, float)) and math.isfinite(quota_per_unit) and quota_per_unit > 0) else 500_000.0
    try:
        q = json.loads(raw_q)
    except Exception:
        return None
    if isinstance(q, bool):
        return None
    if isinstance(q, (int, float)):
        if not math.isfinite(q):
            return None
        return float(q) if sys_type == "sub2api" else float(q) / qpu
    if not isinstance(q, dict):
        return None

    if sys_type == "sub2api" or ("balance" in q and "quota" not in q):
        v = q.get("balance")
        if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
            return float(v)
        return None

    if "quota" in q:
        v = q.get("quota")
        if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
            return float(v) / qpu
    if "balance" in q:
        v = q.get("balance")
        if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
            return float(v)
    return None


@contextmanager
def open_vault_readonly(vault_db: Path):
    uri = vault_db.resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=15.0)) as conn:
        conn.execute("PRAGMA query_only = ON")
        conn.row_factory = sqlite3.Row
        yield conn


def load_active_station_order(stations_path: Path) -> dict[str, int]:
    """Return {domain: default_recommendation_rank_index} for active stations in stations.json."""
    if not stations_path.is_file():
        return {}
    doc = json.loads(stations_path.read_text(encoding="utf-8"))
    rows = doc.get("rows") if isinstance(doc, dict) else None
    if not isinstance(rows, list):
        return {}
    cols = doc.get("columns") if isinstance(doc.get("columns"), list) else None
    idx_dom = cols.index("domain") if (cols and "domain" in cols) else 0
    idx_status = cols.index("status") if (cols and "status" in cols) else 5

    order: dict[str, int] = {}
    for rank, row in enumerate(rows):
        if isinstance(row, dict):
            dom = str(row.get("domain") or "").strip().lower()
            status = str(row.get("status") or "active").strip().lower()
        elif isinstance(row, list) and len(row) > idx_dom:
            dom = str(row[idx_dom] or "").strip().lower()
            status = str(row[idx_status] or "active").strip().lower() if len(row) > idx_status else "active"
        else:
            continue
        if dom and status == "active" and dom not in order:
            order[dom] = rank
    return order


def _load_raw_station_meta(
    raw_dir: Path,
    domain: str,
    default_group: str = "default",
) -> tuple[float, list[str], dict[str, float]]:
    """Return (quota_per_unit, default_group_models, per_call_price_map) from data/raw/<dom>.json.gz."""
    p = raw_dir / f"{domain}.json.gz"
    if not p.is_file():
        return 500_000.0, [], {}
    try:
        doc = json.loads(gzip.decompress(p.read_bytes()).decode("utf-8"))
        if not isinstance(doc, dict):
            return 500_000.0, [], {}
        st = doc.get("status") or {}
        sq = st.get("quota_per_unit") if isinstance(st, dict) else None
        qpu = float(sq) if isinstance(sq, (int, float)) and not isinstance(sq, bool) and sq > 0 else 500_000.0

        pricing = doc.get("pricing") or {}
        data = pricing.get("data") if isinstance(pricing, dict) else None
        if not isinstance(data, list):
            return qpu, [], {}

        gr_map = pricing.get("group_ratio") if isinstance(pricing, dict) else None
        grp_ratio = 1.0
        if isinstance(gr_map, dict):
            raw_r = gr_map.get(default_group) if default_group in gr_map else gr_map.get("default")
            if isinstance(raw_r, (int, float)) and not isinstance(raw_r, bool) and math.isfinite(raw_r) and raw_r > 0:
                grp_ratio = float(raw_r)

        models: list[str] = []
        prices: dict[str, float] = {}
        for item in data:
            if not isinstance(item, dict):
                continue
            m = item.get("model_name")
            if not isinstance(m, str) or not m.strip():
                continue
            m_clean = m.strip()
            grps = item.get("enable_groups")
            if isinstance(grps, list) and grps:
                if (default_group and default_group in grps) or "default" in grps:
                    models.append(m_clean)
                else:
                    continue
            else:
                models.append(m_clean)

            qt = item.get("quota_type")
            mp = item.get("model_price")
            if qt == 1 and isinstance(mp, (int, float)) and not isinstance(mp, bool) and math.isfinite(mp) and mp > 0:
                prices[m_clean] = float(mp) * grp_ratio
        return qpu, models, prices
    except Exception:
        return 500_000.0, [], {}


def load_candidates(
    vault_db: Path,
    limit: int,
    min_balance: float = MIN_BALANCE_USD,
    stations_path: Path = STATIONS_PATH,
    postlogin_facts: Path = POSTLOGIN_FACTS,
    raw_dir: Path = RAW_DIR,
) -> list[dict[str, Any]]:
    """Load Top-N active stations with free balance >= `min_balance` and a cheap image model."""
    active_order = load_active_station_order(stations_path)
    pf_stations: dict[str, Any] = {}
    if postlogin_facts.is_file():
        pf_stations = json.loads(postlogin_facts.read_text(encoding="utf-8")).get("stations", {})

    with open_vault_readonly(vault_db) as conn:
        rows = conn.execute(
            "SELECT domain, system_type, api_key, quota_info FROM stations "
            "WHERE status='LOGGED_IN' AND api_key IS NOT NULL AND length(trim(api_key)) >= 8 "
            "AND quota_info IS NOT NULL AND length(trim(quota_info)) > 0"
        ).fetchall()

    # Preliminary active & L2-status filter, sorted by stations.json default rank
    prelim: list[tuple[int, str, str, str, str, dict[str, Any] | None]] = []
    for r in rows:
        dom = str(r["domain"] or "").strip().lower()
        if not dom or dom == "agentied.top" or dom not in active_order or not CPT.valid_host(dom):
            continue
        sys_type = str(r["system_type"] or "").strip().lower()
        pf = pf_stations.get(dom)
        if isinstance(pf, dict):
            if pf.get("l2_state") != "ok":
                continue
        else:
            pf = None
        prelim.append(
            (active_order[dom], dom, str(r["api_key"]).strip(), sys_type, str(r["quota_info"] or ""), pf)
        )

    prelim.sort(key=lambda x: (x[0], x[1]))

    cands: list[dict[str, Any]] = []
    for rank, dom, api_key, sys_type, raw_q, pf in prelim:
        if len(cands) >= limit:
            break

        # Fast pre-check before touching gz file (if default qpu=500000 already gives 0, skip only when raw_q == 0)
        def_grp = str((pf or {}).get("user_default_group") or "default")
        qpu, raw_models, price_map = _load_raw_station_meta(raw_dir, dom, def_grp)
        bal = parse_usd_balance(sys_type, raw_q, quota_per_unit=qpu)
        if bal is None or bal < min_balance:
            continue

        l2_sample = ((pf.get("l2_models") or {}).get("sample") or []) if isinstance(pf, dict) else []
        # Cap per-call price so we never pick an unaffordable or ultra-expensive image model
        max_cost = min(bal * 0.8, 1.0)
        picked = pick_image_model(l2_sample, model_prices=price_map, max_per_call_cost=max_cost)
        if not picked:
            picked = pick_image_model(raw_models, model_prices=price_map, max_per_call_cost=max_cost)
        if not picked:
            continue

        cands.append(
            {
                "domain": dom,
                "origin": f"https://{dom}",
                "api_key": api_key,
                "model": picked,
                "balance": round(bal, 4),
                "rank": rank,
            }
        )
    return cands


# ---------------------------------------------------------------------------
# Response parsing & single-station execution
# ---------------------------------------------------------------------------

_TRUNCATED_B64_RE = re.compile(r'"b64_json"\s*:\s*"([A-Za-z0-9+/=_\-\\r\\n\s]{24,96000})')
_TRUNCATED_URL_RE = re.compile(r'"url"\s*:\s*"(https://[^"\s]{8,4096})"')


def _extract_image_item(body_bytes: bytes) -> tuple[str | None, str | None]:
    """Return (b64_json, image_url) from `/v1/images/generations` JSON body (handles huge truncated b64)."""
    text = body_bytes.decode("utf-8", "replace")
    try:
        obj = json.loads(text)
    except Exception:
        # Handle huge higherRes b64_json responses truncated at MAX_GEN_RESPONSE_BYTES
        if '"data"' in text[:1024] or '"b64_json"' in text[:4096]:
            m_b64 = _TRUNCATED_B64_RE.search(text[:131_072])
            if m_b64:
                return m_b64.group(1).replace("\\n", "").replace("\\r", ""), None
            m_url = _TRUNCATED_URL_RE.search(text[:16_384])
            if m_url:
                return None, m_url.group(1)
        return None, None

    if not isinstance(obj, dict):
        return None, None
    data = obj.get("data")
    if not isinstance(data, list) or not data or not isinstance(data[0], dict):
        return None, None
    item = data[0]
    b64_val = item.get("b64_json") if isinstance(item.get("b64_json"), str) and item.get("b64_json").strip() else None
    url_val = item.get("url") if isinstance(item.get("url"), str) and item.get("url").strip() else None
    return b64_val, url_val


def probe_station(
    cand: dict[str, Any],
    transport: Any,
    timeout: float = 30.0,
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    """Send 1 cheap 1024x1024 image generation call and verify true returned pixel dimensions."""
    dom = str(cand["domain"]).strip().lower()
    model = str(cand["model"]).strip()
    api_key = str(cand["api_key"]).strip()
    url = f"{cand['origin'].rstrip('/')}/v1/images/generations"

    if not CPT.valid_host(dom) or not is_safe_model_name(model) or is_expensive_or_video_model(model):
        return {"domain": dom, "retained": False, "reason": "unsafe_target"}

    payload = {
        "model": model,
        "prompt": PROMPT,
        "n": 1,
        "size": REQUESTED_PX,
    }
    res: GenTransportResult = transport.post_image_generation(url, api_key, payload, timeout=timeout)
    if res.status_code != 200:
        reason = res.error_kind or f"http_{res.status_code}"
        return {"domain": dom, "retained": False, "reason": reason}

    latency_ms = max(1, int(round((res.end_t - res.t0) * 1000)))
    dims: tuple[int, int] | None = None
    reason = "invalid_response"

    if res.content_type.startswith("image/"):
        dims = detect_image_dimensions(res.body_bytes[:MAX_IMAGE_BYTES])
        if dims is None:
            reason = "unparseable_binary_image"
    else:
        b64_val, img_url = _extract_image_item(res.body_bytes)
        if b64_val:
            head = decode_b64_image_head(b64_val, max_bytes=MAX_IMAGE_BYTES)
            if head:
                dims = detect_image_dimensions(head)
            if dims is None:
                reason = "unparseable_b64"

        if dims is None and img_url:
            if img_url.lower().startswith("data:image/"):
                head = decode_b64_image_head(img_url, max_bytes=MAX_IMAGE_BYTES)
                if head:
                    dims = detect_image_dimensions(head)
                if dims is None:
                    reason = "unparseable_data_uri"
            else:
                img_res: ImageFetchResult = transport.fetch_image_head(
                    img_url,
                    timeout=min(timeout, 20.0),
                    max_bytes=MAX_IMAGE_BYTES,
                )
                if img_res.ok and img_res.data:
                    dims = detect_image_dimensions(img_res.data[:MAX_IMAGE_BYTES])
                    if dims is None:
                        reason = "unparseable_url_image"
                else:
                    reason = img_res.error_kind or f"img_http_{img_res.status_code}"
        elif dims is None and not b64_val:
            reason = "no_image_payload"

    if dims is None:
        return {"domain": dom, "retained": False, "reason": reason}

    w, h = dims
    now = (now_fn() if now_fn else datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)
    record: dict[str, Any] = {
        "probedAt": now.isoformat().replace("+00:00", "Z"),
        "imageModel": model,
        "requestedPx": REQUESTED_PX,
        "imageActualPx": f"{w}x{h}",
        "imageLatencyMs": latency_ms,
    }
    try:
        CPT.checked_json(record, secrets=(api_key,))
    except ValueError:
        return {"domain": dom, "retained": False, "reason": "secret_guard"}

    return {"domain": dom, "retained": True, "record": record, "reason": "ok"}


# ---------------------------------------------------------------------------
# Document builder & sanitized atomic writer
# ---------------------------------------------------------------------------

def build_output_document(
    attempted: int,
    by_domain: dict[str, dict[str, Any]],
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    ordered = {k: by_domain[k] for k in sorted(by_domain)}
    now = (now_fn() if now_fn else datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0)

    exact1024 = 0
    downscaled = 0
    higher_res = 0
    for rec in ordered.values():
        px = str(rec.get("imageActualPx") or "")
        m = re.fullmatch(r"(\d+)x(\d+)", px)
        if not m:
            continue
        bucket = classify_resolution(int(m.group(1)), int(m.group(2)))
        if bucket == "exact1024":
            exact1024 += 1
        elif bucket == "downscaled":
            downscaled += 1
        else:
            higher_res += 1

    return {
        "schema": SCHEMA_VERSION,
        "generatedAt": now.isoformat().replace("+00:00", "Z"),
        "stats": {
            "attempted": int(attempted),
            "probed": len(ordered),
            "exact1024": exact1024,
            "downscaled": downscaled,
            "higherRes": higher_res,
        },
        "byDomain": ordered,
    }


def write_sanitized_output(doc: dict[str, Any], out_path: Path, secrets: Iterable[str] = ()) -> str:
    """Validate document with CPT.checked_json (0 secret leaks) and write atomically."""
    secret_list = [s for s in secrets if isinstance(s, str) and s]
    CPT.checked_json(doc, secrets=secret_list)
    CPT.checked_json(doc)
    pretty = json.dumps(doc, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if CPT.SECRET.search(pretty) or any(s in pretty for s in secret_list):
        raise ValueError("unsafe output blocked")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile(dir=out_path.parent, delete=False, suffix=".tmp")
    tmp_path = Path(tmp.name)
    try:
        with tmp:
            tmp.write(pretty.encode("utf-8"))
        tmp_path.replace(out_path)
    finally:
        tmp_path.unlink(missing_ok=True)
    return pretty


def run_batch(
    cands: list[dict[str, Any]],
    transport: Any,
    concurrency: int = 6,
    timeout: float = 30.0,
    now_fn: Callable[[], datetime] | None = None,
) -> tuple[dict[str, Any], dict[str, int]]:
    by_domain: dict[str, dict[str, Any]] = {}
    reasons: dict[str, int] = {}
    t_start = time.time()

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, concurrency)) as ex:
        futs = {
            ex.submit(probe_station, c, transport, timeout, now_fn): c["domain"]
            for c in cands
        }
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            done += 1
            dom = futs[fut]
            try:
                res = fut.result()
            except Exception as exc:
                res = {"domain": dom, "retained": False, "reason": type(exc).__name__}
            if res.get("retained") and isinstance(res.get("record"), dict):
                by_domain[dom] = res["record"]
            else:
                r = str(res.get("reason") or "err")
                reasons[r] = reasons.get(r, 0) + 1
            if done % 10 == 0 or done == len(cands):
                print(
                    f"  img-probe {done}/{len(cands)} ({time.time() - t_start:.1f}s) | "
                    f"probed={len(by_domain)} | skipped={dict(sorted(reasons.items(), key=lambda kv: -kv[1])[:5])}",
                    flush=True,
                )

    doc = build_output_document(attempted=len(cands), by_domain=by_domain, now_fn=now_fn)
    return doc, reasons


def main() -> None:
    ap = argparse.ArgumentParser(
        description="Zero-cash L3 multimodal image truth prober (real pixel resolution + latency)"
    )
    ap.add_argument("--vault-db", type=Path, default=DEFAULT_VAULT_DB)
    ap.add_argument("--stations-json", type=Path, default=STATIONS_PATH)
    ap.add_argument("--postlogin-facts", type=Path, default=POSTLOGIN_FACTS)
    ap.add_argument("--raw-dir", type=Path, default=RAW_DIR)
    ap.add_argument("--min-balance", type=float, default=MIN_BALANCE_USD)
    ap.add_argument("--limit", type=int, default=100)
    ap.add_argument("--concurrency", type=int, default=6)
    ap.add_argument("--timeout", type=float, default=30.0)
    ap.add_argument("--proxy", default=os.environ.get("RP_SWEEP_PROXY", "http://127.0.0.1:7890"))
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    proxy = args.proxy if args.proxy and args.proxy.lower() != "none" else None
    cands = load_candidates(
        vault_db=args.vault_db,
        limit=max(1, args.limit),
        min_balance=max(0.25, args.min_balance),
        stations_path=args.stations_json,
        postlogin_facts=args.postlogin_facts,
        raw_dir=args.raw_dir,
    )
    print(
        f"L3 image-truth candidates: {len(cands)} (limit={args.limit}, min_bal={max(0.25, args.min_balance):.2f}, "
        f"concurrency={args.concurrency}, timeout={args.timeout}s, proxy={'on' if proxy else 'off'})",
        flush=True,
    )
    if args.dry_run:
        for i, c in enumerate(cands[:30], 1):
            print(f"  [{i:02d}] rank={c['rank']} {c['domain']} bal=${c['balance']:.2f} -> {c['model']}")
        return

    transport = UrllibImageTransport(proxy=proxy)
    doc, reasons = run_batch(
        cands=cands,
        transport=transport,
        concurrency=args.concurrency,
        timeout=args.timeout,
    )
    secrets = [c["api_key"] for c in cands]
    write_sanitized_output(doc, args.out, secrets=secrets)
    st = doc["stats"]
    px_dist: dict[str, int] = {}
    for rec in doc["byDomain"].values():
        px = rec["imageActualPx"]
        px_dist[px] = px_dist.get(px, 0) + 1
    print(
        f"DONE -> {args.out}\n"
        f"  stats={json.dumps(st, ensure_ascii=False)}\n"
        f"  px_dist={json.dumps(dict(sorted(px_dist.items(), key=lambda kv: -kv[1])), ensure_ascii=False)}\n"
        f"  skipped={reasons}",
        flush=True,
    )


if __name__ == "__main__":
    main()
