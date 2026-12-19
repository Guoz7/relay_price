"""Social & community search-source harvester inspired by yichen-research-skill (MIT).

Expands AI relay station discovery beyond GitHub / urlscan / sitemaps into
free, zero-key social and developer search indexes:
  1. Anysearch public search API (https://api.anysearch.com/v1/search) across
     Linux.do, Zhihu, WeChat MP, V2EX, NodeSeek, Juejin, cnblogs, GitHub,
     Notion, Xiaohongshu, Reddit, X, plus global keyword queries; also follows
     public article/post/README URLs returned by search to harvest embedded links.
  2. Bilibili free search + video description + pinned/top comments
     (api.bilibili.com + uapis.cn fallback).
  3. Reddit archive search (arctic-shift.photon-reddit.com with explicit
     subreddits: ClaudeAI, LocalLLaMA, SillyTavernAI, OpenAI, AI_Agents).

Outputs:
  - data/ops/subagent-leads-social-yichen.txt (picked up automatically by discover_20k.py)
  - data/ops/social-yichen-discovery.json (channel breakdown, verified live relays, metrics)

Usage:
  py -3.12 tools/discover_social_sources.py run --probe --import-vault
"""
from __future__ import annotations

import argparse
import concurrent.futures
import html
import http.cookiejar
import json
import re
import socket
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"
OPS = DATA / "ops"
WORKSPACE_ROOT = ROOT.parent
VAULT_DB = WORKSPACE_ROOT / "procurement-runs" / "relay-vault" / "relay-vault-live.db"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import mine_extract as X  # noqa: E402
import mine_sources as MS  # noqa: E402
import refresh as R  # noqa: E402

ANYSEARCH_URL = "https://api.anysearch.com/v1/search"
BILI_SEARCH_URL = "https://api.bilibili.com/x/web-interface/search/type"
BILI_VIEW_URL = "https://api.bilibili.com/x/web-interface/view"
BILI_REPLY_URL = "https://api.bilibili.com/x/v2/reply/main"
UAPI_BILI_VIEW_URL = "https://uapis.cn/api/v1/social/bilibili/videoinfo"
ARCTIC_POSTS_URL = "https://arctic-shift.photon-reddit.com/api/posts/search"
LYZEM_SEARCH_URL = "https://lyzem.com/search"
URLSCAN_SEARCH_URL = "https://urlscan.io/api/v1/search/"

OUT_LEADS = OPS / "subagent-leads-social-yichen.txt"
OUT_REPORT = OPS / "social-yichen-discovery.json"

DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
# Anysearch is reachable directly; local Clash proxy exits from a shared IP whose free quota exhausts early.
_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _anysearch_open(req: urllib.request.Request, timeout: float = 12.0):
    """Open Anysearch request directly (never via shared Clash proxy exit IP)."""
    return _DIRECT_OPENER.open(req, timeout=timeout)


ANYSEARCH_QUERIES: tuple[tuple[str, str], ...] = (
    ("any:x_relay", 'site:x.com "公益站" new-api OR sub2api OR 中转'),
    ("any:x_claude", 'site:x.com "Claude Code" 中转 OR 公益 api'),
    ("any:x_codex", 'site:x.com Codex 中转 OR 公益站 api'),
    ("any:x_free", 'site:x.com free api relay new-api'),
    ("any:twitter_relay", 'site:twitter.com 公益站 OR 中转站 new-api'),
    ("any:linuxdo_recent", 'site:linux.do 公益站 new-api 2026 OR 中转站'),
    ("any:linuxdo_key", 'site:linux.do API Key 公益站 分享 中转'),
    ("any:nodeseek_recent", 'site:nodeseek.com 公益站 new-api OR sub2api OR 中转 2026'),
    ("any:nodeseek_cc", 'site:nodeseek.com "Claude Code" 中转 OR 公益 api'),
    ("any:github_recent", 'site:github.com "new-api" OR "sub2api" relay list sites 2026'),
    ("any:tg_relay", 't.me 公益站 new-api OR sub2api API'),
    ("any:newapi_gongyi", '"new-api" "公益站" https'),
    ("any:sub2api_relay", '"sub2api" "中转" https'),
    ("any:claude_relay", '"Claude Code" "中转站" "api" 推荐'),
    ("any:codex_relay", '"Codex" "中转站" OR "公益站" api'),
    ("any:veloera_relay", '"Veloera" OR "Done Hub" "中转" api'),
    ("any:oneapi_gongyi", '"one-api" "公益站" 推荐'),
    ("any:linuxdo", "site:linux.do 公益站 new-api OR sub2api"),
    ("any:linuxdo_cc", 'site:linux.do "Claude Code" 中转 OR 公益'),
    ("any:wechat", 'site:mp.weixin.qq.com "API中转站" OR "公益站" new-api'),
    ("any:zhihu", 'site:zhihu.com "API中转" OR "公益站" new-api OR one-api'),
    ("any:v2ex", 'site:v2ex.com "API中转" OR "new-api" OR "one-api"'),
    ("any:nodeseek", 'site:nodeseek.com "new-api" OR "公益站" OR "中转站"'),
    ("any:techblogs", 'site:juejin.cn OR site:cnblogs.com "中转站" "new-api" OR "one-api"'),
    ("any:xhs", 'site:xiaohongshu.com "API中转" OR "公益站" claude'),
    ("any:github_lists", 'site:github.com "公益站" "new-api" OR "sub2api"'),
    ("any:en_proxy", '"new-api" OR "sub2api" "api/pricing" OR "api/v1/settings/public"'),
)

BILI_QUERIES: tuple[str, ...] = (
    "new-api 公益站",
    "sub2api 中转",
    "API中转站",
    "Claude Code 中转",
    "Codex 公益站",
    "免费大模型 API 公益站",
    "Veloera 中转",
    "One API 公益站",
    "Cursor API 中转",
    "Gemini API 中转",
    "大模型 公益站 汇总",
    "AI API 聚合 中转",
)

LYZEM_TG_QUERIES: tuple[str, ...] = (
    "公益站",
    "new-api",
    "sub2api",
    "one-api",
    "API中转",
    "Claude Code 中转",
    "Codex 中转",
    "Veloera",
    "Done Hub",
    "api/pricing",
)

