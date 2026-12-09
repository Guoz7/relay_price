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
          medianMonthlyCny: 12.96, // intentionally slightly below benchmark floor 14.49 * 0.9 = 13.041 to test floor clamp!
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
    benchmarkEnabled: true,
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
      const offers = productLd!["offers"] as Record<string, unknown>;
      expect(offers["@type"]).toBe("AggregateOffer");
      expect(offers["priceCurrency"]).toBe("CNY");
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

  it("③ strictly prevents leaking shielded/blacklisted domains, sub-floor ultra-low prices, or unescaped XSS", async () => {
    const env = buildEnv();
    const checkModels = [
      { slug: "deepseek-v4.1-flash", median: 3.26, bench: 0.6, forbiddenPrices: ["0.12"] },
      { slug: "claude-sonnet-5-5", median: 12.96, bench: 14.49, forbiddenPrices: ["1.5", "1.50", "12.96"] },
      { slug: "gpt-6-astra", median: 35.64, bench: 25.0, forbiddenPrices: ["0.88"] },
    ];

    const floorPolicy = {
      ...DEFAULT_PRICE_SHIELD_POLICY,
      marketFloorEnabled: true,
      benchmarkEnabled: true,
    };
    for (const item of checkModels) {
      const floor = computeModelFloor(floorPolicy, item.median, item.bench);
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

      // Must never leak shielded cheapest_domain or blacklisted recommended_domain in any form
      expect(html.toLowerCase()).not.toContain("ultra-low-dumping");
      expect(html.toLowerCase()).not.toContain("ultralow");
      expect(html.toLowerCase()).not.toContain("blacklisted-secret");

      // Must never leak raw sub-floor prices
      for (const fp of item.forbiddenPrices) {
        expect(html).not.toContain(`¥${fp}`);
        expect(html).not.toContain(`"${fp}"`);
      }

      // JSON-LD Product Offer lowPrice must be >= effective price-shield floor
      const ldBlocks = extractJsonLdBlocks(html);
      const productLd = ldBlocks.find((b) => b["@type"] === "Product")!;
      const offers = productLd["offers"] as Record<string, unknown>;
      expect(Number(offers["lowPrice"])).toBeGreaterThanOrEqual(floor.effectiveFloorCny);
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
});
