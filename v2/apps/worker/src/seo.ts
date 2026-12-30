import { fmtDiscountZh, fmtMoney } from "@relay/shared";
import type { Env } from "./env.js";
import {
  createSessionCookieHeader,
  encodeSiteToken,
  isScraperUserAgent,
  isSearchEngineBot,
  isSocialPreviewBot,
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
  loadMarketQuotesSnapshot,
  loadModelsSnapshot,
  loadStationsSnapshot,
  type MarketQuotesSnapshot,
  type SnapFlagshipModel,
  type SnapStation,
  type StationsSnapshot,
} from "./lib/snapshot.js";

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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
const RICH_HUB_SSR_PATHS = new Set(["/", "/stations", "/models", "/free"]);
const EXTRA_MEDIA_FLAGSHIP_SLUGS = [
  "doubao-seedream-5-5-261028",
  "gemini-3-pro-image",
  "flux-2-pro",
  "gpt-image-2.6-flare",
] as const;
const RAW_HOST_RE = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i;

const HUB_BREADCRUMB_LABELS: Record<string, string> = {
  "/": "首页",
  "/models": "全模型比价库",
  "/stations": "AI API 中转站排行榜",
  "/free": "公益免费专区",
  "/leaderboard": "AI API 中转站排行榜",
  "/compare": "多站并排对比",
};

const HUB_SSR_FAQS: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: "AI API 中转站怎么核算真实人民币单价？",
    a: "核算真实成本不能只看页面标称的「0.1x」或「1 折」字样，必须按「公开单价 × 分组倍率 ÷ 实际充值比例（或乘以每美元额度实付人民币）」分别核对输入、输出与缓存读取三项单价；采用人民币 1:1 计价的站点可直接对比每百万 Token 人民币单价，并先小额调用核对逐笔消费明细。",
  },
  {
    q: "为什么有的低价中转站会被标为观察或预警？",
    a: "当站点的公开报价显著低于同模型全网常规中位单价，或自动巡检发现连续异常波动、域名注册时间过短、历史频繁调价或计费口径存疑时，中转雷达会标为「观察」或风险预警，提醒开发者先小额试水并核对账单；观察标记不会隐藏公开价格，仅对明确存在安全或欺诈记录的黑名单站点做屏蔽处理。",
  },
  {
    q: "Claude / GPT / DeepSeek 晚高峰掉线怎么对比筛选？",
    a: "建议优先对比站点的 30 天自动巡检可达率与中位响应延迟，在排行榜和多站并排对比页中横向核对 Claude 原生 /v1/messages、OpenAI /v1/responses 与 DeepSeek 工具调用兼容性；生产业务推荐选用常规按量分组并配置主备双站，避免晚高峰单一上游拥塞或低质号池限流。",
  },
  {
    q: "站长免费送测、社区观察和独立实付核验有什么区别？",
    a: "三者对应不同核验证据层级：「社区观察」来自公开价目抓取、自动巡检心跳与结构化用户线索；「站长免费送测」由站点方主动提供测试 Key 接入定时可用性检测；「独立实付核验」由核验方自费实充并留存真实消费账单与接口返回对照。中转雷达严格区分标注，不会把未实付核验的站点标为实付已核。",
  },
];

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
    description: "AI API 中转站公开单价比价、30 天自动巡检可达率与真实充值比例核对平台",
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
  const faqPageLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: HUB_SSR_FAQS.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };
  return [websiteLd, organizationLd, breadcrumbLd, faqPageLd];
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

interface SeoShieldFilter {
  isBlocked: (domain: string | null | undefined) => boolean;
}

async function loadSeoShieldFilter(env: Env): Promise<SeoShieldFilter> {
  const policy = await loadPriceShieldPolicy(env);
  if (!policy.enabled) {
    return { isBlocked: () => false };
  }
  const globalSet = await getGlobalShieldedDomains(env, policy);
  return {
    isBlocked: (domain: string | null | undefined) => {
      if (!domain) return true;
      const clean = domain.trim().toLowerCase();
      if (!clean) return true;
      return matchesDomainList(clean, policy.blacklistDomains) || globalSet.domains.has(clean);
    },
  };
}

function formatSafeStationLabel(st: Pick<SnapStation, "name" | "domain" | "domainLower">): string {
  const rawName = (st.name || "").trim();
  const masked = maskDomain(st.domain);
  if (!rawName || rawName.toLowerCase() === st.domainLower || RAW_HOST_RE.test(rawName)) {
    return masked;
  }
  if (st.domainLower && rawName.toLowerCase().includes(st.domainLower)) {
    return masked;
  }
  return `${rawName} (${masked})`;
}

