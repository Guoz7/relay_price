"""Consumer dashboard HTML for ordinary AI users (stdlib only, no JS libraries).

Layer 1 of every station page (verdict strip, 30-day heartbeat + price trend, peer comparison, flagship price bars)
and the /stations/ 「省钱 vs 靠谱」 bubble map. All interactivity (tabs, hover tips, bubble map) lives in assets/app.js.
"""
from __future__ import annotations

import json
import math
import statistics
from html import escape
from typing import Any, Iterable, Sequence
from urllib.parse import urlsplit

import charts as CH
import consumer as C
import pricing as P
import psl

MIN_CURVE_POINTS = 5


def E(s: Any) -> str:
    return escape(str(s), quote=True)


def _fin(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def money(v: float | None) -> str:
    return CH.fmt_price(v) if _fin(v) else "—"


def inline_json(obj: Any) -> str:
    """JSON safe to embed inside <script type="application/json"> (no `</script>` break-out)."""
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def tabs(prefix: str, items: Sequence[tuple[str, str]], label: str) -> str:
    """Accessible tab strip + panels. items = [(tab label, panel html)]; behaviour wired by app.js `[data-tabs]`."""
    if not items:
        return ""
    btns, panels = [], []
    for i, (lbl, html) in enumerate(items):
        tid, pid = f"{prefix}-t{i}", f"{prefix}-p{i}"
        on = i == 0
        btns.append(f'<button type="button" role="tab" id="{tid}" aria-controls="{pid}" aria-selected="{"true" if on else "false"}"'
                    f' tabindex="{0 if on else -1}"{" class=\"on\"" if on else ""}>{E(lbl)}</button>')
        panels.append(f'<div role="tabpanel" id="{pid}" aria-labelledby="{tid}" class="tab-panel"{"" if on else " hidden"}>{html}</div>')
    return (f'<div class="tabs" data-tabs><div class="tab-list" role="tablist" aria-label="{E(label)}">{"".join(btns)}</div>'
            + "".join(panels) + "</div>")


# ---------------------------------------------------------------- 0. editorial section headers & jump bar
def section_head(num: str, title: str, sub: str = "", sid: str = "", more: str = "") -> str:
    """Chapter header that sits outside every card: monospace number pill + the page-level <h2> + a 66ch subtitle.

    `more` is trusted, pre-escaped HTML (e.g. 「全部 →」 links) rendered at the right edge of the header.
    """
    id_attr = f' id="{E(sid)}"' if sid else ""
    return (f'<header class="sec-head"{id_attr}><span class="sec-num" aria-hidden="true">{E(num)}</span>'
            f'<div class="sec-t"><h2>{E(title)}</h2>' + (f'<p class="sec-sub">{E(sub)}</p>' if sub else "") + '</div>'
            + (f'<div class="sec-more">{more}</div>' if more else "") + '</header>')


def toc_bar(items: Iterable[tuple[str, str, str]], label: str = "本页目录") -> str:
    """Sticky lightweight jump bar. items = [(section id, number, short label)]."""
    links = "".join(f'<a href="#{E(sid)}" data-toc="{E(sid)}"><span class="toc-n">{E(num)}</span>{E(lbl)}</a>' for sid, num, lbl in items)
    return f'<nav class="toc-bar" aria-label="{E(label)}"><div class="toc-in">{links}</div></nav>' if links else ""


# ---------------------------------------------------------------- 1. verdict strip
VD_TAG_LIMIT = 4


def tag_pills(tags: Iterable[dict[str, str]]) -> str:
    return "".join(f'<span class="ptag {E(t.get("cls") or "info")}" data-tip="{E(t.get("tip") or "")}" tabindex="0">{E(t["label"])}</span>'
                   for t in tags or () if t.get("label"))


def verdict_card(*, grade_html: str, score: float, headline: str, greens: Iterable[str], warns: Iterable[tuple[str, str]],
                 chips: Iterable[tuple[str, str]], cap_note: str = "", tags: Iterable[dict[str, str]] = (),
                 cta_href: str = "", cta_label: str = "", alt_href: str = "", alt_label: str = "",
                 telemetry_html: str = "", goods_html: str = "") -> str:
    """High-density Store Command Center inside .verdict: left = grade/score, headline, live heartbeat/7-dim, tags & CTA;
    right = live Top-6 model prices & internal groups shelf (optional, keeps 1 focal box and zero pill bloat).
    """
    tag_list = [t for t in tags or () if t.get("label")]
    shown, extra = tag_list[:VD_TAG_LIMIT], tag_list[VD_TAG_LIMIT:]
    points = ([f'<li class="vp ok">{E(t)}</li>' for t in greens]
              + [f'<li class="vp {E(cls)}">{E(t)}</li>' for t, cls in warns])
    more = (f'<details class="vd-more"><summary>+{len(extra)} 个</summary><div class="vd-more-in">{tag_pills(extra)}</div></details>'
            if extra else "")
    apps = '<span class="sep" aria-hidden="true">·</span>'.join(
        f'<span class="app-name" data-tip="{E(tip)}" tabindex="0">{E(lbl)}</span>' for lbl, tip in chips)
    acts = ""
    if cta_href and cta_label:
        acts = (
            '<div class="vd-acts">'
            f'<a class="btn sm primary" href="{E(cta_href)}">{E(cta_label)}</a>'
            + (f'<a class="btn sm" href="{E(alt_href)}">{E(alt_label)}</a>' if (alt_href and alt_label) else "")
            + '</div>'
        )
    has_goods = bool(goods_html)
    cls = "verdict has-goods" if has_goods else "verdict"
    return (
        f'<section class="{cls}" aria-label="站点实时概览">'
        '<div class="vd-left">'
        '<div class="vd-top">'
        f'<div class="vd-main">{grade_html}<b class="vd-score">{score:.0f}</b><span class="vd-sub">综合分</span>'
        + (f'<small class="vd-cap">{E(cap_note)}</small>' if cap_note else "") + '</div>'
        '<div class="vd-head-r">'
        f'<p class="vd-price">{E(headline)}</p>'
        + telemetry_html
        + '</div></div>'
        '<div class="vd-body">'
        + (f'<ul class="vd-points">{"".join(points)}</ul>' if points else "")
        + (f'<div class="vd-ptags"><span class="vd-k">特性</span>{tag_pills(shown)}{more}</div>' if shown else "")
        + (f'<p class="vd-apps"><span class="vd-k">兼容</span>{apps}</p>' if apps else
           '<p class="vd-apps"><span class="vd-k">接口</span>未声明兼容客户端，请先核对文档</p>')
        + acts
        + '</div></div>'
        + (f'<div class="vd-goods">{goods_html}</div>' if has_goods else "")
        + '</section>'
    )


# ---------------------------------------------------------------- 1b. 「30 秒接进我的软件」 setup card
KEY_HINT = "sk-换成你的令牌"
SETUP_CLIENTS = (
    ("Cherry Studio", "root", "API 地址", "设置 → 模型服务 → 添加，提供商类型选 OpenAI → 填 API 地址和 API 密钥 → 点「管理」添加模型"),
    ("ChatBox", "root", "API 域名", "设置 → 模型提供方 → 添加自定义提供方（OpenAI 兼容）→ 填 API 域名和 API 密钥 → 选模型"),
    ("沉浸式翻译", "chat", "自定义 API 接口地址", "设置 → 翻译服务 → OpenAI（自定义）→ 填接口地址、API 密钥和模型名"),
    ("Claude Code", "root", "ANTHROPIC_BASE_URL", "在终端里设置下面两个环境变量，再运行 claude"),
    ("Cursor", "v1", "OpenAI Base URL", "Settings → Models → 打开 Override OpenAI Base URL → 填地址，再在 OpenAI API Key 填令牌"),
)


def setup_base_url(dom: str, st: dict[str, Any] | None) -> tuple[str, bool]:
    """(root base URL without trailing `/` or `/v1`, True when taken from the station's own public setting).

    The station's `server_address` is used only when it is a clean public URL on the same registrable root as the
    station domain; placeholders, loopback/private hosts and foreign hosts fall back to `https://<domain>`.
    """
    own = f"https://{str(dom).strip().lower().strip('.')}"
    u = P.sanitize_station_url((st or {}).get("server_address"), dom)
    if not u:
        return own, False
    sp = urlsplit(u)
    host = (sp.hostname or "").lower().strip(".")
    if sp.scheme not in ("http", "https") or not host or psl.registrable_root(host) != psl.registrable_root(dom):
        return own, False
    path = sp.path or ""
    while path.endswith("/"):
        path = path[:-1]
    if path.lower().endswith("/v1"):
        path = path[:-3].rstrip("/")
    return f"{sp.scheme}://{sp.netloc}{path}", True


def _client_url(base: str, mode: str) -> str:
    return {"root": base, "v1": base + "/v1", "chat": base + "/v1/chat/completions"}[mode]


def setup_card(dom: str, st: dict[str, Any] | None) -> str:
    st = st or {}
    base, from_station = setup_base_url(dom, st)
    eps = set(st.get("endpoints") or [])
    items = []
    for i, (client, mode, field, steps) in enumerate(SETUP_CLIENTS):
        url = _client_url(base, mode)
        if client == "Claude Code":
            cfg = (f'# macOS / Linux\nexport ANTHROPIC_BASE_URL="{url}"\nexport ANTHROPIC_AUTH_TOKEN="{KEY_HINT}"\n'
                   f'# Windows PowerShell\n$env:ANTHROPIC_BASE_URL="{url}"\n$env:ANTHROPIC_AUTH_TOKEN="{KEY_HINT}"')
        else:
            cfg = f"{field}：{url}\nAPI 密钥：{KEY_HINT}"
        warn = ""
        if client == "Claude Code" and eps and "anthropic" not in eps:
            warn = '<p class="su-warn">该站未声明 Claude 原生接口，Claude Code 可能无法直接使用，接入前先看站点文档</p>'
        items.append((client,
                      f'<p class="su-step">{E(steps)}</p>'
                      f'<div class="su-row"><span class="su-k">{E(field)}</span><code class="su-url" id="su-u{i}">{E(url)}</code>'
                      f'<button type="button" class="btn sm" data-copy="su-u{i}" data-done="已复制 ✓">复制地址</button></div>'
                      f'<pre class="su-pre" id="su-c{i}">{E(cfg)}</pre>'
                      f'<button type="button" class="btn sm" data-copy="su-c{i}" data-done="已复制 ✓">复制配置</button>{warn}'))
    chats = [str(c) for c in (st.get("chats") or []) if str(c).strip()][:4]
    note = (f'<p class="su-note">该站后台还自带一键导入：{E("、".join(chats))}</p>' if chats else "")
    src = ("地址取自站点公开设置" if from_station else "地址按站点域名推断；如站点后台「令牌」页显示了别的接口地址，以后台为准")
    src += "。令牌在站点后台「令牌」页创建，复制配置后把 sk-换成你的令牌 替换成真实令牌"
    return (
        '<section class="setup-card" aria-labelledby="su-h">'
        '<h3 id="su-h">30 秒接进我的软件 <small>选你在用的软件，复制地址和配置即可</small></h3>'
        + tabs("su", items, "选择你的软件")
        + note
        + f'<p class="muted su-src">{E(src)}；令牌只填在你自己的软件里，本站不会收集。</p></section>'
    )


# ---------------------------------------------------------------- 1c. plain-language group line types
GROUP_BADGE_CLS = {"逆向线路": "danger", "工具特惠线": "warn", "特惠促销线": "warn", "免费/体验组": "ok",
                   "按次/套餐组": "info", "常规官转线": "", "常规按量组": ""}


def group_legend(groups: Iterable[dict[str, Any]]) -> str:
    """Quiet inline 「线路类型一眼看懂」 strip above the quote table when the station sells 2+ line types; "" otherwise."""
    rows = C.group_type_summary(groups)
    if len(rows) < 2:
        return ""
    lis = "".join(
        f'<li><span class="gl-k {E(GROUP_BADGE_CLS.get(r["badge"], "") or "std")}">{E(r["badge"])}</span>'
        f'<span class="gl-t">{E(r["text"])}</span><small>如 {E("、".join(r["names"]))}</small></li>'
        for r in rows
    )
    return ('<aside class="gl-strip" aria-label="线路类型一眼看懂">'
            f'<p class="gl-h"><b>线路类型一眼看懂</b><small>本站分组共 {len(rows)} 类；按分组名称和站点说明归类，只帮你读懂分组，不代表本站实测过这些线路</small></p>'
            f'<ul class="gl-list">{lis}</ul></aside>')


# ---------------------------------------------------------------- 1d. local favourites (localStorage, zero login)
def fav_button(dom: str, name: str) -> str:
    return (f'<button type="button" class="btn sm fav-btn" data-fav-btn="{E(dom)}" data-fav-name="{E(str(name)[:24])}" '
            'aria-pressed="false">☆ 收藏常用站</button><span class="fav-msg" role="status" aria-live="polite"></span>')


def fav_bar() -> str:
    return '<section class="fav-bar" id="fav-bar" hidden aria-label="我收藏的常用站"></section>'


# ---------------------------------------------------------------- 2a. heartbeat & response card (L0–L4 layered telemetry)
_VER_LBL = {
    "authentic": ("验真通过", "ok"),
    "verified_live": ("实测可用", "ok"),
    "suspect": ("存在疑点", "warn"),
    "downgraded": ("疑似降智/缩水", "fail"),
    "fake": ("核实造假/异常", "fail"),
}
_SRC_LBL = {
    "agentied": "本站探针实测",
    "aiapipk": "AIAPIPK 盲测",
    "hvoyai": "HvoyAI 实测",
    "routerhubs": "RouterHubs 拨测",
    "veridrop": "Veridrop 检测",
    "helpaio": "HelpAIO 实测",
    "crowd": "社区众测",
}


def _fmt_sec(ms: Any) -> str:
    if not _fin(ms) or float(ms) <= 0:
        return "—"
    v = float(ms)
    return f"{int(round(v))}ms" if v < 1000 else f"{v / 1000:.1f}s"


def _fmt_sec_zh(ms: Any) -> str:
    if not _fin(ms):
        return ""
    sec = float(ms) / 1000.0
    if sec < 0.05:
        return "<0.1秒"
    return f"{sec:.1f}秒"


def _extract_layered_telemetry(
    checks: Sequence[tuple[Any, Any, Any]],
    probe: dict[str, Any] | None,
    verif: dict[str, Any] | None,
) -> dict[str, Any]:
    """Keep independent, display-only observations alongside the primary card."""
    verif = verif if isinstance(verif, dict) else {}
    signals = []
    seen = {}

    def add(tel, route=""):
        tel["route"] = route
        key = (tel["tier"], route, tel["tier_sub"], tel["uptime_val"], tel["speed_val"], tel["feat_val"])
        if key not in seen:
            signals.append(tel)
            seen[key] = tel
        elif tel["canvas"] and not seen[key]["canvas"]:
            seen[key]["canvas"] = tel["canvas"]

    def own(pr, ev):
        met = ev.get("metrics") or {}
        if not isinstance(met, dict):
            return
        n = pr.get("total_samples") or met.get("samples") or 0
        if not _fin(n) or n < 1:
            return
        n = int(n)
        group = ev.get("group") or pr.get("group") or "分组未知"
        model = ev.get("model") or pr.get("canonical") or pr.get("model") or "型号未知"
        route = f"{group} · {model}"
        days = pr.get("window_days") or met.get("window_days")
        when = pr.get("last_probed_at") or ev.get("verified_at") or "时间未知"
        window = f"近 {days} 天" if days else ("单轮" if ev.get("kind") or n == 1 else "窗口未知")
        source = pr or met
        if (n >= 20 and _fin(source.get("billing_drift_pct")) and type(source.get("billing_samples")) is int
                and 0 < source["billing_samples"] <= n
                and _fin(source.get("success_rate"))):
            tel = _core_telemetry(checks, pr, {"latest_self": ev})
            if tel["tier"] == "L4":
                tel.update(title=window + "实测成功率", tier_sub=f"{n} 次实测 · {source['billing_samples']} 次核账 · {when}")
                add(tel, route)
                return
        sr = source.get("success_rate")
        ttft = pr.get("avg_ttft_ms") or source.get("ttft_ms")
        tpot = pr.get("avg_tpot_ms")
        tps = source.get("tps") or (1000 / tpot if _fin(tpot) and tpot > 0 else None)
        speed = []
        if _fin(ttft):
            speed.append("首字 " + _fmt_sec(ttft))
        if _fin(met.get("ttfb_ms")):
            speed.append("首字节 " + _fmt_sec(met["ttfb_ms"]))
        if _fin(tps):
            speed.append(f"{tps:.1f} tok/s")
        features = []
        for k, label in (("iq_score", "防降智"), ("auth_score", "真伪评分"), ("reasoning_tokens", "推理 rt"),
                         ("svg_elements", "SVG 元素")):
            alias = {"reasoning_tokens": "rt", "iq_score": "iq"}.get(k, k)
            val = source.get(k, source.get(alias))
            if _fin(val):
                features.append(f"{label} {val}")
        for k, label in (("iq_pass_rate", "防降智通过"), ("auth_pass_rate", "真伪通过")):
            if _fin(source.get(k)):
                features.append(f"{label} {source[k]:.0%}")
        if met.get("result") in ("pass", "warn", "fail"):
            features.append(met["result"])
        add(dict(tier="L3", tier_cls="t-l3", tier_label="L3 我方点测",
                 tier_sub=f"仅 {n} 次点测 · 非长期 SLA · {window} {when} · {ev.get('kind') or '探针'}",
                 title=window + "点测结果", uptime_val=f"{sr:.1%}" if _fin(sr) else "—",
                 uptime_sub="点测成功率" if _fin(sr) else "未统计成功率", uptime_tone="",
                 speed_val=" · ".join(speed) or "未记录测速", speed_sub=route,
                 feat_val=" · ".join(features) or "待核验", feat_sub="本轮观察",
                 canvas=met.get("canvas_12") or [], canvas_title="我方点测记录"), route)

    if isinstance(probe, dict):
        routes = probe.get("group_routes")
        if routes:
            for group, models in routes.items():
                for model, pr in models.items():
                    own(pr, {"group": group, "model": model})
        else:
            own(probe, {})
    for ev in [verif.get("latest_self"), *(verif.get("self_routes") or []), *(verif.get("spots") or [])]:
        if isinstance(ev, dict) and ev.get("source_type", "self_probe") == "self_probe":
            own({}, ev)
    for model, ev in (verif.get("models") or {}).items():
        if isinstance(ev, dict) and (ev.get("source_type") == "self_probe" or ev.get("source_name") == "agentied"):
            own({}, {**ev, "model": model})
    external = _core_telemetry(checks, None, {**verif, "latest_self": None})
    if external["tier"] == "L2":
        add(external, external.get("route", ""))
    site = verif.get("site_self_monitor") or {}
    if site.get("source_type") == "site_self_monitor":
        monitors = site.get("channel_monitors") or []
        limit = site.get("concurrency")
        for row in monitors or ([{}] if _fin(limit) else []):
            up = row.get("availability_7d")
            title = "近 7 天自报在线"
            if not _fin(up):
                up, title = row.get("availability_24h"), "近 24h 自报在线"
            if not _fin(up):
                title = "频道或站级状态"
            route = " · ".join(str(row[k]) for k in ("category", "name", "group_name", "group", "primary_model", "model") if row.get(k))
            n = row.get("samples")
            sample = f"{n} 次" if _fin(n) else "样本量未知"
            if _fin(row.get("availability_7d")) and _fin(row.get("availability_24h")):
                sample += f" · 近 24h {row['availability_24h']:.2f}%"
            if _fin(row.get("uptime")):
                sample += f" · 原始 uptime {row['uptime']}（窗口未知）"
            add(dict(tier="L1", tier_cls="t-l1", tier_label="L1 站方自报",
                     tier_sub=f"{sample} · {site.get('observed_at') or '采集时间未知'} · 非独立拨测",
                     title=title, uptime_val=f"{up:.2f}%" if _fin(up) else str(row.get("status", "—")),
                     uptime_sub="频道或站级，非目标模型实测", uptime_tone="",
                     speed_val="自报延迟 " + _fmt_sec(row.get("primary_latency_ms")),
                     speed_sub=route or "未标明频道", feat_val=f"并发上限 {limit}" if _fin(limit) else "并发未知",
                     feat_sub="站方声明", canvas=[], canvas_title="站方自报"), route)
    add(_core_telemetry(checks, None, {}))
    signals.sort(key=lambda item: item["tier"], reverse=True)
    return {**signals[0], "other_signals": signals[1:]}


def _core_telemetry(
    checks: Sequence[tuple[Any, Any, Any]],
    probe: dict[str, Any] | None,
    verif: dict[str, Any] | None,
) -> dict[str, Any]:
    """Resolve the highest available data tier (L4 self-probe > L2 external monitor > L0 control-plane) without inventing metrics."""
    verif = verif if isinstance(verif, dict) else {}
    lself = verif.get("latest_self") if isinstance(verif.get("latest_self"), dict) else None
    lexts = verif.get("latest_external") if isinstance(verif.get("latest_external"), list) else []
    models_map = verif.get("models") if isinstance(verif.get("models"), dict) else {}

    pr_raw = probe if isinstance(probe, dict) else {}
    pm = (lself or {}).get("metrics") or {}
    pr_samples = int(pr_raw.get("total_samples") or 0)
    pm_samples = int(pm.get("samples") or 0)
    source = pr_raw or pm
    is_stage2_l4 = (max(pr_samples, pm_samples) >= 20 and _fin(source.get("billing_drift_pct"))
                    and (source.get("billing_samples") or 0) > 0)
    if is_stage2_l4:
        pr = pr_raw
        sr = pr.get("success_rate") if pr and _fin(pr.get("success_rate")) else pm.get("success_rate")
        up_pct = round(float(sr) * 100.0, 1) if _fin(sr) else None
        ttft = (pr.get("avg_ttft_ms") if pr and _fin(pr.get("avg_ttft_ms")) else pm.get("ttft_ms"))
        tpot = pr.get("avg_tpot_ms") if pr and _fin(pr.get("avg_tpot_ms")) else None
        tps = pm.get("tps") if _fin(pm.get("tps")) else (round(1000.0 / float(tpot), 1) if (_fin(tpot) and float(tpot) > 0) else None)
        cache_r = pr.get("cache_hit_rate") if pr and _fin(pr.get("cache_hit_rate")) else pm.get("cache_hit_rate")
        tool_r = pr.get("tool_call_pass_rate") if pr and _fin(pr.get("tool_call_pass_rate")) else pm.get("tool_call_pass_rate")
        canvas = pm.get("canvas_12") if isinstance(pm.get("canvas_12"), list) else []
        n_samp = max(pr_samples, pm_samples)
        return {
            "tier": "L4",
            "tier_cls": "t-l4",
            "tier_label": "L4 本站实扣实测",
            "tier_sub": f"真金白银探针 · {n_samp} 次样本" if n_samp else "本站独立探针实测",
            "uptime_val": f"{up_pct:.1f}%" if up_pct is not None else "—",
            "uptime_sub": "真实对话成功率",
            "uptime_tone": "ok" if (up_pct is not None and up_pct >= 95) else ("warn" if (up_pct is not None and up_pct >= 85) else "fail"),
            "speed_val": " · ".join(x for x in (f"首字 {_fmt_sec(ttft)}" if _fin(ttft) else "", f"{float(tps):.0f} tok/s" if _fin(tps) else "") if x) or "样本累积中",
            "speed_sub": "真实流式对话耗时",
            "feat_val": " · ".join(x for x in (f"缓存 {float(cache_r):.0%}" if _fin(cache_r) else "", f"工具 {float(tool_r):.0%}" if _fin(tool_r) else "") if x) or "未记录工具与缓存",
            "feat_sub": "真缓存 / 工具调用",
            "canvas": canvas,
            "canvas_title": "最近本站实测记录",
        }

    # 2. L2: external continuous probe attestation (requires real external metrics, never empty {} or self_probe spot checks)
    _L2_KEYS = ("canvas_6h", "ttft_ms", "tps", "uptime_24h", "cache_hit_rate", "iq_total", "pass_rate", "uptime_7d", "latency_ms")
    cand_mets: list[tuple[str, str, dict[str, Any]]] = []
    for ev in lexts:
        if (not isinstance(ev, dict) or ev.get("source_type", "external_attestation") != "external_attestation"
                or ev.get("source_name") == "agentied"):
            continue
        met = ev.get("metrics")
        if isinstance(met, dict) and any(met.get(k) is not None for k in _L2_KEYS):
            met = {**met, "group": ev.get("group")}
            cand_mets.append((str(ev.get("source_name") or ""), str(ev.get("model") or ""), met))
    for m_id, m_rec in models_map.items():
        if not isinstance(m_rec, dict):
            continue
        if m_rec.get("source_type") != "external_attestation" or str(m_rec.get("source_name") or "") == "agentied":
            continue
        met = m_rec.get("metrics")
        if isinstance(met, dict) and any(met.get(k) is not None for k in _L2_KEYS):
            cand_mets.append((str(m_rec.get("source_name") or ""), str(m_id), {**met, "group": m_rec.get("group")}))
    if cand_mets:
        # Pick richest metrics record (aiapipk with canvas_6h/tps > hvoyai > routerhubs)
        def _rich(item: tuple[str, str, dict[str, Any]]) -> tuple[int, int, int]:
            sn, _m, met = item
            score_r = sum(1 for k in ("canvas_6h", "ttft_ms", "tps", "uptime_24h", "cache_hit_rate", "iq_total", "pass_rate", "uptime_7d", "latency_ms") if met.get(k) is not None)
            return (1 if sn == "aiapipk" else 0, score_r, 1 if met.get("ttft_ms") or met.get("tps") else 0)
        sn, mod, met = max(cand_mets, key=_rich)
        src_names = [_SRC_LBL.get(sn, sn)] if sn else []
        up_v = met.get("uptime_24h")
        up_sub = "24h 第三方拨测" if _fin(up_v) else "窗口未知"
        if not _fin(up_v) and _fin(met.get("uptime_7d")):
            up_v = met.get("uptime_7d")
            up_sub = "7d 第三方拨测"
        elif not _fin(up_v) and _fin(met.get("pass_rate")):
            up_v = float(met["pass_rate"]) * 100.0
            up_sub = f"公开实测通过率（{int(met.get('samples') or 0)} 次）" if met.get("samples") else "公开实测通过率"
        ttft = met.get("ttft_ms") if _fin(met.get("ttft_ms")) else met.get("latency_ms")
        tps = met.get("tps")
        cache_r = met.get("cache_hit_rate")
        iq_p, iq_t = met.get("iq_passed"), met.get("iq_total")
        feat_bits = []
        if _fin(cache_r):
            feat_bits.append(f"缓存 {float(cache_r):.0%}")
        if isinstance(iq_p, int) and isinstance(iq_t, int) and iq_t > 0:
            feat_bits.append(f"智商 {iq_p}/{iq_t}")
        elif met.get("tools_status"):
            feat_bits.append(f"工具 {met['tools_status']}")
        canvas = met.get("canvas_6h") if isinstance(met.get("canvas_6h"), list) else []
        speed_bits = [x for x in ((("首字 " if _fin(met.get("ttft_ms")) else "延迟 ") + _fmt_sec(ttft)) if _fin(ttft) else "", f"{float(tps):.0f} tok/s" if _fin(tps) else "") if x]
        return {
            "tier": "L2",
            "tier_cls": "t-l2",
            "tier_label": "L2 第三方持续拨测",
            "route": f"{met.get('group') or '分组未知'} · {mod or '型号未知'}",
            "tier_sub": (" · ".join(src_names) or "外部公开测评") + (f" · {met['samples']} 次" if met.get("samples") else " · 样本量未知"),
            "title": {"24h 第三方拨测": "近 24h 在线", "7d 第三方拨测": "近 7 天在线"}.get(up_sub, "第三方观测"),
            "uptime_val": f"{float(up_v):.1f}%" if _fin(up_v) else "—",
            "uptime_sub": up_sub,
            "uptime_tone": "ok" if (_fin(up_v) and float(up_v) >= 95) else ("warn" if (_fin(up_v) and float(up_v) >= 80) else ("fail" if _fin(up_v) else "")),
            "speed_val": " · ".join(speed_bits) if speed_bits else "待补充吞吐",
            "speed_sub": f"实测模型 {mod[:24]}" if mod else "第三方外部观测",
            "feat_val": " · ".join(feat_bits) if feat_bits else "仅测连通与延迟",
            "feat_sub": "真缓存 / 防降智",
            "canvas": canvas,
            "canvas_title": "近 12 次第三方实测画布",
        }

    # 3. L0: control-plane only
    n = len(checks)
    n_ok = sum(1 for c in checks if c[1] == 1)
    ms = [float(c[2]) for c in checks if c[1] == 1 and _fin(c[2])]
    up_pct = (n_ok / n * 100.0) if n else None
    med_ms = statistics.median(ms) if ms else None
    return {
        "tier": "L0",
        "tier_cls": "t-l0",
        "tier_label": "L0 仅控制面探活",
        "tier_sub": f"近 30 天 {n} 次巡检 · 每 6 小时检查接口能否打开",
        "uptime_val": f"{up_pct:.0f}%" if up_pct is not None else "累积中",
        "uptime_sub": f"近30天在线（{n_ok}/{n}次）" if n else "等待首次巡检",
        "uptime_tone": "ok" if (up_pct is not None and up_pct >= 95) else ("warn" if (up_pct is not None and up_pct >= 80) else ""),
        "speed_val": "待众测点亮",
        "speed_sub": f"接口响应 {_fmt_sec_zh(med_ms)} · 未测对话" if med_ms else "尚无对话测速样本",
        "feat_val": "未实测",
        "feat_sub": "可带 Key 现场验真",
        "canvas": [],
        "canvas_title": "近 12 次自动巡检",
    }


def _capsule_strip(canvas: Sequence[Sequence[Any]], checks: Sequence[tuple[Any, Any, Any]], title: str) -> str:
    """12-capsule vertical heartbeat strip (zero PILL/BOX classes so above-table budget stays untouched)."""
    items: list[tuple[str, str]] = []
    cap_title = title
    if canvas:
        for row in canvas[-12:]:
            if not isinstance(row, (list, tuple)) or not row:
                continue
            st = str(row[0] or "empty")
            if st not in ("ok", "warn", "fail", "empty"):
                st = "empty"
            ts_s = str(row[1]) if len(row) > 1 and row[1] else ""
            tt = row[2] if len(row) > 2 else None
            tp = row[3] if len(row) > 3 else None
            lbl = {"ok": "正常", "warn": "波动/警告", "fail": "失败/异常", "empty": "无样本"}[st]
            tip = " · ".join(x for x in (ts_s, lbl, f"首字 {_fmt_sec(tt)}" if _fin(tt) else "", f"{float(tp):.0f} tok/s" if _fin(tp) else "") if x)
            items.append((st, tip))
    if not items and checks:
        cap_title = "近 12 次自动巡检"
        for ts, ok, m in checks[-12:]:
            st = "ok" if ok == 1 else "fail"
            tip = CH.ts_label(ts) + (" · 接口正常" if ok == 1 else " · 打不开") + (f" · 响应 {_fmt_sec_zh(m)}" if (ok == 1 and _fin(m)) else "")
            items.append((st, tip))
    if not items:
        return ""
    # Pad left to 12 capsules for visual consistency
    pad = [("empty", "暂无该时段记录")] * max(0, 12 - len(items))
    bars = pad + items[-12:]
    ok_cnt = sum(1 for s, _ in items if s == "ok")
    pct = f"{ok_cnt / len(items):.0%}"
    caps = "".join(f'<i class="hb-cap {st}" tabindex="0" data-tip="{E(tip)}"></i>' for st, tip in bars)
    return (
        '<div class="hb-caps-wrap">'
        f'<div class="hb-caps" role="img" aria-label="{E(cap_title)}：{ok_cnt}/{len(items)} 正常">{caps}</div>'
        f'<span class="hb-caps-meta"><b>{pct}</b><small>{E(cap_title)}</small></span>'
        '</div>'
    )


def heartbeat_card(
    series: Sequence[Sequence[Any]],
    *,
    dom: str = "",
    probe: dict[str, Any] | None = None,
    verif: dict[str, Any] | None = None,
) -> str:
    checks = [(p[0], p[1], p[2]) for p in series if len(p) > 2 and p[1] in (0, 1)]
    n = len(checks)
    tel = _extract_layered_telemetry(checks, probe, verif)
    plain_tier = {"L1": "站方自报", "L3": "我方点测", "L0": "自动巡检", "L2": "外部实测", "L4": "本站实测"}.get(tel["tier"], tel["tier_label"])
    tier_tip = f'{tel["tier_label"]}：{tel["tier_sub"]}'
    head = (
        '<div class="dash-h">'
        '<div class="hb-head-row">'
        '<h3>站点在线心跳与接口响应</h3>'
        '<div class="hb-head-r">'
        f'<span class="tel-tier {tel["tier_cls"]}" data-tel-tier tabindex="0" data-tip="{E(tier_tip)}">{E(plain_tier)}</span>'
        '<span class="ui-tip" tabindex="0" data-tip="站内每 6 小时自动巡检公开接口（反映站点能否打开，不等同于模型回复速度）；已实测站点会展示真实对话首字与吞吐。">? 说明</span>'
        '</div></div>'
        '</div>'
    )
    caps_html = _capsule_strip(tel["canvas"], checks, tel["canvas_title"])
    def caption(item):
        return " · ".join(str(v) for v in (item.get("route"), item["tier_sub"]) if v)

    details = [f'<p class="dash-note">{E(caption(tel))}</p>']
    for item in tel["other_signals"]:
        desc = " · ".join(str(x) for x in (caption(item), item.get("title", "近 30 天在线"),
                           item["uptime_val"], item["uptime_sub"], item["speed_sub"] if item["tier"] == "L0" else item["speed_val"], item["feat_val"]) if x)
        details.append(f'<p class="dash-note"><span class="tel-tier {item["tier_cls"]}">{E(item["tier_label"])}</span> {E(desc)}</p>')
        if item["canvas"]:
            details.append(_capsule_strip(item["canvas"], [], item["canvas_title"]))
    caps_html += "".join(details)
    host_attr = f' data-tel-host="{E(dom)}" data-tel-level="{E(tel["tier"])}"' if dom else ""
    tiles = (
        f'<div class="tel-grid tel-grid-3"{host_attr}>'
        f'<div class="tel-tile"><span class="tel-k" data-tel-window>{E(tel.get("title", "近 30 天在线"))}</span><b class="tel-v {tel["uptime_tone"]}" data-tel-up>{E(tel["uptime_val"])}</b><small data-tel-up-sub>{E(tel["uptime_sub"])}</small></div>'
        f'<div class="tel-tile"><span class="tel-k">{"站方延迟" if tel["tier"] == "L1" else "对话实测速度"}</span><b class="tel-v" data-tel-spd>{E(tel["speed_val"])}</b><small data-tel-spd-sub>{E(tel["speed_sub"])}</small></div>'
        f'<div class="tel-tile"><span class="tel-k">{"账号限制" if tel["tier"] == "L1" else "真伪 / 缓存"}</span><b class="tel-v" data-tel-feat>{E(tel["feat_val"])}</b><small data-tel-feat-sub>{E(tel["feat_sub"])}</small></div>'
        '</div>'
    )
    cta = ""
    if dom and tel["tier"] == "L0":
        from urllib.parse import quote as _q
        cta = (
            '<div class="tel-cta" data-tel-cta>'
            '<span>尚无对话测速：</span>'
            f'<a href="/verify/?station={_q(dom, safe="")}&amp;contribute=1#kv-section">带我的 Key 测 1 次点亮 →</a>'
            '<span class="tel-sep" aria-hidden="true">·</span>'
            '<a href="/submit/#probe">站长免费供 Key 接入 →</a>'
            '</div>'
        )
    if not n:
        return f'<div class="dash-card hb-card">{head}{caps_html}{tiles}{cta}<p class="dash-note">还没有巡检记录，下一次定时巡检后会自动出现。</p></div>'
    n_ok = sum(1 for c in checks if c[1] == 1)
    ms = [float(c[2]) for c in checks if c[1] == 1 and _fin(c[2])]
    speed = ""
    if ms:
        p90 = CH.quantile(ms, .9) or max(ms)
        speed = f" · 平时中位 {_fmt_sec_zh(statistics.median(ms))} · 偏慢 {_fmt_sec_zh(p90)}"
    summary = f'<p class="dash-kpi"><b>{n_ok / n:.0%}</b> 公开接口在线（{n_ok}/{n} 次巡检）{E(speed)}</p>'
    if n < MIN_CURVE_POINTS:
        pills = "".join(
            f'<span class="pulse {"ok" if ok == 1 else "bad"}" tabindex="0" data-tip="{E(CH.ts_label(ts) + (" · 在线" if ok == 1 else " · 打不开") + (f" · 响应 {_fmt_sec_zh(m)}" if (ok == 1 and _fin(m)) else ""))}">'
            f'{E(CH.ts_label(ts))} {"在线" if ok == 1 else "打不开"}</span>'
            for ts, ok, m in checks[-8:]
        )
        return (
            f'<div class="dash-card hb-card">{head}{caps_html}{tiles}{cta}{summary}<div class="pulse-strip">{pills}</div>'
            f'<p class="dash-note">已连续记录 {n} 次巡检，正随每 6 小时定时巡检自动累积 30 天曲线。</p></div>'
        )
    more_sub = f"{n_ok}/{n} 次在线{speed}"
    more_body = (
        f'{summary}'
        f'<div class="chart-box" data-tipbox>{CH.heartbeat_svg(checks)}</div>'
        f'<div class="chart-box" data-tipbox>{CH.latency_sparkline_svg(checks)}</div>'
        '<p class="dash-note">绿色 = 接口正常，红色 = 打不开；鼠标悬停色条看具体时间与耗时。</p>'
    )
    more_fold = (
        '<details class="ui-fold hb-more">'
        f'<summary class="ui-fold-sum"><span class="ui-fold-t"><strong>查看近 30 天逐次巡检曲线</strong>'
        f' <small class="muted">{E(more_sub)}</small></span><span class="ui-fold-c">展开 ▾</span></summary>'
        f'<div class="ui-fold-body">{more_body}</div></details>'
    )
    return f'<div class="dash-card hb-card">{head}{caps_html}{tiles}{cta}{more_fold}</div>'


def _verdict_tone(v: str) -> str:
    if v in ("authentic", "verified_live", "pass", "ok"):
        return "ok"
    if v in ("suspect", "warn"):
        return "warn"
    return "fail"


def crowd_and_badge_panel(
    dom: str,
    *,
    verif: dict[str, Any] | None = None,
    probe: dict[str, Any] | None = None,
    grade: str = "",
    score: float | None = None,
    up_pct: float | None = None,
    off_pct: float | None = None,
    is_stage0: bool = False,
) -> str:
    """Section 03 full-width card: Per-Model Verdict Heatmap Timeline + Community Diagnostic Archive + Live SVG Badge Builder."""
    from urllib.parse import quote as _q

    verif = verif if isinstance(verif, dict) else {}
    models_map = verif.get("models") if isinstance(verif.get("models"), dict) else {}
    recent_evs = verif.get("recent_events") if isinstance(verif.get("recent_events"), list) else []

    # Build static heatmap rows from L4/L2 verification ledger
    hm_seed: list[dict[str, Any]] = []
    for m_id, m_rec in list(models_map.items())[:10]:
        if not isinstance(m_rec, dict):
            continue
        hist = m_rec.get("history") if isinstance(m_rec.get("history"), list) and m_rec.get("history") else [
            [m_rec.get("verdict") or "verified_live", str(m_rec.get("verified_at") or "")[:10], m_rec.get("source_name") or "", (m_rec.get("metrics") or {}).get("ttft_ms"), (m_rec.get("metrics") or {}).get("tps")]
        ]
        cells = []
        for h in hist[-14:]:
            if not isinstance(h, (list, tuple)) or not h:
                continue
            v_str = str(h[0] or "")
            tone = _verdict_tone(v_str)
            dt = str(h[1])[:10] if len(h) > 1 and h[1] else ""
            src = _SRC_LBL.get(str(h[2]), str(h[2])) if len(h) > 2 and h[2] else "实测"
            tt = h[3] if len(h) > 3 else None
            tp = h[4] if len(h) > 4 else None
            cells.append({
                "st": tone,
                "ts": dt,
                "src": src,
                "ttfb": int(round(float(tt))) if _fin(tt) and float(tt) > 0 else None,
                "tps": round(float(tp), 1) if _fin(tp) and float(tp) > 0 else None,
                "diag": (_VER_LBL.get(v_str, (v_str, ""))[0]),
            })
        if cells:
            hm_seed.append({
                "model": m_id,
                "pass": sum(1 for c in cells if c["st"] == "ok"),
                "total": len(cells),
                "cells": cells,
            })

    rec_seed: list[dict[str, Any]] = []
    for ev in recent_evs[:6]:
        if not isinstance(ev, dict):
            continue
        v_str = str(ev.get("verdict") or "")
        rec_seed.append({
            "model": str(ev.get("model") or "整站拨测"),
            "status": _verdict_tone(v_str),
            "label": _VER_LBL.get(v_str, ("已记录", ""))[0],
            "source": _SRC_LBL.get(str(ev.get("source_name") or ""), str(ev.get("source_name") or "外部实测")),
            "ts": str(ev.get("verified_at") or "")[:10],
            "ttfb_ms": int(round(float(ev["ttft_ms"]))) if _fin(ev.get("ttft_ms")) and float(ev["ttft_ms"]) > 0 else None,
            "tps": round(float(ev["tps"]), 1) if _fin(ev.get("tps")) and float(ev["tps"]) > 0 else None,
            "summary": str(ev.get("summary") or "")[:140],
        })

    # Pre-rendered HTML for heatmap rows
    if hm_seed:
        hm_rows_html = "".join(
            '<div class="hm-row">'
            f'<code class="hm-m">{E(r["model"])}</code>'
            f'<span class="hm-ratio">通过 {r["pass"]}/{r["total"]}</span>'
            '<div class="hm-cells">'
            + "".join(
                f'<i class="hm-sq {c["st"]}" tabindex="0" data-tip="{E(" · ".join(x for x in (c["ts"], c["src"], c["diag"], f"首字 {_fmt_sec(c.get(chr(116)+chr(116)+chr(102)+chr(98)))}" if _fin(c.get("ttfb")) else "", f"{c.get(chr(116)+chr(112)+chr(115)):.0f} tok/s" if _fin(c.get("tps")) else "") if x))}"></i>'
                for c in r["cells"]
            )
            + '</div></div>'
            for r in hm_seed
        )
    else:
        hm_rows_html = (
            '<p class="hm-empty muted">尚无分模型实测记录。任一用户使用自己的 Key 在验真台勾选「匿名贡献测速结果」测 1 次，即可点亮该站的模型判决热力时间线。</p>'
        )

    # Pre-rendered recent diagnostic cards
    if rec_seed:
        cr_cards_html = "".join(
            f'<article class="cr-card s-{r["status"]}">'
            '<div class="cr-top">'
            f'<code>{E(r["model"])}</code>'
            f'<span class="badge {"ok" if r["status"]=="ok" else ("warn" if r["status"]=="warn" else "danger")}">{E(r["label"])}</span>'
            f'<small class="muted">{E(r["source"])} · {E(r["ts"])}</small>'
            '</div>'
            + (
                '<p class="cr-spd">'
                + " · ".join(x for x in (
                    f'首字 <b>{_fmt_sec(r["ttfb_ms"])}</b>' if r["ttfb_ms"] else "",
                    f'吞吐 <b>{r["tps"]:.0f} tok/s</b>' if r["tps"] else "",
                ) if x)
                + '</p>'
                if (r["ttfb_ms"] or r["tps"]) else ""
            )
            + f'<p class="cr-sum">{E(r["summary"])}</p>'
            '</article>'
            for r in rec_seed[:4]
        )
    else:
        cr_cards_html = (
            '<div class="cr-empty">'
            '<p><b>成为首位点亮这家站实测速度的开发者</b></p>'
            '<p class="muted">不用登录、不上传也不保存你的 API Key。去验真台测一次连通或深度防降智，勾选匿名贡献即可把真实的「首字耗时 / tok/s / 真缓存」展示给所有后续用户。</p>'
            '<div class="cr-empty-acts">'
            f'<a class="btn sm" href="/verify/?station={_q(dom, safe="")}&amp;contribute=1#kv-section">去测 1 次点亮速度 →</a>'
            '<a class="btn sm" href="/submit/#probe">我是站长 · 免费供 Key 接入定时监控 →</a>'
            '</div></div>'
        )

    # Fallback labels for offline/local badge preview when /api/badge/ isn't available
    if is_stage0:
        st_fb = "Stage 0 · 仅建档"
        pr_fb = "Stage 0 · 未公开报价"
    else:
        st_fb = f"{grade or 'B'} 级{f' {int(round(score))} 分' if _fin(score) else ''}{f' · 在线 {int(round(up_pct))}%' if _fin(up_pct) else ''}"
        if _fin(off_pct):
            op = float(off_pct)
            pr_fb = "不到官网 1 折" if op < 10 else (f"约官网 {op / 10:.1f} 折" if op < 95 else ("约等于官网价" if op <= 105 else f"高于官网 {op / 100:.1f}×"))
        else:
            pr_fb = "已收录 · 暂无基线"
    ver_v = str(verif.get("verdict") or "")
    pb_fb = _VER_LBL.get(ver_v, ("待众测 / 供Key点亮", ""))[0] if ver_v else "待众测 / 供Key点亮"

    verify_url = f"/verify/?station={_q(dom, safe='')}&amp;contribute=1#kv-section"
    badge_url = f"https://agentied.work/api/badge/{_q(dom, safe='')}.svg?mode=status"
    site_url = f"https://agentied.work/site/{_q(dom, safe='')}/"
    md_init = f"[![{dom} 在线状态]({badge_url})]({site_url})"

    seed_json = inline_json({
        "dom": dom,
        "hm": hm_seed,
        "recent": rec_seed,
        "fallback": {"status": st_fb, "price": pr_fb, "probe": pb_fb},
    })
    stat_txt = f"已收录 {len(hm_seed)} 款模型实测档案" if hm_seed else "等待社区众测 / 站长供 Key 点亮"

    return (
        f'<section class="deep-card crowd-panel" aria-labelledby="cr-h" data-crowd-host="{E(dom)}">'
        '<div class="cr-head">'
        '<div class="cr-head-l">'
        '<h3 id="cr-h">社区用户自测档案与实测热力时间线</h3>'
        f'<span class="cr-stat muted" data-crowd-stat>{E(stat_txt)}</span>'
        '</div>'
        f'<a class="btn sm primary" href="{verify_url}">发起全面体检 →</a>'
        '</div>'
        '<div class="hm-wrap">'
        '<div class="hm-head"><b>实测判决热力时间线</b><span class="hm-leg"><i class="hm-sq ok"></i>通过 <i class="hm-sq warn"></i>存疑 <i class="hm-sq fail"></i>异常</span></div>'
        f'<div class="hm-list" data-crowd-hm>{hm_rows_html}</div>'
        '</div>'
        f'<div class="cr-grid" data-crowd-list>{cr_cards_html}</div>'
        f'<details class="bdg-fold" data-badge-builder="{E(dom)}">'
        '<summary class="bdg-fold-sum">'
        '<span class="bdg-fold-t"><strong>站长实时监控徽章（SVG）</strong> <small class="muted">可嵌入站点首页或 GitHub README，实时同步评级与验真状态</small></span>'
        '<span class="bdg-fold-c">展开获取代码 ▾</span>'
        '</summary>'
        '<div class="bdg-wrap">'
        '<div class="bdg-h">'
        '<div><h4>站长实时监控徽章（SVG）</h4><p class="muted">实时同步本站档案评级、官价折扣与真伪验真状态</p></div>'
        '<a class="btn sm" href="/submit/#probe">站长供 Key 免费接入 →</a>'
        '</div>'
        '<div class="bdg-ctrl">'
        '<div class="bdg-modes" role="group" aria-label="选择徽章类型">'
        '<button type="button" class="btn sm primary" data-bdg-mode="status" aria-pressed="true">在线与评级</button>'
        '<button type="button" class="btn sm" data-bdg-mode="price" aria-pressed="false">官价折扣</button>'
        '<button type="button" class="btn sm" data-bdg-mode="probe" aria-pressed="false">真伪验真</button>'
        '</div>'
        '<div class="bdg-fmts" role="group" aria-label="选择嵌入代码格式">'
        '<button type="button" class="btn sm primary" data-bdg-fmt="md" aria-pressed="true">Markdown</button>'
        '<button type="button" class="btn sm" data-bdg-fmt="html" aria-pressed="false">HTML</button>'
        '</div>'
        '</div>'
        '<div class="bdg-preview">'
        f'<img class="bdg-img" data-bdg-img src="/api/badge/{_q(dom, safe="")}.svg?mode=status" alt="{E(dom)} 实时监控徽章" height="22">'
        '<span class="muted">点击上方按钮切换徽章样式，自动实时更新</span>'
        '</div>'
        '<div class="bdg-codebox">'
        f'<pre class="bdg-code" data-bdg-code>{E(md_init)}</pre>'
        '<button type="button" class="btn sm bdg-copy" data-bdg-copy>复制代码</button>'
        '</div>'
        '</div>'
        '</details>'
        f'<script type="application/json" class="crowd-seed">{seed_json}</script>'
        '</section>'
    )


# ---------------------------------------------------------------- 2b. tracked-model price trend card
def _cmp_rows(mine: float | None, peer: float | None, off: float | None, peer_label: str) -> str:
    """Three short horizontal bars: 本站 / 同行均价 / 官方原价 (winsorized at 2x the anchor)."""
    anchor = off or peer or mine
    if not _fin(anchor) or anchor <= 0:
        return '<p class="muted">暂无可比价格</p>'
    axis = anchor * 2
    out = []
    for lbl, v, cls in (("本站", mine, "me"), (peer_label, peer, "peer"), ("官方原价", off, "off")):
        if not _fin(v) or v <= 0:
            continue
        over = v > axis
        wpct = 100.0 if over else max(2.0, 100.0 * v / axis)
        tip = f"{lbl} {money(v)} / 百万 token" + (f" · {C.fmt_official_discount(v / off * 100)}" if (off and lbl != "官方原价") else "")
        tag = (f' <span class="badge danger">高于官网 {v / off:.1f} 倍</span>' if (over and off) else
               (' <span class="badge danger">&gt;2× 同行价</span>' if over else ""))
        out.append(f'<div class="pbar" data-tip="{E(tip)}"><span class="pb-l">{E(lbl)}</span>'
                   f'<span class="pb-track"><i class="pb-fill {cls}" style="width:{wpct:.0f}%"></i></span>'
                   f'<span class="pb-v">{E(money(v))}{tag}</span></div>')
    return '<div class="pbars">' + "".join(out) + "</div>"


def price_trend_card(models: Sequence[dict[str, Any]], tracked_labels: Iterable[str] = ()) -> str:
    """models = [{model, label, points: [(ts, price)], ref: [(ts, price)], ref_label, mine, peer, official, events: [(cls, text)]}]."""
    head = (
        '<div class="dash-h"><div class="hb-head-row"><h3>热门模型历史价格走势</h3>'
        '<span class="ui-tip" tabindex="0" data-tip="阶梯线表示该站价格一直保持到下次调价；虚线为同行参考均价。">? 读图</span>'
        '</div></div>'
    )
    if not models:
        names = "、".join(tracked_labels)
        return (f'<div class="dash-card pt-card">{head}<p class="dash-note">本站暂未上架热门追踪模型'
                f'{("（" + E(names) + "）") if names else ""}，可在下方完整价格表查看全部型号。</p></div>')
    items = []
    for m in models:
        pts = m.get("points") or []
        evs = m.get("events") or []
        ev_html = ("".join(f'<span class="badge {E(c)}">{E(t)}</span>' for c, t in evs[:4]) if evs
                   else '<span class="badge ok">近 30 天暂无调价波动</span>')
        svg = CH.price_step_svg(pts, m.get("ref"), ref_label=m.get("ref_label") or "同行均价") if len(pts) >= MIN_CURVE_POINTS else ""
        if svg:
            pos = [v for _, v in pts if _fin(v) and v > 0]
            first, last = pos[0], pos[-1]
            pct = (last / first - 1) * 100
            moved = "持平" if abs(last - first) < 1e-9 else (f"下降 {-pct:.0f}%" if last < first else f"上涨 {pct:.0f}%")
            if not evs and abs(pct) >= 2:
                cls = "warn" if pct > 0 else "ok"
                ev_html = f'<span class="badge {cls}">时序监测：较期初{"上涨" if pct > 0 else "下降"} {abs(pct):.0f}%</span>'
            body = (f'<div class="chart-box" data-tipbox>{svg}</div>'
                    f'<p class="dash-kpi">近 {len(pts)} 次快照：{E(money(first))} → <b>{E(money(last))}</b>（{E(moved)}）</p>'
                    f'<div class="bd">{ev_html}</div>')
        else:
            body = (_cmp_rows(m.get("mine"), m.get("peer"), m.get("official"), m.get("ref_label") or "同行均价")
                    + f'<div class="bd">{ev_html}</div>'
                    + (f'<p class="dash-note">已记录 {len(pts)} 次快照，满 {MIN_CURVE_POINTS} 次自动展开 30 天阶梯曲线</p>'
                       if len(pts) < MIN_CURVE_POINTS else '<p class="dash-note">该型号近期价格为免费或未公开，暂不画走势曲线</p>'))
        items.append((m["label"], body))
    return f'<div class="dash-card pt-card">{head}{tabs("pt", items, "选择模型")}</div>'


def dashboard(heartbeat_html: str, trend_html: str) -> str:
    return f'<div class="dash-grid" role="group" aria-label="近 30 天动态">{heartbeat_html}{trend_html}</div>'


# ---------------------------------------------------------------- 3. peer comparison
def _bar(pct: float | None, cls: str, text: str, tip: str = "") -> str:
    v = 0.0 if not _fin(pct) else max(0.0, min(100.0, float(pct)))
    tip_attr = f' data-tip="{E(tip)}"' if tip else ""
    return (f'<div class="pk-m"{tip_attr}><span class="pk-track"><i class="{cls}" style="width:{v:.0f}%"></i></span>'
            f'<span class="pk-v">{text}</span></div>')


def peer_pk(rows: Sequence[dict[str, Any]], *, cheaper: dict[str, Any] | None = None, safer: dict[str, Any] | None = None,
            compare_href: str = "/compare/") -> str:
    """rows[0] is this station. Each row: dom, name, grade_html, score, disc, delta, delta_cls, age_txt, age_pct, stab, uptime."""
    if len(rows) < 2:
        return ""
    heads = ('<div class="pk-row pk-head" aria-hidden="true"><span>站点</span><span>综合靠谱分</span><span>价格（约官网几折）</span>'
             '<span>开站时长</span><span>防暗涨 / 在线率</span></div>')
    out = []
    for r in rows:
        me = r.get("me")
        up = r.get("uptime")
        up_txt = f"在线 {up:.0f}%" if _fin(up) else "在线率累积中"
        name = (f'<b>{E(r["name"])}</b><span class="pk-me">本站</span>' if me
                else f'<a href="/site/{E(r["dom"])}/">{E(r["name"])}</a>')
        out.append(
            f'<div class="pk-row{" me" if me else ""}">'
            f'<div class="pk-name">{name}<small>{E(r["dom"])}</small></div>'
            + _bar(r.get("score"), "sc", f'{r.get("grade_html", "")} <b>{r.get("score", 0):.0f}</b>', f'综合靠谱分 {r.get("score", 0):.1f} / 100')
            + f'<div class="pk-m pk-price"><b class="pk-disc">{E(r.get("disc") or "—")}</b>'
            + ("" if me else f'<small class="{E(r.get("delta_cls") or "")}">{E(r.get("delta") or "")}</small>') + '</div>'
            + _bar(r.get("age_pct"), "age", E(r.get("age_txt") or "未知"), "满格 = 开站 3 年以上")
            + _bar(r.get("stab"), "stab", f'防暗涨 {int(r.get("stab") or 0)} · {E(up_txt)}', "防暗涨分 0–100：近 30 天涨价次数越多、幅度越大，分越低")
            + '</div>'
        )
    alts = []
    for kind, a in (("同类更省钱备选", cheaper), ("同类更稳备选", safer)):
        if a:
            alts.append(f'<a class="pk-alt" href="/site/{E(a["dom"])}/"><span class="pk-alt-k">{E(kind)}</span>'
                        f'<b>{E(a["name"])}</b><small>{E(a["why"])}</small></a>')
    return (
        '<section class="peer-pk" aria-labelledby="pk-h">'
        '<div class="pk-hd">'
        '<h3 id="pk-h">同级别同行直接对比 <small>按型号重合度、价位与评分自动匹配</small></h3>'
        f'<a class="btn sm" href="{E(compare_href)}">去对比页深度 PK →</a>'
        '</div>'
        f'<div class="pk-list">{heads}{"".join(out)}</div>'
        + (f'<div class="pk-alts">{"".join(alts)}</div>' if alts else "")
        + '</section>'
    )


# ---------------------------------------------------------------- 4. flagship consumer price bars
def price_bars(rows: Sequence[dict[str, Any]]) -> str:
    """rows = [{label, chat: (mine, peer, official), cache: (mine, peer, official), peer_label}]."""
    if not rows:
        return ""

    def block(key: str) -> str:
        parts = []
        for r in rows:
            mine, peer, off = r.get(key) or (None, None, None)
            if not _fin(mine):
                continue
            badge = ""
            if _fin(off) and off > 0:
                pct = mine / off * 100
                cls = "ok" if pct < 95 else ("" if pct <= 105 else "danger")
                badge = f'<span class="pb-off {cls}">{E(C.fmt_official_discount(pct))}</span>'
            elif mine == 0:
                badge = '<span class="pb-off ok">免费</span>'
            parts.append(f'<div class="pbar-row"><div class="pbar-h"><b>{E(r["label"])}</b>{badge}</div>'
                         f'{_cmp_rows(mine, peer, off, r.get("peer_label") or "同行均价")}'
                         + (f'<small class="muted">{E(r["note"])}</small>' if r.get("note") else "")
                         + '</div>')
        return ('<div class="pb-grid">' + "".join(parts) + '</div>') if parts else '<p class="muted">本站热门模型暂未公开这项价格。</p>'

    chat = block("chat")
    cache = block("cache")
    return (
        '<section class="chart-card price-bars" aria-labelledby="pb-h">'
        '<div class="pb-top-h"><h3 id="pb-h">热门模型一眼比价 <small>本站 vs 同行 vs 官网（¥/1M）</small></h3>'
        '<span class="ui-tip" tabindex="0" data-tip="日常聊天价按输入 3:输出 1 混合核算；缓存价为长对话/编程命中价；条形超过官方 2× 时自动截断标倍数。">? 核算口径</span></div>'
        + tabs("pb", [("日常聊天价", chat), ("长对话缓存价", cache)], "价格类型")
        + '</section>'
    )


# ---------------------------------------------------------------- /stations/ bubble map
BUBBLE_COLS = ["d", "n", "g", "s", "x", "o", "a", "u", "m", "f"]


def bubble_payload(rows: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """rows: dom, name, grade, score, cheaper_pct, off_pct, age_days, uptime, n_models, facets — positional for size."""
    out = []
    for r in rows:
        if r.get("cheaper_pct") is None:
            continue
        out.append([r["dom"], str(r.get("name") or r["dom"])[:24], r.get("grade") or "—", round(float(r.get("score") or 0), 1),
                    round(float(r["cheaper_pct"]), 1), (round(float(r["off_pct"]), 1) if _fin(r.get("off_pct")) else None),
                    (int(r["age_days"]) if _fin(r.get("age_days")) and r["age_days"] >= 0 else None),
                    (int(round(r["uptime"])) if _fin(r.get("uptime")) else None), int(r.get("n_models") or 0), r.get("facets") or ""])
    return {"cols": BUBBLE_COLS, "rows": out}


def bubble_section(payload: dict[str, Any], n_total: int) -> str:
    n = len(payload.get("rows") or [])
    return (
        '<section class="bubble-card" aria-label="省钱 vs 靠谱 分布图">'
        '<div class="bubble-wrap" id="bubble-wrap">'
        '<svg id="bubble-chart" class="bubble" role="img" tabindex="0" viewBox="0 0 800 460" '
        f'aria-label="{n} 家有统一比价基线的站点：横轴是比全网多少同行便宜，纵轴是综合靠谱分。聚焦后用方向键浏览，回车打开站点"></svg>'
        '<div class="bb-card" id="bb-card" role="status" aria-live="polite" hidden></div></div>'
        f'<p class="muted bb-legend">横轴：比全网多少比例的同行便宜，越靠右越省钱；纵轴：综合靠谱分，越高越靠谱；点越大，卖的型号越多。'
        f'共画出 {n} 家，另有 {max(0, n_total - n)} 家没有统一比价基线未画入。点一下圆点可打开站点档案。</p>'
        f'<noscript><p class="muted">分布图需要启用 JavaScript，下方排行表不受影响。</p></noscript>'
        f'<script type="application/json" id="bubble-data">{inline_json(payload)}</script>'
        '</section>'
    )
