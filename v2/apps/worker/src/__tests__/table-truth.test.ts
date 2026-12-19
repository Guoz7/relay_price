import { describe, expect, it, beforeEach } from "vitest";
import {
  RateFlagSchema,
  calcOfficialMonthlyCny,
  calcSavingsVsOfficialPct,
  monthlyEstimateCny,
  savingsPct,
} from "@relay/shared";
import app from "../index.js";
import type { Env } from "../env.js";
import {
  buildRowTruthExtras,
  computeOfficialDiscountFold,
  computeRateRangeFields,
  decodeEvidenceStationTuple,
  evaluateRateEvidence,
  evaluateRowCuration,
  resetCurationCacheForTests,
  worstCaseFxMultiplier,
  type EvidenceStationRecord,
  type RowCurationInput,
} from "../lib/curation.js";
import { PARTNER_REGISTRY_KV_KEY, invalidatePartnerCache } from "../lib/partners.js";
import { invalidatePriceShieldCache } from "../lib/price-shield.js";
import { queryMarketFromSnapshot, resetSnapshotCacheForTests } from "../lib/snapshot.js";
import { computeValueScore, countHeartbeatSamples } from "../lib/value.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MODEL = "deepseek-v4.1-flash";
const NOW_MS = Date.parse("2026-12-10T12:00:00Z");
const hoursAgoIso = (h: number) => new Date(NOW_MS - h * 3_600_000).toISOString();

/** Builds an evidence-stations tuple (22 legacy slots + optional trailing rateEvidence at [22]). */
function evTuple(o: {
  rateFlag: string | null;
  rateExtracted?: number | null;
  rateEvidence?: string | null;
  enrichedAt?: string | null;
  withIndex22?: boolean;
}): unknown[] {
  const t: unknown[] = new Array(22).fill(null);
  t[5] = o.rateFlag;
  t[6] = o.rateExtracted ?? null;
  t[8] = 0;
  t[9] = [];
  t[13] = o.enrichedAt ?? null;
  t[15] = 0;
  t[16] = 0;
  t[20] = [];
  t[21] = [];
  if (o.withIndex22 !== false && o.rateEvidence !== undefined) t.push(o.rateEvidence);
  return t;
}

function makeEv(overrides?: Partial<EvidenceStationRecord>): EvidenceStationRecord {
  return { ...decodeEvidenceStationTuple(evTuple({ rateFlag: null })), ...overrides };
}

const baseRow = (over: Partial<RowCurationInput> = {}): RowCurationInput => ({
  modelSlug: MODEL,
  canonical: MODEL,
  verifLevel: "L2+",
  uptime30d: 100,
  medianMs: 120,
  hbStrip: "oooooooooooo",
  hasFree: false,
  priceZone: "mainstream",
  topupPrice: 1,
  nowMs: NOW_MS,
  ...over,
});

describe("table-truth: rate flags decode + grading (ANCHOR_INFERRED_73 / NOTICE_EXPLICIT_RATE)", () => {
  it("RateFlagSchema accepts both new flags", () => {
    expect(RateFlagSchema.safeParse("ANCHOR_INFERRED_73").success).toBe(true);
    expect(RateFlagSchema.safeParse("NOTICE_EXPLICIT_RATE").success).toBe(true);
    expect(RateFlagSchema.safeParse("NOPE").success).toBe(false);
  });

  it("decodes new flags (not null) and reads optional index 22 safely; legacy 22-length tuples stay valid", () => {
    const anchor = decodeEvidenceStationTuple(
      evTuple({ rateFlag: "ANCHOR_INFERRED_73", rateExtracted: 7.3, rateEvidence: "锚定: 3 个家族均 >6x 官价" }),
    );
    expect(anchor.rateFlag).toBe("ANCHOR_INFERRED_73");
    expect(anchor.rateExtracted).toBe(7.3);
    expect(anchor.rateEvidence).toBe("锚定: 3 个家族均 >6x 官价");

    const notice = decodeEvidenceStationTuple(
      evTuple({ rateFlag: "NOTICE_EXPLICIT_RATE", rateExtracted: 1, rateEvidence: "公告：1元=1美元额度" }),
    );
    expect(notice.rateFlag).toBe("NOTICE_EXPLICIT_RATE");
    expect(notice.rateEvidence).toBe("公告：1元=1美元额度");

    const legacy = evTuple({ rateFlag: "NOTICE_EXPLICIT_RATE", rateExtracted: 1 });
    expect(legacy).toHaveLength(22);
    const decodedLegacy = decodeEvidenceStationTuple(legacy);
    expect(decodedLegacy.rateFlag).toBe("NOTICE_EXPLICIT_RATE");
    expect(decodedLegacy.rateEvidence).toBeNull();

    // Empty / whitespace evidence normalizes to null
    expect(decodeEvidenceStationTuple(evTuple({ rateFlag: "CLAIMED", rateEvidence: "  " })).rateEvidence).toBeNull();
  });

  it("ANCHOR_INFERRED_73 is always L-C (never L-B, never L-D); NOTICE_EXPLICIT_RATE is L-B only when the interface corroborates", () => {
    const anchor = evaluateRateEvidence({
      ev: makeEv({ rateFlag: "ANCHOR_INFERRED_73", rateExtracted: 7.3 }),
      topupPrice: 7.3,
      nowMs: NOW_MS,
    });
    expect(anchor.rateGrade).toBe("L-C");
    expect(anchor.rateFlag).toBe("ANCHOR_INFERRED_73");

    const noticeAlone = evaluateRateEvidence({
      ev: makeEv({ rateFlag: "NOTICE_EXPLICIT_RATE", rateExtracted: 1, rateEvidence: "公告：1元=1美元" }),
      topupPrice: null,
      nowMs: NOW_MS,
    });
    expect(noticeAlone.rateGrade).toBe("L-C");
    expect(noticeAlone.gate3.detail).toContain("公告：1元=1美元");

    const noticeCorroborated = evaluateRateEvidence({
      ev: makeEv({ rateFlag: "NOTICE_EXPLICIT_RATE", rateExtracted: 1, rateEvidence: "公告：1元=1美元" }),
      topupPrice: 1.02,
      nowMs: NOW_MS,
    });
    expect(noticeCorroborated.rateGrade).toBe("L-B");
    expect(noticeCorroborated.rateExpired).toBe(false);
    expect(noticeCorroborated.rateEvidence).toBe("公告：1元=1美元");

    const noticeContradicted = evaluateRateEvidence({
      ev: makeEv({ rateFlag: "NOTICE_EXPLICIT_RATE", rateExtracted: 1 }),
      topupPrice: 7.3,
      nowMs: NOW_MS,
    });
    expect(noticeContradicted.rateGrade).toBe("L-C");
  });

  it("expired L-A degrades to L-B and expired L-B stays L-B (expired:true), never falling into L-D", () => {
    const la = evaluateRateEvidence({
      ev: makeEv({ rateFlag: "VERIFIED", enrichedAt: hoursAgoIso(100) }),
      topupPrice: 1,
      nowMs: NOW_MS,
    });
    expect(la.rateGrade).toBe("L-B");
    expect(la.rateExpired).toBe(true);
    expect(la.gate3.expired).toBe(true);

    const lb = evaluateRateEvidence({
      ev: makeEv({ rateFlag: "MULTI_SOURCE", enrichedAt: hoursAgoIso(60) }),
      topupPrice: 1,
      nowMs: NOW_MS,
    });
    expect(lb.rateGrade).toBe("L-B");
    expect(lb.rateExpired).toBe(true);

    const fresh = evaluateRateEvidence({
      ev: makeEv({ rateFlag: "VERIFIED", enrichedAt: hoursAgoIso(1) }),
      topupPrice: 1,
      nowMs: NOW_MS,
    });
    expect(fresh.rateGrade).toBe("L-A");
    expect(fresh.rateExpired).toBe(false);

    // truly unknown rates are still L-D
    for (const flag of ["NULL_RATE", "AMBIGUOUS_73", "USD_FX_CONFLICT", "SUSPECTED_DEFAULT_73"] as const) {
      expect(evaluateRateEvidence({ ev: makeEv({ rateFlag: flag }), topupPrice: 1, nowMs: NOW_MS }).rateGrade).toBe("L-D");
    }
  });

  it("a stale L-A/L-B rate is kept as such but does not qualify for tier1_verified", () => {
    const row = evaluateRowCuration(
      baseRow({
        verifications: [
          { modelSlug: MODEL, verdict: "authentic", verifiedAt: hoursAgoIso(2), ttftMs: 400, tps: 60, uptime24h: 99, sourceName: "probe" },
        ],
        evidenceStation: makeEv({ rateFlag: "VERIFIED", enrichedAt: hoursAgoIso(100) }),
      }),
    );
    expect(row.passport.rateGrade).toBe("L-B");
    expect(row.passport.rateExpired).toBe(true);
    expect(row.curationTier).toBe("tier2_indexed");
    expect(row.curationReasons.join("|")).toContain("保鲜期");
  });
});

