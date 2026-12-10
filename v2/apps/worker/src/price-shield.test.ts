import { beforeEach, describe, expect, it } from "vitest";
import app from "./index.js";
import {
  DEFAULT_PRICE_SHIELD_POLICY,
  PRICE_SHIELD_KV_KEY,
  computeModelFloor,
  evaluateQuoteShield,
  invalidatePriceShieldCache,
  type PriceShieldPolicy,
} from "./lib/price-shield.js";

const EXPLICIT_FLOOR_POLICY: PriceShieldPolicy = {
  ...DEFAULT_PRICE_SHIELD_POLICY,
  marketFloorEnabled: true,
  benchmarkEnabled: true,
  updatedAt: "test-explicit-floor-v1",
};
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";
import type { Env } from "./env.js";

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

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function makeSnapshotAssets(): Fetcher {
  // 4 stations:
  // 0: agentied.top (whitelisted benchmark, ds=0.60, claude=14.49)
  // 1: ultra-low.example (extreme low outlier, ds=0.12, claude=1.50 -> shielded!)
  // 2: secret-partner.example (normal price ds=3.00, claude=18.00, will be manually blacklisted in test)
  // 3: healthy-relay.example (normal price ds=2.80, claude=16.50 -> allowed!)
  const makeStationTuple = (
    domain: string,
    name: string,
    score: number,
    dsMon: number,
    claudeMon: number,
    gptMon: number,
  ) => [
    domain, // 0
    name, // 1
    "A", // 2 grade
    score, // 3 score
    1, // 4 stage
    "active", // 5 status
    16, // 6 flags bitmask (hasAnthropic=16, not flagged)
    null, // 7 flagReason
    99.8, // 8 uptime30d
    550, // 9 medianMs
    900, // 10 p90Ms
    "111111111111111111111111111111", // 11 hbStrip
    50000, // 12 trafficRank
    400, // 13 domainAgeDays
    95, // 14 stabilityScore
    80, // 15 offPct
    60, // 16 cheaperPct
    1.0, // 17 topupPrice
    "L2+", // 18 verifLevel
    60, // 19 verifTps
    400, // 20 verifTtftMs
    0.8, // 21 verifCacheRate
    120, // 22 modelCount
    4, // 23 groupCount
    80, // 24 cacheCoverage
    claudeMon, // 25 claudeMon
    2.5, // 26 claudeIn
    12.5, // 27 claudeOut
    gptMon, // 28 gptMon
    1.5, // 29 gptIn
    7.5, // 30 gptOut
    dsMon, // 31 dsMon
    0.3, // 32 dsIn
    1.2, // 33 dsOut
    "80,80,80,80,80,80,80", // 34 dimsCompact
    "2026-12-09T00:00:00Z", // 35 fetchedAt
    "2026-12-09T00:00:00Z", // 36 updatedAt
    null, // 37 brandCluster
    0, // 38 reviewCount
    null, // 39 reviewAvg
    `https://${domain}`, // 40 serverAddress
    null, // 41 topupNote
  ];

  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "test-shield-v1",
      updatedAt: "2026-12-09T00:00:00Z",
      corpus: {
        totalIndexed: 4,
        activeGateways: 4,
        pricedStations: 4,
        totalModels: 2,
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
          stationCount: 4,
          officialInCny: 2,
          officialOutCny: 8,
          officialCacheCny: 0.2,
          medianMonthlyCny: 2.72,
        },
        {
          slug: "claude-sonnet-5-5",
          canonical: "claude-sonnet-5-5",
          displayName: "Claude Sonnet 5.5",
          family: "claude",
          stationCount: 4,
          officialInCny: 20,
          officialOutCny: 100,
          officialCacheCny: 2,
          medianMonthlyCny: 12.96,
        },
      ],
      families: [
        { id: "deepseek", count: 1 },
        { id: "claude", count: 1 },
      ],
      adSlots: [],
      changes: [
        [101, "healthy-relay.example", "Healthy Relay", "claude-sonnet-5-5", "Claude Sonnet 5.5", "up", 10.0, 14.5, 45, "2026-12-09T09:00:00Z"],
        [102, "agentied.top", "Agentied API", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "down", 1.2, 0.6, -50, "2026-12-09T09:30:00Z"],
      ],
      verifications: {},
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        makeStationTuple("agentied.top", "Agentied API", 92, 0.6, 14.49, 14.26),
        makeStationTuple("ultra-low.example", "UltraLow Station", 85, 0.12, 1.5, 0.9),
        makeStationTuple("secret-partner.example", "Secret Partner", 88, 3.0, 18.0, 20.0),
        makeStationTuple("healthy-relay.example", "Healthy Relay", 90, 2.8, 16.5, 19.0),
      ],
    },
    "/_internal_snap/models.json": {
      schema: 1,
      rows: [
        ["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1, 2, 8, 0.2, 4, 2.72, 0.12, "ultra-low.example", "healthy-relay.example"],
        ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 20, 100, 2, 4, 12.96, 1.5, "ultra-low.example", "healthy-relay.example"],
      ],
    },
    "/_internal_snap/market-deepseek-v4.1-flash.json": {
      schema: 1,
      rows: [
        [0, "default", 0.1, 0, 0, 0.11, 0.44, 0.02, null, 0.6, 99, 0],
        [1, "cheap", 0.02, 0, 0, 0.02, 0.08, null, null, 0.12, 99, 0],
        [2, "default", 0.5, 0, 0, 0.5, 2.0, 0.05, null, 3.0, 97, 0],
        [3, "default", 0.45, 0, 0, 0.45, 1.8, 0.05, null, 2.8, 97, 0],
      ],
    },
    "/_internal_snap/market-claude-sonnet-5-5.json": {
      schema: 1,
      rows: [
        [0, "Claude Max", 0.8, 0, 0, 2.24, 11.18, 0.2, null, 14.49, 89, 0],
        [1, "cheap-cc", 0.1, 0, 0, 0.2, 1.0, null, null, 1.5, 98, 0],
        [2, "default", 1.0, 0, 0, 3.0, 15.0, 0.3, null, 18.0, 86, 0],
        [3, "default", 0.9, 0, 0, 2.8, 14.0, 0.3, null, 16.5, 87, 0],
      ],
    },
  };

  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      if (u.pathname === "/index.html") {
        return new Response(
          '<!doctype html><html><head><title>RelayPrice</title><meta name="description" content="default" /></head><body></body></html>',
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      }
      const doc = files[u.pathname];
      if (!doc) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
    },
  } as unknown as Fetcher;
}

