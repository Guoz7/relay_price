"""Collect slow-changing trust signals per station -> data/intel.json (cached, refreshed weekly).

Signals (all public, read-only):
- domain age: authoritative IANA RDAP bootstrap per-TLD endpoints (fallback rdap.org),
  or CNNIC port-43 WHOIS for .cn (dates/registrar only, PII stripped)
- traffic rank presence: Tranco API, local Cisco Umbrella / Majestic Million CSVs
- independent discovery sources: how many aggregators / communities / forums list the station
  (from priceai-research relay-hub DB, plus directory listings found by tools/mine_sources.py;
   links from other relay stations are kept as `linked_from` and do not count as independent listings)

Usage:
  python tools/intel.py                  # full weekly refresh (RDAP + Tranco)
  python tools/intel.py --rdap-only      # fast authoritative per-TLD RDAP/WHOIS age backfill
  python tools/intel.py --no-network     # refresh local discovery sources & CSV ranks only
  python tools/intel.py --force          # re-check everything
"""

from __future__ import annotations

import argparse
import gzip
import io
import json
import os
import re
import socket
import sqlite3
import ssl
import sys
import threading
import time
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from concurrent.futures import TimeoutError as FuturesTimeout
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
RAW = DATA / "raw"
OUT = DATA / "intel.json"
RDAP_CACHE = DATA / "rdap-bootstrap.json"
RANK_CACHE = DATA / "rank-cache"
RDAP_BOOTSTRAP_URL = "https://data.iana.org/rdap/dns.json"
TRANCO_LATEST_URL = "https://tranco-list.eu/api/lists/date/latest"
TRANCO_BULK_URL = "https://tranco-list.eu/download/daily/top-1m.csv.zip"
UMBRELLA_BULK_URL = "https://s3-us-west-1.amazonaws.com/umbrella-static/top-1m.csv.zip"
MAJESTIC_BULK_URL = "https://downloads.majestic.com/majestic_million.csv"
CRUX_BULK_URL = "https://raw.githubusercontent.com/zakird/crux-top-lists/main/data/global/current.csv.gz"
CRUX_REGION_URLS = (
    ("cn", "https://raw.githubusercontent.com/zakird/crux-top-lists/main/data/country/cn/202610.csv.gz"),
    ("hk", "https://raw.githubusercontent.com/zakird/crux-top-lists/main/data/country/hk/202610.csv.gz"),
    ("sg", "https://raw.githubusercontent.com/zakird/crux-top-lists/main/data/country/sg/202610.csv.gz"),
)
BUILTWITH_BULK_URL = "https://builtwith.com/dl/builtwith-top1m.zip"
NETAPI_BULK_URL = "https://netapi.com/netapi_top1mln.csv"
MAX_RANK_AGE = timedelta(days=7)
HUB_TOOLS = ROOT.parent / "priceai-research" / "tools"
HUB_DB = ROOT.parent / "priceai-research" / "data" / "relay-hub.sqlite3"
if HUB_TOOLS.exists():
    sys.path.insert(0, str(HUB_TOOLS))

try:
    import relay_intel  # type: ignore  # noqa: E402
except ImportError:
    relay_intel = None  # type: ignore[assignment]

sys.path.insert(0, str(Path(__file__).resolve().parent))
import psl  # noqa: E402

MAX_AGE = timedelta(days=7)
RDAP_MAX_AGE = timedelta(days=30)
MINE_SOURCES = DATA / "mine-sources.json"

_SSL_CTX = ssl.create_default_context()
_OPENER = urllib.request.build_opener(urllib.request.HTTPSHandler(context=_SSL_CTX))
_HDR = {
    "User-Agent": "Mozilla/5.0 (compatible; RelayPriceBot/0.2; +https://agentied.work/about/)",
    "Accept": "application/rdap+json, application/json, text/plain;q=0.8",
}
_HOST_LOCKS: dict[str, threading.Lock] = {}
_HOST_NEXT_AT: dict[str, float] = {}


def _throttle_host(host: str, min_gap: float = 0.18) -> None:
    lock = _HOST_LOCKS.setdefault(host, threading.Lock())
    with lock:
        now_m = time.monotonic()
        wait = _HOST_NEXT_AT.get(host, 0.0) - now_m
        if wait > 0:
            time.sleep(wait)
        _HOST_NEXT_AT[host] = time.monotonic() + min_gap


def _backoff_host(host: str, delay: float) -> None:
    lock = _HOST_LOCKS.setdefault(host, threading.Lock())
    with lock:
        _HOST_NEXT_AT[host] = max(_HOST_NEXT_AT.get(host, 0.0), time.monotonic() + delay)


