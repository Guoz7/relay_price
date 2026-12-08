"""TLD-Sliced & Date-Sliced urlscan.io Gold Harvester (stdlib only).

Bypasses urlscan's per-query ~1,000-result window legitimately via clean TLD slices
(`page.domain:*.top`, `*.cc`, `*.vip`, `*.xyz`, `*.cn`, `*.ai`, `*.com`, `*.net`, `*.org`,
`*.io`, `*.dev`, `*.site`, `*.online`, `*.cloud`, `*.icu`, `*.pro`, `*.me`, `*.shop`, `*.fun`,
`*.dpdns.org`, `*.qzz.io`, `*.cc.cd`, `*.us.kg`, `*.de5.net`) across exact AI relay fingerprints:
  - `filename:"api/v1/settings/public"` (Sub2API)
  - `filename:"api/pricing"` (New-API / One-API / One-Hub / Veloera)
  - `filename:"api/status"` (New-API / One-API / Done-Hub / VoAPI)
  - `filename:"api/user/self"` (New-API / One-API frontends)

Paces politely (3.6s/req, respects Retry-After) and persists after every query to
`data/ops/discover-20k-urlscan-sliced.json`.
"""
from __future__ import annotations

import argparse
import json
import ssl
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
import mine_sources as MS  # noqa: E402
import refresh as R  # noqa: E402

OUT_PATH = OPS / "discover-20k-urlscan-sliced.json"

BROAD_QUERIES: tuple[tuple[str, str, int], ...] = (
    ("usb:api_status", 'filename:"api/status"', 20),
    ("usb:api_user_self", 'filename:"api/user/self"', 16),
    ("usb:api_notice", 'filename:"api/notice"', 16),
    ("usb:api_home", 'filename:"api/home_page_content"', 14),
    ("usb:api_about", 'filename:"api/about"', 12),
    ("usb:sub2_auth", 'filename:"api/v1/auth/login"', 14),
    ("usb:api_models", 'filename:"api/models"', 14),
    ("usb:v1_models", 'filename:"v1/models"', 16),
    ("usb:title_codex", 'page.title:"Codex"', 12),
    ("usb:title_claude", 'page.title:"Claude"', 14),
    ("usb:title_deepseek", 'page.title:"DeepSeek"', 12),
    ("usb:title_openai_api", 'page.title:"OpenAI API"', 10),
    ("usb:title_ai_api", 'page.title:"AI API"', 12),
    ("usb:title_api_hub", 'page.title:"API Hub"', 10),
    ("usb:title_router", 'page.title:"Router" AND page.title:"API"', 10),
    ("usb:title_relay", 'page.title:"Relay" AND page.title:"API"', 10),
    ("usb:title_token", 'page.title:"Token" AND page.title:"API"', 10),
    ("usb:title_llm", 'page.title:"LLM" AND page.title:"API"', 10),
    ("usb:title_damo", 'page.title:"大模型"', 12),
    ("usb:title_juhe", 'page.title:"聚合" AND page.title:"API"', 10),
    ("usb:title_gongyi_any", 'page.title:"公益" AND page.title:"API"', 10),
    ("usb:title_newapi_dash", 'page.title:"New-API"', 10),
    ("usb:title_oneapi_dash", 'page.title:"One-API"', 10),
    ("usb:title_rix", 'page.title:"Rix"', 8),
    ("usb:title_voapi", 'page.title:"VoAPI"', 6),
    ("usb:title_gemini_api", 'page.title:"Gemini" AND page.title:"API"', 10),
    ("usb:title_gpt_api", 'page.title:"GPT" AND page.title:"API"', 12),
)

FINGERPRINTS: tuple[tuple[str, str], ...] = (
    ("sub2_pub", 'filename:"api/v1/settings/public"'),
    ("api_pricing", 'filename:"api/pricing"'),
    ("api_status", 'filename:"api/status"'),
    ("user_self", 'filename:"api/user/self"'),
)

