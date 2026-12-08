import { beforeEach, describe, expect, it } from "vitest";
import app from "./index.js";
import type { Env } from "./env.js";
import { resetDataVersionCacheForTests } from "./cache.js";
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function createQuotaExceededDb(): D1Database {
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

function createMockSnapshotAssets(): Fetcher {
  const core = {
    schema: 1,
    dataVersion: "snap-test-v1",
    updatedAt: "2026-12-08T06:00:00Z",
    corpus: {
      totalIndexed: 22320,
      activeGateways: 22195,
      pricedStations: 4291,
      totalModels: 17754,
      verifiedStations: 505,
      flaggedStations: 125,
      freeStations: 2962,
    },
    flagships: [
      {
        slug: "deepseek-v4.1-flash",
        canonical: "deepseek-v4.1-flash",
        displayName: "DeepSeek V4.1 Flash",
        family: "deepseek",
        stationCount: 3646,
        officialInCny: 2.0,
        officialOutCny: 8.0,
        officialCacheCny: 0.2,
        medianMonthlyCny: 3.2,
      },
    ],
    families: [{ id: "deepseek", count: 120 }],
    adSlots: [
      {
        id: 1,
        placement: "hero_spotlight",
        badge: "自营主力",
        title: "Agentied API · DeepSeek 主营按量中转",
        subtitle: "主推 DeepSeek 按量计费",
        targetUrl: "https://agentied.top/",
        stationDomain: "agentied.top",
        promoCode: null,
        ctaLabel: "访问 Agentied",
        accent: "blue",
        priority: 10,
        isActive: true,
        startsAt: null,
        endsAt: null,
        updatedAt: "2026-12-08T11:15:00Z",
      },
    ],
    changes: [
      [1, "api.odys.work", "Odys API", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "down", 2.0, 1.2, -40, "2026-12-08T10:00:00Z"],
    ],
    verifications: {},
  };

  const stations = {
    schema: 1,
    rows: [
      [
        "api.odys.work", "Odys API", "A", 86.5, 2, "active", 18, "", 100, 638, 920,
        "oooooooooooo", 120000, 400, 100, 35, 80, 1.0, "L2+", 55.2, 610, 0.82, 43, 2, 95,
        24.0, 6.0, 30.0, 18.66, 3.0, 12.0, 6.35, 1.2, 4.8,
        "90,85,88,80,82,92,84", "2026-12-08T06:00:00Z", "2026-12-08T06:00:00Z", "", 3, 4.8, "", "1:1",
      ],
    ],
  };

  const models = {
    schema: 1,
    rows: [
      [
        "deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1,
        2.0, 8.0, 0.2, 3646, 3.2, 0.5, "api.odys.work", "api.odys.work",
      ],
    ],
  };

  const marketDs = {
    schema: 1,
    slug: "deepseek-v4.1-flash",
    rows: [
      [0, "default", 1.0, 0, 0, 1.2, 4.8, 0.12, null, 6.35, 95.2, 0],
    ],
  };

  const map: Record<string, unknown> = {
    "/_internal_snap/core.json": core,
    "/_internal_snap/stations.json": stations,
    "/_internal_snap/models.json": models,
    "/_internal_snap/market-deepseek-v4.1-flash.json": marketDs,
  };

  return {
    fetch: async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
      if (url.pathname in map) {
        return new Response(JSON.stringify(map[url.pathname]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  } as unknown as Fetcher;
}

describe("internal snapshot engine & D1 quota resilience", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetDataVersionCacheForTests();
  });

  it("strictly blocks external HTTP access to /_internal_snap/*", async () => {
    const env = {
      DB: createQuotaExceededDb(),
      ASSETS: createMockSnapshotAssets(),
      SHIELD_SECRET: "test-shield-secret",
    } as unknown as Env;

    const resp = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/_internal_snap/core.json", {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(resp.status).toBe(403);
    const body = (await resp.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toBe("forbidden");
  });

  it("keeps all core APIs online with 0 D1 reads when D1 throws daily row read limit error", async () => {
    const authToken = "b".repeat(64);
    const env = {
      DB: createQuotaExceededDb(),
      ASSETS: createMockSnapshotAssets(),
      SHIELD_SECRET: "test-shield-secret",
      AUTH_KV: {
        get: async (key: string) =>
          key.startsWith("s:") ? { username: "tester@gmail.com", expires_at: "2099-01-01T00:00:00Z" } : null,
        put: async () => undefined,
      } as unknown as KVNamespace,
    } as unknown as Env;

    // 1. Mint legitimate session cookie
    const pingResp = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/session/ping", {
        headers: {
          "User-Agent": BROWSER_UA,
          Origin: "https://relay-price-v2.pages.dev",
          "Sec-Fetch-Site": "same-origin",
        },
      }),
      env,
    );
    expect(pingResp.status).toBe(200);
    const cookie = (pingResp.headers.get("set-cookie") || "").split(";")[0]!;
    expect(cookie).toContain("rp_s=");

    const headers = {
      "User-Agent": BROWSER_UA,
      Cookie: cookie,
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Auth": authToken,
    };

    // 2. /api/health
    const healthResp = await app.fetch(new Request("https://relay-price-v2.pages.dev/api/health", { headers }), env);
    expect(healthResp.status).toBe(200);
    const healthJson = (await healthResp.json()) as { ok: boolean; snapshotReady: boolean };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.snapshotReady).toBe(true);

    // 3. /api/v1/ads
    const adsResp = await app.fetch(new Request("https://relay-price-v2.pages.dev/api/v1/ads", { headers }), env);
    expect(adsResp.status).toBe(200);
    const adsJson = (await adsResp.json()) as { ok: boolean; slots: Array<{ targetUrl: string }> };
    expect(adsJson.slots[0]?.targetUrl).toBe("https://agentied.top/");

    // 4. /api/v1/market (masked domain + siteToken + corpus)
    const mResp = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/market?model=deepseek-v4.1-flash", { headers }),
      env,
    );
    expect(mResp.status).toBe(200);
    const mJson = (await mResp.json()) as {
      ok: boolean;
      corpus: { totalIndexed: number };
      rows: Array<{ domain: string; siteToken: string }>;
    };
    expect(mJson.ok).toBe(true);
    expect(mJson.corpus.totalIndexed).toBe(22320);
    expect(mJson.rows).toHaveLength(1);
    expect(mJson.rows[0]!.domain).toContain("*");
    expect(mJson.rows[0]!.siteToken).toMatch(/^rp_/);

    const siteToken = mJson.rows[0]!.siteToken;

    // 5. /api/v1/market/row-detail
    const rdResp = await app.fetch(
      new Request(
        `https://relay-price-v2.pages.dev/api/v1/market/row-detail?token=${encodeURIComponent(siteToken)}&model=deepseek-v4.1-flash`,
        { headers },
      ),
      env,
    );
    expect(rdResp.status).toBe(200);
    const rdJson = (await rdResp.json()) as { ok: boolean; quotes: unknown[] };
    expect(rdJson.ok).toBe(true);
    expect(rdJson.quotes).toHaveLength(1);

    // 6. /api/v1/leaderboard, /models, /changes, /trust, /search, /sites/:token, /reveal
    for (const path of [
      "/api/v1/leaderboard",
      "/api/v1/models",
      "/api/v1/changes",
      "/api/v1/trust",
      "/api/v1/search?q=odys",
      `/api/v1/sites/${encodeURIComponent(siteToken)}`,
      `/api/v1/sites/${encodeURIComponent(siteToken)}/quotes`,
      `/api/v1/sites/${encodeURIComponent(siteToken)}/history`,
      `/api/v1/sites/${encodeURIComponent(siteToken)}/reviews`,
    ]) {
      const r = await app.fetch(new Request(`https://relay-price-v2.pages.dev${path}`, { headers }), env);
      expect(r.status, `GET ${path} should stay 200 under D1 quota error`).toBe(200);
      const j = (await r.json()) as { ok: boolean };
      expect(j.ok).toBe(true);
    }

    // 7. POST /api/v1/reveal still works under D1 quota error (uses snapshot + isolate rate limiter)
    const revResp = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/reveal", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json", Origin: "https://relay-price-v2.pages.dev" },
        body: JSON.stringify({ token: siteToken, intent: "visit" }),
      }),
      env,
    );
    expect(revResp.status).toBe(200);
    const revJson = (await revResp.json()) as { ok: boolean; domain: string; goUrl: string };
    expect(revJson.ok).toBe(true);
    expect(revJson.domain).toBe("api.odys.work");
    expect(revJson.goUrl).toMatch(/^\/go\//);
  });
});
