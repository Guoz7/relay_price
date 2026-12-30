import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AnalyticsAtlasSnapshotSchema, type AnalyticsAtlasSnapshot } from "@relay/shared";
import app from "../index.js";

const SNAP_DIR = path.resolve(__dirname, "../../../web/public/_internal_snap");
const ATLAS_PATH = path.join(SNAP_DIR, "analytics-atlas.json");
const PIPELINE_PATH = path.join(SNAP_DIR, "pipeline-manifest.json");

const FIXTURE_ATLAS: AnalyticsAtlasSnapshot = {
  schema: "analytics_atlas_v1",
  generatedAt: "2026-12-30T04:00:00Z",
  dataVersion: "20261230T040000Z",
  freshness: {
    builtAt: "2026-12-30T04:00:00Z",
    marketAt: "2026-12-30T03:30:00Z",
    timeseriesRange: "2026-11-29..2026-12-29",
    verificationsAt: "2026-12-30T01:08:00Z",
    trafficAt: "2026-12-30T01:21:00Z",
    liveBenchAt: "2026-12-27T11:17:00Z",
    stressAt: "2026-12-23T07:13:00Z",
    postloginAt: "2026-12-26T08:10:00Z",
    deliveryAt: "2026-12-23T07:13:00Z",
    livenessAt: "2026-12-30T01:08:24Z",
    noticesAt: "2026-12-30T04:00:00Z",
    configChangesAt: "2026-12-29T09:16:28Z",
  },
  meta: {
    activeStations: 16609,
    totalStations: 21189,
    modelP50: 42,
    modelP90: 185,
    tsCalDays: 31,
    tsSampledDays: 24,
    lbRuns: 246,
    vEvents: 13641,
    vStations: 1708,
    vSources: 13,
  },
  verdicts: {
    authentic: 181,
    verified_live: 549,
    suspect: 682,
    downgraded: 276,
    fake: 20,
  },
  allSources: [
    ["llmtest", 571],
    ["aisuce", 325],
    ["agentied", 267],
  ],
  frontier: [
    {
      slug: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      fam: "Anthropic",
      cur: "$4/$20",
      note: "",
      offIn: 29.2,
      p25: 4.0,
      p50: 7.2,
      n: 5591,
      aa: 59.1,
      coding: 46.9,
      vals: 62.0,
      saveP50: 75.3,
      saveP25: 86.3,
    },
  ],
  timeseries: {
    "claude-opus-5-5": {
      label: "Claude Opus 5.5",
      offIn: 29.2,
      cur: "$4/$20",
      note: "",
      calDays: 31,
      sampledDays: 24,
      pts: [["2026-12-29", 4.0, 6.6, 12.0, 4426]],
    },
  },
  namedBench: {
    "claude-sonnet-5-5": {
      label: "Claude Sonnet 5.5",
      offIn: 14.6,
      cur: "$2/$10",
      rows: [
        {
          d: "example.com",
          rawM: "claude-sonnet-5-5",
          inCny: 3.6,
          grp: "default",
          pMatch: "exact_group",
          tps: 82.4,
          ttft: 1950,
          lat: 3420,
          pass12: 100,
          consTxt: "12/12",
          up24: 99.2,
          cachePct: 99.4,
          hasLocal: true,
          verdict: "authentic",
        },
      ],
    },
  },
  marketVote: [
    {
      slug: "deepseek-v4.1-flash",
      rwT: 76.13,
      orT: 120.5,
      sr24: 98.51,
      req24M: 12.4,
      sites: 5584,
    },
  ],
  stress: {
    probed: 351,
    waves: [
      { n: 3, pass: 79, tested: 95 },
      { n: 8, pass: 69, tested: 73 },
      { n: 15, pass: 46, tested: 50 },
    ],
    rl429: 21,
    billOk: 75,
    billMeas: 86,
    billOver: 11,
    errFalse: 151,
    errTrue: 0,
    errUnk: 200,
    top: [],
  },
  cache: {
    total: 101,
    ok: 86,
    ge90Runs: 31,
    ge90Doms: 24,
    zeroRuns: 41,
    runs: [],
    top: [],
  },
  supply: {
    union4: 14033,
    all4: 4249,
    upset: [{ bits: [1, 1, 1, 1], n: 4249, lbl: "OpenAI + Claude + Gemini + DeepSeek" }],
    onlineN: 1447,
    offlineTopupN: 1176,
    onLe1: 942,
    onLe10: 402,
    onLe50: 68,
    onGt50: 35,
    payN: 2003,
    pays: { alipay: 1732, wechat: 994, card: 192, crypto: 171 },
    bonusN: 1782,
    bonusObs: 985,
    checkin: 942,
    peakN: 7533,
    peak99: 5129,
    peak70: 332,
    peakLow: 2072,
    ageN: 6403,
    age2y: 764,
    age1y: 573,
    age6m: 2427,
    ageNew: 2639,
  },
  ops: {
    lastRunAt: "2026-12-30T01:08:24Z",
    lastRunMode: "local_3bucket",
    lastRunOk: 254,
    lastRunFail: 746,
    lastRunDomains: 1000,
    universeTotal: 87906,
    universeHealth: { ok: 51480, warn1_2: 6683, degraded3_5: 400, down6_15: 2588, deadGt15: 26755 },
    activeTotal: 17229,
    activeHealth: { ok: 16486, warn1_2: 682, degraded3_5: 26, downGt5: 35 },
    probeDaily: [["2026-12-30", 1000]],
    errorReasons: [["HTTP 404", 14262]],
    recentOutages: [],
    statusPages: { total: 865, operational: 473, degraded: 231, observed: 161, updatedAt: "2026-12-20T14:56:22Z" },
    activeProbes: { total: 28, healthy: 1, degraded: 4, down: 23, updatedAt: "2026-12-29T21:16:54Z", rows: [] },
    configChanges: {
      totalDomains: 3836,
      totalEvents: 12073,
      byType: { groupRatio: 10773, topupRate: 783, fxRate: 517 },
      daily: [["2026-12-29", 1105]],
      recent: [],
    },
    notices: {
      trackedStations: 14560,
      updatedTotal: 2205,
      newTotal: 2795,
      signalCounts: [["调价/折扣", 979]],
      daily: [["2026-12-29", 2100, 1400]],
      recentUpdates: [],
      highSignal: [],
    },
  },
};