def _http_get_json(url: str, timeout: float = 6.0) -> tuple[int | None, Any]:
    req = urllib.request.Request(url, headers=_HDR)
    try:
        with _OPENER.open(req, timeout=timeout) as r:
            raw = r.read(1_500_000).decode("utf-8", "ignore")
            try:
                return int(r.status), json.loads(raw)
            except ValueError:
                return int(r.status), None
    except urllib.error.HTTPError as e:
        return int(e.code), None
    except Exception:  # noqa: BLE001
        return None, None


def parse_rdap_bootstrap(doc: Any) -> dict[str, str]:
    """Build {tld -> normalized https RDAP base URL} from IANA dns.json."""
    out: dict[str, str] = {}
    if not isinstance(doc, dict):
        return out
    for svc in doc.get("services") or []:
        if not (isinstance(svc, list) and len(svc) >= 2):
            continue
        tlds, urls = svc[0], svc[1]
        if not (isinstance(tlds, list) and isinstance(urls, list)):
            continue
        base = next((str(u).strip() for u in urls if isinstance(u, str) and str(u).strip().startswith("https://")), "")
        if not base:
            base = next((str(u).strip() for u in urls if isinstance(u, str) and str(u).strip().startswith("http")), "")
        if not base:
            continue
        if not base.endswith("/"):
            base += "/"
        for tld in tlds:
            t = str(tld or "").strip().lower().lstrip(".")
            if t:
                out.setdefault(t, base)
    return out


