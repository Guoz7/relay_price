import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import {
  DEFAULT_PRICE_SHIELD_POLICY,
  PRICE_SHIELD_KV_KEY,
  invalidatePriceShieldCache,
} from "../lib/price-shield.js";
import { isScraperUserAgent, isSearchEngineBot } from "../lib/shield.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

function createMemoryKv(initial?: Record<string, string>): KVNamespace {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    async get(key: string, type?: string) {
      const val = store.get(key) ?? null;
      if (val === null) return null;
      if (type === "json") return JSON.parse(val);
      return val;
    },
    async put(key: string, value: string) {
      store.set(key, String(value));
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list() {
      return { keys: [], list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
}

function makeUnusedDb(): D1Database {
  const err = new Error("D1_ERROR: SSR snapshot path must use 0 D1 reads");
  return {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          throw err;
        },
        async all() {
          throw err;
        },
        async run() {
          throw err;
        },
      };
    },
  } as unknown as D1Database;
}

function makeRichSeoAssets(withSnapshots = true): Fetcher {
  const makeStationTuple = (
    domain: string,
    name: string,
    score: number,
    opts?: {
      status?: string;
      flags?: number;
      uptime30d?: number;
      medianMs?: number;
      modelCount?: number;
      dsMon?: number;
      claudeMon?: number;
      gptMon?: number;
    },
  ) => [
    domain,
    name,
    "A",
    score,
    1,
    opts?.status ?? "active",
    opts?.flags ?? 18, // hasAnthropic(16) + hasFree(2)
    null,
    opts?.uptime30d ?? 99.6,
    opts?.medianMs ?? 480,
    820,
    "111111111111111111111111111111",
    42000,
    380,
    95,
    68,
    55,
    1.0,
    "L1",
    58,
    360,
    0.85,
    opts?.modelCount ?? 186,
    4,
    82,
    opts?.claudeMon ?? 14.5,
    2.4,
    12.0,
    opts?.gptMon ?? 22.0,
    3.0,
    15.0,
    opts?.dsMon ?? 1.8,
    0.4,
    1.6,
    "85,85,85,85,85,85,85",
    "2026-12-22T00:00:00Z",
    "2026-12-22T00:00:00Z",
    null,
    0,
    null,
    `https://${domain}`,
    null,
  ];

  const files: Record<string, unknown> = withSnapshots
    ? {
        "/_internal_snap/core.json": {
          schema: 1,
          dataVersion: "baidu-ssr-test-v1",
          updatedAt: "2026-12-22T00:00:00Z",
          corpus: {
            totalIndexed: 12000,
            activeGateways: 11800,
            pricedStations: 4820,
            totalModels: 9600,
            verifiedStations: 512,
            flaggedStations: 42,
            freeStations: 1680,
          },
          flagships: [
            {
              slug: "deepseek-v4.1-flash",
              canonical: "deepseek-v4.1-flash",
              displayName: "DeepSeek V4.1 Flash",
              family: "deepseek",
              stationCount: 4785,
              officialInCny: 1,
              officialOutCny: 4,
              officialCacheCny: 0.02,
              medianMonthlyCny: 3.81,
            },
            {
              slug: "claude-sonnet-5-5",
              canonical: "claude-sonnet-5-5",
              displayName: "Claude Sonnet 5.5",
              family: "claude",
              stationCount: 5336,
              officialInCny: 13.34,
              officialOutCny: 66.7,
              officialCacheCny: 0.667,
              medianMonthlyCny: 19.44,
            },
            {
              slug: "gpt-6-astra",
              canonical: "gpt-6-astra",
              displayName: "GPT-6 Astra",
              family: "gpt",
              stationCount: 6762,
              officialInCny: 66.7,
              officialOutCny: 333.5,
              officialCacheCny: 6.67,
              medianMonthlyCny: 35.48,
            },
            {
              slug: "gemini-4-carbon",
              canonical: "gemini-4-carbon",
              displayName: "Gemini 4 Carbon",
              family: "gemini",
              stationCount: 3936,
              officialInCny: 26.68,
              officialOutCny: 133.4,
              officialCacheCny: 1.334,
              medianMonthlyCny: 27.99,
            },
          ],
          families: [
            { id: "deepseek", count: 1 },
            { id: "claude", count: 1 },
            { id: "gpt", count: 1 },
            { id: "gemini", count: 1 },
            { id: "image", count: 1 },
          ],
          adSlots: [],
          changes: [],
          verifications: {},
        },
        "/_internal_snap/stations.json": {
          schema: 1,
          rows: [
            makeStationTuple("alpha-relay.example", "Alpha 稳定站", 94.2, { uptime30d: 99.9, medianMs: 410, modelCount: 245 }),
            makeStationTuple("beta-cloud.example", "Beta 极速站", 91.5, { uptime30d: 99.4, medianMs: 520, modelCount: 198 }),
            makeStationTuple("blacklisted-scam.example", "Blacklisted Scam Hub", 99.0, {
              uptime30d: 100.0,
              medianMs: 120,
              modelCount: 500,
            }),
            makeStationTuple("flagged-trap.example", "Flagged Trap Hub", 98.0, {
              flags: 1, // isFlagged=true
              uptime30d: 99.9,
              medianMs: 180,
              modelCount: 400,
            }),
            makeStationTuple("closed-station.example", "Closed Offline Hub", 97.0, {
              status: "closed",
              uptime30d: 50.0,
              medianMs: 900,
              modelCount: 300,
            }),
            makeStationTuple("gamma-free.example", "Gamma 公益站", 88.6, {
              flags: 18,
              uptime30d: 98.7,
              medianMs: 630,
              modelCount: 142,
            }),
          ],
        },
        "/_internal_snap/models.json": {
          schema: 1,
          rows: [
            ["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1, 1, 4, 0.02, 4785, 3.81, 0.12, null, null],
            ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 13.34, 66.7, 0.667, 5336, 19.44, 1.5, null, null],
            ["gpt-6-astra", "gpt-6-astra", "GPT-6 Astra", "gpt", 1, 66.7, 333.5, 6.67, 6762, 35.48, 4.0, null, null],
            ["gemini-4-carbon", "gemini-4-carbon", "Gemini 4 Carbon", "gemini", 1, 26.68, 133.4, 1.334, 3936, 27.99, 2.5, null, null],
            ["doubao-seedream-5-5-261028", "doubao-seedream-5-5-261028", "Doubao Seedream 5.5", "image", 0, null, null, null, 258, null, null, null, null],
          ],
        },
        "/_internal_snap/market-deepseek-v4.1-flash.json": {
          schema: 1,
          rows: [
            [0, "default", 0.3, 0, 0, 0.32, 1.28, 0.01, null, 1.8, 92, 0],
            [1, "standard", 0.5, 0, 0, 0.55, 2.2, 0.02, null, 3.1, 88, 0],
            [2, "scam-ultra", 0.01, 0, 0, 0.01, 0.04, 0.001, null, 0.08, 99, 0], // blacklisted!
            [3, "flagged-cheap", 0.02, 0, 0, 0.02, 0.08, 0.002, null, 0.12, 99, 0], // flagged!
            [4, "closed-cheap", 0.03, 0, 0, 0.03, 0.12, null, null, 0.2, 99, 0], // closed!
            [5, "welfare", 0.4, 0, 0, 0.42, 1.68, 0.015, null, 2.4, 85, 0],
          ],
        },
        "/_internal_snap/market-claude-sonnet-5-5.json": {
          schema: 1,
          rows: [
            [0, "Claude Max", 0.8, 0, 0, 2.5, 12.5, 0.25, null, 14.5, 89, 0],
            [1, "default", 1.0, 0, 0, 3.2, 16.0, 0.32, null, 18.8, 84, 0],
            [2, "scam-cc", 0.05, 0, 0, 0.1, 0.5, null, null, 0.9, 99, 0], // blacklisted!
          ],
        },
        "/_internal_snap/market-gpt-6-astra.json": {
          schema: 1,
          rows: [
            [0, "gpt pro 0.15倍率", 0.15, 0, 0, 4.8, 24.0, 0.48, null, 22.0, 91, 0],
            [1, "default", 0.25, 0, 0, 6.2, 31.0, 0.62, null, 30.0, 86, 0],
            [2, "scam-gpt", 0.01, 0, 0, 0.05, 0.25, null, null, 0.5, 99, 0], // blacklisted!
          ],
        },
        "/_internal_snap/market-gemini-4-carbon.json": {
          schema: 1,
          rows: [
            [0, "default", 0.5, 0, 0, 4.2, 21.0, 0.4, null, 21.5, 88, 0],
            [1, "default", 0.6, 0, 0, 5.0, 25.0, 0.5, null, 25.0, 85, 0],
          ],
        },
        "/_internal_snap/market-doubao-seedream-5-5-261028.json": {
          schema: 1,
          rows: [
            [0, "default", 1.0, 0, 1, null, null, null, 0.08, null, null, 0],
            [1, "default", 1.0, 0, 1, null, null, null, 0.12, null, null, 0],
            [2, "scam-img", 0.1, 0, 1, null, null, null, 0.005, null, null, 0], // blacklisted!
          ],
        },
      }
    : {};

  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      if (u.pathname === "/index.html") {
        return new Response(
          '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8" /><title>中转雷达</title><meta name="description" content="default" /></head><body><div id="root"></div><script type="module" src="/assets/index.js"></script></body></html>',
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      }
      const doc = files[u.pathname];
      if (!doc) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
    },
  } as unknown as Fetcher;
}

