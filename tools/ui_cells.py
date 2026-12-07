"""Canonical SSR table cell primitives shared across all site pages.

Every station-entity table (`/`, `/stations/`, `/model/`, `/trial/`, `/trust/`, `/scenes/`, `/site/`)
uses these 6 primitives so visual semantics, honest null fallbacks, and interactive hooks
(`ⓘ`, pricing simulator, heartbeat health, live KV reviews, Key test terminal, compare basket, Vault)
are 100% uniform site-wide.
"""
from __future__ import annotations

import html
from typing import Any, Callable


def E(s: Any) -> str:
    return html.escape("" if s is None else str(s), quote=True)


def render_hb_strip(hb: str) -> str:
    """Render 12-segment heartbeat bar (o=L2 ok, s=L2 slow, x=L2 fail, l=L0 ok, e=L0 err, .=no data)."""
    cls_map = {"o": "o", "s": "s", "x": "x", "l": "l", "e": "e"}
    s = (hb or "." * 12)[-12:].rjust(12, ".")
    return '<div class="mkt-hb-strip" aria-hidden="true">' + "".join(
        f'<i class="mkt-hb-b {cls_map.get(ch, "n")}"></i>' for ch in s
    ) + "</div>"


def render_fp_svg(d7: list[int] | tuple[int, ...]) -> str:
    """Render 7-dimension reputation micro-bars SVG."""
    bars = []
    vals = list(d7 or [])
    for idx in range(7):
        v = int(vals[idx]) if idx < len(vals) else 50
        h = max(2, int(round(max(0, min(100, v)) / 100.0 * 16)))
        col = "#22c55e" if v >= 90 else ("#3662e3" if v >= 60 else "#f59e0b")
        bars.append(f'<rect x="{idx * 6 + 1}" y="{17 - h}" width="4.5" height="{h}" rx="1.2" fill="{col}"/>')
    return '<svg class="mkt-fp" viewBox="0 0 44 18" aria-hidden="true">' + "".join(bars) + "</svg>"


def fmt_age_short(age_days: float | int | None) -> str:
    if not isinstance(age_days, (int, float)) or age_days < 0:
        return "—"
    if age_days >= 365:
        return f"{age_days / 365:.1f}年"
    return f"{max(1, round(age_days / 30))}个月"


def _monogram_html(dom: str, name: str, grade: str | None = None) -> str:
    """Clean 2-char tinted monogram avatar giving every station row a crisp focal anchor."""
    raw = str(name or dom).strip()
    ch = ""
    for c in raw:
        if c.isalnum() or "\u4e00" <= c <= "\u9fff":
            ch = c.upper()
            break
    if not ch:
        ch = (str(dom or "R")[0]).upper()
    hue_cls = {
        "S": "av-s",
        "A": "av-a",
        "B": "av-b",
        "C": "av-c",
        "D": "av-d",
    }.get(str(grade or "").upper(), "av-b")
    return f'<span class="mkt-av {hue_cls}" aria-hidden="true">{E(ch)}</span>'


def station_cell(
    dom: str,
    name: str,
    *,
    grade: str | None = None,
    score: float | None = None,
    vl: str = "L0",
    n_groups: int | None = None,
    has_cav: bool = False,
    sub_extra: str = "",
    include_score: bool = False,
    include_rev: bool = True,
    include_pop: bool = True,
    td_attrs: str = "",
) -> str:
    """Canonical 4-Tier StationCell: monogram avatar + prominent 15.5px station name + quiet subtitle metadata."""
    nm = str(name or dom)
    av_html = _monogram_html(dom, nm, grade)
    sc_pill = ""
    if include_score and grade is not None and score is not None:
        sc_cls = "ok" if score >= 70 else ("warn" if score >= 55 else "bad")
        sc_pill = f'<span class="mkt-tag mkt-sc-pill {sc_cls}">{E(grade)} {score:.1f}</span>'
    if vl == "L2+":
        v_tag = '<span class="mkt-sub-tag ok">L2实测</span>'
    elif vl == "L2!":
        v_tag = '<span class="mkt-sub-tag bad">L2预警</span>'
    else:
        v_tag = '<span class="mkt-sub-tag">L0</span>'
    rev_btn = (
        f'<button type="button" class="mkt-rev-btn" data-mkt-open="rev" data-dom="{E(dom)}" '
        f'data-rev-dom="{E(dom)}" title="查看或发布用户实测评价">💬</button>'
    ) if include_rev else ""
    pop_btn = (
        f'<button type="button" class="mkt-ibtn" data-mkt-open="pop" data-dom="{E(dom)}" '
        f'title="快览站点详情与分组" aria-label="快览 {E(nm)}">i</button>'
    ) if include_pop else ""
    grp_part = f" · {int(n_groups)}组" if n_groups is not None else ""
    cav_part = ' <span class="mkt-sub-warn">⚠特惠</span>' if has_cav else ""
    return (
        f'<td class="st"{td_attrs} data-v="{E(dom)}">'
        f'<div class="mkt-st-cell">{av_html}<div class="mkt-st-meta">'
        f'<div class="mkt-st-top"><a class="mkt-st-name" href="/site/{E(dom)}/">{E(nm)}</a>'
        f'{sc_pill}{rev_btn}{pop_btn}</div>'
        f'<div class="mkt-st-sub"><span class="mono">{E(dom)}</span>{grp_part} · {v_tag}{cav_part}{sub_extra}</div>'
        f'</div></div></td>'
    )