function computeMedian(sortedAsc: number[]): number | null {
  const n = sortedAsc.length;
  if (n === 0) return null;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sortedAsc[mid]! : (sortedAsc[mid - 1]! + sortedAsc[mid]!) / 2;
}

interface FlagshipUnitPriceSummary {
  slug: string;
  displayName: string;
  family: string;
  stationCount: number;
  freeStationCount: number;
  medianUnitText: string;
  cheapestUnitText: string;
  officialUnitText: string;
  pricingKind: "token" | "call";
}

function summarizeFlagshipUnitPrice(
  fm: SnapFlagshipModel,
  mSnap: MarketQuotesSnapshot | null,
  stationsSnap: StationsSnapshot | null,
  shieldFilter: SeoShieldFilter,
): FlagshipUnitPriceSummary {
  const tokenByStation = new Map<string, { inCny: number; outCny: number | null }>();
  const callByStation = new Map<string, number>();
  const freeStations = new Set<string>();

  if (mSnap && stationsSnap) {
    for (const row of mSnap.rows) {
      const st = stationsSnap.list[row[0]];
      if (!st || st.status !== "active" || st.isFlagged || shieldFilter.isBlocked(st.domainLower)) continue;
      const lane = row[3];
      if (lane !== 0) continue; // standard lane only
      const kind = row[4]; // 0 = token, 1 = call
      const isFree = row[11] === 1;
      if (isFree) {
        freeStations.add(st.domainLower);
        continue;
      }
      if (kind === 0) {
        const inCny = row[5];
        if (inCny == null || !Number.isFinite(inCny) || inCny <= 0) continue;
        const outRaw = row[6];
        const outCny = outRaw != null && Number.isFinite(outRaw) && outRaw > 0 ? outRaw : null;
        const prev = tokenByStation.get(st.domainLower);
        if (
          !prev ||
          inCny < prev.inCny ||
          (inCny === prev.inCny && (outCny ?? Infinity) < (prev.outCny ?? Infinity))
        ) {
          tokenByStation.set(st.domainLower, { inCny, outCny });
        }
      } else if (kind === 1) {
        const callCny = row[8];
        if (callCny == null || !Number.isFinite(callCny) || callCny <= 0) continue;
        const prev = callByStation.get(st.domainLower);
        if (prev == null || callCny < prev) {
          callByStation.set(st.domainLower, callCny);
        }
      }
    }
  }

  const officialTokenText =
    fm.officialInCny != null && fm.officialOutCny != null
      ? `输入 ${fmtMoney(fm.officialInCny)} / 输出 ${fmtMoney(fm.officialOutCny)}`
      : "以官网牌价为准";

  if (callByStation.size > tokenByStation.size && callByStation.size > 0) {
    const calls = Array.from(callByStation.values()).sort((a, b) => a - b);
    const medCall = computeMedian(calls);
    const minCall = calls[0]!;
    return {
      slug: fm.slug,
      displayName: fm.displayName,
      family: fm.family,
      stationCount: fm.stationCount > 0 ? fm.stationCount : callByStation.size,
      freeStationCount: freeStations.size,
      medianUnitText: `${fmtMoney(medCall)} / 次`,
      cheapestUnitText: `${fmtMoney(minCall)} / 次起`,
      officialUnitText: "按次公开计价",
      pricingKind: "call",
    };
  }

  if (tokenByStation.size > 0) {
    const entries = Array.from(tokenByStation.values());
    const ins = entries.map((e) => e.inCny).sort((a, b) => a - b);
    const outs = entries
      .map((e) => e.outCny)
      .filter((v): v is number => v != null && v > 0)
      .sort((a, b) => a - b);
    let best = entries[0]!;
    for (let i = 1; i < entries.length; i++) {
      const cur = entries[i]!;
      if (
        cur.inCny < best.inCny ||
        (cur.inCny === best.inCny && (cur.outCny ?? Infinity) < (best.outCny ?? Infinity))
      ) {
        best = cur;
      }
    }
    const medIn = computeMedian(ins);
    const medOut = computeMedian(outs);
    return {
      slug: fm.slug,
      displayName: fm.displayName,
      family: fm.family,
      stationCount: fm.stationCount > 0 ? fm.stationCount : tokenByStation.size,
      freeStationCount: freeStations.size,
      medianUnitText:
        medOut != null ? `输入 ${fmtMoney(medIn)} / 输出 ${fmtMoney(medOut)}` : `输入 ${fmtMoney(medIn)}`,
      cheapestUnitText:
        best.outCny != null
          ? `输入 ${fmtMoney(best.inCny)} / 输出 ${fmtMoney(best.outCny)}`
          : `输入 ${fmtMoney(best.inCny)} 起`,
      officialUnitText: officialTokenText,
      pricingKind: "token",
    };
  }

  return {
    slug: fm.slug,
    displayName: fm.displayName,
    family: fm.family,
    stationCount: fm.stationCount,
    freeStationCount: freeStations.size,
    medianUnitText:
      fm.officialInCny != null && fm.officialOutCny != null
        ? `参考 输入 ${fmtMoney(fm.officialInCny)} / 输出 ${fmtMoney(fm.officialOutCny)}`
        : "见详情页实时报价",
    cheapestUnitText: "见详情页实时报价",
    officialUnitText: officialTokenText,
    pricingKind: "token",
  };
}

