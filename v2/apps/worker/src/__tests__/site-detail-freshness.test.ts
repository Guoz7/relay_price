import { describe, expect, it, beforeEach } from "vitest";
import { siteRoutes } from "../routes/sites.js";
import type { Env } from "../env.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";
import { resetCurationCacheForTests } from "../lib/curation.js";

function makeSnapshotAssets(snapFetchedAt: string, snapModelCount: number): Fetcher {
  const coreDoc = {
    schema: 1,
    dataVersion: "test-v1",
    updatedAt: snapFetchedAt,
    corpus: {
      totalIndexed: 10000,
      activeGateways: 9800,
      pricedStations: 9500,
      gatewayOnly: 300,
      closedStations: 0,
      totalModels: 100,
      verifiedStations: 100,
      flaggedStations: 10,
      freeStations: 50,
      anomalyQuotes: 0,
    },
    flagships: [],
    families: [{ id: "deepseek", count: 1 }],
    adSlots: [],
    changes: [],
    verifications: {},
  };

  // 42-element compact station tuple matching build_snapshots.py & snapshot.ts
  const stationRow = [
    "agentied.top", // 0 domain
    "Agentied API", // 1 name
    "A", // 2 grade
    88.5, // 3 score
    2, // 4 stage
    "active", // 5 status
    2, // 6 flags (hasFree)
    "", // 7 flagReason
    99.9, // 8 uptime30d
    320, // 9 medianMs
    510, // 10 p90Ms
    "llllllllllll", // 11 hbStrip
    50000, // 12 trafficRank
    400, // 13 domainAgeDays
    98, // 14 stabilityScore
    85, // 15 offPct
    15, // 16 cheaperPct
    1, // 17 topupPrice
    "L2+", // 18 verifLevel
    65, // 19 verifTps
    420, // 20 verifTtftMs
    0.9, // 21 verifCacheRate
    snapModelCount, // 22 modelCount
    5, // 23 groupCount
    90, // 24 cacheCoverage
    30, // 25 claudeMon
    3.96, // 26 claudeIn
    19.8, // 27 claudeOut
    15, // 28 gptMon
    2.2, // 29 gptIn
    11.0, // 30 gptOut
    1.2, // 31 dsMon
    0.088, // 32 dsIn
    0.35, // 33 dsOut
    "95,85,90,88,92,90,94", // 34 dimsCompact
    snapFetchedAt, // 35 fetchedAt
    snapFetchedAt, // 36 updatedAt
    "", // 37 brandCluster
    2, // 38 reviewCount
    4.5, // 39 reviewAvg
    "", // 40 customServerAddress
    "1:1 CNY", // 41 topupNote
  ];

  const files: Record<string, string> = {
    "/_internal_snap/core.json": JSON.stringify(coreDoc),
    "/_internal_snap/stations.json": JSON.stringify({ schema: 1, rows: [stationRow] }),
    "/_internal_snap/models.json": JSON.stringify({ schema: 1, rows: [] }),
    "/_internal_snap/evidence-stations.json": JSON.stringify({ schema: 1, s: {} }),
    "/_internal_snap/station-dossier-extra.json": JSON.stringify({ schema: 1, s: {} }),
  };

  return {
    fetch: async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url).pathname;
      const hit = files[pathname];
      if (!hit) return new Response("not found", { status: 404 });
      return new Response(hit, { status: 200, headers: { "Content-Type": "application/json" } });
    },
  } as unknown as Fetcher;
}

