"""20,000-relay multi-engine public harvester & high-concurrency live verifier (stdlib only).

100% read-only public discovery + strict live HTTP verification (NEVER pads counts with
unverified or dead hosts, NEVER bypasses CAPTCHA/Turnstile/login/WAF gates):
  1. Unfinished local pool: domains in data/mine-probe-progress.jsonl that previously timed out
     or hit --deadline (`整体时限内未完成`).
  2. urlscan.io public Search API (`search_after` paginated) across 24 high-precision relay
     fingerprints (`filename:"api/status" AND filename:"api/notice"`, `api/v1/settings/public`,
     `api/v1/model-plaza`, `page.title:"New API"/"Sub2API"/"One API"/"中转"/"Claude Code"`, etc.).
  3. High-speed concurrent DNS pre-filtered Multi-TLD brand expansion & non-wildcard relay
     subdomain expansion across existing verified relays (300-thread DNS filter -> only live
     public-IP hosts ever proceed to HTTP verification).
  4. Fresh GitHub repository / awesome-list / code search + newly discovered public directories
     + subagent lead files (`data/ops/subagent-leads-*.txt`).
  5. High-concurrency live HTTP probing via `mine_probe.probe` (`fetch_one` + `verify_gateway`),
     saving verified priced snapshots to `data/raw/*.json.gz` and verified gateways to
     `data/stations-state.json` + `seeds.txt`, with mirror-dedupe protection.

Usage:
  py -3.12 tools/discover_20k.py harvest --urlscan-max-per-query 1200 --dns-workers 240
  py -3.12 tools/discover_20k.py probe --workers 160 --timeout 5 --deadline 900 --target-total 20500
"""
from __future__ import annotations

import argparse
import concurrent.futures
import gzip
import ipaddress
import json
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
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
import mine_probe as MP  # noqa: E402
import mine_sources as MS  # noqa: E402
import refresh as R  # noqa: E402

OUT_CANDS = OPS / "discover-20k-candidates.json"
URLSCAN_CACHE = OPS / "discover-20k-urlscan-cache.json"
MANIFEST_20K = OPS / "discover-20k-manifest.json"
PROBE_REPORT = OPS / "discover-20k-probe-report.json"

URLSCAN_QUERIES: tuple[tuple[str, str], ...] = (
    ("us:status_notice", 'filename:"api/status" AND filename:"api/notice"'),
    ("us:status_home", 'filename:"api/status" AND filename:"api/home_page_content"'),
    ("us:status_pricing", 'filename:"api/status" AND filename:"api/pricing"'),
    ("us:sub2api_pub", 'filename:"api/v1/settings/public"'),
    ("us:model_plaza", 'filename:"api/v1/model-plaza"'),
    ("us:api_about", 'filename:"api/about" AND filename:"api/status"'),
    ("us:title_newapi", 'page.title:"New API"'),
    ("us:title_sub2api", 'page.title:"Sub2API"'),
    ("us:title_oneapi", 'page.title:"One API"'),
    ("us:title_onehub", 'page.title:"One Hub"'),
    ("us:title_zz", 'page.title:"中转"'),
    ("us:title_gongyi", 'page.title:"公益站"'),
    ("us:title_cc", 'page.title:"Claude Code"'),
    ("us:title_apizz", 'page.title:"API 中转"'),
    ("us:title_gw", 'page.title:"API 网关"'),
    ("us:title_llmzh", 'page.title:"大模型"'),
    ("us:api_status_title", 'page.title:"API" AND filename:"api/status"'),
    ("us:ai_status_title", 'page.title:"AI" AND filename:"api/status"'),
    ("us:tok_status_title", 'page.title:"Token" AND filename:"api/status"'),
    ("us:hub_status_title", 'page.title:"Hub" AND filename:"api/status"'),
    ("us:claude_status", 'page.title:"Claude" AND filename:"api/status"'),
    ("us:gpt_status", 'page.title:"GPT" AND filename:"api/status"'),
    ("us:code_status", 'page.title:"Code" AND filename:"api/status"'),
    ("us:router_status", 'page.title:"Router" AND filename:"api/status"'),
    ("us:v1_models", 'filename:"v1/models" AND page.title:"API"'),
    ("us:pricing_api", 'filename:"api/pricing" AND page.title:"API"'),
    ("us:pricing_only", 'filename:"api/pricing"'),
    ("us:status_only", 'filename:"api/status"'),
    ("us:title_veloera", 'page.title:"Veloera"'),
    ("us:title_donehub", 'page.title:"Done Hub"'),
    ("us:title_voapi", 'page.title:"VoAPI"'),
    ("us:title_oneapi_dash", 'page.title:"One-API"'),
    ("us:title_zhongzhuanzhan", 'page.title:"中转站"'),
    ("us:title_codex", 'page.title:"Codex"'),
    ("us:title_api_juhe", 'page.title:"API 聚合"'),
    ("us:title_gongyi_short", 'page.title:"公益" AND filename:"api/status"'),
    ("us:sub2_login", 'filename:"api/v1/auth/login" AND filename:"api/v1/settings/public"'),
    ("us:model_plaza_v2", 'filename:"model-plaza"'),
)