function makeDummyDb(): D1Database {
  const err = new Error("D1_ERROR: mocked DB unused in snapshot/KV path");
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

describe("Price shield pure policy math", () => {
  it("computes effective floor as max(marketFloor, benchmarkFloor) and exempts whitelist", () => {
    const policy: PriceShieldPolicy = {
      ...DEFAULT_PRICE_SHIELD_POLICY,
      marketFloorEnabled: true,
      marketMedianRatio: 0.4,
      benchmarkEnabled: true,
      benchmarkDomain: "agentied.top",
      benchmarkRatio: 0.9,
      whitelistDomains: ["agentied.top", "api.odys.work"],
      blacklistDomains: ["secret-leak.org"],
    };

    // Claude Sonnet: median=12.96 (40%=5.184), agentied=14.49 (90%=13.041) -> effective floor = 13.041
    const floor = computeModelFloor(policy, 12.96, 14.49);
    expect(floor.effectiveFloorCny).toBeCloseTo(13.041, 2);
    expect(floor.basis).toBe("benchmark");

    // Ultra-low domain shielded
    expect(evaluateQuoteShield(policy, "ultra.com", 8.0, false, floor).shielded).toBe(true);
    // Normal domain above floor allowed
    expect(evaluateQuoteShield(policy, "healthy.com", 15.0, false, floor).shielded).toBe(false);
    // Whitelisted domain allowed even if below floor
    expect(evaluateQuoteShield(policy, "agentied.top", 0.5, false, floor).shielded).toBe(false);
    expect(evaluateQuoteShield(policy, "sub.api.odys.work", 0.5, false, floor).shielded).toBe(false);
    // Blacklisted domain always shielded even at high price
    expect(evaluateQuoteShield(policy, "secret-leak.org", 99.0, false, floor)).toEqual({
      shielded: true,
      reason: "blacklist",
    });
    // Free tier quote not shielded unless blacklisted
    expect(evaluateQuoteShield(policy, "free-trial.com", 0, true, floor).shielded).toBe(false);
  });

  it("disables benchmarkEnabled and marketFloorEnabled in DEFAULT_PRICE_SHIELD_POLICY so competitors are not hidden by price floor, while blacklistDomains still shields", async () => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();

    expect(DEFAULT_PRICE_SHIELD_POLICY.benchmarkEnabled).toBe(false);
    expect(DEFAULT_PRICE_SHIELD_POLICY.marketFloorEnabled).toBe(false);

    const floor = computeModelFloor(DEFAULT_PRICE_SHIELD_POLICY, 18.17, 14.49);
    expect(floor.effectiveFloorCny).toBe(0);
    expect(floor.basis).toBe("none");

    // PackyAPI (¥10.22) and Aiberm (¥18.0) must NOT be shielded under default policy
    expect(evaluateQuoteShield(DEFAULT_PRICE_SHIELD_POLICY, "packyapi.example", 10.22, false, floor).shielded).toBe(false);
    expect(evaluateQuoteShield(DEFAULT_PRICE_SHIELD_POLICY, "aiberm.example", 18.0, false, floor).shielded).toBe(false);

    // Build end-to-end snapshot with agentied.top, packyapi.example (¥10.22), aiberm.example (¥18.0), and bad-fraud.example
    const makeTuple = (domain: string, name: string, claudeMon: number) => [
      domain, name, "A", 90, 1, "active", 16, null, 99.6, 450, 800,
      "oooooooooooooooooooooooooooooo", 30000, 400, 95, 50, 60, 1.0, "L2+", 60, 400, 0.85,
      120, 3, 80, claudeMon, 2.0, 10.0, 10.0, 1.5, 7.5, 2.0, 0.3, 1.2,
      "85,85,85,85,85,85,85", "2026-12-09T00:00:00Z", "2026-12-09T00:00:00Z",
      null, 0, null, `https://${domain}`, null,
    ];
    const files: Record<string, unknown> = {
      "/_internal_snap/core.json": {
        schema: 1,
        dataVersion: "test-p0-default-v1",
        updatedAt: "2026-12-09T00:00:00Z",
        corpus: {
          totalIndexed: 4,
          activeGateways: 4,
          pricedStations: 4,
          totalModels: 1,
          verifiedStations: 4,
          flaggedStations: 0,
          freeStations: 0,
        },
        flagships: [
          {
            slug: "claude-sonnet-5-5",
            canonical: "claude-sonnet-5-5",
            displayName: "Claude Sonnet 5.5",
            family: "claude",
            stationCount: 4,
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
          makeTuple("agentied.top", "Agentied API", 14.49),
          makeTuple("packyapi.example", "PackyAPI", 10.22),
          makeTuple("aiberm.example", "Aiberm", 18.0),
          makeTuple("bad-fraud.example", "BadFraud", 16.0),
        ],
      },
      "/_internal_snap/models.json": {
        schema: 1,
        rows: [
          ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 20, 100, 2, 4, 16.0, 10.22, "packyapi.example", "aiberm.example"],
        ],
      },
      "/_internal_snap/market-claude-sonnet-5-5.json": {
        schema: 1,
        rows: [
          [0, "default", 0.8, 0, 0, 2.24, 11.18, 0.2, null, 14.49, 89, 0],
          [1, "default", 0.6, 0, 0, 1.6, 8.0, 0.16, null, 10.22, 92, 0],
          [2, "default", 1.0, 0, 0, 2.8, 14.0, 0.28, null, 18.0, 86, 0],
          [3, "default", 0.9, 0, 0, 2.5, 12.5, 0.25, null, 16.0, 88, 0],
        ],
      },
    };
    const assets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        const doc = files[u.pathname];
        if (!doc) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
      },
    } as unknown as Fetcher;

    const userToken = "9".repeat(64);
    const userHash = await sha256Hex(userToken);
    const future = new Date(Date.now() + 3600_000).toISOString();

    const makeTestEnv = (kvExtra?: Record<string, string>): Env => ({
      DB: makeDummyDb(),
      AUTH_KV: createMemoryKv({
        [`s:${userHash}`]: JSON.stringify({ username: "p0user@example.com", expires_at: future }),
        ...(kvExtra ?? {}),
      }),
      ASSETS: assets,
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
      ADMIN_SECRET: "p0-admin-secret",
    });

    // 1) Pure default policy (no KV override): PackyAPI (¥10.22) and Aiberm (¥18.0) are BOTH visible!
    const defEnv = makeTestEnv();
    const ping1 = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          Origin: "https://agentied.work",
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Client": "web-v2",
        },
      }),
      defEnv,
    );
    const cookie1 = (ping1.headers.get("set-cookie") || "").split(";")[0]!;
    const hdrs1 = {
      "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
      Cookie: cookie1,
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Auth": userToken,
    };

    const mRes1 = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5", { headers: hdrs1 }),
      defEnv,
    );
    expect(mRes1.status).toBe(200);
    const mJson1 = (await mRes1.json()) as {
      rows: Array<{ name: string }>;
      priceShield: { shieldedCount: number; floorBasis: string };
    };
    expect(mJson1.rows.map((r) => r.name)).toContain("PackyAPI");
    expect(mJson1.rows.map((r) => r.name)).toContain("Aiberm");
    expect(mJson1.rows.map((r) => r.name)).toContain("Agentied API");
    expect(mJson1.priceShield.shieldedCount).toBe(0);
    expect(mJson1.priceShield.floorBasis).toBe("none");

    // 2) Explicit blacklistDomains still shields cleanly even with benchmarkEnabled=false & marketFloorEnabled=false
    invalidatePriceShieldCache();
    const blEnv = makeTestEnv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify({
        ...DEFAULT_PRICE_SHIELD_POLICY,
        blacklistDomains: ["bad-fraud.example"],
        updatedAt: "p0-blacklist-only",
      }),
    });
    const mRes2 = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5", { headers: hdrs1 }),
      blEnv,
    );
    expect(mRes2.status).toBe(200);
    const mJson2 = (await mRes2.json()) as {
      rows: Array<{ name: string }>;
      priceShield: { shieldedCount: number };
    };
    expect(mJson2.rows.map((r) => r.name)).toContain("PackyAPI");
    expect(mJson2.rows.map((r) => r.name)).toContain("Aiberm");
    expect(mJson2.rows.map((r) => r.name)).not.toContain("BadFraud");
    expect(mJson2.priceShield.shieldedCount).toBe(1);

    const blSiteRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/bad-fraud.example", { headers: hdrs1 }),
      blEnv,
    );
    expect(blSiteRes.status).toBe(403);
    expect(await blSiteRes.json()).toMatchObject({ ok: false, code: "price_shielded" });
  });
});

