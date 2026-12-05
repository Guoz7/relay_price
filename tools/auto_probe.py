"""Concurrent observer auto-register, API-key minting & live model verifier (stdlib only).

Safely accelerates live verification for stations that do NOT require manual/CAPTCHA/email steps:
- Already-onboarded closed-401 accounts in `data/auth-targets.local.json`
- Open-registration Stage-1 stations (`register_enabled != False`, `turnstile_check != True`,
  `email_verification != True`)

Strict guardrails:
- NEVER bypasses Turnstile / CAPTCHA / WAF / invite codes / email verification / payment gates.
- NEVER prints or commits credentials, passwords, or `sk-...` API keys (kept strictly in
  gitignored `data/*.local.json`).
- NEVER converts 0 balance, HTTP 402, HTTP 429, HTTP 503, or timeouts into fake/downgraded verdicts.
- Respects Stage 2 integrity (`STAGE2_MIN_SAMPLES=20`): single-shot auto-probes write honest
  `self_probe` (`source_name="agentied"`) evidence into `data/verifications/events.jsonl`
  and non-stage2-unlocking telemetry into `data/probe-runs/`.

Usage:
  py -3.12 tools/auto_probe.py run --source all --limit 20 --workers 10
  py -3.12 tools/auto_probe.py run --source all --workers 16 --shard 0/4 --deadline 420
  py -3.12 tools/auto_probe.py merge-shards
"""
from __future__ import annotations

import argparse
import gzip
import http.cookiejar
import json
import os
import re
import secrets
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import adapters as A  # noqa: E402
import model_specs as MS  # noqa: E402
import pricing as P  # noqa: E402
import probes as PR  # noqa: E402
import refresh as R  # noqa: E402
import station_registry as SR  # noqa: E402
import verifications as V  # noqa: E402
import verify_model as VM  # noqa: E402

PROBE_ACCOUNTS = DATA / "probe-accounts.local.json"
PROBE_KEYS = DATA / "probe-keys.local.json"
CLOSED_CATALOG = DATA / "closed-catalog.json"
OPS_DIR = DATA / "ops"
AUTO_REPORT = OPS_DIR / "auto-probe-report.json"
CLOSED_CATALOG_MAX_MODELS = 180

PRIORITY_MODELS: tuple[str, ...] = (
    "deepseek-v4.1-flash",
    "deepseek-chat",
    "deepseek-v3",
    "gemini-3.8-flash",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gpt-4o-mini",
    "gpt-5-mini",
    "gpt-5.4-mini",
    "gpt-6-astra",
    "gpt-6.1-sol",
    "claude-haiku-5-5",
    "claude-3-5-haiku",
    "claude-sonnet-5-5",
    "glm-5",
    "qwen-turbo",
    "qwen-plus",
)

_NON_CHAT_RE = re.compile(
    r"(?:^|[-/_:])(?:embed|embedding|text-embedding|bge-|rerank|whisper|tts|moderation|"
    r"dall-e|midjourney|mj_|flux|suno|kling|sora|veo|wanx|seedance|seedream|imagen|"
    r"cogview|kolors|luma|runway|pika|stable-diffusion|sdxl|realtime|transcribe|speech|audio|"
    r"ocr|vision-preview)",
    re.I,
)

_NON_CHAT_GROUP_RE = re.compile(
    r"(?:生图|绘图|画图|出图|图片|视频|语音|音频|音乐|向量|嵌入|image|video|audio|music|tts|stt|embed|midjourney|mj|suno|kling|sora|flux|veo|runway|luma)",
    re.I,
)

_GATE_ABORT_MSG_RE = re.compile(
    r"turnstile|captcha|cf[-_]?turnstile|人机|图形验证|验证码|邀请|invite|邮箱|email|禁止注册|关闭注册|暂不开放|whitelist|白名单",
    re.I,
)

_FAMILY_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("claude", re.compile(r"(?:claude|fable|sonnet|opus|haiku)", re.I)),
    ("deepseek", re.compile(r"deepseek", re.I)),
    ("gemini", re.compile(r"gemini|gemma", re.I)),
    ("openai", re.compile(r"(?:^|[/:_-])(?:gpt-|o1(?:$|[-_])|o3(?:$|[-_])|o4(?:$|[-_])|chatgpt|codex)", re.I)),
    ("qwen", re.compile(r"qwen|qwq", re.I)),
    ("glm", re.compile(r"glm|chatglm", re.I)),
    ("kimi", re.compile(r"kimi|moonshot", re.I)),
    ("minimax", re.compile(r"minimax|abab", re.I)),
    ("grok", re.compile(r"grok", re.I)),
    ("doubao", re.compile(r"doubao", re.I)),
    ("mimo", re.compile(r"mimo-", re.I)),
    ("mistral", re.compile(r"mistral|codestral|pixtral|ministral", re.I)),
)

_NEW_QUOTA_KEYS = ("quota_for_new_user", "new_user_quota", "register_quota")


def _model_family(model_id: str | None) -> str | None:
    m = str(model_id or "").strip().lower()
    if not m:
        return None
    for fam, rx in _FAMILY_PATTERNS:
        if rx.search(m):
            return fam
    return None


def _is_chat_model(model_id: str | None) -> bool:
    m = str(model_id or "").strip()
    if not m or not VM.is_valid_model(m):
        return False
    if MS._MEDIA_MODEL_RE.search(m) or _NON_CHAT_RE.search(m):
        return False
    return True


