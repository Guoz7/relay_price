"""Convert pricing payloads from different relay systems into the New API `/api/pricing` shape.

Each adapter returns (pricing, status_override, system) or None. `pricing` always looks like:
  {"data": [ {model_name, quota_type, model_ratio, completion_ratio, cache_ratio, model_price,
              enable_groups, group_price?}, ... ],
   "group_ratio": {...}, "usable_group": {...}}
so pricing.normalize_station() can handle every source the same way.

Only formats whose units are unambiguous are adapted; anything else returns None (we do not guess prices).
"""

from __future__ import annotations

import re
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


_PER_MILLION_UNITS = {
    "permilliontokens",
    "permilliontoken",
    "per1mtokens",
    "per1mtoken",
    "1mtokens",
    "1mtoken",
    "milliontokens",
    "milliontoken",
    "每百万token",
    "每百万tokens",
    "百万token",
    "百万tokens",
}


def _currency(v: Any) -> str:
    return str(v or "").strip().upper()


def _unit_currency(unit: Any) -> tuple[bool, str | None]:
    """Return (is_per_million_tokens, explicit_currency_hint)."""
    u = re.sub(r"[\s_\-/]+", "", str(unit or "").strip().lower())
    cur = None
    for pref, hint in (("usd", "USD"), ("cny", "CNY"), ("rmb", "CNY")):
        rest = u[len(pref):]
        if u.startswith(pref) and rest in _PER_MILLION_UNITS:
            u, cur = rest, hint
            break
    return u in _PER_MILLION_UNITS, cur


def _direct_status(cur: str) -> dict[str, Any] | None:
    if cur == "CNY":
        return {"price": 1.0, "quota_display_type": "CNY", "quota_per_unit": 500000}
    if cur == "USD":
        return {"quota_display_type": "USD", "quota_per_unit": 500000}
    return None


def _per_million_row(
    name: str,
    input_p: float | None,
    output_p: float | None = None,
    cache_p: float | None = None,
    cache_write_p: float | None = None,
    *,
    groups: list[str] | None = None,
    endpoints: list[str] | None = None,
) -> dict[str, Any] | None:
    """Build a New API token row from explicit prices per 1M tokens (same currency)."""
    if not name or input_p is None or input_p <= 0:
        return None
    out_p = output_p if (output_p is not None and output_p >= 0) else input_p
    row: dict[str, Any] = {
        "model_name": name,
        "quota_type": 0,
        "model_ratio": input_p / 2.0,
        "completion_ratio": out_p / input_p,
        "enable_groups": list(groups) if groups else ["default"],
    }
    if cache_p is not None and cache_p > 0:
        row["cache_ratio"] = cache_p / input_p
    if cache_write_p is not None and cache_write_p > 0:
        row["create_cache_ratio"] = cache_write_p / input_p
    if endpoints:
        row["supported_endpoint_types"] = list(endpoints)
    return row


def _price_amount(obj: Any, expected_cur: str) -> float | None:
    if isinstance(obj, (int, float)) and not isinstance(obj, bool):
        return float(obj)
    if not isinstance(obj, dict):
        return None
    c = _currency(obj.get("currency"))
    if c and c != expected_cur:
        return None
    amt = _num(obj.get("amount"))
    if amt is not None:
        return amt
    micros = _num(obj.get("micros"))
    if micros is not None:
        return micros / 1_000_000.0
    return None


def _micros_per_million(it: dict[str, Any], base: str) -> float | None:
    """Prefer the current tier over the base tier; values are 1e-6 currency units per 1M tokens."""
    for key in ("current_" + base, base):
        v = _num(it.get(key))
        if v is not None:
            return v / 1_000_000.0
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


def _sub2api_token_or_call_entry(
    *,
    mode: str,
    mult: float,
    ip_tok: float | None = None,
    op_tok: float | None = None,
    cr_tok: float | None = None,
    cw_tok: float | None = None,
    req_p: float | None = None,
    img_out: float | None = None,
    per_1m_in: float | None = None,
    per_1m_out: float | None = None,
    per_1m_cr: float | None = None,
    per_1m_cw: float | None = None,
) -> dict[str, Any] | None:
    if mode == "token":
        in_u = per_1m_in if per_1m_in is not None else (ip_tok * 1_000_000.0 if ip_tok is not None else None)
        if in_u is None:
            return None
        out_u = per_1m_out if per_1m_out is not None else (op_tok * 1_000_000.0 if op_tok is not None else None)
        cr_u = per_1m_cr if per_1m_cr is not None else (cr_tok * 1_000_000.0 if cr_tok is not None else None)
        cw_u = per_1m_cw if per_1m_cw is not None else (cw_tok * 1_000_000.0 if cw_tok is not None else None)
        if in_u > 0 or (out_u is not None and out_u > 0):
            if in_u <= 0:
                return None
            out_val = out_u if (out_u is not None and out_u >= 0) else in_u
            entry: dict[str, Any] = {
                "type": 0,
                "price": in_u / 2.0,
                "group_ratio": mult,
                "completion_ratio": out_val / in_u,
            }
            if cr_u is not None and cr_u >= 0:
                entry["cache_hits_ratio"] = cr_u / in_u
            if cw_u is not None and cw_u > 0:
                entry["cache_creation_ratio"] = cw_u / in_u
            return entry
    call_p = req_p if (req_p is not None and req_p > 0) else img_out
    if call_p is not None and call_p > 0:
        return {"type": 1, "price": call_p, "group_ratio": mult}
    return None


