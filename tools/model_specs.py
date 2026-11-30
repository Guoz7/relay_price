"""Sync authoritative official model pricing, context windows & capabilities from first-party registries:
- Curated native-CNY / official registry (`data/official-prices.json`, highest priority)
- anomalyco/models.dev (https://models.dev/api.json — official prices ONLY from matching 1st-party provider)
- BerriAI/litellm (model_prices_and_context_window.json — official prices ONLY from matching 1st-party provider)

Stores a compact normalized map in `data/model-specs.json` so builds never block on network access.
Third-party resellers (vancine, above, 302ai, poe, hubris, kenari, aihubmix, openrouter, etc.) may
still contribute context window / capability metadata, NEVER official list prices.
"""

from __future__ import annotations

import json
import re
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"
OUT = DATA / "model-specs.json"
OFFICIAL_PRICES_FILE = DATA / "official-prices.json"

MODELS_DEV_URL = "https://models.dev/api.json"
LITELLM_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"
OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"

PREFERRED_PROVIDERS = (
    "anthropic", "openai", "google", "deepseek", "xai",
    "alibaba-cn", "alibaba", "zhipuai", "zhipu",
    "moonshotai-cn", "moonshotai", "minimax-cn", "minimax",
    "volcengine", "xiaomi", "mistral", "cohere",
)

# Strictly verified (model_prefixes, allowed_1p_providers, human_vendor_label)
FIRST_PARTY_OWNERS: tuple[tuple[tuple[str, ...], tuple[str, ...], str], ...] = (
    (("gpt-", "o1-", "o3-", "o4-", "chatgpt-", "codex-", "text-embedding-", "davinci", "babbage"), ("openai",), "OpenAI 官网"),
    (("claude-",), ("anthropic",), "Anthropic 官网"),
    (("gemini-", "gemma-", "deep-research-"), ("google", "gemini"), "Google Gemini 官网"),
    (("deepseek-",), ("deepseek",), "DeepSeek 官网"),
    (("grok-",), ("xai",), "xAI 官网"),
    (("glm-", "chatglm"), ("zhipuai", "zhipu"), "智谱 BigModel 官网"),
    (("kimi-", "moonshot-"), ("moonshotai-cn", "moonshotai", "moonshot"), "月之暗面 Kimi 官网"),
    (("minimax-", "abab"), ("minimax-cn", "minimax"), "MiniMax 官网"),
    (("qwen", "qwq"), ("alibaba-cn", "alibaba", "dashscope"), "阿里云百炼"),
    (("doubao-",), ("volcengine",), "火山引擎方舟"),
    (("mimo-",), ("xiaomi",), "小米 MiMo 官网"),
    (("mistral", "codestral", "pixtral", "ministral", "devstral", "magistral"), ("mistral",), "Mistral 官网"),
    (("command-", "c4ai-"), ("cohere",), "Cohere 官网"),
)

_MEDIA_MODEL_RE = re.compile(
    r"(?:^|[-/])(?:gpt-image|chatgpt-image|dall-e|imagen|veo|sora|grok-imagine|"
    r"seedance|seedream|cogview|wan2|flux|midjourney|kling|hailuo|vidu|suno)"
    r"|(?:-(?:tts|image)(?:$|-))",
    re.I,
)

PRICE_CLEAR_FIELDS = (
    "in_usd", "out_usd", "cache_usd",
    "in_cny", "out_cny", "cache_cny",
    "peak_in_cny", "peak_out_cny", "peak_cache_cny",
    "currency", "vendor_label", "pricing_note", "source_url", "price_verified",
    "promo_until", "post_promo_in_usd", "post_promo_out_usd",
)


def first_party_rule(model_key: str) -> tuple[tuple[str, ...], str] | None:
    """Return (allowed_providers, vendor_label) for a canonical model key, or None if unknown/media."""
    k = (model_key or "").strip().lower()
    if not k or _MEDIA_MODEL_RE.search(k):
        return None
    if k in ("o1", "o3", "o4"):
        return ("openai",), "OpenAI 官网"
    for prefixes, owners, label in FIRST_PARTY_OWNERS:
        if any(k.startswith(p) for p in prefixes):
            return owners, label
    return None


