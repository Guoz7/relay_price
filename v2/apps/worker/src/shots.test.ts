import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "./env.js";
import {
  DEFAULT_PRICE_SHIELD_POLICY,
  PRICE_SHIELD_KV_KEY,
  SUBSCRIPTION_USER_PREFIX,
  invalidatePriceShieldCache,
  type PriceShieldPolicy,
} from "./lib/price-shield.js";
import { encodeSiteToken } from "./lib/shield.js";
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";
import {
  COVERAGE_DISCLAIMER,
  MAX_ADMIN_SHOT_BYTES,
  shotsRoutes,
  signShotToken,
  validateImageMagic,
  verifyShotToken,
  type SiteShotsResponse,
} from "./routes/shots.js";

interface MockR2Entry {
  key: string;
  body: Uint8Array;
  uploaded: Date;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
}

interface MockKvRecord {
  value: string | ArrayBuffer;
  metadata?: unknown;
  expirationTtl?: number;
}

interface MemoryKvController {
  kv: KVNamespace;
  records: Map<string, MockKvRecord>;
}

function createMemoryKv(initial?: Record<string, string>): MemoryKvController {
  const records = new Map<string, MockKvRecord>(
    Object.entries(initial ?? {}).map(([k, v]) => [k, { value: v }]),
  );
  const toArrayBuffer = (val: string | ArrayBuffer): ArrayBuffer => {
    if (val instanceof ArrayBuffer) {
      return val.slice(0);
    }
    const enc = new TextEncoder().encode(val);
    return enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength);
  };
  const toText = (val: string | ArrayBuffer): string => {
    if (typeof val === "string") return val;
    return new TextDecoder().decode(new Uint8Array(val));
  };

  const kv = {
    async get(key: string, type?: string | { type?: string }) {
      const rec = records.get(key);
      if (!rec) return null;
      const mode = typeof type === "string" ? type : type?.type ?? "text";
      if (mode === "arrayBuffer") return toArrayBuffer(rec.value);
      if (mode === "json") return JSON.parse(toText(rec.value));
      return toText(rec.value);
    },
    async put(
      key: string,
      value: string | ArrayBuffer | ArrayBufferView,
      opts?: { metadata?: unknown; expirationTtl?: number },
    ) {
      let stored: string | ArrayBuffer;
      if (typeof value === "string") {
        stored = value;
      } else if (value instanceof ArrayBuffer) {
        stored = value.slice(0);
      } else {
        stored = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
      }
      records.set(key, {
        value: stored,
        metadata: opts?.metadata,
        expirationTtl: opts?.expirationTtl,
      });
    },
    async delete(key: string) {
      records.delete(key);
    },
    async list(opts?: { prefix?: string; limit?: number }) {
      const prefix = opts?.prefix ?? "";
      const limit = opts?.limit ?? 1000;
      const keys = Array.from(records.keys())
        .filter((k) => k.startsWith(prefix))
        .slice(0, limit)
        .map((name) => ({ name, metadata: records.get(name)?.metadata }));
      return { keys, list_complete: true, cacheStatus: null };
    },
    async getWithMetadata(key: string, type?: string | { type?: string }) {
      const rec = records.get(key);
      if (!rec) {
        return { value: null, metadata: null, cacheStatus: null };
      }
      const mode = typeof type === "string" ? type : type?.type ?? "text";
      const val =
        mode === "arrayBuffer"
          ? toArrayBuffer(rec.value)
          : mode === "json"
            ? JSON.parse(toText(rec.value))
            : toText(rec.value);
      return { value: val, metadata: rec.metadata ?? null, cacheStatus: null };
    },
  } as unknown as KVNamespace;

  return { kv, records };
}

type R2ListOptionsWithInclude = R2ListOptions & { include?: Array<"httpMetadata" | "customMetadata"> };

interface MemoryR2Controller {
  bucket: R2Bucket;
  map: Map<string, MockR2Entry>;
  listCalls: R2ListOptionsWithInclude[];
}

