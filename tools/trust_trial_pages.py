"""Consumer decision pages & widgets: 30s onboarding wizard, /trust/ radar, and /trial/ free-tier zone (stdlib only)."""
from __future__ import annotations

import json
import re
from html import escape as _html_escape
from typing import Any

import psl
import pricing as P
import scoring as S
import verifications as V


def E(s: Any) -> str:
    return _html_escape("" if s is None else str(s), quote=True)


WIZARD_SCENES: list[dict[str, Any]] = [
    {
        "id": "claude-code",
        "label": "Claude Code / 编程 Agent",
        "models": ("claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2", "claude-haiku-5-5"),
        "req_ep": ("anthropic",),
        "url_suffix": "",
        "env_kind": "anthropic",
        "tip": "优先选原生 Claude 接口（保留签名与 7:2:1 缓存折扣），避免套壳或只转发对话接口。",
    },
    {
        "id": "codex-gpt",
        "label": "Codex CLI / GPT-6 开发",
        "models": ("gpt-6.1-sol", "gpt-6-astra", "gpt-6.2-astra", "gpt-5.4"),
        "req_ep": ("openai-response", "openai"),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "tip": "优先选支持新版 Codex 协议与 GPT-6 系列的常规分组，避开特惠混池。",
    },
    {
        "id": "cursor-cherry",
        "label": "Cursor / Cherry Studio 日常",
        "models": ("claude-sonnet-5-5", "gpt-5.4", "deepseek-v4.1-flash", "gemini-4-carbon"),
        "req_ep": ("openai",),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "tip": "选主流全能老站：一次配置同时调用 Claude / GPT / DeepSeek，价格稳定最重要。",
    },
    {
        "id": "deepseek",
        "label": "DeepSeek 省钱批量",
        "models": ("deepseek-v4.1-flash", "deepseek-v4-pro", "deepseek-chat", "deepseek-reasoner"),
        "req_ep": (),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "tip": "注意部分站对 DeepSeek 实行白天高峰/夜间低峰分时计价，批量任务避开高倍率站。",
    },
    {
        "id": "gemini-media",
        "label": "Gemini / 生图与视频",
        "models": ("gemini-4-carbon", "gemini-4-neon", "gpt-image-2.6-sunburst", "gpt-image-2.5-flare"),
        "req_ep": ("gemini", "image", "video"),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "tip": "生图注意核对分辨率按次单价，Gemini 长上下文留意是否支持原生长文接口。",
    },
]

WIZARD_GOALS: list[tuple[str, str]] = [
    ("stable", "稳妥省心（老站与实测优先）"),
    ("value", "性价比优先（同协议低折）"),
    ("trial", "0 元 / 免邮箱先试水"),
]

_UNREACHABLE_RE = re.compile(r"URLError|Timeout|SSL|Connection|RemoteDisconnected|IncompleteRead|HTTP\s+(?:404|5\d\d)", re.I)


def _trial_signals(st: dict[str, Any], qs: list[P.Quote]) -> list[tuple[str, str]]:
    """Return [(token, human_label)] describing 0-cost or low-barrier trial options on a station."""
    out: list[tuple[str, str]] = []
    groups = st.get("groups") or []
    if any(q.free or (q.welfare and q.kind == "token" and q.input_cny == 0) for q in qs):
        out.append(("free_model", "含免费模型"))
    if any(g.get("selectable") and g.get("welfare") for g in groups):
        out.append(("free_group", "有体验/福利分组"))
    if st.get("email_verification") is False:
        out.append(("no_email", "免邮箱秒注册"))
    if st.get("checkin_enabled"):
        cq = st.get("checkin_quota")
        out.append(("checkin", f"每日签到{'送额度' if cq else ''}"))
    if st.get("web_playground"):
        out.append(("playground", "支持网页直测"))
    if st.get("new_user_usd"):
        out.append(("gift", f"新人赠 ${st['new_user_usd']:g}"))
    elif isinstance(st.get("min_topup"), (int, float)) and st["min_topup"] <= 10:
        out.append(("gift", f"低门槛起充 {st['min_topup']:g}"))
    return out


def _pick_std_group(st: dict[str, Any], qs: list[P.Quote]) -> str:
    """Pick the cleanest selectable standard group name for user API-key setup."""
    sel_std = [
        g for g in (st.get("groups") or [])
        if g.get("selectable") and not g.get("welfare") and not g.get("caveats")
    ]
    for g in sel_std:
        if str(g.get("name") or "").lower() == "default":
            return "default"
    if sel_std:
        return str(sorted(sel_std, key=lambda g: (float(g.get("ratio") or 99), str(g.get("name") or "")))[0]["name"])
    for q in qs:
        if q.lane == "standard" and q.group and not q.welfare:
            return str(q.group)
    return "default"


def _fmt_cny_short(v: float | None) -> str:
    if v is None:
        return "—"
    if v == 0:
        return "¥0"
    if v >= 10:
        return f"¥{v:.1f}".rstrip("0").rstrip(".")
    if v >= 0.1:
        return f"¥{v:.2f}".rstrip("0").rstrip(".")
    return f"¥{v:.4f}".rstrip("0").rstrip(".")


