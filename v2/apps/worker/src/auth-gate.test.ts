import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "./index.js";
import type { Env } from "./env.js";
import {
  isDisposableEmailDomain,
  resetRegisterRateLimitForTests,
  validateRegistrationEmail,
} from "./lib/email-guard.js";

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
      registerDailyIpLimit: 2,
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

    // 8. Account #2 on same IP succeeds
    const reg2 = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "bob@outlook.com", turnstileToken: "tok-2" }),
      }),
      env,
    );
    expect(reg2.status).toBe(200);

    // 9. Account #3 on same IP hits daily 2-account cap -> 429 ip_register_limit
    const reg3 = await app.fetch(
      new Request("https://agentied.work/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
        body: JSON.stringify({ ...basePayload, username: "charlie@163.com", turnstileToken: "tok-3" }),
      }),
      env,
    );
    expect(reg3.status).toBe(429);
    expect(await reg3.json()).toMatchObject({ ok: false, code: "ip_register_limit" });

    // 10. Unauthenticated requests to gated APIs return 401 auth_required
    const ping = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: { "User-Agent": BROWSER_UA, Origin: "https://agentied.work", "Sec-Fetch-Site": "same-origin" },
      }),
      env,
    );
    const cookie = (ping.headers.get("set-cookie") || "").split(";")[0]!;
    for (const path of [
      "/api/v1/leaderboard",
      "/api/v1/models",
      "/api/v1/search?q=gpt",
      "/api/v1/trust",
      "/api/v1/changes",
      "/api/v1/market?model=claude-sonnet-5-5",
      "/api/v1/market?q=odys",
      "/api/v1/market/row-detail?domain=api.odys.work&model=deepseek-v4.1-flash",
    ]) {
      const r = await app.fetch(
        new Request(`https://agentied.work${path}`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
        }),
        env,
      );
      expect(r.status, `${path} must require auth`).toBe(401);
    }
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
