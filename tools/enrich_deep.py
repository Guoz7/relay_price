"""Deep public data enricher for RelayPrice stations (stdlib only, read-only public GETs).

Enriches active priced & verified gateway stations with rich buyer-grade public telemetry:
  1. Public `/api/notice` & `/api/about` sanitized plain-text excerpts + promo/policy tags
     (refund policy, check-in perks, Claude Code / Codex mentions, contact/group hints).
  2. Sub2API `/api/v1/settings/public` deep metadata (site_name, registration, announcement,
     contact/docs, payment hints) for the 3,000+ Sub2API relays.
  3. Persists cleanly to `data/deep-enrichment.json` (incremental & resumable; merges with
     existing `data/station-contacts.json`, `data/intel.json`, `data/ops/owner-clusters.csv`,
     and `data/raw/*.json.gz` during `tools/ingest_d1.py`).

Usage:
  py -3.12 tools/enrich_deep.py --workers 96 --timeout 4.5 --deadline 240 --max-stations 3500
"""
from __future__ import annotations

import argparse
import gzip
import html
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import refresh as R  # noqa: E402

OUT_PATH = DATA / "deep-enrichment.json"

_TAG_RE = re.compile(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>", re.I | re.S)
_HTML_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")
_SECRET_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{12,}\b")

PROMO_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("支持签到", re.compile(r"签到|check[- ]?in|每日领", re.I)),
    ("送体验金", re.compile(r"注册送|新人送|体验金|免费额度|赠送\s*[\$¥]?\d", re.I)),
    ("支持退款", re.compile(r"支持退款|可退|随时退|无理由退|refund", re.I)),
    ("不退款", re.compile(r"不支持退款|不予退款|售出不退|概不退", re.I)),
    ("邀请返佣", re.compile(r"邀请奖励|邀请返佣|推广返利|aff", re.I)),
    ("支持支付宝", re.compile(r"支付宝|alipay", re.I)),
    ("支持微信", re.compile(r"微信支付|wechat\s*pay|wxpay", re.I)),
    ("支持USDT", re.compile(r"\busdt\b|trc20|erc20|加密货币", re.I)),
    ("支持发卡", re.compile(r"发卡|卡密|兑换码|cdk|闲鱼|淘宝", re.I)),
    ("Claude Code", re.compile(r"claude\s*code|anthropic\s*原生|cc\s*专属", re.I)),
    ("Codex", re.compile(r"\bcodex\b|responses\s*接口", re.I)),
    ("支持发票", re.compile(r"开票|发票|对公|企业签约", re.I)),
)


def _clean_text(raw: Any, limit: int = 280) -> str:
    if not isinstance(raw, str) or not raw.strip():
        return ""
    s = _TAG_RE.sub(" ", raw)
    s = _HTML_RE.sub(" ", s)
    s = html.unescape(s)
    s = _SECRET_RE.sub("[redacted]", s)
    s = _WS_RE.sub(" ", s).strip()
    # Strip markdown image/link noise while keeping readable text
    s = re.sub(r"!\[[^\]]*\]\([^)]+\)", "", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = _WS_RE.sub(" ", s).strip()
    return s[:limit]


def _extract_tags(text: str) -> list[str]:
    if not text:
        return []
    found = [label for label, rx in PROMO_PATTERNS if rx.search(text)]
    if "不退款" in found and "支持退款" in found:
        found.remove("支持退款")
    return found[:8]


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def _fetch_json_body(url: str, ua: str, timeout: float) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=R._SSL_CTX) as r:
            if r.status != 200:
                return None
            raw = r.read(160_000).decode("utf-8", "replace")
            return json.loads(raw)
    except Exception:  # noqa: BLE001
        return None