URLSCAN_RECENT_QUERIES: tuple[tuple[str, str], ...] = (
    ("urlscan:sub2api_pub", 'filename:"api/v1/settings/public" AND date:>now-30d'),
    ("urlscan:status_pricing", 'filename:"api/status" AND filename:"api/pricing" AND date:>now-30d'),
    ("urlscan:status_notice", 'filename:"api/status" AND filename:"api/notice" AND date:>now-30d'),
    ("urlscan:model_plaza", 'filename:"api/v1/model-plaza" AND date:>now-30d'),
    ("urlscan:title_newapi", 'page.title:"New API" AND date:>now-30d'),
    ("urlscan:title_sub2api", 'page.title:"Sub2API" AND date:>now-30d'),
    ("urlscan:title_oneapi", 'page.title:"One API" AND date:>now-30d'),
    ("urlscan:title_veloera", 'page.title:"Veloera" AND date:>now-30d'),
    ("urlscan:title_donehub", 'page.title:"Done Hub" AND date:>now-30d'),
    ("urlscan:title_voapi", 'page.title:"VoAPI" AND date:>now-30d'),
    ("urlscan:title_gongyi", 'page.title:"公益" AND date:>now-30d'),
    ("urlscan:title_zhongzhuan", 'page.title:"中转" AND date:>now-30d'),
    ("urlscan:title_cc", 'page.title:"Claude Code" AND date:>now-30d'),
    ("urlscan:title_codex", 'page.title:"Codex" AND filename:"api/status" AND date:>now-30d'),
    ("urlscan:sub2_login", 'filename:"api/v1/auth/login" AND filename:"api/v1/settings/public" AND date:>now-30d'),
    ("urlscan:7d_sub2api_pub", 'filename:"api/v1/settings/public" AND date:>now-7d'),
    ("urlscan:7d_status_pricing", 'filename:"api/status" AND filename:"api/pricing" AND date:>now-7d'),
    ("urlscan:7d_gongyi", 'page.title:"公益" AND date:>now-7d'),
)

REDDIT_SUB_QUERIES: tuple[tuple[str, str], ...] = (
    ("ClaudeAI", "api"),
    ("ClaudeAI", "proxy"),
    ("LocalLLaMA", "new-api"),
    ("SillyTavernAI", "proxy"),
    ("OpenAI", "relay"),
)

# Hosts whose pages never yield plain-GET third-party relay links without login/anti-bot.
SKIP_FOLLOW_HOSTS = (
    "zhihu.com", "zhuanlan.zhihu.com", "xiaohongshu.com", "xhslink.com",
    "weibo.com", "m.weibo.cn", "douyin.com", "tiktok.com", "reddit.com",
    "x.com", "twitter.com", "facebook.com", "instagram.com", "linkedin.com",
    "linux.do", "nodeseek.com", "t.me", "telegram.me",
)

# Extra non-relay noise commonly appearing inside social tech posts (CDNs, blogs, IMs, AI IDEs).
SOCIAL_NOISE_ROOTS = frozenset("""
oschina.net cloud.tencent.com developer.cloud.tencent.com huaweicloud.com bbs.huaweicloud.com
baidubce.com byteimg.com threads.com w3xue.com python4office.cn xiaolincoding.com
openai.azure.com t.me telegram.me discord.gg discord.com arxiv.org medium.com substack.com
dev.to hashnode.dev stackoverflow.com npmjs.com pypi.org docker.com hub.docker.com
""".split())


def load_known_and_block() -> tuple[set[str], set[str]]:
    """Collect already-known relay domains (seeds + raw + hub + vault DB) and blocklist."""
    listed, hub, bad = MS.known_domains()
    known = set(listed) | set(hub)
    if VAULT_DB.is_file():
        con = sqlite3.connect(f"file:{VAULT_DB.as_posix()}?mode=ro", uri=True)
        try:
            for (d,) in con.execute("SELECT domain FROM stations"):
                nd = X.norm(str(d or ""))
                if nd:
                    known.add(nd)
        finally:
            con.close()
    block = set(bad) | set(SOCIAL_NOISE_ROOTS)
    return known, block


def http_json_post(url: str, payload: dict[str, Any], ua: str = DEFAULT_UA, timeout: float = 12.0) -> dict[str, Any] | None:
    """POST JSON payload and decode response object; returns None on error."""
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "application/json", "User-Agent": ua},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read(2_000_000).decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        return None


