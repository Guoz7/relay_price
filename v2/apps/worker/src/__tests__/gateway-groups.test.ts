import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import { invalidatePartnerCache } from "../lib/partners.js";
import { invalidatePriceShieldCache } from "../lib/price-shield.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function createQuotaExceededDb(): D1Database {
  const err = new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.");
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

function makeStationTuple(opts: {
  domain: string;
  name: string;
  status: "active" | "gateway";
  score: number;
  groupCount: number;
  claudeMon?: number | null;
  topupPrice?: number | null;
  trafficRank?: number | null;
}) {
  const ts = new Date(Date.now() - 3_600_000).toISOString();
  const isActive = opts.status === "active";
  return [
    opts.domain, // 0
    opts.name, // 1
    isActive ? "A" : "C", // 2
    opts.score, // 3
    isActive ? 1 : 0, // 4
    opts.status, // 5
    isActive ? 16 : 0, // 6
    null, // 7
    isActive ? 99.5 : null, // 8
    isActive ? 500 : null, // 9
    isActive ? 800 : null, // 10
    isActive ? "oooooooooooo" : "............", // 11
    opts.trafficRank ?? null, // 12
    200, // 13
    100, // 14
    null, // 15
    null, // 16
    opts.topupPrice ?? null, // 17
    "L0", // 18
    null, // 19
    null, // 20
    null, // 21
    isActive ? 10 : 0, // 22 model_count
    opts.groupCount, // 23 group_count (0 for blank gateway, N for verified Sub2API groups)
    null, // 24
    opts.claudeMon ?? null, // 25
    opts.claudeMon != null ? 2.0 : null, // 26
    opts.claudeMon != null ? 10.0 : null, // 27
    null, // 28
    null, // 29
    null, // 30
    null, // 31
    null, // 32
    null, // 33
    "50,50,50,50,50,50,50", // 34
    ts, // 35
    ts, // 36
    null, // 37
    0, // 38
    null, // 39
    "", // 40
    opts.groupCount > 0 && !isActive ? "已采录分组倍率（未公开单模型价目表）" : "", // 41
  ];
}