describe("table-truth: honest 24h activity + model-level probe signals", () => {
  it("never marks activity24h active from scrape success + heartbeat alone (site reachable != model active)", () => {
    const r = evaluateRowCuration(baseRow({ uptime30d: 100, hbStrip: "oooooooooooo", verifLevel: "L2+" }));
    expect(r.activity24h).toBe("unknown");
    expect(r.siteReachableRecent).toBe(true);
    expect(r.modelVerif.level).toBe("station_only");
    const truth = buildRowTruthExtras(r, { inputCny: 1, outputCny: 4, monthlyCny: 2.79, topupPrice: 1, officialMonthlyCny: 5.58 });
    expect(truth.hasModelProbedTtft).toBe(false);
    expect(truth.modelProbedTtftMs).toBeNull();
    expect(truth.uptimeSamples).toBe(12);
  });

  it("a station-level (model=unknown) ping gives external latency only; never a model TTFT or active24h", () => {
    const r = evaluateRowCuration(
      baseRow({
        verifications: [
          { modelSlug: "unknown", verdict: "authentic", verifiedAt: hoursAgoIso(1), ttftMs: 1400, tps: null, uptime24h: 100, sourceName: "tokenscanai" },
        ],
      }),
    );
    expect(r.modelVerif.level).toBe("station_only");
    expect(r.activity24h).toBe("unknown");
    const truth = buildRowTruthExtras(r, { inputCny: 1, outputCny: 4, monthlyCny: 2.79, topupPrice: 1, officialMonthlyCny: 5.58 });
    expect(truth.hasModelProbedTtft).toBe(false);
    expect(truth.modelProbedTtftMs).toBeNull();
    expect(truth.externalStationLatencyMs).toBe(1400);
    expect(truth.externalProbeSource).toBe("tokenscanai");
  });

  it("a fresh model-level probe makes the row active and exposes TTFT/TPS/source; a stale one does not", () => {
    const fresh = evaluateRowCuration(
      baseRow({
        verifications: [
          { modelSlug: MODEL, verdict: "authentic", verifiedAt: hoursAgoIso(3), ttftMs: 420, tps: 71, uptime24h: 99, sourceName: "probe-truth" },
        ],
      }),
    );
    expect(fresh.activity24h).toBe("active");
    const ft = buildRowTruthExtras(fresh, { inputCny: 1, outputCny: 4, monthlyCny: 2.79, topupPrice: 1, officialMonthlyCny: 5.58 });
    expect(ft.hasModelProbedTtft).toBe(true);
    expect(ft.modelProbedTtftMs).toBe(420);
    expect(ft.modelProbedTps).toBe(71);
    expect(ft.modelProbeSource).toBe("probe-truth");
    expect(ft.externalStationLatencyMs).toBeNull();

    const stale = evaluateRowCuration(
      baseRow({
        verifications: [
          { modelSlug: MODEL, verdict: "authentic", verifiedAt: hoursAgoIso(90), ttftMs: 420, tps: 71, uptime24h: 99, sourceName: "probe-truth" },
        ],
      }),
    );
    expect(stale.activity24h).toBe("unknown");

    const idle = evaluateRowCuration(
      baseRow({
        verifications: [
          { modelSlug: MODEL, verdict: "authentic", verifiedAt: hoursAgoIso(1), ttftMs: 420, tps: 71, uptime24h: 0, sourceName: "probe-truth" },
        ],
      }),
    );
    expect(idle.activity24h).toBe("idle_24h");
  });

  it("counts heartbeat samples ignoring placeholders", () => {
    expect(countHeartbeatSamples("............")).toBe(0);
    expect(countHeartbeatSamples("....ooosoox")).toBe(7);
    expect(countHeartbeatSamples(null)).toBe(0);
  });
});

