import { PRICE_ZONE_META } from "@relay/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import app from "./index.js";
import type { Env } from "./env.js";
import {
  GOVERNANCE_LOG_KV_KEY,
  applyAffiliateToUrl,
  invalidatePartnerCache,
  type PartnerEntry,
} from "./lib/partners.js";
import { invalidatePriceShieldCache } from "./lib/price-shield.js";
import { encodeGoTicket } from "./lib/shield.js";
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";

function createTrackedMemoryKv(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  let putCount = 0;
  let deleteCount = 0;

  const kv = {
    async get(key: string, type?: string) {
      const val = store.get(key) ?? null;
      if (val === null) return null;
      if (type === "json") return JSON.parse(val);
      return val;
    },
    async put(key: string, value: string) {
      putCount++;
      store.set(key, String(value));
    },
    async delete(key: string) {
      deleteCount++;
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

  return {
    kv,
    store,
    getPutCount: () => putCount,
    getDeleteCount: () => deleteCount,
    resetCounts: () => {
      putCount = 0;
      deleteCount = 0;
    },
  };
}

function makeDummyDb(): D1Database {
  const err = new Error("D1_ERROR: DB should not be read in snapshot/KV path");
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
    async batch() {
      throw err;
    },
  } as unknown as D1Database;
}

function makeStationTuple(opts: {
  domain: string;
  name: string;
  isFlagged?: boolean;
  flagReason?: string | null;
  uptime30d?: number | null;
  offPct?: number | null;
  claudeMon?: number | null;
  dsMon?: number | null;
  gptMon?: number | null;
}) {
  const flags = (opts.isFlagged ? 1 : 0) | 16;
  return [
    opts.domain, // 0
    opts.name, // 1
    opts.isFlagged ? "D" : "A", // 2 grade
    opts.isFlagged ? 40 : 90, // 3 score
    1, // 4 stage
    "active", // 5 status
    flags, // 6 flags bitmask
    opts.flagReason ?? null, // 7 flagReason
    opts.uptime30d ?? 99.6, // 8 uptime30d
    500, // 9 medianMs
    850, // 10 p90Ms
    "111111111111111111111111111111", // 11 hbStrip
    50000, // 12 trafficRank
    400, // 13 domainAgeDays
    92, // 14 stabilityScore
    opts.offPct ?? 45, // 15 offPct
    55, // 16 cheaperPct
    1.0, // 17 topupPrice
    "L2+", // 18 verifLevel
    60, // 19 verifTps
    380, // 20 verifTtftMs
    0.8, // 21 verifCacheRate
    100, // 22 modelCount
    4, // 23 groupCount
    80, // 24 cacheCoverage
    opts.claudeMon ?? 14.0, // 25 claudeMon
    2.5, // 26 claudeIn
    12.5, // 27 claudeOut
    opts.gptMon ?? 5.0, // 28 gptMon
    1.2, // 29 gptIn
    6.0, // 30 gptOut
    opts.dsMon ?? 2.4, // 31 dsMon
    0.3, // 32 dsIn
    1.2, // 33 dsOut
    "80,80,80,80,80,80,80", // 34 dimsCompact
    "2026-12-09T00:00:00Z", // 35 fetchedAt
    "2026-12-09T00:00:00Z", // 36 updatedAt
    null, // 37 brandCluster
    0, // 38 reviewCount
    null, // 39 reviewAvg
    `https://${opts.domain}`, // 40 serverAddress
    null, // 41 topupNote
  ];
}

function makeSnapshotAssets(): Fetcher {
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "test-partners-v1",
      updatedAt: "2026-12-09T00:00:00Z",
      corpus: {
        totalIndexed: 4,
        activeGateways: 4,
        pricedStations: 4,
        totalModels: 3,
        verifiedStations: 3,
        flaggedStations: 1,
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
          medianMonthlyCny: 12.96,
        },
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
          slug: "gpt-6.1-sol",
          canonical: "gpt-6.1-sol",
          displayName: "GPT-6.1 Sol",
          family: "gpt",
          stationCount: 4,
          officialInCny: 10,
          officialOutCny: 40,
          officialCacheCny: 1,
          medianMonthlyCny: 5.5,
        },
      ],
      families: [
        { id: "claude", count: 1 },
        { id: "deepseek", count: 1 },
        { id: "gpt", count: 1 },
      ],
      adSlots: [],
      changes: [],
      verifications: {},
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        makeStationTuple({
          domain: "flagged.example",
          name: '<script>alert("xss")</script> Flagged Relay',
          isFlagged: true,
          flagReason: '实测异常 <img src=x onerror="alert(1)">',
          uptime30d: 78.5,
          offPct: 40,
          claudeMon: 14.0,
          dsMon: 2.5,
          gptMon: 5.0,
        }),
        makeStationTuple({
          domain: "ultralow.example",
          name: "UltraLow Relay",
          isFlagged: false,
          uptime30d: 91.2,
          offPct: 22,
          claudeMon: 1.5, // 1.5 / 12.96 = 11.6% < 30% -> extreme-low-risk
          dsMon: 2.5,
          gptMon: 5.0,
        }),
        makeStationTuple({
          domain: "tinyoff.example",
          name: "TinyOff Relay",
          isFlagged: false,
          uptime30d: 96.0,
          offPct: 3.2, // < 5% -> extreme-low-risk
          claudeMon: null,
          dsMon: null,
          gptMon: null,
        }),
        makeStationTuple({
          domain: "healthy.example",
          name: "Healthy Relay",
          isFlagged: false,
          uptime30d: 99.9,
          offPct: 48,
          claudeMon: 14.5,
          dsMon: 2.6,
          gptMon: 5.2,
        }),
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

