import { beforeEach, describe, expect, it } from "vitest";
import { MarketPublicTelemetrySchema, StationDossierSchema, type MarketPublicTelemetry, type StationDossier } from "@relay/shared";
import type { Env } from "../env.js";
import {
  buildStationDossier,
  decodeEvidenceStationTuple,
  loadEvidenceStations,
  sanitizeDossierForPublic,
} from "../lib/curation.js";
import { resetProcurementCacheForTests, resolvePublicTelemetryForModel } from "../lib/procurement-store.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";
import { marketRoutes } from "../routes/market.js";

const model = "deepseek-v4.1-flash";
const stamp = "2026-12-19T08:20:30Z";
const observed = [0.05, 100, 1, stamp];
const stable = [99.5, 8, 3, 60000, 1];
const bonus = { observedUsd: 0.05, declaredUsd: 100, checkinEnabled: true, observedAt: stamp };
const stability = { uptime7d: 99.5, samples30d: 8, stableDays: 3, liveStatusMs: 60000, cfChallenged: true };

function tuple(signup: unknown, overall: unknown) {
  const row: unknown[] = Array(27).fill(null);
  row[0] = 5;
  row[1] = stamp;
  row[12] = "https://status.alpha.test";
  row[25] = 3;
  row[26] = [4, ["openai"], stamp];
  return [...row, signup, overall];
}

beforeEach(() => {
  resetSnapshotCacheForTests();
  resetProcurementCacheForTests();
});

describe("S9 append-only station evidence", () => {
  it("decodes every length 2..29 and preserves L1/L2 indices", () => {
    const row = tuple(observed, stable);
    for (let length = 2; length <= 29; length++) {
      const rec = decodeEvidenceStationTuple(row.slice(0, length));
      expect(rec.minTopupCny).toBe(5);
      expect(rec.fetchedAt).toBe(stamp);
      expect(rec.postLoginGroupsCount).toBe(length >= 26 ? 3 : null);
      expect(rec.keyVerifiedModels?.count ?? null).toBe(length >= 27 ? 4 : null);
      expect(rec.signupBonus).toEqual(length >= 28 ? bonus : null);
      expect(rec.overallStability).toEqual(length >= 29 ? stability : null);
    }
  });

  it("rejects invalid dimensions without losing valid zero counts or independent facts", () => {
    const invalid = decodeEvidenceStationTuple(tuple([0.049, 101, "1", stamp], [101, -1, 1.1, 60001, true]));
    expect(invalid.signupBonus).toBeNull();
    expect(invalid.overallStability).toBeNull();
    const partial = decodeEvidenceStationTuple(tuple(["3", 1, 0, "alpha.test"], [0, 0, 0, 1, 0]));
    expect(partial.signupBonus).toEqual({ observedUsd: null, declaredUsd: 1, checkinEnabled: false, observedAt: null });
    expect(partial.overallStability).toEqual({ uptime7d: 0, samples30d: 0, stableDays: 0, liveStatusMs: 1, cfChallenged: false });
    const flags = decodeEvidenceStationTuple(tuple([null, null, 1, null], [Infinity, "8", NaN, 0, 1]));
    expect(flags.signupBonus?.checkinEnabled).toBe(true);
    expect(flags.overallStability).toEqual({ uptime7d: null, samples30d: null, stableDays: null, liveStatusMs: null, cfChallenged: true });
  });

  it("preserves both dimensions through a live rate override and public URL masking", async () => {
    const env = fixture();
    const ev = (await loadEvidenceStations(env)).byDomain.get("alpha.test");
    expect(ev?.correctedTopupCny).toBe(1.2);
    const dossier = StationDossierSchema.parse(sanitizeDossierForPublic(buildStationDossier(ev), "alpha.test"));
    expect(dossier.statusPageUrl).toBeNull();
    expect(dossier.signupBonus).toEqual(bonus);
    expect(dossier.overallStability).toEqual(stability);
  });
});

const stations = [
  { name: "Checkin", score: 96, uptime: 100, strip: "ooooooo.-·_ ", evidence: tuple([null, null, 1, null], [100, 7, 7, 15, 0]) },
  { name: "Declared", score: 94, uptime: 98.99, strip: "oooooooo", evidence: tuple([null, 2, 0, null], stable) },
  { name: "Heartbeat", score: 92, uptime: 99.1, strip: "oooo.oooo...", evidence: [null, stamp] },
  { name: "Alpha", score: 90, uptime: 99, strip: "............", evidence: tuple(observed, stable) },
  { name: "Measured", score: 88, uptime: null, strip: "oooooooo", evidence: tuple([3, null, 0, stamp], stable) },
].map((s) => ({ ...s, domain: `${s.name.toLowerCase()}.test` }));

