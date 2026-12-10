import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import type { Env } from "../env.js";
import { appendRateAudit } from "../lib/rate-overrides.js";
import { createSessionCookieHeader, decodeSiteToken } from "../lib/shield.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ORIGIN = "https://agentied.work";
const SECRET_NOTE = "SECRET-NOTE";
const SECRET_SHOT = "data:image/png;base64,AAAA";

const GOOD = "goodsite.io";
const FLAGGED = "flaggedsite.io";
const BLACK = "blacksite.io";

const NOW = Date.now();
const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();

// ---- fixtures -------------------------------------------------------------------------------------

function stationRow(domain: string, opts: { flagged?: boolean; updatedAt: string }): unknown[] {
  const r: unknown[] = new Array(42).fill(null);
  r[0] = domain;
  r[1] = domain;
  r[2] = "B";
  r[3] = 70;
  r[4] = 1;
  r[5] = "active";
  r[6] = opts.flagged ? 1 : 0;
  r[7] = opts.flagged ? "SECRET-FLAG-REASON" : null;
  r[18] = "L1";
  r[35] = opts.updatedAt;
  r[36] = opts.updatedAt;
  return r;
}

function verifTuple(model: string, verdict: string, at: string): unknown[] {
  return ["model", verdict, model, 99, 480, 52.5, null, null, null, "probe-bot", null, null, at];
}

function coreSnapshot() {
  return {
    schema: 1,
    dataVersion: "community-v1",
    updatedAt: iso(5),
    corpus: {
      totalIndexed: 3,
      activeGateways: 3,
      pricedStations: 3,
      totalModels: 1,
      verifiedStations: 1,
      flaggedStations: 1,
      freeStations: 0,
    },
    flagships: [],
    families: [],
    adSlots: [],
    changes: [
      [1, GOOD, "Good", "deepseek-v4", "DeepSeek V4", "down", 2.0, 1.5, -25, iso(30)],
      [2, BLACK, "Black", "deepseek-v4", "DeepSeek V4", "down", 2.0, 1.0, -50, iso(20)],
    ],
    verifications: {
      [GOOD]: [verifTuple("deepseek-v4", "pass", iso(10)), verifTuple("unknown", "verified_live", iso(9))],
      [FLAGGED]: [verifTuple("gpt-x", "downgraded", iso(8))],
      [BLACK]: [verifTuple("deepseek-v4", "pass", iso(7))],
    },
  };
}

function makeAssets(): Fetcher {
  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": coreSnapshot(),
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        stationRow(GOOD, { updatedAt: iso(60) }),
        stationRow(FLAGGED, { flagged: true, updatedAt: iso(15) }),
        stationRow(BLACK, { flagged: true, updatedAt: iso(14) }),
      ],
    },
  };
  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const doc = files[u.pathname];
      if (!doc) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json" } });
    },
  } as unknown as Fetcher;
}

function makeKv(seed: Record<string, unknown> = {}): KVNamespace {
  const store = new Map<string, string>(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async get(key: string, type?: string) {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(opts?: { prefix?: string }) {
      const keys = [...store.keys()].filter((k) => !opts?.prefix || k.startsWith(opts.prefix)).map((name) => ({ name }));
      return { keys, list_complete: true, cacheStatus: null };
    },
  } as unknown as KVNamespace;
}

function intelRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    station_domain: GOOD,
    category: "pricing",
    topup_actual: "1元=1美元",
    min_topup: "10元",
    payments_json: JSON.stringify(["alipay", "wechat"]),
    register_gate: null,
    trial_bonus: null,
    line_tags_json: "[]",
    notes: SECRET_NOTE,
    screenshot_webp: SECRET_SHOT,
    wallet_redacted: 1,
    created_at: iso(3),
    ...overrides,
  };
}

interface Db {
  db: D1Database;
  calls: { prepare: number; batch: number; sql: string[] };
}

function makeDb(rows: Array<Record<string, unknown>>): Db {
  const calls = { prepare: 0, batch: 0, sql: [] as string[] };
  const db = {
    prepare(sql: string) {
      calls.prepare++;
      calls.sql.push(sql);
      const stmt = {
        bind() {
          return stmt;
        },
        async first() {
          return null;
        },
        async all() {
          return { results: rows };
        },
        async run() {
          return { success: true };
        },
      };
      return stmt;
    },
    async batch() {
      calls.batch++;
      return [];
    },
  } as unknown as D1Database;
  return { db, calls };
}

interface Setup {
  env: Env;
  calls: Db["calls"];
}