def score_cell(
    dom: str,
    score_total: float,
    d7: list[int] | tuple[int, ...],
    *,
    grade_badge_html: str,
    title: str = "",
) -> str:
    """Canonical ScoreCell: grade badge + numeric score + 7-dim micro-bars."""
    t_attr = f' title="{E(title)}"' if title else ""
    return (
        f'<td class="sc" data-v="{score_total:.1f}"{t_attr}>'
        f'<div class="mkt-hb-cell" data-mkt-open="health" data-dom="{E(dom)}" role="button" tabindex="0">'
        f'<div class="mkt-hb-top">{grade_badge_html} <b>{score_total:.1f}</b></div>'
        f'{render_fp_svg(d7)}</div></td>'
    )


def health_cell(
    dom: str,
    hb: str,
    *,
    up_pct: float | None = None,
    up7: float | None = None,
    ms: int | None = None,
    is_l2: bool = False,
) -> str:
    """Canonical HealthCell: honest uptime % (NEVER fabricates 100% when data is missing) + 12-seg heartbeat."""
    pct = up7 if up7 is not None else (round(up_pct, 0) if up_pct is not None else None)
    pct_txt = f"{pct:g}%" if pct is not None else "—"
    if is_l2:
        lbl = f"L2 {ms / 1000:.1f}s" if isinstance(ms, (int, float)) and ms > 0 else "L2 盲测"
    elif isinstance(ms, (int, float)) and ms > 0:
        lbl = f"{int(round(ms))}ms"
    elif pct is not None:
        lbl = "L0 巡检"
    else:
        lbl = "累积中"
    sort_v = f"{pct:.1f}" if pct is not None else "na"
    return (
        f'<td data-v="{sort_v}"><div class="mkt-hb-cell" data-mkt-open="health" data-dom="{E(dom)}" '
        f'role="button" tabindex="0" title="点击查看心跳柱图与 7 维拆解">'
        f'<div class="mkt-hb-top"><span class="hb-num">{E(pct_txt)}</span><span class="hb-lbl">{E(lbl)}</span></div>'
        f'{render_hb_strip(hb)}</div></td>'
    )


def scale_age_cell(
    age_days: float | int | None,
    tr_rank: int | None,
    format_traffic_short: Callable[[int | None], str],
) -> str:
    """Canonical ScaleAgeCell: primary bold text is domain age (matches `data-v` sort key!), sub-pill is traffic rank."""
    age_v = str(int(age_days)) if isinstance(age_days, (int, float)) and age_days >= 0 else "na"
    age_s = fmt_age_short(age_days)
    age_cls = "" if age_v != "na" else " mute"
    if tr_rank:
        sub = f'<span class="mkt-ksub" style="color:var(--accent);font-weight:600">{E(format_traffic_short(tr_rank))}</span>'
    else:
        sub = '<span class="mkt-ksub">未上榜</span>'
    return (
        f'<td class="n col-spd" data-v="{age_v}">'
        f'<span class="mkt-ul{age_cls}">{E(age_s)}</span>{sub}</td>'
    )


def action_cell(
    dom: str,
    name: str,
    *,
    show_term: bool = True,
    show_cmp: bool = True,
    show_setup: bool = True,
    show_vault: bool = True,
    show_pin: bool = False,
    show_browse: bool = True,
    cmp_checkbox: bool = False,
    td_cls: str = "",
) -> str:
    """Canonical ActionCell: In-page Mini-Browser, Key test terminal, unified Compare basket, setup config, Vault."""
    nm = str(name or dom)[:24]
    parts: list[str] = []
    if show_browse:
        parts.append(
            f'<button type="button" class="mkt-abtn brw" data-mini-browse="{E(dom)}" data-mini-name="{E(nm)}" '
            f'title="站内小窗打开此站登录并记录监控数据">开窗</button>'
        )
    if show_term:
        parts.append(f'<button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="{E(dom)}">测Key</button>')
    if show_cmp:
        if cmp_checkbox:
            parts.append(
                f'<label class="st-cmp-lbl" title="加入全站对比篮">'
                f'<input type="checkbox" data-cmp="{E(dom)}" data-name="{E(nm)}" aria-label="加入对比：{E(nm)}">对比</label>'
            )
        else:
            parts.append(f'<button type="button" class="mkt-abtn" data-mkt-cmp="{E(dom)}">+对比</button>')
    if show_pin:
        parts.append(f'<button type="button" class="mkt-abtn" data-mkt-pin="{E(dom)}" title="固定置顶">☆</button>')
    if show_setup:
        parts.append(f'<button type="button" class="mkt-abtn" data-mkt-open="setup" data-dom="{E(dom)}">接入</button>')
    if show_vault:
        parts.append(
            f'<button type="button" class="mkt-abtn" data-vault-add="{E(dom)}" data-vault-name="{E(nm)}" '
            f'title="存进本地加密实战舱（密码本 + 监控记录）">🔑</button>'
        )
    cls_attr = f' class="{E(td_cls)}"' if td_cls else ""
    return f'<td{cls_attr}><div class="mkt-acts">{"".join(parts)}</div></td>'
