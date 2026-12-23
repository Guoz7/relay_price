import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import {
  isSafePublicHttpsOrigin,
  resetDirectProvidersCacheForTests,
  sanitizeRechargeChannelUrl,
} from "../lib/direct-providers.js";
import { resetApiRateLimitForTests } from "../lib/shield.js";
import {
  SELF_ORIGIN,
  getProviderSessionCookieName,
  resetSelfApiCacheForTests,
} from "../routes/self-api.js";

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

function makeFailingDb(errMessage: string): D1Database {
  return {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          throw new Error(errMessage);
        },
        async all() {
          throw new Error(errMessage);
        },
        async run() {
          throw new Error(errMessage);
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
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?:^|,\\s*)${escaped}=([^;]+)`).exec(setCookie);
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
  const slug = overrides?.provider ?? "agentied";
  const cookieName = getProviderSessionCookieName(slug);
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
  const cookiePair = extractCookiePair(setCookie, cookieName);
  return { res, setCookie, cookiePair, cookieName, accessToken, refreshCookie, sessionId, userId };
}

async function loginLegacyCookieAndGetCookie(
  env: Env,
  fetchMock: FetchSpy,
  overrides: {
    provider: string;
    origin: string;
    userId?: number;
    quota?: number;
    usedQuota?: number;
    upstreamCookie?: string;
    existingCookie?: string;
  },
) {
  const cookieName = getProviderSessionCookieName(overrides.provider);
  const origin = overrides.origin;
  const userId = overrides.userId ?? 370;
  const quota = overrides.quota ?? 2_500_000; // 5.0 CNY
  const usedQuota = overrides.usedQuota ?? 750_000; // 1.5 CNY
  const upstreamCookie = overrides.upstreamCookie ?? "session=UPSTREAM_SECRET_SESSION_VALUE_999";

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
  if (overrides.existingCookie) {
    extraHeaders.Cookie = overrides.existingCookie;
  }

  const res = await app.fetch(
    new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
      method: "POST",
      headers: sameOriginHeaders(extraHeaders),
      body: JSON.stringify({
        username: "alice",
        password: "super-secret-password",
        provider: overrides.provider,
      }),
    }),
    env,
  );
  const setCookie = res.headers.get("set-cookie");
  const cookiePair = extractCookiePair(setCookie, cookieName);
  return { res, setCookie, cookiePair, cookieName, upstreamCookie, userId };
}

describe("direct-providers SSRF validator & URL sanitizer", () => {
  it("accepts only clean public https:// origins and rejects every SSRF/obfuscation/non-https vector", () => {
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

    // P1-14: External recharge URLs must strictly be https:// on standard port 443
    expect(sanitizeRechargeChannelUrl("https://wzyp.cn/shop/2OOR7TDQ")).toBe("https://wzyp.cn/shop/2OOR7TDQ");
    expect(sanitizeRechargeChannelUrl("http://shop.example.com/buy")).toBeNull();
    expect(sanitizeRechargeChannelUrl("https://shop.example.com:8443/buy")).toBeNull();
    expect(sanitizeRechargeChannelUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeRechargeChannelUrl("data:text/html,<script>1</script>")).toBeNull();
    expect(sanitizeRechargeChannelUrl("https://user:pass@shop.example.com")).toBeNull();
    expect(sanitizeRechargeChannelUrl("https://127.0.0.1/pay")).toBeNull();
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
        defaultProvider: string | null;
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
      expect(body.providers[0]).not.toHaveProperty("notes");
    } finally {
      close();
    }
  });

  it("P1-2: paused flagship updates defaultProvider cleanly and D1 runtime failure returns 503 without resurrecting paused flagship", async () => {
    const { db, close } = await createSqliteDirectProvidersDb();
    try {
      const env = makeEnv(undefined, db);
      const adminHeaders = {
        Authorization: `Bearer ${ADMIN_SECRET}`,
        "Content-Type": "application/json",
      };

      await db
        .prepare(
          `INSERT INTO direct_providers (slug, name, domain, origin, base_url, adapter, is_self_operated, status, sort_order, quota_per_cny)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          "partner-backup",
          "Backup Relay",
          "backup.partner.example",
          "https://backup.partner.example",
          "https://backup.partner.example/v1",
          "new-api-rc45",
          0,
          "active",
          10,
          500_000,
        )
        .run();

      // Pause flagship agentied via PATCH /status
      const pauseAgentied = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/agentied/status`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({ status: "paused" }),
        }),
        env,
      );
      expect(pauseAgentied.status).toBe(200);

      // defaultProvider falls over to active partner-backup (NEVER claims paused agentied!)
      const pub1 = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/providers`, {
          headers: { "User-Agent": BROWSER_UA },
        }),
        env,
      );
      expect(pub1.status).toBe(200);
      expect(await pub1.json()).toMatchObject({
        ok: true,
        defaultProvider: "partner-backup",
      });

      // Pause partner-backup too -> defaultProvider becomes null & providers is []
      const pauseBackup = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/partner-backup/status`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({ status: "paused" }),
        }),
        env,
      );
      expect(pauseBackup.status).toBe(200);

      const pub2 = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/providers`, {
          headers: { "User-Agent": BROWSER_UA },
        }),
        env,
      );
      expect(pub2.status).toBe(200);
      expect(await pub2.json()).toEqual({
        ok: true,
        defaultProvider: null,
        providers: [],
      });

      // Simulate cold worker + D1 runtime error -> MUST return 503 provider_registry_unavailable (NEVER resurrect agentied!)
      resetDirectProvidersCacheForTests();
      const failingEnv = makeEnv(undefined, makeFailingDb("D1_ERROR: network timeout"));
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      for (const req of [
        new Request(`${SITE_ORIGIN}/api/v1/self-api/providers`, { headers: { "User-Agent": BROWSER_UA } }),
        new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, { headers: { "User-Agent": BROWSER_UA } }),
        new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, { headers: { "User-Agent": BROWSER_UA } }),
        new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
          method: "POST",
          headers: sameOriginHeaders(),
          body: JSON.stringify({ username: "alice", password: "pw" }),
        }),
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, { headers: adminHeaders }),
      ]) {
        const res = await app.fetch(req, failingEnv);
        expect(res.status, req.url).toBe(503);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(await res.json()).toMatchObject({
          ok: false,
          error: "provider_registry_unavailable",
        });
      }
      expect(fetchSpy).not.toHaveBeenCalled();

      // Unmigrated DB ("no such table") still falls back cleanly to flagship default
      resetDirectProvidersCacheForTests();
      const unmigratedEnv = makeEnv(undefined, makeFailingDb("no such table: direct_providers"));
      const unmigratedRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/providers`, {
          headers: { "User-Agent": BROWSER_UA },
        }),
        unmigratedEnv,
      );
      expect(unmigratedRes.status).toBe(200);
      expect(await unmigratedRes.json()).toMatchObject({
        ok: true,
        defaultProvider: "agentied",
      });
    } finally {
      close();
    }
  });

  it("GET /live-status exposes upstreamReachable/partial, uses max-age=60/10/no-store accurately, filters private groups, and blocks scrapers", async () => {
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

    // Bot UA blocked with 403
    const botRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, {
        headers: { "User-Agent": "python-requests/2.31.0" },
      }),
      env,
    );
    expect(botRes.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Unknown provider -> 404 with zero upstream fetch
    const unknownRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status?provider=evil.test`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(unknownRes.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Full success -> upstreamReachable=true, partial=false, max-age=60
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
      upstreamReachable: true,
      partial: false,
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
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Cached hit preserves max-age=60 and does not call upstream again
    const res2 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(res2.status).toBe(200);
    expect(res2.headers.get("cache-control")).toBe("public, max-age=60");
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Partial failure (status ok, pricing fails) -> upstreamReachable=true, partial=true, max-age=10 (fresh & cached!)
    resetSelfApiCacheForTests();
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === `${SELF_ORIGIN}/api/status`) {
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

    const partial1 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(partial1.status).toBe(200);
    expect(partial1.headers.get("cache-control")).toBe("public, max-age=10");
    expect(await partial1.json()).toMatchObject({
      ok: true,
      upstreamReachable: true,
      partial: true,
      modelCount: 0,
      publicGroups: [],
    });

    const partial2 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(partial2.headers.get("cache-control")).toBe("public, max-age=10");

    // Both endpoints fail -> upstreamReachable=false, partial=false, Cache-Control: no-store
    resetSelfApiCacheForTests();
    fetchSpy.mockRejectedValue(new Error("network down"));
    const downRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(downRes.status).toBe(200);
    expect(downRes.headers.get("cache-control")).toBe("no-store");
    expect(await downRes.json()).toMatchObject({
      ok: true,
      upstreamReachable: false,
      partial: false,
    });
  });

  it("New API rc.45 login (?turnstile=), per-provider KV sealing, Bearer auth, auto-ratio null, reactive+proactive refresh, and POST /api/user/auth/logout", async () => {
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

    // Verify isolated per-provider KV key + immutable provider binding metadata (P0-1 & P0-4)
    expect(store.size).toBe(1);
    const [kvKey, kvEntry] = Array.from(store.entries())[0]!;
    expect(kvKey).toMatch(/^self_s:agentied:[0-9a-f]{64}$/);
    expect(kvEntry.options?.expirationTtl).toBe(7 * 86_400);
    const stored = JSON.parse(kvEntry.value) as Record<string, unknown>;
    expect(stored).toMatchObject({
      authMode: "rc45_bearer",
      providerId: "agentied",
      providerOrigin: SELF_ORIGIN,
      providerAdapter: "new-api-rc45",
      userId: 370,
      username: "alice",
      accessToken,
      refreshCookie,
      sessionId,
    });

    // 1. Authenticated GET /account verifies Bearer forwarding & preserves "auto" ratio as null (P1-8)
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
            data: {
              default: { desc: "通用分组", ratio: 1 },
              auto: { desc: "自动路由分组", ratio: "auto" },
            },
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
      groups: [
        { name: "default", ratio: 1, desc: "通用分组" },
        { name: "auto", ratio: null, desc: "自动路由分组" },
      ],
    });

    // 2. Reactive auto-refresh on 401 AUTH_TOKEN_EXPIRED -> retries ONCE and persists rotated creds in isolated KV
    const rotatedAccess = "eyJhbGciOiJIUzI1NiJ9.RC45_ROTATED_ACCESS_222.sig";
    const rotatedRefresh = "new_api_refresh=RC45_ROTATED_REFRESH_888";
    const rotatedSid = "sid_rc45_rotated_2";
    let tokensAttempt = 0;

    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;

      if (url === `${SELF_ORIGIN}/api/token/?p=1&size=50`) {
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
            data: {
              page: 1,
              page_size: 50,
              total: 1,
              items: [
                {
                  id: 101,
                  name: "rotated-key",
                  key: "ab12****7890",
                  status: 1,
                  group: "default",
                  unlimited_quota: false,
                  remain_quota: 500_000,
                  used_quota: 0,
                  expired_time: -1,
                  created_time: 1797900000,
                  accessed_time: 0,
                },
              ],
            },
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
              access_expires_at: Math.floor(Date.now() / 1000) + 30,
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
    const tokensJson = (await tokensRes.json()) as {
      ok: boolean;
      total: number;
      tokens: Array<{ name: string; key: string; canReveal: boolean }>;
    };
    expect(tokensJson.ok).toBe(true);
    expect(tokensJson.total).toBe(1);
    expect(tokensJson.tokens[0]).toMatchObject({ name: "rotated-key", key: "", canReveal: true });

    const storedAfterReactive = JSON.parse(store.get(kvKey)!.value) as Record<string, unknown>;
    expect(storedAfterReactive).toMatchObject({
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

    // 4. POST /logout calls POST /api/user/auth/logout and removes isolated KV entry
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
    expect(logoutRes.headers.get("set-cookie")).toContain("rp_self_s=;");
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await logoutRes.json()).toEqual({ ok: true, providerId: "agentied" });
    expect(store.size).toBe(0);
  });

  it("P1-10: honestly maps Turnstile, 2FA, 409 session limit, 429 rate limit, 5xx, password encryption required, and PAT scope errors", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1. Turnstile required -> 400 turnstile_required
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
    expect(await turnstileRes.json()).toMatchObject({ ok: false, error: "turnstile_required" });

    // 2. 409 AUTH_SESSION_LIMIT -> 409 session_limit_reached
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, code: "AUTH_SESSION_LIMIT", message: "too many sessions" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const limitRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ username: "alice", password: "pw" }),
      }),
      env,
    );
    expect(limitRes.status).toBe(409);
    expect(await limitRes.json()).toEqual({
      ok: false,
      error: "session_limit_reached",
      message: "该账号在目标站的登录会话数已达上限，请先清理旧会话或使用访问令牌直连",
    });

    // 3. 429 -> 429 upstream_rate_limited
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, message: "rate limited" }), { status: 429 }),
    );
    const rlRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ username: "alice", password: "pw" }),
      }),
      env,
    );
    expect(rlRes.status).toBe(429);
    expect(await rlRes.json()).toMatchObject({ ok: false, error: "upstream_rate_limited" });

    // 4. 5xx -> 502 upstream_error
    fetchSpy.mockResolvedValueOnce(new Response("bad gateway", { status: 503 }));
    const err5xx = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ username: "alice", password: "pw" }),
      }),
      env,
    );
    expect(err5xx.status).toBe(502);
    expect(await err5xx.json()).toMatchObject({ ok: false, error: "upstream_error" });

    // 5. Upstream rejects plaintext password requiring encryption -> 400 password_encryption_required
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, message: "password_encrypted and encryption_key_id are required" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const encRes1 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ username: "alice", password: "pw" }),
      }),
      env,
    );
    expect(encRes1.status).toBe(400);
    expect(await encRes1.json()).toMatchObject({ ok: false, error: "password_encryption_required" });

    // 5b. Cached live-status password_login_encryption_enabled: true blocks login upfront with ZERO upstream fetch!
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === `${SELF_ORIGIN}/api/status`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { password_login_encryption_enabled: true },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
    });
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status`, { headers: { "User-Agent": BROWSER_UA } }),
      env,
    );
    fetchSpy.mockClear();
    const encRes2 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ username: "alice", password: "pw" }),
      }),
      env,
    );
    expect(encRes2.status).toBe(400);
    expect(await encRes2.json()).toMatchObject({ ok: false, error: "password_encryption_required" });
    expect(fetchSpy).not.toHaveBeenCalled();
    resetSelfApiCacheForTests();

    // 6. 2FA / verification challenges -> 403 two_factor_required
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
      const tfaText = await tfaRes.text();
      expect(tfaText).not.toContain("ft_1");
      expect(tfaText).not.toContain("ft_2");
      expect(JSON.parse(tfaText)).toEqual({
        ok: false,
        error: "two_factor_required",
        message: "该账号已开启二步验证，请切换「访问令牌直连」或前往独立站登录",
      });
    }

    // 7. POST /login-token distinguishes 403 profile:read scope denied, 429, 5xx from 401 invalid token
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          code: "ACCESS_TOKEN_SCOPE_DENIED",
          message: "The access token lacks the required permission: profile:read",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );
    const patNoProfile = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ accessToken: "pat_missing_profile_scope_1234" }),
      }),
      env,
    );
    expect(patNoProfile.status).toBe(403);
    expect(await patNoProfile.json()).toEqual({
      ok: false,
      error: "access_token_scope_denied",
      message: "该访问令牌缺少「基础资料读取」权限（profile:read）",
    });

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ success: false }), { status: 429 }));
    const pat429 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ accessToken: "pat_rate_limited_12345678" }),
      }),
      env,
    );
    expect(pat429.status).toBe(429);
    expect(await pat429.json()).toMatchObject({ ok: false, error: "upstream_rate_limited" });

    fetchSpy.mockResolvedValueOnce(new Response("upstream error", { status: 502 }));
    const pat502 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ accessToken: "pat_upstream_down_12345678" }),
      }),
      env,
    );
    expect(pat502.status).toBe(502);
    expect(await pat502.json()).toMatchObject({ ok: false, error: "upstream_error" });

    // 8. PAT login + upstream ACCESS_TOKEN_SCOPE_DENIED on POST /tokens -> 403 without clearing session!
    const pat = "pat_secret_readonly_token_12345678";
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/user/self`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: 808, username: "pat_user", display_name: "PAT User", group: "default", quota: 500_000, used_quota: 0, request_count: 1 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${SELF_ORIGIN}/api/token/?p=1&size=50` && init?.method === "GET") {
        return new Response(JSON.stringify({ success: true, data: { items: [], total: 0 } }), { status: 200 });
      }
      if (url === `${SELF_ORIGIN}/api/token/` && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            success: false,
            code: "ACCESS_TOKEN_SCOPE_DENIED",
            message: "The access token lacks the required permission: api_key:write",
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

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
    expect(store.size).toBe(1);
  });

  it("POST /login-token validates PAT, never echoes secret, and POST /logout does NOT call upstream logout", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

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

  it("P0-1 & P0-4: per-provider isolated cookies & KV keys, origin/adapter change invalidation (0 upstream calls), local logout on paused/deleted, and KV failure isolation", async () => {
    const { db, close } = await createSqliteDirectProvidersDb();
    try {
      const { kv, store } = makeKv();
      const env = makeEnv(kv, db);
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const adminHeaders = {
        Authorization: `Bearer ${ADMIN_SECRET}`,
        "Content-Type": "application/json",
      };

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

      // 1. Login to agentied -> gets cookie `rp_self_s` and KV key `self_s:agentied:<h1`
      const first = await loginRc45AndGetCookie(env, fetchSpy, {
        provider: "agentied",
        origin: SELF_ORIGIN,
        userId: 10,
        accessToken: "jwt_agentied_111",
      });
      expect(first.res.status).toBe(200);
      expect(first.cookiePair).toMatch(/^rp_self_s=[0-9a-f]{64}$/);

      // 2. Login to partner-b -> gets SEPARATE cookie `rp_self_s_partner-b` and SEPARATE KV key `self_s:partner-b:<h2`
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
      const partnerCookie = extractCookiePair(secondRes.headers.get("set-cookie"), "rp_self_s_partner-b");
      expect(partnerCookie).toMatch(/^rp_self_s_partner-b=[0-9a-f]{64}$/);
      const bothCookies = `${first.cookiePair}; ${partnerCookie}`;

      // Verify TWO independent KV entries exist
      expect(store.size).toBe(2);
      const keys = Array.from(store.keys()).sort();
      expect(keys[0]).toMatch(/^self_s:agentied:[0-9a-f]{64}$/);
      expect(keys[1]).toMatch(/^self_s:partner-b:[0-9a-f]{64}$/);

      // 3. P0-1: Admin mutates partner-b's origin -> ZERO upstream requests sent to new origin, clears ONLY partner-b!
      const changeOriginRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            slug: "partner-b",
            origin: "https://hijacked-partner-b.example",
          }),
        }),
        env,
      );
      expect(changeOriginRes.status).toBe(200);

      fetchSpy.mockClear();
      const mismatchAcc = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/account?provider=partner-b`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: bothCookies },
        }),
        env,
      );
      expect(mismatchAcc.status).toBe(401);
      expect(await mismatchAcc.json()).toEqual({
        ok: false,
        error: "session_expired",
        message: "供应商配置已变更，请重新登录",
      });
      expect(mismatchAcc.headers.get("set-cookie")).toContain("rp_self_s_partner-b=;");
      expect(mismatchAcc.headers.get("set-cookie")).toContain("Max-Age=0");
      expect(mismatchAcc.headers.get("set-cookie")).not.toContain("rp_self_s=;");
      // ZERO upstream requests were made with old credentials to the new origin!
      expect(fetchSpy).not.toHaveBeenCalled();
      // agentied KV entry is 100% untouched!
      expect(store.size).toBe(1);
      expect(Array.from(store.keys())[0]).toMatch(/^self_s:agentied:[0-9a-f]{64}$/);

      // 4. Restore partner-b, re-login, then PAUSE partner-b -> local POST /logout STILL succeeds with 0 upstream calls!
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ slug: "partner-b", origin: "https://api.partner-b.example" }),
        }),
        env,
      );
      fetchSpy.mockResolvedValueOnce(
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
          headers: sameOriginHeaders({ Cookie: first.cookiePair }),
          body: JSON.stringify({ provider: "partner-b", accessToken: "pat_partner_b_secret_999" }),
        }),
        env,
      );
      const partnerCookie2 = extractCookiePair(reloginB.headers.get("set-cookie"), "rp_self_s_partner-b");
      expect(store.size).toBe(2);

      // Pause partner-b
      const pauseB = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/partner-b/status`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({ status: "paused" }),
        }),
        env,
      );
      expect(pauseB.status).toBe(200);

      // Local logout on paused partner-b succeeds, deletes ONLY partner-b's KV + cookie, makes 0 upstream calls!
      fetchSpy.mockClear();
      const logoutPausedB = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: `${first.cookiePair}; ${partnerCookie2}` }),
          body: JSON.stringify({ provider: "partner-b" }),
        }),
        env,
      );
      expect(logoutPausedB.status).toBe(200);
      expect(await logoutPausedB.json()).toEqual({ ok: true, providerId: "partner-b" });
      expect(logoutPausedB.headers.get("set-cookie")).toContain("rp_self_s_partner-b=;");
      expect(logoutPausedB.headers.get("set-cookie")).toContain("Max-Age=0");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(store.size).toBe(1); // agentied still intact!

      // 5. P0-4: KV.delete failure on logout returns 503 (never lies ok:true, never touches other provider!)
      // Re-activate and re-login partner-b, then delete partner-b from DB and fail KV.delete
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/partner-b/status`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({ status: "active" }),
        }),
        env,
      );
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: { id: 20, username: "bob_b", display_name: "Bob B", group: "pro", quota: 5_000_000, used_quota: 0, request_count: 5 },
          }),
          { status: 200 },
        ),
      );
      const reloginB3 = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: first.cookiePair }),
          body: JSON.stringify({ provider: "partner-b", accessToken: "pat_partner_b_secret_333" }),
        }),
        env,
      );
      const partnerCookie3 = extractCookiePair(reloginB3.headers.get("set-cookie"), "rp_self_s_partner-b");
      expect(store.size).toBe(2);

      // Delete partner-b from DB -> local logout still works unless KV.delete fails!
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/partner-b`, {
          method: "DELETE",
          headers: adminHeaders,
        }),
        env,
      );

      const deleteSpy = vi.spyOn(kv, "delete").mockRejectedValueOnce(new Error("KV write quota exceeded"));
      const failedLogout = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: `${first.cookiePair}; ${partnerCookie3}` }),
          body: JSON.stringify({ provider: "partner-b" }),
        }),
        env,
      );
      expect(failedLogout.status).toBe(503);
      expect(await failedLogout.json()).toEqual({
        ok: false,
        error: "session_store_unavailable",
        message: "退出失败，请稍后重试",
      });
      // agentied is untouched and both entries still exist until retry succeeds
      expect(store.size).toBe(2);
      deleteSpy.mockRestore();

      // Retry local logout on deleted partner-b -> succeeds cleanly with 0 upstream calls!
      fetchSpy.mockClear();
      const deletedLogoutOk = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: `${first.cookiePair}; ${partnerCookie3}` }),
          body: JSON.stringify({ provider: "partner-b" }),
        }),
        env,
      );
      expect(deletedLogoutOk.status).toBe(200);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(store.size).toBe(1);

      // 6. P0-4: KV.get failure surfaces 503 session_store_unavailable instead of pretending anonymous!
      const getSpy = vi.spyOn(kv, "get").mockRejectedValueOnce(new Error("KV read error"));
      const kvErrAcc = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: first.cookiePair },
        }),
        env,
      );
      expect(kvErrAcc.status).toBe(503);
      expect(await kvErrAcc.json()).toMatchObject({ ok: false, error: "session_store_unavailable" });
      getSpy.mockRestore();

      // 7. Unknown & paused providers still return 404 on data endpoints with zero upstream fetch
      fetchSpy.mockClear();
      for (const badProvider of ["evil.test", "https://127.0.0.1", "paused-c"]) {
        const r = await app.fetch(
          new Request(`${SITE_ORIGIN}/api/v1/self-api/account?provider=${encodeURIComponent(badProvider)}`, {
            headers: { "User-Agent": BROWSER_UA, Cookie: first.cookiePair },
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

  it("P0-1 & P1-11: legacy v1 KV read respects origin binding, cookie adapter accepts real cookie & rejects WAF-only, and rc.45 rejects missing access_token", async () => {
    const { db, close } = await createSqliteDirectProvidersDb();
    try {
      const { kv, store } = makeKv();
      const env = makeEnv(kv, db);
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const adminHeaders = {
        Authorization: `Bearer ${ADMIN_SECRET}`,
        "Content-Type": "application/json",
      };

      // Add a new-api-cookie provider and a one-api provider
      await db
        .prepare(
          `INSERT INTO direct_providers (slug, name, domain, origin, base_url, adapter, is_self_operated, status, sort_order, quota_per_cny)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind("legacy-shop", "Legacy Cookie Shop", "legacy.shop.example", "https://legacy.shop.example", "https://legacy.shop.example/v1", "new-api-cookie", 0, "active", 20, 500_000)
        .run();

      // 1. Legacy v1 flat KV session for agentied works seamlessly when origin+adapter match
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

      // 1b. If agentied origin changes, legacy v1 KV session is IMMEDIATELY rejected with 0 upstream calls and cleared!
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ slug: "agentied", origin: "https://moved-agentied.example" }),
        }),
        env,
      );
      fetchSpy.mockClear();
      const v1Mismatch = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: `rp_self_s=${rawLegacyToken}` },
        }),
        env,
      );
      expect(v1Mismatch.status).toBe(401);
      expect(await v1Mismatch.json()).toEqual({
        ok: false,
        error: "session_expired",
        message: "供应商配置已变更，请重新登录",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(store.has(`self_s:${legacyHash}`)).toBe(false);

      // Restore agentied origin
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ slug: "agentied", origin: SELF_ORIGIN }),
        }),
        env,
      );

      // 2. P1-11: new-api-rc45 REJECTS login response without access_token (never silently downgrades to cookie!)
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: { id: 370, username: "alice", group: "default", quota: 500_000, used_quota: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json", "Set-Cookie": "session=SHOULD_NOT_DOWNGRADE; Path=/" } },
        ),
      );
      const rc45NoJwt = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
          method: "POST",
          headers: sameOriginHeaders(),
          body: JSON.stringify({ username: "alice", password: "pw" }),
        }),
        env,
      );
      expect(rc45NoJwt.status).toBe(502);
      expect(await rc45NoJwt.json()).toMatchObject({ ok: false, error: "upstream_session_missing" });

      // 3. P1-11: new-api-cookie REJECTS WAF-only cookies (__cf_bm, cf_clearance, acw_tc, SERVERID)
      for (const wafCookie of [
        "__cf_bm=waf_only_123; Path=/",
        "cf_clearance=cf_only_456; Path=/, acw_tc=ali_789; Path=/",
        "SERVERID=node01; Path=/",
      ]) {
        fetchSpy.mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              success: true,
              data: { id: 99, username: "bob", group: "default", quota: 500_000, used_quota: 0 },
            }),
            { status: 200, headers: { "Content-Type": "application/json", "Set-Cookie": wafCookie } },
          ),
        );
        const wafRes = await app.fetch(
          new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
            method: "POST",
            headers: sameOriginHeaders(),
            body: JSON.stringify({ provider: "legacy-shop", username: "bob", password: "pw" }),
          }),
          env,
        );
        expect(wafRes.status, wafCookie).toBe(502);
        expect(await wafRes.json()).toMatchObject({ ok: false, error: "upstream_session_missing" });
      }

      // 4. new-api-cookie ACCEPTS real session cookie + GET /api/user/logout + local http dev cookie omits Secure
      fetchSpy.mockReset();
      const { res, cookiePair, upstreamCookie } = await loginLegacyCookieAndGetCookie(env, fetchSpy, {
        provider: "legacy-shop",
        origin: "https://legacy.shop.example",
        userId: 370,
        quota: 2_500_000,
        usedQuota: 123_456,
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, authMode: "cookie", providerId: "legacy-shop" });
      expect(cookiePair).toMatch(/^rp_self_s_legacy-shop=[0-9a-f]{64}$/);

      fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe("https://legacy.shop.example/api/user/logout");
        expect(init?.method).toBe("GET");
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        expect(hdrs.Cookie).toBe(upstreamCookie);
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      });

      const logoutRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: cookiePair }),
          body: JSON.stringify({ provider: "legacy-shop" }),
        }),
        env,
      );
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.headers.get("set-cookie")).toContain("rp_self_s_legacy-shop=;");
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
          body: JSON.stringify({ provider: "legacy-shop", username: "dev", password: "pw" }),
        }),
        env,
      );
      expect(localRes.status).toBe(200);
      const localCookie = localRes.headers.get("set-cookie") ?? "";
      expect(localCookie).toContain("HttpOnly");
      expect(localCookie).not.toContain("; Secure");
    } finally {
      close();
    }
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

  it("rejects cross-site CSRF requests on ALL POST / PUT / DELETE endpoints (including /tokens/:id/reveal) with 403", async () => {
    const { kv } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const endpoints: Array<{ method: string; path: string; body?: string }> = [
      { method: "POST", path: "/api/v1/self-api/login", body: JSON.stringify({ username: "a", password: "b" }) },
      { method: "POST", path: "/api/v1/self-api/login-token", body: JSON.stringify({ accessToken: "pat_12345678" }) },
      { method: "POST", path: "/api/v1/self-api/logout" },
      { method: "POST", path: "/api/v1/self-api/topup/redeem", body: JSON.stringify({ key: "ABCD-1234" }) },
      { method: "POST", path: "/api/v1/self-api/tokens", body: JSON.stringify({ name: "my-key" }) },
      { method: "POST", path: "/api/v1/self-api/tokens/7/reveal" },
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

  it("P2: rejects malformed JSON on /logout, DELETE /tokens/:id, /reveal and rejects JSON null across all write routes", async () => {
    const { kv } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    for (const req of [
      new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: "{bad json",
      }),
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/10`, {
        method: "DELETE",
        headers: sameOriginHeaders(),
        body: "{bad json",
      }),
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/10/reveal`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: "not-json",
      }),
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: "null",
      }),
      new Request(`${SITE_ORIGIN}/api/v1/self-api/login-token`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: "null",
      }),
      new Request(`${SITE_ORIGIN}/api/v1/self-api/topup/redeem`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: "null",
      }),
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: "null",
      }),
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/10/status`, {
        method: "PUT",
        headers: sameOriginHeaders(),
        body: "null",
      }),
    ]) {
      const res = await app.fetch(req, env);
      expect(res.status, `${req.method} ${req.url}`).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, error: "invalid_json" });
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

  it("P0-2, P1-6, P1-7, P1-8: GET /tokens masks keys & paginates without batch reveal, POST /tokens validates UTF-8/bool/group/diff-match, and POST /tokens/:id/reveal reveals single key on demand", async () => {
    const { db, close } = await createSqliteDirectProvidersDb();
    try {
      const { kv, store } = makeKv();
      const env = makeEnv(kv, db);
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      // Add a quotaPerCny=1 provider to verify remainQuota rounding guard + one-api fallback
      await db
        .prepare(
          `INSERT INTO direct_providers (slug, name, domain, origin, base_url, adapter, is_self_operated, status, sort_order, quota_per_cny)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind("unit-one-api", "Unit OneAPI", "unit.oneapi.example", "https://unit.oneapi.example", "https://unit.oneapi.example/v1", "one-api", 0, "active", 30, 1)
        .run();

      const { cookiePair, accessToken, userId } = await loginRc45AndGetCookie(env, fetchSpy);

      // 1. GET /tokens?page=2&size=20 returns ONLY masked metadata (ZERO plaintext, ZERO batch/single key calls!)
      fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe(`${SELF_ORIGIN}/api/token/?p=2&size=20`);
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        expect(hdrs.Authorization).toBe(`Bearer ${accessToken}`);
        expect(hdrs["New-Api-User"]).toBe(String(userId));
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              page: 2,
              page_size: 20,
              total: 75,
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
                  name: "already-masked",
                  key: "ab12****8888",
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
        new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens?page=2&size=20`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
        }),
        env,
      );
      expect(listRes.status).toBe(200);
      expect(listRes.headers.get("cache-control")).toBe("no-store");
      const listRawText = await listRes.text();
      expect(listRawText).not.toContain("rawAlphaNumericKey1234567890");
      expect(JSON.parse(listRawText)).toEqual({
        ok: true,
        providerId: "agentied",
        page: 2,
        size: 20,
        total: 75,
        tokens: [
          {
            id: 101,
            name: "prod-key",
            key: "",
            maskedKey: "sk-rawA...7890",
            canReveal: true,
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
            name: "already-masked",
            key: "",
            maskedKey: "sk-ab12****8888",
            canReveal: true,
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

      // 2. P0-2: Explicit POST /tokens/:id/reveal calls single POST /api/token/:id/key and returns plaintext key
      fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe(`${SELF_ORIGIN}/api/token/101/key`);
        expect(init?.method).toBe("POST");
        return new Response(
          JSON.stringify({ success: true, data: { key: "rawAlphaNumericKey1234567890" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const revealOk = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/101/reveal`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: cookiePair }),
        }),
        env,
      );
      expect(revealOk.status).toBe(200);
      expect(revealOk.headers.get("cache-control")).toBe("no-store");
      expect(await revealOk.json()).toEqual({
        ok: true,
        providerId: "agentied",
        id: 101,
        key: "sk-rawAlphaNumericKey1234567890",
        maskedKey: "sk-rawA...7890",
      });

      // 2b. POST /tokens/:id/reveal returns 403 access_token_scope_denied (api_key:reveal) without clearing session
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            code: "ACCESS_TOKEN_SCOPE_DENIED",
            message: "The access token lacks the required permission: api_key:reveal",
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        ),
      );
      const revealDenied = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/101/reveal`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: cookiePair }),
        }),
        env,
      );
      expect(revealDenied.status).toBe(403);
      expect(await revealDenied.json()).toEqual({
        ok: false,
        error: "access_token_scope_denied",
        message: "当前访问令牌缺少「查看完整 API Key」权限（api_key:reveal），请在目标站勾选对应权限或改用账号密码登录",
      });
      expect(store.size).toBe(1);

      // 2c. POST /tokens/:id/reveal returns 404 token_not_found when rc.45 returns 404 (no fallback on rc.45!)
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, message: "token not found" }), { status: 404 }),
      );
      const reveal404 = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/999/reveal`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: cookiePair }),
        }),
        env,
      );
      expect(reveal404.status).toBe(404);
      expect(await reveal404.json()).toMatchObject({ ok: false, error: "token_not_found" });

      // 3. POST /tokens: pre-list -> create -> post-list -> uniquely matches id 103, ZERO plaintext in response!
      let listCallNum = 0;
      fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === `${SELF_ORIGIN}/api/token/?p=1&size=50` && (init?.method ?? "GET") === "GET") {
          listCallNum += 1;
          if (listCallNum === 1) {
            return new Response(
              JSON.stringify({
                success: true,
                data: {
                  page: 1,
                  page_size: 50,
                  total: 1,
                  items: [{ id: 101, name: "cursor-dev", key: "old1****old9", status: 1, group: "DS 0.08倍率", unlimited_quota: false, remain_quota: 500_000, used_quota: 0, expired_time: -1, created_time: 1797900000, accessed_time: 0 }],
                },
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                page: 1,
                page_size: 50,
                total: 2,
                items: [
                  { id: 103, name: "cursor-dev", key: "secretPlaintextShouldBeMasked1234", status: 1, group: "DS 0.08倍率", unlimited_quota: false, remain_quota: 7_500_000, used_quota: 0, expired_time: -1, created_time: 1797950000, accessed_time: 0 },
                  { id: 101, name: "cursor-dev", key: "old1****old9", status: 1, group: "DS 0.08倍率", unlimited_quota: false, remain_quota: 500_000, used_quota: 0, expired_time: -1, created_time: 1797900000, accessed_time: 0 },
                ],
              },
            }),
            { status: 200 },
          );
        }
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
        throw new Error(`Unexpected URL (no eager reveal allowed!): ${url}`);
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
      const createRawText = await createRes.text();
      expect(createRawText).not.toContain("secretPlaintextShouldBeMasked1234");
      expect(JSON.parse(createRawText)).toMatchObject({
        ok: true,
        providerId: "agentied",
        createdPendingConfirm: false,
        total: 2,
        createdToken: {
          id: 103,
          name: "cursor-dev",
          key: "",
          maskedKey: "sk-secr...1234",
          canReveal: true,
          remainQuota: 7_500_000,
          remainCny: 15,
        },
      });

      // 3b. P1-7: Ambiguous concurrent create (2 new IDs with same name+group) -> createdToken: null, createdPendingConfirm: true!
      let ambigStep = 0;
      fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === `${SELF_ORIGIN}/api/token/?p=1&size=50`) {
          ambigStep += 1;
          if (ambigStep === 1) {
            return new Response(JSON.stringify({ success: true, data: { total: 0, items: [] } }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                total: 2,
                items: [
                  { id: 201, name: "dup-name", key: "aa****11", status: 1, group: "default", unlimited_quota: false, remain_quota: 500_000, used_quota: 0, expired_time: -1, created_time: 1798000001, accessed_time: 0 },
                  { id: 202, name: "dup-name", key: "bb****22", status: 1, group: "default", unlimited_quota: false, remain_quota: 500_000, used_quota: 0, expired_time: -1, created_time: 1798000002, accessed_time: 0 },
                ],
              },
            }),
            { status: 200 },
          );
        }
        if (url === `${SELF_ORIGIN}/api/token/` && init?.method === "POST") {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      });
      const ambigRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: cookiePair }),
          body: JSON.stringify({ name: "dup-name", group: "default", remainCny: 1 }),
        }),
        env,
      );
      expect(ambigRes.status).toBe(200);
      expect(await ambigRes.json()).toMatchObject({
        ok: true,
        createdToken: null,
        createdPendingConfirm: true,
        total: 2,
      });

      // 4. PUT /tokens/:id/status & DELETE /tokens/:id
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

      // 5. P1-6 & P1-8 input validation guards (zero upstream calls!)
      fetchSpy.mockClear();
      const badCreateCases: Array<{ label: string; body: Record<string, unknown>; error: string }> = [
        { label: "51 ASCII bytes", body: { name: "x".repeat(51) }, error: "invalid_token_name" },
        { label: "17 Chinese chars (51 UTF-8 bytes)", body: { name: "测".repeat(17) }, error: "invalid_token_name" },
        { label: "string false unlimitedQuota", body: { name: "ok", unlimitedQuota: "false" }, error: "invalid_unlimited_quota" },
        { label: "zero remainCny", body: { name: "ok", unlimitedQuota: false, remainCny: 0 }, error: "invalid_remain_cny" },
        { label: "group > 64 chars", body: { name: "ok", group: "g".repeat(65) }, error: "invalid_token_group" },
        { label: "group with control char", body: { name: "ok", group: "default\nadmin" }, error: "invalid_token_group" },
      ];
      for (const tc of badCreateCases) {
        const r = await app.fetch(
          new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
            method: "POST",
            headers: sameOriginHeaders({ Cookie: cookiePair }),
            body: JSON.stringify(tc.body),
          }),
          env,
        );
        expect(r.status, tc.label).toBe(400);
        expect(await r.json(), tc.label).toMatchObject({ ok: false, error: tc.error });
      }
      expect(fetchSpy).not.toHaveBeenCalled();

      // 6. P1-6 rounding-to-zero guard & P0-2 legacy one-api reveal fallback (GET /api/token/:id)
      const oneApiLogin = await loginLegacyCookieAndGetCookie(env, fetchSpy, {
        provider: "unit-one-api",
        origin: "https://unit.oneapi.example",
        userId: 55,
      });
      expect(oneApiLogin.res.status).toBe(200);

      // quotaPerCny = 1 & remainCny = 0.01 -> rounds to 0 -> rejected 400!
      fetchSpy.mockClear();
      const tinyQuota = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: oneApiLogin.cookiePair }),
          body: JSON.stringify({ provider: "unit-one-api", name: "tiny", unlimitedQuota: false, remainCny: 0.01 }),
        }),
        env,
      );
      expect(tinyQuota.status).toBe(400);
      expect(await tinyQuota.json()).toMatchObject({ ok: false, error: "invalid_remain_cny" });
      expect(fetchSpy).not.toHaveBeenCalled();

      // Legacy one-api reveal falls back to GET /api/token/:id when POST /:id/key returns 404
      fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://unit.oneapi.example/api/token/501/key" && init?.method === "POST") {
          return new Response("Not Found", { status: 404 });
        }
        if (url === "https://unit.oneapi.example/api/token/501" && (init?.method ?? "GET") === "GET") {
          return new Response(
            JSON.stringify({ success: true, data: { id: 501, key: "legacyOneApiSecretKey7777" } }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      });
      const legacyReveal = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/501/reveal`, {
          method: "POST",
          headers: sameOriginHeaders({ Cookie: oneApiLogin.cookiePair }),
          body: JSON.stringify({ provider: "unit-one-api" }),
        }),
        env,
      );
      expect(legacyReveal.status).toBe(200);
      expect(await legacyReveal.json()).toEqual({
        ok: true,
        providerId: "unit-one-api",
        id: 501,
        key: "sk-legacyOneApiSecretKey7777",
        maskedKey: "sk-lega...7777",
      });
    } finally {
      close();
    }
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
    const stored = JSON.parse(store.get(kvKey!)!.value) as { refreshCookie: string; accessToken: string };
    expect(stored.accessToken).toBe("jwt_after_waf_cookie_222");
    expect(stored.refreshCookie).toBe(
      "new_api_refresh=PRESERVED_REFRESH_TOKEN_AAA; __cf_bm=WAF_COOKIE_VALUE_123",
    );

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

  it("P1-4: preserves KV on transient refresh & KV put failure, and revokes session on 409 AUTH_SESSION_MISMATCH", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { cookiePair, accessToken } = await loginRc45AndGetCookie(env, fetchSpy, {
      accessExpiresAt: Math.floor(Date.now() / 1000) + 900,
    });
    expect(store.size).toBe(1);

    // 1. Transient refresh errors (429 / 503 / timeout) -> 503 upstream_refresh_busy, KV preserved
    for (const transientMode of ["429", "503", "timeout"] as const) {
      fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === `${SELF_ORIGIN}/api/token/?p=1&size=50`) {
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
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.json()).toEqual({
        ok: false,
        error: "upstream_refresh_busy",
        message: "上游登录续期暂时繁忙，请稍后重试",
      });
      expect(store.size).toBe(1);
    }

    // 2. P1-4: If AUTH_KV.put fails after upstream refresh, MUST return 503 transient (never claim ok with unpersisted creds!)
    const putSpy = vi.spyOn(kv, "put").mockRejectedValueOnce(new Error("KV put throttled"));
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/token/?p=1&size=50`) {
        return new Response(JSON.stringify({ success: false, code: "AUTH_TOKEN_EXPIRED" }), { status: 401 });
      }
      if (url === `${SELF_ORIGIN}/api/user/auth/refresh`) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              access_token: "unpersisted_rotated_token",
              access_expires_at: Math.floor(Date.now() / 1000) + 1800,
            },
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    const kvPutFailRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(kvPutFailRes.status).toBe(503);
    expect(await kvPutFailRes.json()).toMatchObject({ ok: false, error: "upstream_refresh_busy" });
    const storedAfterPutFail = JSON.parse(Array.from(store.values())[0]!.value) as { accessToken: string };
    expect(storedAfterPutFail.accessToken).toBe(accessToken);
    putSpy.mockRestore();

    // 3. P1-4: 409 AUTH_SESSION_MISMATCH on refresh is REVOKED -> clears KV + cookie and returns 401 session_expired!
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/token/?p=1&size=50`) {
        return new Response(JSON.stringify({ success: false, code: "AUTH_TOKEN_EXPIRED" }), { status: 401 });
      }
      if (url === `${SELF_ORIGIN}/api/user/auth/refresh`) {
        return new Response(
          JSON.stringify({ success: false, code: "AUTH_SESSION_MISMATCH", message: "session mismatch" }),
          { status: 409 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    const mismatchRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(mismatchRes.status).toBe(401);
    expect(await mismatchRes.json()).toMatchObject({ ok: false, error: "session_expired" });
    expect(mismatchRes.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(store.size).toBe(0);
  });

  it("extracts Set-Cookie via fallback header when getSetCookie is absent on cookie-adapter provider and never logs secrets", async () => {
    const { db, close } = await createSqliteDirectProvidersDb();
    try {
      const { kv, store } = makeKv();
      const env = makeEnv(kv, db);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      await db
        .prepare(
          `INSERT INTO direct_providers (slug, name, domain, origin, base_url, adapter, is_self_operated, status, sort_order, quota_per_cny)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind("cookie-fallback", "Cookie Fallback", "fallback.shop.example", "https://fallback.shop.example", "https://fallback.shop.example/v1", "new-api-cookie", 0, "active", 20, 500_000)
        .run();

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
          body: JSON.stringify({
            provider: "cookie-fallback",
            username: "bob",
            password: "TOP_SECRET_PASSWORD_XYZ",
          }),
        }),
        env,
      );
      expect(loginRes.status).toBe(200);
      const entry = Array.from(store.values())[0]!;
      const saved = JSON.parse(entry.value) as {
        providerId: string;
        providerOrigin: string;
        providerAdapter: string;
        upstreamCookie: string;
        userId: number;
        authMode: string;
      };
      expect(saved).toMatchObject({
        providerId: "cookie-fallback",
        providerOrigin: "https://fallback.shop.example",
        providerAdapter: "new-api-cookie",
        authMode: "cookie",
        userId: 501,
        upstreamCookie: "session=FALLBACK_SECRET_COOKIE; theme=dark",
      });

      const allLogs = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().map(String).join("\n");
      expect(allLogs).not.toContain("TOP_SECRET_PASSWORD_XYZ");
      expect(allLogs).not.toContain("FALLBACK_SECRET_COOKIE");
      expect(allLogs).not.toContain("rp_self_s_cookie-fallback=");
    } finally {
      close();
    }
  });

  it("P1-1, P1-13, P1-14: Admin direct-providers enforces auth, SSRF, domain==origin, strict bool/int, partial edit preservation, PATCH /status, and enabled/priority on rechargeChannels", async () => {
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

      // 2. Reject SSRF, domain != origin, string "false" bool, float quotaPerCny, http/non-443 URLs
      for (const badPayload of [
        { slug: "bad-http", name: "Bad", origin: "http://example.com" },
        { slug: "bad-ip", name: "Bad", origin: "https://127.0.0.1" },
        { slug: "bad-ipv6", name: "Bad", origin: "https://[::1]" },
        { slug: "bad-local", name: "Bad", origin: "https://relay.internal" },
        { slug: "bad-path", name: "Bad", origin: "https://relay.example.com/v1" },
        { slug: "bad-port-ssh", name: "Bad", origin: "https://relay.example.com:22" },
        { slug: "bad-cred", name: "Bad", origin: "https://u:p@relay.example.com" },
        { slug: "spoof-dom", name: "Spoof", origin: "https://evil.partner.example", domain: "agentied.top" },
        { slug: "bad-bool", name: "Bad", origin: "https://relay.example.com", isSelfOperated: "false" },
        { slug: "bad-qpc-float", name: "Bad", origin: "https://relay.example.com", quotaPerCny: 500000.5 },
        { slug: "bad-qpc-bool", name: "Bad", origin: "https://relay.example.com", quotaPerCny: true },
        { slug: "bad-reg-http", name: "Bad", origin: "https://relay.example.com", registerUrl: "http://relay.example.com/reg" },
        { slug: "bad-wal-port", name: "Bad", origin: "https://relay.example.com", walletUrl: "https://relay.example.com:8443/wallet" },
        {
          slug: "bad-ch-url",
          name: "Bad",
          origin: "https://relay.example.com",
          rechargeChannels: [{ id: "shop", label: "XSS", summary: "x", url: "javascript:alert(1)" }],
        },
        {
          slug: "bad-ch-http",
          name: "Bad",
          origin: "https://relay.example.com",
          rechargeChannels: [{ id: "shop", label: "HTTP", summary: "x", url: "http://shop.example.com/buy" }],
        },
        {
          slug: "bad-ch-enabled",
          name: "Bad",
          origin: "https://relay.example.com",
          rechargeChannels: [{ id: "shop", label: "BadBool", summary: "x", enabled: "false" }],
        },
        {
          slug: "bad-ch-prio",
          name: "Bad",
          origin: "https://relay.example.com",
          rechargeChannels: [{ id: "shop", label: "BadPrio", summary: "x", priority: 1.5 }],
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

      // 3. Create partner-gamma with custom quotaPerCny, /proxy/v1, adapter, global control char cleanup, and enabled/priority channels
      const createRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            slug: "partner-gamma",
            name: "Gamma\x00\x07Relay\x1fPro",
            domain: "gamma.relay.example",
            origin: "https://gamma.relay.example",
            baseUrl: "https://gamma.relay.example/proxy/v1",
            adapter: "new-api-cookie",
            isSelfOperated: false,
            status: "active",
            sortOrder: 5,
            quotaPerCny: 250_000,
            registerUrl: "https://gamma.relay.example/register",
            walletUrl: "https://gamma.relay.example/wallet",
            qqGroup: "88886666",
            rechargeChannels: [
              {
                id: "card_shop",
                kind: "card_shop",
                label: "Gamma 发卡铺",
                summary: "自动\x01发货\x02兑换码",
                url: "https://shop.gamma.example/buy",
                badge: "官方合作",
                enabled: false,
                priority: 20,
              },
              {
                id: "trial_group",
                kind: "trial_group",
                label: "测试群",
                summary: "加群领测试码",
                copyValue: "88886666",
                enabled: true,
                priority: 1,
              },
            ],
            notes: "首批\x00合作\x07供应商",
          }),
        }),
        env,
      );
      expect(createRes.status).toBe(200);
      expect(await createRes.json()).toMatchObject({
        ok: true,
        provider: {
          slug: "partner-gamma",
          name: "Gamma Relay Pro",
          domain: "gamma.relay.example",
          origin: "https://gamma.relay.example",
          baseUrl: "https://gamma.relay.example/proxy/v1",
          adapter: "new-api-cookie",
          quotaPerCny: 250_000,
          qqGroup: "88886666",
          notes: "首批 合作 供应商",
          rechargeChannels: [
            { id: "card_shop", summary: "自动 发货 兑换码", enabled: false, priority: 20 },
            { id: "trial_group", enabled: true, priority: 1 },
          ],
        },
      });

      // Reload from DB (after clearing cache) to prove enabled/priority persisted and disabled card_shop excluded from shopUrl
      resetDirectProvidersCacheForTests();
      const liveFetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }),
      );
      const gammaLive = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/self-api/live-status?provider=partner-gamma`, {
          headers: { "User-Agent": BROWSER_UA },
        }),
        env,
      );
      expect(gammaLive.status).toBe(200);
      expect(await gammaLive.json()).toMatchObject({
        ok: true,
        providerId: "partner-gamma",
        shopUrl: "", // disabled card_shop is NOT returned as active shopUrl!
        rechargeChannels: [
          { id: "card_shop", enabled: false, priority: 20 },
          { id: "trial_group", enabled: true, priority: 1 },
        ],
      });
      liveFetchSpy.mockRestore();

      // 4. P1-1: Partial edit via POST (omitting quotaPerCny, baseUrl, adapter, rechargeChannels, notes) PRESERVES all omitted fields!
      const partialPause = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            slug: "partner-gamma",
            name: "Gamma Relay Pro",
            origin: "https://gamma.relay.example",
            status: "paused",
          }),
        }),
        env,
      );
      expect(partialPause.status).toBe(200);
      expect(await partialPause.json()).toMatchObject({
        ok: true,
        provider: {
          slug: "partner-gamma",
          status: "paused",
          baseUrl: "https://gamma.relay.example/proxy/v1",
          adapter: "new-api-cookie",
          quotaPerCny: 250_000,
          registerUrl: "https://gamma.relay.example/register",
          walletUrl: "https://gamma.relay.example/wallet",
          qqGroup: "88886666",
          notes: "首批 合作 供应商",
          rechargeChannels: [
            { id: "card_shop", enabled: false, priority: 20 },
            { id: "trial_group", enabled: true, priority: 1 },
          ],
        },
      });

      // 5. P1-1: PATCH /admin/direct-providers/:slug/status updates ONLY status & clears caches
      const resumePatch = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/partner-gamma/status`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({ status: "active" }),
        }),
        env,
      );
      expect(resumePatch.status).toBe(200);
      expect(await resumePatch.json()).toMatchObject({
        ok: true,
        provider: {
          slug: "partner-gamma",
          status: "active",
          quotaPerCny: 250_000,
          baseUrl: "https://gamma.relay.example/proxy/v1",
          adapter: "new-api-cookie",
        },
      });

      const patchMissing = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/no-such-slug/status`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({ status: "paused" }),
        }),
        env,
      );
      expect(patchMissing.status).toBe(404);

      const patchBadStatus = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/partner-gamma/status`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({ status: "disabled" }),
        }),
        env,
      );
      expect(patchBadStatus.status).toBe(400);

      // 6. Explicit rechargeChannels: [] clears channels while preserving all other fields!
      const clearCh = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            slug: "partner-gamma",
            rechargeChannels: [],
          }),
        }),
        env,
      );
      expect(clearCh.status).toBe(200);
      expect(await clearCh.json()).toMatchObject({
        ok: true,
        provider: {
          slug: "partner-gamma",
          quotaPerCny: 250_000,
          baseUrl: "https://gamma.relay.example/proxy/v1",
          rechargeChannels: [],
        },
      });

      // 7. DELETE protects default agentied and deletes partner-gamma cleanly
      const delAgentied = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/direct-providers/agentied`, {
          method: "DELETE",
          headers: adminHeaders,
        }),
        env,
      );
      expect(delAgentied.status).toBe(400);
      expect(await delAgentied.json()).toMatchObject({ ok: false, error: "cannot_delete_default_provider" });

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