function makeMockDb(opts: {
  dbFetchedAt: string;
  dbModelCount: number;
  liveReviewCount?: number;
  liveReviewAvg?: number;
  quotaError?: boolean;
}): D1Database {
  const mkStmt = (sql: string) => ({
    bind: (..._args: unknown[]) => ({
      first: async <T,>(): Promise<T | null> => {
        if (opts.quotaError) throw new Error("D1_ERROR: exceeded free tier quota");
        if (sql.includes("FROM stations s")) {
          return {
            domain: "agentied.top",
            name: "Agentied API",
            score: 80,
            grade: "B",
            stage: 2,
            status: "active",
            is_flagged: 0,
            flag_reason: null,
            uptime_30d: 99,
            median_ms: 400,
            p90_ms: 600,
            hb_strip: "llllllllllll",
            traffic_rank: 50000,
            domain_age_days: 400,
            stability_score: 95,
            off_pct: 80,
            cheaper_pct: 20,
            topup_price: 1,
            topup_note: null,
            verif_level: "L2+",
            verif_tps: 60,
            verif_ttft_ms: 500,
            verif_cache_rate: 0.85,
            model_count: opts.dbModelCount,
            group_count: 3,
            has_free: 1,
            has_web_chat: 0,
            has_caveat_groups: 0,
            endpoints_json: "[]",
            tags_json: "[]",
            groups_json: "[]",
            dims_json: "[]",
            contacts_json: "{}",
            server_address: null,
            docs_url: null,
            fetched_at: opts.dbFetchedAt,
          } as T;
        }
        if (sql.includes("FROM reviews")) {
          return {
            cnt: opts.liveReviewCount ?? 0,
            avg_rating: opts.liveReviewAvg ?? null,
          } as T;
        }
        return null;
      },
      all: async <T,>(): Promise<{ results: T[] }> => {
        if (opts.quotaError) throw new Error("D1_ERROR: exceeded free tier quota");
        if (sql.includes("FROM station_daily_health")) {
          return {
            results: [
              { day_utc: "2026-12-25", checks_ok: 24, checks_total: 24, p50_ms: 310, p90_ms: 490 } as T,
            ],
          };
        }
        return { results: [] };
      },
    }),
  });
  return {
    prepare: (sql: string) => mkStmt(sql),
  } as unknown as D1Database;
}

describe("GET /sites/:domain snapshot vs D1 freshness precedence", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
  });

  it("serves fresher _internal_snap over stale D1 while preserving live D1 reviews and daily health", async () => {
    const env = {
      ASSETS: makeSnapshotAssets("2026-12-25T13:38:40Z", 151),
      DB: makeMockDb({
        dbFetchedAt: "2026-12-23T06:55:48Z",
        dbModelCount: 138,
        liveReviewCount: 7,
        liveReviewAvg: 4.86,
      }),
      SITE_ORIGIN: "https://agentied.work",
      SHIELD_ENABLED: "0",
      RP_SESSION_SECRET: "test-secret",
    } as unknown as Env;

    const res = await siteRoutes.request("/sites/agentied.top", {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      station: { fetchedAt: string; modelCount: number };
      reviewSummary: { count: number; avg: number | null };
      recentHealthDays: Array<{ dayUtc: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.station.fetchedAt).toBe("2026-12-25T13:38:40Z");
    expect(body.station.modelCount).toBe(151);
    expect(body.reviewSummary).toEqual({ count: 7, avg: 4.9 });
    expect(body.recentHealthDays).toHaveLength(1);
    expect(body.recentHealthDays[0]?.dayUtc).toBe("2026-12-25");
  });

  it("prefers D1 when D1 fetched_at is equal to or newer than _internal_snap", async () => {
    const env = {
      ASSETS: makeSnapshotAssets("2026-12-25T13:38:40Z", 151),
      DB: makeMockDb({
        dbFetchedAt: "2026-12-25T13:38:40Z",
        dbModelCount: 160,
      }),
      SITE_ORIGIN: "https://agentied.work",
      SHIELD_ENABLED: "0",
      RP_SESSION_SECRET: "test-secret",
    } as unknown as Env;

    const res = await siteRoutes.request("/sites/agentied.top", {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      station: { fetchedAt: string; modelCount: number };
    };
    expect(body.ok).toBe(true);
    expect(body.station.fetchedAt).toBe("2026-12-25T13:38:40Z");
    expect(body.station.modelCount).toBe(160);
  });

  it("gracefully serves _internal_snap when D1 throws a quota error", async () => {
    const env = {
      ASSETS: makeSnapshotAssets("2026-12-25T13:38:40Z", 151),
      DB: makeMockDb({
        dbFetchedAt: "2026-12-23T06:55:48Z",
        dbModelCount: 138,
        quotaError: true,
      }),
      SITE_ORIGIN: "https://agentied.work",
      SHIELD_ENABLED: "0",
      RP_SESSION_SECRET: "test-secret",
    } as unknown as Env;

    const res = await siteRoutes.request("/sites/agentied.top", {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      station: { fetchedAt: string; modelCount: number };
    };
    expect(body.ok).toBe(true);
    expect(body.station.fetchedAt).toBe("2026-12-25T13:38:40Z");
    expect(body.station.modelCount).toBe(151);
  });
});