describe("Price shield end-to-end Worker enforcement & admin governance", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
  });

  async function buildEnv(extraKv?: Record<string, string>) {
    const normalToken = "1".repeat(64);
    const adminUserToken = "2".repeat(64);
    const normalHash = await sha256Hex(normalToken);
    const adminHash = await sha256Hex(adminUserToken);
    const future = new Date(Date.now() + 3600_000).toISOString();

    const kv = createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify(EXPLICIT_FLOOR_POLICY),
      [`u:user@example.com`]: JSON.stringify({
        username: "user@example.com",
        display_name: "Normal User",
        auth_salt: "a",
        auth_hash: "b",
        vault_salt: "c",
        vault_cipher: null,
        vault_iv: null,
        vault_version: 1,
        site_count: 0,
        created_at: "2026-12-09T00:00:00Z",
        updated_at: "2026-12-09T00:00:00Z",
      }),
      [`s:${normalHash}`]: JSON.stringify({ username: "user@example.com", expires_at: future }),
      [`s:${adminHash}`]: JSON.stringify({ username: "admin@agentied.work", expires_at: future }),
      ...(extraKv ?? {}),
    });

    const env: Env = {
      DB: makeDummyDb(),
      AUTH_KV: kv,
      ASSETS: makeSnapshotAssets(),
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
      ADMIN_SECRET: "test-admin-secret-999",
    };

    return { env, normalToken, adminUserToken };
  }

  async function mintSessionCookie(env: Env): Promise<string> {
    const res = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          Origin: "https://agentied.work",
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Client": "web-v2",
        },
      }),
      env,
    );
    expect(res.status).toBe(200);
    return (res.headers.get("set-cookie") || "").split(";")[0]!;
  }

  it("hides ultra-low stations from regular users, blocks /reveal & /sites, and ignores forged X-RP-Unfiltered", async () => {
    const { env, normalToken } = await buildEnv();
    const cookie = await mintSessionCookie(env);
    const headers = {
      "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
      Cookie: cookie,
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Auth": normalToken,
      "X-RP-Unfiltered": "1", // forged by non-subscriber!
    };

    const mRes = await app.fetch(new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash", { headers }), env);
    expect(mRes.status).toBe(200);
    const mJson = (await mRes.json()) as {
      rows: Array<{ name: string }>;
      priceShield: { active: boolean; shieldedCount: number; isSubscriber: boolean; unfilteredActive: boolean };
    };
    const names = mJson.rows.map((r) => r.name);
    expect(names).toContain("Agentied API"); // whitelisted even though 0.60 < 1.09
    expect(names).toContain("Healthy Relay");
    expect(names).not.toContain("UltraLow Station"); // shielded!
    expect(mJson.priceShield.active).toBe(true);
    expect(mJson.priceShield.shieldedCount).toBe(1);
    expect(mJson.priceShield.isSubscriber).toBe(false);
    expect(mJson.priceShield.unfilteredActive).toBe(false);

    // Direct /reveal on ultra-low domain must return 403 price_shielded
    const revRes = await app.fetch(
      new Request("https://agentied.work/api/v1/reveal", {
        method: "POST",
        headers: { ...headers, Origin: "https://agentied.work", "Content-Type": "application/json" },
        body: JSON.stringify({ domain: "ultra-low.example", intent: "visit" }),
      }),
      env,
    );
    expect(revRes.status).toBe(403);
    const revJson = (await revRes.json()) as { code: string; businessContact: { email: string } };
    expect(revJson.code).toBe("price_shielded");
    expect(revJson.businessContact.email).toBe("submit@agentied.work");

    // Direct /sites/:domain must also return 403 price_shielded
    const siteRes = await app.fetch(new Request("https://agentied.work/api/v1/sites/ultra-low.example", { headers }), env);
    expect(siteRes.status).toBe(403);
  });

  it("allows verified subscriber to toggle unfiltered full view via X-RP-Unfiltered: 1", async () => {
    const { env, adminUserToken } = await buildEnv();
    const cookie = await mintSessionCookie(env);
    const baseHeaders = {
      "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
      Cookie: cookie,
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Auth": adminUserToken,
    };

    // Default subscriber view still applies protection so admin sees public view by default
    const defRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash", { headers: baseHeaders }),
      env,
    );
    const defJson = (await defRes.json()) as {
      rows: Array<{ name: string }>;
      priceShield: { isSubscriber: boolean; unfilteredActive: boolean; active: boolean };
    };
    expect(defJson.priceShield.isSubscriber).toBe(true);
    expect(defJson.priceShield.unfilteredActive).toBe(false);
    expect(defJson.rows.map((r) => r.name)).not.toContain("UltraLow Station");

    // Toggling X-RP-Unfiltered: 1 unlocks full unfiltered rows for verified subscriber
    const fullRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash", {
        headers: { ...baseHeaders, "X-RP-Unfiltered": "1" },
      }),
      env,
    );
    const fullJson = (await fullRes.json()) as {
      rows: Array<{ name: string }>;
      priceShield: { isSubscriber: boolean; unfilteredActive: boolean; active: boolean };
    };
    expect(fullJson.priceShield.unfilteredActive).toBe(true);
    expect(fullJson.priceShield.active).toBe(false);
    expect(fullJson.rows.map((r) => r.name)).toContain("UltraLow Station");
  });

  it("supports live admin policy updates (manual blacklist + masked_rows) and inquiry inbox", async () => {
    const { env, normalToken } = await buildEnv();
    const cookie = await mintSessionCookie(env);

    // Unauthenticated admin request rejected
    const unauth = await app.fetch(new Request("https://agentied.work/api/v1/admin/price-shield"), env);
    expect(unauth.status).toBe(401);

    // Update policy via admin PUT: blacklist secret-partner.example + switch mode to masked_rows + set wechat
    const putRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/price-shield", {
        method: "PUT",
        headers: {
          Authorization: "Bearer test-admin-secret-999",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          mode: "masked_rows",
          blacklistDomains: ["secret-partner.example"],
          businessContact: { wechat: "relay_bd_01" },
        }),
      }),
      env,
    );
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as {
      policy: { mode: string; blacklistDomains: string[]; businessContact: { wechat: string } };
      impact: { globalShieldedCount: number };
    };
    expect(putJson.policy.mode).toBe("masked_rows");
    expect(putJson.policy.blacklistDomains).toEqual(["secret-partner.example"]);
    expect(putJson.policy.businessContact.wechat).toBe("relay_bd_01");
    expect(putJson.impact.globalShieldedCount).toBe(2);

    // Verify regular user now sees secret-partner.example hidden + maskedPreviewRows populated
    const mRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash", {
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": normalToken,
        },
      }),
      env,
    );
    const mJson = (await mRes.json()) as {
      rows: Array<{ name: string }>;
      maskedPreviewRows?: Array<{ label: string; priceBand: string }>;
    };
    expect(mJson.rows.map((r) => r.name)).not.toContain("Secret Partner");
    expect((mJson.maskedPreviewRows ?? []).length).toBeGreaterThanOrEqual(1);

    // Submit business inquiry and read/update via admin
    const inqPost = await app.fetch(
      new Request("https://agentied.work/api/v1/inquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
        body: JSON.stringify({
          kind: "subscription",
          contact: "buyer@corp.com",
          organization: "Corp AI",
          message: "希望开通年度专业订阅查看完整行情",
        }),
      }),
      env,
    );
    expect(inqPost.status).toBe(201);
    const inqCreated = (await inqPost.json()) as { id: string };

    const inqList = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/inquiries", {
        headers: { Authorization: "Bearer test-admin-secret-999" },
      }),
      env,
    );
    expect(inqList.status).toBe(200);
    const listJson = (await inqList.json()) as { items: Array<{ id: string; status: string }> };
    expect(listJson.items.some((i) => i.id === inqCreated.id && i.status === "new")).toBe(true);

    const inqPatch = await app.fetch(
      new Request(`https://agentied.work/api/v1/admin/inquiries/${inqCreated.id}`, {
        method: "PATCH",
        headers: { Authorization: "Bearer test-admin-secret-999", "Content-Type": "application/json" },
        body: JSON.stringify({ status: "contacted" }),
      }),
      env,
    );
    expect(inqPatch.status).toBe(200);

    // Enterprise B2B procurement & VAT invoice inquiry
    const entPost = await app.fetch(
      new Request("https://agentied.work/api/v1/inquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.5" },
        body: JSON.stringify({
          kind: "enterprise",
          contact: "cfo@enterprise.cn",
          organization: "某科技集团",
          budget: "¥10万–50万/月",
          invoiceType: "增值税专用发票（专票）",
          message: "需要签署对公采购合同并开具专票，采购 Claude + DeepSeek 高并发通道",
        }),
      }),
      env,
    );
    expect(entPost.status).toBe(201);
    const entList = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/inquiries", {
        headers: { Authorization: "Bearer test-admin-secret-999" },
      }),
      env,
    );
    const entJson = (await entList.json()) as {
      items: Array<{ kind: string; budget?: string; invoiceType?: string }>;
    };
    const entItem = entJson.items.find((i) => i.kind === "enterprise");
    expect(entItem?.budget).toBe("¥10万–50万/月");
    expect(entItem?.invoiceType).toBe("增值税专用发票（专票）");
  });

  it("hardens /api/health, blocks shielded SEO /site/:domain, sanitizes /models, and handles concurrent inquiries without loss", async () => {
    const { env, normalToken } = await buildEnv();
    const cookie = await mintSessionCookie(env);

    // 1) /api/health returns no-store and no internal meta map (0 D1 reads)
    const healthRes = await app.fetch(new Request("https://agentied.work/api/health"), env);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("cache-control")).toBe("no-store");
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    expect(healthJson).toEqual({ ok: true, service: "relay-price-v2", snapshotReady: true });
    expect("meta" in healthJson).toBe(false);

    // 2) SEO /site/ultra-low.example must not leak plaintext domain, name, or stats
    const seoRes = await app.fetch(
      new Request("https://agentied.work/site/ultra-low.example", {
        headers: { "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0" },
      }),
      env,
    );
    expect(seoRes.status).toBe(200);
    const seoHtml = await seoRes.text();
    expect(seoHtml).toContain("noindex, nofollow");
    expect(seoHtml).not.toContain("ultra-low.example");
    expect(seoHtml).not.toContain("UltraLow Station");

    // 3) /api/v1/models must sanitize shielded cheapest_domain and floor cheapest_monthly_cny
    const modelsRes = await app.fetch(
      new Request("https://agentied.work/api/v1/models", {
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": normalToken,
        },
      }),
      env,
    );
    expect(modelsRes.status).toBe(200);
    const modelsJson = (await modelsRes.json()) as {
      rows: Array<{ slug: string; cheapest_domain: string | null; cheapest_monthly_cny: number | null }>;
    };
    const dsRow = modelsJson.rows.find((r) => r.slug === "deepseek-v4.1-flash");
    expect(dsRow?.cheapest_domain).toBeNull();
    expect((dsRow?.cheapest_monthly_cny ?? 0)).toBeGreaterThanOrEqual(1.0);

    // 4) Concurrent inquiry submissions write independent UUID keys without race overwrites
    const [r1, r2, r3] = await Promise.all([
      app.fetch(
        new Request("https://agentied.work/api/v1/inquiries", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.0.0.1" },
          body: JSON.stringify({ kind: "enterprise", contact: "a@corp.cn", message: "并发测试单 1" }),
        }),
        env,
      ),
      app.fetch(
        new Request("https://agentied.work/api/v1/inquiries", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.0.0.2" },
          body: JSON.stringify({ kind: "subscription", contact: "b@corp.cn", message: "并发测试单 2" }),
        }),
        env,
      ),
      app.fetch(
        new Request("https://agentied.work/api/v1/inquiries", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.0.0.3" },
          body: JSON.stringify({ kind: "business", contact: "c@corp.cn", message: "并发测试单 3" }),
        }),
        env,
      ),
    ]);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r3.status).toBe(201);

    const listRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/inquiries", {
        headers: { Authorization: "Bearer test-admin-secret-999" },
      }),
      env,
    );
    const listJson = (await listRes.json()) as { items: Array<{ contact: string }> };
    const contacts = listJson.items.map((x) => x.contact);
    expect(contacts).toContain("a@corp.cn");
    expect(contacts).toContain("b@corp.cn");
    expect(contacts).toContain("c@corp.cn");
  });

  it("mints one-time Pro activation codes, redeems atomically to unlock subscriber privileges, and runs Vault hike alerts", async () => {
    const { env, normalToken } = await buildEnv();
    const cookie = await mintSessionCookie(env);

    // Admin mints 1 single-use 30-day Pro code
    const mintRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/activation-codes", {
        method: "POST",
        headers: { Authorization: "Bearer test-admin-secret-999", "Content-Type": "application/json" },
        body: JSON.stringify({ durationDays: 30, count: 1, note: "微信转账线下开通" }),
      }),
      env,
    );
    expect(mintRes.status).toBe(201);
    const mintJson = (await mintRes.json()) as { created: Array<{ code: string; durationDays: number }> };
    const proCode = mintJson.created[0]!.code;
    expect(proCode).toMatch(/^RP-PRO-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // Normal user redeems the code via /api/v1/auth/redeem-code
    const redeemRes = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/redeem-code", {
        method: "POST",
        headers: { Authorization: `Bearer ${normalToken}`, "Content-Type": "application/json", "CF-Connecting-IP": "5.5.5.5" },
        body: JSON.stringify({ code: proCode }),
      }),
      env,
    );
    expect(redeemRes.status).toBe(200);
    const redeemJson = (await redeemRes.json()) as { ok: true; subscription: { plan: string; status: string } };
    expect(redeemJson.subscription.plan).toBe("pro");
    expect(redeemJson.subscription.status).toBe("active");

    // Reusing the same code must be rejected with 409
    const reuseRes = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/redeem-code", {
        method: "POST",
        headers: { Authorization: `Bearer ${normalToken}`, "Content-Type": "application/json", "CF-Connecting-IP": "5.5.5.5" },
        body: JSON.stringify({ code: proCode }),
      }),
      env,
    );
    expect(reuseRes.status).toBe(409);

    // Redeemed user now unlocks unfiltered view with X-RP-Unfiltered: 1
    const unfiltRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash", {
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": normalToken,
          "X-RP-Unfiltered": "1",
        },
      }),
      env,
    );
    expect(unfiltRes.status).toBe(200);
    const unfiltJson = (await unfiltRes.json()) as { rows: Array<{ name: string }>; priceShield: { isSubscriber: boolean; unfilteredActive: boolean } };
    expect(unfiltJson.priceShield.isSubscriber).toBe(true);
    expect(unfiltJson.priceShield.unfilteredActive).toBe(true);
    expect(unfiltJson.rows.map((r) => r.name)).toContain("UltraLow Station");

    // Vault alerts check detects healthy-relay.example +45% hike and agentied.top -50% drop
    const alertRes = await app.fetch(
      new Request("https://agentied.work/api/v1/vault/alerts/check", {
        method: "POST",
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": normalToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          items: [
            { domain: "healthy-relay.example", name: "Healthy Relay" },
            { domain: "agentied.top", name: "Agentied API" },
          ],
          thresholdPct: 10,
        }),
      }),
      env,
    );
    expect(alertRes.status).toBe(200);
    const alertJson = (await alertRes.json()) as {
      counts: { priceHikes: number; priceDrops: number };
      isSubscriber: boolean;
      alerts: Array<{ kind: string; domain: string }>;
    };
    expect(alertJson.isSubscriber).toBe(true);
    expect(alertJson.counts.priceHikes).toBe(1);
    expect(alertJson.counts.priceDrops).toBe(1);
    expect(alertJson.alerts.some((a) => a.kind === "price_hike" && a.domain === "healthy-relay.example")).toBe(true);

    // Save & read alert prefs (rejecting private SSRF webhook)
    const badPrefRes = await app.fetch(
      new Request("https://agentied.work/api/v1/vault/alerts/prefs", {
        method: "PUT",
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          "X-RP-Auth": normalToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ enabled: true, email: "user@example.com", webhookUrl: "https://127.0.0.1/hook" }),
      }),
      env,
    );
    expect(badPrefRes.status).toBe(400);

    const goodPrefRes = await app.fetch(
      new Request("https://agentied.work/api/v1/vault/alerts/prefs", {
        method: "PUT",
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          "X-RP-Auth": normalToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ enabled: true, email: "user@example.com", hikeThresholdPct: 15 }),
      }),
      env,
    );
    expect(goodPrefRes.status).toBe(200);
  });
});

