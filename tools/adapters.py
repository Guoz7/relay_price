"""Convert pricing payloads from different relay systems into the New API `/api/pricing` shape.

Each adapter returns (pricing, status_override, system) or None. `pricing` always looks like:
  {"data": [ {model_name, quota_type, model_ratio, completion_ratio, cache_ratio, model_price,
              enable_groups, group_price?}, ... ],
   "group_ratio": {...}, "usable_group": {...}}
so pricing.normalize_station() can handle every source the same way.

Only formats whose units are unambiguous are adapted; anything else returns None (we do not guess prices).
"""

from __future__ import annotations

from typing import Any

Result = tuple[dict[str, Any], dict[str, Any] | None, str]


def _num(x: Any) -> float | None:
    if isinstance(x, bool):
        return None
    if isinstance(x, (int, float)):
        return float(x)
    if isinstance(x, str):
        try:
            return float(x.strip())
        except ValueError:
            return None
    return None


def newapi(j: Any) -> Result | None:
    """Standard New API, including newer builds that wrap the payload one level deeper."""
    if isinstance(j, dict) and isinstance(j.get("data"), dict) and isinstance(j["data"].get("data"), list):
        j = j["data"]
    if isinstance(j, dict) and isinstance(j.get("data"), list) and (not j["data"] or isinstance(j["data"][0], dict) and "model_name" in j["data"][0]):
        keep = {k: j.get(k) for k in ("data", "group_ratio", "usable_group") if k in j}
        return keep, None, "new-api"
    return None


def legacy_ratio_maps(j: Any) -> Result | None:
    """Old One API style: data = {ModelRatio, CompletionRatio, ModelFixedPrice, GroupRatio, Models}."""
    d = j.get("data") if isinstance(j, dict) else None
    if not (isinstance(d, dict) and isinstance(d.get("ModelRatio"), dict)):
        return None
    mr, cr = d.get("ModelRatio") or {}, d.get("CompletionRatio") or {}
    fixed = d.get("ModelFixedPrice") or {}
    gr = {k: v for k, v in (d.get("GroupRatio") or {}).items() if _num(v) is not None}
    names = d.get("Models") if isinstance(d.get("Models"), list) else sorted(set(mr) | set(fixed))
    groups = list(gr) or ["default"]
    rows = []
    for n in names:
        n = str(n)
        if _num(fixed.get(n)) is not None and _num(fixed.get(n)) > 0:
            rows.append({"model_name": n, "quota_type": 1, "model_price": _num(fixed[n]), "enable_groups": groups})
        elif _num(mr.get(n)) is not None:
            rows.append({"model_name": n, "quota_type": 0, "model_ratio": _num(mr[n]),
                         "completion_ratio": _num(cr.get(n)) or 1.0, "enable_groups": groups})
    return {"data": rows, "group_ratio": gr or {"default": 1}, "usable_group": {}}, None, "one-api-legacy"


def voapi(j: Any) -> Result | None:
    """VoAPI style: data = {group_info: {g: {GroupRatio, DisplayName, Description}}, model_info: [{model_name, price_info: {g: {"default": {...}}}}]}."""
    d = j.get("data") if isinstance(j, dict) else None
    if not (isinstance(d, dict) and isinstance(d.get("model_info"), list) and isinstance(d.get("group_info"), dict)):
        return None
    gi = d["group_info"]
    gr = {g: _num(v.get("GroupRatio")) for g, v in gi.items() if isinstance(v, dict) and _num(v.get("GroupRatio")) is not None}
    ug = {g: (str(v.get("DisplayName") or g) + (f"：{v['Description']}" if v.get("Description") else "")) for g, v in gi.items() if isinstance(v, dict)}
    rows = []
    for m in d["model_info"]:
        if not isinstance(m, dict) or not m.get("model_name") or not isinstance(m.get("price_info"), dict):
            continue
        gp: dict[str, Any] = {}
        comp = None
        for g, per in m["price_info"].items():
            e = per.get("default") if isinstance(per, dict) else None
            if not isinstance(e, dict):
                continue
            ratio, price = _num(e.get("model_ratio")), _num(e.get("model_price"))
            if ratio and ratio > 0:  # token billing (VoAPI's quota_type flag is not reliable for this)
                comp = comp or _num(e.get("model_completion_ratio"))
                gp[g] = {"type": 0, "price": ratio, "group_ratio": gr.get(g, 1.0),
                         "completion_ratio": _num(e.get("model_completion_ratio")) or 1.0,
                         "cache_hits_ratio": _num(e.get("model_cache_ratio"))}
            elif price and price > 0:
                gp[g] = {"type": 1, "price": price, "group_ratio": gr.get(g, 1.0)}
        if not gp:
            continue
        types = [v["type"] for v in gp.values()]
        rows.append({"model_name": str(m["model_name"]), "quota_type": 0 if types.count(0) >= types.count(1) else 1,
                     "completion_ratio": comp or 1.0, "enable_groups": list(gp), "group_price": gp})
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, None, "voapi"


