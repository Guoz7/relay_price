"""Daily Baidu Search Resource Platform (普通收录 API) URL push utility.

Pushes priority hub URLs plus `/model/<slug>` and other pages from `sitemap.xml`
(or `--sitemap-file`) to Baidu's ordinary inclusion endpoint:
  http://data.zz.baidu.com/urls?site=<site>&token=<token>

Supports deterministic daily rotation (`--rotate-daily`) to stay within Baidu's
10 URLs/day quota for new/unfiled sites while covering the full URL pool over time.

Usage:
  py -3.12 -B tools/push_baidu_seo.py --rotate-daily --limit 10 --dry-run
  py -3.12 -B tools/push_baidu_seo.py --rotate-daily --date 2026-12-24 --limit 10 --dry-run
  py -3.12 -B tools/push_baidu_seo.py --sitemap-file dist/sitemap.xml --dry-run
  BAIDU_PUSH_TOKEN=xxx py -3.12 -B tools/push_baidu_seo.py --rotate-daily --limit 10
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_SITE = "https://agentied.work"
DEFAULT_LIMIT = 100
BAIDU_DEFAULT_DAILY_QUOTA = 10
BAIDU_PUSH_API_BASE = "http://data.zz.baidu.com/urls"
ROTATION_EPOCH = date(2026, 12, 23)

_TOKEN_QUERY_RE = re.compile(r"(token=)([^&\s\"'<>]+)", re.IGNORECASE)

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


def redact_secrets(value: Any, token: str = "") -> Any:
    """Recursively mask any Baidu token (raw, URL-encoded, or token=... query param) with `***`."""
    if isinstance(value, str):
        masked = _TOKEN_QUERY_RE.sub(r"\1***", value)
        tok = (token or "").strip()
        if tok:
            masked = masked.replace(tok, "***")
            quoted = urllib.parse.quote(tok, safe="")
            if quoted and quoted != tok:
                masked = masked.replace(quoted, "***")
        return masked
    if isinstance(value, list):
        return [redact_secrets(item, token) for item in value]
    if isinstance(value, tuple):
        return [redact_secrets(item, token) for item in value]
    if isinstance(value, dict):
        return {k: redact_secrets(v, token) for k, v in value.items()}
    return value


def normalize_site(raw_site: str) -> str:
    site = raw_site.strip().rstrip("/")
    parsed = urllib.parse.urlsplit(site)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"Invalid --site URL: {raw_site!r}")
    return f"{parsed.scheme}://{parsed.netloc}"


def parse_utc_date(raw_date: str | None) -> date:
    """Parse YYYY-MM-DD into a `date`, defaulting to current UTC date."""
    if not raw_date:
        return datetime.now(timezone.utc).date()
    try:
        return date.fromisoformat(raw_date.strip())
    except ValueError as exc:
        raise ValueError(f"Invalid --date value {raw_date!r}; expected YYYY-MM-DD") from exc


def parse_sitemap_xml(xml_text: str, site: str) -> list[str]:
    """Extract same-site URLs from sitemap XML, preserving priority DESC then document order."""
    root = ET.fromstring(xml_text)
    entries: list[tuple[float, int, str]] = []
    idx = 0
    site_parsed = urllib.parse.urlsplit(site)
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
        if parsed.scheme != site_parsed.scheme or parsed.netloc.lower() != site_parsed.netloc.lower():
            continue
        try:
            prio = float(prio_raw)
        except ValueError:
            prio = 0.5
        entries.append((prio, idx, loc))
        idx += 1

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


def build_url_pool(site: str, sitemap_urls: list[str]) -> list[str]:
    """Assemble full deduplicated URL pool: core hub pages, then `/model/<slug>`, then other sitemap pages."""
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
    for raw_url in sitemap_urls:
        url = raw_url.strip()
        if not url:
            continue
        if url.startswith(model_prefix):
            model_urls.append(url)
        else:
            other_urls.append(url)

    for url in model_urls:
        add(url)
    for url in other_urls:
        add(url)

    return ordered


def build_push_url_list(site: str, sitemap_urls: list[str], limit: int) -> list[str]:
    """Assemble deduplicated URL list sliced from index 0 up to `limit`."""
    return build_url_pool(site, sitemap_urls)[: max(1, limit)]


def build_rotating_url_batch(
    site: str,
    sitemap_urls: list[str],
    limit: int,
    *,
    target_date: date | None = None,
    offset: int | None = None,
) -> dict[str, Any]:
    """Select a deterministic rotating slice over the full deduplicated URL pool.

    Day 0 (`2026-12-23`) selects slice `[0 : limit]`.
    Day `k` selects slice `[(k * limit) % N : ...]` wrapping cleanly around `N`
    with zero duplicates within a batch (if `N <= limit`, returns all `N` URLs).
    """
    if limit < 1:
        raise ValueError("limit must be >= 1")

    d = target_date or datetime.now(timezone.utc).date()
    day_index = (d - ROTATION_EPOCH).days
    pool = build_url_pool(site, sitemap_urls)
    pool_size = len(pool)

    if pool_size == 0:
        return {
            "urls": [],
            "pool_size": 0,
            "start_offset": 0,
            "next_offset": 0,
            "day_index": day_index,
            "date": d.isoformat(),
            "wrapped": False,
        }

    if pool_size <= limit and offset is None:
        return {
            "urls": list(pool),
            "pool_size": pool_size,
            "start_offset": 0,
            "next_offset": 0,
            "day_index": day_index,
            "date": d.isoformat(),
            "wrapped": False,
        }

    start_offset = (offset % pool_size) if offset is not None else ((day_index * limit) % pool_size)
    count = min(limit, pool_size)
    batch = [pool[(start_offset + i) % pool_size] for i in range(count)]
    wrapped = (start_offset + count) > pool_size
    next_offset = (start_offset + count) % pool_size
    return {
        "urls": batch,
        "pool_size": pool_size,
        "start_offset": start_offset,
        "next_offset": next_offset,
        "day_index": day_index,
        "date": d.isoformat(),
        "wrapped": wrapped,
    }


def load_push_state(state_file: Path) -> dict[str, Any] | None:
    """Load persisted local push state JSON if present and valid."""
    if not state_file.is_file():
        return None
    try:
        raw = json.loads(state_file.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None
    return raw if isinstance(raw, dict) else None


def save_push_state(state_file: Path, state: dict[str, Any]) -> None:
    """Atomically persist local push state JSON."""
    state_file.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(state, ensure_ascii=False, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=".baidu-state-", suffix=".tmp", dir=str(state_file.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
        os.replace(tmp_name, state_file)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _is_over_quota(status: int | None, error_msg: Any, raw_body: str) -> bool:
    if status != 400:
        return False
    combined = f"{error_msg or ''} {raw_body or ''}".lower()
    return "over quota" in combined or "over_quota" in combined


def _apply_over_quota_fields(
    result: dict[str, Any],
    *,
    submitted_count: int,
    auto_downsize: bool,
) -> dict[str, Any]:
    result["over_quota"] = True
    if submitted_count > BAIDU_DEFAULT_DAILY_QUOTA:
        if auto_downsize:
            result["recommended_limit"] = BAIDU_DEFAULT_DAILY_QUOTA
            result["auto_downsize_triggered"] = True
        result["hint"] = (
            f"Baidu returned HTTP 400 over quota for {submitted_count} URLs (no retries sent). "
            f"New/unfiled sites typically have a {BAIDU_DEFAULT_DAILY_QUOTA} URLs/day quota; "
            f"use --limit {BAIDU_DEFAULT_DAILY_QUOTA} --rotate-daily on the next daily run."
        )
    else:
        result["hint"] = (
            f"Baidu daily push quota is already exhausted for today (submitted={submitted_count}, no retries sent). "
            "Wait until the next daily quota reset before pushing again."
        )
    return result


def push_to_baidu(
    site: str,
    token: str,
    urls: list[str],
    *,
    timeout: float = 20.0,
    auto_downsize: bool = False,
) -> dict[str, Any]:
    """Submit URLs to Baidu's ordinary inclusion API and normalize the JSON response.

    Never retries on HTTP 400 `over quota`; masks tokens in all returned strings.
    """
    endpoint = (
        f"{BAIDU_PUSH_API_BASE}"
        f"?site={urllib.parse.quote(site, safe=':/')}"
        f"&token={urllib.parse.quote(token, safe='')}"
    )
    masked_endpoint = f"{BAIDU_PUSH_API_BASE}?site={site}&token=***"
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
        error_msg = parsed_err.get("message") if isinstance(parsed_err, dict) else raw_body[:300]
        result: dict[str, Any] = {
            "ok": False,
            "status": err.code,
            "endpoint": masked_endpoint,
            "submitted": len(urls),
            "remain": parsed_err.get("remain") if isinstance(parsed_err, dict) else None,
            "success": parsed_err.get("success", 0) if isinstance(parsed_err, dict) else 0,
            "not_same_site": parsed_err.get("not_same_site", []) if isinstance(parsed_err, dict) else [],
            "not_valid": parsed_err.get("not_valid", []) if isinstance(parsed_err, dict) else [],
            "error": error_msg,
        }
        if _is_over_quota(err.code, error_msg, raw_body):
            _apply_over_quota_fields(result, submitted_count=len(urls), auto_downsize=auto_downsize)
        return redact_secrets(result, token)
    except Exception as exc:  # noqa: BLE001
        result = {
            "ok": False,
            "status": None,
            "endpoint": masked_endpoint,
            "submitted": len(urls),
            "remain": None,
            "success": 0,
            "not_same_site": [],
            "not_valid": [],
            "error": f"{type(exc).__name__}: {exc}",
        }
        return redact_secrets(result, token)

    try:
        parsed = json.loads(raw_body)
    except ValueError:
        result = {
            "ok": False,
            "status": status,
            "endpoint": masked_endpoint,
            "submitted": len(urls),
            "remain": None,
            "success": 0,
            "not_same_site": [],
            "not_valid": [],
            "error": f"Non-JSON response: {raw_body[:300]}",
        }
        return redact_secrets(result, token)

    if not isinstance(parsed, dict):
        parsed = {"raw": parsed}

    has_error = "error" in parsed
    result = {
        "ok": status == 200 and not has_error,
        "status": status,
        "endpoint": masked_endpoint,
        "submitted": len(urls),
        "remain": parsed.get("remain"),
        "success": parsed.get("success", 0),
        "not_same_site": parsed.get("not_same_site", []),
        "not_valid": parsed.get("not_valid", []),
        **({"error": parsed.get("message") or parsed.get("error")} if has_error else {}),
    }
    if _is_over_quota(status, result.get("error"), raw_body):
        _apply_over_quota_fields(result, submitted_count=len(urls), auto_downsize=auto_downsize)
    return redact_secrets(result, token)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Push priority or daily-rotating URLs to Baidu Search Resource Platform (ordinary inclusion API)."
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
        help=f"Maximum number of URLs to submit (default: {DEFAULT_LIMIT}; use 10 for Baidu new-site daily quota)",
    )
    parser.add_argument(
        "--rotate-daily",
        action="store_true",
        help="Deterministically rotate through the full URL pool by UTC date since 2026-12-23",
    )
    parser.add_argument(
        "--date",
        default=None,
        help="Override UTC date (YYYY-MM-DD) for deterministic daily rotation testing",
    )
    parser.add_argument(
        "--offset",
        type=int,
        default=None,
        help="Override starting pool offset explicitly (wraps modulo pool size)",
    )
    parser.add_argument(
        "--state-file",
        default=None,
        help="Optional JSON state file to persist local offset progression (updated only on real push success)",
    )
    parser.add_argument(
        "--auto-downsize",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="Enable smart quota resilience hints on HTTP 400 over quota (default: ON when --rotate-daily is set)",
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


def _emit_json(payload: dict[str, Any], token: str = "") -> None:
    safe_payload = redact_secrets(payload, token)
    print(json.dumps(safe_payload, ensure_ascii=False, indent=2))


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass

    args = parse_args(argv)
    token_for_redaction = (args.token or "").strip()

    if args.limit < 1:
        _emit_json({"ok": False, "error": "--limit must be >= 1"}, token_for_redaction)
        return 2

    try:
        site = normalize_site(args.site)
    except ValueError as exc:
        _emit_json({"ok": False, "error": str(exc)}, token_for_redaction)
        return 2

    try:
        target_date = parse_utc_date(args.date)
    except ValueError as exc:
        _emit_json({"ok": False, "error": str(exc)}, token_for_redaction)
        return 2

    try:
        sitemap_urls, source, warning = load_sitemap_urls(
            site,
            sitemap_file=args.sitemap_file,
            timeout=args.timeout,
        )
    except Exception as exc:  # noqa: BLE001
        _emit_json(
            {"ok": False, "error": f"Failed to load sitemap: {type(exc).__name__}: {exc}"},
            token_for_redaction,
        )
        return 2

    state_path = Path(args.state_file) if args.state_file else None
    existing_state = load_push_state(state_path) if state_path is not None else None

    effective_offset: int | None
    if args.offset is not None:
        effective_offset = args.offset
    elif (
        existing_state is not None
        and isinstance(existing_state.get("next_offset"), int)
        and not isinstance(existing_state.get("next_offset"), bool)
    ):
        effective_offset = existing_state["next_offset"]
    elif args.rotate_daily:
        effective_offset = None
    else:
        effective_offset = 0

    auto_downsize = args.auto_downsize if args.auto_downsize is not None else bool(args.rotate_daily)
    batch = build_rotating_url_batch(
        site,
        sitemap_urls,
        limit=args.limit,
        target_date=target_date,
        offset=effective_offset,
    )
    urls = batch["urls"]

    if args.dry_run:
        out: dict[str, Any] = {
            "ok": True,
            "dry_run": True,
            "site": site,
            "endpoint": f"{BAIDU_PUSH_API_BASE}?site={site}&token=***",
            "sitemap_source": source,
            "rotate_daily": bool(args.rotate_daily),
            "date": batch["date"],
            "day_index": batch["day_index"],
            "pool_size": batch["pool_size"],
            "start_offset": batch["start_offset"],
            "next_offset": batch["next_offset"],
            "wrapped": batch["wrapped"],
            "auto_downsize": auto_downsize,
            "count": len(urls),
            "urls": urls,
        }
        if state_path is not None:
            out["state_file"] = str(state_path)
            out["state_updated"] = False
        if warning:
            out["sitemap_warning"] = warning
        _emit_json(out, token_for_redaction)
        return 0

    token = token_for_redaction
    if not token:
        _emit_json(
            {
                "ok": False,
                "error": "missing_baidu_push_token",
                "message": "Set BAIDU_PUSH_TOKEN environment variable or pass --token.",
            },
            token_for_redaction,
        )
        return 2

    result = push_to_baidu(site, token, urls, timeout=args.timeout, auto_downsize=auto_downsize)
    result["dry_run"] = False
    result["site"] = site
    result["sitemap_source"] = source
    result["rotate_daily"] = bool(args.rotate_daily)
    result["date"] = batch["date"]
    result["day_index"] = batch["day_index"]
    result["pool_size"] = batch["pool_size"]
    result["start_offset"] = batch["start_offset"]
    result["next_offset"] = batch["next_offset"]
    result["wrapped"] = batch["wrapped"]
    result["auto_downsize"] = auto_downsize
    result["urls"] = urls
    if warning:
        result["sitemap_warning"] = warning

    if state_path is not None:
        pushed_success = int(result.get("success") or 0)
        state_updated = False
        if result.get("ok") is True and pushed_success > 0:
            new_state = {
                "last_date": batch["date"],
                "next_offset": batch["next_offset"],
                "last_pushed_count": pushed_success,
                "last_remain": result.get("remain"),
                "last_urls": urls,
            }
            save_push_state(state_path, new_state)
            state_updated = True
        result["state_file"] = str(state_path)
        result["state_updated"] = state_updated

    _emit_json(result, token)
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
