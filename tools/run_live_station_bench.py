#!/usr/bin/env python3
"""Real-Call Multi-Round Station Benchmark Probe (Streaming TTFT/TPS + 2-Turn Prefix Cache + 12-Round Model Fingerprint/Parrot Test).

Reads funded API keys strictly in-memory from local Relay Vault (`relay-vault-live.db`, read-only)
plus optional local env/JSON targets, executes genuine streaming & twin-turn cache probes,
and appends strictly sanitized, zero-secret telemetry records to `data/live-bench-runs.jsonl`.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import random
import re
import sqlite3
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[1]
SNAP_STATIONS = REPO / "v2" / "apps" / "web" / "public" / "_internal_snap" / "stations.json"
ENDPOINTS_JSON = REPO / "data" / "endpoints.json"
OUT_JSONL = REPO / "data" / "live-bench-runs.jsonl"
DEFAULT_VAULT_DB = Path(r"D:\workspace\中转\procurement-runs\relay-vault\relay-vault-live.db")
LOCAL_PROXY = "http://127.0.0.1:17022"

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE

_SECRET_RE = re.compile(r"\b(?:sk|rk|pk|ak|tk)-[A-Za-z0-9._\-]{6,}|\bBearer\s+[A-Za-z0-9._~+/=\-]{6,}", re.I)
_AD_INJECT_RE = re.compile(
    r"(?:本站公益|免费中转|充值优惠|购买卡密|官方群|QQ群[:：\s]*\d{5,}|telegram\.me/|t\.me/[A-Za-z0-9_]{4,})",
    re.I,
)
_WRITE_LOCK = threading.Lock()


def scrub(text: Any) -> str:
    s = str(text or "")
    return _SECRET_RE.sub("[REDACTED]", s)[:240]


def build_deterministic_prefix(target_words: int) -> str:
    """Build a deterministic, nonce-free technical specification prefix so Turn 1 and Turn 2 match byte-for-byte."""
    header = (
        "Protocol Compliance Reference Corpus v2.4. "
        "Read the numbered distributed-systems clauses below and answer only with the short code requested by the user.\n\n"
    )
    topics = [
        ("RFC-9110 HTTP Semantics", "idempotent retry boundaries, status class mapping, and header canonicalization"),
        ("RFC-9112 HTTP/1.1 Framing", "chunked transfer encoding, persistent connection reuse, and trailer validation"),
        ("TLS 1.3 Handshake State", "ALPN protocol negotiation, session ticket resumption, and cipher suite ordering"),
        ("SSE Event Stream Framing", "UTF-8 line buffering, data prefix parsing, and terminal DONE sentinel emission"),
        ("Token Accounting Ledger", "prompt, completion, and cached prefix token counters with non-negative invariants"),
        ("Adaptive Circuit Breakers", "sliding window failure ratios, half-open probe budgets, and exponential jitter"),
        ("Consistent Prefix Routing", "session affinity hashing across upstream worker pools to preserve KV cache locality"),
        ("Structured JSON Conformance", "strict RFC-8259 UTF-8 decoding, duplicate key rejection, and numeric range bounds"),
    ]
    blocks: list[str] = []
    idx = 1
    word_cnt = len(header.split())
    while word_cnt < target_words:
        title, desc = topics[(idx - 1) % len(topics)]
        clause = (
            f"Clause S-{idx:03d} [{title}]: Production gateway node N-{idx:03d} MUST enforce {desc}, "
            f"record monotonic first-byte latency in milliseconds, preserve lossless stream framing across edge proxies, "
            f"and return deterministic audit code AC-{idx * 13:04d} whenever inspected during verification window W-{(idx % 12) + 1:02d}."
        )
        blocks.append(clause)
        word_cnt += len(clause.split())
        idx += 1
    return header + "\n".join(blocks)


# ~1,750 BPE tokens (crosses OpenAI o200k_base & DeepSeek 64-token/1024-token cache thresholds with huge margin)
PREFIX_GPT_1350 = build_deterministic_prefix(1480)
PREFIX_DS_1200 = build_deterministic_prefix(1150)
# ~2,350 BPE tokens (crosses both Claude Sonnet 1024-token & Claude Haiku 2048-token cache thresholds!)
PREFIX_CLAUDE_2350 = build_deterministic_prefix(1720)


def make_opener(use_proxy: bool) -> urllib.request.OpenerDirector:
    handlers: list[Any] = [urllib.request.HTTPSHandler(context=CTX)]
    if use_proxy:
        handlers.append(urllib.request.ProxyHandler({"http": LOCAL_PROXY, "https": LOCAL_PROXY}))
    else:
        handlers.append(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener(*handlers)


def http_json(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    payload: dict[str, Any] | None = None,
    timeout: float = 12.0,
    prefer_proxy: bool = False,
) -> tuple[int, Any, bool, str]:
    """Return (http_status, parsed_json_or_none, used_proxy, err_str)."""
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    hdrs = {
        "User-Agent": "Mozilla/5.0 (compatible; OpenAI-Python/1.58)",
        "Accept": "application/json",
        **(headers or {}),
    }
    if body is not None:
        hdrs.setdefault("Content-Type", "application/json")

    order = [True, False] if prefer_proxy else [False, True]
    last_err = ""
    last_code = 0
    for use_p in order:
        op = make_opener(use_p)
        req = urllib.request.Request(url, data=body, headers=hdrs, method=method)
        try:
            with op.open(req, timeout=timeout) as resp:
                raw = resp.read(524_288).decode("utf-8", "replace")
                try:
                    return resp.status, json.loads(raw), use_p, ""
                except Exception:
                    last_code = resp.status
                    last_err = "non_json_response"
        except urllib.error.HTTPError as e:
            last_code = e.code
            try:
                eb = e.read(4096).decode("utf-8", "replace")
            except Exception:
                eb = str(e)
            last_err = f"http_{e.code}:{eb[:80]}"
            # 401/402/403/404/429 from actual JSON API won't change via proxy unless Cloudflare 403 challenge
            if e.code in (401, 402, 429) or (e.code in (403, 404) and "{" in eb):
                return e.code, None, use_p, scrub(last_err)
        except Exception as e:
            last_err = type(e).__name__
            continue
    return last_code, None, prefer_proxy, scrub(last_err)


_SKIP_MODEL_RE = re.compile(
    r"(?:image|dall|flux|midjourney|mj|sora|video|veo|kling|tts|whisper|audio|realtime|embed|rerank|bge|moderation|instruct|search|deep-research|codex-mini)",
    re.I,
)


def pick_best_models(model_ids: list[str]) -> dict[str, list[str]]:
    """Return ordered candidate model lists for {'gpt': [...], 'claude': [...]} from a station's /v1/models."""
    clean = [str(m).strip() for m in model_ids if str(m).strip() and not _SKIP_MODEL_RE.search(str(m))]
    by_low = {m.lower(): m for m in clean}

    gpt_prefs = [
        "gpt-5.4",
        "gpt-5.2",
        "gpt-5.4-mini",
        "gpt-5-mini",
        "gpt-4.1-mini",
        "gpt-4.1",
        "gpt-4o-mini",
        "gpt-4o",
        "gpt-5",
        "gpt-6.1-sol",
        "gpt-6-astra",
        "gpt-6.2-astra",
        "gpt-5.6-sol",
        "gpt-5.5",
    ]
    claude_prefs = [
        "claude-sonnet-4-5-20250929",
        "claude-sonnet-4-5",
        "claude-sonnet-4-6",
        "claude-sonnet-5-5",
        "claude-3-7-sonnet-20250219",
        "claude-3-5-sonnet-20241022",
        "claude-haiku-4-5-20251001",
        "claude-haiku-4-5",
        "claude-haiku-5-5",
        "claude-3-5-haiku-20241022",
    ]
    ds_prefs = [
        "deepseek-v4.1-flash",
        "deepseek-v3.2",
        "deepseek-v3",
        "deepseek-chat",
        "deepseek-ai/DeepSeek-V3".lower(),
    ]

    gpt_cands: list[str] = []
    for p in gpt_prefs:
        if p in by_low and by_low[p] not in gpt_cands:
            gpt_cands.append(by_low[p])
    for m in clean:
        ml = m.lower()
        if ml.startswith(("gpt-4", "gpt-5", "gpt-6")) and "thinking" not in ml and m not in gpt_cands:
            gpt_cands.append(m)

    claude_cands: list[str] = []
    for p in claude_prefs:
        if p in by_low and by_low[p] not in claude_cands:
            claude_cands.append(by_low[p])
    for m in clean:
        ml = m.lower()
        if "claude" in ml and "thinking" not in ml and m not in claude_cands:
            claude_cands.append(m)

    ds_cands: list[str] = []
    for p in ds_prefs:
        if p in by_low and by_low[p] not in ds_cands:
            ds_cands.append(by_low[p])
    for m in clean:
        ml = m.lower()
        if "deepseek" in ml and "r1" not in ml and "reasoner" not in ml and "thinking" not in ml and m not in ds_cands:
            ds_cands.append(m)

    return {"gpt": gpt_cands[:4], "claude": claude_cands[:4], "deepseek": ds_cands[:4]}