function createMemoryR2(entries: MockR2Entry[]): MemoryR2Controller {
  const map = new Map<string, MockR2Entry>(entries.map((e) => [e.key, e]));
  const listCalls: R2ListOptionsWithInclude[] = [];

  const toR2Object = (e: MockR2Entry, includeCustomMeta = true): R2Object =>
    ({
      key: e.key,
      version: "v1",
      size: e.body.byteLength,
      etag: "mock-etag",
      httpEtag: '"mock-etag"',
      checksums: { toJSON: () => ({}) },
      uploaded: e.uploaded,
      httpMetadata: e.httpMetadata ?? {},
      customMetadata: includeCustomMeta ? (e.customMetadata ?? {}) : undefined,
      storageClass: "Standard",
      writeHttpMetadata() {},
    }) as unknown as R2Object;

  const bucket = {
    async head(key: string) {
      const e = map.get(key);
      return e ? toR2Object(e, true) : null;
    },
    async get(key: string) {
      const e = map.get(key);
      if (!e) return null;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(e.body);
          controller.close();
        },
      });
      return {
        ...toR2Object(e, true),
        body: stream,
        bodyUsed: false,
        async arrayBuffer() {
          return e.body.buffer.slice(e.body.byteOffset, e.body.byteOffset + e.body.byteLength);
        },
        async bytes() {
          return new Uint8Array(e.body);
        },
        async text() {
          return new TextDecoder().decode(e.body);
        },
        async json<T>() {
          return JSON.parse(new TextDecoder().decode(e.body)) as T;
        },
        async blob() {
          return new Blob([e.body.slice().buffer]);
        },
      } as unknown as R2ObjectBody;
    },
    async put(
      key: string,
      value: ArrayBuffer | ArrayBufferView | string,
      opts?: R2PutOptions,
    ) {
      let bytes: Uint8Array;
      if (typeof value === "string") {
        bytes = new TextEncoder().encode(value);
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value.slice(0));
      } else {
        bytes = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
      }
      const entry: MockR2Entry = {
        key,
        body: bytes,
        uploaded: new Date(),
        httpMetadata: (opts?.httpMetadata as R2HTTPMetadata | undefined) ?? {},
        customMetadata: opts?.customMetadata ?? {},
      };
      map.set(key, entry);
      return toR2Object(entry, true);
    },
    async delete(keys: string | string[]) {
      const arr = Array.isArray(keys) ? keys : [keys];
      for (const k of arr) {
        map.delete(k);
      }
    },
    async list(opts?: R2ListOptionsWithInclude) {
      listCalls.push({ ...(opts ?? {}) });
      const prefix = opts?.prefix ?? "";
      const limit = opts?.limit ?? 1000;
      const includeCustomMeta = Boolean(opts?.include?.includes("customMetadata"));
      const objects = Array.from(map.values())
        .filter((e) => e.key.startsWith(prefix))
        .slice(0, limit)
        .map((e) => toR2Object(e, includeCustomMeta));
      return {
        objects,
        truncated: false,
        delimitedPrefixes: [],
      } as unknown as R2Objects;
    },
  } as unknown as R2Bucket;

  return { bucket, map, listCalls };
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function makeSnapshotAssets(extraAssets?: Record<string, { body: Uint8Array | string; contentType: string }>): Fetcher {
  const makeStationTuple = (domain: string, name: string, dsMon: number, claudeMon: number, gptMon: number) => [
    domain,
    name,
    "A",
    90,
    1,
    "active",
    16,
    null,
    99.8,
    500,
    850,
    "111111111111111111111111111111",
    50000,
    365,
    95,
    80,
    60,
    1.0,
    "L2+",
    60,
    400,
    0.8,
    120,
    4,
    80,
    claudeMon,
    2.5,
    12.5,
    gptMon,
    1.5,
    7.5,
    dsMon,
    0.3,
    1.2,
    "80,80,80,80,80,80,80",
    "2026-12-09T00:00:00Z",
    "2026-12-09T00:00:00Z",
    null,
    0,
    null,
    `https://${domain}`,
    null,
  ];

  const files: Record<string, unknown> = {
    "/_internal_snap/core.json": {
      schema: 1,
      dataVersion: "test-shots-v1",
      updatedAt: "2026-12-09T00:00:00Z",
      corpus: {
        totalIndexed: 4,
        activeGateways: 4,
        pricedStations: 4,
        totalModels: 2,
        verifiedStations: 4,
        flaggedStations: 0,
        freeStations: 0,
      },
      flagships: [
        {
          slug: "deepseek-v4.1-flash",
          canonical: "deepseek-v4.1-flash",
          displayName: "DeepSeek V4.1 Flash",
          family: "deepseek",
          stationCount: 4,
          officialInCny: 2,
          officialOutCny: 8,
          officialCacheCny: 0.2,
          medianMonthlyCny: 2.72,
        },
        {
          slug: "claude-sonnet-5-5",
          canonical: "claude-sonnet-5-5",
          displayName: "Claude Sonnet 5.5",
          family: "claude",
          stationCount: 4,
          officialInCny: 20,
          officialOutCny: 100,
          officialCacheCny: 2,
          medianMonthlyCny: 12.96,
        },
      ],
      families: [
        { id: "deepseek", count: 1 },
        { id: "claude", count: 1 },
      ],
      adSlots: [],
      changes: [],
      verifications: {},
    },
    "/_internal_snap/stations.json": {
      schema: 1,
      rows: [
        makeStationTuple("agentied.top", "Agentied API", 0.6, 14.49, 14.26),
        makeStationTuple("ultra-low.example", "UltraLow Station", 0.12, 1.5, 0.9),
        makeStationTuple("secret-partner.example", "Secret Partner", 3.0, 18.0, 20.0),
        makeStationTuple("healthy-relay.example", "Healthy Relay", 2.8, 16.5, 19.0),
      ],
    },
    "/_internal_snap/models.json": {
      schema: 1,
      rows: [
        ["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1, 2, 8, 0.2, 4, 2.72, 0.12, "ultra-low.example", "healthy-relay.example"],
        ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 20, 100, 2, 4, 12.96, 1.5, "ultra-low.example", "healthy-relay.example"],
      ],
    },
    "/_internal_snap/market-deepseek-v4.1-flash.json": {
      schema: 1,
      rows: [
        [0, "default", 0.1, 0, 0, 0.11, 0.44, 0.02, null, 0.6, 99, 0],
        [1, "cheap", 0.02, 0, 0, 0.02, 0.08, null, null, 0.12, 99, 0],
        [2, "default", 0.5, 0, 0, 0.5, 2.0, 0.05, null, 3.0, 97, 0],
        [3, "default", 0.45, 0, 0, 0.45, 1.8, 0.05, null, 2.8, 97, 0],
      ],
    },
    "/_internal_snap/market-claude-sonnet-5-5.json": {
      schema: 1,
      rows: [
        [0, "Claude Max", 0.8, 0, 0, 2.24, 11.18, 0.2, null, 14.49, 89, 0],
        [1, "cheap-cc", 0.1, 0, 0, 0.2, 1.0, null, null, 1.5, 98, 0],
        [2, "default", 1.0, 0, 0, 3.0, 15.0, 0.3, null, 18.0, 86, 0],
        [3, "default", 0.9, 0, 0, 2.8, 14.0, 0.3, null, 16.5, 87, 0],
      ],
    },
  };

  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      if (extraAssets && u.pathname in extraAssets) {
        const hit = extraAssets[u.pathname]!;
        const body = typeof hit.body === "string" ? hit.body : new Uint8Array(hit.body);
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": hit.contentType },
        });
      }
      if (u.pathname in files) {
        return new Response(JSON.stringify(files[u.pathname]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  } as unknown as Fetcher;
}

function createTestApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/api/v1", shotsRoutes);
  return app;
}

const FREE_TOKEN = "free_user_token_32_characters_minimum_0001";
const PRO_TOKEN = "pro_user_token_32_characters_minimum_0002";
const EXPIRED_PRO_TOKEN = "expired_pro_token_32_characters_min_0003";
const ADMIN_SECRET = "admin_super_secret_token_32_chars_min_9999";