NEW_DIRECTORY_URLS: tuple[str, ...] = (
    "https://tokenprice.cc/sitemap-gateway-sites.xml",
    "https://tokenprice.cc/sitemap.xml",
    "https://compute.sinanlab.com/data_v2.json",
    "https://www.zuiquanapi.com/sitemap.xml",
    "https://howtok.net/sitemap.xml",
    "https://aiapipk.com/api/arena/board",
    "https://www.aiapipk.com/sitemap.xml",
    "https://relaywatch.online/api/sites",
    "https://relaywatch.online/sitemap.xml",
    "https://dh.qingjiu.top/api/sites",
    "https://openprice.club/open-data/relay.json",
    "https://openprice.club/sitemap.xml",
    "https://www.tokhub.me/api/public/overview",
    "https://grandet.ai/api/v1/free-credits",
    "https://grandet.ai/sitemap.xml",
    "https://veridrop.org/sitemap.xml",
    "https://veridrop.app/sitemap.xml",
    "https://www.okkmax.com/sitemap.xml",
    "https://www.helpaio.com/sitemap.xml",
    "https://www.hvoyai.com/sitemap.xml",
    "https://aiapiprice.com/sitemap.xml",
    "https://gongyizhan.com/sitemap.xml",
    "https://ztest.ai/sitemap.xml",
    "https://aizzb.cn/sitemap.xml",
    "https://aisuce.cc/sitemap.xml",
    "https://www.oken.ai/sitemap.xml",
    "https://ccnavx.com/sitemap.xml",
    "https://chatgpt.top/sitemap-index.xml",
    "https://www.apizhongzhuanzhan.com/sitemap.xml",
    "https://tokennav.cc/sitemap.xml",
    "https://ai.xulas.fun/sitemap.xml",
    "https://cardnav.xyz/sitemap.xml",
    "https://ot.nekro.ai/sitemap.xml",
    "https://lmspeed.net/sitemap.xml",
    "https://apitest.bashige.com/sitemap.xml",
    "https://model-check.org/sitemap.xml",
    "https://mix.01yapi.cc/sitemap.xml",
    "https://aiprobe.top/sitemap.xml",
    "https://www.traktoken.com/sitemap.xml",
    "https://freellm.net/sitemap.xml",
    "https://freellmapi.co/sitemap.xml",
    "https://omniroute.online/sitemap.xml",
    "https://rullm.org/sitemap.xml",
    "https://api-rank-lake.vercel.app/sitemap.xml",
    "https://aizhongzhuanzhan.github.io/sitemap.xml",
    "https://apizhongzhuanzhan.github.io/sitemap.xml",
    "https://airanking.github.io/sitemap.xml",
    "https://ytzzjx.github.io/sitemap.xml",
    "https://panxunying.github.io/ai-coding-welfare/",
    "https://liuda30201.github.io/AI-Coding/",
    "https://aethercore-dev.github.io/relay-radar/",
    "https://misty1999sd.github.io/motan-ai-radar/",
    "https://xiaopeng66.github.io/ai-welfare-daily/",
    "https://bubblevv.github.io/ai-api-gongyi-nav/",
    "https://q-shuang-dot.github.io/ai-coding-welfare/",
    "https://liumowan.github.io/Free-API/",
    "https://wilson040829.github.io/ai-coding-free-api/",
    "https://minshurui.github.io/ai-api-gongyi-nav/",
    "https://kiwigeorgemini.github.io/checkin-garden/",
    "https://haha0510.github.io/llm-api-public-stations/",
    "https://tokenforfree.github.io/free-llm/",
    "https://posstos.github.io/ai-relay-welfare/",
    "https://jliushi.github.io/ai-relay/",
    "https://gpt5free.github.io/free2ai-relay-077/",
)

CURATED_GITHUB_REPOS: tuple[str, ...] = (
    "zzsting88/relayAPI", "hvoyai/awesome-ai-api", "panxunying/ai-coding-welfare",
    "bytedoger/awesome-OpenPrice", "mn-api/awesome-ai-proxy", "canarybyte/veridrop",
    "liuda30201/AI-Coding", "peter123023/awesome-claude-api", "lmdk321321/GPT-Rankings",
    "kirito8/free-newapi", "charleslee8266/cardnav-web", "cutetailbud/FastAIToken",
    "yaojingang/TokHub", "fanbidog/okkmax-web", "AetherCore-Dev/relay-radar",
    "l1i1/ai-router-reviews", "bubblevv/ai-api-gongyi-nav", "wynx1123/ai-welfare-hub",
    "sstxww/yangmao-fuli-zhongzhuanzhan", "waw666waw666/awesome-ai-relay-and-cards",
    "Q-shuang-dot/ai-coding-welfare", "star5o/ai-coding-welfare", "1sh1ro/ai-api-zhongzhuan",
    "18534516725/llm-api-setup-guides", "NekroAI/one-tracker", "bnlbnf/relaywatch",
    "Chenking-maker/api-rank", "ytzzjx/ytzzjx.github.io", "posstos/ai-relay-welfare",
    "ttys0102/ai-coding-free-sites", "liumowan/Free-API", "cfrs2005/awesome-claude-code-relay",
    "xiaopeng66/ai-welfare-daily", "Han-maker-wp/awesome-ai-api-hub", "AX7795/free-api-sites",
    "haha0510/llm-api-public-stations", "tokenforfree/free-llm", "tokenprice-cc/ai-coding-prices",
    "wilson040829/ai-coding-free-api", "jliushi/ai-relay", "silankfakentend/ai-api-providers",
    "boyan0928/ai-welfare-hub", "daheiai/awesome-api-proxy", "gpt5free/free2ai-relay-077",
    "Danjack85/xusuo-switch", "yeziqaz/API-Public-Benefits-Sites", "qingjiu-qq/ai-nav-public",
    "sinanlabs/compute", "misty1999sd/motan-ai-radar", "minshurui/ai-api-gongyi-nav",
    "kiwigeorgemini/checkin-garden", "openprice-club/ai-subscription-prices",
    "QHSsss/charity_site_bookmark", "wll8/ai-proxy", "dimthink/PriceAI",
    "hanzohanzhe/Grandet", "cuihuan/awesome-ai-gateway", "cheaper-inference/OmniRoute",
    "tashfeenahmed/freellmapi", "mnfst/awesome-free-llm-apis",
    "open-free-llm-api/awesome-freellm-apis", "vava-nessa/free-coding-models",
    "kasaraexp/awesome-ai-russia-kazakhstan", "wbatman/ai-relay-nav",
    "yangqi1309134997-coder/free-model-links", "iamgodnmd-ops/relay-audit",
)