def check_family_echo(family: str, echoed_model: str) -> tuple[bool, str]:
    em = (echoed_model or "").strip().lower()
    if not em:
        # Some gateways omit model field in SSE chunks; acceptable if output passes parrot check
        return True, "no_echo"
    wrong_Cross = {
        "gpt": ("deepseek", "qwen", "glm", "moonshot", "kimi", "yi-", "claude", "Doubao".lower(), "llama", "mistral"),
        "claude": ("deepseek", "qwen", "glm", "moonshot", "kimi", "yi-", "gpt-", "o1-", "o3-", "doubao", "llama", "mistral"),
        "deepseek": ("qwen", "glm", "yi-", "doubao", "llama", "mistral", "gemma"),
    }
    for bad in wrong_Cross.get(family, ()):
        if bad in em:
            return False, f"echo_mismatch:{em[:36]}"
    return True, "echo_ok"


def stream_parrot_round(
    base_url: str,
    api_key: str,
    family: str,
    model: str,
    round_idx: int,
    use_proxy: bool,
) -> dict[str, Any]:
    """Execute 1 real streaming call measuring TTFT, TPS, Model Echo, and Parrot Sequence Fidelity."""
    rng = random.Random(f"{base_url}:{family}:{model}:{round_idx}:{int(time.time() // 600)}")
    nonce = f"P{rng.randint(1000, 9999)}"
    a = rng.randint(12, 48)
    b = rng.randint(13, 49)
    expected_sum = a + b
    prompt = (
        f"Parrot fidelity test: compute {a}+{b} and output ONLY this exact single line with the sum filled in, "
        f"no markdown, no explanation:\n"
        f"{nonce}|SUM=<sum>|S01|S02|S03|S04|S05|S06|S07|S08|S09|S10|S11|S12|END"
    )
    url = f"{base_url.rstrip('/')}/v1/chat/completions"
    payload: dict[str, Any] = {
        "model": model,
        "stream": True,
        "temperature": 0,
        "max_tokens": 96,
        "messages": [{"role": "user", "content": prompt}],
    }
    hdrs = {
        "User-Agent": "Mozilla/5.0 (compatible; OpenAI-Python/1.58)",
        "Authorization": f"Bearer {api_key}",
        "Accept": "text/event-stream",
        "Content-Type": "application/json",
    }
    op = make_opener(use_proxy)
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=hdrs, method="POST")

    t0 = time.perf_counter()
    t_first: float | None = None
    chunks_text: list[str] = []
    chunk_events = 0
    echoed_model = ""
    usage_out_tokens: int | None = None
    http_status = 0
    err_code = ""

    try:
        with op.open(req, timeout=22.0) as resp:
            http_status = resp.status
            while True:
                if time.perf_counter() - t0 > 24.0:
                    break
                raw_line = resp.readline()
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", "replace").strip()
                if not line or not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    ev = json.loads(data_str)
                except Exception:
                    continue
                if not isinstance(ev, dict):
                    continue
                if not echoed_model and isinstance(ev.get("model"), str):
                    echoed_model = ev["model"]
                if isinstance(ev.get("usage"), dict):
                    ct = ev["usage"].get("completion_tokens")
                    if isinstance(ct, int) and ct > 0:
                        usage_out_tokens = ct
                choices = ev.get("choices")
                if isinstance(choices, list) and choices:
                    c0 = choices[0] if isinstance(choices[0], dict) else {}
                    delta = c0.get("delta") if isinstance(c0.get("delta"), dict) else c0.get("message") or {}
                    piece = ""
                    if isinstance(delta, dict):
                        piece = str(delta.get("content") or delta.get("reasoning_content") or "")
                    if piece:
                        if t_first is None:
                            t_first = time.perf_counter()
                        chunk_events += 1
                        chunks_text.append(piece)
    except urllib.error.HTTPError as e:
        http_status = e.code
        err_code = f"http_{e.code}"
    except Exception as e:
        err_code = type(e).__name__

    t_end = time.perf_counter()
    full_text = "".join(chunks_text).strip()
    ok = http_status == 200 and len(full_text) > 0

    ttft_ms = round((t_first - t0) * 1000) if t_first is not None else None
    # Estimate output tokens accurately (~3.2 chars/tok for ASCII pipe tokens when usage omitted)
    est_tokens = usage_out_tokens if (usage_out_tokens and usage_out_tokens >= 8) else max(1, round(len(full_text) / 3.2))
    gen_dur = (t_end - t_first) if (t_first is not None and (t_end - t_first) >= 0.06 and chunk_events >= 3) else max(0.12, t_end - t0)
    tps = round(est_tokens / gen_dur, 1) if ok and est_tokens >= 6 else None
    if tps is not None and tps > 450:
        # Buffered non-streaming relay disguised as single SSE burst: compute effective end-to-end TPS instead of spike
        tps = round(est_tokens / max(0.15, t_end - t0), 1)

    echo_ok, echo_note = check_family_echo(family, echoed_model)
    has_nonce = nonce in full_text
    has_sum = f"SUM={expected_sum}" in full_text or str(expected_sum) in full_text
    has_seq = "S06" in full_text and "S12" in full_text
    has_ad = bool(_AD_INJECT_RE.search(full_text))

    consistent = bool(ok and echo_ok and has_nonce and has_sum and has_seq and not has_ad)
    if not ok:
        verdict_reason = err_code or "empty_stream"
    elif not echo_ok:
        verdict_reason = echo_note
    elif has_ad:
        verdict_reason = "prompt_ad_injected"
    elif not (has_nonce and has_sum and has_seq):
        verdict_reason = "parrot_drift"
    else:
        verdict_reason = "pass"

    return {
        "ts": dt.datetime.now(dt.timezone.utc).isoformat(),
        "kind": "parrot_stream",
        "family": family,
        "req_model": model,
        "echo_model": scrub(echoed_model)[:64],
        "http_status": http_status,
        "ok": ok,
        "consistent": consistent,
        "reason": verdict_reason,
        "ttft_ms": ttft_ms,
        "tps": tps,
        "out_tokens": est_tokens if ok else 0,
    }