describe("table-truth: value score (no fake price / latency / trust)", () => {
  const solid = {
    uptime30d: 100,
    uptimeSamples: 12,
    monthlyCny: 3,
    medianMonthlyCny: 3,
    verifLevel: "L2+",
    domainAgeDays: 800,
    score: 80,
    kind: "token",
  } as const;

  it("gives the price score 0 for unknown price or an unverified rate (never 0.5)", () => {
    const known = computeValueScore({ ...solid });
    const unverified = computeValueScore({ ...solid, isRateUnverified: true });
    const nullPrice = computeValueScore({ ...solid, monthlyCny: null });
    const zeroNotFree = computeValueScore({ ...solid, monthlyCny: -1 });
    // ratio = 1.0 -> S_price 0.5 -> 0.5 * 0.2 = 0.10 of the composite
    expect(Math.round((known - unverified) * 10000) / 10000).toBe(0.1);
    expect(nullPrice).toBe(unverified);
    expect(zeroNotFree).toBe(unverified);
  });

  it("never borrows the scrape duration (medianMs) or a station ping (verifTtftMs) as TTFT", () => {
    const base = computeValueScore({ ...solid });
    expect(computeValueScore({ ...solid, medianMs: 80, verifTtftMs: 80 })).toBe(base);
    expect(computeValueScore({ ...solid, medianMs: 9000, verifTtftMs: 9000 })).toBe(base);
    // a model-level TTFT does move the latency score
    const fast = computeValueScore({ ...solid, hasModelProbedTtft: true, modelTtftMs: 300 });
    const slow = computeValueScore({ ...solid, hasModelProbedTtft: true, modelTtftMs: 3000 });
    expect(fast).toBeGreaterThan(base);
    expect(slow).toBeLessThan(base);
    // flag without a value (or value without the flag) is not a probe
    expect(computeValueScore({ ...solid, hasModelProbedTtft: true, modelTtftMs: null })).toBe(base);
    expect(computeValueScore({ ...solid, hasModelProbedTtft: false, modelTtftMs: 300 })).toBe(base);
  });

  it("a station-only liveness ping cannot earn L2+ trust; real model verification can", () => {
    const stationOnly = computeValueScore({ ...solid, hasModelVerified: false });
    const verified = computeValueScore({ ...solid, hasModelVerified: true });
    expect(verified).toBeGreaterThan(stationOnly);
    // station-only L2+ trust is capped to the L1 level
    expect(computeValueScore({ ...solid, hasModelVerified: false, verifLevel: "L1" })).toBe(stationOnly);
    expect(computeValueScore({ ...solid, hasModelVerified: false, verifLevel: "L4+" })).toBe(stationOnly);
  });

  it("separates 100% scrape-success stations by real heartbeat samples and age", () => {
    const deep = computeValueScore({ ...solid, uptimeSamples: 12, domainAgeDays: 1095 });
    const shallow = computeValueScore({ ...solid, uptimeSamples: 2, domainAgeDays: 30 });
    const none = computeValueScore({ ...solid, uptimeSamples: 0, domainAgeDays: 30 });
    expect(deep).toBeGreaterThan(shallow);
    expect(shallow).toBeGreaterThan(none);
  });
});

describe("table-truth: pricing math mirrors pricing_math.py (no guessed cache, official baseline)", () => {
  it("does not guess a cache price: missing cache bills all input at the uncached price", () => {
    // 3.6M in x 2 + 0.9M out x 8 = 14.4 (no 10% cache discount)
    expect(monthlyEstimateCny(2, 8, null)).toBeCloseTo(14.4, 6);
    expect(monthlyEstimateCny(2, 8, undefined)).toBeCloseTo(14.4, 6);
    // with a real cache price the 50% hit rate applies
    expect(monthlyEstimateCny(2, 8, 0.2)).toBeCloseTo(3.6 * (0.5 * 2 + 0.5 * 0.2) + 0.9 * 8, 6);
    expect(monthlyEstimateCny(null, 8, 0.2)).toBeNull();
  });

  it("savings are measured against the official API monthly estimate, not the ¥133 plan", () => {
    const official = calcOfficialMonthlyCny(1, 4, 0.1);
    expect(official).toBeCloseTo(5.58, 6);
    expect(calcOfficialMonthlyCny(1, 4, null)).toBeCloseTo(3.6 * 1 + 0.9 * 4, 6);
    expect(calcOfficialMonthlyCny(null, 4, 0.1)).toBeNull();
    // Tianhe ¥2.79 vs DeepSeek official ¥5.44 saves ~49%, not the fake 98% against ¥133
    expect(calcSavingsVsOfficialPct(2.79, 5.44)).toBe(49);
    expect(savingsPct(2.79, 133)).toBe(98);
    expect(calcSavingsVsOfficialPct(2.79, 5.44)).not.toBe(savingsPct(2.79, 133));
    expect(calcSavingsVsOfficialPct(0, 5.44)).toBe(100);
    expect(calcSavingsVsOfficialPct(0.01, 5.44)).toBe(99);
    expect(calcSavingsVsOfficialPct(8, 5.44)).toBe(-47);
    expect(calcSavingsVsOfficialPct(null, 5.44)).toBeNull();
    expect(calcSavingsVsOfficialPct(2, null)).toBeNull();
    expect(calcSavingsVsOfficialPct(2, 0)).toBeNull();
  });

  it("official discount fold is null for L-D rates and otherwise price / official x 10", () => {
    expect(computeOfficialDiscountFold(2.79, 5.58, "L-C")).toBe(5);
    expect(computeOfficialDiscountFold(1.34, 5.58, "L-B")).toBe(2.4);
    expect(computeOfficialDiscountFold(2.79, 5.58, "L-D")).toBeNull();
    expect(computeOfficialDiscountFold(2.79, null, "L-C")).toBeNull();
  });
});

