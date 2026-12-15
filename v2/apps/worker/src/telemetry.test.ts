import { KV_PROCUREMENT_STATE_KEY, loadProcurementWorkspace } from "./lib/procurement-store.js";
import { ingestRoutes } from "./routes/ingest.js";
import { siteRoutes } from "./routes/sites.js";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./env.js";
import {
  DEFAULT_PRICE_SHIELD_POLICY,
  PRICE_SHIELD_KV_KEY,
  invalidatePriceShieldCache,
} from "./lib/price-shield.js";
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";
import {
  TELEMETRY_SITE_KV_PREFIX,
  TELEMETRY_USER_FAIL_HR_PREFIX,
  telemetryRoutes,
  type StoredTelemetrySample,
} from "./routes/telemetry.js";

interface StoredKvEntry {
  value: string;
  expirationTtl?: number;
}

function createMemoryKv(initial?: Record<string, string>) {
  const store = new Map<string, StoredKvEntry>(
    Object.entries(initial ?? {}).map(([k, v]) => [k, { value: v }]),
  );

  const kv = {
    async get(key: string, type?: string) {
      const entry = store.get(key);
      if (!entry) return null;
      if (type === "json") return JSON.parse(entry.value);
      return entry.value;
    },
    async put(key: string, value: string, putOpts?: { expirationTtl?: number }) {
      store.set(key, { value: String(value), expirationTtl: putOpts?.expirationTtl });
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(listOpts?: { prefix?: string; limit?: number }) {
      const prefix = listOpts?.prefix ?? "";
      const limit = listOpts?.limit ?? 1000;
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

  return { kv, store };
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function makeStationTuple(
  domain: string,
  name: string,
  opts?: {
    status?: string;
    isFlagged?: boolean;
    uptime30d?: number;
    dsMon?: number;
    claudeMon?: number;
    gptMon?: number;
  },
) {
  const flags = (opts?.isFlagged ? 1 : 0) | 16;
  return [
    domain, // 0
    name, // 1
    "A", // 2
    88, // 3
    1, // 4
    opts?.status ?? "active", // 5
    flags, // 6
    opts?.isFlagged ? "L0 掉线" : null, // 7
    opts?.uptime30d ?? 99.5, // 8
    420, // 9
    800, // 10
    "111111111111111111111111111111", // 11
    40000, // 12
    365, // 13
    94, // 14
    80, // 15
    60, // 16
    1.0, // 17
    "L2+", // 18
    65, // 19
    380, // 20
    0.85, // 21
    100, // 22
    3, // 23
    80, // 24
    opts?.claudeMon ?? 18, // 25
    2.5, // 26
    12.5, // 27
    opts?.gptMon ?? 16, // 28
    1.5, // 29
    7.5, // 30
    opts?.dsMon ?? 2.8, // 31
    0.3, // 32
    1.2, // 33
    "80,80,80,80,80,80,80", // 34
    "2026-12-09T00:00:00Z", // 35
    "2026-12-09T00:00:00Z", // 36
    null, // 37
    0, // 38
    null, // 39
    `https://${domain}`, // 40
    null, // 41
  ];
}

function makeSnapshotAssets(): Fetcher {
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "test-telemetry-v1",
      updatedAt: "2026-12-09T12:00:00Z",
      corpus: {
        totalIndexed: 4,
        activeGateways: 3,
        pricedStations: 4,
        totalModels: 1,
        verifiedStations: 3,
        flaggedStations: 1,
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
          medianMonthlyCny: 3.0,
        },
      ],
      families: [{ id: "deepseek", count: 1 }],
      adSlots: [],
      changes: [],
      verifications: {},
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        makeStationTuple("healthy-relay.example", "Healthy Relay", { status: "active", uptime30d: 99.6 }),
        makeStationTuple("degraded-relay.example", "Degraded Relay", { status: "active", uptime30d: 88.0 }),
        makeStationTuple("down-relay.example", "Down Relay", { status: "down", uptime30d: 45.0 }),
        makeStationTuple("shielded-low.example", "Shielded Ultra Low", {
          status: "active",
          uptime30d: 99.0,
          dsMon: 0.1,
          claudeMon: 1.0,
          gptMon: 1.0,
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

function makeDummyDb(): D1Database {
  const err = new Error("D1_ERROR: unused in KV/snapshot telemetry tests");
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

function buildTestApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/api/v1", telemetryRoutes);
  return app;
}

function buildTestEnv(kv: KVNamespace): Env {
  return {
    DB: makeDummyDb(),
    AUTH_KV: kv,
    ASSETS: makeSnapshotAssets(),
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    SHIELD_SECRET: "test-shield-secret-telemetry-v1",
  };
}

async function seedUser(
  store: Map<string, StoredKvEntry>,
  opts: {
    username: string;
    tokenChar: string;
    ageDays: number | null;
    isProSub?: boolean;
  },
): Promise<string> {
  const token = opts.tokenChar.repeat(48);
  const tokenHash = await sha256Hex(token);
  const future = new Date(Date.now() + 86_400_000).toISOString();
  store.set(`s:${tokenHash}`, {
    value: JSON.stringify({ username: opts.username, expires_at: future }),
  });

  if (opts.ageDays !== null) {
    const createdAt = new Date(Date.now() - opts.ageDays * 86_400_000).toISOString();
    store.set(`u:${opts.username}`, {
      value: JSON.stringify({ username: opts.username, created_at: createdAt }),
    });
  }

  if (opts.isProSub) {
    store.set(`sub:user:v1:${opts.username}`, {
      value: JSON.stringify({
        username: opts.username,
        plan: "pro",
        status: "active",
        activatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        source: "code",
      }),
    });
  }
  return token;
}

describe("Community Telemetry Anti-Poisoning Engine", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("1) physically rejects any payload carrying apiKey / api_key / token / authorization or sk-... value with 400", async () => {
    const app = buildTestApp();
    const { kv, store } = createMemoryKv();
    const tok = await seedUser(store, { username: "vet1@example.com", tokenChar: "a", ageDays: 30 });
    const env = buildTestEnv(kv);

    const forbiddenPayloads = [
      { domain: "healthy-relay.example", model: "gpt-6-astra", ok: true, apiKey: "sk-1234567890abcdef123456" },
      { domain: "healthy-relay.example", model: "gpt-6-astra", ok: true, api_key: "secret" },
      { domain: "healthy-relay.example", model: "gpt-6-astra", ok: true, token: "abc" },
      { domain: "healthy-relay.example", model: "gpt-6-astra", ok: true, authorization: "Bearer xyz" },
      { domain: "healthy-relay.example", model: "sk-abcdefghijklmnopqrstuvwx", ok: true },
    ];

    for (const payload of forbiddenPayloads) {
      const res = await app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-RP-Auth": tok },
          body: JSON.stringify(payload),
        },
        env,
      );
      expect(res.status).toBe(400);
      const data = (await res.json()) as { ok: boolean; error: string };
      expect(data.ok).toBe(false);
      expect(data.error).toBe("sensitive_field_rejected");
    }

    // Nothing written to site telemetry KV
    expect(store.has(`${TELEMETRY_SITE_KV_PREFIX}healthy-relay.example`)).toBe(false);
  });

  it("2) assigns weight=0 to accounts < 7 days old (or missing created_at) so 4 sockpuppets cannot trigger an alert", async () => {
    const app = buildTestApp();
    const { kv, store } = createMemoryKv();
    const env = buildTestEnv(kv);

    const newTokens = [
      await seedUser(store, { username: "new1@example.com", tokenChar: "1", ageDays: 0.5 }),
      await seedUser(store, { username: "new2@example.com", tokenChar: "2", ageDays: 3 }),
      await seedUser(store, { username: "new3@example.com", tokenChar: "3", ageDays: 6.9 }),
      await seedUser(store, { username: "new4@example.com", tokenChar: "4", ageDays: null }),
    ];

    // 4 new accounts all report failures on degraded-relay.example
    for (const tok of newTokens) {
      const res = await app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-RP-Auth": tok },
          body: JSON.stringify({
            domain: "degraded-relay.example",
            model: "claude-sonnet-5-5",
            ok: false,
            httpStatus: 502,
          }),
        },
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; accepted: boolean; weight: number };
      expect(body).toMatchObject({ ok: true, accepted: true, weight: 0 });
    }

    // Advance 40 minutes beyond the 30-minute delay
    vi.advanceTimersByTime(40 * 60_000);

    const getRes = await app.request(
      "https://agentied.work/api/v1/sites/degraded-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": newTokens[0]! } },
      env,
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Cache-Control")).toBe("private, max-age=30");
    const tel = (await getRes.json()) as {
      sampleCount: number;
      trustedUsers: number;
      passRatePct: number | null;
      communityAlert: {
        active: boolean;
        pendingReview: boolean;
        weightedFailScore: number;
        distinctTrustedFailUsers: number;
      };
    };
    expect(tel.sampleCount).toBe(0);
    expect(tel.trustedUsers).toBe(0);
    expect(tel.passRatePct).toBeNull();
    expect(tel.communityAlert).toMatchObject({
      active: false,
      pendingReview: false,
      weightedFailScore: 0,
      distinctTrustedFailUsers: 0,
    });
  });

  it("3) flags veteran user as suspicious (weight=0) when reporting failures on >= 3 distinct sites within 1 hour", async () => {
    const app = buildTestApp();
    const { kv, store } = createMemoryKv();
    const smearTok = await seedUser(store, { username: "smear@example.com", tokenChar: "s", ageDays: 45 });
    const env = buildTestEnv(kv);

    const targets = ["site-one.example", "site-two.example", "site-three.example"];
    const results: Array<{ weight: number; flaggedSuspicious?: boolean }> = [];

    for (const dom of targets) {
      const res = await app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-RP-Auth": smearTok },
          body: JSON.stringify({ domain: dom, model: "deepseek-v4.1-flash", ok: false, httpStatus: 500 }),
        },
        env,
      );
      expect(res.status).toBe(200);
      results.push((await res.json()) as { weight: number; flaggedSuspicious?: boolean });
    }

    expect(results[0]).toMatchObject({ weight: 1, flaggedSuspicious: false });
    expect(results[1]).toMatchObject({ weight: 1, flaggedSuspicious: false });
    expect(results[2]).toMatchObject({ weight: 0, flaggedSuspicious: true });

    // Verify hourly fail tracker KV key and 3600s TTL
    const hrKey = `${TELEMETRY_USER_FAIL_HR_PREFIX}smear@example.com:2026-12-09T12`;
    const hrEntry = store.get(hrKey);
    expect(hrEntry).toBeDefined();
    expect(hrEntry?.expirationTtl).toBe(3600);
    expect(JSON.parse(hrEntry!.value)).toEqual(targets);

    // The 3rd site must NOT count the suspicious sample
    const telRes = await app.request(
      "https://agentied.work/api/v1/sites/site-three.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": smearTok } },
      env,
    );
    const tel = (await telRes.json()) as { sampleCount: number; trustedUsers: number };
    expect(tel.sampleCount).toBe(0);
    expect(tel.trustedUsers).toBe(0);
  });

  it("4) grants valid KV-subscription users 2x weight (no username-whitelist 2x anymore) when account age >= 7 days", async () => {
    const app = buildTestApp();
    const { kv, store } = createMemoryKv();
    const env = buildTestEnv(kv);

    const normalVet = await seedUser(store, { username: "norm@example.com", tokenChar: "n", ageDays: 10 });
    const proSubVet = await seedUser(store, {
      username: "prosub@example.com",
      tokenChar: "p",
      ageDays: 15,
      isProSub: true,
    });
    const whitelistVet = await seedUser(store, {
      username: "admin@agentied.work",
      tokenChar: "w",
      ageDays: 20,
    });
    const newPro = await seedUser(store, {
      username: "newpro@example.com",
      tokenChar: "x",
      ageDays: 2,
      isProSub: true,
    });

    const sendReport = async (tok: string) => {
      const res = await app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-RP-Auth": tok },
          body: JSON.stringify({ domain: "healthy-relay.example", model: "gpt-6-astra", ok: true, ttftMs: 400 }),
        },
        env,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { weight: number };
    };

    expect((await sendReport(normalVet)).weight).toBe(1);
    expect((await sendReport(proSubVet)).weight).toBe(2);
    // legacy admin whitelist no longer doubles weight: only a valid KV subscription record does
    expect((await sendReport(whitelistVet)).weight).toBe(1);
    expect((await sendReport(newPro)).weight).toBe(0);
  });

  it("5) enforces 30-min delay & L0 cross-check, activating after 30m on L0 mismatch/degraded or high-weight >= 6 breakthrough", async () => {
    const app = buildTestApp();
    const { kv, store } = createMemoryKv();
    const env = buildTestEnv(kv);

    const v1 = await seedUser(store, { username: "v1@example.com", tokenChar: "a", ageDays: 30 });
    const v2 = await seedUser(store, { username: "v2@example.com", tokenChar: "b", ageDays: 30 });
    const v3 = await seedUser(store, { username: "v3@example.com", tokenChar: "c", ageDays: 30 });

    const reportFail = (tok: string, domain: string) =>
      app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-RP-Auth": tok },
          body: JSON.stringify({ domain, model: "claude-sonnet-5-5", ok: false, httpStatus: 503 }),
        },
        env,
      );

    // Case A: 3 veteran normal users report failure on degraded-relay.example (L0 status = "degraded")
    await reportFail(v1, "degraded-relay.example");
    await reportFail(v2, "degraded-relay.example");
    await reportFail(v3, "degraded-relay.example");

    // After 10 minutes (< 30m): MUST be pendingReview: true, active: false!
    vi.advanceTimersByTime(10 * 60_000);
    const resPending = await app.request(
      "https://agentied.work/api/v1/sites/degraded-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": v1 } },
      env,
    );
    const bodyPending = (await resPending.json()) as {
      l0Status: string;
      communityAlert: {
        active: boolean;
        pendingReview: boolean;
        weightedFailScore: number;
        distinctTrustedFailUsers: number;
        oldestFailAgeMin: number;
      };
    };
    expect(bodyPending.l0Status).toBe("degraded");
    expect(bodyPending.communityAlert).toMatchObject({
      active: false,
      pendingReview: true,
      weightedFailScore: 3,
      distinctTrustedFailUsers: 3,
      oldestFailAgeMin: 10,
    });

    // Advance another 25 minutes (total 35 min >= 30m) -> L0 is degraded, so alert activates!
    vi.advanceTimersByTime(25 * 60_000);
    const resActive = await app.request(
      "https://agentied.work/api/v1/sites/degraded-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": v1 } },
      env,
    );
    const bodyActive = (await resActive.json()) as typeof bodyPending;
    expect(bodyActive.communityAlert).toMatchObject({
      active: true,
      pendingReview: false,
      weightedFailScore: 3,
      distinctTrustedFailUsers: 3,
      oldestFailAgeMin: 35,
    });

    // Case B: On healthy-relay.example (L0 status = "healthy"), 3 normal users (weight=3 < 6) even after 35 min stay pendingReview!
    const h1 = await seedUser(store, { username: "h1@example.com", tokenChar: "d", ageDays: 30 });
    const h2 = await seedUser(store, { username: "h2@example.com", tokenChar: "e", ageDays: 30 });
    const h3 = await seedUser(store, { username: "h3@example.com", tokenChar: "f", ageDays: 30 });
    await reportFail(h1, "healthy-relay.example");
    await reportFail(h2, "healthy-relay.example");
    await reportFail(h3, "healthy-relay.example");

    vi.advanceTimersByTime(35 * 60_000);
    const resHealthyHold = await app.request(
      "https://agentied.work/api/v1/sites/healthy-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": h1 } },
      env,
    );
    const bodyHealthyHold = (await resHealthyHold.json()) as typeof bodyPending;
    expect(bodyHealthyHold.l0Status).toBe("healthy");
    expect(bodyHealthyHold.communityAlert).toMatchObject({
      active: false,
      pendingReview: true,
      weightedFailScore: 3,
      distinctTrustedFailUsers: 3,
    });

    // Case C: High-weight breakthrough (>= 6) on healthy-relay.example via 2 Pro users (+2 each -> total 7 >= 6)
    const p1 = await seedUser(store, { username: "p1@example.com", tokenChar: "g", ageDays: 30, isProSub: true });
    const p2 = await seedUser(store, { username: "p2@example.com", tokenChar: "h", ageDays: 30, isProSub: true });
    await reportFail(p1, "healthy-relay.example");
    await reportFail(p2, "healthy-relay.example");

    const resBreakthrough = await app.request(
      "https://agentied.work/api/v1/sites/healthy-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": h1 } },
      env,
    );
    const bodyBreakthrough = (await resBreakthrough.json()) as typeof bodyPending;
    expect(bodyBreakthrough.communityAlert).toMatchObject({
      active: true,
      pendingReview: false,
      weightedFailScore: 7,
      distinctTrustedFailUsers: 5,
    });
  });

  it("6) accurately aggregates passRatePct, medianTtftMs, toolPassRatePct, cacheHitRatePct, deduplicates 15m spam, and enforces auth & price-shield", async () => {
    const app = buildTestApp();
    const { kv, store } = createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify({
        ...DEFAULT_PRICE_SHIELD_POLICY,
        marketFloorEnabled: true,
        blacklistDomains: ["shielded-low.example"],
      }),
    });
    const env = buildTestEnv(kv);

    const u1 = await seedUser(store, { username: "u1@example.com", tokenChar: "q", ageDays: 40 });
    const u2 = await seedUser(store, { username: "u2@example.com", tokenChar: "r", ageDays: 40 });
    const u3 = await seedUser(store, { username: "u3@example.com", tokenChar: "t", ageDays: 40 });
    const u4 = await seedUser(store, { username: "u4@example.com", tokenChar: "u", ageDays: 40 });

    const post = (tok: string, payload: Record<string, unknown>) =>
      app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-RP-Auth": tok },
          body: JSON.stringify({ domain: "healthy-relay.example", model: "claude-sonnet-5-5", ...payload }),
        },
        env,
      );

    // u1 reports twice within 15 minutes -> second replaces first (dedup)
    await post(u1, { ok: false, ttftMs: 9000, toolOk: false, cacheHit: false });
    vi.advanceTimersByTime(2 * 60_000);
    await post(u1, { ok: true, ttftMs: 300, toolOk: true, cacheHit: true });

    // u2, u3, u4 report diverse metrics
    await post(u2, { ok: true, ttftMs: 500, toolOk: true, cacheHit: false });
    await post(u3, { ok: true, ttftMs: 700, toolOk: false, cacheHit: true });
    await post(u4, { ok: false, httpStatus: 502, ttftMs: 1100, toolOk: false, cacheHit: null });

    // Unauthenticated POST /telemetry/report -> strictly 401 auth_required
    const unauthPost = await app.request(
      "https://agentied.work/api/v1/telemetry/report",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: "healthy-relay.example", model: "claude-sonnet-5-5", ok: true }),
      },
      env,
    );
    expect(unauthPost.status).toBe(401);
    expect(await unauthPost.json()).toMatchObject({ ok: false, error: "auth_required" });

    // Unauthenticated GET /sites/:domain/telemetry -> 200 OK (open-door read-only, masked domain)
    const unauthGet = await app.request(
      "https://agentied.work/api/v1/sites/healthy-relay.example/telemetry",
      { method: "GET" },
      env,
    );
    expect(unauthGet.status).toBe(200);
    const unauthData = (await unauthGet.json()) as { ok: boolean; domain: string; sampleCount: number; passRatePct: number };
    expect(unauthData).toMatchObject({ ok: true, sampleCount: 4, passRatePct: 75 });
    expect(unauthData.domain).toContain("*");

    // Blacklisted site -> 403 price_shielded for both unauthenticated & logged-in users
    for (const hdrs of [undefined, { "X-RP-Auth": u1 }]) {
      const shieldedRes = await app.request(
        "https://agentied.work/api/v1/sites/shielded-low.example/telemetry",
        { method: "GET", headers: hdrs },
        env,
      );
      expect(shieldedRes.status).toBe(403);
      expect(await shieldedRes.json()).toMatchObject({ ok: false, code: "price_shielded" });
    }

    // Authenticated GET on healthy-relay.example
    const res = await app.request(
      "https://agentied.work/api/v1/sites/healthy-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": u1 } },
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      windowHours: number;
      sampleCount: number;
      trustedUsers: number;
      passRatePct: number;
      medianTtftMs: number;
      toolPassRatePct: number;
      cacheHitRatePct: number;
      l0Status: string;
      antiPoisoningPolicy: string;
      communityAlert: { active: boolean; pendingReview: boolean };
    };

    // 4 unique users after u1's 15m dedup:
    // ok: [true, true, true, false] -> 75%
    // ttftMs: [300, 500, 700, 1100] -> median (500+700)/2 = 600
    // toolOk: [true, true, false, false] -> 50%
    // cacheHit: [true, false, true] (u4 is null) -> 66.7%
    expect(data).toMatchObject({
      ok: true,
      windowHours: 24,
      sampleCount: 4,
      trustedUsers: 4,
      passRatePct: 75,
      medianTtftMs: 600,
      toolPassRatePct: 50,
      cacheHitRatePct: 66.7,
      l0Status: "healthy",
      antiPoisoningPolicy: "7天+实名权重 · L0交叉复核 · 30分钟防误杀延迟",
      communityAlert: { active: false, pendingReview: false },
    });

    // Verify site KV TTL is 86400s and stored count is 4 (deduped)
    const rawSite = store.get(`${TELEMETRY_SITE_KV_PREFIX}healthy-relay.example`);
    expect(rawSite?.expirationTtl).toBe(86400);
    const parsedSamples = JSON.parse(rawSite!.value) as StoredTelemetrySample[];
    expect(parsedSamples).toHaveLength(4);
  });

  it("7) collapses Sybil/sockpuppet reports sharing x-forwarded-for + user-agent into 1 cluster vote without storing raw IP/UA", async () => {
    const app = buildTestApp();
    const { kv, store } = createMemoryKv();
    const env = buildTestEnv(kv);

    const s1 = await seedUser(store, { username: "sybil1@example.com", tokenChar: "a", ageDays: 30 });
    const s2 = await seedUser(store, { username: "sybil2@example.com", tokenChar: "b", ageDays: 30 });
    const s3 = await seedUser(store, { username: "sybil3@example.com", tokenChar: "c", ageDays: 30 });

    const sharedIp = "203.0.113.77";
    const sharedUa = "Mozilla/5.0 SybilSockpuppet/1.0";

    for (const [idx, tok] of [s1, s2, s3].entries()) {
      const res = await app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-RP-Auth": tok,
            "x-forwarded-for": `${sharedIp}, 10.0.0.1`,
            "user-agent": sharedUa,
          },
          body: JSON.stringify({
            domain: "degraded-relay.example",
            model: "claude-sonnet-5-5",
            ok: false,
            httpStatus: 502,
            ttftMs: 400 + idx * 100,
          }),
        },
        env,
      );
      expect(res.status).toBe(200);
      vi.advanceTimersByTime(60_000);
    }

    // Advance past 30-min outage delay
    vi.advanceTimersByTime(35 * 60_000);

    // Ensure raw IP/UA never land in KV and clusterHash is irreversible 16-hex-char digest
    const rawSiteJson = store.get(`${TELEMETRY_SITE_KV_PREFIX}degraded-relay.example`)!.value;
    expect(rawSiteJson).not.toContain(sharedIp);
    expect(rawSiteJson).not.toContain("SybilSockpuppet");
    const stored = JSON.parse(rawSiteJson) as StoredTelemetrySample[];
    const expectedClusterHash = (
      await sha256Hex(`${env.SHIELD_SECRET}|tel_cluster|${sharedIp}|${sharedUa.slice(0, 160)}`)
    ).slice(0, 16);
    expect(stored).toHaveLength(3);
    expect(stored.every((s) => s.clusterHash === expectedClusterHash)).toBe(true);

    const telRes = await app.request(
      "https://agentied.work/api/v1/sites/degraded-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": s1 } },
      env,
    );
    expect(telRes.status).toBe(200);
    const tel = (await telRes.json()) as {
      sampleCount: number;
      trustedUsers: number;
      clusterCollapsedCount: number;
      medianTtftMs: number | null;
      communityAlert: {
        active: boolean;
        pendingReview: boolean;
        distinctTrustedFailUsers: number;
        weightedFailScore: number;
      };
    };
    expect(tel.sampleCount).toBe(1);
    expect(tel.trustedUsers).toBe(1);
    expect(tel.clusterCollapsedCount).toBe(2);
    // Latest representative kept from cluster (400 + 2 * 100 = 600)
    expect(tel.medianTtftMs).toBe(600);
    expect(tel.communityAlert).toMatchObject({
      active: false,
      pendingReview: false,
      distinctTrustedFailUsers: 1,
      weightedFailScore: 1,
    });

    // Two genuine users on distinct IPs push distinct clusters to 3 -> activates outage alert on degraded L0
    const g1 = await seedUser(store, { username: "gen1@example.com", tokenChar: "d", ageDays: 30 });
    const g2 = await seedUser(store, { username: "gen2@example.com", tokenChar: "e", ageDays: 30 });
    for (const [tok, ip] of [
      [g1, "198.51.100.11"],
      [g2, "198.51.100.12"],
    ] as const) {
      const r = await app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-RP-Auth": tok,
            "x-forwarded-for": ip,
            "user-agent": sharedUa,
          },
          body: JSON.stringify({ domain: "degraded-relay.example", model: "claude-sonnet-5-5", ok: false, httpStatus: 502 }),
        },
        env,
      );
      expect(r.status).toBe(200);
    }

    const activeRes = await app.request(
      "https://agentied.work/api/v1/sites/degraded-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": s1 } },
      env,
    );
    const activeTel = (await activeRes.json()) as typeof tel;
    expect(activeTel.clusterCollapsedCount).toBe(2);
    expect(activeTel.communityAlert).toMatchObject({
      active: true,
      pendingReview: false,
      distinctTrustedFailUsers: 3,
      weightedFailScore: 3,
    });
  });

  it("8) quarantines TTFT outliers (< 200ms or > 30000ms) from medianTtftMs while counting ok normally", async () => {
    const app = buildTestApp();
    const { kv, store } = createMemoryKv();
    const env = buildTestEnv(kv);

    const q1 = await seedUser(store, { username: "q1@example.com", tokenChar: "a", ageDays: 20 });
    const q2 = await seedUser(store, { username: "q2@example.com", tokenChar: "b", ageDays: 20 });
    const q3 = await seedUser(store, { username: "q3@example.com", tokenChar: "c", ageDays: 20 });

    const send = (tok: string, domain: string, payload: Record<string, unknown>, ip: string) =>
      app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-RP-Auth": tok,
            "cf-connecting-ip": ip,
            "user-agent": "RelayProbe/2.0",
          },
          body: JSON.stringify({ domain, model: "deepseek-v4.1-flash", ...payload }),
        },
        env,
      );

    expect((await send(q1, "healthy-relay.example", { ok: true, ttftMs: 50 }, "198.51.100.21")).status).toBe(200);
    expect((await send(q2, "healthy-relay.example", { ok: true, ttftMs: 45000 }, "198.51.100.22")).status).toBe(200);
    expect(
      (await send(q3, "healthy-relay.example", { ok: false, httpStatus: 502, ttftMs: 900 }, "198.51.100.23")).status,
    ).toBe(200);

    const res = await app.request(
      "https://agentied.work/api/v1/sites/healthy-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": q1 } },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      sampleCount: number;
      passRatePct: number | null;
      medianTtftMs: number | null;
      quarantinedTtftCount: number;
      clusterCollapsedCount: number;
    };
    expect(body).toMatchObject({
      sampleCount: 3,
      passRatePct: 66.7,
      medianTtftMs: 900,
      quarantinedTtftCount: 2,
      clusterCollapsedCount: 0,
    });

    // Boundary check: 0 is ignored (not quarantined), 200 and 30000 are valid
    expect((await send(q1, "degraded-relay.example", { ok: false, ttftMs: 0 }, "198.51.100.31")).status).toBe(200);
    expect((await send(q2, "degraded-relay.example", { ok: true, ttftMs: 200 }, "198.51.100.32")).status).toBe(200);
    expect((await send(q3, "degraded-relay.example", { ok: true, ttftMs: 30000 }, "198.51.100.33")).status).toBe(200);

    const bRes = await app.request(
      "https://agentied.work/api/v1/sites/degraded-relay.example/telemetry",
      { method: "GET", headers: { "X-RP-Auth": q1 } },
      env,
    );
    const bBody = (await bRes.json()) as typeof body;
    expect(bBody).toMatchObject({
      sampleCount: 3,
      passRatePct: 66.7,
      medianTtftMs: 15100,
      quarantinedTtftCount: 0,
    });
  });

  it("9) accepts probeMode ('companion_free' | 'playground' | 'byok') and hasResponseId while keeping strict zero-secret rejection", async () => {
    const app = buildTestApp();
    const { kv, store } = createMemoryKv();
    const env = buildTestEnv(kv);

    const vet = await seedUser(store, { username: "meta@example.com", tokenChar: "m", ageDays: 15 });

    const post = (payload: Record<string, unknown>) =>
      app.request(
        "https://agentied.work/api/v1/telemetry/report",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-RP-Auth": vet },
          body: JSON.stringify(payload),
        },
        env,
      );

    // Valid companion_free + hasResponseId: true
    const okMeta = await post({
      domain: "healthy-relay.example",
      model: "deepseek-v4.1-flash",
      ok: true,
      ttftMs: 650,
      probeMode: "companion_free",
      hasResponseId: true,
    });
    expect(okMeta.status).toBe(200);
    expect(await okMeta.json()).toMatchObject({ ok: true, accepted: true, weight: 1 });

    const storedAfterMeta = JSON.parse(
      store.get(`${TELEMETRY_SITE_KV_PREFIX}healthy-relay.example`)!.value,
    ) as StoredTelemetrySample[];
    expect(storedAfterMeta[0]).toMatchObject({
      probeMode: "companion_free",
      hasResponseId: true,
    });

    // Default probeMode ("byok") and hasResponseId (null) when omitted
    const okDefault = await post({
      domain: "degraded-relay.example",
      model: "deepseek-v4.1-flash",
      ok: true,
      ttftMs: 500,
    });
    expect(okDefault.status).toBe(200);
    const storedDefault = JSON.parse(
      store.get(`${TELEMETRY_SITE_KV_PREFIX}degraded-relay.example`)!.value,
    ) as StoredTelemetrySample[];
    expect(storedDefault[0]).toMatchObject({
      probeMode: "byok",
      hasResponseId: null,
    });

    // Reject unknown probeMode & non-boolean hasResponseId
    const badMode = await post({
      domain: "healthy-relay.example",
      model: "deepseek-v4.1-flash",
      ok: true,
      probeMode: "evil_override",
    });
    expect(badMode.status).toBe(400);
    expect(await badMode.json()).toMatchObject({ ok: false, error: "invalid_probe_mode" });

    const badRespId = await post({
      domain: "healthy-relay.example",
      model: "deepseek-v4.1-flash",
      ok: true,
      probeMode: "companion_free",
      hasResponseId: "resp_raw_id",
    });
    expect(badRespId.status).toBe(400);
    expect(await badRespId.json()).toMatchObject({ ok: false, error: "invalid_has_response_id" });

    // Strict zero-secret rejection still blocks leaked secrets alongside valid probeMode + hasResponseId
    for (const secretExtra of [
      { apiKey: "sk-1234567890abcdef123456" },
      { token: "tok_secret" },
      { nested: { authorization: "Bearer secret-jwt" } },
    ]) {
      const secretRes = await post({
        domain: "healthy-relay.example",
        model: "deepseek-v4.1-flash",
        ok: true,
        probeMode: "companion_free",
        hasResponseId: true,
        ...secretExtra,
      });
      expect(secretRes.status).toBe(400);
      expect(await secretRes.json()).toMatchObject({ ok: false, error: "sensitive_field_rejected" });
    }
  });
});

