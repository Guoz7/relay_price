"""Super high-yield 20K public relay harvester (stdlib only):
  1. Hugging Face Running Spaces (`new-api`, `one-api`, `sub2api`, `veloera`, `one-hub`, etc.)
  2. Cisco Umbrella Top-1M + Tranco Top-1M + Majestic Million AI/API/Relay keyword extraction
  3. GitHub Issues of New-API / One-API / Sub2API / All-API-Hub / One-Hub / Veloera / Done-Hub
  4. High-speed Raw UDP DNS A-record engine (1.1.1.1 / 8.8.8.8 / 223.5.5.5 / 119.29.29.29) for:
       - ALL verified relay brands (beyond first 2600) x 28 relay TLDs
       - ALL verified non-wildcard roots x 20 relay subdomains
       - High-signal CN/Global combinatorial relay brand names x top 12 relay TLDs

Outputs prioritized candidates to `data/ops/discover-20k-super.json`.
Every candidate MUST still pass strict live HTTP protocol verification (`tools/discover_20k.py probe --turbo`).
"""
from __future__ import annotations

import argparse
import concurrent.futures
import io
import json
import os
import random
import re
import select
import socket
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from collections import Counter
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"
OPS = DATA / "ops"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import mine_extract as X  # noqa: E402
import mine_sources as MS  # noqa: E402
import refresh as R  # noqa: E402

OUT_PATH = OPS / "discover-20k-super.json"
CACHE_DIR = OPS / "super-cache"

HF_QUERIES: tuple[str, ...] = (
    "new-api", "one-api", "sub2api", "veloera", "one-hub", "done-hub", "voapi",
    "newapi", "oneapi", "openai-api", "claude-api", "gpt-api", "gemini-api",
    "deepseek-api", "openai-proxy", "claude-proxy", "llm-api", "ai-proxy",
    "api-proxy", "api-relay", "litellm", "rix-api", "gpt-load", "openrouter",
    "codex", "aiproxy", "zhongzhuan", "gongyi", "token-api", "chatgpt-api",
)

GH_ISSUE_REPOS: tuple[str, ...] = (
    "QuantumNous/new-api",
    "songquanpeng/one-api",
    "Wei-Shaw/sub2api",
    "qixing-jk/all-api-hub",
    "MartialBE/one-hub",
    "Veloera/Veloera",
    "deanxv/done-hub",
    "Calcium-Ion/new-api",
)

# High-precision AI/Relay domain filter for Top-1M lists (eliminates noise while catching real relays)
TOP1M_STRONG_RE = re.compile(
    r"(?:newapi|oneapi|sub2api|veloera|donehub|voapi|rixapi|openrouter|aihub|aigc|"
    r"openai|anthropic|claude|codex|chatgpt|deepseek|gemini|gptapi|apiyi|packyapi|dmxapi|"
    r"relay|router|aicode|ccode|vibe|token|llm|chatapi|freeapi|proapi|vipapi|fastapi|"
    r"superapi|cloudapi|smartapi|easyapi|bestapi|topapi|maxapi|plusapi|miniapi|"
    r"gongyi|zhongzhuan|suanli|damo|moxing)",
    re.I,
)
TOP1M_API_SUB_RE = re.compile(
    r"^(?:api|new|sub|cc|code|claude|codex|gpt|llm|chat|ai|gw|relay|router|proxy|one|hub|v2|pro|vip)\.[a-z0-9-]{3,}\.(?:com|ai|cc|top|vip|icu|xyz|cn|net|org|io|dev|pro|me|site|online|cloud|shop|chat|link|co|store|fun|club|work|tech|space|run|app|ink|xin|ltd|asia|uk|de|hk)$",
    re.I,
)
TOP1M_AI_TLD_RE = re.compile(
    r"^[a-z0-9-]{3,32}(?:api|ai|gpt|bot|chat|code|hub|lab|tok|key|llm|cc)\.(?:com|ai|cc|top|vip|icu|xyz|cn|net|org|io|dev|pro|me|site|online|cloud|shop|fun|club|work|tech|space|run|app|ink|xin|asia|hk|uk|de)$",
    re.I,
)