function getHubPageIntro(path: string): { h1: string; lead: string; stationTableTitle: string } {
  if (path === "/stations") {
    return {
      h1: "AI API 中转站排行榜｜30 天自动巡检可达率与公开报价横评",
      lead: "中转雷达持续监测全网活跃 AI API 中转站：所有公开单价统一按人民币 / 百万 Token（媒体模型按次）折算，结合 30 天自动巡检可达率、中位响应延迟与真实充值比例核对，剔除黑名单与异常标记站点，帮助你按稳定度与公开价格客观筛选。",
      stationTableTitle: "活跃 AI API 中转站稳定性与公开监测排行（Top 12）",
    };
  }
  if (path === "/models") {
    return {
      h1: "全模型 AI API 中转比价库｜DeepSeek / Claude / GPT / Gemini 实时单价",
      lead: "按模型型号横向对比全网活跃中转站的每百万 Token 公开输入/输出单价（生图与视频模型按次计价）、在售站点覆盖数与 30 天自动巡检可达率，同时核对真实充值比例与分组倍率口径，快速定位靠谱通道。",
      stationTableTitle: "全模型高覆盖活跃中转站参考（Top 12）",
    };
  }
  if (path === "/free") {
    return {
      h1: "公益免费 AI API 中转专区｜0 元模型、体验额度与每日签到监测",
      lead: "筛选全网提供免费模型分组、新用户注册体验金或每日签到额度的活跃 AI API 中转站，同步展示 30 天自动巡检可达率、中位延迟与主流旗舰模型公开单价，核对真实充值比例与使用限制后再上手。",
      stationTableTitle: "活跃公益免费 AI API 中转站公开监测表（Top 12）",
    };
  }
  return {
    h1: "中转雷达｜AI API 中转站公开单价与 30 天稳定性实时比价平台",
    lead: "中转雷达面向开发者提供独立中立的 AI API 中转比价与稳定性监测：公开单价统一按人民币 / 百万 Token（生图与视频模型按次）折算，叠加 30 天自动巡检可达率、中位响应延迟与真实充值比例核对，帮助你在 Claude、GPT、DeepSeek、Gemini 等主流模型中一眼看清贵不贵、稳不稳。",
    stationTableTitle: "活跃 AI API 中转站公开监测排行（Top 12）",
  };
}