def _fmt_age_plain(days: Any, shared_host: Any) -> str:
    if shared_host:
        return f"托管子域 (*.{shared_host})"
    if not isinstance(days, (int, float)) or days < 0:
        return "站龄待补查"
    if days < 90:
        return f"新站 {int(days)} 天（先小额试水）"
    if days < 365:
        return f"{int(round(days / 30))} 个月"
    return f"开站 {days / 365:.1f} 年"


def build_wizard_payload(
    stations: dict[str, dict[str, Any]],
    by_station: dict[str, list[P.Quote]],
    intel: dict[str, Any],
    verif_map: dict[str, dict[str, Any]],
    cfg: dict[str, Any],
) -> dict[str, Any]:
    """Build compact JSON payload for homepage 30-second Primary + Backup station wizard."""
    rate = float(cfg.get("usd_cny_rate", 6.67))
    # Precompute eligible stations once
    pool: list[dict[str, Any]] = []
    for dom, st in stations.items():
        if int(st.get("consecutive_failures") or 0) >= 3:
            continue
        vr = verif_map.get(dom)
        if vr and vr.get("verdict") in ("fake", "downgraded", "suspect"):
            continue
        qs = by_station.get(dom, [])
        if not qs:
            continue
        sc: S.StationScore = st["score"]
        it = intel.get(dom) or {}
        cm = st.get("cm") or {}
        off = cm.get("off_pct")
        age = it.get("domain_age_days")
        eps = set(st.get("endpoints") or ())
        trials = _trial_signals(st, qs)
        pure_groups = not any(
            g.get("selectable") and not g.get("welfare") and g.get("caveats")
            for g in (st.get("groups") or [])
        )
        std_quotes: dict[str, P.Quote] = {}
        for q in qs:
            if q.lane != "standard" or q.free or q.welfare or q.anomaly:
                continue
            cur = std_quotes.get(q.canonical)
            val = q.input_cny if q.kind == "token" else q.call_cny
            cval = (cur.input_cny if cur.kind == "token" else cur.call_cny) if cur else None
            if val is not None and (cur is None or (cval is not None and val < cval)):
                std_quotes[q.canonical] = q
        tp = st.get("topup_price")
        tp_lbl, tp_cls, _ = P.topup_provenance(st, sc.stage)
        pool.append({
            "dom": dom,
            "root": psl.registrable_root(dom),
            "name": str(st.get("display_name") or dom)[:24],
            "sc": float(sc.total),
            "grade": sc.grade,
            "age": int(age) if isinstance(age, (int, float)) else None,
            "shared": it.get("shared_host"),
            "eps": eps,
            "std_quotes": std_quotes,
            "off": float(off) if isinstance(off, (int, float)) else None,
            "hl": ((st.get("cm") or {}).get("hl") or ""),
            "tp": tp,
            "tp_lbl": tp_lbl,
            "tp_cls": tp_cls,
            "ver_ok": bool(vr and vr.get("verdict") in ("authentic", "verified_live")),
            "ver_self": bool(vr and vr.get("source_type") == "self_probe"),
            "ver_src": V.SOURCE_LABELS.get(str(vr.get("source_name") or ""), str(vr.get("source_name") or "")) if vr else "",
            "pure": pure_groups,
            "trials": trials,
            "grp": _pick_std_group(st, qs),
        })

    # Precompute compact headline helper
    def _disc_str(off_pct: float | None) -> str:
        if off_pct is None:
            return "按接口标准价"
        if off_pct < 10:
            return "约官网 <1 折"
        if off_pct < 95:
            return f"约官网 {off_pct / 10:.1f} 折"
        if off_pct <= 105:
            return "近官网原价"
        return f"约官网 {off_pct / 100:.1f} 倍"

    results: dict[str, dict[str, list[dict[str, Any]]]] = {}
    scenes_meta: list[dict[str, Any]] = []
    for scene in WIZARD_SCENES:
        sid = scene["id"]
        req_ep = set(scene["req_ep"])
        target_models = scene["models"]
        results[sid] = {}
        matched: list[tuple[dict[str, Any], P.Quote]] = []
        for item in pool:
            q_hit = next((item["std_quotes"][m] for m in target_models if m in item["std_quotes"]), None)
            if not q_hit:
                continue
            if req_ep and item["eps"] and not (item["eps"] & req_ep):
                continue
            # Ensure claude-code / codex strictly match protocol tag when station declares endpoints
            if sid == "claude-code" and not item["eps"] and "anthropic" not in P.endpoint_tags(q_hit.endpoints):
                continue
            matched.append((item, q_hit))
        if len(matched) < 2 and req_ep:
            # Relax endpoint constraint if fewer than 2 matched
            seen_d = {it["dom"] for it, _ in matched}
            for item in pool:
                if item["dom"] in seen_d:
                    continue
                q_hit = next((item["std_quotes"][m] for m in target_models if m in item["std_quotes"]), None)
                if q_hit:
                    matched.append((item, q_hit))

        for gid, _glbl in WIZARD_GOALS:
            cands = list(matched)
            if gid == "trial":
                tr_cands = [(it, q) for it, q in cands if it["trials"]]
                if tr_cands:
                    cands = tr_cands
            elif gid == "value":
                val_cands = [(it, q) for it, q in cands if it["sc"] >= 55.0 and it["off"] is not None]
                if len(val_cands) >= 2:
                    cands = val_cands

            def _sort_key(pair: tuple[dict[str, Any], P.Quote]) -> tuple:
                it, q = pair
                ver_bonus = 1 if it["ver_ok"] else 0
                age_val = it["age"] if it["age"] is not None else 0
                pure_b = 1 if it["pure"] else 0
                if gid == "stable":
                    return (
                        -(ver_bonus * 12 + (4 if age_val >= 365 else (2 if age_val >= 180 else 0)) + pure_b * 3 + it["sc"]),
                        -(age_val),
                        it["off"] if it["off"] is not None else 9e9,
                        it["dom"],
                    )
                if gid == "value":
                    off_v = it["off"] if it["off"] is not None else 999.0
                    # Penalize unverified <10 day newborn slightly even in value mode
                    new_pen = 30.0 if (it["age"] is not None and it["age"] < 30) or it["shared"] else 0.0
                    return (off_v + new_pen, -ver_bonus, -it["sc"], it["dom"])
                # trial
                has_free = 1 if any(k in ("free_model", "free_group", "gift") for k, _ in it["trials"]) else 0
                no_mail = 1 if any(k == "no_email" for k, _ in it["trials"]) else 0
                return (-(has_free * 20 + no_mail * 10 + ver_bonus * 6 + it["sc"]), it["dom"])

            cands.sort(key=_sort_key)
            picked: list[dict[str, Any]] = []
            seen_roots: set[str] = set()
            for it, q in cands:
                if it["root"] in seen_roots:
                    continue
                seen_roots.add(it["root"])
                m_px = (
                    f"{q.canonical}: {_fmt_cny_short(q.input_cny)} / {_fmt_cny_short(q.output_cny)}"
                    if q.kind == "token" else f"{q.canonical}: {_fmt_cny_short(q.call_cny)}/次"
                )
                tags_show = [lbl for _, lbl in it["trials"][:2]]
                if it["pure"]:
                    tags_show.append("无逆向纯常规")
                picked.append({
                    "d": it["dom"],
                    "n": it["name"],
                    "g": it["grade"],
                    "sc": round(it["sc"], 1),
                    "age": _fmt_age_plain(it["age"], it["shared"]),
                    "disc": _disc_str(it["off"]),
                    "tp": f"¥{it['tp']:g}/$1" if it["tp"] is not None else "汇率未公开",
                    "tpv": it["tp_lbl"],
                    "ver": ("本站已实测" if it["ver_self"] else f"外部已验真({it['ver_src']})") if it["ver_ok"] and it["ver_src"] else "",
                    "grp": it["grp"],
                    "m": m_px,
                    "tags": tags_show[:3],
                })
                if len(picked) >= 4:
                    break
            results[sid][gid] = picked

        scenes_meta.append({
            "id": sid,
            "label": scene["label"],
            "suf": scene["url_suffix"],
            "ek": scene["env_kind"],
            "tip": scene["tip"],
        })

    return {"scenes": scenes_meta, "goals": [{"id": g, "label": l} for g, l in WIZARD_GOALS], "picks": results}


