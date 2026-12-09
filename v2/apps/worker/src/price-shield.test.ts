import { beforeEach, describe, expect, it } from "vitest";
import app from "./index.js";
import {
  DEFAULT_PRICE_SHIELD_POLICY,
  computeModelFloor,
  evaluateQuoteShield,
  invalidatePriceShieldCache,
  type PriceShieldPolicy,
} from "./lib/price-shield.js";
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
    async list() {
      return { keys: Array.from(store.keys()).map((name) => ({ name })), list_complete: true, cacheStatus: null };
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
      changes: [],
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
});
