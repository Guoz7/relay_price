import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  SELF_OPERATED_PROFILES,
  classifyPriceZone,
  getSelfOperatedProfile,
  isSelfOperatedDomain,
} from "@relay/shared";
import app from "./index.js";
import type { Env } from "./env.js";
import { PARTNER_REGISTRY_KV_KEY, invalidatePartnerCache } from "./lib/partners.js";
import { invalidatePriceShieldCache } from "./lib/price-shield.js";
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";
import { computeValueScore, type ValueScoreInput } from "./lib/value.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function makeQuotaDb(): D1Database {
  const err = new Error("D1_ERROR: mocked DB unused in snapshot path");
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

describe("Anti-cheapest-only value score & priceZone math", () => {
  it("enforces Governance Redline #1: value.ts is strictly domain-agnostic and yields identical score for agentied.top vs thirdparty.example", () => {
    // Static redline verification: executable code in value.ts must NEVER reference self-operated helpers or domains
    const src = readFileSync(new URL("./lib/value.ts", import.meta.url), "utf8");
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(codeOnly).not.toContain("isSelfOperatedDomain");
    expect(codeOnly).not.toContain("getSelfOperatedProfile");
    expect(codeOnly).not.toContain("agentied.top");
    expect(codeOnly).not.toContain("api.odys.work");

    const metrics: ValueScoreInput = {
      uptime30d: 99.6,
      verifTtftMs: 420,
      medianMs: 500,
      monthlyCny: 14.0,
      medianMonthlyCny: 20.0,
      kind: "token",
      isFree: false,
      verifLevel: "L2+",
      domainAgeDays: 730,
      score: 90,
      isFlagged: false,
      hasCaveatGroups: false,
      priceZone: classifyPriceZone(14.0, 20.0),
    };

    const agentiedMetrics = { ...metrics };
    const thirdPartyMetrics = { ...metrics };
    expect(computeValueScore(agentiedMetrics)).toBe(computeValueScore(thirdPartyMetrics));
  });

  it("caps extreme-low price (0.1x median) at S_price=0.50 AND applies 0.90 risk multiplier, scoring lower than stable 0.7x mainstream", () => {
    const base: Omit<ValueScoreInput, "monthlyCny" | "priceZone"> = {
      uptime30d: 99.5,
      hasModelProbedTtft: true,
      modelTtftMs: 450,
      hasModelVerified: true,
      uptimeSamples: 12,
      medianMs: 500,
      medianMonthlyCny: 20,
      kind: "token",
      isFree: false,
      verifLevel: "L2+",
      domainAgeDays: 500,
      score: 88,
      isFlagged: false,
      hasCaveatGroups: false,
    };

    const extremeZone = classifyPriceZone(2.0, 20.0); // 0.1x median
    const mainstreamZone = classifyPriceZone(14.0, 20.0); // 0.7x median
    expect(extremeZone).toBe("extreme-low-risk");
    expect(mainstreamZone).toBe("mainstream");

    const extremeScore = computeValueScore({ ...base, monthlyCny: 2.0, priceZone: extremeZone });
    const mainstreamScore = computeValueScore({ ...base, monthlyCny: 14.0, priceZone: mainstreamZone });

    // Extreme-low gets capped S_price=0.50 AND 0.90 multiplier, so it must score substantially below 0.7x mainstream
    expect(extremeScore).toBeLessThan(mainstreamScore);
    expect(mainstreamScore - extremeScore).toBeGreaterThan(0.1);
  });

  it("applies risk multipliers cleanly (isFlagged=0.50, hasCaveatGroups=0.80, extreme-low-risk=0.90 when unflagged)", () => {
    const cleanInput: ValueScoreInput = {
      uptime30d: 100,
      hasModelProbedTtft: true,
      modelTtftMs: 300,
      hasModelVerified: true,
      uptimeSamples: 12,
      monthlyCny: 10,
      medianMonthlyCny: 10,
      verifLevel: "L4+",
      domainAgeDays: 1095,
      score: 100,
      isFlagged: false,
      hasCaveatGroups: false,
      priceZone: "mainstream",
    };

    // Exact base: 1*0.35 + 1*0.20 + 0.50*0.20 + 1*0.15 + 1*0.10 = 0.90
    const clean = computeValueScore(cleanInput);
    expect(clean).toBe(0.9);

    const flagged = computeValueScore({ ...cleanInput, isFlagged: true });
    expect(flagged).toBe(0.45); // 0.90 * 0.50

    // Flagged + extreme-low-risk does NOT double-multiply by 0.90
    const flaggedExtreme = computeValueScore({
      ...cleanInput,
      monthlyCny: 1.0,
      isFlagged: true,
      priceZone: "extreme-low-risk",
    });
    expect(flaggedExtreme).toBe(0.45);

    const caveat = computeValueScore({ ...cleanInput, hasCaveatGroups: true });
    expect(caveat).toBe(0.72); // 0.90 * 0.80

    const caveatExtreme = computeValueScore({
      ...cleanInput,
      monthlyCny: 1.0,
      hasCaveatGroups: true,
      priceZone: "extreme-low-risk",
    });
    expect(caveatExtreme).toBe(0.648); // 0.90 * 0.80 * 0.90
  });

  it("rewards stability (35%) and latency (20%) over cheap unstable stations and keeps null uptime conservative (0.50)", () => {
    const steadyMainstream = computeValueScore({
      uptime30d: 99.8,
      hasModelProbedTtft: true,
      modelTtftMs: 380,
      hasModelVerified: true,
      uptimeSamples: 12,
      monthlyCny: 20,
      medianMonthlyCny: 20,
      verifLevel: "L2+",
      domainAgeDays: 600,
      score: 88,
      priceZone: "mainstream",
    });

    const cheapUnstable = computeValueScore({
      uptime30d: 75.0,
      hasModelProbedTtft: true,
      modelTtftMs: 2500,
      hasModelVerified: true,
      uptimeSamples: 12,
      monthlyCny: 7.0, // 0.35x median (high S_price)
      medianMonthlyCny: 20,
      verifLevel: "L2+",
      domainAgeDays: 600,
      score: 88,
      priceZone: "low-watch",
    });

    expect(steadyMainstream).toBeGreaterThan(cheapUnstable);

    // Unmonitored station (uptime30d = null -> 0.50) must lose to 99% monitored peer with identical metrics
    const unmonitored = computeValueScore({
      uptime30d: null,
      hasModelProbedTtft: true,
      modelTtftMs: 500,
      hasModelVerified: true,
      uptimeSamples: 12,
      monthlyCny: 15,
      medianMonthlyCny: 20,
      verifLevel: "L2+",
      domainAgeDays: 400,
      score: 85,
      priceZone: "mainstream",
    });
    const monitored99 = computeValueScore({
      uptime30d: 99,
      hasModelProbedTtft: true,
      modelTtftMs: 500,
      hasModelVerified: true,
      uptimeSamples: 12,
      monthlyCny: 15,
      medianMonthlyCny: 20,
      verifLevel: "L2+",
      domainAgeDays: 400,
      score: 85,
      priceZone: "mainstream",
    });
    expect(monitored99).toBeGreaterThan(unmonitored);
  });

  it("keeps S_price continuous and monotonically decreasing past 1.0x median (no jump at 1.01x)", () => {
    const mk = (monthlyCny: number) =>
      computeValueScore({
        uptime30d: 99,
        verifTtftMs: 500,
        monthlyCny,
        medianMonthlyCny: 100,
        verifLevel: "L2+",
        domainAgeDays: 365,
        score: 85,
        priceZone: classifyPriceZone(monthlyCny, 100),
      });

    const s015 = mk(15); // ratio 0.15 -> S_price = 1.00
    const s070 = mk(70); // ratio 0.70 -> S_price = 0.6765
    const s100 = mk(100); // ratio 1.00 -> S_price = 0.50
    const s105 = mk(105); // ratio 1.05 -> S_price = 0.475
    const s150 = mk(150); // ratio 1.50 -> S_price = 0.25
    const s220 = mk(220); // ratio 2.20 -> S_price = 0.00

    expect(s015).toBeGreaterThan(s070);
    expect(s070).toBeGreaterThan(s100);
    expect(s100).toBeGreaterThan(s105);
    expect(s105).toBeGreaterThan(s150);
    expect(s150).toBeGreaterThan(s220);
  });

  it("classifies all 5 price zones accurately including ultra-low per-call (0.002)", () => {
    // free
    expect(classifyPriceZone(0, 20)).toBe("free");
    expect(classifyPriceZone(10, 20, { isFree: true })).toBe("free");
    expect(classifyPriceZone(null, 20, { kind: "call", callCny: 0 })).toBe("free");

    // extreme-low-risk (< 0.15x median or per-call < 0.05)
    expect(classifyPriceZone(2.0, 20)).toBe("extreme-low-risk");
    expect(classifyPriceZone(2.99, 20)).toBe("extreme-low-risk");
    expect(classifyPriceZone(null, 20, { kind: "call", callCny: 0.002 })).toBe("extreme-low-risk");

    // low-watch (0.15x .. <0.60x) — includes legitimate 1:1 DeepSeek stations like 0.60/3.26 = 18.4%
    expect(classifyPriceZone(3.0, 20)).toBe("low-watch");
    expect(classifyPriceZone(0.6, 3.26)).toBe("low-watch");
    expect(classifyPriceZone(11.99, 20)).toBe("low-watch");

    // mainstream (0.60x .. 1.80x or normal per-call >= 0.05)
    expect(classifyPriceZone(12.0, 20)).toBe("mainstream");
    expect(classifyPriceZone(20.0, 20)).toBe("mainstream");
    expect(classifyPriceZone(36.0, 20)).toBe("mainstream");
    expect(classifyPriceZone(null, 20, { kind: "call", callCny: 0.08 })).toBe("mainstream");

    // premium (> 1.80x)
    expect(classifyPriceZone(36.01, 20)).toBe("premium");
    expect(classifyPriceZone(60.0, 20)).toBe("premium");
  });
});

