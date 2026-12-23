"""Automated search-engine URL push utility (IndexNow for Bing/cn.bing.com/Yandex + Baidu active push).

Usage:
  python tools/push_urls.py --indexnow                                     # push top high-value URLs to IndexNow
  python tools/push_urls.py --baidu --rotate-daily --baidu-limit 10        # push rotating daily batch to Baidu
  python tools/push_urls.py --all --rotate-daily --dry-run                 # inspect selected URLs without network calls
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

try:
    from tools.push_baidu_seo import (
        BAIDU_DEFAULT_DAILY_QUOTA,
        BAIDU_PUSH_API_BASE,
        build_rotating_url_batch,
        load_sitemap_urls,
        normalize_site,
        parse_utc_date,
        push_to_baidu,
        redact_secrets,
    )
except ImportError:
    from push_baidu_seo import (  # type: ignore[no-redef]
        BAIDU_DEFAULT_DAILY_QUOTA,
        BAIDU_PUSH_API_BASE,
        build_rotating_url_batch,
        load_sitemap_urls,
        normalize_site,
        parse_utc_date,
        push_to_baidu,
        redact_secrets,
    )

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
CONFIG = ROOT / "config.json"


def select_priority_urls(sitemap_path: Path, limit: int = 200) -> list[str]:
    """Read sitemap.xml ordered by highest priority first (already sorted in build_seo_files)."""
    if not sitemap_path.exists():
        return []
    ns = "{http://www.sitemaps.org/schemas/sitemap/0.9}"
    root = ET.parse(sitemap_path).getroot()
    scored: list[tuple[float, str]] = []
    for u in root.findall(f"{ns}url"):
        loc = (u.findtext(f"{ns}loc") or "").strip()
        if not loc:
            continue
        try:
            pr = float(u.findtext(f"{ns}priority") or "0.5")
        except ValueError:
            pr = 0.5
        scored.append((pr, loc))
    scored.sort(key=lambda x: (-x[0], len(x[1]), x[1]))
    return [loc for _, loc in scored[:limit]]


def push_indexnow(base_url: str, key: str, urls: list[str], *, dry_run: bool = False) -> dict[str, Any]:
    host = urlsplit(base_url).netloc
    payload = {
        "host": host,
        "key": key,
        "keyLocation": f"{base_url.rstrip('/')}/{key}.txt",
        "urlList": urls,
    }
    if dry_run:
        return {"engine": "indexnow", "dry_run": True, "count": len(urls), "sample": urls[:5]}
    req = urllib.request.Request(
        "https://api.indexnow.org/indexnow",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json; charset=utf-8", "User-Agent": "RelayPricePush/1.0"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return {"engine": "indexnow", "ok": resp.status in (200, 202), "status": resp.status, "count": len(urls)}
    except urllib.error.HTTPError as e:
        return {"engine": "indexnow", "ok": False, "status": e.code, "body": e.read().decode("utf-8", "replace")[:200]}
    except Exception as e:  # noqa: BLE001
        return {"engine": "indexnow", "ok": False, "error": f"{type(e).__name__}: {e}"}


def push_baidu(
    base_url: str,
    token: str,
    urls: list[str],
    *,
    dry_run: bool = False,
    auto_downsize: bool = False,
) -> dict[str, Any]:
    site = normalize_site(base_url)
    if dry_run:
        return {
            "engine": "baidu",
            "ok": True,
            "dry_run": True,
            "site": site,
            "endpoint": f"{BAIDU_PUSH_API_BASE}?site={site}&token=***",
            "count": len(urls),
            "sample": urls[:5],
            "urls": urls,
        }
    res = push_to_baidu(site, token, urls, auto_downsize=auto_downsize)
    return redact_secrets({"engine": "baidu", **res}, token)


def _run_baidu_delegated(
    base_url: str,
    *,
    token: str,
    limit: int,
    rotate_daily: bool,
    target_date_str: str | None,
    offset: int | None,
    sitemap_file: str | None,
    dry_run: bool,
) -> dict[str, Any]:
    site = normalize_site(base_url)
    target_date = parse_utc_date(target_date_str)
    resolved_sitemap = sitemap_file
    if resolved_sitemap is None and (DIST / "sitemap.xml").is_file():
        resolved_sitemap = str(DIST / "sitemap.xml")

    sitemap_urls, source, warning = load_sitemap_urls(site, sitemap_file=resolved_sitemap)
    effective_offset = offset if offset is not None else (None if rotate_daily else 0)
    batch = build_rotating_url_batch(
        site,
        sitemap_urls,
        limit=limit,
        target_date=target_date,
        offset=effective_offset,
    )
    urls = batch["urls"]

    meta: dict[str, Any] = {
        "sitemap_source": source,
        "rotate_daily": bool(rotate_daily),
        "date": batch["date"],
        "day_index": batch["day_index"],
        "pool_size": batch["pool_size"],
        "start_offset": batch["start_offset"],
        "next_offset": batch["next_offset"],
        "wrapped": batch["wrapped"],
    }
    if warning:
        meta["sitemap_warning"] = warning

    if dry_run:
        res = push_baidu(site, token, urls, dry_run=True, auto_downsize=bool(rotate_daily))
        res.update(meta)
        return redact_secrets(res, token)

    tok = (token or "").strip()
    if not tok:
        return {"engine": "baidu", "skipped": True, "reason": "BAIDU_PUSH_TOKEN not configured", **meta}
    if not urls:
        return {"engine": "baidu", "skipped": True, "reason": "no URLs available to push", **meta}

    res = push_baidu(site, tok, urls, dry_run=False, auto_downsize=bool(rotate_daily))
    res.update(meta)
    res["urls"] = urls
    return redact_secrets(res, tok)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Push high-priority URLs to IndexNow (Bing/cn.bing.com) & Baidu")
    ap.add_argument("--indexnow", action="store_true")
    ap.add_argument("--baidu", action="store_true")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--baidu-token", default=os.environ.get("BAIDU_PUSH_TOKEN", ""))
    ap.add_argument(
        "--baidu-limit",
        type=int,
        default=None,
        help=f"Max URLs per Baidu push (default: {BAIDU_DEFAULT_DAILY_QUOTA})",
    )
    ap.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Deprecated alias for --baidu-limit",
    )
    ap.add_argument(
        "--rotate-daily",
        action="store_true",
        help="Use deterministic daily rotation for Baidu URL pushes",
    )
    ap.add_argument(
        "--date",
        default=None,
        help="Override UTC date (YYYY-MM-DD) for deterministic Baidu rotation",
    )
    ap.add_argument(
        "--offset",
        type=int,
        default=None,
        help="Override starting pool offset for Baidu rotation",
    )
    ap.add_argument(
        "--sitemap-file",
        default=None,
        help="Optional sitemap.xml path override for Baidu push delegation",
    )
    ap.add_argument("--indexnow-limit", type=int, default=500)
    ap.add_argument("--dry-run", action="store_true")
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass

    args = parse_args(argv)
    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    base_url = cfg["base_url"].rstrip("/")
    baidu_limit = (
        args.baidu_limit
        if args.baidu_limit is not None
        else (args.limit if args.limit is not None else BAIDU_DEFAULT_DAILY_QUOTA)
    )
    token = (args.baidu_token or "").strip()

    results: list[dict[str, Any]] = []
    if args.indexnow or args.all:
        key = str(cfg.get("indexnow_key") or "").strip()
        urls = select_priority_urls(DIST / "sitemap.xml", limit=args.indexnow_limit)
        if key and urls:
            results.append(push_indexnow(base_url, key, urls, dry_run=args.dry_run))
        else:
            results.append({"engine": "indexnow", "skipped": True, "reason": "missing indexnow_key or sitemap.xml"})
    if args.baidu or args.all:
        results.append(
            _run_baidu_delegated(
                base_url,
                token=token,
                limit=baidu_limit,
                rotate_daily=bool(args.rotate_daily),
                target_date_str=args.date,
                offset=args.offset,
                sitemap_file=args.sitemap_file,
                dry_run=bool(args.dry_run),
            )
        )

    print(json.dumps(redact_secrets(results, token), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