def public_schema(j: Any) -> Result | None:
    """Self-published price list: {data: {currency, price_unit: per_1m_tokens, models: [{group_name, model_name, input_price, output_price, cache_input_price}]}}."""
    d = j.get("data") if isinstance(j, dict) else None
    if not (isinstance(d, dict) and isinstance(d.get("models"), list) and d.get("price_unit") == "per_1m_tokens"):
        return None
    cur = str(d.get("currency") or "").upper()
    if cur not in ("USD", "CNY"):
        return None
    by_model: dict[str, dict[str, Any]] = {}
    for m in d["models"]:
        if not isinstance(m, dict) or m.get("enabled") is False:
            continue
        n, ip, op = m.get("model_name"), _num(m.get("input_price")), _num(m.get("output_price"))
        if not n or ip is None or ip <= 0:
            continue
        g = str(m.get("group_name") or "default")
        ent = by_model.setdefault(str(n), {"model_name": str(n), "quota_type": 0, "group_price": {}, "enable_groups": []})
        cache = _num(m.get("cache_input_price"))
        ent["group_price"][g] = {"type": 0, "price": ip / 2.0, "group_ratio": 1.0,
                                 "completion_ratio": (op / ip) if op is not None else 1.0,
                                 "cache_hits_ratio": (cache / ip) if cache else None}
        ent["enable_groups"].append(g)
    rows = list(by_model.values())
    status = {"price": 1.0} if cur == "CNY" else None  # CNY lists are already in yuan
    return {"data": rows, "group_ratio": {}, "usable_group": {}}, status, f"public-schema-{cur.lower()}"


def openrouter(j: Any) -> Result | None:
    """OpenRouter public model feed (`https://openrouter.ai/api/v1/models`): per-token USD prompt/completion/cache."""
    arr = j.get("data") if isinstance(j, dict) else None
    if not (isinstance(arr, list) and arr and isinstance(arr[0], dict) and "id" in arr[0] and isinstance(arr[0].get("pricing"), dict)):
        return None
    rows = []
    for m in arr:
        if not isinstance(m, dict) or not m.get("id") or not isinstance(m.get("pricing"), dict):
            continue
        pr = m["pricing"]
        p_tok = _num(pr.get("prompt"))
        c_tok = _num(pr.get("completion"))
        if p_tok is None or p_tok < 0:
            continue
        in_usd = p_tok * 1_000_000.0
        out_usd = (c_tok * 1_000_000.0) if (c_tok is not None and c_tok >= 0) else in_usd
        cr_tok = _num(pr.get("input_cache_read"))
        cw_tok = _num(pr.get("input_cache_write"))
        if in_usd == 0 and out_usd == 0:
            continue
        mr = in_usd / 2.0
        comp = (out_usd / in_usd) if in_usd > 0 else 1.0
        row: dict[str, Any] = {
            "model_name": str(m["id"]),
            "quota_type": 0,
            "model_ratio": mr,
            "completion_ratio": comp,
            "enable_groups": ["default"],
        }
        if cr_tok is not None and cr_tok >= 0 and in_usd > 0:
            row["cache_ratio"] = (cr_tok * 1_000_000.0) / in_usd
        if cw_tok is not None and cw_tok > 0 and in_usd > 0:
            row["create_cache_ratio"] = (cw_tok * 1_000_000.0) / in_usd
        rows.append(row)
    if not rows:
        return None
    status = {"system_name": "OpenRouter", "price": 7.25, "usd_exchange_rate": 7.25, "quota_display_type": "USD", "quota_per_unit": 500000}
    return {"data": rows, "group_ratio": {"default": 1.0}, "usable_group": {"default": "官方按量 (USD)"}}, status, "openrouter"