SLICE_TLDS: tuple[str, ...] = (
    "top", "cc", "vip", "ai", "xyz", "cn", "com", "net", "org", "io",
    "dev", "pro", "site", "online", "cloud", "icu", "me", "shop", "fun",
    "space", "app", "ink", "xin", "dpdns.org", "qzz.io", "cc.cd", "us.kg", "de5.net",
)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--deadline", type=float, default=600.0)
    ap.add_argument("--pace", type=float, default=3.6)
    ap.add_argument("--max-pages", type=int, default=8)
    args = ap.parse_args()

    t0 = time.time()
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/2.0)"
    listed, hub, bad = MS.known_domains()
    block = bad | set(cfg.get("exclude_domains") or [])

    done_set: set[str] = set()
    for pf in (OPS / "discover-20k-hyper-progress.jsonl", OPS / "discover-20k-progress.jsonl"):
        if pf.exists():
            for ln in pf.read_text(encoding="utf-8", errors="replace").splitlines():
                try:
                    o = json.loads(ln)
                    if o.get("domain"):
                        done_set.add(o["domain"])
                except ValueError:
                    continue

    # Load existing sliced + gold results so we never re-query completed slices!
    merged: dict[str, set[str]] = {}
    done_slices: set[str] = set()
    if OUT_PATH.exists():
        try:
            prev = json.loads(OUT_PATH.read_text(encoding="utf-8"))
            done_slices = set(prev.get("done_slices") or [])
            for it in prev.get("items") or []:
                d = it.get("domain")
                if d and d not in listed:
                    merged[d] = set((it.get("sources") or {}).get("directory") or [])
        except Exception:  # noqa: BLE001
            pass

    ssl_ctx = ssl.create_default_context()
    ssl_ctx.check_hostname = False
    ssl_ctx.verify_mode = ssl.CERT_NONE

    def _save() -> None:
        ordered = sorted(merged.items(), key=lambda kv: (-len(kv[1]), kv[0]))
        items = [
            {"domain": h, "hosts": [h], "in_hub": h in hub, "sources": {"directory": sorted(labs)}}
            for h, labs in ordered
        ]
        OPS.mkdir(parents=True, exist_ok=True)
        OUT_PATH.write_text(
            json.dumps(
                {
                    "mined_at": R.now_iso(),
                    "done_slices": sorted(done_slices),
                    "candidates": len(items),
                    "items": items,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

    queries: list[tuple[str, str, int]] = []
    for sl_id, q, mp in BROAD_QUERIES:
        if sl_id not in done_slices:
            queries.append((sl_id, q, mp))
    for fp_name, fp_q in FINGERPRINTS:
        for tld in SLICE_TLDS:
            sl_id = f"uss:{fp_name}:{tld}"
            if sl_id not in done_slices:
                queries.append((sl_id, f"{fp_q} AND page.domain:*.{tld}", args.max_pages))

    print(f"[urlscan_sliced] listed={len(listed)} queued_slices={len(queries)} existing_new={len(merged)}", flush=True)
    req_cnt = 0
    for sl_id, q, q_max_pages in queries:
        if time.time() - t0 >= args.deadline:
            break
        search_after: str | None = None
        pages = 0
        q_new = 0
        hit_429 = 0
        aborted = False
        while pages < q_max_pages and (time.time() - t0) < args.deadline:
            u = f"https://urlscan.io/api/v1/search/?q={urllib.parse.quote(q)}&size=100"
            if search_after:
                u += f"&search_after={urllib.parse.quote(search_after)}"
            req = urllib.request.Request(u, headers={"User-Agent": ua, "Accept": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=18.0, context=ssl_ctx) as r:
                    doc = json.loads(r.read(6_000_000).decode("utf-8", "replace"))
                req_cnt += 1
                hit_429 = 0
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    hit_429 += 1
                    ra = float((e.headers.get("Retry-After") if e.headers else None) or 20)
                    wait_s = min(60.0, max(ra, 15.0 * hit_429))
                    print(f"  [urlscan_sliced] 429 on {sl_id} p{pages}, sleep {wait_s:.0f}s (total_new={len(merged)})...", flush=True)
                    _save()
                    if hit_429 >= 3:
                        print("  [urlscan_sliced] quota exhausted for now, saving cleanly.", flush=True)
                        _save()
                        print(json.dumps({"elapsed_s": round(time.time() - t0, 1), "requests": req_cnt, "new_candidates": len(merged)}, indent=2), flush=True)
                        return
                    time.sleep(wait_s)
                    continue
                aborted = True
                break
            except Exception:  # noqa: BLE001
                aborted = True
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
                        if d not in listed and d not in done_set:
                            if d not in merged:
                                q_new += 1
                            merged.setdefault(d, set()).add(sl_id)
            pages += 1
            sort_tok = results[-1].get("sort")
            if len(results) < 90 or not isinstance(sort_tok, list) or len(sort_tok) < 2:
                break
            search_after = ",".join(str(x) for x in sort_tok)
            time.sleep(args.pace)

        if not aborted:
            done_slices.add(sl_id)
        _save()
        if q_new > 0 or pages >= 2:
            print(f"  [urlscan_sliced] {sl_id:28s}: pages={pages} +new={q_new:4d} -> total_new={len(merged)}", flush=True)
        time.sleep(args.pace)

    _save()
    print(
        json.dumps(
            {
                "harvested_at": R.now_iso(),
                "elapsed_s": round(time.time() - t0, 1),
                "requests": req_cnt,
                "done_slices": len(done_slices),
                "new_candidates": len(merged),
            },
            ensure_ascii=False,
            indent=2,
        ),
        flush=True,
    )


if __name__ == "__main__":
    main()