_SITEMAP_DOM_SEG_RE = re.compile(
    r"/(?:gateway|gateways|site|sites|relay|relays|station|stations|provider|providers|vendor|vendors|api|shop|detail|review|go)/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)",
    re.I,
)

GITHUB_EXTRA_QUERIES: tuple[str, ...] = (
    "sub2api list", "new-api 公益站", "claude code 中转站", "codex 中转 api",
    "veloera 公益站", "done-hub api", "one-api 公益", "ai api 聚合 中转",
    "anthropic proxy list", "deepseek 中转 公益", "openai api proxy china",
    "linux.do 公益站", "ai 公益站 导航", "免费 api 中转", "claude code relay",
    "new-api 导航", "大模型 公益 api", "all-api-hub", "api 公益 汇总",
)

RELAY_TLDS: tuple[str, ...] = (
    "com", "ai", "cc", "top", "vip", "icu", "xyz", "cn", "net", "org",
    "io", "dev", "pro", "me", "site", "online", "cloud", "shop", "chat",
    "link", "co", "store", "fun", "club", "work", "tech", "space", "run",
    "app", "ink", "xin", "ltd",
)

RELAY_SUB_PREFIXES: tuple[str, ...] = (
    "api", "new", "sub", "cc", "code", "claude", "codex", "v2", "pro",
    "vip", "ai", "llm", "chat", "gw", "relay", "proxy", "free", "open",
    "hk", "us", "jp", "sg", "cn", "router", "hub", "one", "fast", "console",
)

# Skip ultra-generic 1-word brands when expanding multi-TLD to keep precision very high
GENERIC_BRANDS = {
    "api", "ai", "chat", "code", "cloud", "dev", "app", "web", "net", "pro",
    "vip", "top", "free", "open", "fast", "hub", "lab", "one", "new", "sub",
    "gpt", "llm", "bot", "run", "box", "key", "pay", "doc", "docs", "mail",
    "test", "demo", "beta", "home", "shop", "store", "link", "site", "info",
    "data", "work", "tech", "play", "live", "plus", "mini", "max", "ultra",
    "super", "star", "moon", "sun", "sky", "cat", "dog", "fox", "bee", "ant",
    "go", "up", "hi", "ok", "my", "me", "us", "hk", "cn", "jp", "sg", "uk",
}

RELAY_BRAND_HINT_RE = re.compile(
    r"(?:api|gpt|claude|codex|llm|ai|token|router|relay|proxy|hub|code|chat|bot|model|deep|gem|agi|yun|suan|zhi|mo|zhongzhuan|gongyi|newapi|oneapi|sub2)",
    re.I,
)


def _is_public_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
        return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast)
    except ValueError:
        return False