async function buildRichHubSsrHtml(env: Env, path: string, origin: string): Promise<string> {
  const [core, stationsSnap, modelsSnap, shieldFilter] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    loadModelsSnapshot(env),
    loadSeoShieldFilter(env),
  ]);

  const { h1, lead, stationTableTitle } = getHubPageIntro(path);
  const parts: string[] = [
    `<main id="rp-ssr-main" data-ssr-route="${escHtml(path)}" class="mx-auto max-w-6xl px-4 py-6 text-sm text-slate-800 dark:text-slate-200">`,
    `  <header class="border-b border-slate-200 pb-4 dark:border-slate-800">`,
    `    <h1 class="text-2xl font-bold">${escHtml(h1)}</h1>`,
    `    <p class="mt-2 leading-6">${escHtml(lead)}</p>`,
  ];

  if (core?.corpus) {
    const updatedDay = formatSitemapLastmod(core.updatedAt, "");
    const statItems = [
      `收录站点 ${core.corpus.totalIndexed.toLocaleString("zh-CN")} 家`,
      `公开报价活跃站 ${core.corpus.pricedStations.toLocaleString("zh-CN")} 家`,
      `收录模型 ${core.corpus.totalModels.toLocaleString("zh-CN")} 款`,
      ...(core.corpus.freeStations > 0
        ? [`公益/免费通道站 ${core.corpus.freeStations.toLocaleString("zh-CN")} 家`]
        : []),
      ...(updatedDay ? [`数据快照更新：${updatedDay}`] : []),
    ];
    parts.push(
      `    <p class="mt-2 text-xs text-slate-600 dark:text-slate-400">监测概览：${escHtml(statItems.join(" · "))}</p>`,
    );
  }
  parts.push(`  </header>`);

  // 1) Flagship Model Comparison Table
  if (core && core.flagships.length > 0) {
    const flagshipList: SnapFlagshipModel[] = [...core.flagships];
    const seenSlugs = new Set(flagshipList.map((f) => f.slug.toLowerCase()));
    const hasMedia = flagshipList.some((f) => /seedream|image|flux|video/i.test(`${f.slug} ${f.family}`));
    if (!hasMedia && modelsSnap) {
      for (const mediaSlug of EXTRA_MEDIA_FLAGSHIP_SLUGS) {
        if (seenSlugs.has(mediaSlug)) continue;
        const m = modelsSnap.bySlug.get(mediaSlug);
        if (m) {
          seenSlugs.add(mediaSlug);
          flagshipList.push({
            slug: m.slug,
            canonical: m.canonical,
            displayName: m.displayName,
            family: m.family,
            stationCount: m.stationCount,
            officialInCny: m.officialInCny,
            officialOutCny: m.officialOutCny,
            officialCacheCny: m.officialCacheCny,
            medianMonthlyCny: m.medianMonthlyCny,
          });
        }
      }
    }

    const selectedFlagships = flagshipList.slice(0, 10);
    const marketSnaps = await Promise.all(selectedFlagships.map((fm) => loadMarketQuotesSnapshot(env, fm.slug)));
    const summaries = selectedFlagships
      .map((fm, idx) => ({
        isExtraMedia: idx >= core.flagships.length,
        hasMarketData: Boolean(marketSnaps[idx]?.rows?.length),
        summary: summarizeFlagshipUnitPrice(fm, marketSnaps[idx] ?? null, stationsSnap, shieldFilter),
      }))
      .filter((item) => !item.isExtraMedia || item.hasMarketData)
      .slice(0, 9)
      .map((item) => item.summary);

    const modelRowsHtml = summaries
      .map((item) => {
        const modelHref = `${origin}/model/${encodeURIComponent(item.slug)}`;
        const countLabel =
          path === "/free" && item.freeStationCount > 0
            ? `${item.stationCount.toLocaleString("zh-CN")} 家（含 ${item.freeStationCount} 家免费）`
            : `${item.stationCount.toLocaleString("zh-CN")} 家`;
        return [
          `        <tr>`,
          `          <td><a href="${escHtml(modelHref)}">${escHtml(item.displayName)}</a></td>`,
          `          <td>${escHtml(item.medianUnitText)}</td>`,
          `          <td>${escHtml(item.cheapestUnitText)}</td>`,
          `          <td>${escHtml(item.officialUnitText)}</td>`,
          `          <td>${escHtml(countLabel)}</td>`,
          `          <td><a href="${escHtml(modelHref)}">查看报价与稳定性</a></td>`,
          `        </tr>`,
        ].join("\n");
      })
      .join("\n");

    parts.push(
      `  <section aria-label="旗舰模型公开单价对比表" class="mt-6">`,
      `    <h2 class="text-lg font-bold">主流旗舰模型公开单价对比（人民币 / 百万 Token 或按次）</h2>`,
      `    <p class="mt-1 text-xs text-slate-600 dark:text-slate-400">单价统计自活跃常规按量分组公开报价，已过滤风险黑名单与异常标记站点；实际结算以所选分组倍率与真实充值比例为准。</p>`,
      `    <table class="mt-3 w-full border-collapse text-left text-xs">`,
      `      <thead>`,
      `        <tr>`,
      `          <th>模型名称</th>`,
      `          <th>公开中位单价（元/百万 Token 或按次）</th>`,
      `          <th>活跃站低位公开单价</th>`,
      `          <th>官方参考单价</th>`,
      `          <th>在售站点数</th>`,
      `          <th>比价详情</th>`,
      `        </tr>`,
      `      </thead>`,
      `      <tbody>`,
      modelRowsHtml,
      `      </tbody>`,
      `    </table>`,
      `  </section>`,
    );
  }

  // 2) Top Public Active Stations Table
  if (stationsSnap && stationsSnap.list.length > 0) {
    const activeClean = stationsSnap.list.filter(
      (s) => s.status === "active" && !s.isFlagged && !shieldFilter.isBlocked(s.domainLower),
    );
    const preferred =
      path === "/free"
        ? (() => {
            const freeList = activeClean.filter((s) => s.hasFree);
            return freeList.length > 0 ? freeList : activeClean;
          })()
        : activeClean;

    const sorted = [...preferred].sort(
      (a, b) =>
        b.score - a.score ||
        (b.uptime30d ?? -1) - (a.uptime30d ?? -1) ||
        b.modelCount - a.modelCount ||
        a.domainLower.localeCompare(b.domainLower),
    );

    const topStations: SnapStation[] = [];
    const seenBrands = new Set<string>();
    for (const s of sorted) {
      if (seenBrands.has(s.brandKey)) continue;
      seenBrands.add(s.brandKey);
      topStations.push(s);
      if (topStations.length >= 12) break;
    }

    if (topStations.length > 0) {
      const tokens = await Promise.all(topStations.map((s) => encodeSiteToken(s.domain, env)));
      const stationRowsHtml = topStations
        .map((s, idx) => {
          const token = tokens[idx]!;
          const href = `${origin}/s/${encodeURIComponent(token)}`;
          const uptimeText =
            s.uptime30d != null && Number.isFinite(s.uptime30d) ? `${s.uptime30d.toFixed(1)}%` : "巡检中";
          const latencyText =
            s.medianMs != null && Number.isFinite(s.medianMs) && s.medianMs > 0
              ? `${Math.round(s.medianMs)} ms`
              : "—";
          return [
            `        <tr>`,
            `          <td>${escHtml(formatSafeStationLabel(s))}</td>`,
            `          <td>${escHtml(`${s.grade} 级 · ${s.score.toFixed(1)}`)}</td>`,
            `          <td>${escHtml(uptimeText)}</td>`,
            `          <td>${escHtml(latencyText)}</td>`,
            `          <td>${escHtml(`${s.modelCount.toLocaleString("zh-CN")} 款`)}</td>`,
            `          <td><a href="${escHtml(href)}">查看站点档案</a></td>`,
            `        </tr>`,
          ].join("\n");
        })
        .join("\n");

      parts.push(
        `  <section aria-label="活跃中转站公开监测排行" class="mt-6">`,
        `    <h2 class="text-lg font-bold">${escHtml(stationTableTitle)}</h2>`,
        `    <p class="mt-1 text-xs text-slate-600 dark:text-slate-400">仅展示自动巡检活跃、未列入风险黑名单的公开监测站点；列表反映 30 天在线率、中位响应延迟与模型覆盖数，不对未实付核验站点做额外背书。</p>`,
        `    <table class="mt-3 w-full border-collapse text-left text-xs">`,
        `      <thead>`,
        `        <tr>`,
        `          <th>站点名称</th>`,
        `          <th>公开评级</th>`,
        `          <th>30 天可达率</th>`,
        `          <th>中位延迟</th>`,
        `          <th>收录模型数</th>`,
        `          <th>档案入口</th>`,
        `        </tr>`,
        `      </thead>`,
        `      <tbody>`,
        stationRowsHtml,
        `      </tbody>`,
        `    </table>`,
        `    <p class="mt-2 text-xs"><a href="${escHtml(`${origin}/stations`)}">查看完整 AI API 中转站排行榜</a> · <a href="${escHtml(`${origin}/compare`)}">多站并排对比</a></p>`,
        `  </section>`,
      );
    }
  }

  // 3) 4-Item Plain-Chinese FAQ Section
  const faqHtml = HUB_SSR_FAQS.map(
    (item) =>
      `      <article class="mt-3"><h3 class="font-semibold">${escHtml(item.q)}</h3><p class="mt-1 leading-6">${escHtml(item.a)}</p></article>`,
  ).join("\n");
  parts.push(
    `  <section aria-label="常见问题解答" class="mt-6">`,
    `    <h2 class="text-lg font-bold">AI API 中转选站常见问题（FAQ）</h2>`,
    faqHtml,
    `  </section>`,
  );

  // 4) Preserved Hub Internal Link Navigation (#rp-ssr-hub)
  parts.push(buildHubNavHtml(origin));
  parts.push(`</main>`);
  return parts.join("\n");
}