function makeEnv(kv: KVNamespace, db: D1Database = makeDummyDb()): Env {
  return {
    DB: db,
    ASSETS: makeSnapshotAssets(),
    AUTH_KV: kv,
    SITE_NAME: "RelayPrice",
    USD_CNY_RATE: "7.2",
    OFFICIAL_PLAN_CNY: "144",
    ADMIN_SECRET: "test-admin-secret-gov",
    SHIELD_SECRET: "test-shield-secret-gov",
    REVIEW_SALT: "test-review-salt-gov",
    SITE_ORIGIN: "https://agentied.work",
  };
}

function makePartner(overrides: Partial<PartnerEntry>): PartnerEntry {
  return {
    domain: "partner.example",
    tier: "affiliate",
    affiliateEnabled: true,
    affiliateParamName: "aff",
    affiliateCode: "rp2026",
    affiliateUrl: "",
    supportsInvoice: false,
    supportsContract: false,
    supportsSla: false,
    note: "",
    updatedAt: "2026-12-09T00:00:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  invalidatePartnerCache();
  invalidatePriceShieldCache();
  resetSnapshotCacheForTests();
});

describe("applyAffiliateToUrl host-locked affiliate injection", () => {
  it("appends ?aff=code and &aff=code while preserving existing path and query", () => {
    const partner = makePartner({ domain: "partner.example", affiliateParamName: "aff", affiliateCode: "rp_code" });

    const r1 = applyAffiliateToUrl("https://partner.example/register", "partner.example", partner);
    expect(r1).toEqual({
      url: "https://partner.example/register?aff=rp_code",
      affiliateApplied: true,
    });

    const r2 = applyAffiliateToUrl("https://partner.example/token?tab=keys", "partner.example", partner);
    expect(r2).toEqual({
      url: "https://partner.example/token?tab=keys&aff=rp_code",
      affiliateApplied: true,
    });

    // Does not overwrite existing affiliate param
    const r3 = applyAffiliateToUrl("https://partner.example/register?aff=existing", "partner.example", partner);
    expect(r3).toEqual({
      url: "https://partner.example/register?aff=existing",
      affiliateApplied: true,
    });
  });

  it("rejects cross-domain affiliateUrl to block SSRF and open redirects", () => {
    const evilNoCode = makePartner({
      domain: "partner.example",
      affiliateCode: "",
      affiliateUrl: "https://evil.attacker.com/phish?aff=1",
    });
    expect(applyAffiliateToUrl("https://partner.example/register", "partner.example", evilNoCode)).toEqual({
      url: "https://partner.example/register",
      affiliateApplied: false,
    });

    // Suffix-spoofing domain must also be rejected
    const spoofedSuffix = makePartner({
      domain: "partner.example",
      affiliateCode: "",
      affiliateUrl: "https://partner.example.evil.com/phish",
    });
    expect(applyAffiliateToUrl("https://partner.example/register", "partner.example", spoofedSuffix)).toEqual({
      url: "https://partner.example/register",
      affiliateApplied: false,
    });

    // When cross-domain affiliateUrl is rejected but affiliateCode is valid, safely falls back to target domain + code
    const evilWithCode = makePartner({
      domain: "partner.example",
      affiliateCode: "safe99",
      affiliateUrl: "https://evil.attacker.com/redirect",
    });
    expect(applyAffiliateToUrl("https://partner.example/register", "partner.example", evilWithCode)).toEqual({
      url: "https://partner.example/register?aff=safe99",
      affiliateApplied: true,
    });

    // Same-host subdomain affiliateUrl is accepted
    const sameSubdomain = makePartner({
      domain: "partner.example",
      affiliateCode: "",
      affiliateUrl: "https://console.partner.example/join?ref=rp",
    });
    expect(applyAffiliateToUrl("https://partner.example/register", "partner.example", sameSubdomain)).toEqual({
      url: "https://console.partner.example/join?ref=rp",
      affiliateApplied: true,
    });
  });
});