const WEBP_SAMPLE_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const WEBP_ALT_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x2a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const PNG_SAMPLE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const PNG_UPLOAD_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPG_SAMPLE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const JPG_UPLOAD_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

function utcDateKey(): string {
  return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}

async function createBaseEnv(opts?: {
  withBucket?: boolean;
  r2Entries?: MockR2Entry[];
  extraAssets?: Record<string, { body: Uint8Array | string; contentType: string }>;
  extraKv?: Record<string, string>;
  adminSecret?: string | null;
  d1Domains?: string[];
}): Promise<{ env: Env; kvCtrl: MemoryKvController; r2Ctrl?: MemoryR2Controller }> {
  const freeHash = await sha256Hex(FREE_TOKEN);
  const proHash = await sha256Hex(PRO_TOKEN);
  const expiredProHash = await sha256Hex(EXPIRED_PRO_TOKEN);
  const policy: PriceShieldPolicy = {
    ...DEFAULT_PRICE_SHIELD_POLICY,
    marketFloorEnabled: true,
    blacklistDomains: ["secret-partner.example", "ultra-low.example"],
  };

  const kvCtrl = createMemoryKv({
    [PRICE_SHIELD_KV_KEY]: JSON.stringify(policy),
    [`s:${freeHash}`]: JSON.stringify({
      username: "free@example.com",
      expires_at: "2099-01-01T00:00:00.000Z",
    }),
    [`s:${proHash}`]: JSON.stringify({
      username: "pro@example.com",
      expires_at: "2099-01-01T00:00:00.000Z",
    }),
    [`s:${expiredProHash}`]: JSON.stringify({
      username: "expired@example.com",
      expires_at: "2099-01-01T00:00:00.000Z",
    }),
    [`${SUBSCRIPTION_USER_PREFIX}pro@example.com`]: JSON.stringify({
      username: "pro@example.com",
      plan: "pro",
      status: "active",
      activatedAt: "2026-12-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
      source: "code",
    }),
    [`${SUBSCRIPTION_USER_PREFIX}expired@example.com`]: JSON.stringify({
      username: "expired@example.com",
      plan: "pro",
      status: "active",
      activatedAt: "2025-01-01T00:00:00.000Z",
      expiresAt: "2025-02-01T00:00:00.000Z",
      source: "code",
    }),
    ...(opts?.extraKv ?? {}),
  });

  const defaultR2Entries: MockR2Entry[] = [
    {
      key: "shots/healthy-relay.example/2026-12-09-pricing.webp",
      body: WEBP_SAMPLE_BYTES,
      uploaded: new Date("2026-12-09T09:15:00.000Z"),
      customMetadata: {
        kind: "pricing",
        capturedAt: "2026-12-09T09:15:00.000Z",
        hasPricingContent: "true",
        loginWallDetected: "false",
      },
    },
    {
      key: "shots/healthy-relay.example/2026-12-08-home.png",
      body: PNG_SAMPLE_BYTES,
      uploaded: new Date("2026-12-08T08:00:00.000Z"),
      customMetadata: {
        kind: "home",
        capturedAt: "2026-12-08T08:00:00.000Z",
        hasPricingContent: "false",
        loginWallDetected: "true",
      },
    },
    {
      key: "shots/healthy-relay.example.webp",
      body: WEBP_SAMPLE_BYTES,
      uploaded: new Date("2026-12-07T06:00:00.000Z"),
      customMetadata: {
        kind: "archive",
        capturedAt: "2026-12-07T06:00:00.000Z",
      },
    },
    {
      key: "shots/agentied.top/2026-12-09-status.jpg",
      body: JPG_SAMPLE_BYTES,
      uploaded: new Date("2026-12-09T10:00:00.000Z"),
      customMetadata: {
        kind: "status",
        capturedAt: "2026-12-09T10:00:00.000Z",
      },
    },
    {
      key: "shots/ultra-low.example/2026-12-09-pricing.webp",
      body: WEBP_SAMPLE_BYTES,
      uploaded: new Date("2026-12-09T10:00:00.000Z"),
    },
  ];

  const r2Ctrl =
    opts?.withBucket === false ? undefined : createMemoryR2(opts?.r2Entries ?? defaultR2Entries);
  const d1Known = new Set((opts?.d1Domains ?? []).map((d) => d.toLowerCase()));

  const env = {
    DB: {
      prepare: () => ({
        bind: (dom: string) => ({
          first: async () => (d1Known.has(String(dom).toLowerCase()) ? { domain: dom } : null),
        }),
      }),
    } as unknown as D1Database,
    AUTH_KV: kvCtrl.kv,
    SHOTS_BUCKET: r2Ctrl?.bucket,
    ASSETS: makeSnapshotAssets(opts?.extraAssets),
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: "https://agentied.work",
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    SHIELD_SECRET: "shots-test-secret-key-0123456789",
    ...(opts?.adminSecret === null ? {} : { ADMIN_SECRET: opts?.adminSecret ?? ADMIN_SECRET }),
  } as Env;

  return { env, kvCtrl, r2Ctrl };
}

