"""100x zero-key automated AI relay station discovery engine (stdlib only, read-only).

Discovers genuinely NEW independent AI API relay stations across 4 zero-key channels:
  1. 2026 Relay Directories & Welfare JSON Registries:
     apiranking.com, tokenprice.cc, dhapi.pages.dev, proxycc.cc,
     Q-shuang-dot/ai-coding-welfare, panxunying/ai-coding-welfare, wynx1123/ai-welfare-hub
  2. GitHub Code Search & Issues (uses GITHUB_TOKEN automatically in GitHub Actions):
     real ANTHROPIC_BASE_URL / OPENAI_BASE_URL / all-api-hub / cc-switch configs +
     fresh issues on new-api, sub2api, Veloera, done-hub, all-api-hub
  3. Community Public Feeds (zero-auth JSON / RSS / plain HTML preview):
     V2EX public API (latest + promote/create/openai/claude), NodeSeek RSS,
     Telegram public channel previews (`t.me/s/<channel>`)
  4. Wildcard-flood protection (caps subdomains per non-PSL root) +
     strict production `adapters.adapt()` verification (rejects SaaS & 37.5 placeholders).

Usage:
  python tools/discover_100x.py --workers 48 --deadline 600 --merge-seeds
"""
from __future__ import annotations

import argparse
import json
import os
import re
import socket
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import adapters  # noqa: E402
import refresh as R  # noqa: E402

SEEDS = ROOT / "seeds.txt"
RAW = ROOT / "data" / "raw"
OUT_REPORT = ROOT / "data" / "ops" / "discover-100x-last.json"

UA = "Mozilla/5.0 (compatible; RelayPrice100x/1.0)"
_CTX = ssl._create_unverified_context()

DOMAIN_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$")
URL_HOST_RE = re.compile(r"https?://([a-zA-Z0-9.-]+\.[a-zA-Z]{2,24})(?::\d+)?(?:/|[\"'\s<>)\],]|$)")

BLOCK_SUFFIXES = (
    "localhost", "local", "internal", "home.arpa", "example.com", "example.org", "test.com",
    "nip.io", "sslip.io", "ts.net", "ngrok.io", "ngrok-free.app", "trycloudflare.com",
    "github.com", "githubusercontent.com", "github.io", "gitlab.com", "gitee.com", "npmjs.com",
    "pypi.org", "docker.com", "huggingface.co", "vercel.app", "netlify.app",
    "google.com", "googleapis.com", "gstatic.com", "youtube.com", "youtu.be", "ggpht.com",
    "cloudflare.com", "cloudflare-dns.com", "fastly.net", "akamai.net", "amazonaws.com", "azure.com",
    "microsoft.com", "apple.com", "w3.org", "schema.org", "mozilla.org", "wikipedia.org",
    "openai.com", "anthropic.com", "deepseek.com", "x.ai", "grok.com", "chatgpt.com", "claude.com",
    "groq.com", "cohere.com", "mistral.ai", "nvidia.com", "cerebras.ai", "together.ai", "fireworks.ai",
    "siliconflow.cn", "siliconflow.com", "bigmodel.cn", "aliyun.com", "aliyuncs.com", "tencent.com",
    "baidu.com", "bdstatic.com", "qq.com", "weixin.qq.com", "zhihu.com", "bilibili.com", "feishu.cn",
    "yuque.com", "163.com", "126.com", "gmail.com", "outlook.com", "protonmail.com",
    "t.me", "telegram.org", "telegram.me", "discord.com", "discord.gg", "twitter.com", "x.com",
    "reddit.com", "medium.com", "notion.so", "stripe.com", "paypal.com", "alipay.com",
    "linux.do", "nodeseek.com", "v2ex.com", "shields.io", "jsdelivr.net", "unpkg.com", "cdnjs.com",
    "apiranking.com", "tokenprice.cc", "dhapi.pages.dev", "proxycc.cc", "86109.com", "agentied.work",
    "sitemaps.org", "miit.gov.cn", "beian.miit.gov.cn",
)