describe("Price shield leak sealing regressions (per-call, offPct, partial undercut, peers dedupe, D1 fallbacks)", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
  });

  function makeLeakRegressionAssets(): Fetcher {
    const makeRow = (opts: {
      domain: string;
      name: string;
      score: number;
      offPct: number | null;
      dsMon: number | null;
      claudeMon: number | null;
      gptMon: number | null;
      flags?: number;
      verifLevel?: string;
      brandCluster?: string | null;
      trafficRank?: number;
    }) => [
      opts.domain, // 0
      opts.name, // 1
      "A", // 2 grade
      opts.score, // 3 score
      1, // 4 stage
      "active", // 5 status
      opts.flags ?? 18, // 6 flags (hasFree=2 + hasAnthropic=16, not flagged)
      null, // 7 flagReason
      99.7, // 8 uptime30d
      450, // 9 medianMs
      800, // 10 p90Ms
      "oooooooooooooooooooooooooooooo", // 11 hbStrip
      opts.trafficRank ?? 40000, // 12 trafficRank
      365, // 13 domainAgeDays
      95, // 14 stabilityScore
      opts.offPct, // 15 offPct
      60, // 16 cheaperPct
      1.0, // 17 topupPrice
      opts.verifLevel ?? "L2+", // 18 verifLevel
      65, // 19 verifTps
      380, // 20 verifTtftMs
      0.85, // 21 verifCacheRate
      100, // 22 modelCount
      3, // 23 groupCount
      80, // 24 cacheCoverage
      opts.claudeMon, // 25 claudeMon
      opts.claudeMon != null ? 2.5 : null, // 26 claudeIn
      opts.claudeMon != null ? 12.5 : null, // 27 claudeOut
      opts.gptMon, // 28 gptMon
      opts.gptMon != null ? 1.5 : null, // 29 gptIn
      opts.gptMon != null ? 7.5 : null, // 30 gptOut
      opts.dsMon, // 31 dsMon
      opts.dsMon != null ? 0.3 : null, // 32 dsIn
      opts.dsMon != null ? 1.2 : null, // 33 dsOut
      "85,85,85,85,85,85,85", // 34 dimsCompact
      "2026-12-09T00:00:00Z", // 35 fetchedAt
      "2026-12-09T00:00:00Z", // 36 updatedAt
      opts.brandCluster ?? null, // 37 brandCluster
      0, // 38 reviewCount
      null, // 39 reviewAvg
      `https://${opts.domain}`, // 40 serverAddress
      null, // 41 topupNote
    ];

    // Stations:
    // 0: agentied.top         (whitelisted benchmark, offPct=11.1, ds=0.60, claude=14.49, gpt61=2.92)
    // 1: api.odys.work        (whitelisted, offPct=12.6, ds=0.87, claude=null, gpt61=2.56)
    // 2: api.vsllm.cc         (Leak A: per-call gemini-4-carbon=0.002 & claude-sonnet-5-5=0.005, all 3 cols null, offPct=13.6)
    // 3: itkk.cc              (Leak A: offPct=5.7 < 11.1*0.9=9.99, all 3 cols null)
    // 4: packyapi.example     (Leak B: partial undercut claude=10.22 < 13.041, while gpt=3.83 & ds=3.10 are above floor!)
    // 5: healthy-a.example    (Healthy station, score=90, offPct=35, ds=3.20, claude=18.0, gpt=5.0)
    // 6: mirror-peer-1.example (Healthy peer named "TwinHub", score=89, trafficRank=10000)
    // 7: mirror-peer-2.example (Healthy mirror peer ALSO named "TwinHub", score=89, trafficRank=20000)
    // 8: mirror-peer-3.example (Healthy mirror peer ALSO named "  twinhub ", score=89, trafficRank=30000)
    // 9: healthy-b.example    (Healthy station named "Healthy B", score=88, offPct=40, ds=3.50, claude=19.0, gpt=6.0)
    const files: Record<string, unknown> = {
      "/_internal_snap/core.json": {
        schema: 1,
        dataVersion: "test-leak-seal-v1",
        updatedAt: "2026-12-09T00:00:00Z",
        corpus: {
          totalIndexed: 10,
          activeGateways: 10,
          pricedStations: 8,
          totalModels: 4,
          verifiedStations: 10,
          flaggedStations: 0,
          freeStations: 10,
        },
        flagships: [
          {
            slug: "claude-sonnet-5-5",
            canonical: "claude-sonnet-5-5",
            displayName: "Claude Sonnet 5.5",
            family: "claude",
            stationCount: 8,
            officialInCny: 20,
            officialOutCny: 100,
            officialCacheCny: 2,
            medianMonthlyCny: 18.17,
          },
          {
            slug: "gpt-6.1-sol",
            canonical: "gpt-6.1-sol",
            displayName: "GPT-6.1 Sol",
            family: "gpt",
            stationCount: 8,
            officialInCny: 5,
            officialOutCny: 20,
            officialCacheCny: 0.5,
            medianMonthlyCny: 6.39,
          },
          {
            slug: "deepseek-v4.1-flash",
            canonical: "deepseek-v4.1-flash",
            displayName: "DeepSeek V4.1 Flash",
            family: "deepseek",
            stationCount: 8,
            officialInCny: 2,
            officialOutCny: 8,
            officialCacheCny: 0.2,
            medianMonthlyCny: 3.26,
          },
          {
            slug: "gemini-4-carbon",
            canonical: "gemini-4-carbon",
            displayName: "Gemini 4 Carbon",
            family: "gemini",
            stationCount: 5,
            officialInCny: 15,
            officialOutCny: 75,
            officialCacheCny: 1.5,
            medianMonthlyCny: 20.52,
          },
        ],
        families: [
          { id: "claude", count: 1 },
          { id: "gpt", count: 1 },
          { id: "deepseek", count: 1 },
          { id: "gemini", count: 1 },
        ],
        adSlots: [],
        changes: [
          [1, "api.vsllm.cc", "VSLLM", "gemini-4-carbon", "Gemini 4 Carbon", "down", 0.01, 0.002, -80, "2026-12-09T09:00:00Z"],
          [2, "itkk.cc", "ITKK", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "down", 1.0, 0.2, -80, "2026-12-09T09:10:00Z"],
          [3, "packyapi.example", "PackyPartial", "claude-sonnet-5-5", "Claude Sonnet 5.5", "down", 15.0, 10.22, -31.9, "2026-12-09T09:20:00Z"],
          [4, "healthy-a.example", "Healthy Alpha", "claude-sonnet-5-5", "Claude Sonnet 5.5", "down", 22.0, 18.0, -18.2, "2026-12-09T09:30:00Z"],
        ],
        verifications: {},
      },
      "/_internal_snap/stations.json": {
        schema: 1,
        rows: [
          makeRow({ domain: "agentied.top", name: "Agentied API", score: 93, offPct: 11.1, dsMon: 0.6, claudeMon: 14.49, gptMon: 2.92, trafficRank: 8000 }),
          makeRow({ domain: "api.odys.work", name: "Odys API", score: 91, offPct: 12.6, dsMon: 0.87, claudeMon: null, gptMon: 2.56, trafficRank: 15000 }),
          makeRow({ domain: "api.vsllm.cc", name: "VSLLM", score: 89, offPct: 13.6, dsMon: null, claudeMon: null, gptMon: null, trafficRank: 11000 }),
          makeRow({ domain: "itkk.cc", name: "ITKK", score: 89, offPct: 5.7, dsMon: null, claudeMon: null, gptMon: null, trafficRank: 12000 }),
          makeRow({ domain: "packyapi.example", name: "PackyPartial", score: 89, offPct: 30.8, dsMon: 3.1, claudeMon: 10.22, gptMon: 3.83, trafficRank: 13000 }),
          makeRow({ domain: "healthy-a.example", name: "Healthy Alpha", score: 90, offPct: 35.0, dsMon: 3.2, claudeMon: 18.0, gptMon: 5.0, trafficRank: 14000 }),
          makeRow({ domain: "mirror-peer-1.example", name: "TwinHub", score: 89, offPct: 36.0, dsMon: 3.3, claudeMon: 18.5, gptMon: 5.2, trafficRank: 16000 }),
          makeRow({ domain: "mirror-peer-2.example", name: "TwinHub", score: 89, offPct: 36.0, dsMon: 3.3, claudeMon: 18.5, gptMon: 5.2, trafficRank: 17000 }),
          makeRow({ domain: "mirror-peer-3.example", name: "  twinhub ", score: 89, offPct: 36.0, dsMon: 3.3, claudeMon: 18.5, gptMon: 5.2, trafficRank: 18000 }),
          makeRow({ domain: "healthy-b.example", name: "Healthy Beta", score: 88, offPct: 40.0, dsMon: 3.5, claudeMon: 19.0, gptMon: 6.0, trafficRank: 19000 }),
        ],
      },
      "/_internal_snap/models.json": {
        schema: 1,
        rows: [
          ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 20, 100, 2, 8, 18.17, 10.22, "packyapi.example", "healthy-a.example"],
          ["gpt-6.1-sol", "gpt-6.1-sol", "GPT-6.1 Sol", "gpt", 1, 5, 20, 0.5, 8, 6.39, 2.56, "api.odys.work", "healthy-a.example"],
          ["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1, 2, 8, 0.2, 8, 3.26, 0.6, "agentied.top", "healthy-a.example"],
          ["gemini-4-carbon", "gemini-4-carbon", "Gemini 4 Carbon", "gemini", 1, 15, 75, 1.5, 5, 20.52, 18.0, "healthy-a.example", "healthy-a.example"],
        ],
      },
      "/_internal_snap/market-claude-sonnet-5-5.json": {
        schema: 1,
        rows: [
          [0, "Claude Max", 0.8, 0, 0, 2.24, 11.18, 0.2, null, 14.49, 89, 0],
          [2, "default", 1.0, 0, 1, null, null, null, 0.005, null, null, 0], // per-call ultra-low!
          [4, "default", 0.7, 0, 0, 1.6, 8.0, 0.16, null, 10.22, 92, 0], // undercuts 14.49*0.9=13.041!
          [5, "default", 1.0, 0, 0, 2.8, 14.0, 0.28, null, 18.0, 86, 0],
          [6, "default", 1.0, 0, 0, 2.9, 14.5, 0.29, null, 18.5, 86, 0],
          [9, "default", 1.0, 0, 0, 3.0, 15.0, 0.3, null, 19.0, 85, 0],
        ],
      },
      "/_internal_snap/market-gpt-6.1-sol.json": {
        schema: 1,
        rows: [
          [0, "default", 0.15, 0, 0, 0.5, 2.0, 0.05, null, 2.92, 97, 0],
          [1, "default", 0.14, 0, 0, 0.45, 1.8, 0.04, null, 2.56, 98, 0], // whitelisted api.odys.work!
          [4, "default", 0.2, 0, 0, 0.6, 3.0, 0.06, null, 3.83, 97, 0], // ABOVE gpt floor, yet station undercut claude!
          [5, "default", 0.3, 0, 0, 0.8, 4.0, 0.08, null, 5.0, 96, 0],
          [9, "default", 0.35, 0, 0, 1.0, 5.0, 0.1, null, 6.0, 95, 0],
        ],
      },
      "/_internal_snap/market-deepseek-v4.1-flash.json": {
        schema: 1,
        rows: [
          [0, "DS 0.10", 0.1, 0, 0, 0.11, 0.44, 0.02, null, 0.6, 99, 0],
          [1, "default", 0.15, 0, 0, 0.15, 0.6, 0.02, null, 0.87, 99, 0],
          [4, "default", 0.5, 0, 0, 0.5, 2.0, 0.05, null, 3.1, 97, 0], // ABOVE ds floor, yet station undercut claude!
          [5, "default", 0.52, 0, 0, 0.52, 2.1, 0.05, null, 3.2, 97, 0],
          [9, "default", 0.58, 0, 0, 0.58, 2.3, 0.06, null, 3.5, 97, 0],
        ],
      },
      "/_internal_snap/market-gemini-4-carbon.json": {
        schema: 1,
        rows: [
          [2, "default", 1.0, 0, 1, null, null, null, 0.002, null, null, 0], // VSLLM ultra-low per-call!
          [5, "default", 1.0, 0, 0, 2.8, 14.0, 0.28, null, 18.0, 86, 0],
          [9, "default", 1.0, 0, 0, 3.0, 15.0, 0.3, null, 19.0, 85, 0],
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

  async function buildLeakEnv(dbOverride?: D1Database) {
    const normalToken = "3".repeat(64);
    const proToken = "4".repeat(64);
    const normalHash = await sha256Hex(normalToken);
    const proHash = await sha256Hex(proToken);
    const future = new Date(Date.now() + 3600_000).toISOString();

    const kv = createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify(EXPLICIT_FLOOR_POLICY),
      [`s:${normalHash}`]: JSON.stringify({ username: "regular@example.com", expires_at: future }),
      [`s:${proHash}`]: JSON.stringify({ username: "admin@agentied.work", expires_at: future }),
    });

    const env: Env = {
      DB: dbOverride ?? makeDummyDb(),
      AUTH_KV: kv,
      ASSETS: makeLeakRegressionAssets(),
      SHIELD_SECRET: "leak-seal-test-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
      ADMIN_SECRET: "leak-admin-secret",
    };

    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          Origin: "https://agentied.work",
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Client": "web-v2",
        },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    const userHeaders = {
      "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
      Cookie: cookie,
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Auth": normalToken,
    };
    const proUnfilteredHeaders = {
      "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
      Cookie: cookie,
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Auth": proToken,
      "X-RP-Unfiltered": "1",
    };
    return { env, userHeaders, proUnfilteredHeaders };
  }

  it("evaluateQuoteShield catches ultra-low per-call quotes (<0.05 CNY) while exempting free & whitelist", () => {
    const floor = computeModelFloor(EXPLICIT_FLOOR_POLICY, 20.52, null);
    expect(floor.effectiveFloorCny).toBeGreaterThan(0);

    expect(evaluateQuoteShield(EXPLICIT_FLOOR_POLICY, "api.vsllm.cc", null, false, floor, 0.002)).toEqual({
      shielded: true,
      reason: "below_market_floor",
    });
    expect(evaluateQuoteShield(EXPLICIT_FLOOR_POLICY, "normal-call.example", null, false, floor, 0.08)).toEqual({
      shielded: false,
      reason: null,
    });
    expect(evaluateQuoteShield(EXPLICIT_FLOOR_POLICY, "free-call.example", null, true, floor, 0.001)).toEqual({
      shielded: false,
      reason: null,
    });
    expect(evaluateQuoteShield(EXPLICIT_FLOOR_POLICY, "agentied.top", null, false, floor, 0.001)).toEqual({
      shielded: false,
      reason: null,
    });
  });

  it("globally shields per-call ultra-low (VSLLM), low-offPct (ITKK), and partial-undercut (PackyPartial) across ALL routes, while keeping whitelisted & Pro unfiltered working", async () => {
    const { env, userHeaders, proUnfilteredHeaders } = await buildLeakEnv();

    // 1) /market?model=gemini-4-carbon&kind=all (per-call table) -> VSLLM hidden
    const gemRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=gemini-4-carbon&kind=all", { headers: userHeaders }),
      env,
    );
    expect(gemRes.status).toBe(200);
    const gemJson = (await gemRes.json()) as {
      rows: Array<{ name: string }>;
      marqueeStations: Array<{ name: string }>;
      recentDeals: Array<{ stationName: string }>;
    };
    expect(gemJson.rows.map((r) => r.name)).not.toContain("VSLLM");
    expect(gemJson.rows.map((r) => r.name)).toContain("Healthy Alpha");
    expect(gemJson.recentDeals.map((d) => d.stationName)).not.toContain("VSLLM");
    expect(gemJson.recentDeals.map((d) => d.stationName)).not.toContain("ITKK");
    expect(gemJson.recentDeals.map((d) => d.stationName)).not.toContain("PackyPartial");

    // 2) /market?model=deepseek-v4.1-flash -> PackyPartial (above DS floor, but undercut Claude!) MUST NOT leak into rows OR marquee!
    const dsRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash", { headers: userHeaders }),
      env,
    );
    expect(dsRes.status).toBe(200);
    const dsJson = (await dsRes.json()) as {
      rows: Array<{ name: string }>;
      marqueeStations: Array<{ name: string }>;
    };
    expect(dsJson.rows.map((r) => r.name)).not.toContain("PackyPartial");
    expect(dsJson.marqueeStations.map((m) => m.name)).not.toContain("PackyPartial");
    // Whitelisted domains MUST stay visible!
    expect(dsJson.rows.map((r) => r.name)).toContain("Agentied API");
    expect(dsJson.rows.map((r) => r.name)).toContain("Odys API");

    // 3) /models/gemini-4-carbon & /models/deepseek-v4.1-flash -> VSLLM and PackyPartial blocked
    const mdlGemRes = await app.fetch(
      new Request("https://agentied.work/api/v1/models/gemini-4-carbon?kind=all", { headers: userHeaders }),
      env,
    );
    expect(mdlGemRes.status).toBe(200);
    const mdlGemJson = (await mdlGemRes.json()) as { rows: Array<{ name: string }> };
    expect(mdlGemJson.rows.map((r) => r.name)).not.toContain("VSLLM");

    const mdlDsRes = await app.fetch(
      new Request("https://agentied.work/api/v1/models/deepseek-v4.1-flash", { headers: userHeaders }),
      env,
    );
    expect(mdlDsRes.status).toBe(200);
    const mdlDsJson = (await mdlDsRes.json()) as { rows: Array<{ name: string }> };
    expect(mdlDsJson.rows.map((r) => r.name)).not.toContain("PackyPartial");

    // 4) /leaderboard (priced + gateway) -> VSLLM, ITKK, PackyPartial all hidden; whitelisted visible
    for (const tier of ["priced", "gateway", "verified"]) {
      const lbRes = await app.fetch(
        new Request(`https://agentied.work/api/v1/leaderboard?tier=${tier}`, { headers: userHeaders }),
        env,
      );
      expect(lbRes.status).toBe(200);
      const lbJson = (await lbRes.json()) as { rows: Array<{ name: string }> };
      const lbNames = lbJson.rows.map((r) => r.name);
      expect(lbNames).not.toContain("VSLLM");
      expect(lbNames).not.toContain("ITKK");
      expect(lbNames).not.toContain("PackyPartial");
      if (tier !== "gateway") {
        expect(lbNames).toContain("Agentied API");
        expect(lbNames).toContain("Odys API");
      }
    }

    // 5) /changes -> VSLLM, ITKK, PackyPartial hidden; Healthy Alpha visible
    const chRes = await app.fetch(new Request("https://agentied.work/api/v1/changes", { headers: userHeaders }), env);
    expect(chRes.status).toBe(200);
    const chJson = (await chRes.json()) as { rows: Array<{ station_name: string }> };
    const chNames = chJson.rows.map((r) => r.station_name);
    expect(chNames).toEqual(["Healthy Alpha"]);

    // 6) /trust -> excludes shielded stations AND counts reflect shielded corpus (7, not raw 10!)
    const trRes = await app.fetch(
      new Request("https://agentied.work/api/v1/trust?tab=verified", { headers: userHeaders }),
      env,
    );
    expect(trRes.status).toBe(200);
    const trJson = (await trRes.json()) as {
      counts: { verified: number; free: number };
      rows: Array<{ name: string }>;
    };
    const trNames = trJson.rows.map((r) => r.name);
    expect(trNames).not.toContain("VSLLM");
    expect(trNames).not.toContain("ITKK");
    expect(trNames).not.toContain("PackyPartial");
    expect(trJson.counts.verified).toBe(7);
    expect(trJson.counts.free).toBe(7);

    // 7) /search -> VSLLM, ITKK, PackyPartial hidden
    for (const q of ["vsllm", "itkk", "packy"]) {
      const sRes = await app.fetch(
        new Request(`https://agentied.work/api/v1/search?q=${q}`, { headers: userHeaders }),
        env,
      );
      expect(sRes.status).toBe(200);
      const sJson = (await sRes.json()) as { stations: Array<{ name: string }> };
      expect(sJson.stations).toHaveLength(0);
    }

    // 8) Direct /sites/:domain, /sites/:domain/history, /reveal -> 403 price_shielded for all 3
    for (const dom of ["api.vsllm.cc", "itkk.cc", "packyapi.example"]) {
      const siteRes = await app.fetch(
        new Request(`https://agentied.work/api/v1/sites/${dom}`, { headers: userHeaders }),
        env,
      );
      expect(siteRes.status).toBe(403);

      const histRes = await app.fetch(
        new Request(`https://agentied.work/api/v1/sites/${dom}/history`, { headers: userHeaders }),
        env,
      );
      expect(histRes.status).toBe(403);

      const revRes = await app.fetch(
        new Request("https://agentied.work/api/v1/reveal", {
          method: "POST",
          headers: { ...userHeaders, Origin: "https://agentied.work", "Content-Type": "application/json" },
          body: JSON.stringify({ domain: dom, intent: "visit" }),
        }),
        env,
      );
      expect(revRes.status).toBe(403);
    }

    // 9) /sites/healthy-a.example/history (snapshot fallback on D1 error) -> peers excludes VSLLM/ITKK/PackyPartial AND dedupes 3x TwinHub mirrors to 1!
    const snapHistRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-a.example/history", { headers: userHeaders }),
      env,
    );
    expect(snapHistRes.status).toBe(200);
    const snapHistJson = (await snapHistRes.json()) as { peers: Array<{ name: string }> };
    const snapPeerNames = snapHistJson.peers.map((p) => p.name.trim().toLowerCase());
    expect(snapPeerNames).not.toContain("vsllm");
    expect(snapPeerNames).not.toContain("itkk");
    expect(snapPeerNames).not.toContain("packypartial");
    expect(snapPeerNames).not.toContain("healthy alpha");
    expect(snapPeerNames.filter((n) => n === "twinhub")).toHaveLength(1);
    expect(snapPeerNames).toContain("healthy beta");

    // 10) Pro subscriber with X-RP-Unfiltered: 1 bypasses shield and sees VSLLM / PackyPartial cleanly
    const proGemRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=gemini-4-carbon&kind=all", {
        headers: proUnfilteredHeaders,
      }),
      env,
    );
    expect(proGemRes.status).toBe(200);
    const proGemJson = (await proGemRes.json()) as {
      rows: Array<{ name: string }>;
      priceShield: { unfilteredActive: boolean; active: boolean };
    };
    expect(proGemJson.priceShield.unfilteredActive).toBe(true);
    expect(proGemJson.priceShield.active).toBe(false);
    expect(proGemJson.rows.map((r) => r.name)).toContain("VSLLM");

    const proSiteRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/itkk.cc/history", { headers: proUnfilteredHeaders }),
      env,
    );
    expect(proSiteRes.status).toBe(200);
  });

  it("seals D1 fallback paths for /sites/:domain/history peers dedupe, /market non-flagship, and /models/:slug per-call", async () => {
    const mockD1 = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first<T>() {
            if (sql.includes("FROM meta")) return { value: "2026-12-09T00:00:00Z" } as T;
            if (sql.includes("FROM models WHERE slug = ? OR canonical = ?")) {
              return {
                slug: "claude-haiku-5-5",
                canonical: "claude-haiku-5-5",
                display_name: "Claude Haiku 5.5",
                family: "claude",
                station_count: 4,
                official_in_cny: 4,
                official_out_cny: 20,
                official_cache_cny: 0.4,
                median_monthly_cny: 8.0,
              } as T;
            }
            if (sql.includes("FROM models WHERE slug = ? OR LOWER(canonical) = ?")) {
              return {
                slug: "claude-haiku-5-5",
                canonical: "claude-haiku-5-5",
                display_name: "Claude Haiku 5.5",
                family: "claude",
                station_count: 4,
                median_monthly_cny: 8.0,
                cheapest_monthly_cny: 0.002,
                cheapest_domain: "api.vsllm.cc",
                recommended_domain: "packyapi.example",
              } as T;
            }
            if (sql.includes("SELECT MIN(monthly_cny) AS best_mon")) return { best_mon: 6.0 } as T;
            if (sql.includes("COUNT(")) return { cnt: 4 } as T;
            if (sql.includes("total_matched")) return { total_matched: 4, verified_cnt: 4, free_cnt: 4 } as T;
            if (sql.includes("total_indexed")) {
              return { total_indexed: 10, active_gateways: 10, priced_stations: 8, verified_stations: 10, flagged_stations: 0 } as T;
            }
            if (sql.includes("SELECT s.domain, s.name, s.traffic_rank")) {
              return { domain: "api.vsllm.cc", name: "VSLLM", traffic_rank: 11000 } as T;
            }
            return null as T;
          },
          async all<T>() {
            if (sql.includes("FROM stations s, me")) {
              return {
                results: [
                  { domain: "api.vsllm.cc", name: "VSLLM", grade: "A", score: 89, off_pct: 13.6, uptime_30d: 99, median_ms: 400, domain_age_days: 300, stability_score: 95, traffic_rank: 11000, _self_name: "Healthy Alpha" },
                  { domain: "itkk.cc", name: "ITKK", grade: "A", score: 89, off_pct: 5.7, uptime_30d: 99, median_ms: 400, domain_age_days: 300, stability_score: 95, traffic_rank: 12000, _self_name: "Healthy Alpha" },
                  { domain: "self-mirror.example", name: "Healthy Alpha", grade: "A", score: 90, off_pct: 35, uptime_30d: 99, median_ms: 400, domain_age_days: 300, stability_score: 95, traffic_rank: 12500, _self_name: "Healthy Alpha" },
                  { domain: "mirror-peer-1.example", name: "TwinHub", grade: "A", score: 89, off_pct: 36, uptime_30d: 99, median_ms: 400, domain_age_days: 300, stability_score: 95, traffic_rank: 16000, _self_name: "Healthy Alpha" },
                  { domain: "mirror-peer-2.example", name: "TwinHub", grade: "A", score: 89, off_pct: 36, uptime_30d: 99, median_ms: 400, domain_age_days: 300, stability_score: 95, traffic_rank: 17000, _self_name: "Healthy Alpha" },
                  { domain: "mirror-peer-3.example", name: "  twinhub ", grade: "A", score: 89, off_pct: 36, uptime_30d: 99, median_ms: 400, domain_age_days: 300, stability_score: 95, traffic_rank: 18000, _self_name: "Healthy Alpha" },
                  { domain: "healthy-b.example", name: "Healthy Beta", grade: "A", score: 88, off_pct: 40, uptime_30d: 99, median_ms: 400, domain_age_days: 300, stability_score: 95, traffic_rank: 19000, _self_name: "Healthy Alpha" },
                ] as T[],
              };
            }
            if (sql.includes("FROM quotes q") && sql.includes("WITH base AS")) {
              return {
                results: [
                  {
                    domain: "packyapi.example", name: "PackyPartial", grade: "A", score: 89, verif_level: "L2+", is_flagged: 0,
                    uptime_30d: 99, median_ms: 400, hb_strip: "oooooooooooo", traffic_rank: 13000, domain_age_days: 300,
                    model_count: 100, group_count: 2, has_free: 0, has_web_chat: 0, has_caveat_groups: 0, has_anthropic: 1,
                    topup_price: 1, cache_coverage: 80, verif_tps: 60, verif_ttft_ms: 400, verif_cache_rate: 0.8,
                    dims_compact: "80,80,80,80,80,80,80", model_slug: "claude-haiku-5-5", group_name: "default", group_ratio: 1,
                    lane: "standard", kind: "token", input_cny: 1.5, output_cny: 7.5, cache_cny: 0.15, call_cny: null,
                    monthly_cny: 9.0, savings_pct: 80, is_free: 0, mirror_count: 1, all_domains: "packyapi.example", review_count: 0, review_avg: null,
                  },
                  {
                    domain: "healthy-a.example", name: "Healthy Alpha", grade: "A", score: 90, verif_level: "L2+", is_flagged: 0,
                    uptime_30d: 99, median_ms: 400, hb_strip: "oooooooooooo", traffic_rank: 14000, domain_age_days: 300,
                    model_count: 100, group_count: 2, has_free: 0, has_web_chat: 0, has_caveat_groups: 0, has_anthropic: 1,
                    topup_price: 1, cache_coverage: 80, verif_tps: 60, verif_ttft_ms: 400, verif_cache_rate: 0.8,
                    dims_compact: "80,80,80,80,80,80,80", model_slug: "claude-haiku-5-5", group_name: "default", group_ratio: 1,
                    lane: "standard", kind: "token", input_cny: 1.6, output_cny: 8.0, cache_cny: 0.16, call_cny: null,
                    monthly_cny: 9.5, savings_pct: 80, is_free: 0, mirror_count: 1, all_domains: "healthy-a.example", review_count: 0, review_avg: null,
                  },
                ] as T[],
              };
            }
            if (sql.includes("verif_level != 'L2!'")) {
              return {
                results: [
                  { domain: "packyapi.example", name: "PackyPartial", score: 89, grade: "A", verif_level: "L2+", uptime_30d: 99, median_ms: 400, topup_price: 1, has_free: 0, model_count: 100, brand_cluster: null, monthly_cny: 9.0, savings_pct: 80, input_cny: 1.5, output_cny: 7.5 },
                  { domain: "healthy-a.example", name: "Healthy Alpha", score: 90, grade: "A", verif_level: "L2+", uptime_30d: 99, median_ms: 400, topup_price: 1, has_free: 0, model_count: 100, brand_cluster: null, monthly_cny: 9.5, savings_pct: 80, input_cny: 1.6, output_cny: 8.0 },
                ] as T[],
              };
            }
            if (sql.includes("FROM price_changes") && sql.includes("change_type = 'down'")) {
              return {
                results: [
                  { station_domain: "itkk.cc", station_name: "ITKK", model_slug: "claude-haiku-5-5", model_name: "Claude Haiku 5.5", old_in_cny: 4.0, new_in_cny: 1.0, pct_delta: -75, occurred_at: "2026-12-09T09:00:00Z" },
                  { station_domain: "healthy-a.example", station_name: "Healthy Alpha", model_slug: "claude-haiku-5-5", model_name: "Claude Haiku 5.5", old_in_cny: 2.0, new_in_cny: 1.6, pct_delta: -20, occurred_at: "2026-12-09T09:00:00Z" },
                ] as T[],
              };
            }
            if (sql.includes("q.is_free") && sql.includes("FROM quotes q")) {
              return {
                results: [
                  { domain: "cheap-call-only.example", name: "CheapCallOnly", grade: "A", score: 88, uptime_30d: 99, median_ms: 400, hb_strip: "oooooooooooo", verif_level: "L2+", traffic_rank: 20000, domain_age_days: 300, has_caveat_groups: 0, group_name: "default", lane: "standard", kind: "call", input_cny: null, output_cny: null, cache_cny: null, call_cny: 0.004, monthly_cny: null, savings_pct: null, is_free: 0 },
                  { domain: "packyapi.example", name: "PackyPartial", grade: "A", score: 89, uptime_30d: 99, median_ms: 400, hb_strip: "oooooooooooo", verif_level: "L2+", traffic_rank: 13000, domain_age_days: 300, has_caveat_groups: 0, group_name: "default", lane: "standard", kind: "token", input_cny: 1.5, output_cny: 7.5, cache_cny: 0.15, call_cny: null, monthly_cny: 9.0, savings_pct: 80, is_free: 0 },
                  { domain: "healthy-a.example", name: "Healthy Alpha", grade: "A", score: 90, uptime_30d: 99, median_ms: 400, hb_strip: "oooooooooooo", verif_level: "L2+", traffic_rank: 14000, domain_age_days: 300, has_caveat_groups: 0, group_name: "default", lane: "standard", kind: "token", input_cny: 1.6, output_cny: 8.0, cache_cny: 0.16, call_cny: null, monthly_cny: 9.5, savings_pct: 80, is_free: 0 },
                ] as T[],
              };
            }
            return { results: [] as T[] };
          },
          async run() {
            return { success: true };
          },
        };
      },
    } as unknown as D1Database;

    const { env, userHeaders } = await buildLeakEnv(mockD1);

    // 1) D1 path of /sites/healthy-a.example/history filters VSLLM/ITKK, excludes self name, and dedupes 3x TwinHub to 1
    const histRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-a.example/history", { headers: userHeaders }),
      env,
    );
    expect(histRes.status).toBe(200);
    const histJson = (await histRes.json()) as { peers: Array<{ name: string; _self_name?: string }> };
    const peerNames = histJson.peers.map((p) => p.name.trim().toLowerCase());
    expect(peerNames).toEqual(["twinhub", "healthy beta"]);
    expect(histJson.peers.every((p) => !("_self_name" in p))).toBe(true);

    // 2) D1 path of /market?model=claude-haiku-5-5 filters PackyPartial from rows + marquee, ITKK from recentDeals, and VSLLM from topTrafficName
    const mktRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-haiku-5-5", { headers: userHeaders }),
      env,
    );
    expect(mktRes.status).toBe(200);
    const mktJson = (await mktRes.json()) as {
      rows: Array<{ name: string }>;
      marqueeStations: Array<{ name: string }>;
      recentDeals: Array<{ stationName: string }>;
      kpis: { topTrafficName: string | null };
      priceShield: { active: boolean; shieldedCount: number };
    };
    expect(mktJson.rows.map((r) => r.name)).toEqual(["Healthy Alpha"]);
    expect(mktJson.marqueeStations.map((m) => m.name)).toEqual(["Healthy Alpha"]);
    expect(mktJson.recentDeals.map((d) => d.stationName)).toEqual(["Healthy Alpha"]);
    expect(mktJson.kpis.topTrafficName).toBe("Healthy Alpha");
    expect(mktJson.priceShield.active).toBe(true);
    expect(mktJson.priceShield.shieldedCount).toBe(1);

    // 3) D1 path of /models/claude-haiku-5-5 blocks BOTH per-call ultra-low (call_cny=0.004) AND globally shielded PackyPartial
    const mdlRes = await app.fetch(
      new Request("https://agentied.work/api/v1/models/claude-haiku-5-5?kind=all", { headers: userHeaders }),
      env,
    );
    expect(mdlRes.status).toBe(200);
    const mdlJson = (await mdlRes.json()) as {
      model: { cheapest_domain: string | null; recommended_domain: string | null };
      rows: Array<{ name: string }>;
      priceShield: { shieldedCount: number };
    };
    expect(mdlJson.rows.map((r) => r.name)).toEqual(["Healthy Alpha"]);
    expect(mdlJson.model.cheapest_domain).toBeNull();
    expect(mdlJson.model.recommended_domain).toBeNull();
    expect(mdlJson.priceShield.shieldedCount).toBe(2);
  });

  it("seals pure-D1 fallback paths for /changes, /trust, /compare, and /leaderboard when snapshots are absent", async () => {
    const emptyAssets = {
      async fetch() {
        return new Response("not found", { status: 404 });
      },
    } as unknown as Fetcher;

    const d1Only = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first<T>() {
            if (sql.includes("FROM meta")) return { value: "2026-12-09T00:00:00Z" } as T;
            if (sql.includes("SELECT claude_mon, gpt_mon, ds_mon, off_pct FROM stations WHERE domain = ?")) {
              return { claude_mon: 14.49, gpt_mon: 2.92, ds_mon: 0.6, off_pct: 11.1 } as T;
            }
            if (sql.includes("COUNT(*) AS cnt")) return { cnt: 3 } as T;
            if (sql.includes("total_stations")) {
              return { total_stations: 3, verified_cnt: 3, ranked_scale_cnt: 3, cache_ready_cnt: 3, stable_cnt: 3 } as T;
            }
            if (sql.includes("total_indexed")) {
              return { total_indexed: 3, gateway_only_cnt: 0, flagged_cnt: 0, verified_all_cnt: 3 } as T;
            }
            return null as T;
          },
          async all<T>() {
            if (sql.includes("FROM price_changes")) {
              return {
                results: [
                  { id: 1, station_domain: "blacklisted-d1.example", station_name: "SecretD1", model_slug: "claude-sonnet-5-5", model_name: "Claude Sonnet 5.5", change_type: "down", old_in_cny: 20, new_in_cny: 10, pct_delta: -50, occurred_at: "2026-12-09T09:00:00Z" },
                  { id: 2, station_domain: "healthy-d1.example", station_name: "HealthyD1", model_slug: "claude-sonnet-5-5", model_name: "Claude Sonnet 5.5", change_type: "down", old_in_cny: 22, new_in_cny: 18, pct_delta: -18.2, occurred_at: "2026-12-09T09:10:00Z" },
                ] as T[],
              };
            }
            if (sql.includes("SELECT domain, status, is_flagged, verif_level, has_free")) {
              return {
                results: [
                  { domain: "blacklisted-d1.example", status: "active", is_flagged: 0, verif_level: "L2+", has_free: 1 },
                  { domain: "healthy-d1.example", status: "active", is_flagged: 0, verif_level: "L2+", has_free: 1 },
                ] as T[],
              };
            }
            if (sql.includes("FROM stations WHERE status = 'active'")) {
              return {
                results: [
                  { domain: "blacklisted-d1.example", name: "SecretD1", grade: "A", score: 90, status: "active", is_flagged: 0, flag_reason: null, uptime_30d: 99, median_ms: 400, hb_strip: "oooooooooooo", traffic_rank: 10000, domain_age_days: 300, off_pct: 30, verif_level: "L2+", verif_tps: 60, verif_ttft_ms: 400, verif_cache_rate: 0.8, has_free: 1, has_web_chat: 0, model_count: 100, group_count: 2 },
                  { domain: "healthy-d1.example", name: "HealthyD1", grade: "A", score: 88, status: "active", is_flagged: 0, flag_reason: null, uptime_30d: 99, median_ms: 400, hb_strip: "oooooooooooo", traffic_rank: 12000, domain_age_days: 300, off_pct: 35, verif_level: "L2+", verif_tps: 60, verif_ttft_ms: 400, verif_cache_rate: 0.8, has_free: 1, has_web_chat: 0, model_count: 100, group_count: 2 },
                ] as T[],
              };
            }
            if (sql.includes("FROM stations WHERE domain IN")) {
              return {
                results: [
                  { domain: "healthy-d1.example", name: "HealthyD1", grade: "A", score: 88, uptime_30d: 99, median_ms: 400, traffic_rank: 12000, domain_age_days: 300, stability_score: 95, off_pct: 35, verif_level: "L2+", has_free: 1, has_web_chat: 0, has_caveat_groups: 0, model_count: 100, group_count: 2 },
                ] as T[],
              };
            }
            if (sql.includes("SELECT slug, median_monthly_cny FROM models WHERE slug IN")) {
              return {
                results: [
                  { slug: "claude-sonnet-5-5", median_monthly_cny: 18.17 },
                  { slug: "gpt-6.1-sol", median_monthly_cny: 6.39 },
                  { slug: "deepseek-v4.1-flash", median_monthly_cny: 3.26 },
                ] as T[],
              };
            }
            if (sql.includes("FROM stations s") && sql.includes("LEFT JOIN (")) {
              return {
                results: [
                  { domain: "blacklisted-d1.example", name: "SecretD1", grade: "A", score: 90, verif_level: "L2+", verif_tps: 60, verif_ttft_ms: 400, verif_cache_rate: 0.8, uptime_30d: 99, median_ms: 400, stability_score: 95, traffic_rank: 10000, topup_price: 1, off_pct: 30, model_count: 100, group_count: 2, has_free: 1, has_web_chat: 0, has_caveat_groups: 0, has_anthropic: 1, cache_coverage: 80, claude_mon: 18, claude_in: 3, claude_out: 15, gpt_mon: 5, gpt_in: 1, gpt_out: 4, ds_mon: 3, ds_in: 0.5, ds_out: 2, dims_compact: "80,80,80,80,80,80,80", review_count: 0, review_avg: null },
                  { domain: "low-off-d1.example", name: "LowOffD1", grade: "A", score: 89, verif_level: "L2+", verif_tps: 60, verif_ttft_ms: 400, verif_cache_rate: 0.8, uptime_30d: 99, median_ms: 400, stability_score: 95, traffic_rank: 11000, topup_price: 1, off_pct: 5.5, model_count: 100, group_count: 2, has_free: 1, has_web_chat: 0, has_caveat_groups: 0, has_anthropic: 1, cache_coverage: 80, claude_mon: 18, claude_in: 3, claude_out: 15, gpt_mon: 5, gpt_in: 1, gpt_out: 4, ds_mon: 3, ds_in: 0.5, ds_out: 2, dims_compact: "80,80,80,80,80,80,80", review_count: 0, review_avg: null },
                  { domain: "healthy-d1.example", name: "HealthyD1", grade: "A", score: 88, verif_level: "L2+", verif_tps: 60, verif_ttft_ms: 400, verif_cache_rate: 0.8, uptime_30d: 99, median_ms: 400, stability_score: 95, traffic_rank: 12000, topup_price: 1, off_pct: 35, model_count: 100, group_count: 2, has_free: 1, has_web_chat: 0, has_caveat_groups: 0, has_anthropic: 1, cache_coverage: 80, claude_mon: 18, claude_in: 3, claude_out: 15, gpt_mon: 5, gpt_in: 1, gpt_out: 4, ds_mon: 3, ds_in: 0.5, ds_out: 2, dims_compact: "80,80,80,80,80,80,80", review_count: 0, review_avg: null },
                ] as T[],
              };
            }
            return { results: [] as T[] };
          },
          async run() {
            return { success: true };
          },
        };
      },
    } as unknown as D1Database;

    const normalToken = "5".repeat(64);
    const normalHash = await sha256Hex(normalToken);
    const future = new Date(Date.now() + 3600_000).toISOString();
    const policy: PriceShieldPolicy = {
      ...EXPLICIT_FLOOR_POLICY,
      blacklistDomains: ["blacklisted-d1.example"],
      updatedAt: "d1-fallback-test",
    };

    const env: Env = {
      DB: d1Only,
      AUTH_KV: createMemoryKv({
        [`s:${normalHash}`]: JSON.stringify({ username: "d1user@example.com", expires_at: future }),
        "policy:price_shield:v1": JSON.stringify(policy),
      }),
      ASSETS: emptyAssets,
      SHIELD_SECRET: "d1-fallback-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
      ADMIN_SECRET: "d1-admin-secret",
    };

    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: {
          "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
          Origin: "https://agentied.work",
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Client": "web-v2",
        },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    const headers = {
      "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0",
      Cookie: cookie,
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Auth": normalToken,
    };

    const chRes = await app.fetch(new Request("https://agentied.work/api/v1/changes", { headers }), env);
    expect(chRes.status).toBe(200);
    const chJson = (await chRes.json()) as { rows: Array<{ station_name: string }>; priceShield: { shieldedCount: number } };
    expect(chJson.rows.map((r) => r.station_name)).toEqual(["HealthyD1"]);
    expect(chJson.priceShield.shieldedCount).toBe(1);

    const trRes = await app.fetch(new Request("https://agentied.work/api/v1/trust?tab=verified", { headers }), env);
    expect(trRes.status).toBe(200);
    const trJson = (await trRes.json()) as {
      counts: { verified: number; free: number };
      rows: Array<{ name: string }>;
      priceShield: { shieldedCount: number };
    };
    expect(trJson.rows.map((r) => r.name)).toEqual(["HealthyD1"]);
    expect(trJson.counts.verified).toBe(1);
    expect(trJson.counts.free).toBe(1);
    expect(trJson.priceShield.shieldedCount).toBe(1);

    const cmpRes = await app.fetch(
      new Request("https://agentied.work/api/v1/compare?s=blacklisted-d1.example,healthy-d1.example", { headers }),
      env,
    );
    expect(cmpRes.status).toBe(200);
    const cmpJson = (await cmpRes.json()) as { stations: Array<{ name: string }>; priceShield: { shieldedCount: number } };
    expect(cmpJson.stations.map((s) => s.name)).toEqual(["HealthyD1"]);
    expect(cmpJson.priceShield.shieldedCount).toBe(1);

    const lbRes = await app.fetch(new Request("https://agentied.work/api/v1/leaderboard?tier=priced", { headers }), env);
    expect(lbRes.status).toBe(200);
    const lbJson = (await lbRes.json()) as { rows: Array<{ name: string }>; priceShield: { shieldedCount: number } };
    expect(lbJson.rows.map((r) => r.name)).toEqual(["HealthyD1"]);
    expect(lbJson.priceShield.shieldedCount).toBe(2);
  });
});