describe("table-truth: L-D price ranges and worst-case FX", () => {
  it("AMBIGUOUS_73 / SUSPECTED_DEFAULT_73: lo = in/7.3, hi = in, rawUsd = in/7.3", () => {
    for (const flag of ["AMBIGUOUS_73", "SUSPECTED_DEFAULT_73"] as const) {
      const r = computeRateRangeFields({ rateFlag: flag, topupPrice: 7.3, inputCny: 7.3, outputCny: 14.6 });
      expect(r.rawUsdIn).toBe(1);
      expect(r.rawUsdOut).toBe(2);
      expect(r.cnyInRange).toEqual([1, 7.3]);
      expect(r.cnyOutRange).toEqual([2, 14.6]);
    }
  });

  it("USD_FX_CONFLICT: lo = in, hi = in x (rateExtracted || 7.3), rawUsd = in / (topupPrice || 1)", () => {
    const r = computeRateRangeFields({ rateFlag: "USD_FX_CONFLICT", rateExtracted: 7.3, topupPrice: 1, inputCny: 0.1, outputCny: 0.4 });
    expect(r.rawUsdIn).toBe(0.1);
    expect(r.cnyInRange).toEqual([0.1, 0.73]);
    expect(r.cnyOutRange).toEqual([0.4, 2.92]);
    const noRate = computeRateRangeFields({ rateFlag: "USD_FX_CONFLICT", rateExtracted: null, topupPrice: null, inputCny: 1, outputCny: null });
    expect(noRate.cnyInRange).toEqual([1, 7.3]);
    expect(noRate.cnyOutRange).toBeNull();
    expect(worstCaseFxMultiplier("USD_FX_CONFLICT", 6.8)).toBe(6.8);
    expect(worstCaseFxMultiplier("USD_FX_CONFLICT", null)).toBe(7.3);
    expect(worstCaseFxMultiplier("CLAIMED", 7.3)).toBe(1);
    expect(computeRateRangeFields({ rateFlag: "CLAIMED", inputCny: 1, outputCny: 2 }).cnyInRange).toBeNull();
    expect(computeRateRangeFields({ rateFlag: "NULL_RATE", inputCny: 1, outputCny: 2 }).rawUsdIn).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Integration: snapshot path + D1 fallback path must behave identically
// ---------------------------------------------------------------------------------------------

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

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface FixtureStation {
  domain: string;
  name: string;
  topup: number | null;
  verifLevel?: string;
  uptime?: number | null;
  inCny: number;
  outCny: number;
  monCny: number;
  ev?: unknown[];
  verifs?: unknown[][];
}

const OFFICIAL = { inCny: 1, outCny: 4, cacheCny: 0.1 };
const OFFICIAL_MONTHLY = 5.58; // calcOfficialMonthlyCny(1, 4, 0.1)
const MEDIAN = 3.0;

const FIXTURE: FixtureStation[] = [
  {
    domain: "good-claimed.example",
    name: "Good Claimed",
    topup: 1.0,
    inCny: 1.0,
    outCny: 4.0,
    monCny: 2.79,
    verifs: [["L2+", "authentic", MODEL, 99, 420, 70, null, null, null, "probe-truth", null, null, "NOW"]],
  },
  {
    domain: "conflict-fx.example",
    name: "Conflict FX",
    topup: 1.0,
    inCny: 0.1,
    outCny: 0.4,
    monCny: 0.3,
    ev: evTuple({ rateFlag: "USD_FX_CONFLICT", rateExtracted: 7.3, rateEvidence: "price=1 但 USDExchangeRate=7.3" }),
  },
  {
    domain: "amb73.example",
    name: "Amb 73",
    topup: 7.3,
    inCny: 0.73,
    outCny: 2.92,
    monCny: 2.0,
    ev: evTuple({ rateFlag: "AMBIGUOUS_73", rateExtracted: 7.3 }),
  },
  { domain: "null-rate.example", name: "Null Rate", topup: null, inCny: 0.9, outCny: 3.6, monCny: 2.4 },
  {
    domain: "anchor.example",
    name: "Anchor Inferred",
    topup: 7.3,
    inCny: 1.2,
    outCny: 4.8,
    monCny: 3.3,
    ev: evTuple({ rateFlag: "ANCHOR_INFERRED_73", rateExtracted: 7.3, rateEvidence: "锚定推断" }),
  },
  {
    domain: "notice.example",
    name: "Notice Explicit",
    topup: 1.0,
    inCny: 1.1,
    outCny: 4.4,
    monCny: 3.0,
    ev: evTuple({ rateFlag: "NOTICE_EXPLICIT_RATE", rateExtracted: 1, rateEvidence: "公告：1元=1美元额度" }),
    verifs: [["L2+", "authentic", "unknown", 100, 1400, null, null, null, null, "tokenscanai", null, null, "NOW"]],
  },
];

function mkStationTuple(f: FixtureStation, idx: number) {
  return [
    f.domain, // 0
    f.name, // 1
    "A", // 2 grade
    80 - idx, // 3 score
    1, // 4 stage
    "active", // 5 status
    16, // 6 flags
    null, // 7 flagReason
    f.uptime === undefined ? 100 : f.uptime, // 8 uptime30d
    120, // 9 medianMs (scrape duration!)
    800, // 10 p90Ms
    "oooooooooooo", // 11 hbStrip
    50000, // 12 trafficRank
    500, // 13 domainAgeDays
    95, // 14 stabilityScore
    60, // 15 offPct
    50, // 16 cheaperPct
    f.topup, // 17 topupPrice
    f.verifLevel ?? "L2+", // 18 verifLevel
    65, // 19 verifTps
    120, // 20 verifTtftMs (legacy field; must be ignored by scoring)
    0.85, // 21 verifCacheRate
    120, // 22 modelCount
    3, // 23 groupCount
    85, // 24 cacheCoverage
    null, // 25 claudeMon
    null, // 26
    null, // 27
    null, // 28 gptMon
    null, // 29
    null, // 30
    f.monCny, // 31 dsMon
    f.inCny, // 32 dsIn
    f.outCny, // 33 dsOut
    "85,85,85,85,85,85,85", // 34 dimsCompact
    "2026-12-09T00:00:00Z", // 35 fetchedAt
    "2026-12-09T00:00:00Z", // 36 updatedAt
    null, // 37 brandCluster
    0, // 38 reviewCount
    null, // 39 reviewAvg
    `https://${f.domain}`, // 40 serverAddress
    null, // 41 topupNote
  ];
}

function makeTruthAssets(opts: { snapshot: boolean }): Fetcher {
  const nowIso = new Date().toISOString();
  const evidenceS: Record<string, unknown[]> = {};
  for (const f of FIXTURE) if (f.ev) evidenceS[f.domain] = f.ev;
  const files: Record<string, unknown> = {
    "/_internal_snap/evidence-stations.json": { schema: 3, trackedModels: [MODEL], s: evidenceS },
  };
  if (opts.snapshot) {
    const verifications: Record<string, unknown[][]> = {};
    for (const f of FIXTURE) {
      if (f.verifs) verifications[f.domain] = f.verifs.map((v) => v.map((x) => (x === "NOW" ? nowIso : x)));
    }
    Object.assign(files, {
      "/_internal_snap/core.json": {
        schema: 1,
        dataVersion: "truth-v1",
        updatedAt: "2026-12-09T00:00:00Z",
        corpus: {
          totalIndexed: FIXTURE.length,
          activeGateways: FIXTURE.length,
          pricedStations: FIXTURE.length,
          totalModels: 1,
          verifiedStations: 2,
          flaggedStations: 0,
          freeStations: 0,
        },
        flagships: [
          {
            slug: MODEL,
            canonical: MODEL,
            displayName: "DeepSeek V4.1 Flash",
            family: "deepseek",
            stationCount: FIXTURE.length,
            officialInCny: OFFICIAL.inCny,
            officialOutCny: OFFICIAL.outCny,
            officialCacheCny: OFFICIAL.cacheCny,
            medianMonthlyCny: MEDIAN,
          },
        ],
        families: [{ id: "deepseek", count: 1 }],
        adSlots: [],
        changes: [],
        verifications,
      },
      "/_internal_snap/stations.json": { schema: 1, rows: FIXTURE.map(mkStationTuple) },
      "/_internal_snap/models.json": {
        schema: 1,
        rows: [[MODEL, MODEL, "DeepSeek V4.1 Flash", "deepseek", 1, 1, 4, 0.1, FIXTURE.length, MEDIAN, 2.0, "x", "y"]],
      },
      [`/_internal_snap/market-${MODEL}.json`]: {
        schema: 1,
        rows: FIXTURE.map((f, i) => [i, "default", 1, 0, 0, f.inCny, f.outCny, 0.1, null, f.monCny, 98, 0]),
      },
    });
  }
  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const doc = files[u.pathname];
      if (!doc) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
    },
  } as unknown as Fetcher;
}

type TruthRow = {
  name: string;
  valueScore: number;
  activity24h?: string;
  siteReachableRecent?: boolean;
  rateEvidence?: string | null;
  rateExpired?: boolean;
  rawUsdIn?: number | null;
  rawUsdOut?: number | null;
  cnyInRange?: [number, number] | null;
  cnyOutRange?: [number, number] | null;
  hasModelProbedTtft?: boolean;
  modelProbedTtftMs?: number | null;
  externalStationLatencyMs?: number | null;
  externalProbeSource?: string | null;
  uptimeSamples?: number | null;
  officialDiscountFold?: number | null;
  passport: { rateGrade: string; rateFlag: string; rateEvidence?: string | null };
  quote: { priceZone: string; savingsPct: number | null; monthlyCny: number | null };
};

type TruthMarket = {
  model: { officialMonthlyCny: number | null; officialInCny: number | null };
  kpis: { medianSavingsPct: number | null };
  rows: TruthRow[];
};

function expectLdAfterValid(rows: TruthRow[]) {
  const grades = rows.map((r) => r.passport.rateGrade);
  const firstLd = grades.indexOf("L-D");
  expect(firstLd).toBeGreaterThan(0);
  expect(grades.slice(firstLd).every((g) => g === "L-D")).toBe(true);
  expect(grades.slice(0, firstLd).every((g) => g !== "L-D")).toBe(true);
}

describe("table-truth: snapshot path (queryMarketFromSnapshot)", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
    invalidatePriceShieldCache();
    invalidatePartnerCache();
  });

  const env = (): Env => ({
    DB: {} as D1Database,
    AUTH_KV: createMemoryKv(),
    ASSETS: makeTruthAssets({ snapshot: true }),
    SHIELD_SECRET: "truth-secret",
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
  });

  it("sort=value always ranks L-D rows after valid quotes, and L-D gets price score 0 / no savings claim", async () => {
    const res = (await queryMarketFromSnapshot(env(), { model: MODEL, sort: "value", scene: "all" }, 1, 50)) as unknown as TruthMarket;
    expect(res.rows).toHaveLength(FIXTURE.length);
    expectLdAfterValid(res.rows);
    const byName = Object.fromEntries(res.rows.map((r) => [r.name, r]));
    expect(byName["Conflict FX"]!.passport.rateGrade).toBe("L-D");
    expect(byName["Amb 73"]!.passport.rateGrade).toBe("L-D");
    expect(byName["Null Rate"]!.passport.rateGrade).toBe("L-D");
    expect(byName["Anchor Inferred"]!.passport.rateGrade).toBe("L-C");
    expect(byName["Anchor Inferred"]!.passport.rateFlag).toBe("ANCHOR_INFERRED_73");
    expect(byName["Notice Explicit"]!.passport.rateGrade).toBe("L-B");
    expect(byName["Notice Explicit"]!.passport.rateFlag).toBe("NOTICE_EXPLICIT_RATE");
    expect(byName["Notice Explicit"]!.rateEvidence).toBe("公告：1元=1美元额度");
    expect(byName["Notice Explicit"]!.passport.rateEvidence).toBe("公告：1元=1美元额度");
    // L-D rows cannot claim savings or an official discount
    for (const n of ["Conflict FX", "Amb 73", "Null Rate"]) {
      expect(byName[n]!.quote.savingsPct).toBeNull();
      expect(byName[n]!.officialDiscountFold).toBeNull();
    }
    // also in ascending direction L-D stays last
    const asc = (await queryMarketFromSnapshot(env(), { model: MODEL, sort: "value", dir: "asc", scene: "all" }, 1, 50)) as unknown as TruthMarket;
    expectLdAfterValid(asc.rows);
  });

  it("USD_FX_CONFLICT is never priced at the optimistic ¥1 basis: worst-case zone/score, honest ranges, rawUsd", async () => {
    const res = (await queryMarketFromSnapshot(env(), { model: MODEL, sort: "value", scene: "all" }, 1, 50)) as unknown as TruthMarket;
    const c = res.rows.find((r) => r.name === "Conflict FX")!;
    // ¥0.3/月 at ¥1 basis would be < 0.15x median (extreme-low-risk); worst case x7.3 = ¥2.19 is not.
    expect(c.quote.priceZone).not.toBe("extreme-low-risk");
    expect(c.rawUsdIn).toBe(0.1);
    expect(c.rawUsdOut).toBe(0.4);
    expect(c.cnyInRange).toEqual([0.1, 0.73]);
    expect(c.cnyOutRange).toEqual([0.4, 2.92]);
    expect(c.rateEvidence).toBe("price=1 但 USDExchangeRate=7.3");
    expect(c.rateExpired).toBe(false);
    const good = res.rows.find((r) => r.name === "Good Claimed")!;
    expect(good.valueScore).toBeGreaterThan(c.valueScore);

    const amb = res.rows.find((r) => r.name === "Amb 73")!;
    expect(amb.rawUsdIn).toBe(0.1);
    expect(amb.cnyInRange).toEqual([0.1, 0.73]);
    expect(amb.cnyOutRange).toEqual([0.4, 2.92]);

    // valid rows have no ranges
    expect(good.cnyInRange).toBeNull();
    expect(good.rawUsdIn).toBeNull();
  });

  it("savings use the official API baseline and officialMonthlyCny is exposed on model (no fake 98% vs ¥133)", async () => {
    const res = (await queryMarketFromSnapshot(env(), { model: MODEL, sort: "value", scene: "all" }, 1, 50)) as unknown as TruthMarket;
    expect(res.model.officialMonthlyCny).toBeCloseTo(OFFICIAL_MONTHLY, 6);
    const good = res.rows.find((r) => r.name === "Good Claimed")!;
    expect(good.quote.savingsPct).toBe(calcSavingsVsOfficialPct(2.79, OFFICIAL_MONTHLY));
    expect(good.quote.savingsPct).toBe(50);
    expect(good.quote.savingsPct).not.toBe(savingsPct(2.79, 133));
    expect(good.officialDiscountFold).toBe(5);
    expect(res.kpis.medianSavingsPct).toBe(calcSavingsVsOfficialPct(MEDIAN, OFFICIAL_MONTHLY));
  });

  it("does not report activity24h active without model-level probes; exposes honest probe fields", async () => {
    const res = (await queryMarketFromSnapshot(env(), { model: MODEL, sort: "value", scene: "all" }, 1, 50)) as unknown as TruthMarket;
    const good = res.rows.find((r) => r.name === "Good Claimed")!;
    expect(good.activity24h).toBe("active");
    expect(good.hasModelProbedTtft).toBe(true);
    expect(good.modelProbedTtftMs).toBe(420);

    // every other station has uptime 100 + live heartbeat but NO model-level probe
    for (const r of res.rows.filter((x) => x.name !== "Good Claimed")) {
      expect(r.activity24h).toBe("unknown");
      expect(r.hasModelProbedTtft).toBe(false);
      expect(r.siteReachableRecent).toBe(true);
      expect(r.uptimeSamples).toBe(12);
    }
    const notice = res.rows.find((r) => r.name === "Notice Explicit")!;
    expect(notice.externalStationLatencyMs).toBe(1400);
    expect(notice.externalProbeSource).toBe("tokenscanai");
    expect(notice.modelProbedTtftMs).toBeNull();
  });

  it("recomputes missing-cache token monthlyCny & officialDiscountFold on the fly so legacy guessed-cache snapshots match PriceDisclosurePanel", async () => {
    const baseFiles: Record<string, unknown> = {
      "/_internal_snap/core.json": {
        schema: 1,
        dataVersion: "truth-nocache-v1",
        updatedAt: "2026-12-09T00:00:00Z",
        corpus: {
          totalIndexed: 1,
          activeGateways: 1,
          pricedStations: 1,
          totalModels: 1,
          verifiedStations: 0,
          flaggedStations: 0,
          freeStations: 0,
        },
        flagships: [
          {
            slug: MODEL,
            canonical: MODEL,
            displayName: "DeepSeek V4.1 Flash",
            family: "deepseek",
            stationCount: 1,
            officialInCny: OFFICIAL.inCny,
            officialOutCny: OFFICIAL.outCny,
            officialCacheCny: OFFICIAL.cacheCny,
            medianMonthlyCny: MEDIAN,
          },
        ],
        families: [{ id: "deepseek", count: 1 }],
        adSlots: [],
        changes: [],
        verifications: {},
      },
      "/_internal_snap/stations.json": {
        schema: 1,
        rows: [
          mkStationTuple(
            {
              domain: "nocache-aicore.example",
              name: "NoCache AiCore",
              topup: 0.8,
              inCny: 0.24,
              outCny: 0.96,
              monCny: 1.34, // legacy snapshot value with guessed 0.1x cache
            },
            0,
          ),
        ],
      },
      "/_internal_snap/models.json": {
        schema: 1,
        rows: [[MODEL, MODEL, "DeepSeek V4.1 Flash", "deepseek", 1, 1, 4, 0.02, 1, MEDIAN, 1.34, "x", "y"]],
      },
      [`/_internal_snap/market-${MODEL}.json`]: {
        schema: 1,
        // cacheCny = null, legacy monCny = 1.34
        rows: [[0, "svip", 1, 0, 0, 0.24, 0.96, null, null, 1.34, 99, 0]],
      },
      "/_internal_snap/evidence-stations.json": {
        schema: 3,
        trackedModels: [MODEL],
        s: { "nocache-aicore.example": evTuple({ rateFlag: "CLAIMED" }) },
      },
    };
    const assets: Fetcher = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        const doc = baseFiles[u.pathname];
        if (!doc) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
      },
    } as unknown as Fetcher;
    const localEnv: Env = { ...env(), ASSETS: assets };
    const res = (await queryMarketFromSnapshot(localEnv, { model: MODEL, sort: "value", scene: "all" }, 1, 10)) as unknown as TruthMarket;
    expect(res.rows.length).toBe(1);
    const row = res.rows[0]!;
    // 3.6 * 0.24 + 0.9 * 0.96 = 0.864 + 0.864 = 1.728 -> 1.73 (NOT legacy 1.34!)
    expect(row.quote.monthlyCny).toBe(1.73);
    // OFFICIAL_MONTHLY with OFFICIAL.cacheCny=0.1 is 5.58 -> 1.73 / 5.58 * 10 = 3.1 折 (NOT 2.4 折!), savings = 69%
    expect(row.officialDiscountFold).toBe(Math.round((1.73 / OFFICIAL_MONTHLY) * 100) / 10);
    expect(row.quote.savingsPct).toBe(Math.round((1 - 1.73 / OFFICIAL_MONTHLY) * 100));
  });
});