describe("GET /go/:ticket risk confirmation interstitial & affiliate redirect", () => {
  const browserUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36";

  it("renders HTML risk confirmation page for flagged domain without ?confirm=1 and redirects 302 with ?aff= when ?confirm=1 is passed", async () => {
    const tracked = createTrackedMemoryKv();
    const env = makeEnv(tracked.kv);

    // Register affiliate config for flagged.example via admin API first
    const putPartner = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/partners/flagged.example", {
        method: "PUT",
        headers: {
          Authorization: "Bearer test-admin-secret-gov",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tier: "affiliate",
          affiliateEnabled: true,
          affiliateParamName: "aff",
          affiliateCode: "rp_flag_42",
          note: "测试返佣参数",
        }),
      }),
      env,
    );
    expect(putPartner.status).toBe(200);
    tracked.resetCounts();

    const ticket = await encodeGoTicket("flagged.example", "/register", "203.0.113", env, 300);

    // 1. Without ?confirm=1 -> HTTP 200 HTML risk confirmation page (XSS-escaped)
    const warnRes = await app.fetch(
      new Request(`https://agentied.work/go/${ticket}`, {
        headers: { "User-Agent": browserUa, "CF-Connecting-IP": "203.0.113.42" },
      }),
      env,
    );
    expect(warnRes.status).toBe(200);
    expect(warnRes.headers.get("content-type")).toContain("text/html");
    expect(warnRes.headers.get("cache-control")).toBe("no-store");
    expect(warnRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(warnRes.headers.get("referrer-policy")).toBe("no-referrer");

    const html = await warnRes.text();
    expect(html).toContain("返回查看生产稳态对照 →");
    expect(html).toContain('href="/?scene=production"');
    expect(html).toContain("我已知晓风险，仍继续前往 flagged.example");
    expect(html).toContain(`/go/${encodeURIComponent(ticket)}?confirm=1`);
    // XSS payload must be escaped
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain('<img src=x onerror=');
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(tracked.getPutCount()).toBe(0);

    // 2. With ?confirm=1 -> HTTP 302 with ?aff=rp_flag_42, structured JSON log (no plaintext IP), 0 KV writes
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const goRes = await app.fetch(
        new Request(`https://agentied.work/go/${ticket}?confirm=1`, {
          headers: { "User-Agent": browserUa, "CF-Connecting-IP": "203.0.113.42" },
        }),
        env,
      );
      expect(goRes.status).toBe(302);
      expect(goRes.headers.get("location")).toBe("https://flagged.example/register?aff=rp_flag_42");
      expect(goRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(goRes.headers.get("cache-control")).toBe("no-store");
      expect(goRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(tracked.getPutCount()).toBe(0);

      const outboundLog = logSpy.mock.calls
        .map((args) => String(args[0] ?? ""))
        .find((line) => line.includes('"event":"go_outbound"'));
      expect(outboundLog).toBeTruthy();
      expect(outboundLog).not.toContain("203.0.113.42");
      const parsed = JSON.parse(outboundLog!) as {
        event: string;
        domain: string;
        path: string;
        affiliateApplied: boolean;
        riskConfirmed: boolean;
        ipHash: string;
      };
      expect(parsed.event).toBe("go_outbound");
      expect(parsed.domain).toBe("flagged.example");
      expect(parsed.path).toBe("/register");
      expect(parsed.affiliateApplied).toBe(true);
      expect(parsed.riskConfirmed).toBe(true);
      expect(typeof parsed.ipHash).toBe("string");
      expect(parsed.ipHash.length).toBeGreaterThan(8);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("shows confirmation page for extreme-low-risk (<30% median & offPct<5) and redirects directly for healthy stations", async () => {
    const tracked = createTrackedMemoryKv();
    const env = makeEnv(tracked.kv);

    const ultraTicket = await encodeGoTicket("ultralow.example", "", "198.51.100", env, 300);
    const ultraRes = await app.fetch(
      new Request(`https://agentied.work/go/${ultraTicket}`, {
        headers: { "User-Agent": browserUa, "CF-Connecting-IP": "198.51.100.9" },
      }),
      env,
    );
    expect(ultraRes.status).toBe(200);
    const ultraHtml = await ultraRes.text();
    expect(ultraHtml).toContain("极低价风险带");
    expect(ultraHtml).toContain("我已知晓风险，仍继续前往 ultralow.example");

    const tinyOffTicket = await encodeGoTicket("tinyoff.example", "", "198.51.100", env, 300);
    const tinyOffRes = await app.fetch(
      new Request(`https://agentied.work/go/${tinyOffTicket}`, {
        headers: { "User-Agent": browserUa, "CF-Connecting-IP": "198.51.100.9" },
      }),
      env,
    );
    expect(tinyOffRes.status).toBe(200);
    expect(await tinyOffRes.text()).toContain("3.2%");

    const healthyTicket = await encodeGoTicket("healthy.example", "/token", "198.51.100", env, 300);
    const healthyRes = await app.fetch(
      new Request(`https://agentied.work/go/${healthyTicket}`, {
        headers: { "User-Agent": browserUa, "CF-Connecting-IP": "198.51.100.9" },
      }),
      env,
    );
    expect(healthyRes.status).toBe(302);
    expect(healthyRes.headers.get("location")).toBe("https://healthy.example/token");
    expect(tracked.getPutCount()).toBe(0);
  });
});

describe("Public governance transparency & admin partner/governance-log routes", () => {
  it("serves GET /api/v1/governance/public without auth and strips actor emails", async () => {
    const seededLogs = [
      {
        id: "gov_seed_1",
        action: "flag",
        targetDomain: "risky.example",
        reason: "实测存在模型替换异常",
        notifiedTarget: true,
        actor: "admin@agentied.work",
        createdAt: "2026-12-09T12:00:00.000Z",
      },
    ];
    const tracked = createTrackedMemoryKv({
      [GOVERNANCE_LOG_KV_KEY]: JSON.stringify(seededLogs),
    });
    const env = makeEnv(tracked.kv);

    // Seed one certified partner and one affiliate partner
    const p1 = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/partners/cert-relay.example", {
        method: "PUT",
        headers: {
          Authorization: "Bearer test-admin-secret-gov",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tier: "certified",
          affiliateEnabled: true,
          affiliateCode: "cert1",
          supportsInvoice: true,
          supportsContract: true,
          supportsSla: true,
          note: "完成企业开票资质核验",
          notifiedTarget: true,
        }),
      }),
      env,
    );
    expect(p1.status).toBe(200);

    // Public governance endpoint requires NO auth or session cookie
    const pubRes = await app.fetch(new Request("https://agentied.work/api/v1/governance/public"), env);
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get("cache-control")).toBe("public, max-age=60");

    const data = (await pubRes.json()) as {
      ok: boolean;
      updatedAt: string;
      redlinesCount: number;
      algorithm: {
        weights: { stability: number; latency: number; price: number; trust: number; feature: number };
        extremeLowCapRatio: number;
        extremeLowRiskMultiplier: number;
        selfOperatedBoost: number;
      };
      priceZones: typeof PRICE_ZONE_META;
      policySummary: {
        enabled: boolean;
        mode: string;
        benchmarkEnabled: boolean;
        marketFloorEnabled: boolean;
        blacklistCount: number;
      };
      partnerStats: {
        certifiedCount: number;
        affiliateCount: number;
        selfOperatedDomains: string[];
      };
      logs: Array<{
        id: string;
        action: string;
        targetDomain: string;
        reason: string;
        notifiedTarget: boolean;
        actor: string;
        createdAt: string;
      }>;
    };

    expect(data.ok).toBe(true);
    expect(data.redlinesCount).toBe(5);
    expect(data.algorithm).toEqual({
      weights: { stability: 0.35, latency: 0.20, price: 0.20, trust: 0.15, feature: 0.10 },
      extremeLowCapRatio: 0.15,
      extremeLowRiskMultiplier: 0.90,
      selfOperatedBoost: 0,
    });
    expect(data.priceZones).toEqual(PRICE_ZONE_META);
    expect(data.partnerStats).toEqual({
      certifiedCount: 1,
      affiliateCount: 1,
      selfOperatedDomains: ["agentied.top", "api.odys.work"],
    });
    expect(typeof data.policySummary.enabled).toBe("boolean");
    expect(typeof data.policySummary.blacklistCount).toBe("number");
    expect(data.logs.length).toBeGreaterThanOrEqual(2);
    // Every public log entry must sanitize actor email to "RelayPrice 治理团队"
    for (const log of data.logs) {
      expect(log.actor).toBe("RelayPrice 治理团队");
      expect(log.actor).not.toContain("@");
    }
  });

  it("supports admin partner CRUD + auto governance log + manual governance log validation + policy/flag hooks", async () => {
    const tracked = createTrackedMemoryKv();
    const env = makeEnv(tracked.kv);
    const authHeaders = {
      Authorization: "Bearer test-admin-secret-gov",
      "Content-Type": "application/json",
    };

    // Unauthenticated rejected
    expect((await app.fetch(new Request("https://agentied.work/api/v1/admin/partners"), env)).status).toBe(401);
    expect((await app.fetch(new Request("https://agentied.work/api/v1/admin/governance-log"), env)).status).toBe(401);

    // PUT /admin/partners/:domain creates certified partner + auto-appends partner_certified governance log
    const putRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/partners/partner-one.example", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          tier: "certified",
          affiliateEnabled: true,
          affiliateParamName: "ref",
          affiliateCode: "rp888",
          supportsInvoice: true,
          note: "通过企业资质认证",
          notifiedTarget: true,
        }),
      }),
      env,
    );
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { ok: boolean; item: PartnerEntry };
    expect(putJson.ok).toBe(true);
    expect(putJson.item.domain).toBe("partner-one.example");
    expect(putJson.item.tier).toBe("certified");
    expect(putJson.item.affiliateParamName).toBe("ref");
    expect(putJson.item.affiliateCode).toBe("rp888");
    expect(putJson.item.supportsInvoice).toBe(true);

    // GET /admin/partners returns created partner
    const listPartners = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/partners", {
        headers: { Authorization: "Bearer test-admin-secret-gov" },
      }),
      env,
    );
    expect(listPartners.status).toBe(200);
    const listPartnersJson = (await listPartners.json()) as { ok: boolean; items: PartnerEntry[] };
    expect(listPartnersJson.items.map((p) => p.domain)).toContain("partner-one.example");

    // GET /admin/governance-log contains the auto-appended partner_certified entry
    const logsRes1 = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/governance-log", {
        headers: { Authorization: "Bearer test-admin-secret-gov" },
      }),
      env,
    );
    expect(logsRes1.status).toBe(200);
    const logsJson1 = (await logsRes1.json()) as {
      ok: boolean;
      items: Array<{ action: string; targetDomain: string; reason: string; notifiedTarget: boolean }>;
    };
    expect(logsJson1.items[0]).toMatchObject({
      action: "partner_certified",
      targetDomain: "partner-one.example",
      reason: "通过企业资质认证",
      notifiedTarget: true,
    });

    // POST /admin/governance-log validates action & reason
    const badLog = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/governance-log", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ action: "invalid_action", targetDomain: "a.example", reason: "test" }),
      }),
      env,
    );
    expect(badLog.status).toBe(400);

    const goodLog = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/governance-log", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          action: "appeal_resolved",
          targetDomain: "partner-one.example",
          reason: "站长申诉复核通过，恢复常规展示",
          notifiedTarget: true,
        }),
      }),
      env,
    );
    expect(goodLog.status).toBe(201);

    // PUT /admin/price-shield auto-appends policy_change governance log
    const shieldPut = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/price-shield", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ blacklistDomains: ["bad-actor.example"] }),
      }),
      env,
    );
    expect(shieldPut.status).toBe(200);

    // DELETE /admin/partners/:domain deletes partner + appends log
    const delRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/partners/partner-one.example", {
        method: "DELETE",
        headers: { Authorization: "Bearer test-admin-secret-gov" },
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, deleted: true });

    const logsRes2 = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/governance-log?limit=10", {
        headers: { Authorization: "Bearer test-admin-secret-gov" },
      }),
      env,
    );
    const logsJson2 = (await logsRes2.json()) as {
      ok: boolean;
      items: Array<{ action: string; targetDomain: string }>;
    };
    const actions = logsJson2.items.map((l) => l.action);
    expect(actions).toContain("policy_change");
    expect(actions).toContain("appeal_resolved");
    expect(actions).toContain("partner_certified");
    expect(actions).toContain("affiliate_updated");
  });

  it("appends flag/unflag governance log on PATCH /admin/stations/:domain and stays non-fatal without KV", async () => {
    const tracked = createTrackedMemoryKv();
    let currentFlagged = 0;

    const mockDb = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first() {
            if (sql.includes("FROM stations WHERE domain")) {
              return {
                domain: "sample.example",
                status: "active",
                is_flagged: currentFlagged,
                flag_reason: null,
                topup_price: 1.0,
                verif_level: "L2+",
              };
            }
            if (sql.includes("FROM station_governance")) {
              return null;
            }
            return null;
          },
          async all() {
            return { results: [] };
          },
          async run() {
            return { success: true, meta: { changes: 1 } };
          },
        };
      },
      async batch() {
        return [];
      },
    } as unknown as D1Database;

    const envWithKv = makeEnv(tracked.kv, mockDb);
    const flagRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/stations/sample.example", {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-admin-secret-gov",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ isFlagged: true, flagReason: "持续超时预警" }),
      }),
      envWithKv,
    );
    expect(flagRes.status).toBe(200);
    currentFlagged = 1;

    const logsRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/governance-log", {
        headers: { Authorization: "Bearer test-admin-secret-gov" },
      }),
      envWithKv,
    );
    const logsJson = (await logsRes.json()) as {
      items: Array<{ action: string; targetDomain: string; reason: string }>;
    };
    expect(logsJson.items[0]).toMatchObject({
      action: "flag",
      targetDomain: "sample.example",
      reason: "持续超时预警",
    });

    // Without AUTH_KV bound (e.g. unit tests), PATCH must remain 200 OK (non-fatal)
    const envWithoutKv: Env = {
      ...envWithKv,
      AUTH_KV: undefined,
    };
    const unflagRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/stations/sample.example", {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-admin-secret-gov",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ isFlagged: false, adminNote: "复核恢复" }),
      }),
      envWithoutKv,
    );
    expect(unflagRes.status).toBe(200);
  });
});