def _num_val(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        try:
            return float(v.strip())
        except ValueError:
            return None
    return None


def _new_user_quota_hint(st: dict[str, Any] | None) -> float | None:
    if not isinstance(st, dict):
        return None
    for k in _NEW_QUOTA_KEYS:
        val = _num_val(st.get(k))
        if val is not None and val > 0:
            return val
    return None


def _find_free_models(raw_snap: dict[str, Any] | None) -> list[str]:
    """Return sorted free non-media model names declared in a raw station pricing snapshot."""
    if not isinstance(raw_snap, dict):
        return []
    pdata = (raw_snap.get("pricing") or {}).get("data")
    if not isinstance(pdata, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in pdata:
        if not isinstance(item, dict):
            continue
        m = str(item.get("model_name") or "").strip()
        if not _is_chat_model(m):
            continue
        qt = item.get("quota_type")
        mr = _num_val(item.get("model_ratio"))
        mp = _num_val(item.get("model_price"))
        is_free = (qt == 0 and mr == 0.0) or (qt == 1 and mp == 0.0)
        if not is_free and isinstance(mr, float) and mr == 0.0 and mp is None:
            is_free = True
        if is_free and m.lower() not in seen:
            seen.add(m.lower())
            out.append(m)
    return out


def _snap_chat_models(raw_snap: dict[str, Any] | None) -> list[str]:
    if not isinstance(raw_snap, dict):
        return []
    pdata = (raw_snap.get("pricing") or {}).get("data")
    if not isinstance(pdata, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in pdata:
        if not isinstance(item, dict):
            continue
        m = str(item.get("model_name") or "").strip()
        if _is_chat_model(m) and m.lower() not in seen:
            seen.add(m.lower())
            out.append(m)
    return out


def _parse_token_items(j: Any) -> list[dict[str, Any]]:
    if not isinstance(j, dict):
        return []
    d = j.get("data")
    if isinstance(d, list):
        return [x for x in d if isinstance(x, dict)]
    if isinstance(d, dict):
        for k in ("items", "data", "list", "tokens"):
            val = d.get(k)
            if isinstance(val, list):
                return [x for x in val if isinstance(x, dict)]
    return []


def _norm_sk(key: str) -> str:
    k = str(key or "").strip()
    if not k:
        return ""
    return k if k.startswith("sk-") else f"sk-{k}"


def _unmask_token_key(_req, extra: dict[str, str], item: dict[str, Any]) -> str | None:
    """Resolve full unmasked `sk-...` key; New API v0.10+/v0.12+ masks GET /api/token/ and requires POST /api/token/{id}/key."""
    raw_k = str(item.get("key") or "").strip()
    tid = item.get("id")
    if raw_k and "*" not in raw_k and len(raw_k) >= 24:
        return _norm_sk(raw_k)
    if tid is not None:
        for m, path in (("POST", f"/api/token/{tid}/key"), ("GET", f"/api/token/{tid}/key")):
            st, j, _ = _req(m, path, {} if m == "POST" else None, extra)
            if st == 200 and isinstance(j, dict) and j.get("success", True):
                d = j.get("data")
                cand = d.get("key") if isinstance(d, dict) else (d if isinstance(d, str) else "")
                cand = str(cand or "").strip()
                if cand and "*" not in cand and len(cand) >= 24:
                    return _norm_sk(cand)
    if raw_k and "*" not in raw_k and len(raw_k) >= 16:
        return _norm_sk(raw_k)
    return None


def _pick_active_probe_token(
    _req,
    extra: dict[str, str],
    items: list[dict[str, Any]],
    preferred_names: tuple[str, ...] = ("radar-probe-u", "radar-probe"),
    want_group: str | None = None,
) -> tuple[str | None, dict[str, Any] | None]:
    """Return (unmasked sk-key, token_item) from token list, preferring matching active observer tokens."""
    active = [
        it for it in items
        if isinstance(it, dict) and it.get("status") in (None, 1) and (it.get("key") or it.get("id") is not None)
    ]
    for pref in preferred_names:
        for it in active:
            if str(it.get("name") or "").strip() != pref:
                continue
            if want_group is not None and str(it.get("group") or "") not in (want_group, ""):
                continue
            sk = _unmask_token_key(_req, extra, it)
            if sk:
                return sk, it
    return None, None


def _pick_test_models(
    avail_models: list[str],
    snap_free: list[str],
    snap_all: list[str],
    quota: int,
    max_models: int = 3,
) -> list[tuple[str, bool]]:
    """Select up to `max_models` low-cost chat models (`free` first when quota<=0)."""
    clean_avail = [m for m in avail_models if _is_chat_model(m)]
    pool = clean_avail or [m for m in snap_all if _is_chat_model(m)]
    out: list[tuple[str, bool]] = []
    seen_low: set[str] = set()

    def _add(m: str, is_free: bool) -> None:
        ml = m.lower()
        if ml not in seen_low and len(out) < max_models:
            seen_low.add(ml)
            out.append((m, is_free))

    free_set = {m.lower() for m in snap_free}
    if quota <= 0:
        for m in clean_avail:
            ml = m.lower()
            if ml in free_set or "free" in ml:
                _add(m, True)
        for m in snap_free:
            if _is_chat_model(m):
                _add(m, True)
        return out

    if not pool:
        return []

    by_lower: dict[str, str] = {}
    by_canon: dict[str, str] = {}
    for m in pool:
        ml = m.lower()
        by_lower.setdefault(ml, m)
        by_canon.setdefault(P.canonical_model(m), m)

    # First prefer declared free models when present (zero spend!)
    for m in pool:
        if m.lower() in free_set or ":free" in m.lower():
            _add(m, True)

    for cand in PRIORITY_MODELS:
        if cand in by_lower:
            _add(by_lower[cand], by_lower[cand].lower() in free_set)
        else:
            cc = P.canonical_model(cand)
            if cc in by_canon:
                _add(by_canon[cc], by_canon[cc].lower() in free_set)
        if len(out) >= max_models:
            return out

    for m in pool:
        _add(m, m.lower() in free_set)
        if len(out) >= max_models:
            break
    return out


def _pick_test_model(
    avail_models: list[str],
    snap_free: list[str],
    snap_all: list[str],
    quota: int,
) -> tuple[str | None, bool]:
    """Select one low-cost chat model (`free` first when quota<=0), returning (model_id, is_free_only)."""
    cands = _pick_test_models(avail_models, snap_free, snap_all, quota, max_models=1)
    return cands[0] if cands else (None, quota <= 0)


def _fetch_v1_models(base_url: str, api_key: str, ua: str, timeout: float = 10.0) -> tuple[int, list[str], str]:
    req = urllib.request.Request(
        base_url.rstrip("/") + "/v1/models",
        headers={"Authorization": f"Bearer {api_key}", "User-Agent": ua, "Accept": "application/json"},
    )
    opener = R._get_opener()
    try:
        with opener.open(req, timeout=timeout) as r:
            raw = r.read(2 * 1024 * 1024).decode("utf-8", "replace")
        j = json.loads(raw)
        data = j.get("data") if isinstance(j, dict) else (j if isinstance(j, list) else [])
        models: list[str] = []
        if isinstance(data, list):
            for it in data:
                if isinstance(it, dict) and it.get("id"):
                    models.append(str(it["id"]).strip())
                elif isinstance(it, str) and it.strip():
                    models.append(it.strip())
        return 200, models, ""
    except urllib.error.HTTPError as e:
        return e.code, [], f"HTTP {e.code}"
    except Exception as e:  # noqa: BLE001
        return 0, [], type(e).__name__


def _classify_probe_outcome(
    domain: str,
    model: str,
    proto: str,
    fp_rep: dict[str, Any],
    tool_rep: dict[str, Any] | None,
    think_rep: dict[str, Any] | None,
    *,
    before_quota: int | None,
    after_quota: int | None,
    free_model_used: bool,
) -> dict[str, Any]:
    """Turn live verify_model results into conservative verdict + telemetry (never guesses or fabricates)."""
    fp_res = next((r for r in (fp_rep.get("results") or []) if r.get("id") == "fingerprint"), None) or {}
    fp_ev = fp_res.get("evidence") if isinstance(fp_res.get("evidence"), dict) else {}
    fp_st = fp_res.get("status")
    fp_http = fp_ev.get("http_status")
    fp_ms = fp_res.get("ms")

    tool_res = next((r for r in ((tool_rep or {}).get("results") or []) if r.get("id") == "tool"), None)
    tool_st = tool_res.get("status") if isinstance(tool_res, dict) else None
    think_res = next((r for r in ((think_rep or {}).get("results") or []) if r.get("id") == "thinking"), None)
    think_st = think_res.get("status") if isinstance(think_res, dict) else None
    think_ev = think_res.get("evidence") if isinstance(think_res, dict) and isinstance(think_res.get("evidence"), dict) else {}

    tamper_accepted = bool((think_rep or {}).get("tamper_accepted") or think_ev.get("tamper_result") == "accepted")
    ret_model = fp_ev.get("returned_model")
    req_fam = _model_family(model)
    ret_fam = _model_family(ret_model)
    cross_family = bool(fp_http == 200 and req_fam and ret_fam and req_fam != ret_fam)

    quota_delta = (
        before_quota - after_quota
        if isinstance(before_quota, int) and isinstance(after_quota, int) and before_quota >= after_quota
        else None
    )
    tel = fp_res.get("telemetry") if isinstance(fp_res.get("telemetry"), dict) else {}
    calls = int(fp_rep.get("upstream_calls") or 1) + int((tool_rep or {}).get("upstream_calls") or 0) + int((think_rep or {}).get("upstream_calls") or 0)

    metrics = {
        "latency_ms": fp_ms,
        "ttfb_ms": tel.get("ttfb_ms"),
        "protocol": proto,
        "free_model": free_model_used,
        "echo_ok": fp_ev.get("echo_ok"),
        "math_ok": fp_ev.get("math_ok"),
        "tool_status": tool_st,
        "thinking_status": think_st,
        "quota_delta": quota_delta,
        "calls": calls,
    }

    if tamper_accepted:
        return {
            "outcome": "fake",
            "verdict": "fake",
            "tier": "L0",
            "summary": f"本站自动建 Key 实测（{model}）：篡改 thinking 签名仍被接受，疑似伪造或套壳",
            "metrics": metrics,
            "probe_ok": False,
            "tamper_accepted": True,
        }

    if cross_family:
        return {
            "outcome": "suspect",
            "verdict": "suspect",
            "tier": "L0",
            "summary": f"本站自动建 Key 实测（{model}）：返回模型「{ret_model}」属 {ret_fam} 系，疑似异模替换",
            "metrics": metrics,
            "probe_ok": False,
            "tamper_accepted": False,
        }

    if fp_st == "pass" and tool_st == "pass" and think_st in (None, "pass"):
        ms_s = f"{int(round(fp_ms))}ms" if isinstance(fp_ms, (int, float)) else "已响应"
        return {
            "outcome": "authentic",
            "verdict": "authentic",
            "tier": "L1" if think_st == "pass" else "L1_partial",
            "summary": f"本站自动建 Key 实测（{model}）：动态指纹与工具调用校验通过（{ms_s}）",
            "metrics": metrics,
            "probe_ok": True,
            "tamper_accepted": False,
        }

    math_ok = bool(fp_ev.get("math_ok"))
    if fp_st == "pass" or (fp_st == "warn" and fp_http == 200 and math_ok):
        ms_s = f"{int(round(fp_ms))}ms" if isinstance(fp_ms, (int, float)) else "已响应"
        return {
            "outcome": "verified_live",
            "verdict": "verified_live",
            "tier": "L1_basic",
            "summary": f"本站自动建 Key 实测（{model}）：建 Key 真实推理可用（{ms_s}）",
            "metrics": metrics,
            "probe_ok": True,
            "tamper_accepted": False,
        }

    # HTTP error, timeout, 402 zero quota, 429, 503, or empty 200 -> DO NOT fabricate a negative verification verdict!
    err_detail = fp_ev.get("error") or fp_res.get("summary") or f"http={fp_http}"
    return {
        "outcome": f"http_{fp_http}" if fp_http else "probe_failed",
        "verdict": None,
        "tier": "",
        "summary": str(err_detail)[:120],
        "metrics": metrics,
        "probe_ok": False,
        "tamper_accepted": False,
    }


def _make_station_requester(domain: str, ua: str, timeout: float, *, base_origin: str | None = None):
    """Build cookie-enabled HTTPS requester for one station, returning `_req(method, path, payload, extra)`."""
    origin = (base_origin or f"https://{domain}").rstrip("/")
    cj = http.cookiejar.CookieJar()
    R._get_opener()
    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=R._SSL_CTX),
        urllib.request.HTTPCookieProcessor(cj),
    )
    hdrs = {
        "User-Agent": ua,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": origin,
        "Referer": f"{origin}/",
    }

    def _req(method: str, path: str, payload: dict[str, Any] | None = None, extra: dict[str, str] | None = None) -> tuple[int, Any, str]:
        h = {**hdrs, **(extra or {})}
        data = json.dumps(payload).encode("utf-8") if (payload is not None and method != "GET") else None
        if method == "GET":
            h.pop("Content-Type", None)
        req = urllib.request.Request(f"{origin}{path}", data=data, headers=h, method=method)
        try:
            with opener.open(req, timeout=timeout) as r:
                raw = r.read(256 * 1024).decode("utf-8", "replace")
                try:
                    return r.status, json.loads(raw), ""
                except ValueError:
                    return r.status, None, "non-json"
        except urllib.error.HTTPError as e:
            raw = ""
            try:
                raw = e.read(32768).decode("utf-8", "replace")
            except Exception:  # noqa: BLE001
                pass
            try:
                return e.code, json.loads(raw), f"HTTP {e.code}"
            except ValueError:
                return e.code, None, f"HTTP {e.code}"
        except Exception as e:  # noqa: BLE001
            return 0, None, type(e).__name__

    return _req


def _logout_quiet(_req, extra: dict[str, str]) -> None:
    for m_lo in ("POST", "GET"):
        st_lo, _, _ = _req(m_lo, "/api/user/logout", {} if m_lo == "POST" else None, extra)
        if st_lo not in (404, 405):
            break


def _extract_allowed_groups(pricing_doc: Any, groups_doc: Any = None, *, exclude_group: str = "") -> list[str]:
    """Extract selectable group names ordered by lowest positive ratio."""
    ratios: dict[str, float] = {}
    if isinstance(pricing_doc, dict):
        gr = pricing_doc.get("group_ratio") if isinstance(pricing_doc.get("group_ratio"), dict) else {}
        ug = pricing_doc.get("usable_group") if isinstance(pricing_doc.get("usable_group"), dict) else {}
        cand_names = list(ug.keys()) if ug else list(gr.keys())
        for g in cand_names:
            gs = str(g or "").strip()
            if not gs or gs == exclude_group:
                continue
            r = _num_val(gr.get(gs))
            ratios[gs] = r if r is not None else 1.0
        for it in pricing_doc.get("data") or []:
            if isinstance(it, dict):
                for g in it.get("enable_groups") or []:
                    gs = str(g or "").strip()
                    if gs and gs != exclude_group and gs not in ratios:
                        r = _num_val(gr.get(gs))
                        ratios[gs] = r if r is not None else 1.0
    if isinstance(groups_doc, dict):
        gd = groups_doc.get("data") if isinstance(groups_doc.get("data"), dict) else {}
        for g, meta in gd.items():
            gs = str(g or "").strip()
            if not gs or gs == exclude_group:
                continue
            r = _num_val(meta.get("ratio") if isinstance(meta, dict) else meta)
            ratios.setdefault(gs, r if r is not None else 1.0)
    return [
        g
        for g, _ in sorted(
            ratios.items(),
            key=lambda kv: (1 if _NON_CHAT_GROUP_RE.search(kv[0]) else 0, kv[1] if kv[1] >= 0 else 999.0, kv[0] != "default", kv[0]),
        )
    ]


def _fetch_auth_pricing_and_groups(_req, extra: dict[str, str], *, exclude_group: str = "") -> tuple[list[str], list[str], list[str]]:
    pc, pj, _ = _req("GET", "/api/pricing", None, extra)
    gc, gj, _ = _req("GET", "/api/user/self/groups", None, extra)
    pdoc = pj if (pc == 200 and isinstance(pj, dict)) else None
    gdoc = gj if (gc == 200 and isinstance(gj, dict)) else None
    snap_free = _find_free_models({"pricing": pdoc}) if pdoc else []
    snap_all = _snap_chat_models({"pricing": pdoc}) if pdoc else []
    groups = _extract_allowed_groups(pdoc, gdoc, exclude_group=exclude_group)
    return snap_free, snap_all, groups


def _mint_or_get_key(
    _req,
    extra: dict[str, str],
    quota: int,
    target_group: str,
    *,
    upgrade_limited: bool = True,
) -> tuple[str | None, Any, str]:
    """Reuse existing observer token (upgrading capped quota if needed) or mint an uncapped observer token."""
    existing_items: list[dict[str, Any]] = []
    fallback_sk: str | None = None
    fallback_tid: Any = None
    for p_idx in (0, 1):
        st_l, j_l, _ = _req("GET", f"/api/token/?p={p_idx}&size=10", None, extra)
        if st_l == 200 and isinstance(j_l, dict) and j_l.get("success", True):
            items = _parse_token_items(j_l)
            existing_items = items
            sk, tok_it = _pick_active_probe_token(_req, extra, items, want_group=target_group)
            if sk and tok_it:
                tid = tok_it.get("id")
                fallback_sk, fallback_tid = sk, tid
                is_unlim = bool(tok_it.get("unlimited_quota"))
                rem = int(tok_it.get("remain_quota") or 0)
                need_upgrade = upgrade_limited and (not is_unlim) and (rem < max(quota, 1_500_000))
                if not need_upgrade:
                    return sk, tid, ""
                # Try upgrading existing token in-place to unlimited_quota (bounded by user.quota)
                if tid is not None:
                    upd_payload = {
                        "id": tid,
                        "name": str(tok_it.get("name") or "radar-probe"),
                        "remain_quota": 0,
                        "expired_time": -1,
                        "unlimited_quota": True,
                        "model_limits_enabled": False,
                        "model_limits": "",
                        "allow_ips": "",
                        "group": target_group,
                    }
                    st_u, j_u, _ = _req("PUT", "/api/token/", upd_payload, extra)
                    if st_u == 200 and isinstance(j_u, dict) and j_u.get("success"):
                        return sk, tid, ""
                break
            if items:
                break

    # Prefer unlimited_quota=True on observer account (user balance itself caps real spend at $0)
    tok_name = "radar-probe-u" if existing_items else "radar-probe"
    finite_quota = max(int(quota), 500000) if quota > 0 else 500000
    payloads = [
        {
            "name": tok_name,
            "remain_quota": 0,
            "expired_time": -1,
            "unlimited_quota": True,
            "model_limits_enabled": False,
            "model_limits": "",
            "allow_ips": "",
            "group": target_group,
        },
        {
            "name": tok_name,
            "remain_quota": finite_quota,
            "expired_time": -1,
            "unlimited_quota": False,
            "model_limits_enabled": False,
            "model_limits": "",
            "allow_ips": "",
            "group": target_group,
        },
        {
            "name": tok_name,
            "remain_quota": 0,
            "expired_time": -1,
            "unlimited_quota": True,
            "group": "",
        },
    ]
    last_msg = ""
    minted_resp: Any = None
    for pl in payloads:
        st_c, j_c, err_c = _req("POST", "/api/token/", pl, extra)
        if st_c == 200 and isinstance(j_c, dict) and j_c.get("success"):
            minted_resp = j_c
            break
        last_msg = str((j_c or {}).get("message") or err_c or f"HTTP {st_c}")[:100]
    else:
        if fallback_sk:
            return fallback_sk, fallback_tid, ""
        return None, None, last_msg

    d_c = minted_resp.get("data") if isinstance(minted_resp, dict) else None
    if isinstance(d_c, dict):
        sk_dir = _unmask_token_key(_req, extra, d_c)
        if sk_dir:
            return sk_dir, d_c.get("id"), ""
    elif isinstance(d_c, str) and "*" not in d_c and len(d_c.strip()) >= 24:
        return _norm_sk(d_c), None, ""

    for p_idx in (0, 1):
        st_l, j_l, _ = _req("GET", f"/api/token/?p={p_idx}&size=10", None, extra)
        if st_l == 200 and isinstance(j_l, dict):
            items = _parse_token_items(j_l)
            sk, tok_it = _pick_active_probe_token(_req, extra, items, preferred_names=(tok_name, "radar-probe-u", "radar-probe"), want_group=target_group)
            if sk and tok_it:
                return sk, tok_it.get("id"), ""
            sk2, tok_it2 = _pick_active_probe_token(_req, extra, items, preferred_names=(tok_name, "radar-probe-u", "radar-probe"), want_group=None)
            if sk2 and tok_it2:
                return sk2, tok_it2.get("id"), ""
            for it in items:
                sk_any = _unmask_token_key(_req, extra, it)
                if sk_any:
                    return sk_any, it.get("id"), ""
    return None, None, "token minted but unmasked key unavailable"


def _read_self_user(_req, extra: dict[str, str]) -> tuple[bool, int, str, Any, str]:
    st_u, j_u, err_u = _req("GET", "/api/user/self", None, extra)
    if st_u != 200 or not (isinstance(j_u, dict) and j_u.get("success") and isinstance(j_u.get("data"), dict)):
        msg = str((j_u or {}).get("message") or err_u or f"HTTP {st_u}")[:100]
        return False, 0, "default", None, msg
    d = j_u["data"]
    return True, int(d.get("quota") or 0), str(d.get("group") or "default").strip() or "default", d.get("id"), ""


_CAT_SECRET_RE = re.compile(r"(?:^sk-[A-Za-z0-9_-]{16,}|^eyJ[A-Za-z0-9_-]{10,}\.|@)", re.I)


def _store_path(default_path: Path, filename: str) -> Path:
    default_root = ROOT / "data"
    if DATA != default_root and default_path == (default_root / filename):
        return DATA / filename
    return default_path


def load_closed_catalog(data_dir: Path | None = None) -> dict[str, Any]:
    path = (Path(data_dir) / "closed-catalog.json") if data_dir is not None else _store_path(CLOSED_CATALOG, "closed-catalog.json")
    doc = SR._load_json(path, {})
    if not isinstance(doc, dict):
        doc = {}
    st = doc.get("stations")
    return {
        "updated_at": str(doc.get("updated_at") or ""),
        "stations": dict(st) if isinstance(st, dict) else {},
    }


def save_closed_catalog(doc: dict[str, Any], data_dir: Path | None = None) -> None:
    path = (Path(data_dir) / "closed-catalog.json") if data_dir is not None else _store_path(CLOSED_CATALOG, "closed-catalog.json")
    stations = doc.get("stations") if isinstance(doc.get("stations"), dict) else {}
    out = {
        "updated_at": str(doc.get("updated_at") or R.now_iso()),
        "station_count": len(stations),
        "stations": {k: stations[k] for k in sorted(stations)},
    }
    _write_json(path, out)


def _snap_has_quotes(raw_snap: dict[str, Any] | None) -> bool:
    if not isinstance(raw_snap, dict):
        return False
    pdata = (raw_snap.get("pricing") or {}).get("data")
    return isinstance(pdata, list) and len(pdata) > 0


def _clean_catalog_models(models: list[str] | tuple[str, ...] | None) -> tuple[int, list[str], list[str]]:
    seen_low: set[str] = set()
    uniq: list[str] = []
    fam_counts: Counter[str] = Counter()
    for raw in models or ():
        m = str(raw or "").strip()
        if not m or _CAT_SECRET_RE.search(m) or not VM.is_valid_model(m):
            continue
        ml = m.lower()
        if ml in seen_low:
            continue
        seen_low.add(ml)
        uniq.append(m)
        fam = _model_family(m)
        if fam:
            fam_counts[fam] += 1
    uniq.sort(key=lambda m: (0 if _is_chat_model(m) else 1, m.lower()))
    fams = [f for f, _ in sorted(fam_counts.items(), key=lambda kv: (-kv[1], kv[0]))]
    return len(uniq), uniq[:CLOSED_CATALOG_MAX_MODELS], fams


def _build_closed_catalog_record(
    domain: str,
    system: str,
    models: list[str],
    *,
    groups: list[dict[str, Any]] | None = None,
    source: str = "authenticated_v1_models",
) -> dict[str, Any] | None:
    total_cnt, capped_models, fams = _clean_catalog_models(models)
    clean_groups: list[dict[str, Any]] = []
    seen_g: set[str] = set()
    for g in groups or ():
        if not isinstance(g, dict):
            continue
        gname = str(g.get("name") or "").strip()
        if not gname or gname in seen_g or _CAT_SECRET_RE.search(gname):
            continue
        seen_g.add(gname)
        entry: dict[str, Any] = {"name": gname[:40]}
        plat = str(g.get("platform") or "").strip().lower()[:24]
        if plat:
            entry["platform"] = plat
        r = _num_val(g.get("ratio") if "ratio" in g else g.get("rate_multiplier"))
        if r is not None:
            entry["ratio"] = round(r, 4)
        mc = g.get("models_count")
        if isinstance(mc, int) and mc >= 0:
            entry["models_count"] = mc
        clean_groups.append(entry)
    if total_cnt <= 0 and not clean_groups:
        return None
    return {
        "domain": domain,
        "system": str(system or "unknown").lower()[:24],
        "collected_at": R.now_iso(),
        "model_count": total_cnt,
        "models": capped_models,
        "families": fams,
        "groups": clean_groups[:32],
        "source": source,
    }


def _call_req_factory(req_factory: Callable[..., Any], domain: str, ua: str, timeout: float, base_origin: str | None = None):
    if base_origin and base_origin.rstrip("/") != f"https://{domain}":
        try:
            return req_factory(domain, ua, timeout, base_origin=base_origin)
        except TypeError:
            pass
    return req_factory(domain, ua, timeout)


def _fetch_v1_models_multi(
    origins: list[str],
    api_key: str,
    ua: str,
    timeout: float,
    models_fetcher: Callable[[str, str, str, float], tuple[int, list[str], str]],
) -> tuple[str, int, list[str], str]:
    clean_bases: list[str] = []
    for raw in origins:
        b = VM.normalize_base_url(raw) or (raw.rstrip("/") if str(raw or "").startswith("https://") else "")
        if b and b not in clean_bases:
            clean_bases.append(b)
    if not clean_bases:
        return "", 0, [], "no_origin"
    first_res: tuple[str, int, list[str], str] | None = None
    for idx, base in enumerate(clean_bases):
        st, mods, err = models_fetcher(base, api_key, ua, timeout)
        if first_res is None:
            first_res = (base, st, mods, err)
        if st == 200 and (mods or idx == len(clean_bases) - 1):
            return base, st, mods, err
        if st not in (0, 404):
            return base, st, mods, err
    return first_res  # type: ignore[return-value]


def _resolve_sub2api_origin(
    domain: str,
    auth_entry: dict[str, Any] | None,
    acct_entry: dict[str, Any] | None,
    raw_snap: dict[str, Any] | None,
) -> str:
    for src in (auth_entry, acct_entry, raw_snap):
        if isinstance(src, dict):
            cand = P.sanitize_station_url(src.get("gateway_url") or src.get("api_origin") or src.get("server_address"), domain)
            if cand and cand.startswith("https://"):
                return cand.rstrip("/")
    return f"https://{domain}"


def _is_sub2api_target(
    auth_entry: dict[str, Any] | None,
    acct_entry: dict[str, Any] | None,
    raw_snap: dict[str, Any] | None,
) -> bool:
    for src in (auth_entry, acct_entry, raw_snap):
        if isinstance(src, dict) and str(src.get("system") or "").lower() == "sub2api":
            return True
    return False


def _has_existing_creds(auth_entry: dict[str, Any] | None, acct_entry: dict[str, Any] | None) -> bool:
    for src in (auth_entry, acct_entry):
        if not isinstance(src, dict):
            continue
        if (src.get("username") or src.get("email") or src.get("login_email")) and src.get("password"):
            return True
    if isinstance(auth_entry, dict) and (auth_entry.get("access_token") or auth_entry.get("refresh_token")):
        return True
    return False


def _sub2api_logout_quiet(_req, extra: dict[str, str]) -> None:
    _req("POST", "/api/v1/auth/logout", {}, extra)


def _sub2api_open_register(_req, domain: str) -> tuple[bool, str, dict[str, Any]]:
    uname = f"radar_{secrets.token_hex(4)}"
    email = f"{uname}@qq.com"
    pwd = f"Rd!{secrets.token_hex(8)}"
    st_r, j_r, err_r = _req("POST", "/api/v1/auth/register", {"email": email, "password": pwd})
    if st_r != 200 and isinstance(j_r, dict) and "username" in str(j_r.get("message") or "").lower():
        st_r, j_r, err_r = _req("POST", "/api/v1/auth/register", {"email": email, "username": uname, "password": pwd})
    if st_r != 200 or not (isinstance(j_r, dict) and j_r.get("code") == 0 and isinstance(j_r.get("data"), dict)):
        msg_r = str((j_r or {}).get("message") or err_r or f"HTTP {st_r}")[:100]
        if SR._CAPTCHA_HINT_RE.search(msg_r) or _GATE_ABORT_MSG_RE.search(msg_r):
            return False, f"register_gated:{msg_r}", {}
        return False, f"register_err:{msg_r}", {}
    return True, "", {"email": email, "username": email, "password": pwd, "reg_data": j_r["data"]}


def _sub2api_authenticate(
    _req,
    *,
    email_or_user: str,
    pwd: str,
    access_token: str,
    refresh_token: str,
    fresh_reg_tok: str = "",
) -> tuple[bool, str, dict[str, str], dict[str, Any] | None, str]:
    """Authenticate on Sub2API via refresh -> access_token -> email/password login, verifying with `/api/v1/auth/me`."""
    candidates: list[tuple[str, str]] = []
    if fresh_reg_tok:
        candidates.append(("fresh", fresh_reg_tok))
    if refresh_token:
        st_rf, j_rf, _ = _req("POST", "/api/v1/auth/refresh", {"refresh_token": refresh_token})
        if st_rf == 200 and isinstance(j_rf, dict) and j_rf.get("code") == 0 and isinstance(j_rf.get("data"), dict):
            rf_tok = str(j_rf["data"].get("access_token") or j_rf["data"].get("token") or "").strip()
            if rf_tok:
                candidates.append(("refresh", rf_tok))
    if access_token and access_token != fresh_reg_tok:
        candidates.append(("stored", access_token))

    last_err = ""
    for _kind, tok in candidates:
        hdrs = {"Authorization": tok if tok.lower().startswith("bearer ") else f"Bearer {tok}"}
        st_m, j_m, err_m = _req("GET", "/api/v1/auth/me", None, hdrs)
        if st_m == 200 and isinstance(j_m, dict) and j_m.get("code") == 0 and isinstance(j_m.get("data"), dict):
            return True, tok, hdrs, j_m["data"], ""
        last_err = str((j_m or {}).get("message") or err_m or f"HTTP {st_m}")[:100]

    if email_or_user and pwd:
        st_l, j_l, err_l = _req("POST", "/api/v1/auth/login", {"email": email_or_user, "password": pwd})
        if st_l != 200 or not (isinstance(j_l, dict) and j_l.get("code") == 0 and isinstance(j_l.get("data"), dict)):
            msg_l = str((j_l or {}).get("message") or err_l or f"HTTP {st_l}")[:100]
            if SR._CAPTCHA_HINT_RE.search(msg_l) or _GATE_ABORT_MSG_RE.search(msg_l):
                return False, "", {}, None, f"login_captcha:{msg_l}"
            return False, "", {}, None, f"login:{msg_l}"
        ltok = str(j_l["data"].get("access_token") or j_l["data"].get("token") or "").strip()
        if not ltok:
            return False, "", {}, None, "login:missing access_token"
        hdrs = {"Authorization": ltok if ltok.lower().startswith("bearer ") else f"Bearer {ltok}"}
        st_m, j_m, err_m = _req("GET", "/api/v1/auth/me", None, hdrs)
        if st_m == 200 and isinstance(j_m, dict) and j_m.get("code") == 0 and isinstance(j_m.get("data"), dict):
            return True, ltok, hdrs, j_m["data"], ""
        last_err = str((j_m or {}).get("message") or err_m or f"HTTP {st_m}")[:100]

    return False, "", {}, None, f"auth_me:{last_err or 'no_credentials'}"


def _sub2api_balance_to_quota(me: dict[str, Any] | None) -> int:
    bal = _num_val((me or {}).get("balance"))
    if bal is None or bal <= 0:
        return 0
    return int(round(bal * 500000))


def _sub2api_active_sub_gids(_req, extra: dict[str, str]) -> set[Any]:
    st, j, _ = _req("GET", "/api/v1/subscriptions/active", None, extra)
    if st != 200 or not (isinstance(j, dict) and j.get("code") == 0 and isinstance(j.get("data"), list)):
        return set()
    gids: set[Any] = set()
    for it in j["data"]:
        if not isinstance(it, dict):
            continue
        gid = it.get("group_id") or ((it.get("group") or {}).get("id") if isinstance(it.get("group"), dict) else None)
        if gid is not None:
            gids.add(gid)
    return gids


def _sub2api_available_groups(_req, extra: dict[str, str]) -> list[dict[str, Any]]:
    st, j, _ = _req("GET", "/api/v1/groups/available", None, extra)
    if st != 200 or not (isinstance(j, dict) and j.get("code") == 0):
        return []
    raw = j.get("data")
    if isinstance(raw, dict):
        raw = raw.get("items") or raw.get("groups") or []
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    for g in raw:
        if not isinstance(g, dict) or g.get("id") is None:
            continue
        status = str(g.get("status") or "active").lower()
        if status in ("disabled", "inactive"):
            continue
        name = str(g.get("name") or g["id"]).strip()
        rate = _num_val(g.get("rate_multiplier") if "rate_multiplier" in g else g.get("ratio"))
        out.append({
            "id": g["id"],
            "name": name,
            "platform": str(g.get("platform") or "").strip().lower(),
            "rate_multiplier": rate,
            "is_exclusive": bool(g.get("is_exclusive")),
            "subscription_type": str(g.get("subscription_type") or "").strip(),
        })
    return out


def _sub2api_switch_key_group(_req, extra: dict[str, str], key_id: Any, key_name: str, gid: Any) -> bool:
    if key_id is None or gid is None:
        return False
    st, j, _ = _req("PUT", f"/api/v1/keys/{key_id}", {"name": key_name or "radar-probe", "group_id": gid}, extra)
    return st == 200 and isinstance(j, dict) and j.get("code") == 0


def _sub2api_mint_or_get_key(
    _req,
    extra: dict[str, str],
    default_gid: Any = None,
) -> tuple[str | None, Any, str, Any, str]:
    """Return `(api_key, key_id, key_name, bound_gid, err)` on Sub2API."""
    st_l, j_l, _ = _req("GET", "/api/v1/keys?page=1&page_size=20", None, extra)
    items = _parse_token_items(j_l) if st_l == 200 else []
    fallback: tuple[str, Any, str, Any] | None = None
    for pref in ("radar-probe", "radar-probe-u"):
        for it in items:
            if str(it.get("status") or "active").lower() not in ("active", "1", ""):
                continue
            rk = str(it.get("key") or "").strip()
            if not rk or "*" in rk or len(rk) < 16:
                continue
            name = str(it.get("name") or "").strip()
            if name == pref:
                return _norm_sk(rk), it.get("id"), name, it.get("group_id"), ""
    for it in items:
        if str(it.get("status") or "active").lower() not in ("active", "1", ""):
            continue
        rk = str(it.get("key") or "").strip()
        if rk and "*" not in rk and len(rk) >= 16:
            fallback = (_norm_sk(rk), it.get("id"), str(it.get("name") or "radar-probe"), it.get("group_id"))
            break

    payload: dict[str, Any] = {"name": "radar-probe"}
    if default_gid is not None:
        payload["group_id"] = default_gid
    st_c, j_c, err_c = _req("POST", "/api/v1/keys", payload, extra)
    if (st_c != 200 or not (isinstance(j_c, dict) and j_c.get("code") == 0)) and "group_id" in payload:
        st_c, j_c, err_c = _req("POST", "/api/v1/keys", {"name": "radar-probe"}, extra)
    if st_c == 200 and isinstance(j_c, dict) and j_c.get("code") == 0 and isinstance(j_c.get("data"), dict):
        d = j_c["data"]
        rk = str(d.get("key") or "").strip()
        if rk and "*" not in rk and len(rk) >= 16:
            return _norm_sk(rk), d.get("id"), str(d.get("name") or "radar-probe"), d.get("group_id"), ""

    if fallback:
        return fallback[0], fallback[1], fallback[2], fallback[3], ""
    msg = str((j_c or {}).get("message") or err_c or f"HTTP {st_c}")[:100]
    return None, None, "radar-probe", None, msg


def _select_sub2api_probe_groups(groups: list[dict[str, Any]], sub_gids: set[Any], max_groups: int = 6) -> list[dict[str, Any]]:
    """Select up to `max_groups` representative groups across platforms for low-overhead enumeration."""
    ordered = sorted(
        groups,
        key=lambda g: (
            0 if g["id"] in sub_gids else 1,
            0 if (g.get("rate_multiplier") is not None and g["rate_multiplier"] == 0) else 1,
            1 if _NON_CHAT_GROUP_RE.search(g["name"]) else 0,
            g["rate_multiplier"] if g.get("rate_multiplier") is not None else 999.0,
            str(g["name"]),
        ),
    )
    picked: list[dict[str, Any]] = []
    seen_ids: set[Any] = set()
    seen_plats: set[str] = set()
    for g in ordered:
        plat = g.get("platform") or "_none"
        if plat not in seen_plats and len(picked) < max_groups:
            seen_plats.add(plat)
            seen_ids.add(g["id"])
            picked.append(g)
    for g in ordered:
        if g["id"] not in seen_ids and len(picked) < max_groups:
            seen_ids.add(g["id"])
            picked.append(g)
    return picked


def _collect_sub2api_catalog(
    _req,
    extra: dict[str, str],
    *,
    api_origins: list[str],
    api_key: str,
    key_id: Any,
    key_name: str,
    bound_gid: Any,
    groups: list[dict[str, Any]],
    sub_gids: set[Any],
    ua: str,
    timeout: float,
    models_fetcher: Callable[[str, str, str, float], tuple[int, list[str], str]],
) -> tuple[str, list[dict[str, Any]], dict[Any, list[str]], list[str], str]:
    """Enumerate `/v1/models` across representative groups without modifying billing balance."""
    api_base = api_origins[0]
    group_models: dict[Any, list[str]] = {}
    all_models: list[str] = []
    seen_m: set[str] = set()
    targets = _select_sub2api_probe_groups(groups, sub_gids, max_groups=6)
    bound_name = next((g["name"] for g in groups if g.get("id") == bound_gid), "") or (targets[0]["name"] if targets else "default")

    def _add_models(mods: list[str]) -> None:
        for m in mods:
            ml = m.lower()
            if ml not in seen_m:
                seen_m.add(ml)
                all_models.append(m)

    if not targets:
        api_base, st_m, mods, _ = _fetch_v1_models_multi(api_origins, api_key, ua, timeout, models_fetcher)
        if st_m == 200:
            _add_models(mods)
        return api_base, groups, group_models, all_models, bound_name

    for g in targets:
        gid = g["id"]
        if gid != bound_gid:
            if _sub2api_switch_key_group(_req, extra, key_id, key_name, gid):
                bound_gid = gid
                bound_name = g["name"]
            else:
                continue
        api_base, st_m, mods, _ = _fetch_v1_models_multi(api_origins, api_key, ua, timeout, models_fetcher)
        if st_m == 200:
            g["models_count"] = len(mods)
            group_models[gid] = mods
            _add_models(mods)
    if not group_models and not all_models:
        api_base, st_m, mods, _ = _fetch_v1_models_multi(api_origins, api_key, ua, timeout, models_fetcher)
        if st_m == 200:
            _add_models(mods)
    return api_base, groups, group_models, all_models, bound_name


def _pick_sub2api_candidates(
    groups: list[dict[str, Any]],
    group_models: dict[Any, list[str]],
    all_models: list[str],
    snap_free: list[str],
    quota: int,
    sub_gids: set[Any],
    max_models: int = 3,
) -> list[tuple[str, dict[str, Any] | None, bool]]:
    """Build up to `max_models` `(model, group, is_free)` candidates prioritizing active sub / 0x / cheap chat models."""
    by_gid = {g["id"]: g for g in groups if g.get("id") is not None}
    out: list[tuple[str, dict[str, Any] | None, bool]] = []
    seen: set[str] = set()
    free_set = {m.lower() for m in snap_free}

    ranked_gids = [g["id"] for g in _select_sub2api_probe_groups(groups, sub_gids, max_groups=len(groups) or 6)]
    if not group_models and all_models:
        cands = _pick_test_models(all_models, snap_free, [], quota, max_models=max_models)
        return [(m, groups[0] if groups else None, f) for m, f in cands]

    def _model_is_free(m: str, g: dict[str, Any] | None) -> bool:
        ml = m.lower()
        if ml in free_set or "free" in ml:
            return True
        return bool(g and g.get("rate_multiplier") == 0)

    # Pass 1: priority low-cost chat models found in any discovered group
    prio_rank = {m: i for i, m in enumerate(PRIORITY_MODELS)}
    canon_rank = {P.canonical_model(m): i for i, m in enumerate(PRIORITY_MODELS)}
    scored: list[tuple[int, int, int, int, str, dict[str, Any] | None, bool]] = []
    for gi, gid in enumerate(ranked_gids):
        g = by_gid.get(gid)
        if g and _NON_CHAT_GROUP_RE.search(g["name"]):
            continue
        for m in group_models.get(gid, []):
            if not _is_chat_model(m):
                continue
            is_free = _model_is_free(m, g)
            if quota <= 0 and (gid not in sub_gids) and not is_free:
                continue
            ml = m.lower()
            pr = prio_rank.get(ml, canon_rank.get(P.canonical_model(m), 999))
            scored.append((0 if is_free else 1, 0 if gid in sub_gids else 1, pr, gi, m, g, is_free))
    scored.sort(key=lambda x: x[:5])
    for _, _, _, _, m, g, is_free in scored:
        ml = m.lower()
        if ml not in seen and len(out) < max_models:
            seen.add(ml)
            out.append((m, g, is_free))
    return out


def _sub2api_auth_plaza_models(_req, extra: dict[str, str]) -> list[str]:
    """Fallback when `/v1/models` returns empty at $0 balance: query authenticated Sub2API plaza/pricing endpoints."""
    out: list[str] = []
    seen: set[str] = set()

    def _add(m: Any) -> None:
        s = str(m or "").strip()
        if s and not _CAT_SECRET_RE.search(s) and VM.is_valid_model(s) and s.lower() not in seen:
            seen.add(s.lower())
            out.append(s)

    def _scan_items(arr: Any) -> None:
        if not isinstance(arr, list):
            return
        for it in arr:
            if isinstance(it, dict):
                if isinstance(it.get("models"), list):
                    _scan_items(it["models"])
                else:
                    _add(it.get("model_id") or it.get("model_name") or it.get("id") or it.get("name"))
            elif isinstance(it, str):
                _add(it)

    for path in ("/api/v1/model-plaza", "/api/v1/pricing-models", "/api/v1/channels/available"):
        st, j, _ = _req("GET", path, None, extra)
        if st != 200 or not isinstance(j, dict):
            continue
        parsed = A.sub2api(j)
        if parsed and isinstance(parsed[0], dict):
            for row in parsed[0].get("data") or []:
                if isinstance(row, dict):
                    _add(row.get("model_name"))
        d = j.get("data")
        if isinstance(d, dict):
            _scan_items(d.get("models"))
            _scan_items(d.get("items"))
            _scan_items(d.get("groups"))
        elif isinstance(d, list):
            _scan_items(d)
        if out:
            break
    return out


def _probe_sub2api_station(
    domain: str,
    *,
    ua: str,
    timeout: float,
    auth_entry: dict[str, Any] | None,
    acct_entry: dict[str, Any] | None,
    raw_snap: dict[str, Any] | None,
    email_cfg: dict[str, Any] | None,
    email_router: Any,
    code_timeout: float,
    req_factory: Callable[..., Any],
    suite_runner: Callable[..., dict[str, Any]],
    models_fetcher: Callable[[str, str, str, float], tuple[int, list[str], str]],
    catalog_only: bool,
) -> dict[str, Any]:
    """Run Sub2API auth -> balance/subscriptions -> group-bound `/v1/keys` -> `/v1/models` catalog -> optional live probe."""
    gw_origin = _resolve_sub2api_origin(domain, auth_entry, acct_entry, raw_snap)
    _req = _call_req_factory(req_factory, domain, ua, timeout, base_origin=gw_origin)
    has_creds = _has_existing_creds(auth_entry, acct_entry)

    st_pub, j_pub, err_pub = _req("GET", "/api/v1/settings/public")
    pub_data = j_pub.get("data") if (st_pub == 200 and isinstance(j_pub, dict) and j_pub.get("code") == 0 and isinstance(j_pub.get("data"), dict)) else None
    if not has_creds:
        if pub_data is None:
            return {"domain": domain, "status": "status_err", "reason": str(err_pub or f"HTTP {st_pub}")[:80]}
        gate = SR.classify_sub2api_gate(pub_data)
        if gate != "open_no_verify" and not (gate == "email_only_no_turnstile" and email_cfg is not None):
            return {"domain": domain, "status": "skip_gate", "reason": f"gate={gate}"}
    else:
        gate = SR.classify_sub2api_gate(pub_data) if pub_data is not None else ""

    cred_src = auth_entry if (isinstance(auth_entry, dict) and ((auth_entry.get("username") or auth_entry.get("email") or auth_entry.get("login_email")) and auth_entry.get("password"))) else (
        acct_entry if (isinstance(acct_entry, dict) and ((acct_entry.get("username") or acct_entry.get("email") or acct_entry.get("login_email")) and acct_entry.get("password"))) else None
    )
    email_or_user = str((cred_src or {}).get("email") or (cred_src or {}).get("login_email") or (cred_src or {}).get("username") or "").strip()
    pwd = str((cred_src or {}).get("password") or "").strip()
    stored_tok = str((auth_entry or acct_entry or {}).get("access_token") or "").strip()
    stored_rt = str((auth_entry or acct_entry or {}).get("refresh_token") or "").strip()
    fresh_reg_tok = ""
    new_acct: dict[str, Any] | None = None

    if not has_creds:
        if gate == "email_only_no_turnstile":
            if email_cfg is None:
                return {"domain": domain, "status": "skip_gate", "reason": f"gate={gate}"}
            site_nm = str((pub_data or {}).get("site_name") or "")
            reg_res = SR._sub2api_send_and_register(
                domain, gw_origin, email_cfg, ua, timeout, code_timeout,
                site_name=site_nm, email_router=email_router, req_fn=_req, require_pricing=False,
            )
            if not reg_res.get("ok"):
                if reg_res.get("skipped_captcha"):
                    return {"domain": domain, "status": "skip_gate", "reason": str(reg_res.get("reason") or "skipped_captcha")}
                return {"domain": domain, "status": f"email_{reg_res.get('step') or 'err'}", "reason": str(reg_res.get("reason") or "")[:100]}
            ra = reg_res["auth"]
            email_or_user = str(ra.get("email") or "")
            pwd = str(ra.get("password") or "")
            fresh_reg_tok = str(ra.get("access_token") or "")
            stored_rt = str(ra.get("refresh_token") or "")
            new_acct = {
                "system": "sub2api",
                "gateway_url": gw_origin,
                "email": email_or_user,
                "username": email_or_user,
                "password": pwd,
                "created_at": R.now_iso(),
            }
            if ra.get("user_id") is not None:
                new_acct["user_id"] = ra["user_id"]
        else:
            ok_r, reason_r, reg_info = _sub2api_open_register(_req, domain)
            if not ok_r:
                st_out, _, msg_out = reason_r.partition(":")
                return {"domain": domain, "status": st_out, "reason": msg_out}
            email_or_user = reg_info["email"]
            pwd = reg_info["password"]
            rd = reg_info["reg_data"]
            fresh_reg_tok = str(rd.get("access_token") or rd.get("token") or "").strip()
            stored_rt = str(rd.get("refresh_token") or "").strip()
            new_acct = {
                "system": "sub2api",
                "gateway_url": gw_origin,
                "email": email_or_user,
                "username": email_or_user,
                "password": pwd,
                "created_at": R.now_iso(),
            }

    extra: dict[str, str] = {}
    logged_in = False
    before_quota: int | None = None
    after_quota: int | None = None
    api_key: str | None = None
    token_id: Any = None
    key_name = "radar-probe"
    chosen_group_name = "default"
    chosen_model: str | None = None
    is_free_model = False
    proto = "openai"
    fp_rep: dict[str, Any] = {}
    tool_rep: dict[str, Any] | None = None
    think_rep: dict[str, Any] | None = None
    catalog_rec: dict[str, Any] | None = None
    quota = 0

    try:
        ok_a, tok_a, extra, me, err_a = _sub2api_authenticate(
            _req, email_or_user=email_or_user, pwd=pwd, access_token=stored_tok, refresh_token=stored_rt, fresh_reg_tok=fresh_reg_tok,
        )
        if not ok_a:
            st_a, _, msg_a = err_a.partition(":")
            if st_a == "login_captcha":
                return {"domain": domain, "status": "skip_gate", "reason": msg_a, "account": new_acct}
            return {"domain": domain, "status": "auth_err", "reason": err_a, "account": new_acct}
        logged_in = True
        quota = _sub2api_balance_to_quota(me)
        if new_acct is not None and me and me.get("id") is not None:
            new_acct["user_id"] = me["id"]

        sub_gids = _sub2api_active_sub_gids(_req, extra)
        groups = _sub2api_available_groups(_req, extra)
        pref_gid = next((g["id"] for g in _select_sub2api_probe_groups(groups, sub_gids, max_groups=1)), None)

        api_key, token_id, key_name, bound_gid, key_err = _sub2api_mint_or_get_key(_req, extra, default_gid=pref_gid)
        if not api_key:
            return {"domain": domain, "status": "token_err", "reason": key_err, "quota": quota, "account": new_acct}
        before_quota = quota

        origins = [gw_origin] + ([f"https://{domain}"] if gw_origin != f"https://{domain}" else [])
        api_base, groups, group_models, all_models, chosen_group_name = _collect_sub2api_catalog(
            _req, extra, api_origins=origins, api_key=api_key, key_id=token_id, key_name=key_name,
            bound_gid=bound_gid, groups=groups, sub_gids=sub_gids, ua=ua, timeout=timeout, models_fetcher=models_fetcher,
        )
        cat_source = "authenticated_sub2api_v1_models"
        if not all_models:
            plaza_mods = _sub2api_auth_plaza_models(_req, extra)
            if plaza_mods:
                all_models = plaza_mods
                cat_source = "authenticated_sub2api_plaza"
        if not _snap_has_quotes(raw_snap) or catalog_only:
            catalog_rec = _build_closed_catalog_record(domain, "sub2api", all_models, groups=groups, source=cat_source)

        if catalog_only:
            return {
                "domain": domain,
                "status": "catalog_collected" if catalog_rec else "catalog_empty",
                "reason": f"models={len(all_models)} groups={len(groups)}",
                "quota": quota,
                "account": new_acct,
                "key_info": {"base_url": api_base, "api_key": api_key, "token_id": token_id, "group": chosen_group_name, "quota": quota, "minted_at": R.now_iso()},
                "catalog": catalog_rec,
            }

        snap_free = _find_free_models(raw_snap)
        cands = _pick_sub2api_candidates(groups, group_models, all_models, snap_free, quota, sub_gids, max_models=3)
        if not cands:
            return {
                "domain": domain,
                "status": "catalog_collected" if catalog_rec else ("zero_quota_skip" if (quota <= 0 and not sub_gids) else "no_model_skip"),
                "reason": f"models={len(all_models)} quota={quota} no_testable_model",
                "quota": quota,
                "account": new_acct,
                "key_info": {"base_url": api_base, "api_key": api_key, "token_id": token_id, "group": chosen_group_name, "quota": quota, "minted_at": R.now_iso()},
                "catalog": catalog_rec,
            }

        for cand_m, cand_g, cand_free in cands:
            chosen_model, is_free_model = cand_m, cand_free
            if cand_g and cand_g["id"] is not None:
                _sub2api_switch_key_group(_req, extra, token_id, key_name, cand_g["id"])
                chosen_group_name = cand_g["name"]
            proto = VM.detect_protocol(chosen_model, "auto")
            fp_rep = suite_runner(api_base, api_key, chosen_model, protocol=proto, checks=["fingerprint"])
            fp_res = next((r for r in (fp_rep.get("results") or []) if r.get("id") == "fingerprint"), None) or {}
            fp_ev = fp_res.get("evidence") if isinstance(fp_res.get("evidence"), dict) else {}
            fp_http = fp_ev.get("http_status")
            if fp_res.get("status") == "fail" and fp_http in (400, 404, 405, 500, 501) and proto != "openai":
                proto = "openai"
                fp_rep = suite_runner(api_base, api_key, chosen_model, protocol="openai", checks=["fingerprint"])
                fp_res = next((r for r in (fp_rep.get("results") or []) if r.get("id") == "fingerprint"), None) or {}
                fp_ev = fp_res.get("evidence") if isinstance(fp_res.get("evidence"), dict) else {}
                fp_http = fp_ev.get("http_status")
            if fp_res.get("status") in ("pass", "warn") or fp_http in (200, 401, 402, 429):
                break

        fp_res = next((r for r in (fp_rep.get("results") or []) if r.get("id") == "fingerprint"), None) or {}
        eff_quota = max(quota, 500000) if sub_gids else quota
        if fp_res.get("status") in ("pass", "warn") and eff_quota >= 50000:
            tool_rep = suite_runner(api_base, api_key, chosen_model, protocol=proto, checks=["tool"])
        if fp_res.get("status") in ("pass", "warn") and chosen_model and "claude" in chosen_model.lower() and eff_quota >= 250000:
            think_rep = suite_runner(api_base, api_key, chosen_model, protocol=proto, checks=["thinking"])

        st_m2, j_m2, _ = _req("GET", "/api/v1/auth/me", None, extra)
        if st_m2 == 200 and isinstance(j_m2, dict) and j_m2.get("code") == 0 and isinstance(j_m2.get("data"), dict):
            after_quota = _sub2api_balance_to_quota(j_m2["data"])
    finally:
        if logged_in:
            _sub2api_logout_quiet(_req, extra)

    cls_res = _classify_probe_outcome(
        domain, chosen_model or "", proto, fp_rep, tool_rep, think_rep,
        before_quota=before_quota, after_quota=after_quota, free_model_used=is_free_model,
    )
    return _finalize_probe_result(
        domain,
        chosen_model=chosen_model or "",
        target_group=chosen_group_name,
        proto=proto,
        quota=quota,
        after_quota=after_quota,
        api_base=api_base,
        api_key=api_key or "",
        token_id=token_id,
        cls_res=cls_res,
        new_acct=new_acct,
        catalog_rec=catalog_rec,
    )


def _finalize_probe_result(
    domain: str,
    *,
    chosen_model: str,
    target_group: str,
    proto: str,
    quota: int,
    after_quota: int | None,
    api_base: str,
    api_key: str,
    token_id: Any,
    cls_res: dict[str, Any],
    new_acct: dict[str, Any] | None,
    catalog_rec: dict[str, Any] | None = None,
) -> dict[str, Any]:
    key_info = {
        "base_url": api_base,
        "api_key": api_key,
        "token_id": token_id,
        "group": target_group,
        "quota": after_quota if after_quota is not None else quota,
        "tested_model": chosen_model,
        "minted_at": R.now_iso(),
    }
    now_iso = R.now_iso()
    verif_event = None
    probe_rec = None
    if cls_res["verdict"] in V.VALID_VERDICTS:
        verif_event = V.make_event(
            domain=domain,
            model=chosen_model,
            group=target_group,
            verdict=cls_res["verdict"],
            source_type="self_probe",
            source_name="agentied",
            verified_at=now_iso,
            tier=cls_res["tier"],
            summary=cls_res["summary"],
            metrics=cls_res["metrics"],
            proof_url=f"https://agentied.work/site/{domain}/",
        )
        probe_rec = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "domain": domain,
            "canonical": P.canonical_model(chosen_model),
            "model": chosen_model,
            "group": target_group,
            "protocol": proto,
            "mode": "auth" if cls_res["verdict"] in ("authentic", "fake") else "check",
            "ok": bool(cls_res["probe_ok"]),
            "ttft_ms": cls_res["metrics"].get("ttft_ms") or cls_res["metrics"].get("latency_ms"),
            "total_ms": cls_res["metrics"].get("latency_ms"),
            "calls": cls_res["metrics"].get("calls") or 1,
        }
        if cls_res["verdict"] == "authentic":
            probe_rec["auth_pass"] = True
            probe_rec["tamper_accepted"] = False
            probe_rec["verified_tier"] = "L1"
        elif cls_res["verdict"] == "fake":
            probe_rec["auth_pass"] = False
            probe_rec["tamper_accepted"] = True
            probe_rec["verified_tier"] = "L0"

    return {
        "domain": domain,
        "status": cls_res["outcome"],
        "verdict": cls_res["verdict"],
        "model": chosen_model,
        "group": target_group,
        "quota": quota,
        "reason": cls_res["summary"],
        "metrics": cls_res["metrics"],
        "account": new_acct,
        "key_info": key_info,
        "verif_event": verif_event,
        "probe_rec": probe_rec,
        "catalog": catalog_rec,
    }


