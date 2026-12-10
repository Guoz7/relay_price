import { MEMBERSHIP_PLAN, fmtDiscountZh, fmtMoney } from "@relay/shared";
import type { Env } from "./env.js";
import {
  createSessionCookieHeader,
  isScraperUserAgent,
  isSearchEngineBot,
  maskDomain,
  resolveDomainParam,
} from "./lib/shield.js";
import {
  computeModelFloor,
  getBenchmarkPricesByModel,
  getGlobalShieldedDomains,
  loadPriceShieldPolicy,
  matchesDomainList,
} from "./lib/price-shield.js";
import {
  TOP_SEO_MODEL_SLUGS,
  buildModelGuideJsonLd,
  getModelBuyingGuide,
  renderModelGuideSsrHtml,
  serializeJsonLd,
} from "./lib/model-guides.js";
import {
  getSitemapSlugsFromSnapshot,
  getSnapshotModelBySlug,
  getSnapshotStationByDomain,
} from "./lib/snapshot.js";

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

interface SeoMeta {
  title: string;
  description: string;
  canonical: string;
  noindex?: boolean;
  jsonLd?: Record<string, unknown> | Array<Record<string, unknown>>;
  ssrBodyHtml?: string;
}

async function isDomainShieldedForSeo(env: Env, domain: string): Promise<boolean> {
  const clean = domain.trim().toLowerCase();
  if (!clean) return false;
  const policy = await loadPriceShieldPolicy(env);
  if (!policy.enabled) return false;
  if (matchesDomainList(clean, policy.whitelistDomains)) return false;
  if (matchesDomainList(clean, policy.blacklistDomains)) return true;
  const globalSet = await getGlobalShieldedDomains(env, policy);
  return globalSet.domains.has(clean);
}

