import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { DEFAULT_BUSINESS_CONTACT } from "../lib/price-shield.js";

const INTAKE_MIGRATION_SQL = readFileSync(
  new URL("../../migrations/0013_intake_inbox.sql", import.meta.url),
  "utf8",
);
const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (loc: string) => {
    exec: (sql: string) => void;
    prepare: (sql: string) => {
      all: (...params: unknown[]) => unknown[];
      run: (...params: unknown[]) => { changes: number | bigint };
    };
  };
};

function makeIntakeD1(): D1Database {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(INTAKE_MIGRATION_SQL);
  const runSingle = (sql: string, params: unknown[]) => {
    const stmt = raw.prepare(sql);
    if (sql.trim().toUpperCase().startsWith("SELECT")) {
      return { success: true as const, results: stmt.all(...(params as never[])), meta: { changes: 0 } };
    }
    const info = stmt.run(...(params as never[]));
    return { success: true as const, results: [], meta: { changes: Number(info.changes ?? 0) } };
  };
  const makeStmt = (sql: string, params: unknown[] = []) => ({
    sql,
    params,
    bind(...next: unknown[]) {
      return makeStmt(sql, next);
    },
    async first() {
      return runSingle(sql, params).results[0] ?? null;
    },
    async all() {
      return runSingle(sql, params);
    },
    async run() {
      return runSingle(sql, params);
    },
  });
  return {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(stmts: Array<{ sql: string; params: unknown[] }>) {
      raw.exec("BEGIN IMMEDIATE");
      try {
        const out = stmts.map((s) => runSingle(s.sql, s.params));
        raw.exec("COMMIT");
        return out;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ORIGIN = "https://agentied.work";

function makeKv(): KVNamespace {
  const store = new Map<string, string>();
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
    async list() {
      return { keys: [], list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
}

function makeUnusedDb(): D1Database {
  const err = new Error("D1_ERROR: mocked DB unused");
  return {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          throw err;
        },
        async all() {
          throw err;
        },
        async run() {
          throw err;
        },
      };
    },
  } as unknown as D1Database;
}

function makeEnv(): Env {
  const assets = {
    async fetch(input: Request | string | URL) {
      const u = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
      if (u.pathname === "/index.html") {
        return new Response(
          '<!doctype html><html lang="zh-CN"><head><title>RelayPrice</title><meta name="description" content="default" /></head><body><div id="root"></div></body></html>',
          { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      }
      return new Response("not found", { status: 404 });
    },
  } as unknown as Fetcher;
  return {
    DB: makeUnusedDb(),
    AUTH_KV: makeKv(),
    ASSETS: assets,
    SHIELD_SECRET: "ia-routes-test-secret",
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: ORIGIN,
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
  } as Env;
}

async function get(path: string, init?: RequestInit): Promise<Response> {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      redirect: "manual",
      ...init,
      headers: { "User-Agent": BROWSER_UA, ...(init?.headers ?? {}) },
    }),
    makeEnv(),
  );
}

function stripJsonc(src: string): string {
  return src
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str: string | undefined) => str ?? "")
    .replace(/,(\s*[}\]])/g, "$1");
}

function matchesRunWorkerFirst(pattern: string, pathname: string): boolean {
  if (pattern.endsWith("/*")) return pathname.startsWith(pattern.slice(0, -1));
  return pattern === pathname;
}