# Combinatorial high-signal CN/Global relay brand dictionary
COMBO_PREFIXES: tuple[str, ...] = (
    "api", "ai", "gpt", "claude", "codex", "cc", "llm", "token", "tok", "deep", "gem",
    "one", "new", "sub", "sub2", "fast", "free", "open", "super", "pro", "vip", "top",
    "best", "star", "cloud", "sky", "cat", "fox", "bee", "duck", "fish", "bear", "wolf",
    "panda", "miao", "mao", "xiao", "da", "yun", "suan", "zhi", "mo", "xin", "ling",
    "xing", "yue", "feng", "huo", "shui", "jin", "mu", "tu", "he", "lan", "bai", "hei",
    "hong", "qing", "zi", "hua", "long", "hu", "tu2", "gou", "zhu", "niao", "yu",
    "123", "666", "888", "999", "520", "1024", "302", "404", "777", "233", "51", "91",
    "365", "24", "7", "8", "9", "0", "1", "2", "3", "4", "5", "6",
    "easy", "smart", "quick", "turbo", "ultra", "mega", "hyper", "mini", "max", "plus",
    "lite", "nano", "meta", "neo", "next", "nova", "aura", "apex", "peak", "core", "edge",
    "link", "flow", "wave", "pulse", "spark", "flash", "bolt", "jet", "fly", "go", "run",
    "code", "dev", "hack", "geek", "tech", "byte", "bit", "data", "net", "web", "app",
    "chat", "talk", "ask", "bot", "agent", "auto", "omni", "uni", "all", "any", "my", "our",
    "hk", "us", "cn", "jp", "sg", "uk", "eu", "global", "world", "china", "asia",
    "cheap", "low", "budget", "deal", "save", "share", "pool", "group", "team", "club",
    "vibe", "cursor", "opus", "sonnet", "haiku", "o3", "o4", "r1", "v3", "v4",
    "burn", "wild", "magic", "dream", "light", "dark", "gold", "silver", "blue", "red",
    "green", "pink", "lemon", "apple", "peach", "berry", "mango", "melon", "coffee", "tea",
    "milk", "cake", "cookie", "candy", "honey", "sugar", "salt", "pepper", "rice", "noodle",
    "lucky", "happy", "joy", "fun", "cool", "hot", "nice", "good", "fine", "pure", "true",
    "real", "direct", "proxy", "relay", "router", "gate", "port", "bridge", "pipe", "node",
    "hub", "lab", "box", "key", "pass", "card", "coin", "cash", "pay", "shop", "mall", "mart",
)
COMBO_SUFFIXES: tuple[str, ...] = (
    "api", "ai", "gpt", "claude", "codex", "code", "router", "relay", "proxy", "hub",
    "token", "tokens", "chat", "llm", "cc", "sub", "key", "box", "lab", "cloud",
    "pro", "vip", "one", "go", "run", "link", "flow", "gate", "node", "zone", "station",
    "2api", "api2", "aiapi", "api666", "api888",
)
COMBO_TLDS: tuple[str, ...] = (
    "com", "ai", "cc", "top", "vip", "xyz", "cn", "net", "org", "io", "dev", "pro",
    "icu", "site", "online", "cloud", "me", "shop", "fun", "space", "app",
)

DNS_SERVERS: tuple[str, ...] = ("1.1.1.1", "8.8.8.8", "223.5.5.5", "119.29.29.29", "9.9.9.9", "8.8.4.4")


def _encode_dns_query(tid: int, domain: str) -> bytes:
    header = struct.pack("!HHHHHH", tid, 0x0100, 1, 0, 0, 0)
    parts = b"".join(bytes([len(p)]) + p.encode("ascii") for p in domain.split(".") if p)
    return header + parts + b"\x00" + struct.pack("!HH", 1, 1)  # QTYPE=A, QCLASS=IN


