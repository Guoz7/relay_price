import { fmtDiscountZh } from "@relay/shared";
import type { Env } from "./env.js";
import {
  createSessionCookieHeader,
  isScraperUserAgent,
  isSearchEngineBot,
  maskDomain,
  resolveDomainParam,
} from "./lib/shield.js";
import {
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
  loadCoreSnapshot,
} from "./lib/snapshot.js";

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function normalizeOrigin(env: Env, url: URL): string {
  return (env.SITE_ORIGIN || url.origin).replace(/\/+$/, "");
}

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

interface SeoMeta {
  title: string;
  description: string;
  canonical: string;
  status?: number;
  noindex?: boolean;
  ogType?: string;
  jsonLd?: Record<string, unknown> | Array<Record<string, unknown>>;
  ssrBodyHtml?: string;
}

const HUB_SSR_PATHS = new Set(["/", "/models", "/stations", "/free", "/leaderboard", "/compare"]);
const HUB_BREADCRUMB_LABELS: Record<string, string> = {
  "/": "首页",
  "/models": "全模型比价库",
  "/stations": "AI API 中转站排行榜",
  "/free": "公益免费专区",
  "/leaderboard": "AI API 中转站排行榜",
  "/compare": "多站并排对比",
};

function buildHubJsonLd(origin: string, path: string, siteName: string): Array<Record<string, unknown>> {
  const websiteLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: siteName,
    url: `${origin}/`,
    inLanguage: "zh-CN",
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${origin}/?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
  };
  const organizationLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: siteName,
    url: `${origin}/`,
    logo: `${origin}/favicon.svg`,
    description: "AI API 中转站公开报价比价、30 天稳定性监测与实测验证平台",
  };
  const itemListElement: Array<Record<string, unknown>> = [
    {
      "@type": "ListItem",
      position: 1,
      name: "首页",
      item: `${origin}/`,
    },
  ];
  if (path !== "/") {
    itemListElement.push({
      "@type": "ListItem",
      position: 2,
      name: HUB_BREADCRUMB_LABELS[path] || path,
      item: `${origin}${path}`,
    });
  }
  const breadcrumbLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement,
  };
  return [websiteLd, organizationLd, breadcrumbLd];
}

function buildHubNavHtml(origin: string, heading?: string, summary?: string): string {
  const modelLinks = TOP_SEO_MODEL_SLUGS.map(
    (slug) =>
      `<li><a href="${escHtml(`${origin}/model/${encodeURIComponent(slug)}`)}">${escHtml(slug)}</a></li>`,
  ).join("");
  const hubLinks: Array<[string, string]> = [
    ["/", "首页实时比价"],
    ["/models", "全模型比价库"],
    ["/stations", "AI API 中转站排行榜"],
    ["/compare", "多站并排对比"],
    ["/free", "公益免费专区"],
    ["/verify", "一键测 Key 验真"],
    ["/trust", "避坑红黑榜与调价动态"],
    ["/changes", "调价动态"],
    ["/playground", "免注册实测沙盒"],
    ["/setup", "10 秒客户端配置"],
    ["/community", "实测广场"],
    ["/governance", "透明治理宪章"],
    ["/about", "评分方法与验真说明"],
  ];
  const hubAnchors = hubLinks
    .map(([href, label]) => `<a href="${escHtml(`${origin}${href}`)}">${escHtml(label)}</a>`)
    .join(" · ");
  const parts: string[] = [
    `<nav aria-label="热门模型与导航索引" id="rp-ssr-hub" class="mx-auto max-w-6xl px-4 py-6 text-sm text-slate-800 dark:text-slate-200">`,
  ];
  if (heading) {
    parts.push(`<h1 class="text-xl font-bold">${escHtml(heading)}</h1>`);
  }
  if (summary) {
    parts.push(`<p class="mt-2 leading-6">${escHtml(summary)}</p>`);
  }
  parts.push(
    `<h2 class="mt-4 font-semibold">热门模型比价入口</h2>`,
    `<ul class="mt-1 flex flex-wrap gap-2">${modelLinks}</ul>`,
    `<p class="mt-3">站内导航：${hubAnchors}</p>`,
    `</nav>`,
  );
  return parts.join("\n");
}

