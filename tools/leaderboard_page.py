"""Dedicated `/leaderboard/` hub page — authoritative AI model rankings & market share
side-by-side with live relay CNY pricing (zero dependencies, pure HTML/CSS).
"""
from __future__ import annotations

from html import escape
from typing import Any

import dashboard as DB
import model_benchmarks as MB


def _e(s: Any) -> str:
    return escape(str(s), quote=True)


def _resolve_mp(key: str, model_pages: dict[str, Any]) -> tuple[str | None, dict[str, Any] | None]:
    if key in model_pages:
        return key, model_pages[key]
    for cand in MB.lookup_candidates(key):
        if cand in model_pages:
            return cand, model_pages[cand]
    return None, None


def _relay_price_cell(mp: dict[str, Any] | None, money_fn) -> tuple[float, str, int]:
    if not mp:
        return (9e9, '<span class="muted">暂无中转报价</span>', 0)
    c = mp.get("cheap") or mp.get("rec")
    n = int(mp.get("n") or 0)
    if c is None:
        return (9e9, '<span class="muted">—</span>', n)
    if c.kind == "token" and c.input_cny is not None:
        return (float(c.input_cny), f"{money_fn(c.input_cny)} / {money_fn(c.output_cny)}", n)
    if c.call_cny is not None:
        return (float(c.call_cny), f"{money_fn(c.call_cny)}/次", n)
    return (9e9, '<span class="muted">—</span>', n)


def _bar_list_card(
    title: str,
    subtitle: str,
    rows: list[dict[str, Any]],
    val_key: str,
    model_pages: dict[str, Any],
    money_fn,
    *,
    unit: str = "",
    prefix: str = "",
    tone: str = "aa",
    limit: int = 15,
    extra_fn=None,
) -> str:
    if not rows:
        return ""
    sliced = rows[:limit]
    max_v = max((float(r.get(val_key) or 0) for r in sliced), default=1.0) or 1.0
    lis: list[str] = []
    for r in sliced:
        v = float(r.get(val_key) or 0)
        pct = max(6.0, min(100.0, (v / max_v) * 100.0))
        key = str(r.get("key") or "")
        disp = str(r.get("display") or key)
        _, mp = _resolve_mp(key, model_pages)
        name_html = f'<a href="/model/{_e(mp["slug"])}/">{_e(disp)}</a>' if mp else f'<span>{_e(disp)}</span>'
        meta_bits: list[str] = []
        if extra_fn:
            ex = extra_fn(r)
            if ex:
                meta_bits.append(ex)
        if mp:
            _, ptxt, n_st = _relay_price_cell(mp, money_fn)
            if "暂无" not in ptxt and "—" not in ptxt:
                meta_bits.append(f"中转 {ptxt} · {n_st} 站")
        meta_html = f'<div class="lb-sub">{" · ".join(_e(b) for b in meta_bits)}</div>' if meta_bits else ""
        val_s = f"{prefix}{v:.1f}{unit}" if unit in ("%", " tok/s") else f"{prefix}{v:.1f}{unit}"
        lis.append(
            f'<li><div class="ms-lb-row"><span class="ms-lb-rk">#{r.get("rank", "")}</span>'
            f'<span class="ms-lb-name">{name_html}</span>'
            f'<b class="ms-lb-val">{_e(val_s)}</b></div>'
            f'<div class="ms-lb-track {tone}"><i style="--w:{pct:.1f}%"></i></div>'
            f'{meta_html}</li>'
        )
    return (
        '<div class="ms-lb-card">'
        f'<div class="ms-lb-head"><h3>{_e(title)}</h3><small>{_e(subtitle)}</small></div>'
        f'<ol class="ms-lb-list">{"".join(lis)}</ol>'
        '</div>'
    )