// The production TS config intentionally exposes Worker globals only. Load Node's
// built-in SQLite dynamically in the test process, without adding a native dependency.
describe("D1 observation sidecars", () => {
  const dom = "healthy-relay.example";
  const stamp = "2026-12-14T16:00:00Z";
  const app = new Hono<{ Bindings: Env }>().route("/api", ingestRoutes).route("/api/v1", siteRoutes);
  const post = (env: Env, body: unknown) => app.request("https://agentied.work/api/internal/ingest", {
    method: "POST", headers: { Authorization: "Bearer local-test", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, env);
  const get = (env: Env, d = dom) => app.request("https://agentied.work/api/v1/sites/" + d, {}, env);
  const profile = [dom, "ok", "site_self_monitor", 3, 1, 1, '["g"]', "0a", stamp];
  const channel = [dom, "line", "m", "channel", 90, 93, 200, 40, '[{"latency_ms":200}]', stamp, null, null, null];
  const ledger = ["r", dom, "m", "g", "pilot_testing", "L4", 1, 1, 1, "pass", stamp];

  beforeEach(() => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();
  });

  it("rejects nested secrets, malformed JSON, and unsupported L4 claims before preparing writes", async () => {
    const env = { ...buildTestEnv(createMemoryKv().kv), INGEST_SECRET: "local-test" };
    const prepare = vi.spyOn(env.DB, "prepare");
    for (const bad of ["sk-x", "bearer x", "access_token", "password", "cookie", "name@example.test", "api_key"]) {
      const row = [...profile];
      row[6] = JSON.stringify([bad]);
      expect((await post(env, { kind: "postlogin_l1", rows: [profile, row] })).status).toBe(400);
    }
    for (const json of ['[{"payload":"unknown"}]', '["\\u0073k-test"]', "invalid"]) {
      const row = [...channel];
      row[8] = json;
      expect((await post(env, { kind: "postlogin_l1", monitors: [row] })).status).toBe(400);
    }
    const invalid = [...ledger];
    invalid[7] = 0;
    expect((await post(env, { kind: "procurement_ledger", rows: [invalid] })).status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("keeps snapshot and PriceShield behaviour without the migration", async () => {
    const env = buildTestEnv(createMemoryKv({
      [PRICE_SHIELD_KV_KEY]: JSON.stringify({ ...DEFAULT_PRICE_SHIELD_POLICY, blacklistDomains: ["shielded-low.example"] }),
    }).kv);
    const detail = await (await get(env)).json() as { ok: boolean; observations?: unknown };
    expect(detail.ok).toBe(true);
    expect(detail.observations).toBeUndefined();
    expect((await get(env, "shielded-low.example")).status).toBe(403);
  });

  it("applies Worker SQL to real SQLite and joins D1 to the masked snapshot without promotion", async () => {
    const sqliteModule = "node:sqlite";
    const fsModule = "node:fs";
    const { DatabaseSync } = await import(/* @vite-ignore */ sqliteModule);
    const { readFileSync } = await import(/* @vite-ignore */ fsModule);
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(readFileSync(new URL("../migrations/0009_postlogin_telemetry_and_procurement.sql", import.meta.url), "utf8"));
      const env = { ...buildTestEnv(createMemoryKv().kv), INGEST_SECRET: "local-test" };
      env.DB = {
        prepare(sql: string) {
          return { bind: (...args: unknown[]) => ({
            first() { throw new Error("D1_ERROR: snapshot fallback"); },
            all() { return { results: db.prepare(sql).all(...args) }; },
          }) };
        },
        async batch(stmts: Array<{ all: () => unknown }>) { return stmts.map(s => s.all()); },
      } as unknown as D1Database;
      expect((await post(env, { kind: "postlogin_l1", rows: [profile], monitors: [channel] })).status).toBe(200);
      expect((await post(env, { kind: "postlogin_l1", rows: [[...profile.slice(0, 3), 9, ...profile.slice(4)]] })).status).toBe(200);
      const spot = [dom, "g", "m", "stream", stamp, "L3", 90, null, 42, 140, 1, null];
      expect((await post(env, { kind: "spot_verifications", rows: [spot, spot] })).status).toBe(200);
      expect((await post(env, { kind: "procurement_ledger", rows: [ledger] })).status).toBe(200);
      const res = await get(env);
      expect(res.status).toBe(200);
      const body = await res.json() as { observations: unknown };
      expect(body).toMatchObject({
        station: { score: 88 },
        observations: {
          affectsScore: false,
          l1: { concurrency: 3, logged_in_groups: ["g"], channels: [{ timeline: [{ latency_ms: 200 }] }] },
          spots: [{ tier: "L3", ttft_ms: 140 }],
          procurement: [{ tier: "L4", receipt_tri_match_ok: 1 }],
        },
      });
      expect(JSON.stringify(body.observations)).not.toContain(dom);
      expect(JSON.stringify(body.observations)).not.toContain("run_id");
      const candidate = { domain: dom, group: "g", kind: "token", score: 60, loggedIn: false };
      const projects = {
        match: { modelSlug: "m", runId: "r", seedRows: [candidate] },
        wrongRun: { modelSlug: "m", runId: "different", seedRows: [candidate] },
        wrongGroup: { modelSlug: "m", runId: "r", seedRows: [{ ...candidate, group: "other" }] },
      };
      await env.AUTH_KV!.put(KV_PROCUREMENT_STATE_KEY, JSON.stringify({ projectOverrides: projects }));
      const matched = await loadProcurementWorkspace(env, "match");
      expect(matched.rows[0]).toMatchObject({ score: 60, stage: "shortlisted", ledgerEvidence: { tier: "L4" } });
      for (const id of ["wrongRun", "wrongGroup"]) {
        const other = await loadProcurementWorkspace(env, id);
        expect(other.rows).toHaveLength(1);
        expect(other.rows[0]?.ledgerEvidence).toBeUndefined();
      }
    } finally {
      db.close();
    }
  });
});