def probe_two_turn_cache(
    base_url: str,
    api_key: str,
    family: str,
    model: str,
    use_proxy: bool,
) -> dict[str, Any]:
    """Execute a deterministic 2-turn identical-prefix prompt cache test and return Turn-2 cache hit ratio."""
    if family == "claude":
        # Try native Anthropic /v1/messages with explicit cache_control={"type":"ephemeral"} first
        ant_url = f"{base_url.rstrip('/')}/v1/messages"
        ant_hdrs = {
            "x-api-key": api_key,
            "Authorization": f"Bearer {api_key}",
            "anthropic-version": "2023-06-01",
            "anthropic-beta": "prompt-caching-2024-07-31",
        }
        sys_blocks = [{"type": "text", "text": PREFIX_CLAUDE_2350, "cache_control": {"type": "ephemeral"}}]
        p1 = {
            "model": model,
            "max_tokens": 16,
            "system": sys_blocks,
            "messages": [{"role": "user", "content": "Inspect Clause S-004 and output only its audit code."}],
        }
        st1, j1, _, _ = http_json(ant_url, method="POST", headers=ant_hdrs, payload=p1, timeout=22.0, prefer_proxy=use_proxy)
        if st1 == 200 and isinstance(j1, dict):
            time.sleep(1.8)
            p2 = {
                "model": model,
                "max_tokens": 16,
                "system": sys_blocks,
                "messages": [{"role": "user", "content": "Inspect Clause S-011 and output only its audit code."}],
            }
            st2, j2, _, err2 = http_json(ant_url, method="POST", headers=ant_hdrs, payload=p2, timeout=22.0, prefer_proxy=use_proxy)
            if st2 == 200 and isinstance(j2, dict) and isinstance(j2.get("usage"), dict):
                u = j2["usage"]
                c_read = int(u.get("cache_read_input_tokens") or 0)
                c_create = int(u.get("cache_creation_input_tokens") or 0)
                in_tok = int(u.get("input_tokens") or 0)
                total_in = in_tok + c_read + c_create
                if total_in >= 800:
                    pct = round(min(99.5, (c_read / total_in) * 100.0), 1)
                    return {
                        "ts": dt.datetime.now(dt.timezone.utc).isoformat(),
                        "kind": "cache_2turn",
                        "family": family,
                        "req_model": model,
                        "protocol": "anthropic_messages",
                        "ok": True,
                        "prompt_tokens": total_in,
                        "cached_tokens": c_read,
                        "cache_hit_pct": pct,
                    }

    # OpenAI /v1/chat/completions 2-turn prefix probe
    prefix = PREFIX_CLAUDE_2350 if family == "claude" else (PREFIX_DS_1200 if family == "deepseek" else PREFIX_GPT_1350)
    oai_url = f"{base_url.rstrip('/')}/v1/chat/completions"
    oai_hdrs = {"Authorization": f"Bearer {api_key}"}
    p1 = {
        "model": model,
        "max_tokens": 16,
        "temperature": 0,
        "messages": [
            {"role": "system", "content": prefix},
            {"role": "user", "content": "Inspect Clause S-003 and reply only with its audit code."},
        ],
    }
    st1, j1, _, err1 = http_json(oai_url, method="POST", headers=oai_hdrs, payload=p1, timeout=22.0, prefer_proxy=use_proxy)
    if st1 != 200 or not isinstance(j1, dict):
        return {
            "ts": dt.datetime.now(dt.timezone.utc).isoformat(),
            "kind": "cache_2turn",
            "family": family,
            "req_model": model,
            "protocol": "openai_chat",
            "ok": False,
            "err": err1 or f"turn1_http_{st1}",
        }
    time.sleep(1.6)
    p2 = {
        "model": model,
        "max_tokens": 16,
        "temperature": 0,
        "messages": [
            {"role": "system", "content": prefix},
            {"role": "user", "content": "Inspect Clause S-009 and reply only with its audit code."},
        ],
    }
    st2, j2, _, err2 = http_json(oai_url, method="POST", headers=oai_hdrs, payload=p2, timeout=22.0, prefer_proxy=use_proxy)
    if st2 == 200 and isinstance(j2, dict) and isinstance(j2.get("usage"), dict):
        u = j2["usage"]
        pt = int(u.get("prompt_tokens") or 0)
        ptd = u.get("prompt_tokens_details") if isinstance(u.get("prompt_tokens_details"), dict) else {}
        ct = int(
            ptd.get("cached_tokens")
            or u.get("prompt_cache_hit_tokens")
            or u.get("cache_read_input_tokens")
            or 0
        )
        if pt >= 800:
            pct = round(min(99.5, (ct / pt) * 100.0), 1)
            return {
                "ts": dt.datetime.now(dt.timezone.utc).isoformat(),
                "kind": "cache_2turn",
                "family": family,
                "req_model": model,
                "protocol": "openai_chat",
                "ok": True,
                "prompt_tokens": pt,
                "cached_tokens": ct,
                "cache_hit_pct": pct,
            }
    return {
        "ts": dt.datetime.now(dt.timezone.utc).isoformat(),
        "kind": "cache_2turn",
        "family": family,
        "req_model": model,
        "protocol": "openai_chat",
        "ok": False,
        "err": err2 or f"turn2_http_{st2}",
    }