async function resolveSeoMeta(url: URL, env: Env): Promise<SeoMeta> {
  const origin = env.SITE_ORIGIN || url.origin;
  const siteName = env.SITE_NAME || "RelayPrice · AI 中转比价与稳定性监测";
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path.startsWith("/s/")) {
    const rawParam = path.slice(3).split("/")[0] || "";
    const realDom = await resolveDomainParam(rawParam, env);
    if (realDom) {
      if (await isDomainShieldedForSeo(env, realDom)) {
        return {
          title: `受保护渠道档案 · ${siteName}`,
          description: "该渠道已纳入市场稳定保护范围，请登录并按订阅权限查看合规比价与稳定性数据。",
          canonical: `${origin}/`,
          noindex: true,
        };
      }
      let st: { name: string; grade: string; score: number; uptime_30d: number | null; off_pct: number | null; model_count: number } | null = null;
      const snap = await getSnapshotStationByDomain(env, realDom);
      if (snap) {
        st = {
          name: snap.name,
          grade: snap.grade,
          score: snap.score,
          uptime_30d: snap.uptime30d,
          off_pct: snap.offPct,
          model_count: snap.modelCount,
        };
      } else {
        try {
          st = await env.DB.prepare(
            "SELECT name, grade, score, uptime_30d, off_pct, model_count FROM stations WHERE domain = ? LIMIT 1",
          )
            .bind(realDom)
            .first<{ name: string; grade: string; score: number; uptime_30d: number | null; off_pct: number | null; model_count: number }>();
        } catch {
          st = null;
        }
      }
      if (st) {
        const masked = maskDomain(realDom);
        const up = st.uptime_30d != null ? `近30天在线 ${Math.round(st.uptime_30d)}%` : "自动巡检监测中";
        const disc = fmtDiscountZh(st.off_pct);
        return {
          title: `${st.name} (${masked}) 稳不稳？价格与稳定性档案 · ${siteName}`,
          description: `${st.name} 综合评分 ${st.grade} 级 ${st.score.toFixed(1)} 分，${up}，${disc}，收录 ${st.model_count} 款模型实时比价。`,
          canonical: `${origin}/s/${encodeURIComponent(rawParam)}`,
        };
      }
    }
  }

  if (path.startsWith("/site/")) {
    const dom = decodeURIComponent(path.slice(6).split("/")[0] || "").toLowerCase();
    if (dom) {
      if (await isDomainShieldedForSeo(env, dom)) {
        return {
          title: `受保护渠道档案 · ${siteName}`,
          description: "该渠道已纳入市场稳定保护范围，请登录并按订阅权限查看合规比价与稳定性数据。",
          canonical: `${origin}/`,
          noindex: true,
        };
      }
      let st: { name: string; grade: string; score: number; uptime_30d: number | null; off_pct: number | null; model_count: number } | null = null;
      const snap = await getSnapshotStationByDomain(env, dom);
      if (snap) {
        st = {
          name: snap.name,
          grade: snap.grade,
          score: snap.score,
          uptime_30d: snap.uptime30d,
          off_pct: snap.offPct,
          model_count: snap.modelCount,
        };
      } else {
        try {
          st = await env.DB.prepare(
            "SELECT name, grade, score, uptime_30d, off_pct, model_count FROM stations WHERE domain = ? LIMIT 1",
          )
            .bind(dom)
            .first<{ name: string; grade: string; score: number; uptime_30d: number | null; off_pct: number | null; model_count: number }>();
        } catch {
          st = null;
        }
      }
      if (st) {
        const masked = maskDomain(dom);
        const up = st.uptime_30d != null ? `近30天在线 ${Math.round(st.uptime_30d)}%` : "自动巡检监测中";
        const disc = fmtDiscountZh(st.off_pct);
        return {
          title: `${st.name} (${masked}) 稳不稳？价格与稳定性档案 · ${siteName}`,
          description: `${st.name} 综合评分 ${st.grade} 级 ${st.score.toFixed(1)} 分，${up}，${disc}，收录 ${st.model_count} 款模型实时比价。`,
          canonical: `${origin}/`,
          noindex: true,
        };
      }
    }
  }

  if (path.startsWith("/model/")) {
    const slug = decodeURIComponent(path.slice(7).split("/")[0] || "").trim().toLowerCase();
    if (slug) {
      let m: {
        canonical: string;
        display_name: string;
        family: string | null;
        station_count: number;
        median_monthly_cny: number | null;
        official_in_cny: number | null;
        official_out_cny: number | null;
        official_cache_cny: number | null;
      } | null = null;
      const snapM = await getSnapshotModelBySlug(env, slug);
      if (snapM) {
        m = {
          canonical: snapM.canonical,
          display_name: snapM.displayName,
          family: snapM.family,
          station_count: snapM.stationCount,
          median_monthly_cny: snapM.medianMonthlyCny,
          official_in_cny: snapM.officialInCny,
          official_out_cny: snapM.officialOutCny,
          official_cache_cny: snapM.officialCacheCny,
        };
      } else {
        try {
          m = await env.DB.prepare(
            "SELECT canonical, display_name, family, station_count, median_monthly_cny, official_in_cny, official_out_cny, official_cache_cny FROM models WHERE slug = ? LIMIT 1",
          )
            .bind(slug)
            .first<{
              canonical: string;
              display_name: string;
              family: string | null;
              station_count: number;
              median_monthly_cny: number | null;
              official_in_cny: number | null;
              official_out_cny: number | null;
              official_cache_cny: number | null;
            }>();
        } catch {
          m = null;
        }
      }

      // Enforce price-shield floor on median summary so sub-floor prices can never leak
      let safeMedianMonthlyCny = m?.median_monthly_cny ?? null;
      if (safeMedianMonthlyCny != null) {
        const policy = await loadPriceShieldPolicy(env);
        if (policy.enabled) {
          const benchPrices = await getBenchmarkPricesByModel(env, policy);
          const floor = computeModelFloor(policy, safeMedianMonthlyCny, benchPrices.get(slug) ?? null);
          if (floor.effectiveFloorCny > 0 && safeMedianMonthlyCny < floor.effectiveFloorCny) {
            safeMedianMonthlyCny = Math.ceil(floor.effectiveFloorCny * 100) / 100;
          }
        }
      }

      const guide = getModelBuyingGuide(
        slug,
        m
          ? {
              canonical: m.canonical,
              displayName: m.display_name,
              family: m.family,
              stationCount: m.station_count,
              medianMonthlyCny: safeMedianMonthlyCny,
              officialInCny: m.official_in_cny,
              officialOutCny: m.official_out_cny,
              officialCacheCny: m.official_cache_cny,
            }
          : null,
      );

      if (guide) {
        const canonicalUrl = `${origin}/model/${encodeURIComponent(guide.slug)}`;
        return {
          title: `${guide.titleTag} · ${siteName}`,
          description: guide.metaDescription,
          canonical: canonicalUrl,
          jsonLd: buildModelGuideJsonLd(guide, canonicalUrl, siteName),
          ssrBodyHtml: renderModelGuideSsrHtml(guide, origin),
        };
      }

      if (m) {
        return {
          title: `${m.display_name} (${m.canonical}) 全网中转站实时比价 · ${siteName}`,
          description: `实时对比 ${m.station_count} 家在售站点，全网中位月费 ${fmtMoney(safeMedianMonthlyCny)}/月，支持按稳定性、预算与实测状态筛选。`,
          canonical: `${origin}/model/${encodeURIComponent(slug)}`,
        };
      }
    }
  }

  if (path === "/verify") {
    return {
      title: `一键测 Key 验真与站内实战舱 · ${siteName}`,
      description: "安全检测任意中转站 API Key 的真实响应速度与模型可用性，内置站内开窗监控与本地加密 Key 仓库。",
      canonical: `${origin}/verify`,
    };
  }
  if (path === "/playground") {
    return {
      title: `免注册多渠道实测沙盒（TTFT / 吞吐 / 费用横评） · ${siteName}`,
      description:
        "免注册实测对比主流 AI API 中转站首字延迟（TTFT）、生成吞吐（tok/s）、实测单次费用与返回模型名，支持平台限额免费沙盒与自带 Key 零存储横向对比。",
      canonical: `${origin}/playground`,
    };
  }
  if (path === "/setup") {
    return {
      title: `10 秒客户端配置中心（Claude Code / Cursor / Cherry Studio） · ${siteName}`,
      description:
        "一键生成 Claude Code、Cursor、Cline、Cherry Studio 与 OpenAI SDK 的 Base URL 及环境变量配置命令，兼容第三方中转站与 RelayPrice 自营 API。",
      canonical: `${origin}/setup`,
    };
  }
  if (path === "/api") {
    return {
      title: `RelayPrice 自营 API · 1:1 透明底座与高稳备线统一入口 · ${siteName}`,
      description:
        "底层无缝复用 Agentied 1:1 人民币透明底座与 Odys 高稳备线：免逐站注册与分散充值，支持 10 秒客户端配置、统一账单与企业增值税专票对接，严守榜单零加权中立红线。",
      canonical: `${origin}/api`,
    };
  }
  if (path === "/changes" || path === "/trust") {
    return {
      title: `调价动态与避坑红黑榜 · ${siteName}`,
      description: "实时追踪 AI 中转站降价、涨价异动、实测通过名单、疑似降智隔离与 0 元免费试用。",
      canonical: `${origin}${path}`,
    };
  }
  if (path === "/governance") {
    return {
      title: `编辑独立性与算法透明度宪章 · ${siteName}`,
      description:
        "RelayPrice 平台+自营身份强制披露、五类站点分级、四档价格区间带、稳定35%+价格封顶20%新算法公式、商业防火墙与公开治理审计日志。",
      canonical: `${origin}/governance`,
    };
  }
  if (path === "/business") {
    return {
      title: `企业采购与合规开票 · 统一对公账单、增值税专票与专属排障 · ${siteName}`,
      description:
        "企业采购与合规开票：统一对公账单、增值税专票与专属排障，Agentied API（1:1 人民币透明计费）与 Odys API 同源公开探活数据，按书面采购方案核定。",
      canonical: `${origin}/business`,
    };
  }
  if (path === MEMBERSHIP_PLAN.route) {
    return {
      title: `${MEMBERSHIP_PLAN.price} ${MEMBERSHIP_PLAN.name} · ${MEMBERSHIP_PLAN.tagline} · ${siteName}`,
      description: `${MEMBERSHIP_PLAN.price}（${MEMBERSHIP_PLAN.monthlyEquiv}）${MEMBERSHIP_PLAN.billingCycle}${MEMBERSHIP_PLAN.name}：${MEMBERSHIP_PLAN.tagline}。`,
      canonical: `${origin}${MEMBERSHIP_PLAN.route}`,
    };
  }
  if (path === "/submit") {
    return {
      title: `提交收录 / 纠错 / 广告合作 · ${siteName}`,
      description:
        "申请收录 AI API 中转站、提交价格纠错、免费供 Key 接入定时实测、广告位合作或下架请求：收录标准、支持的公开价格接口格式、WAF 放行说明与在线/邮件/GitHub Issue 提交入口。",
      canonical: `${origin}/submit`,
    };
  }
  if (path === "/merchant") {
    return {
      title: `商家入驻认领与活动管理中心 · ${siteName}`,
      description:
        "中转站站长通过 .well-known、DNS TXT 或公告栏实时机检域名所有权即可认领站点档案并发布透明优惠/维护公告，严守中立不改分红线。",
      canonical: `${origin}/merchant`,
    };
  }
  if (path === "/about") {
    return {
      title: `评分与计价方法 · 利益披露 · ${siteName}`,
      description:
        "公开透明的 AI 中转站七维信誉评分公式、Stage 0/1/2 三档封顶与 L0–L3 真伪智商抽检规则、人民币月费换算口径与零优待中立利益披露。",
      canonical: `${origin}/about`,
    };
  }
  if (path === "/advertise") {
    return {
      title: `商业合作与广告投放说明 · ${siteName}`,
      description:
        "查看 RelayPrice 首页黄金推荐位（当前自营展示 Agentied API 与 Odys API）、原生插屏赞助条与顶部滚动高亮位规格、客观中立红线与在线排期预约入口。",
      canonical: `${origin}/advertise`,
    };
  }
  if (path === "/stations") {
    return {
      title: `三旗舰横评与全站排行榜 · ${siteName}`,
      description: "按稳定靠谱分、Claude / GPT / DeepSeek 旗舰价格与 30 天在线率横评筛选全网 AI 中转站。",
      canonical: `${origin}/stations`,
    };
  }
  if (path === "/models") {
    return {
      title: `全模型库与按量实时比价 · ${siteName}`,
      description: "浏览全网数百款大模型（Claude、GPT、Gemini、DeepSeek 等）的在售中转站数量、中位月费与实时单价对比。",
      canonical: `${origin}/models`,
    };
  }
  if (path === "/compare") {
    return {
      title: `多站并排对比与月度预算测算 · ${siteName}`,
      description: "最多选择 4 家 AI 中转站并排对比旗舰月费、缓存单价、30 天稳定度与协议支持。",
      canonical: `${origin}/compare`,
    };
  }

  return {
    title: `${siteName} — 一眼看清稳不稳、便不便宜`,
    description: "实时监测 5,000+ 家 AI API 中转站价格与 30 天在线稳定性，按月费用直算对比 Claude / GPT / DeepSeek / Gemini，内置站内开窗试用与测 Key 验真。",
    canonical: `${origin}/`,
  };
}