BAD_SUBDOMAIN_PREFIXES = ("docs.", "help.", "status.", "blog.", "wiki.", "img.", "static.", "assets.", "cdn-cgi.")
MULTI_TLDS = (
    "com.cn", "net.cn", "org.cn", "co.uk", "co.jp", "com.hk", "com.tw", "com.sg",
    "cc.cd", "dpdns.org", "eu.org", "us.kg", "edu.kg", "qzz.io", "indevs.in", "pages.dev", "workers.dev",
)
COMMON_TLDS = {
    "com", "net", "org", "ai", "io", "cc", "cn", "top", "xyz", "dev", "app", "cloud", "me", "co",
    "uk", "de", "jp", "kr", "hk", "tw", "sg", "us", "ca", "au", "fr", "ru", "in", "eu", "nl",
    "chat", "site", "online", "shop", "store", "vip", "pro", "fun", "live", "tech", "work",
    "link", "click", "space", "club", "host", "zone", "info", "biz", "life", "love", "one",
    "run", "pub", "ink", "wiki", "plus", "cool", "team", "ltd", "group", "codes", "page",
    "lol", "wtf", "sbs", "cfd", "icu", "cyou", "bond", "rest", "cv", "la", "gg", "tv", "im",
    "is", "to", "sh", "ac", "so", "ly", "cx", "si", "do", "asia", "best", "win", "men", "lat",
}

GITHUB_CODE_QUERIES = [
    '"ANTHROPIC_BASE_URL" "https://" NOT localhost NOT 127.0.0.1 NOT anthropic.com',
    '"OPENAI_BASE_URL" "new-api" OR "sub2api" OR "中转" NOT localhost',
    '"OPENAI_API_BASE" "https://" "sk-" NOT openai.com NOT localhost',
    '"/api/pricing" "model_ratio" "enable_groups"',
    '"all-api-hub" "https://" site OR url',
    '"sub2api" "https://" "api_key" OR "base_url"',
    '"cc-switch" "base_url" "https://"',
    '"claude_code" "ANTHROPIC_BASE_URL" "https://"',
    '"cherry-studio" "apiHost" "https://"',
    '"new-api" "base_url" "https://" NOT localhost NOT newapi.pro',
    '"one-api" "base_url" "https://" NOT localhost NOT oneapi',
    '"done-hub" OR "veloera" OR "rix-api" "https://"',
    '"voapi" OR "gpt-load" OR "axonhub" "https://"',
    '"codex" "base_url" "https://" "wire_api"',
    '"opencode" "baseURL" "https://" "deepseek" OR "claude"',
    '"cline" OR "roo-code" "openAiBaseUrl" "https://"',
    '"lobechat" OR "nextchat" "OPENAI_PROXY_URL" "https://"',
    '"newapi" "https://" "api." OR "ai."',
]
GITHUB_ISSUE_REPOS = [
    "QuantumNous/new-api",
    "Wei-Shaw/sub2api",
    "qixing-jk/all-api-hub",
    "deanxv/done-hub",
    "Veloera/Veloera",
    "songquanpeng/one-api",
    "MartialBE/one-hub",
    "Calcium-Ion/new-api-horizon",
    "tbphp/gpt-load",
    "looplj/axonhub",
    "Wei-Shaw/claude-relay-service",
    "musistudio/claude-code-router",
    "farion1231/cc-switch",
    "CherryHQ/cherry-studio",
    "ChatGPTNextWeb/NextChat",
    "lobehub/lobe-chat",
]
TELEGRAM_CHANNELS = [
    "newapi_share",
    "ai_api_free",
    "free_ai_api",
    "claude_api_share",
    "sub2api_share",
    "oneapi_share",
    "ai_api_zhongzhuan",
    "chatgpt_api_share",
]
URLSCAN_STRICT_QUERIES = [
    'page.title:"New API" AND date:>now-30d',
    'page.title:"Sub2API" AND date:>now-30d',
    'page.title:"One API" AND date:>now-30d',
    'page.title:"VoAPI" AND date:>now-60d',
    'page.title:"Done Hub" AND date:>now-60d',
    'page.title:"One Hub" AND date:>now-60d',
    'page.title:"Veloera" AND date:>now-60d',
    'page.title:"Rix API" AND date:>now-60d',
    'page.title:"New API" AND page.domain:top',
    'page.title:"New API" AND page.domain:xyz',
    'page.title:"New API" AND page.domain:cc',
    'page.title:"New API" AND page.domain:cn',
    'page.title:"New API" AND page.domain:ai',
    'page.title:"New API" AND page.domain:cloud',
    'page.title:"New API" AND page.domain:icu',
    'page.title:"New API" AND page.domain:chat',
    'page.title:"New API" AND page.domain:site',
    'page.title:"New API" AND page.domain:vip',
    'page.title:"Sub2API" AND page.domain:top',
    'page.title:"Sub2API" AND page.domain:xyz',
    'page.title:"Sub2API" AND page.domain:cc',
    'page.title:"Sub2API" AND page.domain:cn',
    'page.title:"Sub2API" AND page.domain:ai',
    'page.title:"Sub2API" AND page.domain:cloud',
    'page.title:"New API" AND page.domain:dev',
    'page.title:"New API" AND page.domain:app',
    'page.title:"New API" AND page.domain:me',
    'page.title:"New API" AND page.domain:online',
    'page.title:"New API" AND page.domain:fun',
    'page.title:"New API" AND page.domain:shop',
]