def _sub2api_nested_groups(d: dict[str, Any], plat_map: dict[str, str]) -> Result | None:
    """Schema B / B2: `groups[i].models` with `pricing`, `display_pricing`, or `official_pricing`."""
    gr: dict[str, float] = {}
    ug: dict[str, str] = {}
    by_model: dict[str, dict[str, Any]] = {}
    for g in d["groups"]:
        if not isinstance(g, dict):
            continue
        gname = str(g.get("name") or g.get("id") or "default").strip() or "default"
        raw_umult = g.get("user_rate_multiplier")
        mult = _num(raw_umult) if raw_umult is not None else _num(g.get("rate_multiplier"))
        if mult is None:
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
            pr = next((m.get(k) for k in ("pricing", "display_pricing") if isinstance(m.get(k), dict)), None)
            if pr is None and mult is not None and isinstance(m.get("official_pricing"), dict):
                pr = m["official_pricing"]
            if not name or not pr:
                continue
            ep = plat_map.get(str(m.get("platform") or "").lower()) or ep_default
            eps = [ep] if ep else None
            mode = str(pr.get("billing_mode") or "token").lower()
            src = pr
            if _num(src.get("input_price")) is None and _num(src.get("per_request_price")) is None:
                ivs = src.get("intervals")
                if isinstance(ivs, list) and ivs and isinstance(ivs[0], dict):
                    src = ivs[0]
            entry = _sub2api_token_or_call_entry(
                mode="token" if mode in ("token", "") else mode,
                mult=r,
                ip_tok=_num(src.get("input_price")),
                op_tok=_num(src.get("output_price")),
                cr_tok=_num(src.get("cache_read_price")),
                cw_tok=_num(src.get("cache_write_price")),
                req_p=_num(src.get("per_request_price")),
                img_out=_num(src.get("image_output_price")),
            )
            if entry is not None:
                _add_group_entry(by_model, gr, ug, name, gname, r, desc, entry, eps)
    rows = list(by_model.values())
    if not rows:
        return None
    cur = str(d.get("currency") or (d.get("config") or {}).get("default_currency") or "").upper()
    st = {"price": 1.0, "quota_display_type": "CNY", "quota_per_unit": 500000} if cur == "CNY" else {"quota_per_unit": 500000}
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, st, "sub2api"


def _sub2api_items_plaza(d: dict[str, Any], plat_map: dict[str, str]) -> Result | None:
    """Schema C (`data.items`): flattened Sub2API plaza rows with pre-computed `sale_*_cny_per_million`
    or CNY micros per 1M tokens (`current_input_price_micros` / `input_price_micros`)."""
    items = d.get("items")
    if not isinstance(items, list) or not any(
        isinstance(it, dict)
        and (
            "sale_input_cny_per_million" in it
            or "current_input_price_micros" in it
            or "input_price_micros" in it
        )
        for it in items
    ):
        return None
    gr: dict[str, float] = {}
    ug: dict[str, str] = {}
    by_model: dict[str, dict[str, Any]] = {}
    for it in items:
        if not isinstance(it, dict) or it.get("pricing_available") is False:
            continue
        name = str(it.get("model_id") or it.get("display_name") or it.get("name") or "").strip()
        if not name:
            continue
        gname = str(it.get("group_name") or it.get("group_id") or "default").strip() or "default"
        desc = str(it.get("group_description") or "").strip()
        ep = plat_map.get(str(it.get("platform") or "").lower())
        sale_in = _num(it.get("sale_input_cny_per_million"))
        if sale_in is not None:
            per_in = sale_in
            per_out = _num(it.get("sale_output_cny_per_million"))
            per_cr = _num(it.get("sale_cache_read_cny_per_million"))
            per_cw = _num(it.get("sale_cache_write_cny_per_million"))
        else:
            per_in = _micros_per_million(it, "input_price_micros")
            per_out = _micros_per_million(it, "output_price_micros")
            per_cr = _micros_per_million(it, "cache_read_price_micros")
            per_cw = _micros_per_million(it, "cache_write_price_micros")
        entry = _sub2api_token_or_call_entry(
            mode="token",
            mult=1.0,
            per_1m_in=per_in,
            per_1m_out=per_out,
            per_1m_cr=per_cr,
            per_1m_cw=per_cw,
        )
        if entry is not None:
            _add_group_entry(by_model, gr, ug, name, gname, 1.0, desc, entry, [ep] if ep else None)
    rows = list(by_model.values())
    if not rows:
        return None
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, {"price": 1.0, "quota_display_type": "CNY", "quota_per_unit": 500000}, "sub2api"


def _sub2api_flat_models(d: dict[str, Any], plat_map: dict[str, str]) -> Result | None:
    """Schema D/E (`data.models` with `input_usd_per_million` or `pricing.input_per_million`), skipping ungrouped reference lists."""
    models = d.get("models")
    if not isinstance(models, list) or not models:
        return None
    if d.get("pricing_basis") == "system_reference" and not (d.get("groups") or []):
        return None
    gr: dict[str, float] = {}
    ug: dict[str, str] = {}
    by_model: dict[str, dict[str, Any]] = {}
    default_g = "default"
    raw_groups = d.get("groups") if isinstance(d.get("groups"), list) else []
    if len(raw_groups) == 1 and isinstance(raw_groups[0], dict):
        default_g = str(raw_groups[0].get("name") or raw_groups[0].get("id") or "default").strip() or "default"
    cur_hint = str(d.get("currency") or "").upper()
    saw_usd = False
    saw_cny = cur_hint == "CNY"
    for m in models:
        if not isinstance(m, dict):
            continue
        name = str(m.get("model_id") or m.get("name") or m.get("id") or "").strip()
        if not name:
            continue
        pr = m.get("pricing") if isinstance(m.get("pricing"), dict) else None
        ep = plat_map.get(str(m.get("platform") or m.get("provider") or "").lower())
        entry: dict[str, Any] | None = None
        if "input_usd_per_million" in m or "starting_unit_usd" in m or "billing_unit" in m:
            saw_usd = True
            unit = str(m.get("billing_unit") or "token").lower()
            entry = _sub2api_token_or_call_entry(
                mode="token" if unit == "token" else "call",
                mult=1.0,
                per_1m_in=_num(m.get("input_usd_per_million")),
                per_1m_out=_num(m.get("output_usd_per_million")),
                per_1m_cr=_num(m.get("cache_read_usd_per_million")),
                per_1m_cw=_num(m.get("cache_write_usd_per_million")),
                req_p=_num(m.get("starting_unit_usd")),
            )
        elif pr and ("input_per_million" in pr or "amount" in pr):
            if str(pr.get("status") or "available").lower() not in ("available", "active", ""):
                continue
            mc = str(pr.get("currency") or cur_hint or "").upper()
            if mc == "CNY":
                saw_cny = True
            elif mc == "USD":
                saw_usd = True
            bm = str(pr.get("billing_mode") or "token").lower()
            entry = _sub2api_token_or_call_entry(
                mode=bm,
                mult=1.0,
                per_1m_in=_num(pr.get("input_per_million")),
                per_1m_out=_num(pr.get("output_per_million")),
                per_1m_cr=_num(pr.get("cache_read_per_million")),
                per_1m_cw=_num(pr.get("cache_write_per_million")),
                req_p=_num(pr.get("amount")),
            )
        if entry is not None:
            _add_group_entry(by_model, gr, ug, name, default_g, 1.0, "", entry, [ep] if ep else None)
    rows = list(by_model.values())
    if not rows:
        return None
    st: dict[str, Any] = {"quota_per_unit": 500000}
    if saw_cny and not saw_usd:
        st.update({"price": 1.0, "quota_display_type": "CNY"})
    else:
        st["quota_display_type"] = "USD"
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, st, "sub2api"


