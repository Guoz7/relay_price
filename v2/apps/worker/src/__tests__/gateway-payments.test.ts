import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import {
  computeCustomPayWebhookSignature,
  md5Hex,
  resolvePaymentConfig,
  settlePaymentOrderAtomically,
  signEpayParams,
  verifyEpaySignature,
} from "../lib/gateway-payments.js";
import { MICRO_PER_CNY, sha256Hex } from "../lib/gateway-store.js";
import { resetApiRateLimitForTests } from "../lib/shield.js";
import {
  resetGatewayPayRateLimitForTests,
  resetGatewayRedeemRateLimitForTests,
} from "../routes/gateway-account.js";

const MIGRATION_0016_SQL = readFileSync(
  new URL("../../migrations/0016_unified_gateway.sql", import.meta.url),
  "utf8",
);
const MIGRATION_0017_SQL = readFileSync(
  new URL("../../migrations/0017_gateway_payments.sql", import.meta.url),
  "utf8",
);

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    exec: (sql: string) => void;
    prepare: (sql: string) => {
      get: (...args: unknown[]) => unknown;
      all: (...args: unknown[]) => unknown[];
      run: (...args: unknown[]) => { changes?: number | bigint };
    };
    close: () => void;
  };
};

const SITE_ORIGIN = "https://agentied.work";
const ADMIN_SECRET = "gateway-pay-admin-secret-2026";
const SHIELD_SECRET = "gateway-pay-shield-secret-2026";
const EPAY_URL = "https://pay.gateway.example";
const EPAY_PID = "10088";
const EPAY_KEY = "super-secret-epay-merchant-key-xyz987";
const WEBHOOK_SECRET = "super-secret-custom-hmac-webhook-key-abc123";

function createSqlitePaymentDb() {
  const sqlite = new DatabaseSync(":memory:");
  // Apply migrations twice to verify 100% idempotency
  sqlite.exec(MIGRATION_0016_SQL);
  sqlite.exec(MIGRATION_0016_SQL);
  sqlite.exec(MIGRATION_0017_SQL);
  sqlite.exec(MIGRATION_0017_SQL);

  const runSingle = (sql: string, bound: unknown[]) => {
    const trimmed = sql.trim().toUpperCase();
    const prep = sqlite.prepare(sql);
    if (trimmed.startsWith("SELECT")) {
      const rows = prep.all(...bound);
      return { success: true as const, results: rows, meta: { changes: 0 } };
    }
    const info = prep.run(...bound);
    return {
      success: true as const,
      results: [] as unknown[],
      meta: { changes: Number(info?.changes ?? 0) },
    };
  };

  interface MockStmt {
    sql: string;
    bound: unknown[];
    bind: (...args: unknown[]) => MockStmt;
    first: () => Promise<unknown>;
    all: () => Promise<{ success: true; results: unknown[]; meta: { changes: number } }>;
    run: () => Promise<{ success: true; results: unknown[]; meta: { changes: number } }>;
  }

  const makeStmt = (sql: string, bound: unknown[] = []): MockStmt => ({
    sql,
    bound,
    bind(...args: unknown[]) {
      return makeStmt(sql, args);
    },
    async first() {
      const row = sqlite.prepare(sql).get(...bound);
      return row ?? null;
    },
    async all() {
      return runSingle(sql, bound);
    },
    async run() {
      return runSingle(sql, bound);
    },
  });

  const db = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(stmts: MockStmt[]) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const out = stmts.map((s) => runSingle(s.sql, s.bound));
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;

  return { db, sqlite, close: () => sqlite.close() };
}