def _extract_pricing_catalog(
    _req,
    extra: dict[str, str],
    *,
    exclude_group: str = "",
) -> tuple[list[str], list[str], list[str], list[str], list[dict[str, Any]]]:
    """Fetch authenticated `/api/pricing` + `/api/user/self/groups`, including non-chat media models for closed catalogs."""
    pc, pj, _ = _req("GET", "/api/pricing", None, extra)
    gc, gj, _ = _req("GET", "/api/user/self/groups", None, extra)
    pdoc = pj if (pc == 200 and isinstance(pj, dict)) else None
    gdoc = gj if (gc == 200 and isinstance(gj, dict)) else None
    snap_free = _find_free_models({"pricing": pdoc}) if pdoc else []
    snap_all = _snap_chat_models({"pricing": pdoc}) if pdoc else []
    all_raw_models: list[str] = []
    if pdoc and isinstance(pdoc.get("data"), list):
        for it in pdoc["data"]:
            if isinstance(it, dict):
                mn = str(it.get("model_name") or "").strip()
                if mn:
                    all_raw_models.append(mn)
    groups_ordered = _extract_allowed_groups(pdoc, gdoc, exclude_group=exclude_group)
    gr = pdoc.get("group_ratio") if (pdoc and isinstance(pdoc.get("group_ratio"), dict)) else {}
    gd = gdoc.get("data") if (gdoc and isinstance(gdoc.get("data"), dict)) else {}
    group_dicts: list[dict[str, Any]] = []
    for gname in groups_ordered:
        r = _num_val(gr.get(gname))
        if r is None and isinstance(gd.get(gname), dict):
            r = _num_val(gd[gname].get("ratio"))
        elif r is None and gname in gd:
            r = _num_val(gd.get(gname))
        entry: dict[str, Any] = {"name": gname}
        if r is not None:
            entry["ratio"] = r
        group_dicts.append(entry)
    return snap_free, snap_all, groups_ordered, all_raw_models, group_dicts


