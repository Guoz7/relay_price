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
      [
        "deepseek-v4.1-flash-1214", "deepseek-v4.1-flash-1214", "deepseek-v4.1-flash-1214", "deepseek", 0,
        1.0, 4.0, 0.02, 194, 3.81, 0.54, "api.odys.work", "api.odys.work",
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

  const marketDs1214 = {
    schema: 1,
    slug: "deepseek-v4.1-flash-1214",
    rows: [
      [0, "default", 1.0, 0, 0, 0.8, 3.2, 0.08, null, 3.81, 60.0, 0],
    ],
  };

  const map: Record<string, unknown> = {
    "/_internal_snap/core.json": core,
    "/_internal_snap/stations.json": stations,
    "/_internal_snap/models.json": models,
    "/_internal_snap/market-deepseek-v4.1-flash.json": marketDs,
    "/_internal_snap/market-deepseek-v4.1-flash-1214.json": marketDs1214,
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

    // 8. Non-flagship model with bundled market-<slug>.json (e.g. deepseek-v4.1-flash-1214) serves directly from snapshot
    const m1214Resp = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/market?model=deepseek-v4.1-flash-1214", { headers }),
      env,
    );
    expect(m1214Resp.status).toBe(200);
    const m1214Json = (await m1214Resp.json()) as {
      ok: boolean;
      model: { slug: string; stationCount: number };
      rows: Array<{ quote: { modelSlug: string } }>;
    };
    expect(m1214Json.ok).toBe(true);
    expect(m1214Json.model.slug).toBe("deepseek-v4.1-flash-1214");
    expect(m1214Json.rows).toHaveLength(1);
    expect(m1214Json.rows[0]!.quote.modelSlug).toBe("deepseek-v4.1-flash-1214");
  });

  it("never silently falls back to flagship claude-sonnet-5-5 when an explicit model is absent from D1", async () => {
    const emptyDb = {
      prepare: (sql: string) => {
        const stmt = {
          bind: () => stmt,
          first: async () => {
            if (sql.includes("FROM models WHERE")) return null;
            if (sql.includes("total_indexed")) {
              return { total_indexed: 10, active_gateways: 10, priced_stations: 5, verified_stations: 1, flagged_stations: 0 };
            }
            if (sql.includes("total_matched")) return { total_matched: 0, verified_cnt: 0, free_cnt: 0 };
            if (sql.includes("FROM meta")) return { value: "2026-12-16T00:00:00Z" };
            return null;
          },
          all: async () => {
            if (sql.includes("WHERE is_flagship = 1")) {
              return {
                results: [
                  {
                    slug: "claude-sonnet-5-5",
                    canonical: "claude-sonnet-5-5",
                    display_name: "Claude Sonnet 5.5",
                    family: "claude",
                    station_count: 3000,
                    official_in_cny: 13.34,
                    official_out_cny: 66.7,
                    official_cache_cny: 0.667,
                    median_monthly_cny: 19.44,
                  },
                ],
              };
            }
            return { results: [] };
          },
          run: async () => ({ success: true }),
          raw: async () => [],
        };
        return stmt;
      },
      batch: async () => [],
      exec: async () => ({}),
      dump: async () => new ArrayBuffer(0),
    } as unknown as D1Database;

    const env = {
      DB: emptyDb,
      ASSETS: createMockSnapshotAssets(),
      SHIELD_SECRET: "test-shield-secret",
      SESSION_SECRET: "test-session-secret",
    } as unknown as Env;

    const sessResp = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/session/ping", {
        headers: {
          "User-Agent": BROWSER_UA,
          Origin: "https://relay-price-v2.pages.dev",
          "Sec-Fetch-Site": "same-origin",
        },
      }),
      env,
    );
    expect(sessResp.status).toBe(200);
    const cookie = (sessResp.headers.get("set-cookie") || "").split(";")[0]!;
    const resp = await app.fetch(
      new Request("https://relay-price-v2.pages.dev/api/v1/market?model=custom-model-1214-missing", {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
      }),
      env,
    );
    expect(resp.status).toBe(200);
    const json = (await resp.json()) as { ok: boolean; model: { slug: string; stationCount: number }; rows: unknown[] };
    expect(json.ok).toBe(true);
    expect(json.model.slug).toBe("custom-model-1214-missing");
    expect(json.model.stationCount).toBe(0);
    expect(json.rows).toHaveLength(0);
  });
});
