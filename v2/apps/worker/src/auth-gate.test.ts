import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "./index.js";
import type { Env } from "./env.js";
import {
  isDisposableEmailDomain,
  resetRegisterRateLimitForTests,
  validateRegistrationEmail,
} from "./lib/email-guard.js";
import { DEFAULT_BUSINESS_CONTACT, invalidatePriceShieldCache } from "./lib/price-shield.js";
import { resetSnapshotCacheForTests } from "./lib/snapshot.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function createMemoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  } as unknown as KVNamespace;
}

describe("registration hardening (email guard, IP daily cap, Turnstile) & strict auth gate", () => {
  beforeEach(() => {
    resetRegisterRateLimitForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks disposable email domains, non-emails, and normalizes canonical Gmail aliases", () => {
    expect(isDisposableEmailDomain("yopmail.com")).toBe(true);
    expect(isDisposableEmailDomain("sub.chacuo.net")).toBe(true);
    expect(isDisposableEmailDomain("10minutemail.com")).toBe(true);
    expect(isDisposableEmailDomain("gmail.com")).toBe(false);
    expect(isDisposableEmailDomain("qq.com")).toBe(false);

    expect(validateRegistrationEmail("randombot").ok).toBe(false);
    expect(validateRegistrationEmail("bot@yopmail.com")).toMatchObject({ ok: false, code: "disposable_email" });
    expect(validateRegistrationEmail("bot@sub.linshiyouxiang.net")).toMatchObject({ ok: false, code: "disposable_email" });

    const r1 = validateRegistrationEmail("Alice.Bob+tag1@gmail.com");
    const r2 = validateRegistrationEmail("alicebob+tag2@googlemail.com");
    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r1.canonicalEmail).toBe("alicebob@gmail.com");
      expect(r2.canonicalEmail).toBe("alicebob@gmail.com");
    }
  });

  it("enforces Turnstile siteverify, disposable email block, alias dedup, and 2-per-IP daily cap", async () => {
    const kv = createMemoryKv();
    const env = {
      DB: {
        prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({ meta: {} }) }) }),
      } as unknown as D1Database,
      AUTH_KV: kv,
      SHIELD_SECRET: "test-shield-secret",
      TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
      TURNSTILE_SITEKEY: "0x4AAAAAAGmBEai18GqJ6S7N",
      TURNSTILE_HOSTNAMES: "agentied.work,relay-price.pages.dev",
    } as unknown as Env;

    // 1. /api/v1/auth/config exposes Turnstile sitekey & gate policy
    const cfgRes = await app.fetch(new Request("https://agentied.work/api/v1/auth/config"), env);
    expect(cfgRes.status).toBe(200);
    expect(await cfgRes.json()).toMatchObject({
      ok: true,
      turnstileSitekey: "0x4AAAAAAGmBEai18GqJ6S7N",
      strictAuthGate: true,
      registerDailyIpLimit: 12,
    });

    const basePayload = {
      authProof: "f".repeat(64),
      vaultSalt: "a".repeat(32),
    };

    // 2. Missing Turnstile token -> 403
    const noTs = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "real1@gmail.com" }),
      }),
      env,
    );
    expect(noTs.status).toBe(403);

    // Mock Turnstile siteverify responses
    const usedTokens = new Set<string>();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("challenges.cloudflare.com/turnstile/v0/siteverify")) {
        const params = new URLSearchParams(String(init?.body || ""));
        const tok = params.get("response") || "";
        if (tok === "bad-host") {
          return new Response(JSON.stringify({ success: true, action: "signup", hostname: "evil.com" }), { status: 200 });
        }
        if (tok === "bad-action") {
          return new Response(JSON.stringify({ success: true, action: "login", hostname: "agentied.work" }), { status: 200 });
        }
        if (usedTokens.has(tok)) {
          return new Response(
            JSON.stringify({ success: false, "error-codes": ["timeout-or-duplicate"] }),
            { status: 200 },
          );
        }
        usedTokens.add(tok);
        return new Response(
          JSON.stringify({ success: true, action: "signup", hostname: "agentied.work" }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // 3. Wrong Turnstile hostname or action -> 403
    const badHost = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "real1@gmail.com", turnstileToken: "bad-host" }),
      }),
      env,
    );
    expect(badHost.status).toBe(403);

    const badAction = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "real1@gmail.com", turnstileToken: "bad-action" }),
      }),
      env,
    );
    expect(badAction.status).toBe(403);

    // 4. Disposable email rejected -> 400
    const tempMail = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "bot@yopmail.com", turnstileToken: "tok-temp" }),
      }),
      env,
    );
    expect(tempMail.status).toBe(400);
    expect(await tempMail.json()).toMatchObject({ ok: false, code: "disposable_email" });

    // 5. Account #1 succeeds
    const reg1 = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "alice.dev@gmail.com", turnstileToken: "tok-1" }),
      }),
      env,
    );
    expect(reg1.status).toBe(200);

    // 6. Replaying tok-1 fails Turnstile -> 403
    const replay = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "bob@outlook.com", turnstileToken: "tok-1" }),
      }),
      env,
    );
    expect(replay.status).toBe(403);

    // 7. Gmail alias farming (alicedev+2@gmail.com) rejected -> 409
    const aliasDup = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "alicedev+2@gmail.com", turnstileToken: "tok-alias" }),
      }),
      env,
    );
    expect(aliasDup.status).toBe(409);

    // 8. Accounts #2..#12 on same shared-proxy IP succeed (supports X shared nodes / office NATs)
    for (let idx = 2; idx <= 12; idx++) {
      const regN = await app.fetch(
        new Request("https://agentied.work/api/v1/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
          body: JSON.stringify({ ...basePayload, username: `bob${idx}@outlook.com`, turnstileToken: `tok-${idx}` }),
        }),
        env,
      );
      expect(regN.status).toBe(200);
    }

    // 9. Account #13 on same IP hits daily 12-account cap -> 429 ip_register_limit
    const reg13 = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "charlie@163.com", turnstileToken: "tok-13" }),
      }),
      env,
    );
    expect(reg13.status).toBe(429);
    expect(await reg13.json()).toMatchObject({ ok: false, code: "ip_register_limit" });

    // 10. Unauthenticated requests to deep pagination (>5) and write/reveal/private endpoints return 401 auth_required
    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: { "User-Agent": BROWSER_UA, Origin: "https://agentied.work", "Sec-Fetch-Site": "same-origin" },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    for (const [method, path, body] of [
      ["GET", "/api/v1/market?page=6", undefined],
      ["GET", "/api/v1/leaderboard?page=6", undefined],
      ["GET", "/api/v1/models?page=6", undefined],
      ["GET", "/api/v1/models/deepseek-v4.1-flash?page=6", undefined],
      ["GET", "/api/v1/changes?page=6", undefined],
      ["GET", "/api/v1/trust?page=6", undefined],
      ["GET", "/api/v1/sites/api.odys.work/quotes?page=6", undefined],
      ["GET", "/api/v1/sites/api.odys.work/live-price-check", undefined],
      ["GET", "/api/v1/sites/api.odys.work/shots", undefined],
      ["POST", "/api/v1/reveal", JSON.stringify({ domain: "api.odys.work", intent: "visit" })],
      [
        "POST",
        "/api/v1/sites/api.odys.work/reviews",
        JSON.stringify({ rating: 5, authorLabel: "anon", tags: [], comment: "great station" }),
      ],
      [
        "POST",
        "/api/v1/telemetry/report",
        JSON.stringify({ domain: "api.odys.work", model: "deepseek-v4.1-flash", ok: true }),
      ],
    ] as const) {
      const r = await app.fetch(
        new Request(`https://agentied.work${path}`, {
          method,
          headers: {
            "User-Agent": BROWSER_UA,
            Cookie: cookie,
            "Sec-Fetch-Site": "same-origin",
            ...(body ? { "Content-Type": "application/json", Origin: "https://agentied.work" } : {}),
          },
          body,
        }),
        env,
      );
      expect(r.status, `${method} ${path} must require auth`).toBe(401);
      expect(await r.json()).toMatchObject({ ok: false, error: "auth_required" });
    }
  });

  it("Opus Experiment 1: opens read-only browsing (pages 1-5, masked + siteToken) to valid browsers while enforcing anti-scraping and write auth", async () => {
    resetSnapshotCacheForTests();
    invalidatePriceShieldCache();

    const makeTuple = (idx: number) => {
      const dom = `relay-open-${idx}.example`;
      return [
        dom,
        `Open Station ${idx}`,
        "A",
        92 - idx,
        1,
        "active",
        18,
        null,
        99.5,
        420 + idx * 10,
        780,
        "oooooooooooooooooooooooooooooo",
        20000 + idx * 1000,
        365,
        95,
        45,
        70,
        1.0,
        "L2+",
        65,
        390,
        0.85,
        100,
        3,
        85,
        15 + idx,
        2.5,
        12.5,
        12 + idx,
        1.5,
        7.5,
        2.2 + idx * 0.2,
        0.3,
        1.2,
        "88,88,88,88,88,88,88",
        "2026-12-09T06:00:00Z",
        "2026-12-09T06:00:00Z",
        null,
        2,
        4.8,
        `https://${dom}`,
        null,
      ];
    };

    const stationRows = Array.from({ length: 8 }, (_, idx) => makeTuple(idx + 1));
    const snapFiles: Record<string, unknown> = {
      "/_internal_snap/core.json": {
        schema: 1,
        dataVersion: "open-door-v1",
        updatedAt: "2026-12-09T06:00:00Z",
        corpus: {
          totalIndexed: 8,
          activeGateways: 8,
          pricedStations: 8,
          totalModels: 2,
          verifiedStations: 8,
          flaggedStations: 0,
          freeStations: 8,
        },
        flagships: [
          {
            slug: "deepseek-v4.1-flash",
            canonical: "deepseek-v4.1-flash",
            displayName: "DeepSeek V4.1 Flash",
            family: "deepseek",
            stationCount: 8,
            officialInCny: 2,
            officialOutCny: 8,
            officialCacheCny: 0.2,
            medianMonthlyCny: 3.0,
          },
          {
            slug: "claude-sonnet-5-5",
            canonical: "claude-sonnet-5-5",
            displayName: "Claude Sonnet 5.5",
            family: "claude",
            stationCount: 8,
            officialInCny: 20,
            officialOutCny: 100,
            officialCacheCny: 2,
            medianMonthlyCny: 18.0,
          },
        ],
        families: [
          { id: "deepseek", count: 1 },
          { id: "claude", count: 1 },
        ],
        adSlots: [],
        changes: [
          [1, "relay-open-1.example", "Open Station 1", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "down", 3.0, 2.4, -20, "2026-12-09T05:00:00Z"],
        ],
        verifications: {
          "relay-open-1.example": [
            ["L4", "authentic", "deepseek-v4.1-flash", 99.8, 350, 72, 0.85, 10, 10, "agentied", "ok", null, "2026-12-09T05:00:00Z"],
            ["L2", "verified_live", "deepseek-v4.1-flash", 99.1, 410, 68, 0.8, 9, 10, "relaypulse", "ok", null, "2026-12-08T05:00:00Z"],
          ],
        },
      },
      "/_internal_snap/stations.json": { schema: 1, rows: stationRows },
      "/_internal_snap/models.json": {
        schema: 1,
        rows: [
          ["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 1, 2, 8, 0.2, 8, 3.0, 2.4, "relay-open-1.example", "relay-open-1.example"],
          ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 20, 100, 2, 8, 18.0, 16.0, "relay-open-1.example", "relay-open-1.example"],
        ],
      },
      "/_internal_snap/market-deepseek-v4.1-flash.json": {
        schema: 1,
        rows: stationRows.map((_, i) => [i, "default", 0.5, 0, 0, 0.3 + i * 0.05, 1.2 + i * 0.2, 0.03, null, 2.4 + i * 0.2, 95, 0]),
      },
      "/_internal_snap/market-claude-sonnet-5-5.json": {
        schema: 1,
        rows: stationRows.map((_, i) => [i, "default", 0.9, 0, 0, 2.5 + i * 0.2, 12.5 + i, 0.25, null, 16 + i, 87, 0]),
      },
    };

    const quotaErr = () => Promise.reject(new Error("D1_ERROR: daily row read limit exceeded"));
    const quotaDb = {
      prepare: () => ({ bind: function () { return this; }, first: quotaErr, all: quotaErr, run: quotaErr }),
    } as unknown as D1Database;

    const env = {
      DB: quotaDb,
      AUTH_KV: createMemoryKv(),
      ASSETS: {
        fetch: async (input: RequestInfo | URL) => {
          const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
          if (u.pathname === "/index.html") {
            return new Response(
              '<!doctype html><html><head><title>RelayPrice</title><meta name="description" content="default" /></head><body><div id="root"></div></body></html>',
              { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
            );
          }
          const doc = snapFiles[u.pathname];
          if (!doc) return new Response("not found", { status: 404 });
          return new Response(JSON.stringify(doc), { status: 200, headers: { "Content-Type": "application/json" } });
        },
      } as unknown as Fetcher,
      SHIELD_SECRET: "open-door-test-secret",
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://agentied.work",
      USD_CNY_RATE: "6.67",
      OFFICIAL_PLAN_CNY: "133",
    } as unknown as Env;

    // 1. Anti-scraping middleware STILL blocks bots & missing rp_s cookie with 403
    const botRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market", { headers: { "User-Agent": "python-requests/2.31.0" } }),
      env,
    );
    expect(botRes.status).toBe(403);
    expect(await botRes.json()).toMatchObject({ ok: false, error: "bot_blocked" });

    const noCookieRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market", {
        headers: { "User-Agent": BROWSER_UA, "Sec-Fetch-Site": "same-origin" },
      }),
      env,
    );
    expect(noCookieRes.status).toBe(403);
    expect(await noCookieRes.json()).toMatchObject({ ok: false, error: "session_required" });

    // 2. Mint valid rp_s browser session cookie (unauthenticated visitor)
    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: { "User-Agent": BROWSER_UA, Origin: "https://agentied.work", "Sec-Fetch-Site": "same-origin" },
      }),
      env,
    );
    expect(ping.status).toBe(200);
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    const anonHeaders = { "User-Agent": BROWSER_UA, Cookie: cookie, "Sec-Fetch-Site": "same-origin" };

    // 3. Full /market browsing (all 8 rows, NOT truncated to 5, masked domains + opaque siteToken, authGate.required=false)
    const mktRes = await app.fetch(
      new Request("https://agentied.work/api/v1/market?model=claude-sonnet-5-5&scene=production&sort=uptime&page=1&pageSize=20", {
        headers: anonHeaders,
      }),
      env,
    );
    expect(mktRes.status).toBe(200);
    const mktJson = (await mktRes.json()) as {
      ok: boolean;
      authGate?: { required: boolean };
      rows: Array<{ domain: string; domainMasked?: string; siteToken: string }>;
      priceShield?: { businessContact: typeof DEFAULT_BUSINESS_CONTACT };
    };
    expect(mktJson.ok).toBe(true);
    expect(mktJson.authGate?.required).toBe(false);
    expect(mktJson.rows).toHaveLength(8);
    expect(mktJson.rows[0]!.domain).toContain("*");
    expect(mktJson.rows[0]!.domain).not.toContain("relay-open-");
    expect(mktJson.rows[0]!.siteToken).toMatch(/^rp_/);
    const bc = mktJson.priceShield?.businessContact;
    expect(bc).not.toHaveProperty("subscriptionLabel");
    expect(bc?.enterpriseLabel).toBe(DEFAULT_BUSINESS_CONTACT.enterpriseLabel);
    expect(bc?.businessLabel).toBe(DEFAULT_BUSINESS_CONTACT.businessLabel);
    expect(bc?.enterpriseLabel).toBe("企业采购（按量洽谈 / 规范开票）");
    expect(bc?.businessLabel).toBe("认证入驻 / 申诉复核");
    expect(JSON.stringify(bc)).not.toContain("¥199");
    expect(JSON.stringify(bc)).not.toContain("会员");

    const tok1 = mktJson.rows[0]!.siteToken;
    const tok2 = mktJson.rows[1]!.siteToken;

    // 4. All read-only public browsing routes work with valid rp_s cookie (masked domains + siteToken)
    for (const path of [
      `/api/v1/market?q=station&page=5`,
      `/api/v1/market/row-detail?token=${encodeURIComponent(tok1)}&model=claude-sonnet-5-5`,
      "/api/v1/models",
      "/api/v1/models/claude-sonnet-5-5?page=5",
      "/api/v1/leaderboard?page=5",
      "/api/v1/trust?page=1",
      "/api/v1/changes?page=1",
      `/api/v1/compare?s=${encodeURIComponent(tok1)},${encodeURIComponent(tok2)}`,
      "/api/v1/search?q=open",
      `/api/v1/sites/${encodeURIComponent(tok1)}`,
      `/api/v1/sites/${encodeURIComponent(tok1)}/quotes?page=1`,
      `/api/v1/sites/${encodeURIComponent(tok1)}/reviews`,
      `/api/v1/sites/${encodeURIComponent(tok1)}/telemetry`,
    ]) {
      const res = await app.fetch(new Request(`https://agentied.work${path}`, { headers: anonHeaders }), env);
      expect(res.status, `GET ${path} should be 200 for valid browser`).toBe(200);
      const bodyText = await res.text();
      expect(bodyText, `GET ${path} must never leak raw domain`).not.toContain("relay-open-1.example");
    }

    // 5. /sites/:token/history returns 200 with the full public window for anon (no tier slicing)
    const histRes = await app.fetch(
      new Request(`https://agentied.work/api/v1/sites/${encodeURIComponent(tok1)}/history`, { headers: anonHeaders }),
      env,
    );
    expect(histRes.status).toBe(200);
    const histJson = (await histRes.json()) as {
      ok: boolean;
      domain: string;
      healthSeries: unknown[];
      entitlement: {
        tier: string;
        isSubscriber: boolean;
        priceDaysLimit: number;
        healthDaysLimit: number;
        hiddenPricePoints: number;
        hiddenHealthDays: number;
        hiddenVerifications: number;
      };
    };
    expect(histJson.ok).toBe(true);
    expect(histJson.domain).toContain("*");
    expect(histJson.entitlement).toMatchObject({
      tier: "anon",
      isSubscriber: false,
      priceDaysLimit: 90,
      healthDaysLimit: 30,
      hiddenPricePoints: 0,
      hiddenHealthDays: 0,
      hiddenVerifications: 0,
    });

    // 6. Paid membership is retired: legacy /membership 301-redirects to the free /community plaza and is out of the sitemap
    const memRes = await app.fetch(
      new Request("https://agentied.work/membership", { headers: { "User-Agent": BROWSER_UA } }),
      env,
    );
    expect(memRes.status).toBe(301);
    expect(memRes.headers.get("location")).toContain("/community");

    const smRes = await app.fetch(new Request("https://agentied.work/sitemap.xml"), env);
    expect(smRes.status).toBe(200);
    expect(await smRes.text()).not.toContain("<loc>https://agentied.work/membership</loc>");
  });

  it("verifies HMAC-authenticated /api/v1/auth/welfare-check and dispatches webhook on registration", async () => {
    const kv = createMemoryKv();
    const webhookSecret = "whsec_radar_secret_12345";
    const hookUrl = "https://free.agentied.top/api/welfare/webhooks/radar-verified";
    const env = {
      DB: {
        prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({ meta: {} }) }) }),
      } as unknown as D1Database,
      AUTH_KV: kv,
      RADAR_RECEIPT_SECRET: webhookSecret,
      FREE_RADAR_WEBHOOK_URL: hookUrl,
    } as unknown as Env;

    const capturedHooks: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === hookUrl) {
        capturedHooks.push(String(init?.body || ""));
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const reg = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
        body: JSON.stringify({
          username: "welfare.user@gmail.com",
          authProof: "a".repeat(64),
          vaultSalt: "b".repeat(32),
        }),
      }),
      env,
    );
    expect(reg.status).toBe(200);
    expect(capturedHooks.length).toBe(1);
    expect(JSON.parse(capturedHooks[0]!)).toMatchObject({
      email: "welfare.user@gmail.com",
      action: "compare_register",
      passed: true,
    });

    const ts = Math.floor(Date.now() / 1000).toString();
    const badCheck = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/welfare-check?email=welfare.user@gmail.com", {
        headers: { "X-Welfare-Timestamp": ts, "X-Welfare-Signature": "sha256=bad" },
      }),
      env,
    );
    expect(badCheck.status).toBe(403);

    const sig1 = createHmac("sha256", webhookSecret).update(`${ts}:welfareuser+tag@gmail.com`).digest("hex");
    const okAlias = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/welfare-check?email=welfareuser%2Btag@gmail.com", {
        headers: { "X-Welfare-Timestamp": ts, "X-Welfare-Signature": `sha256=${sig1}` },
      }),
      env,
    );
    expect(okAlias.status).toBe(200);
    expect(await okAlias.json()).toMatchObject({ ok: true, registered: true });

    const sig2 = createHmac("sha256", webhookSecret).update(`${ts}:nobody@qq.com`).digest("hex");
    const miss = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/welfare-check?email=nobody@qq.com", {
        headers: { "X-Welfare-Timestamp": ts, "X-Welfare-Signature": `sha256=${sig2}` },
      }),
      env,
    );
    expect(miss.status).toBe(200);
    expect(await miss.json()).toMatchObject({ ok: true, registered: false });
  });
});