def probe_one_station(
    domain: str,
    *,
    ua: str,
    timeout: float = 10.0,
    auth_entry: dict[str, Any] | None = None,
    acct_entry: dict[str, Any] | None = None,
    key_entry: dict[str, Any] | None = None,
    raw_snap: dict[str, Any] | None = None,
    email_cfg: dict[str, Any] | None = None,
    email_router: Any = None,
    code_timeout: float = 45.0,
    catalog_only: bool = False,
    req_factory: Callable[..., Any] = _make_station_requester,
    suite_runner: Callable[..., dict[str, Any]] = VM.run_suite,
    models_fetcher: Callable[[str, str, str, float], tuple[int, list[str], str]] = _fetch_v1_models,
) -> dict[str, Any]:
    """Register/login -> check balance/checkin -> mint API key -> collect closed catalog / live test -> safe verdict."""
    if _is_sub2api_target(auth_entry, acct_entry, raw_snap):
        return _probe_sub2api_station(
            domain,
            ua=ua,
            timeout=timeout,
            auth_entry=auth_entry,
            acct_entry=acct_entry,
            raw_snap=raw_snap,
            email_cfg=email_cfg,
            email_router=email_router,
            code_timeout=code_timeout,
            req_factory=req_factory,
            suite_runner=suite_runner,
            models_fetcher=models_fetcher,
            catalog_only=catalog_only,
        )

    _req = req_factory(domain, ua, timeout)
    st_snap = (raw_snap or {}).get("status") if isinstance(raw_snap, dict) else {}
    if not isinstance(st_snap, dict):
        st_snap = {}
    checkin_enabled = bool(st_snap.get("checkin_enabled"))
    snap_free = _find_free_models(raw_snap)
    snap_all = _snap_chat_models(raw_snap)
    server_addr_hint: str | None = None
    need_catalog = catalog_only or (not _snap_has_quotes(raw_snap))
    raw_sys = str((raw_snap or {}).get("system") or (auth_entry or {}).get("system") or "new-api").lower()

    has_existing_creds = _has_existing_creds(auth_entry, acct_entry)

    # Pre-gate check on unverified candidates (strictly zero bypass!)
    detected_gate: str | None = None
    st_obj: Any = None
    if not has_existing_creds or not st_snap:
        sc, sj, serr = _req("GET", "/api/status")
        st_obj = sj.get("data") if isinstance(sj, dict) and isinstance(sj.get("data"), dict) else sj
        if not has_existing_creds:
            detected_gate = SR.classify_gate(st_obj, sc)
            if sc != 200 or not isinstance(sj, dict) or detected_gate == "non_newapi_or_unreachable":
                ps, pj, _ = _req("GET", "/api/v1/settings/public")
                pdata = pj.get("data") if (ps == 200 and isinstance(pj, dict) and pj.get("code") == 0 and isinstance(pj.get("data"), dict)) else None
                if pdata and any(k in pdata for k in ("registration_enabled", "email_verify_enabled", "turnstile_enabled", "model_plaza_enabled")):
                    return _probe_sub2api_station(
                        domain, ua=ua, timeout=timeout, auth_entry=auth_entry, acct_entry=acct_entry,
                        raw_snap={"system": "sub2api"}, email_cfg=email_cfg, email_router=email_router,
                        code_timeout=code_timeout, req_factory=req_factory, suite_runner=suite_runner,
                        models_fetcher=models_fetcher, catalog_only=catalog_only,
                    )
                if sc != 200 or not isinstance(sj, dict):
                    return {"domain": domain, "status": "status_err", "reason": str(serr or f"HTTP {sc}")[:80]}
            if detected_gate != "open_no_verify" and not (detected_gate == "email_only_no_turnstile" and email_cfg is not None):
                return {"domain": domain, "status": "skip_gate", "reason": f"gate={detected_gate}"}
        if isinstance(st_obj, dict):
            checkin_enabled = checkin_enabled or bool(SR._flag(st_obj.get("checkin_enabled")))
            sa = P.sanitize_station_url(st_obj.get("server_address"), domain)
            if sa and sa.startswith("https://"):
                server_addr_hint = sa.rstrip("/")

    # Determine credentials or register brand-new observer account
    cred_src = next(
        (
            src for src in (auth_entry, acct_entry)
            if isinstance(src, dict) and (src.get("username") or src.get("email") or src.get("login_email")) and src.get("password")
        ),
        None,
    )
    uname = str(cred_src.get("username") or cred_src.get("email") or cred_src.get("login_email") or "") if cred_src else None
    pwd = str(cred_src["password"]) if cred_src else None
    sys_tok = str(auth_entry.get("access_token") or "").strip() if (not cred_src and isinstance(auth_entry, dict)) else ""
    uid: Any = (cred_src or auth_entry or {}).get("user_id")

    new_acct: dict[str, Any] | None = None
    if not cred_src and not sys_tok:
        if detected_gate == "email_only_no_turnstile":
            if email_cfg is None:
                return {"domain": domain, "status": "skip_gate", "reason": f"gate={detected_gate}"}
            site_nm = str((st_obj or {}).get("system_name") or st_snap.get("system_name") or "") if isinstance(st_obj, dict) else str(st_snap.get("system_name") or "")
            reg_res = SR.register_with_email_observer(
                domain,
                email_cfg,
                ua,
                timeout,
                code_timeout,
                site_name=site_nm,
                email_router=email_router,
                req_fn=_req,
            )
            if not reg_res.get("ok"):
                if reg_res.get("skipped_captcha"):
                    return {"domain": domain, "status": "skip_gate", "reason": str(reg_res.get("reason") or "skipped_captcha")}
                return {"domain": domain, "status": f"email_{reg_res.get('step') or 'err'}", "reason": str(reg_res.get("reason") or "")[:100]}
            uname = str(reg_res["username"])
            pwd = str(reg_res["password"])
            new_acct = {
                "username": uname,
                "password": pwd,
                "email_inbox": str(reg_res.get("inbox") or ""),
                "created_at": R.now_iso(),
            }
        else:
            uname = "rd" + secrets.token_hex(4)
            pwd = "Rd!" + secrets.token_hex(6)
            sr_code, sj_reg, serr_reg = _req("POST", "/api/user/register", {"username": uname, "password": pwd, "password2": pwd})
            msg_r = str((sj_reg or {}).get("message") or serr_reg or f"HTTP {sr_code}")[:100]
            if sr_code != 200 or not (isinstance(sj_reg, dict) and sj_reg.get("success")):
                if SR._CAPTCHA_HINT_RE.search(msg_r) or _GATE_ABORT_MSG_RE.search(msg_r):
                    return {"domain": domain, "status": "skip_gate", "reason": f"register_gated: {msg_r}"}
                return {"domain": domain, "status": "register_err", "reason": msg_r}
            new_acct = {"username": uname, "password": pwd, "created_at": R.now_iso()}

    extra: dict[str, str] = {}
    logged_in = False
    before_quota: int | None = None
    after_quota: int | None = None
    api_key: str | None = None
    token_id: Any = None
    target_group = "default"
    quota = 0
    catalog_rec: dict[str, Any] | None = None
    chosen_model = ""
    is_free_model = False
    proto = "openai"
    fp_rep: dict[str, Any] = {}
    tool_rep: dict[str, Any] | None = None
    think_rep: dict[str, Any] | None = None
    api_base = f"https://{domain}"

    try:
        if uname and pwd:
            sl_code, jl, err_l = _req("POST", "/api/user/login", {"username": uname, "password": pwd})
            if sl_code != 200 or not (isinstance(jl, dict) and jl.get("success")):
                msg_l = str((jl or {}).get("message") or err_l or f"HTTP {sl_code}")[:100]
                if SR._CAPTCHA_HINT_RE.search(msg_l):
                    return {"domain": domain, "status": "skip_gate", "reason": f"login_captcha: {msg_l}", "account": new_acct}
                return {"domain": domain, "status": "auth_err", "reason": f"login: {msg_l}", "account": new_acct}
            logged_in = True
            ldata = jl.get("data") if isinstance(jl.get("data"), dict) else {}
            uobj = ldata.get("user") if isinstance(ldata.get("user"), dict) else ldata
            uid = uobj.get("id") or uid
            jwt = str(ldata.get("access_token") or ldata.get("token") or "").strip()
            if uid is not None:
                extra["New-Api-User"] = str(uid)
            if jwt:
                extra["Authorization"] = jwt if jwt.lower().startswith("bearer ") else f"Bearer {jwt}"
        elif sys_tok:
            extra["Authorization"] = sys_tok if sys_tok.lower().startswith("bearer ") else f"Bearer {sys_tok}"
            if uid is not None:
                extra["New-Api-User"] = str(uid)
        else:
            return {"domain": domain, "status": "auth_err", "reason": "no_credentials"}

        ok_self, quota, target_group, self_uid, err_self = _read_self_user(_req, extra)
        if not ok_self:
            return {"domain": domain, "status": "auth_err", "reason": f"self: {err_self}", "account": new_acct}
        if self_uid is not None:
            uid = self_uid
            extra["New-Api-User"] = str(self_uid)
        if new_acct is not None:
            new_acct["user_id"] = uid
            new_acct["group"] = target_group

        if quota <= 0 and checkin_enabled:
            _req("POST", "/api/user/checkin", {}, extra)
            ok2, q2, g2, _, _ = _read_self_user(_req, extra)
            if ok2:
                quota, target_group = q2, g2

        # For closed or uncached stations, inspect authenticated /api/pricing & /api/user/self/groups
        auth_groups: list[str] = []
        auth_p_models: list[str] = []
        auth_group_dicts: list[dict[str, Any]] = []
        if not snap_all or (quota <= 0 and not snap_free) or need_catalog:
            af, aa, ag, auth_p_models, auth_group_dicts = _extract_pricing_catalog(_req, extra)
            if af and not snap_free:
                snap_free = af
            if aa and not snap_all:
                snap_all = aa
            auth_groups = ag

        if quota <= 0 and not snap_free and not need_catalog:
            return {
                "domain": domain,
                "status": "zero_quota_skip",
                "reason": "quota=0 and no free_model",
                "quota": quota,
                "account": new_acct,
            }

        api_key, token_id, tok_err = _mint_or_get_key(_req, extra, quota, target_group)
        if not api_key and ("group" in tok_err.lower() or "分组" in tok_err or "permission" in tok_err.lower()):
            if not auth_groups:
                _, _, auth_groups, auth_p_models, auth_group_dicts = _extract_pricing_catalog(_req, extra, exclude_group=target_group)
            for alt_grp in auth_groups:
                if alt_grp != target_group:
                    api_key, token_id, tok_err = _mint_or_get_key(_req, extra, quota, alt_grp)
                    if api_key:
                        target_group = alt_grp
                        break
        if not api_key:
            if need_catalog:
                catalog_rec = _build_closed_catalog_record(domain, raw_sys, auth_p_models, groups=auth_group_dicts, source="authenticated_pricing")
                if catalog_rec:
                    return {
                        "domain": domain,
                        "status": "catalog_collected",
                        "reason": f"token_err_but_pricing_catalog models={catalog_rec['model_count']}",
                        "quota": quota,
                        "account": new_acct,
                        "catalog": catalog_rec,
                    }
            return {"domain": domain, "status": "token_err", "reason": tok_err, "quota": quota, "account": new_acct}
        before_quota = quota

        origins = [f"https://{domain}"] + ([server_addr_hint] if server_addr_hint else [])
        api_base, m_code, avail_models, m_err = _fetch_v1_models_multi(origins, api_key, ua, timeout, models_fetcher)

        # Fix 2: whenever /v1/models returned 403/404 or empty [], consult authenticated /api/pricing
        if not avail_models and not snap_all:
            af, aa, ag, extra_pm, extra_gd = _extract_pricing_catalog(_req, extra)
            if af and not snap_free:
                snap_free = af
            if aa:
                snap_all = aa
            if ag and not auth_groups:
                auth_groups = ag
            if extra_pm and not auth_p_models:
                auth_p_models = extra_pm
            if extra_gd and not auth_group_dicts:
                auth_group_dicts = extra_gd

        if need_catalog:
            combined_cat = list(avail_models) + [m for m in auth_p_models if m not in avail_models]
            grp_list = auth_group_dicts or ([{"name": target_group}] if target_group else [])
            src_lbl = "authenticated_v1_models" if avail_models else "authenticated_pricing"
            catalog_rec = _build_closed_catalog_record(domain, raw_sys, combined_cat, groups=grp_list, source=src_lbl)

        if catalog_only:
            return {
                "domain": domain,
                "status": "catalog_collected" if catalog_rec else "catalog_empty",
                "reason": f"models={catalog_rec['model_count'] if catalog_rec else 0}",
                "quota": quota,
                "account": new_acct,
                "key_info": {
                    "base_url": api_base, "api_key": api_key, "token_id": token_id,
                    "group": target_group, "quota": quota, "minted_at": R.now_iso(),
                },
                "catalog": catalog_rec,
            }

        cand_models = _pick_test_models(avail_models, snap_free, snap_all, quota, max_models=3)
        if not cand_models:
            reason = f"no_chat_model (v1/models http={m_code} {m_err})"
            return {
                "domain": domain,
                "status": "catalog_collected" if catalog_rec else ("zero_quota_skip" if quota <= 0 else "no_model_skip"),
                "reason": reason,
                "quota": quota,
                "account": new_acct,
                "key_info": {
                    "base_url": api_base, "api_key": api_key, "token_id": token_id,
                    "group": target_group, "quota": quota, "minted_at": R.now_iso(),
                },
                "catalog": catalog_rec,
            }

        # Fix 3: try up to 3 low-cost chat models on 400/404/503 channel unavailability, plus deprecated-group recovery
        chosen_model, is_free_model = cand_models[0]
        proto = VM.detect_protocol(chosen_model, "auto")
        fp_res: dict[str, Any] = {}
        group_retried = False
        idx = 0
        while idx < len(cand_models):
            chosen_model, is_free_model = cand_models[idx]
            proto = VM.detect_protocol(chosen_model, "auto")
            fp_rep = suite_runner(api_base, api_key, chosen_model, protocol=proto, checks=["fingerprint"])
            fp_res = next((r for r in (fp_rep.get("results") or []) if r.get("id") == "fingerprint"), None) or {}
            fp_ev = fp_res.get("evidence") if isinstance(fp_res.get("evidence"), dict) else {}
            fp_http = fp_ev.get("http_status")
            if fp_res.get("status") == "fail" and fp_http in (400, 404, 405, 500, 501) and proto != "openai":
                proto = "openai"
                fp_rep = suite_runner(api_base, api_key, chosen_model, protocol="openai", checks=["fingerprint"])
                fp_res = next((r for r in (fp_rep.get("results") or []) if r.get("id") == "fingerprint"), None) or {}
                fp_ev = fp_res.get("evidence") if isinstance(fp_res.get("evidence"), dict) else {}
                fp_http = fp_ev.get("http_status")

            err_txt = str(fp_ev.get("error") or fp_res.get("summary") or "").lower()
            if (not group_retried) and fp_http == 403 and any(w in err_txt for w in ("deprecated", "弃用", "group", "分组", "permission")):
                group_retried = True
                if not auth_groups:
                    _, _, auth_groups = _fetch_auth_pricing_and_groups(_req, extra, exclude_group=target_group)
                alt_grp = next((g for g in auth_groups if g != target_group), None)
                if alt_grp:
                    new_k, new_tid, _ = _mint_or_get_key(_req, extra, quota, alt_grp)
                    if new_k:
                        api_key, token_id, target_group = new_k, new_tid, alt_grp
                        continue  # retry same model on non-deprecated group

            if fp_res.get("status") in ("pass", "warn") or fp_http in (200, 401, 402, 429):
                break
            idx += 1

        if fp_res.get("status") in ("pass", "warn") and quota >= 50000:
            tool_rep = suite_runner(api_base, api_key, chosen_model, protocol=proto, checks=["tool"])
        if fp_res.get("status") in ("pass", "warn") and "claude" in chosen_model.lower() and quota >= 250000:
            think_rep = suite_runner(api_base, api_key, chosen_model, protocol=proto, checks=["thinking"])

        ok_after, q_after, _, _, _ = _read_self_user(_req, extra)
        if ok_after:
            after_quota = q_after
    finally:
        if logged_in:
            _logout_quiet(_req, extra)

    cls_res = _classify_probe_outcome(
        domain, chosen_model, proto, fp_rep, tool_rep, think_rep,
        before_quota=before_quota, after_quota=after_quota, free_model_used=is_free_model,
    )
    return _finalize_probe_result(
        domain,
        chosen_model=chosen_model,
        target_group=target_group,
        proto=proto,
        quota=quota,
        after_quota=after_quota,
        api_base=api_base,
        api_key=api_key,
        token_id=token_id,
        cls_res=cls_res,
        new_acct=new_acct,
        catalog_rec=catalog_rec,
    )