function setup(opts: { blacklist?: string[]; rows?: Array<Record<string, unknown>>; kvSeed?: Record<string, unknown> } = {}): Setup {
  const { db, calls } = makeDb(opts.rows ?? [intelRow()]);
  const seed: Record<string, unknown> = { ...(opts.kvSeed ?? {}) };
  if (opts.blacklist) seed["policy:price_shield:v1"] = { enabled: true, blacklistDomains: opts.blacklist };
  const env = {
    DB: db,
    AUTH_KV: makeKv(seed),
    ASSETS: makeAssets(),
    SHIELD_SECRET: "community-feed-test-secret",
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: ORIGIN,
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
  } as unknown as Env;
  return { env, calls };
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function request(env: Env, path: string, headers: Record<string, string> = {}): Promise<Response> {
  const base = { "User-Agent": BROWSER_UA, Origin: ORIGIN, ...headers };
  // /api/v1/sites/* sits behind the anti-scrape shield: mint the anonymous browser session cookie first.
  const probe = new Request(`${ORIGIN}${path}`, { headers: base });
  const cookie = (await createSessionCookieHeader(probe, env)).split(";")[0]!;
  return app.fetch(new Request(`${ORIGIN}${path}`, { headers: { ...base, Cookie: cookie } }), env);
}

// minimal Cache API stub so cachedJson really caches between requests
function installCacheStub() {
  const map = new Map<string, Response>();
  (globalThis as unknown as { caches: unknown }).caches = {
    default: {
      async match(req: Request) {
        const hit = map.get(req.url);
        return hit ? hit.clone() : undefined;
      },
      async put(req: Request, resp: Response) {
        map.set(req.url, resp);
      },
    },
  };
  return map;
}

interface FeedEvent {
  id: string;
  ts: string;
  type: string;
  domain: string;
  siteToken?: string;
  model?: string;
  rate?: number;
  payment?: string[];
  minTopup?: number;
  evidenceLevel: string;
  title: string;
  actor?: string;
}

async function feed(env: Env, qs = ""): Promise<{ res: Response; body: { ok: boolean; events: FeedEvent[]; count: number }; text: string }> {
  const res = await request(env, `/api/v1/community/feed${qs}`);
  const text = await res.text();
  return { res, body: JSON.parse(text), text };
}

async function domainsOf(env: Env, events: FeedEvent[]): Promise<string[]> {
  return Promise.all(events.map(async (e) => (e.siteToken ? await decodeSiteToken(e.siteToken, env) : null) ?? e.domain));
}

beforeEach(() => {
  resetSnapshotCacheForTests();
  resetDataVersionCacheForTests();
  installCacheStub();
});

// ---- tests ---------------------------------------------------------------------------------------

describe("GET /api/v1/community/feed", () => {
  it("merges all five event kinds with structured fields and evidence levels", async () => {
    const { env } = setup();
    await appendRateAudit(env, {
      actor: "admin@agentied.work",
      action: "admin_override",
      domain: GOOD,
      grade: "L-A",
      rateFlag: "VERIFIED",
      rate: 1.5,
      evidenceRef: "intel-7001",
      note: "SECRET-AUDIT-NOTE admin@agentied.work",
    });
    const { res, body } = await feed(env, "?limit=100");
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    const types = new Set(body.events.map((e) => e.type));
    expect([...types].sort()).toEqual(["intel_report", "model_verified", "price_change", "rate_audit", "risk_flag"]);

    const byType = (t: string) => body.events.filter((e) => e.type === t);
    expect(byType("price_change")[0]).toMatchObject({ evidenceLevel: "E1", model: "deepseek-v4" });
    // only the model-level probe counts; the station-level "unknown" ping must not become model_verified
    const verified = byType("model_verified");
    expect(verified).toHaveLength(2); // goodsite.io + blacksite.io (no blacklist in this test)
    for (const v of verified) expect(v).toMatchObject({ evidenceLevel: "E1", model: "deepseek-v4" });
    expect(byType("risk_flag").map((e) => e.evidenceLevel).sort()).toEqual(["E1", "E2", "E2"]); // 1 model-level fake/downgrade (E1) + 2 flagged stations (E2)
    expect(byType("rate_audit")[0]).toMatchObject({ evidenceLevel: "E2", actor: "管理员", rate: 1.5 });
    expect(byType("intel_report")[0]).toMatchObject({
      evidenceLevel: "E3",
      rate: 1,
      minTopup: 10,
      payment: expect.arrayContaining(["alipay"]),
    });
    // newest first
    const ts = body.events.map((e) => Date.parse(e.ts));
    expect([...ts].sort((a, b) => b - a)).toEqual(ts);
  });

  it("never leaks notes text, screenshots, dataUrls, raw domains, admin emails or flag reasons", async () => {
    const { env } = setup();
    await appendRateAudit(env, {
      actor: "admin@agentied.work",
      action: "admin_override",
      domain: GOOD,
      grade: "L-B",
      rateFlag: "VERIFIED",
      rate: 1.2,
      evidenceRef: "intel-9",
      note: "SECRET-AUDIT-NOTE",
    });
    const { text } = await feed(env, "?limit=100");
    expect(text).not.toContain(SECRET_NOTE);
    expect(text).not.toContain(SECRET_SHOT);
    expect(text).not.toContain("data:image");
    expect(text).not.toContain("SECRET-AUDIT-NOTE");
    expect(text).not.toContain("SECRET-FLAG-REASON");
    expect(text).not.toContain("admin@agentied.work");
    expect(text).not.toContain(GOOD);
    expect(text).not.toMatch(/"notes"|screenshot/i);
  });

  it("issues at most one D1 query per cache window, and the second request is served from cache", async () => {
    const { env, calls } = setup();
    const first = await request(env, "/api/v1/community/feed");
    expect(first.status).toBe(200);
    expect(first.headers.get("X-Cache")).toBe("MISS");
    await first.text();
    expect(calls.prepare + calls.batch).toBeLessThanOrEqual(1);
    expect(calls.prepare).toBe(1);
    // the single query is structured-columns only
    expect(calls.sql[0]).not.toMatch(/notes|screenshot/i);

    const before = calls.prepare + calls.batch;
    const second = await request(env, "/api/v1/community/feed");
    expect(second.headers.get("X-Cache")).toBe("HIT");
    await second.text();
    expect(calls.prepare + calls.batch).toBe(before);
  });

  it("does not touch D1 at all for types that come from snapshot / KV", async () => {
    const { env, calls } = setup();
    for (const t of ["price_change", "model_verified", "risk_flag", "rate_audit"]) {
      const { res } = await feed(env, `?type=${t}`);
      expect(res.status).toBe(200);
    }
    expect(calls.prepare + calls.batch).toBe(0);
  });

  it("hides blacklisted stations in every event type", async () => {
    // control: without a blacklist the station shows up in price/verified/risk/intel events
    const control = setup({ rows: [intelRow({ id: 1, station_domain: BLACK })] });
    const c = await feed(control.env, "?limit=100");
    const controlDomains = await domainsOf(control.env, c.body.events);
    expect(controlDomains).toContain(BLACK);

    resetSnapshotCacheForTests();
    resetDataVersionCacheForTests();
    installCacheStub();
    const { env } = setup({ blacklist: [BLACK], rows: [intelRow({ id: 1, station_domain: BLACK }), intelRow({ id: 2 })] });
    await appendRateAudit(env, {
      actor: "admin@agentied.work",
      action: "admin_override",
      domain: BLACK,
      grade: "L-B",
      rateFlag: "VERIFIED",
      rate: 1,
      note: "x",
    });
    const { body, text } = await feed(env, "?limit=100");
    const domains = await domainsOf(env, body.events);
    expect(domains).not.toContain(BLACK);
    expect(domains).toContain(GOOD);
    expect(text).not.toContain(BLACK);
    expect(body.events.some((e) => e.type === "rate_audit")).toBe(false);
  });

  it("supports ?type= filter and clamps ?limit= to 100 (default 50)", async () => {
    const { env } = setup();
    const only = await feed(env, "?type=price_change");
    expect(only.body.events.length).toBeGreaterThan(0);
    expect(only.body.events.every((e) => e.type === "price_change")).toBe(true);

    const one = await feed(env, "?limit=1");
    expect(one.body.events).toHaveLength(1);

    const huge = await feed(env, "?limit=100000");
    expect((huge.body as unknown as { limit: number }).limit).toBe(100);
    const dflt = await feed(env, "");
    expect((dflt.body as unknown as { limit: number }).limit).toBe(50);

    const bad = await feed(env, "?type=nope");
    expect(bad.res.status).toBe(400);
  });
});

describe("GET /api/v1/sites/:domain/intel (UGC hardening)", () => {
  const path = `/api/v1/sites/${GOOD}/intel`;

  it("anonymous: screenshot is null, notes are empty, hasScreenshot reflects reality", async () => {
    const { env } = setup({
      rows: [intelRow(), intelRow({ id: 8, screenshot_webp: null, notes: "another note", created_at: iso(4) })],
    });
    const res = await request(env, path);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SECRET_SHOT);
    expect(text).not.toContain(SECRET_NOTE);
    expect(text).not.toContain("another note");
    const body = JSON.parse(text) as { items: Array<Record<string, unknown>> };
    expect(body.items).toHaveLength(2);
    const withShot = body.items.find((i) => i.id === 7)!;
    const noShot = body.items.find((i) => i.id === 8)!;
    expect(withShot).toMatchObject({ screenshotDataUrl: null, screenshotWebp: null, hasScreenshot: true, notes: "" });
    expect(noShot).toMatchObject({ screenshotDataUrl: null, screenshotWebp: null, hasScreenshot: false, notes: "" });
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });

  it("signed-in user receives the screenshot, but notes stay blank for everyone", async () => {
    const token = "t".repeat(48);
    const hash = await sha256Hex(token);
    const { env } = setup({
      kvSeed: { [`s:${hash}`]: { username: "alice", expires_at: new Date(NOW + 3600_000).toISOString() } },
    });
    const res = await request(env, path, { "x-rp-auth": token });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({
      screenshotDataUrl: SECRET_SHOT,
      screenshotWebp: SECRET_SHOT,
      hasScreenshot: true,
      notes: "",
    });
  });
});
