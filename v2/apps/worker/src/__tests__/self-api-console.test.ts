import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import {
  isSafePublicHttpsOrigin,
  resetDirectProvidersCacheForTests,
  sanitizeRechargeChannelUrl,
} from "../lib/direct-providers.js";
import { resetApiRateLimitForTests } from "../lib/shield.js";
import { SELF_ORIGIN, resetSelfApiCacheForTests } from "../routes/self-api.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SITE_ORIGIN = "https://agentied.work";
const ADMIN_SECRET = "self-api-admin-secret-2026";

function makeKv(initial?: Record<string, string>) {
  const store = new Map<string, { value: string; options?: { expirationTtl?: number } }>(
    Object.entries(initial ?? {}).map(([k, v]) => [k, { value: v }]),
  );
  const kv = {
    async get(key: string, type?: string) {
      const entry = store.get(key);
      if (!entry) return null;
      return type === "json" ? JSON.parse(entry.value) : entry.value;
    },
    async put(key: string, value: string, options?: { expirationTtl?: number }) {
      store.set(key, { value: String(value), options });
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

function makeEmptyDb(): D1Database {
  return {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          return null;
        },
        async all() {
          return { results: [] };
        },
        async run() {
          return { meta: { changes: 0 } };
        },
      };
    },
  } as unknown as D1Database;
}

async function createSqliteDirectProvidersDb(): Promise<{ db: D1Database; close: () => void }> {
  const sqliteModule = "node:sqlite";
  const fsModule = "node:fs";
  const { DatabaseSync } = (await import(/* @vite-ignore */ sqliteModule)) as {
    DatabaseSync: new (path: string) => {
      exec: (sql: string) => void;
      prepare: (sql: string) => {
        get: (...args: unknown[]) => unknown;
        all: (...args: unknown[]) => unknown[];
        run: (...args: unknown[]) => { changes?: number };
      };
      close: () => void;
    };
  };
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (url: URL, encoding: string) => string;
  };

  const sqlite = new DatabaseSync(":memory:");
  const migrationSql = readFileSync(
    new URL("../../migrations/0015_direct_providers.sql", import.meta.url),
    "utf8",
  );
  // Execute twice to verify idempotency of migration + seed
  sqlite.exec(migrationSql);
  sqlite.exec(migrationSql);

  const db = {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async first() {
          const row = sqlite.prepare(sql).get(...bound);
          return row ?? null;
        },
        async all() {
          const rows = sqlite.prepare(sql).all(...bound);
          return { results: rows };
        },
        async run() {
          const info = sqlite.prepare(sql).run(...bound);
          return { meta: { changes: Number(info?.changes ?? 0) } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  return { db, close: () => sqlite.close() };
}

function makeEnv(kv?: KVNamespace, db?: D1Database): Env {
  return {
    DB: db ?? makeEmptyDb(),
    AUTH_KV: kv,
    ASSETS: {
      async fetch() {
        return new Response("ok", { status: 200 });
      },
    } as unknown as Fetcher,
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN,
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    SHIELD_SECRET: "self-api-test-secret",
    ADMIN_SECRET,
  } as Env;
}

function sameOriginHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "User-Agent": BROWSER_UA,
    Origin: SITE_ORIGIN,
    "Sec-Fetch-Site": "same-origin",
    "Content-Type": "application/json",
    "CF-Connecting-IP": "198.51.100.42",
    ...extra,
  };
}

function extractCookiePair(setCookie: string | null, name: string): string {
  if (!setCookie) return "";
  const m = new RegExp(`${name}=([^;]+)`).exec(setCookie);
  return m?.[1] ? `${name}=${m[1]}` : "";
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function spyFetch() {
  return vi.spyOn(globalThis, "fetch");
}

type FetchSpy = ReturnType<typeof spyFetch>;

async function loginRc45AndGetCookie(
  env: Env,
  fetchMock: FetchSpy,
  overrides?: {
    provider?: string;
    origin?: string;
    userId?: number;
    quota?: number;
    usedQuota?: number;
    accessToken?: string;
    accessExpiresAt?: number;
    refreshCookie?: string;
    sessionId?: string;
    turnstileToken?: string;
    existingCookie?: string;
  },
) {
  const origin = overrides?.origin ?? SELF_ORIGIN;
  const userId = overrides?.userId ?? 370;
  const quota = overrides?.quota ?? 2_500_000;
  const usedQuota = overrides?.usedQuota ?? 750_000;
  const accessToken = overrides?.accessToken ?? "eyJhbGciOiJIUzI1NiJ9.RC45_ACCESS_TOKEN_SECRET_111.sig";
  const accessExpiresAt = overrides?.accessExpiresAt ?? Math.floor(Date.now() / 1000) + 900;
  const refreshCookie = overrides?.refreshCookie ?? "new_api_refresh=RC45_REFRESH_SECRET_999";
  const sessionId = overrides?.sessionId ?? "sid_rc45_abc123";
  const turnstileToken = overrides?.turnstileToken ?? "cf-turnstile-token-xyz";

  fetchMock.mockImplementationOnce(async (input: RequestInfo | URL) => {
    const expectedUrl = turnstileToken
      ? `${origin}/api/user/login?turnstile=${encodeURIComponent(turnstileToken)}`
      : `${origin}/api/user/login`;
    expect(String(input)).toBe(expectedUrl);
    return new Response(
      JSON.stringify({
        success: true,
        message: "",
        data: {
          access_token: accessToken,
          token_type: "Bearer",
          access_expires_at: accessExpiresAt,
          session: { sid: sessionId, current: true, login_method: "password" },
          user: {
            id: userId,
            username: "alice",
            display_name: "Alice Dev",
            group: "default",
            quota,
            used_quota: usedQuota,
            request_count: 42,
            aff_code: "ALICE8",
          },
        },
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Set-Cookie": `${refreshCookie}; Path=/api/user/auth; HttpOnly; Secure; SameSite=Lax`,
        },
      },
    );
  });

  const extraHeaders: Record<string, string> = {};
  if (overrides?.existingCookie) {
    extraHeaders.Cookie = overrides.existingCookie;
  }

  const res = await app.fetch(
    new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
      method: "POST",
      headers: sameOriginHeaders(extraHeaders),
      body: JSON.stringify({
        username: "alice",
        password: "super-secret-password",
        turnstileToken: turnstileToken || undefined,
        provider: overrides?.provider,
      }),
    }),
    env,
  );
  const setCookie = res.headers.get("set-cookie");
  const cookiePair = extractCookiePair(setCookie, "rp_self_s");
  return { res, setCookie, cookiePair, accessToken, refreshCookie, sessionId, userId };
}

async function loginLegacyCookieAndGetCookie(
  env: Env,
  fetchMock: FetchSpy,
  overrides?: {
    provider?: string;
    origin?: string;
    userId?: number;
    quota?: number;
    usedQuota?: number;
    upstreamCookie?: string;
    existingCookie?: string;
  },
) {
  const origin = overrides?.origin ?? SELF_ORIGIN;
  const userId = overrides?.userId ?? 370;
  const quota = overrides?.quota ?? 2_500_000; // 5.0 CNY
  const usedQuota = overrides?.usedQuota ?? 750_000; // 1.5 CNY
  const upstreamCookie = overrides?.upstreamCookie ?? "session=UPSTREAM_SECRET_SESSION_VALUE_999";

  fetchMock.mockImplementationOnce(async (input: RequestInfo | URL) => {
    expect(String(input)).toBe(`${origin}/api/user/login`);
    return new Response(
      JSON.stringify({
        success: true,
        message: "",
        data: {
          id: userId,
          username: "alice",
          display_name: "Alice Dev",
          group: "default",
          quota,
          used_quota: usedQuota,
          request_count: 42,
          aff_code: "ALICE8",
        },
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Set-Cookie": `${upstreamCookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
        },
      },
    );
  });

  const extraHeaders: Record<string, string> = {};
  if (overrides?.existingCookie) {
    extraHeaders.Cookie = overrides.existingCookie;
  }

  const res = await app.fetch(
    new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
      method: "POST",
      headers: sameOriginHeaders(extraHeaders),
      body: JSON.stringify({
        username: "alice",
        password: "super-secret-password",
        provider: overrides?.provider,
      }),
    }),
    env,
  );
  const setCookie = res.headers.get("set-cookie");
  const cookiePair = extractCookiePair(setCookie, "rp_self_s");
  return { res, setCookie, cookiePair, upstreamCookie, userId };
}

