import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MarketResponseSchema,
  PlaygroundConfigResponseSchema,
  PlaygroundRunResponseSchema,
} from "@relay/shared";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import {
  evaluateRowCuration,
  resetCurationCacheForTests,
  type RowCurationInput,
} from "../lib/curation.js";
import { invalidatePartnerCache } from "../lib/partners.js";
import { invalidatePriceShieldCache } from "../lib/price-shield.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";
import { resetPlaygroundStateForTests } from "../routes/playground.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function createMemoryKv(initial?: Record<string, string>): {
  kv: KVNamespace;
  store: Map<string, string>;
} {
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

function makeUnusedDb(): D1Database {
  const err = new Error("D1_ERROR: mocked DB unused");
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
  score: number;
  uptime30d: number | null;
  medianMs: number | null;
  hbStrip?: string;
  verifLevel: string;
  flags?: number;
  dsMon: number;
}) {
  return [
    opts.domain, // 0
    opts.name, // 1
    "A", // 2 grade
    opts.score, // 3 score
    1, // 4 stage
    "active", // 5 status
    opts.flags ?? 16, // 6 flags (bit 1=flagged, bit 2=hasFree, bit 16=hasAnthropic)
    null, // 7 flagReason
    opts.uptime30d, // 8 uptime30d
    opts.medianMs, // 9 medianMs
    900, // 10 p90Ms
    opts.hbStrip ?? "111111111111", // 11 hbStrip
    50000, // 12 trafficRank
    400, // 13 domainAgeDays
    96, // 14 stabilityScore
    50, // 15 offPct
    65, // 16 cheaperPct
    1.0, // 17 topupPrice
    opts.verifLevel, // 18 verifLevel
    68, // 19 verifTps
    420, // 20 verifTtftMs
    0.85, // 21 verifCacheRate
    110, // 22 modelCount
    3, // 23 groupCount
    85, // 24 cacheCoverage
    16.0, // 25 claudeMon
    2.5, // 26 claudeIn
    12.5, // 27 claudeOut
    12.0, // 28 gptMon
    1.8, // 29 gptIn
    9.0, // 30 gptOut
    opts.dsMon, // 31 dsMon
    0.3, // 32 dsIn
    1.2, // 33 dsOut
    "86,86,86,86,86,86,86", // 34 dimsCompact
    "2026-12-09T12:00:00Z", // 35 fetchedAt
    "2026-12-09T12:00:00Z", // 36 updatedAt
    null, // 37 brandCluster
    2, // 38 reviewCount
    4.8, // 39 reviewAvg
    `https://${opts.domain}`, // 40 serverAddress
    null, // 41 topupNote
  ];
}

