import { describe, expect, it } from "vitest";
import {
  classifyTimestampFreshness,
  formatRelativeTime,
  parseIsoUtcMs,
  SiteDetailResponseSchema,
  VerifReportItemSchema,
} from "@relay/shared";
import {
  buildRowTruthExtras,
  classifyGuardedPriceZone,
  computeRateRangeFields,
  decodeEvidenceStationTuple,
  evaluateRowCuration,
  lookupDomainVerifications,
  lookupEvidenceModel,
  lookupEvidenceStation,
  pickFreshestTimestamp,
  registrableRoot,
  sharedHostOf,
  worstCaseFxMultiplier,
  type EvidenceModelLoaded,
  type EvidenceStationsLoaded,
  type RowCurationInput,
} from "../lib/curation.js";
import {
  queryMarketFromSnapshot,
  queryMarketRowDetailFromSnapshot,
  querySiteDetailFromSnapshot,
  querySiteQuotesFromSnapshot,
  resetSnapshotCacheForTests,
} from "../lib/snapshot.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import type { Env } from "../env.js";

const NOW_MS = Date.parse("2026-12-19T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW_MS - h * 3_600_000).toISOString();
const minutesAhead = (m: number) => new Date(NOW_MS + m * 60_000).toISOString();

function makeBaseCuration(overrides: Partial<RowCurationInput> = {}): RowCurationInput {
  return {
    modelSlug: "deepseek-v4.1-flash",
    canonical: "deepseek-v4.1-flash",
    verifLevel: "L2+",
    uptime30d: 99.0,
    medianMs: 450,
    hbStrip: "oooooooooooo",
    hasFree: false,
    priceZone: "mainstream",
    topupPrice: 1,
    minTopupCny: 5,
    fetchedAt: hoursAgo(1),
    rawModelName: "deepseek-v4.1-flash",
    defaultGroupAvail: 1,
    protocols: ["openai"],
    nowMs: NOW_MS,
    ...overrides,
  };
}

describe("Sprint #4 Truth & Evidence Recovery Regressions", () => {
  it("parses naive ISO timestamps as UTC, classifies 48h/future freshness, and guards formatRelativeTime", () => {
    const utcMs = parseIsoUtcMs("2026-12-19T10:00:00Z");
    const naiveMs = parseIsoUtcMs("2026-12-19T10:00:00");
    const spaceMs = parseIsoUtcMs("2026-12-19 10:00:00");
    expect(utcMs).not.toBeNull();
    expect(naiveMs).toBe(utcMs);
    expect(spaceMs).toBe(utcMs);

    expect(
      classifyTimestampFreshness(hoursAgo(2), { staleAfterHours: 12, expiredAfterHours: 48, nowMs: NOW_MS }).state,
    ).toBe("fresh");
    expect(
      classifyTimestampFreshness(hoursAgo(20), { staleAfterHours: 12, expiredAfterHours: 48, nowMs: NOW_MS }).state,
    ).toBe("stale");
    expect(
      classifyTimestampFreshness(hoursAgo(49), { staleAfterHours: 12, expiredAfterHours: 48, nowMs: NOW_MS }).state,
    ).toBe("expired");
    expect(
      classifyTimestampFreshness(minutesAhead(10), { staleAfterHours: 12, expiredAfterHours: 48, nowMs: NOW_MS }).state,
    ).toBe("future");
    expect(
      classifyTimestampFreshness(null, { staleAfterHours: 12, expiredAfterHours: 48, nowMs: NOW_MS }).state,
    ).toBe("missing");

    expect(formatRelativeTime(minutesAhead(15), NOW_MS)).toBe("时间戳异常");
    expect(formatRelativeTime(minutesAhead(2), NOW_MS)).toBe("刚刚更新");
    expect(formatRelativeTime("2026-12-19T10:00:00", NOW_MS)).toBe("2 小时前");
  });

  it("rejects missing, >5m future, and >48h stale verifiedAt from model_verified while keeping Gate 2/5 expired flags", () => {
    const stale49 = evaluateRowCuration(
      makeBaseCuration({
        verifications: [
          {
            modelSlug: "deepseek-v4.1-flash",
            verdict: "authentic",
            verifiedAt: hoursAgo(49),
            ttftMs: 420,
            tps: 66,
            uptime24h: 99,
            sourceName: "probe",
          },
        ],
      }),
    );
    expect(stale49.modelVerif.level).toBe("station_only");
    expect(stale49.passport.gates[1]!.expired).toBe(true);
    expect(stale49.passport.gates[4]!.expired).toBe(true);

    const missingTs = evaluateRowCuration(
      makeBaseCuration({
        verifications: [
          {
            modelSlug: "deepseek-v4.1-flash",
            verdict: "authentic",
            verifiedAt: null,
            ttftMs: 420,
            tps: 66,
            uptime24h: 99,
            sourceName: "probe",
          },
        ],
      }),
    );
    expect(missingTs.modelVerif.level).toBe("station_only");

    const futureTs = evaluateRowCuration(
      makeBaseCuration({
        verifications: [
          {
            modelSlug: "deepseek-v4.1-flash",
            verdict: "authentic",
            verifiedAt: minutesAhead(12),
            ttftMs: 420,
            tps: 66,
            uptime24h: 99,
            sourceName: "probe",
          },
        ],
      }),
    );
    expect(futureTs.modelVerif.level).toBe("station_only");
  });

  it("isolates modelVerif from other models (fake or authentic) while preserving explicit unknown station ping", () => {
    const otherAuthentic = evaluateRowCuration(
      makeBaseCuration({
        verifications: [
          {
            modelSlug: "claude-sonnet-5-5",
            verdict: "authentic",
            verifiedAt: hoursAgo(1),
            ttftMs: 390,
            tps: 80,
            uptime24h: 100,
            sourceName: "other-probe",
          },
        ],
      }),
    );
    expect(otherAuthentic.modelVerif.level).toBe("station_only");
    expect(otherAuthentic.modelVerif.verdict).toBeNull();
    expect(otherAuthentic.modelVerif.ttftMs).toBeNull();
    expect(otherAuthentic.modelVerif.tps).toBeNull();
    expect(otherAuthentic.modelVerif.uptime24h).toBeNull();
    expect(otherAuthentic.modelVerif.sourceName).toBeNull();
    const t1 = buildRowTruthExtras(otherAuthentic, {
      inputCny: 1,
      outputCny: 4,
      monthlyCny: 3,
      topupPrice: 1,
      officialMonthlyCny: 5.58,
    });
    expect(t1.externalStationLatencyMs).toBeNull();

    const withUnknownPing = evaluateRowCuration(
      makeBaseCuration({
        verifications: [
          {
            modelSlug: "unknown",
            verdict: "authentic",
            verifiedAt: hoursAgo(1),
            ttftMs: 920,
            tps: null,
            uptime24h: 100,
            sourceName: "ping-mon",
          },
        ],
      }),
    );
    expect(withUnknownPing.modelVerif.ttftMs).toBeNull();
    const t2 = buildRowTruthExtras(withUnknownPing, {
      inputCny: 1,
      outputCny: 4,
      monthlyCny: 3,
      topupPrice: 1,
      officialMonthlyCny: 5.58,
    });
    expect(t2.externalStationLatencyMs).toBe(920);
    expect(t2.externalProbeSource).toBe("ping-mon");
  });

  it("emits mid_min_topup for ¥6, ¥7, ¥9 and guards L-D rows from extreme-low-risk misclassification", () => {
    for (const amt of [6, 7, 9]) {
      expect(evaluateRowCuration(makeBaseCuration({ minTopupCny: amt })).trialBadge).toBe("mid_min_topup");
    }
    const ldGuarded = classifyGuardedPriceZone(0.2, 3.0, {
      isFree: false,
      kind: "token",
      rateGrade: "L-D",
      rateFlag: "NULL_RATE",
      rateExtracted: null,
    });
    expect(ldGuarded.priceZone).not.toBe("extreme-low-risk");
    expect(["low-watch", "mainstream"]).toContain(ldGuarded.priceZone);

    const confirmedLow = classifyGuardedPriceZone(0.2, 3.0, {
      isFree: false,
      kind: "token",
      rateGrade: "L-A",
      rateFlag: "VERIFIED",
      rateExtracted: 1.0,
    });
    expect(confirmedLow.priceZone).toBe("extreme-low-risk");
  });

  it("recovers sibling/root-domain station/model evidence and verifications while blocking shared-host collisions", () => {
    expect(registrableRoot("api.aiberm.com")).toBe("aiberm.com");
    expect(registrableRoot("b.apiyi.com")).toBe("apiyi.com");
    expect(registrableRoot("sub.relay.com.cn")).toBe("relay.com.cn");
    expect(sharedHostOf("alice.workers.dev")).toBe("workers.dev");
    expect(sharedHostOf("api.aiberm.com")).toBeNull();

    const recRoot = decodeEvidenceStationTuple([5, hoursAgo(1), "OPEN", null, hoursAgo(1), "VERIFIED", 1.0]);
    const recShared = decodeEvidenceStationTuple([2, hoursAgo(1), "OPEN", null, hoursAgo(1), "VERIFIED", 1.0]);
    const byDomain = new Map([
      ["aiberm.com", recRoot],
      ["alice.workers.dev", recShared],
    ]);
    const stationsLoaded: EvidenceStationsLoaded = {
      schema: 3,
      trackedModels: new Set(["deepseek-v4.1-flash"]),
      byDomain,
      byRoot: new Map([["aiberm.com", recRoot]]),
    };
    expect(lookupEvidenceStation(stationsLoaded, "api.aiberm.com")).toBe(recRoot);
    expect(lookupEvidenceStation(stationsLoaded, "bob.workers.dev")).toBeNull();

    const evModel: EvidenceModelLoaded = new Map([
      ["apicdn.tu-zi.com", ["deepseek-v4.1-flash", 1, ["openai", "anthropic"], 0, []]],
      ["alice.pages.dev", ["deepseek-v4.1-flash", 1, ["openai"], 0, []]],
    ]);
    expect(lookupEvidenceModel(evModel, "api.tu-zi.com")?.[2]).toEqual(["openai", "anthropic"]);
    expect(lookupEvidenceModel(evModel, "bob.pages.dev")).toBeUndefined();

    const verifs = {
      "vip.apiyi.com": [{ modelSlug: "deepseek-v4.1-flash", verdict: "authentic" }],
      "alice.workers.dev": [{ modelSlug: "deepseek-v4.1-flash", verdict: "authentic" }],
    };
    expect(lookupDomainVerifications(verifs, "b.apiyi.com")).toHaveLength(1);
    expect(lookupDomainVerifications(verifs, "bob.workers.dev")).toHaveLength(0);
  });

  it("applies correctedTopupCny scaling consistently in snapshot market & row-detail", async () => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
    const freshIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const files: Record<string, unknown> = {
      "/_internal_snap/core.json": {
        schema: 1,
        dataVersion: "s4-detail-v1",
        updatedAt: freshIso,
        corpus: {
          totalIndexed: 1,
          activeGateways: 1,
          pricedStations: 1,
          totalModels: 1,
          verifiedStations: 1,
          flaggedStations: 0,
          freeStations: 0,
        },
        flagships: [
          {
            slug: "deepseek-v4.1-flash",
            canonical: "deepseek-v4.1-flash",
            displayName: "DeepSeek V4.1 Flash",
            family: "deepseek",
            stationCount: 1,
            officialInCny: 2.0,
            officialOutCny: 8.0,
            officialCacheCny: 0.2,
            medianMonthlyCny: 5.0,
          },
        ],
        families: [{ id: "deepseek", count: 1 }],
        adSlots: [],
        changes: [],
        verifications: {
          "aiberm.com": [
            ["L2", "authentic", "deepseek-v4.1-flash", 99.5, 420, 62, 0.85, 10, 10, "probe", "ok", null, freshIso],
          ],
        },
      },
      "/_internal_snap/stations.json": {
        schema: 1,
        rows: [
          [
            "api.aiberm.com", "Aiberm", "A", 90, 1, "active", 16, null, 99.5, 420, 800, "oooooooooooo",
            50000, 300, 95, 50, 50, 7.3, "L2+", 62, 420, 0.85, 100, 1, 80,
            null, null, null, null, null, null, 7.3, 1.46, 5.84, "85,85,85,85,85,85,85",
            freshIso, freshIso, null, 0, null, "https://api.aiberm.com", null,
          ],
        ],
      },
      "/_internal_snap/models.json": {
        schema: 1,
        rows: [["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1, 2, 8, 0.2, 1, 5, 1, "api.aiberm.com", "api.aiberm.com"]],
      },
      "/_internal_snap/market-deepseek-v4.1-flash.json": {
        schema: 1,
        slug: "deepseek-v4.1-flash",
        rows: [[0, "default", 1, 0, 0, 1.46, 5.84, null, null, 7.3, 50, 0]],
      },
      "/_internal_snap/evidence-stations.json": {
        schema: 3,
        trackedModels: ["deepseek-v4.1-flash"],
        s: {
          "aiberm.com": [5, freshIso, "OPEN", null, freshIso, "VERIFIED", 1.0, "LOW_ENTRY", 0, ["alipay"], "FULL", "文档", null, freshIso, 1.0, 0, 0, null, null, null, [], [], "1:1"],
        },
      },
      "/_internal_snap/evidence-m-deepseek-v4.1-flash.json": {
        "aiberm.com": ["deepseek-v4.1-flash", 1, ["openai", "anthropic"], 0, []],
      },
    };
    const assets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        const doc = files[u.pathname];
        if (!doc) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify(doc), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    } as unknown as Fetcher;
    const env = {
      ASSETS: assets,
      SHIELD_SECRET: "s4-test-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
    } as unknown as Env;

    const market = (await queryMarketFromSnapshot(env, { model: "deepseek-v4.1-flash" }, 1, 20)) as {
      rows: Array<{
        topupPrice: number | null;
        modelVerif: { level: string };
        verifReports: unknown[];
        quote: { inputCny: number | null; outputCny: number | null; monthlyCny: number | null; protocols: string[] };
      }>;
    };
    expect(market.rows).toHaveLength(1);
    const row = market.rows[0]!;
    // Sibling/root evidence + verif recovery works for api.aiberm.com -> aiberm.com
    expect(row.modelVerif.level).toBe("model_verified");
    expect(row.verifReports).toHaveLength(1);
    expect(row.quote.protocols).toEqual(["openai", "anthropic"]);
    expect(row.topupPrice).toBe(1.0);

    const detail = (await queryMarketRowDetailFromSnapshot(env, "api.aiberm.com", "deepseek-v4.1-flash")) as {
      station: { topupPrice: number | null };
      quotes: Array<{ inputCny: number | null; outputCny: number | null; monthlyCny: number | null }>;
    };
    expect(detail.station.topupPrice).toBe(1.0);
    expect(detail.quotes[0]!.inputCny).toBe(row.quote.inputCny);
    expect(detail.quotes[0]!.outputCny).toBe(row.quote.outputCny);
    expect(detail.quotes[0]!.monthlyCny).toBe(row.quote.monthlyCny);

    const siteDetail = (await querySiteDetailFromSnapshot(env, "api.aiberm.com")) as {
      station: { topupPrice: number | null };
      flagshipQuotes: Array<{ inputCny: number | null; outputCny: number | null }>;
    };
    expect(siteDetail.station.topupPrice).toBe(1.0);
    expect(siteDetail.flagshipQuotes[0]!.inputCny).toBe(row.quote.inputCny);
    expect(siteDetail.flagshipQuotes[0]!.outputCny).toBe(row.quote.outputCny);

    const siteQuotes = (await querySiteQuotesFromSnapshot(env, "api.aiberm.com", 1, 20)) as {
      rows: Array<{ input_cny: number | null; output_cny: number | null }>;
    };
    expect(siteQuotes.rows[0]!.input_cny).toBe(row.quote.inputCny);
    expect(siteQuotes.rows[0]!.output_cny).toBe(row.quote.outputCny);
  });

  it("picks freshest fetchedAt and prevents double 7.3x scaling in computeRateRangeFields", () => {
    expect(pickFreshestTimestamp("2026-12-18T18:06:45Z", "2026-12-07T22:32:32Z")).toBe("2026-12-18T18:06:45Z");
    expect(pickFreshestTimestamp("2026-12-09T12:00:00Z", "2026-12-10T04:30:00Z")).toBe("2026-12-10T04:30:00Z");

    // AMBIGUOUS_73 stored at topupPrice=1.0 must scale UP to [in, in*7.3], not divide by 7.3 again
    const amb1 = computeRateRangeFields({
      rateFlag: "AMBIGUOUS_73",
      topupPrice: 1.0,
      inputCny: 0.25,
      outputCny: 1.0,
    });
    expect(amb1.rawUsdIn).toBe(0.25);
    expect(amb1.cnyInRange).toEqual([0.25, 1.825]);
    expect(amb1.cnyOutRange).toEqual([1.0, 7.3]);

    // USD_FX_CONFLICT already stored at topupPrice=7.3 must NOT multiply by 7.3 a second time
    const conf73 = computeRateRangeFields({
      rateFlag: "USD_FX_CONFLICT",
      rateExtracted: 7.3,
      topupPrice: 7.3,
      inputCny: 7.3,
      outputCny: 29.2,
    });
    expect(conf73.rawUsdIn).toBe(1);
    expect(conf73.cnyInRange).toEqual([1, 7.3]);
    expect(worstCaseFxMultiplier("USD_FX_CONFLICT", 7.3, 7.3)).toBe(1);
    expect(worstCaseFxMultiplier("USD_FX_CONFLICT", 7.3, 1.0)).toBe(7.3);
  });

  it("validates backward-compatible optional fields in VerifReportItemSchema and SiteDetailResponseSchema", () => {
    const parsedReport = VerifReportItemSchema.parse({
      tier: "L2",
      verdict: "authentic",
      modelSlug: "deepseek-v4.1-flash",
      scope: "model",
      groupName: "default",
      protocol: "openai",
      testMethod: "stream_probe",
      ttlHours: 48,
      checks: ["stream:pass"],
      uptime24h: 99.5,
      ttftMs: 420,
      tps: 64,
      sourceName: "probe",
      summary: "ok",
      sourceUrl: null,
      verifiedAt: hoursAgo(1),
    });
    expect(parsedReport.scope).toBe("model");
    expect(parsedReport.ttlHours).toBe(48);
    expect(parsedReport.checks).toEqual(["stream:pass"]);
    expect(SiteDetailResponseSchema.shape.observations.safeParse(undefined).success).toBe(true);
  });
});
