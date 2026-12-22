import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import { loadSiteObservations, resetProcurementCacheForTests } from "../lib/procurement-store.js";
import { loadLiveRateOverrides, resetRateOverrideCacheForTests } from "../lib/rate-overrides.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

function createMemoryKv(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const kv = {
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
      return { keys: [], list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
  return { kv, store };
}

function createMockDb(): D1Database {
  const err = new Error("D1_ERROR: daily row read limit exceeded");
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

function createMockAssets(files: Record<string, unknown>): Fetcher {
  return {
    async fetch(req: Request | string) {
      const url = typeof req === "string" ? req : req.url;
      const pathname = new URL(url).pathname;
      const name = pathname.replace(/^\/_internal_snap\//, "");
      if (name in files) {
        return new Response(JSON.stringify(files[name]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  } as unknown as Fetcher;
}

function makeStationRow(domain: string, name: string, score: number, topupPrice: number | null) {
  const row: unknown[] = new Array(46).fill(null);
  row[0] = domain;
  row[1] = name;
  row[2] = "A";
  row[3] = score;
  row[4] = 1;
  row[5] = "active";
  row[6] = 0;
  row[8] = 99.7;
  row[17] = topupPrice;
  row[18] = "L0";
  row[37] = "2026-12-14T00:00:00Z";
  return row;
}

describe("Admin Enterprise Procurement Maintenance API & Internal Snapshot Isolation", () => {
  const ADMIN_SECRET = "test-admin-secret-proc-2026";

  beforeEach(() => {
    resetDataVersionCacheForTests();
    resetCurationCacheForTests();
    resetSnapshotCacheForTests();
    resetRateOverrideCacheForTests();
    resetProcurementCacheForTests();
  });

  function buildEnv() {
    const { kv, store } = createMemoryKv();
    const assets = createMockAssets({
      "procurement-catalog.json": {
        schema: 1,
        generatedAt: "2026-12-14T01:00:00Z",
        projects: [
          {
            meta: {
              id: "seedream-5.5-uncensored",
              modelSlug: "seedream-5.5-uncensored",
              title: "Seedream 5.5 无审查版",
              category: "image",
              runId: "proc-20261213T145855Z-4f0486ef",
              unitLabel: "元/次",
              officialCallCny: 0.5,
              officialInputCny: null,
              officialOutputCny: null,
              maxCallCny: 0.55,
              maxInputCny: 30,
              maxOutputCny: 90,
              monthlyVolume: 10000,
              agentiedStatus: "在售 ¥0.60/次（#162 503 故障）",
              retailPriceNote: "零售 ¥0.60/次",
              notes: "测试项目",
              activeStationsCount: 22,
              traps: [
                {
                  domain: "meinianda.top",
                  surfaceQuote: "¥0.25/次",
                  realFinding: "登录后已下架",
                  action: "淘汰",
                },
              ],
              updatedAt: "2026-12-14T01:00:00Z",
            },
            rows: [
              {
                domain: "wcf.coderapi.vip",
                rank: 1,
                score: 82.4,
                tier: "Stage 2.5 已登核实",
                kind: "call",
                group: "图片模型-doubao-seedream",
                rawModel: "doubao-seedream-5.5-nsfw",
                callCny: 0.12,
                inCny: null,
                outCny: null,
                cacheCny: null,
                rateGrade: "L-A",
                walletRate: 1.0,
                loggedIn: true,
                modelMissingPostLogin: false,
                testKeyReady: true,
                testKeyGroup: "图片模型-doubao-seedream",
                shotsCaptured: 4,
                verifiedNote: "登录实核 ¥0.12/次",
                uptime30d: 99.5,
                medianMs: 820,
                domainAgeDays: 210,
                modelCount: 185,
                trafficRank: null,
                clusterId: "independent",
                onboardingGate: "AUTO",
                minTopupCny: 1,
                payMethods: "alipay",
                contact: "QQ 123456",
                notice: "支持无限制生图",
              },
              {
                domain: "meinianda.top",
                rank: 2,
                score: 74.1,
                tier: "登录后已下架",
                kind: "call",
                group: "default",
                rawModel: "seedream-5.5-nsfw",
                callCny: 0.25,
                inCny: null,
                outCny: null,
                cacheCny: null,
                rateGrade: "L-A",
                walletRate: 1.0,
                loggedIn: true,
                modelMissingPostLogin: true,
                testKeyReady: false,
                testKeyGroup: "",
                shotsCaptured: 4,
                verifiedNote: "登录态未见该型号",
                uptime30d: 98.2,
                medianMs: 950,
                domainAgeDays: 140,
                modelCount: 95,
                trafficRank: null,
                clusterId: "independent",
                onboardingGate: "AUTO",
                minTopupCny: 5,
                payMethods: "alipay",
                contact: "",
                notice: "",
              },
            ],
          },
        ],
      },
      "stations.json": {
        schema: 1,
        rows: [makeStationRow("hub.media.example", "MediaHub", 88.5, 1.0)],
      },
      "evidence-stations.json": {
        stations: {
          "hub.media.example": { rateGrade: "L-A" },
        },
      },
      "market-veo-3.1.json": {
        slug: "veo-3.1",
        rows: [[0, "default", 0, 1, 1, null, null, null, 0.58, null, null, 0]],
      },
    });

    const env: Env = {
      DB: createMockDb(),
      AUTH_KV: kv,
      ASSETS: assets,
      ADMIN_SECRET,
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://relay.example",
      USD_CNY_RATE: "7.3",
      OFFICIAL_PLAN_CNY: "145",
    };
    return { env, store };
  }

  it("blocks external HTTP visitors from reading /_internal_snap/procurement-catalog.json with 403", async () => {
    const { env } = buildEnv();
    const res = await app.fetch(new Request("https://relay.example/_internal_snap/procurement-catalog.json"), env);
    expect(res.status).toBe(403);
  });

  it("rejects unauthenticated requests to /api/v1/admin/procurement with 401", async () => {
    const { env } = buildEnv();
    const res = await app.fetch(new Request("https://relay.example/api/v1/admin/procurement"), env);
    expect(res.status).toBe(401);
  });

  it("loads procurement workspace, persists supplier decisions, syncs L-A rate override, and creates custom projects", async () => {
    const { env } = buildEnv();
    const headers = {
      Authorization: `Bearer ${ADMIN_SECRET}`,
      "Content-Type": "application/json",
    };

    // 1. Load initial workspace
    const getRes = await app.fetch(new Request("https://relay.example/api/v1/admin/procurement", { headers }), env);
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      ok: boolean;
      projects: Array<{ id: string; counts: { verified: number; rejected: number } }>;
      rows: Array<{ domain: string; stage: string; discountPct: number | null }>;
    };
    expect(getBody.ok).toBe(true);
    expect(getBody.projects).toHaveLength(1);
    expect(getBody.projects[0]?.counts.verified).toBe(1);
    expect(getBody.projects[0]?.counts.rejected).toBe(1);

    const wcfRow = getBody.rows.find((r) => r.domain === "wcf.coderapi.vip");
    const mndRow = getBody.rows.find((r) => r.domain === "meinianda.top");
    expect(wcfRow?.stage).toBe("stage25_verified");
    expect(wcfRow?.discountPct).toBe(76);
    expect(mndRow?.stage).toBe("trap_rejected");

    // 2. Promote wcf.coderapi.vip to gate3_primary with Bill X-Ray drift & syncLiveRateOverride
    const putDecRes = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement/decisions/seedream-5.5-uncensored/wcf.coderapi.vip", {
        method: "PUT",
        headers,
        body: JSON.stringify({
          stage: "gate3_primary",
          verifiedUnitCny: 0.12,
          verifiedRateCny: 1.0,
          minTopupCny: 1,
          payMethods: "alipay",
          pilotBudgetCny: 20,
          billDriftPct: 0.4,
          productionChannelId: "#168",
          adminNote: "替代 503 故障的 #162 susu.wiki",
          syncLiveRateOverride: true,
        }),
      }),
      env,
    );
    expect(putDecRes.status).toBe(200);
    const putDecBody = (await putDecRes.json()) as {
      ok: boolean;
      liveRateSync: { attempted: boolean; ok: boolean; confidence: string | null };
      rows: Array<{
        domain: string;
        stage: string;
        billVerdict: string | null;
        productionChannelId: string;
      }>;
    };
    const updatedWcf = putDecBody.rows.find((r) => r.domain === "wcf.coderapi.vip");
    expect(updatedWcf?.stage).toBe("gate3_primary");
    expect(updatedWcf?.billVerdict).toBe("PASS");
    expect(updatedWcf?.productionChannelId).toBe("#168");
    expect(putDecBody.liveRateSync).toEqual({ attempted: true, ok: true, confidence: "L-B" });

    // Verify station-wide live rate override synced as L-B (procurement_manual), NEVER forged L-A without paidEvidence
    const liveOverrides = await loadLiveRateOverrides(env);
    expect(liveOverrides.entries["wcf.coderapi.vip"]?.rateCny).toBe(1.0);
    expect(liveOverrides.entries["wcf.coderapi.vip"]?.grade).toBe("L-B");
    expect(liveOverrides.entries["wcf.coderapi.vip"]?.source).toBe("procurement_manual");

    // 3. Create a custom project dynamically hydrated from market-veo-3.1.json
    const putProjRes = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement/projects/veo-3.1-custom", {
        method: "PUT",
        headers,
        body: JSON.stringify({
          modelSlug: "veo-3.1",
          title: "Veo 3.1 视频补源专项",
          category: "video",
          unitLabel: "元/次",
          officialCallCny: 2.0,
          maxCallCny: 1.5,
          monthlyVolume: 2000,
        }),
      }),
      env,
    );
    expect(putProjRes.status).toBe(200);
    const putProjBody = (await putProjRes.json()) as {
      ok: boolean;
      activeProject: { id: string } | null;
      rows: Array<{ domain: string; effectiveUnitCny: number | null }>;
    };
    expect(putProjBody.activeProject?.id).toBe("veo-3.1-custom");
    expect(putProjBody.rows).toHaveLength(1);
    expect(putProjBody.rows[0]?.domain).toBe("hub.media.example");
    expect(putProjBody.rows[0]?.effectiveUnitCny).toBe(0.58);
  });

  it("allows authenticated admin account sessions (admin@agentied.work) without ADMIN_SECRET while rejecting non-admin accounts", async () => {
    const { env } = buildEnv();
    const proof = "a".repeat(64);
    const reg = async (username: string) => {
      const res = await app.fetch(
        new Request("https://relay.example/api/v1/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, authProof: proof, vaultSalt: "s".repeat(32) }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { token: string; user: { username: string; isAdmin?: boolean } };
    };

    const adminAuth = await reg("admin@agentied.work");
    expect(adminAuth.user.isAdmin).toBe(true);

    const meRes = await app.fetch(
      new Request("https://relay.example/api/v1/auth/me", {
        headers: { Authorization: `Bearer ${adminAuth.token}` },
      }),
      env,
    );
    expect(meRes.status).toBe(200);
    expect(((await meRes.json()) as { user: { isAdmin?: boolean } }).user.isAdmin).toBe(true);

    const adminProcRes = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement", {
        headers: { Authorization: `Bearer ${adminAuth.token}` },
      }),
      env,
    );
    expect(adminProcRes.status).toBe(200);

    const regularAuth = await reg("normal@gmail.com");
    expect(regularAuth.user.isAdmin).toBe(false);

    const nonAdminProcRes = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement", {
        headers: { Authorization: `Bearer ${regularAuth.token}` },
      }),
      env,
    );
    expect(nonAdminProcRes.status).toBe(401);
  });

  it("stores and serves sanitized admin inspect-cache snapshots while rejecting secrets", async () => {
    const { env } = buildEnv();
    const headers = {
      Authorization: `Bearer ${ADMIN_SECRET}`,
      "Content-Type": "application/json",
    };

    // Unauthenticated rejected
    const unauth = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement/inspect-cache/allapilink.com"),
      env,
    );
    expect(unauth.status).toBe(401);

    // Raw secret rejected
    const badPut = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement/inspect-cache/allapilink.com", {
        method: "PUT",
        headers,
        body: JSON.stringify({ loginOk: true, note: "sk-1234567890abcdef1234567890" }),
      }),
      env,
    );
    expect(badPut.status).toBe(400);

    // Sanitized payload stored and read back
    const goodPut = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement/inspect-cache/allapilink.com", {
        method: "PUT",
        headers,
        body: JSON.stringify({
          loginOk: true,
          systemName: "Allapilink",
          usableGroups: [{ group: "GPT-pro", description: "主力", ratio: 0.06 }],
          matchedModels: [{ modelName: "gpt-6.3-astra", kind: "token", bestGroup: "GPT-pro" }],
          tokens: [{ id: 1, name: "test", group: "GPT-pro", status: 1, unlimitedQuota: false, remainQuotaCny: 5, keyMasked: "sk-ab***cd" }],
        }),
      }),
      env,
    );
    expect(goodPut.status).toBe(200);

    const getCache = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement/inspect-cache/allapilink.com?modelSlug=gpt-6.3-astra", {
        headers,
      }),
      env,
    );
    expect(getCache.status).toBe(200);
    const cacheBody = (await getCache.json()) as {
      ok: boolean;
      loginOk: boolean;
      source: string;
      matchedModels: Array<{ modelName: string }>;
      tokens: Array<{ keyMasked: string }>;
    };
    expect(cacheBody.ok).toBe(true);
    expect(cacheBody.loginOk).toBe(true);
    expect(cacheBody.source).toBe("cloud_admin_cache");
    expect(cacheBody.matchedModels[0]?.modelName).toBe("gpt-6.3-astra");
    expect(cacheBody.tokens[0]?.keyMasked).toBe("sk-ab***cd");
  });

  it("aligns /api/v1/admin/overview corpus metrics with live core snapshot when D1 is stale/drifted", async () => {
    const { kv } = createMemoryKv();
    const staleDb = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first() {
            if (sql.includes("FROM stations")) {
              return {
                total_indexed: 24341,
                priced_active: 9579,
                gateway_only: 14695,
                closed_or_hidden: 0,
                flagged_count: 67,
                verified_count: 286,
              };
            }
            if (sql.includes("FROM models")) return { cnt: 17736 };
            if (sql.includes("FROM quotes")) return { cnt: 6241 };
            if (sql.includes("FROM station_governance")) return { governance_overrides: 3, unbound_mirrors: 1 };
            if (sql.includes("FROM outbound_clicks")) return { cnt: 42 };
            return null;
          },
          async all() {
            if (sql.includes("FROM meta")) {
              return {
                results: [
                  { key: "last_ingest_at", value: "2026-12-16T07:58:00Z" },
                  { key: "data_version", value: "20261216T075927Z" },
                ],
              };
            }
            return { results: [] };
          },
        };
      },
    } as unknown as D1Database;

    const env = {
      DB: staleDb,
      AUTH_KV: kv,
      ASSETS: createMockAssets({
        "core.json": {
          schema: 1,
          dataVersion: "20261216T123850Z",
          updatedAt: "2026-12-16T12:38:50Z",
          corpus: {
            totalIndexed: 30515,
            activeGateways: 30430,
            pricedStations: 5404,
            gatewayOnly: 25026,
            closedStations: 0,
            totalModels: 13550,
            verifiedStations: 306,
            flaggedStations: 85,
            freeStations: 2131,
            anomalyQuotes: 1120,
          },
          flagships: [],
          families: [],
          adSlots: [],
          changes: [],
          verifications: {},
        },
      }),
      ADMIN_SECRET: "test-admin-secret-999",
    } as unknown as Env;

    const res = await app.fetch(
      new Request("https://relay.example/api/v1/admin/overview", {
        headers: { Authorization: "Bearer test-admin-secret-999" },
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      source: string;
      counts: Record<string, number>;
      dataVersion: string;
      lastIngestAt: string;
    };
    expect(body.ok).toBe(true);
    expect(body.source).toBe("snapshot");
    expect(body.counts.totalIndexed).toBe(30515);
    expect(body.counts.pricedActive).toBe(5404);
    expect(body.counts.gatewayOnly).toBe(25026);
    expect(body.counts.flaggedCount).toBe(85);
    expect(body.counts.verifiedCount).toBe(306);
    expect(body.counts.totalModels).toBe(13550);
    expect(body.counts.anomalyQuotes).toBe(1120);
    expect(body.counts.governanceOverrides).toBe(3);
    expect(body.counts.unboundMirrors).toBe(1);
    expect(body.dataVersion).toBe("20261216T123850Z");
  });

  it("hydrates built-in procurement projects directly from the 选站 market-<slug>.json base without 120-row truncation", async () => {
    const { kv } = createMemoryKv();
    const extraStations = Array.from({ length: 135 }, (_, i) =>
      makeStationRow(`market-${i}.example`, `MarketSite ${i}`, 78 - (i % 15), 1.0),
    );
    const marketRows = extraStations.map((_, i) => [
      i,
      "default",
      0,
      1,
      1,
      null,
      null,
      null,
      Number((0.4 + i * 0.01).toFixed(4)),
      null,
      null,
      0,
    ]);
    const assets = createMockAssets({
      "procurement-catalog.json": {
        schema: 1,
        generatedAt: "2026-12-17T00:00:00Z",
        projects: [
          {
            meta: {
              id: "veo-3.1",
              modelSlug: "veo-3.1",
              title: "Veo 3.1 Builtin",
              category: "video",
              runId: "proc-veo-test",
              unitLabel: "元/次",
              officialCallCny: 2.0,
              officialInputCny: null,
              officialOutputCny: null,
              maxCallCny: 1.5,
              maxInputCny: null,
              maxOutputCny: null,
              monthlyVolume: 2000,
              agentiedStatus: "测试",
              retailPriceNote: "测试",
              notes: "测试",
              activeStationsCount: 10,
              traps: [],
              updatedAt: "2026-12-17T00:00:00Z",
            },
            rows: [
              {
                domain: "market-0.example",
                rank: 1,
                score: 88,
                tier: "Stage 2.5 已登核实",
                kind: "call",
                group: "default",
                rawModel: "veo-3.1",
                callCny: 0.4,
                inCny: null,
                outCny: null,
                cacheCny: null,
                rateGrade: "L-A",
                walletRate: 1.0,
                loggedIn: true,
                modelMissingPostLogin: false,
                testKeyReady: true,
                testKeyGroup: "default",
                shotsCaptured: 2,
                verifiedNote: "Stage 2.5 核定",
                uptime30d: 99.8,
                medianMs: 600,
                domainAgeDays: 200,
                modelCount: 50,
                trafficRank: null,
                clusterId: "independent",
                onboardingGate: "AUTO",
                minTopupCny: 1,
                payMethods: "alipay",
                contact: "",
                notice: "",
              },
            ],
          },
        ],
      },
      "stations.json": { schema: 1, rows: extraStations },
      "models.json": {
        schema: 1,
        list: [{ slug: "veo-3.1", stationCount: 135 }],
      },
      "evidence-stations.json": { stations: {} },
      "market-veo-3.1.json": { slug: "veo-3.1", rows: marketRows },
    });

    const env = {
      DB: createMockDb(),
      AUTH_KV: kv,
      ASSETS: assets,
      ADMIN_SECRET,
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://relay.example",
      USD_CNY_RATE: "7.3",
      OFFICIAL_PLAN_CNY: "145",
    } as unknown as Env;

    const res = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement?project=veo-3.1", {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      activeProject: {
        counts: { total: number; sopCore?: number; marketBase?: number };
      } | null;
      rows: Array<{ domain: string; sourceBase?: string; grade?: string | null; verifLevel?: string | null }>;
    };
    expect(body.ok).toBe(true);
    expect(body.rows.length).toBe(135);
    expect(body.activeProject?.counts.total).toBe(135);
    expect(body.activeProject?.counts.sopCore).toBe(1);
    expect(body.activeProject?.counts.marketBase).toBe(134);
    const first = body.rows.find((r) => r.domain === "market-0.example");
    const last = body.rows.find((r) => r.domain === "market-134.example");
    expect(first?.sourceBase).toBe("sop_verified");
    expect(first?.grade).toBe("A");
    expect(last?.sourceBase).toBe("market_base");
    expect(last?.grade).toBe("A");
  });

  it("loadSiteObservations surfaces sanitized publicTelemetry and summary even without D1 rows and masks domains", async () => {
    const assets = createMockAssets({
      "public-telemetry.json": {
        schema: 1,
        byDomain: {
          "secret-relay.example": {
            weekTokens: 14_000_000,
            perf24hReqs: 1200,
            perf24hSr: 98.4,
            annCount: 5,
            uptimeKuma: true,
            perfByModel: {
              "deepseek-v4.1-flash": {
                model: "deepseek-v4.1-flash",
                sr: 99.1,
                latMs: 720,
                tps: 68,
                reqs: 520,
                recentBars: [100, 99, 98],
              },
            },
          },
        },
      },
    });
    const mockDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => null,
          all: async () => ({ results: [] }),
        }),
      }),
      batch: async () => [
        {
          results: [
            {
              auth_state: "logged_in",
              source_type: "newapi",
              concurrency: 64,
              usd_to_cny_rate: 1.0,
              balance_visible: 1,
              logged_in_groups_json: JSON.stringify(["default", "secret-relay.example-vip"]),
              observed_at: "2026-12-17T05:00:00Z",
            },
          ],
        },
        {
          results: [
            {
              channel_name: "secret-relay.example-main",
              primary_model: "deepseek-v4.1-flash",
              scope: "default",
              availability_24h: 99.5,
              availability_7d: 99.1,
              primary_latency_ms: 420,
              ping_latency_ms: 110,
              timeline_json: JSON.stringify([1, 1, 1]),
              observed_at: "2026-12-17T05:00:00Z",
              uptime: 0.995,
              status: "active",
              cache_rate: 0.88,
            },
          ],
        },
        { results: [] },
        { results: [] },
      ],
    };
    const env = {
      DB: mockDb,
      AUTH_KV: createMemoryKv(),
      ASSETS: assets,
      ADMIN_SECRET,
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://relay.example",
      USD_CNY_RATE: "7.3",
      OFFICIAL_PLAN_CNY: "145",
    } as unknown as Env;

    const obs = await loadSiteObservations(env, "secret-relay.example");
    expect(obs).toBeDefined();
    expect(obs?.summary?.channelsCount).toBe(1);
    expect(obs?.summary?.avgAvail24h).toBe(99.5);
    expect(obs?.summary?.dailyAvgTokens).toBe(2_000_000);
    expect(obs?.summary?.perf24hSr).toBe(98.4);
    expect(obs?.publicTelemetry?.perfByModel[0]?.model).toBe("deepseek-v4.1-flash");
    expect(JSON.stringify(obs)).not.toContain("secret-relay.example");
  });

  it("syncs text official baselines from models.json and computes 80/20 weighted discountPct instead of stale catalog placeholders", async () => {
    const { kv } = createMemoryKv();
    const assets = createMockAssets({
      "models.json": {
        schema: 1,
        rows: [["glm-5.4", "glm-5.4", "glm-5.4", "glm", 0, 7.9717, 27.901, 1.9929, 804, 25.92, 1.04, "api.s3.ink", "api.s3.ink"]],
      },
      "procurement-catalog.json": {
        schema: 1,
        generatedAt: "2026-12-16T13:51:48Z",
        projects: [
          {
            meta: {
              id: "glm-5.4",
              modelSlug: "glm-5.4",
              title: "智谱 GLM-5.4",
              category: "text",
              runId: "proc-glm54",
              unitLabel: "元/M token",
              officialCallCny: null,
              officialInputCny: 2.5,
              officialOutputCny: 10,
              maxCallCny: null,
              maxInputCny: 1.2,
              maxOutputCny: 5,
              monthlyVolume: 240,
              agentiedStatus: "",
              retailPriceNote: "",
              notes: "",
              activeStationsCount: 804,
              traps: [],
              updatedAt: "2026-12-16T13:51:48Z",
            },
            rows: [
              {
                domain: "4sapi.org",
                rank: 1,
                score: 75,
                tier: "Stage 2.5 已登核实",
                kind: "token",
                group: "glm",
                rawModel: "glm-5.4",
                callCny: null,
                inCny: 6.4,
                outCny: 22.4,
                cacheCny: 1.6,
                rateGrade: "L-D",
                walletRate: 1,
                loggedIn: true,
                modelMissingPostLogin: false,
                testKeyReady: false,
                testKeyGroup: "",
                shotsCaptured: 0,
                verifiedNote: "",
                uptime30d: 100,
                medianMs: 989,
                domainAgeDays: 244,
                modelCount: 168,
                trafficRank: null,
                clusterId: "independent",
                onboardingGate: "AUTO",
                minTopupCny: null,
                payMethods: "支付宝",
                contact: "",
                notice: "",
              },
              {
                domain: "origin.crazyrouter.com",
                rank: 2,
                score: 76,
                tier: "选站全库同源",
                kind: "token",
                group: "default",
                rawModel: "glm-5.4",
                callCny: null,
                inCny: 8.4,
                outCny: 29.26,
                cacheCny: 2.1,
                rateGrade: "L-D",
                walletRate: 7,
                loggedIn: false,
                modelMissingPostLogin: false,
                testKeyReady: false,
                testKeyGroup: "",
                shotsCaptured: 0,
                verifiedNote: "",
                uptime30d: 100,
                medianMs: 2144,
                domainAgeDays: 373,
                modelCount: 182,
                trafficRank: null,
                clusterId: "independent",
                onboardingGate: "AUTO",
                minTopupCny: null,
                payMethods: "支付宝",
                contact: "",
                notice: "",
              },
            ],
          },
        ],
      },
      "stations.json": { schema: 1, rows: [] },
    });

    const env = {
      DB: createMockDb(),
      AUTH_KV: kv,
      ASSETS: assets,
      ADMIN_SECRET,
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://relay.example",
      USD_CNY_RATE: "7.3",
      OFFICIAL_PLAN_CNY: "145",
    } as unknown as Env;

    const res = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement?project=glm-5.4", {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      activeProject: { officialInputCny: number | null; officialOutputCny: number | null };
      rows: Array<{ domain: string; discountPct: number | null }>;
    };
    expect(body.activeProject.officialInputCny).toBe(7.9717);
    expect(body.activeProject.officialOutputCny).toBe(27.901);

    const row4s = body.rows.find((r) => r.domain === "4sapi.org");
    const rowCrazy = body.rows.find((r) => r.domain === "origin.crazyrouter.com");
    expect(row4s?.discountPct).toBe(19.7);
    expect(rowCrazy?.discountPct).toBe(-5.1);

    // Also confirm ttjj4581275 is granted admin privilege
    const { isAdminUsername } = await import("../lib/rate-overrides.js");
    expect(isAdminUsername("ttjj4581275")).toBe(true);
    expect(isAdminUsername("TTJJ4581275")).toBe(true);
  });
});