def _get(url: str, *, timeout: float = 12.0, headers: dict[str, str] | None = None, max_bytes: int = 2_500_000) -> tuple[int, str]:
    hdrs = {"User-Agent": UA, "Accept": "*/*"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_CTX) as resp:
            return int(resp.status), resp.read(max_bytes).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return int(e.code), ""
    except Exception:  # noqa: BLE001
        return 0, ""


def normalize_domain(raw: str) -> str | None:
    d = str(raw or "").strip().lower().strip(".")
    if d.startswith("www."):
        d = d[4:]
    if not d or len(d) > 250 or not DOMAIN_RE.match(d):
        return None
    if re.match(r"^\d{1,3}(?:\.\d{1,3}){3}$", d):
        return None
    if any(d.startswith(p) for p in BAD_SUBDOMAIN_PREFIXES):
        return None
    for s in BLOCK_SUFFIXES:
        if d == s or d.endswith("." + s):
            return None
    tld = d.rsplit(".", 1)[-1]
    if tld not in COMMON_TLDS:
        return None
    return d


def root_of(d: str) -> str:
    parts = d.split(".")
    if len(parts) <= 2:
        return d
    last2 = ".".join(parts[-2:])
    if last2 in MULTI_TLDS and len(parts) >= 3:
        return ".".join(parts[-3:])
    return last2


def extract_hosts(text: str) -> set[str]:
    out: set[str] = set()
    for m in URL_HOST_RE.finditer(text or ""):
        h = normalize_domain(m.group(1))
        if h:
            out.add(h)
    return out


def decode_slug(slug: str) -> list[str]:
    s = slug.strip().lower()
    pref, tld = None, None
    for mt in MULTI_TLDS:
        mth = mt.replace(".", "-")
        if s.endswith("-" + mth):
            pref, tld = s[: -len(mth) - 1], mt
            break
    if not pref:
        parts = s.split("-")
        if len(parts) >= 2 and parts[-1] in COMMON_TLDS:
            pref, tld = "-".join(parts[:-1]), parts[-1]
    if not pref or not tld:
        return []
    forms = [f"{pref}.{tld}"]
    toks = pref.split("-")
    if len(toks) >= 2:
        forms.append(".".join(toks) + "." + tld)
        if toks[0] in ("api", "ai", "sub", "sub2", "newapi", "direct", "cf", "cn", "us", "hk", "jp", "vip"):
            forms.append(toks[0] + "." + "-".join(toks[1:]) + "." + tld)
    return [h for h in dict.fromkeys(forms) if normalize_domain(h)]