def _dns_resolve_one(host: str) -> str | None:
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        for info in infos:
            addr = info[4][0]
            if _is_public_ip(addr):
                return addr
    except OSError:
        return None
    return None


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def _save_json(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")


def _http_json(url: str, ua: str, timeout: float = 15.0, headers: dict[str, str] | None = None) -> dict[str, Any] | list[Any] | None:
    hdrs = {"User-Agent": ua, "Accept": "application/json", **(headers or {})}
    req = urllib.request.Request(url, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read(5_000_000).decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        return None


def harvest_unfinished_pool(listed: set[str], block: set[str]) -> dict[str, set[str]]:
    """Recover domains that never finished probing due to --deadline or transient timeouts."""
    out: dict[str, set[str]] = {}
    if not MP.PROGRESS.exists():
        return out
    last: dict[str, str] = {}
    for ln in MP.PROGRESS.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            o = json.loads(ln)
        except ValueError:
            continue
        d = R.norm_domain(str(o.get("domain") or ""))
        if not d:
            continue
        if o.get("adopted") or o.get("stage0"):
            last[d] = "OK"
        else:
            last[d] = str(o.get("reason") or "")
    for d, reason in last.items():
        if d in listed or reason == "OK" or not X.acceptable(d, block):
            continue
        if reason in ("整体时限内未完成", "超时") or "401/403" in reason or "格式未支持" in reason or "HTTP 50" in reason or "HTTP 52" in reason:
            out.setdefault(d, set()).add("pool:unfinished_20k")
    return out


def harvest_urlscan(ua: str, block: set[str], max_per_query: int = 1200, use_cache: bool = True) -> dict[str, set[str]]:
    """Paginate urlscan.io public search API across high-precision relay fingerprints."""
    cache: dict[str, list[str]] = {}
    if use_cache and URLSCAN_CACHE.exists():
        try:
            cache = json.loads(URLSCAN_CACHE.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            cache = {}

    out: dict[str, set[str]] = {}
    for label, q in URLSCAN_QUERIES:
        if label in cache and use_cache:
            for d in cache[label]:
                if X.acceptable(d, block):
                    out.setdefault(d, set()).add(label)
            continue
        found_q: set[str] = set()
        search_after: str | None = None
        pages = 0
        max_pages = max(1, (max_per_query + 99) // 100)
        while pages < max_pages:
            u = f"https://urlscan.io/api/v1/search/?q={urllib.parse.quote(q)}&size=100"
            if search_after:
                u += f"&search_after={urllib.parse.quote(search_after)}"
            doc = _http_json(u, ua, timeout=15.0)
            if not isinstance(doc, dict):
                break
            results = doc.get("results") or []
            if not results:
                break
            for it in results:
                page = it.get("page") or {}
                task = it.get("task") or {}
                for raw_d in (page.get("domain"), task.get("domain")):
                    d = X.norm(str(raw_d or ""))
                    if d and not X.is_ip(d) and X.acceptable(d, block):
                        found_q.add(d)
            pages += 1
            sort_tok = results[-1].get("sort")
            if len(results) < 90 or not isinstance(sort_tok, list) or len(sort_tok) < 2:
                break
            search_after = ",".join(str(x) for x in sort_tok)
            time.sleep(0.32)
        cache[label] = sorted(found_q)
        for d in found_q:
            out.setdefault(d, set()).add(label)
        OPS.mkdir(parents=True, exist_ok=True)
        URLSCAN_CACHE.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
        print(f"  urlscan {label:22s}: {len(found_q):5d} hosts (pages={pages})", flush=True)
        time.sleep(0.3)
    return out


def harvest_dns_siblings(
    listed: set[str],
    block: set[str],
    *,
    dns_workers: int = 240,
    max_tld_brands: int = 2600,
    max_sub_roots: int = 3500,
) -> tuple[dict[str, set[str]], dict[str, int]]:
    """Fast concurrent DNS-pre-filtered Multi-TLD brand expansion + non-wildcard subdomain expansion."""
    # Prefer active priced roots first, then other verified roots
    raw_doms = {f.name[:-8] for f in R.RAW.glob("*.json.gz")}
    ordered_seeds = sorted(raw_doms) + sorted(listed - raw_doms)

    seen_roots: list[str] = []
    seen_root_set: set[str] = set()
    brands: list[tuple[str, str]] = []  # (brand_label, source_root)
    seen_brands: set[str] = set()

    for d in ordered_seeds:
        rt = X.root_of(d)
        if not rt or rt in seen_root_set:
            continue
        seen_root_set.add(rt)
        seen_roots.append(rt)
        brand = rt.split(".")[0].lower()
        if (
            len(brand) >= 5
            and brand not in GENERIC_BRANDS
            and brand not in seen_brands
            and RELAY_BRAND_HINT_RE.search(brand)
            and re.fullmatch(r"[a-z0-9-]+", brand)
        ):
            seen_brands.add(brand)
            brands.append((brand, rt))

    # 1. Generate Multi-TLD candidates (only for high-signal relay brand names)
    tld_candidates: list[str] = []
    for brand, orig_rt in brands[:max_tld_brands]:
        for tld in RELAY_TLDS:
            cand = f"{brand}.{tld}"
            if cand != orig_rt and cand not in listed and cand not in seen_root_set and X.acceptable(cand, block):
                tld_candidates.append(cand)

    print(f"  dns_siblings: testing {len(tld_candidates)} multi-TLD candidates across {min(len(brands), max_tld_brands)} relay brands...", flush=True)
    out: dict[str, set[str]] = {}
    t0 = time.time()
    tld_resolved = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=dns_workers) as pool:
        futs = {pool.submit(_dns_resolve_one, h): h for h in tld_candidates}
        for i, fut in enumerate(concurrent.futures.as_completed(futs), 1):
            h = futs[fut]
            try:
                ip = fut.result()
            except Exception:  # noqa: BLE001
                ip = None
            if ip:
                tld_resolved += 1
                out.setdefault(h, set()).add("dns:multi_tld")
            if i % 10000 == 0 or i == len(tld_candidates):
                print(f"    multi-TLD DNS {i}/{len(tld_candidates)} resolved={tld_resolved} ({time.time()-t0:.1f}s)", flush=True)

    # 2. Wildcard-filtered subdomain expansion on verified roots
    target_roots = seen_roots[:max_sub_roots]
    print(f"  dns_siblings: wildcard-checking {len(target_roots)} roots...", flush=True)
    non_wild_roots: list[str] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=dns_workers) as pool:
        wfuts = {pool.submit(_dns_resolve_one, f"zz-nowildcard-9x7q.{rt}"): rt for rt in target_roots}
        for fut in concurrent.futures.as_completed(wfuts):
            rt = wfuts[fut]
            try:
                w_ip = fut.result()
            except Exception:  # noqa: BLE001
                w_ip = None
            if not w_ip:
                non_wild_roots.append(rt)

    sub_candidates: list[str] = []
    for rt in non_wild_roots:
        for pfx in RELAY_SUB_PREFIXES:
            h = f"{pfx}.{rt}"
            if h not in listed and X.acceptable(h, block):
                sub_candidates.append(h)

    print(f"  dns_siblings: testing {len(sub_candidates)} non-wildcard subdomains ({len(non_wild_roots)} clean roots)...", flush=True)
    t1 = time.time()
    sub_resolved = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=dns_workers) as pool:
        sfuts = {pool.submit(_dns_resolve_one, h): h for h in sub_candidates}
        for i, fut in enumerate(concurrent.futures.as_completed(sfuts), 1):
            h = sfuts[fut]
            try:
                ip = fut.result()
            except Exception:  # noqa: BLE001
                ip = None
            if ip:
                sub_resolved += 1
                out.setdefault(h, set()).add("dns:sibling_sub")
            if i % 15000 == 0 or i == len(sub_candidates):
                print(f"    sub DNS {i}/{len(sub_candidates)} resolved={sub_resolved} ({time.time()-t1:.1f}s)", flush=True)

    return out, {
        "tld_tested": len(tld_candidates),
        "tld_resolved": tld_resolved,
        "non_wild_roots": len(non_wild_roots),
        "sub_tested": len(sub_candidates),
        "sub_resolved": sub_resolved,
    }


def harvest_directories(ua: str, block: set[str]) -> tuple[dict[str, set[str]], dict[str, int]]:
    """Concurrently harvest 60+ newly discovered CN & global relay directories, sitemaps & JSON APIs."""
    out: dict[str, set[str]] = {}
    stats: dict[str, int] = {"dir_ok": 0, "dir_hosts": 0}

    def _fetch_one(u: str) -> tuple[str, set[str]]:
        code, body = MS.get(u, ua, timeout=12.0, cap=5_000_000)
        if code != 200 or not body:
            return u, set()
        sp = urllib.parse.urlsplit(u)
        self_rt = X.root_of(sp.hostname or "") or ""
        hs: set[str] = set()
        # 1. Extract domain-shaped path segments from sitemaps/pages (e.g. tokenprice.cc/gateway/<domain>)
        for m in _SITEMAP_DOM_SEG_RE.finditer(body):
            d = X.norm(m.group(1))
            if d and not X.is_ip(d) and X.acceptable(d, block) and X.root_of(d) != self_rt:
                hs.add(d)
        # 2. Extract URLs / bare domains from JSON/HTML/XML bodies
        hs |= X.candidates(body, self_roots={self_rt} if self_rt else set(), extra_block=block)
        # 3. For JSON API responses, also extract bare host strings from dict fields
        if u.endswith(".json") or "/api/" in u:
            hs |= MS.extract_import_hosts(body, block)
        hs = {d for d in hs if X.root_of(d) != self_rt and X.acceptable(d, block)}
        return u, hs

    print(f"  directories: fetching {len(NEW_DIRECTORY_URLS)} sitemaps/APIs/navigators...", flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:
        futs = {pool.submit(_fetch_one, u): u for u in NEW_DIRECTORY_URLS}
        for fut in concurrent.futures.as_completed(futs):
            try:
                u, hs = fut.result()
            except Exception:  # noqa: BLE001
                continue
            if hs:
                stats["dir_ok"] += 1
                stats["dir_hosts"] += len(hs)
                tag = f"dir:{urllib.parse.urlsplit(u).hostname or 'unknown'}"
                for h in hs:
                    out.setdefault(h, set()).add(tag)
                if len(hs) >= 20:
                    print(f"    {tag:32s}: {len(hs):5d} hosts", flush=True)
    return out, stats


def harvest_github_and_subagents(ua: str, block: set[str]) -> tuple[dict[str, set[str]], dict[str, int]]:
    """Harvest domains from subagent lead files + curated & fresh GitHub search repos."""
    out: dict[str, set[str]] = {}
    stats: dict[str, int] = {"subagent_files": 0, "subagent_hosts": 0, "github_repos": 0, "github_hosts": 0}

    # 1. Subagent lead files
    for p in sorted(OPS.glob("subagent-leads-*.txt")):
        stats["subagent_files"] += 1
        txt = p.read_text(encoding="utf-8", errors="replace")
        hs = MS.extract_import_hosts(txt, block)
        stats["subagent_hosts"] += len(hs)
        for h in hs:
            out.setdefault(h, set()).add(f"subagent:{p.stem}")

    # 2. Curated + Fresh GitHub search repositories -> raw README & data JSON extraction
    seen_repos: set[str] = set(CURATED_GITHUB_REPOS)
    for q in GITHUB_EXTRA_QUERIES:
        u = f"https://api.github.com/search/repositories?q={urllib.parse.quote(q)}&sort=updated&per_page=15"
        doc = _http_json(u, ua, timeout=10.0)
        if not isinstance(doc, dict):
            break
        for it in doc.get("items") or []:
            fn = str(it.get("full_name") or "")
            desc = str(it.get("description") or "")
            if not fn or fn in seen_repos:
                continue
            if MS.SEARCH_DROP.search(fn + " " + desc):
                continue
            seen_repos.add(fn)
        time.sleep(0.35)

    stats["github_repos"] = len(seen_repos)
    print(f"  github_fresh: scanning {len(seen_repos)} repos...", flush=True)

    def _scan_repo(repo: str) -> set[str]:
        hosts: set[str] = set()
        for br in ("main", "master"):
            got_any = False
            for fname in ("README.md", "sites.json", "data.json", "data/sites.json", "providers.json", "bookmarks.html"):
                code, body = MS.get(f"https://raw.githubusercontent.com/{repo}/{br}/{fname}", ua, timeout=7.0, cap=1_800_000)
                if code == 200 and body:
                    got_any = True
                    hosts |= X.candidates(body, self_roots={"github.com", "githubusercontent.com"}, extra_block=block)
                    if fname.endswith(".json"):
                        hosts |= MS.extract_import_hosts(body, block)
            if got_any:
                break
        return hosts

    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:
        futs = {pool.submit(_scan_repo, rp): rp for rp in sorted(seen_repos)}
        for fut in concurrent.futures.as_completed(futs):
            rp = futs[fut]
            try:
                hs = fut.result()
            except Exception:  # noqa: BLE001
                hs = set()
            stats["github_hosts"] += len(hs)
            for h in hs:
                if X.acceptable(h, block):
                    out.setdefault(h, set()).add(f"gh:{rp}")
    return out, stats


def cmd_harvest(args: argparse.Namespace) -> dict[str, Any]:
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

    print(f"[20k harvest] baseline listed={len(listed)}", flush=True)
    unf = harvest_unfinished_pool(listed, block)
    _merge(unf)
    print(f"[20k harvest] +unfinished_pool: {len(unf)} -> total={len(merged)}", flush=True)

    if not args.skip_urlscan:
        us = harvest_urlscan(ua, block, max_per_query=args.urlscan_max_per_query, use_cache=not args.no_cache)
        _merge(us)
        print(f"[20k harvest] +urlscan: {len(us)} -> total={len(merged)}", flush=True)

    dir_m, dir_stats = harvest_directories(ua, block)
    _merge(dir_m)
    print(f"[20k harvest] +directories: {len(dir_m)} ({dir_stats}) -> total={len(merged)}", flush=True)

    gh, gh_stats = harvest_github_and_subagents(ua, block)
    _merge(gh)
    print(f"[20k harvest] +github/subagents: {len(gh)} ({gh_stats}) -> total={len(merged)}", flush=True)

    dns_stats: dict[str, int] = {}
    if not args.skip_dns:
        dns_m, dns_stats = harvest_dns_siblings(
            listed,
            block,
            dns_workers=args.dns_workers,
            max_tld_brands=args.max_tld_brands,
            max_sub_roots=args.max_sub_roots,
        )
        _merge(dns_m)
        print(f"[20k harvest] +dns_siblings: {len(dns_m)} ({dns_stats}) -> total={len(merged)}", flush=True)

    # Prioritize highest-precision sources first: urlscan > unfinished_pool > github/subagent > multi_tld > sibling_sub
    def _prio(item: tuple[str, set[str]]) -> tuple[int, int, str]:
        h, labs = item
        if any(l.startswith("us:") for l in labs):
            tier = 0
        elif any(l.startswith("dir:") for l in labs):
            tier = 1
        elif any(l.startswith("pool:") for l in labs):
            tier = 2
        elif any(l.startswith(("gh:", "subagent:")) for l in labs):
            tier = 3
        elif "dns:multi_tld" in labs:
            tier = 4
        else:
            tier = 5
        return (tier, -len(labs), h)

    ordered = sorted(merged.items(), key=_prio)
    items = [
        {"domain": h, "hosts": [h], "in_hub": h in hub, "sources": {"directory": sorted(labs)}}
        for h, labs in ordered
    ]

    OPS.mkdir(parents=True, exist_ok=True)
    out_path = Path(args.out) if getattr(args, "out", None) else OUT_CANDS
    doc = {
        "mined_at": R.now_iso(),
        "elapsed_s": round(time.time() - t0, 1),
        "listed_before": len(listed),
        "candidates": len(items),
        "items": items,
    }
    out_path.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    manifest = {
        "harvested_at": doc["mined_at"],
        "elapsed_s": doc["elapsed_s"],
        "listed_before": len(listed),
        "new_candidates": len(items),
        "dir_stats": dir_stats,
        "github_stats": gh_stats,
        "dns_stats": dns_stats,
        "top_sources": Counter(l for _, labs in ordered for l in labs).most_common(30),
    }
    MANIFEST_20K.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2), flush=True)
    return manifest