def _parse_dns_has_public_a(pkt: bytes) -> tuple[int, bool]:
    if len(pkt) < 12:
        return 0, False
    tid, flags, qdcount, ancount, _, _ = struct.unpack("!HHHHHH", pkt[:12])
    rcode = flags & 0x0F
    if rcode != 0 or ancount == 0:
        return tid, False
    # Skip question section
    off = 12
    for _ in range(qdcount):
        while off < len(pkt):
            ln = pkt[off]
            if ln == 0:
                off += 1
                break
            if (ln & 0xC0) == 0xC0:
                off += 2
                break
            off += 1 + ln
        off += 4  # QTYPE + QCLASS
    # Parse answer records for IPv4 A (type 1, rdlen 4)
    for _ in range(ancount):
        if off >= len(pkt):
            break
        if (pkt[off] & 0xC0) == 0xC0:
            off += 2
        else:
            while off < len(pkt) and pkt[off] != 0:
                off += 1 + pkt[off]
            off += 1
        if off + 10 > len(pkt):
            break
        rtype, rclass, _ttl, rdlen = struct.unpack("!HHIH", pkt[off : off + 10])
        off += 10
        if off + rdlen > len(pkt):
            break
        if rtype == 1 and rclass == 1 and rdlen == 4:
            a, b, c, d = pkt[off : off + 4]
            # Reject private/loopback/reserved/CGNAT/0.0.0.0
            if not (a in (0, 10, 127) or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168) or (a == 169 and b == 254) or (a == 100 and 64 <= b <= 127) or a >= 224):
                return tid, True
        off += rdlen
    return tid, False


def fast_udp_dns_filter(domains: list[str], *, inflight: int = 800, timeout_s: float = 1.6, label: str = "dns") -> set[str]:
    """High-speed stdlib raw UDP DNS A-record resolver (~1,500-3,500 domains/sec!)."""
    if not domains:
        return set()
    t0 = time.time()
    resolved: set[str] = set()
    socks = []
    for _ in range(len(DNS_SERVERS)):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setblocking(False)
        try:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 2 * 1024 * 1024)
        except OSError:
            pass
        socks.append(s)

    pending: dict[tuple[int, int], tuple[str, float, int]] = {}  # (sock_idx, tid) -> (dom, sent_at, tries)
    idx = 0
    total = len(domains)
    next_tid = random.randint(1, 60000)
    last_log = t0

    try:
        while idx < total or pending:
            now = time.time()
            # Fill pipeline up to inflight
            while idx < total and len(pending) < inflight:
                dom = domains[idx]
                idx += 1
                if len(dom) > 250 or any(len(p) > 63 for p in dom.split(".")):
                    continue
                si = idx % len(socks)
                tid = next_tid
                next_tid = 1 if next_tid >= 65500 else next_tid + 1
                try:
                    pkt = _encode_dns_query(tid, dom)
                    socks[si].sendto(pkt, (DNS_SERVERS[si], 53))
                    pending[(si, tid)] = (dom, now, 1)
                except OSError:
                    continue

            # Drain incoming packets
            rlist, _, _ = select.select(socks, [], [], 0.02)
            for s in rlist:
                si = socks.index(s)
                while True:
                    try:
                        data, _ = s.recvfrom(1024)
                    except BlockingIOError:
                        break
                    except OSError:
                        break
                    tid, ok = _parse_dns_has_public_a(data)
                    entry = pending.pop((si, tid), None)
                    if entry and ok:
                        resolved.add(entry[0])

            # Retry timed-out once on a different DNS server, else drop
            if pending:
                now = time.time()
                expired = [k for k, v in pending.items() if now - v[1] >= timeout_s]
                for k in expired:
                    dom, _, tries = pending.pop(k)
                    if tries < 2:
                        si = (k[0] + 1) % len(socks)
                        tid = next_tid
                        next_tid = 1 if next_tid >= 65500 else next_tid + 1
                        try:
                            socks[si].sendto(_encode_dns_query(tid, dom), (DNS_SERVERS[si], 53))
                            pending[(si, tid)] = (dom, now, tries + 1)
                        except OSError:
                            pass

            if now - last_log >= 10.0:
                rate = idx / max(0.1, now - t0)
                print(f"    [{label}] {idx}/{total} resolved={len(resolved)} ({rate:.0f} qps, {now-t0:.1f}s)", flush=True)
                last_log = now
    finally:
        for s in socks:
            s.close()
    print(f"    [{label}] DONE {total} -> resolved={len(resolved)} in {time.time()-t0:.1f}s", flush=True)
    return resolved