def harvest_directories() -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}

    def _add(doms: set[str] | list[str], src: str) -> None:
        for d in doms:
            nd = normalize_domain(d)
            if nd:
                found.setdefault(nd, set()).add(src)

    # 1. Sitemap-based 2026 aggregators (+ real /md/llm-gateway/<slug>.md extraction for tokenprice)
    tp_slugs: list[str] = []
    for src, url, marker in (
        ("apiranking", "https://apiranking.com/sitemap.xml", "/p/"),
        ("tokenprice", "https://tokenprice.cc/sitemap-gateway-sites.xml", "/llm-gateway/"),
        ("openprice_club", "https://openprice.club/sitemap-relay.xml", "/relay/site/"),
    ):
        code, body = _get(url, timeout=20.0, max_bytes=3_000_000)
        if code == 200 and body:
            for loc in re.findall(r"<loc>(.*?)</loc>", body):
                if marker in loc:
                    slug = loc.rsplit(marker, 1)[-1].strip("/")
                    _add(decode_slug(slug), src)
                    if src == "tokenprice" and slug:
                        tp_slugs.append(slug)

    # Fetch real external gateway URLs from tokenprice /md/llm-gateway/<slug>.md (allowed by robots.txt)
    if tp_slugs:
        tp_target = tp_slugs[:2000]
        stop_429 = False

        def _fetch_tp(slug: str) -> set[str]:
            if stop_429:
                return set()
            code, body = _get(f"https://tokenprice.cc/md/llm-gateway/{slug}.md", timeout=8.0, max_bytes=80_000)
            if code == 429:
                return {"__429__"}
            if code == 200 and body:
                return extract_hosts(body)
            return set()

        with ThreadPoolExecutor(max_workers=8) as ex:
            for res in ex.map(_fetch_tp, tp_target):
                if "__429__" in res:
                    stop_429 = True
                    continue
                _add(res, "tokenprice_md")

    # 2. Direct JSON / HTML directories & welfare hubs
    for src, url in (
        ("dhapi", "https://dhapi.pages.dev/api/home"),
        ("proxycc", "https://proxycc.cc/"),
        ("qshuang_welfare", "https://raw.githubusercontent.com/Q-shuang-dot/ai-coding-welfare/main/data/sites.json"),
        ("panxunying_welfare", "https://raw.githubusercontent.com/panxunying/ai-coding-welfare/main/data/sites.json"),
        ("wynx_welfare", "https://raw.githubusercontent.com/wynx1123/ai-welfare-hub/main/data/sites.json"),
        ("1sh1ro_zhongzhuan", "https://raw.githubusercontent.com/1sh1ro/ai-api-zhongzhuan/main/data/sites.json"),
    ):
        code, body = _get(url, timeout=15.0)
        if code == 200 and body:
            _add(extract_hosts(body), src)
    return found


def harvest_urlscan_strict(*, max_queries: int = 30, max_pages_per_query: int = 6, pace_s: float = 2.6, deadline_s: float = 900.0) -> dict[str, set[str]]:
    """Anonymous URLScan.io strict AI-gateway title-fingerprint harvest (never bare filename:api/pricing)."""
    found: dict[str, set[str]] = {}
    t0 = time.time()
    api_key = os.environ.get("URLSCAN_API_KEY") or ""
    hdrs = {"Accept": "application/json"}
    if api_key:
        hdrs["API-Key"] = api_key
    retries_429 = 0
    for q in URLSCAN_STRICT_QUERIES[:max_queries]:
        if time.time() - t0 >= deadline_s:
            break
        search_after: str | None = None
        for _ in range(max_pages_per_query):
            if time.time() - t0 >= deadline_s:
                break
            params: dict[str, Any] = {"q": q, "size": 100}
            if search_after:
                params["search_after"] = search_after
            url = f"https://urlscan.io/api/v1/search/?{urllib.parse.urlencode(params)}"
            code, body = _get(url, timeout=15.0, headers=hdrs, max_bytes=3_000_000)
            if code == 429:
                retries_429 += 1
                if retries_429 > 2 or time.time() - t0 + 12.0 >= deadline_s:
                    return found
                time.sleep(10.0)
                continue
            if code == 403:
                return found
            retries_429 = 0
            if code != 200 or not body:
                break
            try:
                doc = json.loads(body)
            except Exception:  # noqa: BLE001
                break
            results = doc.get("results") or []
            if not results:
                break
            for item in results:
                page = item.get("page") or {}
                dom = normalize_domain(str(page.get("domain") or ""))
                if dom:
                    found.setdefault(dom, set()).add("urlscan_strict")
            if not doc.get("has_more") or len(results) < 100:
                break
            sort_vals = results[-1].get("sort")
            if isinstance(sort_vals, list) and sort_vals:
                search_after = ",".join(str(x) for x in sort_vals)
            else:
                break
            time.sleep(pace_s)
        time.sleep(pace_s)
    return found