describe("IA routes: /api landing, legacy redirects, SEO surface", () => {
  it("GET /api returns 200 HTML with canonical /api and the honest trial-channel title", async () => {
    const res = await get("/api");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN}/api" />`);
    expect(html).toContain("中转雷达 API · DeepSeek / Claude / GPT 统一聚合接口");
    expect(html).toContain("按量余额充值");
    // Must not leak internal upstream domains or retired wording on /api SSR metadata.
    expect(html).not.toContain("agentied.top");
    expect(html).not.toContain("Odys");
    expect(html).not.toContain("主备");
    expect(html).not.toContain("One-Key");
    expect(html).not.toContain("1:1");
    expect(html).not.toContain("高稳");
    expect(html).not.toContain("增值税专票");
  });

  it("GET /api/ 301-redirects to /api and keeps the query string", async () => {
    const res = await get("/api/");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/api");
    const withQuery = await get("/api/?ref=x");
    expect(withQuery.status).toBe(301);
    expect(withQuery.headers.get("location")).toBe("/api?ref=x");
  });

  it("GET /api/xyz and POST /api return the JSON 404, not the SPA", async () => {
    const getRes = await get("/api/xyz");
    expect(getRes.status).toBe(404);
    expect(await getRes.json()).toMatchObject({ ok: false, error: "not_found" });

    const postRes = await get("/api", { method: "POST", body: "{}" });
    expect(postRes.status).toBe(404);
    expect(await postRes.json()).toMatchObject({ ok: false, error: "not_found", path: "/api" });
  });

  it("keeps /api/health and POST /api/verify routed to their own handlers", async () => {
    const health = await get("/api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, service: "relay-price-v2" });

    const verify = await get("/api/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const verifyBody = (await verify.text()).slice(0, 500);
    expect(verifyBody).not.toContain('"error":"not_found"');
  });

  it("redirects /one-key to /api and /sla to /business with query strings preserved", async () => {
    const oneKey = await get("/one-key?ref=x");
    expect(oneKey.status).toBe(301);
    expect(oneKey.headers.get("location")).toBe("/api?ref=x");

    const sla = await get("/sla/");
    expect(sla.status).toBe(301);
    expect(sla.headers.get("location")).toBe("/business");
  });

  it("registers every declarative legacy redirect for both `x` and `x/` and keeps the query", async () => {
    const table: Array<[string, string]> = [
      ["/leaderboard", "/stations"],
      ["/calc", "/compare"],
      ["/trial", "/trust"],
      ["/start", "/"],
      ["/scenes", "/stations"],
      ["/en", "/"],
      ["/family", "/models"],
      ["/one-key", "/api"],
      ["/sla", "/business"],
    ];
    for (const [from, to] of table) {
      for (const path of [from, `${from}/`]) {
        const plain = await get(path);
        expect(plain.status, `${path} status`).toBe(301);
        expect(plain.headers.get("location"), `${path} location`).toBe(to);

        const withQuery = await get(`${path}?utm=1&a=b`);
        expect(withQuery.status, `${path}?query status`).toBe(301);
        expect(withQuery.headers.get("location"), `${path}?query location`).toBe(`${to}?utm=1&a=b`);
      }
    }
    const family = await get("/family/gpt");
    expect(family.status).toBe(301);
    expect(family.headers.get("location")).toBe("/models");
    const changesXml = await get("/changes.xml");
    expect(changesXml.status).toBe(301);
    expect(changesXml.headers.get("location")).toBe("/changes");
  });

  it("accepts the certification/cooperation kind used by the advertise form and persists its receipt to D1", async () => {
    const source = readFileSync(new URL("../../../web/src/pages/AdvertisePage.tsx", import.meta.url), "utf8");
    const kind = source.match(/kind:\s*"([^"\n]+)"/)?.[1];
    expect(kind).toBe("认证与合作");
    const env = { ...makeEnv(), DB: makeIntakeD1() };
    const response = await app.fetch(new Request(`${ORIGIN}/api/v1/submit`, {
      method: "POST",
      headers: { "User-Agent": BROWSER_UA, "Content-Type": "application/json" },
      body: JSON.stringify({ kind, domain: "cooperation.example", contact: "local-test@example.com", note: "Local contract check" }),
    }), env);
    expect(response.status).toBe(200);
    const body = await response.json() as { ok: boolean; accepted: boolean; receiptState: string; ticketId: string; storedInKv: boolean };
    expect(body.ok).toBe(true);
    expect(body.accepted).toBe(true);
    expect(body.receiptState).toBe("queued_d1");
    expect(body.storedInKv).toBe(false);
    const row = await env.DB.prepare("SELECT kind, domain, status FROM intake_items WHERE external_id = ?").bind(body.ticketId).first<{ kind: string; domain: string; status: string }>();
    expect(row).toEqual({ kind, domain: "cooperation.example", status: "queued" });

    const rejected = await app.fetch(new Request(`${ORIGIN}/api/v1/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "unsupported-kind", domain: "cooperation.example" }),
    }), env);
    expect(rejected.status).toBe(400);
  });

  it("robots.txt keeps `Disallow: /api/` and never emits a bare `Disallow: /api` line", async () => {
    const res = await get("/robots.txt");
    expect(res.status).toBe(200);
    const lines = (await res.text()).split(/\r?\n/).map((l) => l.trim());
    expect(lines).toContain("Disallow: /api/");
    expect(lines).not.toContain("Disallow: /api");
  });

  it("sitemap.xml and llms.txt expose /api, /business and /community but not /membership, /one-key or /sla", async () => {
    const sm = await (await get("/sitemap.xml")).text();
    expect(sm).toContain(`<loc>${ORIGIN}/api</loc>`);
    expect(sm).toContain(`<loc>${ORIGIN}/business</loc>`);
    expect(sm).toContain(`<loc>${ORIGIN}/community</loc>`);
    expect(sm).not.toContain("membership");
    expect(sm).not.toContain("/one-key");
    expect(sm).not.toContain("/sla<");

    const llms = await (await get("/llms.txt")).text();
    expect(llms).toContain(`${ORIGIN}/api`);
    expect(llms).toContain(`${ORIGIN}/business`);
    expect(llms).toContain(`${ORIGIN}/community`);
    expect(llms).not.toContain("membership");
    expect(llms).not.toContain("/one-key");
    expect(llms).not.toContain("/sla");
    expect(llms).not.toContain("One-Key");
  });

  it("/business and /community SEO use canonical URLs; /membership 301-redirects to /community", async () => {
    const business = await (await get("/business")).text();
    expect(business).toContain(`<link rel="canonical" href="${ORIGIN}/business" />`);
    expect(business).toContain("企业采购（按量洽谈）与规范开票 · 认证入驻 / 申诉复核");
    expect(business).toContain("按「三流一致」规范开具发票");
    expect(business).toContain("工作日内响应");
    for (const banned of ["¥199", "会员", "合规开票", "增值税专票"]) {
      expect(business, `/business must not contain ${banned}`).not.toContain(banned);
    }

    const membership = await get("/membership");
    expect(membership.status).toBe(301);
    expect(membership.headers.get("location")).toBe("/community");
    const membershipQ = await get("/membership?ref=x");
    expect(membershipQ.status).toBe(301);
    expect(membershipQ.headers.get("location")).toBe("/community?ref=x");

    const community = await get("/community");
    expect(community.status).toBe(200);
    const communityHtml = await community.text();
    expect(communityHtml).toContain(`<link rel="canonical" href="${ORIGIN}/community" />`);
    expect(communityHtml).toContain("实测广场");
  });

  it("wrangler run_worker_first covers every static sitemap <loc> (assets layer must not swallow Worker routes)", async () => {
    const wranglerPath = fileURLToPath(new URL("../../wrangler.jsonc", import.meta.url));
    const config = JSON.parse(stripJsonc(readFileSync(wranglerPath, "utf8"))) as {
      assets: { run_worker_first: string[] };
    };
    const patterns = config.assets.run_worker_first;
    expect(Array.isArray(patterns)).toBe(true);

    const xml = await (await get("/sitemap.xml")).text();
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]!).pathname);
    expect(locs.length).toBeGreaterThan(10);

    const uncovered = locs.filter((p) => !patterns.some((pat) => matchesRunWorkerFirst(pat, p)));
    expect(uncovered, `sitemap paths missing from run_worker_first: ${uncovered.join(", ")}`).toEqual([]);

    // Routes whose Worker-side logic (SEO / 301 / JSON 404) would be bypassed if absent.
    for (const required of [
      "/api",
      "/api/*",
      "/one-key",
      "/one-key/*",
      "/sla",
      "/sla/*",
      "/business",
      "/business/*",
      "/membership",
      "/membership/*",
      "/community",
      "/community/*",
      "/setup",
      "/setup/*",
      "/playground",
      "/playground/*",
      "/governance",
      "/governance/*",
    ]) {
      expect(patterns, `run_worker_first must include ${required}`).toContain(required);
    }
  });
});

describe("Business-contact defaults (identity-neutral, no paid membership)", () => {
  it("carries no membership / paid-plan fields or copy", () => {
    const contact = DEFAULT_BUSINESS_CONTACT as unknown as Record<string, unknown>;
    expect(contact.subscriptionLabel).toBeUndefined();
    expect(contact.subscriptionNote).toBeUndefined();
    const corpus = JSON.stringify(DEFAULT_BUSINESS_CONTACT);
    for (const banned of ["¥199", "会员", "合作正规企业主体"]) {
      expect(corpus, `must not contain "${banned}"`).not.toContain(banned);
    }
  });

  it("never carries retired or unverifiable marketing claims", () => {
    const corpus = JSON.stringify([DEFAULT_BUSINESS_CONTACT]);
    for (const banned of [
      "¥29",
      "封顶 ¥240",
      "回本",
      "省心会员",
      "高峰专线",
      "专线优先",
      "返额度",
      "优先实测",
      "一键导出客户端配置",
      "优先人工排障",
      "升级 Pro",
      "每小时",
      "即时",
      "实时",
      "Pro 效率工具",
    ]) {
      expect(corpus, `must not contain "${banned}"`).not.toContain(banned);
    }
  });

  it("exposes the new neutral enterprise / business labels and a bounded subline", () => {
    expect(DEFAULT_BUSINESS_CONTACT.enterpriseLabel).toBe("企业采购（按量洽谈 / 规范开票）");
    expect(DEFAULT_BUSINESS_CONTACT.businessLabel).toBe("认证入驻 / 申诉复核");
    expect(DEFAULT_BUSINESS_CONTACT.subline).toContain("三流一致");
    expect(DEFAULT_BUSINESS_CONTACT.subline.length).toBeLessThanOrEqual(360);
  });
});