describe("direct-providers SSRF validator & URL sanitizer", () => {
  it("accepts only clean public https:// origins and rejects every SSRF/obfuscation vector", () => {
    expect(isSafePublicHttpsOrigin("https://agentied.top")).toBe(true);
    expect(isSafePublicHttpsOrigin("https://api.partner-relay.cn")).toBe(true);
    expect(isSafePublicHttpsOrigin("https://sub.domain.example.com/")).toBe(true);

    const unsafe = [
      "",
      "http://agentied.top",
      "ftp://agentied.top",
      "javascript:alert(1)",
      "https://127.0.0.1",
      "https://10.0.0.1",
      "https://172.16.0.1",
      "https://192.168.1.1",
      "https://169.254.169.254",
      "https://1.1.1.1",
      "https://0177.0.0.1",
      "https://0x7f.0.0.1",
      "https://2130706433",
      "https://[::1]",
      "https://[2606:4700:4700::1111]",
      "https://localhost",
      "https://foo.localhost",
      "https://router.local",
      "https://service.internal",
      "https://metadata.google.internal",
      "https://user:pass@agentied.top",
      "https://agentied.top:22",
      "https://agentied.top:6379",
      "https://agentied.top:8080",
      "https://agentied.top:8443",
      "https://agentied.top/v1",
      "https://agentied.top//",
      "https://agentied.top?foo=bar",
      "https://agentied.top/?foo=bar",
      "https://agentied.top#frag",
      "https://agentied.top\nX-Injected: 1",
    ];
    for (const candidate of unsafe) {
      expect(isSafePublicHttpsOrigin(candidate), candidate).toBe(false);
    }

    expect(sanitizeRechargeChannelUrl("https://wzyp.cn/shop/2OOR7TDQ")).toBe("https://wzyp.cn/shop/2OOR7TDQ");
    expect(sanitizeRechargeChannelUrl("http://shop.example.com/buy")).toBe("http://shop.example.com/buy");
    expect(sanitizeRechargeChannelUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeRechargeChannelUrl("data:text/html,<script>1</script>")).toBeNull();
    expect(sanitizeRechargeChannelUrl("https://user:pass@shop.example.com")).toBeNull();
    expect(sanitizeRechargeChannelUrl("http://127.0.0.1:8080/pay")).toBeNull();
  });
});

