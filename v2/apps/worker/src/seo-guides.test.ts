import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import app from "./index.js";
import type { Env } from "./env.js";
import {
  DEFAULT_PRICE_SHIELD_POLICY,
  PRICE_SHIELD_KV_KEY,
  computeModelFloor,
  invalidatePriceShieldCache,
} from "./lib/price-shield.js";
import {
  TOP_SEO_MODEL_SLUGS,
  getModelBuyingGuide,
  renderModelGuideSsrHtml,
  serializeJsonLd,
} from "./lib/model-guides.js";
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";
import { encodeSiteToken } from "./lib/shield.js";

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
    async list(opts?: { prefix?: string; limit?: number }) {
      const prefix = opts?.prefix ?? "";
      const limit = opts?.limit ?? 1000;
      const keys = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .slice(0, limit)
        .map((name) => ({ name }));
      return { keys, list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
}

function makeDummyDb(): D1Database {
  const err = new Error("D1_ERROR: mocked DB unused in snapshot/SEO path");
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

function makeSeoTestAssets(): Fetcher {
  const makeStationTuple = (
    domain: string,
    name: string,
    score: number,
    dsMon: number,
    claudeMon: number,
    gptMon: number,
  ) => [
    domain,
    name,
    "A",
    score,
    1,
    "active",
    16,
    null,
    99.8,
    520,
    880,
    "111111111111111111111111111111",
    45000,
    420,
    96,
    80,
    60,
    1.0,
    "L2+",
    62,
    390,
    0.85,
    130,
    4,
    85,
    claudeMon,
    2.5,
    12.5,
    gptMon,
    3.5,
    17.5,
    dsMon,
    0.3,
    1.2,
    "82,82,82,82,82,82,82",
    "2026-12-09T00:00:00Z",
    "2026-12-09T00:00:00Z",
    null,
    0,
    null,
    `https://${domain}`,
    null,
  ];

  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "test-seo-guides-v1",
      updatedAt: "2026-12-09T00:00:00Z",
      corpus: {
        totalIndexed: 4,
        activeGateways: 4,
        pricedStations: 4,
        totalModels: 4,
        verifiedStations: 4,
        flaggedStations: 0,
        freeStations: 0,
      },
      flagships: [
        {
          slug: "deepseek-v4.1-flash",
          canonical: "deepseek-v4.1-flash",
          displayName: "DeepSeek V4.1 Flash",
          family: "deepseek",
          stationCount: 3646,
          officialInCny: 1,
          officialOutCny: 4,
          officialCacheCny: 0.02,
          medianMonthlyCny: 3.26,
        },
        {
          slug: "claude-sonnet-5-5",
          canonical: "claude-sonnet-5-5",
          displayName: "Claude Sonnet 5.5",
          family: "claude",
          stationCount: 4117,
          officialInCny: 13.34,
          officialOutCny: 66.7,
          officialCacheCny: 0.667,
          medianMonthlyCny: 12.96, // real market median; the page must show it as-is (no market-floor rewrite)
        },
        {
          slug: "gpt-6-astra",
          canonical: "gpt-6-astra",
          displayName: "GPT-6 Astra",
          family: "gpt",
          stationCount: 5238,
          officialInCny: 66.7,
          officialOutCny: 333.5,
          officialCacheCny: 6.67,
          medianMonthlyCny: 35.64,
        },
      ],
      families: [
        { id: "deepseek", count: 1 },
        { id: "claude", count: 1 },
        { id: "gpt", count: 1 },
        { id: "qwen", count: 1 },
      ],
      adSlots: [],
      changes: [],
      verifications: {},
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        makeStationTuple("agentied.top", "Agentied API", 93, 0.6, 14.49, 25.0),
        makeStationTuple("ultra-low-dumping.example", "UltraLow Dumping Trap", 72, 0.12, 1.5, 0.88),
        makeStationTuple("blacklisted-secret.example", "Blacklisted Secret Relay", 88, 3.1, 18.0, 36.0),
        makeStationTuple("healthy-mainline.example", "Healthy Mainline", 91, 3.4, 19.2, 38.5),
      ],
    },
    "/_internal_snap/models.json": {
      schema: 1,
      rows: [
        [
          "deepseek-v4.1-flash",
          "deepseek-v4.1-flash",
          "DeepSeek V4.1 Flash",
          "deepseek",
          1,
          1,
          4,
          0.02,
          3646,
          3.26,
          0.12,
          "ultra-low-dumping.example",
          "blacklisted-secret.example",
        ],
        [
          "claude-sonnet-5-5",
          "claude-sonnet-5-5",
          "Claude Sonnet 5.5",
          "claude",
          1,
          13.34,
          66.7,
          0.667,
          4117,
          12.96,
          1.5,
          "ultra-low-dumping.example",
          "blacklisted-secret.example",
        ],
        [
          "gpt-6-astra",
          "gpt-6-astra",
          "GPT-6 Astra",
          "gpt",
          1,
          66.7,
          333.5,
          6.67,
          5238,
          35.64,
          0.88,
          "ultra-low-dumping.example",
          "blacklisted-secret.example",
        ],
        [
          "qwen3.8-max",
          "qwen3.8-max",
          "Qwen 3.8 Max",
          "qwen",
          0,
          8,
          32,
          0.8,
          920,
          18.5,
          0.35,
          "ultra-low-dumping.example",
          "healthy-mainline.example",
        ],
      ],
    },
    "/_internal_snap/market-deepseek-v4.1-flash.json": {
      schema: 1,
      rows: [
        [0, "default", 0.1, 0, 0, 0.11, 0.44, 0.02, null, 0.6, 95, 0],
        [1, "dump", 0.02, 0, 0, 0.02, 0.08, null, null, 0.12, 99, 0],
        [2, "default", 0.5, 0, 0, 0.5, 2.0, 0.05, null, 3.1, 72, 0],
        [3, "default", 0.55, 0, 0, 0.55, 2.2, 0.05, null, 3.4, 69, 0],
      ],
    },
    "/_internal_snap/market-claude-sonnet-5-5.json": {
      schema: 1,
      rows: [
        [0, "Claude Max", 0.8, 0, 0, 2.24, 11.18, 0.2, null, 14.49, 88, 0],
        [1, "dump-cc", 0.1, 0, 0, 0.2, 1.0, null, null, 1.5, 98, 0],
        [2, "default", 1.0, 0, 0, 3.0, 15.0, 0.3, null, 18.0, 82, 0],
        [3, "default", 1.05, 0, 0, 3.2, 16.0, 0.3, null, 19.2, 80, 0],
      ],
    },
    "/_internal_snap/market-gpt-6-astra.json": {
      schema: 1,
      rows: [
        [0, "gpt pro 0.15倍率", 0.15, 0, 0, 4.0, 20.0, 0.4, null, 25.0, 93, 0],
        [1, "dump-gpt", 0.01, 0, 0, 0.1, 0.5, null, null, 0.88, 99, 0],
        [2, "default", 0.25, 0, 0, 6.0, 30.0, 0.6, null, 36.0, 90, 0],
        [3, "default", 0.28, 0, 0, 6.5, 32.0, 0.65, null, 38.5, 89, 0],
      ],
    },
  };

  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      if (u.pathname === "/index.html") {
        return new Response(
          '<!doctype html><html lang="zh-CN"><head><title>RelayPrice</title><meta name="description" content="default" /></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      }
      const doc = files[u.pathname];
      if (!doc) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
    },
  } as unknown as Fetcher;
}