function makeMockEnv(opts: { missingAtlas?: boolean } = {}) {
  const atlasText =
    !opts.missingAtlas && fs.existsSync(ATLAS_PATH)
      ? fs.readFileSync(ATLAS_PATH, "utf-8")
      : opts.missingAtlas
        ? null
        : JSON.stringify(FIXTURE_ATLAS);
  const pipelineText = fs.existsSync(PIPELINE_PATH) ? fs.readFileSync(PIPELINE_PATH, "utf-8") : null;

  return {
    ADMIN_SECRET: "test-admin-secret-999",
    ASSETS: {
      fetch: async (req: Request) => {
        const url = new URL(req.url);
        if (url.pathname === "/_internal_snap/analytics-atlas.json" && atlasText) {
          return new Response(atlasText, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.pathname === "/_internal_snap/pipeline-manifest.json" && pipelineText) {
          return new Response(pipelineText, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    },
  } as never;
}

describe("admin analytics control-panel endpoint & snapshot", () => {
  it("validates AnalyticsAtlasSnapshotSchema against fixture and live snapshot when present", () => {
    expect(AnalyticsAtlasSnapshotSchema.safeParse(FIXTURE_ATLAS).success).toBe(true);

    if (fs.existsSync(ATLAS_PATH)) {
      const raw = JSON.parse(fs.readFileSync(ATLAS_PATH, "utf-8"));
      const parsed = AnalyticsAtlasSnapshotSchema.safeParse(raw);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.frontier.length).toBeGreaterThanOrEqual(10);
        expect(parsed.data.allSources.length).toBeGreaterThanOrEqual(10);
        expect(parsed.data.marketVote.length).toBeGreaterThanOrEqual(5);
        // Strict model isolation (Sonnet 5.5 must not contain 4.x rows)
        const s55 = parsed.data.namedBench["claude-sonnet-5-5"];
        const s46 = parsed.data.namedBench["claude-sonnet-4-6"];
        expect(s55).toBeDefined();
        expect(s46).toBeDefined();
        expect(s55!.rows.every((r) => !r.rawM.includes("4-5") && !r.rawM.includes("4-6"))).toBe(true);
        expect(s46!.rows.length).toBeGreaterThan(0);
        // Live ops & site dynamics checks
        expect(parsed.data.ops).toBeDefined();
        expect(parsed.data.ops!.universeTotal).toBeGreaterThan(50_000);
        expect(parsed.data.ops!.activeTotal).toBeGreaterThan(10_000);
        expect(parsed.data.ops!.notices.trackedStations).toBeGreaterThan(5_000);
        expect(parsed.data.ops!.configChanges.totalEvents).toBeGreaterThan(1_000);
      }
    }
  });

  it("blocks external direct access to /_internal_snap/analytics-atlas.json with 403", async () => {
    const res = await app.request(
      "https://agentied.work/_internal_snap/analytics-atlas.json",
      { method: "GET" },
      makeMockEnv(),
    );
    expect(res.status).toBe(403);
  });

  it("rejects unauthorized access to /api/v1/admin/analytics with 401", async () => {
    const res = await app.request(
      "https://agentied.work/api/v1/admin/analytics",
      { method: "GET" },
      makeMockEnv(),
    );
    expect(res.status).toBe(401);
  });

  it("returns 503 when analytics-atlas snapshot is missing", async () => {
    const res = await app.request(
      "https://agentied.work/api/v1/admin/analytics",
      {
        method: "GET",
        headers: { Authorization: "Bearer test-admin-secret-999" },
      },
      makeMockEnv({ missingAtlas: true }),
    );
    expect(res.status).toBe(503);
  });

  it("serves typed atlas + pipeline manifest to authenticated admin without touching D1", async () => {
    const res = await app.request(
      "https://agentied.work/api/v1/admin/analytics",
      {
        method: "GET",
        headers: { Authorization: "Bearer test-admin-secret-999" },
      },
      makeMockEnv(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { ok: boolean; atlas?: { schema: string; frontier: unknown[] } };
    expect(body.ok).toBe(true);
    expect(body.atlas?.schema).toBe("analytics_atlas_v1");
    expect((body.atlas?.frontier ?? []).length).toBeGreaterThanOrEqual(1);
  });
});
