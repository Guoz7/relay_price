import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import { decodeEvidenceStationTuple, resetCurationCacheForTests } from "../lib/curation.js";
import { invalidatePartnerCache } from "../lib/partners.js";
import {
  DEFAULT_PRICE_SHIELD_POLICY,
  PRICE_SHIELD_KV_KEY,
  invalidatePriceShieldCache,
} from "../lib/price-shield.js";
import { encodeSiteToken } from "../lib/shield.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";
import {
  DEMAND_INDEX_KEY,
  DEMAND_TICKET_PREFIX,
  ackDemandEnrichQueue,
  computeCompletenessScore,
  enqueueDemandEnrich,
  listDemandEnrichQueue,
} from "../lib/scheduler.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function createCountingQuotaDb(): { db: D1Database; calls: () => number } {
  let count = 0;
  const err = new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.");
  const db = {
    prepare() {
      count++;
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
  return { db, calls: () => count };
}

function createMemoryKv(initial?: Record<string, string>): {
  kv: KVNamespace;
  store: Map<string, string>;
  stats: { gets: number; puts: number; deletes: number };
} {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const stats = { gets: 0, puts: 0, deletes: 0 };
  const kv = {
    async get(key: string, type?: string) {
      stats.gets++;
      const val = store.get(key) ?? null;
      if (val === null) return null;
      if (type === "json") return JSON.parse(val);
      return val;
    },
    async put(key: string, value: string) {
      stats.puts++;
      store.set(key, String(value));
    },
    async delete(key: string) {
      stats.deletes++;
      store.delete(key);
    },
    async list() {
      return { keys: [], list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
  return { kv, store, stats };
}

function makeStationRow(domain: string, name: string, score: number, claudeMon = 18.0) {
  const ts = new Date(Date.now() - 2 * 3_600_000).toISOString();
  return [
    domain, // 0
    name, // 1
    "A", // 2
    score, // 3
    1, // 4
    "active", // 5
    16, // 6
    null, // 7
    99.5, // 8
    600, // 9
    900, // 10
    "oooooooooooo", // 11
    30000, // 12
    365, // 13
    96, // 14
    60, // 15
    75, // 16
    1.0, // 17
    "L2+", // 18
    65, // 19
    420, // 20
    0.85, // 21
    120, // 22
    4, // 23
    80, // 24
    claudeMon, // 25
    2.5, // 26
    12.5, // 27
    12.0, // 28
    1.8, // 29
    9.0, // 30
    3.0, // 31
    0.3, // 32
    1.2, // 33
    "88,88,88,88,88,88,88", // 34
    ts, // 35
    ts, // 36
    null, // 37
    5, // 38
    4.8, // 39
    `https://${domain}`, // 40
    null, // 41
  ];
}

function buildTestAssets(opts?: { includeSloReport?: boolean }): Fetcher {
  const freshIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "demand-sched-test-v1",
      updatedAt: freshIso,
      corpus: {
        totalIndexed: 4,
        activeGateways: 4,
        pricedStations: 4,
        totalModels: 1,
        verifiedStations: 2,
        flaggedStations: 0,
        freeStations: 1,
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
        makeStationRow("rich-alpha.example", "RichAlpha", 92, 18.0),
        makeStationRow("sparse-beta.example", "SparseBeta", 75, 16.0),
        makeStationRow("sparse-gamma.example", "SparseGamma", 70, 15.0),
        makeStationRow("shielded-delta.example", "ShieldedDelta", 65, 0.5),
      ],
    },
    "/_internal_snap/models.json": {
      schema: 1,
      rows: [
        [
          "claude-sonnet-5-5",
          "claude-sonnet-5-5",
          "Claude Sonnet 5.5",
          "claude",
          1,
          20,
          100,
          2,
          4,
          20.0,
          0.5,
          "shielded-delta.example",
          "rich-alpha.example",
        ],
      ],
    },
    "/_internal_snap/market-claude-sonnet-5-5.json": {
      schema: 1,
      slug: "claude-sonnet-5-5",
      rows: [
        [0, "default", 1.0, 0, 0, 15.0, 75.0, 1.5, null, 18.0, 85, 0],
        [1, "default", 1.0, 0, 0, 14.0, 70.0, null, null, 16.0, 86, 0],
        [2, "default", 1.0, 0, 0, 13.0, 65.0, null, null, 15.0, 87, 0],
        [3, "default", 0.1, 0, 0, 0.4, 2.0, null, null, 0.5, 99, 0],
      ],
    },
    "/_internal_snap/evidence-stations.json": {
      schema: 3,
      updatedAt: freshIso,
      trackedModels: ["claude-sonnet-5-5"],
      s: {
        // 6/6 complete (score = 1)
        "rich-alpha.example": [
          1,
          freshIso,
          "OPEN",
          "HTTP 200",
          freshIso,
          "VERIFIED",
          1.0,
          "LOW_ENTRY",
          3,
          ["alipay", "wechat"],
          "FULL",
          "QQ群 · 文档",
          null,
          freshIso,
          null,
          0,
          0,
          "New API",
          "稳定官转站点公告",
          "2026-12-09",
          ["QQ群"],
          [],
        ],
        // 1/6 complete (score = 0.167 < 0.5 -> triggers passive demand!)
        "sparse-beta.example": [
          null,
          freshIso,
          "OPEN",
          "HTTP 200",
          freshIso,
          "CLAIMED",
          null,
          "UNKNOWN",
          0,
          [],
          "NONE",
          null,
          null,
          freshIso,
          null,
          0,
          0,
          "One API",
          null,
          null,
          [],
          [],
        ],
        // 0/6 complete (score = 0 < 0.5)
        "sparse-gamma.example": [null, freshIso],
      },
    },
  };

  if (opts?.includeSloReport) {
    files["/_internal_snap/slo-report.json"] = {
      generatedAt: freshIso,
      sloVersion: "v3",
      overallPass: true,
      metrics: {
        freshness24hPct: 98.4,
        verifiedRatePct: 81.2,
      },
    };
  }

  return {
    fetch: async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
      if (url.pathname in files) {
        return new Response(JSON.stringify(files[url.pathname]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  } as unknown as Fetcher;
}

async function getSessionCookie(env: Env, ip = "203.0.113.10"): Promise<string> {
  const resp = await app.fetch(
    new Request("https://relay-price-v2.pages.dev/api/v1/session/ping", {
      method: "GET",
      headers: {
        "User-Agent": BROWSER_UA,
        Origin: "https://relay-price-v2.pages.dev",
        "CF-Connecting-IP": ip,
      },
    }),
    env,
  );
  const rawCookie = resp.headers.get("set-cookie") || "";
  return rawCookie.split(";")[0] || "";
}

describe("computeCompletenessScore & KV demand scheduler unit behavior", () => {
  it("scores null, partial, and complete EvidenceStationRecord accurately", () => {
    const emptyRes = computeCompletenessScore(null);
    expect(emptyRes.score).toBe(0);
    expect(emptyRes.missingFields).toEqual(["iframe", "rate", "min_topup", "support", "notice"]);

    const fullEv = decodeEvidenceStationTuple([
      10,
      "2026-12-10T00:00:00Z",
      "OPEN",
      "HTTP 200",
      "2026-12-10T00:00:00Z",
      "MULTI_SOURCE",
      1.0,
      "LOW_ENTRY",
      3,
      ["alipay"],
      "BASIC",
      "TG",
      null,
      "2026-12-10T00:00:00Z",
      null,
      0,
      0,
      "New API",
      "公告正文",
      "2026-12-10",
      [],
      [],
    ]);
    const fullRes = computeCompletenessScore(fullEv);
    expect(fullRes.score).toBe(1);
    expect(fullRes.missingFields).toEqual([]);

    // 5/6 checks pass (payMethods empty)
    const missingPayRes = computeCompletenessScore({ ...fullEv, payMethods: [] });
    expect(missingPayRes.score).toBeCloseTo(0.833, 3);
    expect(missingPayRes.missingFields).toEqual(["min_topup"]);

    // 2/6 checks pass (gate1 OPEN + minTopupCny present) -> < 0.5
    const partialRes = computeCompletenessScore({
      ...fullEv,
      rateFlag: "CLAIMED",
      payMethods: [],
      supportGrade: "NONE",
      noticeExcerpt: null,
    });
    expect(partialRes.score).toBeCloseTo(0.333, 3);
    expect(partialRes.missingFields).toEqual(["rate", "min_topup", "support", "notice"]);
  });

  it("handles missing AUTH_KV cleanly without throwing", async () => {
    const env = {} as Env;
    const res = await enqueueDemandEnrich(env, {
      domain: "sparse-beta.example",
      explicit: true,
      fieldsNeeded: ["rate", "notice"],
      requesterHash: "hash-a",
    });
    expect(res.ok).toBe(true);
    expect(res.queued).toBe(false);
    expect(res.reason).toBe("kv_unconfigured");
    expect(await listDemandEnrichQueue(env)).toEqual([]);
    expect(await ackDemandEnrichQueue(env, ["sparse-beta.example"])).toEqual({ cleared: 0 });
  });

  it("enforces 2h dedup, passive->explicit upgrade, 3-requester urgent promotion, 20-requester cap, and 1-read listing", async () => {
    const { kv, store, stats } = createMemoryKv();
    const env = { AUTH_KV: kv } as unknown as Env;
    const t0 = Date.parse("2026-12-10T10:00:00Z");

    // 1. Passive enqueue -> demand
    const p1 = await enqueueDemandEnrich(env, {
      domain: "passive.example",
      explicit: false,
      fieldsNeeded: ["notice"],
      requesterHash: "u1",
      nowMs: t0,
    });
    expect(p1.queued).toBe(true);
    expect(p1.tier).toBe("demand");
    expect(p1.requestCount24h).toBe(1);

    // 2. Duplicate passive from same requester within 2h -> alreadyQueued
    const p1Dup = await enqueueDemandEnrich(env, {
      domain: "passive.example",
      explicit: false,
      fieldsNeeded: ["notice"],
      requesterHash: "u1",
      nowMs: t0 + 30 * 60_000,
    });
    expect(p1Dup.queued).toBe(false);
    expect(p1Dup.alreadyQueued).toBe(true);
    expect(p1Dup.tier).toBe("demand");

    // 3. Explicit click by SAME requester upgrades passive -> demand_explicit
    const p1Up = await enqueueDemandEnrich(env, {
      domain: "passive.example",
      explicit: true,
      fieldsNeeded: ["rate"],
      requesterHash: "u1",
      nowMs: t0 + 35 * 60_000,
    });
    expect(p1Up.queued).toBe(true);
    expect(p1Up.alreadyQueued).toBe(false);
    expect(p1Up.tier).toBe("demand_explicit");
    expect(p1Up.fieldsNeeded).toEqual(["notice", "rate"]);

    // 4. Repeat explicit click by same requester within 2h -> deduplicated
    const p1UpDup = await enqueueDemandEnrich(env, {
      domain: "passive.example",
      explicit: true,
      fieldsNeeded: ["support"],
      requesterHash: "u1",
      nowMs: t0 + 40 * 60_000,
    });
    expect(p1UpDup.queued).toBe(false);
    expect(p1UpDup.alreadyQueued).toBe(true);

    // 5. Same requester >2h later increments count24h without falsely promoting to urgent
    const p1Later = await enqueueDemandEnrich(env, {
      domain: "passive.example",
      explicit: true,
      fieldsNeeded: ["support"],
      requesterHash: "u1",
      nowMs: t0 + 3 * 3_600_000,
    });
    expect(p1Later.queued).toBe(true);
    expect(p1Later.tier).toBe("demand_explicit");
    expect(p1Later.requestCount24h).toBe(2);

    // 6. Add another passive-only domain and an urgent domain (25 distinct requesters -> capped at 20)
    await enqueueDemandEnrich(env, {
      domain: "low-passive.example",
      explicit: false,
      fieldsNeeded: ["iframe"],
      requesterHash: "v1",
      nowMs: t0 + 1000,
    });

    for (let i = 1; i <= 25; i++) {
      await enqueueDemandEnrich(env, {
        domain: "hot-urgent.example",
        explicit: true,
        fieldsNeeded: ["min_topup"],
        requesterHash: `req-${i}`,
        nowMs: t0 + i * 1000,
      });
    }

    // Verify single KV read for listDemandEnrichQueue!
    const getsBefore = stats.gets;
    const queue = await listDemandEnrichQueue(env, 200);
    expect(stats.gets - getsBefore).toBe(1);
    expect(queue.map((t) => t.domain)).toEqual([
      "hot-urgent.example",
      "passive.example",
      "low-passive.example",
    ]);
    expect(queue[0]?.tier).toBe("urgent");
    expect(queue[0]?.requesters).toHaveLength(20);
    expect(queue[1]?.tier).toBe("demand_explicit");
    expect(queue[2]?.tier).toBe("demand");

    // Verify individual ticket key exists and ack clears both index and ticket key
    expect(store.has(`${DEMAND_TICKET_PREFIX}hot-urgent.example`)).toBe(true);
    expect(store.has(DEMAND_INDEX_KEY)).toBe(true);

    const ack = await ackDemandEnrichQueue(env, ["hot-urgent.example", "nonexistent.example"]);
    expect(ack.cleared).toBe(1);
    expect(store.has(`${DEMAND_TICKET_PREFIX}hot-urgent.example`)).toBe(false);

    const afterAck = await listDemandEnrichQueue(env, 200);
    expect(afterAck.map((t) => t.domain)).toEqual(["passive.example", "low-passive.example"]);
  });
});

describe("Worker demand-enrich, internal queue, passive site trigger & quality SLO routes", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
    resetDataVersionCacheForTests();
    invalidatePartnerCache();
    invalidatePriceShieldCache();
  });

  it("POST /api/v1/sites/:domain/request-enrich works anonymously, dedups 2h, promotes 3 distinct IPs to urgent, and never leaks raw domain for rp_ tokens", async () => {
    const { kv } = createMemoryKv();
    const { db, calls } = createCountingQuotaDb();
    const env = {
      DB: db,
      ASSETS: buildTestAssets(),
      AUTH_KV: kv,
      SHIELD_SECRET: "test-secret-demand",
      CRON_SECRET: "cron-secret-123",
    } as unknown as Env;

    const maskedToken = await encodeSiteToken("sparse-beta.example", env);

    // 1. Anonymous browser #1 requests enrich via rp_ token (no X-RP-Auth needed!)
    const ip1 = "198.51.100.1";
    const cookie1 = await getSessionCookie(env, ip1);
    const r1 = await app.fetch(
      new Request(`https://relay-price-v2.pages.dev/api/v1/sites/${encodeURIComponent(maskedToken)}/request-enrich`, {
        method: "POST",
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie1,
          "CF-Connecting-IP": ip1,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fieldsNeeded: ["rate", "notice", "evil_injected_field"] }),
      }),
      env,
    );
    expect(r1.status).toBe(200);
    const rawText1 = await r1.text();
    // MUST NEVER leak raw unmasked domain!
    expect(rawText1).not.toContain("sparse-beta.example");
    const b1 = JSON.parse(rawText1) as {
      ok: boolean;
      queued: boolean;
      alreadyQueued: boolean;
      tier: string;
      requestCount24h: number;
      fieldsNeeded: string[];
      etaHint: string;
    };
    expect(b1.ok).toBe(true);
    expect(b1.queued).toBe(true);
    expect(b1.alreadyQueued).toBe(false);
    expect(b1.tier).toBe("demand_explicit");
    expect(b1.requestCount24h).toBe(1);
    expect(b1.fieldsNeeded).toEqual(["rate", "notice"]);
    expect(b1.etaHint).toBe("已加入下一轮优先核验队列");
    expect(calls()).toBe(0); // 0 D1 reads!

    // 2. Same IP repeats within 2h -> alreadyQueued
    const r1Dup = await app.fetch(
      new Request(`https://relay-price-v2.pages.dev/api/v1/sites/${encodeURIComponent(maskedToken)}/request-enrich`, {
        method: "POST",
        headers: {
          "User-Agent": BROWSER_UA,
          Cookie: cookie1,
          "CF-Connecting-IP": ip1,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fieldsNeeded: ["support"] }),
      }),
      env,
    );
    expect(r1Dup.status).toBe(200);
    const b1Dup = (await r1Dup.json()) as { queued: boolean; alreadyQueued: boolean; tier: string; requestCount24h: number };
    expect(b1Dup.queued).toBe(false);
    expect(b1Dup.alreadyQueued).toBe(true);
    expect(b1Dup.tier).toBe("demand_explicit");
    expect(b1Dup.requestCount24h).toBe(1);

    // 3. Second & third distinct IPs promote ticket to "urgent"
    for (const [idx, ip] of ["198.51.100.2", "198.51.100.3"].entries()) {
      const ck = await getSessionCookie(env, ip);
      const res = await app.fetch(
        new Request(`https://relay-price-v2.pages.dev/api/v1/sites/${encodeURIComponent(maskedToken)}/request-enrich`, {
          method: "POST",
          headers: {
            "User-Agent": BROWSER_UA,
            Cookie: ck,
            "CF-Connecting-IP": ip,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ fieldsNeeded: ["min_topup"] }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { queued: boolean; tier: string; requestCount24h: number };
      expect(body.queued).toBe(true);
      expect(body.requestCount24h).toBe(idx + 2);
      expect(body.tier).toBe(idx === 1 ? "urgent" : "demand_explicit");
    }

    expect(calls()).toBe(0);
  });

  it("enforces Price Shield on request-enrich and returns 404 for unknown stations", async () => {
    const { kv } = createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify({
        ...DEFAULT_PRICE_SHIELD_POLICY,
        enabled: true,
        marketFloorEnabled: true,
        marketFloorRatio: 0.25,
        updatedAt: "demand-shield-test",
      }),
    });
    const { db } = createCountingQuotaDb();
    const env = {
      DB: db,
      ASSETS: buildTestAssets(),
      AUTH_KV: kv,
      SHIELD_SECRET: "test-secret-demand",
    } as unknown as Env;

    const ip = "198.51.100.40";
    const cookie = await getSessionCookie(env, ip);

    const shieldedToken = await encodeSiteToken("shielded-delta.example", env);
    const shieldResp = await app.fetch(
      new Request(`https://relay-price-v2.pages.dev/api/v1/sites/${encodeURIComponent(shieldedToken)}/request-enrich`, {
        method: "POST",
        headers: { "User-Agent": BROWSER_UA, Cookie: cookie, "CF-Connecting-IP": ip },
      }),
      env,
    );
    expect(shieldResp.status).toBe(403);
    expect(await listDemandEnrichQueue(env)).toHaveLength(0);

    const unknownResp = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/sites/does-not-exist.example/request-enrich", {
        method: "POST",
        headers: { "User-Agent": BROWSER_UA, Cookie: cookie, "CF-Connecting-IP": ip },
      }),
      env,
    );
    expect(unknownResp.status).toBe(404);
  });

  it("triggers passive demand enqueue on GET /api/v1/sites/:domain only when completeness < 0.5 and safely handles missing executionCtx", async () => {
    const { kv } = createMemoryKv();
    const { db } = createCountingQuotaDb();
    const env = {
      DB: db,
      ASSETS: buildTestAssets(),
      AUTH_KV: kv,
      SHIELD_SECRET: "test-secret-demand",
    } as unknown as Env;

    const ip = "198.51.100.50";
    const cookie = await getSessionCookie(env, ip);

    const waitPromises: Promise<unknown>[] = [];
    const mockCtx = {
      waitUntil(p: Promise<unknown>) {
        waitPromises.push(p);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    // 1. Rich station (completeness = 1.0 >= 0.5) should NOT passively enqueue
    const richToken = await encodeSiteToken("rich-alpha.example", env);
    const richRes = await app.fetch(
      new Request(`https://relay-price-v2.pages.dev/api/v1/sites/${encodeURIComponent(richToken)}`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookie, "CF-Connecting-IP": ip },
      }),
      env,
      mockCtx,
    );
    expect(richRes.status).toBe(200);
    await Promise.all(waitPromises);
    expect(await listDemandEnrichQueue(env)).toHaveLength(0);

    // 2. Sparse station (completeness = 0.167 < 0.5) SHOULD passively enqueue via waitUntil
    const sparseToken = await encodeSiteToken("sparse-beta.example", env);
    const sparseRes = await app.fetch(
      new Request(`https://relay-price-v2.pages.dev/api/v1/sites/${encodeURIComponent(sparseToken)}`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookie, "CF-Connecting-IP": ip },
      }),
      env,
      mockCtx,
    );
    expect(sparseRes.status).toBe(200);
    expect(waitPromises.length).toBeGreaterThan(0);
    await Promise.all(waitPromises);

    const q = await listDemandEnrichQueue(env);
    expect(q).toHaveLength(1);
    expect(q[0]?.domain).toBe("sparse-beta.example");
    expect(q[0]?.tier).toBe("demand");

    // 3. Without executionCtx, GET /sites/:domain must NOT throw
    const gammaToken = await encodeSiteToken("sparse-gamma.example", env);
    const noCtxRes = await app.fetch(
      new Request(`https://relay-price-v2.pages.dev/api/v1/sites/${encodeURIComponent(gammaToken)}`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookie, "CF-Connecting-IP": ip },
      }),
      env,
    );
    expect(noCtxRes.status).toBe(200);
  });

  it("protects GET /api/v1/internal/enrich-queue and POST /ack with CRON_SECRET, orders by priority, and clears on ack", async () => {
    const { kv } = createMemoryKv();
    const { db } = createCountingQuotaDb();

    // 503 when CRON_SECRET unset
    const envNoSecret = {
      DB: db,
      ASSETS: buildTestAssets(),
      AUTH_KV: kv,
    } as unknown as Env;
    const r503 = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/internal/enrich-queue"),
      envNoSecret,
    );
    expect(r503.status).toBe(503);

    const env = {
      DB: db,
      ASSETS: buildTestAssets(),
      AUTH_KV: kv,
      CRON_SECRET: "super-cron-secret",
    } as unknown as Env;

    // 401 without or with wrong Bearer token
    const r401Missing = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/internal/enrich-queue"),
      env,
    );
    expect(r401Missing.status).toBe(401);

    const r401Wrong = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/internal/enrich-queue", {
        headers: { Authorization: "Bearer wrong-secret" },
      }),
      env,
    );
    expect(r401Wrong.status).toBe(401);

    const rAck401 = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/internal/enrich-queue/ack", {
        method: "POST",
        headers: { Authorization: "Bearer wrong", "Content-Type": "application/json" },
        body: JSON.stringify({ domains: ["a.example"] }),
      }),
      env,
    );
    expect(rAck401.status).toBe(401);

    // Seed all 3 tiers: demand, demand_explicit, urgent
    const t0 = Date.parse("2026-12-10T11:00:00Z");
    await enqueueDemandEnrich(env, {
      domain: "tier-demand.example",
      explicit: false,
      fieldsNeeded: ["notice"],
      requesterHash: "d1",
      nowMs: t0,
    });
    await enqueueDemandEnrich(env, {
      domain: "tier-explicit.example",
      explicit: true,
      fieldsNeeded: ["rate"],
      requesterHash: "e1",
      nowMs: t0 + 1000,
    });
    for (const h of ["u1", "u2", "u3"]) {
      await enqueueDemandEnrich(env, {
        domain: "tier-urgent.example",
        explicit: true,
        fieldsNeeded: ["min_topup"],
        requesterHash: h,
        nowMs: t0 + 2000,
      });
    }

    // 200 with valid CRON_SECRET in strict priority order: urgent > demand_explicit > demand
    const rList = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/internal/enrich-queue", {
        headers: { Authorization: "Bearer super-cron-secret" },
      }),
      env,
    );
    expect(rList.status).toBe(200);
    const listBody = (await rList.json()) as {
      ok: boolean;
      total: number;
      items: Array<{ domain: string; tier: string }>;
    };
    expect(listBody.ok).toBe(true);
    expect(listBody.total).toBe(3);
    expect(listBody.items.map((x) => [x.domain, x.tier])).toEqual([
      ["tier-urgent.example", "urgent"],
      ["tier-explicit.example", "demand_explicit"],
      ["tier-demand.example", "demand"],
    ]);

    // POST ack clears specified domains
    const rAck = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/internal/enrich-queue/ack", {
        method: "POST",
        headers: {
          Authorization: "Bearer super-cron-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ domains: ["tier-urgent.example", "tier-explicit.example"] }),
      }),
      env,
    );
    expect(rAck.status).toBe(200);
    expect(await rAck.json()).toEqual({ ok: true, cleared: 2 });

    const rListAfter = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/internal/enrich-queue", {
        headers: { Authorization: "Bearer super-cron-secret" },
      }),
      env,
    );
    const afterBody = (await rListAfter.json()) as { total: number; items: Array<{ domain: string }> };
    expect(afterBody.total).toBe(1);
    expect(afterBody.items.map((x) => x.domain)).toEqual(["tier-demand.example"]);
  });

  it("GET /api/v1/quality/slo serves live fallback and snapshot slo-report.json publicly with 0 D1 reads", async () => {
    // 1. Live fallback when slo-report.json does not exist yet
    const { db: db1, calls: calls1 } = createCountingQuotaDb();
    const envFallback = {
      DB: db1,
      ASSETS: buildTestAssets({ includeSloReport: false }),
    } as unknown as Env;

    const rFallback = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/quality/slo"),
      envFallback,
    );
    expect(rFallback.status).toBe(200);
    const fallbackBody = (await rFallback.json()) as {
      ok: boolean;
      source: string;
      corpus: { totalIndexed: number; evidenceStations: number };
      completeness: { avgScore: number; highCompletenessCount: number; lowCompletenessCount: number };
      coverage: { gate1Pct: number; rateVerifiedPct: number; supportPct: number };
    };
    expect(fallbackBody.ok).toBe(true);
    expect(fallbackBody.source).toBe("live_fallback");
    expect(fallbackBody.corpus.totalIndexed).toBe(4);
    expect(fallbackBody.corpus.evidenceStations).toBe(3);
    expect(fallbackBody.completeness.highCompletenessCount).toBe(1);
    expect(fallbackBody.completeness.lowCompletenessCount).toBe(2);
    expect(fallbackBody.coverage.gate1Pct).toBeCloseTo(66.7, 1);
    expect(fallbackBody.coverage.rateVerifiedPct).toBeCloseTo(33.3, 1);
    expect(calls1()).toBe(0); // Strictly 0 D1 reads!

    // 2. Snapshot slo-report.json served directly when present
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
    resetDataVersionCacheForTests();
    const { db: db2, calls: calls2 } = createCountingQuotaDb();
    const envSnap = {
      DB: db2,
      ASSETS: buildTestAssets({ includeSloReport: true }),
    } as unknown as Env;

    const rSnap = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/quality/slo"),
      envSnap,
    );
    expect(rSnap.status).toBe(200);
    const snapBody = (await rSnap.json()) as {
      ok: boolean;
      source: string;
      sloVersion: string;
      overallPass: boolean;
    };
    expect(snapBody.ok).toBe(true);
    expect(snapBody.source).toBe("snapshot");
    expect(snapBody.sloVersion).toBe("v3");
    expect(snapBody.overallPass).toBe(true);
    expect(calls2()).toBe(0); // Strictly 0 D1 reads!
  });
});
