import { beforeEach, describe, expect, it } from "vitest";
import app from "./index.js";
import { resetDataVersionCacheForTests } from "./cache.js";
import type { Env } from "./env.js";
import {
  DEFAULT_PRICE_SHIELD_POLICY,
  PRICE_SHIELD_KV_KEY,
  SUBSCRIPTION_USER_PREFIX,
  invalidatePriceShieldCache,
} from "./lib/price-shield.js";
import { encodeSiteToken } from "./lib/shield.js";
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";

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

function isoDaysAgo(baseDateStr: string, daysAgo: number): string {
  const ms = Date.parse(`${baseDateStr}T00:00:00Z`) - daysAgo * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function makeSnapshotAssets(): Fetcher {
  const makeStationTuple = (
    domain: string,
    name: string,
    score: number,
    dsMon: number,
    claudeMon: number,
    gptMon: number,
    hbStrip = "oooooooooooooooooooooooooooooo",
  ) => [
    domain, // 0
    name, // 1
    "A", // 2
    score, // 3
    1, // 4
    "active", // 5
    16, // 6 flags
    null, // 7
    99.2, // 8 uptime30d
    420, // 9 medianMs
    780, // 10 p90Ms
    hbStrip, // 11
    12000, // 12 trafficRank
    480, // 13 domainAgeDays
    96, // 14 stabilityScore
    45, // 15 offPct
    75, // 16 cheaperPct
    1.0, // 17 topupPrice
    "L4+", // 18 verifLevel
    68.5, // 19 verifTps
    380, // 20 verifTtftMs
    0.84, // 21 verifCacheRate
    110, // 22 modelCount
    3, // 23 groupCount
    85, // 24 cacheCoverage
    claudeMon, // 25
    2.5, // 26
    12.5, // 27
    gptMon, // 28
    1.5, // 29
    7.5, // 30
    dsMon, // 31
    0.3, // 32
    1.2, // 33
    "90,90,90,90,90,90,90", // 34
    "2026-12-09T06:00:00Z", // 35 fetchedAt
    "2026-12-09T06:00:00Z", // 36 updatedAt
    null, // 37
    4, // 38 reviewCount
    4.9, // 39 reviewAvg
    `https://${domain}`, // 40
    null, // 41
  ];

  // 30-char hbStrip: 27 'o', 1 's', 1 'x', 1 'o' -> newest day (index 29) is 'o'
  const healthyHb = `${"o".repeat(27)}sxo`;

  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "test-hist-v1",
      updatedAt: "2026-12-09T06:00:00Z",
      corpus: {
        totalIndexed: 3,
        activeGateways: 3,
        pricedStations: 3,
        totalModels: 2,
        verifiedStations: 3,
        flaggedStations: 0,
        freeStations: 0,
      },
      flagships: [
        {
          slug: "deepseek-v4.1-flash",
          canonical: "deepseek-v4.1-flash",
          displayName: "DeepSeek V4.1 Flash",
          family: "deepseek",
          stationCount: 3,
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
          stationCount: 3,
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
        [
          201,
          "healthy-relay.example",
          "Healthy Relay",
          "claude-sonnet-5-5",
          "Claude Sonnet 5.5",
          "down",
          18.0,
          16.5,
          -8.3,
          "2026-12-09T05:00:00Z",
        ],
      ],
      verifications: {
        "healthy-relay.example": [
          [
            "L4",
            "authentic",
            "claude-sonnet-5-5",
            99.5,
            360,
            72.4,
            0.86,
            10,
            10,
            "agentied",
            "Snapshot L4 run #1",
            null,
            "2026-12-07T08:00:00Z",
          ],
          [
            "L4",
            "authentic",
            "claude-sonnet-5-5",
            100,
            340,
            74.1,
            0.89,
            10,
            10,
            "agentied",
            "Snapshot L4 latest",
            null,
            "2026-12-09T08:00:00Z",
          ],
          [
            "L2",
            "verified_live",
            "deepseek-v4.1-flash",
            98.2,
            520,
            61.0,
            0.75,
            9,
            10,
            "relaypulse",
            "Snapshot L2 run",
            null,
            "2026-12-08T08:00:00Z",
          ],
          [
            "L2",
            "suspect",
            "gpt-6-astra",
            94.0,
            910,
            45.2,
            0.42,
            8,
            10,
            "tokenscanai",
            "Snapshot L2 slow",
            null,
            "2026-12-06T08:00:00Z",
          ],
        ],
      },
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        makeStationTuple("agentied.top", "Agentied API", 92, 0.6, 14.49, 14.26),
        makeStationTuple("ultra-low.example", "UltraLow Station", 85, 0.12, 1.5, 0.9),
        makeStationTuple("healthy-relay.example", "Healthy Relay", 90, 2.8, 16.5, 19.0, healthyHb),
      ],
    },
    "/_internal_snap/models.json": {
      schema: 1,
      rows: [
        ["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1, 2, 8, 0.2, 3, 2.72, 0.12, "ultra-low.example", "healthy-relay.example"],
        ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 20, 100, 2, 3, 12.96, 1.5, "ultra-low.example", "healthy-relay.example"],
      ],
    },
    "/_internal_snap/market-deepseek-v4.1-flash.json": {
      schema: 1,
      rows: [
        [0, "default", 0.1, 0, 0, 0.11, 0.44, 0.02, null, 0.6, 99, 0],
        [1, "cheap", 0.02, 0, 0, 0.02, 0.08, null, null, 0.12, 99, 0],
        [2, "default", 0.45, 0, 0, 0.45, 1.8, 0.05, null, 2.8, 97, 0],
      ],
    },
    "/_internal_snap/market-claude-sonnet-5-5.json": {
      schema: 1,
      rows: [
        [0, "Claude Max", 0.8, 0, 0, 2.24, 11.18, 0.2, null, 14.49, 89, 0],
        [1, "cheap-cc", 0.1, 0, 0, 0.2, 1.0, null, null, 1.5, 98, 0],
        [2, "default", 0.9, 0, 0, 2.8, 14.0, 0.3, null, 16.5, 87, 0],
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

function makeRichHistoryDb(): D1Database {
  const baseDay = "2026-12-09";
  const priceRows: Array<{ model_slug: string; display_name: string; day_utc: string; input_cny: number }> = [];
  for (let i = 89; i >= 0; i--) {
    const day = isoDaysAgo(baseDay, i);
    priceRows.push({
      model_slug: "claude-sonnet-5-5",
      display_name: "Claude Sonnet 5.5",
      day_utc: day,
      input_cny: Number((2.5 + (i % 7) * 0.12).toFixed(3)),
    });
    priceRows.push({
      model_slug: "deepseek-v4.1-flash",
      display_name: "DeepSeek V4.1 Flash",
      day_utc: day,
      input_cny: Number((0.4 + (i % 5) * 0.03).toFixed(3)),
    });
  }

  // Ordered DESC as SQL ORDER BY day_utc DESC LIMIT 30
  const healthRows = Array.from({ length: 30 }, (_, idx) => ({
    day_utc: isoDaysAgo(baseDay, idx),
    checks_ok: idx === 5 ? 92 : idx === 12 ? 80 : 100,
    checks_total: 100,
    p50_ms: 350 + idx * 5,
    p90_ms: 680 + idx * 8,
  }));

  // Ordered DESC as SQL ORDER BY verified_at DESC LIMIT 20
  const verifRows = [
    {
      tier: "L4",
      verdict: "authentic",
      model_slug: "claude-sonnet-5-5",
      uptime_24h: 99.9,
      ttft_ms: 320,
      tps: 78.2,
      cache_hit_rate: 0.88,
      iq_passed: 10,
      iq_total: 10,
      source_name: "agentied",
      summary: "Latest full L4 probe passed",
      verified_at: "2026-12-09T10:00:00Z",
    },
    {
      tier: "L2",
      verdict: "verified_live",
      model_slug: "deepseek-v4.1-flash",
      uptime_24h: 99.1,
      ttft_ms: 480,
      tps: 65.0,
      cache_hit_rate: 0.79,
      iq_passed: 9,
      iq_total: 10,
      source_name: "relaypulse",
      summary: "RelayPulse check passed",
      verified_at: "2026-12-08T10:00:00Z",
    },
    {
      tier: "L4",
      verdict: "authentic",
      model_slug: "claude-sonnet-5-5",
      uptime_24h: 98.5,
      ttft_ms: 390,
      tps: 70.1,
      cache_hit_rate: 0.81,
      iq_passed: 10,
      iq_total: 10,
      source_name: "agentied",
      summary: "Day -2 probe",
      verified_at: "2026-12-07T10:00:00Z",
    },
    {
      tier: "L2",
      verdict: "suspect",
      model_slug: "gpt-6-astra",
      uptime_24h: 93.0,
      ttft_ms: 1120,
      tps: 41.5,
      cache_hit_rate: 0.5,
      iq_passed: 8,
      iq_total: 10,
      source_name: "tokenscanai",
      summary: "Elevated latency observed",
      verified_at: "2026-12-06T10:00:00Z",
    },
    {
      tier: "L4",
      verdict: "authentic",
      model_slug: "deepseek-v4.1-flash",
      uptime_24h: 99.5,
      ttft_ms: 410,
      tps: 73.0,
      cache_hit_rate: 0.85,
      iq_passed: 10,
      iq_total: 10,
      source_name: "chunduai",
      summary: "Day -4 probe",
      verified_at: "2026-12-05T10:00:00Z",
    },
  ];

  const peerRows = [
    {
      domain: "agentied.top",
      name: "Agentied API",
      grade: "A",
      score: 92,
      off_pct: 40,
      uptime_30d: 99.9,
      median_ms: 380,
      domain_age_days: 600,
      stability_score: 98,
      traffic_rank: 9000,
    },
  ];

  const changeRows = [
    {
      model_slug: "claude-sonnet-5-5",
      model_name: "Claude Sonnet 5.5",
      change_type: "down",
      old_in_cny: 3.0,
      new_in_cny: 2.5,
      pct_delta: -16.7,
      occurred_at: "2026-12-09T04:00:00Z",
    },
  ];

  return {
    prepare(sql: string) {
      return {
        bind() {
          return this;
        },
        async first() {
          if (sql.includes("FROM meta")) return { value: "d1-test-v1" };
          return null;
        },
        async all() {
          if (sql.includes("FROM station_price_history")) return { results: priceRows };
          if (sql.includes("FROM station_daily_health")) return { results: healthRows };
          if (sql.includes("FROM verifications")) return { results: verifRows };
          if (sql.includes("FROM stations s, me")) return { results: peerRows };
          if (sql.includes("FROM price_changes")) return { results: changeRows };
          return { results: [] };
        },
        async run() {
          return { success: true };
        },
      };
    },
  } as unknown as D1Database;
}

function makeQuotaExceededDb(): D1Database {
  const err = () =>
    Promise.reject(
      new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit."),
    );
  const stmt = {
    bind: () => stmt,
    first: err,
    all: err,
    run: err,
    raw: err,
  };
  return {
    prepare: () => stmt,
    batch: err,
    exec: err,
    dump: err,
  } as unknown as D1Database;
}

describe("Site history API & Free/Pro entitlement gating", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetDataVersionCacheForTests();
    invalidatePriceShieldCache();
  });

  async function buildEnv(db: D1Database) {
    const freeToken = "a".repeat(64);
    const adminToken = "b".repeat(64);
    const freeHash = await sha256Hex(freeToken);
    const adminHash = await sha256Hex(adminToken);
    const future = new Date(Date.now() + 3600_000).toISOString();

    const kv = createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify({
        ...DEFAULT_PRICE_SHIELD_POLICY,
        marketFloorEnabled: true,
        blacklistDomains: ["ultra-low.example"],
      }),
      [`${SUBSCRIPTION_USER_PREFIX}pro@example.com`]: JSON.stringify({
        username: "pro@example.com",
        plan: "pro",
        status: "active",
        activatedAt: "2026-12-01T00:00:00.000Z",
        expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
        source: "code",
      }),
      [`u:free@example.com`]: JSON.stringify({
        username: "free@example.com",
        display_name: "Free User",
        auth_salt: "a",
        auth_hash: "b",
        vault_salt: "c",
        vault_cipher: null,
        vault_iv: null,
        vault_version: 1,
        site_count: 0,
        created_at: "2026-11-01T00:00:00Z",
        updated_at: "2026-11-01T00:00:00Z",
      }),
      [`s:${freeHash}`]: JSON.stringify({ username: "free@example.com", expires_at: future }),
      [`s:${adminHash}`]: JSON.stringify({ username: "pro@example.com", expires_at: future }),
    });

    const env: Env = {
      DB: db,
      AUTH_KV: kv,
      ASSETS: makeSnapshotAssets(),
      SHIELD_SECRET: "test-history-shield-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
      ADMIN_SECRET: "test-admin-secret-history",
    };

    return { env, freeToken, adminToken };
  }

  async function mintSessionCookie(env: Env): Promise<string> {
    const res = await app.fetch(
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
    expect(res.status).toBe(200);
    return (res.headers.get("set-cookie") || "").split(";")[0]!;
  }

  it("1) serves the full public 90d/30d/20 window to unauthenticated browsers (no hidden*) and 2) returns 403 for blacklisted sites", async () => {
    const { env, freeToken } = await buildEnv(makeRichHistoryDb());
    const cookie = await mintSessionCookie(env);

    // Unauthenticated browser with valid rp_s cookie -> 200 OK with the same full public window as every tier
    const unauthRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-relay.example/history", {
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
        },
      }),
      env,
    );
    expect(unauthRes.status).toBe(200);
    expect(unauthRes.headers.get("cache-control")).toBe("private, no-store");
    const unauthJson = (await unauthRes.json()) as {
      ok: boolean;
      domain: string;
      siteToken: string;
      priceSeries: Array<{ modelSlug: string; points: Array<{ day: string; price: number }> }>;
      healthSeries: Array<{ day: string }>;
      verifications: Array<{ verifiedAt: string }>;
      entitlement: {
        tier: string;
        isSubscriber: boolean;
        priceDaysLimit: number;
        healthDaysLimit: number;
        verifLimit: number;
        hiddenPricePoints: number;
        hiddenHealthDays: number;
        hiddenVerifications: number;
      };
    };
    expect(unauthJson.ok).toBe(true);
    expect(unauthJson.domain).toContain("*");
    expect(unauthJson.siteToken).toMatch(/^rp_/);
    expect(unauthJson.priceSeries).toHaveLength(2);
    expect(unauthJson.priceSeries[0]!.points).toHaveLength(90);
    expect(unauthJson.priceSeries[1]!.points).toHaveLength(90);
    expect(unauthJson.priceSeries[0]!.points[89]!.day).toBe("2026-12-09");
    expect(unauthJson.healthSeries).toHaveLength(30);
    expect(unauthJson.healthSeries[0]!.day).toBe("2026-11-10");
    expect(unauthJson.healthSeries[29]!.day).toBe("2026-12-09");
    expect(unauthJson.verifications).toHaveLength(5);
    expect(unauthJson.entitlement).toEqual({
      tier: "anon",
      isSubscriber: false,
      priceDaysLimit: 90,
      healthDaysLimit: 30,
      verifLimit: 20,
      hiddenPricePoints: 0,
      hiddenHealthDays: 0,
      hiddenVerifications: 0,
    });

    // Blacklisted site -> 403 price_shielded (both anon & logged-in, domain & siteToken)
    const ultraToken = await encodeSiteToken("ultra-low.example", env);
    const headerVariants: Array<Record<string, string>> = [{}, { "X-RP-Auth": freeToken }];
    for (const target of ["ultra-low.example", ultraToken]) {
      for (const extraHeaders of headerVariants) {
        const shieldedRes = await app.fetch(
          new Request(`https://agentied.work/api/v1/sites/${encodeURIComponent(target)}/history`, {
            headers: {
              "User-Agent": BROWSER_UA,
              Cookie: cookie,
              "Sec-Fetch-Site": "same-origin",
              ...extraHeaders,
            },
          }),
          env,
        );
        expect(shieldedRes.status).toBe(403);
        const shieldedJson = (await shieldedRes.json()) as { ok: boolean; code: string };
        expect(shieldedJson.ok).toBe(false);
        expect(shieldedJson.code).toBe("price_shielded");
      }
    }
  });

  it("3) enforces private no-store cache headers, 4) gives logged-in Free users the same full 90d/30d/20 window, and 5) still reports real Pro identity (KV subscription + activation code)", async () => {
    const { env, freeToken, adminToken } = await buildEnv(makeRichHistoryDb());
    const cookie = await mintSessionCookie(env);
    const url = "https://agentied.work/api/v1/sites/healthy-relay.example/history";

    // Request as Pro (legacy KV subscription record) user FIRST to verify no edge cache leakage to subsequent Free user
    const proWhiteRes = await app.fetch(
      new Request(url, {
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": adminToken,
        },
      }),
      env,
    );
    expect(proWhiteRes.status).toBe(200);
    expect(proWhiteRes.headers.get("cache-control")).toBe("private, no-store");

    const proWhiteJson = (await proWhiteRes.json()) as {
      ok: boolean;
      priceSeries: Array<{ modelSlug: string; points: Array<{ day: string; price: number }> }>;
      healthSeries: Array<{ day: string; uptimePct: number | null; p50Ms: number | null }>;
      verifications: Array<{ verifiedAt: string; ttftMs: number | null; tps: number | null }>;
      entitlement: {
        tier: string;
        isSubscriber: boolean;
        priceDaysLimit: number;
        healthDaysLimit: number;
        verifLimit: number;
        hiddenPricePoints: number;
        hiddenHealthDays: number;
        hiddenVerifications: number;
      };
    };

    expect(proWhiteJson.ok).toBe(true);
    expect(proWhiteJson.priceSeries).toHaveLength(2);
    expect(proWhiteJson.priceSeries[0]!.points).toHaveLength(90);
    expect(proWhiteJson.priceSeries[1]!.points).toHaveLength(90);
    expect(proWhiteJson.healthSeries).toHaveLength(30);
    expect(proWhiteJson.healthSeries[0]!.day).toBe("2026-11-10");
    expect(proWhiteJson.healthSeries[29]!.day).toBe("2026-12-09");
    expect(proWhiteJson.verifications).toHaveLength(5);
    expect(proWhiteJson.verifications[0]!.verifiedAt).toBe("2026-12-09T10:00:00Z");
    expect(proWhiteJson.entitlement).toEqual({
      tier: "pro",
      isSubscriber: true,
      priceDaysLimit: 90,
      healthDaysLimit: 30,
      verifLimit: 20,
      hiddenPricePoints: 0,
      hiddenHealthDays: 0,
      hiddenVerifications: 0,
    });

    // Request immediately as Free user on the exact same URL -> identical full window, real tier preserved
    const freeRes = await app.fetch(
      new Request(url, {
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": freeToken,
        },
      }),
      env,
    );
    expect(freeRes.status).toBe(200);
    expect(freeRes.headers.get("cache-control")).toBe("private, no-store");

    const freeJson = (await freeRes.json()) as typeof proWhiteJson;
    expect(freeJson.ok).toBe(true);
    expect(freeJson.priceSeries).toHaveLength(2);
    expect(freeJson.priceSeries[0]!.points).toHaveLength(90);
    expect(freeJson.priceSeries[0]!.points[89]!.day).toBe("2026-12-09");
    expect(freeJson.priceSeries[1]!.points).toHaveLength(90);
    expect(freeJson.healthSeries).toHaveLength(30);
    expect(freeJson.healthSeries[0]!.day).toBe("2026-11-10");
    expect(freeJson.healthSeries[29]!.day).toBe("2026-12-09");
    expect(freeJson.verifications).toHaveLength(5);
    expect(freeJson.verifications[0]!.verifiedAt).toBe("2026-12-09T10:00:00Z");
    expect(freeJson.entitlement).toEqual({
      tier: "free",
      isSubscriber: false,
      priceDaysLimit: 90,
      healthDaysLimit: 30,
      verifLimit: 20,
      hiddenPricePoints: 0,
      hiddenHealthDays: 0,
      hiddenVerifications: 0,
    });

    // Redeem Pro activation code for the former Free user -> immediately unlocks full 90d/30d/all verifs
    const mintRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/activation-codes", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-admin-secret-history",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ durationDays: 30, count: 1, note: "Pro test" }),
      }),
      env,
    );
    expect(mintRes.status).toBe(201);
    const mintJson = (await mintRes.json()) as { created: Array<{ code: string }> };
    const proCode = mintJson.created[0]!.code;

    const redeemRes = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/redeem-code", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${freeToken}`,
          "Content-Type": "application/json",
          "CF-Connecting-IP": "8.8.8.8",
        },
        body: JSON.stringify({ code: proCode }),
      }),
      env,
    );
    expect(redeemRes.status).toBe(200);

    const proCodeRes = await app.fetch(
      new Request(url, {
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": freeToken,
        },
      }),
      env,
    );
    expect(proCodeRes.status).toBe(200);
    expect(proCodeRes.headers.get("cache-control")).toBe("private, no-store");
    const proCodeJson = (await proCodeRes.json()) as typeof proWhiteJson;
    expect(proCodeJson.priceSeries[0]!.points).toHaveLength(90);
    expect(proCodeJson.healthSeries).toHaveLength(30);
    expect(proCodeJson.verifications).toHaveLength(5);
    expect(proCodeJson.entitlement.tier).toBe("pro");
    expect(proCodeJson.entitlement.isSubscriber).toBe(true);
    expect(proCodeJson.entitlement.hiddenPricePoints).toBe(0);
    expect(proCodeJson.entitlement.hiddenHealthDays).toBe(0);
    expect(proCodeJson.entitlement.hiddenVerifications).toBe(0);
  });

  it("6) gracefully falls back to snapshot hbStrip + core.verifications on D1 quota errors with identical Anon/Free/Pro windows", async () => {
    const { env, freeToken, adminToken } = await buildEnv(makeQuotaExceededDb());
    const cookie = await mintSessionCookie(env);
    const url = "https://agentied.work/api/v1/sites/healthy-relay.example/history";

    // Unauthenticated browser on D1 quota fallback -> full 30 health days + all 4 snapshot verifications
    const anonSnapRes = await app.fetch(
      new Request(url, {
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
        },
      }),
      env,
    );
    expect(anonSnapRes.status).toBe(200);
    expect(anonSnapRes.headers.get("cache-control")).toBe("private, no-store");
    const anonSnapJson = (await anonSnapRes.json()) as {
      ok: boolean;
      healthSeries: Array<{ day: string; uptimePct: number | null; p50Ms: number | null }>;
      verifications: Array<{ verifiedAt: string; modelSlug: string; tps: number | null }>;
      entitlement: {
        tier: string;
        isSubscriber: boolean;
        priceDaysLimit: number;
        healthDaysLimit: number;
        verifLimit: number;
        hiddenHealthDays: number;
        hiddenVerifications: number;
        hiddenPricePoints: number;
      };
    };
    expect(anonSnapJson.ok).toBe(true);
    expect(anonSnapJson.healthSeries).toHaveLength(30);
    expect(anonSnapJson.healthSeries[29]).toMatchObject({
      day: "2026-12-09",
      uptimePct: 100,
      p50Ms: 420,
    });
    expect(anonSnapJson.verifications).toHaveLength(4);
    expect(anonSnapJson.verifications[0]!.verifiedAt).toBe("2026-12-09T08:00:00Z");
    expect(anonSnapJson.entitlement).toMatchObject({
      tier: "anon",
      isSubscriber: false,
      priceDaysLimit: 90,
      healthDaysLimit: 30,
      verifLimit: 20,
      hiddenHealthDays: 0,
      hiddenVerifications: 0,
      hiddenPricePoints: 0,
    });

    // Logged-in Free user on D1 quota fallback -> same full window
    const freeSnapRes = await app.fetch(
      new Request(url, {
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": freeToken,
        },
      }),
      env,
    );
    expect(freeSnapRes.status).toBe(200);
    expect(freeSnapRes.headers.get("cache-control")).toBe("private, no-store");

    const freeSnapJson = (await freeSnapRes.json()) as typeof anonSnapJson;
    expect(freeSnapJson.ok).toBe(true);
    expect(freeSnapJson.healthSeries).toHaveLength(30);
    expect(freeSnapJson.healthSeries[29]).toMatchObject({
      day: "2026-12-09",
      uptimePct: 100,
      p50Ms: 420,
    });
    expect(freeSnapJson.verifications).toHaveLength(4);
    expect(freeSnapJson.verifications[0]!.verifiedAt).toBe("2026-12-09T08:00:00Z");
    expect(freeSnapJson.entitlement).toMatchObject({
      tier: "free",
      isSubscriber: false,
      priceDaysLimit: 90,
      healthDaysLimit: 30,
      verifLimit: 20,
      hiddenHealthDays: 0,
      hiddenVerifications: 0,
      hiddenPricePoints: 0,
    });

    // Pro user on D1 quota fallback -> full 30-day hbStrip healthSeries + all 4 snapshot verifications
    const proSnapRes = await app.fetch(
      new Request(url, {
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": adminToken,
        },
      }),
      env,
    );
    expect(proSnapRes.status).toBe(200);
    expect(proSnapRes.headers.get("cache-control")).toBe("private, no-store");

    const proSnapJson = (await proSnapRes.json()) as typeof freeSnapJson;
    expect(proSnapJson.ok).toBe(true);
    expect(proSnapJson.healthSeries).toHaveLength(30);
    // Tail of healthyHb is `...sxo` -> index 27='s' (95%, p90Ms 780), index 28='x' (0%, null), index 29='o' (100%, 420ms)
    expect(proSnapJson.healthSeries[27]).toMatchObject({ uptimePct: 95, p50Ms: 780 });
    expect(proSnapJson.healthSeries[28]).toMatchObject({ uptimePct: 0, p50Ms: null });
    expect(proSnapJson.healthSeries[29]).toMatchObject({ day: "2026-12-09", uptimePct: 100, p50Ms: 420 });
    expect(proSnapJson.verifications).toHaveLength(4);
    expect(proSnapJson.verifications[0]!.verifiedAt).toBe("2026-12-09T08:00:00Z");
    expect(proSnapJson.verifications[3]!.verifiedAt).toBe("2026-12-06T08:00:00Z");
    expect(proSnapJson.entitlement).toMatchObject({
      tier: "pro",
      isSubscriber: true,
      hiddenHealthDays: 0,
      hiddenVerifications: 0,
      hiddenPricePoints: 0,
    });
  });

  it("4) /live-price-check enforces auth, blocks unknown/private hosts, reconciles untouched 7.3 + quota x100 display, and caches 60s", async () => {
    const { env, freeToken } = await buildEnv(makeQuotaExceededDb());
    const cookie = await mintSessionCookie(env);

    // 401 unauthenticated
    const unauthRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-relay.example/live-price-check", {
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
        },
      }),
      env,
    );
    expect(unauthRes.status).toBe(401);

    // 400 private host SSRF guard
    const ssrfRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/127.0.0.1/live-price-check", {
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie,
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Auth": freeToken,
        },
      }),
      env,
    );
    expect(ssrfRes.status).toBe(400);

    // Mock upstream VSLLM-like response (price=7.3 untouched default + CUSTOM ¥ + fx=1 + model_plaza_quota_display=true)
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchCalls++;
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/status")) {
        return new Response(
          JSON.stringify({
            data: {
              price: 7.3,
              usd_exchange_rate: 1,
              quota_display_type: "CUSTOM",
              custom_currency_symbol: "¥",
              custom_currency_exchange_rate: 1,
              model_plaza_quota_display: true,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          group_ratio: { default: 2 },
          data: [
            {
              model_name: "gemini-4-carbon",
              quota_type: 1,
              model_price: 0.001,
              enable_groups: ["default"],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const liveRes = await app.fetch(
        new Request("https://agentied.work/api/v1/sites/healthy-relay.example/live-price-check", {
          headers: {
            "User-Agent": BROWSER_UA,
            Cookie: cookie,
            "Sec-Fetch-Site": "same-origin",
            "X-RP-Auth": freeToken,
          },
        }),
        env,
      );
      expect(liveRes.status).toBe(200);
      expect(liveRes.headers.get("cache-control")).toBe("private, no-store");
      const json = (await liveRes.json()) as {
        ok: boolean;
        cached: boolean;
        reachable: boolean;
        wafBlocked: boolean;
        live: {
          declaredPrice: number | null;
          effectiveTopupPrice: number | null;
          topupAdjustedFrom73: boolean;
          modelPlazaQuotaDisplay: boolean;
          samples: Array<{ model: string; callCny: number | null; quotaDisplayText: string | null }>;
        };
      };
      expect(json.ok).toBe(true);
      expect(json.cached).toBe(false);
      expect(json.reachable).toBe(true);
      expect(json.wafBlocked).toBe(false);
      expect(json.live.declaredPrice).toBe(7.3);
      expect(json.live.effectiveTopupPrice).toBe(1);
      expect(json.live.topupAdjustedFrom73).toBe(true);
      expect(json.live.modelPlazaQuotaDisplay).toBe(true);
      expect(json.live.samples[0]).toMatchObject({
        model: "gemini-4-carbon",
        callCny: 0.002,
        quotaDisplayText: "0.2 配额/次",
      });
      expect(fetchCalls).toBe(2);

      // Second call within 60s hits KV cache (zero extra upstream fetches!)
      const cachedRes = await app.fetch(
        new Request("https://agentied.work/api/v1/sites/healthy-relay.example/live-price-check", {
          headers: {
            "User-Agent": BROWSER_UA,
            Cookie: cookie,
            "Sec-Fetch-Site": "same-origin",
            "X-RP-Auth": freeToken,
          },
        }),
        env,
      );
      expect(cachedRes.status).toBe(200);
      const cachedJson = (await cachedRes.json()) as { cached: boolean };
      expect(cachedJson.cached).toBe(true);
      expect(fetchCalls).toBe(2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
