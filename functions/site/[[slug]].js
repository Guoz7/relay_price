// Cloudflare Pages Function: dynamic Stage 0 archive pages for `/site/<domain>/`.
// Static Stage 1 priced station pages (`dist/site/<domain>/index.html`) are served directly by CDN first;
// this handler only renders Stage 0 (closed / Sub2API without public plaza / live gateway) profiles
// from `/stage0-index.json`, eliminating Cloudflare Pages' 20,000 static-file ceiling for long-tail stations.

let _cachedIndex = null;
let _cachedAt = 0;
const CACHE_TTL_MS = 5 * 60 * 1000;

const SYS_LABELS = {
  "sub2api": "Sub2API",
  "new-api": "New API",
  "rix-api": "Rix API",
  "api-gateway": "兼容 OpenAI 网关",
  "waf-or-closed": "鉴权 / WAF 拦截",
};

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function loadIndex(context) {
  const now = Date.now();
  if (_cachedIndex && now - _cachedAt < CACHE_TTL_MS) return _cachedIndex;
  const url = new URL("/stage0-index.json", context.request.url);
  const res = await context.env.ASSETS.fetch(url);
  if (!res.ok) return null;
  _cachedIndex = await res.json();
  _cachedAt = now;
  return _cachedIndex;
}

const GENERIC_NAMES = new Set([
  "sub2api", "new api", "new-api", "newapi", "one api", "one-api", "oneapi",
  "one hub", "one-hub", "onehub", "done hub", "done-hub", "donehub",
  "voapi", "rix api", "rix-api", "rixapi", "veloera", "song api", "song-api",
  "api", "ai", "ai api", "api hub", "my api", "test", "demo",
]);

const VERIF_LABELS = {
  "authentic": ["验真通过", "ok"],
  "verified_live": ["实测可用", "ok"],
  "suspect": ["存在疑点", "warn"],
  "downgraded": ["疑似降智/缩水", "danger"],
  "fake": ["核实造假/异常", "danger"],
};
const VERIF_SOURCES = {
  "agentied": "本站探针实测",
  "hvoyai": "HvoyAI 禾维实测榜",
  "routerhubs": "RouterHubs 监测",
  "veridrop": "Veridrop 检测",
  "aiapipk": "AIAPIPK 评测",
  "helpaio": "HelpAIO 实测",
};