def _sub2api_channels_available(channels: list[Any], plat_map: dict[str, str]) -> Result | None:
    """Schema F (`/api/v1/channels/available`): `data[].platforms[].{groups, supported_models}`."""
    flat_groups: list[dict[str, Any]] = []
    for ch in channels:
        if not isinstance(ch, dict):
            continue
        ch_name = str(ch.get("name") or "").strip()
        ch_desc = str(ch.get("description") or "").strip()
        for plat in ch.get("platforms") or []:
            if not isinstance(plat, dict):
                continue
            models = plat.get("supported_models")
            if not isinstance(models, list) or not models:
                continue
            groups = [g for g in (plat.get("groups") or []) if isinstance(g, dict)]
            if not groups:
                groups = [{
                    "name": ch_name or str(plat.get("platform") or "default"),
                    "platform": plat.get("platform"),
                    "rate_multiplier": 1.0,
                    "description": ch_desc,
                }]
            for g in groups:
                item = dict(g)
                item.setdefault("platform", plat.get("platform"))
                if ch_desc and not item.get("description"):
                    item["description"] = ch_desc
                item["models"] = models
                flat_groups.append(item)
    if not flat_groups:
        return None
    return _sub2api_nested_groups({"groups": flat_groups}, plat_map)


def _sub2api_catalog_pricing(d: dict[str, Any], plat_map: dict[str, str]) -> Result | None:
    """Schema G (`/api/v1/pricing/models`): `data.catalog[].models[]` with `price.input_per_m` & optional `group_prices`."""
    catalog = d.get("catalog")
    if not isinstance(catalog, list) or not catalog:
        return None
    sg = d.get("sellable_groups") if isinstance(d.get("sellable_groups"), list) else []
    rg = d.get("groups") if isinstance(d.get("groups"), list) else []
    if str(d.get("pricing_basis") or "").lower() == "system_reference" and not (sg or rg):
        return None
    gr: dict[str, float] = {}
    ug: dict[str, str] = {}
    id_to_g: dict[Any, str] = {}
    for g in sg or rg:
        if not isinstance(g, dict):
            continue
        gn = str(g.get("name") or g.get("id") or "").strip()
        if not gn:
            continue
        if g.get("id") is not None:
            id_to_g[g["id"]] = gn
        mult = _num(g.get("user_rate_multiplier"))
        if mult is None:
            mult = _num(g.get("rate_multiplier"))
        gr[gn] = mult if (mult is not None and mult >= 0) else 1.0
        ug[gn] = str(g.get("description") or "").strip()

    default_g = next(iter(gr)) if len(gr) == 1 else "default"
    by_model: dict[str, dict[str, Any]] = {}
    for sec in catalog:
        if not isinstance(sec, dict):
            continue
        ep_sec = plat_map.get(str(sec.get("platform") or "").lower())
        for m in sec.get("models") or []:
            if not isinstance(m, dict):
                continue
            name = str(m.get("model") or m.get("model_id") or m.get("name") or "").strip()
            if not name:
                continue
            ep = plat_map.get(str(m.get("platform") or "").lower()) or ep_sec
            eps = [ep] if ep else None
            gps = m.get("group_prices")
            if isinstance(gps, dict) and gps:
                for gk, gp in gps.items():
                    if not isinstance(gp, dict):
                        continue
                    gname = id_to_g.get(gk, str(gk or default_g).strip() or default_g)
                    entry = _sub2api_token_or_call_entry(
                        mode="token",
                        mult=gr.get(gname, 1.0),
                        per_1m_in=_num(gp.get("input_per_m")) or _num(gp.get("input_per_million")),
                        per_1m_out=_num(gp.get("output_per_m")) or _num(gp.get("output_per_million")),
                        per_1m_cr=_num(gp.get("cache_read_per_m")) or _num(gp.get("cache_read_per_million")),
                        per_1m_cw=_num(gp.get("cache_write_per_m")) or _num(gp.get("cache_write_per_million")),
                    )
                    if entry is not None:
                        _add_group_entry(by_model, gr, ug, name, gname, gr.get(gname, 1.0), ug.get(gname, ""), entry, eps)
            else:
                pr = m.get("price") if isinstance(m.get("price"), dict) else m
                entry = _sub2api_token_or_call_entry(
                    mode="token",
                    mult=gr.get(default_g, 1.0),
                    per_1m_in=_num(pr.get("input_per_m")) or _num(pr.get("input_per_million")),
                    per_1m_out=_num(pr.get("output_per_m")) or _num(pr.get("output_per_million")),
                    per_1m_cr=_num(pr.get("cache_read_per_m")) or _num(pr.get("cache_read_per_million")),
                    per_1m_cw=_num(pr.get("cache_write_per_m")) or _num(pr.get("cache_write_per_million")),
                )
                if entry is not None:
                    _add_group_entry(by_model, gr, ug, name, default_g, gr.get(default_g, 1.0), ug.get(default_g, ""), entry, eps)

    rows = list(by_model.values())
    if not rows:
        return None
    cur = str(d.get("currency") or "USD").upper()
    st = {"price": 1.0, "quota_display_type": "CNY", "quota_per_unit": 500000} if cur == "CNY" else {"quota_display_type": cur, "quota_per_unit": 500000}
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, st, "sub2api"