def _load_raw_snap(domain: str) -> dict[str, Any] | None:
    f = R.RAW / f"{domain}.json.gz"
    if not f.exists():
        return None
    try:
        with gzip.open(f, "rt", encoding="utf-8") as fh:
            d = json.load(fh)
        return d if isinstance(d, dict) else None
    except Exception:  # noqa: BLE001
        return None


def _traffic_rank_key(intel_entry: Any, idx_rank: int = 999_999) -> tuple[int, int, int]:
    """Order stations with verified global traffic ranks ahead of obscure hosts."""
    if not isinstance(intel_entry, dict) or intel_entry.get("shared_host"):
        return (2, 99_999_999, idx_rank)
    rks = [
        int(intel_entry[k])
        for k in ("tranco_rank", "umbrella_rank", "majestic_rank")
        if isinstance(intel_entry.get(k), (int, float)) and not isinstance(intel_entry.get(k), bool) and int(intel_entry[k]) > 0
    ]
    if not rks:
        return (2, 99_999_999, idx_rank)
    best = min(rks)
    return (0 if best <= 2_000_000 else 1, best, idx_rank)


def collect_targets(
    source: str = "all",
    *,
    include_done: bool = False,
    shard: tuple[int, int] | None = None,
    limit: int = 0,
    only: list[str] | None = None,
    yield_only: bool = False,
    catalog_only: bool = False,
) -> list[dict[str, Any]]:
    """Collect prioritized probe targets (`auth-targets`, `stage1-open`, `stage1-email`, `closed-open`, `closed-email`, `closed-all`, or `all`), optionally sharded K/N."""
    auth_map = R.load_auth_targets()
    acct_file = _store_path(PROBE_ACCOUNTS, "probe-accounts.local.json")
    acct_map = SR._load_json(acct_file, {})
    if not isinstance(acct_map, dict):
        acct_map = {}
    intel = SR._load_json(DATA / "intel.json", {})
    idx_doc = SR._load_json(ROOT / "dist" / "station-index.json", {})
    idx_rank: dict[str, int] = {}
    if isinstance(idx_doc, dict) and isinstance(idx_doc.get("rows"), list):
        for i, row in enumerate(idx_doc["rows"]):
            if isinstance(row, dict) and row.get("d"):
                idx_rank[str(row["d"]).lower()] = i
    sub2api_audit = (SR._load_json(DATA / "sub2api-auth-audit.json", {}) or {}).get("stations")
    if not isinstance(sub2api_audit, dict):
        sub2api_audit = {}
    closed_audit = (SR._load_json(DATA / "closed-auth-audit.json", {}) or {}).get("stations")
    if not isinstance(closed_audit, dict):
        closed_audit = {}
    verif_latest = V.load_latest(DATA)
    closed_catalog = load_closed_catalog()["stations"]
    now_dt = datetime.now(timezone.utc)

    def _is_fresh_iso(ts: str) -> bool:
        if not ts:
            return False
        try:
            dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return (now_dt - dt) < timedelta(days=7)
        except ValueError:
            return False

    def _fresh_self_probe(dom: str) -> bool:
        vr = verif_latest.get(dom)
        if not isinstance(vr, dict) or not vr.get("has_self_probe"):
            return False
        ls = vr.get("latest_self")
        return _is_fresh_iso(str((ls or {}).get("verified_at") or ""))

    def _fresh_catalog(dom: str) -> bool:
        cr = closed_catalog.get(dom)
        return isinstance(cr, dict) and _is_fresh_iso(str(cr.get("collected_at") or ""))

    def _sub2api_audit_snap(dom: str, snap: dict[str, Any] | None) -> dict[str, Any] | None:
        if snap is not None:
            return snap
        ae = sub2api_audit.get(dom)
        if isinstance(ae, dict) and ae.get("ok"):
            gw = P.sanitize_station_url(ae.get("gateway_url"), dom)
            return {"system": "sub2api", "gateway_url": gw or f"https://{dom}", "status": {"site_name": ae.get("site_name")}}
        return None

    cands: dict[str, tuple[tuple[Any, ...], dict[str, Any]]] = {}

    if source in ("auth-targets", "all", "closed-all"):
        for dom, entry in sorted(auth_map.items()):
            if not _has_existing_creds(entry, None):
                continue
            snap = _load_raw_snap(dom)
            if source == "closed-all" and _snap_has_quotes(snap):
                continue
            has_u = bool((entry.get("username") or entry.get("email") or entry.get("login_email")) and entry.get("password"))
            free_m = _find_free_models(snap)
            n_models = len(((snap or {}).get("pricing") or {}).get("data") or [])
            age = (intel.get(dom) or {}).get("domain_age_days")
            tr_k = _traffic_rank_key(intel.get(dom), idx_rank.get(dom, 999_999))
            prio = (0, 0 if free_m else 1, tr_k[0], 0 if has_u else 1, tr_k[1], -n_models, dom)
            cands[dom] = (prio, {"domain": dom, "origin": "auth-targets", "snap": _sub2api_audit_snap(dom, snap) if str(entry.get("system") or "").lower() == "sub2api" else snap, "age": age})

    if source in ("stage1-open", "all"):
        for f in sorted(R.RAW.glob("*.json.gz")):
            dom = f.name[:-8]
            if dom in cands:
                continue
            snap = _load_raw_snap(dom)
            if not snap:
                continue
            sysn = str(snap.get("system") or "unknown").lower()
            if sysn not in ("new-api", "one-api-legacy", "sub2api", "unknown"):
                continue
            if sysn == "sub2api":
                ae = sub2api_audit.get(dom)
                if isinstance(ae, dict) and ae.get("ok") and ae.get("gate") != "open_no_verify":
                    continue
            st = snap.get("status") if isinstance(snap.get("status"), dict) else {}
            if (
                SR._flag(st.get("register_enabled")) is False
                or SR._flag(st.get("password_register_enabled")) is False
                or SR._flag(st.get("turnstile_check")) is True
                or SR._flag(st.get("email_verification")) is True
            ):
                continue
            free_m = _find_free_models(snap)
            checkin = bool(SR._flag(st.get("checkin_enabled")))
            n_models = len(((snap or {}).get("pricing") or {}).get("data") or [])
            age = (intel.get(dom) or {}).get("domain_age_days")
            age_v = -int(age) if isinstance(age, (int, float)) else 0
            tr_k = _traffic_rank_key(intel.get(dom), idx_rank.get(dom, 999_999))
            prio = (1, 0 if free_m else (1 if (tr_k[0] <= 1 or checkin) else 2), tr_k[0], tr_k[1], age_v, -n_models, dom)
            cands[dom] = (prio, {"domain": dom, "origin": "stage1-open", "snap": snap, "age": age})

    if source == "stage1-email":
        for f in sorted(R.RAW.glob("*.json.gz")):
            dom = f.name[:-8]
            if dom in cands:
                continue
            if not include_done and (dom in auth_map or dom in acct_map):
                continue
            snap = _load_raw_snap(dom)
            if not snap:
                continue
            sysn = str(snap.get("system") or "unknown").lower()
            if sysn not in ("new-api", "one-api-legacy", "sub2api", "unknown"):
                continue
            if sysn == "sub2api":
                ae = sub2api_audit.get(dom)
                if isinstance(ae, dict) and ae.get("ok") and ae.get("gate") != "email_only_no_turnstile":
                    continue
            st = snap.get("status") if isinstance(snap.get("status"), dict) else {}
            if (
                SR._flag(st.get("register_enabled")) is False
                or SR._flag(st.get("password_register_enabled")) is False
                or SR._flag(st.get("turnstile_check")) is True
                or SR._flag(st.get("email_verification")) is not True
            ):
                continue
            free_m = _find_free_models(snap)
            checkin = bool(SR._flag(st.get("checkin_enabled")))
            q_hint = _new_user_quota_hint(st)
            if yield_only and not (free_m or checkin or (q_hint is not None and q_hint > 0)):
                continue
            n_models = len(((snap or {}).get("pricing") or {}).get("data") or [])
            age = (intel.get(dom) or {}).get("domain_age_days")
            age_v = -int(age) if isinstance(age, (int, float)) else 0
            tr_k = _traffic_rank_key(intel.get(dom), idx_rank.get(dom, 999_999))
            prio = (1, 0 if free_m else (1 if (tr_k[0] <= 1 or checkin) else 2), tr_k[0], tr_k[1], age_v, -n_models, dom)
            cands[dom] = (prio, {"domain": dom, "origin": "stage1-email", "snap": snap, "age": age})

    if source in ("closed-open", "closed-email", "closed-all"):
        want_gate = "email_only_no_turnstile" if source == "closed-email" else "open_no_verify"
        for sys_tag, audit_map in (("sub2api", sub2api_audit), ("new-api", closed_audit)):
            for dom, ae in sorted(audit_map.items()):
                if dom in cands or not isinstance(ae, dict) or ae.get("gate") != want_gate:
                    continue
                is_ok = bool(ae.get("ok")) if sys_tag == "sub2api" else (ae.get("status_http") == 200 or bool(ae.get("ok")))
                if not is_ok:
                    continue
                if source == "closed-email" and (not include_done) and (dom in auth_map or dom in acct_map):
                    continue
                snap = _load_raw_snap(dom)
                if _snap_has_quotes(snap):
                    continue
                if snap is None:
                    snap = {
                        "system": sys_tag,
                        "gateway_url": P.sanitize_station_url(ae.get("gateway_url"), dom) or f"https://{dom}",
                        "status": {"site_name": ae.get("site_name")},
                    }
                age = (intel.get(dom) or {}).get("domain_age_days")
                age_v = -int(age) if isinstance(age, (int, float)) else 0
                tr_k = _traffic_rank_key(intel.get(dom), idx_rank.get(dom, 999_999))
                prio = (1, 0 if sys_tag == "sub2api" else 1, tr_k[0], tr_k[1], age_v, 0, dom)
                cands[dom] = (prio, {"domain": dom, "origin": source, "snap": snap, "age": age})

    ordered = [item for _, item in sorted(cands.values(), key=lambda x: x[0])]
    if only:
        want = {R.norm_domain(x) for x in only if R.norm_domain(x)}
        ordered = [t for t in ordered if t["domain"] in want]
    if not include_done:
        ordered = [t for t in ordered if not (_fresh_catalog(t["domain"]) if catalog_only else _fresh_self_probe(t["domain"]))]
    if shard is not None:
        k, n = shard
        ordered = [t for i, t in enumerate(ordered) if (i % n) == k]
    if limit > 0:
        ordered = ordered[:limit]
    return ordered


