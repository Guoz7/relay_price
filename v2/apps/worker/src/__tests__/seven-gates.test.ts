import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MarketResponseSchema,
  SevenGatePassportSchema,
  SiteDetailResponseSchema,
} from "@relay/shared";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import {
  computeSevenGatePassport,
  decodeEvidenceStationTuple,
  evaluateRowCuration,
  matchesVetoFilters,
  parseTimestampUtcMs,
  resetCurationCacheForTests,
  resolveCorrectedTopupScale,
  scaleOptCny,
  type EvidenceStationRecord,
  type RowCurationInput,
} from "../lib/curation.js";
import { invalidatePartnerCache } from "../lib/partners.js";
import { invalidatePriceShieldCache } from "../lib/price-shield.js";
import { queryMarketFromSnapshot, resetSnapshotCacheForTests } from "../lib/snapshot.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const FIXED_NOW_ISO = "2026-12-10T06:00:00Z";
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);

function hoursAgoIso(hours: number, baseMs = FIXED_NOW_MS): string {
  return new Date(baseMs - hours * 3_600_000).toISOString();
}

function makeEvidenceRecord(overrides?: Partial<EvidenceStationRecord>): EvidenceStationRecord {
  const freshIso = hoursAgoIso(2);
  return {
    minTopupCny: 1,
    fetchedAt: freshIso,
    gate1Policy: "OPEN",
    gate1Detail: "无嵌框拦截 (HTTP 200)",
    gate1ProbedAt: freshIso,
    rateFlag: "VERIFIED",
    rateExtracted: 1,
    trialGrade: "FREE",
    regFlags: 3, // regKnown + regEnabled
    registrationEnabled: true,
    emailVerify: false,
    turnstile: false,
    payMethods: ["alipay", "wechat_pay"],
    supportGrade: "FULL",
    supportSummary: "QQ群 · 微信 · 文档 · 状态页",
    statusPageUrl: "https://status.example.org/",
    enrichedAt: freshIso,
    hasSchema2: true,
    ...overrides,
  };
}

function createMemoryKv(initial?: Record<string, string>): KVNamespace {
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
  score: number;
  uptime30d: number | null;
  medianMs: number | null;
  verifLevel: string;
  topupPrice: number | null;
  flags?: number;
  dsMon: number;
  fetchedAt?: string;
}) {
  const ts = opts.fetchedAt ?? new Date(Date.now() - 2 * 3_600_000).toISOString();
  return [
    opts.domain, // 0
    opts.name, // 1
    "A", // 2
    opts.score, // 3
    1, // 4
    "active", // 5
    opts.flags ?? 16, // 6 (bit2=hasFree, bit16=hasAnthropic)
    null, // 7
    opts.uptime30d, // 8
    opts.medianMs, // 9
    900, // 10
    "oooooooooooo", // 11
    40000, // 12
    365, // 13
    98, // 14
    55, // 15
    70, // 16
    opts.topupPrice, // 17
    opts.verifLevel, // 18
    68, // 19
    380, // 20
    0.85, // 21
    120, // 22
    3, // 23
    85, // 24
    18.0, // 25
    2.5, // 26
    12.5, // 27
    12.0, // 28
    1.8, // 29
    9.0, // 30
    opts.dsMon, // 31
    0.3, // 32
    1.2, // 33
    "88,88,88,88,88,88,88", // 34
    ts, // 35
    ts, // 36
    null, // 37
    3, // 38
    4.9, // 39
    `https://${opts.domain}`, // 40
    null, // 41
  ];
}