describe("table-truth: D1 fallback path behaves exactly like the snapshot path", () => {
  beforeEach(() => {
    resetSnapshotCacheForTests();
    resetCurationCacheForTests();
    invalidatePriceShieldCache();
    invalidatePartnerCache();
  });

  it("market route (no snapshot) isolates L-D under sort=value, uses worst-case FX, official-based savings and exposes truth fields", async () => {
    const joinRow = (f: FixtureStation, extra: Record<string, unknown> = {}) => ({
      domain: f.domain,
      name: f.name,
      grade: "A",
      score: 80,
      verif_level: "L2+",
      is_flagged: 0,
      uptime_30d: 100,
      median_ms: 120,
      hb_strip: "oooooooooooo",
      traffic_rank: 50000,
      domain_age_days: 500,
      model_count: 100,
      group_count: 2,
      has_free: 0,
      has_web_chat: 0,
      has_caveat_groups: 0,
      has_anthropic: 0,
      topup_price: f.topup,
      cache_coverage: 80,
      verif_tps: 60,
      verif_ttft_ms: 120,
      verif_cache_rate: 0.8,
      dims_compact: "80,80,80,80,80,80,80",
      stability_score: 95,
      fetched_at: "2026-12-09T00:00:00Z",
      model_slug: MODEL,
      group_name: "default",
      group_ratio: 1,
      lane: "standard",
      kind: "token",
      input_cny: f.inCny,
      output_cny: f.outCny,
      cache_cny: 0.1,
      call_cny: null,
      monthly_cny: f.monCny,
      savings_pct: 98, // legacy ¥133-basis value that MUST NOT leak into the response
      is_free: 0,
      mirror_count: 1,
      all_domains: f.domain,
      review_count: 0,
      review_avg: null,
      ...extra,
    });
    const [good, conflict, amb] = [FIXTURE[0]!, FIXTURE[1]!, FIXTURE[2]!];

    const mockD1 = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first<T>() {
            const normSql = sql.replace(/\s+/g, " ");
            if (normSql.includes("FROM meta")) return { value: "2026-12-09T00:00:00Z" } as T;
            if (normSql.includes("FROM models WHERE slug = ? OR canonical = ?")) {
              return {
                slug: MODEL,
                canonical: MODEL,
                display_name: "DeepSeek V4.1 Flash",
                family: "deepseek",
                station_count: 3,
                official_in_cny: OFFICIAL.inCny,
                official_out_cny: OFFICIAL.outCny,
                official_cache_cny: OFFICIAL.cacheCny,
                median_monthly_cny: MEDIAN,
              } as T;
            }
            if (sql.includes("COUNT(")) return { cnt: 3 } as T;
            if (sql.includes("total_matched")) return { total_matched: 3, verified_cnt: 3, free_cnt: 0 } as T;
            if (sql.includes("total_indexed")) {
              return { total_indexed: 3, active_gateways: 3, priced_stations: 3, verified_stations: 3, flagged_stations: 0 } as T;
            }
            return null as T;
          },
          async all<T>() {
            if (sql.includes("FROM quotes q") && sql.includes("WITH base AS")) {
              // Deliberately return the L-D conflict row FIRST: sort=value must still push it last.
              return { results: [joinRow(conflict), joinRow(amb), joinRow(good)] as T[] };
            }
            if (sql.includes("verif_level != 'L2!'")) {
              return {
                results: [
                  { domain: conflict.domain, name: conflict.name, score: 80, grade: "A", verif_level: "L2+", uptime_30d: 100, median_ms: 120, topup_price: 1, has_free: 0, model_count: 100, brand_cluster: null, monthly_cny: 0.3, savings_pct: 98, input_cny: 0.1, output_cny: 0.4 },
                  { domain: good.domain, name: good.name, score: 80, grade: "A", verif_level: "L2+", uptime_30d: 100, median_ms: 120, topup_price: 1, has_free: 0, model_count: 100, brand_cluster: null, monthly_cny: 2.79, savings_pct: 98, input_cny: 1, output_cny: 4 },
                ] as T[],
              };
            }
            return { results: [] as T[] };
          },
          async run() {
            return { success: true };
          },
        };
      },
    } as unknown as D1Database;

    const token = "5".repeat(64);
    const future = new Date(Date.now() + 3600_000).toISOString();
    const kv = createMemoryKv({
      [`s:${await sha256Hex(token)}`]: JSON.stringify({ username: "tester@example.com", expires_at: future }),
      [PARTNER_REGISTRY_KV_KEY]: JSON.stringify([]),
    });
    const env: Env = {
      DB: mockD1,
      AUTH_KV: kv,
      ASSETS: makeTruthAssets({ snapshot: false }),
      SHIELD_SECRET: "truth-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
      ADMIN_SECRET: "truth-admin",
    };
    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: { "User-Agent": BROWSER_UA, Origin: "https://agentied.work", "Sec-Fetch-Site": "same-origin", "X-RP-Client": "web-v2" },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    const headers = { "User-Agent": BROWSER_UA, Cookie: cookie, "Sec-Fetch-Site": "same-origin", "X-RP-Auth": token };

    const res = await app.fetch(
      new Request(`https://agentied.work/api/v1/market?model=${MODEL}&sort=value&scene=all`, { headers }),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as TruthMarket;
    expect(json.model.officialMonthlyCny).toBeCloseTo(OFFICIAL_MONTHLY, 6);
    expect(json.rows.map((r) => r.name)[0]).toBe("Good Claimed");
    expectLdAfterValid(json.rows);

    const g = json.rows.find((r) => r.name === "Good Claimed")!;
    expect(g.quote.savingsPct).toBe(50); // official-based, NOT the legacy 98 from the DB column
    expect(g.officialDiscountFold).toBe(5);

    const c = json.rows.find((r) => r.name === "Conflict FX")!;
    expect(c.quote.savingsPct).toBeNull();
    expect(c.quote.priceZone).not.toBe("extreme-low-risk");
    expect(c.rawUsdIn).toBe(0.1);
    expect(c.cnyInRange).toEqual([0.1, 0.73]);
    expect(c.cnyOutRange).toEqual([0.4, 2.92]);
    expect(c.valueScore).toBeLessThan(g.valueScore);

    const a = json.rows.find((r) => r.name === "Amb 73")!;
    expect(a.cnyInRange).toEqual([0.1, 0.73]);
    expect(a.passport.rateGrade).toBe("L-D");

    // no model-level evidence in D1 mock -> never active24h, but website-reachable
    expect(g.activity24h).toBe("unknown");
    expect(g.siteReachableRecent).toBe(true);
    expect(g.hasModelProbedTtft).toBe(false);
  });
});