def _parse_shard(raw: str | None) -> tuple[int, int] | None:
    if not raw:
        return None
    m = re.fullmatch(r"\s*(\d+)\s*/\s*(\d+)\s*", raw)
    if not m:
        raise ValueError(f"invalid --shard {raw!r}; expected K/N such as 0/4")
    k, n = int(m.group(1)), int(m.group(2))
    if n < 1 or k < 0 or k >= n:
        raise ValueError(f"invalid --shard {raw!r}; require 0 <= K < N")
    return k, n


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")


def _persist_probe_runs(recs: list[dict[str, Any]]) -> None:
    if not recs:
        return
    PR.RUNS_DIR.mkdir(parents=True, exist_ok=True)
    by_day: dict[str, list[dict[str, Any]]] = {}
    for rec in recs:
        day = str(rec.get("ts") or "")[:10] or datetime.now(timezone.utc).strftime("%Y-%m-%d")
        by_day.setdefault(day, []).append(rec)
    for day, items in by_day.items():
        df = PR.RUNS_DIR / f"{day}.jsonl"
        with df.open("a", encoding="utf-8") as fh:
            for rec in items:
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    PR.aggregate_runs(PR.RUNS_DIR, PR.OUT_PATH)


def cmd_run(args: argparse.Namespace) -> None:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    shard = _parse_shard(getattr(args, "shard", None))
    catalog_only = bool(getattr(args, "catalog_only", False))
    email_cfg: dict[str, Any] | None = None
    if args.source in ("stage1-email", "closed-email"):
        email_cfg = SR.load_email_observer()
        if not email_cfg:
            print(json.dumps({"attempted": 0, "error": "email-observer.local.json / RELAY_EMAIL_OBSERVER_JSON not configured"}, ensure_ascii=False))
            return
    targets = collect_targets(
        args.source,
        include_done=args.force,
        shard=shard,
        limit=args.limit,
        only=args.only,
        yield_only=bool(getattr(args, "yield_only", False)),
        catalog_only=catalog_only,
    )
    if not targets:
        print(json.dumps({"attempted": 0, "shard": args.shard, "message": "0 targets to probe"}, ensure_ascii=False))
        return

    auth_map = R.load_auth_targets()
    acct_file = _store_path(PROBE_ACCOUNTS, "probe-accounts.local.json")
    key_file = _store_path(PROBE_KEYS, "probe-keys.local.json")
    acct_map = SR._load_json(acct_file, {})
    if not isinstance(acct_map, dict):
        acct_map = {}
    key_map = SR._load_json(key_file, {})
    if not isinstance(key_map, dict):
        key_map = {}

    if shard is not None:
        k, _n = shard
        acct_out_path = DATA / f"probe-accounts-shard-{k}.local.json"
        key_out_path = DATA / f"probe-keys-shard-{k}.local.json"
        rep_out_path = OPS_DIR / f"auto-probe-shard-{k}.json"
        shard_accts: dict[str, Any] = SR._load_json(acct_out_path, {})
        shard_keys: dict[str, Any] = SR._load_json(key_out_path, {})
    else:
        acct_out_path = acct_file
        key_out_path = key_file
        rep_out_path = AUTO_REPORT
        shard_accts = acct_map
        shard_keys = key_map

    catalog_doc = load_closed_catalog()
    shard_catalogs: dict[str, Any] = {}

    eff_workers = max(1, int(args.workers))
    use_gmail_router = False
    if email_cfg is not None:
        is_mcp = str(email_cfg.get("mode") or "").lower() == "email_mcp"
        conn = str(email_cfg.get("connection") or "").lower()
        is_gmail_mcp = is_mcp and (conn == "gmail" or email_cfg.get("action_prefix") == "gmail")
        single_inbox = is_mcp and not email_cfg.get("plus_alias") and not str(email_cfg.get("catchall_domain") or "").strip()
        if single_inbox:
            eff_workers = 1
        elif is_gmail_mcp:
            use_gmail_router = True

    print(
        f"auto-probe: running {len(targets)} stations (source={args.source}, catalog_only={catalog_only}, workers={eff_workers}, shard={args.shard or 'none'})",
        flush=True,
    )
    t0 = time.time()
    verif_events: list[dict[str, Any]] = []
    probe_recs: list[dict[str, Any]] = []
    outcomes: list[dict[str, Any]] = []
    lock = threading.Lock()
    code_timeout = float(getattr(args, "code_timeout", 45.0) or 45.0)

    def _run_pool(email_router: Any = None) -> None:
        def _run_one(item: dict[str, Any]) -> dict[str, Any]:
            dom = item["domain"]
            return probe_one_station(
                dom,
                ua=ua,
                timeout=args.timeout,
                auth_entry=auth_map.get(dom),
                acct_entry=acct_map.get(dom),
                key_entry=key_map.get(dom),
                raw_snap=item.get("snap"),
                email_cfg=email_cfg,
                email_router=email_router,
                code_timeout=code_timeout,
                catalog_only=catalog_only,
            )

        with R.nowait_pool(eff_workers) as ex:
            futs = {ex.submit(_run_one, it): it["domain"] for it in targets}
            for i, fut in enumerate(R.safe_completed(futs, args.deadline), 1):
                dom = futs[fut]
                try:
                    res = fut.result()
                except Exception as e:  # noqa: BLE001
                    res = {"domain": dom, "status": "exception", "reason": type(e).__name__}

                with lock:
                    if isinstance(res.get("account"), dict):
                        shard_accts[dom] = res["account"]
                    if isinstance(res.get("key_info"), dict):
                        shard_keys[dom] = res["key_info"]
                    if isinstance(res.get("verif_event"), dict):
                        verif_events.append(res["verif_event"])
                    if isinstance(res.get("probe_rec"), dict):
                        probe_recs.append(res["probe_rec"])
                    if isinstance(res.get("catalog"), dict):
                        shard_catalogs[dom] = res["catalog"]
                        if shard is None:
                            catalog_doc["stations"][dom] = res["catalog"]
                    outcomes.append({
                        "domain": dom,
                        "status": res.get("status"),
                        "verdict": res.get("verdict"),
                        "model": res.get("model"),
                        "group": res.get("group"),
                        "quota": res.get("quota"),
                        "reason": str(res.get("reason") or "")[:140],
                        "metrics": res.get("metrics") or {},
                    })
                    if i % 20 == 0 or i == len(targets):
                        _write_json(acct_out_path, shard_accts)
                        _write_json(key_out_path, shard_keys)
                        if shard is None and shard_catalogs:
                            catalog_doc["updated_at"] = R.now_iso()
                            save_closed_catalog(catalog_doc)
                        cnt = Counter(o["status"] for o in outcomes)
                        print(f"  [{i}/{len(targets)}] {time.time() - t0:.1f}s {dict(cnt.most_common(6))}", flush=True)

    if use_gmail_router and email_cfg is not None:
        with SR.GmailInboxRouter(email_cfg) as router:
            _run_pool(email_router=router)
    else:
        _run_pool(email_router=None)

    _write_json(acct_out_path, shard_accts)
    _write_json(key_out_path, shard_keys)

    if shard is None:
        if shard_catalogs:
            catalog_doc["updated_at"] = R.now_iso()
            save_closed_catalog(catalog_doc)
        added_ev = V.append_events(verif_events) if verif_events else 0
        latest = V.reduce_ledger(V.load_events())
        V.save_latest(latest)
        _persist_probe_runs(probe_recs)
    else:
        added_ev = 0

    status_counts = Counter(o["status"] for o in outcomes)
    verdict_counts = Counter(o["verdict"] for o in outcomes if o.get("verdict"))
    non_verdict_reasons = Counter(f"{o['status']}: {o['reason']}" for o in outcomes if not o.get("verdict"))

    rep = {
        "ran_at": R.now_iso(),
        "elapsed_s": round(time.time() - t0, 1),
        "source": args.source,
        "catalog_only": catalog_only,
        "shard": args.shard,
        "attempted": len(outcomes),
        "catalog_collected": len(shard_catalogs),
        "status_counts": dict(status_counts.most_common()),
        "verdict_counts": dict(verdict_counts.most_common()),
        "added_verification_events": added_ev,
        "top_non_verdict_reasons": non_verdict_reasons.most_common(15),
        "verif_events": verif_events if shard is not None else [],
        "probe_recs": probe_recs if shard is not None else [],
        "catalog_recs": shard_catalogs if shard is not None else {},
        "outcomes": outcomes,
    }
    _write_json(rep_out_path, rep)
    summary_out = {
        k: rep[k]
        for k in ("ran_at", "elapsed_s", "source", "catalog_only", "shard", "attempted", "catalog_collected", "status_counts", "verdict_counts", "added_verification_events", "top_non_verdict_reasons")
    }
    print(json.dumps(summary_out, ensure_ascii=False, indent=2))


