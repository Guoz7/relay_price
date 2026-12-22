"""Daily Baidu Search Resource Platform (普通收录 API) URL push utility.

Pushes priority hub URLs plus top `/model/<slug>` URLs from `sitemap.xml`
(or `--sitemap-file`) to Baidu's ordinary inclusion endpoint:
  http://data.zz.baidu.com/urls?site=<site>&token=<token>

Usage:
  py -3.12 -B tools/push_baidu_seo.py --dry-run
  py -3.12 -B tools/push_baidu_seo.py --sitemap-file dist/sitemap.xml --dry-run
  BAIDU_PUSH_TOKEN=xxx py -3.12 -B tools/push_baidu_seo.py --limit 100
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

DEFAULT_SITE = "https://agentied.work"
DEFAULT_LIMIT = 100
BAIDU_PUSH_API_BASE = "http://data.zz.baidu.com/urls"

PRIORITY_PATHS: tuple[str, ...] = (
    "/",
    "/stations",
    "/models",
    "/free",
    "/compare",
    "/verify",
    "/community",
    "/trust",
    "/changes",
    "/about",
)

FALLBACK_TOP_MODEL_SLUGS: tuple[str, ...] = (
    "deepseek-v4.1-flash",
    "claude-sonnet-5-5",
    "claude-opus-5-5",
    "claude-haiku-5-5",
    "claude-fable-5-2",
    "gpt-6-astra",
    "gpt-6.1-sol",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-5.4",
    "gpt-4o-mini",
    "gemini-4-carbon",
    "gemini-4-hydrogen",
    "gemini-4-neon",
    "gemini-2.5-pro",
    "glm-5.3",
    "kimi-k3",
    "minimax-m3",
    "qwen-3-max",
    "deepseek-v4-pro",
)


def normalize_site(raw_site: str) -> str:
    site = raw_site.strip().rstrip("/")
    parsed = urllib.parse.urlsplit(site)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"Invalid --site URL: {raw_site!r}")
    return f"{parsed.scheme}://{parsed.netloc}"


def parse_sitemap_xml(xml_text: str, site: str) -> list[str]:
    """Extract same-site URLs from sitemap XML, preserving `<model>` priority ordering."""
    root = ET.fromstring(xml_text)
    entries: list[tuple[float, int, str]] = []
    idx = 0
    for elem in root.iter():
        if not elem.tag.endswith("url"):
            continue
        loc = ""
        prio_raw = "0.5"
        for child in elem:
            if child.tag.endswith("loc") and child.text:
                loc = child.text.strip()
            elif child.tag.endswith("priority") and child.text:
                prio_raw = child.text.strip()
        if not loc:
            continue
        parsed = urllib.parse.urlsplit(loc)
        site_parsed = urllib.parse.urlsplit(site)
        if parsed.scheme != site_parsed.scheme or parsed.netloc.lower() != site_parsed.netloc.lower():
            continue
        try:
            prio = float(prio_raw)
        except ValueError:
            prio = 0.5
        entries.append((prio, idx, loc))
        idx += 1

    # Model URLs prioritized by sitemap priority DESC then original sitemap order
    entries.sort(key=lambda item: (-item[0], item[1]))
    return [loc for _, _, loc in entries]


def load_sitemap_urls(
    site: str,
    *,
    sitemap_file: str | None = None,
    timeout: float = 12.0,
) -> tuple[list[str], str, str | None]:
    """Return (urls, source_label, warning_or_none)."""
    if sitemap_file:
        p = Path(sitemap_file)
        if not p.is_file():
            raise FileNotFoundError(f"Sitemap file not found: {p}")
        xml_text = p.read_text(encoding="utf-8")
        return parse_sitemap_xml(xml_text, site), f"file:{p}", None

    sitemap_url = f"{site}/sitemap.xml"
    req = urllib.request.Request(
        sitemap_url,
        headers={
            "User-Agent": "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)",
            "Accept": "application/xml,text/xml;q=0.9,*/*;q=0.8",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            xml_text = resp.read().decode("utf-8", "replace")
        urls = parse_sitemap_xml(xml_text, site)
        if urls:
            return urls, f"remote:{sitemap_url}", None
        warning = "Remote sitemap.xml contained zero matching URLs; using built-in model slugs"
    except Exception as exc:  # noqa: BLE001
        warning = f"Failed to fetch {sitemap_url} ({type(exc).__name__}: {exc}); using fallback"

    # Optional local fallback if dist/sitemap.xml exists in repository
    repo_sitemap = Path(__file__).resolve().parent.parent / "dist" / "sitemap.xml"
    if repo_sitemap.is_file():
        try:
            local_urls = parse_sitemap_xml(repo_sitemap.read_text(encoding="utf-8"), site)
            if local_urls:
                return local_urls, f"local_fallback:{repo_sitemap}", warning
        except Exception:  # noqa: BLE001
            pass

    fallback_urls = [
        f"{site}/model/{urllib.parse.quote(slug, safe='')}"
        for slug in FALLBACK_TOP_MODEL_SLUGS
    ]
    return fallback_urls, "builtin_top_models_fallback", warning


def build_push_url_list(site: str, sitemap_urls: list[str], limit: int) -> list[str]:
    """Assemble deduplicated URL list: core hub pages first, then top `/model/<slug>`, then other sitemap pages."""
    ordered: list[str] = []
    seen: set[str] = set()

    def add(url: str) -> None:
        clean = url.strip()
        if not clean or clean in seen:
            return
        seen.add(clean)
        ordered.append(clean)

    for path in PRIORITY_PATHS:
        add(f"{site}{path}")

    model_urls: list[str] = []
    other_urls: list[str] = []
    model_prefix = f"{site}/model/"
    for url in sitemap_urls:
        if url.startswith(model_prefix):
            model_urls.append(url)
        else:
            other_urls.append(url)

    for url in model_urls:
        add(url)
    for url in other_urls:
        add(url)

    return ordered[: max(1, limit)]


def push_to_baidu(site: str, token: str, urls: list[str], *, timeout: float = 20.0) -> dict[str, Any]:
    """Submit URLs to Baidu's ordinary inclusion API and normalize the JSON response."""
    endpoint = (
        f"{BAIDU_PUSH_API_BASE}"
        f"?site={urllib.parse.quote(site, safe=':/')}"
        f"&token={urllib.parse.quote(token, safe='')}"
    )
    payload = ("\n".join(urls) + "\n").encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=payload,
        headers={
            "Content-Type": "text/plain",
            "User-Agent": "RelayPriceBaiduPush/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw_body = resp.read().decode("utf-8", "replace")
            status = resp.status
    except urllib.error.HTTPError as err:
        raw_body = err.read().decode("utf-8", "replace")
        try:
            parsed_err = json.loads(raw_body)
        except ValueError:
            parsed_err = {"raw": raw_body[:300]}
        return {
            "ok": False,
            "status": err.code,
            "submitted": len(urls),
            "remain": parsed_err.get("remain") if isinstance(parsed_err, dict) else None,
            "success": parsed_err.get("success", 0) if isinstance(parsed_err, dict) else 0,
            "not_same_site": parsed_err.get("not_same_site", []) if isinstance(parsed_err, dict) else [],
            "not_valid": parsed_err.get("not_valid", []) if isinstance(parsed_err, dict) else [],
            "error": parsed_err.get("message") if isinstance(parsed_err, dict) else raw_body[:300],
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "ok": False,
            "status": None,
            "submitted": len(urls),
            "remain": None,
            "success": 0,
            "not_same_site": [],
            "not_valid": [],
            "error": f"{type(exc).__name__}: {exc}",
        }

    try:
        parsed = json.loads(raw_body)
    except ValueError:
        return {
            "ok": False,
            "status": status,
            "submitted": len(urls),
            "remain": None,
            "success": 0,
            "not_same_site": [],
            "not_valid": [],
            "error": f"Non-JSON response: {raw_body[:300]}",
        }

    if not isinstance(parsed, dict):
        parsed = {"raw": parsed}

    return {
        "ok": status == 200 and "error" not in parsed,
        "status": status,
        "submitted": len(urls),
        "remain": parsed.get("remain"),
        "success": parsed.get("success", 0),
        "not_same_site": parsed.get("not_same_site", []),
        "not_valid": parsed.get("not_valid", []),
        **({"error": parsed.get("message") or parsed.get("error")} if "error" in parsed else {}),
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Push priority URLs to Baidu Search Resource Platform (ordinary inclusion API)."
    )
    parser.add_argument(
        "--site",
        default=DEFAULT_SITE,
        help=f"Verified site origin in Baidu Search Resource Platform (default: {DEFAULT_SITE})",
    )
    parser.add_argument(
        "--token",
        default=os.environ.get("BAIDU_PUSH_TOKEN", ""),
        help="Baidu push API token (defaults to BAIDU_PUSH_TOKEN env var)",
    )
    parser.add_argument(
        "--sitemap-file",
        default=None,
        help="Optional local sitemap.xml file path instead of fetching <site>/sitemap.xml",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=DEFAULT_LIMIT,
        help=f"Maximum number of URLs to submit (default: {DEFAULT_LIMIT})",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=15.0,
        help="HTTP timeout in seconds (default: 15)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print selected URLs as JSON without sending requests to Baidu",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass

    args = parse_args(argv)
    if args.limit < 1:
        print(json.dumps({"ok": False, "error": "--limit must be >= 1"}, ensure_ascii=False, indent=2))
        return 2

    try:
        site = normalize_site(args.site)
    except ValueError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        return 2

    try:
        sitemap_urls, source, warning = load_sitemap_urls(
            site,
            sitemap_file=args.sitemap_file,
            timeout=args.timeout,
        )
    except Exception as exc:  # noqa: BLE001
        print(
            json.dumps(
                {"ok": False, "error": f"Failed to load sitemap: {type(exc).__name__}: {exc}"},
                ensure_ascii=False,
                indent=2,
            )
        )
        return 2

    urls = build_push_url_list(site, sitemap_urls, limit=args.limit)

    if args.dry_run:
        out: dict[str, Any] = {
            "ok": True,
            "dry_run": True,
            "site": site,
            "endpoint": f"{BAIDU_PUSH_API_BASE}?site={site}&token=***",
            "sitemap_source": source,
            "count": len(urls),
            "urls": urls,
        }
        if warning:
            out["sitemap_warning"] = warning
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0

    token = (args.token or "").strip()
    if not token:
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": "missing_baidu_push_token",
                    "message": "Set BAIDU_PUSH_TOKEN environment variable or pass --token.",
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 2

    result = push_to_baidu(site, token, urls, timeout=args.timeout)
    result["site"] = site
    result["sitemap_source"] = source
    if warning:
        result["sitemap_warning"] = warning
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
