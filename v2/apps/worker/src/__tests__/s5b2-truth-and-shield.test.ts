import { describe, expect, it } from "vitest";
import type { Env } from "../env.js";
import { evaluateRowCuration, evaluateStationPassport, type CurationVerifRecord } from "../lib/curation.js";
import { deriveStationPriceZone, querySiteDetailFromSnapshot } from "../lib/snapshot.js";
import { siteRoutes } from "../routes/sites.js";

const domain = "truth.example";
const modelSlug = "deepseek-v4.1-flash";
const nowMs = Date.parse("2026-12-10T12:00:00Z");
const verifiedAt = new Date(nowMs - 3_600_000).toISOString();
const probe: CurationVerifRecord = {
  modelSlug, verdict: "authentic", verifiedAt, uptime24h: 0, ttftMs: 410, tps: 60, sourceName: "probe",
};
const station = {
  verifLevel: "L2+", verifications: [probe], nowMs, fetchedAt: verifiedAt,
  uptime30d: 99, medianMs: 360, hbStrip: "ooosooosoxso", hasFree: false, topupPrice: 1, verifCacheRate: 0.86,
};

function quotaEnv(): Env {
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      flagships: [{ slug: modelSlug, canonical: modelSlug, displayName: "Flash", medianMonthlyCny: 20 }],
      changes: [],
      verifications: {
        [domain]: [["L2", "authentic", modelSlug, 0, 410, 60, null, null, null, "probe", null, null, verifiedAt]],
      },
    },
    "/_internal_snap/stations.json": {
      rows: [[domain, "Truth", "A", 90, 1, "active", 0, null, 99, 360, 780, station.hbStrip,
        null, null, null, null, null, 1, "L2+"]],
    },
    "/_internal_snap/evidence-stations.json": {
      s: { [domain]: [null, verifiedAt, null, null, null, "USD_FX_CONFLICT", 7.3, null, 0, [], null] },
    },
    [`/_internal_snap/market-${modelSlug}.json`]: {
      rows: [[0, "default", 1, 0, 0, 0.01, 0.04, null, null, 0.2, null, 0]],
    },
  };
  return {
    DB: { prepare() { throw new Error("D1_ERROR: exceeded row read limit"); } },
    ASSETS: {
      async fetch(req: Request) {
        const doc = files[new URL(req.url).pathname];
        return doc ? Response.json(doc) : new Response(null, { status: 404 });
      },
    },
  } as unknown as Env;
}

describe("S5-B2: site fallback and price evidence", () => {
  it("returns no synthetic daily checks on D1 quota errors but retains snapshot verifications", async () => {
    const res = await siteRoutes.request(`/sites/${domain}/history`, {}, quotaEnv());
    expect(res.status).toBe(200);
    const body = await res.json() as { healthSeries: unknown[]; verifications: unknown[] };
    expect(body.healthSeries).toEqual([]);
    expect(body.verifications).toMatchObject([{ modelSlug, verifiedAt }]);
  });

  it("guards a USD_FX_CONFLICT snapshot price even when the worst-case price remains below 15%", async () => {
    const detail = await querySiteDetailFromSnapshot(quotaEnv(), domain);
    expect(detail).toMatchObject({
      station: { priceZone: "low-watch" },
      passport: { rateGrade: "L-D", rateFlag: "USD_FX_CONFLICT" },
    });
  });

  it("uses effective topup once, guards per-call prices, and preserves confirmed low and free zones", () => {
    const rate = { rateGrade: "L-D", rateFlag: "USD_FX_CONFLICT", rateExtracted: 7.3, topupPrice: 1 } as const;
    const medians = new Map([[modelSlug, 20]]);
    const quotes = [{ modelSlug, monthlyCny: 2 }];
    expect(deriveStationPriceZone(quotes, medians, rate)).toBe("mainstream");
    expect(deriveStationPriceZone(quotes, medians, { ...rate, topupPrice: 7.3 })).toBe("low-watch");
    expect(deriveStationPriceZone([], medians, { ...rate, callCny: 0.001 })).toBe("low-watch");
    expect(deriveStationPriceZone(quotes, medians, { rateGrade: "L-A", rateFlag: "VERIFIED" })).toBe("extreme-low-risk");
    expect(deriveStationPriceZone([{ modelSlug, monthlyCny: 0 }], medians, rate)).toBe("free");
  });
});

describe("S5-B2: model verification boundaries", () => {
  it.each(["", "gpt-6-astra"])("does not promote another passing model for target '%s'", (target) => {
    const row = evaluateRowCuration({ ...station, modelSlug: target, priceZone: "mainstream" });
    expect(row.modelVerif).toMatchObject({ level: "station_only", verdict: null, uptime24h: null, ttftMs: null });
    expect(row.activity24h).toBe("unknown");
    const passport = evaluateStationPassport({ ...station, primaryModelSlug: target || null });
    expect(passport.gates[1]!.status).not.toBe("pass");
    expect(passport.gates[3]!.status).toBe("unknown");
    expect(passport.gates[4]!.detail).not.toContain("86%");
    expect(JSON.stringify(passport.gates)).not.toContain(modelSlug);
  });

  it.each(["L0", "L2+"])("does not interpret expired or failed zero-uptime reports as idle (%s)", (verifLevel) => {
    for (const report of [
      { ...probe, verifiedAt: new Date(nowMs - 49 * 3_600_000).toISOString() },
      { ...probe, verdict: "failed" },
    ]) {
      const row = evaluateRowCuration({ ...station, modelSlug, verifLevel, priceZone: "mainstream", verifications: [report] });
      expect(row.modelVerif.level).toBe(verifLevel === "L0" ? "unverified" : "station_only");
      expect(row.activity24h).toBe("unknown");
      expect(row.passport.gates[3]!.status).toBe("unknown");
      expect(row.passport.gates[4]!.detail).not.toContain("86%");
    }
  });

  it("keeps idle for a fresh matching probe and labels the station-level cache rate", () => {
    const row = evaluateRowCuration({ ...station, modelSlug, priceZone: "mainstream" });
    expect(row.modelVerif.level).toBe("model_verified");
    expect(row.activity24h).toBe("idle_24h");
    expect(row.passport.gates[4]!.detail).toContain("站级缓存命中 86%");
  });
});