def sub2api(j: Any) -> Result | None:
    """Sub2API `/api/v1/model-plaza`, `/api/v1/pricing/models` & `/api/v1/channels/available`: Schemas A..G."""
    d = j.get("data") if isinstance(j, dict) else None
    plat_map = {"anthropic": "anthropic", "openai": "openai", "gemini": "gemini"}
    if isinstance(d, list):
        return _sub2api_channels_available(d, plat_map)
    if not isinstance(d, dict):
        return None
    if isinstance(d.get("catalog"), list):
        res = _sub2api_catalog_pricing(d, plat_map)
        if res is not None:
            return res
    if isinstance(d.get("groups"), list) and any(isinstance(g, dict) and isinstance(g.get("models"), list) and g["models"] for g in d["groups"]):
        res = _sub2api_nested_groups(d, plat_map)
        if res is not None:
            return res
    if isinstance(d.get("items"), list):
        res = _sub2api_items_plaza(d, plat_map)
        if res is not None:
            return res
    if not isinstance(d.get("groups"), list):
        return _sub2api_flat_models(d, plat_map)
    gr: dict[str, float] = {}
    ug: dict[str, str] = {}
    id_to_group: dict[Any, str] = {}
    by_model: dict[str, dict[str, Any]] = {}

    # Schema A: top-level `models` array (`model_id`, `input_price` per 1M tokens)
    if not isinstance(d.get("models"), list):
        return None
    models = d["models"]
    if not any(isinstance(m, dict) and "model_id" in m and ("pricing_type" in m or "input_price" in m) for m in models):
        return _sub2api_flat_models(d, plat_map)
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
    status = {"quota_display_type": cur, "quota_per_unit": 500000}
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, status, "sub2api"


def gateway_models(j: Any) -> Result | None:
    """Custom API-gateway `/api/pricing` JSON schemas (CodeFlow, ApiVai, TokModel, MassiveTokens, Flint, CreditSwap, iTokens, Apiarium, TokenWay)."""
    if not isinstance(j, dict):
        return None
    # Variant 1: top-level or `data`-wrapped list under `models` (or `data` dict w/ `models`)
    d = j.get("data") if isinstance(j.get("data"), dict) and isinstance(j["data"].get("models"), list) else j
    models = d.get("models") if isinstance(d, dict) and isinstance(d.get("models"), list) else None
    rows: list[dict[str, Any]] = []
    status: dict[str, Any] = {"quota_display_type": "USD", "quota_per_unit": 500000}
    if models:
        cny_per_usd = _num(d.get("cnyPerUsd"))
        qpu = _num(d.get("quotaPerUsd")) or 500000
        cur_top = str(d.get("currency") or "").upper()
        is_fx_cny = isinstance(d.get("fx"), dict) and "vendors" in d
        if cny_per_usd is not None and cny_per_usd > 0:
            status = {"price": float(cny_per_usd), "quota_per_unit": int(qpu), "quota_display_type": "USD"}
        elif cur_top == "CNY" or is_fx_cny:
            status = {"price": 1.0, "quota_per_unit": int(qpu), "quota_display_type": "CNY"}
        for m in models:
            if not isinstance(m, dict) or m.get("active") is False or m.get("enabled") is False:
                continue
            name = str(m.get("model") or m.get("id") or m.get("name") or "").strip()
            if not name:
                continue
            ip = op = cr = cw = None
            if isinstance(m.get("usd_per_mtok"), dict):
                u = m["usd_per_mtok"]
                ip, op = _num(u.get("input")), _num(u.get("output"))
                cr = _num(u.get("cache_read"))
                cw = _num(u.get("cache_write_5m")) or _num(u.get("cache_write"))
            elif is_fx_cny and isinstance(m.get("price") or m.get("standard"), dict):
                pobj = m.get("price") if isinstance(m.get("price"), dict) else m["standard"]
                ip, op = _num(pobj.get("input")), _num(pobj.get("output"))
                cr, cw = _num(pobj.get("cacheRead")), _num(pobj.get("cacheWrite"))
            elif "usd_per_1m_input" in m:
                ip, op = _num(m.get("usd_per_1m_input")), _num(m.get("usd_per_1m_output"))
            elif "inputPricePerMillionTokens" in m:
                ip, op = _num(m.get("inputPricePerMillionTokens")), _num(m.get("outputPricePerMillionTokens"))
                cr = _num(m.get("cachedInputPricePerMillionTokens"))
                cw = _num(m.get("cacheWritePricePerMillionTokens"))
            elif "inputPrice" in m:
                ip, op = _num(m.get("inputPrice")), _num(m.get("outputPrice"))
                cr = _num(m.get("cacheRead")) if m.get("cacheRead") is not None else _num(m.get("cachedInputPrice"))
                cw = _num(m.get("cacheWrite"))
                if ip is not None and 0 < ip < 1e-4:
                    ip *= 1_000_000.0
                    op = (op * 1_000_000.0) if op is not None else None
                    cr = (cr * 1_000_000.0) if cr is not None else None
                    cw = (cw * 1_000_000.0) if cw is not None else None
            elif ("input_price" in m or "input" in m) and str(d.get("unit") or "").lower() in ("1m tokens", "per_million_tokens"):
                ip = _num(m.get("input_price")) if m.get("input_price") is not None else _num(m.get("input"))
                op = _num(m.get("output_price")) if m.get("output_price") is not None else _num(m.get("output"))
                cr = _num(m.get("cache_read_price")) if m.get("cache_read_price") is not None else _num(m.get("cached"))
                cw = _num(m.get("cache_write_price"))
            if ip is None or ip <= 0:
                continue
            row: dict[str, Any] = {
                "model_name": name,
                "quota_type": 0,
                "model_ratio": ip / 2.0,
                "completion_ratio": (op / ip) if (op is not None and op >= 0) else 1.0,
                "enable_groups": ["default"],
            }
            if cr is not None and cr >= 0:
                row["cache_ratio"] = cr / ip
            if cw is not None and cw > 0:
                row["create_cache_ratio"] = cw / ip
            rows.append(row)
    elif isinstance(j.get("data"), list) and j["data"] and isinstance(j["data"][0], dict) and "input_price" in j["data"][0] and "output_price" in j["data"][0]:
        # Variant 2: iTokens `{"data": [{name, input_price, output_price, cache_price, current_discount}]}`
        for m in j["data"]:
            if not isinstance(m, dict):
                continue
            name = str(m.get("name") or m.get("model_id") or "").strip()
            ip, op, cr = _num(m.get("input_price")), _num(m.get("output_price")), _num(m.get("cache_price"))
            if not name or ip is None or ip <= 0:
                continue
            disc = _num(m.get("current_discount"))
            mult = disc if (disc is not None and 0 < disc <= 2.0) else 1.0
            row = {
                "model_name": name,
                "quota_type": 0,
                "model_ratio": (ip * mult) / 2.0,
                "completion_ratio": (op / ip) if (op is not None and op >= 0) else 1.0,
                "enable_groups": ["default"],
            }
            if cr is not None and cr >= 0:
                row["cache_ratio"] = cr / ip
            rows.append(row)
    if not rows:
        return None
    return {"data": rows, "group_ratio": {"default": 1.0}, "usable_group": {"default": "默认"}}, status, "api-gateway"


