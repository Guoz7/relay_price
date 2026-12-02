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
  // rec tuple: [display_name, http_status, system, gateway_ok, gateway_url, last_attempt_cst, verif?, shots?]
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
  const title = `${name} 靠谱吗？站点档案（未公开报价 · Stage 0） | ${siteName}`;
  const desc = `${name}（${dom}）AI API 中转站基础档案：${reason}，当前为 Stage 0 仅建档状态，支持上传 Key 实测可用模型与防掉包。`;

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
<script>try{var t=localStorage.getItem("rc_theme");if(t==="dark"||(!t&&matchMedia("(prefers-color-scheme:dark)").matches))document.documentElement.dataset.theme="dark"}catch(e){}</script>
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
      <a href="/start/">新手上手</a><a href="/scenes/">场景</a><a href="/calc/">算账</a><a href="/stations/">排行</a><a href="/trial/">试水</a><a href="/trust/">避坑</a><details class="nav-more"><summary>更多</summary><div class="nav-menu"><a href="/verify/">验真</a><a href="/compare/">对比</a><a href="/models/">模型</a><a href="/leaderboard/">榜单</a><a href="/changes/">调价</a><a href="/about/">方法</a><a href="/submit/">收录</a><a href="/en/" title="English Overview">EN</a></div></details>
    </nav>
    <div class="top-acts">
      <button id="deals-btn" class="ghost msg-btn" type="button" data-ver="${esc(dealsVer)}" title="站内活动与免费白嫖情报" aria-label="打开活动与免费消息窗口" aria-haspopup="dialog" aria-expanded="false"><svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg><span class="msg-dot" hidden aria-hidden="true"></span></button>
      <button id="theme" class="ghost" type="button" title="切换深浅色" aria-label="切换深浅色">◐</button>
    </div>
  </div>
</header>
<main class="wrap">
<nav class="crumbs" aria-label="面包屑"><a href="/">首页</a> / <a href="/stations/">站点排行</a> / <span>${esc(dom)}</span></nav>
<section class="hero sm">
  <p class="eyebrow">站点档案 · Stage 0 · 仅建档</p>
  <h1>${esc(name)} 靠谱吗？ <small>仅建档 · 未公开报价</small></h1>
  <p class="lead"><span class="stage s0">Stage 0 · 仅建档</span>${sysBadge} <span class="badge warn">${esc(reason)}</span></p>
  <p class="st-meta"><a class="btn sm primary" href="/verify/?station=${encodeURIComponent(dom)}#kv-section">上传我的 Key 测这家站 →</a> <a class="ext" href="https://${esc(dom)}" target="_blank" rel="noopener noreferrer nofollow">访问原站 →</a>${peekBtn}</p>
</section>
${verifHtml}
<div class="callout">
  <p><b>为什么这里没有公开价目表？</b> 本站只采集匿名只读公开价格接口，绝不登录或绕过验证码/WAF。最近一次巡检（${esc(lastAt)} 北京时间）确认 <code>${esc(gwUrl)}</code> 属于 <b>${esc(sysTxt || "中转站")}</b>，但未开放匿名报价，因此按 <b>Stage 0</b> 保留基础档案，不参与价格对比和榜单评分。</p>
  <p>如果你手里有该站 Key，可直接点上方按钮去 <a href="/verify/?station=${encodeURIComponent(dom)}#kv-section">模型验真台</a> 拉取可用模型、测速防掉包；如果你是该站站长，可按 <a href="/submit/">收录与接口开放说明</a> 开启只读价格接口后自动升级至 Stage 1。</p>
</div>
${shotsDrawer}
</main>
<footer class="foot">
  <div class="wrap">
    <p>没有经过真实调用实测的站点最高只给 B 级（74 分），实测达标才能拿到 A / S 级。大额充值前请先小额测试。</p>
    <p>索引生成于 ${esc(builtAt)}（北京时间）· <a href="/scenes/">场景选站</a> · <a href="/calc/">月度算账器</a> · <a href="/verify/">模型验真</a> · <a href="/about/">评分方法与利益披露</a> · <a href="/submit/">提交收录 / 纠错</a> · <a href="/en/">English</a> · <a href="/sitemap.xml">Sitemap</a></p>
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
