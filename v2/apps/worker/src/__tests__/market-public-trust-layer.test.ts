import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import {
  buildMarketRowTrustLayer,
  loadMarketTrustMap,
  resetProcurementCacheForTests,
  type EnterpriseDeliveryRecord,
  type MarketRowTrustLayer,
} from "../lib/procurement-store.js";
import { resetRateOverrideCacheForTests } from "../lib/rate-overrides.js";
import { createSessionCookieHeader, resetApiRateLimitForTests } from "../lib/shield.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

const ORIGIN = "https://relay.example";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function makeBrowserHeaders(env: Env): Promise<Headers> {
  const headers = new Headers({
    "User-Agent": BROWSER_UA,
    "CF-Connecting-IP": "198.51.100.88",
    "Sec-Fetch-Site": "same-origin",
  });
  const cookie = await createSessionCookieHeader(new Request(ORIGIN, { headers }), env);
  headers.set("Cookie", cookie.split(";")[0]!);
  return headers;
}

function createMemoryKv(initial?: Record<string, string>) {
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
      return { keys: [], list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
}

function createZeroReadDb(): D1Database {
  const err = new Error("D1 must not be queried on snapshot-backed /api/v1/market");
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

function createMockAssets(
  files: Record<string, unknown>,
  onFetch?: (pathname: string) => void,
): Fetcher {
  return {
    async fetch(req: Request | string) {
      const url = typeof req === "string" ? req : req.url;
      const pathname = new URL(url).pathname;
      onFetch?.(pathname);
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

function makeStationTuple(
  domain: string,
  name: string,
  score: number,
  opts?: { grade?: string; verifLevel?: string; uptime30d?: number; topupPrice?: number },
): unknown[] {
  const row = new Array<unknown>(42).fill(null);
  row[0] = domain;
  row[1] = name;
  row[2] = opts?.grade ?? "A";
  row[3] = score;
  row[4] = 2;
  row[5] = "active";
  row[6] = 16; // hasAnthropic
  row[8] = opts?.uptime30d ?? 99.6;
  row[9] = 420;
  row[10] = 890;
  row[11] = "111111111111";
  row[12] = 50000;
  row[13] = 400;
  row[14] = 95;
  row[17] = opts?.topupPrice ?? 1.0;
  row[18] = opts?.verifLevel ?? "L2+";
  row[22] = 180;
  row[23] = 4;
  row[34] = "85,85,85,85,85,85,85";
  row[35] = "2026-12-21T08:00:00Z";
  row[36] = "2026-12-21T08:00:00Z";
  return row;
}

function makeQuoteTuple(sIdx: number, groupName: string, monthlyCny: number, inputCny = 5, outputCny = 20): unknown[] {
  // [sIdx, groupName, groupRatio, laneIdx(0=standard), kindIdx(0=token), inCny, outCny, cacheCny, callCny, monCny, savPct, isFree]
  return [sIdx, groupName, 1, 0, 0, inputCny, outputCny, 1.0, null, monthlyCny, 60, 0];
}

interface MarketApiRow {
  domain: string;
  name: string;
  score: number;
  trustLayer?: MarketRowTrustLayer;
  isTrapGroup?: boolean;
  quote: {
    groupName: string;
    monthlyCny: number | null;
  };
}

interface MarketApiPayload {
  ok: boolean;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: MarketApiRow[];
  trustSummary: {
    liveProbedCount: number;
    antiDowngradePassCount: number;
    caughtRedFlagCount: number;
  };
}

describe("S20-A Public Market Trust Layer (/api/v1/market)", () => {
  beforeEach(() => {
    resetDataVersionCacheForTests();
    resetCurationCacheForTests();
    resetSnapshotCacheForTests();
    resetRateOverrideCacheForTests();
    resetProcurementCacheForTests();
    resetApiRateLimitForTests();
  });

  it("buildMarketRowTrustLayer strictly sanitizes secrets/contacts/clusterId/raw-domains and gracefully handles legacy records", () => {
    expect(buildMarketRowTrustLayer(undefined)).toBeNull();

    const leakyRecord: EnterpriseDeliveryRecord = {
      traffic: { tier: "mega", label: "超大盘", sr24h: 99.8, clusterSize: 3 },
      antiDowngrade: {
        status: "pass",
        model: "gpt-6.3-astra",
        reason: "联系微信:wx_secret_888 或访问 https://ops.leaky-station.example/admin 核查 leaky-station.example",
      },
      billing: { status: "pass", ratio: 1.02, promptCacheHit: true },
      stress: {
        status: "pass",
        maxConcurrencyPassed: 16,
        rateLimit429At: 32,
        measuredAggTps: 680,
        measuredTpm: 92_000,
      },
      stability: { status: "pass", uptime30d: 99.9, peakRate: 99.6 },
      contacts: {
        hasContact: true,
        wechat: ["wx_secret_888"],
        qq: ["9988112233"],
        telegram: ["@tg_secret_ops"],
        supportUrl: "https://support.leaky-station.example/chat",
        shopUrl: "https://shop.leaky-station.example",
        docsUrl: "https://docs.leaky-station.example",
      },
      delivery: {
        score: 6,
        maxScore: 6,
        verdict: "enterprise_ready",
        vetoReasons: ["测试备注 mirror-secret.relay.top 所属 cluster_hidden_999"],
      },
      verification: {
        tier: "T3",
        tierLevel: 3,
        tierLabel: "T3 付费实测",
        clusterId: "cluster_hidden_999",
        clusterSize: 3,
        isClusterPrimary: true,
        layers: {
          t0: { done: true, summary: "公开基线" },
          t1: { done: true, summary: "登态核验" },
          t2: { done: true, summary: "能力实探" },
          t3: { done: true, summary: "付费实测" },
        },
        headline: "leaky-station.example 已通过 gpt-6.3-astra 实测，商务联系 @tg_secret_ops",
        blindspots: ["需核对 cluster_hidden_999 与 https://docs.leaky-station.example"],
        nextAction: "python tools/paid_probe.py --domain leaky-station.example --budget 20",
        nextCostCny: 20,
        nextCostSource: "min_topup",
      },
      paidVerify: {
        status: "pass",
        effectiveRateCnyPerUsd: 1.0,
        antiDowngradeStatus: "pass",
        context32kOk: true,
        cacheHitVerified: true,
        maxConcurrencyPassed: 24,
        sustainedAggTps: 840,
        sustainedTpm: 135_000,
        spendUsd: 0.75,
      },
    };

    const layer = buildMarketRowTrustLayer(leakyRecord, "leaky-station.example");
    expect(layer).not.toBeNull();
    expect(layer!.tier).toBe("T3");
    expect(layer!.tierLevel).toBe(3);
    expect(layer!.tierLabel).toBe("T3 付费实测");
    expect(layer!.antiDowngradeStatus).toBe("pass");
    expect(layer!.maxConcurrencyPassed).toBe(24);
    expect(layer!.measuredAggTps).toBe(840);
    expect(layer!.measuredTpm).toBe(135_000);
    expect(layer!.rateLimit429At).toBe(32);
    expect(layer!.billingRatio).toBe(1.02);
    expect(layer!.billingStatus).toBe("pass");
    expect(layer!.context32kOk).toBe(true);
    expect(layer!.cacheHitVerified).toBe(true);
    expect(layer!.headline).toContain("gpt-6.3-astra");

    // Must never contain internal keys
    const rawObj = layer as unknown as Record<string, unknown>;
    for (const forbiddenKey of ["contacts", "clusterId", "nextAction", "nextCostCny", "nextCostSource", "spendUsd", "paidVerify"]) {
      expect(forbiddenKey in rawObj).toBe(false);
    }

    // Must never leak secrets, contacts, clusterId, URLs, or raw domains in text fields
    const serialized = JSON.stringify(layer);
    for (const forbidden of [
      "wx_secret_888",
      "9988112233",
      "tg_secret_ops",
      "cluster_hidden_999",
      "leaky-station.example",
      "mirror-secret.relay.top",
      "support.leaky-station.example",
      "docs.leaky-station.example",
      "paid_probe.py",
      "0.75",
    ]) {
      expect(serialized, `buildMarketRowTrustLayer leaked "${forbidden}"`).not.toContain(forbidden);
    }

    // Legacy record without `verification`, plus non-enum statuses (`untested`) -> mapped to null
    const legacyUntested: EnterpriseDeliveryRecord = {
      traffic: { tier: "medium", label: "中盘" },
      antiDowngrade: { status: "untested" },
      billing: { status: "untested", promptCacheHit: false },
      stability: { status: "pass", uptime30d: 98.2 },
    };
    const legacyLayer = buildMarketRowTrustLayer(legacyUntested);
    expect(legacyLayer).not.toBeNull();
    expect(legacyLayer!.tier).toBe("T0");
    expect(legacyLayer!.tierLevel).toBe(0);
    expect(legacyLayer!.tierLabel).toBe("T0 公开基线");
    expect(legacyLayer!.antiDowngradeStatus).toBeNull();
    expect(legacyLayer!.billingStatus).toBeNull();
    expect(legacyLayer!.cacheHitVerified).toBe(false);
    expect(legacyLayer!.context32kOk).toBeNull();
    expect(legacyLayer!.headline).toBeTruthy();
    expect(legacyLayer!.blindspots.length).toBeGreaterThan(0);
  });

  it("exposes trustLayer, isTrapGroup, trustSummary, filters, and red-flag demotion on GET /api/v1/market (snapshot path, 0 D1 reads)", async () => {
    const fetchLog: string[] = [];

    const stations = [
      // 0: Clean T3 anti-downgrade pass with legitimate 不降智 group (score 82)
      makeStationTuple("clean-pro.example", "CleanPro", 82),
      // 1: Hard-caught red-flag station (antiDowngrade fail + billing 16x overbill) with HIGHER raw score 96
      makeStationTuple("redflag-cheat.example", "RedFlagCheat", 96),
      // 2: T2 live-probed suspect (antiDowngrade suspect, billing pass, score 84)
      makeStationTuple("t2-suspect.example", "T2Suspect", 84),
      // 3: T0 baseline only (not live-probed, score 80)
      makeStationTuple("t0-base.example", "T0Base", 80),
      // 4: Trap group Claude-Kiro-低智商 (score 79)
      makeStationTuple("trap-kiro.example", "TrapKiro", 79),
      // 5: Trap group 默认降智商 (score 78)
      makeStationTuple("trap-downgrade.example", "TrapDowngrade", 78),
      // 6: Trap group AWS-Q (score 77)
      makeStationTuple("trap-awsq.example", "TrapAwsQ", 77),
      // 7: Trap group free (score 76)
      makeStationTuple("trap-free.example", "TrapFree", 76),
    ];

    const quotes = [
      makeQuoteTuple(0, "GPT-Pro不降智分组", 42),
      makeQuoteTuple(1, "default", 35),
      makeQuoteTuple(2, "default", 45),
      makeQuoteTuple(3, "default", 48),
      makeQuoteTuple(4, "Claude-Kiro-低智商", 30),
      makeQuoteTuple(5, "默认降智商", 31),
      makeQuoteTuple(6, "AWS-Q", 32),
      makeQuoteTuple(7, "free", 28),
    ];

    const enterpriseByDomain: Record<string, EnterpriseDeliveryRecord> = {
      "clean-pro.example": {
        traffic: { tier: "mega", label: "超大盘" },
        antiDowngrade: { status: "pass", model: "gpt-6.3-astra", reason: null },
        billing: { status: "pass", ratio: 1.0, promptCacheHit: true },
        stress: { status: "pass", maxConcurrencyPassed: 20, measuredAggTps: 720, measuredTpm: 110_000, rateLimit429At: 40 },
        contacts: {
          hasContact: true,
          wechat: ["wx_clean_private"],
          qq: ["1122334455"],
          supportUrl: "https://support.clean-pro.example/desk",
        },
        delivery: { score: 6, maxScore: 6, verdict: "enterprise_ready", vetoReasons: [] },
        verification: {
          tier: "T3",
          tierLevel: 3,
          tierLabel: "T3 付费实测",
          clusterId: "cluster_clean_001",
          clusterSize: 2,
          isClusterPrimary: true,
          layers: {
            t0: { done: true, summary: "超大盘" },
            t1: { done: true, summary: "登态已核" },
            t2: { done: true, summary: "防降智通过" },
            t3: { done: true, summary: "32K与缓存命中通过" },
          },
          headline: "clean-pro.example 付费实测全过，联系微信:wx_clean_private",
          blindspots: [],
          nextAction: "promote to T4",
          nextCostCny: 0,
        },
        paidVerify: {
          status: "pass",
          antiDowngradeStatus: "pass",
          context32kOk: true,
          cacheHitVerified: true,
          maxConcurrencyPassed: 25,
          sustainedAggTps: 810,
          sustainedTpm: 140_000,
          spendUsd: 0.55,
        },
      },
      "redflag-cheat.example": {
        traffic: { tier: "large", label: "大盘" },
        antiDowngrade: {
          status: "fail",
          model: "gpt-6.3-astra",
          reason: "回显降级为 mini（详见 https://probe.redflag-cheat.example/log）",
        },
        billing: { status: "fail", ratio: 16.0, errorStillCharged: true },
        stress: { status: "fail", maxConcurrencyPassed: 0, maxConcurrencyTested: 5, rateLimit429At: 3 },
        contacts: { hasContact: true, telegram: ["@tg_cheat_owner"] },
        delivery: {
          score: 0,
          maxScore: 6,
          verdict: "veto_rejected",
          vetoReasons: ["模型降智", "暗倍 16×（redflag-cheat.example）"],
        },
      },
      "t2-suspect.example": {
        antiDowngrade: { status: "suspect", model: "gpt-6.3-astra", reason: "思考深度偏浅" },
        billing: { status: "pass", ratio: 1.05, promptCacheHit: true },
        stress: { status: "pass", maxConcurrencyPassed: 8, measuredAggTps: 310, measuredTpm: 42_000 },
        delivery: { score: 3, maxScore: 6, verdict: "partial_verified", vetoReasons: [] },
      },
      "t0-base.example": {
        traffic: { tier: "small", label: "小盘" },
        stability: { status: "pass", uptime30d: 99.1 },
        delivery: { score: 1, maxScore: 6, verdict: "unprobed", vetoReasons: [] },
      },
    };

    const env: Env = {
      DB: createZeroReadDb(),
      AUTH_KV: createMemoryKv(),
      ASSETS: createMockAssets(
        {
          "core.json": {
            schema: 1,
            dataVersion: "v-test-s20a",
            updatedAt: "2026-12-21T09:00:00Z",
            corpus: {
              totalIndexed: 8,
              activeGateways: 8,
              pricedStations: 8,
              totalModels: 1,
              verifiedStations: 8,
              flaggedStations: 0,
              freeStations: 0,
            },
            flagships: [
              {
                slug: "gpt-6.3-astra",
                canonical: "gpt-6.3-astra",
                displayName: "GPT-6.3 Astra",
                family: "gpt",
                stationCount: 8,
                officialInCny: 18,
                officialOutCny: 72,
                officialCacheCny: 4.5,
                medianMonthlyCny: 45,
              },
            ],
            families: [{ id: "gpt", count: 1 }],
            adSlots: [],
            changes: [],
            verifications: {},
          },
          "stations.json": {
            schema: 1,
            rows: stations,
          },
          "market-gpt-6.3-astra.json": {
            slug: "gpt-6.3-astra",
            rows: quotes,
          },
          "enterprise-delivery.json": {
            schema: 2,
            generatedAt: "2026-12-21T09:00:00Z",
            byDomain: enterpriseByDomain,
          },
        },
        (p) => fetchLog.push(p),
      ),
      ADMIN_SECRET: "test-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://relay.example",
      USD_CNY_RATE: "7.3",
      OFFICIAL_PLAN_CNY: "145",
    };

    const headers = await makeBrowserHeaders(env);

    // 1) Default GET /api/v1/market
    const resDefault = await app.request(`${ORIGIN}/api/v1/market?model=gpt-6.3-astra`, { headers }, env);
    expect(resDefault.status).toBe(200);
    const rawDefault = await resDefault.text();
    const jsonDefault = JSON.parse(rawDefault) as MarketApiPayload;

    expect(jsonDefault.ok).toBe(true);
    expect(jsonDefault.rows).toHaveLength(8);
    expect(jsonDefault.trustSummary).toEqual({
      liveProbedCount: 3, // CleanPro (T3), RedFlagCheat (T2), T2Suspect (T2)
      antiDowngradePassCount: 1, // CleanPro
      caughtRedFlagCount: 1, // RedFlagCheat
    });

    // Zero leakage of contacts, clusterId, raw domains, nextAction, or spendUsd
    for (const forbidden of [
      "wx_clean_private",
      "1122334455",
      "tg_cheat_owner",
      "cluster_clean_001",
      "clean-pro.example",
      "redflag-cheat.example",
      "support.clean-pro.example",
      "probe.redflag-cheat.example",
      "promote to T4",
      "spendUsd",
    ]) {
      expect(rawDefault, `/api/v1/market leaked "${forbidden}"`).not.toContain(forbidden);
    }

    // Check CleanPro trustLayer and non-trap status on GPT-Pro不降智分组
    const cleanRow = jsonDefault.rows.find((r) => r.name === "CleanPro")!;
    expect(cleanRow.trustLayer).toBeDefined();
    expect(cleanRow.trustLayer!.tier).toBe("T3");
    expect(cleanRow.trustLayer!.antiDowngradeStatus).toBe("pass");
    expect(cleanRow.trustLayer!.maxConcurrencyPassed).toBe(25);
    expect(cleanRow.trustLayer!.measuredAggTps).toBe(810);
    expect(cleanRow.trustLayer!.measuredTpm).toBe(140_000);
    expect(cleanRow.trustLayer!.billingRatio).toBe(1.0);
    expect(cleanRow.trustLayer!.billingStatus).toBe("pass");
    expect(cleanRow.trustLayer!.context32kOk).toBe(true);
    expect(cleanRow.trustLayer!.cacheHitVerified).toBe(true);
    expect(cleanRow.isTrapGroup).toBeUndefined();

    // Check trap rows are flagged with isTrapGroup: true
    for (const trapName of ["TrapKiro", "TrapDowngrade", "TrapAwsQ", "TrapFree"]) {
      const trapRow = jsonDefault.rows.find((r) => r.name === trapName)!;
      expect(trapRow.isTrapGroup, `${trapName} should have isTrapGroup=true`).toBe(true);
    }

    // 5) Red-flag station (score 96) is softly demoted BELOW clean peers in default sort, while staying visible with vetoReasons
    const orderedNamesDefault = jsonDefault.rows.map((r) => r.name);
    expect(orderedNamesDefault[orderedNamesDefault.length - 1]).toBe("RedFlagCheat");
    const redFlagRow = jsonDefault.rows.find((r) => r.name === "RedFlagCheat")!;
    expect(redFlagRow.trustLayer?.antiDowngradeStatus).toBe("fail");
    expect(redFlagRow.trustLayer?.billingStatus).toBe("fail");
    expect(redFlagRow.trustLayer?.billingRatio).toBe(16);
    expect(redFlagRow.trustLayer?.vetoReasons.length).toBe(2);
    expect(redFlagRow.trustLayer?.vetoReasons[0]).toBe("模型降智");
    expect(redFlagRow.trustLayer?.vetoReasons[1]).toContain("暗倍 16×");

    // Also verify red-flag demotion on sort=value and sort=recommend
    const resValue = await app.request(`${ORIGIN}/api/v1/market?model=gpt-6.3-astra&sort=value`, { headers }, env);
    const jsonValue = (await resValue.json()) as MarketApiPayload;
    expect(jsonValue.rows[jsonValue.rows.length - 1]?.name).toBe("RedFlagCheat");

    const resRec = await app.request(`${ORIGIN}/api/v1/market?model=gpt-6.3-astra&sort=recommend`, { headers }, env);
    const jsonRec = (await resRec.json()) as MarketApiPayload;
    expect(jsonRec.rows[jsonRec.rows.length - 1]?.name).toBe("RedFlagCheat");

    // 2) onlyAntiDowngrade=1 keeps ONLY antiDowngradeStatus === "pass"
    const resAnti = await app.request(
      `${ORIGIN}/api/v1/market?model=gpt-6.3-astra&onlyAntiDowngrade=1`,
      { headers },
      env,
    );
    const jsonAnti = (await resAnti.json()) as MarketApiPayload;
    expect(jsonAnti.rows.map((r) => r.name)).toEqual(["CleanPro"]);
    expect(jsonAnti.pagination.total).toBe(1);
    expect(jsonAnti.trustSummary).toEqual({
      liveProbedCount: 3,
      antiDowngradePassCount: 1,
      caughtRedFlagCount: 1,
    });

    // 3) onlyLiveProbed=1 keeps ONLY tierLevel >= 2
    const resLive = await app.request(
      `${ORIGIN}/api/v1/market?model=gpt-6.3-astra&onlyLiveProbed=1`,
      { headers },
      env,
    );
    const jsonLive = (await resLive.json()) as MarketApiPayload;
    expect(jsonLive.rows.map((r) => r.name)).toEqual(["T2Suspect", "CleanPro", "RedFlagCheat"]);
    expect(jsonLive.pagination.total).toBe(3);

    // 4) hideTrapGroups=1 removes trap groups while preserving GPT-Pro不降智分组
    const resNoTraps = await app.request(
      `${ORIGIN}/api/v1/market?model=gpt-6.3-astra&hideTrapGroups=1`,
      { headers },
      env,
    );
    const jsonNoTraps = (await resNoTraps.json()) as MarketApiPayload;
    const noTrapNames = jsonNoTraps.rows.map((r) => r.name);
    expect(noTrapNames).toContain("CleanPro");
    expect(noTrapNames).toContain("T2Suspect");
    expect(noTrapNames).toContain("T0Base");
    expect(noTrapNames).toContain("RedFlagCheat");
    expect(noTrapNames).not.toContain("TrapKiro");
    expect(noTrapNames).not.toContain("TrapDowngrade");
    expect(noTrapNames).not.toContain("TrapAwsQ");
    expect(noTrapNames).not.toContain("TrapFree");
    expect(jsonNoTraps.pagination.total).toBe(4);

    // Verify 60s cache reuse: enterprise-delivery.json fetched only once across all market calls + direct loadMarketTrustMap
    const trustMap = await loadMarketTrustMap(env);
    expect(trustMap.size).toBe(4);
    expect(fetchLog.filter((p) => p.endsWith("enterprise-delivery.json"))).toHaveLength(1);
  });

  it("supports the exact same trustLayer, isTrapGroup, trustSummary, filters, and red-flag demotion on the D1 path", async () => {
    const modelRow = {
      slug: "claude-d1-only",
      canonical: "claude-d1-only",
      display_name: "Claude D1 Only",
      family: "claude",
      station_count: 3,
      official_in_cny: 21,
      official_out_cny: 105,
      official_cache_cny: 2.1,
      median_monthly_cny: 50,
    };

    const makeJoinRow = (domain: string, name: string, score: number, groupName: string, monthlyCny: number) => ({
      domain,
      name,
      grade: "A",
      score,
      verif_level: "L2+",
      is_flagged: 0,
      uptime_30d: 99.5,
      median_ms: 400,
      hb_strip: "111111111111",
      traffic_rank: 60000,
      domain_age_days: 365,
      model_count: 150,
      group_count: 3,
      has_free: 0,
      has_web_chat: 0,
      has_caveat_groups: 0,
      has_anthropic: 1,
      topup_price: 1.0,
      cache_coverage: 0.9,
      verif_tps: 80,
      verif_ttft_ms: 350,
      verif_cache_rate: 0.9,
      dims_compact: "80,80,80,80,80,80,80",
      stability_score: 95,
      fetched_at: "2026-12-21T08:00:00Z",
      model_slug: "claude-d1-only",
      group_name: groupName,
      group_ratio: 1,
      lane: "standard",
      kind: "token",
      input_cny: 6,
      output_cny: 24,
      cache_cny: 0.6,
      call_cny: null,
      monthly_cny: monthlyCny,
      savings_pct: 60,
      is_free: 0,
      mirror_count: 1,
      all_domains: domain,
      review_count: 0,
      review_avg: null,
    });

    // SQL returns rows sorted by score DESC: RedFlagD1 (95) > CleanD1 (85) > TrapD1 (80)
    const joinRows = [
      makeJoinRow("redflag-d1.example", "RedFlagD1", 95, "default", 35),
      makeJoinRow("clean-d1.example", "CleanD1", 85, "GPT-Pro不降智分组", 45),
      makeJoinRow("trap-d1.example", "TrapD1", 80, "Claude-Kiro-低智商", 30),
    ];

    const mockDb = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first() {
            if (sql.includes("FROM models")) return modelRow;
            if (sql.includes("AS cnt")) return { cnt: joinRows.length };
            if (sql.includes("total_matched")) return { total_matched: joinRows.length, verified_cnt: 3, free_cnt: 0 };
            if (sql.includes("traffic_rank")) return { domain: "clean-d1.example", name: "CleanD1", traffic_rank: 60000 };
            if (sql.includes("total_indexed")) {
              return { total_indexed: 3, active_gateways: 3, priced_stations: 3, verified_stations: 3, flagged_stations: 0 };
            }
            if (sql.includes("last_ingest_at")) return { value: "2026-12-21T09:00:00Z" };
            return null;
          },
          async all() {
            if (sql.includes("WHERE is_flagship = 1")) return { results: [modelRow] };
            if (sql.includes("WITH base AS")) return { results: joinRows };
            if (sql.includes("GROUP BY family")) return { results: [{ family: "claude", cnt: 1 }] };
            if (sql.includes("FROM price_changes")) return { results: [] };
            if (sql.includes("FROM verifications")) return { results: [] };
            if (sql.includes("FROM quotes q")) return { results: [] };
            return { results: [] };
          },
          async run() {
            return { success: true };
          },
        };
      },
    } as unknown as D1Database;

    const env: Env = {
      DB: mockDb,
      AUTH_KV: createMemoryKv(),
      ASSETS: createMockAssets({
        "enterprise-delivery.json": {
          schema: 2,
          byDomain: {
            "clean-d1.example": {
              antiDowngrade: { status: "pass", model: "claude-d1-only" },
              billing: { status: "pass", ratio: 1.0, promptCacheHit: true },
              stress: { status: "pass", maxConcurrencyPassed: 12, measuredAggTps: 450, measuredTpm: 60_000 },
              contacts: { hasContact: true, wechat: ["wx_d1_secret"] },
              delivery: { score: 5, maxScore: 6, verdict: "enterprise_ready", vetoReasons: [] },
            },
            "redflag-d1.example": {
              antiDowngrade: { status: "pass", model: "claude-d1-only" },
              billing: { status: "fail", ratio: 8.5, errorStillCharged: true },
              delivery: { score: 1, maxScore: 6, verdict: "veto_rejected", vetoReasons: ["暗倍 8.5×"] },
            },
          },
        },
      }),
      ADMIN_SECRET: "test-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: ORIGIN,
      USD_CNY_RATE: "7.3",
      OFFICIAL_PLAN_CNY: "145",
    };

    const headers = await makeBrowserHeaders(env);

    // Default D1 query: RedFlagD1 (score 95) demoted below CleanD1 (85) and TrapD1 (80)
    const resDefault = await app.request(`${ORIGIN}/api/v1/market?model=claude-d1-only`, { headers }, env);
    expect(resDefault.status).toBe(200);
    const rawDefault = await resDefault.text();
    const jsonDefault = JSON.parse(rawDefault) as MarketApiPayload;
    expect(rawDefault).not.toContain("wx_d1_secret");
    expect(rawDefault).not.toContain("clean-d1.example");
    expect(jsonDefault.rows.map((r) => r.name)).toEqual(["CleanD1", "TrapD1", "RedFlagD1"]);
    expect(jsonDefault.rows.find((r) => r.name === "TrapD1")?.isTrapGroup).toBe(true);
    expect(jsonDefault.rows.find((r) => r.name === "CleanD1")?.isTrapGroup).toBeUndefined();
    expect(jsonDefault.trustSummary).toEqual({
      liveProbedCount: 2,
      antiDowngradePassCount: 2,
      caughtRedFlagCount: 1,
    });

    // D1 hideTrapGroups=1 + onlyLiveProbed=1 + pagination total matches filtered rows
    const resFiltered = await app.request(
      `${ORIGIN}/api/v1/market?model=claude-d1-only&hideTrapGroups=1&onlyLiveProbed=1`,
      { headers },
      env,
    );
    expect(resFiltered.status).toBe(200);
    const jsonFiltered = (await resFiltered.json()) as MarketApiPayload;
    expect(jsonFiltered.rows.map((r) => r.name)).toEqual(["CleanD1", "RedFlagD1"]);
    expect(jsonFiltered.pagination.total).toBe(2);
    expect(jsonFiltered.trustSummary).toEqual({
      liveProbedCount: 2,
      antiDowngradePassCount: 2,
      caughtRedFlagCount: 1,
    });
  });
});