def pricing_feed(j: Any) -> Result | None:
    """Top-level self-published feed: `{currency, unit, pricing: [{model, official: {input: {amount|micros, currency}, ...}}]}`."""
    if not isinstance(j, dict):
        return None
    items = j.get("pricing")
    if not isinstance(items, list) or not items:
        return None
    cur = _currency(j.get("currency"))
    if cur not in ("USD", "CNY") or not _unit_currency(j.get("unit"))[0]:
        return None
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for it in items:
        if not isinstance(it, dict):
            continue
        name = str(it.get("model") or it.get("model_name") or "").strip()
        official = it.get("official")
        if not name or name in seen or not isinstance(official, dict):
            continue
        item_cur = _currency(it.get("currency"))
        if item_cur and item_cur != cur:
            continue
        ip = _price_amount(official.get("input"), cur)
        if ip is None or ip <= 0:
            continue
        op = _price_amount(official.get("output"), cur)
        cr = _price_amount(official.get("cached_input"), cur)
        cw = _price_amount(official.get("cache_write"), cur)
        row = _per_million_row(name, ip, op, cr, cw, groups=["default"])
        if row is None:
            continue
        seen.add(name)
        rows.append(row)
    if not rows:
        return None
    status = _direct_status(cur)
    return {"data": rows, "group_ratio": {"default": 1.0}, "usable_group": {"default": "默认"}}, status, "api-gateway"


def explicit_per_million(j: Any) -> Result | None:
    """New API fork rows with explicit `price_currency` + `input_price_per_million` / `output_price_per_million`."""
    if not isinstance(j, dict):
        return None
    data = j.get("data")
    if not isinstance(data, list) or not data:
        return None
    if not any(
        isinstance(m, dict)
        and "price_currency" in m
        and ("input_price_per_million" in m or "output_price_per_million" in m)
        for m in data
    ):
        return None
    rows: list[dict[str, Any]] = []
    curs: set[str] = set()
    for m in data:
        if not isinstance(m, dict):
            continue
        name = str(m.get("model_name") or "").strip()
        if not name or m.get("pricing_configured") is False:
            continue
        qt = _num(m.get("quota_type"))
        if qt is not None and qt != 0:
            continue
        cur = _currency(m.get("price_currency"))
        if cur not in ("CNY", "USD"):
            continue
        ip = _num(m.get("input_price_per_million"))
        op = _num(m.get("output_price_per_million"))
        cp = _num(m.get("cache_price_per_million"))
        if cp is None:
            cp = _num(m.get("cache_read_price_per_million"))
        cw = _num(m.get("cache_write_price_per_million"))
        groups = [str(g).strip() for g in (m.get("enable_groups") or []) if isinstance(g, str) and str(g).strip()]
        eps = [str(e) for e in (m.get("supported_endpoint_types") or []) if isinstance(e, str)]
        row = _per_million_row(name, ip, op, cp, cw, groups=groups or ["default"], endpoints=eps)
        if row is None:
            continue
        rows.append(row)
        curs.add(cur)
    if not rows or len(curs) != 1:
        return None
    cur = next(iter(curs))
    raw_gr = j.get("group_ratio") if isinstance(j.get("group_ratio"), dict) else {}
    gr = {g: float(r) for g, r in raw_gr.items() if _num(r) is not None}
    ug = j.get("usable_group") if isinstance(j.get("usable_group"), dict) else {}
    status = _direct_status(cur)
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, status, "new-api"