def _wiz_card_html(role: str, item: dict[str, Any]) -> str:
    ver_html = f'<span class="badge ok">{E(item["ver"])}</span>' if item.get("ver") else ""
    tgs = "".join(f'<span class="ptag info">{E(t)}</span>' for t in (item.get("tags") or []))
    return (
        f'<article class="wiz-card">'
        f'<div class="wiz-ch"><span class="badge {"ok" if role == "主用推荐" else ""}">{E(role)}</span>'
        f'<b class="gr gr-{E(item["g"])}">{E(item["g"])}</b> <b>{E(item["sc"])} 分</b> {ver_html}</div>'
        f'<div class="wiz-cn"><a href="/site/{E(item["d"])}/">{E(item["n"])}</a> <code>{E(item["d"])}</code></div>'
        f'<p class="wiz-cm">{E(item["disc"])} · 充值 {E(item["tp"])}（{E(item["tpv"])}） · {E(item["age"])}</p>'
        f'<p class="wiz-cp">代表报价：<code>{E(item["m"])}</code> · 建 Key 推荐选分组 <code>{E(item["grp"])}</code></p>'
        f'<div class="wiz-ct">{tgs}</div>'
        f'<div class="wiz-ca"><a class="btn sm primary" href="/site/{E(item["d"])}/">查看档案与接线 →</a>'
        f'<a class="btn sm" href="/verify/?site={E(item["d"])}#kv-section">验真测速</a></div>'
        f'</article>'
    )


def _wiz_snippet(scene_meta: dict[str, Any], primary: dict[str, Any] | None) -> str:
    dom = primary["d"] if primary else "站内选中的域名"
    url = f"https://{dom}{scene_meta['suf']}"
    if scene_meta["ek"] == "anthropic":
        return (
            f'export ANTHROPIC_BASE_URL="{url}"\n'
            f'export ANTHROPIC_AUTH_TOKEN="sk-你在该站新建的密钥（分组选 {primary["grp"] if primary else "default"}）"\n'
            f'claude  # 建议先小额充值，并在 /verify/ 测一次缓存命中与防降级'
        )
    return (
        f'export OPENAI_BASE_URL="{url}"\n'
        f'export OPENAI_API_KEY="sk-你在该站新建的密钥（分组选 {primary["grp"] if primary else "default"}）"\n'
        f'# 在软件自定义接口地址里填写上方 URL 与密钥即可使用'
    )