def _is_mirror_duplicate(dom: str, res: dict[str, Any], root_sig_map: dict[str, set[tuple[str, int]]]) -> bool:
    """Reject trivial same-root mirrors returning identical (system_name, model_count) on the same root."""
    rt = X.root_of(dom)
    if not rt:
        return False
    st = res.get("status") or {}
    pr = res.get("pricing") or {}
    sname = str(st.get("system_name") or "").strip().lower()
    mc = len(pr.get("data") or [])
    if mc == 0:
        return False
    sig = (sname, mc)
    if sig in root_sig_map.get(rt, set()):
        return True
    root_sig_map.setdefault(rt, set()).add(sig)
    return False


def _turbo_probe(dom: str, ua: str, timeout: float) -> dict[str, Any]:
    """Ultra-fast strict live AI relay probe (10-15x faster than full alt-URL sweep, zero false positives).

    1. Fast DNS pre-check (skips NXDOMAIN/private IPs in ~10ms).
    2. Direct https://<dom>/api/pricing & /api/status via refresh.fetch_one.
    3. If priced -> verify >= MIN_QUOTES normalized quotes.
    4. Else if host responded -> check Sub2API (/api/v1/settings/public + /api/v1/model-plaza)
       and OpenAI-compat /v1/models JSON error/list. Never adopts generic waf-or-closed.
    """
    if not _dns_resolve_one(dom):
        return {"domain": dom, "res": {"pricing_error": "dns_fail"}, "quotes": 0, "gateway": None}
    t_sub = min(float(timeout), 3.8)
    first = R.fetch_one(dom, ua, t_sub)
    best = first
    n = MP.priced_quotes(dom, best) if best.get("pricing") is not None else 0
    if n >= MP.MIN_QUOTES:
        return {"domain": dom, "res": best, "quotes": n, "gateway": None}

    # Check if New-API /api/status succeeded
    st_code = first.get("status_http")
    st_obj = first.get("status")
    if st_code == 200 and isinstance(st_obj, dict) and any(k in st_obj for k in ("system_name", "version", "quota_per_unit", "price")):
        gw = {
            "system": "new-api",
            "gateway_url": f"https://{dom}",
            "http_status": first.get("pricing_http") or 404,
            "site_name": str(st_obj.get("system_name") or "")[:40] or None,
        }
        return {"domain": dom, "res": best, "quotes": 0, "gateway": gw}

    # If host timed out completely on both /api/status and /api/pricing, don't burn 2 more timeouts
    if st_code is None and first.get("pricing_http") is None:
        return {"domain": dom, "res": best, "quotes": 0, "gateway": None}

    # Check Sub2API /api/v1/settings/public (and if Sub2API, also try /api/v1/model-plaza for public quotes!)
    sc, sb, _ = R._get(f"https://{dom}/api/v1/settings/public", ua, t_sub)
    if sc == 200 and sb:
        sj = R._json(sb)
        if isinstance(sj, dict) and sj.get("code") == 0 and isinstance(sj.get("data"), dict):
            # Quickly check if Sub2API exposes public model-plaza pricing
            r_mp = R.fetch_one(dom, ua, t_sub, f"https://{dom}/api/v1/model-plaza")
            n_mp = MP.priced_quotes(dom, r_mp) if r_mp.get("pricing") is not None else 0
            if n_mp >= MP.MIN_QUOTES:
                return {"domain": dom, "res": r_mp, "quotes": n_mp, "gateway": None}
            sn = str(sj["data"].get("site_name") or "").strip()[:40]
            gw = {
                "system": "sub2api",
                "gateway_url": f"https://{dom}",
                "http_status": first.get("pricing_http") or 404,
                "site_name": sn if sn and sn.lower() not in R._GENERIC_SITE_NAMES else None,
            }
            return {"domain": dom, "res": best, "quotes": 0, "gateway": gw}

    # Check OpenAI-compat /v1/models JSON response (strict AI error/list check, zero HTML/WAF false positives)
    mc, mb, _ = R._get(f"https://{dom}/v1/models", ua, t_sub)
    if mc in (200, 400, 401, 403) and mb:
        bs = mb[:1000].decode("utf-8", errors="replace")
        mj = R._json(mb)
        if isinstance(mj, dict) and (R._GATEWAY_ERR_RE.search(bs) or (mc == 200 and isinstance(mj.get("data"), list))):
            gw = {
                "system": R._detect_v1_system(bs),
                "gateway_url": f"https://{dom}",
                "http_status": mc,
                "site_name": None,
            }
            return {"domain": dom, "res": best, "quotes": 0, "gateway": gw}

    return {"domain": dom, "res": best, "quotes": 0, "gateway": None}