def route_prices(j: Any) -> Result | None:
    """Models whose price lives in `route_prices[route].{unit: per_million_tokens, input, output, cache_read, ...}`."""
    if not isinstance(j, dict):
        return None
    data = j.get("data")
    if not isinstance(data, list) or not data:
        return None
    if not any(isinstance(m, dict) and isinstance(m.get("route_prices"), dict) for m in data):
        return None
    raw_gr = j.get("group_ratio") if isinstance(j.get("group_ratio"), dict) else {}
    gr = {g: float(r) for g, r in raw_gr.items() if _num(r) is not None}
    rows: list[dict[str, Any]] = []
    curs: set[str] = set()
    for m in data:
        if not isinstance(m, dict):
            continue
        name = str(m.get("model_name") or "").strip()
        rp = m.get("route_prices")
        if not name or not isinstance(rp, dict) or not rp:
            continue
        qt = _num(m.get("quota_type"))
        if qt is not None and qt != 0:
            continue
        groups = [str(g).strip() for g in (m.get("enable_groups") or []) if isinstance(g, str) and str(g).strip()]
        valid: list[tuple[str, dict[str, Any], str | None]] = []
        for rk, rv in rp.items():
            if not isinstance(rv, dict):
                continue
            ok, ucur = _unit_currency(rv.get("unit"))
            if ok:
                valid.append((str(rk), rv, ucur))
        if not valid:
            continue
        matches = [v for v in valid if v[0] in groups]
        if len(matches) == 1:
            rk, rv, ucur = matches[0]
        elif len(valid) == 1:
            rk, rv, ucur = valid[0]
        else:
            continue
        cur = (
            ucur
            or _currency(rv.get("currency"))
            or _currency(m.get("price_currency"))
            or _currency(m.get("currency"))
            or _currency(j.get("currency"))
            or "USD"
        )
        if cur not in ("USD", "CNY"):
            continue
        row = _per_million_row(
            name,
            _num(rv.get("input")),
            _num(rv.get("output")),
            _num(rv.get("cache_read")),
            _num(rv.get("cache_write")),
            groups=groups or [rk],
            endpoints=[str(e) for e in (m.get("supported_endpoint_types") or []) if isinstance(e, str)],
        )
        if row is None:
            continue
        rows.append(row)
        curs.add(cur)
        for g in groups or [rk]:
            gr.setdefault(g, 1.0)
    if not rows or len(curs) != 1:
        return None
    cur = next(iter(curs))
    ug = j.get("usable_group") if isinstance(j.get("usable_group"), dict) else {}
    status = _direct_status(cur)
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, status, "new-api"


def direct_billing(j: Any) -> Result | None:
    """Direct-price fork rows (`billing_mode == "direct"`): literal per-1M-token or per-request prices."""
    if not isinstance(j, dict):
        return None
    data = j.get("data")
    if not isinstance(data, list) or not data:
        return None
    if not any(
        isinstance(m, dict) and str(m.get("billing_mode") or "").strip().lower() == "direct"
        for m in data
    ):
        return None
    default_cur = _currency(j.get("currency")) or "CNY"
    if default_cur not in ("CNY", "USD"):
        return None
    raw_gr = j.get("group_ratio") if isinstance(j.get("group_ratio"), dict) else {}
    gr = {g: float(r) for g, r in raw_gr.items() if _num(r) is not None}
    ug = j.get("usable_group") if isinstance(j.get("usable_group"), dict) else {}
    rows: list[dict[str, Any]] = []
    curs: set[str] = set()
    for m in data:
        if not isinstance(m, dict):
            continue
        if str(m.get("billing_mode") or "").strip().lower() != "direct":
            continue
        if m.get("configured") is False:
            continue
        name = str(m.get("model_name") or "").strip()
        if not name:
            continue
        cur = _currency(m.get("price_currency")) or _currency(m.get("currency")) or default_cur
        if cur not in ("CNY", "USD"):
            continue
        groups = [str(g).strip() for g in (m.get("enable_groups") or []) if isinstance(g, str) and str(g).strip()]
        groups = groups or ["default"]
        eps = [str(e) for e in (m.get("supported_endpoint_types") or []) if isinstance(e, str)]
        btype = str(m.get("billing_type") or "").strip().lower()
        qt = _num(m.get("quota_type"))
        if btype in ("tokens", "token") and (qt is None or qt == 0):
            row = _per_million_row(
                name,
                _num(m.get("input_price")),
                _num(m.get("output_price")),
                _num(m.get("cache_read_price")),
                _num(m.get("cache_write_price")),
                groups=groups,
                endpoints=eps,
            )
        elif btype in ("request", "call") and (qt is None or qt == 1):
            req_p = _num(m.get("request_price"))
            if req_p is None or req_p <= 0:
                continue
            row = {
                "model_name": name,
                "quota_type": 1,
                "model_price": req_p,
                "enable_groups": groups,
            }
            if eps:
                row["supported_endpoint_types"] = eps
        else:
            continue
        if row is None:
            continue
        rows.append(row)
        curs.add(cur)
        for g in groups:
            gr.setdefault(g, 1.0)
    if not rows or len(curs) != 1:
        return None
    cur = next(iter(curs))
    status = _direct_status(cur)
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, status, "new-api"


def rate_card(j: Any) -> Result | None:
    """Rate-card fork: `rate_card.currency` + a single per-1M-token tier's explicit `unit_prices`."""
    if not isinstance(j, dict):
        return None
    data = j.get("data")
    if not isinstance(data, list) or not data:
        return None
    if not any(isinstance(m, dict) and isinstance(m.get("rate_card"), dict) for m in data):
        return None
    rows: list[dict[str, Any]] = []
    curs: set[str] = set()
    for m in data:
        if not isinstance(m, dict):
            continue
        name = str(m.get("model_name") or m.get("model") or "").strip()
        rc = m.get("rate_card")
        if not name or not isinstance(rc, dict):
            continue
        cur = _currency(rc.get("currency")) or _currency(m.get("currency"))
        if cur not in ("USD", "CNY"):
            continue
        tiers = rc.get("tiers")
        if not isinstance(tiers, list) or len(tiers) != 1 or not isinstance(tiers[0], dict):
            continue
        tier = tiers[0]
        ok, ucur = _unit_currency(tier.get("unit"))
        if not ok or (ucur and ucur != cur):
            continue
        up = tier.get("unit_prices")
        if not isinstance(up, dict):
            continue
        ip = _num(up.get("input"))
        op = _num(up.get("output"))
        cr = _num(up.get("cached_input"))
        if cr is None:
            cr = _num(up.get("cache_read"))
        cw = _num(up.get("cache_write"))
        row = _per_million_row(name, ip, op, cr, cw, groups=["default"])
        if row is None:
            continue
        rows.append(row)
        curs.add(cur)
    if not rows or len(curs) != 1:
        return None
    cur = next(iter(curs))
    status = _direct_status(cur)
    return {"data": rows, "group_ratio": {"default": 1.0}, "usable_group": {"default": "默认"}}, status, "new-api"


_POIXE_GROUP_DESCS = {
    "default": "默认",
    "cli2api": "cli2api (CLI来源)",
}
_POIXE_CW_NAMES = ("缓存写入(5m)", "缓存写入(30m)", "缓存写入")


