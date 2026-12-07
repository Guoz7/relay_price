"""Dedicated `/leaderboard/` hub — High-Density Unified Comparison Table + Progressive Disclosure.

Consolidates all 6 authoritative sources (Artificial Analysis, OpenRouter Rankings,
Vals AI Index, SWE-bench Verified, Aider Polyglot, LiveBench) into ONE sortable,
filterable, view-switching master table with expandable `.sub` detail rows,
followed by 3 native `<details>` folded drawers for secondary market-share tables.
"""
from __future__ import annotations

from html import escape
from typing import Any

import model_benchmarks as MB


def _e(s: Any) -> str:
    return escape(str(s), quote=True)


def _infer_creator(key: str, raw: str = "") -> str:
    if raw and raw.strip():
        return raw.strip()
    k = (key or "").lower()
    rules = (
        (("claude", "fable"), "Anthropic"),
        (("gpt-", "gpt_", "o1", "o3", "o4", "chatgpt", "codex"), "OpenAI"),
        (("gemini", "gemma"), "Google"),
        (("deepseek",), "DeepSeek"),
        (("kimi", "moonshot"), "Kimi"),
        (("glm-", "chatglm"), "Z AI"),
        (("qwen", "qwq"), "Alibaba"),
        (("hy4", "hunyuan"), "Tencent"),
        (("minimax", "abab"), "MiniMax"),
        (("grok",), "xAI"),
        (("mistral", "codestral", "pixtral", "devstral"), "Mistral"),
        (("llama", "muse-"), "Meta"),
        (("nemotron",), "NVIDIA"),
        (("ernie",), "Baidu"),
        (("doubao", "seed-"), "ByteDance"),
        (("step-",), "StepFun"),
        (("nova-",), "Amazon"),
        (("command-",), "Cohere"),
        (("solar-",), "Upstage"),
    )
    for prefixes, name in rules:
        if any(k.startswith(p) or f"-{p}" in k for p in prefixes):
            return name
    return ""


def _resolve_mp(key: str, model_pages: dict[str, Any]) -> tuple[str | None, dict[str, Any] | None]:
    if key in model_pages:
        return key, model_pages[key]
    for cand in MB.lookup_candidates(key):
        if cand in model_pages:
            return cand, model_pages[cand]
    return None, None


def _relay_price_cell(mp: dict[str, Any] | None, money_fn) -> tuple[str, str, int, bool]:
    if not mp:
        return ("na", '<span class="muted">—</span>', 0, False)
    c = mp.get("cheap") or mp.get("rec")
    n = int(mp.get("n") or 0)
    if c is None:
        return ("na", '<span class="muted">—</span>', n, False)
    if c.kind == "token" and c.input_cny is not None:
        return (f"{float(c.input_cny):.6f}", f'<span class="lb-px">{money_fn(c.input_cny)} / {money_fn(c.output_cny)}</span>', n, True)
    if c.call_cny is not None:
        return (f"{float(c.call_cny):.6f}", f'<span class="lb-px">{money_fn(c.call_cny)}/次</span>', n, True)
    return ("na", '<span class="muted">—</span>', n, False)


def _ibar_cell(val: float | None, txt: str, max_v: float, tone: str, cls: str) -> str:
    if val is None:
        return f'<td class="n {cls}" data-v="na"><span class="muted">—</span></td>'
    pct = max(5.0, min(100.0, (float(val) / max(0.01, max_v)) * 100.0))
    return (
        f'<td class="n {cls}" data-v="{float(val):.4f}">'
        f'<div class="lb-cell-bar"><span>{_e(txt)}</span>'
        f'<span class="lb-mbar {tone}"><i style="--w:{pct:.1f}%"></i></span></div></td>'
    )


def _num_cell(val: float | int | None, txt: str, cls: str) -> str:
    if val is None:
        return f'<td class="n {cls}" data-v="na"><span class="muted">—</span></td>'
    return f'<td class="n {cls}" data-v="{float(val):.4f}">{_e(txt)}</td>'