describe("P0-2 private R2 signed shots routes", () => {
  beforeEach(() => {
    invalidatePriceShieldCache();
    resetSnapshotCacheForTests();
  });

  it("1) rejects unauthenticated users with 401", async () => {
    const app = createTestApp();
    const { env } = await createBaseEnv();

    const res = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-relay.example/shots"),
      env,
    );
    expect(res.status).toBe(401);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toBe("auth_required");
  });

  it("2) blocks price-shielded domains (blacklist only; market-floor hits are low-price watch, not hidden) with 403", async () => {
    const app = createTestApp();
    const { env } = await createBaseEnv();

    const resFloor = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/ultra-low.example/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      env,
    );
    expect(resFloor.status).toBe(403);
    expect(await resFloor.json()).toMatchObject({ ok: false, code: "price_shielded" });

    // Not blacklisted => visible (a market-floor hit alone never hides a site)
    const resVisible = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-relay.example/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      env,
    );
    expect(resVisible.status).toBe(200);

    const blToken = await encodeSiteToken("secret-partner.example", env);
    const resBlacklist = await app.fetch(
      new Request(`https://agentied.work/api/v1/sites/${encodeURIComponent(blToken)}/shots`, {
        headers: { "X-RP-Auth": FREE_TOKEN },
      }),
      env,
    );
    expect(resBlacklist.status).toBe(403);
    expect(await resBlacklist.json()).toMatchObject({ ok: false, code: "price_shielded" });
  });

  it("3) gives every logged-in user (free & expired-pro included) 15m signed URLs (isMember, lockedCount 0) with zero R2 key leaks", async () => {
    const app = createTestApp();
    const { env } = await createBaseEnv();

    for (const tok of [FREE_TOKEN, EXPIRED_PRO_TOKEN]) {
      const res = await app.fetch(
        new Request("https://agentied.work/api/v1/sites/healthy-relay.example/shots", {
          headers: { "X-RP-Auth": tok },
        }),
        env,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");

      const body = (await res.json()) as SiteShotsResponse;
      expect(body.ok).toBe(true);
      expect(body.isMember).toBe(true);
      expect(body.isSubscriber).toBe(true);
      expect(body.r2Configured).toBe(true);
      expect(body.storageReady).toBe(true);
      expect(body.storageMode).toBe("r2");
      expect(body.coverageDisclaimer).toBe(COVERAGE_DISCLAIMER);
      expect(body.coverageDisclaimer).not.toContain("会员存档权益");
      expect(body.totalAvailable).toBe(3);
      expect(body.lockedCount).toBe(0);
      expect(body.shots).toHaveLength(3);
      expect(body.domain).toContain("*");

      for (const item of body.shots) {
        expect(item.signedUrl).toMatch(/^\/api\/v1\/shots\/signed\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
        expect(item.expiresInSec).toBe(900);
        expect(item.watermarkLabel).toMatch(/^由 RelayPrice 存档 · 仅供比较参考 · 拍摄于 \d{4}-\d{2}-\d{2}$/);
        expect(item.id).not.toContain("shots/");
        expect(item.id).not.toContain("healthy-relay");
        expect(item.source).toBe("r2");
      }

      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain("shots/healthy-relay");
      expect(serialized).not.toContain("2026-12-09-pricing.webp");
    }
  });

  it("4) issues 15m signed URLs for Pro users (including via siteToken) and streams binary WebP/PNG/JPG with security headers", async () => {
    const app = createTestApp();
    const { env } = await createBaseEnv();
    const siteToken = await encodeSiteToken("healthy-relay.example", env);

    const listRes = await app.fetch(
      new Request(`https://agentied.work/api/v1/sites/${encodeURIComponent(siteToken)}/shots`, {
        headers: { Authorization: `Bearer ${PRO_TOKEN}` },
      }),
      env,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("Cache-Control")).toBe("private, no-store");

    const body = (await listRes.json()) as SiteShotsResponse;
    expect(body.ok).toBe(true);
    expect(body.isMember).toBe(true);
    expect(body.isSubscriber).toBe(true);
    expect(body.r2Configured).toBe(true);
    expect(body.storageReady).toBe(true);
    expect(body.storageMode).toBe("r2");
    expect(body.totalAvailable).toBe(3);
    expect(body.lockedCount).toBe(0);
    expect(body.shots).toHaveLength(3);

    // Ordered newest upload first: 2026-12-09 (.webp), 2026-12-08 (.png), 2026-12-07 (single .webp)
    expect(body.shots[0]!.capturedAt).toBe("2026-12-09T09:15:00.000Z");
    expect(body.shots[0]!.kind).toBe("pricing");
    expect(body.shots[0]!.hasPricingContent).toBe(true);
    expect(body.shots[0]!.loginWallDetected).toBe(false);
    expect(body.shots[0]!.expiresInSec).toBe(900);
    expect(body.shots[0]!.source).toBe("r2");
    expect(body.shots[0]!.watermarkLabel).toBe("由 RelayPrice 存档 · 仅供比较参考 · 拍摄于 2026-12-09");
    expect(body.shots[0]!.signedUrl).toMatch(/^\/api\/v1\/shots\/signed\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    expect(body.shots[1]!.capturedAt).toBe("2026-12-08T08:00:00.000Z");
    expect(body.shots[1]!.kind).toBe("home");
    expect(body.shots[1]!.loginWallDetected).toBe(true);
    expect(body.shots[1]!.hasPricingContent).toBe(false);

    expect(body.shots[2]!.capturedAt).toBe("2026-12-07T06:00:00.000Z");
    expect(body.shots[2]!.kind).toBe("archive");

    // Fetch WebP signed stream
    const imgRes = await app.fetch(
      new Request(`https://agentied.work${body.shots[0]!.signedUrl!}`),
      env,
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("Content-Type")).toBe("image/webp");
    expect(imgRes.headers.get("Cache-Control")).toBe("private, max-age=300");
    expect(imgRes.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(imgRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(imgRes.headers.get("Content-Disposition")).toBe("inline");
    expect(imgRes.headers.get("X-Shot-Source")).toBe("r2");
    const webpBytes = new Uint8Array(await imgRes.arrayBuffer());
    expect(webpBytes).toEqual(WEBP_SAMPLE_BYTES);

    // Fetch PNG signed stream
    const pngRes = await app.fetch(
      new Request(`https://agentied.work${body.shots[1]!.signedUrl!}`),
      env,
    );
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("Content-Type")).toBe("image/png");
    expect(pngRes.headers.get("X-Shot-Source")).toBe("r2");
    expect(new Uint8Array(await pngRes.arrayBuffer())).toEqual(PNG_SAMPLE_BYTES);

    // Fetch JPEG signed stream for agentied.top
    const jpgListRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/agentied.top/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      env,
    );
    const jpgList = (await jpgListRes.json()) as SiteShotsResponse;
    expect(jpgList.shots[0]?.signedUrl).toBeTruthy();
    const jpgRes = await app.fetch(
      new Request(`https://agentied.work${jpgList.shots[0]!.signedUrl!}`),
      env,
    );
    expect(jpgRes.status).toBe(200);
    expect(jpgRes.headers.get("Content-Type")).toBe("image/jpeg");
    expect(jpgRes.headers.get("X-Shot-Source")).toBe("r2");
    expect(new Uint8Array(await jpgRes.arrayBuffer())).toEqual(JPG_SAMPLE_BYTES);
  });

  it("5) rejects tampered signature, expired tokens, and path traversal keys with 403 (and 404/503 storage edge cases)", async () => {
    const app = createTestApp();
    const { env } = await createBaseEnv();
    const validKey = "shots/healthy-relay.example/2026-12-09-pricing.webp";

    const validTok = await signShotToken("pro@example.com", validKey, env);
    expect(await verifyShotToken(validTok, env)).toMatchObject({
      u: "pro@example.com",
      k: validKey,
      s: "r2",
    });

    // Tampered signature
    const [payloadB64, sigB64] = validTok.split(".");
    const flippedChar = sigB64![0] === "A" ? "B" : "A";
    const tamperedSig = `${payloadB64}.${flippedChar}${sigB64!.slice(1)}`;
    expect(await verifyShotToken(tamperedSig, env)).toBeNull();
    const resTampered = await app.fetch(
      new Request(`https://agentied.work/api/v1/shots/signed/${tamperedSig}`),
      env,
    );
    expect(resTampered.status).toBe(403);

    // Tampered payload
    const fakePayload = Buffer.from(
      JSON.stringify({ u: "pro@example.com", k: "shots/agentied.top/2026-12-09-status.jpg", e: 4000000000 }),
    ).toString("base64url");
    const resTamperedPayload = await app.fetch(
      new Request(`https://agentied.work/api/v1/shots/signed/${fakePayload}.${sigB64}`),
      env,
    );
    expect(resTamperedPayload.status).toBe(403);

    // Expired token
    const expiredTok = await signShotToken("pro@example.com", validKey, env, -30);
    expect(await verifyShotToken(expiredTok, env)).toBeNull();
    const resExpired = await app.fetch(
      new Request(`https://agentied.work/api/v1/shots/signed/${expiredTok}`),
      env,
    );
    expect(resExpired.status).toBe(403);

    // Path traversal & invalid extension keys (even with valid HMAC signature)
    const unsafeKeys = [
      "../secret.webp",
      "shots/healthy-relay.example/../../secret.webp",
      "/shots/healthy-relay.example/2026-12-09-pricing.webp",
      "shots/healthy-relay.example//2026-12-09-pricing.webp",
      "shots/healthy-relay.example\\2026-12-09-pricing.webp",
      "shots/healthy-relay.example/xss.svg",
      "shots/healthy-relay.example/UPPER.webp",
      "shots/healthy-relay.example/noext",
    ];
    for (const badKey of unsafeKeys) {
      const badTok = await signShotToken("pro@example.com", badKey, env);
      expect(await verifyShotToken(badTok, env)).toBeNull();
      const resBad = await app.fetch(
        new Request(`https://agentied.work/api/v1/shots/signed/${encodeURIComponent(badTok)}`),
        env,
      );
      expect(resBad.status).toBe(403);
    }

    // Valid token pointing to missing object -> 404
    const missingTok = await signShotToken("pro@example.com", "shots/healthy-relay.example/missing.webp", env);
    const resMissing = await app.fetch(
      new Request(`https://agentied.work/api/v1/shots/signed/${missingTok}`),
      env,
    );
    expect(resMissing.status).toBe(404);

    // Valid token when SHOTS_BUCKET is unbound -> 503
    const { env: envNoR2 } = await createBaseEnv({ withBucket: false });
    const resNoR2 = await app.fetch(
      new Request(`https://agentied.work/api/v1/shots/signed/${validTok}`),
      envNoR2,
    );
    expect(resNoR2.status).toBe(503);
  });

  it("6) returns 200 with r2Configured: false and shots: [] gracefully when SHOTS_BUCKET is unbound", async () => {
    const app = createTestApp();
    const { env: envNoR2 } = await createBaseEnv({ withBucket: false });

    const res = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-relay.example/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      envNoR2,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = (await res.json()) as SiteShotsResponse;
    expect(body).toEqual({
      ok: true,
      domain: expect.stringContaining("*"),
      isMember: true,
      isSubscriber: true,
      r2Configured: false,
      storageReady: false,
      storageMode: "none",
      coverageDisclaimer: COVERAGE_DISCLAIMER,
      totalAvailable: 0,
      lockedCount: 0,
      shots: [],
    });

    // Also test bound R2 where domain has no shots -> 200 r2Configured: true, shots: []
    const { env: envWithR2 } = await createBaseEnv({ withBucket: true });
    const resEmptyDom = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/no-shots-station.example/shots", {
        headers: { "X-RP-Auth": FREE_TOKEN },
      }),
      envWithR2,
    );
    expect(resEmptyDom.status).toBe(200);
    const emptyBody = (await resEmptyDom.json()) as SiteShotsResponse;
    expect(emptyBody.r2Configured).toBe(true);
    expect(emptyBody.storageReady).toBe(true);
    expect(emptyBody.storageMode).toBe("r2");
    expect(emptyBody.totalAvailable).toBe(0);
    expect(emptyBody.lockedCount).toBe(0);
    expect(emptyBody.shots).toEqual([]);
  });
});