def harvest_hf_spaces(ua: str, block: set[str]) -> dict[str, set[str]]:
    """Query Hugging Face Spaces API for LIVE RUNNING relay spaces."""
    out: dict[str, set[str]] = {}
    seen_ids: set[str] = set()
    for q in HF_QUERIES:
        u = f"https://huggingface.co/api/spaces?search={urllib.parse.quote(q)}&limit=1000&full=true"
        req = urllib.request.Request(u, headers={"User-Agent": ua, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=15.0, context=R._SSL_CTX) as r:
                arr = json.loads(r.read(12_000_000).decode("utf-8", "replace"))
        except Exception:  # noqa: BLE001
            continue
        if not isinstance(arr, list):
            continue
        added_q = 0
        for sp in arr:
            if not isinstance(sp, dict):
                continue
            sid = str(sp.get("id") or "")
            if not sid or sid in seen_ids or "/" not in sid:
                continue
            seen_ids.add(sid)
            rt = sp.get("runtime") or {}
            stage = str(rt.get("stage") or "").upper()
            # Keep RUNNING (and RUNNING_BUILDING / SLEEPING only if strong relay name)
            if stage not in ("RUNNING", "RUNNING_APP_STARTING"):
                continue
            host = str(sp.get("host") or "").strip()
            if host.startswith(("http://", "https://")):
                dom = X.norm(urllib.parse.urlsplit(host).hostname or "")
            else:
                owner, name = sid.split("/", 1)
                slug = re.sub(r"[^a-z0-9-]+", "-", f"{owner}-{name}".lower()).strip("-")
                dom = X.norm(f"{slug}.hf.space")
            if dom and X.acceptable(dom, block):
                out.setdefault(dom, set()).add(f"hf:{q}")
                added_q += 1
        if added_q:
            print(f"  hf_spaces {q:15s}: +{added_q} running spaces", flush=True)
        time.sleep(0.15)
    return out


def harvest_top1m_lists(ua: str, block: set[str]) -> dict[str, set[str]]:
    """Download Cisco Umbrella Top-1M + Tranco Top-1M + Majestic Million and filter AI/API/relay domains."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    out: dict[str, set[str]] = {}

    sources = [
        ("umbrella", "https://s3-us-west-1.amazonaws.com/umbrella-static/top-1m.csv.zip", True),
        ("tranco", "https://tranco-list.eu/top-1m.csv.zip", True),
        ("majestic", "https://downloads.majestic.com/majestic_million.csv", False),
    ]
    for name, url, is_zip in sources:
        cache_f = CACHE_DIR / f"{name}.txt"
        raw_text = ""
        if cache_f.exists() and (time.time() - cache_f.stat().st_mtime) < 86400 * 3:
            raw_text = cache_f.read_text(encoding="utf-8", errors="replace")
        else:
            print(f"  top1m: downloading {name} ({url})...", flush=True)
            req = urllib.request.Request(url, headers={"User-Agent": ua})
            try:
                with urllib.request.urlopen(req, timeout=45.0, context=R._SSL_CTX) as r:
                    blob = r.read(120_000_000)
                if is_zip:
                    with zipfile.ZipFile(io.BytesIO(blob)) as zf:
                        fname = zf.namelist()[0]
                        raw_text = zf.read(fname).decode("utf-8", "replace")
                else:
                    raw_text = blob.decode("utf-8", "replace")
                cache_f.write_text(raw_text, encoding="utf-8")
            except Exception as exc:  # noqa: BLE001
                print(f"  top1m {name}: ERR {exc}", flush=True)
                continue

        cnt = 0
        for ln in raw_text.splitlines():
            parts = ln.split(",")
            if name == "majestic":
                if len(parts) < 3 or parts[0] == "GlobalRank":
                    continue
                dom = parts[2].strip().lower()
            else:
                if len(parts) < 2:
                    continue
                dom = parts[1].strip().lower()
            if not dom or "." not in dom:
                continue
            if TOP1M_STRONG_RE.search(dom) or TOP1M_API_SUB_RE.match(dom) or TOP1M_AI_TLD_RE.match(dom):
                d = X.norm(dom)
                if d and not X.is_ip(d) and X.acceptable(d, block):
                    out.setdefault(d, set()).add(f"top1m:{name}")
                    cnt += 1
        print(f"  top1m {name:10s}: {cnt:6d} AI/API/relay domains matched", flush=True)
    return out


def harvest_github_issues(ua: str, block: set[str], max_pages_per_repo: int = 4) -> dict[str, set[str]]:
    """Extract user-pasted relay domains from public GitHub Issues of major relay engines."""
    out: dict[str, set[str]] = {}
    hdrs = {"User-Agent": ua, "Accept": "application/vnd.github+json"}
    gh_tok = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if gh_tok:
        hdrs["Authorization"] = f"Bearer {gh_tok}"
    for repo in GH_ISSUE_REPOS:
        repo_cnt = 0
        for page in range(1, max_pages_per_repo + 1):
            u = f"https://api.github.com/repos/{repo}/issues?state=all&per_page=100&page={page}"
            req = urllib.request.Request(u, headers=hdrs)
            try:
                with urllib.request.urlopen(req, timeout=12.0, context=R._SSL_CTX) as r:
                    arr = json.loads(r.read(5_000_000).decode("utf-8", "replace"))
            except urllib.error.HTTPError as e:
                if e.code in (403, 429):
                    print(f"  gh_issues: rate limited at {repo} p{page}", flush=True)
                    return out
                break
            except Exception:  # noqa: BLE001
                break
            if not isinstance(arr, list) or not arr:
                break
            blob = "\n".join(f"{it.get('title') or ''}\n{it.get('body') or ''}" for it in arr if isinstance(it, dict))
            hs = X.candidates(blob, self_roots={"github.com", "githubusercontent.com"}, extra_block=block)
            for h in hs:
                if X.acceptable(h, block):
                    out.setdefault(h, set()).add(f"gh_issue:{repo}")
                    repo_cnt += 1
            time.sleep(0.35)
        print(f"  gh_issues {repo:26s}: {repo_cnt:5d} hosts", flush=True)
    return out


def harvest_fast_dns_expansion(listed: set[str], block: set[str], *, include_combos: bool = True) -> dict[str, set[str]]:
    """Fast raw-UDP DNS expansion across ALL remaining verified brands, roots & combinatorial relay names."""
    out: dict[str, set[str]] = {}
    seen_roots: set[str] = set()
    brands: set[str] = set()
    for d in listed:
        rt = X.root_of(d)
        if not rt:
            continue
        seen_roots.add(rt)
        b = rt.split(".")[0].lower()
        if len(b) >= 4 and re.fullmatch(r"[a-z0-9-]+", b):
            brands.add(b)

    # 1. All remaining verified relay brands x top 22 TLDs
    extra_tlds = ("com", "ai", "cc", "top", "vip", "xyz", "cn", "net", "org", "io", "dev", "pro", "icu", "site", "online", "cloud", "me", "shop", "fun", "space", "app", "ink", "xin", "chat")
    tld_cands: list[str] = []
    for b in sorted(brands):
        if len(b) < 5:
            continue
        for tld in extra_tlds:
            c = f"{b}.{tld}"
            if c not in listed and c not in seen_roots and X.acceptable(c, block):
                tld_cands.append(c)
    print(f"  fast_dns: multi-TLD {len(tld_cands)} candidates across {len(brands)} verified brands...", flush=True)
    for h in fast_udp_dns_filter(tld_cands, inflight=900, label="udp:multi_tld"):
        out.setdefault(h, set()).add("udp:multi_tld")

    # 2. All verified roots -> wildcard check + 18 relay subdomains
    roots_list = sorted(seen_roots)
    wild_checks = [f"zz-nowild-8k2q.{rt}" for rt in roots_list]
    wild_set = {w.split(".", 1)[1] for w in fast_udp_dns_filter(wild_checks, inflight=900, label="udp:wild_chk")}
    clean_roots = [rt for rt in roots_list if rt not in wild_set]
    sub_pfxs = ("api", "new", "sub", "cc", "code", "claude", "codex", "v2", "pro", "vip", "ai", "llm", "chat", "gw", "relay", "proxy", "free", "open", "router", "hub")
    sub_cands = [f"{p}.{rt}" for rt in clean_roots for p in sub_pfxs if f"{p}.{rt}" not in listed and X.acceptable(f"{p}.{rt}", block)]
    print(f"  fast_dns: subdomains {len(sub_cands)} candidates across {len(clean_roots)} non-wildcard roots...", flush=True)
    for h in fast_udp_dns_filter(sub_cands, inflight=900, label="udp:sub"):
        out.setdefault(h, set()).add("udp:sibling_sub")

    # 3. Combinatorial CN/Global relay brand dictionary x top 14 TLDs
    if include_combos:
        combo_cands: list[str] = []
        seen_c: set[str] = set()
        for p in COMBO_PREFIXES:
            for s in COMBO_SUFFIXES:
                if p == s:
                    continue
                b = f"{p}{s}"
                if len(b) < 5 or len(b) > 20:
                    continue
                for tld in COMBO_TLDS[:14]:
                    c = f"{b}.{tld}"
                    if c not in listed and c not in seen_c and c not in out and X.acceptable(c, block):
                        seen_c.add(c)
                        combo_cands.append(c)
        print(f"  fast_dns: combinatorial {len(combo_cands)} relay brand candidates...", flush=True)
        for h in fast_udp_dns_filter(combo_cands, inflight=1000, label="udp:combo"):
            out.setdefault(h, set()).add("udp:combo_brand")

    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--skip-hf", action="store_true")
    ap.add_argument("--skip-top1m", action="store_true")
    ap.add_argument("--skip-gh", action="store_true")
    ap.add_argument("--skip-dns", action="store_true")
    ap.add_argument("--skip-combos", action="store_true")
    args = ap.parse_args()

    t0 = time.time()
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/2.0)"
    listed, hub, bad = MS.known_domains()
    block = bad | set(cfg.get("exclude_domains") or [])

    merged: dict[str, set[str]] = {}

    def _merge(src: dict[str, set[str]]) -> None:
        for h, labs in src.items():
            if h and h not in listed and X.acceptable(h, block):
                merged.setdefault(h, set()).update(labs)

    print(f"[super harvest] baseline listed={len(listed)}", flush=True)

    if not args.skip_hf:
        hf = harvest_hf_spaces(ua, block)
        _merge(hf)
        print(f"[super harvest] +hf_spaces: {len(hf)} -> total={len(merged)}", flush=True)

    if not args.skip_gh:
        gh = harvest_github_issues(ua, block)
        _merge(gh)
        print(f"[super harvest] +gh_issues: {len(gh)} -> total={len(merged)}", flush=True)

    if not args.skip_top1m:
        t1m = harvest_top1m_lists(ua, block)
        _merge(t1m)
        print(f"[super harvest] +top1m: {len(t1m)} -> total={len(merged)}", flush=True)

    if not args.skip_dns:
        dns = harvest_fast_dns_expansion(listed, block, include_combos=not args.skip_combos)
        _merge(dns)
        print(f"[super harvest] +fast_dns: {len(dns)} -> total={len(merged)}", flush=True)

    # Order highest-yield first: hf > gh_issue > udp:sibling_sub > udp:multi_tld > top1m > udp:combo_brand
    def _prio(item: tuple[str, set[str]]) -> tuple[int, int, str]:
        h, labs = item
        if any(l.startswith("hf:") for l in labs):
            t = 0
        elif any(l.startswith("gh_issue:") for l in labs):
            t = 1
        elif "udp:sibling_sub" in labs:
            t = 2
        elif "udp:multi_tld" in labs:
            t = 3
        elif any(l.startswith("top1m:") for l in labs):
            t = 4
        else:
            t = 5
        return (t, -len(labs), h)

    ordered = sorted(merged.items(), key=_prio)
    items = [
        {"domain": h, "hosts": [h], "in_hub": h in hub, "sources": {"directory": sorted(labs)}}
        for h, labs in ordered
    ]
    OPS.mkdir(parents=True, exist_ok=True)
    doc = {
        "mined_at": R.now_iso(),
        "elapsed_s": round(time.time() - t0, 1),
        "listed_before": len(listed),
        "candidates": len(items),
        "items": items,
    }
    OUT_PATH.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    summary = {
        "harvested_at": doc["mined_at"],
        "elapsed_s": doc["elapsed_s"],
        "listed_before": len(listed),
        "new_candidates": len(items),
        "top_sources": Counter(l for _, labs in ordered for l in labs).most_common(25),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
