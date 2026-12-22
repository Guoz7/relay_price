import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";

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
import {
  DEFAULT_BUSINESS_CONTACT,
  DEFAULT_PRICE_SHIELD_POLICY,
  PRICE_SHIELD_KV_KEY,
  computeModelFloor,
  evaluateQuoteShield,
  invalidatePriceShieldCache,
  isDomainInShieldSet,
  isValidInquiryKind,
  listBusinessInquiries,
  loadPriceShieldPolicy,
  normalizePriceShieldPolicy,
  INQUIRY_ITEM_PREFIX,
} from "../lib/price-shield.js";
import { dispatchInquiryWebhook } from "../routes/vault-alerts.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ORIGIN = "https://agentied.work";

function makeKv(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const kv = {
    async get(key: string, type?: string) {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(key: string, value: string) {
      store.set(key, String(value));
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(opts?: { prefix?: string }) {
      const prefix = opts?.prefix ?? "";
      const keys = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .sort()
        .map((name) => ({ name }));
      return { keys, list_complete: true, cacheStatus: null };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
  return { kv, store };
}

function makeEnv(kv: KVNamespace, overrides: Partial<Env> = {}): Env {
  const unusedDb = {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() {
          throw new Error("D1_ERROR: unused");
        },
        async all() {
          throw new Error("D1_ERROR: unused");
        },
        async run() {
          throw new Error("D1_ERROR: unused");
        },
      };
    },
  } as unknown as D1Database;
  const assets = {
    async fetch() {
      return new Response(
        '<!doctype html><html lang="zh-CN"><head><title>RelayPrice</title></head><body><div id="root"></div></body></html>',
        { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    },
  } as unknown as Fetcher;
  return {
    DB: unusedDb,
    AUTH_KV: kv,
    ASSETS: assets,
    SHIELD_SECRET: "neutrality-test-secret",
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: ORIGIN,
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    ...overrides,
  } as Env;
}

beforeEach(() => {
  invalidatePriceShieldCache();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("price shield neutrality: legacy KV fixtures are normalised to a safe, identity-free policy", () => {
  const LEGACY_KV_POLICY = {
    enabled: true,
    mode: "silent",
    showShieldedCount: false,
    marketFloorEnabled: true,
    marketMedianRatio: 0.4,
    benchmarkEnabled: true,
    benchmarkDomain: "agentied.top",
    benchmarkRatio: 0.9,
    whitelistDomains: ["thirdparty.example"],
    blacklistDomains: ["scam.example"],
    subscriberBypassEnabled: true,
    subscriberUsernames: ["admin@agentied.work"],
    businessContact: {
      headline: "Pro \u4f1a\u5458\u9650\u65f6\u4f18\u60e0",
      subline: "\u00a5199/\u5e74 \u4f1a\u5458\u89e3\u9501\u5168\u90e8",
      subscriptionLabel: "\u00a5199/\u5e74 \u4f1a\u5458",
      subscriptionNote: "\u5408\u4f5c\u6b63\u89c4\u4f01\u4e1a\u4e3b\u4f53",
      email: "ops@example.com",
      qqGroup: "123",
      wechat: "",
      telegram: "",
    },
    updatedAt: "2026-11-01T00:00:00Z",
  };

  it("drops benchmark / subscriber-bypass fields and maps the retired silent mode to aggregate", () => {
    const policy = normalizePriceShieldPolicy(LEGACY_KV_POLICY);
    const json = JSON.stringify(policy);
    expect(policy.mode).toBe("aggregate");
    expect("benchmarkEnabled" in policy).toBe(false);
    expect("benchmarkDomain" in policy).toBe(false);
    expect("benchmarkRatio" in policy).toBe(false);
    expect("subscriberBypassEnabled" in policy).toBe(false);
    expect("subscriberUsernames" in policy).toBe(false);
    expect(json).not.toMatch(/benchmark|subscriber/i);
    expect(json).not.toContain("admin@agentied.work");
    // Legitimate fields survive untouched.
    expect(policy.marketFloorEnabled).toBe(true);
    expect(policy.blacklistDomains).toEqual(["scam.example"]);
    expect(policy.businessContact.email).toBe("ops@example.com");
  });

  it("replaces retired paid-membership copy stored in KV with the neutral defaults", () => {
    const policy = normalizePriceShieldPolicy(LEGACY_KV_POLICY);
    const copy = JSON.stringify(policy.businessContact);
    expect(copy).not.toContain("199");
    expect(copy).not.toContain("\u4f1a\u5458");
    expect(copy).not.toContain("\u5408\u4f5c\u6b63\u89c4\u4f01\u4e1a\u4e3b\u4f53");
    expect(policy.businessContact.headline).toBe(DEFAULT_BUSINESS_CONTACT.headline);
    expect(policy.businessContact.subline).toBe(DEFAULT_BUSINESS_CONTACT.subline);
    expect("subscriptionLabel" in policy.businessContact).toBe(false);
    expect("subscriptionNote" in policy.businessContact).toBe(false);
  });

  it("loadPriceShieldPolicy applies the same normalisation to a legacy blob read from AUTH_KV", async () => {
    const { kv } = makeKv({ [PRICE_SHIELD_KV_KEY]: JSON.stringify(LEGACY_KV_POLICY) });
    const policy = await loadPriceShieldPolicy(makeEnv(kv));
    expect(policy.mode).toBe("aggregate");
    expect(JSON.stringify(policy)).not.toMatch(/benchmark|subscriber/i);
  });

  it("an unknown stored mode is never treated as a silent filter", () => {
    expect(normalizePriceShieldPolicy({ mode: "totally-unknown" }).mode).toBe("aggregate");
    expect(normalizePriceShieldPolicy({ mode: "masked_rows" }).mode).toBe("masked_rows");
    expect(normalizePriceShieldPolicy({}).mode).toBe(DEFAULT_PRICE_SHIELD_POLICY.mode);
  });

  it("the default policy exempts nobody: empty whitelist, no blacklist, market floor off", () => {
    expect(DEFAULT_PRICE_SHIELD_POLICY.whitelistDomains).toEqual([]);
    expect(DEFAULT_PRICE_SHIELD_POLICY.blacklistDomains).toEqual([]);
    expect(DEFAULT_PRICE_SHIELD_POLICY.marketFloorEnabled).toBe(false);
    const contact = JSON.stringify(DEFAULT_BUSINESS_CONTACT);
    expect(contact).not.toContain("199");
    expect(contact).not.toContain("\u4f1a\u5458");
    expect(contact).not.toContain("\u5408\u4f5c\u6b63\u89c4\u4f01\u4e1a\u4e3b\u4f53");
  });

  it("R1: whitelistDomains in a legacy KV blob NEVER exempts agentied.top from the low-price watch tag", async () => {
    const legacyWithSelfWhitelist = {
      ...LEGACY_KV_POLICY,
      whitelistDomains: ["agentied.top", "api.odys.work"],
      blacklistDomains: [],
    };
    const { kv } = makeKv({ [PRICE_SHIELD_KV_KEY]: JSON.stringify(legacyWithSelfWhitelist) });
    const policy = await loadPriceShieldPolicy(makeEnv(kv));
    const floor = computeModelFloor(policy, 100);
    expect(floor.effectiveFloorCny).toBe(40);

    const verdict = evaluateQuoteShield(policy, "agentied.top", 10, false, floor);
    expect(verdict).toEqual({ shielded: false, watch: true, reason: "below_market_floor" });
  });
});

describe("price shield neutrality: identical quotes get identical treatment regardless of operator identity", () => {
  const policy = normalizePriceShieldPolicy({
    marketFloorEnabled: true,
    marketMedianRatio: 0.4,
    blacklistDomains: ["scam.example"],
  });
  const floor = computeModelFloor(policy, 100);

  it("computeModelFloor only depends on the public market median", () => {
    expect(floor.marketFloorCny).toBe(40);
    expect(floor.effectiveFloorCny).toBe(40);
    expect(floor.basis).toBe("market_median");
    expect(computeModelFloor(DEFAULT_PRICE_SHIELD_POLICY, 100).effectiveFloorCny).toBe(0);
  });

  it("a self-operated domain and a third-party domain get the exact same verdict for the same quote", () => {
    const cases: Array<[number | null, boolean, number | null]> = [
      [5, false, null], // far below market floor
      [60, false, null], // healthy
      [null, false, 0.01], // ultra-low per-call
      [0, true, null], // free
    ];
    for (const [mon, isFree, call] of cases) {
      const own = evaluateQuoteShield(policy, "agentied.top", mon, isFree, floor, call);
      const own2 = evaluateQuoteShield(policy, "api.odys.work", mon, isFree, floor, call);
      const third = evaluateQuoteShield(policy, "thirdparty.example", mon, isFree, floor, call);
      expect(own).toEqual(third);
      expect(own2).toEqual(third);
    }
  });

  it("below-floor quotes land in the visible low-price observation zone, never in the hard shield", () => {
    const verdict = evaluateQuoteShield(policy, "thirdparty.example", 5, false, floor, null);
    expect(verdict).toEqual({ shielded: false, watch: true, reason: "below_market_floor" });
    const perCall = evaluateQuoteShield(policy, "thirdparty.example", null, false, floor, 0.01);
    expect(perCall).toEqual({ shielded: false, watch: true, reason: "below_market_floor" });
  });

  it("only an explicit blacklist hard-shields, and it beats any whitelist entry (no identity is exempt)", () => {
    const wl = normalizePriceShieldPolicy({
      blacklistDomains: ["agentied.top", "scam.example"],
      whitelistDomains: ["agentied.top", "scam.example"],
    });
    for (const dom of ["agentied.top", "scam.example", "sub.scam.example"]) {
      expect(evaluateQuoteShield(wl, dom, 50, false, computeModelFloor(wl, 100))).toEqual({
        shielded: true,
        watch: false,
        reason: "blacklist",
      });
      expect(isDomainInShieldSet(dom, wl, { domains: new Set() })).toBe(true);
    }
    expect(isDomainInShieldSet("thirdparty.example", wl, { domains: new Set() })).toBe(false);
  });
});

describe("B2B inquiries: retired subscription kind + instant operator webhook", () => {
  const HOOK = "https://open.feishu.cn/open-apis/bot/v2/hook/lead-test-token";

  async function postInquiry(env: Env, body: Record<string, unknown>) {
    return app.fetch(
      new Request(`${ORIGIN}/api/v1/inquiries`, {
        method: "POST",
        headers: { "User-Agent": BROWSER_UA, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      env,
    );
  }

  it("isValidInquiryKind only accepts enterprise | business | whitelist", () => {
    expect(isValidInquiryKind("enterprise")).toBe(true);
    expect(isValidInquiryKind("business")).toBe(true);
    expect(isValidInquiryKind("whitelist")).toBe(true);
    expect(isValidInquiryKind("subscription")).toBe(false);
    expect(isValidInquiryKind(undefined)).toBe(false);
  });

  it("rejects a new subscription submission with 400 kind_retired and stores nothing", async () => {
    const { kv, store } = makeKv();
    const res = await postInquiry(makeEnv(kv), {
      kind: "subscription",
      contact: "buyer@corp.cn",
      message: "\u60f3\u4e70\u4f1a\u5458",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, code: "kind_retired" });
    expect(Array.from(store.keys()).some((k) => k.startsWith(INQUIRY_ITEM_PREFIX))).toBe(false);
  });

  it("still lists historical KV records that carry kind=subscription", async () => {
    const legacy = {
      id: "inq_legacy_1",
      kind: "subscription",
      contact: "old@corp.cn",
      organization: "",
      domain: "",
      message: "\u5386\u53f2\u7ebf\u7d22",
      username: null,
      status: "new",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    const { kv } = makeKv({ [`${INQUIRY_ITEM_PREFIX}${legacy.id}`]: JSON.stringify(legacy) });
    const rows = await listBusinessInquiries(makeEnv(kv));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe("subscription");
    expect(rows[0]?.contact).toBe("old@corp.cn");
  });

  it("stores an enterprise lead in D1 and pushes a safe metadata-only summary (no plaintext contact/note) to the operator webhook", async () => {
    const { kv } = makeKv();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ code: 0 }), { status: 200 }));
    const env = makeEnv(kv, { DB: makeIntakeD1(), INQUIRY_WEBHOOK_URL: HOOK });
    const res = await postInquiry(env, {
      kind: "enterprise",
      contact: "cto@corp.cn",
      organization: "Corp Ltd",
      budget: "\u6708\u9884\u7b97 2 \u4e07",
      invoiceType: "\u589e\u503c\u7a0e\u4e13\u7968",
      sourcePage: "/business",
      message: "\u9700\u8981 DeepSeek \u6309\u91cf\u91c7\u8d2d\u4e0e\u5bf9\u516c\u5408\u540c",
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { ok: boolean; accepted: boolean; receiptState: string; id: string };
    expect(body.ok).toBe(true);
    expect(body.accepted).toBe(true);
    expect(body.receiptState).toBe("queued_d1");
    await new Promise((r) => setTimeout(r, 25));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe(HOOK);
    const sent = String((init as RequestInit).body);
    expect(sent).toContain(body.id);
    expect(sent).toContain("/admin?tab=inbox&item=");
    expect(sent).not.toContain("cto@corp.cn");
    expect(sent).not.toContain("\u5bf9\u516c\u5408\u540c");
  });

  it("does nothing when no webhook is configured, and never calls an SSRF / plain-http target", async () => {
    const { kv } = makeKv();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const record = {
      id: "inq_x",
      kind: "business" as const,
      contact: "a@b.cn",
      organization: "",
      domain: "",
      message: "hello world",
      username: null,
      status: "new" as const,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    expect(await dispatchInquiryWebhook(makeEnv(kv), record)).toBeNull();
    for (const bad of [
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/hook",
      "https://10.0.0.8/hook",
      "http://open.feishu.cn/open-apis/bot/v2/hook/insecure",
    ]) {
      const r = await dispatchInquiryWebhook(makeEnv(kv, { INQUIRY_WEBHOOK_URL: bad }), record);
      expect(r?.delivered).toBe(false);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("falls back to ALERT_WEBHOOK_URL when INQUIRY_WEBHOOK_URL is unset", async () => {
    const { kv } = makeKv();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const r = await dispatchInquiryWebhook(makeEnv(kv, { ALERT_WEBHOOK_URL: HOOK }), {
      id: "inq_y",
      kind: "whitelist",
      contact: "a@b.cn",
      organization: "",
      domain: "x.example",
      message: "\u7533\u8bc9\u590d\u6838",
      username: null,
      status: "new",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(r?.delivered).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("routing: /membership is retired in favour of the free Verification Plaza", () => {
  it("GET /membership and /membership/ 301 to /community and keep the query string", async () => {
    const { kv } = makeKv();
    for (const path of ["/membership?ref=nav", "/membership/?ref=nav"]) {
      const res = await app.fetch(
        new Request(`${ORIGIN}${path}`, { redirect: "manual", headers: { "User-Agent": BROWSER_UA } }),
        makeEnv(kv),
      );
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe("/community?ref=nav");
    }
  });

  it("wrangler run_worker_first routes /community(/*) and keeps /membership(/*) for the 301", () => {
    const raw = readFileSync(fileURLToPath(new URL("../../wrangler.jsonc", import.meta.url)), "utf8");
    for (const p of ["/community", "/community/*", "/membership", "/membership/*"]) {
      expect(raw).toContain(`"${p}"`);
    }
  });
});