describe("self-operated API console backend (/api/v1/self-api/*)", () => {
  beforeEach(() => {
    resetSelfApiCacheForTests();
    resetDirectProvidersCacheForTests();
    resetApiRateLimitForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET /providers returns allowlisted providers from D1 migration 0015 (excluding paused) with 60s cache", async () => {
    const { db, close } = await createSqliteDirectProvidersDb();
    try {
      const env = makeEnv(undefined, db);

      // Add a pilot partner and a paused partner via SQL
      await db
        .prepare(
          `INSERT INTO direct_providers (slug, name, domain, origin, base_url, adapter, is_self_operated, status, sort_order, quota_per_cny, recharge_channels_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          "partner-fast",
          "Partner Fast",
          "fast.partner.example",
          "https://fast.partner.example",
          "https://fast.partner.example/v1",
          "new-api-rc45",
          0,
          "pilot",
          10,
          1_000_000,
          JSON.stringify([
            {
              id: "card_shop",
              label: "合作卡密",
              summary: "快速发卡",
              url: "https://shop.partner.example/fast",
              badge: "合作渠道",
            },
          ]),
        )
        .run();

      await db
        .prepare(
          `INSERT INTO direct_providers (slug, name, domain, origin, base_url, adapter, is_self_operated, status, sort_order, quota_per_cny)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          "paused-shop",
          "Paused Shop",
          "paused.partner.example",
          "https://paused.partner.example",
          "https://paused.partner.example/v1",
          "one-api",
          0,
          "paused",
          2,
          500_000,
        )
        .run();

      const res = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/providers`, {
          headers: { "User-Agent": BROWSER_UA },
        }),
        env,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=60");
      const body = (await res.json()) as {
        ok: boolean;
        defaultProvider: string;
        providers: Array<Record<string, unknown>>;
      };
      expect(body.ok).toBe(true);
      expect(body.defaultProvider).toBe("agentied");
      expect(body.providers.map((p) => p.slug)).toEqual(["agentied", "partner-fast"]);
      expect(body.providers[0]).toMatchObject({
        slug: "agentied",
        name: "Agentied API",
        isSelfOperated: true,
        adapter: "new-api-rc45",
        quotaPerCny: 500_000,
        qqGroup: "1094119774",
      });
      expect(Array.isArray(body.providers[0]?.rechargeChannels)).toBe(true);
      expect(body.providers[0]?.rechargeChannels).toHaveLength(4);
      // Internal notes must not be exposed publicly
      expect(body.providers[0]).not.toHaveProperty("notes");
    } finally {
      close();
    }
  });

  it("GET /live-status fetches live status+pricing, returns Turnstile site key & rechargeChannels, filters private groups, caches 60s, blocks scraper UAs", async () => {
    const env = makeEnv();
    const models = Array.from({ length: 151 }, (_, i) => ({ model_name: `model-${i + 1}` }));

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/status`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              system_name: "Agentied API",
              version: "v1.0.0-rc.45",
              register_enabled: true,
              email_verification: true,
              turnstile_check: true,
              turnstile_site_key: "0x4AAAAAAGeLmJPPsI7hDMyz",
              password_login_enabled: true,
              password_login_encryption_enabled: false,
              announcements: [
                {
                  id: 2026122201,
                  publishDate: "2026-12-22T14:40:00+08:00",
                  type: "success",
                  content: "模型上新公告",
                  extra: "QQ群 1094119774",
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${SELF_ORIGIN}/api/pricing`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: models,
            group_ratio: {
              default: 1,
              "DS 0.08倍率": 1,
              "自用高级订阅": 0.5,
              "gptweek-seat10": 1,
              "p-a1b2-private": 1,
              "internal-ops": 1,
              AdminOnly: 1,
            },
            usable_group: {
              default: "通用兜底 · 标准按量",
              "DS 0.08倍率": "DeepSeek · 满血 0.08倍率",
              "自用高级订阅": "内部自用",
              "gptweek-seat10": "周卡私享",
              "p-a1b2-private": "私有槽位",
              "internal-ops": "运维组",
              AdminOnly: "管理组",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected upstream URL: ${url}`);
    });

    // Bot UA is blocked cleanly with 403
    const botRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, {
        headers: { "User-Agent": "python-requests/2.31.0" },
      }),
      env,
    );
    expect(botRes.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Unknown provider returns 404 with zero upstream requests (SSRF allowlist)
    const unknownRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status?provider=evil.test`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(unknownRes.status).toBe(404);
    expect(await unknownRes.json()).toEqual({
      ok: false,
      error: "provider_not_found",
      message: "未找到该直连供应商渠道",
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Real browser gets full live status + filtered publicGroups + Turnstile site key + rechargeChannels
    const res1 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get("cache-control")).toBe("public, max-age=60");
    const body1 = (await res1.json()) as Record<string, unknown>;
    expect(body1).toMatchObject({
      ok: true,
      providerId: "agentied",
      providerName: "Agentied API",
      isSelfOperated: true,
      adapter: "new-api-rc45",
      origin: "https://agentied.top",
      baseUrl: "https://agentied.top/v1",
      systemName: "Agentied API",
      version: "v1.0.0-rc.45",
      modelCount: 151,
      shopUrl: "https://wzyp.cn/shop/2OOR7TDQ",
      qqGroup: "1094119774",
      registerUrl: "https://agentied.top/register",
      walletUrl: "https://agentied.top/wallet",
      registerEnabled: true,
      emailVerification: true,
      turnstileCheck: true,
      turnstileSiteKey: "0x4AAAAAAGeLmJPPsI7hDMyz",
      passwordLoginEnabled: true,
      passwordLoginEncryptionEnabled: false,
      quotaPerCny: 500000,
    });
    expect(body1.rechargeChannels).toHaveLength(4);
    expect(body1.publicGroups).toEqual([
      { name: "default", ratio: 1, description: "通用兜底 · 标准按量" },
      { name: "DS 0.08倍率", ratio: 1, description: "DeepSeek · 满血 0.08倍率" },
    ]);
    expect(body1.announcements).toEqual([
      {
        id: 2026122201,
        publishDate: "2026-12-22T14:40:00+08:00",
        type: "success",
        content: "模型上新公告",
        extra: "QQ群 1094119774",
      },
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Second request within 60s hits per-provider in-memory cache
    const res2 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(res2.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("GET /live-status degrades gracefully when one upstream endpoint fails", async () => {
    const env = makeEnv();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/status`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { system_name: "Agentied API", version: "v1.0.0-rc.45", register_enabled: true },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error("pricing timeout");
    });

    const res = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data).toMatchObject({
      ok: true,
      providerId: "agentied",
      systemName: "Agentied API",
      version: "v1.0.0-rc.45",
      modelCount: 0,
      publicGroups: [],
    });
  });

  it("New API rc.45 login (?turnstile=), Bearer auth forwarding, reactive+proactive auto-refresh, and POST /api/user/auth/logout", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { res, setCookie, cookiePair, accessToken, refreshCookie, sessionId, userId } =
      await loginRc45AndGetCookie(env, fetchSpy, {
        userId: 370,
        quota: 2_500_000,
        usedQuota: 123_456,
        turnstileToken: "cf-tok+with/chars=1",
      });

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(setCookie).toContain("rp_self_s=");
    expect(setCookie).toContain("Path=/api/v1/self-api");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Max-Age=604800");

    // NEVER leak accessToken, refreshCookie, sessionId, or password in HTTP response
    const rawText = await res.text();
    expect(rawText).not.toContain(accessToken);
    expect(rawText).not.toContain(refreshCookie);
    expect(rawText).not.toContain(sessionId);
    expect(rawText).not.toContain("super-secret-password");

    expect(JSON.parse(rawText)).toEqual({
      ok: true,
      authMode: "rc45_bearer",
      providerId: "agentied",
      user: {
        id: 370,
        username: "alice",
        displayName: "Alice Dev",
        group: "default",
        quota: 2_500_000,
        usedQuota: 123_456,
        quotaCny: 5,
        usedCny: 0.2469,
        requestCount: 42,
        affCode: "ALICE8",
      },
    });

    // Verify v2 KV store sealing
    expect(store.size).toBe(1);
    const [kvKey, kvEntry] = Array.from(store.entries())[0]!;
    expect(kvKey).toMatch(/^self_s:[0-9a-f]{64}$/);
    expect(kvEntry.options?.expirationTtl).toBe(7 * 86_400);
    const stored = JSON.parse(kvEntry.value) as { v: number; sessions: Record<string, Record<string, unknown>> };
    expect(stored.v).toBe(2);
    expect(stored.sessions.agentied).toMatchObject({
      authMode: "rc45_bearer",
      providerId: "agentied",
      userId: 370,
      username: "alice",
      accessToken,
      refreshCookie,
      sessionId,
    });

    // 1. Authenticated GET /account sends Authorization: Bearer (NOT Cookie) + New-Api-User
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Authorization).toBe(`Bearer ${accessToken}`);
      expect(hdrs["New-Api-User"]).toBe(String(userId));
      expect(hdrs.Cookie).toBeUndefined();

      if (url === `${SELF_ORIGIN}/api/user/self`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: userId,
              username: "alice",
              display_name: "Alice Dev",
              group: "default",
              quota: 3_000_000,
              used_quota: 500_000,
              request_count: 88,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${SELF_ORIGIN}/api/user/self/groups`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { default: { desc: "通用分组", ratio: 1 } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const accRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(accRes.status).toBe(200);
    expect(await accRes.json()).toMatchObject({
      ok: true,
      providerId: "agentied",
      authMode: "rc45_bearer",
      authenticated: true,
      user: { id: userId, quotaCny: 6, usedCny: 1 },
      groups: [{ name: "default", ratio: 1, desc: "通用分组" }],
    });

    // 2. Reactive auto-refresh on 401 AUTH_TOKEN_EXPIRED: calls POST /api/user/auth/refresh + retries ONCE
    const rotatedAccess = "eyJhbGciOiJIUzI1NiJ9.RC45_ROTATED_ACCESS_222.sig";
    const rotatedRefresh = "new_api_refresh=RC45_ROTATED_REFRESH_888";
    const rotatedSid = "sid_rc45_rotated_2";
    let tokensAttempt = 0;

    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;

      if (url === `${SELF_ORIGIN}/api/token/?p=0&size=50`) {
        tokensAttempt += 1;
        if (tokensAttempt === 1) {
          expect(hdrs.Authorization).toBe(`Bearer ${accessToken}`);
          return new Response(
            JSON.stringify({ success: false, code: "AUTH_TOKEN_EXPIRED", message: "token expired" }),
            { status: 401, headers: { "Content-Type": "application/json" } },
          );
        }
        expect(hdrs.Authorization).toBe(`Bearer ${rotatedAccess}`);
        return new Response(
          JSON.stringify({
            success: true,
            data: { items: [{ id: 101, name: "rotated-key", key: "sk-abc1234567890", status: 1, group: "default", unlimited_quota: false, remain_quota: 500_000, used_quota: 0, expired_time: -1, created_time: 1797900000, accessed_time: 0 }] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url === `${SELF_ORIGIN}/api/user/auth/refresh` && init?.method === "POST") {
        expect(hdrs.Cookie).toBe(refreshCookie);
        expect(hdrs.Origin).toBe(SELF_ORIGIN);
        expect(hdrs.Referer).toBe(`${SELF_ORIGIN}/`);
        expect(hdrs["X-Auth-Session"]).toBe(sessionId);
        return new Response(
          JSON.stringify({
            success: true,
            message: "",
            data: {
              access_token: rotatedAccess,
              token_type: "Bearer",
              access_expires_at: Math.floor(Date.now() / 1000) + 30, // expiring soon -> triggers proactive refresh next!
              session: { sid: rotatedSid },
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Set-Cookie": `${rotatedRefresh}; Path=/api/user/auth; HttpOnly; Secure`,
            },
          },
        );
      }

      throw new Error(`Unexpected URL: ${url}`);
    });

    const tokensRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(tokensRes.status).toBe(200);
    expect(tokensAttempt).toBe(2);
    const tokensJson = (await tokensRes.json()) as { ok: boolean; tokens: Array<{ name: string }> };
    expect(tokensJson.ok).toBe(true);
    expect(tokensJson.tokens[0]?.name).toBe("rotated-key");

    // Verify KV was updated with rotated credentials
    const storedAfterReactive = JSON.parse(store.get(kvKey)!.value) as {
      sessions: { agentied: { accessToken: string; refreshCookie: string; sessionId: string } };
    };
    expect(storedAfterReactive.sessions.agentied).toMatchObject({
      accessToken: rotatedAccess,
      refreshCookie: rotatedRefresh,
      sessionId: rotatedSid,
    });

    // 3. Proactive refresh when accessExpiresAt <= now + 60 on parallel GET /account -> ONLY ONE refresh call!
    const rotatedAccess3 = "eyJhbGciOiJIUzI1NiJ9.RC45_PROACTIVE_ACCESS_333.sig";
    const rotatedRefresh3 = "new_api_refresh=RC45_PROACTIVE_REFRESH_777";
    let proactiveRefreshCount = 0;

    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;

      if (url === `${SELF_ORIGIN}/api/user/auth/refresh` && init?.method === "POST") {
        proactiveRefreshCount += 1;
        expect(hdrs.Cookie).toBe(rotatedRefresh);
        expect(hdrs["X-Auth-Session"]).toBe(rotatedSid);
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              access_token: rotatedAccess3,
              access_expires_at: Math.floor(Date.now() / 1000) + 1800,
              session: { sid: rotatedSid },
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Set-Cookie": `${rotatedRefresh3}; Path=/api/user/auth; HttpOnly`,
            },
          },
        );
      }
      if (url === `${SELF_ORIGIN}/api/user/self`) {
        expect(hdrs.Authorization).toBe(`Bearer ${rotatedAccess3}`);
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: userId, username: "alice", display_name: "Alice Dev", group: "default", quota: 2_500_000, used_quota: 0, request_count: 90 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${SELF_ORIGIN}/api/user/self/groups`) {
        expect(hdrs.Authorization).toBe(`Bearer ${rotatedAccess3}`);
        return new Response(JSON.stringify({ success: true, data: {} }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const proactiveAccRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(proactiveAccRes.status).toBe(200);
    expect(proactiveRefreshCount).toBe(1);

    // 4. POST /logout sends POST /api/user/auth/logout with Bearer, Cookie, Origin, X-Auth-Session
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${SELF_ORIGIN}/api/user/auth/logout`);
      expect(init?.method).toBe("POST");
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Authorization).toBe(`Bearer ${rotatedAccess3}`);
      expect(hdrs.Cookie).toBe(rotatedRefresh3);
      expect(hdrs.Origin).toBe(SELF_ORIGIN);
      expect(hdrs["X-Auth-Session"]).toBe(rotatedSid);
      return new Response(JSON.stringify({ success: true, message: "" }), { status: 200 });
    });

    const logoutRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
      }),
      env,
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await logoutRes.json()).toEqual({ ok: true, providerId: "agentied" });
    expect(store.size).toBe(0);
  });

  it("handles Turnstile required (400), 2FA/verification challenges (403), and PAT scope denied (403 without clearing session)", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1. Upstream "Turnstile token is empty" -> 400 turnstile_required
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, message: "Turnstile token is empty" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const turnstileRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ username: "alice", password: "pw" }),
      }),
      env,
    );
    expect(turnstileRes.status).toBe(400);
    expect(await turnstileRes.json()).toEqual({
      ok: false,
      error: "turnstile_required",
      message: "请先完成人机安全验证后再登录",
    });

    // 2. Upstream 2FA / verification challenges (all 3 field variants) -> 403 two_factor_required
    for (const challengeData of [
      { verification_required: true, flow_token: "ft_1" },
      { require_verification: true, flow_token: "ft_2" },
      { require_2fa: true },
    ]) {
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, message: "", data: challengeData }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      const tfaRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
          method: "POST",
          headers: sameOriginHeaders(),
          body: JSON.stringify({ username: "alice", password: "pw", turnstileToken: "ok-tok" }),
        }),
        env,
      );
      expect(tfaRes.status).toBe(403);
      expect(await tfaRes.json()).toEqual({
        ok: false,
        error: "two_factor_required",
        message: "该账号已开启二步验证，请切换「访问令牌直连」或前往独立站登录",
      });
    }

    // 3. PAT login + upstream ACCESS_TOKEN_SCOPE_DENIED on POST /tokens -> 403 friendly Chinese message + session kept!
    const pat = "pat_secret_readonly_token_12345678";
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { id: 808, username: "pat_user", display_name: "PAT User", group: "default", quota: 500_000, used_quota: 0, request_count: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const patLoginRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ accessToken: pat }),
      }),
      env,
    );
    expect(patLoginRes.status).toBe(200);
    const patCookie = extractCookiePair(patLoginRes.headers.get("set-cookie"), "rp_self_s");
    expect(store.size).toBe(1);

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          code: "ACCESS_TOKEN_SCOPE_DENIED",
          message: "The access token lacks the required permission: api_key:write",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );
    const scopeRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: patCookie }),
        body: JSON.stringify({ name: "blocked-by-scope" }),
      }),
      env,
    );
    expect(scopeRes.status).toBe(403);
    expect(await scopeRes.json()).toEqual({
      ok: false,
      error: "access_token_scope_denied",
      message: "当前访问令牌缺少「创建/管理 API Key」权限（api_key:write），请在目标站勾选对应权限或改用账号密码登录",
    });
    // Session MUST still exist (403 scope denial != expired session)
    expect(store.size).toBe(1);
  });

  it("POST /login-token validates PAT, never echoes secret, and POST /logout does NOT call upstream logout", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    // Malformed PAT rejected with 400 before calling upstream
    const badFormatRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ accessToken: "short" }),
      }),
      env,
    );
    expect(badFormatRes.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Invalid upstream PAT -> 401 invalid_access_token
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, code: "AUTH_UNAUTHORIZED", message: "invalid token" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const unauthPat = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ accessToken: "invalid_pat_token_value_12345" }),
      }),
      env,
    );
    expect(unauthPat.status).toBe(401);
    expect(await unauthPat.json()).toEqual({
      ok: false,
      error: "invalid_access_token",
      message: "访问令牌无效、已过期或缺少基础读取权限",
    });

    // Valid PAT with explicit userId forwards Bearer + New-Api-User, never echoes PAT
    const secretPat = "pat_live_VERY_SECRET_DO_NOT_ECHO_999";
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${SELF_ORIGIN}/api/user/self`);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Authorization).toBe(`Bearer ${secretPat}`);
      expect(hdrs["New-Api-User"]).toBe("512");
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            id: 512,
            username: "pat_alice",
            display_name: "PAT Alice",
            group: "default",
            quota: 1_500_000,
            used_quota: 250_000,
            request_count: 17,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const okRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ accessToken: secretPat, userId: 512 }),
      }),
      env,
    );
    expect(okRes.status).toBe(200);
    const okText = await okRes.text();
    expect(okText).not.toContain(secretPat);
    expect(JSON.parse(okText)).toEqual({
      ok: true,
      authMode: "pat",
      providerId: "agentied",
      user: {
        id: 512,
        username: "pat_alice",
        displayName: "PAT Alice",
        group: "default",
        quota: 1_500_000,
        usedQuota: 250_000,
        quotaCny: 3,
        usedCny: 0.5,
        requestCount: 17,
      },
    });
    const cookiePair = extractCookiePair(okRes.headers.get("set-cookie"), "rp_self_s");
    expect(store.size).toBe(1);

    // Logout on PAT deletes KV session WITHOUT making any upstream fetch!
    fetchSpy.mockClear();
    const logoutRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
      }),
      env,
    );
    expect(logoutRes.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(store.size).toBe(0);

    const allLogs = logSpy.mock.calls.flat().map(String).join("\n");
    expect(allLogs).not.toContain(secretPat);
  });

  it("isolates multi-provider sessions under one cookie, applies per-provider quotaPerCny, and blocks unknown/paused providers", async () => {
    const { db, close } = await createSqliteDirectProvidersDb();
    try {
      const { kv, store } = makeKv();
      const env = makeEnv(kv, db);
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      // Insert partner-b (1,000,000 quota per CNY) and paused-c
      await db
        .prepare(
          `INSERT INTO direct_providers (slug, name, domain, origin, base_url, adapter, is_self_operated, status, sort_order, quota_per_cny)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind("partner-b", "Partner B", "api.partner-b.example", "https://api.partner-b.example", "https://api.partner-b.example/v1", "new-api-rc45", 0, "active", 20, 1_000_000)
        .run();
      await db
        .prepare(
          `INSERT INTO direct_providers (slug, name, domain, origin, base_url, adapter, is_self_operated, status, sort_order, quota_per_cny)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind("paused-c", "Paused C", "paused.example", "https://paused.example", "https://paused.example/v1", "new-api-rc45", 0, "paused", 30, 500_000)
        .run();

      // 1. Login to agentied (rc.45)
      const first = await loginRc45AndGetCookie(env, fetchSpy, {
        provider: "agentied",
        origin: SELF_ORIGIN,
        userId: 10,
        accessToken: "jwt_agentied_111",
      });
      expect(first.res.status).toBe(200);

      // 2. Also login to partner-b via PAT using the existing cookie
      fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL) => {
        expect(String(input)).toBe("https://api.partner-b.example/api/user/self");
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: 20, username: "bob_b", display_name: "Bob B", group: "pro", quota: 5_000_000, used_quota: 1_000_000, request_count: 5 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });
      const secondRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: first.cookiePair }),
          body: JSON.stringify({ provider: "partner-b", accessToken: "pat_partner_b_secret_888" }),
        }),
        env,
      );
      expect(secondRes.status).toBe(200);
      const secondJson = (await secondRes.json()) as { ok: boolean; providerId: string; user: { quotaCny: number; usedCny: number } };
      // quotaPerCny = 1,000,000 => 5,000,000 = 5 CNY, 1,000,000 = 1 CNY
      expect(secondJson.providerId).toBe("partner-b");
      expect(secondJson.user.quotaCny).toBe(5);
      expect(secondJson.user.usedCny).toBe(1);

      const rotatedCookie = extractCookiePair(secondRes.headers.get("set-cookie"), "rp_self_s");
      expect(rotatedCookie).not.toBe(first.cookiePair); // session token rotated on login!
      expect(store.size).toBe(1); // old KV key cleaned up

      // 3. Creating a ¥15 token on partner-b uses quotaPerCny=1_000_000 -> remain_quota=15_000_000
      fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        expect(hdrs.Authorization).toBe("Bearer pat_partner_b_secret_888");
        if (url === "https://api.partner-b.example/api/token/" && init?.method === "POST") {
          expect(JSON.parse(String(init.body))).toMatchObject({
            name: "partner-key",
            remain_quota: 15_000_000,
          });
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (url === "https://api.partner-b.example/api/token/?p=0&size=50") {
          return new Response(
            JSON.stringify({
              success: true,
              data: [{ id: 301, name: "partner-key", key: "sk-pbkey1234567890", status: 1, group: "pro", unlimited_quota: false, remain_quota: 15_000_000, used_quota: 0, expired_time: -1, created_time: 1798000000, accessed_time: 0 }],
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const createPartnerToken = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: rotatedCookie }),
          body: JSON.stringify({ provider: "partner-b", name: "partner-key", remainCny: 15 }),
        }),
        env,
      );
      expect(createPartnerToken.status).toBe(200);
      expect(await createPartnerToken.json()).toMatchObject({
        ok: true,
        providerId: "partner-b",
        createdToken: { id: 301, remainQuota: 15_000_000, remainCny: 15 },
      });

      // 4. Logging out of partner-b keeps agentied session alive!
      fetchSpy.mockClear();
      const logoutB = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: rotatedCookie }),
          body: JSON.stringify({ provider: "partner-b" }),
        }),
        env,
      );
      expect(logoutB.status).toBe(200);
      expect(logoutB.headers.get("set-cookie")).toBeNull(); // cookie preserved for agentied!
      expect(store.size).toBe(1);

      // Verify partner-b is now logged out, while agentied is still authenticated!
      const checkB = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/account?provider=partner-b`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: rotatedCookie },
        }),
        env,
      );
      expect(await checkB.json()).toMatchObject({ ok: true, providerId: "partner-b", authenticated: false });

      fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        expect(hdrs.Authorization).toBe("Bearer jwt_agentied_111");
        if (url === `${SELF_ORIGIN}/api/user/self`) {
          return new Response(
            JSON.stringify({ success: true, data: { id: 10, username: "alice", display_name: "Alice", group: "default", quota: 500_000, used_quota: 0, request_count: 1 } }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      });
      const checkAgentied = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/account?provider=agentied`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: rotatedCookie },
        }),
        env,
      );
      expect(await checkAgentied.json()).toMatchObject({ ok: true, providerId: "agentied", authenticated: true, user: { id: 10 } });

      // 5. Failed refresh on agentied clears ONLY agentied and keeps partner-b intact when both are logged in
      fetchSpy.mockImplementationOnce(async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { id: 20, username: "bob_b", display_name: "Bob B", group: "pro", quota: 5_000_000, used_quota: 0, request_count: 5 },
          }),
          { status: 200 },
        ),
      );
      const reloginB = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: rotatedCookie }),
          body: JSON.stringify({ provider: "partner-b", accessToken: "pat_partner_b_secret_999" }),
        }),
        env,
      );
      expect(reloginB.status).toBe(200);
      const dualCookie = extractCookiePair(reloginB.headers.get("set-cookie"), "rp_self_s");

      // Agentied returns 401 and refresh also returns 401 -> agentied expires, partner-b stays intact!
      fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === `${SELF_ORIGIN}/api/user/self` || url === `${SELF_ORIGIN}/api/user/self/groups`) {
          return new Response(JSON.stringify({ success: false, code: "AUTH_TOKEN_EXPIRED" }), { status: 401 });
        }
        if (url === `${SELF_ORIGIN}/api/user/auth/refresh`) {
          return new Response(JSON.stringify({ success: false, code: "AUTH_SESSION_REVOKED" }), { status: 401 });
        }
        if (url === "https://api.partner-b.example/api/user/self") {
          return new Response(
            JSON.stringify({
              success: true,
              data: { id: 20, username: "bob_b", display_name: "Bob B", group: "pro", quota: 5_000_000, used_quota: 0, request_count: 5 },
            }),
            { status: 200 },
          );
        }
        if (url === "https://api.partner-b.example/api/user/self/groups") {
          return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const expiredAgentied = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/account?provider=agentied`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: dualCookie },
        }),
        env,
      );
      expect(expiredAgentied.status).toBe(200);
      expect(expiredAgentied.headers.get("set-cookie")).toBeNull(); // partner-b still alive!
      expect(await expiredAgentied.json()).toEqual({
        ok: true,
        providerId: "agentied",
        authenticated: false,
        user: null,
        groups: [],
        sessionExpired: true,
      });

      const partnerStillAuthed = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/account?provider=partner-b`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: dualCookie },
        }),
        env,
      );
      expect(await partnerStillAuthed.json()).toMatchObject({
        ok: true,
        providerId: "partner-b",
        authenticated: true,
        user: { id: 20 },
      });

      // 6. Unknown & paused providers return 404 provider_not_found with zero upstream fetch
      fetchSpy.mockClear();
      for (const badProvider of ["evil.test", "https://127.0.0.1", "paused-c"]) {
        const r = await app.fetch(
          new Request(`${SITE_ORIGIN}/api/v1/self-api/account?provider=${encodeURIComponent(badProvider)}`, {
            headers: { "User-Agent": BROWSER_UA, Cookie: dualCookie },
          }),
          env,
        );
        expect(r.status, badProvider).toBe(404);
        expect(await r.json()).toMatchObject({ ok: false, error: "provider_not_found" });
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });

  it("supports legacy cookie-mode login, legacy v1 flat KV session migration-free reads, and GET /api/user/logout", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1. Pre-seed a legacy v1 flat KV record and verify GET /account reads it seamlessly!
    const rawLegacyToken = "a".repeat(64);
    const legacyHash = await sha256Hex(rawLegacyToken);
    store.set(`self_s:${legacyHash}`, {
      value: JSON.stringify({
        userId: 77,
        upstreamCookie: "session=LEGACY_V1_COOKIE_XYZ",
        username: "legacy_user",
        createdAt: "2026-12-20T00:00:00.000Z",
      }),
    });

    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Cookie).toBe("session=LEGACY_V1_COOKIE_XYZ");
      expect(hdrs["New-Api-User"]).toBe("77");
      if (String(input) === `${SELF_ORIGIN}/api/user/self`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: 77, username: "legacy_user", display_name: "Legacy", group: "default", quota: 1_000_000, used_quota: 0, request_count: 3 },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    });

    const v1AccRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: `rp_self_s=${rawLegacyToken}` },
      }),
      env,
    );
    expect(v1AccRes.status).toBe(200);
    expect(await v1AccRes.json()).toMatchObject({
      ok: true,
      providerId: "agentied",
      authMode: "cookie",
      authenticated: true,
      user: { id: 77, quotaCny: 2 },
    });

    // 2. Legacy cookie login + GET /api/user/logout + local http dev cookie omits Secure
    fetchSpy.mockReset();
    const { res, cookiePair, upstreamCookie } = await loginLegacyCookieAndGetCookie(env, fetchSpy, {
      userId: 370,
      quota: 2_500_000,
      usedQuota: 123_456,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, authMode: "cookie", providerId: "agentied" });

    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${SELF_ORIGIN}/api/user/logout`);
      expect(init?.method).toBe("GET");
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Cookie).toBe(upstreamCookie);
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const logoutRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
      }),
      env,
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");

    // Local http://127.0.0.1 dev login omits Secure attribute
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { id: 12, username: "dev", display_name: "Dev", group: "default", quota: 500_000, used_quota: 0, request_count: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json", "Set-Cookie": "session=dev_sess; Path=/" } },
      ),
    );
    const localRes = await app.fetch(
      new Request("http://127.0.0.1:8788/api/v1/self-api/login", {
        method: "POST",
        headers: sameOriginHeaders({ Origin: "http://127.0.0.1:8788" }),
        body: JSON.stringify({ username: "dev", password: "pw" }),
      }),
      env,
    );
    expect(localRes.status).toBe(200);
    const localCookie = localRes.headers.get("set-cookie") ?? "";
    expect(localCookie).toContain("HttpOnly");
    expect(localCookie).not.toContain("; Secure");
  });

  it("POST /login returns 503 session_store_unavailable when AUTH_KV is missing and 401 on upstream failure", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const noKvRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ username: "alice", password: "pw" }),
      }),
      makeEnv(undefined),
    );
    expect(noKvRes.status).toBe(503);
    expect(noKvRes.headers.get("cache-control")).toBe("no-store");
    expect(await noKvRes.json()).toMatchObject({ ok: false, error: "session_store_unavailable" });
    expect(fetchSpy).not.toHaveBeenCalled();

    const { kv } = makeKv();
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, message: "用户名或密码错误" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const failRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ username: "alice", password: "wrong" }),
      }),
      makeEnv(kv),
    );
    expect(failRes.status).toBe(401);
    expect(failRes.headers.get("cache-control")).toBe("no-store");
    expect(await failRes.json()).toMatchObject({
      ok: false,
      error: "login_failed",
      message: "用户名或密码错误",
    });
  });

  it("rejects cross-site CSRF requests on all POST / PUT / DELETE endpoints (including /login-token) with 403", async () => {
    const { kv } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const endpoints: Array<{ method: string; path: string; body?: string }> = [
      { method: "POST", path: "/api/v1/self-api/login", body: JSON.stringify({ username: "a", password: "b" }) },
      { method: "POST", path: "/api/v1/self-api/login-token", body: JSON.stringify({ accessToken: "pat_12345678" }) },
      { method: "POST", path: "/api/v1/self-api/logout" },
      { method: "POST", path: "/api/v1/self-api/topup/redeem", body: JSON.stringify({ key: "ABCD-1234" }) },
      { method: "POST", path: "/api/v1/self-api/tokens", body: JSON.stringify({ name: "my-key" }) },
      { method: "PUT", path: "/api/v1/self-api/tokens/7/status", body: JSON.stringify({ status: 2 }) },
      { method: "DELETE", path: "/api/v1/self-api/tokens/7" },
    ];

    const attackHeaderSets: Array<Record<string, string>> = [
      { "User-Agent": BROWSER_UA, Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json" },
      { "User-Agent": BROWSER_UA, "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json" },
      { "User-Agent": BROWSER_UA, Origin: "https://evil.example", "Content-Type": "application/json" },
      { "User-Agent": BROWSER_UA, "Content-Type": "application/json" },
    ];

    for (const ep of endpoints) {
      for (const headers of attackHeaderSets) {
        const res = await app.fetch(
          new Request(`${SITE_ORIGIN}${ep.path}`, {
            method: ep.method,
            headers,
            body: ep.body,
          }),
          env,
        );
        expect(res.status, `${ep.method} ${ep.path}`).toBe(403);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(await res.json()).toMatchObject({ ok: false, error: "csrf_rejected" });
      }
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("POST /topup/redeem credits RMB via Bearer auth and returns refreshed user balance", async () => {
    const { kv } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const unauthRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/topup/redeem`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ key: "REDEEM-2026-TEST" }),
      }),
      env,
    );
    expect(unauthRes.status).toBe(401);

    const { cookiePair, accessToken, userId } = await loginRc45AndGetCookie(env, fetchSpy, {
      quota: 500_000,
    });

    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Authorization).toBe(`Bearer ${accessToken}`);
      expect(hdrs["New-Api-User"]).toBe(String(userId));

      if (url === `${SELF_ORIGIN}/api/user/topup`) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ key: "REDEEM-2026-TEST" });
        return new Response(
          JSON.stringify({ success: true, message: "", data: 5_000_000 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${SELF_ORIGIN}/api/user/self`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: userId,
              username: "alice",
              display_name: "Alice Dev",
              group: "default",
              quota: 5_500_000,
              used_quota: 750_000,
              request_count: 42,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const redeemRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/topup/redeem`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
        body: JSON.stringify({ key: "  REDEEM-2026-TEST  " }),
      }),
      env,
    );
    expect(redeemRes.status).toBe(200);
    expect(await redeemRes.json()).toEqual({
      ok: true,
      providerId: "agentied",
      creditedQuota: 5_000_000,
      creditedCny: 10,
      balanceRefreshed: true,
      user: {
        id: userId,
        username: "alice",
        displayName: "Alice Dev",
        group: "default",
        quota: 5_500_000,
        usedQuota: 750_000,
        quotaCny: 11,
        usedCny: 1.5,
        requestCount: 42,
      },
    });

    // If /api/user/self fails after topup succeeds, return user: null + balanceRefreshed: false
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === `${SELF_ORIGIN}/api/user/topup`) {
        return new Response(JSON.stringify({ success: true, data: 2_500_000 }), { status: 200 });
      }
      return new Response("upstream timeout", { status: 504 });
    });
    const partialRedeem = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/topup/redeem`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
        body: JSON.stringify({ key: "REDEEM-2026-PARTIAL" }),
      }),
      env,
    );
    expect(partialRedeem.status).toBe(200);
    expect(await partialRedeem.json()).toEqual({
      ok: true,
      providerId: "agentied",
      creditedQuota: 2_500_000,
      creditedCny: 5,
      balanceRefreshed: false,
      user: null,
    });
  });

  it("tokens GET / POST create (with sk- normalization & rc.45 hydration) / PUT status / DELETE work via Bearer auth", async () => {
    const { kv } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { cookiePair, accessToken, userId } = await loginRc45AndGetCookie(env, fetchSpy);

    // 1. GET /tokens
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${SELF_ORIGIN}/api/token/?p=0&size=50`);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Authorization).toBe(`Bearer ${accessToken}`);
      expect(hdrs["New-Api-User"]).toBe(String(userId));
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            page: 0,
            page_size: 50,
            total: 2,
            items: [
              {
                id: 101,
                name: "prod-key",
                key: "rawAlphaNumericKey1234567890",
                status: 1,
                group: "DS 0.08倍率",
                unlimited_quota: false,
                remain_quota: 1_500_000,
                used_quota: 500_000,
                expired_time: -1,
                created_time: 1797900000,
                accessed_time: 1797901234,
              },
              {
                id: 102,
                name: "already-prefixed",
                key: "sk-alreadyPrefixed99998888",
                status: 2,
                group: "default",
                unlimited_quota: true,
                remain_quota: 0,
                used_quota: 250_000,
                expired_time: 1800000000,
                created_time: 1797800000,
                accessed_time: 0,
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const listRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("no-store");
    expect(await listRes.json()).toEqual({
      ok: true,
      providerId: "agentied",
      tokens: [
        {
          id: 101,
          name: "prod-key",
          key: "sk-rawAlphaNumericKey1234567890",
          maskedKey: "sk-rawA...7890",
          status: 1,
          group: "DS 0.08倍率",
          unlimitedQuota: false,
          remainQuota: 1_500_000,
          remainCny: 3,
          usedQuota: 500_000,
          usedCny: 1,
          expiredTime: -1,
          createdTime: 1797900000,
          accessedTime: 1797901234,
        },
        {
          id: 102,
          name: "already-prefixed",
          key: "sk-alreadyPrefixed99998888",
          maskedKey: "sk-alre...8888",
          status: 2,
          group: "default",
          unlimitedQuota: true,
          remainQuota: 0,
          remainCny: 0,
          usedQuota: 250_000,
          usedCny: 0.5,
          expiredTime: 1800000000,
          createdTime: 1797800000,
          accessedTime: 0,
        },
      ],
    });

    // 2. POST /tokens + rc.45 batch key hydration via POST /api/token/batch/keys
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Authorization).toBe(`Bearer ${accessToken}`);
      if (url === `${SELF_ORIGIN}/api/token/` && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          name: "cursor-dev",
          group: "DS 0.08倍率",
          unlimited_quota: false,
          remain_quota: 7_500_000,
          expired_time: -1,
          model_limits_enabled: false,
          model_limits: "",
        });
        return new Response(JSON.stringify({ success: true, message: "" }), { status: 200 });
      }
      if (url === `${SELF_ORIGIN}/api/token/?p=0&size=50`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: 103,
                name: "cursor-dev",
                key: "ab12****ef99",
                status: 1,
                group: "DS 0.08倍率",
                unlimited_quota: false,
                remain_quota: 7_500_000,
                used_quota: 0,
                expired_time: -1,
                created_time: 1797950000,
                accessed_time: 0,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === `${SELF_ORIGIN}/api/token/batch/keys` && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ ids: [103] });
        return new Response(
          JSON.stringify({ success: true, data: { keys: { "103": "ab12FullRevealedSecretKeyef99" } } }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const createRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
        body: JSON.stringify({
          name: "cursor-dev",
          group: "DS 0.08倍率",
          unlimitedQuota: false,
          remainCny: 15,
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(200);
    expect(await createRes.json()).toMatchObject({
      ok: true,
      providerId: "agentied",
      createdToken: {
        id: 103,
        name: "cursor-dev",
        key: "sk-ab12FullRevealedSecretKeyef99",
        maskedKey: "sk-ab12...ef99",
        remainQuota: 7_500_000,
        remainCny: 15,
      },
    });

    // 3. PUT /tokens/:id/status
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${SELF_ORIGIN}/api/token/?status_only=true`);
      expect(init?.method).toBe("PUT");
      expect(JSON.parse(String(init?.body))).toEqual({ id: 103, status: 2 });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const toggleRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/103/status`, {
        method: "PUT",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
        body: JSON.stringify({ status: 2 }),
      }),
      env,
    );
    expect(toggleRes.status).toBe(200);
    expect(await toggleRes.json()).toEqual({ ok: true, providerId: "agentied", id: 103, status: 2 });

    // 4. DELETE /tokens/:id
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${SELF_ORIGIN}/api/token/103`);
      expect(init?.method).toBe("DELETE");
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const delRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/103`, {
        method: "DELETE",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, providerId: "agentied", id: 103 });

    // 5. Token name > 50 chars is rejected upfront (matching rc.45 controller/token.go limit)
    const tooLongRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
        body: JSON.stringify({ name: "x".repeat(51) }),
      }),
      env,
    );
    expect(tooLongRes.status).toBe(400);
    expect(await tooLongRes.json()).toMatchObject({ ok: false, error: "invalid_token_name" });
  });

  it("merges Set-Cookie by name on refresh so CDN/WAF __cf_bm or cleared entries never wipe new_api_refresh, and redacts new_api_refresh in errors", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { cookiePair, accessToken, refreshCookie } = await loginRc45AndGetCookie(env, fetchSpy, {
      refreshCookie: "new_api_refresh=PRESERVED_REFRESH_TOKEN_AAA",
      accessExpiresAt: Math.floor(Date.now() / 1000) + 900,
    });
    const [kvKey] = Array.from(store.keys());

    // 1. Upstream refresh returns ONLY Set-Cookie: __cf_bm=... plus a Max-Age=0 entry -> new_api_refresh MUST remain intact!
    let selfCalls = 0;
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/user/self`) {
        selfCalls += 1;
        if (selfCalls === 1) {
          expect(((init?.headers ?? {}) as Record<string, string>).Authorization).toBe(`Bearer ${accessToken}`);
          return new Response(JSON.stringify({ success: false, code: "AUTH_TOKEN_EXPIRED" }), { status: 401 });
        }
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: 370, username: "alice", display_name: "Alice", group: "default", quota: 500_000, used_quota: 0, request_count: 1 },
          }),
          { status: 200 },
        );
      }
      if (url === `${SELF_ORIGIN}/api/user/self/groups`) {
        return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      }
      if (url === `${SELF_ORIGIN}/api/user/auth/refresh` && init?.method === "POST") {
        expect(((init?.headers ?? {}) as Record<string, string>).Cookie).toBe(refreshCookie);
        const h = new Headers({ "Content-Type": "application/json" });
        h.append("Set-Cookie", "__cf_bm=WAF_COOKIE_VALUE_123; Path=/; HttpOnly; Secure");
        h.append("Set-Cookie", "new_api_refresh=; Path=/; Max-Age=0");
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              access_token: "jwt_after_waf_cookie_222",
              access_expires_at: Math.floor(Date.now() / 1000) + 900,
              session: { sid: "sid_rc45_abc123" },
            },
          }),
          { status: 200, headers: h },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const accRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(accRes.status).toBe(200);
    const stored = JSON.parse(store.get(kvKey!)!.value) as {
      sessions: { agentied: { refreshCookie: string; accessToken: string } };
    };
    expect(stored.sessions.agentied.accessToken).toBe("jwt_after_waf_cookie_222");
    expect(stored.sessions.agentied.refreshCookie).toBe(
      "new_api_refresh=PRESERVED_REFRESH_TOKEN_AAA; __cf_bm=WAF_COOKIE_VALUE_123",
    );

    // 2. Upstream error message containing new_api_refresh=... is redacted
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          message: "unexpected cookie new_api_refresh=LEAKED_SECRET_999 failed",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      ),
    );
    const errRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/topup/redeem`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
        body: JSON.stringify({ key: "TEST-CODE-1234" }),
      }),
      env,
    );
    expect(errRes.status).toBe(400);
    const errJson = (await errRes.json()) as { message: string };
    expect(errJson.message).not.toContain("LEAKED_SECRET_999");
    expect(errJson.message).toContain("new_api_refresh=***");
  });

  it("preserves rc.45 KV session on transient refresh errors (429 / 503 / timeout) and returns 503 upstream_refresh_busy", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { cookiePair } = await loginRc45AndGetCookie(env, fetchSpy, {
      accessExpiresAt: Math.floor(Date.now() / 1000) + 900,
    });
    expect(store.size).toBe(1);

    for (const transientMode of ["429", "503", "timeout"] as const) {
      fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === `${SELF_ORIGIN}/api/token/?p=0&size=50`) {
          return new Response(JSON.stringify({ success: false, code: "AUTH_TOKEN_EXPIRED" }), { status: 401 });
        }
        if (url === `${SELF_ORIGIN}/api/user/auth/refresh`) {
          if (transientMode === "429") {
            return new Response(JSON.stringify({ success: false, code: "AUTH_SESSION_ISSUANCE_LIMIT" }), { status: 429 });
          }
          if (transientMode === "503") {
            return new Response("upstream overloaded", { status: 503 });
          }
          throw new Error("AbortError: timeout");
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const res = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
        }),
        env,
      );
      expect(res.status, transientMode).toBe(503);
      expect(res.headers.get("set-cookie")).toBeNull(); // cookie MUST NOT be cleared!
      expect(await res.json()).toEqual({
        ok: false,
        error: "upstream_refresh_busy",
        message: "上游登录续期暂时繁忙，请稍后重试",
      });
      // Session MUST still be intact in KV
      expect(store.size).toBe(1);
    }

    // Proactive refresh on already-expired accessExpiresAt hitting 503 also preserves KV session
    const [kvKey, kvEntry] = Array.from(store.entries())[0]!;
    const rec = JSON.parse(kvEntry.value) as { v: 2; sessions: { agentied: { accessExpiresAt: number } } };
    rec.sessions.agentied.accessExpiresAt = Math.floor(Date.now() / 1000) - 30;
    store.set(kvKey, { ...kvEntry, value: JSON.stringify(rec) });

    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === `${SELF_ORIGIN}/api/user/auth/refresh`) {
        return new Response("gateway timeout", { status: 504 });
      }
      throw new Error(`Should not call ${String(input)} when proactive refresh failed transiently on expired JWT`);
    });

    const proactiveRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(proactiveRes.status).toBe(503);
    expect(proactiveRes.headers.get("set-cookie")).toBeNull();
    expect(store.size).toBe(1);
  });

  it("hydrates multiple masked keys via single POST /api/token/batch/keys and falls back to /api/token/:id/key only on 404/405/501", async () => {
    const { kv } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { cookiePair } = await loginRc45AndGetCookie(env, fetchSpy);

    const maskedListPayload = {
      success: true,
      data: {
        items: [
          { id: 201, name: "k1", key: "aa11****zz99", status: 1, group: "default", unlimited_quota: false, remain_quota: 500_000, used_quota: 0, expired_time: -1, created_time: 1797900000, accessed_time: 0 },
          { id: 202, name: "k2", key: "", status: 1, group: "default", unlimited_quota: false, remain_quota: 500_000, used_quota: 0, expired_time: -1, created_time: 1797900001, accessed_time: 0 },
          { id: 203, name: "k3-plain", key: "sk-alreadyVisibleKey9999", status: 1, group: "default", unlimited_quota: false, remain_quota: 500_000, used_quota: 0, expired_time: -1, created_time: 1797900002, accessed_time: 0 },
        ],
      },
    };

    // 1. Primary path: ONE POST /api/token/batch/keys reveals both masked keys (201, 202), skipping 203
    let batchCalls = 0;
    let singleCalls = 0;
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/token/?p=0&size=50`) {
        return new Response(JSON.stringify(maskedListPayload), { status: 200 });
      }
      if (url === `${SELF_ORIGIN}/api/token/batch/keys` && init?.method === "POST") {
        batchCalls += 1;
        expect(JSON.parse(String(init.body))).toEqual({ ids: [201, 202] });
        return new Response(
          JSON.stringify({
            success: true,
            data: { keys: { "201": "fullSecretKeyOne1111", "202": "sk-fullSecretKeyTwo2222" } },
          }),
          { status: 200 },
        );
      }
      if (/\/api\/token\/\d+\/key$/.test(url)) {
        singleCalls += 1;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const batchRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(batchRes.status).toBe(200);
    expect(batchCalls).toBe(1);
    expect(singleCalls).toBe(0);
    const batchBody = (await batchRes.json()) as { tokens: Array<{ id: number; key: string }> };
    expect(batchBody.tokens.map((t) => [t.id, t.key])).toEqual([
      [201, "sk-fullSecretKeyOne1111"],
      [202, "sk-fullSecretKeyTwo2222"],
      [203, "sk-alreadyVisibleKey9999"],
    ]);

    // 2. Fallback path: when /api/token/batch/keys returns 404 (older New API), falls back to per-token /key
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/token/?p=0&size=50`) {
        return new Response(JSON.stringify(maskedListPayload), { status: 200 });
      }
      if (url === `${SELF_ORIGIN}/api/token/batch/keys`) {
        return new Response("Not Found", { status: 404 });
      }
      if (url === `${SELF_ORIGIN}/api/token/201/key` && init?.method === "POST") {
        singleCalls += 1;
        return new Response(JSON.stringify({ success: true, data: { key: "legacyKeyOne1111" } }), { status: 200 });
      }
      if (url === `${SELF_ORIGIN}/api/token/202/key` && init?.method === "POST") {
        singleCalls += 1;
        return new Response(JSON.stringify({ success: true, data: { key: "legacyKeyTwo2222" } }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const fallbackRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(fallbackRes.status).toBe(200);
    expect(singleCalls).toBe(2);
    const fallbackBody = (await fallbackRes.json()) as { tokens: Array<{ id: number; key: string }> };
    expect(fallbackBody.tokens.map((t) => [t.id, t.key])).toEqual([
      [201, "sk-legacyKeyOne1111"],
      [202, "sk-legacyKeyTwo2222"],
      [203, "sk-alreadyVisibleKey9999"],
    ]);
  });

  it("extracts Set-Cookie via fallback header when getSetCookie is absent and never logs secrets", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      const res = new Response(
        JSON.stringify({
          success: true,
          data: {
            id: 501,
            username: "bob",
            display_name: "Bob",
            group: "default",
            quota: 500_000,
            used_quota: 0,
            request_count: 1,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
      Object.defineProperty(res, "headers", {
        value: {
          get: (k: string) =>
            k.toLowerCase() === "set-cookie"
              ? "session=FALLBACK_SECRET_COOKIE; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly, theme=dark; Path=/"
              : null,
        },
      });
      return res;
    });

    const loginRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ username: "bob", password: "TOP_SECRET_PASSWORD_XYZ" }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);
    const entry = Array.from(store.values())[0]!;
    const saved = JSON.parse(entry.value) as {
      v: number;
      sessions: { agentied: { upstreamCookie: string; userId: number; authMode: string } };
    };
    expect(saved.v).toBe(2);
    expect(saved.sessions.agentied.authMode).toBe("cookie");
    expect(saved.sessions.agentied.userId).toBe(501);
    expect(saved.sessions.agentied.upstreamCookie).toBe("session=FALLBACK_SECRET_COOKIE; theme=dark");

    const allLogs = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().map(String).join("\n");
    expect(allLogs).not.toContain("TOP_SECRET_PASSWORD_XYZ");
    expect(allLogs).not.toContain("FALLBACK_SECRET_COOKIE");
    expect(allLogs).not.toContain("rp_self_s=");
  });

  it("Admin /api/v1/admin/direct-providers CRUD enforces admin auth, strict SSRF checks, and protects agentied from deletion", async () => {
    const { db, close } = await createSqliteDirectProvidersDb();
    try {
      const env = makeEnv(undefined, db);
      const adminHeaders = {
        Authorization: `Bearer ${ADMIN_SECRET}`,
        "Content-Type": "application/json",
      };

      // 1. Unauthenticated access rejected with 401
      const unauth = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`), env);
      expect(unauth.status).toBe(401);

      // 2. POST rejects SSRF origins & javascript: recharge channel URLs
      for (const badPayload of [
        { slug: "bad-http", name: "Bad", origin: "http://example.com" },
        { slug: "bad-ip", name: "Bad", origin: "https://127.0.0.1" },
        { slug: "bad-ipv6", name: "Bad", origin: "https://[::1]" },
        { slug: "bad-local", name: "Bad", origin: "https://relay.internal" },
        { slug: "bad-path", name: "Bad", origin: "https://relay.example.com/v1" },
        { slug: "bad-port-ssh", name: "Bad", origin: "https://relay.example.com:22" },
        { slug: "bad-port-redis", name: "Bad", origin: "https://relay.example.com:6379" },
        { slug: "bad-cred", name: "Bad", origin: "https://u:p@relay.example.com" },
        {
          slug: "bad-ch-url",
          name: "Bad",
          origin: "https://relay.example.com",
          rechargeChannels: [{ id: "shop", label: "XSS", summary: "x", url: "javascript:alert(1)" }],
        },
      ]) {
        const res = await app.fetch(
          new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
            method: "POST",
            headers: adminHeaders,
            body: JSON.stringify(badPayload),
          }),
          env,
        );
        expect(res.status, badPayload.slug).toBe(400);
        expect(await res.json()).toMatchObject({ ok: false });
      }

      // 3. POST valid partner provider -> persists & shows up in admin list AND public /providers
      const createRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            slug: "partner-gamma",
            name: "Gamma Relay",
            origin: "https://gamma.relay.example",
            adapter: "new-api-rc45",
            status: "active",
            sortOrder: 5,
            quotaPerCny: 500_000,
            registerUrl: "https://gamma.relay.example/register",
            walletUrl: "https://gamma.relay.example/wallet",
            rechargeChannels: [
              {
                id: "card_shop",
                label: "Gamma 发卡铺",
                summary: "自动发货兑换码",
                url: "https://shop.gamma.example/buy",
                badge: "官方合作",
              },
            ],
            notes: "首批合作供应商",
          }),
        }),
        env,
      );
      expect(createRes.status).toBe(200);
      expect(await createRes.json()).toMatchObject({
        ok: true,
        provider: {
          slug: "partner-gamma",
          origin: "https://gamma.relay.example",
          baseUrl: "https://gamma.relay.example/v1",
          rechargeChannels: [
            {
              id: "card_shop",
              kind: "custom",
              label: "Gamma 发卡铺",
            },
          ],
        },
      });

      // Public /providers reflects new provider immediately (cache invalidated)
      const pubRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/providers`, {
          headers: { "User-Agent": BROWSER_UA },
        }),
        env,
      );
      const pubBody = (await pubRes.json()) as { providers: Array<{ slug: string }> };
      expect(pubBody.providers.map((p) => p.slug)).toEqual(["agentied", "partner-gamma"]);

      // Update partner-gamma to paused -> still returned by admin GET, hidden from public /providers
      const pauseRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            slug: "partner-gamma",
            name: "Gamma Relay",
            origin: "https://gamma.relay.example",
            status: "paused",
          }),
        }),
        env,
      );
      expect(pauseRes.status).toBe(200);

      const adminListRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, { headers: adminHeaders }),
        env,
      );
      expect(adminListRes.status).toBe(200);
      const adminList = (await adminListRes.json()) as { providers: Array<{ slug: string; status: string }> };
      expect(adminList.providers.find((p) => p.slug === "partner-gamma")?.status).toBe("paused");

      const pubAfterPause = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/providers`, {
          headers: { "User-Agent": BROWSER_UA },
        }),
        env,
      );
      const pubAfterPauseBody = (await pubAfterPause.json()) as { providers: Array<{ slug: string }> };
      expect(pubAfterPauseBody.providers.map((p) => p.slug)).toEqual(["agentied"]);

      // 4. DELETE refuses deleting default `agentied` with 400
      const delAgentied = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/agentied`, {
          method: "DELETE",
          headers: adminHeaders,
        }),
        env,
      );
      expect(delAgentied.status).toBe(400);
      expect(await delAgentied.json()).toMatchObject({ ok: false, error: "cannot_delete_default_provider" });

      // 5. DELETE removes partner-gamma cleanly
      const delPartner = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/partner-gamma`, {
          method: "DELETE",
          headers: adminHeaders,
        }),
        env,
      );
      expect(delPartner.status).toBe(200);
      expect(await delPartner.json()).toEqual({ ok: true, slug: "partner-gamma", deleted: true });
    } finally {
      close();
    }
  });
});
