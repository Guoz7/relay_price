import { beforeEach, describe, expect, it, vi } from "vitest";
import { PipelineManifestSchema, type MarketPublicTelemetry, type ModelTrafficMetrics } from "@relay/shared";
import app from "../index.js";
import type { Env } from "../env.js";
import { createSessionCookieHeader, resetApiRateLimitForTests } from "../lib/shield.js";
import { resetProcurementCacheForTests } from "../lib/procurement-store.js";
import { loadModelTrafficSnapshot, resetSnapshotCaches } from "../lib/snapshot.js";

const origin = "https://agentied.work";
const browser = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const pipelineUrl = `${origin}/api/v1/governance/pipeline-status`;
const slug = "deepseek-v4.1-flash";
const stamp = "2026-12-20T08:00:00Z";
const mainTraffic = { heatScore: 32, relayWeekTokens: 123456, relayWeekSites: 3 };

function fixture() {
  const docs: Record<string, unknown> = {
    "core.json": {
      schema: 1, dataVersion: "s10", corpus: { totalModels: 4, activeGateways: 2, pricedStations: 2 },
      flagships: [{ slug, canonical: slug, medianMonthlyCny: 10 }], families: [], verifications: {}, changes: [],
    },
    "models.json": { rows: [
      [slug, slug, slug, "deepseek", 1, null, null, null, 10],
      ["hot", "hot", "Hot", "gpt", 0, null, null, null, 4],
      ["warm", "warm", "Warm", "gpt", 0, null, null, null, 3],
      ["unknown", "unknown", "Unknown", "claude", 0, null, null, null, 50],
    ] },
    "model-traffic.json": { bySlug: {
      [slug]: { ...mainTraffic, privatePath: "/private/raw" }, hot: { heatScore: 95 }, warm: { heatScore: 95 },
    } },
    "stations.json": { rows: ["alpha", "bravo"].map((name, idx) => [
      `${name}.test`, name, "A", 90 - idx, 1, "active", 0, null, 99, 100, 200, "oooooooo",
      ...Array(13).fill(null), 9,
    ]) },
    [`market-${slug}.json`]: { slug, rows: [0, 1].map((idx) => [
      idx, "default", 1, 0, 0, 1, 2, 0.5, null, 10, null, 0,
    ]) },
    "public-telemetry.json": { byDomain: {
      "alpha.test": { weekTokens: 4000, weekByModel: { [slug]: 700, other: 3300 } },
      "bravo.test": { weekByModel: { [slug]: 100 } },
    } },
  };
  const env = {
    SHIELD_SECRET: "s10-fixture-only",
    ASSETS: { async fetch(req: Request) {
      const name = new URL(req.url).pathname.replace(/^\/_internal_snap\//, "");
      return docs[name] ? Response.json(docs[name]) : new Response(null, { status: 404 });
    } },
  } as unknown as Env;
  return { env, docs };
}

async function get<T>(env: Env, path: string): Promise<T> {
  const headers = new Headers({ "User-Agent": browser, "CF-Connecting-IP": "192.0.2.42" });
  const cookie = await createSessionCookieHeader(new Request(origin, { headers }), env);
  headers.set("Cookie", cookie.split(";")[0]!);
  const response = await app.fetch(new Request(`${origin}/api/v1/${path}`, { headers }), env);
  expect(response.status).toBe(200);
  return response.json() as Promise<T>;
}

beforeEach(() => {
  resetSnapshotCaches();
  resetProcurementCacheForTests();
  resetApiRateLimitForTests();
});

describe("S10 model and station traffic", () => {
  it("sorts heat descending, ties by station count, and keeps default popular intact", async () => {
    const { env } = fixture();
    type Catalog = { rows: Array<{ slug: string; traffic: ModelTrafficMetrics | null }> };
    const heat = await get<Catalog>(env, "models?sort=heat");
    expect(heat.rows.map((r) => r.slug)).toEqual(["hot", "warm", slug, "unknown"]);
    expect(heat.rows[2]?.traffic).toEqual(mainTraffic);
    expect(heat.rows[3]?.traffic).toBeNull();
    const popular = await get<Catalog>(env, "models");
    expect(popular.rows.map((r) => r.slug)).toEqual([slug, "unknown", "hot", "warm"]);
    expect(popular.rows[0]?.traffic).toEqual(mainTraffic);
  });

  it("keeps model-only weekly telemetry distinct from station totals in market and leaderboard", async () => {
    const { env } = fixture();
    const market = await get<{ model: { traffic: ModelTrafficMetrics }; rows: Array<{ publicTelemetry: MarketPublicTelemetry }> }>(env, `market?model=${slug}`);
    expect(market.model.traffic).toEqual(mainTraffic);
    expect(market.rows.map((r) => [r.publicTelemetry.weekTokens, r.publicTelemetry.modelWeekTokens]))
      .toEqual([[4000, 700], [null, 100]]);
    const board = await get<{ rows: Array<{ weekTokens: number | null }> }>(env, "leaderboard");
    expect(board.rows.map((r) => r.weekTokens)).toEqual([4000, null]);
  });

  it("leaves catalog rows readable when model-traffic.json is absent and falls back to popular on D1", async () => {
    const { env, docs } = fixture();
    delete docs["model-traffic.json"];
    const result = await get<{ rows: Array<{ traffic: ModelTrafficMetrics | null }> }>(env, "models?sort=heat");
    expect(result.rows).toHaveLength(4);
    expect(result.rows.every((r) => r.traffic === null)).toBe(true);
    delete docs["models.json"];
    resetSnapshotCaches();
    const sql: string[] = [];
    env.DB = { prepare(query: string) {
      sql.push(query);
      return { bind() { return this; }, async first() { return { cnt: 0 }; }, async all() { return { results: [] }; } };
    } } as unknown as D1Database;
    await get(env, "models?sort=heat");
    expect(sql.join(" ")).toContain("ORDER BY is_flagship DESC, station_count DESC, canonical ASC");
  });

  it("falls back safely and refreshes after 60s or reset", async () => {
    const { env, docs } = fixture();
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      expect((await loadModelTrafficSnapshot(env))[slug]).toMatchObject(mainTraffic);
      delete docs["model-traffic.json"];
      now.mockReturnValue(159_999);
      expect((await loadModelTrafficSnapshot(env))[slug]).toMatchObject(mainTraffic);
      now.mockReturnValue(160_000);
      expect(await loadModelTrafficSnapshot(env)).toEqual({});
      docs["model-traffic.json"] = { bySlug: { hot: { heatScore: 0 } } };
      resetSnapshotCaches();
      expect(await loadModelTrafficSnapshot(env)).toEqual({ hot: { heatScore: 0 } });
    } finally {
      now.mockRestore();
    }
  });
});