async function buildModelLiveQuotesTableHtml(
  env: Env,
  slug: string,
  displayName: string,
  pricingBasis: "token" | "per_call",
  origin: string,
): Promise<string> {
  const [mSnap, stationsSnap, shieldFilter] = await Promise.all([
    loadMarketQuotesSnapshot(env, slug),
    loadStationsSnapshot(env),
    loadSeoShieldFilter(env),
  ]);
  if (!mSnap || !stationsSnap || mSnap.rows.length === 0) return "";

  interface CandidateQuote {
    st: SnapStation;
    groupName: string;
    kind: "token" | "call";
    inCny: number | null;
    outCny: number | null;
    cacheCny: number | null;
    callCny: number | null;
    sortPrice: number;
  }

  const collectCandidates = (targetKind: "token" | "call"): CandidateQuote[] => {
    const bestByDomain = new Map<string, CandidateQuote>();
    for (const row of mSnap.rows) {
      const st = stationsSnap.list[row[0]];
      if (!st || st.status !== "active" || st.isFlagged || shieldFilter.isBlocked(st.domainLower)) continue;
      if (row[3] !== 0) continue; // standard lane only
      if (row[11] === 1) continue; // paid public unit price table
      const kind = row[4] === 1 ? "call" : "token";
      if (kind !== targetKind) continue;

      let sortPrice: number;
      let inCny: number | null = null;
      let outCny: number | null = null;
      let cacheCny: number | null = null;
      let callCny: number | null = null;

      if (kind === "call") {
        if (row[8] == null || !Number.isFinite(row[8]) || row[8] <= 0) continue;
        callCny = row[8];
        sortPrice = callCny;
      } else {
        if (row[5] == null || !Number.isFinite(row[5]) || row[5] <= 0) continue;
        inCny = row[5];
        outCny = row[6] != null && Number.isFinite(row[6]) && row[6] > 0 ? row[6] : null;
        cacheCny = row[7] != null && Number.isFinite(row[7]) && row[7] >= 0 ? row[7] : null;
        sortPrice = inCny;
      }

      const prev = bestByDomain.get(st.domainLower);
      if (
        !prev ||
        sortPrice < prev.sortPrice ||
        (sortPrice === prev.sortPrice && (outCny ?? Infinity) < (prev.outCny ?? Infinity))
      ) {
        bestByDomain.set(st.domainLower, {
          st,
          groupName: String(row[1] || "default").trim() || "default",
          kind,
          inCny,
          outCny,
          cacheCny,
          callCny,
          sortPrice,
        });
      }
    }
    return Array.from(bestByDomain.values()).sort(
      (a, b) => a.sortPrice - b.sortPrice || b.st.score - a.st.score || a.st.domainLower.localeCompare(b.st.domainLower),
    );
  };

  const primaryKind: "token" | "call" = pricingBasis === "per_call" ? "call" : "token";
  let sorted = collectCandidates(primaryKind);
  if (sorted.length === 0) {
    sorted = collectCandidates(primaryKind === "call" ? "token" : "call");
  }
  if (sorted.length === 0) return "";

  const top5: CandidateQuote[] = [];
  const seenBrands = new Set<string>();
  for (const cand of sorted) {
    if (seenBrands.has(cand.st.brandKey)) continue;
    seenBrands.add(cand.st.brandKey);
    top5.push(cand);
    if (top5.length >= 5) break;
  }
  if (top5.length === 0) return "";

  const tokens = await Promise.all(top5.map((c) => encodeSiteToken(c.st.domain, env)));
  const isCallTable = top5[0]!.kind === "call";
  const unitColLabel = isCallTable ? "公开单价（人民币 / 次）" : "公开单价（人民币 / 百万 Token）";

  const rowsHtml = top5
    .map((item, idx) => {
      const token = tokens[idx]!;
      const href = `${origin}/s/${encodeURIComponent(token)}`;
      const priceText =
        item.kind === "call"
          ? `${fmtMoney(item.callCny)} / 次`
          : [
              `输入 ${fmtMoney(item.inCny)}`,
              item.outCny != null ? `输出 ${fmtMoney(item.outCny)}` : "",
              item.cacheCny != null ? `缓存 ${fmtMoney(item.cacheCny)}` : "",
            ]
              .filter(Boolean)
              .join(" / ");
      const uptimeText =
        item.st.uptime30d != null && Number.isFinite(item.st.uptime30d) ? `${item.st.uptime30d.toFixed(1)}%` : "巡检中";
      const groupDisplay = item.groupName.length > 28 ? `${item.groupName.slice(0, 28)}…` : item.groupName;
      return [
        `          <tr>`,
        `            <td>${escHtml(formatSafeStationLabel(item.st))}</td>`,
        `            <td>${escHtml(groupDisplay)}</td>`,
        `            <td>${escHtml(priceText)}</td>`,
        `            <td>${escHtml(uptimeText)}</td>`,
        `            <td><a href="${escHtml(href)}">查看档案</a></td>`,
        `          </tr>`,
      ].join("\n");
    })
    .join("\n");

  return [
    `    <section aria-label="实时公开单价抽样表" class="mt-6">`,
    `      <h2 class="text-lg font-bold">${escHtml(displayName)} 公开在售站点单价参考（Top ${top5.length}）</h2>`,
    `      <p class="mt-1 text-xs text-slate-500">以下为最近快照中活跃常规分组的公开单价抽样，已剔除黑名单与异常站点；实际费用以分组倍率、充值比例及消费明细为准。</p>`,
    `      <table class="mt-2 w-full border-collapse text-left text-xs">`,
    `        <thead>`,
    `          <tr>`,
    `            <th>站点名称</th>`,
    `            <th>公开分组</th>`,
    `            <th>${escHtml(unitColLabel)}</th>`,
    `            <th>30 天可达率</th>`,
    `            <th>站点档案</th>`,
    `          </tr>`,
    `        </thead>`,
    `        <tbody>`,
    rowsHtml,
    `        </tbody>`,
    `      </table>`,
    `    </section>`,
  ].join("\n");
}