def _add_group_entry(
    by_model: dict[str, dict[str, Any]],
    gr: dict[str, float],
    ug: dict[str, str],
    name: str,
    g: str,
    mult: float,
    desc: str,
    entry: dict[str, Any],
    endpoints: list[str] | None = None,
) -> None:
    if g not in gr:
        gr[g] = mult
    if desc and not ug.get(g):
        ug[g] = desc
    elif g not in ug:
        ug[g] = ""
    ent = by_model.setdefault(name, {
        "model_name": name,
        "quota_type": entry["type"],
        "enable_groups": [],
        "group_price": {},
    })
    if endpoints:
        eps = ent.setdefault("supported_endpoint_types", [])
        for ep in endpoints:
            if ep and ep not in eps:
                eps.append(ep)
    if g not in ent["group_price"]:
        ent["enable_groups"].append(g)
    ent["group_price"][g] = entry


def sub2api(j: Any) -> Result | None:
    """Sub2API `/api/v1/model-plaza`: supports both Schema A (`data.models`) and Schema B (`data.groups[].models`)."""
    d = j.get("data") if isinstance(j, dict) else None
    if not (isinstance(d, dict) and isinstance(d.get("groups"), list)):
        return None
    gr: dict[str, float] = {}
    ug: dict[str, str] = {}
    id_to_group: dict[Any, str] = {}
    by_model: dict[str, dict[str, Any]] = {}
    plat_map = {"anthropic": "anthropic", "openai": "openai", "gemini": "gemini"}

    # Schema B: nested `groups[i].models` with per-token USD `pricing: {billing_mode, input_price, output_price, ...}`
    has_nested = any(isinstance(g, dict) and isinstance(g.get("models"), list) and g["models"] for g in d["groups"])
    if has_nested:
        for g in d["groups"]:
            if not isinstance(g, dict):
                continue
            gname = str(g.get("name") or g.get("id") or "default").strip() or "default"
            mult = _num(g.get("rate_multiplier"))
            r = mult if (mult is not None and mult >= 0) else 1.0
            desc = str(g.get("description") or "").strip()
            gr[gname] = r
            ug[gname] = desc
            ep_default = plat_map.get(str(g.get("platform") or "").lower())
            for m in g.get("models") or []:
                if not isinstance(m, dict):
                    continue
                name = str(m.get("name") or m.get("model_id") or "").strip()
                pr = m.get("pricing") if isinstance(m.get("pricing"), dict) else None
                if not name or not pr:
                    continue
                ep = plat_map.get(str(m.get("platform") or "").lower()) or ep_default
                eps = [ep] if ep else None
                mode = str(pr.get("billing_mode") or "token").lower()
                ip_tok = _num(pr.get("input_price"))
                op_tok = _num(pr.get("output_price"))
                cr_tok = _num(pr.get("cache_read_price"))
                cw_tok = _num(pr.get("cache_write_price"))
                req_p = _num(pr.get("per_request_price"))
                img_out = _num(pr.get("image_output_price"))
                entry: dict[str, Any] | None = None
                if mode == "token" and ip_tok is not None and ip_tok > 0:
                    in_usd = ip_tok * 1_000_000.0
                    out_usd = (op_tok * 1_000_000.0) if (op_tok is not None and op_tok >= 0) else in_usd
                    entry = {
                        "type": 0,
                        "price": in_usd / 2.0,
                        "group_ratio": r,
                        "completion_ratio": (out_usd / in_usd) if in_usd > 0 else 1.0,
                    }
                    if cr_tok is not None and cr_tok >= 0 and in_usd > 0:
                        entry["cache_hits_ratio"] = (cr_tok * 1_000_000.0) / in_usd
                    if cw_tok is not None and cw_tok > 0 and in_usd > 0:
                        entry["cache_creation_ratio"] = (cw_tok * 1_000_000.0) / in_usd
                elif (req_p is not None and req_p > 0) or (img_out is not None and img_out > 0):
                    call_p = req_p if (req_p is not None and req_p > 0) else img_out
                    if call_p is not None and call_p > 0:
                        entry = {"type": 1, "price": call_p, "group_ratio": r}
                if entry is not None:
                    _add_group_entry(by_model, gr, ug, name, gname, r, desc, entry, eps)
        rows = list(by_model.values())
        if not rows:
            return None
        return {"data": rows, "group_ratio": gr, "usable_group": ug}, {"system_name": "Sub2API", "quota_per_unit": 500000}, "sub2api"

    # Schema A: top-level `models` array (`model_id`, `input_price` per 1M tokens)
    if not isinstance(d.get("models"), list):
        return None
    models = d["models"]
    if not any(isinstance(m, dict) and "model_id" in m and ("pricing_type" in m or "input_price" in m) for m in models):
        return None
    for g in d["groups"]:
        if not isinstance(g, dict):
            continue
        name = str(g.get("name") or g.get("id") or "").strip()
        if not name:
            continue
        if g.get("id") is not None:
            id_to_group[g["id"]] = name
        mult = _num(g.get("rate_multiplier"))
        gr[name] = mult if (mult is not None and mult >= 0) else 1.0
        desc = str(g.get("description") or "").strip()
        if desc:
            ug[name] = desc
    for m in models:
        if not isinstance(m, dict):
            continue
        if str(m.get("status") or "active").lower() not in ("active", "enabled", ""):
            continue
        name = str(m.get("model_id") or m.get("display_name") or "").strip()
        if not name:
            continue
        g = str(m.get("group_name") or id_to_group.get(m.get("group_id")) or "default").strip() or "default"
        mult = gr.get(g, 1.0)
        ptype = str(m.get("pricing_type") or "token").lower()
        ip = _num(m.get("input_price"))
        op = _num(m.get("output_price"))
        cr = _num(m.get("cache_read_price"))
        cw = _num(m.get("cache_creation_price"))
        req_p = _num(m.get("request_price"))
        img_p = _num(m.get("image_price"))
        ep = plat_map.get(str(m.get("platform") or "").lower())
        eps = [ep] if ep else None

        entry: dict[str, Any] | None = None
        if ptype == "token" and ip is not None and ip > 0:
            entry = {
                "type": 0,
                "price": ip / 2.0,
                "group_ratio": mult,
                "completion_ratio": (op / ip) if (op is not None and op >= 0) else 1.0,
            }
            if cr is not None and cr >= 0:
                entry["cache_hits_ratio"] = cr / ip
            if cw is not None and cw > 0:
                entry["cache_creation_ratio"] = cw / ip
        elif ptype in ("request", "image") or (req_p and req_p > 0) or (img_p and img_p > 0):
            call_p = req_p if (req_p is not None and req_p > 0) else img_p
            if call_p is not None and call_p > 0:
                entry = {"type": 1, "price": call_p, "group_ratio": mult}
        if entry is not None:
            _add_group_entry(by_model, gr, ug, name, g, mult, ug.get(g, ""), entry, eps)
    rows = list(by_model.values())
    if not rows:
        return None
    cur = str((d.get("config") or {}).get("default_currency") or "USD").upper()
    status = {"system_name": "Sub2API", "quota_display_type": cur, "quota_per_unit": 500000}
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, status, "sub2api"


ADAPTERS = (newapi, voapi, sub2api, legacy_ratio_maps, public_schema, openrouter)


def adapt(j: Any) -> Result | None:
    for f in ADAPTERS:
        try:
            r = f(j)
        except Exception:  # noqa: BLE001
            r = None
        if r is not None and r[0].get("data"):
            return r
    return None