function makeCurationSnapshotAssets(): Fetcher {
  const freshVerifIso = new Date(Date.now() - 2 * 3600_000).toISOString();
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "curation-test-v1",
      updatedAt: "2026-12-10T05:00:00Z",
      corpus: {
        totalIndexed: 5,
        activeGateways: 5,
        pricedStations: 5,
        totalModels: 1,
        verifiedStations: 3,
        flaggedStations: 0,
        freeStations: 2,
      },
      flagships: [
        {
          slug: "deepseek-v4.1-flash",
          canonical: "deepseek-v4.1-flash",
          displayName: "DeepSeek V4.1 Flash",
          family: "deepseek",
          stationCount: 5,
          officialInCny: 2.0,
          officialOutCny: 8.0,
          officialCacheCny: 0.2,
          medianMonthlyCny: 3.0,
        },
      ],
      families: [{ id: "deepseek", count: 1 }],
      adSlots: [],
      changes: [],
      verifications: {
        "agentied.top": [
          [
            "L2",
            "authentic",
            "deepseek-v4.1-flash",
            99.8,
            410,
            64.5,
            0.85,
            10,
            10,
            "relayprice-probe",
            "ok",
            null,
            freshVerifIso,
          ],
        ],
        "twin-thirdparty.example": [
          [
            "L2",
            "authentic",
            "deepseek-v4.1-flash",
            99.8,
            410,
            64.5,
            0.85,
            10,
            10,
            "relayprice-probe",
            "ok",
            null,
            freshVerifIso,
          ],
        ],
        "station-only.example": [
          [
            "L2",
            "authentic",
            "claude-sonnet-5-5",
            99.0,
            520,
            55.0,
            0.8,
            9,
            10,
            "tokenscanai",
            "other model only",
            null,
            freshVerifIso,
          ],
        ],
      },
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        // 0: self-operated, identical metrics to #1
        makeStationTuple({
          domain: "agentied.top",
          name: "Agentied API",
          score: 90,
          uptime30d: 99.6,
          medianMs: 420,
          hbStrip: "111111111111",
          verifLevel: "L2+",
          flags: 18, // hasFree + hasAnthropic
          dsMon: 2.4,
        }),
        // 1: third-party twin, identical metrics to #0 -> strict neutrality check!
        makeStationTuple({
          domain: "twin-thirdparty.example",
          name: "Twin ThirdParty",
          score: 90,
          uptime30d: 99.6,
          medianMs: 420,
          hbStrip: "111111111111",
          verifLevel: "L2+",
          flags: 18,
          dsMon: 2.4,
        }),
        // 2: station_only + high topup ¥20 + no free -> tier2_indexed
        makeStationTuple({
          domain: "station-only.example",
          name: "StationOnly HighTopup",
          score: 84,
          uptime30d: 96.0,
          medianMs: 1800,
          hbStrip: "llllllllllll",
          verifLevel: "L2+",
          flags: 16,
          dsMon: 2.8,
        }),
        // 3: L0 scrape-only with alias prefix -> tier2_indexed, activity24h unknown
        makeStationTuple({
          domain: "scrape-alias.example",
          name: "Scrape Alias Relay",
          score: 76,
          uptime30d: 98.5,
          medianMs: 700,
          hbStrip: "111111111111",
          verifLevel: "L0",
          flags: 16,
          dsMon: 2.6,
        }),
        // 4: defaultGroupAvail = 0 + high minTopup ¥60 -> tier3_caution
        makeStationTuple({
          domain: "caution-gate.example",
          name: "Caution Gate",
          score: 80,
          uptime30d: 99.0,
          medianMs: 500,
          hbStrip: "111111111111",
          verifLevel: "L2+",
          flags: 16,
          dsMon: 2.5,
        }),
      ],
    },
    "/_internal_snap/models.json": {
      schema: 1,
      rows: [
        [
          "deepseek-v4.1-flash",
          "deepseek-v4.1-flash",
          "DeepSeek V4.1 Flash",
          "deepseek",
          1,
          2.0,
          8.0,
          0.2,
          5,
          3.0,
          2.4,
          "agentied.top",
          "agentied.top",
        ],
      ],
    },
    "/_internal_snap/market-deepseek-v4.1-flash.json": {
      schema: 1,
      slug: "deepseek-v4.1-flash",
      rows: [
        [0, "default", 1.0, 0, 0, 0.25, 1.0, 0.05, null, 2.4, 98, 0],
        [1, "default", 1.0, 0, 0, 0.25, 1.0, 0.05, null, 2.4, 98, 0],
        [2, "default", 1.0, 0, 0, 0.3, 1.2, 0.06, null, 2.8, 97, 0],
        [3, "default", 1.0, 0, 0, 0.28, 1.1, 0.05, null, 2.6, 97, 0],
        [4, "vip", 1.0, 0, 0, 0.26, 1.05, 0.05, null, 2.5, 97, 0],
      ],
    },
    "/_internal_snap/evidence-stations.json": {
      schema: 1,
      trackedModels: ["deepseek-v4.1-flash"],
      s: {
        "agentied.top": [1.0, "2026-12-10T04:30:00Z"],
        "twin-thirdparty.example": [1.0, "2026-12-10T04:30:00Z"],
        "station-only.example": [20.0, "2026-12-10T04:00:00Z"],
        "scrape-alias.example": [5.0, "2026-12-10T03:00:00Z"],
        "caution-gate.example": [60.0, "2026-12-10T02:00:00Z"],
      },
    },
    "/_internal_snap/evidence-m-deepseek-v4.1-flash.json": {
      "agentied.top": ["deepseek-v4.1-flash", 1, ["openai"]],
      "twin-thirdparty.example": ["deepseek-v4.1-flash", 1, ["openai"]],
      "station-only.example": ["DeepSeek-V4.1-Flash", 1, ["openai", "anthropic"]],
      "scrape-alias.example": ["deepseek-ai/DeepSeek-V4.1-Flash", 1, ["openai"]],
      "caution-gate.example": ["[按量]deepseek-v4.1-flash", 0, ["openai"]],
    },
  };

  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      if (u.pathname === "/index.html") {
        return new Response(
          '<!doctype html><html lang="zh-CN"><head><title>RelayPrice</title><meta name="description" content="default" /></head><body><div id="root"></div></body></html>',
          { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      }
      const doc = files[u.pathname];
      if (!doc) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(doc), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  } as unknown as Fetcher;
}