function withHubSeo(meta: SeoMeta, path: string, origin: string, siteName: string): SeoMeta {
  if (!HUB_SSR_PATHS.has(path)) return meta;
  return {
    ...meta,
    jsonLd: buildHubJsonLd(origin, path, siteName),
    ssrBodyHtml: buildHubNavHtml(origin, meta.title, meta.description),
  };
}

function withStaticPageSsr(meta: SeoMeta, origin: string): SeoMeta {
  if (meta.ssrBodyHtml || meta.noindex) return meta;
  return {
    ...meta,
    ssrBodyHtml: buildHubNavHtml(origin, meta.title, meta.description),
  };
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
  const origin = normalizeOrigin(env, url);
  const siteName = env.SITE_NAME || "中转雷达 · AI 中转比价与稳定性监测";
  const rawPath = url.pathname;
  const normalizedPath = rawPath.replace(/\/+$/, "") || "/";
  const path = normalizedPath === "/index.html" ? "/" : normalizedPath;

  if (path.startsWith("/s/")) {
    const rawParam = path.slice(3).split("/")[0] || "";
    const decodedRaw = safeDecodeURIComponent(rawParam).trim();
    const isOpaqueToken = decodedRaw.startsWith("rp_");
    const realDom = await resolveDomainParam(rawParam, env);
    if (realDom) {
      const normalizedDom = realDom.trim().toLowerCase();
      if (await isDomainShieldedForSeo(env, normalizedDom)) {
        return {
          title: `受保护渠道档案 · ${siteName}`,
          description: "该渠道已纳入市场稳定保护范围，请登录并按订阅权限查看合规比价与稳定性数据。",
          canonical: "",
          noindex: true,
        };
      }
      let st: { name: string; grade: string; score: number; uptime_30d: number | null; off_pct: number | null; model_count: number } | null = null;
      const snap = await getSnapshotStationByDomain(env, normalizedDom);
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
            .bind(normalizedDom)
            .first<{ name: string; grade: string; score: number; uptime_30d: number | null; off_pct: number | null; model_count: number }>();
        } catch {
          st = null;
        }
      }
      const canonicalSlug = isOpaqueToken ? decodedRaw : normalizedDom;
      const canonicalUrl = `${origin}/s/${encodeURIComponent(canonicalSlug)}`;
      if (st) {
        const masked = maskDomain(normalizedDom);
        const up = st.uptime_30d != null ? `近30天在线 ${Math.round(st.uptime_30d)}%` : "自动巡检监测中";
        const disc = fmtDiscountZh(st.off_pct);
        return {
          title: `${st.name} (${masked}) 稳不稳？价格与稳定性档案 · ${siteName}`,
          description: `${st.name} 综合评分 ${st.grade} 级 ${st.score.toFixed(1)} 分，${up}，${disc}，收录 ${st.model_count} 款模型实时比价。`,
          canonical: canonicalUrl,
        };
      }
      return {
        title: `站点档案待核实 · ${siteName}`,
        description: "该站点档案暂未收录或仍在核实中，请返回首页查看已收录 AI API 中转站的公开单价与 30 天稳定性监测。",
        canonical: canonicalUrl,
        status: 404,
        noindex: true,
      };
    }
  }

  if (path.startsWith("/site/")) {
    const dom = safeDecodeURIComponent(path.slice(6).split("/")[0] || "").trim().toLowerCase();
    if (dom) {
      if (await isDomainShieldedForSeo(env, dom)) {
        return {
          title: `受保护渠道档案 · ${siteName}`,
          description: "该渠道已纳入市场稳定保护范围，请登录并按订阅权限查看合规比价与稳定性数据。",
          canonical: "",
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
      const canonicalUrl = `${origin}/site/${encodeURIComponent(dom)}`;
      if (st) {
        const masked = maskDomain(dom);
        const up = st.uptime_30d != null ? `近30天在线 ${Math.round(st.uptime_30d)}%` : "自动巡检监测中";
        const disc = fmtDiscountZh(st.off_pct);
        return {
          title: `${st.name} (${masked}) 稳不稳？价格与稳定性档案 · ${siteName}`,
          description: `${st.name} 综合评分 ${st.grade} 级 ${st.score.toFixed(1)} 分，${up}，${disc}，收录 ${st.model_count} 款模型实时比价。`,
          canonical: canonicalUrl,
          noindex: true,
        };
      }
      return {
        title: `站点档案待核实 · ${siteName}`,
        description: "该站点档案暂未收录或仍在核实中，请返回首页查看已收录 AI API 中转站的公开单价与 30 天稳定性监测。",
        canonical: canonicalUrl,
        status: 404,
        noindex: true,
      };
    }
  }

  if (path.startsWith("/model/")) {
    const slug = safeDecodeURIComponent(path.slice(7).split("/")[0] || "").trim().toLowerCase();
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

      // Low prices are never rewritten or hidden: only an explicit safety/fraud blacklist hides a station.
      const safeMedianMonthlyCny = m?.median_monthly_cny ?? null;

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
          ogType: "article",
          jsonLd: buildModelGuideJsonLd(guide, canonicalUrl, siteName, `${origin}/og-cover.png`),
          ssrBodyHtml: renderModelGuideSsrHtml(guide, origin),
        };
      }

      if (m) {
        return {
          title: `${m.display_name} (${m.canonical}) API 中转公开单价与稳定性评测 · ${siteName}`,
          description: `对比 ${m.station_count} 家在售站点的每百万 Token 公开单价、30 天在线稳定性与实测验证证据，支持按稳定性、场景与实测状态筛选。`,
          canonical: `${origin}/model/${encodeURIComponent(slug)}`,
        };
      }
    }
  }

  if (path === "/free") {
    return withHubSeo(
      {
        title: `公益免费 AI API 专区（0元模型 / 注册体验金 / 每日签到） · ${siteName}`,
        description:
          "严选全网可 0 元起步、支持注册体验金与每日签到的活跃 AI API 公益站，内置站内密码本与 10 秒客户端配置，零门槛直接上手 Claude / GPT / DeepSeek / Gemini。",
        canonical: `${origin}/free`,
      },
      path,
      origin,
      siteName,
    );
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
        "一键生成 Claude Code、Cursor、Cline、Cherry Studio 与 OpenAI SDK 的 Base URL 及环境变量配置命令，兼容第三方中转站与中转雷达官方试运行通道。",
      canonical: `${origin}/setup`,
    };
  }
  if (path === "/api") {
    return {
      title: `中转雷达官方试运行通道 · 仅保留已跑通的 Agentied DeepSeek 线路 · ${siteName}`,
      description:
        "中转雷达官方试运行通道只保留已跑通的 agentied.top（DeepSeek 按量，人民币计价）：实时公开价表、网站抓价可达率与公开报价档案可查。完整的多档位自营体系尚未达到验收标准；试运行通道与第三方站使用同一套标尺，排序零加权。",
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
        "中转雷达平台+自营身份强制披露、五类站点分级、四档价格区间带、稳定35%+价格封顶20%新算法公式、商业防火墙与公开治理审计日志。",
      canonical: `${origin}/governance`,
    };
  }
  if (path === "/business") {
    return {
      title: `企业采购（按量洽谈）与规范开票 · 认证入驻 / 申诉复核 · ${siteName}`,
      description:
        "企业采购按量洽谈，按「三流一致」规范开具发票；季度预付可就部分型号洽谈阶梯价，部分型号已按最低价供应、不参与折扣；对公合同优先覆盖 DeepSeek 等国产模型。工作日内响应，以书面采购协议为准。",
      canonical: `${origin}/business`,
    };
  }
  if (path === "/community") {
    return {
      title: `实测广场 · 全网调价异动、模型实测与结构化实充证据 · ${siteName}`,
      description:
        "汇总全网 AI 中转站调价异动、模型级实测结果与结构化实充汇率证据（含证据级别 E1/E2/E3），仅展示可核查的结构化字段，不展示未审核的自由文本。",
      canonical: `${origin}/community`,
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
      title: `AI API 中转站防跑路与验真方法 · ${siteName}`,
      description:
        "公开透明的 AI 中转站七维信誉评分公式、Stage 0/1/2 三档封顶与 L0–L3 真伪智商抽检规则、人民币 1:1 公开单价核验口径与零优待中立利益披露。",
      canonical: `${origin}/about`,
    };
  }
  if (path === "/advertise") {
    return {
      title: `商业合作与广告投放说明 · ${siteName}`,
      description:
        "查看中转雷达首页黄金推荐位（当前仅官方试运行通道 Agentied API 占用，其余为招商位）、原生插屏赞助条与顶部滚动高亮位规格、客观中立红线与在线排期预约入口。",
      canonical: `${origin}/advertise`,
    };
  }
  if (path === "/stations") {
    return withHubSeo(
      {
        title: `AI API 中转站排行榜与稳定性评测｜Claude / GPT / DeepSeek 推荐 · ${siteName}`,
        description: "按稳定靠谱分、Claude / GPT / DeepSeek 旗舰公开单价与 30 天在线率横评筛选全网 AI API 中转站。",
        canonical: `${origin}/stations`,
      },
      path,
      origin,
      siteName,
    );
  }
  if (path === "/models") {
    return withHubSeo(
      {
        title: `AI 大模型 API 中转站价格表与实时比价 · ${siteName}`,
        description:
          "浏览全网主流大模型（Claude、GPT、Gemini、DeepSeek 等）的在售中转站数量、每百万 Token 公开单价与 30 天稳定性实测对比。",
        canonical: `${origin}/models`,
      },
      path,
      origin,
      siteName,
    );
  }
  if (path === "/uncensored") {
    return {
      title: "无审查与高自由顶级模型汇总 · 中转雷达",
      description:
        "汇总中转站公开价目中站方显式标注无审查、去拒绝（Uncensored / Abliterated / Heretic / Spicy / NSFW / 无限制）的文本、生图与视频模型，支持按模态与厂商筛选比价；仅收录站方明确标注的型号，不对标准模型做猜测。",
      canonical: `${origin}/uncensored`,
    };
  }
  if (path === "/compare") {
    return withHubSeo(
      {
        title: `AI API 中转站多站并排对比｜公开单价与稳定性证据 · ${siteName}`,
        description: "最多选择 4 家 AI API 中转站并排对比公开单价、缓存单价、30 天稳定度与协议支持。",
        canonical: `${origin}/compare`,
      },
      path,
      origin,
      siteName,
    );
  }
  if (path === "/admin") {
    return {
      title: `管理后台 · ${siteName}`,
      description: "中转雷达内部数据管理后台，不对搜索引擎公开索引。",
      canonical: `${origin}/admin`,
      noindex: true,
    };
  }

  if (path === "/") {
    return withHubSeo(
      {
        title: `AI API 中转站比价与稳定性评测｜实时公开报价 · ${siteName}`,
        description: "实时监测 AI API 中转站公开单价、30 天在线稳定性与实测验证证据，一眼看清稳不稳、贵不贵。",
        canonical: `${origin}/`,
      },
      path,
      origin,
      siteName,
    );
  }

  return {
    title: `页面未找到 · ${siteName}`,
    description: "您访问的页面不存在或已迁移，请返回首页查看 AI API 中转站公开单价、30 天在线稳定性与实测验证证据。",
    canonical: `${origin}${path}`,
    status: 404,
    noindex: true,
  };
}