def harvest_github(token: str) -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}
    hdrs = {"Accept": "application/vnd.github+json"}
    if token:
        hdrs["Authorization"] = f"Bearer {token}"

    # 1. Fresh issues on top relay repos (works with or without token)
    for repo in GITHUB_ISSUE_REPOS:
        code, body = _get(f"https://api.github.com/repos/{repo}/issues?state=all&per_page=50", timeout=12.0, headers=hdrs)
        if code == 200 and body:
            try:
                issues = json.loads(body)
                if isinstance(issues, list):
                    for it in issues:
                        text = f"{it.get('title') or ''}\n{it.get('body') or ''}"
                        for h in extract_hosts(text):
                            found.setdefault(h, set()).add(f"gh_issue:{repo}")
            except Exception:  # noqa: BLE001
                pass
        elif code == 403:
            break
        time.sleep(0.35)

    # 2. Global GitHub Code Search (requires GITHUB_TOKEN — standard in GitHub Actions)
    if token:
        code_hdrs = {**hdrs, "Accept": "application/vnd.github.text-match+json"}
        for q in GITHUB_CODE_QUERIES:
            qs = urllib.parse.urlencode({"q": q, "per_page": 100})
            code, body = _get(f"https://api.github.com/search/code?{qs}", timeout=12.0, headers=code_hdrs)
            if code == 200 and body:
                try:
                    data = json.loads(body)
                    for item in data.get("items") or []:
                        for tm in item.get("text_matches") or []:
                            for h in extract_hosts(str(tm.get("fragment") or "")):
                                found.setdefault(h, set()).add("gh_code_search")
                except Exception:  # noqa: BLE001
                    pass
            elif code in (401, 403):
                break
            time.sleep(2.2)
    return found


def harvest_communities() -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}

    def _add(doms: set[str], src: str) -> None:
        for d in doms:
            found.setdefault(d, set()).add(src)

    # 1. V2EX public JSON API
    for url in (
        "https://www.v2ex.com/api/topics/latest.json",
        "https://www.v2ex.com/api/topics/show.json?node_name=promote",
        "https://www.v2ex.com/api/topics/show.json?node_name=create",
        "https://www.v2ex.com/api/topics/show.json?node_name=openai",
    ):
        code, body = _get(url, timeout=10.0)
        if code == 200 and body:
            try:
                topics = json.loads(body)
                if isinstance(topics, list):
                    for t in topics:
                        blob = f"{t.get('title') or ''}\n{t.get('content') or ''}"
                        if re.search(r"api|中转|公益|claude|codex|gpt|deepseek|new-?api|sub2api|relay", blob, re.I):
                            _add(extract_hosts(blob), "v2ex")
            except Exception:  # noqa: BLE001
                pass

    # 2. NodeSeek public RSS
    code, body = _get("https://rss.nodeseek.com/", timeout=10.0)
    if code == 200 and body:
        for item in re.findall(r"<item>(.*?)</item>", body, re.S):
            if re.search(r"api|中转|公益|claude|codex|gpt|deepseek|new-?api|sub2api|relay", item, re.I):
                _add(extract_hosts(item), "nodeseek_rss")

    # 3. Telegram public web previews (plain read-only GET, zero auth)
    for ch in TELEGRAM_CHANNELS:
        code, body = _get(f"https://t.me/s/{ch}", timeout=10.0)
        if code == 200 and body:
            _add(extract_hosts(body), f"tg:{ch}")
    return found


