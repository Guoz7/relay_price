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
                 chips: Iterable[tuple[str, str]], cap_note: str = "", tags: Iterable[dict[str, str]] = ()) -> str:
    """Single focal verdict: grade + score on the left; price headline, dot-led verdict points and a restrained tag line on the right.

    At most VD_TAG_LIMIT practical tags stay visible; the rest fold into a `+N` disclosure so the hero never turns into a pill wall.
    """
    tag_list = [t for t in tags or () if t.get("label")]
    shown, extra = tag_list[:VD_TAG_LIMIT], tag_list[VD_TAG_LIMIT:]
    points = ([f'<li class="vp ok">{E(t)}</li>' for t in greens]
              + [f'<li class="vp {E(cls)}">{E(t)}</li>' for t, cls in warns])
    more = (f'<details class="vd-more"><summary>+{len(extra)} 个</summary><div class="vd-more-in">{tag_pills(extra)}</div></details>'
            if extra else "")
    apps = '<span class="sep" aria-hidden="true">·</span>'.join(
        f'<span class="app-name" data-tip="{E(tip)}" tabindex="0">{E(lbl)}</span>' for lbl, tip in chips)
    return (
        '<section class="verdict" aria-label="体检结论">'
        f'<div class="vd-main">{grade_html}<b class="vd-score">{score:.0f}</b><span class="vd-sub">综合靠谱分</span>'
        + (f'<small class="vd-cap">{E(cap_note)}</small>' if cap_note else "") + '</div>'
        '<div class="vd-body">'
        f'<p class="vd-price">{E(headline)}</p>'
        + (f'<ul class="vd-points">{"".join(points)}</ul>' if points else "")
        + (f'<div class="vd-ptags"><span class="vd-k">实用标签</span>{tag_pills(shown)}{more}</div>' if shown else "")
        + (f'<p class="vd-apps"><span class="vd-k">能直接用在</span>{apps}</p>' if apps else
           '<p class="vd-apps"><span class="vd-k">站点未声明支持的接口类型，接入前请先看站点文档</span></p>')
        + '</div></section>'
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
                      f'<button type="button" class="btn sm primary" data-copy="su-c{i}" data-done="已复制 ✓">复制配置</button>{warn}'))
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


# ---------------------------------------------------------------- 2a. heartbeat & response card
def heartbeat_card(series: Sequence[Sequence[Any]]) -> str:
    checks = [(p[0], p[1], p[2]) for p in series if len(p) > 2 and p[1] in (0, 1)]
    n = len(checks)
    head = ('<div class="dash-h"><h3>站点在线心跳与接口响应</h3>'
            '<p class="muted">站内每 6 小时自动巡检公开接口（反映站点是否常打不开，不等同于模型回复速度）</p></div>')
    if not n:
        return (f'<div class="dash-card hb-card">{head}<p class="dash-note">还没有巡检记录，下一次定时巡检后会自动出现。</p></div>')
    n_ok = sum(1 for c in checks if c[1] == 1)
    ms = [float(c[2]) for c in checks if c[1] == 1 and _fin(c[2])]
    speed = ""
    if ms:
        p90 = CH.quantile(ms, .9) or max(ms)
        speed = f" · 平时中位 {statistics.median(ms):.0f}ms · 偏慢时 {p90:.0f}ms"
    summary = f'<p class="dash-kpi"><b>{n_ok / n:.0%}</b> 在线（{n_ok}/{n} 次巡检）{E(speed)}</p>'
    if n < MIN_CURVE_POINTS:
        pills = "".join(
            f'<span class="pulse {"ok" if ok == 1 else "bad"}" tabindex="0" data-tip="{E(CH.ts_label(ts) + (" · 在线" if ok == 1 else " · 打不开") + (f" · 响应 {int(m)}ms" if (ok == 1 and _fin(m)) else ""))}">'
            f'{E(CH.ts_label(ts))} {"在线" if ok == 1 else "打不开"}</span>'
            for ts, ok, m in checks[-8:]
        )
        return (f'<div class="dash-card hb-card">{head}{summary}<div class="pulse-strip">{pills}</div>'
                f'<p class="dash-note">已连续记录 {n} 次巡检，正随每 6 小时定时巡检自动累积 30 天曲线</p></div>')
    return (f'<div class="dash-card hb-card">{head}{summary}'
            f'<div class="chart-box" data-tipbox>{CH.heartbeat_svg(checks)}</div>'
            f'<div class="chart-box" data-tipbox>{CH.latency_sparkline_svg(checks)}</div>'
            '<p class="dash-note">绿色 = 在线，红色 = 打不开；把鼠标放在色条上可看具体时间和响应毫秒数。</p></div>')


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
    head = ('<div class="dash-h"><h3>热门模型历史价格走势</h3>'
            '<p class="muted">阶梯线表示价格一直保持到下一次调整；虚线是同行价格参考</p></div>')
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
        '<section class="peer-pk" aria-labelledby="pk-h"><h3 id="pk-h">同级别同行直接对比 <small>帮你看清这家在同行里的位置</small></h3>'
        '<p class="muted">按“卖的型号重合度、价格水平、靠谱分”自动挑出 4–5 家相近的站，同一品牌的镜像站只保留一家。</p>'
        f'<div class="pk-list">{heads}{"".join(out)}</div>'
        + (f'<div class="pk-alts">{"".join(alts)}</div>' if alts else "")
        + f'<p><a class="btn sm primary" href="{E(compare_href)}">去对比页深度 PK →</a></p></section>'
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
        return ("".join(parts) or '<p class="muted">本站热门模型暂未公开这项价格。</p>')

    chat = block("chat")
    cache = block("cache")
    return (
        '<section class="chart-card price-bars" aria-labelledby="pb-h"><h3 id="pb-h">热门模型一眼比价 <small>本站价 vs 同行均价 vs 官方原价（¥ / 百万 token）</small></h3>'
        + tabs("pb", [("日常聊天价", chat), ("长对话缓存价", cache)], "价格类型")
        + '<p class="muted">日常聊天价按“输入 3 : 输出 1”混合计算；长对话缓存价是重复内容命中缓存后的价格，写代码、长对话时最省钱。条形超过官方价 2 倍时截断并标出倍数。</p></section>'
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