def cmd_merge_shards(args: argparse.Namespace) -> None:
    """Merge shard credential/report/event outputs cleanly into canonical stores."""
    acct_file = _store_path(PROBE_ACCOUNTS, "probe-accounts.local.json")
    key_file = _store_path(PROBE_KEYS, "probe-keys.local.json")
    acct_map = SR._load_json(acct_file, {})
    if not isinstance(acct_map, dict):
        acct_map = {}
    key_map = SR._load_json(key_file, {})
    if not isinstance(key_map, dict):
        key_map = {}

    for p in sorted(DATA.glob("probe-accounts-shard-*.local.json")):
        d = SR._load_json(p, {})
        if isinstance(d, dict):
            acct_map.update(d)
    for p in sorted(DATA.glob("probe-keys-shard-*.local.json")):
        d = SR._load_json(p, {})
        if isinstance(d, dict):
            key_map.update(d)
    _write_json(acct_file, acct_map)
    _write_json(key_file, key_map)

    all_events: list[dict[str, Any]] = []
    all_probe_recs: list[dict[str, Any]] = []
    all_outcomes: list[dict[str, Any]] = []
    catalog_doc = load_closed_catalog()
    merged_cat = 0
    shard_files = sorted(OPS_DIR.glob("auto-probe-shard-*.json"))
    for p in shard_files:
        doc = SR._load_json(p, {})
        if not isinstance(doc, dict):
            continue
        all_events.extend([e for e in (doc.get("verif_events") or []) if isinstance(e, dict)])
        all_probe_recs.extend([r for r in (doc.get("probe_recs") or []) if isinstance(r, dict)])
        all_outcomes.extend([o for o in (doc.get("outcomes") or []) if isinstance(o, dict)])
        cr = doc.get("catalog_recs")
        if isinstance(cr, dict):
            for cdom, crec in cr.items():
                if isinstance(crec, dict):
                    catalog_doc["stations"][cdom] = crec
                    merged_cat += 1

    if merged_cat:
        catalog_doc["updated_at"] = R.now_iso()
        save_closed_catalog(catalog_doc)
    added_ev = V.append_events(all_events) if all_events else 0
    latest = V.reduce_ledger(V.load_events())
    V.save_latest(latest)
    _persist_probe_runs(all_probe_recs)

    status_counts = Counter(o.get("status") for o in all_outcomes)
    verdict_counts = Counter(o.get("verdict") for o in all_outcomes if o.get("verdict"))
    non_verdict_reasons = Counter(f"{o.get('status')}: {o.get('reason')}" for o in all_outcomes if not o.get("verdict"))
    merged_rep = {
        "merged_at": R.now_iso(),
        "shards_merged": len(shard_files),
        "attempted": len(all_outcomes),
        "accounts_stored": len(acct_map),
        "keys_stored": len(key_map),
        "catalog_stations_stored": len(catalog_doc["stations"]),
        "status_counts": dict(status_counts.most_common()),
        "verdict_counts": dict(verdict_counts.most_common()),
        "added_verification_events": added_ev,
        "ledger_verified_stations": latest["verified_stations"],
        "ledger_verdict_counts": latest["verdict_counts"],
        "top_non_verdict_reasons": non_verdict_reasons.most_common(15),
        "outcomes": all_outcomes,
    }
    _write_json(AUTO_REPORT, merged_rep)
    print(json.dumps({k: v for k, v in merged_rep.items() if k != "outcomes"}, ensure_ascii=False, indent=2))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    rn = sub.add_parser("run", help="concurrently auto-register, mint API keys, and run live model checks")
    rn.add_argument("--source", choices=("auth-targets", "stage1-open", "stage1-email", "closed-open", "closed-email", "closed-all", "all"), default="all")
    rn.add_argument("--workers", type=int, default=16)
    rn.add_argument("--timeout", type=float, default=10.0)
    rn.add_argument("--code-timeout", type=float, default=45.0)
    rn.add_argument("--deadline", type=float, default=420.0)
    rn.add_argument("--limit", type=int, default=0)
    rn.add_argument("--only", nargs="*")
    rn.add_argument("--shard", default=None, help="deterministic shard K/N e.g. 0/4")
    rn.add_argument("--yield-only", action="store_true", help="for stage1-email: filter to free-model/checkin/new-user-quota targets")
    rn.add_argument("--catalog-only", action="store_true", help="collect authenticated /v1/models & groups into data/closed-catalog.json without running chat probes")
    rn.add_argument("--force", action="store_true", help="re-probe domains even if self_probe < 7d exists")
    rn.set_defaults(func=cmd_run)

    mg = sub.add_parser("merge-shards", help="merge shard outputs into local stores and verification ledger")
    mg.set_defaults(func=cmd_merge_shards)

    args = ap.parse_args()
    args.func(args)
    sys.stdout.flush()
    os._exit(0)  # never hang on stuck sockets


if __name__ == "__main__":
    main()