def _poixe_cache_write(billing: Any) -> float | None:
    """Extract standard-tier cache-write USD/1M price from Poixe `billing.rows` when present."""
    if not isinstance(billing, dict):
        return None
    rows = billing.get("rows")
    if not isinstance(rows, list):
        return None
    for row in rows:
        if not isinstance(row, dict) or str(row.get("condition") or "").strip() != "标准":
            continue
        comps = row.get("components")
        if not isinstance(comps, list):
            continue
        by_name: dict[str, float] = {}
        for comp in comps:
            if not isinstance(comp, dict):
                continue
            cname = str(comp.get("name") or "").strip()
            cprice = _num(comp.get("price"))
            if cname and cprice is not None and cprice > 0 and cname not in by_name:
                by_name[cname] = cprice
        for wanted in _POIXE_CW_NAMES:
            if wanted in by_name:
                return by_name[wanted]
    return None


def adapt_poixe_price_v2(payload: Any) -> Result | None:
    """Poixe AI `/api/tool/price_v2`: `{family: {upstream: {model: {price_config, level_config, billing}}}}` (USD/1M)."""
    if not isinstance(payload, dict) or not payload:
        return None
    if any(k in payload for k in ("data", "models", "pricing", "group_ratio", "plans")):
        return None
    if not all(isinstance(v, dict) for v in payload.values()):
        return None

    has_poixe_sig = False
    by_model: dict[str, dict[str, tuple[float, float | None, float | None, float | None]]] = {}

    for upstreams in payload.values():
        for upstream, models in upstreams.items():
            if not isinstance(models, dict):
                continue
            up_name = str(upstream or "").strip() or "default"
            for model_name, obj in models.items():
                if not isinstance(obj, dict):
                    continue
                pc = obj.get("price_config")
                if not isinstance(pc, dict) or "input" not in pc:
                    continue
                lc = obj.get("level_config")
                billing = obj.get("billing")
                if isinstance(lc, dict) or isinstance(billing, dict):
                    has_poixe_sig = True
                if lc is None or (isinstance(lc, dict) and not lc):
                    discount = 1.0
                elif isinstance(lc, dict) and "2000" in lc:
                    d_val = _num(lc.get("2000"))
                    if d_val is None or not (0 < d_val <= 10):
                        continue
                    discount = d_val
                else:
                    continue

                in_p = _num(pc.get("input"))
                if in_p is None or in_p <= 0:
                    continue
                out_p = _num(pc.get("output"))
                cache_p = _num(pc.get("cache"))
                cw_p = _poixe_cache_write(billing)

                eff_in = in_p * discount
                eff_out = (out_p * discount) if (out_p is not None and out_p > 0) else None
                eff_cache = (cache_p * discount) if (cache_p is not None and cache_p > 0) else None
                eff_cw = (cw_p * discount) if (cw_p is not None and cw_p > 0) else None

                mname = str(model_name or "").strip()
                if not mname:
                    continue
                by_model.setdefault(mname, {})[up_name] = (eff_in, eff_out, eff_cache, eff_cw)

    if not has_poixe_sig or not by_model:
        return None

    rows: list[dict[str, Any]] = []
    group_ratio: dict[str, float] = {}
    usable_group: dict[str, str] = {}

    for mname, up_prices in by_model.items():
        by_sig: dict[
            tuple[float, float | None, float | None, float | None],
            tuple[list[str], tuple[float, float | None, float | None, float | None]],
        ] = {}
        for up_name, vals in sorted(up_prices.items()):
            sig = (
                round(vals[0], 8),
                round(vals[1], 8) if vals[1] is not None else None,
                round(vals[2], 8) if vals[2] is not None else None,
                round(vals[3], 8) if vals[3] is not None else None,
            )
            if sig not in by_sig:
                by_sig[sig] = ([up_name], vals)
            else:
                by_sig[sig][0].append(up_name)

        if len(by_sig) == 1:
            _, vals = next(iter(by_sig.values()))
            row = _per_million_row(mname, vals[0], vals[1], vals[2], vals[3], groups=["default"])
            if row is not None:
                rows.append(row)
                group_ratio["default"] = 1.0
                usable_group.setdefault("default", _POIXE_GROUP_DESCS["default"])
            continue

        default_sig = next((s for s, (ups, _) in by_sig.items() if "default" in ups), None)
        if default_sig is None:
            default_sig = min(by_sig, key=lambda s: (s[0], by_sig[s][0][0]))

        group_entries: list[tuple[str, tuple[float, float | None, float | None, float | None]]] = [
            ("default", by_sig[default_sig][1])
        ]
        for sig, (ups, vals) in sorted(by_sig.items(), key=lambda kv: (kv[1][0][0], kv[0][0])):
            if sig == default_sig:
                continue
            gname = next((u for u in ups if u != "default"), ups[0])
            group_entries.append((gname, vals))

        gp: dict[str, Any] = {}
        for gname, (ei, eo, ec, ecw) in group_entries:
            out_val = eo if (eo is not None and eo > 0) else ei
            entry: dict[str, Any] = {
                "type": 0,
                "price": ei / 2.0,
                "group_ratio": 1.0,
                "completion_ratio": out_val / ei,
            }
            if ec is not None and ec > 0:
                entry["cache_hits_ratio"] = ec / ei
            if ecw is not None and ecw > 0:
                entry["create_cache_ratio"] = ecw / ei
            gp[gname] = entry
            group_ratio[gname] = 1.0
            usable_group.setdefault(gname, _POIXE_GROUP_DESCS.get(gname, gname))

        rows.append(
            {
                "model_name": mname,
                "quota_type": 0,
                "enable_groups": list(gp),
                "group_price": gp,
            }
        )

    if not rows:
        return None
    return {"data": rows, "group_ratio": group_ratio, "usable_group": usable_group}, _direct_status("USD"), "poixe-price-v2"


