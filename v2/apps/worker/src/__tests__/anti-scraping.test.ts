import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import {
  createSessionCookieHeader,
  isForbiddenInternalPath,
  isScraperUserAgent,
  resetApiRateLimitForTests,
} from "../lib/shield.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function makeEnv(): Env {
  const assets: Fetcher = {
    fetch: async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("_internal_snap")) {
        // Simulate Cloudflare Pages ASSETS normalizing `//_internal_snap/...` if Worker fails to block it!
        return new Response(JSON.stringify({ secret: "LEAKED_RAW_SNAPSHOT" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("<!doctype html><html><head><title>RP</title><meta name=\"description\" content=\"d\"></head><body><div id=\"root\"></div></body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    },
  } as unknown as Fetcher;

  return {
    ASSETS: assets,
    DB: {
      prepare: () => ({
        bind: () => ({
          first: async () => null,
          all: async () => ({ results: [] }),
          run: async () => ({ meta: {} }),
        }),
        all: async () => ({ results: [] }),
        first: async () => null,
      }),
    } as unknown as D1Database,
    SHIELD_SECRET: "test-anti-scrape-secret",
  } as unknown as Env;
}

describe("anti-scraping hardening (red-team regression tests)", () => {
  beforeEach(() => {
    resetApiRateLimitForTests();
  });

  it("blocks EVERY single/multi-slash, encoded, mixed-case, and dot-segment bypass to _internal_snap", async () => {
    const env = makeEnv();
    const attackPaths = [
      "/_internal_snap/core.json",
      "//_internal_snap/core.json",
      "///_internal_snap/stations.json",
      "/_INTERNAL_SNAP/core.json",
      "//_INTERNAL_SNAP/procurement-catalog.json",
      "/%5Finternal_snap/core.json",
      "/%255Finternal_snap/core.json",
      "/./_internal_snap/core.json",
      "/assets/../_internal_snap/core.json",
      "/.env",
      "/.git/config",
    ];

    for (const p of attackPaths) {
      expect(isForbiddenInternalPath(p), `isForbiddenInternalPath(${p})`).toBe(true);
      const res = await app.fetch(
        new Request(`https://agentied.work${p}`, {
          headers: { "User-Agent": BROWSER_UA },
        }),
        env,
      );
      expect(res.status, `GET ${p} must return 403`).toBe(403);
      const body = await res.text();
      expect(body).not.toContain("LEAKED_RAW_SNAPSHOT");
    }
  });

  it("rejects double-slash path confusion on /api/ routes", async () => {
    const env = makeEnv();
    const res = await app.fetch(
      new Request("https://agentied.work//api/v1/market", {
        headers: { "User-Agent": BROWSER_UA },
      }),
      env,
    );
    expect(res.status).toBe(400);
  });

  it("blocks modern scraper/AI-harvester UAs on both protected APIs and public feed/SLO endpoints", async () => {
    const env = makeEnv();
    for (const ua of [
      "python-requests/2.31.0",
      "GPTBot/1.0",
      "ClaudeBot/1.0",
      "FirecrawlAgent/1.0",
      "Scrapy/2.11",
      "curl-impersonate/0.6",
    ]) {
      expect(isScraperUserAgent(ua, { blockSearchBots: true }), ua).toBe(true);
      const feedRes = await app.fetch(
        new Request("https://agentied.work/api/v1/community/feed?limit=20", {
          headers: { "User-Agent": ua },
        }),
        env,
      );
      expect(feedRes.status, `community/feed with ${ua}`).toBe(403);

      const sloRes = await app.fetch(
        new Request("https://agentied.work/api/v1/quality/slo", {
          headers: { "User-Agent": ua },
        }),
        env,
      );
      expect(sloRes.status, `quality/slo with ${ua}`).toBe(403);
    }
  });

  it("blocks bare forged X-RP-Client session/ping without browser context and enforces 429 rate limit", async () => {
    const env = makeEnv();
    // Missing Accept-Language / Sec-Fetch-Site / Origin -> rejected
    const bare = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: {
          "User-Agent": BROWSER_UA,
          "X-RP-Client": "web-v2",
          "CF-Connecting-IP": "198.51.100.55",
        },
      }),
      env,
    );
    expect(bare.status).toBe(403);

    // Legitimate browser ping succeeds up to 15/min, then 429
    let lastStatus = 200;
    for (let i = 0; i < 16; i++) {
      const r = await app.fetch(
        new Request("https://agentied.work/api/v1/session/ping", {
          headers: {
            "User-Agent": BROWSER_UA,
            "X-RP-Client": "web-v2",
            "Sec-Fetch-Site": "same-origin",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "CF-Connecting-IP": "198.51.100.56",
          },
        }),
        env,
      );
      lastStatus = r.status;
      if (i < 15) expect(r.status).toBe(200);
    }
    expect(lastStatus).toBe(429);
  });

  it("enforces edge rate limit (429 + Retry-After) on bulk scraping of protected endpoints", async () => {
    const env = makeEnv();
    const seedReq = new Request("https://agentied.work/", {
      headers: { "User-Agent": BROWSER_UA, "CF-Connecting-IP": "198.51.100.77" },
    });
    const setCookie = await createSessionCookieHeader(seedReq, env);
    const cookiePair = setCookie.split(";")[0] ?? "";

    let throttledRes: Response | null = null;
    for (let i = 0; i < 47; i++) {
      const r = await app.fetch(
        new Request("https://agentied.work/api/v1/search?q=ds", {
          headers: {
            "User-Agent": BROWSER_UA,
            Cookie: cookiePair,
            "CF-Connecting-IP": "198.51.100.77",
          },
        }),
        env,
      );
      if (r.status === 429) {
        throttledRes = r;
        break;
      }
    }
    expect(throttledRes).not.toBeNull();
    expect(throttledRes?.headers.get("Retry-After")).toBeTruthy();
  });

  it("exposes hardened robots.txt blocking _internal_snap and AI harvesters while keeping SEO intact", async () => {
    const env = makeEnv();
    const res = await app.fetch(new Request("https://agentied.work/robots.txt"), env);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Disallow: /_internal_snap/");
    expect(text).toContain("User-agent: GPTBot");
    expect(text).toContain("User-agent: ClaudeBot");
    expect(text).toContain("User-agent: Bytespider");
    expect(text).toContain("Sitemap: https://agentied.work/sitemap.xml");
  });

  it("blocks spoofed datacenter Chromium UAs lacking browser hints and enforces tighter DC ASN caps (429)", async () => {
    const kvStore = new Map<string, string>();
    const env = {
      ...makeEnv(),
      AUTH_KV: {
        get: async (k: string) => kvStore.get(k) ?? null,
        put: async (k: string, v: string) => {
          kvStore.set(k, v);
        },
        delete: async (k: string) => {
          kvStore.delete(k);
        },
      } as unknown as KVNamespace,
    };

    const withCf = (req: Request, cf: Record<string, unknown>) => {
      Object.defineProperty(req, "cf", { value: cf, configurable: true });
      return req;
    };
    const awsCf = { asn: 16509, asOrganization: "AMAZON-02", httpProtocol: "HTTP/1.1" };

    // 1. Spoofed Chrome/131 from AWS ASN with zero browser hints -> 403 suspicious_client
    const seedReq = new Request("https://agentied.work/", {
      headers: { "User-Agent": BROWSER_UA, "CF-Connecting-IP": "54.239.1.10" },
    });
    const cookiePair = (await createSessionCookieHeader(seedReq, env)).split(";")[0] ?? "";

    const spoofRes = await app.fetch(
      withCf(
        new Request("https://agentied.work/api/v1/search?q=ds", {
          headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair, "CF-Connecting-IP": "54.239.1.10" },
        }),
        awsCf,
      ),
      env,
    );
    expect(spoofRes.status).toBe(403);
    expect(await spoofRes.json()).toMatchObject({ ok: false, error: "suspicious_client" });

    // 2. Datacenter session/ping capped at 4/min -> 5th returns 429
    let pingStatus = 200;
    for (let i = 0; i < 5; i++) {
      const r = await app.fetch(
        withCf(
          new Request("https://agentied.work/api/v1/session/ping", {
            headers: {
              "User-Agent": BROWSER_UA,
              "X-RP-Client": "web-v2",
              "Sec-Fetch-Site": "same-origin",
              "Accept-Language": "en-US",
              "CF-Connecting-IP": "54.239.1.11",
            },
          }),
          awsCf,
        ),
        env,
      );
      pingStatus = r.status;
      if (i < 4) expect(r.status).toBe(200);
    }
    expect(pingStatus).toBe(429);

    // 3. Datacenter anonymous data cap is 12/min, and 3 consecutive 429 strikes persist cross-PoP KV ban
    const dcSeed = new Request("https://agentied.work/", {
      headers: { "User-Agent": BROWSER_UA, "CF-Connecting-IP": "54.239.1.12" },
    });
    const dcCookie = (await createSessionCookieHeader(dcSeed, env)).split(";")[0] ?? "";
    let fortyNineHits = 0;
    for (let i = 0; i < 16; i++) {
      const r = await app.fetch(
        withCf(
          new Request("https://agentied.work/api/v1/search?q=a", {
            headers: {
              "User-Agent": BROWSER_UA,
              "Accept-Language": "en-US",
              Cookie: dcCookie,
              "CF-Connecting-IP": "54.239.1.12",
            },
          }),
          awsCf,
        ),
        env,
      );
      if (r.status === 429) fortyNineHits++;
    }
    expect(fortyNineHits).toBeGreaterThanOrEqual(3);
    // Simulate moving to a brand-new Cloudflare edge isolate (clear in-memory buckets): KV ban still blocks!
    resetApiRateLimitForTests();
    const afterIsolateReset = await app.fetch(
      withCf(
        new Request("https://agentied.work/api/v1/search?q=a", {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept-Language": "en-US",
            Cookie: dcCookie,
            "CF-Connecting-IP": "54.239.1.12",
          },
        }),
        awsCf,
      ),
      env,
    );
    expect(afterIsolateReset.status).toBe(429);
  });

  it("rejects deep pagination abuse (page > 200) and caps unique-site enumeration", async () => {
    const env = makeEnv();
    const seedReq = new Request("https://agentied.work/", {
      headers: { "User-Agent": BROWSER_UA, "CF-Connecting-IP": "198.51.100.88" },
    });
    const cookiePair = (await createSessionCookieHeader(seedReq, env)).split(";")[0] ?? "";

    // Deep pagination guard
    const deepRes = await app.fetch(
      new Request("https://agentied.work/api/v1/models?page=250", {
        headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair, "CF-Connecting-IP": "198.51.100.88" },
      }),
      env,
    );
    expect(deepRes.status).toBe(400);
    expect(await deepRes.json()).toMatchObject({ ok: false, error: "pagination_out_of_range" });

    // Anonymous unique-site enumeration capped at 25 unique sites / 10min
    let enumBlocked = false;
    for (let i = 1; i <= 27; i++) {
      const r = await app.fetch(
        new Request(`https://agentied.work/api/v1/sites/station-${i}.example.com`, {
          headers: { "User-Agent": BROWSER_UA, Cookie: cookiePair, "CF-Connecting-IP": "198.51.100.88" },
        }),
        env,
      );
      if (r.status === 429) {
        enumBlocked = true;
        expect(await r.json()).toMatchObject({ ok: false, error: "enumeration_limited" });
        break;
      }
    }
    expect(enumBlocked).toBe(true);
  });
});