function renderStage0Html(dom, rec, meta) {
  // rec tuple: [display_name, http_status, system, gateway_ok, gateway_url, last_attempt_cst, verif?, shots?, catalog?]
  const rawName = String(rec[0] || "").trim();
  const normName = rawName.replace(/[\s_-]+/g, " ").toLowerCase();
  const name = (!rawName || GENERIC_NAMES.has(normName)) ? dom : rawName;
  const code = Number(rec[1] || 0);
  const sysKey = String(rec[2] || "");
  const gwOk = Boolean(rec[3]);
  const gwUrl = String(rec[4] || ("https://" + dom));
  const lastAt = String(rec[5] || "—");
  const verif = Array.isArray(rec[6]) ? rec[6] : null;
  const shots = Array.isArray(rec[7]) ? rec[7] : [];
  const catalog = Array.isArray(rec[8]) ? rec[8] : null;
  const shotsBase = String(meta.shots_base || "/shots").replace(/\/+$/, "");
  let verifHtml = "";
  if (verif && verif[0]) {
    const vm = VERIF_LABELS[verif[0]] || [verif[0], ""];
    const srcLbl = VERIF_SOURCES[verif[1]] || verif[1] || "外部证明";
    const dt = String(verif[2] || "");
    const sum = String(verif[3] || "");
    const pUrl = String(verif[4] || "");
    const pLink = (pUrl.startsWith("https://") || pUrl.startsWith("http://"))
      ? ` <a class="ext" href="${esc(pUrl)}" target="_blank" rel="noopener noreferrer nofollow">查看原证明 →</a>`
      : "";
    verifHtml = `<div class="callout"><p><b>最新已存验证证明（按最新保留）：</b> <span class="badge ${esc(vm[1])}">${esc(vm[0])}</span> <b>${esc(srcLbl)}</b>${dt ? ` · ${esc(dt)}` : ""}${pLink}</p><p>${esc(sum)}</p></div>`;
  }
  let peekBtn = "";
  let shotsDrawer = "";
  if (shots.length) {
    const cards = [];
    let firstCapDate = "";
    for (const sh of shots.slice(0, 3)) {
      if (!Array.isArray(sh) || !sh[0]) continue;
      const rel = String(sh[0]).replace(/\\/g, "/");
      if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.webp$/.test(rel)) continue;
      const lbl = String(sh[1] || "模型广场实拍");
      const w = Math.max(320, Math.min(2560, Number(sh[2] || 1280)));
      const h = Math.max(200, Math.min(1600, Number(sh[3] || 800)));
      const isPub = String(sh[4] || "public") === "public";
      const cap = String(sh[5] || "");
      const sUrl = String(sh[6] || "");
      const safeUrl = (sUrl.startsWith("https://") || sUrl.startsWith("http://")) ? sUrl : "";
      const note = String(sh[7] || "");
      const src = `${shotsBase}/${rel.split("/").map(encodeURIComponent).join("/")}`;
      const metaTxt = (cap ? `实拍于 ${cap}（北京时间）` : "站内实拍") + (note ? ` · ${note}` : "");
      const ext = safeUrl ? `<a class="ext" href="${esc(safeUrl)}" rel="nofollow noopener" target="_blank">原站页面 →</a>` : "";
      if (!peekBtn) {
        firstCapDate = cap.slice(0, 10);
        peekBtn = ` <button type="button" class="peek-btn" data-shot-zoom data-src="${esc(src)}" data-title="${esc(dom + " · " + lbl)}" data-meta="${esc(metaTxt)}" data-url="${esc(safeUrl)}" aria-label="免登录查看 ${esc(dom)} 站内实拍">站内实拍</button>`;
      }
      cards.push(
        `<figure class="shot-card">` +
        `<div class="shot-h"><span class="shot-lbl">${esc(lbl)}</span><span class="shot-auth ${isPub ? "ok" : "info"}">${isPub ? "公开页实拍" : "脱敏实拍"}</span></div>` +
        `<button type="button" class="shot-thumb" data-shot-zoom data-src="${esc(src)}" data-title="${esc(dom + " · " + lbl)}" data-meta="${esc(metaTxt)}" data-url="${esc(safeUrl)}" aria-label="放大查看 ${esc(dom)} ${esc(lbl)}">` +
        `<img loading="lazy" decoding="async" width="${w}" height="${h}" src="${esc(src)}" alt="${esc(dom + " " + lbl)}">` +
        `<span class="shot-zoom-pill" aria-hidden="true">点击放大</span></button>` +
        `<figcaption class="shot-foot"><span class="shot-ts">${cap ? `实拍于 ${esc(cap)}` : "站内页面实拍"}</span>${ext}</figcaption>` +
        `</figure>`
      );
    }
    if (cards.length) {
      const dtPart = firstCapDate ? ` · 实拍于 ${esc(firstCapDate)}` : "";
      shotsDrawer =
        `<details class="groups peek-fold"><summary>站内实拍快照（点击展开${dtPart}）</summary>` +
        `<div class="peek-wrap"><div class="peek-block peek-shots"><div class="shot-grid${cards.length === 1 ? " single" : ""}">${cards.join("")}</div>` +
        `<p class="peek-note muted">仅作拍摄当时页面留证，已自动脱敏处理；最新信息请以原站为准。</p></div></div></details>`;
    }
  }

  let catalogHtml = "";
  let catCnt = 0;
  if (catalog && (Number(catalog[0] || 0) > 0 || (Array.isArray(catalog[3]) && catalog[3].length))) {
    catCnt = Number(catalog[0] || 0);
    const catFams = Array.isArray(catalog[1]) ? catalog[1].filter(Boolean) : [];
    const catModels = Array.isArray(catalog[2]) ? catalog[2].filter(Boolean) : [];
    const catGroups = Array.isArray(catalog[3]) ? catalog[3].filter(Array.isArray) : [];
    const catAt = String(catalog[4] || "");
    const FAM_LABELS = {
      claude: "Claude", deepseek: "DeepSeek", gemini: "Gemini", openai: "OpenAI",
      qwen: "Qwen", glm: "GLM", kimi: "Kimi", minimax: "MiniMax",
      grok: "Grok", doubao: "Doubao", mimo: "MiMo", mistral: "Mistral",
    };
    const famBadges = catFams.map((f) => `<span class="badge info">${esc(FAM_LABELS[String(f).toLowerCase()] || String(f))}</span>`).join(" ");
    const grpBadges = catGroups.map((g) => {
      const gn = String(g[0] || "");
      const gp = String(g[1] || "");
      const gr = g[2] !== null && g[2] !== undefined && g[2] !== "" ? `${g[2]}x` : "";
      const pts = [gn, gp, gr].filter(Boolean).join(" · ");
      return pts ? `<span class="badge">${esc(pts)}</span>` : "";
    }).filter(Boolean).join(" ");
    const modChips = catModels.map((m) => `<code>${esc(String(m))}</code>`).join(" ");
    const moreNote = catCnt > catModels.length
      ? `<p class="muted">以上展示前 ${catModels.length} 个代表型号（共实探到 ${catCnt} 个）；完整实时可用目录可在 <a href="/verify/?station=${encodeURIComponent(dom)}#kv-section">验真台</a> 拉取。</p>`
      : "";
    const statLine = catCnt > 0
      ? `通过观察员账号实探共发现 <b>${catCnt}</b> 个模型${catGroups.length ? ` · ${catGroups.length} 个分组` : ""}${catAt ? ` · 采集于 ${esc(catAt)}` : ""}`
      : `通过观察员账号已探明 <b>${catGroups.length}</b> 个可用分组与倍率（零余额下原站未放行模型列表）${catAt ? ` · 采集于 ${esc(catAt)}` : ""}`;
    catalogHtml =
      `<section class="deep-card" id="sec-closed-catalog" aria-labelledby="cat-h">` +
      `<div class="cr-head"><div class="cr-head-l"><h3 id="cat-h">登录实探 · 已核验可用模型目录与分组</h3>` +
      `<span class="cr-stat muted">${statLine}</span></div>` +
      `<a class="btn sm primary" href="/verify/?station=${encodeURIComponent(dom)}#kv-section">用 Key 测速验真 →</a></div>` +
      (famBadges ? `<p><b>覆盖家族：</b> ${famBadges}</p>` : "") +
      (grpBadges ? `<p><b>可用分组：</b> ${grpBadges}</p>` : "") +
      (modChips ? `<details class="groups" open><summary>已探明可用模型清单（${catModels.length}${catCnt > catModels.length ? ` / ${catCnt}` : ""} 个，不含未公开报价）</summary><div class="chips" style="flex-wrap:wrap;gap:6px;margin:10px 0">${modChips}</div>${moreNote}</details>` : "") +
      `</section>`;
  }

  const sysTxt = SYS_LABELS[sysKey] || "";
  const sysBadge = sysTxt ? ` <span class="badge info">${esc(sysTxt)}</span>` : "";
  let reason = `未公开匿名报价（HTTP ${code || "—"}）`;
  if (code === 401) reason = "价格页要求登录鉴权（HTTP 401）";
  else if (code === 403) reason = "接口开启访问拦截或 WAF（HTTP 403）";
  else if (gwOk) reason = "已核验 API 网关存活（未开放匿名价格）";

  const siteName = meta.site_name || "API 比价雷达";
  const baseUrl = (meta.base_url || "https://agentied.work").replace(/\/+$/, "");
  const ver = meta.asset_ver ? `?v=${esc(meta.asset_ver)}` : "";
  const dealsVer = String(meta.deals_ver || "");
  const builtAt = meta.built_at || lastAt;
  const canonical = `${baseUrl}/site/${encodeURIComponent(dom)}/`;
  const title = `${name}（${dom}）站点档案与实测入口 · 未公开匿名报价 | ${siteName}`;
  const desc = `${name}（${dom}）AI API 中转站基础档案：${reason}${catCnt ? `，已实探发现 ${catCnt} 个可用模型` : ""}，暂未公开匿名报价，支持在实战舱或验真台用自有 Key 实测可用模型与防掉包。`;

  const badgeUrl = `https://agentied.work/api/badge/${encodeURIComponent(dom)}.svg?mode=status`;
  const siteUrl = `https://agentied.work/site/${encodeURIComponent(dom)}/`;
  const mdInit = `[![${dom} 在线状态](${badgeUrl})](${siteUrl})`;
  const seedJson = JSON.stringify({
    dom,
    hm: [],
    recent: [],
    fallback: {
      status: gwOk ? "Stage 0 · 网关存活" : "Stage 0 · 仅建档",
      price: "Stage 0 · 未公开报价",
      probe: (verif && verif[0] && VERIF_LABELS[verif[0]]) ? VERIF_LABELS[verif[0]][0] : "待众测 / 供Key点亮",
    },
  }).replace(/</g, "\\u003c");
  const crowdPanelHtml = `<section class="deep-card crowd-panel" aria-labelledby="cr-h" data-crowd-host="${esc(dom)}">`
    + `<div class="cr-head"><div class="cr-head-l"><h3 id="cr-h">社区用户自测档案与实测热力时间线</h3><span class="cr-stat muted" data-crowd-stat>等待社区众测 / 站长供 Key 点亮</span></div>`
    + `<a class="btn sm primary" href="/verify/?station=${encodeURIComponent(dom)}&amp;contribute=1#kv-section">发起全面体检 →</a></div>`
    + `<div class="hm-wrap"><div class="hm-head"><b>实测判决热力时间线</b><span class="hm-leg"><i class="hm-sq ok"></i>通过 <i class="hm-sq warn"></i>存疑 <i class="hm-sq fail"></i>异常</span></div>`
    + `<div class="hm-list" data-crowd-hm><p class="hm-empty muted">闭源/鉴权站同样支持社区匿名众测点亮。任一用户在验真台测试并勾选匿名贡献，即可在此聚合首字耗时、吞吐与模型通过热力图。</p></div></div>`
    + `<div class="cr-grid" data-crowd-list><div class="cr-empty"><p><b>用你的 Key 测 1 次，帮大家点亮这家站的速度与可用性</b></p><p class="muted">绝不上传也不保存 API Key 与对话正文。</p><div class="cr-empty-acts"><a class="btn sm primary" href="/verify/?station=${encodeURIComponent(dom)}&amp;contribute=1#kv-section">去测 1 次点亮速度 →</a><a class="btn sm" href="/submit/#probe">我是站长 · 免费供 Key 接入 →</a></div></div></div>`
    + `<div class="bdg-wrap" data-badge-builder="${esc(dom)}"><div class="bdg-h"><div><h4>站长实时监控徽章（SVG）</h4><p class="muted">可嵌入站点首页或文档，实时同步档案状态与验真结果</p></div><a class="btn sm" href="/submit/#probe">站长供 Key 免费接入 →</a></div>`
    + `<div class="bdg-ctrl"><div class="bdg-modes" role="group" aria-label="选择徽章类型"><button type="button" class="btn sm primary" data-bdg-mode="status" aria-pressed="true">在线与评级</button><button type="button" class="btn sm" data-bdg-mode="price" aria-pressed="false">官价折扣</button><button type="button" class="btn sm" data-bdg-mode="probe" aria-pressed="false">真伪验真</button></div>`
    + `<div class="bdg-fmts" role="group" aria-label="选择嵌入代码格式"><button type="button" class="btn sm primary" data-bdg-fmt="md" aria-pressed="true">Markdown</button><button type="button" class="btn sm" data-bdg-fmt="html" aria-pressed="false">HTML</button></div></div>`
    + `<div class="bdg-preview"><img class="bdg-img" data-bdg-img src="/api/badge/${encodeURIComponent(dom)}.svg?mode=status" alt="${esc(dom)} 实时监控徽章" height="22"><span class="muted">点击上方按钮切换徽章样式</span></div>`
    + `<div class="bdg-codebox"><pre class="bdg-code" data-bdg-code>${esc(mdInit)}</pre><button type="button" class="btn sm bdg-copy" data-bdg-copy>复制代码</button></div></div>`
    + `<script type="application/json" class="crowd-seed">${seedJson}</script></section>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canonical)}">
<meta name="robots" content="noindex,follow">
<meta name="theme-color" content="#0b5fff">
<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg">
<link rel="preload" href="/assets/fonts/inter-latin-var.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/style.css${ver}">
<script>try{var t=localStorage.getItem("theme");if(t==="dark"||(!t&&matchMedia("(prefers-color-scheme:dark)").matches))document.documentElement.dataset.theme="dark"}catch(e){}</script>
</head>
<body>
<header class="top">
  <div class="wrap top-in">
    <a class="brand" href="/"><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="currentColor"/><path d="M12 12L19 7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>${esc(siteName)}</span></a>
    <div class="search" role="search">
      <input id="q" type="search" placeholder="搜中转站名或模型，如 老张 / deepseek-v4.1-flash" autocomplete="off" aria-label="搜中转站或模型">
      <div id="sug" class="sug" hidden></div>
    </div>
    <nav class="nav">
      <a href="/start/">新手上手</a><a href="/scenes/">场景</a><a href="/calc/">算账</a><a href="/stations/">排行</a><a href="/trial/">试水</a><a href="/trust/">避坑</a><details class="nav-more"><summary>更多</summary><div class="nav-menu"><a href="/verify/">验真</a><a href="/compare/">对比</a><a href="/models/">模型</a><a href="/leaderboard/">榜单</a><a href="/changes/">调价</a><a href="/about/">方法</a><a href="/submit/">收录</a><a href="/merchant/">商家认领</a><a href="/en/" title="English Overview">EN</a></div></details>
    </nav>
    <div class="top-acts">
      <button id="deals-btn" class="ghost msg-btn" type="button" data-ver="${esc(dealsVer)}" title="站内活动与免费白嫖情报" aria-label="打开活动与免费消息窗口" aria-haspopup="dialog" aria-expanded="false"><svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg><span class="msg-dot" hidden aria-hidden="true"></span></button>
      <button id="vault-btn" class="ghost vault-top-btn" type="button" data-vault-open="1" title="实战工作台：本地加密密码本 · 分屏注册 · 存 Key 一键测模型" aria-label="打开实战工作台与本地密码本">🔑<span class="vault-badge" id="vault-cnt" hidden>0</span></button>
      <button id="theme" class="ghost" type="button" title="切换深浅色" aria-label="切换深浅色">◐</button>
    </div>
  </div>
</header>
<main class="wrap">
<nav class="crumbs" aria-label="面包屑"><a href="/">首页</a> / <a href="/stations/">站点排行</a> / <span>${esc(dom)}</span></nav>
<section class="hero sm st-hero st-hero-dense">
  <div class="st-head-row">
    <h1>${esc(name)}<span class="dom-tag">${esc(dom)}</span><span class="st-arch-k">基础建档 · 未公开报价</span></h1>
    <div class="st-meta">
      <span class="stage s0">Stage 0 · 仅建档</span>${sysBadge} <span class="badge warn">${esc(reason)}</span>
      <a class="ext" href="https://${esc(dom)}" target="_blank" rel="noopener noreferrer nofollow">访问官网 →</a>${peekBtn}
      <button type="button" class="mkt-abtn brw" data-mini-browse="${esc(dom)}" data-mini-name="${esc(name)}">🌐 站内开窗登录</button>
      <button type="button" class="mkt-abtn" data-mkt-open="rev" data-dom="${esc(dom)}" data-rev-dom="${esc(dom)}">💬 点评</button>
      <button type="button" class="mkt-abtn" data-vault-add="${esc(dom)}" data-vault-name="${esc(name)}">🔑 进实战舱</button>
      <button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="${esc(dom)}">现场测 Key</button>
      <a class="btn sm primary" href="/verify/?station=${encodeURIComponent(dom)}#kv-section">深度验真 →</a>
    </div>
  </div>
</section>
${verifHtml}
<div class="callout">
  <p><b>为什么这里没有公开价目表？</b> 本站只采集匿名只读公开价格接口，绝不登录或绕过验证码/WAF。最近一次巡检（${esc(lastAt)} 北京时间）确认 <code>${esc(gwUrl)}</code> 属于 <b>${esc(sysTxt || "中转站")}</b>，但未开放匿名报价，因此按 <b>Stage 0</b> 保留基础档案，不参与价格对比和榜单评分。</p>
  <p>如果你手里有该站 Key，可直接点上方按钮去 <a href="/verify/?station=${encodeURIComponent(dom)}#kv-section">模型验真台</a> 拉取可用模型、测速防掉包；如果你是该站站长，可按 <a href="/submit/">收录与接口开放说明</a> 开启只读价格接口自动升级至 Stage 1，或前往 <a href="/merchant/">商家入驻认领中心</a> 完成域名验证并发布官方活动。</p>
</div>
${catalogHtml}
${shotsDrawer}
${crowdPanelHtml}
<section class="deep-card live-rev-sec" data-live-rev-mount="${esc(dom)}" data-live-rev-name="${esc(name)}">
  <div class="cr-head"><div class="cr-head-l"><h3>社区实时口碑与实测点评</h3><span class="cr-stat muted">真实用户提交后即时同步全站</span></div>
  <button type="button" class="mkt-abtn go" data-mkt-open="rev" data-dom="${esc(dom)}">✍️ 写一条点评</button></div>
  <div class="live-rev-list" data-live-rev-list><p class="muted">加载最新口碑中…</p></div>
</section>
</main>
<footer class="foot">
  <div class="wrap">
    <p>没有经过真实调用实测的站点最高只给 B 级（74 分），实测达标才能拿到 A / S 级。大额充值前请先小额测试。</p>
    <p>索引生成于 ${esc(builtAt)}（北京时间）· <a href="/scenes/">场景选站</a> · <a href="/calc/">月度算账器</a> · <a href="/verify/">模型验真</a> · <a href="/about/">评分方法与利益披露</a> · <a href="/submit/">提交收录 / 纠错</a> · <a href="/merchant/">商家认领与合作</a> · <a href="/en/">English</a> · <a href="/sitemap.xml">Sitemap</a></p>
  </div>
</footer>
<script src="/assets/app.js${ver}" defer></script>
</body>
</html>`;
}

export async function onRequestGet(context) {
  // Let static Stage 1 station pages (`dist/site/<domain>/index.html`) always take priority.
  const staticRes = await context.next();
  if (staticRes && staticRes.status !== 404) {
    return staticRes;
  }
  const slug = context.params && context.params.slug;
  const parts = Array.isArray(slug) ? slug.filter(Boolean) : (slug ? [slug] : []);
  if (parts.length !== 1) return staticRes;

  let dom = "";
  try {
    dom = decodeURIComponent(parts[0]).trim().toLowerCase();
  } catch {
    return staticRes;
  }
  if (!dom || dom.includes("/") || dom.includes("..")) return staticRes;

  const idx = await loadIndex(context);
  const rec = idx && idx.stations ? idx.stations[dom] : null;
  if (!rec) return staticRes;

  const html = renderStage0Html(dom, rec, idx);
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=1800",
    },
  });
}