function createMemoryKv() {
  const store = new Map<string, string>();
  const kv = {
    async get(key: string, type?: string) {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key: string, value: string) {
      store.set(key, String(value));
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

async function seedMainSiteSession(
  kv: KVNamespace,
  username: string,
  token = `rp_pay_sess_${username}_${"b".repeat(32)}`,
): Promise<string> {
  const hash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString();
  await kv.put(`s:${hash}`, JSON.stringify({ username, expires_at: expiresAt }));
  return token;
}

function makeEnv(db: D1Database, kv: KVNamespace, extra?: Partial<Env>): Env {
  return {
    DB: db,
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
    SHIELD_SECRET,
    ADMIN_SECRET,
    ...extra,
  } as Env;
}

function makeEpayEnv(db: D1Database, kv: KVNamespace, extra?: Partial<Env>): Env {
  return makeEnv(db, kv, {
    PAY_PROVIDER: "epay",
    PAY_EPAY_URL: EPAY_URL,
    PAY_EPAY_PID: EPAY_PID,
    PAY_EPAY_KEY: EPAY_KEY,
    PAY_EPAY_MODE: "submit",
    PAY_CHANNELS: "alipay,wxpay",
    PAY_MIN_CNY: "1",
    PAY_MAX_CNY: "10000",
    PAY_PRESETS_CNY: "10,30,50,100,500",
    PAY_CARD_SHOP_URL: "https://shop.example.com/cards",
    ...extra,
  });
}

function spyFetch() {
  return vi.spyOn(globalThis, "fetch");
}

type FetchSpy = ReturnType<typeof spyFetch>;

describe("Online Payment & Recharge API (Gateway Payments)", () => {
  let dbCtx: ReturnType<typeof createSqlitePaymentDb>;
  let kvCtx: ReturnType<typeof createMemoryKv>;
  let fetchSpy: FetchSpy;

  beforeEach(() => {
    resetApiRateLimitForTests();
    resetGatewayRedeemRateLimitForTests();
    resetGatewayPayRateLimitForTests();
    dbCtx = createSqlitePaymentDb();
    kvCtx = createMemoryKv();
    fetchSpy = spyFetch();
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    dbCtx.close();
  });

  it("matches official RFC 1321 MD5 test vectors, UTF-8 Chinese strings, and canonical Epay sign/verify with tamper detection", async () => {
    // Official RFC 1321 Section A.5 test suite
    const vectors: ReadonlyArray<readonly [string, string]> = [
      ["", "d41d8cd98f00b204e9800998ecf8427e"],
      ["a", "0cc175b9c0f1b6a831c399e269772661"],
      ["abc", "900150983cd24fb0d6963f7d28e17f72"],
      ["message digest", "f96b697d7cb7938d525a2f31aaf161d0"],
      ["abcdefghijklmnopqrstuvwxyz", "c3fcd3d76192e4007dfb496cca67e13b"],
      [
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
        "d174ab98d277d9f5a5611c2c9f419d9f",
      ],
      [
        "12345678901234567890123456789012345678901234567890123456789012345678901234567890",
        "57edf4a22be3c955ac49da2e2107b67a",
      ],
    ];
    for (const [input, expected] of vectors) {
      expect(md5Hex(input), `RFC1321: ${input}`).toBe(expected);
    }

    // Cross-check multi-byte UTF-8 and block boundaries against Node crypto
    for (const sample of [
      "中转雷达 API 充值",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(63),
      "a".repeat(64),
      "a".repeat(65),
      "money=10.00&name=中转雷达 API 充值&out_trade_no=RP20261223000001ABCDEF123456&pid=10088key",
    ]) {
      const nodeMd5 = createHash("md5").update(sample, "utf8").digest("hex");
      expect(md5Hex(sample)).toBe(nodeMd5);
    }

    // Canonical Epay sign/verify: excludes sign, sign_type, empty values; ASCII code point order
    const params: Record<string, string> = {
      pid: EPAY_PID,
      type: "alipay",
      out_trade_no: "RP20261223120000AABBCCDDEEFF",
      name: "中转雷达 API 充值",
      money: "10.00",
      Z_extra: "upper-before-lower",
      empty_ignored: "",
      sign_type: "MD5",
      sign: "should-be-ignored-when-signing",
    };
    const sig = signEpayParams(params, EPAY_KEY);
    const expectedCanonical =
      `Z_extra=upper-before-lower&money=10.00&name=中转雷达 API 充值&out_trade_no=RP20261223120000AABBCCDDEEFF&pid=${EPAY_PID}&type=alipay${EPAY_KEY}`;
    expect(sig).toBe(createHash("md5").update(expectedCanonical, "utf8").digest("hex"));

    const signed = { ...params, sign: sig, sign_type: "MD5" };
    expect(await verifyEpaySignature(signed, EPAY_KEY)).toBe(true);
    // Tamper detection
    expect(await verifyEpaySignature({ ...signed, money: "0.01" }, EPAY_KEY)).toBe(false);
    expect(await verifyEpaySignature({ ...signed, pid: "99999" }, EPAY_KEY)).toBe(false);
    expect(await verifyEpaySignature(signed, "wrong-key")).toBe(false);
    expect(await verifyEpaySignature({ ...signed, sign_type: "RSA" }, EPAY_KEY)).toBe(false);
    expect(await verifyEpaySignature({ ...signed, sign: "not-hex" }, EPAY_KEY)).toBe(false);
  });

  it("returns 503 payment_not_configured with 0 DB rows when unconfigured, exposes honest catalog, and blocks SSRF payment URLs", async () => {
    const env = makeEnv(dbCtx.db, kvCtx.kv);
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    const catRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/gateway/catalog`), env);
    expect(catRes.status).toBe(200);
    const cat = (await catRes.json()) as {
      rechargeNotice: {
        supportQq: string;
        cardShopUrl: string | null;
        onlinePayAvailable: boolean;
        channels: string[];
        presetsCny: number[];
        minCny: number;
        maxCny: number;
      };
    };
    expect(cat.rechargeNotice).toEqual({
      supportQq: "547366488",
      cardShopUrl: null,
      onlinePayAvailable: false,
      channels: [],
      presetsCny: [10, 30, 50, 100, 500],
      minCny: 1,
      maxCny: 10000,
    });

    const createRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 10, channel: "alipay" }),
      }),
      env,
    );
    expect(createRes.status).toBe(503);
    const errJson = (await createRes.json()) as { ok: boolean; error: string };
    expect(errJson.ok).toBe(false);
    expect(errJson.error).toBe("payment_not_configured");

    const countRow = dbCtx.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM api_payment_orders")
      .get() as { cnt: number };
    expect(countRow.cnt).toBe(0);

    // SSRF / unsafe URL guards in resolvePaymentConfig
    for (const badUrl of [
      "http://pay.gateway.example",
      "https://127.0.0.1",
      "https://169.254.169.254/latest",
      "https://localhost/epay",
      "https://user:pass@pay.gateway.example",
    ]) {
      const badCfg = resolvePaymentConfig(
        makeEpayEnv(dbCtx.db, kvCtx.kv, {
          PAY_EPAY_URL: badUrl,
          PAY_CARD_SHOP_URL: "javascript:alert(1)",
        }),
      );
      expect(badCfg.epayConfigured, badUrl).toBe(false);
      expect(badCfg.enabled, badUrl).toBe(false);
      expect(badCfg.onlinePayAvailable, badUrl).toBe(false);
      expect(badCfg.channels, badUrl).toEqual([]);
      expect(badCfg.cardShopUrl, badUrl).toBeNull();
    }

    // custom_webhook alone does NOT falsely advertise onlinePayAvailable
    const customOnlyCfg = resolvePaymentConfig(
      makeEnv(dbCtx.db, kvCtx.kv, {
        PAY_PROVIDER: "custom_webhook",
        PAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
      }),
    );
    expect(customOnlyCfg.customWebhookConfigured).toBe(true);
    expect(customOnlyCfg.onlinePayAvailable).toBe(false);
    expect(customOnlyCfg.enabled).toBe(false);
    expect(customOnlyCfg.channels).toEqual([]);
  });

  it("creates signed HTTPS checkout URL in submit mode and handles mapi mode with strict URL/QR sanitization", async () => {
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    // 1) submit mode
    const submitEnv = makeEpayEnv(dbCtx.db, kvCtx.kv, { PAY_EPAY_MODE: "submit" });
    const catRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/gateway/catalog`), submitEnv);
    const cat = (await catRes.json()) as {
      rechargeNotice: {
        onlinePayAvailable: boolean;
        channels: string[];
        cardShopUrl: string | null;
      };
    };
    expect(cat.rechargeNotice.onlinePayAvailable).toBe(true);
    expect(cat.rechargeNotice.channels).toEqual(["alipay", "wxpay"]);
    expect(cat.rechargeNotice.cardShopUrl).toBe("https://shop.example.com/cards");

    const submitRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 30.5, channel: "alipay" }),
      }),
      submitEnv,
    );
    expect(submitRes.status).toBe(201);
    expect(submitRes.headers.get("cache-control")).toBe("no-store");
    const submitJson = (await submitRes.json()) as {
      ok: boolean;
      order: {
        orderNo: string;
        amountMicro: number;
        amountCny: number;
        payAmountFen: number;
        status: string;
        payUrl: string;
        qrCode: string | null;
      };
    };
    expect(submitJson.ok).toBe(true);
    expect(submitJson.order.orderNo).toMatch(/^RP\d{14}[0-9A-F]{12}$/);
    expect(submitJson.order.payAmountFen).toBe(3050);
    expect(submitJson.order.amountMicro).toBe(30_500_000);
    expect(submitJson.order.amountCny).toBe(30.5);
    expect(submitJson.order.status).toBe("pending");
    expect(submitJson.order.payUrl).toMatch(/^https:\/\/pay\.gateway\.example\/submit\.php\?/);

    const parsedPayUrl = new URL(submitJson.order.payUrl);
    const queryObj: Record<string, string> = {};
    parsedPayUrl.searchParams.forEach((v, k) => {
      queryObj[k] = v;
    });
    expect(queryObj.pid).toBe(EPAY_PID);
    expect(queryObj.type).toBe("alipay");
    expect(queryObj.out_trade_no).toBe(submitJson.order.orderNo);
    expect(queryObj.money).toBe("30.50");
    expect(queryObj.notify_url).toBe(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay`);
    expect(queryObj.return_url).toBe(`${SITE_ORIGIN}/api?pay_order=${submitJson.order.orderNo}`);
    expect(queryObj.sign_type).toBe("MD5");
    expect(await verifyEpaySignature(queryObj, EPAY_KEY)).toBe(true);

    // 2) mapi mode success
    const mapiEnv = makeEpayEnv(dbCtx.db, kvCtx.kv, { PAY_EPAY_MODE: "mapi" });
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`${EPAY_URL}/mapi.php`);
      expect(init?.method).toBe("POST");
      const sent = new URLSearchParams(String(init?.body || ""));
      const sentObj: Record<string, string> = {};
      sent.forEach((v, k) => {
        sentObj[k] = v;
      });
      expect(await verifyEpaySignature(sentObj, EPAY_KEY)).toBe(true);
      expect(sentObj.money).toBe("50.00");
      expect(sentObj.type).toBe("wxpay");
      return new Response(
        JSON.stringify({
          code: 1,
          trade_no: "EPAY-MAPI-20260001",
          payurl: "https://cashier.gateway.example/wx?id=99",
          qrcode: "weixin://wxpay/bizpayurl?pr=mockQrToken123",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const mapiRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 50, channel: "wxpay" }),
      }),
      mapiEnv,
    );
    expect(mapiRes.status).toBe(201);
    const mapiJson = (await mapiRes.json()) as {
      ok: boolean;
      order: { orderNo: string; payUrl: string; qrCode: string; tradeNo: string };
    };
    expect(mapiJson.order.payUrl).toBe("https://cashier.gateway.example/wx?id=99");
    expect(mapiJson.order.qrCode).toBe("weixin://wxpay/bizpayurl?pr=mockQrToken123");
    expect(mapiJson.order.tradeNo).toBe("EPAY-MAPI-20260001");

    // 3) mapi mode rejects unsafe payurl (javascript:, http://, private IP) & marks order failed
    for (const unsafeUrl of [
      "javascript:alert(1)",
      "http://evil.gateway.example/pay",
      "https://127.0.0.1/internal-pay",
    ]) {
      fetchSpy.mockImplementationOnce(async () =>
        new Response(
          JSON.stringify({
            code: 1,
            trade_no: `UNSAFE-${Math.random()}`,
            payurl: unsafeUrl,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

      const badMapiRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
          method: "POST",
          headers: {
            "X-RP-Auth": aliceToken,
            "Content-Type": "application/json",
            Origin: SITE_ORIGIN,
          },
          body: JSON.stringify({ amountCny: 10, channel: "alipay" }),
        }),
        mapiEnv,
      );
      expect(badMapiRes.status, unsafeUrl).toBe(502);
      const errBody = await badMapiRes.text();
      expect(errBody).toContain("payment_gateway_error");
      expect(errBody).not.toContain(unsafeUrl);
    }

    const failedCount = dbCtx.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM api_payment_orders WHERE status = 'failed'")
      .get() as { cnt: number };
    expect(failedCount.cnt).toBe(3);
  });

  it("validates amount bounds, rejects frozen wallet, isolates users, enforces CSRF, and supports closing orders", async () => {
    const env = makeEpayEnv(dbCtx.db, kvCtx.kv, { PAY_CHANNELS: "alipay" });
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    const bobToken = await seedMainSiteSession(kvCtx.kv, "bob");

    // Amount validation: 0, -5, 0.5 (< min 1), 10.001 (>2 decimals), 999999 (> max 10000)
    for (const badAmount of [0, -5, 0.5, 10.001, 999999]) {
      resetGatewayPayRateLimitForTests();
      const res = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
          method: "POST",
          headers: {
            "X-RP-Auth": aliceToken,
            "Content-Type": "application/json",
            Origin: SITE_ORIGIN,
          },
          body: JSON.stringify({ amountCny: badAmount, channel: "alipay" }),
        }),
        env,
      );
      expect(res.status, `amount=${badAmount}`).toBe(400);
      const j = (await res.json()) as { error: string };
      expect(j.error).toBe("invalid_amount");
    }

    // Disallowed channel (wxpay disabled when PAY_CHANNELS=alipay)
    const badCh = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 10, channel: "wxpay" }),
      }),
      env,
    );
    expect(badCh.status).toBe(400);

    // CSRF cross-site rejection
    const csrfRes1 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "cross-site",
          Origin: "https://evil-attacker.example",
        },
        body: JSON.stringify({ amountCny: 10, channel: "alipay" }),
      }),
      env,
    );
    expect(csrfRes1.status).toBe(403);
    expect(((await csrfRes1.json()) as { error: string }).error).toBe("csrf_rejected");

    // Frozen wallet rejection
    dbCtx.sqlite
      .prepare("INSERT INTO api_wallets (username, status) VALUES ('bob', 'frozen')")
      .run();
    const frozenRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": bobToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 10, channel: "alipay" }),
      }),
      env,
    );
    expect(frozenRes.status).toBe(403);
    expect(((await frozenRes.json()) as { error: string }).error).toBe("wallet_frozen");

    // Create valid order for Alice
    resetGatewayPayRateLimitForTests();
    const createRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 20, channel: "alipay" }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const { order } = (await createRes.json()) as { order: { orderNo: string } };

    // Cross-user isolation: Bob cannot read or close Alice's order
    const bobGet = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders/${order.orderNo}`, {
        headers: { "X-RP-Auth": bobToken },
      }),
      env,
    );
    expect(bobGet.status).toBe(404);

    const bobClose = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders/${order.orderNo}/close`, {
        method: "POST",
        headers: { "X-RP-Auth": bobToken, Origin: SITE_ORIGIN },
      }),
      env,
    );
    expect(bobClose.status).toBe(404);

    // Cross-site close rejected
    const csrfClose = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders/${order.orderNo}/close`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, Origin: "https://evil.example" },
      }),
      env,
    );
    expect(csrfClose.status).toBe(403);

    // Alice reads own order with walletBalanceCny, then closes it
    const aliceGet = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders/${order.orderNo}`, {
        headers: { "X-RP-Auth": aliceToken },
      }),
      env,
    );
    expect(aliceGet.status).toBe(200);
    const aliceGetJson = (await aliceGet.json()) as {
      ok: boolean;
      order: { status: string };
      walletBalanceCny: number;
    };
    expect(aliceGetJson.order.status).toBe("pending");
    expect(aliceGetJson.walletBalanceCny).toBe(0);

    const aliceClose = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders/${order.orderNo}/close`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, Origin: SITE_ORIGIN },
      }),
      env,
    );
    expect(aliceClose.status).toBe(200);
    expect(((await aliceClose.json()) as { order: { status: string } }).order.status).toBe("closed");

    // Closing again returns 409
    const closeAgain = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders/${order.orderNo}/close`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, Origin: SITE_ORIGIN },
      }),
      env,
    );
    expect(closeAgain.status).toBe(409);
  });

  it("handles Epay GET & POST webhooks atomically, enforces exact amount/sign/pid checks, deduplicates concurrent replays, and reverts on batch failure", async () => {
    const env = makeEpayEnv(dbCtx.db, kvCtx.kv);
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    // Create Order 1 (¥25.50) and Order 2 (¥10.00)
    const createOrder = async (amountCny: number, channel: "alipay" | "wxpay") => {
      const r = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
          method: "POST",
          headers: {
            "X-RP-Auth": aliceToken,
            "Content-Type": "application/json",
            Origin: SITE_ORIGIN,
          },
          body: JSON.stringify({ amountCny, channel }),
        }),
        env,
      );
      expect(r.status).toBe(201);
      return ((await r.json()) as { order: { orderNo: string; payAmountFen: number } }).order;
    };

    const order1 = await createOrder(25.5, "alipay");
    const order2 = await createOrder(10, "wxpay");

    const buildSignedEpayParams = (base: Record<string, string>, key = EPAY_KEY) => {
      const sign = signEpayParams(base, key);
      return new URLSearchParams({ ...base, sign, sign_type: "MD5" });
    };

    // Wrong sign -> 403 "fail", 0 wallet credit
    const wrongSignQs = new URLSearchParams({
      pid: EPAY_PID,
      trade_no: "EPAY-BAD-SIGN",
      out_trade_no: order1.orderNo,
      type: "alipay",
      name: "中转雷达 API 充值",
      money: "25.50",
      trade_status: "TRADE_SUCCESS",
      sign: "0".repeat(32),
      sign_type: "MD5",
    });
    const wrongSignRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay?${wrongSignQs.toString()}`, {
        headers: { "User-Agent": "php-curl/7.88" },
      }),
      env,
    );
    expect(wrongSignRes.status).toBe(403);
    expect(await wrongSignRes.text()).toBe("fail");

    // Wrong pid (even signed with real key) -> 403 "fail"
    const wrongPidQs = buildSignedEpayParams({
      pid: "99999",
      trade_no: "EPAY-BAD-PID",
      out_trade_no: order1.orderNo,
      type: "alipay",
      money: "25.50",
      trade_status: "TRADE_SUCCESS",
    });
    const wrongPidRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay?${wrongPidQs.toString()}`),
      env,
    );
    expect(wrongPidRes.status).toBe(403);
    expect(await wrongPidRes.text()).toBe("fail");

    // Tampered money (0.01 instead of 25.50, even validly signed!) -> 400 "fail", NO credit!
    const tamperedMoneyQs = buildSignedEpayParams({
      pid: EPAY_PID,
      trade_no: "EPAY-TAMPER-AMT",
      out_trade_no: order1.orderNo,
      type: "alipay",
      money: "0.01",
      trade_status: "TRADE_SUCCESS",
    });
    const tamperedRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay?${tamperedMoneyQs.toString()}`),
      env,
    );
    expect(tamperedRes.status).toBe(400);
    expect(await tamperedRes.text()).toBe("fail");

    // Valid GET Epay callback + 5x concurrent replay -> all return 200 "success", credited ONCE!
    const validGetQs = buildSignedEpayParams({
      pid: EPAY_PID,
      trade_no: "EPAY-TX-10001",
      out_trade_no: order1.orderNo,
      type: "alipay",
      name: "中转雷达 API 充值",
      money: "25.50",
      trade_status: "TRADE_SUCCESS",
    });
    const replayResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.fetch(
          new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay?${validGetQs.toString()}`, {
            headers: { "User-Agent": "Go-http-client/1.1" },
          }),
          env,
        ),
      ),
    );
    for (const res of replayResponses) {
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("success");
    }

    // Check wallet & ledger after Order 1
    const walletAfter1 = dbCtx.sqlite
      .prepare("SELECT balance_micro, total_recharged_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; total_recharged_micro: number };
    expect(walletAfter1.balance_micro).toBe(25_500_000);
    expect(walletAfter1.total_recharged_micro).toBe(25_500_000);

    const ledger1 = dbCtx.sqlite
      .prepare("SELECT kind, delta_micro, ref_id FROM api_wallet_ledger WHERE username = 'alice'")
      .all() as Array<{ kind: string; delta_micro: number; ref_id: string }>;
    expect(ledger1).toHaveLength(1);
    expect(ledger1[0]).toEqual({
      kind: "online_pay",
      delta_micro: 25_500_000,
      ref_id: order1.orderNo,
    });

    // Replaying Order 1's trade_no onto Order 2 is blocked by unique (provider, trade_no) index
    const replayTradeNoForm = buildSignedEpayParams({
      pid: EPAY_PID,
      trade_no: "EPAY-TX-10001",
      out_trade_no: order2.orderNo,
      type: "wxpay",
      money: "10.00",
      trade_status: "TRADE_SUCCESS",
    });
    const replayTradeNoRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: replayTradeNoForm.toString(),
      }),
      env,
    );
    expect(replayTradeNoRes.status).toBe(400);
    expect(await replayTradeNoRes.text()).toBe("fail");

    // Valid POST Epay callback settles Order 2
    const validPostForm = buildSignedEpayParams({
      pid: EPAY_PID,
      trade_no: "EPAY-TX-10002",
      out_trade_no: order2.orderNo,
      type: "wxpay",
      money: "10.00",
      trade_status: "TRADE_SUCCESS",
    });
    const postNotifyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: validPostForm.toString(),
      }),
      env,
    );
    expect(postNotifyRes.status).toBe(200);
    expect(await postNotifyRes.text()).toBe("success");

    const walletAfter2 = dbCtx.sqlite
      .prepare("SELECT balance_micro, total_recharged_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; total_recharged_micro: number };
    expect(walletAfter2.balance_micro).toBe(35_500_000);
    expect(walletAfter2.total_recharged_micro).toBe(35_500_000);

    // Compensating revert if db.batch fails: order reverts to pending & retry succeeds cleanly
    const order3 = await createOrder(15, "alipay");
    const failingBatchDb = {
      prepare: dbCtx.db.prepare.bind(dbCtx.db),
      async batch() {
        throw new Error("simulated D1 transient batch failure");
      },
    } as unknown as D1Database;

    await expect(
      settlePaymentOrderAtomically(failingBatchDb, {
        orderNo: order3.orderNo,
        provider: "epay",
        tradeNo: "EPAY-TX-10003",
        expectedPayAmountFen: 1500,
      }),
    ).rejects.toThrow("simulated D1 transient batch failure");

    const revertedRow = dbCtx.sqlite
      .prepare("SELECT status, paid_at FROM api_payment_orders WHERE order_no = ?")
      .get(order3.orderNo) as { status: string; paid_at: string | null };
    expect(revertedRow.status).toBe("pending");
    expect(revertedRow.paid_at).toBeNull();

    const retrySettle = await settlePaymentOrderAtomically(dbCtx.db, {
      orderNo: order3.orderNo,
      provider: "epay",
      tradeNo: "EPAY-TX-10003",
      expectedPayAmountFen: 1500,
    });
    expect(retrySettle.ok).toBe(true);
    if (retrySettle.ok) {
      expect(retrySettle.alreadyPaid).toBe(false);
      expect(retrySettle.wallet.balanceMicro).toBe(50_500_000);
    }
  });

  it("verifies custom HMAC-SHA256 webhook signatures, enforces provider isolation, rejects expired timestamps and bad signatures, and settles idempotently", async () => {
    const env = makeEpayEnv(dbCtx.db, kvCtx.kv, {
      PAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    });
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    // 0) Create an 'epay' order and verify custom_webhook CANNOT settle it (provider isolation!)
    const epayCreateRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 20, channel: "alipay" }),
      }),
      env,
    );
    const { order: epayOrder } = (await epayCreateRes.json()) as {
      order: { orderNo: string; payAmountFen: number };
    };
    const nowTs = String(Math.floor(Date.now() / 1000));
    const crossProviderPayload = JSON.stringify({
      orderNo: epayOrder.orderNo,
      tradeNo: "CUSTOM-CROSS-001",
      amountFen: 2000,
      status: "paid",
    });
    const crossSig = await computeCustomPayWebhookSignature(
      nowTs,
      crossProviderPayload,
      WEBHOOK_SECRET,
    );
    const crossRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/custom`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Pay-Timestamp": nowTs,
          "X-Pay-Signature": `sha256=${crossSig}`,
        },
        body: crossProviderPayload,
      }),
      env,
    );
    expect(crossRes.status).toBe(409);
    expect(((await crossRes.json()) as { error: string }).error).toBe("provider_mismatch");

    // Seed a genuine 'custom_webhook' order for Alice (¥100, wxpay)
    const customOrderNo = "RP20261223150000CUSTOM000001";
    dbCtx.sqlite
      .prepare(
        `INSERT INTO api_payment_orders (
           order_no, username, amount_micro, pay_amount_fen, channel, provider,
           status, expires_at
         ) VALUES (?, 'alice', 100000000, 10000, 'wxpay', 'custom_webhook', 'pending', datetime('now', '+30 minutes'))`,
      )
      .run(customOrderNo);

    // Also verify Epay callback CANNOT settle a 'custom_webhook' order
    const epayCrossBase = {
      pid: EPAY_PID,
      trade_no: "EPAY-CROSS-999",
      out_trade_no: customOrderNo,
      type: "wxpay",
      money: "100.00",
      trade_status: "TRADE_SUCCESS",
    };
    const epayCrossQs = new URLSearchParams({
      ...epayCrossBase,
      sign: signEpayParams(epayCrossBase, EPAY_KEY),
      sign_type: "MD5",
    });
    const epayCrossRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay?${epayCrossQs.toString()}`),
      env,
    );
    expect(epayCrossRes.status).toBe(400);
    expect(await epayCrossRes.text()).toBe("fail");

    const payload = JSON.stringify({
      orderNo: customOrderNo,
      tradeNo: "CUSTOM-TX-9001",
      amountFen: 10000,
      status: "paid",
    });

    // 1) Expired timestamp (>300s old) rejected
    const expiredTs = String(Math.floor(Date.now() / 1000) - 600);
    const expiredSig = await computeCustomPayWebhookSignature(expiredTs, payload, WEBHOOK_SECRET);
    const expiredRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/custom`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Pay-Timestamp": expiredTs,
          "X-Pay-Signature": `sha256=${expiredSig}`,
        },
        body: payload,
      }),
      env,
    );
    expect(expiredRes.status).toBe(403);
    expect(((await expiredRes.json()) as { error: string }).error).toBe("timestamp_expired");

    // 2) Invalid signature rejected
    const badSigRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/custom`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Pay-Timestamp": nowTs,
          "X-Pay-Signature": `sha256=${"f".repeat(64)}`,
        },
        body: payload,
      }),
      env,
    );
    expect(badSigRes.status).toBe(403);
    expect(((await badSigRes.json()) as { error: string }).error).toBe("invalid_signature");

    // 3) Valid signed webhook settles once (with sha256= prefix)
    const validSig = await computeCustomPayWebhookSignature(nowTs, payload, WEBHOOK_SECRET);
    const okRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/custom`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Pay-Timestamp": nowTs,
          "X-Pay-Signature": `sha256=${validSig}`,
        },
        body: payload,
      }),
      env,
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      ok: boolean;
      alreadyPaid: boolean;
      walletBalanceCny: number;
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.alreadyPaid).toBe(false);
    expect(okJson.walletBalanceCny).toBe(100);

    // 4) Replay with raw hex signature is idempotent (alreadyPaid: true, balance still 100)
    const replayRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/custom`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Pay-Timestamp": nowTs,
          "X-Pay-Signature": validSig,
        },
        body: payload,
      }),
      env,
    );
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as {
      ok: boolean;
      alreadyPaid: boolean;
      walletBalanceCny: number;
    };
    expect(replayJson.ok).toBe(true);
    expect(replayJson.alreadyPaid).toBe(true);
    expect(replayJson.walletBalanceCny).toBe(100);

    const ledgerRows = dbCtx.sqlite
      .prepare("SELECT kind, note FROM api_wallet_ledger WHERE username = 'alice' AND kind = 'online_pay'")
      .all() as Array<{ kind: string; note: string }>;
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0]?.note).toBe("在线充值 · 微信支付");
    expect(ledgerRows[0]?.note).not.toContain("custom_webhook");
    expect(ledgerRows[0]?.note).not.toContain("epay");
  });

  it("exposes sanitized admin payment status with ZERO secret leakage and supports idempotent manual order confirmation", async () => {
    const env = makeEpayEnv(dbCtx.db, kvCtx.kv, {
      PAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    });
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    // Admin auth required
    const unauth = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/pay/status`),
      env,
    );
    expect(unauth.status).toBe(401);

    // Create two pending orders for Alice
    const mkOrder = async (amountCny: number) => {
      const r = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
          method: "POST",
          headers: {
            "X-RP-Auth": aliceToken,
            "Content-Type": "application/json",
            Origin: SITE_ORIGIN,
          },
          body: JSON.stringify({ amountCny, channel: "alipay" }),
        }),
        env,
      );
      return ((await r.json()) as { order: { orderNo: string } }).order.orderNo;
    };

    const orderManual = await mkOrder(30);
    const orderWebhook = await mkOrder(50);

    // Settle orderWebhook via Epay webhook first
    const epayParams = {
      pid: EPAY_PID,
      trade_no: "EPAY-ADMIN-TEST-01",
      out_trade_no: orderWebhook,
      type: "alipay",
      money: "50.00",
      trade_status: "TRADE_SUCCESS",
    };
    const qs = new URLSearchParams({
      ...epayParams,
      sign: signEpayParams(epayParams, EPAY_KEY),
      sign_type: "MD5",
    });
    const whRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay?${qs.toString()}`),
      env,
    );
    expect(whRes.status).toBe(200);

    // Admin manually confirms orderManual -> settles atomically with manual:<operator>:<ts>
    const confirmRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/pay/orders/${orderManual}/confirm`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ note: "核对支付宝回单到账" }),
      }),
      env,
    );
    expect(confirmRes.status).toBe(200);
    const confirmJson = (await confirmRes.json()) as {
      ok: boolean;
      alreadyPaid: boolean;
      order: { status: string; tradeNo: string };
      wallet: { balanceMicro: number; balanceCny: number };
    };
    expect(confirmJson.ok).toBe(true);
    expect(confirmJson.alreadyPaid).toBe(false);
    expect(confirmJson.order.status).toBe("paid");
    expect(confirmJson.order.tradeNo).toMatch(/^manual:admin-secret:\d+$/);
    expect(confirmJson.wallet.balanceMicro).toBe(80 * MICRO_PER_CNY);
    expect(confirmJson.wallet.balanceCny).toBe(80);

    // Admin confirm on ALREADY webhook-paid order is 100% idempotent (no double credit, preserves gateway trade_no)
    const confirmAlreadyPaid = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/pay/orders/${orderWebhook}/confirm`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(confirmAlreadyPaid.status).toBe(200);
    const alreadyJson = (await confirmAlreadyPaid.json()) as {
      ok: boolean;
      alreadyPaid: boolean;
      order: { tradeNo: string };
      wallet: { balanceCny: number };
    };
    expect(alreadyJson.ok).toBe(true);
    expect(alreadyJson.alreadyPaid).toBe(true);
    expect(alreadyJson.order.tradeNo).toBe("EPAY-ADMIN-TEST-01");
    expect(alreadyJson.wallet.balanceCny).toBe(80);

    // GET /admin/gateway/pay/status: ZERO secrets leaked, exact aggregate stats
    const statusRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/pay/status`, {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(statusRes.status).toBe(200);
    const statusText = await statusRes.text();
    expect(statusText).not.toContain(EPAY_KEY);
    expect(statusText).not.toContain(WEBHOOK_SECRET);
    expect(statusText).not.toContain(EPAY_PID);

    const statusJson = JSON.parse(statusText) as {
      ok: boolean;
      config: {
        enabled: boolean;
        onlinePayAvailable: boolean;
        epayConfigured: boolean;
        epayPidSet: boolean;
        epayKeySet: boolean;
        webhookSecretSet: boolean;
      };
      stats: {
        totalOrders: number;
        paidOrders: number;
        totalPaidCny: number;
        totalPaidMicro: number;
      };
    };
    expect(statusJson.ok).toBe(true);
    expect(statusJson.config.enabled).toBe(true);
    expect(statusJson.config.epayPidSet).toBe(true);
    expect(statusJson.config.epayKeySet).toBe(true);
    expect(statusJson.config.webhookSecretSet).toBe(true);
    expect(statusJson.stats.totalOrders).toBe(2);
    expect(statusJson.stats.paidOrders).toBe(2);
    expect(statusJson.stats.totalPaidCny).toBe(80);
    expect(statusJson.stats.totalPaidMicro).toBe(80 * MICRO_PER_CNY);

    // GET /admin/gateway/pay/orders supports status + username filters
    const listRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/pay/orders?status=paid&username=alice`, {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { orders: Array<{ orderNo: string; status: string }> };
    expect(listJson.orders).toHaveLength(2);
    expect(listJson.orders.every((o) => o.status === "paid")).toBe(true);
  });

  it("projects read-time expiry for stale pending orders and still allows late settlement if real payment arrives", async () => {
    const env = makeEpayEnv(dbCtx.db, kvCtx.kv);
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    const createRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 10, channel: "alipay" }),
      }),
      env,
    );
    const { order } = (await createRes.json()) as { order: { orderNo: string } };

    // Simulate 35 minutes elapsed without mutating status column
    dbCtx.sqlite
      .prepare("UPDATE api_payment_orders SET expires_at = datetime('now', '-5 minutes') WHERE order_no = ?")
      .run(order.orderNo);

    const listRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        headers: { "X-RP-Auth": aliceToken },
      }),
      env,
    );
    const listJson = (await listRes.json()) as { orders: Array<{ orderNo: string; status: string }> };
    expect(listJson.orders[0]?.status).toBe("expired");

    // Late Epay callback still settles cleanly so user never loses real paid funds
    const lateParams = {
      pid: EPAY_PID,
      trade_no: "EPAY-LATE-001",
      out_trade_no: order.orderNo,
      type: "alipay",
      money: "10.00",
      trade_status: "TRADE_SUCCESS",
    };
    const qs = new URLSearchParams({
      ...lateParams,
      sign: signEpayParams(lateParams, EPAY_KEY),
      sign_type: "MD5",
    });
    const lateRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay?${qs.toString()}`),
      env,
    );
    expect(lateRes.status).toBe(200);
    expect(await lateRes.text()).toBe("success");

    const getRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders/${order.orderNo}`, {
        headers: { "X-RP-Auth": aliceToken },
      }),
      env,
    );
    const getJson = (await getRes.json()) as { order: { status: string }; walletBalanceCny: number };
    expect(getJson.order.status).toBe("paid");
    expect(getJson.walletBalanceCny).toBe(10);
  });

  it("enforces per-user rate limit (10/min) and active pending-order cap (max 10)", async () => {
    const env = makeEpayEnv(dbCtx.db, kvCtx.kv);
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    // Create 10 orders within 1 minute -> all succeed
    for (let i = 0; i < 10; i++) {
      const res = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
          method: "POST",
          headers: {
            "X-RP-Auth": aliceToken,
            "Content-Type": "application/json",
            Origin: SITE_ORIGIN,
          },
          body: JSON.stringify({ amountCny: 10, channel: "alipay" }),
        }),
        env,
      );
      expect(res.status, `order #${i + 1}`).toBe(201);
    }

    // 11th request in same minute hits rate limit 429 with Retry-After
    const rlRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 10, channel: "alipay" }),
      }),
      env,
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get("retry-after")).toBe("60");
    expect(((await rlRes.json()) as { error: string }).error).toBe("rate_limited");

    // Even after rate-limit window clears, DB pending-order cap (10 active pending) blocks 11th
    resetGatewayPayRateLimitForTests();
    const capRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 10, channel: "alipay" }),
      }),
      env,
    );
    expect(capRes.status).toBe(429);
    expect(((await capRes.json()) as { error: string }).error).toBe("too_many_pending_orders");
  });

  it("P0: prevents double-credit via unique online_pay ref_id index and guarded compensating revert after D1 batch commit + RPC error", async () => {
    const env = makeEpayEnv(dbCtx.db, kvCtx.kv);
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    const createRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 40, channel: "alipay" }),
      }),
      env,
    );
    const { order } = (await createRes.json()) as { order: { orderNo: string } };

    // Simulate D1 committing db.batch() successfully, then throwing an RPC/network error before returning
    const commitThenThrowDb = {
      prepare: dbCtx.db.prepare.bind(dbCtx.db),
      async batch(stmts: D1PreparedStatement[]) {
        await dbCtx.db.batch(stmts);
        throw new Error("simulated D1 post-commit RPC timeout");
      },
    } as unknown as D1Database;

    await expect(
      settlePaymentOrderAtomically(commitThenThrowDb, {
        orderNo: order.orderNo,
        provider: "epay",
        tradeNo: "EPAY-RPC-ERR-01",
        expectedPayAmountFen: 4000,
      }),
    ).rejects.toThrow("simulated D1 post-commit RPC timeout");

    // Guarded compensating revert MUST NOT reset status to pending because ledger row exists!
    const orderAfterErr = dbCtx.sqlite
      .prepare("SELECT status, trade_no FROM api_payment_orders WHERE order_no = ?")
      .get(order.orderNo) as { status: string; trade_no: string };
    expect(orderAfterErr.status).toBe("paid");
    expect(orderAfterErr.trade_no).toBe("EPAY-RPC-ERR-01");

    // Gateway retry sees paid status and returns alreadyPaid: true without double-crediting
    const retryRes = await settlePaymentOrderAtomically(dbCtx.db, {
      orderNo: order.orderNo,
      provider: "epay",
      tradeNo: "EPAY-RPC-ERR-01",
      expectedPayAmountFen: 4000,
    });
    expect(retryRes.ok).toBe(true);
    if (retryRes.ok) {
      expect(retryRes.alreadyPaid).toBe(true);
      expect(retryRes.wallet.balanceMicro).toBe(40 * MICRO_PER_CNY);
    }

    // Defense-in-depth: even if order status were forcibly reverted to 'pending',
    // idx_api_wallet_ledger_online_pay_ref aborts db.batch() and rolls back wallet credit!
    dbCtx.sqlite
      .prepare("UPDATE api_payment_orders SET status = 'pending', paid_at = NULL WHERE order_no = ?")
      .run(order.orderNo);

    await expect(
      settlePaymentOrderAtomically(dbCtx.db, {
        orderNo: order.orderNo,
        provider: "epay",
        tradeNo: "EPAY-RPC-ERR-01",
        expectedPayAmountFen: 4000,
      }),
    ).rejects.toThrow(/UNIQUE constraint failed/i);

    const walletFinal = dbCtx.sqlite
      .prepare("SELECT balance_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number };
    expect(walletFinal.balance_micro).toBe(40 * MICRO_PER_CNY);
  });

  it("P1: preserves pre-stored mapi trade_no on manual confirm, rejects mismatched callback trade_no, and blocks control-char trade_no", async () => {
    const mapiEnv = makeEpayEnv(dbCtx.db, kvCtx.kv, {
      PAY_EPAY_MODE: "mapi",
      PAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    });
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          code: 1,
          trade_no: "EPAY-MAPI-LOCKED-1",
          qrcode: "weixin://wxpay/bizpayurl?pr=lockedQr",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const createRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: 18, channel: "alipay" }),
      }),
      mapiEnv,
    );
    expect(createRes.status).toBe(201);
    const { order } = (await createRes.json()) as {
      order: { orderNo: string; tradeNo: string };
    };
    expect(order.tradeNo).toBe("EPAY-MAPI-LOCKED-1");

    // 1) Mismatched callback trade_no rejected with trade_no_mismatch (409 direct / 400 "fail" on Epay route)
    const directMismatch = await settlePaymentOrderAtomically(dbCtx.db, {
      orderNo: order.orderNo,
      provider: "epay",
      tradeNo: "EPAY-WRONG-TRADE-999",
      expectedPayAmountFen: 1800,
    });
    expect(directMismatch.ok).toBe(false);
    if (!directMismatch.ok) {
      expect(directMismatch.error).toBe("trade_no_mismatch");
      expect(directMismatch.status).toBe(409);
    }

    const epayMismatchBase = {
      pid: EPAY_PID,
      trade_no: "EPAY-WRONG-TRADE-999",
      out_trade_no: order.orderNo,
      type: "alipay",
      money: "18.00",
      trade_status: "TRADE_SUCCESS",
    };
    const epayMismatchQs = new URLSearchParams({
      ...epayMismatchBase,
      sign: signEpayParams(epayMismatchBase, EPAY_KEY),
      sign_type: "MD5",
    });
    const epayMismatchRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay?${epayMismatchQs.toString()}`),
      mapiEnv,
    );
    expect(epayMismatchRes.status).toBe(400);
    expect(await epayMismatchRes.text()).toBe("fail");

    // 2) Control-char-only trade_no ("\u0007") rejected across Epay, custom webhook, and store
    const directCtrl = await settlePaymentOrderAtomically(dbCtx.db, {
      orderNo: order.orderNo,
      provider: "epay",
      tradeNo: "\u0007",
      expectedPayAmountFen: 1800,
    });
    expect(directCtrl.ok).toBe(false);
    if (!directCtrl.ok) {
      expect(directCtrl.error).toBe("invalid_trade_no");
      expect(directCtrl.status).toBe(400);
    }

    const epayCtrlBase = {
      pid: EPAY_PID,
      trade_no: "\u0007",
      out_trade_no: order.orderNo,
      type: "alipay",
      money: "18.00",
      trade_status: "TRADE_SUCCESS",
    };
    const epayCtrlQs = new URLSearchParams({
      ...epayCtrlBase,
      sign: signEpayParams(epayCtrlBase, EPAY_KEY),
      sign_type: "MD5",
    });
    const epayCtrlRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay?${epayCtrlQs.toString()}`),
      mapiEnv,
    );
    expect(epayCtrlRes.status).toBe(400);
    expect(await epayCtrlRes.text()).toBe("fail");

    const nowTs = String(Math.floor(Date.now() / 1000));
    const ctrlCustomPayload = JSON.stringify({
      orderNo: order.orderNo,
      tradeNo: "\u0007",
      amountFen: 1800,
      status: "paid",
    });
    const ctrlCustomSig = await computeCustomPayWebhookSignature(
      nowTs,
      ctrlCustomPayload,
      WEBHOOK_SECRET,
    );
    const ctrlCustomRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/custom`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Pay-Timestamp": nowTs,
          "X-Pay-Signature": `sha256=${ctrlCustomSig}`,
        },
        body: ctrlCustomPayload,
      }),
      mapiEnv,
    );
    expect(ctrlCustomRes.status).toBe(400);
    expect(((await ctrlCustomRes.json()) as { error: string }).error).toBe("invalid_trade_no");

    // 3) Admin manual confirm succeeds and PRESERVES pre-stored gateway trade_no (never overwrites with manual:...)
    const manualRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/pay/orders/${order.orderNo}/confirm`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      mapiEnv,
    );
    expect(manualRes.status).toBe(200);
    const manualJson = (await manualRes.json()) as {
      ok: boolean;
      order: { status: string; tradeNo: string; provider: string };
      wallet: { balanceCny: number };
    };
    expect(manualJson.ok).toBe(true);
    expect(manualJson.order.status).toBe("paid");
    expect(manualJson.order.tradeNo).toBe("EPAY-MAPI-LOCKED-1");
    expect(manualJson.order.provider).toBe("epay");
    expect(manualJson.wallet.balanceCny).toBe(18);

    // Ledger note is clean user-facing Chinese with ZERO internal provider names
    const ledgerRow = dbCtx.sqlite
      .prepare("SELECT note FROM api_wallet_ledger WHERE ref_id = ? AND kind = 'online_pay'")
      .get(order.orderNo) as { note: string };
    expect(ledgerRow.note).toBe("在线充值 · 支付宝");
    expect(ledgerRow.note).not.toContain("epay");
    expect(ledgerRow.note).not.toContain("custom_webhook");
  });

  it("Hardening: rejects high-precision string/number amounts, caps webhook bodies at 64 KB, blocks closing expired orders, and writes clean Chinese ledger notes", async () => {
    const env = makeEpayEnv(dbCtx.db, kvCtx.kv, {
      PAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    });
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    // 1) Reject >2 decimal string ("1.0000000001") and float (1.0000000001)
    for (const badAmt of ["1.0000000001", "10.999", 1.0000000001]) {
      const res = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
          method: "POST",
          headers: {
            "X-RP-Auth": aliceToken,
            "Content-Type": "application/json",
            Origin: SITE_ORIGIN,
          },
          body: JSON.stringify({ amountCny: badAmt, channel: "alipay" }),
        }),
        env,
      );
      expect(res.status, `badAmt=${String(badAmt)}`).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("invalid_amount");
    }

    // 2) >64 KB body rejected on both /pay/notify/epay and /pay/notify/custom
    const oversized = "x".repeat(66_000);
    const bigEpayRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/epay`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `pad=${oversized}`,
      }),
      env,
    );
    expect(bigEpayRes.status).toBe(413);
    expect(await bigEpayRes.text()).toBe("fail");

    const bigCustomRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/notify/custom`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pad: oversized }),
      }),
      env,
    );
    expect(bigCustomRes.status).toBe(413);
    expect(((await bigCustomRes.json()) as { error: string }).error).toBe("payload_too_large");

    // 3) Already-expired pending order cannot be mutated to 'closed' via closeUserPaymentOrder
    const createRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ amountCny: "12.34", channel: "alipay" }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const { order } = (await createRes.json()) as { order: { orderNo: string; payAmountFen: number } };
    expect(order.payAmountFen).toBe(1234);

    dbCtx.sqlite
      .prepare("UPDATE api_payment_orders SET expires_at = datetime('now', '-2 minutes') WHERE order_no = ?")
      .run(order.orderNo);

    const closeExpiredRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/pay/orders/${order.orderNo}/close`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, Origin: SITE_ORIGIN },
      }),
      env,
    );
    expect(closeExpiredRes.status).toBe(409);
    expect(((await closeExpiredRes.json()) as { error: string }).error).toBe("order_not_closable");

    const rawStatusRow = dbCtx.sqlite
      .prepare("SELECT status FROM api_payment_orders WHERE order_no = ?")
      .get(order.orderNo) as { status: string };
    expect(rawStatusRow.status).toBe("pending");

    // 4) Clean Chinese ledger notes across alipay & card (zero provider strings)
    const settleAlipay = await settlePaymentOrderAtomically(dbCtx.db, {
      orderNo: order.orderNo,
      provider: "epay",
      tradeNo: "EPAY-CLEAN-NOTE-1",
      expectedPayAmountFen: 1234,
      note: "should-be-ignored-for-non-manual-epay",
    });
    expect(settleAlipay.ok).toBe(true);
    const alipayLedger = dbCtx.sqlite
      .prepare("SELECT note FROM api_wallet_ledger WHERE ref_id = ?")
      .get(order.orderNo) as { note: string };
    expect(alipayLedger.note).toBe("在线充值 · 支付宝");
    expect(alipayLedger.note).not.toContain("epay");
    expect(alipayLedger.note).not.toContain("should-be-ignored");

    const cardOrderNo = "RP20261223150000CARD00000001";
    dbCtx.sqlite
      .prepare(
        `INSERT INTO api_payment_orders (
           order_no, username, amount_micro, pay_amount_fen, channel, provider,
           status, expires_at
         ) VALUES (?, 'alice', 5000000, 500, 'card', 'custom_webhook', 'pending', datetime('now', '+30 minutes'))`,
      )
      .run(cardOrderNo);
    const settleCard = await settlePaymentOrderAtomically(dbCtx.db, {
      orderNo: cardOrderNo,
      provider: "custom_webhook",
      tradeNo: "CARD-TX-1",
      expectedPayAmountFen: 500,
    });
    expect(settleCard.ok).toBe(true);
    const cardLedger = dbCtx.sqlite
      .prepare("SELECT note FROM api_wallet_ledger WHERE ref_id = ?")
      .get(cardOrderNo) as { note: string };
    expect(cardLedger.note).toBe("在线充值 · 卡密");
    expect(cardLedger.note).not.toContain("custom_webhook");
  });
});