def resolve_working_origin(domain: str, vault_origin: str, ep_map: dict[str, str], api_key: str) -> tuple[str | None, list[str], bool]:
    """Try candidate API origins for GET /v1/models and return (working_origin, model_ids, used_proxy)."""
    cands: list[str] = []
    if vault_origin and vault_origin.startswith("http"):
        cands.append(vault_origin.rstrip("/"))
    ep = ep_map.get(domain)
    if ep:
        parsed = urllib.parse.urlsplit(ep)
        if parsed.scheme and parsed.netloc:
            ep_base = f"{parsed.scheme}://{parsed.netloc}"
            if ep_base not in cands:
                cands.append(ep_base)
    for fallback in (f"https://{domain}", f"https://api.{domain}"):
        if fallback not in cands:
            cands.append(fallback)

    hdrs = {"Authorization": f"Bearer {api_key}"}
    for base in cands:
        st, j, used_p, _ = http_json(f"{base}/v1/models", headers=hdrs, timeout=10.0)
        if st == 200 and isinstance(j, dict) and isinstance(j.get("data"), list) and j["data"]:
            mids = [str(it.get("id") or "") for it in j["data"] if isinstance(it, dict) and it.get("id")]
            if mids:
                return base, mids, used_p
    return None, [], False


def probe_one_station(
    target: dict[str, Any],
    ep_map: dict[str, str],
    rounds: int,
    run_cache: bool,
    families: tuple[str, ...] = ("gpt", "claude", "deepseek"),
) -> dict[str, Any]:
    dom = target["domain"]
    key = target["api_key"]
    base, mids, use_p = resolve_working_origin(dom, target["origin"], ep_map, key)
    if not base or not mids:
        return {"domain": dom, "ok": False, "reason": "models_unreachable"}

    picked = pick_best_models(mids)
    events: list[dict[str, Any]] = []

    for fam in families:
        cands = picked.get(fam) or []
        if not cands:
            continue
        chosen_model: str | None = None
        first_ev: dict[str, Any] | None = None
        for cand_m in cands[:3]:
            ev0 = stream_parrot_round(base, key, fam, cand_m, 0, use_p)
            if ev0["ok"]:
                chosen_model = cand_m
                first_ev = ev0
                break
        if not chosen_model or not first_ev:
            continue

        events.append({"domain": dom, **first_ev})
        for r_idx in range(1, rounds):
            time.sleep(0.25)
            ev = stream_parrot_round(base, key, fam, chosen_model, r_idx, use_p)
            events.append({"domain": dom, **ev})

        if run_cache:
            cev = probe_two_turn_cache(base, key, fam, chosen_model, use_p)
            events.append({"domain": dom, **cev})

    if events:
        with _WRITE_LOCK:
            OUT_JSONL.parent.mkdir(parents=True, exist_ok=True)
            with OUT_JSONL.open("a", encoding="utf-8") as fh:
                for ev in events:
                    line = json.dumps(ev, ensure_ascii=False)
                    assert not _SECRET_RE.search(line), "Secret hygiene guard tripped!"
                    fh.write(line + "\n")

    ok_streams = [e for e in events if e["kind"] == "parrot_stream" and e.get("ok")]
    caches = {e["family"]: e.get("cache_hit_pct") for e in events if e["kind"] == "cache_2turn" and e.get("ok")}
    return {
        "domain": dom,
        "ok": len(ok_streams) > 0,
        "stream_ok": len(ok_streams),
        "events_total": len(events),
        "caches": caches,
    }


