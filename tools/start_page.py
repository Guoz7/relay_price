"""/start/ — zero-barrier 3-minute starter guide for ordinary (non-developer) users (stdlib only).

Every RMB figure is computed live from the reliable recommended station quote of each model (never the cheapest
outlier, never guessed); missing prices render as "—". The official membership reference comes from
model_showcase.official_plan_cny (config usd_cny_rate × official_plan_usd_month).
"""
from __future__ import annotations

from html import escape as _esc
from typing import Any

import community as CMTY
import icons as IC
import model_showcase as MSH

START_MODELS: tuple[tuple[str, str], ...] = (
    ("deepseek-v4.1-flash", "DeepSeek V4.1 Flash · 便宜够用"),
    ("gpt-5.4", "GPT-5.4 · 成熟全能"),
    ("claude-sonnet-5-5", "Claude Sonnet 5.5 · 写作编程强"),
)
START_TASKS: tuple[str, ...] = ("chat", "pdf", "translate", "code")

CHAT_APPS: tuple[tuple[str, str, str, str], ...] = (
    ("Cherry Studio", "电脑客户端（Windows / macOS / Linux）", "一个窗口切换多家模型，可直接拖入 PDF 提问；适合日常聊天、写文案、读论文。", "monitor"),
    ("Chatbox", "电脑 + 手机客户端", "界面简单，手机上也能用同一个 Key；适合想随时随地聊天的人。", "phone"),
    ("沉浸式翻译", "浏览器插件", "网页、PDF 论文双语对照翻译；把翻译服务换成中转站接口即可。", "languages"),
    ("网页直聊", "免安装", "部分中转站自带「操练场 / Playground」页面，注册后直接在网页里对话。", "globe"),
)


def E(s: Any) -> str:
    return _esc("" if s is None else str(s), quote=True)


def _rec_monthly(model_pages: dict[str, Any], canon: str, task: str) -> float | None:
    r = (model_pages.get(canon) or {}).get("rec")
    if r is None or r.kind != "token" or r.input_cny is None:
        return None
    return MSH.monthly_cost(task, r.input_cny, r.output_cny, r.cache_cny)