def _count_real_models(pricing_norm: dict[str, Any]) -> int:
    rows = pricing_norm.get("data") if isinstance(pricing_norm, dict) else None
    if not isinstance(rows, list):
        return 0
    real = 0
    for r in rows:
        if not isinstance(r, dict):
            continue
        gp, mp, mr = r.get("group_price"), r.get("model_price"), r.get("model_ratio")
        if isinstance(gp, dict) and gp:
            real += 1
        elif isinstance(mp, (int, float)) and not isinstance(mp, bool) and mp > 0:
            real += 1
        elif isinstance(mr, (int, float)) and not isinstance(mr, bool) and mr > 0 and abs(mr - 37.5) > 1e-6:
            real += 1
    return real


def verify_relay(host: str, timeout: float = 5.0) -> dict[str, Any] | None:
    try:
        with socket.create_connection((host, 443), timeout=min(3.0, timeout)):
            pass
    except Exception:  # noqa: BLE001
        return None

    system = ""
    models = 0
    pricing_ok = False
    gateway_ok = False

    for ep in ("/api/pricing", "/api/public/pricing", "/api/v1/model-plaza", "/api/ratio_config", "/api/available_model"):
        code, body = _get(f"https://{host}{ep}", timeout=timeout, headers={"Accept": "application/json"})
        if code == 200 and body:
            try:
                j = json.loads(body)
                ad = adapters.adapt(j)
            except Exception:  # noqa: BLE001
                ad = None
            if ad is not None:
                pnorm, _, sname = ad
                mc = _count_real_models(pnorm)
                if mc > 0:
                    pricing_ok = True
                    models = mc
                    system = sname or system
                    break

    if not pricing_ok:
        code, body = _get(f"https://{host}/api/status", timeout=timeout, headers={"Accept": "application/json"})
        if code == 200 and body:
            try:
                j = json.loads(body)
                d = j.get("data") if isinstance(j, dict) and isinstance(j.get("data"), dict) else j
                if isinstance(d, dict) and len(set(k.lower() for k in d) & {"system_name", "quota_per_unit", "start_time", "version", "usd_exchange_rate"}) >= 2:
                    gateway_ok = True
                    system = system or "new-api"
            except Exception:  # noqa: BLE001
                pass

    if not pricing_ok and not gateway_ok:
        code, body = _get(f"https://{host}/api/v1/settings/public", timeout=timeout, headers={"Accept": "application/json"})
        if code == 200 and body:
            try:
                j = json.loads(body)
                d = j.get("data") if isinstance(j, dict) and isinstance(j.get("data"), dict) else j
                if isinstance(d, dict) and any(k in d for k in ("site_name", "model_plaza_enabled", "registration_enabled")):
                    gateway_ok = True
                    system = system or "sub2api"
            except Exception:  # noqa: BLE001
                pass

    if pricing_ok or gateway_ok:
        return {
            "domain": host,
            "tier": "tier_a_pricing" if pricing_ok else "tier_b_gateway",
            "system": system or "api-gateway",
            "real_models": models,
        }
    return None


def filter_wildcard_floods(domains: list[str], *, max_per_root: int = 15) -> list[str]:
    """Drop wildcard-flood domains when >max_per_root subdomains share one 3-label root."""
    c3 = Counter(".".join(d.split(".")[-3:]) for d in domains if d.count(".") >= 2)
    floods = {r for r, cnt in c3.items() if cnt > max_per_root}
    kept: list[str] = []
    seen_flood: set[str] = set()
    for d in domains:
        hit = next((r for r in floods if d == r or d.endswith("." + r)), None)
        if hit:
            if hit not in seen_flood:
                seen_flood.add(hit)
                kept.append(hit)
            continue
        kept.append(d)
    return kept