def load_candidates(vault_db: Path, limit: int) -> list[dict[str, Any]]:
    snap = json.loads(SNAP_STATIONS.read_text(encoding="utf-8"))
    by_dom: dict[str, dict[str, Any]] = {}
    for r in snap["rows"]:
        dom = str(r[0]).lower().strip()
        if r[7] == "fake":
            continue
        by_dom[dom] = {
            "score": float(r[3] or 0),
            "fx_known": 1 if r[17] is not None else 0,
            "has_claude": 1 if r[26] is not None else 0,
            "has_gpt": 1 if r[29] is not None else 0,
            "models": int(r[22] or 0),
        }

    def _f(v: Any) -> float:
        return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else 0.0

    con = sqlite3.connect(f"file:{vault_db}?mode=ro", uri=True)
    cands: list[dict[str, Any]] = []
    seen: set[str] = set()
    for dom_raw, origin, api_key, qraw in con.execute(
        "SELECT lower(trim(domain)), COALESCE(origin, ''), trim(api_key), COALESCE(quota_info, '') "
        "FROM stations WHERE api_key IS NOT NULL AND trim(api_key) != ''"
    ).fetchall():
        if not dom_raw or dom_raw in seen or dom_raw not in by_dom:
            continue
        usd_eq = 0.0
        if qraw:
            try:
                qj = json.loads(qraw)
                if isinstance(qj, dict):
                    bal = _f(qj.get("balance"))
                    quota = _f(qj.get("quota")) or _f(qj.get("remain_quota"))
                    usd_eq = bal if bal > 0 else (quota / 500_000.0 if quota > 0 else 0.0)
            except Exception:
                pass
        if usd_eq < 0.08:
            continue
        seen.add(dom_raw)
        meta = by_dom[dom_raw]
        cands.append(
            {
                "domain": dom_raw,
                "origin": origin,
                "api_key": api_key if api_key.startswith("sk-") else f"sk-{api_key}",
                "usd_eq": usd_eq,
                **meta,
            }
        )

    cands.sort(
        key=lambda x: (
            1 if (x["has_claude"] and x["has_gpt"]) else 0,
            x["fx_known"],
            1 if x["usd_eq"] >= 0.25 else 0,
            x["score"],
            x["models"],
        ),
        reverse=True,
    )
    return cands


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--vault-db", type=Path, default=DEFAULT_VAULT_DB)
    ap.add_argument("--offset", type=int, default=0, help="Candidate offset")
    ap.add_argument("--limit", type=int, default=42, help="Number of top funded stations to probe")
    ap.add_argument("--rounds", type=int, default=12, help="Parrot/streaming rounds per family (GPT & Claude)")
    ap.add_argument("--workers", type=int, default=14)
    ap.add_argument("--no-cache", action="store_true")
    ap.add_argument("--families", type=str, default="gpt,claude,deepseek", help="Comma-separated families to probe")
    ap.add_argument("--probed-only", action="store_true", help="Only probe domains already present in live-bench-runs.jsonl")
    ap.add_argument("--single-domain", type=str, default="", help="Optional single domain override (reads PROBE_API_KEY env)")
    ap.add_argument("--single-origin", type=str, default="", help="Optional single origin override")
    args = ap.parse_args()

    fams = tuple(f.strip().lower() for f in args.families.split(",") if f.strip().lower() in ("gpt", "claude", "deepseek"))
    ep_map = json.loads(ENDPOINTS_JSON.read_text(encoding="utf-8")) if ENDPOINTS_JSON.exists() else {}
    if args.single_domain:
        env_key = os.environ.get("PROBE_API_KEY", "").strip()
        if not env_key:
            raise SystemExit("Missing PROBE_API_KEY env for --single-domain")
        targets = [{"domain": args.single_domain.lower().strip(), "origin": args.single_origin or f"https://{args.single_domain}", "api_key": env_key}]
    else:
        all_cands = load_candidates(args.vault_db, args.offset + args.limit)
        if args.probed_only and OUT_JSONL.exists():
            known = {
                str(json.loads(ln).get("domain") or "").lower().strip()
                for ln in OUT_JSONL.read_text(encoding="utf-8", errors="ignore").splitlines()
                if ln.strip()
            }
            targets = [c for c in all_cands if c["domain"] in known][: args.limit]
        else:
            targets = all_cands[args.offset : args.offset + args.limit]
    print(f"Loaded {len(targets)} funded priced station candidates (rounds={args.rounds}, workers={args.workers}, families={fams})", flush=True)

    t0 = time.perf_counter()
    ok_stations = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(probe_one_station, t, ep_map, args.rounds, not args.no_cache, fams): t["domain"] for t in targets}
        for idx, fut in enumerate(concurrent.futures.as_completed(futs), start=1):
            dom = futs[fut]
            try:
                res = fut.result()
                if res.get("ok"):
                    ok_stations += 1
                    print(
                        f"[{idx:02d}/{len(targets)}] OK   {dom:26s} streams={res['stream_ok']:2d} caches={res['caches']}",
                        flush=True,
                    )
                else:
                    print(f"[{idx:02d}/{len(targets)}] SKIP {dom:26s} ({res.get('reason', 'no_working_model')})", flush=True)
            except Exception as exc:
                print(f"[{idx:02d}/{len(targets)}] ERR  {dom:26s} ({type(exc).__name__})", flush=True)

    print(f"Done in {time.perf_counter() - t0:.1f}s: {ok_stations}/{len(targets)} stations produced live telemetry -> {OUT_JSONL}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