function buildTestEnv(opts?: { baiduVerify?: string; withSnapshots?: boolean }): Env {
  const policy = {
    ...DEFAULT_PRICE_SHIELD_POLICY,
    enabled: true,
    blacklistDomains: ["blacklisted-scam.example"],
    updatedAt: "baidu-ssr-policy-v1",
  };
  const env: Record<string, unknown> = {
    DB: makeUnusedDb(),
    AUTH_KV: createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify(policy),
    }),
    ASSETS: makeRichSeoAssets(opts?.withSnapshots ?? true),
    SITE_NAME: "中转雷达 · AI 中转比价与稳定性监测",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    SHIELD_SECRET: "baidu-seo-test-secret",
  };
  if (opts?.baiduVerify !== undefined) {
    env.BAIDU_SITE_VERIFICATION = opts.baiduVerify;
  }
  return env as unknown as Env;
}

function extractJsonLdBlocks(html: string): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  const re = /<script\s+type=["']application\/ld\+json["']>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    blocks.push(JSON.parse(m[1]!) as Record<string, unknown>);
  }
  return blocks;
}

describe("Stage 2A: Baidu & domestic search crawler recognition, rich hub SSR, titles & blacklist isolation", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
  });

  it("recognizes Baiduspider, Baiduspider-render, Sogou, 360Spider, YisouSpider, Sosospider & ShenmaSpider and serves 200 public HTML", async () => {
    const domesticBots = [
      "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)",
      "Mozilla/5.0 (compatible; Baiduspider-render/2.0; +http://www.baidu.com/search/spider.html)",
      "Sogou web spider/4.0(+http://www.sogou.com/docs/help/webmasters.htm#07)",
      "Mozilla/5.0 (Windows NT 6.1; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/50.0.2661.102 Safari/537.36; 360Spider",
      "Mozilla/5.0 (compatible; YisouSpider/5.0; +http://www.yisou.com)",
      "Sosospider+(+http://help.soso.com/webspider.htm)",
      "Mozilla/5.0 (Linux; Android 6.0; Nexus 5) ShenmaSpider/1.0",
    ];
    const env = buildTestEnv();

    for (const ua of domesticBots) {
      expect(isSearchEngineBot(ua), `isSearchEngineBot(${ua})`).toBe(true);
      expect(isScraperUserAgent(ua), `isScraperUserAgent(${ua}) must be false`).toBe(false);

      const res = await app.fetch(
        new Request("https://agentied.work/", {
          headers: { "User-Agent": ua },
        }),
        env,
      );
      expect(res.status, `GET / for ${ua}`).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toContain("public");
      expect(res.headers.get("set-cookie")).toBeNull();
    }

    // AI scrapers remain blocked
    for (const scraper of ["GPTBot/1.0", "ClaudeBot/1.0", "Bytespider", "python-requests/2.31.0"]) {
      expect(isSearchEngineBot(scraper), scraper).toBe(false);
      expect(isScraperUserAgent(scraper), scraper).toBe(true);
    }
  });

  it("robots.txt keeps AI scraper blocks and /api/ + /_internal_snap/ disallows without blocking domestic search crawlers", async () => {
    const env = buildTestEnv();
    const res = await app.fetch(new Request("https://agentied.work/robots.txt"), env);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Allow: /");
    expect(text).toContain("Disallow: /api/");
    expect(text).toContain("Disallow: /_internal_snap/");
    expect(text).toContain("User-agent: GPTBot");
    expect(text).toContain("User-agent: ClaudeBot");
    expect(text).toContain("User-agent: CCBot");
    for (const bot of ["Baiduspider", "Sogou", "360Spider", "YisouSpider"]) {
      expect(text).not.toContain(`User-agent: ${bot}\nDisallow: /`);
    }
  });

  it("renders rich first-byte SSR HTML on /, /stations, /models, /free with flagship unit-price table, station table, FAQ, JSON-LD & Baidu meta tags", async () => {
    const env = buildTestEnv({ baiduVerify: "codeva-test-verify-98765" });
    const baiduUa = "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)";

    const expectedTitles: Array<[string, string]> = [
      ["/", "中转雷达｜AI API 中转比价平台 · Claude/GPT/DeepSeek 实时单价"],
      ["/stations", "AI API 中转站排行榜｜30天稳定性与公开报价 · 中转雷达"],
      ["/models", "全模型 AI API 中转比价库｜DeepSeek/Claude/GPT · 中转雷达"],
      ["/free", "公益免费 AI API 中转专区｜0元模型与体验额度 · 中转雷达"],
    ];

    for (const [path, expectedTitle] of expectedTitles) {
      const res = await app.fetch(
        new Request(`https://agentied.work${path}`, { headers: { "User-Agent": baiduUa } }),
        env,
      );
      expect(res.status, `GET ${path}`).toBe(200);
      const html = await res.text();

      // Exact crisp Baidu-friendly title
      expect(html, `title on ${path}`).toContain(`<title>${expectedTitle}</title>`);

      // Baidu head signals
      expect(html).toContain('<meta name="applicable-device" content="pc,mobile" />');
      expect(html).toContain('<meta name="baidu-site-verification" content="codeva-test-verify-98765" />');

      // Rich semantic tables inside #root
      expect(html).toContain("<table");
      expect(html).toContain("DeepSeek V4.1 Flash");
      expect(html).toContain("Claude Sonnet 5.5");
      expect(html).toContain("GPT-6 Astra");
      expect(html).toContain("Gemini 4 Carbon");
      expect(html).toContain("Doubao Seedream 5.5");
      // Real unit prices (CNY / 1M tokens & per call), NEVER monthly estimate!
      expect(html).toContain("输入 ¥0.42 / 输出 ¥1.68");
      expect(html).toContain("输入 ¥0.32 / 输出 ¥1.28");
      expect(html).toContain("¥0.1 / 次");
      expect(html).toContain("¥0.08 / 次起");
      expect(html).not.toMatch(/月费|月估|按月|\/月/);

      // Active public stations table with opaque /s/rp_ link and factual metrics
      expect(html).toContain("Alpha 稳定站");
      expect(html).toContain("99.9%");
      expect(html).toContain("410 ms");
      expect(html).toContain("245 款");
      expect(html).toContain("/s/rp_");
      expect(html).not.toContain("alpha-relay.example");
      expect(html).not.toContain("防降智通过");

      // 4-Item Plain-Chinese FAQ section
      expect(html).toContain("AI API 中转站怎么核算真实人民币单价？");
      expect(html).toContain("为什么有的低价中转站会被标为观察或预警？");
      expect(html).toContain("Claude / GPT / DeepSeek 晚高峰掉线怎么对比筛选？");
      expect(html).toContain("站长免费送测、社区观察和独立实付核验有什么区别？");

      // FAQPage JSON-LD alongside WebSite, Organization, BreadcrumbList
      const ldBlocks = extractJsonLdBlocks(html);
      const types = ldBlocks.map((b) => b["@type"]);
      expect(types).toContain("WebSite");
      expect(types).toContain("Organization");
      expect(types).toContain("BreadcrumbList");
      expect(types).toContain("FAQPage");
      const faqLd = ldBlocks.find((b) => b["@type"] === "FAQPage")!;
      const questions = faqLd["mainEntity"] as Array<Record<string, unknown>>;
      expect(questions.length).toBe(4);
      expect(questions[0]!["name"]).toBe("AI API 中转站怎么核算真实人民币单价？");

      // Preserved #rp-ssr-hub links
      expect(html).toContain('id="rp-ssr-hub"');
      expect(html).toContain('href="https://agentied.work/model/deepseek-v4.1-flash"');
    }

    // Without BAIDU_SITE_VERIFICATION env var, tag must not be emitted
    const noVerifyEnv = buildTestEnv();
    const resNoVerify = await app.fetch(
      new Request("https://agentied.work/", { headers: { "User-Agent": baiduUa } }),
      noVerifyEnv,
    );
    const htmlNoVerify = await resNoVerify.text();
    expect(htmlNoVerify).not.toContain("baidu-site-verification");
    expect(htmlNoVerify).toContain('<meta name="applicable-device" content="pc,mobile" />');

    // Noindex pages (e.g. /admin) must not emit applicable-device
    const adminRes = await app.fetch(
      new Request("https://agentied.work/admin", { headers: { "User-Agent": baiduUa } }),
      env,
    );
    const adminHtml = await adminRes.text();
    expect(adminHtml).toContain('content="noindex, nofollow"');
    expect(adminHtml).not.toContain('name="applicable-device"');
  });

  it("never leaks blacklisted, flagged, or inactive stations into hub SSR tables or /model/:slug live quote tables", async () => {
    const env = buildTestEnv();
    const baiduUa = "Mozilla/5.0 (compatible; Baiduspider-render/2.0; +http://www.baidu.com/search/spider.html)";

    const routes = ["/", "/stations", "/models", "/free", "/model/deepseek-v4.1-flash", "/model/claude-sonnet-5-5"];
    for (const path of routes) {
      const res = await app.fetch(
        new Request(`https://agentied.work${path}`, { headers: { "User-Agent": baiduUa } }),
        env,
      );
      expect(res.status, `GET ${path}`).toBe(200);
      const html = await res.text();
      const lower = html.toLowerCase();

      // Blacklisted station domain, name, group, and scam price must NEVER appear
      expect(lower, `blacklisted domain on ${path}`).not.toContain("blacklisted-scam");
      expect(html, `blacklisted name on ${path}`).not.toContain("Blacklisted Scam Hub");
      expect(html, `blacklisted group on ${path}`).not.toContain("scam-ultra");
      expect(html, `blacklisted price on ${path}`).not.toContain("¥0.01 / 输出 ¥0.04");
      expect(html, `blacklisted call price on ${path}`).not.toContain("¥0.005");

      // Flagged & closed stations must NEVER appear either
      expect(lower, `flagged domain on ${path}`).not.toContain("flagged-trap");
      expect(html, `flagged name on ${path}`).not.toContain("Flagged Trap Hub");
      expect(lower, `closed domain on ${path}`).not.toContain("closed-station");
      expect(html, `closed name on ${path}`).not.toContain("Closed Offline Hub");
    }

    // /model/deepseek-v4.1-flash keeps 2 JSON-LD blocks and renders live top-5 unit-price table
    const modelRes = await app.fetch(
      new Request("https://agentied.work/model/deepseek-v4.1-flash", { headers: { "User-Agent": baiduUa } }),
      env,
    );
    const modelHtml = await modelRes.text();
    expect(extractJsonLdBlocks(modelHtml).length).toBe(2);
    expect(modelHtml).toContain("公开在售站点单价参考（Top 3）");
    expect(modelHtml).toContain("Alpha 稳定站");
    expect(modelHtml).toContain("输入 ¥0.32 / 输出 ¥1.28 / 缓存 ¥0.01");
    expect(modelHtml).toContain("Beta 极速站");
    expect(modelHtml).toContain("Gamma 公益站");
  });

  it("degrades gracefully with 0 D1 reads when snapshots are absent", async () => {
    const env = buildTestEnv({ withSnapshots: false });
    const res = await app.fetch(
      new Request("https://agentied.work/", {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)" },
      }),
      env,
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<title>中转雷达｜AI API 中转比价平台 · Claude/GPT/DeepSeek 实时单价</title>");
    expect(html).toContain("AI API 中转站怎么核算真实人民币单价？");
    expect(html).toContain('id="rp-ssr-hub"');
  });
});