export const INDEXNOW_KEY = "e4b7c92a8d1f4063a5c81e90b3f2d746";

export function handleRobotsTxt(req: Request, env: Env): Response {
  const origin = normalizeOrigin(env, new URL(req.url));
  const blockedAiScrapers = [
    "GPTBot",
    "ClaudeBot",
    "CCBot",
    "Bytespider",
    "PetalBot",
    "AhrefsBot",
    "SemrushBot",
    "MJ12bot",
    "DotBot",
    "Scrapy",
    "FirecrawlAgent",
  ];
  const body = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /_internal_snap/",
    "Disallow: /api/",
    "Disallow: /go/",
    "Disallow: /admin",
    "Disallow: /index.html",
    "",
    ...blockedAiScrapers.flatMap((bot) => [`User-agent: ${bot}`, "Disallow: /", ""]),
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
  const origin = normalizeOrigin(env, new URL(req.url));
  const body = [
    "# 中转雷达 (API 比价雷达)",
    "",
    "> 独立、中立的 AI 大模型 API 中转站实时比价与 30 天稳定性监测平台（Claude / GPT / Gemini / DeepSeek）。",
    "",
    "## 核心入口",
    `- 首页实时比价: ${origin}/`,
    `- 公益免费专区（0元模型 / 体验金 / 每日签到）: ${origin}/free`,
    `- 三旗舰横评与排行榜: ${origin}/stations`,
    `- 全模型目录: ${origin}/models`,
    `- 多站并排对比: ${origin}/compare`,
    `- 避坑红黑榜与调价监控: ${origin}/trust`,
    `- 免注册多渠道实测沙盒: ${origin}/playground`,
    `- 10 秒客户端配置中心: ${origin}/setup`,
    `- 中转雷达官方试运行通道（仅保留已跑通线路）: ${origin}/api`,
    `- 一键测 Key 与实战舱: ${origin}/verify`,
    `- 提交收录 / 纠错 / 广告合作 / 供 Key 实测: ${origin}/submit`,
    `- 广告位说明与合作预约: ${origin}/advertise`,
    `- 商家入驻认领与活动中心: ${origin}/merchant`,
    `- 实测广场（全网调价异动、模型实测与结构化实充证据）: ${origin}/community`,
    `- 企业采购（按量洽谈 / 规范开票）与认证入驻: ${origin}/business`,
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

function formatSitemapLastmod(updatedAt: string | null | undefined, fallback: string): string {
  if (!updatedAt || typeof updatedAt !== "string") return fallback;
  const parsed = Date.parse(updatedAt.trim());
  if (!Number.isFinite(parsed)) return fallback;
  return new Date(parsed).toISOString().slice(0, 10);
}

export async function handleSitemapXml(req: Request, env: Env): Promise<Response> {
  const origin = normalizeOrigin(env, new URL(req.url));
  const today = new Date().toISOString().slice(0, 10);
  let lastmod = today;
  try {
    const core = await loadCoreSnapshot(env);
    lastmod = formatSitemapLastmod(core?.updatedAt, today);
  } catch {
    lastmod = today;
  }
  const staticUrls: Array<{ loc: string; changefreq: string; priority: string }> = [
    { loc: "/", changefreq: "hourly", priority: "1.0" },
    { loc: "/free", changefreq: "hourly", priority: "0.95" },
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
    { loc: "/community", changefreq: "hourly", priority: "0.8" },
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
         WHERE station_count >= 50
         ORDER BY is_flagship DESC, flagship_order ASC, station_count DESC
         LIMIT 80`,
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
      `  <url><loc>${escHtml(origin + u.loc)}</loc><lastmod>${lastmod}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`,
    );
  }
  for (const slug of orderedModelSlugs) {
    const prio = topSlugSet.has(slug) ? "0.8" : "0.7";
    lines.push(
      `  <url><loc>${escHtml(`${origin}/model/${encodeURIComponent(slug)}`)}</loc><lastmod>${lastmod}</lastmod><changefreq>daily</changefreq><priority>${prio}</priority></url>`,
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
  const origin = normalizeOrigin(env, url);
  const siteName = env.SITE_NAME || "中转雷达 · AI 中转比价与稳定性监测";
  const indexReq = new Request(new URL("/index.html", url.origin), { method: "GET" });
  const assetResp = await env.ASSETS.fetch(indexReq);
  if (!assetResp.ok) {
    return new Response("Frontend assets not built yet. Run `npm run build:web` inside v2/.", { status: 503 });
  }

  const html = await assetResp.text();
  const rawSeo = await resolveSeoMeta(url, env);
  const seo = withStaticPageSsr(rawSeo, origin);
  const status = seo.status ?? 200;
  const ldItems = Array.isArray(seo.jsonLd) ? seo.jsonLd : seo.jsonLd ? [seo.jsonLd] : [];
  const ldTag = ldItems
    .map((item) => `<script type="application/ld+json">${serializeJsonLd(item)}</script>`)
    .join("");
  const robotsTag = seo.noindex ? `<meta name="robots" content="noindex, nofollow" />` : "";
  const canonicalTag = seo.canonical ? `<link rel="canonical" href="${escHtml(seo.canonical)}" />` : "";
  const ogUrlTag = seo.canonical ? `<meta property="og:url" content="${escHtml(seo.canonical)}" />` : "";
  const ogImage = `${origin}/og-cover.png`;
  const ogType = seo.ogType || "website";
  const headTags = [
    `<meta name="description" content="${escHtml(seo.description)}" />`,
    robotsTag,
    canonicalTag,
    `<meta property="og:type" content="${escHtml(ogType)}" />`,
    `<meta property="og:site_name" content="${escHtml(siteName)}" />`,
    `<meta property="og:locale" content="zh_CN" />`,
    `<meta property="og:title" content="${escHtml(seo.title)}" />`,
    `<meta property="og:description" content="${escHtml(seo.description)}" />`,
    ogUrlTag,
    `<meta property="og:image" content="${escHtml(ogImage)}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="中转雷达 · AI API 中转站公开报价与稳定性监测" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escHtml(seo.title)}" />`,
    `<meta name="twitter:description" content="${escHtml(seo.description)}" />`,
    `<meta name="twitter:image" content="${escHtml(ogImage)}" />`,
    ldTag,
  ].join("");

  // Strip pre-existing managed OG/Twitter defaults so SSR injection never duplicates tags.
  const cleanedHtml = html
    .replace(/<meta\s+property=["']og:[^"']*["'][^>]*>\s*/gi, "")
    .replace(/<meta\s+name=["']twitter:[^"']*["'][^>]*>\s*/gi, "");

  let injected = cleanedHtml.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escHtml(seo.title)}</title>`);
  const descMetaRe = /<meta\s+name=["']description["']\s+content="[^"]*"\s*\/?>/i;
  if (descMetaRe.test(injected)) {
    injected = injected.replace(descMetaRe, () => headTags);
  } else if (/<\/title>/i.test(injected)) {
    injected = injected.replace(/<\/title>/i, (m) => `${m}${headTags}`);
  } else if (/<head[^>]*>/i.test(injected)) {
    injected = injected.replace(/<head[^>]*>/i, (m) => `${m}${headTags}`);
  } else {
    injected = `${headTags}${injected}`;
  }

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
  if (seo.noindex) {
    headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  if (isSearchEngineBot(ua)) {
    headers.set("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=1800");
  } else {
    headers.set("Cache-Control", "private, no-store");
    headers.append("Set-Cookie", await createSessionCookieHeader(req, env));
  }

  return new Response(injected, {
    status,
    headers,
  });
}
