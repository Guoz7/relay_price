"""Consumer decision pages & widgets: 30s onboarding wizard, /trust/ radar, and /trial/ free-tier zone (stdlib only)."""
from __future__ import annotations

import json
import re
from html import escape as _html_escape
from typing import Any

import icons as IC
import model_showcase as MSH
import psl
import pricing as P
import scoring as S
import ui_cells as UC
import verifications as V


def E(s: Any) -> str:
    return _html_escape("" if s is None else str(s), quote=True)


# Setup output kinds shown under the wizard cards (order = tab order when a scene lists several).
SETUP_LABELS: dict[str, str] = {
    "web": "网页直聊",
    "cherry": "Cherry Studio",
    "immersive": "沉浸式翻译",
    "cli": "命令行 / 开发者",
}

# Consumer-first tasks (mode=user) come first so the homepage default is plain-language; developer scenes
# (mode=dev) keep their historical ids (claude-code, codex-gpt, …) so deep links, tests and audits stay stable.
WIZARD_SCENES: list[dict[str, Any]] = [
    {
        "id": "u-chat",
        "mode": "user",
        "label": "日常聊天 / 写文案",
        "models": ("deepseek-v4.1-flash", "gpt-5.4", "claude-sonnet-5-5", "gemini-4-carbon"),
        "req_ep": ("openai",),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "task": "chat",
        "setups": ("web", "cherry", "cli"),
        "tip": "选一家老站，注册后用免费聊天软件（如 Cherry Studio）填好地址和密钥就能聊；首次先充 ¥10 以内试试。",
    },
    {
        "id": "u-pdf",
        "mode": "user",
        "label": "读论文 / 长 PDF",
        "models": ("gemini-4-carbon", "claude-sonnet-5-5", "gpt-5.4", "deepseek-v4.1-flash"),
        "req_ep": ("openai",),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "task": "pdf",
        "setups": ("cherry", "web", "cli"),
        "tip": "长文优先选能一次读得多的模型（如 Gemini 4 Carbon）；Cherry Studio 支持直接拖入 PDF 提问。",
    },
    {
        "id": "u-translate",
        "mode": "user",
        "label": "网页 / 文献翻译",
        "models": ("deepseek-v4.1-flash", "gemini-4-carbon", "gpt-5.4", "claude-sonnet-5-5"),
        "req_ep": ("openai",),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "task": "translate",
        "setups": ("immersive", "cherry", "cli"),
        "tip": "装「沉浸式翻译」浏览器插件，把翻译服务换成下方自定义接口，即可双语对照读网页和论文。",
    },
    {
        "id": "u-media",
        "mode": "user",
        "label": "AI 画图 / 做视频",
        "models": ("gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-2.5-flare", "gpt-image-2"),
        "req_ep": ("image", "video", "openai"),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "task": "media",
        "setups": ("web", "cherry", "cli"),
        "tip": "画图大多按张计费，先看单张价格；高分辨率可能按更高档扣费，生成前确认尺寸。",
    },
    {
        "id": "u-free",
        "mode": "user",
        "label": "0 元先免费试",
        "models": ("deepseek-v4.1-flash", "gpt-5.4", "gemini-4-carbon", "claude-sonnet-5-5"),
        "req_ep": ("openai",),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "task": "chat",
        "goal": "trial",
        "setups": ("web", "cherry", "cli"),
        "tip": "先用免费模型、签到额度或体验分组试一试，满意再小额充值；免费额度由站点随时调整，以站内为准。",
    },
    {
        "id": "claude-code",
        "mode": "dev",
        "task": "code",
        "setups": ("cli",),
        "label": "Claude Code / 编程 Agent",
        "models": ("claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2", "claude-haiku-5-5"),
        "req_ep": ("anthropic",),
        "url_suffix": "",
        "env_kind": "anthropic",
        "tip": "优先选原生 Claude 接口（保留签名与 7:2:1 缓存折扣），避免套壳或只转发对话接口。",
    },
    {
        "id": "codex-gpt",
        "mode": "dev",
        "task": "code",
        "setups": ("cli", "cherry"),
        "label": "Codex CLI / GPT-6 开发",
        "models": ("gpt-6.1-sol", "gpt-6-astra", "gpt-6.2-astra", "gpt-5.4"),
        "req_ep": ("openai-response", "openai"),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "tip": "优先选支持新版 Codex 协议与 GPT-6 系列的常规分组，避开特惠混池。",
    },
    {
        "id": "cursor-cherry",
        "mode": "dev",
        "task": "chat",
        "setups": ("cherry", "cli"),
        "label": "Cursor / Cherry Studio 日常",
        "models": ("claude-sonnet-5-5", "gpt-5.4", "deepseek-v4.1-flash", "gemini-4-carbon"),
        "req_ep": ("openai",),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "tip": "选主流全能老站：一次配置同时调用 Claude / GPT / DeepSeek，价格稳定最重要。",
    },
    {
        "id": "deepseek",
        "mode": "dev",
        "task": "chat",
        "setups": ("cli", "cherry"),
        "label": "DeepSeek 省钱批量",
        "models": ("deepseek-v4.1-flash", "deepseek-v4-pro", "deepseek-chat", "deepseek-reasoner"),
        "req_ep": (),
        "url_suffix": "/v1",
        "env_kind": "openai",
        "tip": "注意部分站对 DeepSeek 实行白天高峰/夜间低峰分时计价，批量任务避开高倍率站。",
    },
    {
        "id": "gemini-media",
        "mode": "dev",
        "task": "media",
        "setups": ("cli", "cherry"),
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
            "web": bool(st.get("web_playground")),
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
        task = scene.get("task") or "chat"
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
            geff = scene.get("goal") or gid  # e.g. "0 元先免费试" always ranks trial-friendly stations
            cands = list(matched)
            if geff == "trial":
                tr_cands = [(it, q) for it, q in cands if it["trials"]]
                if tr_cands:
                    cands = tr_cands
            elif geff == "value":
                val_cands = [(it, q) for it, q in cands if it["sc"] >= 55.0 and it["off"] is not None]
                if len(val_cands) >= 2:
                    cands = val_cands

            def _sort_key(pair: tuple[dict[str, Any], P.Quote]) -> tuple:
                it, q = pair
                ver_bonus = 1 if it["ver_ok"] else 0
                age_val = it["age"] if it["age"] is not None else 0
                pure_b = 1 if it["pure"] else 0
                if geff == "stable":
                    return (
                        -(ver_bonus * 12 + (4 if age_val >= 365 else (2 if age_val >= 180 else 0)) + pure_b * 3 + it["sc"]),
                        -(age_val),
                        it["off"] if it["off"] is not None else 9e9,
                        it["dom"],
                    )
                if geff == "value":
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
                mon = (
                    MSH.monthly_cost(task, q.input_cny, q.output_cny, q.cache_cny)
                    if q.kind == "token" else MSH.monthly_cost(task, call_cny=q.call_cny)
                )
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
                    "mdl": q.canonical,
                    "mon": round(mon, 4) if mon is not None else None,
                    "web": it["web"],
                    "tags": tags_show[:3],
                })
                if len(picked) >= 4:
                    break
            results[sid][gid] = picked

        scenes_meta.append({
            "id": sid,
            "mode": scene.get("mode", "dev"),
            "label": scene["label"],
            "suf": scene["url_suffix"],
            "ek": scene["env_kind"],
            "tip": scene["tip"],
            "task": task,
            "unit": (MSH.MONTHLY_PROFILES.get(task) or {}).get("label", ""),
            "setups": list(scene.get("setups") or ("cli",)),
            "goal": scene.get("goal") or "",
        })

    return {
        "scenes": scenes_meta,
        "goals": [{"id": g, "label": l} for g, l in WIZARD_GOALS],
        "levels": [{"id": k, "label": l, "k": round(m, 4)} for k, l, m in MSH.USAGE_LEVELS],
        "plan": MSH.official_plan_cny(cfg),
        "setup_labels": SETUP_LABELS,
        "picks": results,
    }