def is_official_price_provider(model_key: str, provider: str | None) -> bool:
    """True strictly when `provider` is the verified first-party owner of `model_key` (never resellers)."""
    prov = (provider or "").strip().lower()
    if not prov:
        return False
    rule = first_party_rule(model_key)
    return bool(rule and prov in rule[0])


def load_official_prices(path: Path | None = None) -> dict[str, dict[str, Any]]:
    """Load curated first-party official pricing registry, expanding explicit aliases."""
    p = path or OFFICIAL_PRICES_FILE
    if not p.exists():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}
    raw_models = doc.get("models") if isinstance(doc, dict) else None
    if not isinstance(raw_models, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for mid, info in raw_models.items():
        if not isinstance(info, dict):
            continue
        k = str(mid).strip().lower()
        if not k or _MEDIA_MODEL_RE.search(k):
            continue
        base: dict[str, Any] = {
            "provider": str(info.get("provider") or "").strip().lower(),
            "source": "official-registry",
            "price_verified": True,
            "currency": str(info.get("currency") or ("CNY" if info.get("in_cny") is not None else "USD")).upper(),
        }
        for fld in (
            "vendor_label", "pricing_note", "source_url", "promo_until",
            "in_cny", "out_cny", "cache_cny",
            "peak_in_cny", "peak_out_cny", "peak_cache_cny",
            "in_usd", "out_usd", "cache_usd",
            "post_promo_in_usd", "post_promo_out_usd",
        ):
            val = info.get(fld)
            if val is not None:
                base[fld] = float(val) if (fld.endswith(("_cny", "_usd")) and isinstance(val, (int, float))) else val
        out[k] = dict(base)
        for alias in info.get("aliases") or []:
            ak = str(alias or "").strip().lower()
            if ak and not _MEDIA_MODEL_RE.search(ak) and ak not in out:
                out[ak] = dict(base)
    return out


def official_cny(spec: dict[str, Any] | None, rate: float = 6.67) -> tuple[float | None, float | None, float | None]:
    """Return (in_cny, out_cny, cache_cny) using direct native CNY official price when present, else USD * rate."""
    if not isinstance(spec, dict):
        return None, None, None
    out_vals: list[float | None] = []
    for c_k, u_k, allow_zero in (
        ("in_cny", "in_usd", False),
        ("out_cny", "out_usd", False),
        ("cache_cny", "cache_usd", True),
    ):
        cv = spec.get(c_k)
        if isinstance(cv, (int, float)) and not isinstance(cv, bool) and (cv >= 0 if allow_zero else cv > 0):
            out_vals.append(float(cv))
            continue
        uv = spec.get(u_k)
        if isinstance(uv, (int, float)) and not isinstance(uv, bool) and (uv >= 0 if allow_zero else uv > 0):
            out_vals.append(float(uv) * rate)
            continue
        out_vals.append(None)
    return out_vals[0], out_vals[1], out_vals[2]


def official_label(spec: dict[str, Any] | None, rate: float = 6.67) -> str:
    """Short human provenance note explaining official vendor source and currency conversion."""
    if not isinstance(spec, dict):
        return ""
    vendor = str(spec.get("vendor_label") or "").strip()
    note = str(spec.get("pricing_note") or "").strip()
    cur = str(spec.get("currency") or "").upper()
    has_cny = isinstance(spec.get("in_cny"), (int, float)) and spec["in_cny"] > 0
    has_usd = isinstance(spec.get("in_usd"), (int, float)) and spec["in_usd"] > 0
    if cur == "CNY" or has_cny:
        base = vendor or "国内官方人民币定价"
        return f"{base} · {note}" if note else f"{base}（人民币直连价）"
    if has_usd:
        base = vendor or "官网美元目录价"
        fx = f"按 1 USD ≈ ¥{rate:g}"
        return f"{base} · {note}（{fx}）" if note else f"{base}（{fx}）"
    return "仅技术规格 · 暂未收录一手官网定价"


def _get_json(url: str, timeout: float = 25.0) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "RelayPriceSpecs/1.0 (+https://agentied.work/about/)"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def _r(v: Any, nd: int = 6) -> float | None:
    if not isinstance(v, (int, float)) or v < 0:
        return None
    return round(float(v), nd)


def normalize_models_dev(raw: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        return {}
    ranked: dict[str, tuple[int, dict[str, Any]]] = {}
    for prov, pdata in raw.items():
        if not isinstance(pdata, dict):
            continue
        models = pdata.get("models")
        if not isinstance(models, dict):
            continue
        pref_idx = PREFERRED_PROVIDERS.index(prov) if prov in PREFERRED_PROVIDERS else 40
        for mid, info in models.items():
            if not isinstance(info, dict):
                continue
            key = str(mid).strip().lower().rsplit("/", 1)[-1]
            if not key:
                continue
            cost = info.get("cost") if isinstance(info.get("cost"), dict) else {}
            lim = info.get("limit") if isinstance(info.get("limit"), dict) else {}
            in_usd = _r(cost.get("input"))
            out_usd = _r(cost.get("output"))
            cache_usd = _r(cost.get("cache_read"))
            ctx = int(lim["context"]) if isinstance(lim.get("context"), (int, float)) and lim["context"] > 0 else None
            max_out = int(lim["output"]) if isinstance(lim.get("output"), (int, float)) and lim["output"] > 0 else None
            if in_usd is None and ctx is None:
                continue
            has_long_tier = bool(cost.get("context_over_200k") or cost.get("tiers"))
            mods = info.get("modalities") if isinstance(info.get("modalities"), dict) else {}
            inp_mods = mods.get("input") if isinstance(mods.get("input"), list) else []
            spec = {
                "provider": prov,
                "source": "models.dev",
                "in_usd": in_usd,
                "out_usd": out_usd,
                "cache_usd": cache_usd,
                "context": ctx,
                "max_output": max_out,
                "reasoning": bool(info.get("reasoning")),
                "tool_call": bool(info.get("tool_call")),
                "vision": "image" in inp_mods,
                "long_tier": has_long_tier,
            }
            cur = ranked.get(key)
            # Strictly prefer matching 1st-party vendor for this model over any 3rd-party reseller
            pri = pref_idx if is_official_price_provider(key, prov) else (100 + pref_idx)
            score = pri * 10 + (0 if in_usd is not None else 5)
            if cur is None or score < cur[0]:
                ranked[key] = (score, spec)
    return {k: v for k, (_, v) in ranked.items()}


def normalize_litellm(raw: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        return {}
    ranked: dict[str, tuple[int, dict[str, Any]]] = {}
    for raw_key, info in raw.items():
        if not isinstance(info, dict) or raw_key == "sample_spec":
            continue
        key = str(raw_key).strip().lower().rsplit("/", 1)[-1]
        if not key:
            continue
        in_tok = info.get("input_cost_per_token")
        out_tok = info.get("output_cost_per_token")
        cache_tok = info.get("cache_read_input_token_cost")
        in_usd = _r(in_tok * 1_000_000) if isinstance(in_tok, (int, float)) and in_tok > 0 else None
        out_usd = _r(out_tok * 1_000_000) if isinstance(out_tok, (int, float)) and out_tok > 0 else None
        cache_usd = _r(cache_tok * 1_000_000) if isinstance(cache_tok, (int, float)) and cache_tok >= 0 else None
        ctx = info.get("max_input_tokens") or info.get("max_tokens")
        ctx = int(ctx) if isinstance(ctx, (int, float)) and ctx > 0 else None
        max_out = info.get("max_output_tokens")
        max_out = int(max_out) if isinstance(max_out, (int, float)) and max_out > 0 else None
        if in_usd is None and ctx is None:
            continue
        prov = str(info.get("litellm_provider") or "")
        spec = {
            "provider": prov,
            "source": "litellm",
            "in_usd": in_usd,
            "out_usd": out_usd,
            "cache_usd": cache_usd,
            "context": ctx,
            "max_output": max_out,
            "reasoning": bool(info.get("supports_reasoning")),
            "tool_call": bool(info.get("supports_function_calling")),
            "vision": bool(info.get("supports_vision")),
            "long_tier": bool(info.get("input_cost_per_token_above_200k_tokens")),
        }
        is_1p = is_official_price_provider(key, prov)
        pri = (0 if is_1p else 10) * 2 + (0 if "/" not in raw_key else 1)
        cur = ranked.get(key)
        if cur is None or pri < cur[0]:
            ranked[key] = (pri, spec)
    return {k: v for k, (_, v) in ranked.items()}


def normalize_openrouter(raw: Any) -> dict[str, dict[str, Any]]:
    """Normalize public OpenRouter `/api/v1/models` catalog as supplemental official spec source."""
    items = raw.get("data") if isinstance(raw, dict) else None
    if not isinstance(items, list):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for info in items:
        if not isinstance(info, dict):
            continue
        oid = str(info.get("id") or "").strip().lower()
        if not oid:
            continue
        prov = oid.split("/", 1)[0] if "/" in oid else ""
        key = oid.rsplit("/", 1)[-1].split(":", 1)[0].strip()
        if not key:
            continue
        pr = info.get("pricing") if isinstance(info.get("pricing"), dict) else {}
        def _pm(val: Any) -> float | None:
            try:
                f = float(val)
                return _r(f * 1_000_000) if f >= 0 else None
            except (TypeError, ValueError):
                return None
        in_usd = _pm(pr.get("prompt"))
        out_usd = _pm(pr.get("completion"))
        cache_usd = _pm(pr.get("input_cache_read"))
        if in_usd == 0 and out_usd == 0:
            in_usd = out_usd = None  # don't treat `:free` promotional route as official zero price
        ctx = info.get("context_length")
        ctx = int(ctx) if isinstance(ctx, (int, float)) and ctx > 0 else None
        top_p = info.get("top_provider") if isinstance(info.get("top_provider"), dict) else {}
        max_out = top_p.get("max_completion_tokens")
        max_out = int(max_out) if isinstance(max_out, (int, float)) and max_out > 0 else None
        if in_usd is None and ctx is None:
            continue
        arch = info.get("architecture") if isinstance(info.get("architecture"), dict) else {}
        in_mods = arch.get("input_modalities") if isinstance(arch.get("input_modalities"), list) else []
        supp = info.get("supported_parameters") if isinstance(info.get("supported_parameters"), list) else []
        spec = {
            "provider": prov,
            "source": "openrouter",
            "in_usd": in_usd,
            "out_usd": out_usd,
            "cache_usd": cache_usd,
            "context": ctx,
            "max_output": max_out,
            "reasoning": "reasoning" in supp or "include_reasoning" in supp,
            "tool_call": "tools" in supp,
            "vision": "image" in in_mods,
            "long_tier": False,
        }
        # Prefer first entry (avoid `:free` / `:extended` overwriting canonical base pricing)
        if key not in out or (out[key].get("in_usd") is None and in_usd is not None):
            out[key] = spec
    return out


_COPY_PRICE_FIELDS = (
    "provider", "source", "price_verified", "currency", "vendor_label",
    "pricing_note", "source_url", "promo_until",
    "in_usd", "out_usd", "cache_usd",
    "post_promo_in_usd", "post_promo_out_usd",
    "in_cny", "out_cny", "cache_cny",
    "peak_in_cny", "peak_out_cny", "peak_cache_cny",
)


def _alias_candidates(k: str) -> list[str]:
    cands = [
        re.sub(r"(?<=\d)\.(?=\d)", "-", k),
        re.sub(r"(?<=\d)-(?=\d)", ".", k),
    ]
    if k.endswith("-preview"):
        cands.append(k[:-8])
    else:
        cands.append(f"{k}-preview")
    if k.startswith("claude-"):
        if k.endswith("-thinking"):
            cands.append(k[:-9])
        elif k.endswith("-think"):
            cands.append(k[:-6])
    out: list[str] = []
    for c in cands:
        if c and c != k and c not in out:
            out.append(c)
    return out


def merge_specs(
    md: dict[str, dict[str, Any]],
    ll: dict[str, dict[str, Any]],
    filter_keys: set[str] | None = None,
    extra: dict[str, dict[str, Any]] | None = None,
    official: dict[str, dict[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    extra = extra or {}
    official = official or {}
    keys = set(md.keys()) | set(ll.keys()) | set(extra.keys()) | set(official.keys())
    if filter_keys is not None:
        keys = keys & filter_keys
    out: dict[str, dict[str, Any]] = {}
    for k in sorted(keys):
        tech_cands = [src.get(k) for src in (md, ll, extra) if src.get(k)]
        off_entry = official.get(k)
        if not tech_cands and not off_entry:
            continue
        base_tech = dict(tech_cands[0]) if tech_cands else {"provider": off_entry.get("provider", ""), "source": "official-registry"}
        for b in tech_cands[1:]:
            for field in ("context", "max_output"):
                if base_tech.get(field) is None and b.get(field) is not None:
                    base_tech[field] = b[field]
            for flag in ("reasoning", "tool_call", "vision", "long_tier"):
                base_tech[flag] = bool(base_tech.get(flag) or b.get(flag))

        merged: dict[str, Any] = {
            "provider": str(base_tech.get("provider") or ""),
            "source": str(base_tech.get("source") or ""),
            "in_usd": None,
            "out_usd": None,
            "cache_usd": None,
            "context": base_tech.get("context"),
            "max_output": base_tech.get("max_output"),
            "reasoning": bool(base_tech.get("reasoning")),
            "tool_call": bool(base_tech.get("tool_call")),
            "vision": bool(base_tech.get("vision")),
            "long_tier": bool(base_tech.get("long_tier")),
        }

        if off_entry:
            for fld in _COPY_PRICE_FIELDS:
                if off_entry.get(fld) is not None:
                    merged[fld] = off_entry[fld]
        else:
            p1_cands = [
                cand for cand in (md.get(k), ll.get(k))
                if cand and is_official_price_provider(k, cand.get("provider"))
                and (cand.get("in_usd") is not None or cand.get("out_usd") is not None)
            ]
            if p1_cands:
                prim = p1_cands[0]
                merged["provider"] = prim.get("provider") or merged["provider"]
                merged["source"] = prim.get("source") or merged["source"]
                merged["price_verified"] = True
                merged["currency"] = "USD"
                rule = first_party_rule(k)
                if rule:
                    merged["vendor_label"] = rule[1]
                for p2 in p1_cands:
                    for pf in ("in_usd", "out_usd", "cache_usd"):
                        if merged.get(pf) is None and p2.get(pf) is not None:
                            merged[pf] = p2[pf]
        out[k] = merged

    # Strict canonical alias inheritance (e.g. claude-opus-5.5 -> claude-opus-5-5, gemini-3.1-pro -> gemini-3.1-pro-preview)
    for k, sp in out.items():
        if sp.get("price_verified") or _MEDIA_MODEL_RE.search(k):
            continue
        for alt in _alias_candidates(k):
            src = out.get(alt)
            if src and src.get("price_verified"):
                for fld in _COPY_PRICE_FIELDS:
                    if src.get(fld) is not None:
                        sp[fld] = src[fld]
                break

    return out


def load_model_specs(data_dir: Path | None = None) -> dict[str, dict[str, Any]]:
    p = (data_dir or DATA) / "model-specs.json"
    if not p.exists():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
        models = doc.get("models") if isinstance(doc, dict) else None
        return models if isinstance(models, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def fmt_ctx(n: int | None) -> str:
    if not n or n <= 0:
        return ""
    if n >= 1_000_000:
        v = n / 1_000_000
        return f"{v:.2g}M"
    if n >= 1_000:
        return f"{round(n / 1000)}K"
    return str(n)


def main() -> None:
    md_raw = ll_raw = or_raw = None
    try:
        md_raw = _get_json(MODELS_DEV_URL)
    except Exception as e:  # noqa: BLE001
        print(f"warn: models.dev fetch failed: {e}", file=sys.stderr)
    try:
        ll_raw = _get_json(LITELLM_URL)
    except Exception as e:  # noqa: BLE001
        print(f"warn: litellm fetch failed: {e}", file=sys.stderr)
    try:
        or_raw = _get_json(OPENROUTER_MODELS_URL)
    except Exception as e:  # noqa: BLE001
        print(f"warn: openrouter models fetch failed: {e}", file=sys.stderr)
    md = normalize_models_dev(md_raw)
    ll = normalize_litellm(ll_raw)
    if ll_raw is None and OUT.exists():
        # Preserve verified 1P LiteLLM specs already cached on disk when transient TLS drops hit raw.githubusercontent.com
        for k, sp in load_model_specs(DATA).items():
            if isinstance(sp, dict) and sp.get("source") == "litellm" and sp.get("price_verified") and is_official_price_provider(k, sp.get("provider")):
                ll[k] = dict(sp)
    or_specs = normalize_openrouter(or_raw)
    official = load_official_prices(OFFICIAL_PRICES_FILE)

    # Prefer live raw snapshots (+ search-index & benchmarked models & official registry) so flagship/aliases keep specs.
    import gzip
    import pricing as P

    found: set[str] = set(official.keys())
    raw_dir = DATA / "raw"
    if raw_dir.exists():
        for f in raw_dir.glob("*.json.gz"):
            try:
                with gzip.open(f, "rt", encoding="utf-8") as fh:
                    snap = json.load(fh)
                for m in (snap.get("pricing") or {}).get("data") or []:
                    if isinstance(m, dict) and m.get("model_name"):
                        found.add(P.canonical_model(str(m["model_name"])))
            except Exception:  # noqa: BLE001
                continue
    search_p = ROOT / "dist" / "search-index.json"
    if search_p.exists():
        try:
            found.update(x["m"].lower() for x in json.loads(search_p.read_text(encoding="utf-8")) if isinstance(x, dict) and x.get("m"))
        except Exception:  # noqa: BLE001
            pass
    bench_p = DATA / "model-benchmarks.json"
    if bench_p.exists():
        try:
            bdoc = json.loads(bench_p.read_text(encoding="utf-8"))
            if isinstance(bdoc.get("models"), dict):
                found.update(k.lower() for k in bdoc["models"].keys())
        except Exception:  # noqa: BLE001
            pass
    if not found and OUT.exists():
        found = set(load_model_specs(DATA).keys())
    filt: set[str] | None = found or None

    merged = merge_specs(md, ll, filt, extra=or_specs, official=official)
    v_priced = sum(1 for sp in merged.values() if sp.get("price_verified"))
    v_cny = sum(1 for sp in merged.values() if sp.get("price_verified") and isinstance(sp.get("in_cny"), (int, float)))
    doc = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "sources": [
            "data/official-prices.json (first-party)",
            "anomalyco/models.dev (1P only)",
            "BerriAI/litellm (1P only)",
        ],
        "count": len(merged),
        "verified_1p_priced": v_priced,
        "native_cny_priced": v_cny,
        "models": merged,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({
        "models_dev": len(md),
        "litellm": len(ll),
        "openrouter": len(or_specs),
        "official_registry": len(official),
        "saved": len(merged),
        "verified_1p_priced": v_priced,
        "native_cny_priced": v_cny,
        "unpriced_metadata_only": len(merged) - v_priced,
        "out": str(OUT),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