def merge_into_seeds(new_domains: list[str], tag: str) -> int:
    existing = set(R.read_seeds())
    add = sorted(d for d in set(new_domains) if d and d not in existing)
    if not add:
        return 0
    raw = SEEDS.read_text(encoding="utf-8") if SEEDS.exists() else ""
    sep = "" if (not raw or raw.endswith("\n")) else "\n"
    SEEDS.write_text(raw + sep + f"# --- {tag} {datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%MZ')} ---\n" + "\n".join(add) + "\n", encoding="utf-8", newline="\n")
    return len(add)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="100x zero-key AI relay discovery engine")
    ap.add_argument("--workers", type=int, default=24)
    ap.add_argument("--timeout", type=float, default=5.0)
    ap.add_argument("--deadline", type=float, default=600.0)
    ap.add_argument("--max-verify", type=int, default=1500)
    ap.add_argument("--merge-seeds", action="store_true", help="append verified live relays into seeds.txt")
    ap.add_argument("--skip-dirs", action="store_true")
    ap.add_argument("--skip-github", action="store_true")
    ap.add_argument("--skip-communities", action="store_true")
    ap.add_argument("--skip-urlscan", action="store_true")
    ap.add_argument("--urlscan-deadline", type=float, default=300.0)
    args = ap.parse_args(argv)

    t0 = time.time()
    existing = set(R.read_seeds()) | {p.name[:-8].lower() for p in RAW.glob("*.json.gz")} if RAW.exists() else set(R.read_seeds())
    known_roots = {root_of(d) for d in existing}
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""

    cands: dict[str, set[str]] = {}
    per_source_raw: Counter[str] = Counter()

    def _merge_src(res: dict[str, set[str]]) -> None:
        for d, srcs in res.items():
            cands.setdefault(d, set()).update(srcs)
            for s in srcs:
                per_source_raw[s] += 1

    if not args.skip_dirs:
        _merge_src(harvest_directories())
    if not args.skip_github:
        _merge_src(harvest_github(token))
    if not args.skip_communities:
        _merge_src(harvest_communities())
    if not args.skip_urlscan:
        _merge_src(harvest_urlscan_strict(deadline_s=args.urlscan_deadline))

    fresh = [d for d in sorted(cands) if d not in existing]
    fresh = filter_wildcard_floods(fresh, max_per_root=15)
    # Prioritize brand-new independent roots first
    fresh.sort(key=lambda d: (0 if root_of(d) not in known_roots else 1, d))
    targets = fresh[: args.max_verify]
    print(f"discover_100x: raw_cands={len(cands)} fresh_dedup={len(fresh)} probing={len(targets)} (gh_token={'yes' if token else 'no'}) top_srcs={per_source_raw.most_common(8)}", flush=True)

    verified: list[dict[str, Any]] = []
    per_source_verified: Counter[str] = Counter()
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
        futs = {ex.submit(verify_relay, d, args.timeout): d for d in targets}
        for fut in as_completed(futs):
            if time.time() - t0 > args.deadline:
                break
            d = futs[fut]
            try:
                res = fut.result()
            except Exception:  # noqa: BLE001
                res = None
            if res:
                srcs = sorted(cands.get(d, set()))
                res["sources"] = srcs
                res["new_root"] = root_of(d) not in known_roots
                for s in srcs:
                    per_source_verified[s] += 1
                verified.append(res)

    merged = merge_into_seeds([r["domain"] for r in verified], "discover-100x") if args.merge_seeds and verified else 0
    report = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "elapsed_s": round(time.time() - t0, 1),
        "raw_candidates": len(cands),
        "fresh_candidates": len(fresh),
        "probed": len(targets),
        "verified_total": len(verified),
        "verified_priced": sum(1 for r in verified if r["tier"] == "tier_a_pricing"),
        "verified_gateway": sum(1 for r in verified if r["tier"] == "tier_b_gateway"),
        "new_independent_roots": len({root_of(r["domain"]) for r in verified if r.get("new_root")}),
        "merged_into_seeds": merged,
        "per_source_raw": dict(per_source_raw.most_common(20)),
        "per_source_verified": dict(per_source_verified.most_common(20)),
        "top20": sorted(verified, key=lambda x: -x["real_models"])[:20],
    }
    OUT_REPORT.parent.mkdir(parents=True, exist_ok=True)
    OUT_REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "top20"}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