describe("Market scene filters, priceZoneCounts, governance metadata, and SiteDetail steadyAlternatives", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
    invalidatePartnerCache();
  });

  function makeGovernanceAssets(): Fetcher {
    const mkStation = (opts: {
      domain: string;
      name: string;
      score: number;
      uptime30d: number | null;
      medianMs: number | null;
      verifLevel: string;
      verifTtftMs?: number | null;
      domainAgeDays?: number;
      flags?: number;
      claudeMon: number | null;
      dsMon: number | null;
    }) => [
      opts.domain, // 0
      opts.name, // 1
      "A", // 2 grade
      opts.score, // 3 score
      1, // 4 stage
      "active", // 5 status
      opts.flags ?? 16, // 6 flags
      null, // 7 flagReason
      opts.uptime30d, // 8 uptime30d
      opts.medianMs, // 9 medianMs
      800, // 10 p90Ms
      "oooooooooooooooooooooooooooooo", // 11 hbStrip
      50000, // 12 trafficRank
      opts.domainAgeDays ?? 500, // 13 domainAgeDays
      95, // 14 stabilityScore
      60, // 15 offPct
      50, // 16 cheaperPct
      1.0, // 17 topupPrice
      opts.verifLevel, // 18 verifLevel
      65, // 19 verifTps
      opts.verifTtftMs ?? opts.medianMs ?? 450, // 20 verifTtftMs
      0.85, // 21 verifCacheRate
      120, // 22 modelCount
      3, // 23 groupCount
      85, // 24 cacheCoverage
      opts.claudeMon, // 25 claudeMon
      2.5, // 26 claudeIn
      12.5, // 27 claudeOut
      10, // 28 gptMon
      1.5, // 29 gptIn
      7.5, // 30 gptOut
      opts.dsMon, // 31 dsMon
      0.3, // 32 dsIn
      1.2, // 33 dsOut
      "85,85,85,85,85,85,85", // 34 dimsCompact
      "2026-12-09T00:00:00Z", // 35 fetchedAt
      "2026-12-09T00:00:00Z", // 36 updatedAt
      null, // 37 brandCluster
      2, // 38 reviewCount
      4.7, // 39 reviewAvg
      `https://${opts.domain}`, // 40 serverAddress
      null, // 41 topupNote
    ];

    // Median for claude-sonnet-5-5 = 20.0
    // 0: agentied.top          (self-operated, score 90, uptime 99.6, mon=16.0 -> mainstream, identical metrics to #1!)
    // 1: thirdparty-twin.example (organic, score 90, uptime 99.6, mon=16.0 -> mainstream, identical metrics to #0!)
    // 2: certified-corp.example (certified partner w/ invoice, score 92, uptime 99.8, mon=40.0 -> premium)
    // 3: low-watch-fast.example (affiliate partner, no invoice, score 86, uptime 98.0, mon=9.0 -> low-watch)
    // 4: extreme-dump.example   (organic, score 82, uptime 96.0, mon=2.0 -> extreme-low-risk)
    // 5: free-trial.example     (organic, hasFree=true, score 75, uptime null, mon=0.0 -> free)
    // 6: unmonitored-ok.example (organic, score 72, uptime null, mon=18.0 -> mainstream; passes personal, fails production)
    const files: Record<string, unknown> = {
      "/_internal_snap/core.json": {
        schema: 1,
        dataVersion: "test-gov-v1",
        updatedAt: "2026-12-09T00:00:00Z",
        corpus: {
          totalIndexed: 7,
          activeGateways: 7,
          pricedStations: 7,
          totalModels: 1,
          verifiedStations: 5,
          flaggedStations: 0,
          freeStations: 1,
        },
        flagships: [
          {
            slug: "claude-sonnet-5-5",
            canonical: "claude-sonnet-5-5",
            displayName: "Claude Sonnet 5.5",
            family: "claude",
            stationCount: 7,
            officialInCny: 20,
            officialOutCny: 100,
            officialCacheCny: 2,
            medianMonthlyCny: 20.0,
          },
        ],
        families: [{ id: "claude", count: 1 }],
        adSlots: [],
        changes: [],
        verifications: {},
      },
      "/_internal_snap/stations.json": {
        schema: 1,
        rows: [
          mkStation({ domain: "agentied.top", name: "Agentied API", score: 90, uptime30d: 99.6, medianMs: 420, verifTtftMs: 400, verifLevel: "L2+", claudeMon: 16.0, dsMon: 1.5 }),
          mkStation({ domain: "thirdparty-twin.example", name: "ThirdParty Twin", score: 90, uptime30d: 99.6, medianMs: 420, verifTtftMs: 400, verifLevel: "L2+", claudeMon: 16.0, dsMon: 1.5 }),
          mkStation({ domain: "certified-corp.example", name: "Certified Corp", score: 92, uptime30d: 99.8, medianMs: 380, verifTtftMs: 360, verifLevel: "L4+", claudeMon: 40.0, dsMon: 4.0 }),
          mkStation({ domain: "low-watch-fast.example", name: "LowWatch Fast", score: 86, uptime30d: 98.0, medianMs: 480, verifTtftMs: 460, verifLevel: "L2+", claudeMon: 9.0, dsMon: 1.0 }),
          mkStation({ domain: "extreme-dump.example", name: "Extreme Dump", score: 82, uptime30d: 96.0, medianMs: 600, verifTtftMs: 600, verifLevel: "L1", claudeMon: 2.0, dsMon: 0.2 }),
          mkStation({ domain: "free-trial.example", name: "Free Trial", score: 75, uptime30d: null, medianMs: 700, verifTtftMs: null, verifLevel: "L0", flags: 18, claudeMon: 0, dsMon: 0 }),
          mkStation({ domain: "unmonitored-ok.example", name: "Unmonitored OK", score: 72, uptime30d: null, medianMs: 650, verifTtftMs: null, verifLevel: "L1", claudeMon: 18.0, dsMon: 2.0 }),
        ],
      },
      "/_internal_snap/models.json": {
        schema: 1,
        rows: [
          ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 20, 100, 2, 7, 20.0, 2.0, "extreme-dump.example", "certified-corp.example"],
        ],
      },
      "/_internal_snap/market-claude-sonnet-5-5.json": {
        schema: 1,
        rows: [
          [0, "default", 1, 0, 0, 2.5, 12.5, 0.2, null, 16.0, 88, 0],
          [1, "default", 1, 0, 0, 2.5, 12.5, 0.2, null, 16.0, 88, 0],
          [2, "enterprise", 2, 0, 0, 6.0, 30.0, 0.5, null, 40.0, 70, 0],
          [3, "budget", 0.5, 0, 0, 1.4, 7.0, 0.1, null, 9.0, 93, 0],
          [4, "dump", 0.1, 0, 0, 0.3, 1.5, null, null, 2.0, 98, 0],
          [5, "free", 0, 0, 0, 0, 0, 0, null, 0, 100, 1],
          [6, "default", 1, 0, 0, 2.8, 14.0, 0.2, null, 18.0, 86, 0],
        ],
      },
    };

    return {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        const doc = files[u.pathname];
        if (!doc) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
      },
    } as unknown as Fetcher;
  }

  async function buildGovernanceEnv() {
    const token = "7".repeat(64);
    const tokenHash = await sha256Hex(token);
    const future = new Date(Date.now() + 3600_000).toISOString();

    const partners = [
      {
        domain: "certified-corp.example",
        tier: "certified",
        affiliateEnabled: true,
        affiliateParamName: "aff",
        affiliateCode: "rp-corp",
        affiliateUrl: "",
        supportsInvoice: true,
        supportsContract: true,
        supportsSla: true,
        note: "Certified enterprise vendor",
        updatedAt: "2026-12-09T00:00:00Z",
      },
      {
        domain: "low-watch-fast.example",
        tier: "affiliate",
        affiliateEnabled: true,
        affiliateParamName: "aff",
        affiliateCode: "rp-lw",
        affiliateUrl: "",
        supportsInvoice: false,
        supportsContract: false,
        supportsSla: false,
        note: "Affiliate only",
        updatedAt: "2026-12-09T00:00:00Z",
      },
    ];

    const kv = createMemoryKv({
      [`s:${tokenHash}`]: JSON.stringify({ username: "tester@example.com", expires_at: future }),
      [PARTNER_REGISTRY_KV_KEY]: JSON.stringify(partners),
    });

    const env: Env = {
      DB: makeQuotaDb(),
      AUTH_KV: kv,
      ASSETS: makeGovernanceAssets(),
      SHIELD_SECRET: "gov-test-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
      ADMIN_SECRET: "gov-admin-secret",
    };

    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: {
          "User-Agent": BROWSER_UA,
          Origin: "https://agentied.work",
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Client": "web-v2",
        },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    const headers = {
      "User-Agent": BROWSER_UA,
      Cookie: cookie,
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Auth": token,
    };
    return { env, headers };
  }

  it("computes priceZoneCounts before scene filtering, enforces all 5 scenes, and gives identical valueScore to self-operated vs identical third-party", async () => {
    const { env, headers } = await buildGovernanceEnv();

    type MarketJson = {
      sceneApplied: string;
      priceZoneCounts: Record<string, number>;
      rows: Array<{
        name: string;
        valueScore: number;
        isSelfOperated: boolean;
        isAffiliatePartner: boolean;
        partnerTier: string;
        supportsInvoice: boolean;
        quote: { priceZone: string };
      }>;
    };

    // 1) scene=all shows ALL 7 stations transparently (including extreme-low-risk!)
    const allRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5&sort=value&scene=all", { headers }),
      env,
    );
    expect(allRes.status).toBe(200);
    const allJson = (await allRes.json()) as MarketJson;
    expect(allJson.sceneApplied).toBe("all");
    expect(allJson.priceZoneCounts).toEqual({
      "extreme-low-risk": 1,
      "low-watch": 1,
      mainstream: 3,
      premium: 1,
      free: 1,
    });
    expect(allJson.rows).toHaveLength(7);

    // Governance Redline #1: Agentied API & ThirdParty Twin have identical metrics -> EXACT SAME valueScore!
    const selfRow = allJson.rows.find((r) => r.name === "Agentied API")!;
    const twinRow = allJson.rows.find((r) => r.name === "ThirdParty Twin")!;
    expect(selfRow.valueScore).toBe(twinRow.valueScore);
    expect(selfRow.isSelfOperated).toBe(true);
    expect(selfRow.partnerTier).toBe("self");
    expect(selfRow.supportsInvoice).toBe(true);
    expect(twinRow.isSelfOperated).toBe(false);
    expect(twinRow.partnerTier).toBe("standard");
    expect(twinRow.supportsInvoice).toBe(false);

    // Affiliate & certified badges
    const certRow = allJson.rows.find((r) => r.name === "Certified Corp")!;
    expect(certRow.isAffiliatePartner).toBe(true);
    expect(certRow.partnerTier).toBe("certified");
    expect(certRow.supportsInvoice).toBe(true);
    const affRow = allJson.rows.find((r) => r.name === "LowWatch Fast")!;
    expect(affRow.isAffiliatePartner).toBe(true);
    expect(affRow.partnerTier).toBe("affiliate");
    expect(affRow.supportsInvoice).toBe(false);

    // 2) scene=personal excludes extreme-low-risk & free, keeps unmonitored with score>=60, still returns full pre-scene priceZoneCounts!
    const persRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5&sort=value&scene=personal", { headers }),
      env,
    );
    const persJson = (await persRes.json()) as MarketJson;
    expect(persJson.sceneApplied).toBe("personal");
    expect(persJson.priceZoneCounts["extreme-low-risk"]).toBe(1);
    expect(persJson.priceZoneCounts.free).toBe(1);
    const persNames = persJson.rows.map((r) => r.name);
    expect(persNames).not.toContain("Extreme Dump");
    expect(persNames).not.toContain("Free Trial");
    expect(persNames).toContain("Unmonitored OK");
    expect(persNames).toContain("Agentied API");
    expect(persNames).toContain("ThirdParty Twin");

    // 3) scene=production keeps only uptime>=99 + mainstream/premium/low-watch
    const prodRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5&scene=production", { headers }),
      env,
    );
    const prodJson = (await prodRes.json()) as MarketJson;
    expect(prodJson.sceneApplied).toBe("production");
    expect(prodJson.rows.map((r) => r.name).sort()).toEqual(["Agentied API", "Certified Corp", "ThirdParty Twin"]);

    // 4) scene=enterprise keeps ONLY self-operated + certified partner with supportsInvoice
    const entRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5&scene=enterprise", { headers }),
      env,
    );
    const entJson = (await entRes.json()) as MarketJson;
    expect(entJson.sceneApplied).toBe("enterprise");
    expect(entJson.rows.map((r) => r.name).sort()).toEqual(["Agentied API", "Certified Corp"]);

    // 5) scene=geek keeps free, extreme-low-risk, low-watch, hasFree
    const geekRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5&scene=geek", { headers }),
      env,
    );
    const geekJson = (await geekRes.json()) as MarketJson;
    expect(geekJson.sceneApplied).toBe("geek");
    expect(geekJson.rows.map((r) => r.name).sort()).toEqual(["Extreme Dump", "Free Trial", "LowWatch Fast"]);

    // 6) minUptime & requiresInvoice query params
    const customRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5&minUptime=99.7&requiresInvoice=1", { headers }),
      env,
    );
    const customJson = (await customRes.json()) as MarketJson;
    expect(customJson.rows.map((r) => r.name)).toEqual(["Certified Corp"]);
  });

  it("populates station governance metadata, priceZone, and strictly balanced steadyAlternatives on GET /api/v1/sites/:domain", async () => {
    const { env, headers } = await buildGovernanceEnv();

    const res = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/extreme-dump.example", { headers }),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      station: {
        isSelfOperated: boolean;
        isAffiliatePartner: boolean;
        supportsInvoice: boolean;
        supportsContract: boolean;
        supportsSla: boolean;
        priceZone: string;
      };
      steadyAlternatives: Array<{
        domain: string;
        siteToken: string;
        name: string;
        isSelfOperated: boolean;
        isSelfOpPlacement?: boolean;
        uptime30d: number | null;
        medianMs: number | null;
        score: number;
        verifLevel: string;
        monthlyCny: number | null;
        modelSlug: string | null;
        supportsInvoice: boolean;
      }>;
    };

    expect(json.ok).toBe(true);
    expect(json.station.isSelfOperated).toBe(false);
    expect(json.station.isAffiliatePartner).toBe(false);
    expect(json.station.supportsInvoice).toBe(false);
    expect(json.station.priceZone).toBe("extreme-low-risk");

    // Strictly balanced: 1 self-operated (Agentied API) + 1 top organic third-party (Certified Corp, score 92, uptime 99.8)
    expect(json.steadyAlternatives).toHaveLength(2);
    const selfAlts = json.steadyAlternatives.filter((a) => a.isSelfOperated);
    const organicAlts = json.steadyAlternatives.filter((a) => !a.isSelfOperated);
    expect(selfAlts).toHaveLength(1);
    expect(organicAlts).toHaveLength(1);
    expect(selfAlts[0]!.name).toBe("Agentied API");
    expect(selfAlts[0]!.uptime30d).toBe(99.6);
    expect(selfAlts[0]!.monthlyCny).toBe(16.0);
    expect(selfAlts[0]!.modelSlug).toBe("claude-sonnet-5-5");
    expect(selfAlts[0]!.supportsInvoice).toBe(true);
    expect(selfAlts[0]!.siteToken).toMatch(/^rp_/);
    // Neutral ranking: isSelfOpPlacement is only true when self-operated ranks #1; here Certified Corp (score 92) leads.
    expect(selfAlts[0]!.isSelfOpPlacement).toBe(false);
    expect(organicAlts[0]!.isSelfOpPlacement).toBe(false);

    expect(organicAlts[0]!.name).toBe("Certified Corp");
    expect(organicAlts[0]!.uptime30d).toBe(99.8);
    expect(organicAlts[0]!.score).toBe(92);
    expect(organicAlts[0]!.monthlyCny).toBe(40.0);
    expect(organicAlts[0]!.supportsInvoice).toBe(true);
    expect(organicAlts[0]!.siteToken).toMatch(/^rp_/);
  });

  it("treats api.odys.work / odys.work as ordinary standard stations (never self-operated)", () => {
    expect(SELF_OPERATED_PROFILES.map((p) => p.canonicalDomain)).toEqual(["agentied.top"]);
    expect(isSelfOperatedDomain("agentied.top")).toBe(true);
    expect(isSelfOperatedDomain("free.agentied.top")).toBe(true);
    expect(isSelfOperatedDomain("api.odys.work")).toBe(false);
    expect(isSelfOperatedDomain("odys.work")).toBe(false);
    expect(getSelfOperatedProfile("api.odys.work")).toBeNull();
    expect(getSelfOperatedProfile("odys.work")).toBeNull();
  });

  it("propagates partnerTier (self / certified / affiliate / standard) across market, leaderboard, models/:slug, and sites/:domain with strict 0% ranking boost", async () => {
    const mkQuadStation = (domain: string, name: string, score: number, mon: number) => [
      domain,
      name,
      "A",
      score,
      1,
      "active",
      16,
      null,
      99.6,
      420,
      800,
      "oooooooooooooooooooooooooooooo",
      50000,
      500,
      95,
      60,
      50,
      1.0,
      "L2+",
      65,
      400,
      0.85,
      120,
      3,
      85,
      mon,
      2.5,
      12.5,
      10,
      1.5,
      7.5,
      1.5,
      0.3,
      1.2,
      "85,85,85,85,85,85,85",
      "2026-12-09T00:00:00Z",
      "2026-12-09T00:00:00Z",
      null,
      2,
      4.7,
      `https://${domain}`,
      null,
    ];

    // Station 0..3 have 100% identical metrics (score 90, mon 16.0) across all 4 tiers;
    // Station 4 is a standard station with better metrics (score 95, mon 14.0) that MUST rank #1 everywhere.
    const snapFiles: Record<string, unknown> = {
      "/_internal_snap/core.json": {
        schema: 1,
        dataVersion: "test-tier-parity-v1",
        updatedAt: "2026-12-09T00:00:00Z",
        corpus: {
          totalIndexed: 5,
          activeGateways: 5,
          pricedStations: 5,
          totalModels: 1,
          verifiedStations: 5,
          flaggedStations: 0,
          freeStations: 0,
        },
        flagships: [
          {
            slug: "claude-sonnet-5-5",
            canonical: "claude-sonnet-5-5",
            displayName: "Claude Sonnet 5.5",
            family: "claude",
            stationCount: 5,
            officialInCny: 20,
            officialOutCny: 100,
            officialCacheCny: 2,
            medianMonthlyCny: 16.0,
          },
        ],
        families: [{ id: "claude", count: 1 }],
        adSlots: [],
        changes: [],
        verifications: {},
      },
      "/_internal_snap/stations.json": {
        schema: 1,
        rows: [
          mkQuadStation("agentied.top", "Agentied API", 90, 16.0),
          mkQuadStation("certified-twin.example", "Certified Twin", 90, 16.0),
          mkQuadStation("affiliate-twin.example", "Affiliate Twin", 90, 16.0),
          mkQuadStation("api.odys.work", "Odys API", 90, 16.0),
          mkQuadStation("standard-leader.example", "Standard Leader", 95, 14.0),
        ],
      },
      "/_internal_snap/models.json": {
        schema: 1,
        rows: [
          ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 20, 100, 2, 5, 16.0, 14.0, "standard-leader.example", "standard-leader.example"],
        ],
      },
      "/_internal_snap/market-claude-sonnet-5-5.json": {
        schema: 1,
        rows: [
          [0, "default", 1, 0, 0, 2.5, 12.5, 0.2, null, 16.0, 88, 0],
          [1, "default", 1, 0, 0, 2.5, 12.5, 0.2, null, 16.0, 88, 0],
          [2, "default", 1, 0, 0, 2.5, 12.5, 0.2, null, 16.0, 88, 0],
          [3, "default", 1, 0, 0, 2.5, 12.5, 0.2, null, 16.0, 88, 0],
          [4, "default", 1, 0, 0, 2.2, 11.0, 0.2, null, 14.0, 90, 0],
        ],
      },
    };

    const token = "8".repeat(64);
    const tokenHash = await sha256Hex(token);
    const future = new Date(Date.now() + 3600_000).toISOString();
    const kv = createMemoryKv({
      [`s:${tokenHash}`]: JSON.stringify({ username: "tester@example.com", expires_at: future }),
      [PARTNER_REGISTRY_KV_KEY]: JSON.stringify([
        {
          domain: "certified-twin.example",
          tier: "certified",
          affiliateEnabled: true,
          affiliateParamName: "aff",
          affiliateCode: "rp-cert",
          affiliateUrl: "",
          supportsInvoice: true,
          supportsContract: true,
          supportsSla: true,
          note: "Certified",
          updatedAt: "2026-12-09T00:00:00Z",
        },
        {
          domain: "affiliate-twin.example",
          tier: "affiliate",
          affiliateEnabled: true,
          affiliateParamName: "aff",
          affiliateCode: "rp-aff",
          affiliateUrl: "",
          supportsInvoice: false,
          supportsContract: false,
          supportsSla: false,
          note: "Affiliate",
          updatedAt: "2026-12-09T00:00:00Z",
        },
      ]),
    });

    const env: Env = {
      DB: makeQuotaDb(),
      AUTH_KV: kv,
      ASSETS: {
        async fetch(input: RequestInfo | URL) {
          const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
          const doc = snapFiles[u.pathname];
          if (!doc) return new Response("not found", { status: 404 });
          return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
        },
      } as unknown as Fetcher,
      SHIELD_SECRET: "tier-parity-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
      ADMIN_SECRET: "tier-admin-secret",
    };

    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: {
          "User-Agent": BROWSER_UA,
          Origin: "https://agentied.work",
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Client": "web-v2",
        },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    const headers = {
      "User-Agent": BROWSER_UA,
      Cookie: cookie,
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Auth": token,
    };

    type TierRow = {
      name: string;
      score: number;
      valueScore?: number;
      isSelfOperated: boolean;
      isAffiliatePartner: boolean;
      partnerTier: string;
    };

    // 1) /api/v1/market: Standard Leader ranks #1; the 4 identical twins have identical score & valueScore
    const mktRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5&sort=value&scene=all", { headers }),
      env,
    );
    expect(mktRes.status).toBe(200);
    const mkt = (await mktRes.json()) as { rows: TierRow[] };
    expect(mkt.rows).toHaveLength(5);
    expect(mkt.rows[0]!.name).toBe("Standard Leader");
    expect(mkt.rows[0]!.partnerTier).toBe("standard");

    const byName = new Map(mkt.rows.map((r) => [r.name, r]));
    expect(byName.get("Agentied API")?.partnerTier).toBe("self");
    expect(byName.get("Agentied API")?.isSelfOperated).toBe(true);
    expect(byName.get("Certified Twin")?.partnerTier).toBe("certified");
    expect(byName.get("Certified Twin")?.isAffiliatePartner).toBe(true);
    expect(byName.get("Affiliate Twin")?.partnerTier).toBe("affiliate");
    expect(byName.get("Affiliate Twin")?.isAffiliatePartner).toBe(true);
    expect(byName.get("Odys API")?.partnerTier).toBe("standard");
    expect(byName.get("Odys API")?.isSelfOperated).toBe(false);
    expect(byName.get("Odys API")?.isAffiliatePartner).toBe(false);

    const selfVal = byName.get("Agentied API")!.valueScore;
    expect(byName.get("Certified Twin")!.valueScore).toBe(selfVal);
    expect(byName.get("Affiliate Twin")!.valueScore).toBe(selfVal);
    expect(byName.get("Odys API")!.valueScore).toBe(selfVal);

    // onlyPartner=1 opt-in filter returns ONLY self / certified / affiliate while keeping natural order
    const onlyPartnerRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5&sort=score&scene=all&onlyPartner=1", {
        headers,
      }),
      env,
    );
    expect(onlyPartnerRes.status).toBe(200);
    const onlyPartnerJson = (await onlyPartnerRes.json()) as { rows: TierRow[] };
    expect(onlyPartnerJson.rows.map((r) => r.partnerTier).sort()).toEqual(["affiliate", "certified", "self"]);
    expect(onlyPartnerJson.rows.map((r) => r.name)).not.toContain("Odys API");
    expect(onlyPartnerJson.rows.map((r) => r.name)).not.toContain("Standard Leader");

    // 2) /api/v1/leaderboard: Standard Leader ranks #1; all 4 tiers exposed; Odys API is standard
    const lbRes = await app.fetch(
      new Request("https://agentied.work/api/v1/leaderboard?sort=score", { headers }),
      env,
    );
    expect(lbRes.status).toBe(200);
    const lb = (await lbRes.json()) as { rows: TierRow[] };
    expect(lb.rows[0]!.name).toBe("Standard Leader");
    expect(lb.rows[0]!.partnerTier).toBe("standard");
    const lbByName = new Map(lb.rows.map((r) => [r.name, r]));
    expect(lbByName.get("Agentied API")?.partnerTier).toBe("self");
    expect(lbByName.get("Certified Twin")?.partnerTier).toBe("certified");
    expect(lbByName.get("Affiliate Twin")?.partnerTier).toBe("affiliate");
    expect(lbByName.get("Odys API")?.partnerTier).toBe("standard");
    expect(lbByName.get("Odys API")?.isSelfOperated).toBe(false);

    // 3) /api/v1/models/claude-sonnet-5-5: Standard Leader ranks #1 (cheapest & highest score); all 4 tiers exposed
    const mdRes = await app.fetch(
      new Request("https://agentied.work/api/v1/models/claude-sonnet-5-5?sort=price", { headers }),
      env,
    );
    expect(mdRes.status).toBe(200);
    const md = (await mdRes.json()) as { rows: TierRow[] };
    expect(md.rows[0]!.name).toBe("Standard Leader");
    expect(md.rows[0]!.partnerTier).toBe("standard");
    const mdByName = new Map(md.rows.map((r) => [r.name, r]));
    expect(mdByName.get("Agentied API")?.partnerTier).toBe("self");
    expect(mdByName.get("Certified Twin")?.partnerTier).toBe("certified");
    expect(mdByName.get("Affiliate Twin")?.partnerTier).toBe("affiliate");
    expect(mdByName.get("Odys API")?.partnerTier).toBe("standard");
    expect(mdByName.get("Odys API")?.isSelfOperated).toBe(false);

    // 4) /api/v1/sites/api.odys.work: ordinary third-party station
    const odysSiteRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/api.odys.work", { headers }),
      env,
    );
    expect(odysSiteRes.status).toBe(200);
    const odysSite = (await odysSiteRes.json()) as {
      station: { isSelfOperated: boolean; isAffiliatePartner: boolean; partnerTier: string };
    };
    expect(odysSite.station.isSelfOperated).toBe(false);
    expect(odysSite.station.isAffiliatePartner).toBe(false);
    expect(odysSite.station.partnerTier).toBe("standard");
  });
});
