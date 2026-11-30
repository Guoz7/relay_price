"""10,000-relay public directory, sitemap, aggregator & unseeded-pool harvester (stdlib only).

Read-only plain GETs against public relay directories, sitemaps, GitHub lists, and
local historical candidate pools. NEVER bypasses CAPTCHA/Turnstile/login/WAF gates,
NEVER pads counts with unprobed domains: every discovered host is handed to
`tools/mine_probe.py` (`cmd_probe`) for live HTTP / pricing / gateway verification.

Usage:
  py -3.12 tools/discover_10k.py harvest --apiranking-limit 2000 --workers 28
  py -3.12 tools/discover_10k.py probe-chunks --workers 128 --timeout 6 --deadline 720
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
import threading
import time
import urllib.parse
from collections import Counter
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"
OPS_DIR = DATA / "ops"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import mine_extract as X  # noqa: E402
import mine_probe as MP  # noqa: E402
import mine_sources as MS  # noqa: E402
import psl  # noqa: E402
import refresh as R  # noqa: E402

DIRECT_SITEMAP_SOURCES: tuple[tuple[str, str], ...] = (
    ("dir:tokenscanai_sm", "https://tokenscanai.com/sitemap.xml"),
    ("dir:chunduai_sm", "https://chunduai.com/sitemap.xml"),
    ("dir:priceai_sm", "https://priceai.cc/sitemap.xml"),
    ("dir:routerhubs_sm", "https://routerhubs.com/sitemap.xml"),
    ("dir:apixuan_sm", "https://www.apixuan.com/sitemap.xml"),
    ("dir:biwu_sm", "https://biwu.ai/sitemap.xml"),
    ("dir:aifeeradar_sm", "https://aifeeradar.com/sitemap.xml"),
    ("dir:zzznav_sm", "https://zzznav.com/sitemap.xml"),
    ("dir:openprice_sm", "https://www.openprice.cc/sitemap.xml"),
    ("dir:priceyufu_sm", "https://price.yufu.pub/sitemap.xml"),
)

DIRECTORY_HOME_PAGES: tuple[tuple[str, str], ...] = (
    ("dir:tokenscanai_api", "https://tokenscanai.com/api/providers"),
    ("dir:subrouter_home", "https://subrouter.ai/providers"),
    ("dir:apivs_home", "https://apivs.si/providers"),
    ("dir:apisou_home", "https://www.apisou.com/"),
    ("dir:folkbench_home", "https://folkbench.com/"),
    ("dir:apiranking_sites", "https://apiranking.com/sites"),
    ("dir:aicodex_home", "https://aicodex.chat/"),
    ("dir:eggstriker_home", "https://www.eggstriker.com/ai-api"),
    ("dir:getcheapai_home", "https://www.getcheapai.com/zh-cn"),
    ("dir:apitokennav_home", "https://apitokennav.com/"),
    ("dir:baipiao_home", "https://baipiao.org/relay/"),
    ("dir:modeloc_home", "https://modeloc.com/relays"),
    ("dir:zznav_home", "https://zznav.site/"),
    ("dir:bubblevv_nav", "https://bubblevv.github.io/ai-api-gongyi-nav/"),
    ("dir:howardpen9_nav", "https://howardpen9.github.io/awesome-ai-api-proxy/"),
    ("dir:ytzzjx_nav", "https://ytzzjx.github.io/"),
)

DETAIL_SITEMAP_SPECS: tuple[tuple[str, str, re.Pattern[str], int], ...] = (
    ("dir:apivs_detail", "https://apivs.si/sitemap.xml", re.compile(r"<loc>(https://apivs\.si/providers/[^/<]+)</loc>"), 500),
    ("dir:apisou_detail", "https://www.apisou.com/sitemap.xml", re.compile(r"<loc>(https://www\.apisou\.com/site/[^/<]+)</loc>"), 500),
    ("dir:subrouter_detail", "https://subrouter.ai/sitemap.xml", re.compile(r"<loc>(https://subrouter\.ai/providers/[^/<]+)</loc>"), 300),
    ("dir:tokenscanai_site", "https://tokenscanai.com/sitemap.xml", re.compile(r"<loc>(https://tokenscanai\.com/site/[^/<]+)</loc>"), 500),
    ("dir:folkbench_detail", "https://folkbench.com/sitemap.xml", re.compile(r"<loc>(https://folkbench\.com/en/services/[^/<]+)</loc>"), 200),
    ("dir:aicodex_detail", "https://aicodex.chat/sitemap.xml", re.compile(r"<loc>(https://aicodex\.chat/site/[^/<]+)</loc>"), 100),
)

APIRANKING_LOC_RE = re.compile(r"<loc>(https://apiranking\.com/p/([^/<]+))</loc>")
_SINGLE_HYPHEN_SLUG_RE = re.compile(
    r"^([a-z0-9]{1,63})-(" + X.TLDS + r")$",
    re.I,
)
CACHE_PATH = OPS_DIR / "discover-10k-pages-cache.json"
MANIFEST_PATH = OPS_DIR / "discover-10k-manifest.json"
LOC_RE = re.compile(r"<loc>(.*?)</loc>", re.I)


def _decode_apiranking_slug(slug: str) -> str | None:
    """Decode unambiguous `<label>-<tld>` sitemap slug (no multi-hyphen guessing)."""
    m = _SINGLE_HYPHEN_SLUG_RE.match((slug or "").strip().lower())
    if not m:
        return None
    dom = f"{m.group(1)}.{m.group(2)}"
    return dom if X.acceptable(dom) else None


def _fetch_text(url: str, ua: str, timeout: float = 8.0) -> str:
    code, body = MS.get(url, ua, timeout=timeout, cap=4_000_000)
    return body if code == 200 and body else ""


def _hosts_from_text(text: str, page_url: str, block: set[str]) -> set[str]:
    sp = urllib.parse.urlsplit(page_url)
    selfs = {X.root_of(X.norm(sp.hostname or ""))} - {""}
    hosts = MS.extract_import_hosts(text, block) if "<loc>" in text else X.candidates(text, self_roots=selfs, extra_block=block)
    if "<loc>" in text:
        # Also run bare URL candidate scan on non-loc XML/HTML comments or bodies just in case
        hosts |= X.candidates(text, self_roots=selfs, bare=False, extra_block=block)
    return {h for h in hosts if X.root_of(h) not in selfs and X.acceptable(h, block)}


def _add_hosts(allh: dict[str, set[str]], hosts: set[str], label: str) -> None:
    for h in hosts:
        allh.setdefault(h, set()).add(label)


def _collect_local_pools(seeds: set[str], block: set[str], allh: dict[str, set[str]]) -> dict[str, int]:
    stats: dict[str, int] = {}

    # 1. Previously unprobed or failed-404/timeout entries in mine-sources.json (e.g. before Sub2API/plaza fix)
    ms_path = DATA / "mine-sources.json"
    prog_path = DATA / "mine-probe-progress.jsonl"
    last_reason: dict[str, str] = {}
    if prog_path.exists():
        for line in prog_path.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                r = json.loads(line)
            except ValueError:
                continue
            d = r.get("domain")
            if not d:
                continue
            if r.get("adopted") or r.get("stage0"):
                last_reason[d] = "ok"
            elif r.get("reason"):
                last_reason[d] = str(r["reason"])

    if ms_path.exists():
        ms = json.loads(ms_path.read_text(encoding="utf-8"))
        retry_hosts: set[str] = set()
        for dom in ms:
            d = R.norm_domain(dom)
            if not d or d in seeds or not X.acceptable(d, block):
                continue
            lr = last_reason.get(d, "NEVER_PROBED")
            if lr != "ok" and not lr.startswith("无法连接"):
                retry_hosts.add(d)
        _add_hosts(allh, retry_hosts, "pool:mine_retry")
        stats["pool_mine_retry"] = len(retry_hosts)

    # 2. Historical cached A hosts never probed or missed
    cache_a = DATA / "mine-cache-a.json"
    if cache_a.exists():
        ca = json.loads(cache_a.read_text(encoding="utf-8"))
        ca_hosts = {R.norm_domain(h) for h in (ca.get("found") or {})}
        ca_new = {h for h in ca_hosts if h and h not in seeds and X.acceptable(h, block)}
        _add_hosts(allh, ca_new, "pool:cache_a")
        stats["pool_cache_a"] = len(ca_new)

    # 3. relay-hub SQLite unprobed / web tiers not yet in seeds
    if R.HUB_DB.exists():
        con = sqlite3.connect(f"file:{R.HUB_DB.as_posix()}?mode=ro", uri=True)
        hub_hosts: set[str] = set()
        for dom, tier in con.execute("SELECT domain, verification_tier FROM stations"):
            if tier == "filtered_non_relay":
                continue
            d = R.norm_domain(dom or "")
            if d and d not in seeds and X.acceptable(d, block):
                hub_hosts.add(d)
        con.close()
        _add_hosts(allh, hub_hosts, "pool:relay_hub_unseeded")
        stats["pool_hub_unseeded"] = len(hub_hosts)

    # 4. Parallel subagent lead files (`data/ops/subagent-leads-*.txt`)
    sub_n = 0
    for p in sorted(OPS_DIR.glob("subagent-leads-*.txt")):
        txt = p.read_text(encoding="utf-8", errors="replace")
        hs = MS.extract_import_hosts(txt, block)
        _add_hosts(allh, hs, f"subagent:{p.stem}")
        sub_n += len(hs)
    stats["subagent_leads_raw"] = sub_n
    return stats


def _load_page_cache() -> dict[str, list[str]]:
    if not CACHE_PATH.exists():
        return {}
    try:
        d = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _save_page_cache(cache: dict[str, list[str]]) -> None:
    OPS_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")


def harvest(args: argparse.Namespace) -> dict[str, Any]:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    listed, hub, bad = MS.known_domains()
    block = bad | set(cfg.get("exclude_domains") or [])
    allh: dict[str, set[str]] = {}

    t0 = time.time()
    pool_stats = _collect_local_pools(listed, block, allh)
    print(f"discover_10k: local pools collected {len(allh)} hosts ({pool_stats})", flush=True)

    # Fetch direct sitemaps & directory homepages concurrently
    jobs = list(DIRECT_SITEMAP_SOURCES) + list(DIRECTORY_HOME_PAGES)
    sitemap_cache: dict[str, str] = {}
    with R.nowait_pool(min(16, len(jobs))) as ex:
        futs = {ex.submit(_fetch_text, u, ua, args.timeout): (lab, u) for lab, u in jobs}
        for fut in R.safe_completed(futs, 90.0):
            lab, u = futs[fut]
            try:
                txt = fut.result()
            except Exception:  # noqa: BLE001
                txt = ""
            if txt:
                sitemap_cache[u] = txt
                hs = _hosts_from_text(txt, u, block)
                _add_hosts(allh, hs, lab)
    print(f"discover_10k: direct directories/sitemaps fetched -> {len(allh)} hosts ({time.time() - t0:.1f}s)", flush=True)

    # Collect detail page URLs from sitemaps
    page_cache = _load_page_cache()
    detail_jobs: list[tuple[str, str]] = []
    for lab, sm_url, rx, cap_n in DETAIL_SITEMAP_SPECS:
        txt = sitemap_cache.get(sm_url) or _fetch_text(sm_url, ua, args.timeout)
        if not txt:
            continue
        sitemap_cache[sm_url] = txt
        urls = list(dict.fromkeys(rx.findall(txt)))[:cap_n]
        for u in urls:
            if u in page_cache:
                _add_hosts(allh, set(page_cache[u]), lab)
            else:
                detail_jobs.append((lab, u))

    # Extract unambiguous single-hyphen `<label>-<tld>` domains from apiranking sitemap/sites (1 GET, no 429)
    ar_slugs: set[str] = set()
    ar_sm = _fetch_text("https://apiranking.com/sitemap.xml", ua, max(args.timeout, 12.0))
    if ar_sm:
        for _, slug in APIRANKING_LOC_RE.findall(ar_sm):
            ar_slugs.add(slug)
    ar_sites = sitemap_cache.get("https://apiranking.com/sites") or ""
    for slug in re.findall(r"/p/([a-z0-9-]+)", ar_sites):
        ar_slugs.add(slug)
    ar_decoded = {d for sl in ar_slugs if (d := _decode_apiranking_slug(sl)) and d not in block}
    _add_hosts(allh, ar_decoded, "dir:apiranking_sm")
    print(f"discover_10k: apiranking unambiguous sitemap slugs -> {len(ar_decoded)} hosts (from {len(ar_slugs)} slugs)", flush=True)

    # Optionally fetch limited detail pages on apiranking only if explicitly requested (--apiranking-limit > 0)
    ar_urls: list[str] = []
    if args.apiranking_limit > 0:
        ar_urls = [f"https://apiranking.com/p/{sl}" for sl in sorted(ar_slugs) if _decode_apiranking_slug(sl) is None][: args.apiranking_limit]
        for u in ar_urls:
            if u in page_cache:
                _add_hosts(allh, set(page_cache[u]), "dir:apiranking")
            else:
                detail_jobs.append(("dir:apiranking", u))

    print(f"discover_10k: fetching {len(detail_jobs)} directory detail pages (cached={len(page_cache)}, workers={args.workers})", flush=True)
    if detail_jobs:
        with R.nowait_pool(args.workers) as ex:
            futs = {ex.submit(_fetch_text, u, ua, args.timeout): (lab, u) for lab, u in detail_jobs}
            for i, fut in enumerate(R.safe_completed(futs, args.detail_deadline), 1):
                lab, u = futs[fut]
                try:
                    body = fut.result()
                except Exception:  # noqa: BLE001
                    body = ""
                if body:
                    hs = _hosts_from_text(body, u, block)
                    page_cache[u] = sorted(hs)
                    _add_hosts(allh, hs, lab)
                if i % 250 == 0 or i == len(detail_jobs):
                    _save_page_cache(page_cache)
                    print(f"  detail {i}/{len(detail_jobs)} total_hosts={len(allh)} {time.time() - t0:.1f}s", flush=True)
        _save_page_cache(page_cache)

    # Collapse new hosts by registrable root vs known seeds/raw snapshots
    allh_dict = {h: {"directory": labs} for h, labs in allh.items()}
    groups = X.collapse(allh_dict, listed)

    cands = []
    for pref, hs in sorted(groups.items()):
        labs: set[str] = set()
        for h in hs:
            labs |= allh.get(h, set())
        cands.append({
            "domain": pref,
            "hosts": hs,
            "in_hub": any(h in hub for h in hs),
            "sources": {"directory": sorted(labs)},
        })

    # Prioritize candidates appearing in newer directories first over stale retries
    def _cand_rank(c: dict[str, Any]) -> tuple[int, int, str]:
        labs = c["sources"]["directory"]
        has_fresh = any(not l.startswith("pool:") for l in labs)
        return (0 if has_fresh else 1, -len(labs), c["domain"])

    cands.sort(key=_cand_rank)

    OPS_DIR.mkdir(parents=True, exist_ok=True)
    chunk_size = max(200, int(args.chunk_size))
    chunks: list[str] = []
    for idx in range(0, len(cands), chunk_size):
        chunk_items = cands[idx : idx + chunk_size]
        chunk_num = idx // chunk_size + 1
        chunk_path = OPS_DIR / f"discover-chunk-{chunk_num:02d}.json"
        doc = {
            "mined_at": R.now_iso(),
            "elapsed_s": round(time.time() - t0),
            "listed": len(listed),
            "hub": len(hub),
            "raw_hosts": len(allh),
            "candidates": len(chunk_items),
            "station_mining": {},
            "directory_mining": {"discover_10k_chunk": chunk_num},
            "items": chunk_items,
            "listed_hits": {},
        }
        chunk_path.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
        chunks.append(str(chunk_path))

    # Also write the full merged candidate file directly to mine-candidates.json if <= chunk_size else chunk 1
    manifest = {
        "harvested_at": R.now_iso(),
        "elapsed_s": round(time.time() - t0, 1),
        "listed_before": len(listed),
        "raw_hosts": len(allh),
        "new_candidate_roots": len(cands),
        "pool_stats": pool_stats,
        "chunk_files": chunks,
        "top_sources": Counter(l for c in cands for l in c["sources"]["directory"]).most_common(25),
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return manifest


def _recently_probed_domains(today_prefix: str) -> set[str]:
    """Return domains already probed cleanly today in mine-probe-progress.jsonl (skip deadline timeouts)."""
    probed: set[str] = set()
    if not MP.PROGRESS.exists():
        return probed
    for line in MP.PROGRESS.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if not isinstance(r, dict):
            continue
        d = str(r.get("domain") or "").strip()
        mt = str(r.get("mined_at") or "")
        if d and mt.startswith(today_prefix) and r.get("reason") != "整体时限内未完成":
            probed.add(d)
    return probed


def cmd_combine_all(args: argparse.Namespace) -> dict[str, Any]:
    """Deduplicate & combine discover chunks, mine-candidates.json, and subagent leads into probe-ready chunks."""
    cfg = R.load_config()
    listed, hub, bad = MS.known_domains()
    block = bad | set(cfg.get("exclude_domains") or [])
    allh: dict[str, dict[str, set[str]]] = {}

    def _absorb_items(items: list[dict[str, Any]], default_label: str) -> None:
        for it in items:
            if not isinstance(it, dict):
                continue
            hs = list(it.get("hosts") or [])
            if it.get("domain"):
                hs.append(str(it["domain"]))
            srcs = it.get("sources") if isinstance(it.get("sources"), dict) else {}
            for raw_h in hs:
                h = X.norm(str(raw_h))
                if not h or not X.acceptable(h, block):
                    continue
                bucket = allh.setdefault(h, {})
                if srcs:
                    for kind, labs in srcs.items():
                        if isinstance(labs, list):
                            bucket.setdefault(kind, set()).update(str(x) for x in labs if x)
                else:
                    bucket.setdefault("directory", set()).add(default_label)

    for p in sorted(OPS_DIR.glob("discover-chunk-*.json")):
        doc = json.loads(p.read_text(encoding="utf-8"))
        _absorb_items(doc.get("items") or [], p.stem)

    if MS.CANDS.exists():
        mc = json.loads(MS.CANDS.read_text(encoding="utf-8"))
        _absorb_items(mc.get("items") or [], "mine_sources")

    sub_raw = 0
    for p in sorted(OPS_DIR.glob("subagent-leads-*.txt")):
        txt = p.read_text(encoding="utf-8", errors="replace")
        hs = MS.extract_import_hosts(txt, block)
        sub_raw += len(hs)
        for h in hs:
            allh.setdefault(h, {}).setdefault("directory", set()).add(f"subagent:{p.stem}")

    groups = X.collapse(allh, listed)
    recently_probed = set() if getattr(args, "include_probed", False) else _recently_probed_domains(R.now_iso()[:10])
    cands = []
    skipped_recent = 0
    for pref, hs in sorted(groups.items()):
        if pref in recently_probed:
            skipped_recent += 1
            continue
        src: dict[str, set[str]] = {}
        for h in hs:
            for kind, labs in allh.get(h, {}).items():
                src.setdefault(kind, set()).update(labs)
        cands.append({
            "domain": pref,
            "hosts": hs,
            "in_hub": any(h in hub for h in hs),
            "sources": {k: sorted(v) for k, v in src.items()},
        })

    def _cand_rank(c: dict[str, Any]) -> tuple[int, int, str]:
        all_labs = [l for labs in c["sources"].values() for l in labs]
        has_fresh = any(not l.startswith("pool:") for l in all_labs)
        return (0 if has_fresh else 1, -len(all_labs), c["domain"])

    cands.sort(key=_cand_rank)

    for old in OPS_DIR.glob("discover-chunk-*.json"):
        old.unlink()
    chunk_size = max(200, int(args.chunk_size))
    base_ts = R.now_iso()
    chunks: list[str] = []
    for idx in range(0, len(cands), chunk_size):
        chunk_items = cands[idx : idx + chunk_size]
        chunk_num = idx // chunk_size + 1
        chunk_path = OPS_DIR / f"discover-chunk-{chunk_num:02d}.json"
        doc = {
            "mined_at": f"{base_ts}#c{chunk_num:02d}",
            "elapsed_s": 0,
            "listed": len(listed),
            "hub": len(hub),
            "raw_hosts": len(allh),
            "candidates": len(chunk_items),
            "station_mining": {},
            "directory_mining": {"discover_10k_combined_chunk": chunk_num},
            "items": chunk_items,
            "listed_hits": {},
        }
        chunk_path.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
        chunks.append(str(chunk_path))

    manifest = {
        "combined_at": R.now_iso(),
        "listed_before": len(listed),
        "raw_hosts": len(allh),
        "subagent_leads_raw": sub_raw,
        "skipped_recently_probed": skipped_recent,
        "new_candidate_roots": len(cands),
        "chunk_files": chunks,
        "top_sources": Counter(l for c in cands for labs in c["sources"].values() for l in labs).most_common(25),
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return manifest


def cmd_probe_chunks(args: argparse.Namespace) -> None:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8")) if MANIFEST_PATH.exists() else {}
    chunk_files = [Path(p) for p in (manifest.get("chunk_files") or sorted(str(x) for x in OPS_DIR.glob("discover-chunk-*.json")))]
    if not chunk_files:
        sys.exit("No discover-chunk-*.json found; run `harvest` first.")
    for idx, cp in enumerate(chunk_files, 1):
        if args.only_chunk and idx != args.only_chunk:
            continue
        print(f"\n=== Probing chunk {idx}/{len(chunk_files)}: {cp.name} ===", flush=True)
        MP.CANDS.write_text(cp.read_text(encoding="utf-8"), encoding="utf-8")
        MP.cmd_probe(argparse.Namespace(workers=args.workers, timeout=args.timeout, deadline=args.deadline, limit=args.limit))
        seeds_now = len(R.read_seeds())
        print(f"Chunk {idx} finished -> current unique seeds: {seeds_now}", flush=True)


def cmd_probe_stage0_mirrors(args: argparse.Namespace) -> dict[str, Any]:
    """Probe mirror_domains whose root has no Stage-1 raw snapshot; adopt live Stage-1 endpoints."""
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    listed, _hub, bad = MS.known_domains()
    block = bad | set(cfg.get("exclude_domains") or [])
    raw_doms = {f.name[:-8] for f in R.RAW.glob("*.json.gz")}
    raw_roots = {psl.registrable_root(d) for d in raw_doms if not psl.shared_host_of(d)}

    contacts_p = DATA / "station-contacts.json"
    sts = json.loads(contacts_p.read_text(encoding="utf-8")).get("stations", {}) if contacts_p.exists() else {}
    mirrors: set[str] = set()
    for rec in sts.values():
        if isinstance(rec, dict):
            for md in ((rec.get("business") or {}).get("mirror_domains") or []):
                m = R.norm_domain(md)
                if m and "." in m and not re.match(r"^\d{1,3}(?:\.\d{1,3}){3}$", m):
                    mirrors.add(m)

    cands = sorted(
        m for m in mirrors
        if m not in listed
        and m not in raw_doms
        and X.acceptable(m, block)
        and (bool(psl.shared_host_of(m)) or psl.registrable_root(m) not in raw_roots)
    )
    if args.limit > 0:
        cands = cands[: args.limit]
    print(f"probe-stage0-mirrors: probing {len(cands)} mirror hosts without Stage-1 snapshot (workers={args.workers})", flush=True)

    run_at = R.now_iso()
    t0 = time.time()
    adopted: dict[str, dict[str, Any]] = {}
    stage0_new: dict[str, dict[str, Any]] = {}
    lock = threading.Lock()
    if cands:
        with R.nowait_pool(args.workers) as ex:
            futs = {ex.submit(MP.probe, d, ua, args.timeout): d for d in cands}
            for i, fut in enumerate(R.safe_completed(futs, args.deadline), 1):
                d = futs[fut]
                try:
                    p = fut.result()
                except Exception:  # noqa: BLE001
                    continue
                res = p.get("res") or {}
                if res.get("pricing") is not None and (p.get("quotes") or 0) >= MP.MIN_QUOTES:
                    rt = "" if psl.shared_host_of(d) else psl.registrable_root(d)
                    with lock:
                        if rt and rt in raw_roots:
                            continue
                        if rt:
                            raw_roots.add(rt)
                        MP.save_snapshot(d, res, run_at)
                        adopted[d] = {"pricing_url": res.get("pricing_url"), "system": res.get("system"), "quotes": p["quotes"]}
                elif p.get("gateway"):
                    with lock:
                        stage0_new[d] = p["gateway"]
                if i % 50 == 0 or i == len(futs):
                    print(f"  [{i}/{len(futs)}] adopted_s1={len(adopted)} stage0={len(stage0_new)} {time.time() - t0:.1f}s", flush=True)

    if adopted:
        endpoints = R.load_endpoints()
        for d, a in adopted.items():
            if a.get("pricing_url") and a["pricing_url"] != f"https://{d}/api/pricing":
                endpoints[d] = a["pricing_url"]
        R.ENDPOINTS.write_text(json.dumps(endpoints, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")

    existing_seeds = set(R.read_seeds())
    add_s1 = sorted(set(adopted) - existing_seeds)
    add_s0 = sorted(set(stage0_new) - existing_seeds - set(adopted))
    if add_s1 or add_s0:
        with R.SEEDS.open("a", encoding="utf-8") as fh:
            if add_s1:
                fh.write(f"# --- stage0_mirror_s1 {run_at} ---\n" + "\n".join(add_s1) + "\n")
            if add_s0:
                fh.write(f"# --- stage0_mirror_s0 {run_at} ---\n" + "\n".join(add_s0) + "\n")

    if stage0_new:
        state = json.loads(R.STATE.read_text(encoding="utf-8")) if R.STATE.exists() else {}
        for d, gw in stage0_new.items():
            if d in adopted:
                continue
            st = state.setdefault(d, {})
            st["last_attempt_at"] = run_at
            st["last_pricing_http"] = gw.get("http_status") or 404
            st["last_gateway_ok"] = True
            st["last_system"] = gw.get("system")
            st["last_gateway_url"] = gw.get("gateway_url")
            if gw.get("site_name"):
                st["last_site_name"] = gw["site_name"]
        R.STATE.write_text(json.dumps(state, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")

    summary = {
        "elapsed_s": round(time.time() - t0, 1),
        "candidates": len(cands),
        "adopted_stage1": len(adopted),
        "adopted_stage0": len(add_s0),
        "adopted_domains": sorted(adopted),
        "seeds_total": len(R.read_seeds()),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return summary


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    hv = sub.add_parser("harvest")
    hv.add_argument("--workers", type=int, default=8)
    hv.add_argument("--timeout", type=float, default=8.0)
    hv.add_argument("--detail-deadline", type=float, default=240.0)
    hv.add_argument("--apiranking-limit", type=int, default=0)
    hv.add_argument("--chunk-size", type=int, default=2000)
    hv.set_defaults(func=harvest)

    ca = sub.add_parser("combine-all")
    ca.add_argument("--chunk-size", type=int, default=2000)
    ca.add_argument("--include-probed", action="store_true")
    ca.set_defaults(func=cmd_combine_all)

    pc = sub.add_parser("probe-chunks")
    pc.add_argument("--workers", type=int, default=128)
    pc.add_argument("--timeout", type=float, default=6.0)
    pc.add_argument("--deadline", type=float, default=720.0)
    pc.add_argument("--limit", type=int, default=0)
    pc.add_argument("--only-chunk", type=int, default=0)
    pc.set_defaults(func=cmd_probe_chunks)

    pm = sub.add_parser("probe-stage0-mirrors")
    pm.add_argument("--workers", type=int, default=128)
    pm.add_argument("--timeout", type=float, default=5.0)
    pm.add_argument("--deadline", type=float, default=180.0)
    pm.add_argument("--limit", type=int, default=0)
    pm.set_defaults(func=cmd_probe_stage0_mirrors)

    args = ap.parse_args()
    args.func(args)
    sys.stdout.flush()
    os._exit(0)


if __name__ == "__main__":
    main()
