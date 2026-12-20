#!/usr/bin/env python3
"""Zero-cash L3 spot verification prober using existing free-gift balances only.

Authorized scope:
- Reads `relay-vault-live.db` strictly in `mode=ro` (never modifies DB, never logs/writes secrets).
- Targets ONLY active stations in `evidence-stations.json` that already have free gift balance > 0
  in `quota_info` AND `l2_state == "ok"` in `data/ops/postlogin-l1-l2-facts.json`.
- Sends at most 1 tiny streaming completion per station (`max_tokens=16`, `stream=True`, 0 cash cost)
  to measure real TTFT (`ttft_ms`), real TPS (`tps`), latency, and returned model string.
- Emits secret-scanned `data/verifications/events.jsonl`-compatible records.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import sqlite3
import ssl
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import verifications as V  # noqa: E402

EVIDENCE_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "evidence-stations.json"
STATIONS_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "stations.json"
POSTLOGIN_FACTS = ROOT / "data" / "ops" / "postlogin-l1-l2-facts.json"
DEFAULT_VAULT_DB = Path(r"D:\workspace\中转\procurement-runs\relay-vault\relay-vault-live.db")

SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36"

# Preferred low-cost flagship models (ordered by popularity & ultra-low token cost)
MODEL_PREF_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("deepseek-v4.1-flash", re.compile(r"^(?:deepseek/)?deepseek[-_.]?v?4[-_.]1[-_.]?flash(?:-1214)?$", re.I)),
    ("deepseek-v3.2", re.compile(r"^(?:deepseek/)?deepseek[-_.]?v?3[-_.]2$", re.I)),
    ("deepseek-chat", re.compile(r"^(?:deepseek/)?deepseek[-_.]?(?:chat|v3)$", re.I)),
    ("gemini-3-flash", re.compile(r"^(?:google/)?gemini[-_.]?(?:3|2\.5)[-_.]?flash$", re.I)),
    ("gpt-5.6-sol", re.compile(r"^(?:openai/)?gpt[-_.]?5[-_.]6[-_.]?sol$", re.I)),
    ("gpt-4o-mini", re.compile(r"^(?:openai/)?gpt[-_.]?4o[-_.]?mini$", re.I)),
    ("gpt-6-astra", re.compile(r"^(?:openai/)?gpt[-_.]?6(?:[-_.]?[123])?[-_.]?(?:astra|sol)$", re.I)),
    ("claude-haiku-5-5", re.compile(r"^(?:anthropic/)?claude[-_.]?haiku[-_.]?(?:5[-_.]5|4[-_.]5).*$", re.I)),
    ("glm-5.4", re.compile(r"^(?:zhipu/)?glm[-_.]?(?:5[-_.]4|4[-_.]?flash|4\.5)$", re.I)),
    ("qwen3.8-max", re.compile(r"^(?:qwen/)?qwen[-_.]?(?:3[-_.]8|3|2\.5)[-_.]?(?:max|plus|turbo).*$", re.I)),
    ("claude-sonnet-5-5", re.compile(r"^(?:anthropic/)?claude[-_.]?sonnet[-_.]?(?:5[-_.]5|4[-_.]5).*$", re.I)),
]


def _has_free_balance(sys_type: str, raw_q: str) -> bool:
    try:
        q = json.loads(raw_q)
    except Exception:
        return False
    if isinstance(q, (int, float)):
        return float(q) > 0
    if not isinstance(q, dict):
        return False
    if sys_type == "sub2api":
        try:
            return float(q.get("balance") or 0) > 0
        except Exception:
            return False
    try:
        return float(q.get("quota") or 0) > 0
    except Exception:
        return False


def _pick_target_model(model_ids: list[str]) -> tuple[str, str] | None:
    """Return (raw_model_id, canonical_hint) from L2-verified models, preferring ultra-cheap flagships."""
    cleaned = [str(m).strip() for m in model_ids if isinstance(m, str) and 2 <= len(m.strip()) <= 80]
    for canon_hint, pat in MODEL_PREF_PATTERNS:
        for m in cleaned:
            if pat.match(m):
                return m, canon_hint
    # Fallback: any short chat-like model (exclude embedding/tts/whisper/image/video/moderation)
    skip = re.compile(r"embed|tts|whisper|dall|image|video|sora|veo|kling|hailuo|midjourney|flux|seedream|audio|moderation|rerank|bge", re.I)
    for m in cleaned:
        if not skip.search(m) and any(k in m.lower() for k in ("deepseek", "gpt-", "claude-", "gemini-", "qwen", "glm-", "kimi")):
            return m, m
    return None


def _build_opener(proxy: str | None) -> urllib.request.OpenerDirector:
    handlers: list[Any] = [urllib.request.HTTPSHandler(context=SSL_CTX)]
    if proxy:
        handlers.insert(0, urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener(*handlers)


def _load_candidates(vault_db: Path, max_sites: int) -> list[dict[str, Any]]:
    ev_doms = set(json.loads(EVIDENCE_PATH.read_text(encoding="utf-8")).get("s", {}).keys())
    pf_stations = json.loads(POSTLOGIN_FACTS.read_text(encoding="utf-8")).get("stations", {})

    # Popularity rank from stations.json (row[0]=domain, row[7]=score, row[8]=trafficRank or fallback)
    rank_map: dict[str, tuple[int, float]] = {}
    if STATIONS_PATH.exists():
        st_doc = json.loads(STATIONS_PATH.read_text(encoding="utf-8"))
        cols = st_doc.get("columns") or []
        idx_dom = cols.index("domain") if "domain" in cols else 0
        idx_score = cols.index("score") if "score" in cols else -1
        idx_tr = cols.index("trafficRank") if "trafficRank" in cols else -1
        for i, r in enumerate(st_doc.get("rows") or []):
            if not isinstance(r, list) or len(r) <= idx_dom:
                continue
            d = str(r[idx_dom] or "").strip().lower()
            tr = int(r[idx_tr]) if (idx_tr >= 0 and len(r) > idx_tr and isinstance(r[idx_tr], (int, float)) and r[idx_tr] > 0) else 999_999_999
            sc = float(r[idx_score]) if (idx_score >= 0 and len(r) > idx_score and isinstance(r[idx_score], (int, float))) else 0.0
            rank_map[d] = (tr, -sc)

    uri = f"file:{vault_db.as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT domain, origin, system_type, api_key, quota_info FROM stations "
            "WHERE status='LOGGED_IN' AND api_key IS NOT NULL AND length(trim(api_key)) >= 8 "
            "AND quota_info IS NOT NULL AND length(trim(quota_info)) > 0"
        ).fetchall()
    finally:
        conn.close()

    cands: list[dict[str, Any]] = []
    for r in rows:
        dom = str(r["domain"] or "").strip().lower()
        if not dom or dom == "agentied.top" or dom not in ev_doms or not CPT.valid_host(dom):
            continue
        sys_type = str(r["system_type"] or "").strip().lower()
        if not _has_free_balance(sys_type, str(r["quota_info"] or "")):
            continue
        pf = pf_stations.get(dom)
        if not isinstance(pf, dict) or pf.get("l2_state") != "ok":
            continue
        l2_m = pf.get("l2_models") or {}
        sample_models = l2_m.get("sample") or []
        picked = _pick_target_model(sample_models)
        if not picked:
            continue
        raw_model, canon_hint = picked
        tr, neg_sc = rank_map.get(dom, (999_999_999, 0.0))
        cands.append({
            "domain": dom,
            "origin": f"https://{dom}",
            "api_key": str(r["api_key"]).strip(),
            "model": raw_model,
            "canon_hint": canon_hint,
            "sort_key": (tr, neg_sc, dom),
        })

    cands.sort(key=lambda x: x["sort_key"])
    return cands[:max_sites]


def probe_one(cand: dict[str, Any], proxy: str | None, timeout: float) -> dict[str, Any]:
    dom = cand["domain"]
    model = cand["model"]
    api_key = cand["api_key"]
    opener = _build_opener(proxy)
    url = f"{cand['origin']}/v1/chat/completions"
    payload = json.dumps({
        "model": model,
        "messages": [{"role": "user", "content": "Reply with exactly: OK"}],
        "max_tokens": 16,
        "temperature": 0,
        "stream": True,
    }).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream, application/json",
            "User-Agent": UA,
        },
    )

    t0 = time.perf_counter()
    first_tok_t: float | None = None
    last_tok_t: float | None = None
    chunks = 0
    content_parts: list[str] = []
    resp_model = ""
    comp_tokens: int | None = None

    try:
        with opener.open(req, timeout=timeout) as resp:
            ctype = (resp.headers.get("content-type") or "").lower()
            if "text/event-stream" in ctype:
                for raw_line in resp:
                    if time.perf_counter() - t0 > timeout + 5.0:
                        break
                    line = raw_line.decode("utf-8", "replace").strip()
                    if not line.startswith("data:"):
                        continue
                    data_s = line[5:].strip()
                    if not data_s or data_s == "[DONE]":
                        break
                    try:
                        obj = json.loads(data_s)
                    except Exception:
                        continue
                    if not resp_model and isinstance(obj.get("model"), str):
                        resp_model = obj["model"].strip()[:80]
                    usage = obj.get("usage")
                    if isinstance(usage, dict) and isinstance(usage.get("completion_tokens"), int):
                        comp_tokens = usage["completion_tokens"]
                    choices = obj.get("choices") or []
                    if choices and isinstance(choices[0], dict):
                        delta = choices[0].get("delta") or {}
                        piece = delta.get("content") or delta.get("reasoning_content") or ""
                        if isinstance(piece, str) and piece:
                            now = time.perf_counter()
                            if first_tok_t is None:
                                first_tok_t = now
                            last_tok_t = now
                            chunks += 1
                            if len(content_parts) < 32:
                                content_parts.append(piece)
            else:
                raw_body = resp.read(200_000).decode("utf-8", "replace")
                now = time.perf_counter()
                try:
                    obj = json.loads(raw_body)
                except Exception:
                    return {"domain": dom, "model": model, "ok": False, "reason": "non_json"}
                if not isinstance(obj, dict) or not obj.get("choices"):
                    return {"domain": dom, "model": model, "ok": False, "reason": "no_choices"}
                resp_model = str(obj.get("model") or "").strip()[:80]
                ch = obj["choices"][0]
                msg = (ch.get("message") or {}) if isinstance(ch, dict) else {}
                piece = str(msg.get("content") or msg.get("reasoning_content") or "")
                if piece:
                    first_tok_t = now
                    last_tok_t = now
                    chunks = max(1, len(piece) // 3)
                    content_parts.append(piece[:64])
                usage = obj.get("usage")
                if isinstance(usage, dict) and isinstance(usage.get("completion_tokens"), int):
                    comp_tokens = usage["completion_tokens"]

        total_ms = int(round((time.perf_counter() - t0) * 1000))
        text_out = "".join(content_parts).strip()
        if not text_out or first_tok_t is None:
            return {"domain": dom, "model": model, "ok": False, "reason": "empty_content", "latency_ms": total_ms}

        ttft_ms = max(1, int(round((first_tok_t - t0) * 1000)))
        toks = comp_tokens if (comp_tokens and comp_tokens > 0) else max(1, chunks)
        gen_sec = max(0.05, (last_tok_t or first_tok_t) - first_tok_t)
        tps = round(min(400.0, toks / gen_sec), 1) if chunks >= 2 else None

        metrics: dict[str, Any] = {
            "ttft_ms": ttft_ms,
            "latency_ms": total_ms,
            "output_tokens": toks,
        }
        if tps is not None:
            metrics["tps"] = tps
        if resp_model:
            metrics["response_model"] = resp_model

        now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
        parts = [f"首字 {ttft_ms}ms"]
        if tps is not None:
            parts.append(f"吐字 {tps} tok/s")
        if resp_model:
            parts.append(f"返回 {resp_model}")
        ev = V.make_event(
            domain=dom,
            model=model,
            verdict="verified_live",
            source_type="self_probe",
            source_name="agentied",
            verified_at=now_iso,
            tier="L3_free_balance",
            summary="本站 L3 赠金实测：" + "，".join(parts),
            metrics=metrics,
        )
        # Double-check zero secret leakage
        ev_txt = CPT.checked_json(ev)
        if api_key in ev_txt:
            return {"domain": dom, "model": model, "ok": False, "reason": "secret_guard"}
        return {"domain": dom, "model": model, "ok": True, "event": ev}
    except urllib.error.HTTPError as e:
        return {"domain": dom, "model": model, "ok": False, "reason": f"http_{e.code}"}
    except Exception as e:
        return {"domain": dom, "model": model, "ok": False, "reason": type(e).__name__}


def main() -> None:
    ap = argparse.ArgumentParser(description="Zero-cash L3 spot verification prober on free-gift-balance active stations")
    ap.add_argument("--vault-db", type=Path, default=DEFAULT_VAULT_DB)
    ap.add_argument("--max-sites", type=int, default=400)
    ap.add_argument("--workers", type=int, default=24)
    ap.add_argument("--timeout", type=float, default=14.0)
    ap.add_argument("--proxy", default=os.environ.get("RP_SWEEP_PROXY", "http://127.0.0.1:7890"))
    ap.add_argument("--out-jsonl", type=Path, required=True)
    args = ap.parse_args()

    proxy = args.proxy if args.proxy and args.proxy.lower() != "none" else None
    cands = _load_candidates(args.vault_db, args.max_sites)
    print(f"L3 zero-cash candidates: {len(cands)} active free-balance L2-verified stations (workers={args.workers})", flush=True)

    t0 = time.time()
    events: list[dict[str, Any]] = []
    reasons: dict[str, int] = {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(probe_one, c, proxy, args.timeout): c for c in cands}
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            done += 1
            res = fut.result()
            if res.get("ok") and isinstance(res.get("event"), dict):
                events.append(res["event"])
            else:
                r = str(res.get("reason") or "err")
                reasons[r] = reasons.get(r, 0) + 1
            if done % 40 == 0 or done == len(cands):
                print(
                    f"  L3 progress {done}/{len(cands)} ({time.time()-t0:.1f}s) | verified_live={len(events)} | errs={dict(sorted(reasons.items(), key=lambda kv:-kv[1])[:5])}",
                    flush=True,
                )

    args.out_jsonl.parent.mkdir(parents=True, exist_ok=True)
    lines = [CPT.checked_json(e) for e in events]
    args.out_jsonl.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    print(f"L3 DONE: {len(events)}/{len(cands)} verified_live written -> {args.out_jsonl}", flush=True)


if __name__ == "__main__":
    main()