def enrich_one(dom: str, origin: str, system: str, ua: str, timeout: float) -> dict[str, Any] | None:
    origin = origin.rstrip("/")
    out: dict[str, Any] = {"enriched_at": R.now_iso(), "system": system}
    combined_txt = []

    if system == "sub2api":
        doc = _fetch_json_body(f"{origin}/api/v1/settings/public", ua, timeout)
        d = (doc.get("data") if isinstance(doc, dict) else None) if doc else None
        if not isinstance(d, dict):
            return None
        for k in ("site_name", "site_subtitle", "contact_info", "doc_url", "registration_enabled", "email_verify_enabled", "linuxdo_oauth_enabled", "turnstile_enabled", "purchase_subscription_enabled"):
            if k in d and d[k] not in (None, ""):
                out[k] = d[k] if not isinstance(d[k], str) else _clean_text(d[k], 160)
        ann = _clean_text(d.get("announcement") or d.get("home_content") or d.get("site_subtitle") or "", 280)
        if ann:
            out["notice_excerpt"] = ann
            combined_txt.append(ann)
        if out.get("contact_info"):
            combined_txt.append(str(out["contact_info"]))
    else:
        n_doc = _fetch_json_body(f"{origin}/api/notice", ua, timeout)
        notice_raw = n_doc.get("data") if isinstance(n_doc, dict) else None
        notice_txt = _clean_text(notice_raw, 280)
        if notice_txt:
            out["notice_excerpt"] = notice_txt
            combined_txt.append(notice_txt)

        a_doc = _fetch_json_body(f"{origin}/api/about", ua, timeout)
        about_raw = a_doc.get("data") if isinstance(a_doc, dict) else None
        about_txt = _clean_text(about_raw, 240)
        if about_txt and about_txt != notice_txt:
            out["about_excerpt"] = about_txt
            combined_txt.append(about_txt)

        h_doc = _fetch_json_body(f"{origin}/api/home_page_content", ua, timeout)
        home_raw = h_doc.get("data") if isinstance(h_doc, dict) else None
        home_txt = _clean_text(home_raw, 720)
        if home_txt and home_txt not in (notice_txt, about_txt):
            out["home_excerpt"] = home_txt
            combined_txt.append(home_txt)

    tags = _extract_tags(" ".join(combined_txt))
    if tags:
        out["policy_tags"] = tags
    if len(out) <= 2:
        return None
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--workers", type=int, default=96)
    ap.add_argument("--timeout", type=float, default=4.5)
    ap.add_argument("--deadline", type=float, default=240.0)
    ap.add_argument("--max-stations", type=int, default=3500)
    ap.add_argument("--refresh-days", type=float, default=5.0)
    ap.add_argument("--domains-file", type=str, default="", help="Optional newline-separated target domains file (bypasses refresh-days cooldown)")
    args = ap.parse_args()

    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/2.0)"

    existing: dict[str, dict[str, Any]] = {}
    if OUT_PATH.exists():
        try:
            doc = json.loads(OUT_PATH.read_text(encoding="utf-8"))
            existing = doc.get("stations") if isinstance(doc, dict) and isinstance(doc.get("stations"), dict) else {}
        except Exception:  # noqa: BLE001
            existing = {}

    now_ts = time.time()
    cutoff_s = args.refresh_days * 86400.0
    jobs: list[tuple[str, str, str]] = []

    # 1. Prioritize active priced stations in data/raw/*.json.gz (use endpoints.json to avoid slow gzip reads!)
    endpoints = _load_json(R.ENDPOINTS, {})
    st_doc = _load_json(R.STATE, {})
    if args.domains_file:
        df_path = Path(args.domains_file)
        if df_path.is_file():
            seen_df: set[str] = set()
            for raw_line in df_path.read_text(encoding="utf-8").splitlines():
                dom = raw_line.strip().lower()
                if not dom or dom.startswith("#") or dom in seen_df:
                    continue
                seen_df.add(dom)
                sv = st_doc.get(dom) if isinstance(st_doc, dict) and isinstance(st_doc.get(dom), dict) else {}
                sys_name = str(sv.get("last_system") or "new-api")
                pu = str(endpoints.get(dom) or f"https://{dom}/api/pricing")
                sp = urllib.parse.urlsplit(pu)
                origin = f"{sp.scheme}://{sp.netloc}" if sp.netloc else f"https://{dom}"
                jobs.append((dom, origin, sys_name))
    else:
        for f in sorted(R.RAW.glob("*.json.gz")):
            dom = f.name[:-8]
            prev = existing.get(dom)
            if prev and prev.get("enriched_at"):
                try:
                    dt = R.parse_dt(prev["enriched_at"])
                    if dt and (now_ts - dt.timestamp()) < cutoff_s:
                        continue
                except Exception:  # noqa: BLE001
                    pass
            sv = st_doc.get(dom) if isinstance(st_doc, dict) and isinstance(st_doc.get(dom), dict) else {}
            sys_name = str(sv.get("last_system") or "new-api")
            pu = str(endpoints.get(dom) or f"https://{dom}/api/pricing")
            sp = urllib.parse.urlsplit(pu)
            origin = f"{sp.scheme}://{sp.netloc}" if sp.netloc else f"https://{dom}"
            jobs.append((dom, origin, sys_name))

        # 2. Also enrich Sub2API & New-API verified gateways in stations-state.json
        seen_j = {j[0] for j in jobs}
        if isinstance(st_doc, dict):
            for dom, sv in st_doc.items():
                if dom in seen_j or not isinstance(sv, dict) or not sv.get("last_gateway_ok"):
                    continue
                sys_name = str(sv.get("last_system") or "")
                if sys_name not in ("sub2api", "new-api"):
                    continue
                prev = existing.get(dom)
                if prev and prev.get("enriched_at"):
                    continue
                origin = str(sv.get("last_gateway_url") or f"https://{dom}").rstrip("/")
                jobs.append((dom, origin, sys_name))

    if args.max_stations > 0:
        jobs = jobs[: args.max_stations]
    print(f"[enrich_deep] existing={len(existing)} todo={len(jobs)} workers={args.workers}", flush=True)

    t0 = time.time()
    ok_cnt = 0
    done_cnt = 0
    batch_size = max(args.workers * 4, 300)
    for off in range(0, len(jobs), batch_size):
        rem = args.deadline - (time.time() - t0)
        if rem <= 5:
            print(f"[enrich_deep] hit deadline ({args.deadline}s), stopping cleanly.", flush=True)
            break
        batch = jobs[off : off + batch_size]
        with R.nowait_pool(args.workers) as pool:
            futs = {pool.submit(enrich_one, d, orig, sysn, ua, args.timeout): d for d, orig, sysn in batch}
            for fut in R.safe_completed(futs, min(rem, 90.0)):
                d = futs[fut]
                done_cnt += 1
                try:
                    res = fut.result()
                except Exception:  # noqa: BLE001
                    res = None
                if res:
                    existing[d] = res
                    ok_cnt += 1
        OUT_PATH.write_text(
            json.dumps({"updated_at": R.now_iso(), "count": len(existing), "stations": existing}, ensure_ascii=False),
            encoding="utf-8",
        )
        print(f"  [enrich_deep +{time.time()-t0:.0f}s] {done_cnt}/{len(jobs)} enriched={ok_cnt} total={len(existing)}", flush=True)

    OUT_PATH.write_text(
        json.dumps({"updated_at": R.now_iso(), "count": len(existing), "stations": existing}, ensure_ascii=False),
        encoding="utf-8",
    )
    print(json.dumps({"updated_at": R.now_iso(), "elapsed_s": round(time.time() - t0, 1), "processed": done_cnt, "newly_enriched": ok_cnt, "total_enriched": len(existing)}, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
