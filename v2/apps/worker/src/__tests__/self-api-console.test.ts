import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetApiRateLimitForTests } from "../lib/shield.js";
import { SELF_ORIGIN, resetSelfApiCacheForTests } from "../routes/self-api.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SITE_ORIGIN = "https://agentied.work";

function makeKv() {
  const store = new Map<string, { value: string; options?: { expirationTtl?: number } }>();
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

function makeEnv(kv?: KVNamespace): Env {
  return {
    DB: {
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
            return { meta: {} };
          },
        };
      },
    } as unknown as D1Database,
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

function spyFetch() {
  return vi.spyOn(globalThis, "fetch");
}

type FetchSpy = ReturnType<typeof spyFetch>;

async function loginAndGetCookie(
  env: Env,
  fetchMock: FetchSpy,
  overrides?: { userId?: number; quota?: number; usedQuota?: number; upstreamCookie?: string },
) {
  const userId = overrides?.userId ?? 370;
  const quota = overrides?.quota ?? 2_500_000; // 5.0 CNY
  const usedQuota = overrides?.usedQuota ?? 750_000; // 1.5 CNY
  const upstreamCookie = overrides?.upstreamCookie ?? "session=UPSTREAM_SECRET_SESSION_VALUE_999";

  fetchMock.mockImplementationOnce(async (input: RequestInfo | URL) => {
    expect(String(input)).toBe(`${SELF_ORIGIN}/api/user/login`);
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

  const res = await app.fetch(
    new Request(`${SITE_ORIGIN}/api/v1/self-api/login`, {
      method: "POST",
      headers: sameOriginHeaders(),
      body: JSON.stringify({ username: "alice", password: "super-secret-password" }),
    }),
    env,
  );
  const setCookie = res.headers.get("set-cookie");
  const cookiePair = extractCookiePair(setCookie, "rp_self_s");
  return { res, setCookie, cookiePair, upstreamCookie, userId };
}

describe("self-operated API console backend (/api/v1/self-api/*)", () => {
  beforeEach(() => {
    resetSelfApiCacheForTests();
    resetApiRateLimitForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET /live-status fetches live status+pricing, filters private groups, caches 60s, and blocks scraper UAs", async () => {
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
              "AdminOnly": 1,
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

    // Real browser gets full live status + filtered publicGroups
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
      quotaPerCny: 500000,
    });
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

    // Second request within 60s hits in-memory cache without re-fetching upstream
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
      systemName: "Agentied API",
      version: "v1.0.0-rc.45",
      modelCount: 0,
      publicGroups: [],
    });
  });

  it("POST /login seals upstream cookie in AUTH_KV, sets HttpOnly rp_self_s cookie, returns 1:1 RMB balance, never leaks secrets", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { res, setCookie, upstreamCookie } = await loginAndGetCookie(env, fetchSpy, {
      userId: 370,
      quota: 2_500_000,
      usedQuota: 123_456,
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
    expect(rawText).not.toContain(upstreamCookie);
    expect(rawText).not.toContain("UPSTREAM_SECRET_SESSION_VALUE_999");
    expect(rawText).not.toContain("super-secret-password");

    const body = JSON.parse(rawText) as { ok: boolean; user: Record<string, unknown> };
    expect(body).toEqual({
      ok: true,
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

    // Verify KV sealing: key starts with self_s:<64-hex sha256>, 7-day TTL, stores upstreamCookie
    expect(store.size).toBe(1);
    const [kvKey, kvEntry] = Array.from(store.entries())[0]!;
    expect(kvKey).toMatch(/^self_s:[0-9a-f]{64}$/);
    expect(kvEntry.options?.expirationTtl).toBe(7 * 86_400);
    const stored = JSON.parse(kvEntry.value) as Record<string, unknown>;
    expect(stored).toMatchObject({
      userId: 370,
      upstreamCookie: "session=UPSTREAM_SECRET_SESSION_VALUE_999",
      username: "alice",
    });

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

    // No AUTH_KV -> 503 without calling upstream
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

    // Upstream failure -> 401 with sanitized Chinese message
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

  it("rejects cross-site CSRF requests on all POST / PUT / DELETE endpoints with 403 and Cache-Control: no-store", async () => {
    const { kv } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const endpoints: Array<{ method: string; path: string; body?: string }> = [
      { method: "POST", path: "/api/v1/self-api/login", body: JSON.stringify({ username: "a", password: "b" }) },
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

  it("GET /account handles unauthenticated (200), authenticated (+groups), upstream 401 expiry cleanup, and POST /logout", async () => {
    const { kv, store } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1. Unauthenticated -> clean 200 without 401 console spam
    const anonRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(anonRes.status).toBe(200);
    expect(anonRes.headers.get("cache-control")).toBe("no-store");
    expect(await anonRes.json()).toEqual({
      ok: true,
      authenticated: false,
      user: null,
      groups: [],
    });

    // 2. Login then fetch authenticated account + groups
    const { cookiePair, upstreamCookie, userId } = await loginAndGetCookie(env, fetchSpy);
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Cookie).toBe(upstreamCookie);
      expect(hdrs["New-Api-User"]).toBe(String(userId));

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
              aff_code: "ALICE8",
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
              default: { desc: "通用兜底分组", ratio: 1 },
              "DS 0.08倍率": { desc: "DeepSeek 满血通道", ratio: 1 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const authedRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(authedRes.status).toBe(200);
    expect(authedRes.headers.get("cache-control")).toBe("no-store");
    expect(await authedRes.json()).toEqual({
      ok: true,
      authenticated: true,
      user: {
        id: userId,
        username: "alice",
        displayName: "Alice Dev",
        group: "default",
        quota: 3_000_000,
        usedQuota: 500_000,
        quotaCny: 6,
        usedCny: 1,
        requestCount: 88,
        affCode: "ALICE8",
      },
      groups: [
        { name: "default", ratio: 1, desc: "通用兜底分组" },
        { name: "DS 0.08倍率", ratio: 1, desc: "DeepSeek 满血通道" },
      ],
    });

    // 3. Upstream 401 -> clears stale cookie + deletes KV session + returns 200 sessionExpired: true
    fetchSpy.mockImplementation(async () =>
      new Response(JSON.stringify({ success: false, message: "无权进行此操作，未登录或令牌无效" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const expiredRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/account`, {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair },
      }),
      env,
    );
    expect(expiredRes.status).toBe(200);
    expect(expiredRes.headers.get("cache-control")).toBe("no-store");
    expect(expiredRes.headers.get("set-cookie")).toContain("rp_self_s=;");
    expect(expiredRes.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await expiredRes.json()).toEqual({
      ok: true,
      authenticated: false,
      user: null,
      groups: [],
      sessionExpired: true,
    });
    expect(store.size).toBe(0);

    // 4. Login again and test POST /logout
    fetchSpy.mockReset();
    const { cookiePair: cookie2 } = await loginAndGetCookie(env, fetchSpy);
    expect(store.size).toBe(1);
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, message: "" }), { status: 200 }),
    );
    const logoutRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/logout`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookie2 }),
      }),
      env,
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("cache-control")).toBe("no-store");
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await logoutRes.json()).toEqual({ ok: true });
    expect(store.size).toBe(0);
  });

  it("POST /topup/redeem credits RMB and returns refreshed user balance", async () => {
    const { kv } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // Unauthenticated -> 401
    const unauthRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/topup/redeem`, {
        method: "POST",
        headers: sameOriginHeaders(),
        body: JSON.stringify({ key: "REDEEM-2026-TEST" }),
      }),
      env,
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toBe("no-store");

    const { cookiePair, upstreamCookie, userId } = await loginAndGetCookie(env, fetchSpy, {
      quota: 500_000,
    });

    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Cookie).toBe(upstreamCookie);
      expect(hdrs["New-Api-User"]).toBe(String(userId));

      if (url === `${SELF_ORIGIN}/api/user/topup`) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ key: "REDEEM-2026-TEST" });
        return new Response(
          JSON.stringify({ success: true, message: "", data: 5_000_000 }), // +10 CNY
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
              quota: 5_500_000, // 11 CNY total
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
    expect(redeemRes.headers.get("cache-control")).toBe("no-store");
    expect(await redeemRes.json()).toEqual({
      ok: true,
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

    // If /api/user/self fails after topup succeeds, return user: null + balanceRefreshed: false (never fabricate balance)
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/user/topup`) {
        return new Response(JSON.stringify({ success: true, data: 2_500_000 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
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
      creditedQuota: 2_500_000,
      creditedCny: 5,
      balanceRefreshed: false,
      user: null,
    });
    fetchSpy.mockReset();

    // Upstream failure -> 400 with clean upstream Chinese error
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, message: "无效的兑换码" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const badRedeem = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/topup/redeem`, {
        method: "POST",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
        body: JSON.stringify({ key: "BAD-CODE-9999" }),
      }),
      env,
    );
    expect(badRedeem.status).toBe(400);
    expect(badRedeem.headers.get("cache-control")).toBe("no-store");
    expect(await badRedeem.json()).toMatchObject({
      ok: false,
      error: "redeem_failed",
      message: "无效的兑换码",
    });
  });

  it("tokens GET / POST create (with sk- normalization & rc.45 shapes) / PUT status / DELETE all return Cache-Control: no-store", async () => {
    const { kv } = makeKv();
    const env = makeEnv(kv);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { cookiePair, upstreamCookie, userId } = await loginAndGetCookie(env, fetchSpy);

    // 1. GET /tokens with New API rc.45 paginated `data.items` shape + raw key without `sk-`
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${SELF_ORIGIN}/api/token/?p=0&size=50`);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      expect(hdrs.Cookie).toBe(upstreamCookie);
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
    const listBody = (await listRes.json()) as { ok: boolean; tokens: Array<Record<string, unknown>> };
    expect(listBody).toEqual({
      ok: true,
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

    // 2. POST /tokens creates token, reads list (direct Array shape), hydrates masked rc.45 key if needed
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${SELF_ORIGIN}/api/token/` && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          name: "cursor-dev",
          group: "DS 0.08倍率",
          unlimited_quota: false,
          remain_quota: 7_500_000, // 15 CNY * 500_000
          expired_time: -1,
          model_limits_enabled: false,
          model_limits: "",
        });
        return new Response(JSON.stringify({ success: true, message: "" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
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
              {
                id: 99,
                name: "cursor-dev",
                key: "olderKey1234567890",
                status: 1,
                group: "default",
                unlimited_quota: false,
                remain_quota: 500_000,
                used_quota: 0,
                expired_time: -1,
                created_time: 1797800000,
                accessed_time: 0,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${SELF_ORIGIN}/api/token/103/key` && init?.method === "POST") {
        return new Response(
          JSON.stringify({ success: true, data: { key: "ab12FullRevealedSecretKeyef99" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url} (${init?.method})`);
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
    expect(createRes.headers.get("cache-control")).toBe("no-store");
    const createBody = (await createRes.json()) as {
      ok: boolean;
      createdToken: Record<string, unknown>;
      tokens: Array<Record<string, unknown>>;
    };
    expect(createBody.ok).toBe(true);
    expect(createBody.createdToken).toMatchObject({
      id: 103,
      name: "cursor-dev",
      key: "sk-ab12FullRevealedSecretKeyef99",
      maskedKey: "sk-ab12...ef99",
      remainQuota: 7_500_000,
      remainCny: 15,
    });
    expect(createBody.tokens).toHaveLength(2);

    // 3. PUT /tokens/:id/status toggles status_only=true
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${SELF_ORIGIN}/api/token/?status_only=true`);
      expect(init?.method).toBe("PUT");
      expect(JSON.parse(String(init?.body))).toEqual({ id: 103, status: 2 });
      return new Response(JSON.stringify({ success: true, message: "" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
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
    expect(toggleRes.headers.get("cache-control")).toBe("no-store");
    expect(await toggleRes.json()).toEqual({ ok: true, id: 103, status: 2 });

    // 4. DELETE /tokens/:id deletes upstream token
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${SELF_ORIGIN}/api/token/103`);
      expect(init?.method).toBe("DELETE");
      return new Response(JSON.stringify({ success: true, message: "" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const delRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens/103`, {
        method: "DELETE",
        headers: sameOriginHeaders({ Cookie: cookiePair }),
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    expect(delRes.headers.get("cache-control")).toBe("no-store");
    expect(await delRes.json()).toEqual({ ok: true, id: 103 });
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
      // Simulate runtime where headers.getSetCookie is absent and only single set-cookie string exists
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
    expect(loginRes.headers.get("cache-control")).toBe("no-store");
    const entry = Array.from(store.values())[0]!;
    const saved = JSON.parse(entry.value) as { upstreamCookie: string; userId: number };
    expect(saved.userId).toBe(501);
    expect(saved.upstreamCookie).toBe("session=FALLBACK_SECRET_COOKIE; theme=dark");

    const allLogs = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().map(String).join("\n");
    expect(allLogs).not.toContain("TOP_SECRET_PASSWORD_XYZ");
    expect(allLogs).not.toContain("FALLBACK_SECRET_COOKIE");
    expect(allLogs).not.toContain("rp_self_s=");

    // Unauthenticated GET /tokens returns 401 with Cache-Control: no-store
    const unauthTokens = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/self-api/tokens`, {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(unauthTokens.status).toBe(401);
    expect(unauthTokens.headers.get("cache-control")).toBe("no-store");
  });
});