def http_json_get(url: str, ua: str = DEFAULT_UA, headers: dict[str, str] | None = None, timeout: float = 12.0) -> dict[str, Any] | None:
    """GET JSON object; returns None on HTTP/network/JSON failure."""
    hdrs = {"User-Agent": ua, "Accept": "application/json", **(headers or {})}
    req = urllib.request.Request(url, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read(2_500_000).decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        return None


def extract_github_repos(text: str) -> set[str]:
    """Extract `owner/repo` pairs mentioned via github.com URLs inside article text."""
    repos: set[str] = set()
    for m in re.finditer(r"https?://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)", text or ""):
        owner, repo = m.group(1), m.group(2).removesuffix(".git")
        if owner.lower() in ("topics", "search", "explore", "settings", "orgs", "users", "issues", "pulls"):
            continue
        repos.add(f"{owner}/{repo}")
    return repos


TME_HANDLE_RE = re.compile(r"https?://(?:t\.me|telegram\.me)/(?:s/)?([A-Za-z0-9_]{4,40})")
X_HANDLE_RE = re.compile(r"https?://(?:x\.com|twitter\.com)/([A-Za-z0-9_]{2,20})")
SKIP_TME_HANDLES = frozenset({"joinchat", "share", "proxy", "socks", "addstickers", "iv", "s", "addlist"})
SKIP_X_HANDLES = frozenset({
    "home", "search", "explore", "i", "intent", "share", "hashtag", "status", "privacy", "tos",
    "openai", "chatgpt", "anthropicai", "claudeai", "deepseek_ai", "google", "googleai", "sama", "theo",
})
BUILTIN_TME_SEEDS: tuple[str, ...] = (
    "AI_News_CN", "openminds_one", "grooroute", "ModelFreeApi", "omniai_zh", "impact_relay",
    "jarvisai_do", "wanjiaai", "XinfengAPI", "Orcai_Support", "ai_pulse_zh", "bluesmindschat",
    "NEWAPIadmin",
)
BUILTIN_X_SEEDS: tuple[str, ...] = ("BAI_AGI", "RouterHubSI", "AgentRouter_0", "Mirasim_ADE", "wofuhuola")
FXTWITTER_PROFILE_URL = "https://api.fxtwitter.com/2/profile/{handle}/statuses"
FXTWITTER_PROFILE_V2_URL = "https://api.fxtwitter.com/2/profile/{handle}"
FXTWITTER_STATUS_URL = "https://api.fxtwitter.com/status/{id}"
FXTWITTER_STATUS_V2_URL = "https://api.fxtwitter.com/2/status/{id}"
X_STATUS_URL_RE = re.compile(r"https?://(?:www\.)?(?:x|twitter)\.com/([A-Za-z0-9_]{1,20})/status(?:es)?/(\d{5,25})", re.I)
GITHUB_SEARCH_URL = "https://api.github.com/search/repositories"
GITHUB_REPO_QUERIES: tuple[str, ...] = (
    "new-api relay",
    "sub2api",
    "one-api 公益站 OR 中转站",
    "AI API relay station list",
    "API中转站",
)
REDDIT_FILTER_RE = re.compile(
    r"relay|proxy|new[- ]?api|sub2api|one[- ]?api|veloera|done\s*hub|voapi|"
    r"公益|中转|api\s*key|free\s+api|claude|codex|gpt|gemini|llm|openai",
    re.I,
)
REDDIT_MAX_AGE_DAYS = 30


def clean_extract_candidates(text: str, block: set[str], *, self_roots: tuple[str, ...] = ()) -> set[str]:
    """Decode HTML entities & URL-escapes before domain extraction to prevent `2f*`/`9a*` artifacts."""
    decoded = html.unescape(text or "")
    for _ in range(2):
        try:
            nxt = urllib.parse.unquote(decoded)
        except Exception:  # noqa: BLE001
            break
        if nxt == decoded:
            break
        decoded = nxt
    return X.candidates(decoded, self_roots=self_roots, bare=True, extra_block=block)


def extract_social_handles(text: str) -> tuple[set[str], set[str]]:
    """Extract candidate Telegram channel/group handles and X profile handles from text."""
    tgs: set[str] = set()
    xs: set[str] = set()
    clean = html.unescape(text or "")
    for m in TME_HANDLE_RE.finditer(clean):
        h = m.group(1)
        hl = h.lower()
        if hl not in SKIP_TME_HANDLES and not hl.endswith("bot"):
            tgs.add(h)
    for m in X_HANDLE_RE.finditer(clean):
        h = m.group(1)
        if h.lower() not in SKIP_X_HANDLES:
            xs.add(h)
    return tgs, xs


def collect_social_seeds(ua: str = DEFAULT_UA) -> tuple[set[str], set[str]]:
    """Harvest initial Telegram and X handles from local contact snapshots and curated GitHub lists."""
    tgs: set[str] = set(BUILTIN_TME_SEEDS)
    xs: set[str] = set(BUILTIN_X_SEEDS)
    for rel in ("station-contacts.json", "deep-enrichment.json"):
        p = DATA / rel
        if p.is_file():
            t, x = extract_social_handles(p.read_text(encoding="utf-8", errors="replace"))
            tgs |= t
            xs |= x

    def _fetch_gh(repo: str) -> tuple[set[str], set[str]]:
        for br in ("main", "master"):
            code, body = MS.get(f"https://raw.githubusercontent.com/{repo}/{br}/README.md", ua, timeout=6.0, cap=1_000_000)
            if code == 200 and body:
                return extract_social_handles(body)
        return set(), set()

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        for t, x in pool.map(_fetch_gh, MS.GITHUB_LISTS[:30]):
            tgs |= t
            xs |= x
    return tgs, xs


def fetch_anysearch_source(block: set[str], limit_per_query: int = 15, follow_articles: int = 45) -> tuple[dict[str, set[str]], dict[str, Any]]:
    """Query Anysearch across social/community filters, then follow public article & repo URLs."""
    found: dict[str, set[str]] = {}
    follow_urls: dict[str, str] = {}
    github_repos: set[str] = set()
    stats: dict[str, Any] = {
        "queries": len(ANYSEARCH_QUERIES), "queries_ok": 0, "search_results": 0,
        "articles_followed": 0, "articles_ok": 0, "github_repos": 0, "quota_limited": False,
    }
    x_status_urls: set[str] = set()
    tg_handles: set[str] = set()
    x_handles: set[str] = set()

    # Probe sequentially with early break on HTTP 402 so exhausted quota does not waste requests.
    for tag, q in ANYSEARCH_QUERIES:
        doc = None
        for attempt in range(2):
            req = urllib.request.Request(
                ANYSEARCH_URL,
                data=json.dumps({"query": q, "limit": limit_per_query}).encode("utf-8"),
                headers={"Content-Type": "application/json", "Accept": "application/json", "User-Agent": DEFAULT_UA},
                method="POST",
            )
            try:
                with _anysearch_open(req, timeout=12.0) as r:
                    doc = json.loads(r.read(2_000_000).decode("utf-8", "replace"))
                break
            except urllib.error.HTTPError as exc:
                if exc.code == 402:
                    stats["quota_limited"] = True
                    if attempt == 0:
                        time.sleep(4.0)
                        continue
                    break
                break
            except Exception:  # noqa: BLE001
                break
        if stats.get("quota_limited") and doc is None:
            break
        time.sleep(0.6)
        if isinstance(doc, dict) and doc.get("code") == 0:
            stats["quota_limited"] = False
        rows = (doc.get("data") or {}).get("results") if isinstance(doc, dict) and doc.get("code") == 0 else None
        if not isinstance(rows, list) or not rows:
            continue
        stats["queries_ok"] += 1
        stats["search_results"] += len(rows)
        for row in rows:
            if not isinstance(row, dict):
                continue
            url = str(row.get("url") or "").strip()
            blob = "\n".join(str(row.get(k) or "") for k in ("url", "title", "snippet", "content"))
            blob_all = blob + "\n" + url
            tgs, xs = extract_social_handles(blob_all)
            tg_handles |= tgs
            x_handles |= xs
            for hdl, sid in X_STATUS_URL_RE.findall(blob_all):
                if hdl.lower() not in SKIP_X_HANDLES:
                    x_status_urls.add(f"https://x.com/{hdl}/status/{sid}")
            github_repos |= extract_github_repos(blob)
            for h in clean_extract_candidates(blob, block):
                found.setdefault(h, set()).add(tag)
            if url.startswith(("http://", "https://")):
                host = X.norm(urllib.parse.urlsplit(url).hostname or "")
                if not any(host == sh or host.endswith("." + sh) for sh in SKIP_FOLLOW_HOSTS):
                    follow_urls.setdefault(url, tag)

    target_urls = list(follow_urls.items())[:follow_articles]
    stats["articles_followed"] = len(target_urls)

    def _fetch_article(pair: tuple[str, str]) -> tuple[str, str, set[str], set[str]]:
        u, tag = pair
        code, body = MS.get(u, DEFAULT_UA, timeout=8.0, cap=1_500_000)
        if code != 200 or not body:
            return tag, u, set(), set()
        sp = urllib.parse.urlsplit(u)
        self_rt = X.root_of(X.norm(sp.hostname or "")) or ""
        hs = clean_extract_candidates(body, block, self_roots=(self_rt,) if self_rt else ())
        repos = extract_github_repos(body)
        return tag, u, hs, repos

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        for tag, u, hs, repos in pool.map(_fetch_article, target_urls):
            if hs or repos:
                stats["articles_ok"] += 1
            github_repos |= repos
            for h in hs:
                found.setdefault(h, set()).add(f"{tag}:follow")

    repo_list = sorted(github_repos)[:30]
    stats["github_repos"] = len(repo_list)

    def _fetch_repo(rp: str) -> tuple[str, set[str]]:
        hs: set[str] = set()
        for br in ("main", "master"):
            got = False
            for fname in ("README.md", "sites.json", "data.json"):
                code, body = MS.get(f"https://raw.githubusercontent.com/{rp}/{br}/{fname}", DEFAULT_UA, timeout=7.0, cap=1_500_000)
                if code == 200 and body:
                    got = True
                    hs |= clean_extract_candidates(body, block, self_roots=("github.com", "githubusercontent.com"))
                    if fname.endswith(".json"):
                        hs |= MS.extract_import_hosts(body, block)
            if got:
                break
        return rp, hs

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        for rp, hs in pool.map(_fetch_repo, repo_list):
            for h in hs:
                if X.acceptable(h, block):
                    found.setdefault(h, set()).add(f"any:gh:{rp}")

    stats["x_status_urls"] = sorted(x_status_urls)[:120]
    stats["tg_handles"] = sorted(tg_handles)[:80]
    stats["x_handles"] = sorted(x_handles)[:80]
    return found, stats


def fetch_telegram_snowball(
    seed_handles: set[str],
    block: set[str],
    *,
    pages_per_channel: int = 3,
    max_hop2_channels: int = 120,
) -> tuple[dict[str, set[str]], set[str], dict[str, Any]]:
    """Scrape public `t.me/s/<channel>` previews across Hop-1 + Hop-2 snowball channels."""
    found: dict[str, set[str]] = {}
    discovered_xs: set[str] = set()
    hop2_tgs: set[str] = set()
    stats = {"hop1_seeds": len(seed_handles), "hop1_active": 0, "hop2_seeds": 0, "hop2_active": 0, "messages_parsed": 0}
    seen_handles = {h.lower() for h in seed_handles}

    def _scrape_one(handle: str) -> tuple[str, int, set[str], set[str], set[str]]:
        hs_all: set[str] = set()
        tgs_next: set[str] = set()
        xs_next: set[str] = set()
        msg_cnt = 0
        url = f"https://t.me/s/{handle}"
        for _ in range(pages_per_channel):
            req = urllib.request.Request(url, headers={"User-Agent": DEFAULT_UA})
            try:
                with urllib.request.urlopen(req, timeout=8.0) as r:
                    page_html = r.read(1_500_000).decode("utf-8", "replace")
            except Exception:  # noqa: BLE001
                break
            if "tgme_widget_message_text" not in page_html:
                break
            raw_blocks = re.split(r'(?=<div class="tgme_widget_message_wrap)', page_html)[1:]
            blocks = [b.split("</section>", 1)[0].split("<footer", 1)[0] for b in raw_blocks]
            if not blocks:
                break
            msg_cnt += len(blocks)
            for blk in blocks:
                t, x = extract_social_handles(blk)
                tgs_next |= {cand for cand in t if cand.lower() != handle.lower()}
                xs_next |= x
                hs_all |= clean_extract_candidates(blk, block)
            m_prev = re.search(rf'data-before="(\d+)"|href="/s/{re.escape(handle)}\?before=(\d+)"', page_html)
            if not m_prev:
                break
            bef = m_prev.group(1) or m_prev.group(2)
            url = f"https://t.me/s/{handle}?before={bef}"
        return handle, msg_cnt, hs_all, tgs_next, xs_next

    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:
        for h, msgs, hs, tgs_next, xs_next in pool.map(_scrape_one, sorted(seed_handles)):
            if msgs > 0:
                stats["hop1_active"] += 1
                stats["messages_parsed"] += msgs
            for dom in hs:
                found.setdefault(dom, set()).add(f"tg:{h}")
            discovered_xs |= xs_next
            for cand in tgs_next:
                if cand.lower() not in seen_handles:
                    seen_handles.add(cand.lower())
                    hop2_tgs.add(cand)

    hop2_list = sorted(hop2_tgs)[:max_hop2_channels]
    stats["hop2_seeds"] = len(hop2_list)
    if hop2_list:
        with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:
            for h, msgs, hs, _tgs_next, xs_next in pool.map(_scrape_one, hop2_list):
                if msgs > 0:
                    stats["hop2_active"] += 1
                    stats["messages_parsed"] += msgs
                for dom in hs:
                    found.setdefault(dom, set()).add(f"tg2:{h}")
                discovered_xs |= xs_next

    return found, discovered_xs, stats


def _tweet_candidate_text(tw: dict[str, Any], depth: int = 0) -> str:
    """Collect tweet body, expanded facets/links, author bio/website and quoted tweets."""
    if not isinstance(tw, dict) or depth > 2:
        return ""
    parts: list[str] = [str(tw.get("text") or "")]
    raw = tw.get("raw_text") if isinstance(tw.get("raw_text"), dict) else {}
    parts.append(str(raw.get("text") or ""))
    for fc in raw.get("facets") or []:
        if isinstance(fc, dict) and fc.get("replacement"):
            parts.append(str(fc["replacement"]))
    author = tw.get("author") if isinstance(tw.get("author"), dict) else {}
    parts.append(str(author.get("description") or ""))
    parts.append(str(author.get("raw_description") or ""))
    website = author.get("website")
    if isinstance(website, dict):
        parts.append(str(website.get("url") or ""))
    elif website:
        parts.append(str(website))
    card = tw.get("twitter_card")
    if isinstance(card, dict):
        for k in ("title", "description", "url"):
            if card.get(k):
                parts.append(str(card.get(k)))
    quote = tw.get("quote")
    if isinstance(quote, dict) and quote is not tw:
        parts.append(_tweet_candidate_text(quote, depth + 1))
    quotes = tw.get("quotes")
    if isinstance(quotes, dict):
        quotes = [quotes]
    if isinstance(quotes, (list, tuple)):
        for q in quotes:
            if isinstance(q, dict) and q is not tw:
                parts.append(_tweet_candidate_text(q, depth + 1))
    return "\n".join(p for p in parts if p)


def fetch_x_fxtwitter_statuses(status_urls: set[str], block: set[str], max_statuses: int = 80) -> tuple[dict[str, set[str]], dict[str, Any]]:
    """Fetch full public tweet text (and quoted tweets) for X status URLs discovered by search."""
    found: dict[str, set[str]] = {}
    by_key: dict[str, str] = {}
    for u in sorted(status_urls):
        m = X_STATUS_URL_RE.search(u)
        if m:
            handle, sid = m.group(1), m.group(2)
            if handle.lower() not in SKIP_X_HANDLES:
                by_key.setdefault(sid, f"https://x.com/{handle}/status/{sid}")
    targets = list(by_key.values())[:max_statuses]
    stats = {"statuses_queried": len(targets), "statuses_ok": 0, "tweets_parsed": 0, "handles_ok": 0}

    def _fetch_one(u: str) -> tuple[str, int, int, set[str]]:
        m = X_STATUS_URL_RE.search(u)
        if not m:
            return "", 0, 0, set()
        handle, sid = m.group(1), m.group(2)
        tw = None
        doc = http_json_get(FXTWITTER_STATUS_URL.format(id=sid), timeout=10.0)
        if isinstance(doc, dict):
            tw = doc.get("tweet") if isinstance(doc.get("tweet"), dict) else (doc.get("status") if isinstance(doc.get("status"), dict) else None)
        if not tw:
            doc = http_json_get(FXTWITTER_STATUS_V2_URL.format(id=sid), timeout=10.0)
            if isinstance(doc, dict):
                tw = doc.get("status") if isinstance(doc.get("status"), dict) else (doc.get("tweet") if isinstance(doc.get("tweet"), dict) else None)
        if not isinstance(tw, dict):
            return handle, 0, 0, set()
        hs = clean_extract_candidates(_tweet_candidate_text(tw), block)
        return handle, 1, len(X_STATUS_URL_RE.findall(_tweet_candidate_text(tw))), hs

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for handle, cnt, extra_links, hs in pool.map(_fetch_one, targets):
            if cnt > 0:
                stats["statuses_ok"] += 1
                stats["tweets_parsed"] += cnt
                stats["handles_ok"] += 1
            for dom in hs:
                found.setdefault(dom, set()).add(f"xstatus:{handle}")

    return found, stats


def fetch_x_fxtwitter_source(x_handles: set[str], block: set[str], max_handles: int = 40) -> tuple[dict[str, set[str]], dict[str, Any]]:
    """Fetch public X profile timelines/bio via FxTwitter (legacy statuses + v2 profile fallback)."""
    found: dict[str, set[str]] = {}
    targets = sorted(h for h in x_handles if h.lower() not in SKIP_X_HANDLES)[:max_handles]
    stats = {"handles_queried": len(targets), "handles_ok": 0, "tweets_parsed": 0, "profiles_bio_ok": 0}

    def _fetch_one(handle: str) -> tuple[str, int, set[str], bool]:
        doc = http_json_get(FXTWITTER_PROFILE_URL.format(handle=urllib.parse.quote(handle)), timeout=10.0)
        results = doc.get("results") if isinstance(doc, dict) and doc.get("code") == 200 else None
        hs: set[str] = set()
        cnt = 0
        bio_ok = False
        if isinstance(results, list) and results:
            for tw in results:
                if isinstance(tw, dict):
                    hs |= clean_extract_candidates(_tweet_candidate_text(tw), block)
                    cnt += 1
        if cnt == 0:
            prof = http_json_get(FXTWITTER_PROFILE_V2_URL.format(handle=urllib.parse.quote(handle)), timeout=10.0)
            if isinstance(prof, dict) and prof.get("code") == 200:
                user = prof.get("user") if isinstance(prof.get("user"), dict) else (prof.get("profile") if isinstance(prof.get("profile"), dict) else None)
                if isinstance(user, dict):
                    bio_ok = True
                    blob = "\n".join(
                        str(x or "")
                        for x in (
                            user.get("description"),
                            user.get("raw_description"),
                            user.get("website", {}).get("url") if isinstance(user.get("website"), dict) else user.get("website"),
                            user.get("url"),
                        )
                    )
                    hs |= clean_extract_candidates(blob, block)
        return handle, cnt, hs, bio_ok

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for handle, cnt, hs, bio_ok in pool.map(_fetch_one, targets):
            if cnt > 0 or bio_ok:
                stats["handles_ok"] += 1
            if cnt > 0:
                stats["tweets_parsed"] += cnt
            if bio_ok:
                stats["profiles_bio_ok"] += 1
            for dom in hs:
                found.setdefault(dom, set()).add(f"x:{handle}")

    return found, stats


def fetch_lyzem_tg_search(block: set[str]) -> tuple[dict[str, set[str]], set[str], dict[str, Any]]:
    """Query Lyzem public Telegram index for relay-related channels and message URLs."""
    found: dict[str, set[str]] = {}
    tg_handles: set[str] = set()
    stats = {"queries": len(LYZEM_TG_QUERIES), "queries_ok": 0, "channels_found": 0}
    for kw in LYZEM_TG_QUERIES:
        u = f"{LYZEM_SEARCH_URL}?q={urllib.parse.quote(kw)}"
        req = urllib.request.Request(u, headers={"User-Agent": DEFAULT_UA})
        try:
            with urllib.request.urlopen(req, timeout=10.0) as r:
                body = r.read(300_000).decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            continue
        if not body:
            continue
        stats["queries_ok"] += 1
        tgs, _xs = extract_social_handles(body)
        tg_handles |= {h for h in tgs if h.lower() not in {"lyzembot", "lyzemcom", "mlyzembot", "editorpost_bot"}}
        for h in clean_extract_candidates(body, block):
            if not h.endswith(".onion") and h != "lyzem.com":
                found.setdefault(h, set()).add("tg:lyzem")
        time.sleep(0.35)
    stats["channels_found"] = len(tg_handles)
    return found, tg_handles, stats


def fetch_urlscan_recent(block: set[str], max_per_query: int = 300) -> tuple[dict[str, set[str]], dict[str, Any]]:
    """Query urlscan.io for relay gateways scanned in the last 30 days."""
    found: dict[str, set[str]] = {}
    stats = {"queries": len(URLSCAN_RECENT_QUERIES), "queries_ok": 0, "results_scanned": 0}
    max_pages = max(1, (max_per_query + 99) // 100)
    for tag, q in URLSCAN_RECENT_QUERIES:
        search_after: str | None = None
        got_q = False
        for _ in range(max_pages):
            u = f"{URLSCAN_SEARCH_URL}?q={urllib.parse.quote(q)}&size=100"
            if search_after:
                u += f"&search_after={urllib.parse.quote(search_after)}"
            doc = http_json_get(u, timeout=12.0)
            if not isinstance(doc, dict):
                break
            results = doc.get("results") or []
            if not results:
                break
            got_q = True
            stats["results_scanned"] += len(results)
            for it in results:
                if not isinstance(it, dict):
                    continue
                page = it.get("page") or {}
                task = it.get("task") or {}
                for raw_d in (page.get("domain"), task.get("domain"), page.get("url"), task.get("url")):
                    if not raw_d:
                        continue
                    s = str(raw_d).strip()
                    if "://" not in s:
                        s = "https://" + s
                    host = X.norm(urllib.parse.urlsplit(s).hostname or "")
                    if host and not X.is_ip(host) and X.acceptable(host, block):
                        found.setdefault(host, set()).add(tag)
            sort_tok = results[-1].get("sort")
            if len(results) < 90 or not isinstance(sort_tok, list) or len(sort_tok) < 2:
                break
            search_after = ",".join(str(x) for x in sort_tok)
            time.sleep(0.35)
        if got_q:
            stats["queries_ok"] += 1
        time.sleep(0.25)
    return found, stats


def _strip_bili_em(s: str) -> str:
    return re.sub(r"<[^>]+>", "", s or "")


def fetch_bilibili_source(block: set[str], max_videos: int = 80) -> tuple[dict[str, set[str]], dict[str, Any]]:
    """Search Bilibili videos (cookie-warmed) + inspect full video descriptions & pinned/top comments."""
    found: dict[str, set[str]] = {}
    videos: dict[str, tuple[str, str]] = {}  # bvid -> (aid, title)
    stats = {"queries": len(BILI_QUERIES), "queries_ok": 0, "videos_inspected": 0, "comments_fetched": 0}
    bili_headers = {"Referer": "https://www.bilibili.com/", "Origin": "https://www.bilibili.com"}

    # Warm up buvid3/b_nut session cookies once to avoid HTTP 412 search throttling.
    opener = None
    try:
        cj = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
        opener.addheaders = [("User-Agent", DEFAULT_UA), ("Referer", "https://www.bilibili.com/")]
        with opener.open("https://www.bilibili.com/", timeout=6.0) as r:
            r.read(4096)
        with opener.open("https://api.bilibili.com/x/frontend/finger/spi", timeout=6.0) as r:
            r.read(4096)
    except Exception:  # noqa: BLE001
        opener = None

    def _bili_get(url: str, timeout: float = 10.0) -> dict[str, Any] | None:
        if opener is not None:
            try:
                with opener.open(url, timeout=timeout) as r:
                    return json.loads(r.read(2_500_000).decode("utf-8", "replace"))
            except Exception:  # noqa: BLE001
                pass
        return http_json_get(url, headers=bili_headers, timeout=timeout)

    for kw in BILI_QUERIES:
        got_kw = False
        for page in (1, 2):
            u = f"{BILI_SEARCH_URL}?search_type=video&order=totalrank&page={page}&keyword={urllib.parse.quote(kw)}"
            doc = _bili_get(u, timeout=10.0)
            if not isinstance(doc, dict) or doc.get("code") != 0:
                break
            rows = (doc.get("data") or {}).get("result") or []
            if not rows:
                break
            got_kw = True
            for row in rows:
                if not isinstance(row, dict):
                    continue
                bv = str(row.get("bvid") or "").strip()
                aid = str(row.get("aid") or row.get("id") or "").strip()
                title = _strip_bili_em(str(row.get("title") or ""))
                desc = _strip_bili_em(str(row.get("description") or ""))
                for h in clean_extract_candidates(f"{title}\n{desc}", block):
                    found.setdefault(h, set()).add("bili:search")
                if bv and bv not in videos:
                    videos[bv] = (aid, title)
            time.sleep(0.55)
        if got_kw:
            stats["queries_ok"] += 1
        time.sleep(0.6)

    def _inspect_video(item: tuple[str, tuple[str, str]]) -> tuple[set[str], bool]:
        bv, (aid, _title) = item
        hs: set[str] = set()
        got_c = False
        # 1) Video description via Bilibili view API (fallback UAPI)
        vdoc = http_json_get(f"{BILI_VIEW_URL}?bvid={bv}", headers=bili_headers, timeout=8.0)
        vdata = (vdoc or {}).get("data") if isinstance(vdoc, dict) and vdoc.get("code") == 0 else None
        if not isinstance(vdata, dict):
            udoc = http_json_get(f"{UAPI_BILI_VIEW_URL}?bvid={bv}", timeout=8.0)
            vdata = udoc if isinstance(udoc, dict) and udoc.get("bvid") else None
        if isinstance(vdata, dict):
            aid = aid or str(vdata.get("aid") or "")
            desc_full = str(vdata.get("desc") or "")
            hs |= clean_extract_candidates(desc_full, block)
        # 2) Top/pinned replies (where UP主的合集链接和文档最常放)
        if aid.isdigit():
            cdoc = http_json_get(f"{BILI_REPLY_URL}?type=1&oid={aid}&mode=3&next=0&ps=20", headers=bili_headers, timeout=8.0)
            if isinstance(cdoc, dict) and cdoc.get("code") == 0:
                got_c = True
                cdata = cdoc.get("data") or {}
                replies = list(cdata.get("replies") or [])
                if isinstance(cdata.get("top"), dict):
                    replies.extend(cdata["top"].get("upper") or [])
                    replies.extend(cdata["top"].get("admin") or [])
                for rp in replies:
                    if not isinstance(rp, dict):
                        continue
                    msg = str(((rp.get("content") or {}).get("message")) or "")
                    hs |= clean_extract_candidates(msg, block)
                    for sub in rp.get("replies") or []:
                        if isinstance(sub, dict):
                            smsg = str(((sub.get("content") or {}).get("message")) or "")
                            hs |= clean_extract_candidates(smsg, block)
        return hs, got_c

    vid_items = list(videos.items())[:max_videos]
    stats["videos_inspected"] = len(vid_items)
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        for hs, got_c in pool.map(_inspect_video, vid_items):
            if got_c:
                stats["comments_fetched"] += 1
            for h in hs:
                found.setdefault(h, set()).add("bili:video_comments")

    return found, stats


def fetch_reddit_arctic_source(block: set[str]) -> tuple[dict[str, set[str]], dict[str, Any]]:
    """Scan recent Arctic Shift subreddit posts (read-only) and filter relay-related keywords locally.

    The public posts/search endpoint rejects a `query` parameter (HTTP 422), so fetch recent
    posts per subreddit and filter title/selftext/url by REDDIT_FILTER_RE + age window.
    """
    found: dict[str, set[str]] = {}
    stats = {"queries": len(REDDIT_SUB_QUERIES), "queries_ok": 0, "posts": 0, "scanned": 0}
    subs: dict[str, list[str]] = {}
    for sub, kw in REDDIT_SUB_QUERIES:
        subs.setdefault(sub, []).append(kw)
    min_ts = time.time() - REDDIT_MAX_AGE_DAYS * 86400
    for sub in subs:
        qs = urllib.parse.urlencode({"subreddit": sub, "limit": 100, "sort": "desc"})
        doc = http_json_get(f"{ARCTIC_POSTS_URL}?{qs}", timeout=12.0)
        rows = (doc or {}).get("data") if isinstance(doc, dict) else None
        if not isinstance(rows, list) or not rows:
            continue
        stats["queries_ok"] += 1
        stats["scanned"] += len(rows)
        seen_ids: set[str] = set()
        for post in rows:
            if not isinstance(post, dict):
                continue
            pid = str(post.get("id") or "")
            if pid and pid in seen_ids:
                continue
            if pid:
                seen_ids.add(pid)
            created = float(post.get("created_utc") or 0)
            if created and created < min_ts:
                continue
            blob = "\n".join(str(post.get(k) or "") for k in ("title", "selftext", "url", "link_flair_text"))
            if not REDDIT_FILTER_RE.search(blob):
                continue
            stats["posts"] += 1
            for h in X.candidates(blob, bare=True, extra_block=block):
                found.setdefault(h, set()).add(f"reddit:r/{sub}")
    return found, stats


def fetch_github_recent_repos(block: set[str], days: int = 30, max_repos: int = 80) -> tuple[dict[str, set[str]], dict[str, Any]]:
    """Search recently pushed GitHub repos for relay lists and extract domains from README/homepage."""
    found: dict[str, set[str]] = {}
    stats = {"queries": len(GITHUB_REPO_QUERIES), "queries_ok": 0, "repos": 0, "repos_read": 0}
    cutoff = time.strftime("%Y-%m-%d", time.gmtime(time.time() - days * 86400))
    repos: dict[str, str] = {}
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    for kw in GITHUB_REPO_QUERIES:
        q = urllib.parse.quote(f"{kw} pushed:>{cutoff}")
        u = f"{GITHUB_SEARCH_URL}?q={q}&sort=updated&order=desc&per_page=30"
        doc = http_json_get(u, headers=headers, timeout=12.0)
        if not isinstance(doc, dict) or not isinstance(doc.get("items"), list):
            continue
        stats["queries_ok"] += 1
        for it in doc["items"]:
            if not isinstance(it, dict):
                continue
            full = str(it.get("full_name") or "").strip()
            if not full or full in repos:
                continue
            repos[full] = str(it.get("homepage") or "")
        time.sleep(0.8)
    repo_list = list(repos.items())[:max_repos]
    stats["repos"] = len(repos)

    for full, homepage in repo_list:
        host = ""
        if homepage:
            try:
                h = X.norm(urllib.parse.urlsplit(homepage if "://" in homepage else f"https://{homepage}").hostname or "")
                if h and not h.endswith(("github.com", "github.io")) and X.acceptable(h, block):
                    found.setdefault(h, set()).add(f"gh:{full}")
            except Exception:  # noqa: BLE001
                pass

    def _fetch_repo(item: tuple[str, str]) -> tuple[str, set[str], bool]:
        full, _hp = item
        hs: set[str] = set()
        got = False
        for br in ("main", "master"):
            for fname in ("README.md", "sites.json", "data.json", "README_EN.md"):
                code, body = MS.get(f"https://raw.githubusercontent.com/{full}/{br}/{fname}", DEFAULT_UA, timeout=7.0, cap=1_500_000)
                if code == 200 and body:
                    got = True
                    hs |= clean_extract_candidates(body, block, self_roots=("github.com", "githubusercontent.com"))
                    if fname.endswith(".json"):
                        hs |= MS.extract_import_hosts(body, block)
            if got:
                break
        return full, hs, got

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        for full, hs, got in pool.map(_fetch_repo, repo_list):
            if got:
                stats["repos_read"] += 1
            for h in hs:
                if X.acceptable(h, block):
                    found.setdefault(h, set()).add(f"gh:{full}")
    return found, stats


def _dns_ok(host: str) -> bool:
    try:
        socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        return True
    except OSError:
        return False


def probe_candidate_relay(host: str, timeout: float = 5.0) -> dict[str, Any] | None:
    """Lightweight read-only GET fingerprint check (never solves CAPTCHA or authenticates)."""
    if not _dns_ok(host):
        return None
    headers = {"User-Agent": DEFAULT_UA, "Accept": "application/json,text/html"}
    for base_scheme in ("https", "http"):
        base = f"{base_scheme}://{host}"
        # 1) New API / One API / Veloera / Done Hub / VoAPI `/api/status`
        doc = http_json_get(f"{base}/api/status", headers=headers, timeout=timeout)
        if isinstance(doc, dict) and isinstance(doc.get("data"), dict):
            d = doc["data"]
            sys_name = str(d.get("system_name") or "").strip()
            has_relay_keys = any(k in d for k in ("turnstile_check", "turnstile_site_key", "github_oauth", "linuxdo_oauth", "email_verification", "version", "server_address"))
            if sys_name or has_relay_keys or doc.get("success") is True:
                pdoc = http_json_get(f"{base}/api/pricing", headers=headers, timeout=timeout)
                pdata = pdoc.get("data") if isinstance(pdoc, dict) else None
                models_cnt = len(pdata) if isinstance(pdata, list) else 0
                gate = "turnstile_or_captcha" if d.get("turnstile_check") else ("email_only_no_turnstile" if d.get("email_verification") else "open_no_verify")
                return {
                    "domain": host,
                    "origin": base,
                    "system_type": "new-api",
                    "system_name": sys_name,
                    "models_count": models_cnt,
                    "auth_gate": gate,
                    "pricing_http": 200 if isinstance(pdoc, dict) else None,
                }
        # 2) Sub2API `/api/v1/settings/public`
        sdoc = http_json_get(f"{base}/api/v1/settings/public", headers=headers, timeout=timeout)
        if isinstance(sdoc, dict) and (sdoc.get("code") == 0 or isinstance(sdoc.get("data"), dict)):
            sd = sdoc.get("data") if isinstance(sdoc.get("data"), dict) else sdoc
            if any(k in sd for k in ("site_name", "turnstile_enabled", "email_verify_enabled", "registration_enabled", "linuxdo_oauth_enabled")):
                gate = "turnstile_or_captcha" if sd.get("turnstile_enabled") else ("email_only_no_turnstile" if sd.get("email_verify_enabled") else "open_no_verify")
                return {
                    "domain": host,
                    "origin": base,
                    "system_type": "sub2api",
                    "system_name": str(sd.get("site_name") or "").strip(),
                    "models_count": 0,
                    "auth_gate": gate,
                    "pricing_http": None,
                }
    return None


def import_relays_to_vault(relays: list[dict[str, Any]]) -> int:
    """Insert newly verified relays into relay-vault-live.db without touching existing rows."""
    if not relays or not VAULT_DB.is_file():
        return 0
    ts = R.now_iso() if hasattr(R, "now_iso") else time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    inserted = 0
    con = sqlite3.connect(str(VAULT_DB))
    try:
        for r in relays:
            dom = r["domain"]
            if con.execute("SELECT 1 FROM stations WHERE domain = ?", (dom,)).fetchone():
                continue
            gate = r.get("auth_gate") or "unknown"
            stype = r.get("system_type") or "new-api"
            st_map = {
                "open_no_verify": "PENDING_OPEN",
                "email_only_no_turnstile": "PENDING_EMAIL",
                "turnstile_or_captcha": "PENDING_SEMI_AUTO",
            }
            status = st_map.get(gate, "PENDING_SEMI_AUTO")
            mcnt = int(r.get("models_count") or 0)
            prio = min(mcnt, 1500) + 400
            con.execute(
                """
                INSERT INTO stations (
                    domain, origin, system_name, system_type, models_count,
                    auth_gate, priority, status, source, notes, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    dom, r.get("origin") or f"https://{dom}", r.get("system_name") or "",
                    stype, mcnt, gate, prio, status,
                    "social:yichen-research", "discovered via Anysearch+Bilibili+Reddit",
                    ts, ts,
                ),
            )
            inserted += 1
        con.commit()
    finally:
        con.close()
    return inserted


def run_discovery(
    *,
    do_probe: bool = True,
    import_vault: bool = False,
    limit_per_query: int = 15,
    max_bili_videos: int = 80,
) -> dict[str, Any]:
    """Run all free social & recent discovery channels, deduplicate against DB/seeds, and optionally probe."""
    t0 = time.time()
    known, block = load_known_and_block()

    def _err(exc: Exception) -> str:
        return f"{type(exc).__name__}: {str(exc)[:120]}"

    lyz_found, lyz_tgs, lyz_stats = {}, set(), {"queries": len(LYZEM_TG_QUERIES), "queries_ok": 0}
    try:
        lyz_found, lyz_tgs, lyz_stats = fetch_lyzem_tg_search(block)
    except Exception as exc:  # noqa: BLE001
        lyz_stats["error"] = _err(exc)
    any_found, any_stats = {}, {"queries": len(ANYSEARCH_QUERIES), "queries_ok": 0}
    try:
        any_found, any_stats = fetch_anysearch_source(block, limit_per_query=limit_per_query)
    except Exception as exc:  # noqa: BLE001
        any_stats["error"] = _err(exc)
    bili_found, bili_stats = {}, {"queries": len(BILI_QUERIES), "queries_ok": 0}
    try:
        bili_found, bili_stats = fetch_bilibili_source(block, max_videos=max_bili_videos)
    except Exception as exc:  # noqa: BLE001
        bili_stats["error"] = _err(exc)
    red_found, red_stats = {}, {"queries": len(REDDIT_SUB_QUERIES), "queries_ok": 0}
    try:
        red_found, red_stats = fetch_reddit_arctic_source(block)
    except Exception as exc:  # noqa: BLE001
        red_stats["error"] = _err(exc)
    us_found, us_stats = {}, {"queries": len(URLSCAN_RECENT_QUERIES), "queries_ok": 0}
    try:
        us_found, us_stats = fetch_urlscan_recent(block, max_per_query=300)
    except Exception as exc:  # noqa: BLE001
        us_stats["error"] = _err(exc)
    gh_found, gh_stats = {}, {"queries": len(GITHUB_REPO_QUERIES), "queries_ok": 0}
    try:
        gh_found, gh_stats = fetch_github_recent_repos(block)
    except Exception as exc:  # noqa: BLE001
        gh_stats["error"] = _err(exc)
    tg_seeds, x_seeds = collect_social_seeds()
    any_tgs = set(any_stats.get("tg_handles") or [])
    any_xs = set(any_stats.get("x_handles") or [])
    any_x_status = set(any_stats.get("x_status_urls") or [])
    tg_found, tg_x_handles, tg_stats = {}, set(), {"hop1_seeds": len(tg_seeds | lyz_tgs | any_tgs), "hop1_active": 0, "hop2_active": 0}
    try:
        tg_found, tg_x_handles, tg_stats = fetch_telegram_snowball(
            tg_seeds | lyz_tgs | any_tgs, block, pages_per_channel=3, max_hop2_channels=200
        )
    except Exception as exc:  # noqa: BLE001
        tg_stats["error"] = _err(exc)
    x_found, x_stats = {}, {"handles_queried": 0, "handles_ok": 0, "tweets_parsed": 0}
    try:
        x_found, x_stats = fetch_x_fxtwitter_source(x_seeds | tg_x_handles | any_xs, block, max_handles=40)
    except Exception as exc:  # noqa: BLE001
        x_stats["error"] = _err(exc)
    xs_found, xs_stats = {}, {"statuses_queried": len(any_x_status), "statuses_ok": 0, "tweets_parsed": 0}
    try:
        xs_found, xs_stats = fetch_x_fxtwitter_statuses(any_x_status, block, max_statuses=80)
    except Exception as exc:  # noqa: BLE001
        xs_stats["error"] = _err(exc)

    merged: dict[str, set[str]] = {}
    for src in (us_found, lyz_found, any_found, bili_found, red_found, gh_found, tg_found, x_found, xs_found):
        for h, tags in src.items():
            if X.acceptable(h, block):
                merged.setdefault(h, set()).update(tags)

    # Collapse new root domains vs existing known domains/roots
    collapsed = X.collapse(merged.keys(), known)
    new_hosts = sorted(collapsed.keys())

    # Write flat leads file for discover_20k.py (`subagent-leads-*.txt`)
    OPS.mkdir(parents=True, exist_ok=True)
    OUT_LEADS.write_text("\n".join(new_hosts) + ("\n" if new_hosts else ""), encoding="utf-8")

    verified_relays: list[dict[str, Any]] = []
    if do_probe and new_hosts:
        with concurrent.futures.ThreadPoolExecutor(max_workers=32) as pool:
            futs = {pool.submit(probe_candidate_relay, h): h for h in new_hosts}
            for fut in concurrent.futures.as_completed(futs):
                try:
                    hit = fut.result()
                except Exception:  # noqa: BLE001
                    hit = None
                if hit:
                    h = hit["domain"]
                    hit["sources"] = sorted({t for h2 in collapsed.get(h, [h]) for t in merged.get(h2, ())})
                    verified_relays.append(hit)
        verified_relays.sort(key=lambda x: (-x["models_count"], x["domain"]))

    imported_count = import_relays_to_vault(verified_relays) if import_vault else 0

    report = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "elapsed_s": round(time.time() - t0, 2),
        "known_baseline": len(known),
        "channels": {
            "urlscan_recent_30d": {**us_stats, "unique_hosts": len(us_found)},
            "telegram_lyzem": {**lyz_stats, "unique_hosts": len(lyz_found)},
            "telegram_snowball": {**tg_stats, "unique_hosts": len(tg_found)},
            "x_fxtwitter": {**x_stats, "unique_hosts": len(x_found)},
            "x_status_search": {**xs_stats, "unique_hosts": len(xs_found)},
            "bilibili": {**bili_stats, "unique_hosts": len(bili_found)},
            "anysearch": {**any_stats, "unique_hosts": len(any_found)},
            "reddit_arctic_shift": {**red_stats, "unique_hosts": len(red_found)},
            "github_recent": {**gh_stats, "unique_hosts": len(gh_found)},
        },
        "total_extracted_hosts": len(merged),
        "new_unseen_candidates": len(new_hosts),
        "verified_live_relays": len(verified_relays),
        "imported_to_vault": imported_count,
        "leads_file": str(OUT_LEADS),
        "new_candidates_sample": new_hosts[:50],
        "verified_relays": verified_relays,
    }
    OUT_REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def main() -> int:
    ap = argparse.ArgumentParser(description="Harvest & verify new relay stations from free social search sources.")
    sub = ap.add_subparsers(dest="cmd")
    p_run = sub.add_parser("run", help="Run Anysearch + Bilibili + Reddit discovery")
    p_run.add_argument("--probe", action="store_true", help="Live-verify new candidates via /api/status & /api/v1/settings/public")
    p_run.add_argument("--import-vault", action="store_true", help="Insert verified new relays into relay-vault-live.db")
    p_run.add_argument("--limit", type=int, default=15, help="Results per Anysearch query")
    p_run.add_argument("--bili-videos", type=int, default=80, help="Max Bilibili videos to inspect descriptions & comments")
    args = ap.parse_args()
    if args.cmd != "run":
        ap.print_help()
        return 1
    rep = run_discovery(
        do_probe=args.probe,
        import_vault=args.import_vault,
        limit_per_query=args.limit,
        max_bili_videos=args.bili_videos,
    )
    print(json.dumps({k: v for k, v in rep.items() if k != "verified_relays"}, ensure_ascii=False, indent=2))
    print(f"Verified live relays ({len(rep['verified_relays'])}):")
    for r in rep["verified_relays"][:30]:
        print(f"  - {r['domain']} | {r['system_type']} | {r['system_name']} | gate={r['auth_gate']} | models={r['models_count']} | from={r['sources']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