describe("table-truth: Opus availability honesty boundaries & regFlags bitmask", () => {
  it("station-level L2+ with verifications ONLY on another model yields station_only with strict cross-model field isolation", () => {
    const r = evaluateRowCuration(
      baseRow({
        verifLevel: "L2+",
        uptime30d: 96,
        verifications: [
          {
            modelSlug: "claude-sonnet-5-5",
            verdict: "authentic",
            verifiedAt: hoursAgoIso(1),
            ttftMs: 510,
            tps: 75,
            uptime24h: 99,
            sourceName: "probe-truth",
          },
        ],
      }),
    );

    expect(r.modelVerif.level).toBe("station_only");
    // Strict cross-model isolation: never copy another model's verdict/TTFT/TPS/uptime/source.
    expect(r.modelVerif.verdict).toBeNull();
    expect(r.modelVerif.verifiedAt).toBeNull();
    expect(r.modelVerif.ttftMs).toBeNull();
    expect(r.modelVerif.tps).toBeNull();
    expect(r.modelVerif.uptime24h).toBeNull();
    expect(r.modelVerif.sourceName).toBeNull();
    expect(r.activity24h).toBe("unknown");
    expect(r.passport.gates[1]!.grade).toBe("L-C");
    expect(r.passport.gates[1]!.status).toBe("warn");
    expect(r.curationTier).toBe("tier2_indexed");
    expect(r.curationReasons.join("|")).toContain("其他模型实测");

    const truth = buildRowTruthExtras(r, {
      inputCny: 1,
      outputCny: 4,
      monthlyCny: 2.79,
      topupPrice: 1,
      officialMonthlyCny: 5.58,
    });
    expect(truth.hasModelProbedTtft).toBe(false);
    expect(truth.modelProbedTtftMs).toBeNull();
    expect(truth.modelProbedTps).toBeNull();
    expect(truth.modelProbeSource).toBeNull();
    // Another model's TTFT must NOT be misattributed as station-level external ping latency.
    expect(truth.externalStationLatencyMs).toBeNull();
    expect(truth.externalProbeSource).toBeNull();

    // Another model failing (`fake`) must not leak into target model's modelVerif either.
    const otherFake = evaluateRowCuration(
      baseRow({
        verifLevel: "L0",
        verifications: [
          {
            modelSlug: "claude-sonnet-5-5",
            verdict: "fake",
            verifiedAt: hoursAgoIso(1),
            ttftMs: 900,
            tps: 12,
            uptime24h: 20,
            sourceName: "probe-truth",
          },
        ],
      }),
    );
    expect(otherFake.modelVerif.level).toBe("unverified");
    expect(otherFake.modelVerif.verdict).toBeNull();
    expect(otherFake.modelVerif.ttftMs).toBeNull();
    expect(otherFake.modelVerif.tps).toBeNull();
    expect(otherFake.modelVerif.uptime24h).toBeNull();
    expect(otherFake.modelVerif.sourceName).toBeNull();

    // Even if target model has a disqualified failing probe while another model passes, never masquerade as model_verified
    const failedTarget = evaluateRowCuration(
      baseRow({
        verifLevel: "L2+",
        verifications: [
          {
            modelSlug: MODEL,
            verdict: "fail",
            verifiedAt: hoursAgoIso(1),
            ttftMs: 420,
            tps: 0,
            uptime24h: 0,
            sourceName: "probe-truth",
          },
          {
            modelSlug: "claude-sonnet-5-5",
            verdict: "authentic",
            verifiedAt: hoursAgoIso(2),
            ttftMs: 510,
            tps: 75,
            uptime24h: 99,
            sourceName: "probe-truth",
          },
        ],
      }),
    );
    expect(failedTarget.modelVerif.level).toBe("station_only");
    expect(failedTarget.modelVerif.verdict).toBe("fail");
    expect(failedTarget.modelVerif.ttftMs).toBe(420);
    const failedTruth = buildRowTruthExtras(failedTarget, {
      inputCny: 1,
      outputCny: 4,
      monthlyCny: 2.79,
      topupPrice: 1,
      officialMonthlyCny: 5.58,
    });
    expect(failedTruth.hasModelProbedTtft).toBe(false);
    expect(failedTruth.modelProbedTtftMs).toBeNull();
    expect(failedTruth.externalStationLatencyMs).toBeNull();
  });

  it("decodeEvidenceStationTuple decodes New API regFlags bitmask cleanly (registrationEnabled, emailVerify, turnstile)", () => {
    const mkWithRegFlags = (regFlags: number) => {
      const tuple = evTuple({ rateFlag: "VERIFIED", rateExtracted: 1, enrichedAt: hoursAgoIso(1) });
      tuple[8] = regFlags;
      return decodeEvidenceStationTuple(tuple);
    };

    const cases: Array<{
      regFlags: number;
      registrationEnabled: boolean | null;
      emailVerify: boolean | null;
      turnstile: boolean | null;
    }> = [
      { regFlags: 0, registrationEnabled: null, emailVerify: null, turnstile: null },
      { regFlags: 1, registrationEnabled: false, emailVerify: false, turnstile: false },
      { regFlags: 3, registrationEnabled: true, emailVerify: false, turnstile: false },
      { regFlags: 7, registrationEnabled: true, emailVerify: true, turnstile: false },
      { regFlags: 11, registrationEnabled: true, emailVerify: false, turnstile: true },
      { regFlags: 13, registrationEnabled: false, emailVerify: true, turnstile: true },
      { regFlags: 15, registrationEnabled: true, emailVerify: true, turnstile: true },
      { regFlags: 12, registrationEnabled: null, emailVerify: true, turnstile: true },
    ];

    for (const c of cases) {
      const decoded = mkWithRegFlags(c.regFlags);
      expect(decoded.regFlags).toBe(c.regFlags);
      expect(decoded.registrationEnabled).toBe(c.registrationEnabled);
      expect(decoded.emailVerify).toBe(c.emailVerify);
      expect(decoded.turnstile).toBe(c.turnstile);
    }

    // Verify Gate 6 propagates decoded registration & friction flags cleanly
    const openFriction = evaluateRowCuration(baseRow({ evidenceStation: mkWithRegFlags(15) }));
    expect(openFriction.passport.registrationEnabled).toBe(true);
    expect(openFriction.passport.emailVerify).toBe(true);
    expect(openFriction.passport.turnstile).toBe(true);
    expect(openFriction.passport.gates[5]!.detail).toContain("开放注册");
    expect(openFriction.passport.gates[5]!.detail).toContain("需邮箱验证");
    expect(openFriction.passport.gates[5]!.detail).toContain("含人机验证");

    const closedFriction = evaluateRowCuration(baseRow({ evidenceStation: mkWithRegFlags(13) }));
    expect(closedFriction.passport.registrationEnabled).toBe(false);
    expect(closedFriction.passport.emailVerify).toBe(true);
    expect(closedFriction.passport.turnstile).toBe(true);
    expect(closedFriction.passport.gates[5]!.status).toBe("fail");
    expect(closedFriction.curationTier).toBe("tier3_caution");
  });
});