def cmd_probe(args: argparse.Namespace) -> dict[str, Any]:
    """High-concurrency resumable live HTTP probe adopting ONLY verified live AI API relays."""
    in_path = Path(args.input) if getattr(args, "input", None) else OUT_CANDS
    if not in_path.exists():
        sys.exit(f"{in_path} missing — run harvest first")
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/2.0)"
    doc = json.loads(in_path.read_text(encoding="utf-8"))
    all_items = doc.get("items") or []

    seeds = list(R.read_seeds())
    seed_set = set(seeds)
    endpoints = _load_json(R.ENDPOINTS, {})
    sources_map = _load_json(MP.SOURCES, {})
    state_doc = _load_json(R.STATE, {})
    if not isinstance(state_doc, dict):
        state_doc = {}

    # Build existing root -> {(system_name, model_count)} signature index in parallel (~2s vs 70s!)
    root_sigs: dict[str, set[tuple[str, int]]] = {}
    def _read_sig(f: Path) -> tuple[str, str, int] | None:
        d = f.name[:-8]
        rt = X.root_of(d)
        if not rt:
            return None
        try:
            sn = json.loads(gzip.decompress(f.read_bytes()))
            sname = str((sn.get("status") or {}).get("system_name") or "").strip().lower()
            mc = len((sn.get("pricing") or {}).get("data") or [])
            return (rt, sname, mc) if mc > 0 else None
        except Exception:  # noqa: BLE001
            return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=32) as rpool:
        for res_sig in rpool.map(_read_sig, R.RAW.glob("*.json.gz")):
            if res_sig:
                root_sigs.setdefault(res_sig[0], set()).add((res_sig[1], res_sig[2]))

    # Skip candidates already probed cleanly in this 20k campaign
    done_20k: set[str] = set()
    prog_20k = OPS / "discover-20k-progress.jsonl"
    if prog_20k.exists() and not args.retry_all:
        for ln in prog_20k.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                o = json.loads(ln)
            except ValueError:
                continue
            d = o.get("domain")
            if d and o.get("reason") != "timeout_deadline":
                done_20k.add(d)

    todo = [it for it in all_items if it["domain"] not in seed_set and it["domain"] not in done_20k]
    if args.limit > 0:
        todo = todo[: args.limit]
    print(f"[20k probe] seeds_before={len(seed_set)} todo={len(todo)} workers={args.workers} target={args.target_total}", flush=True)

    t0 = time.time()
    run_at = R.now_iso()
    adopted_priced = 0
    adopted_gw = 0
    skipped_mirror = 0
    failed = 0
    reasons: Counter[str] = Counter()

    def _flush_state() -> None:
        R.SEEDS.write_text("\n".join(sorted(seed_set)) + "\n", encoding="utf-8")
        _save_json(R.ENDPOINTS, endpoints)
        _save_json(MP.SOURCES, sources_map)
        _save_json(R.STATE, state_doc)

    prog_f = prog_20k.open("a", encoding="utf-8")
    try:
        batch_size = max(args.workers * 4, 400)
        for off in range(0, len(todo), batch_size):
            if time.time() - t0 >= args.deadline:
                print(f"[20k probe] hit deadline ({args.deadline}s), stopping cleanly.", flush=True)
                break
            if args.target_total > 0 and len(seed_set) >= args.target_total:
                print(f"[20k probe] reached target_total={args.target_total}! ({len(seed_set)} seeds)", flush=True)
                break
            batch = todo[off : off + batch_size]
            rem_time = max(15.0, args.deadline - (time.time() - t0))
            with R.nowait_pool(args.workers) as ex:
                if getattr(args, "turbo", False):
                    futs = {ex.submit(_turbo_probe, it["domain"], ua, args.timeout): it for it in batch}
                else:
                    futs = {
                        ex.submit(MP.probe, it["domain"], ua, args.timeout, it.get("hosts") or [], True): it
                        for it in batch
                    }
                for fut in R.safe_completed(futs, min(rem_time, 180.0)):
                    it = futs[fut]
                    dom = it["domain"]
                    try:
                        r = fut.result()
                    except Exception as exc:  # noqa: BLE001
                        failed += 1
                        reasons[type(exc).__name__] += 1
                        prog_f.write(json.dumps({"domain": dom, "reason": type(exc).__name__}) + "\n")
                        continue

                    if r["quotes"] >= MP.MIN_QUOTES:
                        if _is_mirror_duplicate(dom, r["res"], root_sigs):
                            skipped_mirror += 1
                            reasons["mirror_duplicate"] += 1
                            prog_f.write(json.dumps({"domain": dom, "reason": "mirror_duplicate"}) + "\n")
                            continue
                        MP.save_snapshot(dom, r["res"], run_at)
                        seed_set.add(dom)
                        if r["res"].get("pricing_url") and r["res"]["pricing_url"] != f"https://{dom}/api/pricing":
                            endpoints[dom] = r["res"]["pricing_url"]
                        sources_map[dom] = {
                            "mined_at": run_at,
                            "quotes": r["quotes"],
                            "sources": it.get("sources") or {},
                        }
                        adopted_priced += 1
                        prog_f.write(json.dumps({"domain": dom, "adopted": True, "quotes": r["quotes"]}) + "\n")
                    elif r.get("gateway") and r["gateway"].get("system") != "waf-or-closed":
                        gw = r["gateway"]
                        seed_set.add(dom)
                        sv = state_doc.get(dom) if isinstance(state_doc.get(dom), dict) else {}
                        sv.update({
                            "last_gateway_ok": True,
                            "last_system": gw.get("system"),
                            "last_gateway_url": gw.get("gateway_url"),
                            "last_http_status": gw.get("http_status"),
                            "last_attempt_at": run_at,
                        })
                        if gw.get("site_name"):
                            sv["site_name"] = gw["site_name"]
                        state_doc[dom] = sv
                        sources_map[dom] = {
                            "mined_at": run_at,
                            "stage0": True,
                            "system": gw.get("system"),
                            "sources": it.get("sources") or {},
                        }
                        adopted_gw += 1
                        prog_f.write(json.dumps({"domain": dom, "stage0": True, "system": gw.get("system")}) + "\n")
                    else:
                        failed += 1
                        rsn = MP.reason_of(r["res"])
                        reasons[rsn] += 1
                        prog_f.write(json.dumps({"domain": dom, "reason": rsn}) + "\n")
            prog_f.flush()
            _flush_state()
            done_n = adopted_priced + adopted_gw + skipped_mirror + failed
            print(
                f"  [20k probe +{time.time()-t0:.0f}s] processed={done_n}/{len(todo)} "
                f"+priced={adopted_priced} +gw={adopted_gw} mirrors={skipped_mirror} fail={failed} -> total_seeds={len(seed_set)}",
                flush=True,
            )
    finally:
        prog_f.close()
        _flush_state()

    report = {
        "finished_at": R.now_iso(),
        "elapsed_s": round(time.time() - t0, 1),
        "seeds_total": len(seed_set),
        "adopted_priced": adopted_priced,
        "adopted_gateway": adopted_gw,
        "skipped_mirror": skipped_mirror,
        "failed": failed,
        "top_reasons": reasons.most_common(15),
    }
    PROBE_REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)

    h = sub.add_parser("harvest")
    h.add_argument("--urlscan-max-per-query", type=int, default=1200)
    h.add_argument("--dns-workers", type=int, default=240)
    h.add_argument("--max-tld-brands", type=int, default=2600)
    h.add_argument("--max-sub-roots", type=int, default=3500)
    h.add_argument("--skip-urlscan", action="store_true")
    h.add_argument("--skip-dns", action="store_true")
    h.add_argument("--no-cache", action="store_true")
    h.add_argument("--out", default="")

    p = sub.add_parser("probe")
    p.add_argument("--input", default="")
    p.add_argument("--workers", type=int, default=160)
    p.add_argument("--timeout", type=float, default=5.0)
    p.add_argument("--deadline", type=float, default=900.0)
    p.add_argument("--limit", type=int, default=0)
    p.add_argument("--target-total", type=int, default=20500)
    p.add_argument("--retry-all", action="store_true")
    p.add_argument("--turbo", action="store_true")

    args = ap.parse_args()
    if args.cmd == "harvest":
        cmd_harvest(args)
    else:
        cmd_probe(args)


if __name__ == "__main__":
    main()