function buildGatewayAssets(): Fetcher {
  const ts = new Date(Date.now() - 3_600_000).toISOString();
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "gw-groups-test-v1",
      updatedAt: ts,
      corpus: {
        totalIndexed: 3,
        activeGateways: 3,
        pricedStations: 1,
        gatewayOnly: 2,
        gatewayWithGroups: 1,
        totalModels: 1,
        verifiedStations: 0,
        flaggedStations: 0,
        freeStations: 0,
      },
      flagships: [
        {
          slug: "claude-sonnet-5-5",
          canonical: "claude-sonnet-5-5",
          displayName: "Claude Sonnet 5.5",
          family: "claude",
          stationCount: 1,
          officialInCny: 20,
          officialOutCny: 100,
          officialCacheCny: 2,
          medianMonthlyCny: 20,
        },
      ],
      families: [{ id: "claude", count: 1 }],
      adSlots: [],
      changes: [],
      verifications: {},
    },
    "/_internal_snap/models.json": {
      schema: 1,
      rows: [
        ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 20, 100, 2, 1, 20, 20, "priced.example", "priced.example"],
      ],
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        makeStationTuple({ domain: "priced.example", name: "Priced Relay", status: "active", score: 80, groupCount: 2, claudeMon: 20, topupPrice: 1 }),
        makeStationTuple({ domain: "blank-gw.example", name: "Blank Gateway", status: "gateway", score: 0, groupCount: 0, trafficRank: 50000 }),
        makeStationTuple({ domain: "sub2-groups.example", name: "Sub2API Grouped", status: "gateway", score: 0, groupCount: 3, topupPrice: 1.5, trafficRank: 900000 }),
      ],
    },
    "/_internal_snap/evidence-stations.json": {
      schema: 3,
      updatedAt: ts,
      trackedModels: ["claude-sonnet-5-5"],
      s: {
        "sub2-groups.example": [
          10, // 0 minTopupCny
          ts, // 1 fetchedAt
          null, null, null, // 2..4 g1
          null, null, null, // 5..7 rate/trial
          0, // 8 regFlags
          ["alipay"], // 9 payMethods
          null, null, null, ts, null, // 10..14
          0, 0, "Sub2API", null, null, [], // 15..20
          [
            ["claude-fast", 0.15, 0, "Claude"],
            ["gpt-codex", 0.25, 0, "GPT/OpenAI · 套餐"],
            ["ds-main", 0.2, 0, "DeepSeek"],
          ], // 21 groupSummary
          null, null, null, 3, null, null, null,
        ],
      },
    },
    "/_internal_snap/charity-proof.json": { schema: 1, byDomain: {} },
    "/_internal_snap/station-dossier-extra.json": { schema: "station_dossier_extra_v1", generatedAt: ts, byDomain: {} },
  };
  return {
    async fetch(input: RequestInfo | URL) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url).pathname;
      if (path in files) {
        return new Response(JSON.stringify(files[path]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  } as unknown as Fetcher;
}

describe("closed Sub2API gateway group multipliers", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
    resetDataVersionCacheForTests();
    invalidatePartnerCache();
    invalidatePriceShieldCache();
  });

  function makeEnv(): Env {
    return {
      DB: createQuotaExceededDb(),
      ASSETS: buildGatewayAssets(),
      SESSION_SECRET: "test-gateway-groups-secret-0123456789",
    } as unknown as Env;
  }

  async function issueSession(env: Env): Promise<string> {
    const res = await app.request(
      "https://agentied.work/api/v1/session/ping",
      {
        headers: {
          "User-Agent": BROWSER_UA,
          Origin: "https://agentied.work",
          Referer: "https://agentied.work/",
          "Sec-Fetch-Site": "same-origin",
          "X-RP-Client": "web-v2",
        },
      },
      env,
    );
    const cookie = res.headers.get("set-cookie") || "";
    return cookie.split(";")[0] || "";
  }

  function browserHeaders(cookie: string): Record<string, string> {
    return {
      "User-Agent": BROWSER_UA,
      Origin: "https://agentied.work",
      Referer: "https://agentied.work/",
      "Sec-Fetch-Site": "same-origin",
      "X-RP-Client": "web-v2",
      Cookie: cookie,
    };
  }

  it("prioritizes verified-group gateways over blank gateways and preserves 0 groupCount", async () => {
    const env = makeEnv();
    const cookie = await issueSession(env);
    const res = await app.request(
      "https://agentied.work/api/v1/leaderboard?tier=gateway&sort=recommend",
      { headers: browserHeaders(cookie) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      summary: { gatewayWithGroupsCount?: number; gatewayOnlyCount?: number };
      rows: Array<{
        name: string;
        groupCount: number;
        topupPrice: number | null;
        dossier?: { groupSummary?: Array<{ group: string; ratio: number | null; desc: string | null }> };
      }>;
    };
    expect(body.summary.gatewayWithGroupsCount).toBe(1);
    expect(body.rows.length).toBe(2);
    // Verified Sub2API grouped station MUST rank ahead of blank gateway even with lower trafficRank
    expect(body.rows[0]?.name).toBe("Sub2API Grouped");
    expect(body.rows[0]?.groupCount).toBe(3);
    expect(body.rows[0]?.topupPrice).toBe(1.5);
    expect(body.rows[0]?.dossier?.groupSummary?.map((g) => [g.group, g.ratio, g.desc])).toEqual([
      ["claude-fast", 0.15, "Claude"],
      ["gpt-codex", 0.25, "GPT/OpenAI · 套餐"],
      ["ds-main", 0.2, "DeepSeek"],
    ]);
    // Blank gateway preserves exact groupCount = 0 (not coerced to 1!)
    expect(body.rows[1]?.name).toBe("Blank Gateway");
    expect(body.rows[1]?.groupCount).toBe(0);
  });

  it("makes verified-group gateway stations searchable via /api/v1/search while keeping blank gateways hidden", async () => {
    const env = makeEnv();
    const cookie = await issueSession(env);

    const hitRes = await app.request(
      "https://agentied.work/api/v1/search?q=sub2-groups",
      { headers: browserHeaders(cookie) },
      env,
    );
    expect(hitRes.status).toBe(200);
    const hitBody = (await hitRes.json()) as { stations: Array<{ name: string }> };
    expect(hitBody.stations.map((s) => s.name)).toEqual(["Sub2API Grouped"]);

    const missRes = await app.request(
      "https://agentied.work/api/v1/search?q=blank-gw",
      { headers: browserHeaders(cookie) },
      env,
    );
    expect(missRes.status).toBe(200);
    const missBody = (await missRes.json()) as { stations: Array<{ name: string }> };
    expect(missBody.stations).toEqual([]);
  });

  it("exposes verified Sub2API groups on /api/v1/sites/:domain without fabricating quotes", async () => {
    const env = makeEnv();
    const cookie = await issueSession(env);
    const res = await app.request(
      "https://agentied.work/api/v1/sites/sub2-groups.example",
      { headers: browserHeaders(cookie) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      station: {
        status: string;
        groupCount: number;
        modelCount: number;
        groups: Array<{ name: string; ratio: number; desc: string }>;
      };
      flagshipQuotes: unknown[];
    };
    expect(body.station.status).toBe("gateway");
    expect(body.station.modelCount).toBe(0);
    expect(body.station.groupCount).toBe(3);
    expect(body.flagshipQuotes).toEqual([]);
    expect(body.station.groups.map((g) => [g.name, g.ratio, g.desc])).toEqual([
      ["claude-fast", 0.15, "Claude"],
      ["gpt-codex", 0.25, "GPT/OpenAI · 套餐"],
      ["ds-main", 0.2, "DeepSeek"],
    ]);
  });
});