function buildEnv(): Env {
  const policy = {
    ...DEFAULT_PRICE_SHIELD_POLICY,
    enabled: true,
    marketFloorEnabled: true,
    blacklistDomains: ["blacklisted-secret.example"],
  };
  return {
    DB: makeDummyDb(),
    AUTH_KV: createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify(policy),
    }),
    ASSETS: makeSeoTestAssets(),
    SITE_NAME: "RelayPrice · AI 中转比价与稳定性监测",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    ADMIN_SECRET: "test-admin-secret-seo",
  };
}

function extractSsrGuideSection(html: string): string {
  const match = html.match(/<div\s+id=["']root["'][^>]*>([\s\S]*?)<\/div>\s*<script/i);
  expect(match).not.toBeNull();
  const inner = match![1]!;
  expect(inner).toContain('<section id="rp-ssr-guide"');
  return inner;
}

function countChineseChars(htmlFragment: string): number {
  const textOnly = htmlFragment
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ");
  return (textOnly.match(/[\u4e00-\u9fff]/g) ?? []).length;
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

describe("Track 4: /model/:slug thick SSR SEO guides, dual JSON-LD, price-shield safety & sitemap", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
  });

  it("① renders >= 800 pure Chinese chars inside #root > #rp-ssr-guide with canonical internal links for flagship models", async () => {
    const env = buildEnv();
    const coreTargets = ["deepseek-v4.1-flash", "claude-sonnet-5-5", "gpt-6-astra"] as const;

    for (const slug of coreTargets) {
      const res = await app.fetch(
        new Request(`https://agentied.work/model/${slug}`, {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
          },
        }),
        env,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toContain("public");

      const html = await res.text();
      expect(html).toContain(`<link rel="canonical" href="https://agentied.work/model/${slug}" />`);
      expect(html).not.toContain("noindex");

      const ssrSection = extractSsrGuideSection(html);
      const zhCount = countChineseChars(ssrSection);
      expect(zhCount).toBeGreaterThanOrEqual(800);

      // Required canonical internal navigation links
      expect(ssrSection).toContain('href="https://agentied.work/stations"');
      expect(ssrSection).toContain('href="https://agentied.work/compare"');
      expect(ssrSection).toContain('href="https://agentied.work/models"');
      expect(ssrSection).toContain('href="https://agentied.work/verify"');
    }

    // Verify all 20 TOP_SEO_MODEL_SLUGS and family-fallback models also render >= 800 pure Chinese chars
    expect(TOP_SEO_MODEL_SLUGS.length).toBe(20);
    for (const slug of [...TOP_SEO_MODEL_SLUGS, "qwen3.8-max"]) {
      const guide = getModelBuyingGuide(
        slug,
        slug === "qwen3.8-max"
          ? { canonical: "qwen3.8-max", displayName: "Qwen 3.8 Max", family: "qwen", stationCount: 920, medianMonthlyCny: 18.5 }
          : null,
      );
      expect(guide).not.toBeNull();
      expect(guide!.useCases.length).toBeGreaterThanOrEqual(3);
      expect(guide!.buyingChecklist.length).toBeGreaterThanOrEqual(3);
      expect(guide!.pitfalls.length).toBeGreaterThanOrEqual(2);
      expect(guide!.faqs.length).toBeGreaterThanOrEqual(3);

      const fragment = renderModelGuideSsrHtml(guide!, "https://agentied.work");
      expect(countChineseChars(fragment)).toBeGreaterThanOrEqual(800);
    }
  });

  it("② embeds valid, parseable Product (with compliant Offer range) and FAQPage JSON-LD schemas", async () => {
    const env = buildEnv();
    const targets = ["deepseek-v4.1-flash", "claude-sonnet-5-5", "gpt-6-astra"] as const;

    for (const slug of targets) {
      const res = await app.fetch(
        new Request(`https://agentied.work/model/${slug}`, {
          headers: { "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0" },
        }),
        env,
      );
      expect(res.status).toBe(200);
      const html = await res.text();
      const ldBlocks = extractJsonLdBlocks(html);
      expect(ldBlocks.length).toBe(2);

      const productLd = ldBlocks.find((b) => b["@type"] === "Product");
      const faqLd = ldBlocks.find((b) => b["@type"] === "FAQPage");
      expect(productLd).toBeDefined();
      expect(faqLd).toBeDefined();

      expect(productLd!["@context"]).toBe("https://schema.org");
      expect(productLd!["sku"]).toBe(slug);
      expect(productLd!["image"]).toEqual(["https://agentied.work/og-cover.png"]);
      const offers = productLd!["offers"] as Record<string, unknown>;
      expect(offers["@type"]).toBe("AggregateOffer");
      expect(offers["priceCurrency"]).toBe("CNY");
      expect("seller" in offers).toBe(false);
      const lowPrice = Number(offers["lowPrice"]);
      const highPrice = Number(offers["highPrice"]);
      expect(Number.isFinite(lowPrice) && lowPrice > 0).toBe(true);
      expect(Number.isFinite(highPrice) && highPrice >= lowPrice).toBe(true);
      expect(Number(offers["offerCount"])).toBeGreaterThanOrEqual(1);

      expect(faqLd!["@context"]).toBe("https://schema.org");
      const entities = faqLd!["mainEntity"] as Array<Record<string, unknown>>;
      expect(Array.isArray(entities)).toBe(true);
      expect(entities.length).toBeGreaterThanOrEqual(3);
      for (const q of entities) {
        expect(q["@type"]).toBe("Question");
        expect(typeof q["name"]).toBe("string");
        const ans = q["acceptedAnswer"] as Record<string, unknown>;
        expect(ans["@type"]).toBe("Answer");
        expect((ans["text"] as string).length).toBeGreaterThan(20);
      }
    }
  });

  it("③ never leaks blacklisted domains or unescaped XSS, and shows real (unrewritten) median prices", async () => {
    const env = buildEnv();
    const checkModels = [
      { slug: "deepseek-v4.1-flash", median: 3.26 },
      { slug: "claude-sonnet-5-5", median: 12.96 },
      { slug: "gpt-6-astra", median: 35.64 },
    ];

    const floorPolicy = {
      ...DEFAULT_PRICE_SHIELD_POLICY,
      marketFloorEnabled: true,
    };
    for (const item of checkModels) {
      const floor = computeModelFloor(floorPolicy, item.median);
      const res = await app.fetch(
        new Request(`https://agentied.work/model/${item.slug}`, {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)",
          },
        }),
        env,
      );
      expect(res.status).toBe(200);
      const html = await res.text();

      // Must never leak the explicitly blacklisted domain in any form
      expect(html.toLowerCase()).not.toContain("blacklisted-secret");

      // Real prices are shown as-is: the market floor only flags (never rewrites) the median
      expect(html).toContain(`¥${item.median}`);
      expect(floor.effectiveFloorCny).toBeGreaterThanOrEqual(0);

      // JSON-LD Product Offer lowPrice stays a real, positive quote
      const ldBlocks = extractJsonLdBlocks(html);
      const productLd = ldBlocks.find((b) => b["@type"] === "Product")!;
      const offers = productLd["offers"] as Record<string, unknown>;
      expect(Number(offers["lowPrice"])).toBeGreaterThan(0);
    }

    // XSS escaping check on HTML fragment & JSON-LD serializer
    const xssGuide = getModelBuyingGuide("custom-xss-model", {
      canonical: "custom-xss-model",
      displayName: '</script><img src=x onerror="alert(1)">',
      family: "gpt",
      stationCount: 5,
      medianMonthlyCny: 20,
    });
    expect(xssGuide).not.toBeNull();
    const ssrHtml = renderModelGuideSsrHtml(xssGuide!, "https://agentied.work");
    expect(ssrHtml).not.toContain("<img");
    expect(ssrHtml).not.toContain("</script>");
    const safeLd = serializeJsonLd({ name: '</script><script>alert("xss")</script>' });
    expect(safeLd).not.toContain("</script>");
    expect(JSON.parse(safeLd).name).toBe('</script><script>alert("xss")</script>');
  });

  it("④ prioritizes all Top 20 SEO model URLs at the front of /sitemap.xml with zero duplicates", async () => {
    const env = buildEnv();
    const res = await app.fetch(new Request("https://agentied.work/sitemap.xml"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");

    const xml = await res.text();
    const locs = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g)).map((m) => m[1]!);

    // Zero duplicate URLs across the entire sitemap
    expect(new Set(locs).size).toBe(locs.length);

    const modelLocs = locs.filter((u) => u.includes("/model/"));
    expect(modelLocs.length).toBe(TOP_SEO_MODEL_SLUGS.length + 1); // 20 Top SEO + qwen3.8-max from snapshot

    // First 20 /model/ URLs must strictly match TOP_SEO_MODEL_SLUGS in order
    const expectedTopUrls = TOP_SEO_MODEL_SLUGS.map(
      (s) => `https://agentied.work/model/${encodeURIComponent(s)}`,
    );
    expect(modelLocs.slice(0, TOP_SEO_MODEL_SLUGS.length)).toEqual(expectedTopUrls);
    expect(modelLocs[TOP_SEO_MODEL_SLUGS.length]).toBe("https://agentied.work/model/qwen3.8-max");
  });

  it("⑤ strips query params from every route canonical and emits complete OpenGraph + Twitter tags", async () => {
    const env = buildEnv();
    const ua = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
    const cases = [
      ["/?site=x&detail=y&sort=z&page=2&tier=pro", "https://agentied.work/"],
      ["/models?sort=price&page=2&tier=pro&site=x", "https://agentied.work/models"],
      ["/stations?sort=uptime&page=3&detail=y", "https://agentied.work/stations"],
      ["/free?ref=abc&tier=pro", "https://agentied.work/free"],
      ["/compare?site=a&detail=y&page=4", "https://agentied.work/compare"],
      [
        "/model/deepseek-v4.1-flash?site=x&detail=y&sort=z&page=2&tier=pro",
        "https://agentied.work/model/deepseek-v4.1-flash",
      ],
    ] as const;

    for (const [path, canonical] of cases) {
      const res = await app.fetch(new Request(`https://agentied.work${path}`, { headers: { "User-Agent": ua } }), env);
      expect(res.status, `GET ${path}`).toBe(200);
      const html = await res.text();
      expect(html, `canonical for ${path}`).toContain(`<link rel="canonical" href="${canonical}" />`);
      expect(html).not.toContain(`<link rel="canonical" href="${canonical}?`);
      expect(html).toContain('<meta property="og:type"');
      expect(html).toContain('<meta property="og:title" content="');
      expect(html).toContain('<meta property="og:description" content="');
      expect(html).toContain(`<meta property="og:url" content="${canonical}" />`);
      expect(html).toContain('<meta property="og:image" content="https://agentied.work/og-cover.png" />');
      expect(html).toContain('<meta property="og:image:type" content="image/png" />');
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
      expect(html).toContain('<meta name="twitter:title" content="');
      expect(html).toContain('<meta name="twitter:description" content="');
      expect(html).toContain('<meta name="twitter:image" content="https://agentied.work/og-cover.png" />');
    }

    const homeHtml = await (
      await app.fetch(new Request("https://agentied.work/", { headers: { "User-Agent": ua } }), env)
    ).text();
    expect(homeHtml).toContain("实时监测 AI API 中转站公开单价、30 天在线稳定性与实测验证证据，一眼看清稳不稳、贵不贵。");
    expect(homeHtml).not.toContain("按月费用直算对比");
  });

  it("⑥ normalizes /s/:param canonical (preserving opaque rp_ tokens) and returns true 404 + X-Robots-Tag on unknown routes", async () => {
    const env = buildEnv();
    const ua = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

    const sRes = await app.fetch(
      new Request("https://agentied.work/s/HEALTHY-MAINLINE.EXAMPLE?site=x&detail=y&tier=pro", {
        headers: { "User-Agent": ua },
      }),
      env,
    );
    expect(sRes.status).toBe(200);
    const sHtml = await sRes.text();
    expect(sHtml).toContain('<link rel="canonical" href="https://agentied.work/s/healthy-mainline.example" />');
    expect(sHtml).not.toContain("canonical\" href=\"https://agentied.work/s/HEALTHY-MAINLINE.EXAMPLE");

    const opaqueToken = await encodeSiteToken("healthy-mainline.example", env);
    const tokenRes = await app.fetch(
      new Request(`https://agentied.work/s/${encodeURIComponent(opaqueToken)}?utm=1`, {
        headers: { "User-Agent": ua },
      }),
      env,
    );
    expect(tokenRes.status).toBe(200);
    const tokenHtml = await tokenRes.text();
    expect(tokenHtml).toContain(`<link rel="canonical" href="https://agentied.work/s/${encodeURIComponent(opaqueToken)}" />`);
    expect(tokenHtml).not.toContain("healthy-mainline.example");

    const unknownStationRes = await app.fetch(
      new Request("https://agentied.work/s/does-not-exist-station.example", {
        headers: { "User-Agent": ua },
      }),
      env,
    );
    expect(unknownStationRes.status).toBe(404);
    expect(unknownStationRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");

    const adminRes = await app.fetch(new Request("https://agentied.work/admin?site=x&detail=y", { headers: { "User-Agent": ua } }), env);
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const adminHtml = await adminRes.text();
    expect(adminHtml).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(adminHtml).toContain('<link rel="canonical" href="https://agentied.work/admin" />');

    const unknownRes = await app.fetch(
      new Request("https://agentied.work/this-route-does-not-exist?utm=1", { headers: { "User-Agent": ua } }),
      env,
    );
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const unknownHtml = await unknownRes.text();
    expect(unknownHtml).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(unknownHtml).toContain('<link rel="canonical" href="https://agentied.work/this-route-does-not-exist" />');
    expect(unknownHtml).not.toContain('<link rel="canonical" href="https://agentied.work/" />');

    const unknownModelRes = await app.fetch(
      new Request("https://agentied.work/model/not-a-real-model-xyz?sort=z", { headers: { "User-Agent": ua } }),
      env,
    );
    expect(unknownModelRes.status).toBe(404);
    expect(unknownModelRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const unknownModelHtml = await unknownModelRes.text();
    expect(unknownModelHtml).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(unknownModelHtml).toContain(
      '<link rel="canonical" href="https://agentied.work/model/not-a-real-model-xyz" />',
    );

    // Malformed percent-encoding must not throw a 500 crawl error
    const malformedRes = await app.fetch(
      new Request("https://agentied.work/model/%E0%A4%A", { headers: { "User-Agent": ua } }),
      env,
    );
    expect(malformedRes.status).toBe(404);
    expect(malformedRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("⑦ keeps robots.txt pinned rules and adds Disallow: /index.html", async () => {
    const env = buildEnv();
    const res = await app.fetch(new Request("https://agentied.work/robots.txt"), env);
    expect(res.status).toBe(200);
    const lines = (await res.text()).split(/\r?\n/).map((line) => line.trim());
    expect(lines).toContain("Disallow: /index.html");
    expect(lines).toContain("Disallow: /_internal_snap/");
    expect(lines).toContain("Disallow: /api/");
    expect(lines).not.toContain("Disallow: /api");
    expect(lines).toContain("Disallow: /go/");
    expect(lines).toContain("Disallow: /admin");
    expect(lines).toContain("Sitemap: https://agentied.work/sitemap.xml");
  });

  it("⑧ uses real snapshot updatedAt for sitemap lastmod instead of fabricating today", async () => {
    const env = buildEnv();
    const res = await app.fetch(new Request("https://agentied.work/sitemap.xml"), env);
    expect(res.status).toBe(200);
    const xml = await res.text();
    const lastmods = Array.from(xml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)).map((m) => m[1]!);
    expect(lastmods.length).toBeGreaterThan(20);
    expect(new Set(lastmods)).toEqual(new Set(["2026-12-09"]));
    expect(xml).not.toContain(`<lastmod>${new Date().toISOString().slice(0, 10)}</lastmod>`);
  });

  it("⑨ injects WebSite/SearchAction + Organization + BreadcrumbList and SSR hub nav on hub routes while keeping model pages at 2 JSON-LD blocks", async () => {
    const env = buildEnv();
    const ua = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

    for (const path of ["/", "/models", "/stations", "/free", "/compare"]) {
      const res = await app.fetch(new Request(`https://agentied.work${path}`, { headers: { "User-Agent": ua } }), env);
      expect(res.status, `GET ${path}`).toBe(200);
      const html = await res.text();
      expect(html).toContain('<nav aria-label="热门模型与导航索引" id="rp-ssr-hub"');
      const rootMatch = html.match(/<div[^>]*id="root"[^>]*>([\s\S]*?)<\/div>\s*(?:<script|<\/body>)/i);
      expect(rootMatch, `#root must contain hub nav on ${path}`).not.toBeNull();
      const rootInner = rootMatch![1]!;
      expect(rootInner).toContain('id="rp-ssr-hub"');
      expect(rootInner).toContain('href="https://agentied.work/model/deepseek-v4.1-flash"');
      expect(rootInner).toContain('href="https://agentied.work/models"');
      expect(rootInner).toContain('href="https://agentied.work/stations"');
      expect(rootInner).toContain('href="https://agentied.work/compare"');

      const blocks = extractJsonLdBlocks(html);
      const types = blocks.map((b) => b["@type"]);
      expect(types).toContain("WebSite");
      expect(types).toContain("Organization");
      expect(types).toContain("BreadcrumbList");
      const website = blocks.find((b) => b["@type"] === "WebSite")!;
      const action = website["potentialAction"] as Record<string, unknown>;
      expect(action["@type"]).toBe("SearchAction");
      expect(JSON.stringify(website)).toContain("/?q={search_term_string}");
    }

    const modelRes = await app.fetch(
      new Request("https://agentied.work/model/deepseek-v4.1-flash", { headers: { "User-Agent": ua } }),
      env,
    );
    const modelHtml = await modelRes.text();
    expect(extractJsonLdBlocks(modelHtml).length).toBe(2);
    expect(modelHtml).not.toContain('id="rp-ssr-hub"');
  });

  it("⑩ ships dedicated 2026 flagship guides with unit-price copy and media fallbacks without token/monthly text", () => {
    const flagshipMeta: Record<string, string> = {
      "gpt-6.3-astra": "gpt",
      "gemini-4-argon": "gemini",
      "qwen3.8-max": "qwen",
      "minimax-m4": "minimax",
      "deepseek-v4.1-flash-1214": "deepseek",
      "claude-fable-5-2": "claude",
    };
    for (const [slug, family] of Object.entries(flagshipMeta)) {
      const guide = getModelBuyingGuide(slug, {
        canonical: slug,
        displayName: slug,
        family,
        stationCount: 128,
        medianMonthlyCny: 88.88,
      });
      expect(guide, `guide for ${slug}`).not.toBeNull();
      expect(guide!.useCases.length).toBeGreaterThanOrEqual(3);
      expect(guide!.buyingChecklist.length).toBeGreaterThanOrEqual(3);
      expect(guide!.pitfalls.length).toBeGreaterThanOrEqual(2);
      expect(guide!.faqs.length).toBeGreaterThanOrEqual(3);
      const html = renderModelGuideSsrHtml(guide!, "https://agentied.work");
      expect(countChineseChars(html), `${slug} zh chars`).toBeGreaterThanOrEqual(800);
      expect(html, `${slug} unit price copy`).toContain("每百万 Token");
      expect(html, `${slug} must not emit fake monthly estimates`).not.toMatch(/月费|月估|按月|每月|\/ 月|\/月/);
      expect(html).not.toContain("88.88");
      expect(html).toContain("API 中转哪家便宜");
    }

    const mediaGuide = getModelBuyingGuide("gpt-image-2.6-flare", {
      canonical: "gpt-image-2.6-flare",
      displayName: "GPT Image 2.6 Flare",
      family: "gpt",
      stationCount: 50,
      medianMonthlyCny: 99,
    });
    expect(mediaGuide).not.toBeNull();
    expect(mediaGuide!.category).toBe("image");
    expect(mediaGuide!.pricingBasis).toBe("per_call");
    const mediaHtml = renderModelGuideSsrHtml(mediaGuide!, "https://agentied.work");
    expect(countChineseChars(mediaHtml)).toBeGreaterThanOrEqual(800);
    expect(mediaHtml).toContain("按次");
    expect(mediaHtml).toContain("30 天");
    expect(mediaHtml).not.toContain("每百万 Token");
    expect(mediaHtml).not.toContain("/v1/chat/completions");
    expect(mediaHtml).not.toMatch(/月费|月估|按月|每月|\/ 月|\/月/);
    expect(mediaHtml).not.toContain("99");

    const videoGuide = getModelBuyingGuide("seedance-2.5", {
      canonical: "seedance-2.5",
      displayName: "Seedance 2.5",
      family: "video",
      stationCount: 20,
    });
    expect(videoGuide).not.toBeNull();
    expect(videoGuide!.category).toBe("video");
    expect(videoGuide!.pricingBasis).toBe("per_call");
    const videoHtml = renderModelGuideSsrHtml(videoGuide!, "https://agentied.work");
    expect(countChineseChars(videoHtml)).toBeGreaterThanOrEqual(800);
    expect(videoHtml).toContain("按次");
    expect(videoHtml).not.toContain("每百万 Token");
    expect(videoHtml).not.toMatch(/月费|月估|按月|每月|\/ 月|\/月/);
  });

  it("⑪ ships real 1200x630 branded OpenGraph cover PNG + SVG assets referenced by SSR og:image & Product JSON-LD", () => {
    const svg = readFileSync(new URL("../../web/public/og-cover.svg", import.meta.url), "utf8");
    expect(svg).toContain('width="1200"');
    expect(svg).toContain('height="630"');
    expect(svg).toContain('viewBox="0 0 1200 630"');
    expect(svg).toContain("RelayPrice");
    expect(svg).toContain("AI API 中转站");
    expect(svg).toContain("公开报价");
    expect(svg).toContain("稳定性");

    const png = readFileSync(new URL("../../web/public/og-cover.png", import.meta.url));
    // PNG magic signature + IHDR width (1200) & height (630)
    expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
});