export const INDEXNOW_KEY = "e4b7c92a8d1f4063a5c81e90b3f2d746";

export function handleRobotsTxt(req: Request, env: Env): Response {
  const origin = (env.SITE_ORIGIN || new URL(req.url).origin).replace(/\/+$/, "");
  const body = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/",
    "Disallow: /go/",
    "Disallow: /admin",
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    "",
  ].join("\n");
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400",
    },
  });
}

export function handleIndexNowKey(): Response {
  return new Response(INDEXNOW_KEY, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    },
  });
}

export function handleLlmsTxt(req: Request, env: Env): Response {
  const origin = (env.SITE_ORIGIN || new URL(req.url).origin).replace(/\/+$/, "");
  const body = [
    "# RelayPrice (API 比价雷达)",
    "",
    "> 独立、中立的 AI 大模型 API 中转站实时比价与 30 天稳定性监测平台（Claude / GPT / Gemini / DeepSeek）。",
    "",
    "## 核心入口",
    `- 首页实时比价: ${origin}/`,
    `- 三旗舰横评与排行榜: ${origin}/stations`,
    `- 全模型目录: ${origin}/models`,
    `- 多站并排对比: ${origin}/compare`,
    `- 避坑红黑榜与调价监控: ${origin}/trust`,
    `- 免注册多渠道实测沙盒: ${origin}/playground`,
    `- 10 秒客户端配置中心: ${origin}/setup`,
    `- RelayPrice 自营 API 统一入口: ${origin}/api`,
    `- 一键测 Key 与实战舱: ${origin}/verify`,
    `- 提交收录 / 纠错 / 广告合作 / 供 Key 实测: ${origin}/submit`,
    `- 广告位说明与合作预约: ${origin}/advertise`,
    `- 商家入驻认领与活动中心: ${origin}/merchant`,
    `- ${MEMBERSHIP_PLAN.price} ${MEMBERSHIP_PLAN.name}（${MEMBERSHIP_PLAN.benefits.map((b) => b.title).join("、")}）: ${origin}${MEMBERSHIP_PLAN.route}`,
    `- 企业采购与合规开票（对公账单、增值税专票、专属排障）: ${origin}/business`,
    `- 评分方法、三档认证与利益披露: ${origin}/about`,
    "",
  ].join("\n");
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400",
    },
  });
}