def _fold_table(title: str, rows: list[dict[str, Any]], label_k: str, val_k: str, prefix: str, unit: str, tone: str) -> str:
    if not rows:
        return ""
    sliced = rows[:10]
    top_v = max((float(r.get(val_k) or 0) for r in sliced), default=1.0) or 1.0
    trs = []
    for i, r in enumerate(sliced, 1):
        v = float(r.get(val_k) or 0)
        pct = max(6.0, min(100.0, (v / top_v) * 100.0))
        trs.append(
            f'<tr><td class="n muted">{i}</td>'
            f'<td class="mn">{_e(r.get(label_k) or "")}</td>'
            f'<td class="lb-bcol"><span class="lb-mbar {tone}"><i style="--w:{pct:.1f}%"></i></span></td>'
            f'<td class="n"><b>{_e(f"{prefix}{v:.1f}{unit}")}</b></td></tr>'
        )
    return (
        '<div class="lb-sub-tbl">'
        f'<h3>{_e(title)}</h3>'
        f'<table class="plain lb-mini"><tbody>{"".join(trs)}</tbody></table>'
        '</div>'
    )


def build_leaderboard(
    site,
    benchmarks_doc: dict[str, Any] | None,
    model_pages: dict[str, Any],
    cfg: dict[str, Any],
    helpers: dict[str, Any],
) -> None:
    """Build `/leaderboard/` — compact unified master comparison table + folded market drawers."""
    doc = benchmarks_doc if isinstance(benchmarks_doc, dict) else {}
    ms_doc = doc.get("market_share") if isinstance(doc.get("market_share"), dict) else {}
    counts = doc.get("counts") if isinstance(doc.get("counts"), dict) else {}
    models_map = doc.get("models") if isinstance(doc.get("models"), dict) else {}
    upd = str(doc.get("updated_at") or "")[:10]
    money_fn = helpers["money"]

    # Collect every ranked/high-signal model from the 6 authoritative sources into one unified row list
    records: list[dict[str, Any]] = []
    creators_seen: set[str] = set()
    for key, ent in models_map.items():
        if not isinstance(ent, dict):
            continue
        aa = ent.get("aa") if isinstance(ent.get("aa"), dict) else {}
        orr = ent.get("openrouter") if isinstance(ent.get("openrouter"), dict) else {}
        vals = ent.get("vals") if isinstance(ent.get("vals"), dict) else {}
        swe = ent.get("swebench_verified") if isinstance(ent.get("swebench_verified"), dict) else {}
        aider = ent.get("aider") if isinstance(ent.get("aider"), dict) else {}
        lb = ent.get("livebench") if isinstance(ent.get("livebench"), dict) else {}

        aa_ii = aa.get("intelligence_index")
        coding = aa.get("coding")
        spend = orr.get("spend_share_min_pct")
        tok = orr.get("token_share_min_pct")
        wk_rank = orr.get("weekly_rank")
        tps = orr.get("p50_throughput_tps")
        lat = orr.get("p50_latency_ms")
        p50_reqs = int(orr.get("p50_requests") or 0)
        swe_res = swe.get("resolved")
        aider_pr = aider.get("pass_rate")
        vals_sc = vals.get("score")
        lb_avg = lb.get("avg")

        has_signal = any(x is not None for x in (aa_ii, spend, tok, wk_rank, swe_res, aider_pr, vals_sc, lb_avg)) or (tps is not None and p50_reqs >= 500_000)
        if not has_signal:
            continue

        disp = str(ent.get("display") or key).strip()
        creator = _infer_creator(key, str(ent.get("creator") or ""))
        if creator:
            creators_seen.add(creator)
        _, mp = _resolve_mp(key, model_pages)
        p_sort, p_html, n_st, is_priced = _relay_price_cell(mp, money_fn)

        records.append({
            "key": key, "disp": disp, "creator": creator, "mp": mp,
            "open": bool(aa.get("open_weights")),
            "variant": str(aa.get("variant") or ""),
            "aa": aa_ii, "aa_rank": aa.get("rank"),
            "coding": coding, "hle": aa.get("hle"), "gpqa": aa.get("gpqa"), "omni": aa.get("omniscience"),
            "spend": spend, "spend_rank": orr.get("spend_rank"),
            "tok": tok, "tok_rank": orr.get("token_rank"),
            "wk_rank": wk_rank, "wk_tok_b": orr.get("weekly_tokens_b"),
            "tps": tps, "lat": lat, "p50_reqs": p50_reqs,
            "scenes": orr.get("top_scenes") if isinstance(orr.get("top_scenes"), list) else [],
            "swe": swe_res, "swe_date": swe.get("date") or "",
            "aider": aider_pr, "aider_var": aider.get("variant") or "", "aider_date": aider.get("date") or "",
            "vals": vals_sc, "vals_rank": vals.get("rank"),
            "lb": lb_avg, "lb_rank": lb.get("rank"), "lb_ver": lb.get("version") or "",
            "p_sort": p_sort, "p_html": p_html, "n_st": n_st, "priced": is_priced,
            "has_coding": any(x is not None for x in (coding, swe_res, aider_pr)),
            "has_market": any(x is not None for x in (spend, tok, wk_rank)) or (tps is not None and p50_reqs >= 500_000),
        })

    # Default ordering: AA Intelligence Index desc -> OpenRouter spend desc -> SWE-bench desc -> Aider desc -> token share desc
    records.sort(
        key=lambda r: (
            0 if r["aa"] is not None else 1,
            -(float(r["aa"]) if r["aa"] is not None else -1.0),
            -(float(r["spend"]) if r["spend"] is not None else -1.0),
            -(float(r["swe"]) if r["swe"] is not None else -1.0),
            -(float(r["aider"]) if r["aider"] is not None else -1.0),
            -(float(r["tok"]) if r["tok"] is not None else -1.0),
            r["disp"].lower(),
        )
    )

    max_aa = max((float(r["aa"]) for r in records if r["aa"] is not None), default=65.0)
    max_fc = max((float(r["coding"]) for r in records if r["coding"] is not None), default=55.0)
    max_sp = max((float(r["spend"]) for r in records if r["spend"] is not None), default=15.0)
    max_tk = max((float(r["tok"]) for r in records if r["tok"] is not None), default=32.0)
    max_tps = max((float(r["tps"]) for r in records if r["tps"] is not None), default=800.0)

    # Render compact master rows + collapsible Master-Detail `.sub` rows
    rows_html: list[str] = []
    priced_cnt = 0
    for idx, r in enumerate(records, 1):
        if r["priced"]:
            priced_cnt += 1
        mp = r["mp"]
        ow = ' <span class="badge ok">开源</span>' if r["open"] else ""
        var = f' <small class="muted">({_e(r["variant"])})</small>' if r["variant"] else ""
        name_link = f'<a href="/model/{_e(mp["slug"])}/">{_e(r["disp"])}</a>' if mp else f'<span>{_e(r["disp"])}</span>'

        wk_txt = ""
        if r["wk_rank"] is not None:
            if r["wk_tok_b"]:
                t_val = float(r["wk_tok_b"]) / 1000.0
                wk_txt = f'#{r["wk_rank"]} ({t_val:.1f}T)' if t_val >= 1.0 else f'#{r["wk_rank"]} ({float(r["wk_tok_b"]):.0f}B)'
            else:
                wk_txt = f'#{r["wk_rank"]}'

        q_hay = f'{r["disp"]} {r["key"]} {r["creator"]}'.lower()
        main_tr = (
            f'<tr data-open="{"1" if r["open"] else "0"}" data-priced="{"1" if r["priced"] else "0"}" '
            f'data-creator="{_e(r["creator"])}" data-coding="{"1" if r["has_coding"] else "0"}" '
            f'data-market="{"1" if r["has_market"] else "0"}" data-q="{_e(q_hay)}" data-exp-open="0">'
            f'<td class="n muted v-all v-market v-coding" data-v="{idx}">{idx}</td>'
            f'<td class="mn lb-pin v-all v-market v-coding" data-v="{_e(r["disp"])}">'
            f'<button type="button" class="lb-exp" aria-expanded="false" aria-label="展开 {_e(r["disp"])} 分榜明细">▸</button>'
            f'<b>{name_link}</b>{var}{ow}</td>'
            f'<td class="st v-all v-market v-coding" data-v="{_e(r["creator"] or "zzz")}">{_e(r["creator"] or "—")}</td>'
            + _ibar_cell(r["aa"], f'{r["aa"]:.1f}' if r["aa"] is not None else "", max_aa, "aa", "v-all v-coding")
            + _num_cell(r["coding"], f'{r["coding"]:.1f}%' if r["coding"] is not None else "", "v-all v-coding")
            + _ibar_cell(r["swe"], f'{r["swe"]:.1f}%' if r["swe"] is not None else "", 100.0, "share", "v-coding")
            + _ibar_cell(r["aider"], f'{r["aider"]:.1f}%' if r["aider"] is not None else "", 100.0, "vol", "v-coding")
            + _ibar_cell(r["spend"], f'≥{r["spend"]:.2f}%' if r["spend"] is not None else "", max_sp, "share", "v-all v-market")
            + _ibar_cell(r["tok"], f'≥{r["tok"]:.1f}%' if r["tok"] is not None else "", max_tk, "vol", "v-all v-market")
            + _num_cell(r["wk_rank"], wk_txt, "v-market")
            + _num_cell(r["tps"], f'{r["tps"]:.0f} t/s' if r["tps"] is not None else "", "v-all v-market")
            + _num_cell(r["lat"], f'{int(r["lat"])}ms' if r["lat"] is not None else "", "v-market")
            + f'<td class="n v-all v-market v-coding" data-v="{r["p_sort"]}">{r["p_html"]}</td>'
            + f'<td class="n v-all v-market v-coding" data-v="{r["n_st"] if r["n_st"] else "na"}">{r["n_st"] if r["n_st"] else "—"}</td>'
            + "</tr>"
        )

        # Build compact Master-Detail `.sub` row content (only verified present metrics)
        sub_bits: list[str] = []
        if r["hle"] is not None:
            sub_bits.append(f'高难 HLE <b>{r["hle"]:.1f}%</b>')
        if r["gpqa"] is not None:
            sub_bits.append(f'GPQA <b>{r["gpqa"]:.1f}%</b>')
        if r["omni"] is not None:
            sub_bits.append(f'知识准确 <b>{r["omni"]:.1f}</b>')
        if r["vals"] is not None:
            vrk = f' (#{r["vals_rank"]})' if r["vals_rank"] else ""
            sub_bits.append(f'Vals AI <b>{r["vals"]:.1f}</b>{vrk}')
        if r["lb"] is not None:
            lbrk = f' (#{r["lb_rank"]})' if r["lb_rank"] else ""
            sub_bits.append(f'LiveBench <b>{r["lb"]:.1f}</b>{lbrk}')
        if r["swe"] is not None:
            dt = f' ({r["swe_date"]})' if r["swe_date"] else ""
            sub_bits.append(f'SWE-bench Verified <b>{r["swe"]:.1f}%</b>{_e(dt)}')
        if r["aider"] is not None:
            dt = " · ".join(x for x in (r["aider_var"], r["aider_date"]) if x)
            sub_bits.append(f'Aider Polyglot <b>{r["aider"]:.1f}%</b>' + (f' ({_e(dt)})' if dt else ""))
        if r["lat"] is not None:
            sub_bits.append(f'生产首字延迟 <b>{int(r["lat"])}ms</b>')
        if r["scenes"]:
            sc_s = " · ".join(f'{_e(s["label"])} #{s["rank"]} ({s["share_pct"]:.1f}%)' for s in r["scenes"][:3] if isinstance(s, dict) and s.get("label"))
            if sc_s:
                sub_bits.append(f'热门场景：{sc_s}')
        go_cta = f' <a class="lb-sub-go" href="/model/{_e(mp["slug"])}/">查看 {r["n_st"]} 家中转站详细报价 →</a>' if mp else ""
        sub_inner = " · ".join(sub_bits) if sub_bits else "暂无额外二级分榜数据"
        sub_tr = f'<tr class="sub" hidden><td class="v-all v-market v-coding" colspan="10"><div class="lb-sub-in">{sub_inner}{go_cta}</div></td></tr>'
        rows_html.append(main_tr + sub_tr)

    creator_opts = "".join(f'<option value="{_e(c)}">{_e(c)}</option>' for c in sorted(creators_seen))

    # Secondary Folded Drawer 1: AI Vendor Spend vs Token Share
    ps_rows = ms_doc.get("providers_spend") or []
    pt_rows = ms_doc.get("providers_tokens") or []
    pv_summary = ""
    if ps_rows and pt_rows:
        pv_summary = f'消费第一 {ps_rows[0]["label"]} ≥{ps_rows[0]["share_pct"]:.1f}% · Token 用量第一 {pt_rows[0]["label"]} ≥{pt_rows[0]["share_pct"]:.1f}%'
    drawer_vendors = (
        '<details class="lb-fold" id="fold-vendors">'
        f'<summary><span>AI 厂商市占格局（OpenRouter 近 30 天）</span><small class="muted">{_e(pv_summary or "展开对照表")}</small></summary>'
        '<div class="lb-fold-grid">'
        + _fold_table("谁最吸金 · 30 天开发者消费占比下界", ps_rows, "label", "share_pct", "≥", "%", "share")
        + _fold_table("谁用量最大 · 30 天全网 Token 占比下界", pt_rows, "label", "share_pct", "≥", "%", "vol")
        + "</div></details>"
    ) if (ps_rows or pt_rows) else ""

    # Secondary Folded Drawer 2: Macro Categories & Top Weekly Apps
    cat_sp = ms_doc.get("categories_spend") or []
    cat_tk = {c["key"]: c["share_pct"] for c in (ms_doc.get("categories_tokens") or []) if isinstance(c, dict) and c.get("key")}
    cat_rows = []
    for c in cat_sp[:8]:
        ck = c.get("key")
        tk_txt = f"{float(cat_tk[ck]):.1f}%" if ck in cat_tk else "—"
        cat_rows.append(
            f'<tr><td class="mn">{_e(c["label"])}</td><td class="n"><b>{float(c["share_pct"]):.1f}%</b></td>'
            f'<td class="n">{tk_txt}</td></tr>'
        )
    cat_trs = "".join(cat_rows)
    cat_tbl = (
        '<div class="lb-sub-tbl"><h3>全球 API 调用去向 · 8 大领域占比</h3>'
        '<table class="plain lb-mini"><thead><tr><th>应用领域</th><th class="n">消费占比</th><th class="n">Token 占比</th></tr></thead>'
        f'<tbody>{cat_trs}</tbody></table></div>'
    ) if cat_trs else ""

    apps = ms_doc.get("top_apps") or []
    app_trs = "".join(
        f'<tr><td class="n muted">#{a["rank"]}</td><td class="mn">{_e(a["name"])}</td>'
        f'<td class="muted">{_e(" / ".join(a.get("categories") or []) or "—")}</td>'
        f'<td class="n"><b>{float(a["tokens_t"]):.1f}T</b></td></tr>'
        for a in apps[:8]
    )
    app_tbl = (
        '<div class="lb-sub-tbl"><h3>OpenRouter 本周热门 AI 应用消耗榜</h3>'
        '<table class="plain lb-mini"><thead><tr><th>#</th><th>应用</th><th>分类</th><th class="n">周消耗</th></tr></thead>'
        f'<tbody>{app_trs}</tbody></table></div>'
    ) if app_trs else ""

    top_cat_hint = f'{cat_sp[0]["label"]} 占 {cat_sp[0]["share_pct"]:.1f}% 消费' if cat_sp else "展开查看分布"
    drawer_apps = (
        '<details class="lb-fold" id="fold-apps">'
        f'<summary><span>全球 API 调用去向：8 大应用领域 &amp; 本周热门 AI 应用消耗榜</span><small class="muted">{_e(top_cat_hint)}</small></summary>'
        f'<div class="lb-fold-grid">{cat_tbl}{app_tbl}</div></details>'
    ) if (cat_tbl or app_tbl) else ""

    # Secondary Folded Drawer 3: Methodology & Sources
    drawer_method = (
        '<details class="lb-fold" id="fold-method">'
        '<summary><span>6 大权威榜单数据来源与统计口径说明</span><small class="muted">Artificial Analysis · OpenRouter · SWE-bench · Aider · Vals · LiveBench</small></summary>'
        '<div class="lb-fold-body"><ul>'
        '<li><b>Artificial Analysis LLM Leaderboard</b>（<a href="https://artificialanalysis.ai/leaderboards/models" target="_blank" rel="noopener noreferrer">官方榜单</a>）：Intelligence Index（0–100）、代码 FrontierCode、高难 HLE、知识准确度与开源权重标记；同型号含多档思考时取最高分并标注档位。</li>'
        '<li><b>OpenRouter Rankings</b>（<a href="https://openrouter.ai/rankings" target="_blank" rel="noopener noreferrer">官方统计</a>）：30 天消费/Token 市占汇总自公开 40 个任务 Top 10（尾量未计入故标 <code>≥</code> 下界）；速度与首字延迟取生产中位 P50。</li>'
        '<li><b>SWE-bench Verified</b>（<a href="https://www.swebench.com/" target="_blank" rel="noopener noreferrer">官方</a>）与 <b>Aider Polyglot</b>（<a href="https://aider.chat/docs/leaderboards/" target="_blank" rel="noopener noreferrer">官方</a>）：严格剔除多模型混合提交，仅保留单模型实测成绩；另同步 <a href="https://livebench.ai/" target="_blank" rel="noopener noreferrer">LiveBench</a> 与 Vals AI Index，点击表格任意行 <code>▸</code> 可展开完整分榜明细。</li>'
        '<li><b>稀疏空值排序规则</b>：不同榜单覆盖型号不重合，缺失项记为 <code>—</code>，点击任意数值表头排序时缺失项始终沉底。</li>'
        '</ul></div></details>'
    )

    body = f"""
<section class="lb-top">
  <div class="lb-top-row">
    <h1>AI 大模型权威排行榜与市场占有率</h1>
    <a class="more" href="/models/">浏览全部 {len(model_pages)} 个模型 →</a>
  </div>
  <p class="lb-meta">
    <b>{len(records)}</b> 款上榜模型（其中 <b>{priced_cnt}</b> 款已匹配全网中转报价 · AA 综合 <b>{int(counts.get("aa_scored") or 0)}</b> · 开源 <b>{int(counts.get("aa_open_weights") or 0)}</b> · 市占 <b>{int(counts.get("or_spend_ranked") or 0)}</b>）· 同步于 <b>{_e(upd or "—")}</b> · 点行首 <code>▸</code> 展开二级分榜，点表头排序（空值沉底）
  </p>
</section>

<section class="lb-shell" id="lb-hub" data-view="all">
  <div class="lb-bar">
    <div class="lb-views" role="tablist" aria-label="切换榜单视图">
      <button type="button" class="ms-tab on" data-lb-view="all" data-sort-col="3" data-sort-asc="0" aria-pressed="true">综合实力与实价</button>
      <button type="button" class="ms-tab" data-lb-view="market" data-sort-col="7" data-sort-asc="0" aria-pressed="false">OpenRouter 市占与速度</button>
      <button type="button" class="ms-tab" data-lb-view="coding" data-sort-col="4" data-sort-asc="0" aria-pressed="false">编程专项（SWE/Aider）</button>
    </div>
    <div class="lb-facets">
      <label class="lb-chk"><input id="lb-f-open" type="checkbox"> 仅开源</label>
      <label class="lb-chk"><input id="lb-f-priced" type="checkbox"> 有中转价</label>
      <select id="lb-f-creator" aria-label="按厂商筛选"><option value="">全部厂商</option>{creator_opts}</select>
      <input id="lb-f-q" type="search" placeholder="筛选模型..." aria-label="按关键词筛选模型">
      <span id="lb-cnt" class="lb-cnt muted">显示 {len(records)} 款</span>
    </div>
  </div>
  <div class="tbl-wrap mkt-tbl-wrap lb-tbl-wrap">
    <table class="qt sortable lb-master">
      <thead>
        <tr>
          <th class="v-all v-market v-coding" data-type="n"><button type="button">#</button></th>
          <th class="lb-pin v-all v-market v-coding" data-type="s"><button type="button">模型</button></th>
          <th class="v-all v-market v-coding" data-type="s"><button type="button">厂商</button></th>
          <th class="v-all v-coding" data-type="n" data-first="desc" aria-sort="descending"><button type="button">AA 智力</button></th>
          <th class="v-all v-coding" data-type="n" data-first="desc"><button type="button">代码 FC</button></th>
          <th class="v-coding" data-type="n" data-first="desc"><button type="button">SWE-bench</button></th>
          <th class="v-coding" data-type="n" data-first="desc"><button type="button">Aider 编程</button></th>
          <th class="v-all v-market" data-type="n" data-first="desc"><button type="button">消费占比</button></th>
          <th class="v-all v-market" data-type="n" data-first="desc"><button type="button">Token 占比</button></th>
          <th class="v-market" data-type="n"><button type="button">周热度榜</button></th>
          <th class="v-all v-market" data-type="n" data-first="desc"><button type="button">实测速度</button></th>
          <th class="v-market" data-type="n"><button type="button">P50 首字</button></th>
          <th class="v-all v-market v-coding" data-type="n"><button type="button">最低价(¥/M)</button></th>
          <th class="v-all v-market v-coding" data-type="n" data-first="desc"><button type="button">站点</button></th>
        </tr>
      </thead>
      <tbody>{"".join(rows_html)}</tbody>
    </table>
  </div>
</section>

<section class="lb-folds" aria-label="扩展市场与口径折叠面板">
  {drawer_vendors}
  {drawer_apps}
  {drawer_method}
</section>"""

    site.page(
        "/leaderboard/",
        "AI 大模型权威排行榜与市场占有率（Artificial Analysis / OpenRouter / SWE-bench）",
        "高密度单表对比 Artificial Analysis 综合实力、OpenRouter 真实开发者消费与 Token 市占率、生产实测速度与 SWE-bench / Aider 编程榜，同表附全网中转人民币最低价。",
        body,
        crumbs=[("模型", "/models/"), ("权威榜单", "/leaderboard/")],
        priority=0.85,
    )