def _wiz_mon_html(item: dict[str, Any], meta: dict[str, Any], plan: float, k: float = 1.0) -> str:
    """Structured top-right monthly price callout (mirrored by assets/app.js monHtml)."""
    mon = item.get("mon")
    if mon is None:
        return (
            '<div class="wiz-mon na"><span class="wiz-mv"><b>—</b><small>/月</small></span>'
            '<span class="wiz-share">暂无按量价</span></div>'
        )
    v = float(mon) * k
    share = MSH.plan_share_txt(v, plan)
    short = MSH.plan_share_short(v, plan)
    title = f' title="{E(share)}（官方会员约 ¥{plan:.0f}/月）"' if share else ""
    share_html = f'<span class="wiz-share">{E(short)}</span>' if short else ""
    return (
        f'<div class="wiz-mon"{title}><span class="wiz-mv"><small>≈</small><b>{E(MSH.fmt_month_cny(v))}</b><small>/月</small></span>'
        f'{share_html}</div>'
    )


def _wiz_basis(item: dict[str, Any], meta: dict[str, Any]) -> str:
    if item.get("mon") is None:
        return "该站此模型暂无可换算的人民币按量价，请看站点详情"
    return f"按「{meta.get('unit') or ''}」估算"


def _wiz_card_html(role: str, item: dict[str, Any], meta: dict[str, Any] | None = None, plan: float = 0.0) -> str:
    meta = meta or {}
    is_primary = role == "主用推荐"
    ver_html = f'<span class="badge ok">{E(item["ver"])}</span>' if item.get("ver") else ""
    web_html = '<span class="badge info">支持网页直聊</span>' if item.get("web") else ""
    tgs = "".join(f'<span class="ptag info">{E(t)}</span>' for t in (item.get("tags") or []))
    unit_lbl = "" if "/次" in str(item.get("m") or "") else ' <small>元 / 百万 token（入 / 出）</small>'
    cta_cls = "btn sm primary" if is_primary else "btn sm"
    cta_txt = "查看主用接线 →" if is_primary else "查看备用档案 →"
    ver_txt = "测主用真伪" if is_primary else "测备用真伪"
    card_cls = "wiz-card is-primary" if is_primary else "wiz-card is-backup"
    return (
        f'<article class="{card_cls}">'
        f'<div class="wiz-ch"><span class="badge {"ok" if is_primary else ""}">{E(role)}</span>'
        f'<b class="gr gr-{E(item["g"])}">{E(item["g"])}</b> <b>{E(item["sc"])} 分</b> {ver_html}{web_html}</div>'
        f'<div class="wiz-top"><div class="wiz-cn"><a href="/site/{E(item["d"])}/">{E(item["n"])}</a> <code>{E(item["d"])}</code></div>'
        f'{_wiz_mon_html(item, meta, plan)}</div>'
        f'<p class="wiz-basis">{E(_wiz_basis(item, meta))}</p>'
        f'<p class="wiz-cm">{E(item["disc"])} · 充值 {E(item["tp"])}（{E(item["tpv"])}） · {E(item["age"])}</p>'
        f'<div class="wiz-cp"><span>代表报价 <code>{E(item["m"])}</code>{unit_lbl}</span><span>建 Key 选分组 <code>{E(item["grp"])}</code></span></div>'
        f'<div class="wiz-ct">{tgs}</div>'
        f'<div class="wiz-ca"><a class="{cta_cls}" href="/site/{E(item["d"])}/">{cta_txt}</a>'
        f'<a class="btn sm" href="/verify/?site={E(item["d"])}#kv-section">{ver_txt}</a></div>'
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


def wiz_setups_for(scene_meta: dict[str, Any], primary: dict[str, Any] | None) -> list[str]:
    """Setup tabs actually offered: 网页直聊 only when the primary station exposes a web playground."""
    out = [s for s in (scene_meta.get("setups") or ["cli"]) if s in SETUP_LABELS and (s != "web" or (primary or {}).get("web"))]
    return out or ["cli"]


def _wiz_field(label: str, value: str, copy: bool = True) -> str:
    btn = f'<button type="button" class="btn sm" data-wiz-cp="{E(value)}">复制</button>' if copy else ""
    return f'<div class="wiz-f"><span class="wiz-fk">{E(label)}</span><code class="wiz-fv">{E(value)}</code>{btn}</div>'


def wiz_setup_html(kind: str, scene_meta: dict[str, Any], primary: dict[str, Any] | None) -> str:
    """Role-appropriate copyable setup panel (mirrored by assets/app.js setupHtml)."""
    dom = primary["d"] if primary else "站点域名"
    grp = primary["grp"] if primary else "default"
    mdl = (primary or {}).get("mdl") or "模型名"
    key_txt = f"在该站「令牌 / API Key」页新建，分组选 {grp}"
    if kind == "web":
        return (
            '<ol class="wiz-steps">'
            f'<li>打开 <a class="ext" href="https://{E(dom)}/" rel="nofollow noopener" target="_blank">{E(dom)}</a> 注册并登录</li>'
            '<li>进入站内「操练场 / Playground / 对话」页面</li>'
            f'<li>模型选 <code>{E(mdl)}</code> 直接开聊，无需装软件（按量扣费，先小额充值）</li></ol>'
        )
    if kind == "cherry":
        return (
            '<ol class="wiz-steps"><li>打开 Cherry Studio → 设置 → 模型服务 → 添加，提供商类型选 <b>OpenAI</b></li>'
            '<li>照下面 3 项填好</li><li>点「检查」通过后，在对话里选这个模型即可</li></ol>'
            '<div class="wiz-fields">'
            + _wiz_field("API 地址", f"https://{dom}")
            + _wiz_field("API 密钥", key_txt, copy=False)
            + _wiz_field("模型 ID", mdl)
            + '</div>'
            f'<p class="wiz-note muted">Cherry Studio 会自动补 <code>/v1</code>；若其他客户端（如 Chatbox）未自动补，填 <code>https://{E(dom)}/v1</code>。</p>'
        )
    if kind == "immersive":
        return (
            '<ol class="wiz-steps"><li>安装「沉浸式翻译」浏览器插件 → 设置 → 翻译服务，选 <b>OpenAI</b>（自定义接口）</li>'
            '<li>照下面 3 项填好</li><li>保存后点「测试服务」，打开任意外文网页即可双语对照</li></ol>'
            '<div class="wiz-fields">'
            + _wiz_field("自定义 API 接口地址", f"https://{dom}/v1/chat/completions")
            + _wiz_field("API Key", key_txt, copy=False)
            + _wiz_field("模型", mdl)
            + '</div>'
        )
    snip = _wiz_snippet(scene_meta, primary)
    return (
        f'<pre id="wiz-code"><code>{E(snip)}</code></pre>'
        '<div class="wiz-code-acts"><button type="button" class="btn sm" id="wiz-copy">复制配置</button></div>'
    )


def render_home_wizard(
    wiz: dict[str, Any],
    *,
    hero_title: str = "",
    hero_sub: str = "",
    quiet_meta: str = "",
) -> str:
    """Render homepage Zone 0 Proto C: Audience Split (普通用户 / 开发者) + instant 1-Primary 1-Backup verdict above the fold."""
    scenes = wiz.get("scenes") or []
    goals = wiz.get("goals") or []
    levels = wiz.get("levels") or []
    labels = wiz.get("setup_labels") or SETUP_LABELS
    plan = float(wiz.get("plan") or 0)
    if not scenes:
        return ""
    sc0 = scenes[0]
    mode0 = sc0.get("mode") or "dev"
    g0 = goals[0]["id"] if goals else "stable"
    picks = ((wiz.get("picks") or {}).get(sc0["id"]) or {}).get(g0) or []

    def _chip(s: dict[str, Any], on: bool, label: str | None = None) -> str:
        return (
            f'<button type="button" class="chip{" on" if on else ""}" data-wiz-sc="{E(s["id"])}" '
            f'aria-pressed="{"true" if on else "false"}">{IC.icon(IC.SCENE_ICONS.get(s["id"], "chat"), 14)}{E(label or s["label"])}</button>'
        )

    user_sc = [s for s in scenes if s.get("mode") == "user"]
    dev_sc = [s for s in scenes if s.get("mode") != "user"]
    code_sc = next((s for s in dev_sc if s["id"] == "claude-code"), None)
    user_btns = "".join(_chip(s, s["id"] == sc0["id"]) for s in user_sc)
    if code_sc:
        user_btns += _chip(code_sc, code_sc["id"] == sc0["id"], "写代码 / Agent")
    dev_btns = "".join(_chip(s, s["id"] == sc0["id"]) for s in dev_sc)
    rows = ""
    if user_sc:
        rows += f'<div class="chips wiz-intent-row" role="group" aria-label="选择用途" data-wiz-row="user"{"" if mode0 == "user" else " hidden"}>{user_btns}</div>'
    rows += f'<div class="chips wiz-intent-row" role="group" aria-label="选择开发工具" data-wiz-row="dev"{"" if (mode0 != "user" or not user_sc) else " hidden"}>{dev_btns}</div>'
    mode_bar = (
        '<div class="wiz-mode" role="group" aria-label="选择身份">'
        f'<button type="button" class="wiz-mt{" on" if mode0 == "user" else ""}" data-wiz-mode="user" aria-pressed="{"true" if mode0 == "user" else "false"}">我是普通用户</button>'
        f'<button type="button" class="wiz-mt{" on" if mode0 != "user" else ""}" data-wiz-mode="dev" aria-pressed="{"true" if mode0 != "user" else "false"}">我是开发者</button>'
        '</div>'
    ) if user_sc else ""
    g_btns = "".join(
        f'<button type="button" class="chip sm{" on" if i == 0 else ""}" data-wiz-g="{E(g["id"])}" '
        f'aria-pressed="{"true" if i == 0 else "false"}">{E(g["label"])}</button>'
        for i, g in enumerate(goals)
    )
    lv_btns = "".join(
        f'<button type="button" class="chip sm{" on" if lv["id"] == "mid" else ""}" data-wiz-lv="{E(lv["id"])}" '
        f'aria-pressed="{"true" if lv["id"] == "mid" else "false"}">{E(lv["label"])}</button>'
        for lv in levels
    )
    cards_html = ""
    if picks:
        cards_html += _wiz_card_html("主用推荐", picks[0], sc0, plan)
    if len(picks) > 1:
        cards_html += _wiz_card_html("独立备用", picks[1], sc0, plan)
    cmp_href = f'/compare/?s={",".join(E(p["d"]) for p in picks[:3])}' if len(picks) >= 2 else "/compare/"
    p0 = picks[0] if picks else None
    setups = wiz_setups_for(sc0, p0)
    tabs = "".join(
        f'<button type="button" class="wiz-st{" on" if i == 0 else ""}" data-wiz-setup="{E(k)}" '
        f'aria-pressed="{"true" if i == 0 else "false"}">{E(labels.get(k, k))}</button>'
        for i, k in enumerate(setups)
    )
    plan_note = ""
    if plan:
        plan_note = (
            f'<p class="wiz-plan muted">对照：官方会员（如 ChatGPT Plus / Claude Pro）公开标价约 ¥{plan:.0f}/月，以官网为准；'
            '会员有用量上限、按量是用多少扣多少，两者不完全等价。月费按当前公开价换算，未计入卡密折扣与活动。</p>'
        )
    data_json = json.dumps(wiz, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    top_bar = (
        f'<div class="wiz-hero-head"><h1>{E(hero_title)}</h1>{mode_bar}</div>'
        + (f'<p class="hero-lead">{E(hero_sub)}</p>' if hero_sub else "")
    ) if hero_title else mode_bar
    tune_bar = (
        '<div class="wiz-tune">'
        f'<div class="wiz-tune-g" id="wiz-goal-step"{" hidden" if sc0.get("goal") else ""}><span class="wiz-tl">更看重</span><div class="chips" role="group" aria-label="选择选站偏好">{g_btns}</div></div>'
        + (f'<div class="wiz-tune-g"><span class="wiz-tl">用量</span><div class="chips" role="group" aria-label="选择使用量">{lv_btns}</div></div>' if levels else "")
        + f'<small class="muted wiz-unit" id="wiz-unit">中度 = {E(sc0.get("unit") or "")}；轻度约 1/3，重度约 3 倍</small>'
        '</div>'
    )
    dev_strip = (
        '<div class="wiz-dev-strip" data-wiz-devbar hidden>'
        '<span>开发者直达：</span>'
        '<a href="#sec-matrix">6 大旗舰单价矩阵 ↓</a>'
        '<a href="/stations/">全部站点排行榜 →</a>'
        '<a href="/compare/">并排对比 →</a>'
        '<a href="/verify/">上传 Key 验真测速 →</a>'
        '</div>'
    )
    quiet_foot = (
        '<div class="wiz-quiet-foot">'
        f'<span class="wiz-qm">{quiet_meta}</span>'
        '<div class="wiz-ql">'
        '<a href="/start/">3 分钟上手 →</a>'
        '<a href="/calc/">精确算月费 →</a>'
        '<a href="/verify/">Key 验真测速 →</a>'
        '</div></div>'
    ) if quiet_meta else ""
    return (
        f'<div id="wiz-app" class="wiz-box{" wiz-hero-box" if (hero_title or quiet_meta) else ""}" data-mode="{E(mode0)}">'
        f'<div class="wiz-hero-top">{top_bar}{rows}{dev_strip}</div>'
        '<div id="wiz-out" aria-live="polite">'
        f'<div class="wiz-cards" id="wiz-cards">{cards_html or "<p class=muted>暂无匹配常规站，请切换条件或前往试水专区查看。</p>"}</div>'
        f'{tune_bar}'
        f'{quiet_foot}'
        '<details class="wiz-setup-drawer">'
        '<summary><b>照着填就能用</b> <span class="muted">· 展开复制接口地址、模型名与客户端配置（支持网页直聊 / Cherry Studio / CLI）</span></summary>'
        '<div class="wiz-setup-body">'
        f'<p class="wiz-tip" id="wiz-tip">{E(sc0["tip"])}</p>'
        f'{plan_note}'
        '<div class="wiz-code-wrap">'
        '<div class="wiz-code-h"><b>选择接入方式</b>'
        f'<div class="wiz-setup-tabs" id="wiz-setup-tabs" role="group" aria-label="选择接入方式">{tabs}</div>'
        f'<div class="wiz-code-acts"><a class="btn sm" id="wiz-cmp" href="{cmp_href}">并排对比这些站 →</a></div></div>'
        f'<div id="wiz-setup">{wiz_setup_html(setups[0], sc0, p0)}</div>'
        '<p class="wiz-warn">先小额充值（建议 ¥10 以内），用 <a href="/verify/">验真测速</a> 测一次真伪和速度，满意再长期用。</p>'
        '</div></div></details>'
        '</div>'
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
            dom = r["domain"]
            nm = r["name"]
            link = f'<a class="mkt-st-name" href="/site/{E(dom)}/">{E(nm)}</a>' if (r["priced"] or r.get("in_closed")) else f'<span class="mkt-st-name">{E(nm)}</span>'
            src_lnk = (
                f'<a class="ext" href="{E(r["proof_url"])}" rel="nofollow noopener" target="_blank">原证明 →</a>'
                if r.get("proof_url", "").startswith(("https://", "http://")) else ""
            )
            flip = ' <span class="badge warn">结论曾翻盘</span>' if r.get("flipped") else ""
            pop_btn = f'<button type="button" class="mkt-ibtn" data-mkt-open="pop" data-dom="{E(dom)}" title="快览站点详情">i</button>' if r["priced"] else ""
            rev_btn = f'<button type="button" class="mkt-rev-btn" data-mkt-open="rev" data-dom="{E(dom)}" data-rev-dom="{E(dom)}" title="查看或发布实测评价">💬</button>'
            gr_letter = stations[dom]["score"].grade if dom in stations else ("A" if r["verdict_cls"] == "ok" else "D")
            av_h = UC._monogram_html(dom, nm, gr_letter)
            sum_h = UC.parse_verif_summary_chips(r["summary"], src_lnk)
            out.append(
                f'<tr><td class="st"><div class="mkt-st-cell">{av_h}<div class="mkt-st-meta">'
                f'<div class="mkt-st-top">{link}{rev_btn}{pop_btn}</div>'
                f'<div class="mkt-st-sub"><span class="mono">{E(dom)}</span></div></div></div></td>'
                f'<td><span class="badge {E(r["verdict_cls"])}">{E(r["verdict_lbl"])}</span>{flip}</td>'
                f'<td><span class="mkt-ksub" style="margin:0">{E(r["source_name"])}</span><span class="mono" style="font-size:11px;color:var(--ink3)">{E(r["verified_at"])}</span></td>'
                f'<td>{sum_h}</td>'
                f'<td class="n"><div class="mkt-acts">'
                f'<button type="button" class="mkt-abtn brw" data-mini-browse="{E(dom)}" data-mini-name="{E(nm[:24])}" title="站内小窗打开并监控">开窗</button>'
                f'<button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="{E(dom)}">测Key</button>'
                f'<button type="button" class="mkt-abtn" data-vault-add="{E(dom)}" data-vault-name="{E(nm[:24])}" title="存进实战舱">🔑</button>'
                f'<a class="mkt-abtn" href="/verify/?site={E(dom)}#kv-section">验真</a>'
                f'</div></td></tr>'
            )
        return (
            '<div class="tbl-wrap mkt-tbl-wrap"><table class="plain trust-tbl"><thead><tr>'
            '<th>站点 / 口碑</th><th>最新结论</th><th>来源 / 日期</th><th>实测指标（悬停看原文）</th><th style="text-align:right">快捷复核</th>'
            f'</tr></thead><tbody>{"".join(out) or "<tr><td colspan=5 class=muted>暂无记录</td></tr>"}</tbody></table></div>'
        )

    def _outage_rows(items: list[dict[str, Any]]) -> str:
        out = []
        for r in items:
            dom = r["domain"]
            nm = r["name"]
            lnk = f'<a class="mkt-st-name" href="/site/{E(dom)}/">{E(nm)}</a>' if (r["in_priced"] or r["in_closed"]) else f'<span class="mkt-st-name">{E(nm)}</span>'
            out.append(
                f'<tr><td class="st"><div class="mkt-st-cell">{UC._monogram_html(dom, nm, "D")}<div class="mkt-st-meta">'
                f'<div class="mkt-st-top">{lnk}'
                f'<button type="button" class="mkt-rev-btn" data-mkt-open="rev" data-dom="{E(dom)}" data-rev-dom="{E(dom)}" title="查看或发布评价">💬</button></div>'
                f'<div class="mkt-st-sub"><span class="mono">{E(dom)}</span></div></div></div></td>'
                f'<td class="n"><span class="badge danger">连续 {r["fails"]} 次</span></td>'
                f'<td class="n">{E(r["last_ok"])}</td>'
                f'<td><code>{E(r["last_err"][:60])}</code></td>'
                f'<td><div class="mkt-acts">'
                f'<button type="button" class="mkt-abtn brw" data-mini-browse="{E(dom)}" data-mini-name="{E(nm[:24])}">开窗</button>'
                f'<button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="{E(dom)}">测Key</button>'
                f'<a class="mkt-abtn" href="/verify/?site={E(dom)}">复查</a></div></td></tr>'
            )
        return (
            '<div class="tbl-wrap mkt-tbl-wrap"><table class="plain trust-tbl"><thead><tr>'
            '<th>站点 / 口碑</th><th>连续失败</th><th>最后成功日</th><th>失败原因</th><th style="text-align:right">复查</th>'
            f'</tr></thead><tbody>{"".join(out) or "<tr><td colspan=5 class=muted>暂无记录</td></tr>"}</tbody></table></div>'
        )

    young_rows = "".join(
        f'<tr><td class="st"><div class="mkt-st-cell">{UC._monogram_html(r["domain"], r["name"], r["grade"])}<div class="mkt-st-meta">'
        f'<div class="mkt-st-top"><a class="mkt-st-name" href="/site/{E(r["domain"])}/">{E(r["name"])}</a>'
        f'<button type="button" class="mkt-rev-btn" data-mkt-open="rev" data-dom="{E(r["domain"])}" data-rev-dom="{E(r["domain"])}" title="查看或发布评价">💬</button>'
        f'<button type="button" class="mkt-ibtn" data-mkt-open="pop" data-dom="{E(r["domain"])}">i</button></div>'
        f'<div class="mkt-st-sub"><span class="mono">{E(r["domain"])}</span></div></div></div></td>'
        f'<td class="n"><span class="badge warn">{r["days"]} 天</span></td>'
        f'<td class="n">{E(r["reg_at"])}</td>'
        f'<td>{E(r["registrar"])}</td>'
        f'<td class="n"><b class="gr gr-{E(r["grade"])}">{E(r["grade"])}</b> {r["score"]:.1f}</td>'
        f'<td><div class="mkt-acts">'
        f'<button type="button" class="mkt-abtn brw" data-mini-browse="{E(r["domain"])}" data-mini-name="{E(r["name"][:24])}">开窗</button>'
        f'<button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="{E(r["domain"])}">测Key</button>'
        f'<button type="button" class="mkt-abtn" data-mkt-cmp="{E(r["domain"])}">+对比</button>'
        f'<button type="button" class="mkt-abtn" data-vault-add="{E(r["domain"])}" data-vault-name="{E(r["name"][:24])}">🔑</button></div></td></tr>'
        for r in young
    )
    young_tbl = (
        '<div class="tbl-wrap mkt-tbl-wrap"><table class="plain trust-tbl"><thead><tr>'
        '<th>站点 / 口碑</th><th>当前站龄</th><th>域名注册日</th><th>注册商</th><th>当前评级</th><th style="text-align:right">操作</th>'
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
    trust_head = UC.page_header(
        "验真红黑榜与风险雷达",
        '按最新实测时间戳保留证据 · <a href="/verify/">自带 Key 测真伪 →</a> · <a href="/submit/">纠错/复核 →</a>',
        kpis=[
            (str(len(ok_list)), "实测通过", "ok"),
            (str(len(warn_list)), "预警", "bad"),
            (str(len(unreach)), "失联", "warn"),
            (str(len(young)), "新站<90天", ""),
        ],
        tip="外部评测与自测按最新时间戳覆盖旧结论；连续失联指 ≥3 次 5xx/超时，与仅关闭匿名价格表严格区分。",
    )
    body = f"""
{trust_head}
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
        tp_txt = (f'<span class="ui-px">¥{tp:g}/$1</span> ' if tp is not None else "") + f'<span class="badge {tp_cls}" title="{E(tp_tip)}">{E(tp_lbl)}</span>'
        ep_html = UC.compact_ep_chips(st.get("endpoints") or (), P.ENDPOINT_LABELS, limit=2)
        age_full = _fmt_age_plain(days, shared)
        age_short = UC.fmt_age_short(days) if (not shared and isinstance(days, (int, float)) and days >= 0) else ("托管域" if shared else "未知")
        age_cell_h = (
            f'<span class="mkt-sub-warn" tabindex="0" data-tip="{E(age_full)}">{E(age_short)}</span>'
            if (shared or (isinstance(days, (int, float)) and days < 90))
            else f'<span title="{E(age_full)}">{E(age_short)}</span>'
        )
        sig_pills = "".join(f'<span class="ptag ok">{E(lbl)}</span>' for _, lbl in sigs[:2])
        if len(sigs) > 2:
            sig_pills += f'<span class="ep-chip more" tabindex="0" data-tip="另含：{E("、".join(lbl for _, lbl in sigs[2:]))}">+{len(sigs) - 2}</span>'
        ver_html = f' <span class="mkt-sub-tag ok">已验真</span>' if ver_ok else ""
        pure_html = f' <span class="mkt-sub-tag">纯常规</span>' if pure else ""
        st_td = UC.station_cell(
            dom, st["display_name"], grade=sc.grade, score=sc.total, vl=("L2+" if ver_ok else "L0"),
            n_groups=len(st.get("groups") or []), has_cav=not pure,
            sub_extra=f'{ver_html}{pure_html}',
            include_score=False, include_rev=True, include_pop=True,
        )
        act_td = UC.action_cell(dom, st["display_name"], show_term=True, show_cmp=True, show_setup=False, show_vault=True)

        row_html = (
            f'<tr data-tf=" {" ".join(sorted(set(tokens)))} ">'
            f'{st_td}'
            f'<td class="sc" data-v="{sc.total:.1f}"><b class="gr gr-{E(sc.grade)}">{E(sc.grade)}</b> <b>{sc.total:.1f}</b></td>'
            f'<td class="n" data-v="{int(days) if isinstance(days, (int, float)) else -1}">{age_cell_h}</td>'
            f'<td><div class="trial-sigs">{sig_pills}</div></td>'
            f'<td class="n" data-v="{tp if tp is not None else 9e9}">{tp_txt}</td>'
            f'<td>{ep_html}</td>'
            f'{act_td}</tr>'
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
        '<div class="tbl-wrap mkt-tbl-wrap"><table class="qt sortable" id="trial-tbl"><thead><tr>'
        '<th data-type="s"><button type="button">站点 / 口碑</button></th>'
        '<th data-type="n" aria-sort="descending"><button type="button">靠谱度</button></th>'
        '<th data-type="n"><button type="button">开站时长</button></th>'
        '<th>可免费 / 低门槛试水方式</th>'
        '<th data-type="n"><button type="button">充值比例与核实状态</button></th>'
        '<th>支持接口</th>'
        '<th style="text-align:right">快速试水 / 实战</th>'
        '</tr></thead><tbody>'
    )
    tbl_html = progressive_table_fn(tbl_head, rows, "</tbody></table></div>", table_id="trial-tbl", initial=100, unit="家试水站")
    trial_head = UC.page_header(
        "0 元 / 低门槛试水专区",
        "点「开窗」站内注册拿免费 Key，再点「测Key」立刻验真测速",
        kpis=[
            (str(counts["free_model"]), "免费模型", "ok"),
            (str(counts["no_email"]), "免邮箱", "blue"),
            (str(counts["checkin"]), "每日签到", ""),
            (str(counts["playground"]), "网页直测", ""),
        ],
        tip="自动筛选提供免费模型、体验分组、免邮箱注册、每日签到或网页试测的公开站（已排除疑似造假及连续失联站）。",
    )
    body = f"""
{trial_head}
<div id="trial-app">
  <div class="chips trial-chips" role="group" aria-label="试水条件筛选">{chips_html}<output id="trial-count" class="trial-cnt" aria-live="polite">共 {len(rows)} 家</output></div>
  {tbl_html}
</div>"""
    site.page(
        "/trial/", "0 元/免邮箱低门槛试水中转站专区",
        f"筛选全网 {len(rows)} 家可免费模型试用、免邮箱注册、每日签到或低门槛起充的 API 中转站，先试水验真再充钱。",
        body, crumbs=[("0元试水专区", "/trial/")], priority=0.85,
    )