def load_rdap_bootstrap(cache_path: Path = RDAP_CACHE, max_age_days: int = 30) -> dict[str, str]:
    """Load cached IANA RDAP bootstrap map or download once if missing/stale."""
    doc: Any = None
    if cache_path.exists():
        try:
            age_s = time.time() - cache_path.stat().st_mtime
            if age_s <= max_age_days * 86400:
                doc = json.loads(cache_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            doc = None
    if doc is None:
        code, fetched = _http_get_json(RDAP_BOOTSTRAP_URL, timeout=10.0)
        if code == 200 and isinstance(fetched, dict) and fetched.get("services"):
            doc = fetched
            try:
                cache_path.parent.mkdir(parents=True, exist_ok=True)
                cache_path.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
            except Exception:  # noqa: BLE001
                pass
        elif cache_path.exists():
            try:
                doc = json.loads(cache_path.read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                doc = None
    return parse_rdap_bootstrap(doc)


def _parse_iso_dt(raw: str | None) -> datetime | None:
    if not raw:
        return None
    s = str(raw).strip().replace("Z", "+00:00")
    for fmt in (None, "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d"):
        try:
            dt = datetime.fromisoformat(s) if fmt is None else datetime.strptime(s, fmt)
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except Exception:
            continue
    return None


def _extract_registrar_rdap(rdap: dict[str, Any]) -> str | None:
    for ent in rdap.get("entities") or []:
        if not isinstance(ent, dict) or "registrar" not in (ent.get("roles") or []):
            continue
        vcard = ent.get("vcardArray")
        if isinstance(vcard, list) and len(vcard) >= 2 and isinstance(vcard[1], list):
            for prop in vcard[1]:
                if isinstance(prop, list) and len(prop) >= 4 and prop[0] == "fn":
                    val = str(prop[3]).strip()[:80]
                    if val:
                        return val
        if ent.get("handle"):
            return str(ent["handle"]).strip()[:80]
    return None


def parse_rdap_domain(rdap: Any, now: datetime) -> dict[str, Any]:
    """Extract registration date, expiration date, age in days, and registrar name from RDAP JSON."""
    if not isinstance(rdap, dict):
        return {"domain_registered_at": None, "domain_expires_at": None, "domain_age_days": None, "registrar": None}
    events = {e.get("eventAction"): e.get("eventDate") for e in (rdap.get("events") or []) if isinstance(e, dict)}
    reg_dt = _parse_iso_dt(events.get("registration") or events.get("registered"))
    exp_dt = _parse_iso_dt(events.get("expiration"))
    age_days = max(0, int((now - reg_dt).total_seconds() // 86400)) if reg_dt else None
    if age_days is not None and (age_days > 11500 or reg_dt > now):
        reg_dt, age_days = None, None
    return {
        "domain_registered_at": reg_dt.strftime("%Y-%m-%d") if reg_dt else None,
        "domain_expires_at": exp_dt.strftime("%Y-%m-%d") if exp_dt else None,
        "domain_age_days": age_days,
        "registrar": _extract_registrar_rdap(rdap),
    }


_WHOIS_SERVERS = {
    "top": "whois.nic.top",
    "io": "whois.nic.io",
    "me": "whois.nic.me",
    "cn": "whois.cnnic.cn",
    "hk": "whois.hkirc.hk",
    "de": "whois.denic.de",
    "cc": "ccwhois.verisign-grs.com",
    "vip": "whois.nic.vip",
    "xyz": "whois.nic.xyz",
    "icu": "whois.nic.icu",
    "ai": "whois.nic.ai",
    "org": "whois.publicinterestregistry.org",
    "com": "whois.verisign-grs.com",
    "net": "whois.verisign-grs.com",
    "co": "whois.registry.co",
    "pro": "whois.nic.pro",
    "club": "whois.nic.club",
    "site": "whois.nic.site",
    "online": "whois.nic.online",
    "store": "whois.nic.store",
    "fun": "whois.nic.fun",
    "space": "whois.nic.space",
    "tech": "whois.nic.tech",
    "cloud": "whois.nic.cloud",
    "dev": "whois.nic.google",
    "app": "whois.nic.google",
    "asia": "whois.nic.asia",
    "info": "whois.nic.info",
    "biz": "whois.nic.biz",
    "link": "whois.uniregistry.net",
    "live": "whois.nic.live",
    "work": "whois.nic.work",
    "shop": "whois.nic.shop",
    "life": "whois.nic.life",
    "world": "whois.nic.world",
    "today": "whois.nic.today",
    "us": "whois.nic.us",
    "im": "whois.nic.im",
    "sh": "whois.nic.sh",
    "la": "whois.nic.la",
    "ru": "whois.tcinet.ru",
    "su": "whois.tcinet.ru",
    "nz": "whois.irs.net.nz",
    "cat": "whois.nic.cat",
    "my": "whois.mynic.my",
    "si": "whois.register.si",
    "ua": "whois.ua",
    "it": "whois.nic.it",
}


def _parse_whois_dt(raw: str | None) -> datetime | None:
    if not raw:
        return None
    s = re.sub(r"\s+(?:UTC|GMT)\s*$", "", str(raw).strip(), flags=re.I).strip()
    dt = _parse_iso_dt(s)
    if dt:
        return dt
    for fmt in ("%d-%m-%Y", "%Y.%m.%d", "%Y/%m/%d", "%Y-%m-%d %H:%M:%S.%f", "%d-%b-%Y"):
        try:
            return datetime.strptime(s[:26], fmt).replace(tzinfo=timezone.utc)
        except Exception:
            continue
    return None


def parse_generic_whois(txt: str, now: datetime) -> dict[str, Any]:
    """Extract registration date, expiration date, age_days, and registrar from port-43 WHOIS text (no PII)."""
    reg_dt: datetime | None = None
    exp_dt: datetime | None = None
    registrar: str | None = None
    for rx in (
        r"(?:Creation Date|Created On|Created Date|Registration Time|Domain Name Commencement Date|Registered on)\s*:\s*([^\r\n]+)",
    ):
        m = re.search(rx, txt or "", re.I)
        if m:
            reg_dt = _parse_whois_dt(m.group(1))
            if reg_dt:
                break
    m_exp = re.search(
        r"(?:Registry Expiry Date|Registrar Registration Expiration Date|Registrar Expiry Date|Expiration Time|Expiry Date|Expiration Date)\s*:\s*([^\r\n]+)",
        txt or "",
        re.I,
    )
    if m_exp:
        exp_dt = _parse_whois_dt(m_exp.group(1))
    m_rar = re.search(r"(?:Sponsoring Registrar|Registrar)\s*:\s*([^\r\n]+)", txt or "", re.I)
    if m_rar:
        cand = m_rar.group(1).strip()[:80]
        if cand and not cand.lower().startswith(("http", "whois.")):
            registrar = cand
    age_days = max(0, int((now - reg_dt).total_seconds() // 86400)) if reg_dt else None
    if age_days is not None and (age_days > 11500 or reg_dt > now):
        reg_dt, age_days = None, None
    return {
        "domain_registered_at": reg_dt.strftime("%Y-%m-%d") if reg_dt else None,
        "domain_expires_at": exp_dt.strftime("%Y-%m-%d") if exp_dt else None,
        "domain_age_days": age_days,
        "registrar": registrar,
    }


def parse_cnnic_whois(txt: str, now: datetime) -> dict[str, Any]:
    """Extract registration/expiration/registrar from CNNIC port-43 WHOIS output (no PII)."""
    return parse_generic_whois(txt, now)


def _whois_port43(root_l: str, now: datetime, host: str | None = None) -> dict[str, Any]:
    empty = {"domain_registered_at": None, "domain_expires_at": None, "domain_age_days": None, "registrar": None}
    tld = root_l.rsplit(".", 1)[-1] if "." in root_l else ""
    whost = host or _WHOIS_SERVERS.get(tld)
    if not whost:
        return empty
    _throttle_host(whost, 0.15)
    try:
        with socket.create_connection((whost, 43), timeout=5.0) as sock:
            sock.sendall((root_l + "\r\n").encode("ascii"))
            chunks: list[bytes] = []
            while True:
                b = sock.recv(2048)
                if not b:
                    break
                chunks.append(b)
                if sum(len(x) for x in chunks) > 16384:
                    break
        return parse_generic_whois(b"".join(chunks).decode("utf-8", "ignore"), now)
    except Exception:  # noqa: BLE001
        return empty


def _rdap_base_for(root: str, bootstrap: dict[str, str]) -> str | None:
    parts = [p for p in root.lower().strip(".").split(".") if p]
    for i in range(len(parts)):
        cand = ".".join(parts[i:])
        if cand in bootstrap:
            return bootstrap[cand]
    return None


def _query_rdap_url(url: str, now: datetime, gap: float) -> tuple[int | None, dict[str, Any] | None]:
    host = urlsplit(url).netloc.lower()
    for attempt in range(2):
        _throttle_host(host, gap)
        code, rd = _http_get_json(url, timeout=5.0)
        if code == 429:
            _backoff_host(host, 2.0 * (attempt + 1))
            continue
        if code == 200 and isinstance(rd, dict):
            parsed = parse_rdap_domain(rd, now)
            if parsed.get("domain_age_days") is not None or parsed.get("domain_registered_at"):
                return code, parsed
        return code, None
    return 429, None


def fetch_domain_age_fast(root: str, now: datetime, bootstrap: dict[str, str] | None = None) -> dict[str, Any]:
    """Query authoritative TLD RDAP -> port-43 WHOIS -> rdap.org fallback without rdap.org bottleneck."""
    empty = {"domain_registered_at": None, "domain_expires_at": None, "domain_age_days": None, "registrar": None}
    root_l = root.lower().strip(".")
    if not root_l or "." not in root_l:
        return empty
    if root_l.endswith(".cn"):
        return _whois_port43(root_l, now, "whois.cnnic.cn")

    tld = root_l.rsplit(".", 1)[-1]
    base = _rdap_base_for(root_l, bootstrap or {})
    if base:
        _code, parsed = _query_rdap_url(f"{base}domain/{root_l}", now, gap=0.12)
        if parsed:
            return parsed
        return _whois_port43(root_l, now)

    if tld in _WHOIS_SERVERS:
        who = _whois_port43(root_l, now)
        if who.get("domain_age_days") is not None or who.get("domain_registered_at"):
            return who

    _code, parsed = _query_rdap_url(f"https://rdap.org/domain/{root_l}", now, gap=0.65)
    return parsed or empty


def mined_sources(domains: list[str]) -> tuple[dict[str, set[str]], dict[str, set[str]]]:
    """(directory labels, linking stations) per domain from data/mine-sources.json, matched by domain or root."""
    if not MINE_SOURCES.exists():
        return {}, {}
    raw = json.loads(MINE_SOURCES.read_text(encoding="utf-8"))
    by_root_dir: dict[str, set[str]] = {}
    by_root_link: dict[str, set[str]] = {}
    for dom, e in raw.items():
        r = psl.registrable_root(dom)
        by_root_dir.setdefault(r, set()).update(e.get("directory", []))
        by_root_link.setdefault(r, set()).update(e.get("station_link", []))
    dirs = {d: by_root_dir.get(psl.registrable_root(d), set()) for d in domains}
    links = {d: by_root_link.get(psl.registrable_root(d), set()) for d in domains}
    return dirs, links


def hub_sources(domains: list[str]) -> dict[str, list[str]]:
    """Distinct independent discovery sources per domain (also via same root domain)."""
    out: dict[str, set[str]] = {d: set() for d in domains}
    if not HUB_DB.exists():
        return {}
    con = sqlite3.connect(f"file:{HUB_DB.as_posix()}?mode=ro", uri=True)
    rows = con.execute(
        """SELECT s.domain, s.root_domain, COALESCE(NULLIF(src.display_name, ''), ss.source_id), src.category
           FROM station_sources ss JOIN stations s ON s.domain = ss.domain
           LEFT JOIN sources src ON src.source_id = ss.source_id"""
    ).fetchall()
    con.close()
    by_root: dict[str, set[str]] = {}
    by_dom: dict[str, set[str]] = {}
    for dom, _hub_root, sid, cat in rows:
        if (cat or "") == "direct_probe" or str(sid).startswith("manual"):
            continue
        by_dom.setdefault(dom, set()).add(sid)
        by_root.setdefault(psl.registrable_root(dom), set()).add(sid)
    for d in domains:
        out[d] |= by_dom.get(d, set()) | by_root.get(psl.registrable_root(d), set())
    return {d: sorted(v) for d, v in out.items()}


def parse_rank_csv_lines(lines: Any, target_domains: set[str], *, majestic: bool = False) -> dict[str, Any]:
    """Stream-parse `rank,domain` (Tranco/Umbrella) or Majestic Million CSV filtering to `target_domains`."""
    out: dict[str, Any] = {}
    if not target_domains:
        return out
    for raw_line in lines:
        line = raw_line.decode("utf-8", "ignore") if isinstance(raw_line, (bytes, bytearray)) else str(raw_line)
        line = line.rstrip("\r\n")
        if not line:
            continue
        if majestic:
            parts = line.split(",")
            if len(parts) < 6 or not parts[0].isdigit():
                continue
            dom = parts[2].strip().lower()
            if dom in target_domains:
                try:
                    out.setdefault(dom, (int(parts[0]), int(parts[4]), int(parts[5])))
                except ValueError:
                    pass
        else:
            comma = line.find(",")
            if comma <= 0:
                continue
            rank_s = line[:comma].strip()
            if not rank_s.isdigit():
                continue
            dom = line[comma + 1 :].strip().lower()
            if dom in target_domains:
                out.setdefault(dom, int(rank_s))
    return out


def _ensure_cached_download(url: str, dest: Path, *, allow_network: bool, force: bool, max_bytes: int = 120_000_000) -> bool:
    """Ensure `dest` exists and is fresh (< MAX_RANK_AGE). Returns True if usable local file exists."""
    if dest.is_file() and not force:
        try:
            age_s = time.time() - dest.stat().st_mtime
            if age_s <= MAX_RANK_AGE.total_seconds() and dest.stat().st_size > 32:
                return True
        except OSError:
            pass
    if not allow_network:
        return dest.is_file() and dest.stat().st_size > 32
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(url, headers={**_HDR, "Accept": "*/*"})
    try:
        with _OPENER.open(req, timeout=35.0) as r:
            if int(r.status) != 200:
                return dest.is_file() and dest.stat().st_size > 32
            total = 0
            with tmp.open("wb") as fh:
                while True:
                    chunk = r.read(131072)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        raise ValueError("bulk rank payload exceeded cap")
                    fh.write(chunk)
        if tmp.stat().st_size > 32:
            tmp.replace(dest)
            return True
    except Exception as exc:  # noqa: BLE001
        print(f"  bulk rank fetch warn ({dest.name}): {type(exc).__name__}", flush=True)
    finally:
        tmp.unlink(missing_ok=True)
    return dest.is_file() and dest.stat().st_size > 32


def _read_rank_archive(path: Path, target_domains: set[str], *, is_zip: bool, majestic: bool = False) -> dict[str, Any]:
    if not path.is_file() or not target_domains:
        return {}
    if is_zip:
        with zipfile.ZipFile(path, "r") as zf:
            csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")] or zf.namelist()
            if not csv_names:
                return {}
            with zf.open(csv_names[0], "r") as fh:
                return parse_rank_csv_lines(fh, target_domains, majestic=majestic)
    with path.open("rb") as fh:
        return parse_rank_csv_lines(fh, target_domains, majestic=majestic)


def _resolve_tranco_full_url() -> str | None:
    """Resolve current Tranco full (~7M–8M) list CSV URL from Tranco's latest metadata API."""
    code, doc = _http_get_json(TRANCO_LATEST_URL, timeout=10.0)
    if code == 200 and isinstance(doc, dict) and doc.get("list_id"):
        lid = re.sub(r"[^A-Za-z0-9_-]", "", str(doc["list_id"]))
        if lid:
            return f"https://tranco-list.eu/download/{lid}/full"
    return None


def parse_crux_csv_lines(lines: Any, target_domains: set[str]) -> dict[str, int]:
    """Stream-parse Google CrUX Global Top `origin,rank` CSV (real Chrome user traffic buckets)."""
    out: dict[str, int] = {}
    if not target_domains:
        return out
    for raw_line in lines:
        line = raw_line.decode("utf-8", "ignore") if isinstance(raw_line, (bytes, bytearray)) else str(raw_line)
        line = line.rstrip("\r\n")
        if not line or line.startswith("origin,"):
            continue
        comma = line.rfind(",")
        if comma <= 0:
            continue
        rank_s = line[comma + 1 :].strip()
        if not rank_s.isdigit():
            continue
        origin = line[:comma].strip().lower()
        host = re.sub(r"^https?://", "", origin).split("/", 1)[0].split(":", 1)[0]
        if host.startswith("www."):
            host_bare = host[4:]
        else:
            host_bare = host
        rk = int(rank_s)
        for cand in (host, host_bare):
            if cand in target_domains:
                prev = out.get(cand)
                if prev is None or rk < prev:
                    out[cand] = rk
    return out


def load_crux_ranks(
    target_domains: set[str],
    *,
    cache_dir: Path = RANK_CACHE,
    allow_network: bool = True,
    force: bool = False,
) -> dict[str, int]:
    """Load Google CrUX Global + APAC (CN/HK/SG) real Chrome user popularity buckets (best bucket wins)."""
    if not target_domains:
        return {}
    merged: dict[str, int] = {}

    def _merge(d: dict[str, int]) -> None:
        for k, v in d.items():
            prev = merged.get(k)
            if prev is None or v < prev:
                merged[k] = v

    cx_path = cache_dir / "crux-global.csv.gz"
    if _ensure_cached_download(CRUX_BULK_URL, cx_path, allow_network=allow_network, force=force):
        try:
            with gzip.open(cx_path, "rb") as fh:
                _merge(parse_crux_csv_lines(fh, target_domains))
        except Exception:  # noqa: BLE001
            pass
    for cc, url in CRUX_REGION_URLS:
        rp = cache_dir / f"crux-{cc}.csv.gz"
        if _ensure_cached_download(url, rp, allow_network=allow_network, force=force):
            try:
                with gzip.open(rp, "rb") as fh:
                    _merge(parse_crux_csv_lines(fh, target_domains))
            except Exception:  # noqa: BLE001
                pass
    return merged


def load_extra_bulk_ranks(
    target_domains: set[str],
    *,
    cache_dir: Path = RANK_CACHE,
    allow_network: bool = True,
    force: bool = False,
) -> tuple[dict[str, int], dict[str, int]]:
    """Load BuiltWith Top 1M (ZIP) and NetAPI Top 1M (CSV) global website popularity rankings."""
    bw: dict[str, int] = {}
    na: dict[str, int] = {}
    if not target_domains:
        return bw, na
    bw_path = cache_dir / "builtwith-top1m.zip"
    if _ensure_cached_download(BUILTWITH_BULK_URL, bw_path, allow_network=allow_network, force=force):
        try:
            bw = _read_rank_archive(bw_path, target_domains, is_zip=True)
        except Exception:  # noqa: BLE001
            bw = {}
    na_path = cache_dir / "netapi-top1m.csv"
    if _ensure_cached_download(NETAPI_BULK_URL, na_path, allow_network=allow_network, force=force):
        try:
            na = _read_rank_archive(na_path, target_domains, is_zip=False)
        except Exception:  # noqa: BLE001
            na = {}
    return bw, na


def load_bulk_ranks(
    target_domains: set[str],
    *,
    cache_dir: Path = RANK_CACHE,
    allow_network: bool = True,
    force: bool = False,
) -> tuple[dict[str, int], dict[str, int], dict[str, tuple[int, int, int]]]:
    """Load Tranco full (~7M) / Top 1M, Cisco Umbrella Top 1M, and Majestic Million matches."""
    tranco: dict[str, int] = {}
    umb: dict[str, int] = {}
    maj: dict[str, tuple[int, int, int]] = {}
    if not target_domains:
        return tranco, umb, maj

    tr_full = cache_dir / "tranco-full.csv"
    tr_path = cache_dir / "tranco-top-1m.csv.zip"
    um_path = cache_dir / "umbrella-top-1m.csv.zip"
    mj_path = cache_dir / "majestic_million.csv"

    tr_full_fresh = (
        tr_full.is_file()
        and not force
        and (time.time() - tr_full.stat().st_mtime) <= MAX_RANK_AGE.total_seconds()
        and tr_full.stat().st_size > 32
    )
    if not tr_full_fresh and allow_network:
        full_url = _resolve_tranco_full_url()
        if full_url:
            tr_full_fresh = _ensure_cached_download(
                full_url, tr_full, allow_network=True, force=force, max_bytes=260_000_000
            )
    if tr_full.is_file() and tr_full.stat().st_size > 32 and (tr_full_fresh or not tr_path.is_file()):
        try:
            tranco = _read_rank_archive(tr_full, target_domains, is_zip=False)
        except Exception:  # noqa: BLE001
            tranco = {}
    if not tranco and _ensure_cached_download(TRANCO_BULK_URL, tr_path, allow_network=allow_network, force=force):
        try:
            tranco = _read_rank_archive(tr_path, target_domains, is_zip=True)
        except Exception:  # noqa: BLE001
            tranco = {}
    if _ensure_cached_download(UMBRELLA_BULK_URL, um_path, allow_network=allow_network, force=force):
        try:
            umb = _read_rank_archive(um_path, target_domains, is_zip=True)
        except Exception:  # noqa: BLE001
            umb = {}
    if _ensure_cached_download(MAJESTIC_BULK_URL, mj_path, allow_network=allow_network, force=force):
        try:
            maj = _read_rank_archive(mj_path, target_domains, is_zip=False, majestic=True)
        except Exception:  # noqa: BLE001
            maj = {}

    if (not umb or not maj) and relay_intel is not None:
        r_umb, r_maj = relay_intel.scan_local_rank_csvs(target_domains)
        if not umb and r_umb:
            umb = r_umb
        if not maj and r_maj:
            maj = r_maj
    return tranco, umb, maj


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--no-network", action="store_true", help="only refresh local signals (sources, local rank CSVs)")
    ap.add_argument("--rdap-only", action="store_true", help="only backfill/refresh RDAP & port-43 WHOIS domain ages")
    ap.add_argument("--bulk-ranks", action="store_true", help="refresh bulk Tranco/Umbrella/Majestic Top 1M traffic ranks (can combine with --rdap-only)")
    ap.add_argument("--retry-missing", action="store_true", help="retry previously-checked domains that still lack domain_age_days")
    ap.add_argument("--workers", type=int, default=24)
    ap.add_argument("--checkpoint-every", type=int, default=250)
    ap.add_argument("--deadline", type=float, default=900.0, help="overall seconds for network lookups")
    args = ap.parse_args()
    now = datetime.now(timezone.utc)
    intel: dict[str, Any] = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    raw_domains = sorted(f.name[: -len(".json.gz")] for f in RAW.glob("*.json.gz"))
    closed_doms: list[str] = []
    closed_path = DATA / "closed-catalog.json"
    if closed_path.is_file():
        try:
            closed_doc = json.loads(closed_path.read_text(encoding="utf-8"))
            closed_st = closed_doc.get("stations") if isinstance(closed_doc, dict) else None
            if isinstance(closed_st, dict):
                closed_doms = sorted(str(d).strip().lower() for d in closed_st if str(d).strip())
        except Exception:  # noqa: BLE001
            closed_doms = []
    seed_doms: list[str] = []
    seeds_file = ROOT / "seeds.txt"
    if seeds_file.is_file():
        for ln in seeds_file.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = ln.strip().lower()
            if not s or s.startswith("#"):
                continue
            s = re.sub(r"^https?://", "", s).split("/", 1)[0].split(":", 1)[0]
            if "." in s:
                seed_doms.append(s)
    domains = sorted(
        d for d in (set(raw_domains) | set(closed_doms) | set(seed_doms))
        if not psl.is_bare_suffix(d)
    )
    active_priority_set = set(raw_domains) | set(closed_doms)
    roots = {d: psl.registrable_root(d) for d in domains}
    shared = {d for d in domains if psl.shared_host_of(d)}

    srcs = hub_sources(domains)
    mdirs, mlinks = mined_sources(domains)
    want_bulk_net = (not args.no_network) and ((not args.rdap_only) or args.bulk_ranks)
    rank_targets = {d for d in domains if d not in shared} | {roots[d] for d in domains if d not in shared}
    tranco_map, umb, maj = load_bulk_ranks(
        rank_targets,
        allow_network=want_bulk_net,
        force=args.force,
    )
    crux_map = load_crux_ranks(
        rank_targets,
        allow_network=want_bulk_net,
        force=args.force,
    )
    bw_map, na_map = load_extra_bulk_ranks(
        rank_targets,
        allow_network=want_bulk_net,
        force=args.force,
    )
    for d in domains:
        e = intel[d] = psl.sanitize_intel_entry(d, intel.get(d) or {})
        e["root"] = roots[d]
        e["sources"] = sorted(set(srcs.get(d, [])) | mdirs.get(d, set()))
        if mlinks.get(d):
            e["linked_from"] = sorted(x.removeprefix("station:") for x in mlinks[d])
        if d in shared:
            continue
        r = roots[d]
        if tranco_map:
            tr_val = tranco_map.get(d) or tranco_map.get(r)
            if tr_val is not None or want_bulk_net:
                e["tranco_rank"] = tr_val
        if umb:
            um_val = umb.get(d) or umb.get(r)
            if um_val is not None or want_bulk_net:
                e["umbrella_rank"] = um_val
        if maj:
            mj = maj.get(d) or maj.get(r)
            if mj is not None:
                e["majestic_rank"] = mj[0]
                e["majestic_ref_subnets"] = mj[1]
                e["majestic_ref_ips"] = mj[2]
            elif want_bulk_net:
                e["majestic_rank"] = None
                e.pop("majestic_ref_subnets", None)
                e.pop("majestic_ref_ips", None)
        if crux_map:
            cx_val = crux_map.get(d) or crux_map.get(r)
            if cx_val is not None or want_bulk_net:
                e["crux_rank"] = cx_val
        if bw_map:
            bw_val = bw_map.get(d) or bw_map.get(r)
            if bw_val is not None or want_bulk_net:
                e["builtwith_rank"] = bw_val
        if na_map:
            na_val = na_map.get(d) or na_map.get(r)
            if na_val is not None or want_bulk_net:
                e["netapi_rank"] = na_val

    def _flush() -> None:
        clean = psl.sanitize_intel(intel)
        OUT.write_text(json.dumps(clean, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")

    def _apply_results(results: dict[str, dict[str, Any]], stamp: str) -> None:
        for d in domains:
            res = results.get(roots[d])
            if res is None or d in shared:
                continue
            e = intel[d]
            for k in ("domain_registered_at", "domain_expires_at", "domain_age_days", "registrar"):
                if res.get(k) is not None or not args.rdap_only:
                    e[k] = res.get(k)
            if res.get("tranco_rank") is not None:
                e["tranco_rank"] = res.get("tranco_rank")
            if args.rdap_only:
                e["rdap_checked_at"] = stamp
                if not e.get("net_checked_at"):
                    e["net_checked_at"] = stamp
            else:
                e["net_checked_at"] = stamp
                e["rdap_checked_at"] = stamp

    if not args.no_network:
        max_age = RDAP_MAX_AGE if args.rdap_only else MAX_AGE
        missing_roots: set[str] = set()
        stale_roots: set[str] = set()
        for d in domains:
            if d not in shared:
                r = roots[d]
                ent = intel[d]
                if ent.get("domain_age_days") is None:
                    rdap_ts = ent.get("rdap_checked_at") if args.rdap_only else ent.get("net_checked_at")
                    if args.force or args.retry_missing or not rdap_ts:
                        missing_roots.add(r)
                    else:
                        try:
                            if now - datetime.fromisoformat(rdap_ts) > MAX_AGE:
                                missing_roots.add(r)
                        except ValueError:
                            missing_roots.add(r)
                elif args.force or not ent.get("net_checked_at"):
                    stale_roots.add(r)
                else:
                    try:
                        if now - datetime.fromisoformat(ent["net_checked_at"]) > max_age:
                            stale_roots.add(r)
                    except ValueError:
                        stale_roots.add(r)

        # Always process domains missing domain_age_days first, interleaved across TLDs so no single registry throttles all workers
        def _interleave_by_tld(items: list[str]) -> list[str]:
            buckets: dict[str, list[str]] = {}
            for r in sorted(items):
                buckets.setdefault(r.rsplit(".", 1)[-1], []).append(r)
            order = sorted(buckets, key=lambda t: (-len(buckets[t]), t))
            out_q: list[str] = []
            idx = 0
            while len(out_q) < len(items):
                for t in order:
                    if idx < len(buckets[t]):
                        out_q.append(buckets[t][idx])
                idx += 1
            return out_q

        # Prioritize active stations first in RDAP queue so active 7.3k+ stations get 100% coverage before gateways
        active_missing = {roots[d] for d in active_priority_set if d not in shared and (intel.get(d) or {}).get("domain_age_days") is None} & missing_roots
        gw_missing = missing_roots - active_missing
        todo_roots = _interleave_by_tld(list(active_missing)) + _interleave_by_tld(list(gw_missing)) + _interleave_by_tld(list(stale_roots - missing_roots))
        bootstrap = load_rdap_bootstrap() if todo_roots else {}
        mode_lbl = "authoritative rdap/cnnic only" if args.rdap_only else "rdap/cnnic + tranco"
        print(f"network intel for {len(todo_roots)} root domains ({mode_lbl}, tlds={len(bootstrap)}, workers={args.workers})…", flush=True)
        results: dict[str, dict[str, Any]] = {}
        t0 = time.time()
        last_ckpt = 0

        def work(root: str) -> tuple[str, dict[str, Any]]:
            return root, fetch_domain_age_fast(root, now, bootstrap)

        ex = ThreadPoolExecutor(max_workers=max(1, args.workers))
        futs = [ex.submit(work, r) for r in todo_roots]
        try:
            for i, f in enumerate(as_completed(futs, timeout=args.deadline), 1):
                try:
                    r, res = f.result()
                    results[r] = res
                except Exception as e:  # noqa: BLE001
                    print("  err", type(e).__name__)
                if i % 50 == 0 or i == len(todo_roots):
                    resolved = sum(1 for v in results.values() if v.get("domain_age_days") is not None)
                    print(f"  {i}/{len(todo_roots)}  age_ok={resolved}  {time.time() - t0:.0f}s", flush=True)
                if args.checkpoint_every > 0 and i - last_ckpt >= args.checkpoint_every:
                    stamp_ck = now.replace(microsecond=0).isoformat()
                    _apply_results(results, stamp_ck)
                    _flush()
                    last_ckpt = i
        except FuturesTimeout:
            print(f"  deadline reached; {len(todo_roots) - len(results)} roots left for next run", flush=True)
        ex.shutdown(wait=False, cancel_futures=True)
        stamp = now.replace(microsecond=0).isoformat()
        _apply_results(results, stamp)

    _flush()
    intel_final = json.loads(OUT.read_text(encoding="utf-8"))
    have_age = sum(1 for d in domains if (intel_final.get(d) or {}).get("domain_age_days") is not None)
    have_rank = sum(1 for d in domains if any((intel_final.get(d) or {}).get(k) for k in ("tranco_rank", "umbrella_rank", "majestic_rank", "crux_rank", "builtwith_rank", "netapi_rank")))
    print(f"intel: {len(domains)} domains, age known {have_age}, any traffic rank {have_rank}, avg sources {sum(len((intel_final.get(d) or {}).get('sources') or []) for d in domains) / max(1, len(domains)):.2f}")


if __name__ == "__main__":
    main()
    sys.stdout.flush()
    os._exit(0)  # do not wait for abandoned lookups