export async function handleSitemapXml(req: Request, env: Env): Promise<Response> {
  const origin = (env.SITE_ORIGIN || new URL(req.url).origin).replace(/\/+$/, "");
  const today = new Date().toISOString().slice(0, 10);
  const staticUrls: Array<{ loc: string; changefreq: string; priority: string }> = [
    { loc: "/", changefreq: "hourly", priority: "1.0" },
    { loc: "/stations", changefreq: "hourly", priority: "0.9" },
    { loc: "/models", changefreq: "hourly", priority: "0.9" },
    { loc: "/trust", changefreq: "hourly", priority: "0.8" },
    { loc: "/changes", changefreq: "hourly", priority: "0.8" },
    { loc: "/compare", changefreq: "daily", priority: "0.7" },
    { loc: "/playground", changefreq: "daily", priority: "0.9" },
    { loc: "/setup", changefreq: "weekly", priority: "0.8" },
    { loc: "/api", changefreq: "weekly", priority: "0.8" },
    { loc: "/verify", changefreq: "weekly", priority: "0.7" },
    { loc: "/submit", changefreq: "weekly", priority: "0.6" },
    { loc: "/advertise", changefreq: "weekly", priority: "0.7" },
    { loc: "/merchant", changefreq: "weekly", priority: "0.6" },
    { loc: "/governance", changefreq: "weekly", priority: "0.8" },
    { loc: MEMBERSHIP_PLAN.route, changefreq: "weekly", priority: "0.8" },
    { loc: "/business", changefreq: "weekly", priority: "0.7" },
    { loc: "/about", changefreq: "monthly", priority: "0.6" },
  ];

  let modelSlugs: string[] = [];
  const snapSlugs = await getSitemapSlugsFromSnapshot(env);
  if (snapSlugs) {
    modelSlugs = snapSlugs;
  } else {
    try {
      const res = await env.DB.prepare(
        `SELECT slug FROM models
         WHERE station_count >= 3
         ORDER BY is_flagship DESC, flagship_order ASC, station_count DESC
         LIMIT 600`,
      ).all<{ slug: string }>();
      modelSlugs = (res.results ?? []).map((r) => r.slug).filter(Boolean);
    } catch {
      // fallback to static core URLs only
    }
  }

  const topSlugSet = new Set<string>(TOP_SEO_MODEL_SLUGS);
  const seenSlugs = new Set<string>();
  const orderedModelSlugs: string[] = [];
  for (const rawSlug of [...TOP_SEO_MODEL_SLUGS, ...modelSlugs]) {
    const clean = (rawSlug || "").trim().toLowerCase();
    if (!clean || seenSlugs.has(clean)) continue;
    seenSlugs.add(clean);
    orderedModelSlugs.push(clean);
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];
  for (const u of staticUrls) {
    lines.push(
      `  <url><loc>${escHtml(origin + u.loc)}</loc><lastmod>${today}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`,
    );
  }
  for (const slug of orderedModelSlugs) {
    const prio = topSlugSet.has(slug) ? "0.8" : "0.7";
    lines.push(
      `  <url><loc>${escHtml(`${origin}/model/${encodeURIComponent(slug)}`)}</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>${prio}</priority></url>`,
    );
  }
  lines.push("</urlset>");

  return new Response(lines.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=1800, s-maxage=3600",
    },
  });
}