describe("Track 1 — Neutral Curation Engine (`evaluateRowCuration` & `/api/v1/market`)", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
    resetDataVersionCacheForTests();
    invalidatePriceShieldCache();
    invalidatePartnerCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces strict static neutrality redline in lib/curation.ts (zero self-operated/domain/partner bias)", () => {
    const src = readFileSync(new URL("../lib/curation.ts", import.meta.url), "utf8");
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(codeOnly).not.toContain("isSelfOperated");
    expect(codeOnly).not.toContain("getSelfOperatedProfile");
    expect(codeOnly).not.toContain("partnerTier");
    expect(codeOnly).not.toContain("agentied.top");
    expect(codeOnly).not.toContain("api.odys.work");
  });

  it("distinguishes model_verified vs station_only vs unverified, rejects fake/fail verdicts, and handles rawModelAliasMismatch", () => {
    const base: RowCurationInput = {
      modelSlug: "deepseek-v4.1-flash",
      canonical: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      uptime30d: 98.5,
      medianMs: 650,
      hbStrip: "....++++",
      hasFree: false,
      priceZone: "mainstream",
      minTopupCny: 5,
      fetchedAt: "2026-12-10T04:00:00Z",
      nowMs: Date.parse("2026-12-10T05:00:00Z"),
      rawModelName: "DeepSeek-V4.1-Flash",
      defaultGroupAvail: 1,
      protocols: ["openai"],
    };

    // 1) Exact modelSlug match with passing verdict -> model_verified + active + tier1_verified + no alias mismatch
    const mv = evaluateRowCuration({
      ...base,
      verifications: [
        {
          modelSlug: "deepseek-v4.1-flash",
          verdict: "authentic",
          verifiedAt: "2026-12-10T03:00:00Z",
          ttftMs: 380,
          tps: 71.2,
          uptime24h: 99.4,
          sourceName: "relayprice-probe",
        },
      ],
    });
    expect(mv.modelVerif).toEqual({
      level: "model_verified",
      verdict: "authentic",
      verifiedAt: "2026-12-10T03:00:00Z",
      ttftMs: 380,
      tps: 71.2,
      uptime24h: 99.4,
      sourceName: "relayprice-probe",
    });
    expect(mv.activity24h).toBe("active");
    expect(mv.trialBadge).toBe("low_min_topup");
    expect(mv.rawModelAliasMismatch).toBe(false);
    expect(mv.defaultGroupAvailable).toBe(true);
    expect(mv.curationTier).toBe("tier1_verified");

    // 2) Only another model verified on an L2+ station -> station_only (NOT model_verified)
    const so = evaluateRowCuration({
      ...base,
      uptime30d: 96.0, // <97 so does not qualify for station-level fast-track to tier1
      verifications: [
        {
          modelSlug: "claude-sonnet-5-5",
          verdict: "authentic",
          verifiedAt: "2026-12-10T03:00:00Z",
          ttftMs: 420,
          tps: 60,
          uptime24h: 98.0,
          sourceName: "tokenscanai",
        },
      ],
    });
    expect(so.modelVerif.level).toBe("station_only");
    expect(so.curationTier).toBe("tier2_indexed");

    // 3) Matching modelSlug with verdict=fake -> NOT model_verified; on L0 -> unverified
    const fakeRes = evaluateRowCuration({
      ...base,
      verifLevel: "L0",
      verifications: [
        {
          modelSlug: "deepseek-v4.1-flash",
          verdict: "fake",
          verifiedAt: "2026-12-10T03:00:00Z",
          ttftMs: 900,
          tps: 20,
          uptime24h: 80,
          sourceName: "probe",
        },
      ],
    });
    expect(fakeRes.modelVerif.level).toBe("unverified");
    expect(fakeRes.activity24h).toBe("unknown"); // L0 never fabricated as active!
    expect(fakeRes.curationTier).toBe("tier2_indexed");

    // 4) Prefixed rawModelName triggers rawModelAliasMismatch
    const aliased = evaluateRowCuration({
      ...base,
      verifLevel: "L0",
      rawModelName: "deepseek-ai/DeepSeek-V4.1-Flash",
    });
    expect(aliased.rawModelName).toBe("deepseek-ai/DeepSeek-V4.1-Flash");
    expect(aliased.rawModelAliasMismatch).toBe(true);
    expect(aliased.activity24h).toBe("unknown");
  });

  it("maps minTopupCny to trialBadge and enforces tier3_caution boundaries cleanly", () => {
    const base: RowCurationInput = {
      modelSlug: "gpt-6-astra",
      canonical: "gpt-6-astra",
      verifLevel: "L2+",
      uptime30d: 99.0,
      medianMs: 500,
      hbStrip: "111111111111",
      hasFree: false,
      priceZone: "mainstream",
      minTopupCny: null,
      rawModelName: "gpt-6-astra",
      defaultGroupAvail: 1,
      protocols: ["openai"],
    };

    expect(evaluateRowCuration({ ...base, hasFree: true, minTopupCny: 20 }).trialBadge).toBe("free_trial");
    expect(evaluateRowCuration({ ...base, hasFree: false, minTopupCny: 1 }).trialBadge).toBe("low_min_topup");
    expect(evaluateRowCuration({ ...base, hasFree: false, minTopupCny: 5 }).trialBadge).toBe("low_min_topup");
    expect(evaluateRowCuration({ ...base, hasFree: false, minTopupCny: 6 }).trialBadge).toBe("mid_min_topup");
    expect(evaluateRowCuration({ ...base, hasFree: false, minTopupCny: 7 }).trialBadge).toBe("mid_min_topup");
    expect(evaluateRowCuration({ ...base, hasFree: false, minTopupCny: 7.5 }).trialBadge).toBe("mid_min_topup");
    expect(evaluateRowCuration({ ...base, hasFree: false, minTopupCny: 9 }).trialBadge).toBe("mid_min_topup");
    expect(evaluateRowCuration({ ...base, hasFree: false, minTopupCny: 10 }).trialBadge).toBe("high_min_topup");
    expect(evaluateRowCuration({ ...base, hasFree: false, minTopupCny: null }).trialBadge).toBe("unknown");

    // tier3_caution triggers:
    expect(evaluateRowCuration({ ...base, priceZone: "extreme-low-risk" }).curationTier).toBe("tier3_caution");
    expect(evaluateRowCuration({ ...base, defaultGroupAvail: 0 }).curationTier).toBe("tier3_caution");
    expect(evaluateRowCuration({ ...base, minTopupCny: 50 }).curationTier).toBe("tier3_caution");

    // idle_24h when modelVerif.uptime24h === 0 -> tier3_caution
    const idle = evaluateRowCuration({
      ...base,
      nowMs: Date.parse("2026-12-10T05:00:00Z"),
      verifications: [
        {
          modelSlug: "gpt-6-astra",
          verdict: "authentic",
          verifiedAt: "2026-12-10T01:00:00Z",
          ttftMs: null,
          tps: null,
          uptime24h: 0,
          sourceName: "probe",
        },
      ],
    });
    expect(idle.activity24h).toBe("idle_24h");
    expect(idle.curationTier).toBe("tier3_caution");

    // High topup ¥20 without free trial -> tier2_indexed (not tier1, not tier3)
    const highTopup = evaluateRowCuration({ ...base, minTopupCny: 20 });
    expect(highTopup.trialBadge).toBe("high_min_topup");
    expect(highTopup.curationTier).toBe("tier2_indexed");
    expect(highTopup.curationReasons.some((r) => r.includes("¥10"))).toBe(true);
  });

  it("enriches /api/v1/market (snapshot path) with pre-filter curationSummary, tier filtering, and strict self-op neutrality", async () => {
    const { kv } = createMemoryKv();
    const env: Env = {
      DB: makeUnusedDb(),
      AUTH_KV: kv,
      ASSETS: makeCurationSnapshotAssets(),
      SHIELD_SECRET: "curation-test-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
    };

    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: { "User-Agent": BROWSER_UA, Origin: "https://agentied.work", "Sec-Fetch-Site": "same-origin" },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    const headers = { "User-Agent": BROWSER_UA, Cookie: cookie, "Sec-Fetch-Site": "same-origin" };

    // 1) Default tier=all returns all 5 stations + exact curationSummary
    const allRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash", { headers }),
      env,
    );
    expect(allRes.status).toBe(200);
    const allJson = MarketResponseSchema.parse(await allRes.json());

    expect(allJson.rows).toHaveLength(5);
    expect(allJson.curationSummary).toEqual({
      tier1Count: 2,
      tier2Count: 2,
      tier3Count: 1,
      activeTier: "all",
      modelVerifiedCount: 2,
      aliasMismatchCount: 2,
    });

    // Strict neutrality: self-operated (Agentied API) vs identical third-party (Twin ThirdParty)
    const selfRow = allJson.rows.find((r) => r.name === "Agentied API")!;
    const twinRow = allJson.rows.find((r) => r.name === "Twin ThirdParty")!;
    expect(selfRow.isSelfOperated).toBe(true);
    expect(twinRow.isSelfOperated).toBe(false);
    expect(selfRow.curationTier).toBe("tier1_verified");
    expect(twinRow.curationTier).toBe(selfRow.curationTier);
    expect(twinRow.curationReasons).toEqual(selfRow.curationReasons);
    expect(twinRow.modelVerif).toEqual(selfRow.modelVerif);
    expect(twinRow.trialBadge).toBe(selfRow.trialBadge);
    expect(twinRow.activity24h).toBe(selfRow.activity24h);
    expect(selfRow.minTopupCny).toBe(1);
    expect(selfRow.quote.rawModelName).toBe("deepseek-v4.1-flash");
    expect(selfRow.quote.rawModelAliasMismatch).toBe(false);
    expect(selfRow.quote.defaultGroupAvailable).toBe(true);
    expect(selfRow.quote.protocols).toEqual(["openai"]);
    expect(selfRow.quote.fetchedAt).toBe("2026-12-10T04:30:00Z");

    // 2) tier=tier1 filters to 2 rows while preserving full pre-filter curationSummary counts
    const t1Res = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash&tier=tier1", { headers }),
      env,
    );
    const t1Json = MarketResponseSchema.parse(await t1Res.json());
    expect(t1Json.rows).toHaveLength(2);
    expect(t1Json.pagination.total).toBe(2);
    expect(t1Json.curationSummary).toEqual({
      tier1Count: 2,
      tier2Count: 2,
      tier3Count: 1,
      activeTier: "tier1",
      modelVerifiedCount: 2,
      aliasMismatchCount: 2,
    });

    // 3) tier=tier3 filters to Caution Gate only
    const t3Res = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash&tier=tier3", { headers }),
      env,
    );
    const t3Json = MarketResponseSchema.parse(await t3Res.json());
    expect(t3Json.rows.map((r) => r.name)).toEqual(["Caution Gate"]);
    expect(t3Json.rows[0]!.quote.defaultGroupAvailable).toBe(false);
    expect(t3Json.rows[0]!.quote.rawModelAliasMismatch).toBe(true);
    expect(t3Json.curationSummary?.activeTier).toBe("tier3");
    expect(t3Json.curationSummary?.tier1Count).toBe(2);
  });

  it("enriches /api/v1/market (D1 path) by querying verifications table and loading evidence files", async () => {
    const { kv } = createMemoryKv();
    const mockD1 = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first<T>() {
            if (sql.includes("FROM models WHERE slug = ?")) {
              return {
                slug: "claude-haiku-5-5",
                canonical: "claude-haiku-5-5",
                display_name: "Claude Haiku 5.5",
                family: "claude",
                station_count: 2,
                official_in_cny: 4.0,
                official_out_cny: 20.0,
                official_cache_cny: 0.4,
                median_monthly_cny: 10.0,
              } as T;
            }
            if (sql.includes("COUNT(")) return { cnt: 2 } as T;
            if (sql.includes("total_matched")) return { total_matched: 2, verified_cnt: 1, free_cnt: 0 } as T;
            if (sql.includes("total_indexed")) {
              return { total_indexed: 2, active_gateways: 2, priced_stations: 2, verified_stations: 1, flagged_stations: 0 } as T;
            }
            if (sql.includes("FROM meta")) return { value: "2026-12-10T05:00:00Z" } as T;
            return null;
          },
          async all<T>() {
            if (sql.includes("WHERE is_flagship = 1")) {
              return {
                results: [
                  {
                    slug: "claude-haiku-5-5",
                    canonical: "claude-haiku-5-5",
                    display_name: "Claude Haiku 5.5",
                    family: "claude",
                    station_count: 2,
                    official_in_cny: 4.0,
                    official_out_cny: 20.0,
                    official_cache_cny: 0.4,
                    median_monthly_cny: 10.0,
                  },
                ] as T[],
              };
            }
            if (sql.includes("WITH base AS")) {
              return {
                results: [
                  {
                    domain: "d1-verified.example",
                    name: "D1 Verified",
                    grade: "A",
                    score: 91,
                    verif_level: "L2+",
                    is_flagged: 0,
                    uptime_30d: 99.2,
                    median_ms: 480,
                    hb_strip: "111111111111",
                    traffic_rank: 20000,
                    domain_age_days: 365,
                    model_count: 80,
                    group_count: 2,
                    has_free: 0,
                    has_web_chat: 0,
                    has_caveat_groups: 0,
                    has_anthropic: 1,
                    topup_price: 1,
                    cache_coverage: 80,
                    verif_tps: 62,
                    verif_ttft_ms: 430,
                    verif_cache_rate: 0.8,
                    dims_compact: "85,85,85,85,85,85,85",
                    fetched_at: "2026-12-10T04:00:00Z",
                    model_slug: "claude-haiku-5-5",
                    group_name: "default",
                    group_ratio: 1,
                    lane: "standard",
                    kind: "token",
                    input_cny: 2.0,
                    output_cny: 10.0,
                    cache_cny: 0.2,
                    call_cny: null,
                    monthly_cny: 9.0,
                    savings_pct: 90,
                    is_free: 0,
                    mirror_count: 1,
                    all_domains: "d1-verified.example",
                    review_count: 1,
                    review_avg: 4.9,
                  },
                  {
                    domain: "d1-scrape.example",
                    name: "D1 ScrapeOnly",
                    grade: "B",
                    score: 75,
                    verif_level: "L0",
                    is_flagged: 0,
                    uptime_30d: 98.0,
                    median_ms: 700,
                    hb_strip: "111111111111",
                    traffic_rank: 90000,
                    domain_age_days: 120,
                    model_count: 50,
                    group_count: 1,
                    has_free: 0,
                    has_web_chat: 0,
                    has_caveat_groups: 0,
                    has_anthropic: 1,
                    topup_price: 1,
                    cache_coverage: 50,
                    verif_tps: null,
                    verif_ttft_ms: null,
                    verif_cache_rate: null,
                    dims_compact: "75,75,75,75,75,75,75",
                    fetched_at: "2026-12-10T03:00:00Z",
                    model_slug: "claude-haiku-5-5",
                    group_name: "default",
                    group_ratio: 1,
                    lane: "standard",
                    kind: "token",
                    input_cny: 2.2,
                    output_cny: 11.0,
                    cache_cny: null,
                    call_cny: null,
                    monthly_cny: 10.0,
                    savings_pct: 89,
                    is_free: 0,
                    mirror_count: 1,
                    all_domains: "d1-scrape.example",
                    review_count: 0,
                    review_avg: null,
                  },
                ] as T[],
              };
            }
            if (sql.includes("FROM verifications")) {
              return {
                results: [
                  {
                    station_domain: "d1-verified.example",
                    model_slug: "claude-haiku-5-5",
                    tier: "L2",
                    verdict: "authentic",
                    uptime_24h: 100,
                    ttft_ms: 410,
                    tps: 66,
                    source_name: "relayprice-d1",
                    verified_at: new Date(Date.now() - 2 * 3600_000).toISOString(),
                  },
                ] as T[],
              };
            }
            if (sql.includes("GROUP BY family")) {
              return { results: [{ family: "claude", cnt: 1 }] as T[] };
            }
            return { results: [] as T[] };
          },
          async run() {
            return { success: true };
          },
        };
      },
    } as unknown as D1Database;

    const evidenceOnlyAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        if (u.pathname === "/_internal_snap/evidence-stations.json") {
          return new Response(
            JSON.stringify({
              schema: 1,
              trackedModels: ["claude-haiku-5-5"],
              s: {
                "d1-verified.example": [2.0, "2026-12-10T04:30:00Z"],
                "d1-scrape.example": [15.0, "2026-12-10T03:30:00Z"],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.pathname === "/_internal_snap/evidence-m-claude-haiku-5-5.json") {
          return new Response(
            JSON.stringify({
              "d1-verified.example": ["claude-haiku-5-5", 1, ["anthropic", "openai"]],
              "d1-scrape.example": ["anthropic/claude-haiku-5-5", 1, ["openai"]],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      },
    } as unknown as Fetcher;

    const env: Env = {
      DB: mockD1,
      AUTH_KV: kv,
      ASSETS: evidenceOnlyAssets,
      SHIELD_SECRET: "d1-curation-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
    };

    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: { "User-Agent": BROWSER_UA, Origin: "https://agentied.work", "Sec-Fetch-Site": "same-origin" },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    const headers = { "User-Agent": BROWSER_UA, Cookie: cookie, "Sec-Fetch-Site": "same-origin" };

    const res = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-haiku-5-5&tier=tier1", { headers }),
      env,
    );
    expect(res.status).toBe(200);
    const json = MarketResponseSchema.parse(await res.json());

    expect(json.curationSummary).toEqual({
      tier1Count: 1,
      tier2Count: 1,
      tier3Count: 0,
      activeTier: "tier1",
      modelVerifiedCount: 1,
      aliasMismatchCount: 1,
    });
    expect(json.rows).toHaveLength(1);
    expect(json.rows[0]!.name).toBe("D1 Verified");
    expect(json.rows[0]!.modelVerif?.level).toBe("model_verified");
    expect(json.rows[0]!.modelVerif?.sourceName).toBe("relayprice-d1");
    expect(json.rows[0]!.trialBadge).toBe("low_min_topup");
    expect(json.rows[0]!.quote.protocols).toEqual(["anthropic", "openai"]);
  });
});

describe("Track 1 — Playground API (`/api/v1/playground/*`) & SEO metadata", () => {
  beforeEach(() => {
    resetPlaygroundStateForTests();
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function buildPlaygroundEnv(overrides?: Partial<Env>): { env: Env; store: Map<string, string> } {
    const { kv, store } = createMemoryKv();
    const env: Env = {
      DB: makeUnusedDb(),
      AUTH_KV: kv,
      ASSETS: makeCurationSnapshotAssets(),
      SHIELD_SECRET: "pg-test-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
      ...overrides,
    };
    return { env, store };
  }

  it("GET /api/v1/playground/config works unauthenticated, reflects liveReady/budget/Turnstile, and never leaks secrets", async () => {
    const { env } = buildPlaygroundEnv({
      PLAYGROUND_DAILY_BUDGET_CNY: "8",
      TURNSTILE_SECRET: "ts-secret",
      TURNSTILE_SITEKEY: "0x4AAAAA_TEST_KEY",
    });

    const res = await app.fetch(
      new Request("https://agentied.work/api/v1/playground/config", {
        headers: { "User-Agent": BROWSER_UA, "X-RP-Client": "web-v2" },
      }),
      env,
    );
    expect(res.status).toBe(200);
    const json = PlaygroundConfigResponseSchema.parse(await res.json());

    expect(json.liveReady).toBe(false);
    expect(json.turnstileRequired).toBe(true);
    expect(json.turnstileSitekey).toBe("0x4AAAAA_TEST_KEY");
    expect(json.hourlyLimitPerIp).toBe(3);
    expect(json.dailyBudgetPerChannelCny).toBe(8);
    expect(json.models.map((m) => m.slug)).toEqual(["deepseek-v3.2", "deepseek-v4.1-flash", "claude-sonnet-5-5"]);
    expect(json.templates.map((t) => t.id)).toEqual(["code_debug", "tech_translate", "json_extract"]);
    expect(json.templates.every((t) => t.maxSnippetChars === 600)).toBe(true);
    expect(json.channels.length).toBeGreaterThanOrEqual(2);
    expect(json.channels.every((c) => c.ready === false && c.remainingBudgetCny === 8)).toBe(true);

    // When PLAYGROUND_CHANNELS_JSON is set, liveReady becomes true and apiKey is never exposed
    const secretKey = "sk-super-secret-sandbox-key-999999";
    const { env: env2 } = buildPlaygroundEnv({
      PLAYGROUND_CHANNELS_JSON: JSON.stringify([
        {
          id: "ch-alpha",
          label: "Alpha Relay",
          domain: "alpha.example",
          baseUrl: "https://alpha.example",
          apiKey: secretKey,
          isSelfOperated: false,
          badge: "实测通道",
          models: ["deepseek-v4.1-flash"],
          inputCnyPerM: 0.3,
          outputCnyPerM: 1.2,
          dailyBudgetCny: 6,
        },
      ]),
    });
    const res2 = await app.fetch(
      new Request("https://agentied.work/api/v1/playground/config", {
        headers: { "User-Agent": BROWSER_UA, "X-RP-Client": "web-v2" },
      }),
      env2,
    );
    expect(res2.status).toBe(200);
    const text2 = await res2.text();
    expect(text2).not.toContain(secretKey);
    const json2 = PlaygroundConfigResponseSchema.parse(JSON.parse(text2));
    expect(json2.liveReady).toBe(true);
    expect(json2.channels[0]?.id).toBe("ch-alpha");
    expect(json2.channels[0]?.ready).toBe(true);
    expect(json2.channels[0]?.remainingBudgetCny).toBe(6);
  });

  it("POST /api/v1/playground/run returns honest 503 when unconfigured, rejects scraper UAs (403) and invalid templates (400)", async () => {
    const { env } = buildPlaygroundEnv();

    // 1) Scraper UA -> 403
    const botRes = await app.fetch(
      new Request("https://agentied.work/api/v1/playground/run", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "curl/8.7.1" },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          templateId: "code_debug",
          snippet: "const a = 1 + 2;",
        }),
      }),
      env,
    );
    expect(botRes.status).toBe(403);
    expect(await botRes.json()).toMatchObject({ ok: false, error: "bot_blocked" });

    // 2) Invalid template -> 400
    const badTpl = await app.fetch(
      new Request("https://agentied.work/api/v1/playground/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
          Origin: "https://agentied.work",
          "X-RP-Client": "web-v2",
        },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          templateId: "free_chat_jailbreak",
          snippet: "hello world test snippet",
        }),
      }),
      env,
    );
    expect(badTpl.status).toBe(400);
    expect(await badTpl.json()).toMatchObject({ ok: false, error: "invalid_request" });

    // 3) Unconfigured platform pool -> honest 503 (never fake AI responses!)
    const uncfg = await app.fetch(
      new Request("https://agentied.work/api/v1/playground/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
          Origin: "https://agentied.work",
          "X-RP-Client": "web-v2",
        },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          templateId: "code_debug",
          snippet: "const arr = [1,2,3]; arr.forEach(async x => await fetch(x));",
        }),
      }),
      env,
    );
    expect(uncfg.status).toBe(503);
    expect(await uncfg.json()).toMatchObject({
      ok: false,
      error: "sandbox_pool_unconfigured",
    });
  });

  it("POST /api/v1/playground/run BYOK mode blocks localhost/private SSRF targets (403) and runs public SSE + JSON channels in parallel", async () => {
    const { env } = buildPlaygroundEnv();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1) Localhost SSRF block -> 403 and zero fetch calls
    for (const privateUrl of ["http://localhost:8080", "http://127.0.0.1:3000", "http://169.254.169.254"]) {
      const res = await app.fetch(
        new Request("https://agentied.work/api/v1/playground/run", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": BROWSER_UA,
            Origin: "https://agentied.work",
            "X-RP-Client": "web-v2",
          },
          body: JSON.stringify({
            model: "deepseek-v4.1-flash",
            templateId: "json_extract",
            snippet: "WARN status=429 model=deepseek-v4.1-flash",
            byokChannels: [
              {
                label: "Local Probe",
                baseUrl: privateUrl,
                apiKey: "sk-local-test-123456",
                modelName: "deepseek-v4.1-flash",
                protocol: "openai",
              },
            ],
          }),
        }),
        env,
      );
      expect(res.status, `${privateUrl} must be blocked with 403`).toBe(403);
      expect(await res.json()).toMatchObject({ ok: false, error: "ssrf_blocked" });
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2) Parallel BYOK execution (SSE streaming OpenAI + JSON Anthropic + error redaction)
    const userSecretKey = "sk-byok-secret-never-leak-777";
    const longOutput = "A".repeat(600);
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://relay-a.example/v1/chat/completions") {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ model: "deepseek-v4.1-flash-real", choices: [{ delta: { content: longOutput.slice(0, 300) } }] })}\n\n`,
              ),
            );
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ model: "deepseek-v4.1-flash-real", choices: [{ delta: { content: longOutput.slice(300) } }], usage: { prompt_tokens: 120, completion_tokens: 80 } })}\n\n`,
              ),
            );
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url === "https://relay-b.example/v1/messages") {
        return new Response(
          JSON.stringify({
            model: "claude-sonnet-5-5-20260901",
            content: [{ type: "text", text: '{"status":429}' }],
            usage: { input_tokens: 100, output_tokens: 24 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://relay-c.example/v1/chat/completions") {
        return new Response(
          JSON.stringify({ error: { message: `Invalid key ${userSecretKey}` } }),
          { status: 401, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const runRes = await app.fetch(
      new Request("https://agentied.work/api/v1/playground/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
          Origin: "https://agentied.work",
          "X-RP-Client": "web-v2",
        },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          templateId: "json_extract",
          snippet: "WARN status=429 model=deepseek-v4.1-flash",
          byokChannels: [
            {
              label: "Relay A",
              baseUrl: "https://relay-a.example",
              apiKey: "sk-relay-a-123456",
              modelName: "deepseek-v4.1-flash",
              protocol: "openai",
              inputCnyPerM: 0.25,
              outputCnyPerM: 1.0,
            },
            {
              label: "Relay B",
              baseUrl: "https://relay-b.example",
              apiKey: "sk-relay-b-123456",
              modelName: "claude-sonnet-5-5",
              protocol: "anthropic",
              inputCnyPerM: 18,
              outputCnyPerM: 90,
            },
            {
              label: "Relay C",
              baseUrl: "https://relay-c.example",
              apiKey: userSecretKey,
              modelName: "deepseek-v4.1-flash",
              protocol: "openai",
            },
          ],
        }),
      }),
      env,
    );

    expect(runRes.status).toBe(200);
    const rawText = await runRes.text();
    expect(rawText).not.toContain(userSecretKey); // Zero key leakage!
    const parsed = PlaygroundRunResponseSchema.parse(JSON.parse(rawText));

    expect(parsed.mode).toBe("byok");
    expect(parsed.hourlyRemaining).toBeNull();
    expect(parsed.results).toHaveLength(3);

    const rA = parsed.results[0]!;
    expect(rA.ok).toBe(true);
    expect(rA.rawModelEcho).toBe("deepseek-v4.1-flash-real");
    expect(rA.promptTokens).toBe(120);
    expect(rA.completionTokens).toBe(80);
    expect(rA.outputPreview.length).toBe(420); // Safely truncated to 420 chars
    expect(rA.estCostCny).toBeCloseTo(0.00011, 5);
    expect(rA.ttftMs).not.toBeNull();

    const rB = parsed.results[1]!;
    expect(rB.ok).toBe(true);
    expect(rB.rawModelEcho).toBe("claude-sonnet-5-5-20260901");
    expect(rB.outputPreview).toBe('{"status":429}');

    const rC = parsed.results[2]!;
    expect(rC.ok).toBe(false);
    expect(rC.httpStatus).toBe(401);
    expect(rC.error).toContain("[REDACTED]");
  });

  it("POST /api/v1/playground/run platform_pool enforces Turnstile, 3/hour per-IP rate limit, and daily spend tracking in AUTH_KV", async () => {
    const { env, store } = buildPlaygroundEnv({
      AGENTIED_SANDBOX_KEY: "sk-agentied-sandbox-test-key",
      TURNSTILE_SECRET: "ts-secret-test",
      TURNSTILE_SITEKEY: "0x4AAAAA_SITEKEY",
      PLAYGROUND_DAILY_BUDGET_CNY: "5",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("challenges.cloudflare.com/turnstile/v0/siteverify")) {
        const params = new URLSearchParams(String(init?.body || ""));
        const tok = params.get("response") || "";
        if (tok === "valid-ts-token") {
          return new Response(
            JSON.stringify({ success: true, hostname: "agentied.work", action: "playground" }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }), {
          status: 200,
        });
      }
      if (url === "https://agentied.top/v1/chat/completions") {
        return new Response(
          JSON.stringify({
            model: "deepseek-v4.1-flash",
            choices: [{ message: { content: "修复建议：使用 Promise.all 替代 forEach async。" } }],
            usage: { prompt_tokens: 150, completion_tokens: 60 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const baseReq = (turnstileToken?: string) =>
      new Request("https://agentied.work/api/v1/playground/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
          Origin: "https://agentied.work",
          "X-RP-Client": "web-v2",
          "CF-Connecting-IP": "198.51.100.42",
        },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          templateId: "code_debug",
          snippet: "ids.forEach(async (id) => await fetch(id));",
          ...(turnstileToken !== undefined ? { turnstileToken } : {}),
        }),
      });

    // 1) Missing Turnstile token -> 403
    const noTs = await app.fetch(baseReq(), env);
    expect(noTs.status).toBe(403);
    expect(await noTs.json()).toMatchObject({ ok: false, error: "turnstile_failed" });

    // 2) First 3 calls succeed and decrement hourlyRemaining 2 -> 1 -> 0
    for (let i = 0; i < 3; i++) {
      const r = await app.fetch(baseReq("valid-ts-token"), env);
      expect(r.status).toBe(200);
      const j = PlaygroundRunResponseSchema.parse(await r.json());
      expect(j.mode).toBe("platform_pool");
      expect(j.hourlyRemaining).toBe(2 - i);
      expect(j.results).toHaveLength(1);
      expect(j.results[0]!.ok).toBe(true);
      expect(j.results[0]!.channelId).toBe("agentied");
    }

    // Verify daily spend recorded in AUTH_KV
    const dateKey = new Date().toISOString().slice(0, 10);
    const budgetKey = `pg:budget:${dateKey}:agentied`;
    expect(Number(store.get(budgetKey))).toBeGreaterThan(0);

    // 3) 4th call from same IP within the same hour -> 429 rate_limit_exceeded
    const r4 = await app.fetch(baseReq("valid-ts-token"), env);
    expect(r4.status).toBe(429);
    const j4 = (await r4.json()) as { ok: boolean; error: string; message: string };
    expect(j4.ok).toBe(false);
    expect(j4.error).toBe("rate_limit_exceeded");
    expect(j4.message).toContain("3 次");
  });

  it("exposes SEO metadata, sitemap entries, and llms.txt links for /setup, /playground, /api, /business, and /community (with /membership 301)", async () => {
    const { env } = buildPlaygroundEnv();

    for (const [path, keyword] of [
      ["/playground", "实测沙盒"],
      ["/setup", "10 秒客户端配置中心"],
      ["/api", "中转雷达 API · DeepSeek / Claude / GPT 统一聚合接口"],
      ["/business", "企业采购（按量洽谈）与规范开票"],
      ["/community", "实测广场"],
    ] as const) {
      const res = await app.fetch(
        new Request(`https://agentied.work${path}`, { headers: { "User-Agent": BROWSER_UA } }),
        env,
      );
      expect(res.status, `GET ${path} should return 200`).toBe(200);
      const html = await res.text();
      expect(html).toContain(keyword);
      expect(html).toContain(`<link rel="canonical" href="https://agentied.work${path}" />`);
    }

    const legacy = await app.fetch(
      new Request("https://agentied.work/membership?ref=x", { headers: { "User-Agent": BROWSER_UA }, redirect: "manual" }),
      env,
    );
    expect(legacy.status).toBe(301);
    expect(legacy.headers.get("location")).toBe("/community?ref=x");

    const smRes = await app.fetch(new Request("https://agentied.work/sitemap.xml"), env);
    expect(smRes.status).toBe(200);
    const smXml = await smRes.text();
    expect(smXml).toContain("<loc>https://agentied.work/playground</loc>");
    expect(smXml).toContain("<loc>https://agentied.work/setup</loc>");
    expect(smXml).toContain("<loc>https://agentied.work/api</loc>");
    expect(smXml).toContain("<loc>https://agentied.work/business</loc>");
    expect(smXml).toContain("<loc>https://agentied.work/community</loc>");
    expect(smXml).not.toContain("membership");
    expect(smXml).not.toContain("/one-key</loc>");
    expect(smXml).not.toContain("/sla</loc>");

    const llmsRes = await app.fetch(new Request("https://agentied.work/llms.txt"), env);
    expect(llmsRes.status).toBe(200);
    const llmsTxt = await llmsRes.text();
    expect(llmsTxt).toContain("https://agentied.work/playground");
    expect(llmsTxt).toContain("https://agentied.work/setup");
    expect(llmsTxt).toContain("https://agentied.work/api");
    expect(llmsTxt).toContain("https://agentied.work/business");
    expect(llmsTxt).toContain("https://agentied.work/community");
    expect(llmsTxt).not.toContain("membership");
    expect(llmsTxt).not.toContain("/one-key");
    expect(llmsTxt).not.toContain("/sla");
    expect(llmsTxt).not.toContain("省心会员");
    expect(llmsTxt).not.toContain("回本");
  });
});