function injectLiveQuotesIntoGuideHtml(guideHtml: string, liveTableHtml: string): string {
  if (!liveTableHtml) return guideHtml;
  const navMarker = '\n    <nav aria-label="站内比价与验真工具导航"';
  if (guideHtml.includes(navMarker)) {
    return guideHtml.replace(navMarker, `\n${liveTableHtml}${navMarker}`);
  }
  const articleEnd = "\n  </article>";
  if (guideHtml.includes(articleEnd)) {
    return guideHtml.replace(articleEnd, `\n${liveTableHtml}${articleEnd}`);
  }
  return `${guideHtml}\n${liveTableHtml}`;
}

async function withHubSeo(
  meta: SeoMeta,
  path: string,
  origin: string,
  siteName: string,
  env: Env,
): Promise<SeoMeta> {
  if (!HUB_SSR_PATHS.has(path)) return meta;
  const ssrBodyHtml = RICH_HUB_SSR_PATHS.has(path)
    ? await buildRichHubSsrHtml(env, path, origin)
    : buildHubNavHtml(origin, meta.title, meta.description);
  return {
    ...meta,
    jsonLd: buildHubJsonLd(origin, path, siteName),
    ssrBodyHtml,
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
  if (matchesDomainList(clean, policy.blacklistDomains)) return true;
  if (matchesDomainList(clean, policy.whitelistDomains)) return false;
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
        const liveTableHtml = await buildModelLiveQuotesTableHtml(
          env,
          guide.slug,
          guide.displayName,
          guide.pricingBasis,
          origin,
        );
        const guideSsrHtml = injectLiveQuotesIntoGuideHtml(renderModelGuideSsrHtml(guide, origin), liveTableHtml);
        return {
          title: `${guide.titleTag} · ${siteName}`,
          description: guide.metaDescription,
          canonical: canonicalUrl,
          ogType: "article",
          jsonLd: buildModelGuideJsonLd(guide, canonicalUrl, siteName, `${origin}/og-cover.png`),
          ssrBodyHtml: guideSsrHtml,
        };
      }

      if (m) {
        const liveTableHtml = await buildModelLiveQuotesTableHtml(env, slug, m.display_name, "token", origin);
        return {
          title: `${m.display_name} (${m.canonical}) API 中转公开单价与稳定性评测 · ${siteName}`,
          description: `对比 ${m.station_count} 家在售站点的每百万 Token 公开单价、30 天在线稳定性与实测验证证据，支持按稳定性、场景与实测状态筛选。`,
          canonical: `${origin}/model/${encodeURIComponent(slug)}`,
          ...(liveTableHtml ? { ssrBodyHtml: liveTableHtml } : {}),
        };
      }
    }
  }

  if (path === "/free") {
    return withHubSeo(
      {
        title: "公益免费 AI API 中转专区｜0元模型与体验额度 · 中转雷达",
        description:
          "严选全网可 0 元起步、支持注册体验金与每日签到的活跃 AI API 公益站，内置站内密码本与 10 秒客户端配置，零门槛直接上手 Claude / GPT / DeepSeek / Gemini。",
        canonical: `${origin}/free`,
      },
      path,
      origin,
      siteName,
      env,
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
      title: `中转雷达 API · DeepSeek / Claude / GPT 统一聚合接口 · ${siteName}`,
      description:
        "中转雷达自营统一聚合 API：免二次登录直接复用主站账号，人民币按量余额充值、一键生成密钥并直连调用 DeepSeek、Claude 与 GPT 主力模型，后台多上游自动容灾、报错零扣费。",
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
  if (path === "/partner") {
    return {
      title: `自营 API 合伙人计划 · 创作者与社群推广 · ${siteName}`,
      description:
        "面向 X (Twitter) 博主、技术创作者、开源作者与开发者社群的审核制推广计划：与比价公榜严格物理隔离，公榜永久 0 佣金，仅按归因新客在自营付费 API 的已结净实付消耗分品类结算。",
      canonical: `${origin}/partner`,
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
        title: "AI API 中转站排行榜｜30天稳定性与公开报价 · 中转雷达",
        description: "按 30 天自动巡检可达率、Claude / GPT / DeepSeek 公开单价与中位响应延迟横评筛选全网 AI API 中转站。",
        canonical: `${origin}/stations`,
      },
      path,
      origin,
      siteName,
      env,
    );
  }
  if (path === "/models") {
    return withHubSeo(
      {
        title: "全模型 AI API 中转比价库｜DeepSeek/Claude/GPT · 中转雷达",
        description:
          "浏览全网主流大模型（Claude、GPT、Gemini、DeepSeek 等）的在售中转站数量、每百万 Token 公开单价与 30 天稳定性对比。",
        canonical: `${origin}/models`,
      },
      path,
      origin,
      siteName,
      env,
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
        title: "AI API 中转站多站并排对比｜公开单价与稳定性 · 中转雷达",
        description: "最多选择 4 家 AI API 中转站并排对比公开单价、缓存单价、30 天稳定度与协议支持。",
        canonical: `${origin}/compare`,
      },
      path,
      origin,
      siteName,
      env,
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
        title: "中转雷达｜AI API 中转比价平台 · Claude/GPT/DeepSeek 实时单价",
        description: "实时监测 AI API 中转站公开单价、30 天在线稳定性与实测验证证据，一眼看清稳不稳、贵不贵。",
        canonical: `${origin}/`,
      },
      path,
      origin,
      siteName,
      env,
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
    "Disallow: /v1/",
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
    `- 中转雷达 API（DeepSeek / Claude / GPT 统一聚合接口）: ${origin}/api`,
    `- 一键测 Key 与实战舱: ${origin}/verify`,
    `- 提交收录 / 纠错 / 广告合作 / 供 Key 实测: ${origin}/submit`,
    `- 广告位说明与合作预约: ${origin}/advertise`,
    `- 商家入驻认领与活动中心: ${origin}/merchant`,
    `- 实测广场（全网调价异动、模型实测与结构化实充证据）: ${origin}/community`,
    `- 企业采购（按量洽谈 / 规范开票）与认证入驻: ${origin}/business`,
    `- 自营 API 合伙人计划（创作者 / 社群推广，与公榜物理隔离）: ${origin}/partner`,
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
    { loc: "/partner", changefreq: "weekly", priority: "0.6" },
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
  const applicableDeviceTag = !seo.noindex ? `<meta name="applicable-device" content="pc,mobile" />` : "";
  const baiduVerify = (
    (env as unknown as Record<string, string | undefined>).BAIDU_SITE_VERIFICATION || ""
  ).trim();
  const baiduVerifyTag = baiduVerify
    ? `<meta name="baidu-site-verification" content="${escHtml(baiduVerify)}" />`
    : "";
  const canonicalTag = seo.canonical ? `<link rel="canonical" href="${escHtml(seo.canonical)}" />` : "";
  const ogUrlTag = seo.canonical ? `<meta property="og:url" content="${escHtml(seo.canonical)}" />` : "";
  const ogImage = `${origin}/og-cover.png`;
  const ogType = seo.ogType || "website";
  const headTags = [
    `<meta name="description" content="${escHtml(seo.description)}" />`,
    applicableDeviceTag,
    baiduVerifyTag,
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

  // Strip pre-existing managed OG/Twitter/Baidu defaults so SSR injection never duplicates tags.
  let cleanedHtml = html
    .replace(/<meta\s+property=["']og:[^"']*["'][^>]*>\s*/gi, "")
    .replace(/<meta\s+name=["']twitter:[^"']*["'][^>]*>\s*/gi, "")
    .replace(/<meta\s+name=["']applicable-device["'][^>]*>\s*/gi, "");
  if (baiduVerifyTag) {
    cleanedHtml = cleanedHtml.replace(/<meta\s+name=["']baidu-site-verification["'][^>]*>\s*/gi, "");
  }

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
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  if (seo.noindex) {
    headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  headers.set("Vary", "User-Agent");
  if (isSearchEngineBot(ua) || isSocialPreviewBot(ua)) {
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