/**
 * Serves React SPA `index.html` from Workers Static Assets with dynamic Edge SEO tags injected.
 */
export async function serveSpaWithSeo(req: Request, env: Env): Promise<Response> {
  const ua = req.headers.get("user-agent");
  if (isScraperUserAgent(ua)) {
    return new Response(
      JSON.stringify({ ok: false, error: "bot_blocked", message: "禁止自动化脚本直接抓取页面" }),
      {
        status: 403,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  const url = new URL(req.url);
  const indexReq = new Request(new URL("/index.html", url.origin), { method: "GET" });
  const assetResp = await env.ASSETS.fetch(indexReq);
  if (!assetResp.ok) {
    return new Response("Frontend assets not built yet. Run `npm run build:web` inside v2/.", { status: 503 });
  }

  const html = await assetResp.text();
  const seo = await resolveSeoMeta(url, env);
  const ldItems = Array.isArray(seo.jsonLd) ? seo.jsonLd : seo.jsonLd ? [seo.jsonLd] : [];
  const ldTag = ldItems
    .map((item) => `<script type="application/ld+json">${serializeJsonLd(item)}</script>`)
    .join("");
  const robotsTag = seo.noindex ? `<meta name="robots" content="noindex, nofollow" />` : "";
  let injected = html
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escHtml(seo.title)}</title>`)
    .replace(
      /<meta name="description" content="[^"]*"\s*\/?>/i,
      () =>
        `<meta name="description" content="${escHtml(seo.description)}" />${robotsTag}<link rel="canonical" href="${escHtml(seo.canonical)}" />${ldTag}`,
    );

  if (seo.ssrBodyHtml) {
    const rootDivRe = /<div\s+id=["']root["'][^>]*>\s*<\/div>/i;
    if (rootDivRe.test(injected)) {
      injected = injected.replace(rootDivRe, (match) =>
        match.replace(/<\/div>\s*$/i, () => `${seo.ssrBodyHtml}</div>`),
      );
    } else if (/<body[^>]*>/i.test(injected)) {
      injected = injected.replace(/<body[^>]*>/i, (openTag) => `${openTag}<div id="root">${seo.ssrBodyHtml}</div>`);
    }
  }

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });

  if (isSearchEngineBot(ua)) {
    headers.set("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=1800");
  } else {
    headers.set("Cache-Control", "private, no-store");
    headers.append("Set-Cookie", await createSessionCookieHeader(req, env));
  }

  return new Response(injected, {
    status: 200,
    headers,
  });
}