function buildSevenGateSnapshotAssets(): Fetcher {
  const freshIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "seven-gates-test-v1",
      updatedAt: freshIso,
      corpus: {
        totalIndexed: 6,
        activeGateways: 6,
        pricedStations: 6,
        totalModels: 2,
        verifiedStations: 4,
        flaggedStations: 0,
        freeStations: 2,
      },
      flagships: [
        {
          slug: "deepseek-v4.1-flash",
          canonical: "deepseek-v4.1-flash",
          displayName: "DeepSeek V4.1 Flash",
          family: "deepseek",
          stationCount: 6,
          officialInCny: 2.0,
          officialOutCny: 8.0,
          officialCacheCny: 0.2,
          medianMonthlyCny: 3.0,
        },
        {
          slug: "deepseek-v3.2",
          canonical: "deepseek-v3.2",
          displayName: "DeepSeek V3.2",
          family: "deepseek",
          stationCount: 2,
          officialInCny: 2.0,
          officialOutCny: 3.0,
          officialCacheCny: 0.2,
          medianMonthlyCny: 2.8,
        },
      ],
      families: [{ id: "deepseek", count: 2 }],
      adSlots: [],
      changes: [],
      verifications: {
        "agentied.top": [
          [
            "L2",
            "authentic",
            "deepseek-v4.1-flash",
            99.8,
            390,
            66.0,
            0.86,
            10,
            10,
            "relayprice-probe",
            "ok",
            null,
            freshIso,
          ],
        ],
        "twin-peer.example": [
          [
            "L2",
            "authentic",
            "deepseek-v4.1-flash",
            99.8,
            390,
            66.0,
            0.86,
            10,
            10,
            "relayprice-probe",
            "ok",
            null,
            freshIso,
          ],
        ],
        "suspected73.example": [
          [
            "L2",
            "authentic",
            "deepseek-v4.1-flash",
            99.5,
            400,
            60.0,
            0.8,
            10,
            10,
            "relayprice-probe",
            "ok",
            null,
            freshIso,
          ],
        ],
        "nosupport.example": [
          [
            "L2",
            "authentic",
            "deepseek-v4.1-flash",
            99.4,
            420,
            62.0,
            0.8,
            10,
            10,
            "relayprice-probe",
            "ok",
            null,
            freshIso,
          ],
        ],
      },
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        // 0: self-operated twin (strictVerified, VERIFIED, FULL, FREE, OPEN) -> monthly ¥2.5
        makeStationTuple({
          domain: "agentied.top",
          name: "Agentied API",
          score: 92,
          uptime30d: 99.8,
          medianMs: 380,
          verifLevel: "L2+",
          topupPrice: 1.0,
          flags: 18,
          dsMon: 2.5,
          fetchedAt: freshIso,
        }),
        // 1: third-party identical twin -> MUST yield identical passport & curationTier!
        makeStationTuple({
          domain: "twin-peer.example",
          name: "Twin Peer API",
          score: 92,
          uptime30d: 99.8,
          medianMs: 380,
          verifLevel: "L2+",
          topupPrice: 1.0,
          flags: 18,
          dsMon: 2.5,
          fetchedAt: freshIso,
        }),
        // 2: SUSPECTED_DEFAULT_73 with artificially cheap ¥1.2 monthly -> MUST be L-D, tier3_caution, pushed AFTER verified/claimed on cheapest!
        makeStationTuple({
          domain: "suspected73.example",
          name: "Suspected 7.3 Relay",
          score: 88,
          uptime30d: 99.5,
          medianMs: 400,
          verifLevel: "L2+",
          topupPrice: 7.3,
          flags: 16,
          dsMon: 1.2,
          fetchedAt: freshIso,
        }),
        // 3: NULL_RATE with artificially ultra-cheap ¥1.0 monthly -> MUST be L-D, excluded from tier1, pushed AFTER verified/claimed on cheapest!
        makeStationTuple({
          domain: "nullrate.example",
          name: "Null Rate Relay",
          score: 85,
          uptime30d: 99.0,
          medianMs: 450,
          verifLevel: "L2+",
          topupPrice: null,
          flags: 16,
          dsMon: 1.0,
          fetchedAt: freshIso,
        }),
        // 4: 三无站 (supportGrade: NONE) with verified rate ¥2.2 -> MUST be tier3_caution & excluded by onlyHasSupport=1!
        makeStationTuple({
          domain: "nosupport.example",
          name: "No Support Relay",
          score: 86,
          uptime30d: 99.4,
          medianMs: 420,
          verifLevel: "L2+",
          topupPrice: 1.0,
          flags: 16,
          dsMon: 2.2,
          fetchedAt: freshIso,
        }),
        // 5: MULTI_SOURCE + BASIC support + HIGH_ENTRY ¥80 + REDIRECT (raw domain in detail) -> ¥2.0 monthly
        makeStationTuple({
          domain: "multisource-high.example",
          name: "MultiSource HighEntry",
          score: 84,
          uptime30d: 99.0,
          medianMs: 500,
          verifLevel: "L0",
          topupPrice: 1.0,
          flags: 16,
          dsMon: 2.0,
          fetchedAt: freshIso,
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
          6,
          3.0,
          1.0,
          "nullrate.example",
          "agentied.top",
        ],
        [
          "deepseek-v3.2",
          "deepseek-v3.2",
          "DeepSeek V3.2",
          "deepseek",
          1,
          2.0,
          3.0,
          0.2,
          2,
          2.8,
          2.0,
          "twin-peer.example",
          "twin-peer.example",
        ],
      ],
    },
    "/_internal_snap/market-deepseek-v4.1-flash.json": {
      schema: 1,
      slug: "deepseek-v4.1-flash",
      rows: [
        [0, "default", 1.0, 0, 0, 0.25, 1.0, 0.05, null, 2.5, 98, 0],
        [1, "default", 1.0, 0, 0, 0.25, 1.0, 0.05, null, 2.5, 98, 0],
        [2, "default", 1.0, 0, 0, 0.12, 0.48, 0.02, null, 1.2, 99, 0],
        [3, "default", 1.0, 0, 0, 0.10, 0.40, 0.02, null, 1.0, 99, 0],
        [4, "default", 1.0, 0, 0, 0.22, 0.88, 0.04, null, 2.2, 98, 0],
        [5, "default", 1.0, 0, 0, 0.20, 0.80, 0.04, null, 2.0, 98, 0],
      ],
    },
    // NOTE: intentionally NO market-deepseek-v3.2.json to test graceful fallback to D1!
    "/_internal_snap/evidence-stations.json": {
      schema: 2,
      trackedModels: ["deepseek-v4.1-flash", "deepseek-v3.2"],
      s: {
        "agentied.top": [
          1.0,
          freshIso,
          "OPEN",
          "无嵌框拦截 (HTTP 200)",
          freshIso,
          "VERIFIED",
          1.0,
          "FREE",
          3,
          ["alipay", "wechat_pay"],
          "FULL",
          "QQ群 · 微信 · 文档 · 状态页",
          "https://status.agentied.top/",
          freshIso,
        ],
        "twin-peer.example": [
          1.0,
          freshIso,
          "OPEN",
          "无嵌框拦截 (HTTP 200)",
          freshIso,
          "VERIFIED",
          1.0,
          "FREE",
          3,
          ["alipay", "wechat_pay"],
          "FULL",
          "QQ群 · 微信 · 文档 · 状态页",
          "https://status.twin-peer.example/",
          freshIso,
        ],
        "suspected73.example": [
          5.0,
          freshIso,
          "COMPANION",
          "存在 SameSite 登录 Cookie",
          freshIso,
          "SUSPECTED_DEFAULT_73",
          7.3,
          "LOW_ENTRY",
          3,
          ["stripe"],
          "BASIC",
          "QQ群 · 文档",
          null,
          freshIso,
        ],
        "nullrate.example": [
          5.0,
          freshIso,
          "OPEN",
          "无嵌框拦截 (HTTP 200)",
          freshIso,
          "NULL_RATE",
          null,
          "CARD_KEY",
          3,
          ["card_shop"],
          "BASIC",
          "TG · 文档",
          null,
          freshIso,
        ],
        "nosupport.example": [
          2.0,
          freshIso,
          "OPEN",
          "无嵌框拦截 (HTTP 200)",
          freshIso,
          "VERIFIED",
          1.0,
          "LOW_ENTRY",
          3,
          ["alipay"],
          "NONE",
          "三无站点（无群/无客服/无文档）",
          null,
          freshIso,
        ],
        "multisource-high.example": [
          80.0,
          freshIso,
          "REDIRECT",
          "重定向至 www.multisource-high.example",
          freshIso,
          "MULTI_SOURCE",
          1.0,
          "HIGH_ENTRY",
          7, // regKnown + regEnabled + emailVerify
          ["bank_transfer"],
          "BASIC",
          "微信 · 文档",
          "https://status.multisource-high.example/",
          freshIso,
        ],
      },
    },
    "/_internal_snap/evidence-m-deepseek-v4.1-flash.json": {
      "agentied.top": ["deepseek-v4.1-flash", 1, ["openai"]],
      "twin-peer.example": ["deepseek-v4.1-flash", 1, ["openai"]],
      "suspected73.example": ["deepseek-v4.1-flash", 1, ["openai"]],
      "nullrate.example": ["deepseek-v4.1-flash", 1, ["openai"]],
      "nosupport.example": ["deepseek-v4.1-flash", 1, ["openai"]],
      "multisource-high.example": ["deepseek-v4.1-flash", 1, ["openai"]],
    },
  };

  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const doc = files[u.pathname];
      if (!doc) {
        // Simulate SPA fallback returning HTML for missing snapshot file (e.g. market-deepseek-v3.2.json)
        return new Response("<!doctype html><html><body>SPA</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      return new Response(JSON.stringify(doc), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  } as unknown as Fetcher;
}

describe("Track 1 — 7-Gate Deterministic Passport, Evidence Grades & Veto Engine", () => {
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

  it("decodes 14-element schema 2 tuples, regFlags bitmask, naive UTC timestamps, and legacy 2-element schema 1 tuples", () => {
    const s2 = decodeEvidenceStationTuple([
      5,
      "2026-12-10T05:00:00",
      "COMPANION",
      "存在 SameSite 登录 Cookie",
      "2026-12-10T05:30:00",
      "MULTI_SOURCE",
      1,
      "CARD_KEY",
      13, // 1=regKnown, 0=regDisabled, 4=emailVerify, 8=turnstile
      ["alipay", "card_shop", "alipay"],
      "FULL",
      "QQ群 · 微信 · 文档 · 状态页",
      "https://status.demo.example/",
      "2026-12-10T05:40:00",
    ]);
    expect(s2.hasSchema2).toBe(true);
    expect(s2.minTopupCny).toBe(5);
    expect(s2.gate1Policy).toBe("COMPANION");
    expect(s2.rateFlag).toBe("MULTI_SOURCE");
    expect(s2.rateExtracted).toBe(1);
    expect(s2.trialGrade).toBe("CARD_KEY");
    expect(s2.registrationEnabled).toBe(false);
    expect(s2.emailVerify).toBe(true);
    expect(s2.turnstile).toBe(true);
    expect(s2.payMethods).toEqual(["alipay", "card_shop"]);
    expect(s2.supportGrade).toBe("FULL");
    expect(s2.statusPageUrl).toBe("https://status.demo.example/");

    // regFlags=0 -> unknown registration flags (all null)
    const unknownReg = decodeEvidenceStationTuple([
      null,
      "2026-12-10T05:00:00",
      "UNKNOWN",
      null,
      null,
      "NULL_RATE",
      null,
      "UNKNOWN",
      0,
      [],
      "NONE",
      "三无站点",
      null,
      null,
    ]);
    expect(unknownReg.registrationEnabled).toBeNull();
    expect(unknownReg.emailVerify).toBeNull();
    expect(unknownReg.turnstile).toBeNull();

    // Legacy 2-element schema 1 tuple degrades gracefully
    const s1 = decodeEvidenceStationTuple([10, "2026-12-10T04:00:00Z"]);
    expect(s1.hasSchema2).toBe(false);
    expect(s1.minTopupCny).toBe(10);
    expect(s1.fetchedAt).toBe("2026-12-10T04:00:00Z");
    expect(s1.gate1Policy).toBe("UNKNOWN");
    expect(s1.rateFlag).toBeNull();
    expect(s1.supportGrade).toBeNull();
    expect(s1.trialGrade).toBeNull();
    expect(s1.payMethods).toEqual([]);

    // Naive UTC timestamp equals explicit Z timestamp regardless of machine local TZ
    expect(parseTimestampUtcMs("2026-12-10T05:00:00")).toBe(parseTimestampUtcMs("2026-12-10T05:00:00Z"));
    expect(parseTimestampUtcMs("2026-12-10 05:00:00")).toBe(parseTimestampUtcMs("2026-12-10T05:00:00Z"));
  });

  it("computes all 7 gates, 4-level Evidence Grades (L-A/L-B/L-C/L-D), and strictVerified boundaries accurately", () => {
    const freshVerif = {
      modelSlug: "deepseek-v4.1-flash",
      verdict: "authentic",
      verifiedAt: hoursAgoIso(2),
      ttftMs: 360,
      tps: 72.5,
      uptime24h: 99.6,
      sourceName: "probe-truth",
    };

    // 1) Perfect strictVerified station: all 7 gates fresh & passing
    const perfect = SevenGatePassportSchema.parse(
      computeSevenGatePassport({
        modelSlug: "deepseek-v4.1-flash",
        verifLevel: "L2+",
        verifications: [freshVerif],
        rawModelName: "deepseek-v4.1-flash",
        defaultGroupAvailable: true,
        uptime30d: 99.8,
        medianMs: 410,
        hbStrip: "oooooooooooo",
        topupPrice: 1,
        hasFree: true,
        verifCacheRate: 0.88,
        fetchedAt: hoursAgoIso(2),
        evidenceStation: makeEvidenceRecord(),
        nowMs: FIXED_NOW_MS,
      }),
    );

    expect(perfect.gates).toHaveLength(7);
    expect(perfect.gates.map((g) => g.key)).toEqual([
      "window",
      "model",
      "rate",
      "activity",
      "perf",
      "trial",
      "support",
    ]);
    expect(perfect.gates[0]!.grade).toBe("L-B");
    expect(perfect.gates[0]!.status).toBe("pass");
    expect(perfect.gates[1]!.grade).toBe("L-A");
    expect(perfect.gates[1]!.status).toBe("pass");
    expect(perfect.gates[2]!.grade).toBe("L-A");
    expect(perfect.gates[2]!.status).toBe("pass");
    expect(perfect.gates[3]!.grade).toBe("L-B");
    expect(perfect.gates[3]!.status).toBe("pass");
    expect(perfect.gates[4]!.grade).toBe("L-A");
    expect(perfect.gates[4]!.status).toBe("pass");
    expect(perfect.gates[5]!.grade).toBe("L-B");
    expect(perfect.gates[5]!.status).toBe("pass");
    expect(perfect.gates[6]!.grade).toBe("L-B");
    expect(perfect.gates[6]!.status).toBe("pass");
    expect(perfect.strictVerified).toBe(true);
    expect(perfect.passCount).toBe(7);
    expect(perfect.failCount).toBe(0);

    // 2) Gate 2 unverified listed vs defaultGroupAvailable=false
    const listedOnly = computeSevenGatePassport({
      modelSlug: "deepseek-v4.1-flash",
      verifLevel: "L0",
      rawModelName: "deepseek-v4.1-flash",
      defaultGroupAvailable: true,
      uptime30d: 98.0,
      medianMs: 600,
      hbStrip: "oooooooooooo",
      topupPrice: 1.0,
      fetchedAt: hoursAgoIso(3),
      evidenceStation: makeEvidenceRecord({ rateFlag: "CLAIMED", statusPageUrl: null }),
      nowMs: FIXED_NOW_MS,
    });
    expect(listedOnly.gates[1]!.grade).toBe("L-C");
    expect(listedOnly.gates[1]!.status).toBe("warn");
    expect(listedOnly.gates[1]!.summary).toBe("价目表声称有，未实调");
    expect(listedOnly.gates[2]!.grade).toBe("L-C");
    expect(listedOnly.gates[3]!.grade).toBe("L-D");
    expect(listedOnly.gates[3]!.summary).toBe("无公开调用量（第三方401隔离）");
    expect(listedOnly.gates[4]!.grade).toBe("L-B");
    expect(listedOnly.gates[4]!.summary).toBe("仅站级探活，单模型延迟/真缓存未实测");
    expect(listedOnly.strictVerified).toBe(false);

    const nonDefaultGroup = computeSevenGatePassport({
      modelSlug: "deepseek-v4.1-flash",
      verifLevel: "L0",
      rawModelName: "deepseek-v4.1-flash",
      defaultGroupAvailable: false,
      fetchedAt: hoursAgoIso(2),
      evidenceStation: makeEvidenceRecord({ supportGrade: "DOCS_ONLY", trialGrade: "CARD_KEY" }),
      nowMs: FIXED_NOW_MS,
    });
    expect(nonDefaultGroup.gates[1]!.grade).toBe("L-C");
    expect(nonDefaultGroup.gates[1]!.status).toBe("fail");
    expect(nonDefaultGroup.gates[1]!.summary).toBe("非默认组，普通 Key 不可用");
    expect(nonDefaultGroup.gates[5]!.grade).toBe("L-B");
    expect(nonDefaultGroup.gates[5]!.status).toBe("warn");
    expect(nonDefaultGroup.gates[6]!.grade).toBe("L-C");
    expect(nonDefaultGroup.gates[6]!.status).toBe("warn");

    // 3) Gate 3 rateFlag mappings & fallback without evidenceStation
    const rateCases: Array<[EvidenceStationRecord["rateFlag"], string, string]> = [
      ["VERIFIED", "L-A", "pass"],
      ["MULTI_SOURCE", "L-B", "pass"],
      ["SUSPECTED_DEFAULT_73", "L-D", "fail"],
      ["NULL_RATE", "L-D", "fail"],
      ["AMBIGUOUS_73", "L-D", "warn"],
      ["CLAIMED", "L-C", "warn"],
      ["LIKELY_TRUE_USD", "L-C", "warn"],
    ];
    for (const [flag, expGrade, expStatus] of rateCases) {
      const p = computeSevenGatePassport({
        modelSlug: "deepseek-v4.1-flash",
        evidenceStation: makeEvidenceRecord({ rateFlag: flag }),
        nowMs: FIXED_NOW_MS,
      });
      expect(p.rateFlag).toBe(flag);
      expect(p.rateGrade).toBe(expGrade);
      expect(p.gates[2]!.grade).toBe(expGrade);
      expect(p.gates[2]!.status).toBe(expStatus);
    }

    // Fallback without evidenceStation entry
    expect(computeSevenGatePassport({ topupPrice: null, nowMs: FIXED_NOW_MS }).rateFlag).toBe("NULL_RATE");
    expect(computeSevenGatePassport({ topupPrice: null, nowMs: FIXED_NOW_MS }).rateGrade).toBe("L-D");
    expect(computeSevenGatePassport({ topupPrice: 7.3, nowMs: FIXED_NOW_MS }).rateFlag).toBe("AMBIGUOUS_73");
    expect(computeSevenGatePassport({ topupPrice: 7.3, nowMs: FIXED_NOW_MS }).rateGrade).toBe("L-D");
    expect(computeSevenGatePassport({ topupPrice: 1.0, nowMs: FIXED_NOW_MS }).rateFlag).toBe("CLAIMED");
    expect(computeSevenGatePassport({ topupPrice: 1.0, nowMs: FIXED_NOW_MS }).rateGrade).toBe("L-C");

    // 4) Gate 4 idle_24h -> L-A fail ("近24h无调用")
    const idlePassport = computeSevenGatePassport({
      modelSlug: "deepseek-v4.1-flash",
      verifications: [{ ...freshVerif, uptime24h: 0 }],
      evidenceStation: makeEvidenceRecord({ statusPageUrl: null }),
      nowMs: FIXED_NOW_MS,
    });
    expect(idlePassport.gates[3]!.grade).toBe("L-A");
    expect(idlePassport.gates[3]!.status).toBe("fail");
    expect(idlePassport.gates[3]!.summary).toBe("近24h无调用");

    // 5) Gate 6 registrationEnabled === false -> fail ("站点已暂停注册")
    const regClosed = computeSevenGatePassport({
      evidenceStation: makeEvidenceRecord({
        regFlags: 1,
        registrationEnabled: false,
      }),
      nowMs: FIXED_NOW_MS,
    });
    expect(regClosed.registrationEnabled).toBe(false);
    expect(regClosed.gates[5]!.status).toBe("fail");
    expect(regClosed.gates[5]!.summary).toBe("站点已暂停注册");

    // 6) Gate 7 NONE -> L-B fail ("三无站点（无群无客服无文档）") & strictVerified=false
    const noSupport = computeSevenGatePassport({
      modelSlug: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      verifications: [freshVerif],
      evidenceStation: makeEvidenceRecord({ supportGrade: "NONE" }),
      nowMs: FIXED_NOW_MS,
    });
    expect(noSupport.gates[6]!.grade).toBe("L-B");
    expect(noSupport.gates[6]!.status).toBe("fail");
    expect(noSupport.gates[6]!.summary).toBe("三无站点（无群无客服无文档）");
    expect(noSupport.strictVerified).toBe(false);
  });

  it("auto-degrades expired TTL gates (10d gate1 -> L-D/UNKNOWN; 80h L-A rate -> L-D; 60h L-A perf/model -> L-D; 15d support -> L-D)", () => {
    const freshVerif = {
      modelSlug: "deepseek-v4.1-flash",
      verdict: "authentic",
      verifiedAt: hoursAgoIso(2),
      ttftMs: 350,
      tps: 70,
      uptime24h: 99.5,
      sourceName: "probe-truth",
    };

    // 1) 10-day-old (240h > 168h) gate1 degrades to L-D + UNKNOWN + expired:true + strictVerified:false
    const staleGate1 = computeSevenGatePassport({
      modelSlug: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      verifications: [freshVerif],
      uptime30d: 99.5,
      medianMs: 400,
      evidenceStation: makeEvidenceRecord({
        gate1Policy: "OPEN",
        gate1ProbedAt: hoursAgoIso(240), // 10 days old
      }),
      nowMs: FIXED_NOW_MS,
    });
    expect(staleGate1.gate1Policy).toBe("UNKNOWN");
    expect(staleGate1.gates[0]!.grade).toBe("L-D");
    expect(staleGate1.gates[0]!.expired).toBe(true);
    expect(staleGate1.strictVerified).toBe(false);

    // 2) 80-hour-old L-A VERIFIED rate (80h > 72h) degrades to L-B (NOT L-D) + expired:true & blocks tier1_verified
    const staleRateRow = evaluateRowCuration({
      modelSlug: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      verifications: [freshVerif],
      uptime30d: 99.5,
      medianMs: 400,
      hbStrip: "oooooooooooo",
      hasFree: true,
      priceZone: "mainstream",
      topupPrice: 1.0,
      fetchedAt: hoursAgoIso(2),
      rawModelName: "deepseek-v4.1-flash",
      defaultGroupAvail: 1,
      evidenceStation: makeEvidenceRecord({
        rateFlag: "VERIFIED",
        enrichedAt: hoursAgoIso(80), // > 72h TTL
      }),
      nowMs: FIXED_NOW_MS,
    });
    expect(staleRateRow.passport.rateGrade).toBe("L-B");
    expect(staleRateRow.passport.gates[2]!.grade).toBe("L-B");
    expect(staleRateRow.passport.gates[2]!.expired).toBe(true);
    expect(staleRateRow.passport.rateExpired).toBe(true);
    expect(staleRateRow.passport.strictVerified).toBe(false);
    expect(staleRateRow.curationTier).toBe("tier2_indexed");

    // 3) 50-hour-old L-B MULTI_SOURCE rate (50h > 48h) stays L-B + expired:true (never mixed with unknown L-D)
    const staleMulti = computeSevenGatePassport({
      evidenceStation: makeEvidenceRecord({
        rateFlag: "MULTI_SOURCE",
        enrichedAt: hoursAgoIso(50), // > 48h TTL
      }),
      nowMs: FIXED_NOW_MS,
    });
    expect(staleMulti.rateGrade).toBe("L-B");
    expect(staleMulti.gates[2]!.expired).toBe(true);
    expect(staleMulti.rateExpired).toBe(true);

    // 4) 60-hour-old L-A model verification (60h > 48h) degrades Gate 2 & Gate 5 to L-D + expired:true
    const staleModelVerif = computeSevenGatePassport({
      modelSlug: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      verifications: [{ ...freshVerif, verifiedAt: hoursAgoIso(60) }],
      rawModelName: "deepseek-v4.1-flash",
      evidenceStation: makeEvidenceRecord(),
      nowMs: FIXED_NOW_MS,
    });
    expect(staleModelVerif.gates[1]!.grade).toBe("L-D");
    expect(staleModelVerif.gates[1]!.expired).toBe(true);
    expect(staleModelVerif.gates[4]!.grade).toBe("L-D");
    expect(staleModelVerif.gates[4]!.expired).toBe(true);
    expect(staleModelVerif.strictVerified).toBe(false);

    // 5) 15-day-old (360h > 336h) Gate 7 support degrades to L-D + expired:true + strictVerified:false
    const staleSupport = computeSevenGatePassport({
      modelSlug: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      verifications: [freshVerif],
      uptime30d: 99.5,
      medianMs: 400,
      evidenceStation: makeEvidenceRecord({
        supportGrade: "FULL",
        enrichedAt: hoursAgoIso(360), // 15 days old
      }),
      nowMs: FIXED_NOW_MS,
    });
    expect(staleSupport.gates[6]!.grade).toBe("L-D");
    expect(staleSupport.gates[6]!.expired).toBe(true);
    expect(staleSupport.strictVerified).toBe(false);
  });

  it("enforces Opus Tier rules in evaluateRowCuration (SUSPECTED_DEFAULT_73, NULL_RATE, support=NONE, registrationEnabled=false)", () => {
    const base: RowCurationInput = {
      modelSlug: "deepseek-v4.1-flash",
      canonical: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      verifications: [
        {
          modelSlug: "deepseek-v4.1-flash",
          verdict: "authentic",
          verifiedAt: hoursAgoIso(2),
          ttftMs: 380,
          tps: 68,
          uptime24h: 99.5,
          sourceName: "probe-truth",
        },
      ],
      uptime30d: 99.6,
      medianMs: 400,
      hbStrip: "oooooooooooo",
      hasFree: true,
      priceZone: "mainstream",
      topupPrice: 1.0,
      minTopupCny: 1.0,
      fetchedAt: hoursAgoIso(2),
      rawModelName: "deepseek-v4.1-flash",
      defaultGroupAvail: 1,
      protocols: ["openai"],
      evidenceStation: makeEvidenceRecord(),
      nowMs: FIXED_NOW_MS,
    };

    // Baseline healthy -> tier1_verified + strictVerified
    const healthy = evaluateRowCuration(base);
    expect(healthy.curationTier).toBe("tier1_verified");
    expect(healthy.passport.strictVerified).toBe(true);

    // 1) SUSPECTED_DEFAULT_73 -> tier3_caution, NEVER tier1_verified
    const sus73 = evaluateRowCuration({
      ...base,
      topupPrice: 7.3,
      evidenceStation: makeEvidenceRecord({ rateFlag: "SUSPECTED_DEFAULT_73", rateExtracted: 7.3 }),
    });
    expect(sus73.passport.rateGrade).toBe("L-D");
    expect(sus73.curationTier).toBe("tier3_caution");
    expect(sus73.curationReasons.some((r) => r.includes("7.3"))).toBe(true);

    // 2) NULL_RATE -> rateGrade: L-D, CANNOT enter tier1_verified
    const nullRate = evaluateRowCuration({
      ...base,
      topupPrice: null,
      evidenceStation: makeEvidenceRecord({ rateFlag: "NULL_RATE", rateExtracted: null }),
    });
    expect(nullRate.passport.rateGrade).toBe("L-D");
    expect(nullRate.curationTier).not.toBe("tier1_verified");
    expect(nullRate.curationTier).toBe("tier2_indexed");

    // 3) supportGrade: NONE (三无站) -> tier3_caution, NEVER tier1_verified
    const noSupport = evaluateRowCuration({
      ...base,
      evidenceStation: makeEvidenceRecord({ supportGrade: "NONE", supportSummary: "三无站点" }),
    });
    expect(noSupport.curationTier).toBe("tier3_caution");
    expect(noSupport.curationReasons.some((r) => r.includes("三无"))).toBe(true);

    // 4) registrationEnabled: false -> tier3_caution, NEVER tier1_verified
    const regPaused = evaluateRowCuration({
      ...base,
      evidenceStation: makeEvidenceRecord({ regFlags: 1, registrationEnabled: false }),
    });
    expect(regPaused.curationTier).toBe("tier3_caution");
    expect(regPaused.curationReasons.some((r) => r.includes("暂停"))).toBe(true);
  });

  it("evaluates all 4 One-Click Veto Filters accurately in matchesVetoFilters", () => {
    const pStrict = computeSevenGatePassport({
      modelSlug: "deepseek-v4.1-flash",
      verifications: [
        {
          modelSlug: "deepseek-v4.1-flash",
          verdict: "authentic",
          verifiedAt: hoursAgoIso(1),
          ttftMs: 350,
          tps: 70,
          uptime24h: 100,
          sourceName: "probe",
        },
      ],
      evidenceStation: makeEvidenceRecord({
        rateFlag: "VERIFIED",
        supportGrade: "FULL",
        trialGrade: "LOW_ENTRY",
      }),
      nowMs: FIXED_NOW_MS,
    });
    const pUnverified = computeSevenGatePassport({
      modelSlug: "deepseek-v4.1-flash",
      evidenceStation: makeEvidenceRecord({
        rateFlag: "CLAIMED",
        supportGrade: "DOCS_ONLY",
        trialGrade: "HIGH_ENTRY",
      }),
      nowMs: FIXED_NOW_MS,
    });
    const pCardKey = computeSevenGatePassport({
      evidenceStation: makeEvidenceRecord({
        rateFlag: "MULTI_SOURCE",
        supportGrade: "BASIC",
        trialGrade: "CARD_KEY",
      }),
      nowMs: FIXED_NOW_MS,
    });

    const rowStrict = { passport: pStrict, hasFree: false, modelVerif: { level: "model_verified" as const } };
    const rowUnverif = { passport: pUnverified, hasFree: false, modelVerif: { level: "unverified" as const } };
    const rowCard = { passport: pCardKey, hasFree: false, modelVerif: { level: "station_only" as const } };
    const rowFreeOnly = { passport: pUnverified, hasFree: true, modelVerif: { level: "unverified" as const } };

    // onlyVerifiedRate (L-A or L-B)
    expect(matchesVetoFilters(rowStrict, { onlyVerifiedRate: true })).toBe(true);
    expect(matchesVetoFilters(rowCard, { onlyVerifiedRate: true })).toBe(true);
    expect(matchesVetoFilters(rowUnverif, { onlyVerifiedRate: true })).toBe(false);

    // onlyHasSupport (FULL or BASIC)
    expect(matchesVetoFilters(rowStrict, { onlyHasSupport: true })).toBe(true);
    expect(matchesVetoFilters(rowCard, { onlyHasSupport: true })).toBe(true);
    expect(matchesVetoFilters(rowUnverif, { onlyHasSupport: true })).toBe(false);

    // onlyLowTrial (FREE, LOW_ENTRY, CARD_KEY, or hasFree)
    expect(matchesVetoFilters(rowStrict, { onlyLowTrial: true })).toBe(true);
    expect(matchesVetoFilters(rowCard, { onlyLowTrial: true })).toBe(true);
    expect(matchesVetoFilters(rowFreeOnly, { onlyLowTrial: true })).toBe(true);
    expect(matchesVetoFilters(rowUnverif, { onlyLowTrial: true })).toBe(false);

    // onlyModelVerified
    expect(matchesVetoFilters(rowStrict, { onlyModelVerified: true })).toBe(true);
    expect(matchesVetoFilters(rowCard, { onlyModelVerified: true })).toBe(false);
    expect(matchesVetoFilters(rowUnverif, { onlyModelVerified: true })).toBe(false);
  });

  it("enforces strict 0% self-operated bias, pushes L-D rates below verified rates on sort=cheapest, and applies all 4 veto filters on /api/v1/market (snapshot path)", async () => {
    // Static check: lib/curation.ts has zero domain/self-op/partner bias
    const src = readFileSync(new URL("../lib/curation.ts", import.meta.url), "utf8");
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(codeOnly).not.toContain("isSelfOperated");
    expect(codeOnly).not.toContain("getSelfOperatedProfile");
    expect(codeOnly).not.toContain("partnerTier");
    expect(codeOnly).not.toContain("agentied.top");
    expect(codeOnly).not.toContain("api.odys.work");

    const env: Env = {
      DB: createQuotaExceededDb(),
      AUTH_KV: createMemoryKv(),
      ASSETS: buildSevenGateSnapshotAssets(),
      SHIELD_SECRET: "seven-gates-secret",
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

    // 1) sort=cheapest MUST push SUSPECTED_DEFAULT_73 (¥1.2) and NULL_RATE (¥1.0) AFTER verified/multi-source stations (¥2.0, ¥2.2, ¥2.5)!
    const cheapRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash&sort=cheapest", { headers }),
      env,
    );
    expect(cheapRes.status).toBe(200);
    const cheapBodyText = await cheapRes.text();
    // Ensure public masking never leaks raw redirect host or statusPageUrl host!
    expect(cheapBodyText).not.toContain("multisource-high.example");
    expect(cheapBodyText).not.toContain("twin-peer.example");

    const cheapJson = MarketResponseSchema.parse(JSON.parse(cheapBodyText));
    expect(cheapJson.rows).toHaveLength(6);

    const names = cheapJson.rows.map((r) => r.name);
    // First 4 are non-L-D sorted ascending by monthlyCny: MultiSource(2.0), NoSupport(2.2), Agentied(2.5), TwinPeer(2.5)
    // Last 2 are L-D sorted ascending by monthlyCny: NullRate(1.0), Suspected73(1.2)
    expect(names.slice(0, 2)).toEqual(["MultiSource HighEntry", "No Support Relay"]);
    expect(new Set(names.slice(2, 4))).toEqual(new Set(["Agentied API", "Twin Peer API"]));
    expect(names.slice(4)).toEqual(["Null Rate Relay", "Suspected 7.3 Relay"]);

    // Verify every row has passport attached, and SUSPECTED_73 & No Support are in tier3_caution
    const susRow = cheapJson.rows.find((r) => r.name === "Suspected 7.3 Relay")!;
    const nullRow = cheapJson.rows.find((r) => r.name === "Null Rate Relay")!;
    const noSupRow = cheapJson.rows.find((r) => r.name === "No Support Relay")!;
    expect(susRow.passport?.rateGrade).toBe("L-D");
    expect(susRow.curationTier).toBe("tier3_caution");
    expect(nullRow.passport?.rateGrade).toBe("L-D");
    expect(nullRow.curationTier).not.toBe("tier1_verified");
    expect(noSupRow.passport?.supportGrade).toBe("NONE");
    expect(noSupRow.curationTier).toBe("tier3_caution");

    // 2) Strict 0% self-operated bias: Agentied API vs Twin Peer API have identical passport & curationTier!
    const selfRow = cheapJson.rows.find((r) => r.name === "Agentied API")!;
    const twinRow = cheapJson.rows.find((r) => r.name === "Twin Peer API")!;
    expect(selfRow.isSelfOperated).toBe(true);
    expect(twinRow.isSelfOperated).toBe(false);
    expect(selfRow.curationTier).toBe("tier1_verified");
    expect(twinRow.curationTier).toBe(selfRow.curationTier);
    expect(twinRow.curationReasons).toEqual(selfRow.curationReasons);
    expect(twinRow.passport).toEqual(selfRow.passport);
    expect(selfRow.passport?.strictVerified).toBe(true);
    expect(selfRow.passport?.hasStatusPage).toBe(true);
    expect(selfRow.passport?.statusPageUrl).toBeNull(); // scrubbed for public response

    // 3) Veto Filter: onlyVerifiedRate=1 -> excludes Suspected73 & NullRate
    const vrRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash&onlyVerifiedRate=1", { headers }),
      env,
    );
    const vrJson = MarketResponseSchema.parse(await vrRes.json());
    expect(vrJson.rows.map((r) => r.name)).not.toContain("Suspected 7.3 Relay");
    expect(vrJson.rows.map((r) => r.name)).not.toContain("Null Rate Relay");
    expect(vrJson.rows).toHaveLength(4);

    // 4) Veto Filter: onlyHasSupport=1 -> excludes No Support Relay (三无站)
    const supRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash&onlyHasSupport=1", { headers }),
      env,
    );
    const supJson = MarketResponseSchema.parse(await supRes.json());
    expect(supJson.rows.map((r) => r.name)).not.toContain("No Support Relay");
    expect(supJson.rows).toHaveLength(5);

    // 5) Veto Filter: onlyLowTrial=1 -> excludes MultiSource HighEntry (¥80)
    const ltRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash&onlyLowTrial=1", { headers }),
      env,
    );
    const ltJson = MarketResponseSchema.parse(await ltRes.json());
    expect(ltJson.rows.map((r) => r.name)).not.toContain("MultiSource HighEntry");
    expect(ltJson.rows).toHaveLength(5);

    // 6) Veto Filter: onlyModelVerified=1 -> excludes NullRate & MultiSource HighEntry (not model_verified)
    const mvRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v4.1-flash&onlyModelVerified=1", { headers }),
      env,
    );
    const mvJson = MarketResponseSchema.parse(await mvRes.json());
    expect(mvJson.rows.every((r) => r.modelVerif?.level === "model_verified")).toBe(true);
    expect(mvJson.rows).toHaveLength(4);

    // 7) All 4 veto filters combined -> only Agentied API & Twin Peer API survive!
    const all4Res = await app.fetch(
      new Request(
        "https://agentied.work/api/v1/market?model=deepseek-v4.1-flash&onlyVerifiedRate=1&onlyHasSupport=1&onlyLowTrial=1&onlyModelVerified=1",
        { headers },
      ),
      env,
    );
    const all4Json = MarketResponseSchema.parse(await all4Res.json());
    expect(new Set(all4Json.rows.map((r) => r.name))).toEqual(new Set(["Agentied API", "Twin Peer API"]));

    // 8) GET /api/v1/sites/:token (snapshot fallback under D1 quota error) enriches response with passport!
    const siteRes = await app.fetch(
      new Request(`https://agentied.work/api/v1/sites/${encodeURIComponent(twinRow.siteToken!)}`, { headers }),
      env,
    );
    expect(siteRes.status).toBe(200);
    const siteText = await siteRes.text();
    expect(siteText).not.toContain("twin-peer.example");
    const siteJson = SiteDetailResponseSchema.parse(JSON.parse(siteText));
    expect(siteJson.passport).toBeDefined();
    expect(siteJson.passport?.gate1Policy).toBe("OPEN");
    expect(siteJson.passport?.rateGrade).toBe("L-A");
    expect(siteJson.passport?.supportGrade).toBe("FULL");
    expect(siteJson.passport?.strictVerified).toBe(true);
    expect(siteJson.passport?.gates).toHaveLength(7);
  });

  it("handles deepseek-v3.2 graceful fallback to D1 when market-deepseek-v3.2.json is absent, applies veto filters & cheapest L-D demotion, and enriches D1 /sites/:domain with passport", async () => {
    const freshIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const assets = buildSevenGateSnapshotAssets();

    const mockD1 = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first<T>() {
            if (sql.includes("FROM models WHERE slug = ?")) {
              return {
                slug: "deepseek-v3.2",
                canonical: "deepseek-v3.2",
                display_name: "DeepSeek V3.2",
                family: "deepseek",
                station_count: 3,
                official_in_cny: 2.0,
                official_out_cny: 3.0,
                official_cache_cny: 0.2,
                median_monthly_cny: 2.8,
              } as T;
            }
            if (sql.includes("FROM stations s") && sql.includes("LEFT JOIN station_details d")) {
              return {
                domain: "nosupport.example",
                name: "No Support Relay",
                score: 86,
                grade: "A",
                stage: 1,
                status: "active",
                is_flagged: 0,
                flag_reason: null,
                uptime_30d: 99.4,
                median_ms: 420,
                p90_ms: 800,
                hb_strip: "oooooooooooo",
                traffic_rank: 50000,
                domain_age_days: 300,
                stability_score: 96,
                off_pct: 55,
                cheaper_pct: 70,
                topup_price: 1.0,
                topup_note: null,
                verif_level: "L2+",
                verif_tps: 62,
                verif_ttft_ms: 420,
                verif_cache_rate: 0.8,
                model_count: 80,
                group_count: 2,
                has_free: 0,
                has_web_chat: 0,
                has_caveat_groups: 0,
                endpoints_json: "[]",
                tags_json: "[]",
                groups_json: "[]",
                dims_json: "[]",
                contacts_json: "{}",
                server_address: null,
                docs_url: null,
                fetched_at: freshIso,
              } as T;
            }
            if (sql.includes("COUNT(")) return { cnt: 3 } as T;
            if (sql.includes("total_matched")) return { total_matched: 3, verified_cnt: 2, free_cnt: 1 } as T;
            if (sql.includes("total_indexed")) {
              return {
                total_indexed: 3,
                active_gateways: 3,
                priced_stations: 3,
                verified_stations: 2,
                flagged_stations: 0,
              } as T;
            }
            if (sql.includes("FROM meta")) return { value: freshIso } as T;
            return null;
          },
          async all<T>() {
            if (sql.includes("WHERE is_flagship = 1")) {
              return {
                results: [
                  {
                    slug: "deepseek-v3.2",
                    canonical: "deepseek-v3.2",
                    display_name: "DeepSeek V3.2",
                    family: "deepseek",
                    station_count: 3,
                    official_in_cny: 2.0,
                    official_out_cny: 3.0,
                    official_cache_cny: 0.2,
                    median_monthly_cny: 2.8,
                  },
                ] as T[],
              };
            }
            if (sql.includes("WITH base AS")) {
              return {
                results: [
                  {
                    domain: "suspected73.example",
                    name: "Suspected 7.3 Relay",
                    grade: "A",
                    score: 88,
                    verif_level: "L2+",
                    is_flagged: 0,
                    uptime_30d: 99.5,
                    median_ms: 400,
                    hb_strip: "oooooooooooo",
                    traffic_rank: 40000,
                    domain_age_days: 300,
                    model_count: 80,
                    group_count: 2,
                    has_free: 0,
                    has_web_chat: 0,
                    has_caveat_groups: 0,
                    has_anthropic: 1,
                    topup_price: 7.3,
                    cache_coverage: 80,
                    verif_tps: 60,
                    verif_ttft_ms: 400,
                    verif_cache_rate: 0.8,
                    dims_compact: "85,85,85,85,85,85,85",
                    fetched_at: freshIso,
                    model_slug: "deepseek-v3.2",
                    group_name: "default",
                    group_ratio: 1,
                    lane: "standard",
                    kind: "token",
                    input_cny: 0.15,
                    output_cny: 0.45,
                    cache_cny: 0.02,
                    call_cny: null,
                    monthly_cny: 1.1,
                    savings_pct: 99,
                    is_free: 0,
                    mirror_count: 1,
                    all_domains: "suspected73.example",
                    review_count: 1,
                    review_avg: 4.5,
                  },
                  {
                    domain: "twin-peer.example",
                    name: "Twin Peer API",
                    grade: "A",
                    score: 92,
                    verif_level: "L2+",
                    is_flagged: 0,
                    uptime_30d: 99.8,
                    median_ms: 380,
                    hb_strip: "oooooooooooo",
                    traffic_rank: 30000,
                    domain_age_days: 400,
                    model_count: 120,
                    group_count: 3,
                    has_free: 1,
                    has_web_chat: 0,
                    has_caveat_groups: 0,
                    has_anthropic: 1,
                    topup_price: 1.0,
                    cache_coverage: 85,
                    verif_tps: 66,
                    verif_ttft_ms: 390,
                    verif_cache_rate: 0.86,
                    dims_compact: "88,88,88,88,88,88,88",
                    fetched_at: freshIso,
                    model_slug: "deepseek-v3.2",
                    group_name: "default",
                    group_ratio: 1,
                    lane: "standard",
                    kind: "token",
                    input_cny: 0.3,
                    output_cny: 0.9,
                    cache_cny: 0.04,
                    call_cny: null,
                    monthly_cny: 2.6,
                    savings_pct: 98,
                    is_free: 0,
                    mirror_count: 1,
                    all_domains: "twin-peer.example",
                    review_count: 3,
                    review_avg: 4.9,
                  },
                  {
                    domain: "nosupport.example",
                    name: "No Support Relay",
                    grade: "A",
                    score: 86,
                    verif_level: "L2+",
                    is_flagged: 0,
                    uptime_30d: 99.4,
                    median_ms: 420,
                    hb_strip: "oooooooooooo",
                    traffic_rank: 50000,
                    domain_age_days: 300,
                    model_count: 80,
                    group_count: 2,
                    has_free: 0,
                    has_web_chat: 0,
                    has_caveat_groups: 0,
                    has_anthropic: 1,
                    topup_price: 1.0,
                    cache_coverage: 80,
                    verif_tps: 62,
                    verif_ttft_ms: 420,
                    verif_cache_rate: 0.8,
                    dims_compact: "85,85,85,85,85,85,85",
                    fetched_at: freshIso,
                    model_slug: "deepseek-v3.2",
                    group_name: "default",
                    group_ratio: 1,
                    lane: "standard",
                    kind: "token",
                    input_cny: 0.28,
                    output_cny: 0.84,
                    cache_cny: 0.04,
                    call_cny: null,
                    monthly_cny: 2.3,
                    savings_pct: 98,
                    is_free: 0,
                    mirror_count: 1,
                    all_domains: "nosupport.example",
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
                    station_domain: "twin-peer.example",
                    model_slug: "deepseek-v3.2",
                    tier: "L2",
                    verdict: "authentic",
                    uptime_24h: 99.8,
                    ttft_ms: 390,
                    tps: 66,
                    cache_hit_rate: 0.86,
                    iq_passed: 10,
                    iq_total: 10,
                    source_name: "probe-d1",
                    summary: "ok",
                    proof_url: null,
                    verified_at: freshIso,
                  },
                  {
                    station_domain: "nosupport.example",
                    model_slug: "deepseek-v3.2",
                    tier: "L2",
                    verdict: "authentic",
                    uptime_24h: 99.4,
                    ttft_ms: 420,
                    tps: 62,
                    cache_hit_rate: 0.8,
                    iq_passed: 10,
                    iq_total: 10,
                    source_name: "probe-d1",
                    summary: "ok",
                    proof_url: null,
                    verified_at: freshIso,
                  },
                ] as T[],
              };
            }
            if (sql.includes("GROUP BY family")) {
              return { results: [{ family: "deepseek", cnt: 2 }] as T[] };
            }
            return { results: [] as T[] };
          },
          async run() {
            return { success: true };
          },
        };
      },
    } as unknown as D1Database;

    const env: Env = {
      DB: mockD1,
      AUTH_KV: createMemoryKv(),
      ASSETS: assets,
      SHIELD_SECRET: "seven-gates-d1-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
    };

    // 1) queryMarketFromSnapshot MUST return null gracefully for deepseek-v3.2 when market-deepseek-v3.2.json is absent!
    const snapNull = await queryMarketFromSnapshot(env, { model: "deepseek-v3.2" }, 1, 20);
    expect(snapNull).toBeNull();

    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: { "User-Agent": BROWSER_UA, Origin: "https://agentied.work", "Sec-Fetch-Site": "same-origin" },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    const headers = { "User-Agent": BROWSER_UA, Cookie: cookie, "Sec-Fetch-Site": "same-origin" };

    // 2) GET /api/v1/market?model=deepseek-v3.2&sort=cheapest falls back to D1, pushes suspected73 (¥1.1) AFTER verified rows!
    const d1Res = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=deepseek-v3.2&sort=cheapest", { headers }),
      env,
    );
    expect(d1Res.status).toBe(200);
    const d1Json = MarketResponseSchema.parse(await d1Res.json());
    expect(d1Json.model.slug).toBe("deepseek-v3.2");
    expect(d1Json.rows.map((r) => r.name)).toEqual([
      "No Support Relay",
      "Twin Peer API",
      "Suspected 7.3 Relay",
    ]);
    expect(d1Json.rows[2]!.passport?.rateGrade).toBe("L-D");

    // 3) Veto filter onlyHasSupport=1&onlyVerifiedRate=1 on D1 path leaves only Twin Peer API
    const d1VetoRes = await app.fetch(
      new Request(
        "https://agentied.work/api/v1/market?model=deepseek-v3.2&onlyHasSupport=1&onlyVerifiedRate=1",
        { headers },
      ),
      env,
    );
    const d1VetoJson = MarketResponseSchema.parse(await d1VetoRes.json());
    expect(d1VetoJson.rows.map((r) => r.name)).toEqual(["Twin Peer API"]);
    expect(d1VetoJson.pagination.total).toBe(1);

    // 4) GET /api/v1/sites/:token on D1 path enriches response with passport!
    const noSupToken = d1Json.rows[0]!.siteToken!;
    const d1SiteRes = await app.fetch(
      new Request(`https://agentied.work/api/v1/sites/${encodeURIComponent(noSupToken)}`, { headers }),
      env,
    );
    expect(d1SiteRes.status).toBe(200);
    const d1SiteJson = SiteDetailResponseSchema.parse(await d1SiteRes.json());
    expect(d1SiteJson.passport).toBeDefined();
    expect(d1SiteJson.passport?.supportGrade).toBe("NONE");
    expect(d1SiteJson.passport?.gates[6]!.status).toBe("fail");
    expect(d1SiteJson.passport?.gates[6]!.summary).toBe("三无站点（无群无客服无文档）");
    expect(d1SiteJson.passport?.strictVerified).toBe(false);
  });

  it("rescales RixAPI USD-settlement stations (e.g. OpenLux 1.0 -> 6.69) without double-scaling and flags USD_FX_CONFLICT as L-D", () => {
    const openluxEv = decodeEvidenceStationTuple([
      1,
      "2026-12-10T05:00:00Z",
      "OPEN",
      "HTTP 200",
      "2026-12-10T05:00:00Z",
      "MULTI_SOURCE",
      6.69,
      "LOW_ENTRY",
      3,
      ["online"],
      "BASIC",
      "邮箱 · 文档",
      null,
      "2026-12-10T05:00:00Z",
      6.6875,
    ]);
    expect(openluxEv.correctedTopupCny).toBe(6.6875);

    const fixOld = resolveCorrectedTopupScale(1.0, openluxEv);
    expect(fixOld.effectiveTopupPrice).toBe(6.69);
    expect(fixOld.scale).toBeCloseTo(6.6875, 4);
    expect(scaleOptCny(0.09, fixOld.scale, 4)).toBeCloseTo(0.6019, 4);
    expect(scaleOptCny(0.49, fixOld.scale, 2)).toBeCloseTo(3.28, 2);

    const fixNew = resolveCorrectedTopupScale(6.6875, openluxEv);
    expect(fixNew.scale).toBe(1);

    const conflictEv = decodeEvidenceStationTuple([
      null,
      "2026-12-10T05:00:00Z",
      "OPEN",
      null,
      "2026-12-10T05:00:00Z",
      "USD_FX_CONFLICT",
      7.0,
      "UNKNOWN",
      0,
      [],
      "BASIC",
      "QQ群 · 文档",
      null,
      "2026-12-10T05:00:00Z",
      null,
    ]);
    const res = evaluateRowCuration({
      modelSlug: "deepseek-v3.2",
      verifLevel: "L2+",
      uptime30d: 99.5,
      medianMs: 600,
      hbStrip: "oooooooooooo",
      hasFree: false,
      priceZone: "mainstream",
      topupPrice: 1.0,
      evidenceStation: conflictEv,
      nowMs: FIXED_NOW_MS,
    });
    expect(res.passport.rateFlag).toBe("USD_FX_CONFLICT");
    expect(res.passport.rateGrade).toBe("L-D");
    expect(res.passport.gates[2]!.status).toBe("fail");
    expect(res.curationTier).toBe("tier3_caution");
  });

  it("never passes Gate 4 (activity/reachability) or qualifies for tier1_verified when uptime30d < 85 or siteReachableRecent is false (hbStrip = 'xxxxxxxxxxxx') despite L2+ and fresh other-model verification", () => {
    const freshOtherModelVerif = {
      modelSlug: "claude-sonnet-5-5",
      verdict: "authentic",
      verifiedAt: hoursAgoIso(1),
      ttftMs: 360,
      tps: 70,
      uptime24h: 99.5,
      sourceName: "probe-truth",
    };

    // Case 1: uptime30d < 85 (even with live hbStrip, statusPageUrl, L2+, and fresh other-model verification)
    const lowUptime = evaluateRowCuration({
      modelSlug: "deepseek-v4.1-flash",
      canonical: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      verifications: [freshOtherModelVerif],
      uptime30d: 82,
      medianMs: 400,
      hbStrip: "oooooooooooo",
      hasFree: true,
      priceZone: "mainstream",
      topupPrice: 1.0,
      fetchedAt: hoursAgoIso(1),
      evidenceStation: makeEvidenceRecord(),
      nowMs: FIXED_NOW_MS,
    });
    expect(lowUptime.modelVerif.level).toBe("station_only");
    expect(lowUptime.siteReachableRecent).toBe(false);
    expect(lowUptime.activity24h).toBe("unknown");
    expect(lowUptime.passport.gates[3]!.key).toBe("activity");
    expect(lowUptime.passport.gates[3]!.status).not.toBe("pass");
    expect(lowUptime.passport.gates[3]!.grade).toBe("L-D");
    expect(lowUptime.passport.strictVerified).toBe(false);
    expect(lowUptime.curationTier).not.toBe("tier1_verified");
    expect(lowUptime.curationTier).toBe("tier2_indexed");

    // Case 2: uptime30d < 85 AND dead heartbeat strip ('xxxxxxxxxxxx')
    const deadAndLowUptime = evaluateRowCuration({
      modelSlug: "deepseek-v4.1-flash",
      canonical: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      verifications: [freshOtherModelVerif],
      uptime30d: 84,
      medianMs: 400,
      hbStrip: "xxxxxxxxxxxx",
      hasFree: true,
      priceZone: "mainstream",
      topupPrice: 1.0,
      fetchedAt: hoursAgoIso(1),
      evidenceStation: makeEvidenceRecord(),
      nowMs: FIXED_NOW_MS,
    });
    expect(deadAndLowUptime.siteReachableRecent).toBe(false);
    expect(deadAndLowUptime.passport.gates[3]!.status).not.toBe("pass");
    expect(deadAndLowUptime.passport.gates[3]!.grade).toBe("L-D");
    expect(deadAndLowUptime.curationTier).not.toBe("tier1_verified");

    // Case 3: siteReachableRecent is false solely from dead heartbeat ('xxxxxxxxxxxx') with no statusPageUrl and uptime30d = 96
    const deadHeartbeatOnly = evaluateRowCuration({
      modelSlug: "deepseek-v4.1-flash",
      canonical: "deepseek-v4.1-flash",
      verifLevel: "L2+",
      verifications: [freshOtherModelVerif],
      uptime30d: 96,
      medianMs: 400,
      hbStrip: "xxxxxxxxxxxx",
      hasFree: true,
      priceZone: "mainstream",
      topupPrice: 1.0,
      fetchedAt: hoursAgoIso(1),
      evidenceStation: makeEvidenceRecord({ statusPageUrl: null }),
      nowMs: FIXED_NOW_MS,
    });
    expect(deadHeartbeatOnly.modelVerif.level).toBe("station_only");
    expect(deadHeartbeatOnly.siteReachableRecent).toBe(false);
    expect(deadHeartbeatOnly.activity24h).toBe("unknown");
    expect(deadHeartbeatOnly.passport.gates[3]!.status).not.toBe("pass");
    expect(deadHeartbeatOnly.passport.gates[3]!.grade).toBe("L-D");
    expect(deadHeartbeatOnly.passport.strictVerified).toBe(false);
    expect(deadHeartbeatOnly.curationTier).not.toBe("tier1_verified");
    expect(deadHeartbeatOnly.curationTier).toBe("tier2_indexed");
  });
});