function fixture(useD1 = false): Env {
  const docs: Record<string, unknown> = {
    "evidence-stations.json": { schema: 3, s: Object.fromEntries(stations.map((s) => [s.domain, s.evidence])) },
    "public-telemetry.json": { schema: 1, byDomain: {
      "alpha.test": { totalUsers: 123 }, "declared.test": { totalUsers: 2.5 },
    } },
  };
  if (!useD1) {
    docs["core.json"] = {
      schema: 1, flagships: [{ slug: model, canonical: model, medianMonthlyCny: 10 }],
      families: [], corpus: {}, verifications: {}, changes: [],
    };
    docs["stations.json"] = { schema: 1, rows: stations.map((s) => [
      s.domain, s.name, "A", s.score, 1, "active", 0, null, s.uptime, 100, 200, s.strip,
    ]) };
    docs[`market-${model}.json`] = { schema: 1, slug: model, rows: stations.map((_, i) => [
      i, "default", 1, 0, 0, 1, 2, 0.5, null, 10, null, 0,
    ]) };
  }
  return {
    SHIELD_SECRET: "s9-test-secret",
    ASSETS: { async fetch(req: Request) {
      const doc = docs[new URL(req.url).pathname.split("/").pop()!];
      return doc ? Response.json(doc) : new Response(null, { status: 404 });
    } },
    AUTH_KV: { async get(key: string) {
      return key === "rate:overrides:v1" ? { version: "1", entries: { "alpha.test": { rateCny: 1.2 } } } : null;
    } },
    DB: { prepare(sql: string) {
      return {
        bind() { return this; },
        async first() { return null; },
        async all() {
          return { results: sql.includes("WITH base AS") ? stations.map((s) => ({
            domain: s.domain, name: s.name, grade: "A", score: s.score, verif_level: "L0", uptime_30d: s.uptime,
            hb_strip: s.strip, model_slug: model, group_name: "default", kind: "token", monthly_cny: 10,
          })) : [] };
        },
      };
    } },
  } as unknown as Env;
}

async function market(env: Env, params = "") {
  const response = await marketRoutes.request(`/market?model=${model}&${params}`, {}, env);
  expect(response.status).toBe(200);
  return await response.json() as {
    rows: Array<{ name: string; dossier: StationDossier | null; publicTelemetry?: MarketPublicTelemetry | null }>;
    pagination: { total: number };
  };
}

describe("S9 market filters and telemetry", () => {
  it("exposes user-only telemetry, rejecting non-positive or non-integer counts", async () => {
    for (const totalUsers of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(resolvePublicTelemetryForModel({ totalUsers }, model)?.totalUsers).toBeNull();
    }
    const { rows } = await market(fixture());
    expect(MarketPublicTelemetrySchema.parse(rows.find((r) => r.name === "Alpha")?.publicTelemetry).totalUsers).toBe(123);
    expect(rows.find((r) => r.name === "Declared")?.publicTelemetry).toBeNull();
  });

  it.each([false, true])("filters before pagination, leaving default score order intact (D1=%s)", async (useD1) => {
    const env = fixture(useD1);
    const names = async (params: string) => {
      const { rows, pagination } = await market(env, params);
      expect(pagination.total).toBe(rows.length);
      return rows.map((r) => r.name);
    };
    const ordered = ["Checkin", "Declared", "Heartbeat", "Alpha", "Measured"];
    expect(await names("")).toEqual(ordered);
    expect(await names("onlyBonus=false&onlyStable99=0")).toEqual(ordered);
    expect(await names("onlyBonus=TRUE&onlyStable99=yes")).toEqual(ordered);
    expect(await names("onlyBonus=1")).toEqual(["Declared", "Alpha", "Measured"]);
    expect(await names("onlyStable99=1")).toEqual(["Heartbeat", "Alpha"]);
    expect(await names("onlyBonus=true&onlyStable99=true")).toEqual(["Alpha"]);
    expect(await names("")).toEqual(ordered);
  });
});