describe("S10 public pipeline status", () => {
  it("allows browsers without a session, strips private metadata, and blocks scraper UAs", async () => {
    const { docs, env } = fixture();
    docs["pipeline-manifest.json"] = {
      schema: "pipeline_manifest_v1", generatedAt: stamp, overallStatus: "healthy", path: "/private/build",
      stages: [{ name: "sync", status: "ok", durationSec: 2, note: "C:\\private\\logs", operator: "private" }],
      datasets: [{ key: "traffic", label: "Traffic", count: 4, status: "ok", sourcePath: "/private/data" }],
      guards: [{ name: "size", passed: true, detail: "logs at /private/ops", email: "private@example.test" }],
    };
    const response = await app.fetch(new Request(pipelineUrl, { headers: { "User-Agent": browser } }), env);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
    const body = await response.json() as { ok: boolean; manifest: unknown };
    expect(body.ok).toBe(true);
    expect(PipelineManifestSchema.parse(body.manifest).datasets[0]?.count).toBe(4);
    expect(JSON.stringify(body)).not.toContain("private");
    const blocked = await app.fetch(new Request(pipelineUrl, { headers: { "User-Agent": "GPTBot/1.0" } }), env);
    expect(blocked.status).toBe(403);
  });

  it("returns a null manifest for missing, malformed or unavailable assets", async () => {
    const { env, docs } = fixture();
    for (const value of [null, { path: "not a manifest" }, "malformed"]) {
      docs["pipeline-manifest.json"] = value;
      const response = await app.fetch(new Request(pipelineUrl, { headers: { "User-Agent": browser } }), env);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, manifest: null });
    }
  });

  it("returns non-cacheable 404 when /assets/* falls back to SPA HTML for a deleted chunk", async () => {
    const { env } = fixture();
    env.ASSETS = {
      async fetch() {
        return new Response("<!doctype html><html><body>SPA</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    } as unknown as Fetcher;
    const res = await app.fetch(
      new Request("https://agentied.work/assets/AdminDataPage-OLDHASH.js", {
        headers: { "User-Agent": browser },
      }),
      env,
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});