def routara_routing_catalog(j: Any) -> Result | None:
    """Routara public routing catalog: {"service_available": bool, "models": [{id, pricing_unit, input_price_1m, output_price_1m, unit_price_usd, route_available}]}."""
    if not (
        isinstance(j, dict)
        and "service_available" in j
        and isinstance(j.get("models"), list)
        and j["models"]
        and isinstance(j["models"][0], dict)
        and "pricing_unit" in j["models"][0]
        and "unit_price_usd" in j["models"][0]
    ):
        return None
    rows: list[dict[str, Any]] = []
    for it in j["models"]:
        if not isinstance(it, dict) or it.get("route_available") is False:
            continue
        mname = str(it.get("id") or "").strip()
        if not mname:
            continue
        punit = str(it.get("pricing_unit") or "").strip().lower()
        if punit == "per_million_tokens":
            row = _per_million_row(
                mname,
                _num(it.get("input_price_1m")),
                _num(it.get("output_price_1m")),
                _num(it.get("cache_read_price_1m") or it.get("cached_input_price_1m")),
            )
            if row:
                rows.append(row)
        elif punit in ("per_image", "per_request", "per_call"):
            up = _num(it.get("unit_price_usd"))
            if up is not None and up > 0:
                rows.append(
                    {
                        "model_name": mname,
                        "quota_type": 1,
                        "model_price": up,
                        "enable_groups": ["default"],
                    }
                )
    if not rows:
        return None
    return (
        {"data": rows, "group_ratio": {"default": 1.0}, "usable_group": {"default": "default"}},
        _direct_status("USD"),
        "routara-catalog",
    )


def price_cny_per_million(j: Any) -> Result | None:
    """New API fork rows carrying explicit per-group CNY/1M dicts: `price_cny_per_million: {g: {input, output}}`."""
    if not isinstance(j, dict):
        return None
    data = j.get("data")
    if not isinstance(data, list) or not data:
        return None
    if not any(isinstance(m, dict) and isinstance(m.get("price_cny_per_million"), dict) for m in data):
        return None
    rows: list[dict[str, Any]] = []
    gr: dict[str, float] = {}
    for m in data:
        if not isinstance(m, dict):
            continue
        name = str(m.get("model_name") or "").strip()
        pcm = m.get("price_cny_per_million")
        if not name or not isinstance(pcm, dict) or not pcm:
            continue
        gp: dict[str, Any] = {}
        for g, vals in pcm.items():
            if not isinstance(vals, dict):
                continue
            ip = _num(vals.get("input"))
            if ip is None or ip <= 0:
                continue
            op = _num(vals.get("output"))
            cp = _num(vals.get("cache")) if vals.get("cache") is not None else _num(vals.get("cache_read"))
            gname = str(g).strip() or "default"
            entry: dict[str, Any] = {
                "type": 0,
                "price": ip / 2.0,
                "group_ratio": 1.0,
                "completion_ratio": (op / ip) if (op is not None and op >= 0) else 1.0,
            }
            if cp is not None and cp > 0:
                entry["cache_hits_ratio"] = cp / ip
            gp[gname] = entry
            gr.setdefault(gname, 1.0)
        if not gp:
            continue
        rows.append({"model_name": name, "quota_type": 0, "enable_groups": list(gp), "group_price": gp})
    if not rows:
        return None
    ug = j.get("usable_group") if isinstance(j.get("usable_group"), dict) else {}
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, _direct_status("CNY"), "new-api"


def direct_token_prices(j: Any) -> Result | None:
    """New API fork rows with `input_price`/`output_price` per 1M tokens when `model_ratio` is absent."""
    if not isinstance(j, dict):
        return None
    data = j.get("data")
    if not isinstance(data, list) or not data:
        return None
    if any(
        isinstance(m, dict)
        and (
            m.get("rate_card") is not None
            or ((_num(m.get("model_ratio")) or 0) > 0)
            or ((_num(m.get("model_price")) or 0) > 0)
            or (isinstance(m.get("group_price"), dict) and bool(m.get("group_price")))
        )
        for m in data
    ):
        return None
    if not any(
        isinstance(m, dict)
        and "model_name" in m
        and "model_ratio" not in m
        and _num(m.get("input_price")) is not None
        and _num(m.get("output_price")) is not None
        for m in data
    ):
        return None
    raw_gr = j.get("group_ratio") if isinstance(j.get("group_ratio"), dict) else {}
    gr = {g: float(r) for g, r in raw_gr.items() if _num(r) is not None}
    ug = j.get("usable_group") if isinstance(j.get("usable_group"), dict) else {}
    rows: list[dict[str, Any]] = []
    for m in data:
        if not isinstance(m, dict) or m.get("configured") is False:
            continue
        name = str(m.get("model_name") or "").strip()
        if not name or _num(m.get("model_ratio")) is not None:
            continue
        qt = _num(m.get("quota_type"))
        if qt is not None and qt != 0:
            continue
        ip = _num(m.get("input_price"))
        op = _num(m.get("output_price"))
        if ip is None or ip <= 0 or op is None or op < 0:
            continue
        cp = _num(m.get("cache_read_price")) if m.get("cache_read_price") is not None else _num(m.get("cache_price"))
        cw = _num(m.get("cache_write_price"))
        groups = [str(g).strip() for g in (m.get("enable_groups") or []) if isinstance(g, str) and str(g).strip()]
        eps = [str(e) for e in (m.get("supported_endpoint_types") or []) if isinstance(e, str)]
        row = _per_million_row(name, ip, op, cp, cw, groups=groups or ["default"], endpoints=eps)
        if row is not None:
            rows.append(row)
            for g in groups or ["default"]:
                gr.setdefault(g, 1.0)
    if not rows:
        return None
    return {"data": rows, "group_ratio": gr, "usable_group": ug}, None, "new-api"


ADAPTERS = (
    pricing_feed,
    explicit_per_million,
    price_cny_per_million,
    route_prices,
    direct_billing,
    rate_card,
    direct_token_prices,
    newapi,
    voapi,
    sub2api,
    legacy_ratio_maps,
    public_schema,
    gateway_models,
    openrouter,
    adapt_poixe_price_v2,
    routara_routing_catalog,
)


def adapt(j: Any) -> Result | None:
    for f in ADAPTERS:
        try:
            r = f(j)
        except Exception:  # noqa: BLE001
            r = None
        if r is not None and r[0].get("data"):
            return r
    return None