def start_body(model_pages: dict[str, Any], cfg: dict[str, Any], n_stations: int) -> str:
    plan = MSH.official_plan_cny(cfg)
    models = [(c, lbl) for c, lbl in START_MODELS if c in model_pages]
    chat_vals = [v for v in (_rec_monthly(model_pages, c, "chat") for c, _ in models) if v is not None]
    if chat_vals:
        lo, hi = MSH.fmt_month_cny(min(chat_vals)), MSH.fmt_month_cny(max(chat_vals))
        relay_cost = f"用多少扣多少；「{MSH.MONTHLY_PROFILES['chat']['label']}」约 {lo if lo == hi else lo + ' ~ ' + hi}/月"
    else:
        relay_cost = "用多少扣多少（按模型和用量不同，见下表）"

    cmp_rows = (
        ("每月花费", f"固定约 ¥{plan:.0f}（公开标价，以官网为准）", relay_cost),
        ("能用哪些模型", "通常只含一家厂商的模型", "一个 Key 通常可调 Claude / GPT / DeepSeek / Gemini 等多家（以站点支持为准）"),
        ("用量限制", "有高峰期次数或用量上限", "余额用完为止，按实际字数扣费"),
        ("主要风险", "官方直连，最稳", "第三方站可能涨价、掉包或关站，需要小额充值 + 挑靠谱站"),
        ("更适合谁", "每天重度使用、只用一家、怕麻烦", "用得不多、想多模型切换、想省钱"),
    )
    cmp_html = "".join(f"<tr><th>{E(a)}</th><td>{E(b)}</td><td>{E(c)}</td></tr>" for a, b, c in cmp_rows)

    est_head = "".join(
        f'<th class="n"><a href="/model/{E(model_pages[c]["slug"])}/">{E(lbl)}</a></th>' for c, lbl in models
    )
    est_rows = []
    for task in START_TASKS:
        cells = "".join(
            f'<td class="n">{E(MSH.fmt_month_cny(_rec_monthly(model_pages, c, task)))}</td>' for c, _ in models
        )
        est_rows.append(f'<tr><th>{E(MSH.MONTHLY_PROFILES[task]["label"])}</th>{cells}</tr>')
    est_html = (
        '<div class="tbl-wrap"><table class="plain st-est">'
        f'<thead><tr><th>每月大概怎么用</th>{est_head}</tr></thead>'
        f'<tbody>{"".join(est_rows)}</tbody></table></div>'
        '<p class="muted st-note">按各模型「推荐站」当前公开人民币价换算，未计入卡密折扣与活动；「—」表示暂无可换算的公开价。'
        '想按自己的用量精算，用 <a href="/calc/">月度算账器</a>。</p>'
    ) if models else '<p class="muted">暂无可换算的公开价，请稍后再看或使用 <a href="/calc/">月度算账器</a>。</p>'

    apps_html = "".join(
        f'<article class="st-app"><span class="st-app-ico">{IC.icon(ico, 18)}</span>'
        f'<div><b>{E(n)}</b><small>{E(kind)}</small><p>{E(d)}</p></div></article>' for n, kind, d, ico in CHAT_APPS
    )
    return f"""
<section class="hero sm st-hero" id="start-app">
  <p class="eyebrow">新手上手 · 3 分钟读完</p>
  <h1>普通人怎么便宜用上 Claude / GPT / DeepSeek</h1>
  <p class="lead">不会写代码也没关系：搞清楚「会员还是按量」，装一个免费聊天软件，照着填 3 项就能用。本站已收录 {n_stations} 家中转站的真实人民币价格和靠谱度，帮你少花钱、少踩坑。</p>
  <div class="st-cta"><a class="btn primary" href="/#sec-wizard">30 秒帮我选站 →</a><a class="btn" href="/trial/">0 元先试试</a><a class="btn" href="/calc/">算算每月花多少</a></div>
</section>

<section class="sec-block st-sec">
  <h2><span class="st-n">1</span>官方会员 vs 按量中转，先选对路</h2>
  <div class="tbl-wrap"><table class="plain st-cmp"><thead><tr><th></th><th>官方会员</th><th>按量中转</th></tr></thead><tbody>{cmp_html}</tbody></table></div>
  <h3>按量每月大概花多少？</h3>
  {est_html}
</section>

<section class="sec-block st-sec">
  <h2><span class="st-n">2</span>选一个免费的聊天软件</h2>
  <p class="muted">中转站只提供「接口地址 + 密钥」，聊天界面要靠这些免费软件（在各自官网或应用商店下载，本站不含推广）：</p>
  <div class="st-apps">{apps_html}</div>
</section>

<section class="sec-block st-sec">
  <h2><span class="st-n">3</span>3 步填好接口地址和密钥</h2>
  <ol class="st-steps">
    <li><b>选站并注册</b>：用首页的 <a href="/#sec-wizard">30 秒选站向导</a> 挑 1 家主用 + 1 家备用，到站点注册账号。</li>
    <li><b>新建密钥</b>：站内「令牌 / API Key」页面点新建，分组选常规分组（通常叫 <code>default</code>），避开写着「逆向 / 特惠 / 号池」的分组。</li>
    <li><b>填进软件</b>：在聊天软件里添加一个 OpenAI 类型的服务，填下面 3 项，点「检查 / 测试」通过即可开聊。</li>
  </ol>
  <div class="wiz-fields st-fields">
    <div class="wiz-f"><span class="wiz-fk">API 地址</span><code class="wiz-fv">https://站点域名</code><small class="muted">部分软件需要在末尾加 <code>/v1</code></small></div>
    <div class="wiz-f"><span class="wiz-fk">API 密钥</span><code class="wiz-fv">sk-xxxx（第 2 步新建的）</code></div>
    <div class="wiz-f"><span class="wiz-fk">模型 ID</span><code class="wiz-fv">deepseek-v4.1-flash</code><small class="muted">换成你想用的模型名</small></div>
  </div>
</section>

<section class="sec-block st-sec">
  <h2><span class="st-n">4</span>3 条小额避坑铁律</h2>
  <ol class="st-rules">
    <li><b>首充不超过 ¥10</b>：先用一周看稳不稳，再决定是否多充；任何「永久 / 无限量」的承诺都要警惕。</li>
    <li><b>先验真再长期用</b>：用 <a href="/verify/">验真测速</a> 测一次是不是真模型、速度如何，并看看 <a href="/trust/">避坑红黑榜</a> 里有没有它。</li>
    <li><b>主备两家、不同根域</b>：别把钱都押在一家；本站没经过真实调用实测的站最高只给 B 级，A / S 级才经过实测。</li>
  </ol>
  <div class="st-cta"><a class="btn primary" href="/#sec-wizard">现在去选站 →</a><a class="btn" href="/stations/">看完整靠谱排行</a></div>
</section>
{CMTY.card(cfg, "配不好、不确定哪家稳？", "加入交流群 " + CMTY.qq_group(cfg) + "，来这交流学习；群内讨论仅供参考，充值前仍请小额实测。")}
"""


def build_start(site: Any, model_pages: dict[str, Any], n_stations: int) -> None:
    cfg = site.cfg
    plan = MSH.official_plan_cny(cfg)
    faq = [
        ("用中转站和买官方会员有什么区别？",
         f"官方会员固定月费（公开标价约 ¥{plan:.0f}/月，以官网为准），通常只含一家厂商的模型且有用量上限；按量中转用多少扣多少，一个密钥可调多家模型，但需要挑靠谱的站并小额充值。"),
        ("不会编程能用吗？",
         "能。装一个免费聊天软件（如 Cherry Studio、Chatbox）或浏览器翻译插件，填入中转站的接口地址、密钥和模型名 3 项即可。"),
        ("怎么避免被坑？",
         "首充不超过 10 元；先用验真测速确认是真模型；主用和备用选两家不同根域的站；优先选经过真实调用实测的站点。"),
    ]
    ld = [{
        "@context": "https://schema.org", "@type": "FAQPage",
        "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq],
    }]
    site.page(
        "/start/",
        "3 分钟新手上手：普通人怎么便宜用上 Claude / GPT / DeepSeek",
        f"不会编程也能用：官方会员（约 ¥{plan:.0f}/月）和按量中转怎么选、用哪个免费聊天软件、3 步填好接口地址与密钥，以及 3 条小额避坑铁律。",
        start_body(model_pages, cfg, n_stations),
        crumbs=[("新手上手", "/start/")],
        ld=ld,
        priority=0.8,
    )