def render_home_wizard(wiz: dict[str, Any]) -> str:
    """Render homepage Section 01: 30-second interactive Primary + Backup setup wizard (with full SSR fallback)."""
    scenes = wiz.get("scenes") or []
    goals = wiz.get("goals") or []
    if not scenes:
        return ""
    sc0 = scenes[0]
    g0 = goals[0]["id"] if goals else "stable"
    picks = ((wiz.get("picks") or {}).get(sc0["id"]) or {}).get(g0) or []
    sc_btns = "".join(
        f'<button type="button" class="chip{" on" if i == 0 else ""}" data-wiz-sc="{E(s["id"])}" '
        f'aria-pressed="{"true" if i == 0 else "false"}">{E(s["label"])}</button>'
        for i, s in enumerate(scenes)
    )
    g_btns = "".join(
        f'<button type="button" class="chip{" on" if i == 0 else ""}" data-wiz-g="{E(g["id"])}" '
        f'aria-pressed="{"true" if i == 0 else "false"}">{E(g["label"])}</button>'
        for i, g in enumerate(goals)
    )
    cards_html = ""
    if picks:
        cards_html += _wiz_card_html("主用推荐", picks[0])
    if len(picks) > 1:
        cards_html += _wiz_card_html("独立备用", picks[1])
    cmp_href = f'/compare/?s={",".join(E(p["d"]) for p in picks[:3])}' if len(picks) >= 2 else "/compare/"
    snip = _wiz_snippet(sc0, picks[0] if picks else None)
    data_json = json.dumps(wiz, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    return (
        '<div id="wiz-app" class="wiz-box">'
        '<div class="wiz-step"><span class="wiz-lbl">第 1 步 · 你用什么工具 / 场景？</span>'
        f'<div class="chips" role="group" aria-label="选择使用场景">{sc_btns}</div></div>'
        '<div class="wiz-step"><span class="wiz-lbl">第 2 步 · 优先看重什么？</span>'
        f'<div class="chips" role="group" aria-label="选择选站偏好">{g_btns}</div></div>'
        '<div id="wiz-out" aria-live="polite">'
        f'<p class="wiz-tip" id="wiz-tip">{E(sc0["tip"])}</p>'
        f'<div class="wiz-cards" id="wiz-cards">{cards_html or "<p class=muted>暂无匹配常规站，请切换条件或前往试水专区查看。</p>"}</div>'
        '<div class="wiz-code-wrap">'
        '<div class="wiz-code-h"><b>可直接复制的接入配置</b>'
        f'<div class="wiz-code-acts"><a class="btn sm" id="wiz-cmp" href="{cmp_href}">并排对比这些站 →</a>'
        '<button type="button" class="btn sm" id="wiz-copy">复制配置</button></div></div>'
        f'<pre id="wiz-code"><code>{E(snip)}</code></pre>'
        '</div></div>'
        f'<script type="application/json" id="wiz-data">{data_json}</script>'
        '</div>'
    )


# ---------------------------------------------------------------- Risk & Trust classification (/trust/)
def classify_risk_stations(
    stations: dict[str, dict[str, Any]],
    closed_stations: dict[str, dict[str, Any]],
    state: dict[str, Any],
    intel: dict[str, Any],
    verif_map: dict[str, dict[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    """Build 4 clear, non-defamatory risk & trust cohorts: verified_ok, verified_warn, outage_warn, young_domains."""
    verified_ok: list[dict[str, Any]] = []
    verified_warn: list[dict[str, Any]] = []
    sev = {"fake": 3, "downgraded": 2, "suspect": 1}

    for dom, vr in sorted(verif_map.items()):
        v = str(vr.get("verdict") or "")
        st = stations.get(dom)
        cs = closed_stations.get(dom)
        name = st["display_name"] if st else (cs.get("display_name") if cs else dom)
        src_lbl = V.SOURCE_LABELS.get(str(vr.get("source_name") or ""), str(vr.get("source_name") or ""))
        row = {
            "domain": dom,
            "name": name,
            "verdict": v,
            "verdict_lbl": V.VERDICT_META.get(v, (v, ""))[0],
            "verdict_cls": V.VERDICT_META.get(v, (v, ""))[1],
            "source_name": src_lbl,
            "verified_at": str(vr.get("verified_at") or "")[:10],
            "summary": str(vr.get("summary") or ""),
            "proof_url": str(vr.get("proof_url") or ""),
            "priced": st is not None,
            "in_closed": cs is not None,
            "score": round(st["score"].total, 1) if st else None,
            "grade": st["score"].grade if st else None,
            "flipped": bool(vr.get("verdict_flipped")),
        }
        if v in ("authentic", "verified_live"):
            verified_ok.append(row)
        elif v in sev:
            verified_warn.append(row)

    verified_ok.sort(key=lambda r: (r["verdict"] != "authentic", -int(r["verified_at"].replace("-", "") or "0"), -(r["score"] or 0), r["domain"]))
    verified_warn.sort(key=lambda r: (-sev.get(r["verdict"], 0), -int(r["verified_at"].replace("-", "") or "0"), r["domain"]))

    outage_unreachable: list[dict[str, Any]] = []
    outage_closed_pricing: list[dict[str, Any]] = []
    for dom, st_raw in sorted((state or {}).items()):
        if not isinstance(st_raw, dict) or not st_raw.get("last_success_at"):
            continue
        fails = int(st_raw.get("consecutive_failures") or 0)
        if fails < 3:
            continue
        err = str(st_raw.get("last_error") or "")
        code = st_raw.get("last_pricing_http")
        is_unreach = bool(_UNREACHABLE_RE.search(err) or code in (404, 500, 502, 503, 504, 520, 521, 522, 523, 524))
        name = (stations.get(dom) or closed_stations.get(dom) or {}).get("display_name") or st_raw.get("last_site_name") or dom
        item = {
            "domain": dom,
            "name": str(name)[:28],
            "fails": fails,
            "last_ok": str(st_raw.get("last_success_at") or "")[:10],
            "last_err": err or (f"HTTP {code}" if code else "请求失败"),
            "in_priced": dom in stations,
            "in_closed": dom in closed_stations,
        }
        if is_unreach:
            outage_unreachable.append(item)
        else:
            outage_closed_pricing.append(item)

    outage_unreachable.sort(key=lambda r: (-r["fails"], r["domain"]))
    outage_closed_pricing.sort(key=lambda r: (-r["fails"], r["domain"]))

    young_domains: list[dict[str, Any]] = []
    for dom, st in sorted(stations.items()):
        it = intel.get(dom) or {}
        if it.get("shared_host"):
            continue
        days = it.get("domain_age_days")
        if isinstance(days, (int, float)) and 0 <= days < 90:
            sc: S.StationScore = st["score"]
            young_domains.append({
                "domain": dom,
                "name": st["display_name"],
                "days": int(days),
                "reg_at": it.get("domain_registered_at") or "未知",
                "registrar": str(it.get("registrar") or "未公开")[:36],
                "grade": sc.grade,
                "score": round(sc.total, 1),
            })
    young_domains.sort(key=lambda r: (r["days"], r["domain"]))

    return {
        "verified_ok": verified_ok,
        "verified_warn": verified_warn,
        "outage_unreachable": outage_unreachable,
        "outage_closed_pricing": outage_closed_pricing,
        "young_domains": young_domains,
    }


def render_home_trust_strip(risk_data: dict[str, list[dict[str, Any]]]) -> str:
    """Compact 3-card Risk & Verification radar for homepage Section 02."""
    ok_list = risk_data.get("verified_ok") or []
    warn_list = risk_data.get("verified_warn") or []
    unreach = risk_data.get("outage_unreachable") or []
    young = risk_data.get("young_domains") or []

    ok_items = "".join(
        f'<li><span class="badge {E(r["verdict_cls"])}">{E(r["verdict_lbl"])}</span> '
        f'<a href="/site/{E(r["domain"])}/">{E(r["name"][:18])}</a> '
        f'<small>{E(r["source_name"])} · {E(r["verified_at"])}</small></li>'
        for r in ok_list[:5]
    ) or '<li class="muted">暂无记录</li>'

    warn_items = "".join(
        f'<li><span class="badge {E(r["verdict_cls"])}">{E(r["verdict_lbl"])}</span> '
        f'<a href="/site/{E(r["domain"])}/">{E(r["name"][:18])}</a> '
        f'<small>{E(r["source_name"])} · {E(r["summary"][:42])}</small></li>'
        for r in warn_list[:5]
    ) or '<li class="muted">近期暂无异常通报</li>'

    risk_items = "".join(
        f'<li><span class="badge danger">连败 {r["fails"]} 次</span> '
        f'<code>{E(r["domain"])}</code> <small>{E(r["last_err"])}（上次成功 {E(r["last_ok"])}）</small></li>'
        for r in unreach[:3]
    ) + "".join(
        f'<li><span class="badge warn">{r["days"]} 天新站</span> '
        f'<a href="/site/{E(r["domain"])}/">{E(r["name"][:16])}</a> <small>注册 {E(r["reg_at"])}</small></li>'
        for r in young[:2]
    )

    return (
        '<div class="trust-grid">'
        '<div class="plain-card trust-c ok">'
        f'<div class="trust-ch"><h3>已验真通过（{len(ok_list)} 家）</h3><a class="more" href="/trust/#verified">看全部 →</a></div>'
        '<p class="muted">来自独立探针/外部盲测的最近通过记录，自动按最新结果覆盖旧记录。</p>'
        f'<ul class="chg">{ok_items}</ul></div>'
        '<div class="plain-card trust-c warn">'
        f'<div class="trust-ch"><h3>疑似造假 / 降智预警（{len(warn_list)} 家）</h3><a class="more" href="/trust/#warn">避坑清单 →</a></div>'
        '<p class="muted">近期实测检出虚报计费、疑似降智或状态异常，大额充值前务必自测。</p>'
        f'<ul class="chg">{warn_items}</ul></div>'
        '<div class="plain-card trust-c danger">'
        f'<div class="trust-ch"><h3>失联与新站哨兵（{len(unreach)} 失联 · {len(young)} 新站）</h3><a class="more" href="/trust/#outage">查详情 →</a></div>'
        '<p class="muted">巡检连续失败 ≥3 次的疑似停服站点，以及建站未满 90 天的新域名提醒。</p>'
        f'<ul class="chg">{risk_items or "<li class=muted>当前巡检状态稳定</li>"}</ul></div>'
        '</div>'
    )


def build_trust_page(
    site: Any,
    risk_data: dict[str, list[dict[str, Any]]],
    stations: dict[str, dict[str, Any]],
) -> None:
    """Build `/trust/` verification & risk radar page with transparent methodology."""
    ok_list = risk_data.get("verified_ok") or []
    warn_list = risk_data.get("verified_warn") or []
    unreach = risk_data.get("outage_unreachable") or []
    closed_p = risk_data.get("outage_closed_pricing") or []
    young = risk_data.get("young_domains") or []

    def _verif_rows(items: list[dict[str, Any]]) -> str:
        out = []
        for r in items:
            link = f'<a href="/site/{E(r["domain"])}/">{E(r["name"])}</a>' if (r["priced"] or r.get("in_closed")) else E(r["name"])
            src_lnk = (
                f'<a class="ext" href="{E(r["proof_url"])}" rel="nofollow noopener" target="_blank">原证明 →</a>'
                if r.get("proof_url", "").startswith(("https://", "http://")) else ""
            )
            flip = ' <span class="badge warn">结论曾翻盘</span>' if r.get("flipped") else ""
            out.append(
                f'<tr><td class="st">{link}<small>{E(r["domain"])}</small></td>'
                f'<td><span class="badge {E(r["verdict_cls"])}">{E(r["verdict_lbl"])}</span>{flip}</td>'
                f'<td>{E(r["source_name"])}</td>'
                f'<td class="n">{E(r["verified_at"])}</td>'
                f'<td>{E(r["summary"][:130])} {src_lnk}</td>'
                f'<td class="n"><a class="btn sm" href="/verify/?site={E(r["domain"])}#kv-section">自测 Key</a></td></tr>'
            )
        return (
            '<div class="tbl-wrap"><table class="plain trust-tbl"><thead><tr>'
            '<th>站点</th><th>最新结论</th><th>证明来源</th><th>核验日期</th><th>实测摘要与原链接</th><th>自测复核</th>'
            f'</tr></thead><tbody>{"".join(out) or "<tr><td colspan=6 class=muted>暂无记录</td></tr>"}</tbody></table></div>'
        )

    def _outage_rows(items: list[dict[str, Any]]) -> str:
        out = []
        for r in items:
            lnk = f'<a href="/site/{E(r["domain"])}/">{E(r["name"])}</a>' if (r["in_priced"] or r["in_closed"]) else E(r["name"])
            out.append(
                f'<tr><td class="st">{lnk}<small>{E(r["domain"])}</small></td>'
                f'<td class="n"><span class="badge danger">连续 {r["fails"]} 次</span></td>'
                f'<td class="n">{E(r["last_ok"])}</td>'
                f'<td><code>{E(r["last_err"][:60])}</code></td>'
                f'<td><a class="btn sm" href="/verify/?site={E(r["domain"])}">在线复查</a></td></tr>'
            )
        return (
            '<div class="tbl-wrap"><table class="plain trust-tbl"><thead><tr>'
            '<th>站点</th><th>连续失败</th><th>最后成功日</th><th>失败原因</th><th>现抓复查</th>'
            f'</tr></thead><tbody>{"".join(out) or "<tr><td colspan=5 class=muted>暂无记录</td></tr>"}</tbody></table></div>'
        )

    young_rows = "".join(
        f'<tr><td class="st"><a href="/site/{E(r["domain"])}/">{E(r["name"])}</a><small>{E(r["domain"])}</small></td>'
        f'<td class="n"><span class="badge warn">{r["days"]} 天</span></td>'
        f'<td class="n">{E(r["reg_at"])}</td>'
        f'<td>{E(r["registrar"])}</td>'
        f'<td class="n"><b class="gr gr-{E(r["grade"])}">{E(r["grade"])}</b> {r["score"]:.1f}</td>'
        f'<td><a class="btn sm" href="/site/{E(r["domain"])}/">看档案</a></td></tr>'
        for r in young
    )
    young_tbl = (
        '<div class="tbl-wrap"><table class="plain trust-tbl"><thead><tr>'
        '<th>站点</th><th>当前站龄</th><th>域名注册日</th><th>注册商</th><th>当前评级</th><th>档案</th>'
        f'</tr></thead><tbody>{young_rows or "<tr><td colspan=6 class=muted>当前暂无未满 90 天公开站</td></tr>"}</tbody></table></div>'
    )

    panels = [
        ("verified", f"外部已验真通过（{len(ok_list)}）",
         '<p class="muted">按「最新实测覆盖旧记录」汇总外部评测与探针通过站点。通过仅代表当次实测样本正常，仍建议小额试充并关注防暗涨记录。</p>' + _verif_rows(ok_list)),
        ("warn", f"疑似异常 / 降智预警（{len(warn_list)}）",
         '<p class="muted">以下站点在外部盲测或探针中被标为存在疑点、疑似降智或计费异常（原文摘录并附原始链接）。如站长已修复并在后续最新测试中恢复正常，本页会自动更新结论。</p>' + _verif_rows(warn_list)),
        ("outage", f"连续失联与停更监控（{len(unreach)} 失联 · {len(closed_p)} 闭源）",
         '<p class="muted"><b>严格区分两种状态</b>：「网络失联 / 5xx / 404」代表站点连续 3 次及以上无法访问，存在停服跑路风险；而「仅停止公开价格表」通常只是站长开启了登录鉴权或接口改版，不代表站点跑路。</p>'
         + f'<h3>一、疑似失联 / 报错（{len(unreach)} 家）</h3>' + _outage_rows(unreach)
         + f'<h3>二、停止公开匿名价格表（{len(closed_p)} 家 · 未必停服）</h3>' + _outage_rows(closed_p)),
        ("young", f"建站未满 90 天新站（{len(young)}）",
         '<p class="muted">根据公开 ICANN RDAP / CNNIC WHOIS 注册日期，以下站点域名注册未满 90 天。新站未必不靠谱，但抗风险资历尚浅，强烈建议按次按需小额充值，勿一次性大额囤余额。</p>' + young_tbl),
    ]
    t_btns = "".join(
        f'<button type="button" role="tab" id="tr-t-{pid}" aria-controls="tr-p-{pid}" '
        f'aria-selected="{"true" if i == 0 else "false"}" tabindex="{0 if i == 0 else -1}"'
        f'{" class=\"on\"" if i == 0 else ""}>{E(lbl)}</button>'
        for i, (pid, lbl, _) in enumerate(panels)
    )
    t_divs = "".join(
        f'<div role="tabpanel" id="tr-p-{pid}" aria-labelledby="tr-t-{pid}" class="tab-panel"{"" if i == 0 else " hidden"}>{html}</div>'
        for i, (pid, _, html) in enumerate(panels)
    )
    body = f"""
<section class="hero sm">
  <p class="eyebrow">防坑指南 · 真假验真与风险雷达</p>
  <h1>中转站验真红黑榜与跑路/新站预警</h1>
  <p class="lead">汇总多方公开实测证据（按最新时间戳覆盖旧结论）、连续巡检失联站点与未满 90 天新注册域名。已有自测 Key 可前往 <a href="/verify/">验真台</a> 亲自测真假，站长误判纠错或恢复证明可 <a href="/submit/">点此提交复核</a>。</p>
  <div class="kpis">
    <div><b>{len(ok_list)}</b><span>实测通过（最新保留）</span></div>
    <div><b>{len(warn_list)}</b><span>异常/降智/虚报预警</span></div>
    <div><b>{len(unreach)}</b><span>连续失败疑似失联</span></div>
    <div><b>{len(young)}</b><span>建站 &lt;90 天新站提醒</span></div>
  </div>
</section>
<div id="trust-app" class="tabs" data-trust-tabs>
  <div class="tab-list" role="tablist" aria-label="验真与风险分类">{t_btns}</div>
  {t_divs}
</div>"""
    site.page(
        "/trust/", "验真红黑榜与避坑风险雷达",
        f"查看 {len(ok_list)} 家已验真中转站、{len(warn_list)} 家疑似降智/虚报预警、{len(unreach)} 家连续失联站点与 {len(young)} 家建站未满90天新站提醒。",
        body, crumbs=[("验真避坑榜", "/trust/")], priority=0.8,
    )


def build_trial_page(
    site: Any,
    stations: dict[str, dict[str, Any]],
    by_station: dict[str, list[P.Quote]],
    intel: dict[str, Any],
    verif_map: dict[str, dict[str, Any]],
    progressive_table_fn: Any,
) -> None:
    """Build `/trial/` zero-cost & low-barrier relay trial directory for ordinary users."""
    counts = {"all": 0, "free_model": 0, "free_group": 0, "no_email": 0, "checkin": 0, "playground": 0, "old": 0, "pure": 0, "verified": 0}
    candidates: list[tuple[tuple, str]] = []

    for dom, st in stations.items():
        if int(st.get("consecutive_failures") or 0) >= 3:
            continue
        vr = verif_map.get(dom)
        if vr and vr.get("verdict") in ("fake", "downgraded", "suspect"):
            continue
        qs = by_station.get(dom, [])
        sigs = _trial_signals(st, qs)
        if not sigs:
            continue
        counts["all"] += 1
        sc: S.StationScore = st["score"]
        it = intel.get(dom) or {}
        days = it.get("domain_age_days")
        shared = it.get("shared_host")
        pure = not any(g.get("selectable") and not g.get("welfare") and g.get("caveats") for g in (st.get("groups") or []))
        is_old = isinstance(days, (int, float)) and days >= 365 and not shared
        ver_ok = bool(vr and vr.get("verdict") in ("authentic", "verified_live"))
        tokens = [t for t, _ in sigs]
        if is_old:
            tokens.append("old")
        if pure:
            tokens.append("pure")
        if ver_ok:
            tokens.append("verified")
        for tk in set(tokens):
            if tk in counts:
                counts[tk] += 1

        tp = st.get("topup_price")
        tp_lbl, tp_cls, tp_tip = P.topup_provenance(st, sc.stage)
        tp_txt = (f"¥{tp:g}/$1 " if tp is not None else "") + f'<span class="badge {tp_cls}" title="{E(tp_tip)}">{E(tp_lbl)}</span>'
        eps = "、".join(P.ENDPOINT_LABELS.get(e, e) for e in (st.get("endpoints") or [])[:4]) or "常规 OpenAI 接口"
        eps = eps.replace("OpenAI Responses", "Codex 新版接口")
        age_txt = _fmt_age_plain(days, shared)
        sig_pills = "".join(f'<span class="ptag ok">{E(lbl)}</span>' for _, lbl in sigs[:4])
        ver_html = f'<span class="badge ok">已验真</span> ' if ver_ok else ""
        pure_html = f'<span class="ptag info">纯常规</span> ' if pure else ""

        row_html = (
            f'<tr data-tf=" {" ".join(sorted(set(tokens)))} ">'
            f'<td class="st"><a href="/site/{E(dom)}/">{E(st["display_name"])}</a><small>{E(dom)}</small>'
            f'<div class="trial-t">{ver_html}{pure_html}</div></td>'
            f'<td class="sc" data-v="{sc.total:.1f}"><b class="gr gr-{E(sc.grade)}">{E(sc.grade)}</b> <b>{sc.total:.1f}</b></td>'
            f'<td class="n" data-v="{int(days) if isinstance(days, (int, float)) else -1}">{E(age_txt)}</td>'
            f'<td><div class="trial-sigs">{sig_pills}</div></td>'
            f'<td class="n" data-v="{tp if tp is not None else 9e9}">{tp_txt}</td>'
            f'<td><small>{E(eps)}</small></td>'
            f'<td class="n"><a class="btn sm primary" href="/verify/?site={E(dom)}#kv-section">拿 Key 测速</a> '
            f'<a class="btn sm" href="/site/{E(dom)}/">看档案</a></td></tr>'
        )
        prio = (
            1 if ver_ok else 0,
            1 if "free_model" in tokens or "free_group" in tokens else 0,
            1 if "no_email" in tokens else 0,
            sc.total,
        )
        candidates.append((prio, row_html))

    candidates.sort(key=lambda x: tuple(-v if isinstance(v, (int, float)) else v for v in x[0]))
    rows = [r for _, r in candidates]

    chip_defs = [
        ("all", f"全部可试水 ({counts['all']})"),
        ("free_model", f"含免费模型 ({counts['free_model']})"),
        ("free_group", f"有体验分组 ({counts['free_group']})"),
        ("no_email", f"免邮箱秒注册 ({counts['no_email']})"),
        ("checkin", f"每日签到 ({counts['checkin']})"),
        ("playground", f"网页直测 ({counts['playground']})"),
        ("old", f"1 年以上老站 ({counts['old']})"),
        ("pure", f"无逆向纯常规 ({counts['pure']})"),
        ("verified", f"外部已验真 ({counts['verified']})"),
    ]
    chips_html = "".join(
        f'<button type="button" class="chip{" on" if i == 0 else ""}" data-tr-f="{E(k)}" '
        f'aria-pressed="{"true" if i == 0 else "false"}">{E(lbl)}</button>'
        for i, (k, lbl) in enumerate(chip_defs)
    )
    tbl_head = (
        '<div class="tbl-wrap"><table class="qt sortable" id="trial-tbl"><thead><tr>'
        '<th data-type="s"><button type="button">站点</button></th>'
        '<th data-type="n" aria-sort="descending"><button type="button">靠谱度</button></th>'
        '<th data-type="n"><button type="button">开站时长</button></th>'
        '<th>可免费 / 低门槛试水方式</th>'
        '<th data-type="n"><button type="button">充值比例与核实状态</button></th>'
        '<th>支持接口</th>'
        '<th>先领 Key 验证</th>'
        '</tr></thead><tbody>'
    )
    tbl_html = progressive_table_fn(tbl_head, rows, "</tbody></table></div>", table_id="trial-tbl", initial=100, unit="家试水站")
    body = f"""
<section class="hero sm">
  <p class="eyebrow">零踩坑试水 · 拒绝一上来大额充值</p>
  <h1>0 元 / 免邮箱低门槛试水中转站专区</h1>
  <p class="lead">从全网实时档案中自动筛选提供<b>免费模型、体验分组、免邮箱注册、每日签到或网页试测</b>的公开站（已排除疑似造假及连续失联站）。拿到免费 Key 后点右侧「拿 Key 测速」，可立即免费检验真伪与响应速度。</p>
  <div class="kpis">
    <div><b>{counts['free_model']}</b><span>含免费模型</span></div>
    <div><b>{counts['no_email']}</b><span>免邮箱秒注册</span></div>
    <div><b>{counts['checkin']}</b><span>支持每日签到</span></div>
    <div><b>{counts['playground']}</b><span>支持网页直测</span></div>
  </div>
</section>
<div id="trial-app">
  <div class="chips" role="group" aria-label="试水条件筛选">{chips_html}</div>
  <p class="muted"><output id="trial-count" aria-live="polite">共 {len(rows)} 家低门槛可试水站点（点按钮秒级筛选）</output></p>
  {tbl_html}
</div>"""
    site.page(
        "/trial/", "0 元/免邮箱低门槛试水中转站专区",
        f"筛选全网 {len(rows)} 家可免费模型试用、免邮箱注册、每日签到或低门槛起充的 API 中转站，先试水验真再充钱。",
        body, crumbs=[("0元试水专区", "/trial/")], priority=0.85,
    )