def build_leaderboard(
    site,
    benchmarks_doc: dict[str, Any] | None,
    model_pages: dict[str, Any],
    cfg: dict[str, Any],
    helpers: dict[str, Any],
) -> None:
    """Build `/leaderboard/` — 6-source authoritative model rankings & market share hub."""
    doc = benchmarks_doc if isinstance(benchmarks_doc, dict) else {}
    lbs = doc.get("leaderboards") if isinstance(doc.get("leaderboards"), dict) else {}
    ms_doc = doc.get("market_share") if isinstance(doc.get("market_share"), dict) else {}
    counts = doc.get("counts") if isinstance(doc.get("counts"), dict) else {}
    models_map = doc.get("models") if isinstance(doc.get("models"), dict) else {}
    upd = str(doc.get("updated_at") or "")[:10]
    money_fn = helpers["money"]

    # 1. Artificial Analysis Top 30 full comparison table with live relay CNY price
    aa_rows_html: list[str] = []
    matched_aa = 0
    for r in lbs.get("aa_top") or []:
        key = str(r.get("key") or "")
        disp = str(r.get("display") or key)
        _, mp = _resolve_mp(key, model_pages)
        if mp:
            matched_aa += 1
        ent = models_map.get(key) if isinstance(models_map.get(key), dict) else {}
        orr = ent.get("openrouter") if isinstance(ent.get("openrouter"), dict) else {}
        sc = float(r.get("score") or 0)
        var = f' <small class="muted">({_e(r["variant"])})</small>' if r.get("variant") else ""
        ow = ' <span class="badge ok">开源</span>' if r.get("open_weights") else ""
        name_cell = f'<a href="/model/{_e(mp["slug"])}/"><b>{_e(disp)}</b></a>{var}{ow}' if mp else f'<b>{_e(disp)}</b>{var}{ow}'
        creator = str(r.get("creator") or ent.get("creator") or "—")
        coding = r.get("coding")
        hle = r.get("hle")
        spend_sh = orr.get("spend_share_min_pct")
        p_sort, p_html, n_st = _relay_price_cell(mp, money_fn)
        aa_rows_html.append(
            "<tr>"
            f'<td class="n" data-v="{int(r.get("rank") or 999)}">{r.get("rank", "")}</td>'
            f'<td class="mn" data-v="{_e(disp)}">{name_cell}</td>'
            f'<td class="st" data-v="{_e(creator)}">{_e(creator)}</td>'
            f'<td class="n" data-v="{sc:.2f}"><div class="lb-sc"><b>{sc:.1f}</b>'
            f'<span class="ms-lb-track aa"><i style="--w:{min(100.0, max(4.0, sc)):.1f}%"></i></span></div></td>'
            f'<td class="n" data-v="{coding if coding is not None else -1}">{f"{coding:.1f}%" if coding is not None else "—"}</td>'
            f'<td class="n" data-v="{hle if hle is not None else -1}">{f"{hle:.1f}%" if hle is not None else "—"}</td>'
            f'<td class="n" data-v="{spend_sh if spend_sh is not None else -1}">{f"≥{spend_sh:.2f}%" if spend_sh is not None else "—"}</td>'
            f'<td class="n" data-v="{p_sort:.4f}">{p_html}</td>'
            f'<td class="n" data-v="{n_st}">{n_st if n_st else "—"}</td>'
            "</tr>"
        )

    aa_table = (
        '<div class="tbl-wrap"><table class="qt sortable"><thead><tr>'
        '<th data-type="n"><button type="button">#</button></th>'
        '<th data-type="s"><button type="button">模型</button></th>'
        '<th data-type="s"><button type="button">厂商</button></th>'
        '<th data-type="n" data-first="desc" aria-sort="descending"><button type="button">AA 智力指数</button></th>'
        '<th data-type="n" data-first="desc"><button type="button">代码 FrontierCode</button></th>'
        '<th data-type="n" data-first="desc"><button type="button">高难 HLE</button></th>'
        '<th data-type="n" data-first="desc"><button type="button">OpenRouter 消费占比</button></th>'
        '<th data-type="n"><button type="button">全网常规最低价（每百万）</button></th>'
        '<th data-type="n" data-first="desc"><button type="button">站点数</button></th>'
        f'</tr></thead><tbody>{"".join(aa_rows_html)}</tbody></table></div>'
    ) if aa_rows_html else '<p class="muted">暂未拉取到 Artificial Analysis 数据。</p>'

    # 2. Provider market share & macro categories + top apps
    def _simple_bar_card(title: str, sub: str, rows: list[dict[str, Any]], label_k: str, val_k: str, unit: str, prefix: str, tone: str) -> str:
        if not rows:
            return ""
        top_v = max((float(x.get(val_k) or 0) for x in rows[:8]), default=1.0) or 1.0
        lis = "".join(
            f'<li><span class="ms-pv-n">{_e(x[label_k])}</span>'
            f'<span class="ms-lb-track {tone}"><i style="--w:{max(8.0, min(100.0, float(x[val_k]) / top_v * 100.0)):.1f}%"></i></span>'
            f'<b class="ms-pv-v">{_e(prefix)}{float(x[val_k]):.1f}{_e(unit)}</b></li>'
            for x in rows[:8]
        )
        return f'<div class="ms-pv-card"><h3>{_e(title)}</h3><p class="lb-card-sub">{_e(sub)}</p><ul class="ms-pv-list">{lis}</ul></div>'

    prov_grid = (
        '<div class="ms-pv-grid">'
        + _simple_bar_card("AI 厂商 · 开发者消费市占（谁最吸金）", "OpenRouter 近 30 天跨 40 场景 Top 10 消费汇总下界", ms_doc.get("providers_spend") or [], "label", "share_pct", "%", "≥", "share")
        + _simple_bar_card("AI 厂商 · 全网 Token 用量市占（谁用量最大）", "OpenRouter 近 30 天跨 40 场景 Top 10 Token 汇总下界", ms_doc.get("providers_tokens") or [], "label", "share_pct", "%", "≥", "vol")
        + "</div>"
    )

    model_share_grid = (
        '<div class="lb-two">'
        + _bar_list_card("单模型 · 30 天开发者消费市占 Top 15", "OpenRouter 真实付费流向（越靠前说明付费粘性越强）", lbs.get("or_spend_top") or [], "share_pct", model_pages, money_fn, unit="%", prefix="≥", tone="share", limit=15)
        + _bar_list_card("单模型 · 30 天全网 Token 用量市占 Top 15", "OpenRouter 真实调用总量（性价比与高并发主力）", lbs.get("or_token_top") or [], "share_pct", model_pages, money_fn, unit="%", prefix="≥", tone="vol", limit=15)
        + "</div>"
    )

    apps_rows = ms_doc.get("top_apps") or []
    apps_card = ""
    if apps_rows:
        top_t = max((float(a.get("tokens_t") or 0) for a in apps_rows[:8]), default=1.0) or 1.0
        alis = "".join(
            f'<li><span class="ms-pv-n">#{a["rank"]} {_e(a["name"])}</span>'
            f'<span class="ms-lb-track aa"><i style="--w:{max(8.0, min(100.0, float(a["tokens_t"]) / top_t * 100.0)):.1f}%"></i></span>'
            f'<b class="ms-pv-v">{float(a["tokens_t"]):.1f}T</b></li>'
            for a in apps_rows[:8]
        )
        apps_card = (
            '<div class="ms-pv-card">'
            '<h3>OpenRouter 本周热门 AI 应用消耗榜</h3>'
            '<p class="lb-card-sub">真实 API Token 消耗流向（单位：万亿 Tokens / 周）</p>'
            f'<ul class="ms-pv-list">{alis}</ul></div>'
        )

    macro_grid = (
        '<div class="ms-pv-grid">'
        + _simple_bar_card("全球 API 调用去向 · 8 大场景消费占比", "编程与软件工程占近 4 成消费、近 5 成 Token 消耗", ms_doc.get("categories_spend") or [], "label", "share_pct", "%", "", "aa")
        + apps_card
        + "</div>"
    )

    # 3. Open-weights & Production Speed
    open_speed_grid = (
        '<div class="lb-two">'
        + _bar_list_card(
            "开源模型综合实力榜（Open Weights Top 15）",
            "Artificial Analysis Intelligence Index · 可私有部署或低价推理集群承载",
            lbs.get("aa_open_top") or [], "score", model_pages, money_fn, tone="aa", limit=15,
            extra_fn=lambda r: f'总榜 #{r["aa_rank"]}' + (f' · {r["creator"]}' if r.get("creator") else ""),
        )
        + _bar_list_card(
            "OpenRouter 生产实测速度榜（Top 15）",
            "仅统计样本 ≥ 50 万次请求的主流型号中位输出吞吐",
            lbs.get("or_speed_top") or [], "tps", model_pages, money_fn, unit=" tok/s", tone="share", limit=15,
            extra_fn=lambda r: f'首字 {r["latency_ms"]}ms' if r.get("latency_ms") else "",
        )
        + "</div>"
    )

    # 4. SWE-bench Verified & Aider Polyglot
    coding_grid = (
        '<div class="lb-two">'
        + _bar_list_card(
            "SWE-bench Verified 真实仓库修 Bug 榜（Top 15）",
            "仅纳入明确标注单模型的提交，剔除多模型混合组合",
            lbs.get("swebench_top") or [], "resolved", model_pages, money_fn, unit="%", tone="aa", limit=15,
            extra_fn=lambda r: f'提交日期 {r["date"]}' if r.get("date") else "",
        )
        + _bar_list_card(
            "Aider Polyglot 多语言编程编辑榜（Top 15）",
            "仅统计单模型独立改代码通过率（pass_rate_2）",
            lbs.get("aider_top") or [], "pass_rate", model_pages, money_fn, unit="%", tone="share", limit=15,
            extra_fn=lambda r: " · ".join(x for x in (r.get("variant"), r.get("date")) if x),
        )
        + "</div>"
    )

    kpis = (
        '<div class="kpis">'
        f'<div><b>{int(counts.get("total_models") or 0)}</b><span>跨榜收录模型数</span></div>'
        f'<div><b>{int(counts.get("aa_scored") or 0)}</b><span>AA 综合上榜（开源 {int(counts.get("aa_open_weights") or 0)}）</span></div>'
        f'<div><b>{int(counts.get("or_spend_ranked") or 0)}</b><span>OpenRouter 市占上榜</span></div>'
        f'<div><b>{_e(upd or "—")}</b><span>最近自动同步</span></div>'
        "</div>"
    )

    body = f"""
<section class="hero sm">
  <p class="eyebrow">6 大公开权威数据源 · 自动同步 · 同表附中转最低实价</p>
  <h1>AI 大模型权威排行榜与市场占有率</h1>
  <p class="lead">聚合 Artificial Analysis 综合实力榜、OpenRouter 真实开发者消费与 Token 市占率、开源权重榜、生产实测速度榜，以及 SWE-bench Verified / Aider Polyglot 编程实测，点击模型名直达全网中转站比价。</p>
  <div class="chips">
    <a class="chip" href="#sec-aa">综合实力 Top 30</a>
    <a class="chip" href="#sec-market">OpenRouter 市场占有率</a>
    <a class="chip" href="#sec-open">开源实力 &amp; 实测速度</a>
    <a class="chip" href="#sec-coding">SWE-bench &amp; Aider 编程榜</a>
    <a class="chip" href="/models/">浏览全部 {len(model_pages)} 个模型 →</a>
  </div>
  {kpis}
</section>
<section class="sec-block">
  {DB.section_head("01", "Artificial Analysis 综合实力榜 Top 30（附中转实价）", f"按 Intelligence Index 排序，同表对照全网常规中转最低价（已匹配 {matched_aa}/30 款在线报价）；点表头可按价格或代码分重排", "sec-aa")}
  {aa_table}
</section>
<section class="sec-block">
  {DB.section_head("02", "OpenRouter 开发者市场占有率看板", "近 30 天真实 API 消费流向与 Token 消耗规模对比：看清哪些模型最吸金、哪些模型用量最大", "sec-market")}
  {prov_grid}
  {model_share_grid}
  {macro_grid}
</section>
<section class="sec-block">
  {DB.section_head("03", "开源模型实力榜 & 生产实测速度榜", "左侧看开源权重最高战力（适合低价集群与国产替代），右侧看真实百万级请求下的 P50 生成速度", "sec-open")}
  {open_speed_grid}
</section>
<section class="sec-block">
  {DB.section_head("04", "编程工程专项权威榜（SWE-bench & Aider）", "检验模型在真实多文件代码仓库修 Bug 与多语言改写中的工程落地能力", "sec-coding")}
  {coding_grid}
</section>
<section class="note">
  <h2>数据来源与口径说明</h2>
  <ul>
    <li><b>Artificial Analysis LLM Leaderboard</b>（<a href="https://artificialanalysis.ai/leaderboards/models" target="_blank" rel="noopener noreferrer">官方榜单</a>）：综合智力指数（Intelligence Index 0–100）、代码 FrontierCode、高难 HLE、知识准确度与开源权重标记；同一型号含多个推理档位时取最高已评测档位并括号注明。</li>
    <li><b>OpenRouter Rankings</b>（<a href="https://openrouter.ai/rankings" target="_blank" rel="noopener noreferrer">官方统计</a>）：30 天消费市占率与 Token 用量市占率汇总自平台公开的 40 个垂直任务 Top 10 占比（未进单任务前 10 的尾量未计入，故标注 <code>≥</code> 下界）；实测速度取生产节点中位吞吐与首字延迟。</li>
    <li><b>SWE-bench Verified</b>（<a href="https://www.swebench.com/" target="_blank" rel="noopener noreferrer">官方项目</a>）与 <b>Aider Polyglot</b>（<a href="https://aider.chat/docs/leaderboards/" target="_blank" rel="noopener noreferrer">官方榜单</a>）：严格过滤掉双模型/多模型混合代理提交，仅保留明确单模型成绩；另同步 <a href="https://livebench.ai/" target="_blank" rel="noopener noreferrer">LiveBench</a> 与 Vals AI Index 展示于对应模型详情页。</li>
  </ul>
</section>"""

    site.page(
        "/leaderboard/",
        "AI 大模型权威排行榜与市场占有率（Artificial Analysis / OpenRouter / SWE-bench）",
        "汇总 Artificial Analysis 综合实力榜、OpenRouter 全球开发者消费与 Token 市占率、开源模型榜、实测速度榜与 SWE-bench / Aider 编程榜，同表对照全网中转 API 人民币最低价。",
        body,
        crumbs=[("模型", "/models/"), ("权威榜单", "/leaderboard/")],
        priority=0.85,
    )