describe("Track A + Track B: R2 bug fixes, 3-tier read cascade, and Admin shot upload/delete", () => {
  beforeEach(() => {
    invalidatePriceShieldCache();
    resetSnapshotCacheForTests();
  });

  it("7) fixes both R2 bugs: lists BOTH `${dom}/` and `shots/${dom}/` with include: ['customMetadata']", async () => {
    const app = createTestApp();
    const { env, r2Ctrl } = await createBaseEnv({
      r2Entries: [
        {
          key: "healthy-relay.example/pricing.webp",
          body: WEBP_ALT_BYTES,
          uploaded: new Date("2026-12-10T01:00:00.000Z"),
          customMetadata: {
            kind: "pricing",
            capturedAt: "2026-12-10T01:00:00.000Z",
            hasPricingContent: "true",
            loginWallDetected: "false",
          },
        },
        {
          key: "shots/healthy-relay.example/2026-12-08-console.png",
          body: PNG_UPLOAD_BYTES,
          uploaded: new Date("2026-12-08T12:00:00.000Z"),
          customMetadata: {
            kind: "console",
            capturedAt: "2026-12-08T12:00:00.000Z",
            hasPricingContent: "true",
            loginWallDetected: "false",
          },
        },
      ],
    });

    const res = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-relay.example/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      env,
    );
    expect(res.status).toBe(200);

    // Verify exact R2 list calls include BOTH prefixes AND include: ["customMetadata"]
    expect(r2Ctrl?.listCalls).toEqual([
      { prefix: "healthy-relay.example/", include: ["customMetadata"], limit: 20 },
      { prefix: "shots/healthy-relay.example/", include: ["customMetadata"], limit: 20 },
    ]);

    const body = (await res.json()) as SiteShotsResponse;
    expect(body.totalAvailable).toBe(2);
    expect(body.shots[0]).toMatchObject({
      kind: "pricing",
      capturedAt: "2026-12-10T01:00:00.000Z",
      hasPricingContent: true,
      loginWallDetected: false,
      source: "r2",
    });
    expect(body.shots[1]).toMatchObject({
      kind: "console",
      capturedAt: "2026-12-08T12:00:00.000Z",
      hasPricingContent: true,
      source: "r2",
    });

    // Stream the `<domain>/<kind>.webp` shot via signed URL
    const imgRes = await app.fetch(
      new Request(`https://agentied.work${body.shots[0]!.signedUrl!}`),
      env,
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("Content-Type")).toBe("image/webp");
    expect(imgRes.headers.get("X-Shot-Source")).toBe("r2");
    expect(new Uint8Array(await imgRes.arrayBuffer())).toEqual(WEBP_ALT_BYTES);
  });

  it("8) validates exact image magic bytes (WebP/PNG/JPEG) and rejects SVG/HTML/PDF/random bytes", () => {
    const toBuf = (u8: Uint8Array) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
    expect(validateImageMagic(toBuf(WEBP_SAMPLE_BYTES))).toBe("image/webp");
    expect(validateImageMagic(toBuf(PNG_UPLOAD_BYTES))).toBe("image/png");
    expect(validateImageMagic(toBuf(JPG_UPLOAD_BYTES))).toBe("image/jpeg");

    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const htmlBytes = new TextEncoder().encode("<!doctype html><html><body>hi</body></html>");
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
    const fakeRiff = new TextEncoder().encode("RIFF\x24\x00\x00\x00WAVEfmt ");

    expect(validateImageMagic(toBuf(svgBytes))).toBeNull();
    expect(validateImageMagic(toBuf(htmlBytes))).toBeNull();
    expect(validateImageMagic(toBuf(pdfBytes))).toBeNull();
    expect(validateImageMagic(toBuf(fakeRiff))).toBeNull();
  });

  it("9) serves Tier 3 bundled internal ASSETS when R2 is unset, upgrades to Tier 2 KV on admin upload (deduping KV > Assets), and falls back to Assets on DELETE", async () => {
    const app = createTestApp();
    const assetManifest = {
      schema: 1,
      stations: {
        "healthy-relay.example": {
          captured_at: "2026-12-08T04:00:00.000Z",
          shots: [
            {
              kind: "pricing",
              file: "pricing.webp",
              bytes: WEBP_SAMPLE_BYTES.byteLength,
              captured_at: "2026-12-08T04:00:00.000Z",
              login_wall: false,
              has_pricing_content: true,
            },
            {
              kind: "home",
              file: "healthy-relay.example/home.png",
              bytes: PNG_UPLOAD_BYTES.byteLength,
              captured_at: "2026-12-07T04:00:00.000Z",
              login_wall: true,
              has_pricing_content: false,
            },
          ],
        },
      },
    };

    const { env, kvCtrl } = await createBaseEnv({
      withBucket: false,
      extraAssets: {
        "/_internal_snap/shots/manifest.json": {
          body: JSON.stringify(assetManifest),
          contentType: "application/json",
        },
        "/_internal_snap/shots/healthy-relay.example/pricing.webp": {
          body: WEBP_SAMPLE_BYTES,
          contentType: "image/webp",
        },
        "/_internal_snap/shots/healthy-relay.example/home.png": {
          body: PNG_UPLOAD_BYTES,
          contentType: "image/png",
        },
      },
    });

    // Step A: Before any KV upload -> Tier 3 internal ASSETS works immediately without R2
    const assetsListRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-relay.example/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      env,
    );
    expect(assetsListRes.status).toBe(200);
    const assetsBody = (await assetsListRes.json()) as SiteShotsResponse;
    expect(assetsBody.r2Configured).toBe(false);
    expect(assetsBody.storageReady).toBe(true);
    expect(assetsBody.storageMode).toBe("assets");
    expect(assetsBody.totalAvailable).toBe(2);
    expect(assetsBody.shots[0]).toMatchObject({ kind: "pricing", source: "assets" });
    expect(assetsBody.shots[1]).toMatchObject({ kind: "home", source: "assets" });

    const assetImgRes = await app.fetch(
      new Request(`https://agentied.work${assetsBody.shots[0]!.signedUrl!}`),
      env,
    );
    expect(assetImgRes.status).toBe(200);
    expect(assetImgRes.headers.get("Content-Type")).toBe("image/webp");
    expect(assetImgRes.headers.get("X-Shot-Source")).toBe("assets");
    expect(assetImgRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(assetImgRes.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(new Uint8Array(await assetImgRes.arrayBuffer())).toEqual(WEBP_SAMPLE_BYTES);

    // Step B: Admin uploads a fresh `pricing` WebP -> stored in KV, overrides Assets `pricing` while keeping Assets `home`
    const uploadRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "pricing",
          image: `data:image/webp;base64,${bytesToBase64(WEBP_ALT_BYTES)}`,
          redacted: true,
        }),
      }),
      env,
    );
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as {
      ok: true;
      id: string;
      domain: string;
      kind: string;
      mime: string;
      sizeBytes: number;
      capturedAt: string;
      storage: string;
    };
    expect(uploaded.ok).toBe(true);
    expect(uploaded.id).toMatch(/^shot_[a-f0-9]{16}$/);
    expect(uploaded.domain).toBe("healthy-relay.example");
    expect(uploaded.kind).toBe("pricing");
    expect(uploaded.mime).toBe("image/webp");
    expect(uploaded.sizeBytes).toBe(WEBP_ALT_BYTES.byteLength);
    expect(uploaded.storage).toBe("kv");

    // Verify daily KV write counter was incremented with 86400 TTL
    const counterRec = kvCtrl.records.get(`kv:write-counter:${utcDateKey()}`);
    expect(counterRec?.value).toBe("1");
    expect(counterRec?.expirationTtl).toBe(86400);

    // Read via /sites/:domain/shots -> KV pricing wins over Assets pricing, Assets home remains
    const mergedRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-relay.example/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      env,
    );
    const mergedBody = (await mergedRes.json()) as SiteShotsResponse;
    expect(mergedBody.storageReady).toBe(true);
    expect(mergedBody.storageMode).toBe("kv");
    expect(mergedBody.totalAvailable).toBe(2);
    expect(mergedBody.shots[0]).toMatchObject({
      id: uploaded.id,
      kind: "pricing",
      source: "kv",
      hasPricingContent: true,
    });
    expect(mergedBody.shots[1]).toMatchObject({
      kind: "home",
      source: "assets",
    });

    // Fetch signed KV shot -> X-Shot-Source: kv and exact bytes
    const kvImgRes = await app.fetch(
      new Request(`https://agentied.work${mergedBody.shots[0]!.signedUrl!}`),
      env,
    );
    expect(kvImgRes.status).toBe(200);
    expect(kvImgRes.headers.get("Content-Type")).toBe("image/webp");
    expect(kvImgRes.headers.get("X-Shot-Source")).toBe("kv");
    expect(kvImgRes.headers.get("Cache-Control")).toBe("private, max-age=300");
    expect(new Uint8Array(await kvImgRes.arrayBuffer())).toEqual(WEBP_ALT_BYTES);

    // Step C: DELETE /api/v1/admin/shots/:id -> 200, subsequent read falls back to Assets
    const delRes = await app.fetch(
      new Request(`https://agentied.work/api/v1/admin/shots/${uploaded.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, id: uploaded.id });

    // Deleting the same id again -> 404
    const delAgain = await app.fetch(
      new Request(`https://agentied.work/api/v1/admin/shots/${uploaded.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(delAgain.status).toBe(404);
    expect(await delAgain.json()).toEqual({ ok: false, error: "not_found" });

    // Subsequent read falls back cleanly to Tier 3 Assets
    const afterDelRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/healthy-relay.example/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      env,
    );
    const afterDelBody = (await afterDelRes.json()) as SiteShotsResponse;
    expect(afterDelBody.storageMode).toBe("assets");
    expect(afterDelBody.totalAvailable).toBe(2);
    expect(afterDelBody.shots[0]).toMatchObject({ kind: "pricing", source: "assets" });
  });

  it("10) enforces all Admin upload security & validation gates (403, 503, 400, 413, 415, 429)", async () => {
    const app = createTestApp();
    const { env } = await createBaseEnv({ withBucket: false });
    const validWebpB64 = bytesToBase64(WEBP_ALT_BYTES);

    // Non-admin token -> 403
    const resNoAuth = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${PRO_TOKEN}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "pricing",
          image: validWebpB64,
          redacted: true,
        }),
      }),
      env,
    );
    expect(resNoAuth.status).toBe(403);
    expect(await resNoAuth.json()).toEqual({ ok: false, error: "unauthorized" });

    // Missing ADMIN_SECRET & INGEST_SECRET -> 503
    const { env: envNoSecret } = await createBaseEnv({ withBucket: false, adminSecret: null });
    const resNoSecret = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "pricing",
          image: validWebpB64,
          redacted: true,
        }),
      }),
      envNoSecret,
    );
    expect(resNoSecret.status).toBe(503);
    expect(await resNoSecret.json()).toEqual({ ok: false, error: "admin_secret_not_configured" });

    // Invalid kind -> 400 invalid_kind
    const resBadKind = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "evil_kind",
          image: validWebpB64,
          redacted: true,
        }),
      }),
      env,
    );
    expect(resBadKind.status).toBe(400);
    expect(await resBadKind.json()).toEqual({ ok: false, error: "invalid_kind" });

    // Unknown domain -> 400 unknown_domain
    const resUnknownDom = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "does-not-exist.invalid",
          kind: "pricing",
          image: validWebpB64,
          redacted: true,
        }),
      }),
      env,
    );
    expect(resUnknownDom.status).toBe(400);
    expect(await resUnknownDom.json()).toEqual({ ok: false, error: "unknown_domain" });

    // redacted: false -> 400 must_confirm_redaction
    const resNotRedacted = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "pricing",
          image: validWebpB64,
          redacted: false,
        }),
      }),
      env,
    );
    expect(resNotRedacted.status).toBe(400);
    expect(await resNotRedacted.json()).toEqual({ ok: false, error: "must_confirm_redaction" });

    // Invalid base64 -> 400 invalid_base64
    const resBadB64 = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "pricing",
          image: "not@@valid!!base64",
          redacted: true,
        }),
      }),
      env,
    );
    expect(resBadB64.status).toBe(400);
    expect(await resBadB64.json()).toEqual({ ok: false, error: "invalid_base64" });

    // Too small (< 12 bytes) -> 400 invalid_image
    const resTiny = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "pricing",
          image: bytesToBase64(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])),
          redacted: true,
        }),
      }),
      env,
    );
    expect(resTiny.status).toBe(400);
    expect(await resTiny.json()).toEqual({ ok: false, error: "invalid_image" });

    // Oversized (> 450 KB / 460,800 bytes) -> 413 image_too_large
    const oversized = new Uint8Array(MAX_ADMIN_SHOT_BYTES + 1);
    oversized.set(WEBP_SAMPLE_BYTES, 0);
    const resTooBig = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "pricing",
          image: `data:image/webp;base64,${bytesToBase64(oversized)}`,
          redacted: true,
        }),
      }),
      env,
    );
    expect(resTooBig.status).toBe(413);
    expect(await resTooBig.json()).toEqual({ ok: false, error: "image_too_large" });

    // Disguised SVG as data:image/webp;base64,... -> 415 unsupported_format
    const svgPayload = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const resSvg = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "pricing",
          image: `data:image/webp;base64,${bytesToBase64(svgPayload)}`,
          redacted: true,
        }),
      }),
      env,
    );
    expect(resSvg.status).toBe(415);
    expect(await resSvg.json()).toEqual({ ok: false, error: "unsupported_format" });

    // Disguised HTML as data:image/png;base64,... -> 415 unsupported_format
    const htmlPayload = new TextEncoder().encode("<!doctype html><html><body><script>evil()</script></body></html>");
    const resHtml = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "console",
          image: `data:image/png;base64,${bytesToBase64(htmlPayload)}`,
          redacted: true,
        }),
      }),
      env,
    );
    expect(resHtml.status).toBe(415);
    expect(await resHtml.json()).toEqual({ ok: false, error: "unsupported_format" });

    // Daily KV write quota >= 800 -> 429 daily_write_quota_exceeded
    const { env: envQuota } = await createBaseEnv({
      withBucket: false,
      extraKv: { [`kv:write-counter:${utcDateKey()}`]: "800" },
    });
    const resQuota = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_SECRET}` },
        body: JSON.stringify({
          domain: "healthy-relay.example",
          kind: "pricing",
          image: validWebpB64,
          redacted: true,
        }),
      }),
      envQuota,
    );
    expect(resQuota.status).toBe(429);
    expect(await resQuota.json()).toEqual({ ok: false, error: "daily_write_quota_exceeded" });

    // DELETE validation: non-admin -> 403, invalid id -> 400, unknown id -> 404
    const resDelNoAuth = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/shot_0123456789abcdef", {
        method: "DELETE",
        headers: { Authorization: "Bearer wrong-token" },
      }),
      env,
    );
    expect(resDelNoAuth.status).toBe(403);

    const resDelBadId = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/not-a-valid-id", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(resDelBadId.status).toBe(400);

    const resDelUnknown = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/shot_0123456789abcdef", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(resDelUnknown.status).toBe(404);
  });

  it("11) supports rp_ siteToken & D1-only domain on upload, dual-writes R2 + KV when R2 is bound (R2 > KV dedupe), and cleans up both R2 + KV on DELETE", async () => {
    const app = createTestApp();
    const { env, r2Ctrl } = await createBaseEnv({
      withBucket: true,
      r2Entries: [],
      d1Domains: ["d1-only-station.example"],
    });

    const siteToken = await encodeSiteToken("d1-only-station.example", env);
    const upRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/shots/upload", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({
          domain: siteToken,
          kind: "console",
          image: `data:image/png;base64,${bytesToBase64(PNG_UPLOAD_BYTES)}`,
          redacted: true,
        }),
      }),
      env,
    );
    expect(upRes.status).toBe(200);
    const upBody = (await upRes.json()) as {
      ok: true;
      id: string;
      domain: string;
      kind: string;
      mime: string;
      storage: string;
    };
    expect(upBody).toMatchObject({
      ok: true,
      domain: "d1-only-station.example",
      kind: "console",
      mime: "image/png",
      storage: "r2",
    });
    expect(r2Ctrl?.map.has("d1-only-station.example/console.png")).toBe(true);

    // Listing should dedupe R2 > KV so only 1 shot is returned, served from R2
    const listRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/d1-only-station.example/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      env,
    );
    const listBody = (await listRes.json()) as SiteShotsResponse;
    expect(listBody.totalAvailable).toBe(1);
    expect(listBody.shots[0]).toMatchObject({
      kind: "console",
      source: "r2",
      hasPricingContent: true,
    });

    // DELETE removes both KV blob/index AND R2 object
    const delRes = await app.fetch(
      new Request(`https://agentied.work/api/v1/admin/shots/${upBody.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    expect(r2Ctrl?.map.has("d1-only-station.example/console.png")).toBe(false);

    const afterDelRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/d1-only-station.example/shots", {
        headers: { "X-RP-Auth": PRO_TOKEN },
      }),
      env,
    );
    const afterDelBody = (await afterDelRes.json()) as SiteShotsResponse;
    expect(afterDelBody.totalAvailable).toBe(0);
    expect(afterDelBody.shots).toEqual([]);
  });

  it("12) never serves non-image bytes (e.g. SVG/HTML) from /shots/signed/:sigToken even with a valid signed token", async () => {
    const app = createTestApp();
    const evilSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const { env } = await createBaseEnv({
      withBucket: true,
      r2Entries: [
        {
          key: "healthy-relay.example/pricing.webp",
          body: evilSvg,
          uploaded: new Date("2026-12-09T09:15:00.000Z"),
        },
      ],
    });

    const tok = await signShotToken("pro@example.com", "healthy-relay.example/pricing.webp", env, 900, undefined, {
      source: "r2",
      mime: "image/webp",
    });
    const res = await app.fetch(new Request(`https://agentied.work/api/v1/shots/signed/${tok}`), env);
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ ok: false, error: "unsupported_format" });
  });
});
