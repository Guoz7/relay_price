"""Static checks on the generated dist/ and an optional HTTP smoke test of a local preview.

  python tools/verify_dist.py
  python tools/verify_dist.py --http http://127.0.0.1:8790
Exit code 1 when any check fails.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
LD_RE = re.compile(r'<script type="application/ld\+json">(.*?)</script>', re.S)
TAGS = ("table", "thead", "tbody", "tr", "form", "pre", "details")
SMOKE = {  # path -> text that must appear
    "/": "API",
    "/calc/": 'id="calc-app"',
    "/verify/": 'id="verify-app"',
    "/compare/": 'id="compare-app"',
    "/en/": "API Price Radar",
    "/scenes/": "Claude Code",
    "/scenes/claude-code/": "ANTHROPIC_BASE_URL",
    "/scenes/deepseek/": "deepseek",
    "/scenes/codex-gpt/": "OpenAI",
    "/scenes/gemini-image/": "Gemini",
    "/submit/": 'id="sub-form"',
    "/merchant/": 'id="merchant-app"',
    "/trial/": 'id="trial-app"',
    "/start/": 'id="start-app"',
    "/trust/": 'id="trust-app"',
    "/stations/": "<table",
    "/model/gpt-6-astra/": "gpt-6-astra",
    "/about/": "利益披露",
}


def _check_one(f: Path) -> tuple[list[str], int, str | None]:
    errs: list[str] = []
    html = f.read_text(encoding="utf-8")
    rel = f.relative_to(DIST).as_posix()
    ni: str | None = None
    if 'content="noindex' in html:
        ni = "/" + rel[:-10] if rel.endswith("index.html") else "/" + rel
    n_ld = 0
    for block in LD_RE.findall(html):
        n_ld += 1
        try:
            obj = json.loads(block)
            if not isinstance(obj, dict) or "@type" not in obj or "@context" not in obj:
                errs.append(f"{rel}: JSON-LD without @context/@type")
        except ValueError as e:
            errs.append(f"{rel}: JSON-LD invalid ({e})")
    for t in TAGS:
        o = len(re.findall(rf"<{t}[\s>]", html))
        c = html.count(f"</{t}>")
        if o != c:
            errs.append(f"{rel}: <{t}> opened {o} closed {c}")
    if 'href="/submit/"' not in html:
        errs.append(f"{rel}: no link to /submit/")
    return errs, n_ld, ni


JARGON = ("P10–P90", "IQR", "对数轴", "Turnstile", "quota_per_unit", "billing_expr", "OpenAI Responses", "Stage 1 封顶")
_STRIP_RE = re.compile(
    r'<details class="(?:adv-drawer|groups)"[^>]*>.*?</details>|<script\b[^>]*>.*?</script>',
    re.S)
CMP_FORBIDDEN_KEYS = (
    "server_address", "docs_link", "top_up_link", "quota_per_unit", "usd_exchange_rate",
    "group_ratio", "billing_expr", "version", "api", "docs", "topup", "qpu", "fx", "ver",
)
CMP_FORBIDDEN_RAW = (
    "server_address", "docs_link", "top_up_link", "quota_per_unit", "usd_exchange_rate",
    "group_ratio", "billing_expr",
)


def first_screen_text(html: str) -> str:
    """Visible markup minus the collapsed power-user drawers and every <script> block."""
    return _STRIP_RE.sub("", html)


def jargon_hits(html: str) -> list[str]:
    body = first_screen_text(html)
    return [w for w in JARGON if w in body]


def check_zero_download(dist: Path) -> list[str]:
    """No bulk data export: nothing under dist/data/, no download buttons, robots keeps /data/ disallowed."""
    errs: list[str] = []
    for name in ("stations.json", "stations.csv"):
        if (dist / "data" / name).exists():
            errs.append(f"data/{name} must not be published (zero-download policy)")
    data_dir = dist / "data"
    if data_dir.exists() and any(data_dir.rglob("*")):
        errs.append("dist/data/ must stay empty (zero-download policy)")
    robots = dist / "robots.txt"
    if robots.exists():
        txt = robots.read_text(encoding="utf-8")
        if "Allow: /data/" in txt:
            errs.append("robots.txt: Allow: /data/ present")
        if "Disallow: /data/" not in txt:
            errs.append("robots.txt: Disallow: /data/ missing")
    else:
        errs.append("robots.txt missing")
    st = dist / "stations" / "index.html"
    if st.exists():
        html = st.read_text(encoding="utf-8")
        for bad in ("下载 JSON", "导出 CSV", "/data/stations.json", "/data/stations.csv"):
            if bad in html:
                errs.append(f"stations/index.html: {bad} present")
        for need in ('id="bubble-data"', 'id="bubble-chart"', 'id="facets"'):
            if need not in html:
                errs.append(f"stations/index.html: {need} missing")
    else:
        errs.append("stations/index.html missing")
    cp = dist / "compare" / "index.html"
    if cp.exists():
        html = cp.read_text(encoding="utf-8")
        for need in ('id="compare-app"', 'id="cmp-data"'):
            if need not in html:
                errs.append(f"compare/index.html: {need} missing")
        for bad in ("/data/stations.json", "下载 JSON", "导出 CSV", "data-src="):
            if bad in html:
                errs.append(f"compare/index.html: {bad} present")
        m = re.search(r'<script type="application/json" id="cmp-data">(.*?)</script>', html, re.S)
        if m:
            blob = m.group(1)
            for bad in CMP_FORBIDDEN_RAW:
                if bad in blob:
                    errs.append(f"compare/index.html: cmp-data exposes {bad}")
            try:
                doc = json.loads(blob)
            except ValueError as e:
                errs.append(f"compare/index.html: cmp-data invalid ({e})")
            else:
                if isinstance(doc, dict):
                    keys = set(doc.keys()) | set(doc.get("cols") or []) | set((doc.get("col_desc") or {}).keys())
                    for bad in CMP_FORBIDDEN_KEYS:
                        if bad in keys:
                            errs.append(f"compare/index.html: cmp-data exposes key {bad!r}")
    else:
        errs.append("compare/index.html missing")
    return errs


def check_plain_language(dist: Path, sample: int = 40) -> list[str]:
    """First-screen jargon guard on /stations/, /compare/, /trial/, /trust/ and a sample of /site/*/ pages."""
    errs: list[str] = []
    pages = [
        dist / "stations" / "index.html",
        dist / "compare" / "index.html",
        dist / "trial" / "index.html",
        dist / "trust" / "index.html",
        dist / "start" / "index.html",
    ]
    site_pages = sorted((dist / "site").glob("*/index.html")) if (dist / "site").exists() else []
    if site_pages:
        step = max(1, len(site_pages) // sample)
        pages += site_pages[::step][:sample]
    for f in pages:
        if not f.exists():
            continue
        hits = jargon_hits(f.read_text(encoding="utf-8"))
        if hits:
            errs.append(f"{f.relative_to(dist).as_posix()}: first-screen jargon {hits}")
    return errs


FONT_FILE = "assets/fonts/inter-latin-var.woff2"
FONT_CDN_HOSTS = ("fonts.googleapis.com", "fonts.gstatic.com")


def check_fonts(dist: Path) -> list[str]:
    """Self-hosted typography guard: bundled InterVar woff2 present, zero third-party font CDN references."""
    errs: list[str] = []
    font = dist / FONT_FILE
    if not font.is_file():
        errs.append(f"{FONT_FILE} missing")
    elif font.read_bytes()[:4] != b"wOF2":
        errs.append(f"{FONT_FILE}: not a woff2 file (bad magic)")
    css = dist / "assets" / "style.css"
    if css.is_file() and "/" + FONT_FILE not in css.read_text(encoding="utf-8"):
        errs.append("assets/style.css: @font-face does not point to the bundled woff2")
    for f in dist.rglob("*"):
        if not f.is_file() or f.suffix not in (".html", ".css", ".js", ".txt", ".json", ".xml"):
            continue
        txt = f.read_text(encoding="utf-8", errors="ignore")
        for host in FONT_CDN_HOSTS:
            if host in txt:
                errs.append(f"{f.relative_to(dist).as_posix()}: external font CDN {host}")
    return errs


def check_shots(dist: Path) -> list[str]:
    """Validate copied local WebP shots under dist/shots/ (valid RIFF/WEBP header, no non-WebP leaks)."""
    shots_dir = dist / "shots"
    if not shots_dir.is_dir():
        return []
    errs: list[str] = []
    for f in shots_dir.rglob("*"):
        if not f.is_file():
            continue
        rel = f.relative_to(dist).as_posix()
        if f.suffix.lower() != ".webp":
            errs.append(f"{rel}: unexpected non-webp file under shots/")
            continue
        hdr = f.read_bytes()[:12]
        if len(hdr) < 12 or hdr[:4] != b"RIFF" or hdr[8:12] != b"WEBP":
            errs.append(f"{rel}: invalid webp header")
    return errs


_DEALS_SECRET_RE = re.compile(
    r"\b(?:sk-[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{12,})\b"
)
_DEALS_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")


def check_deals_feed(dist: Path) -> list[str]:
    """Validate dist/deals-feed.json structure, zero secrets/emails/jargon, and safe /site/ hrefs."""
    p = dist / "deals-feed.json"
    if not p.is_file():
        return ["deals-feed.json missing"]
    errs: list[str] = []
    try:
        raw = p.read_text(encoding="utf-8")
        doc = json.loads(raw)
    except (OSError, ValueError) as e:
        return [f"deals-feed.json invalid ({e})"]
    if not isinstance(doc, dict) or not isinstance(doc.get("items"), list) or not isinstance(doc.get("counts"), dict):
        return ["deals-feed.json: missing items/counts"]
    if _DEALS_SECRET_RE.search(raw):
        errs.append("deals-feed.json: potential secret token leaked")
    if _DEALS_EMAIL_RE.search(raw):
        errs.append("deals-feed.json: email address leaked")
    for w in JARGON:
        if w in raw:
            errs.append(f"deals-feed.json: jargon {w!r} present")
    for it in doc["items"]:
        if not isinstance(it, dict):
            errs.append("deals-feed.json: non-object item")
            continue
        href = str(it.get("href") or "")
        if "javascript:" in href.lower() or not href.startswith("/site/"):
            errs.append(f"deals-feed.json: unsafe href {href!r}")
    sponsors = doc.get("sponsors")
    if sponsors is not None:
        if not isinstance(sponsors, list):
            errs.append("deals-feed.json: sponsors must be list")
        else:
            for sp in sponsors:
                if not isinstance(sp, dict):
                    errs.append("deals-feed.json: non-object sponsor")
                    continue
                shref = str(sp.get("href") or "")
                low = shref.lower()
                if "javascript:" in low or "data:" in low or not (shref.startswith("/site/") or shref.startswith("https://")):
                    errs.append(f"deals-feed.json: unsafe sponsor href {shref!r}")
                if not str(sp.get("title") or "").strip():
                    errs.append("deals-feed.json: sponsor missing title")
    return errs


def check_files() -> list[str]:
    errs: list[str] = []
    pages = list(DIST.rglob("*.html"))
    n_ld = 0
    noindex_paths: set[str] = set()
    with ThreadPoolExecutor(max_workers=12) as pool:
        for e_list, cnt, ni in pool.map(_check_one, pages):
            errs.extend(e_list)
            n_ld += cnt
            if ni:
                noindex_paths.add(ni)
    try:
        locs = [e.text or "" for e in ET.parse(DIST / "sitemap.xml").getroot().iter("{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]
        for req in ("/submit/", "/scenes/", "/scenes/claude-code/", "/calc/", "/verify/", "/trial/", "/trust/", "/compare/", "/en/", "/start/"):
            if not any(x.endswith(req) for x in locs):
                errs.append(f"sitemap.xml: {req} missing")
        if any("example.com" in x for x in locs):
            errs.append("sitemap.xml: placeholder example.com still present")
        for x in locs:
            p = unquote(urlsplit(x).path)
            if p in noindex_paths:
                errs.append(f"sitemap.xml: noindex page leaked ({p})")
    except (ET.ParseError, OSError) as e:
        errs.append(f"sitemap.xml: {e}")
        locs = []
    if "/submit/" not in (DIST / "llms.txt").read_text(encoding="utf-8"):
        errs.append("llms.txt: /submit/ missing")
    if not (DIST / "GITHUB_README.md").exists():
        errs.append("GITHUB_README.md missing")
    calc = DIST / "calc" / "index.html"
    if not calc.exists() or 'id="calc-data"' not in calc.read_text(encoding="utf-8"):
        errs.append("calc/index.html: inline calc-data missing")
    if not (DIST / "search-index.json").exists():
        errs.append("search-index.json missing")
    st_idx = DIST / "station-index.json"
    if not st_idx.exists():
        errs.append("station-index.json missing")
    else:
        blob = st_idx.read_text(encoding="utf-8")
        for bad in CMP_FORBIDDEN_RAW:
            if bad in blob:
                errs.append(f"station-index.json exposes {bad}")
        try:
            sdoc = json.loads(blob)
            if not isinstance(sdoc, dict) or not isinstance(sdoc.get("rows"), list):
                errs.append("station-index.json: missing rows list")
        except ValueError as e:
            errs.append(f"station-index.json invalid ({e})")
    st0_idx = DIST / "stage0-index.json"
    if not st0_idx.exists():
        errs.append("stage0-index.json missing")
    else:
        try:
            s0 = json.loads(st0_idx.read_text(encoding="utf-8"))
            if not isinstance(s0, dict) or not isinstance(s0.get("stations"), dict):
                errs.append("stage0-index.json: missing stations map")
        except ValueError as e:
            errs.append(f"stage0-index.json invalid ({e})")
    total_files = sum(1 for p in DIST.rglob("*") if p.is_file())
    if total_files >= 19800:
        errs.append(f"dist file count {total_files} approaches Cloudflare Pages 20,000 hard limit")
    errs += check_zero_download(DIST)
    errs += check_plain_language(DIST)
    errs += check_fonts(DIST)
    errs += check_shots(DIST)
    errs += check_deals_feed(DIST)
    llms = (DIST / "llms.txt").read_text(encoding="utf-8")
    if "/compare/" not in llms:
        errs.append("llms.txt: /compare/ missing")
    if "/data/" in llms:
        errs.append("llms.txt: still advertises /data/ downloads")
    print(f"files: {len(pages)} html pages ({len(noindex_paths)} noindex), {total_files} total static files, {n_ld} JSON-LD blocks, {len(locs)} sitemap URLs, {len(errs)} problems")
    return errs


def check_http(base: str) -> list[str]:
    errs = []
    for path, needle in SMOKE.items():
        try:
            with urllib.request.urlopen(base.rstrip("/") + path, timeout=10) as r:
                body = r.read().decode("utf-8", "replace")
                ok = r.status == 200 and needle in body
                print(f"  {r.status} {path} {len(body)} bytes {'ok' if ok else 'MISSING ' + needle}")
                if not ok:
                    errs.append(f"http {path}: status {r.status} or content missing")
        except Exception as e:  # noqa: BLE001
            errs.append(f"http {path}: {type(e).__name__} {e}")
            print(f"  ERR {path} {e}")
    return errs


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--http", default="", help="base URL of a running preview")
    args = ap.parse_args()
    errs = check_files()
    if args.http:
        errs += check_http(args.http)
    for e in errs[:40]:
        print("FAIL", e)
    sys.exit(1 if errs else 0)


if __name__ == "__main__":
    main()
