import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { settlePaymentOrderAtomically } from "../lib/gateway-payments.js";
import {
  calculatePurchaseCostMicro,
  calculateTokenCostMicro,
  estimateRequestHoldMicro,
  getBeijingDayString,
  holdBalanceAndKeyQuotaAtomically,
  reapExpiredHeldOrdersForUser,
  recordChannelHealthEventAndEvaluateCircuit,
  reserveFreeTrialSlotAtomically,
  selectOrderedUpstreamChannels,
  settleUsageAtomically,
  sha256Hex,
} from "../lib/gateway-store.js";
import { resetApiRateLimitForTests } from "../lib/shield.js";
import {
  resetGatewayPayRateLimitForTests,
  resetGatewayRedeemRateLimitForTests,
} from "../routes/gateway-account.js";
import { resetGatewayProxyRateLimitsForTests } from "../routes/gateway-proxy.js";

const MIGRATION_0016_SQL = readFileSync(
  new URL("../../migrations/0016_unified_gateway.sql", import.meta.url),
  "utf8",
);
const MIGRATION_0017_SQL = readFileSync(
  new URL("../../migrations/0017_gateway_payments.sql", import.meta.url),
  "utf8",
);
const MIGRATION_0018_SQL = readFileSync(
  new URL("../../migrations/0018_fix_gateway_model_specs.sql", import.meta.url),
  "utf8",
);
const MIGRATION_0019_SQL = readFileSync(
  new URL("../../migrations/0019_gateway_economics.sql", import.meta.url),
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
const ADMIN_SECRET = "phase1-admin-secret-2026";
const SHIELD_SECRET = "phase1-shield-secret-2026";

function createPhase1SqliteDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION_0016_SQL);
  sqlite.exec(MIGRATION_0017_SQL);
  sqlite.exec(MIGRATION_0018_SQL);
  // Apply 0019 TWICE to verify 100% SQLite/D1 idempotency
  sqlite.exec(MIGRATION_0019_SQL);
  sqlite.exec(MIGRATION_0019_SQL);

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

async function seedSession(kv: KVNamespace, username: string): Promise<string> {
  const token = `rp_p1_sess_${username}_${"e".repeat(32)}`;
  const hash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString();
  await kv.put(`s:${hash}`, JSON.stringify({ username, expires_at: expiresAt }));
  return token;
}

function makeEnv(
  db: D1Database,
  kv: KVNamespace,
  extra?: Partial<Env> & Record<string, unknown>,
): Env {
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
    USD_CNY_RATE: "7.3",
    OFFICIAL_PLAN_CNY: "146",
    SHIELD_SECRET,
    ADMIN_SECRET,
    ...extra,
  } as Env;
}

function sseStreamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ch of chunks) {
        controller.enqueue(enc.encode(ch));
      }
      controller.close();
    },
  });
}

async function adminCreateChannel(
  env: Env,
  payload: Record<string, unknown>,
): Promise<{ id: number; name: string; [k: string]: unknown }> {
  const res = await app.fetch(
    new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ADMIN_SECRET}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    }),
    env,
  );
  expect(res.status, `createChannel ${String(payload.name)}`).toBe(200);
  const json = (await res.json()) as {
    ok: boolean;
    channel: { id: number; name: string; [k: string]: unknown };
  };
  return json.channel;
}

async function adminCredit(env: Env, username: string, amountMicro: number): Promise<void> {
  const res = await app.fetch(
    new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/wallets/${encodeURIComponent(username)}/credit`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ADMIN_SECRET}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ amountMicro }),
    }),
    env,
  );
  expect(res.status).toBe(200);
}

async function userCreateKey(
  env: Env,
  sessionToken: string,
  payload: Record<string, unknown>,
): Promise<{ apiKey: string; key: { id: number; [k: string]: unknown } }> {
  const res = await app.fetch(
    new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
      method: "POST",
      headers: {
        "X-RP-Auth": sessionToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    }),
    env,
  );
  expect(res.status).toBe(201);
  return (await res.json()) as { apiKey: string; key: { id: number; [k: string]: unknown } };
}

function spyFetch() {
  return vi.spyOn(globalThis, "fetch");
}

type FetchSpy = ReturnType<typeof spyFetch>;

describe("Phase 1 Gateway Economics, Resilience & Free Trial Quota", () => {
  let dbCtx: ReturnType<typeof createPhase1SqliteDb>;
  let kvCtx: ReturnType<typeof createMemoryKv>;
  let env: Env;
  let fetchSpy: FetchSpy;

  beforeEach(() => {
    resetApiRateLimitForTests();
    resetGatewayRedeemRateLimitForTests();
    resetGatewayPayRateLimitForTests();
    resetGatewayProxyRateLimitsForTests();
    dbCtx = createPhase1SqliteDb();
    kvCtx = createMemoryKv();
    env = makeEnv(dbCtx.db, kvCtx.kv);
    fetchSpy = spyFetch();
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    dbCtx.close();
  });

  it("applies 0019_gateway_economics.sql idempotently twice with FK enabled and seeds all 7 model refs + default free campaign", () => {
    // Re-run 0019 a third time explicitly
    expect(() => dbCtx.sqlite.exec(MIGRATION_0019_SQL)).not.toThrow();

    const tables = (
      dbCtx.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'gw_%' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    expect(tables).toEqual([
      "gw_attempts",
      "gw_channel_economics",
      "gw_channel_health_events",
      "gw_circuit_states",
      "gw_free_bonus_ledger",
      "gw_free_campaigns",
      "gw_free_daily_usage",
      "gw_key_policies",
      "gw_model_refs",
      "gw_orders",
    ]);

    const refs = dbCtx.sqlite
      .prepare(
        "SELECT model_id, official_output_cny_per_m, cache_write_cny_per_m FROM gw_model_refs ORDER BY model_id",
      )
      .all() as Array<{
      model_id: string;
      official_output_cny_per_m: number;
      cache_write_cny_per_m: number | null;
    }>;
    expect(refs).toHaveLength(7);
    expect(refs.find((r) => r.model_id === "claude-sonnet-5-5")).toEqual({
      model_id: "claude-sonnet-5-5",
      official_output_cny_per_m: 73,
      cache_write_cny_per_m: 4.95,
    });
    expect(refs.find((r) => r.model_id === "claude-opus-5-5")).toEqual({
      model_id: "claude-opus-5-5",
      official_output_cny_per_m: 146,
      cache_write_cny_per_m: 9.9,
    });
    expect(refs.find((r) => r.model_id === "claude-haiku-5-5")).toEqual({
      model_id: "claude-haiku-5-5",
      official_output_cny_per_m: 3.65,
      cache_write_cny_per_m: 1.375,
    });

    const camp = dbCtx.sqlite
      .prepare(
        "SELECT id, model_id, daily_calls, daily_tokens, total_budget_tokens, enabled, ends_at FROM gw_free_campaigns WHERE id = 'ds_v41_flash_daily'",
      )
      .get() as Record<string, unknown>;
    expect(camp).toEqual({
      id: "ds_v41_flash_daily",
      model_id: "deepseek-v4.1-flash",
      daily_calls: 30,
      daily_tokens: 300000,
      total_budget_tokens: 500000000,
      enabled: 1,
      ends_at: "2027-03-31 23:59:59",
    });
  });

  it("blocks 20-request concurrent overdraft attacks with dynamic bounded hold, enforces Key quota cap at settlement, and guarantees 0 ledger drift", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    const bobToken = await seedSession(kvCtx.kv, "bob");

    await adminCreateChannel(env, {
      name: "opus-primary",
      baseUrl: "https://opus.upstream.example/v1",
      protocol: "both",
      apiKey: "sk-opus-secret",
      models: ["*"],
      priority: 1,
      supplierSlug: "sup-opus",
      qualityTier: "verified",
      costInputCnyPerM: 5.0,
      costOutputCnyPerM: 25.0,
    });

    // 1. Dynamic bounded hold verification: 100K-token Opus prompt reserves >= ¥0.79 (792,000 micro)
    const hugeOpusHold = estimateRequestHoldMicro(
      { inputCnyPerM: 7.92, outputCnyPerM: 39.6, cacheReadCnyPerM: 0.792, cacheWriteCnyPerM: 9.9 },
      { messages: [{ role: "user", content: "x".repeat(300_000) }], max_tokens: 4096 },
    );
    expect(hugeOpusHold).toBeGreaterThanOrEqual(792_000);

    // 2. Alice has ¥0.01 (10,000 micro) and launches 20 concurrent 100K-token Opus requests -> ALL 20 blocked with 402!
    await adminCredit(env, "alice", 10_000);
    const { apiKey: aliceKey } = await userCreateKey(env, aliceToken, {
      name: "Alice Overdraft Test",
      unlimitedQuota: true,
    });

    fetchSpy.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return new Response(
        JSON.stringify({
          id: "cmpl-overdraft",
          choices: [{ message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 100_000, completion_tokens: 4000 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const opusAttack = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.fetch(
          new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${aliceKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: "claude-opus-5-5",
              max_tokens: 4096,
              messages: [{ role: "user", content: "a".repeat(300_000) }],
            }),
          }),
          env,
        ),
      ),
    );
    expect(opusAttack.every((r) => r.status === 402)).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // 3. Bob has ¥0.05 (50,000 micro) wallet AND a Key capped at ¥0.02 (20,000 micro).
    // Fires 20 concurrent small Opus requests (hold ~10,200 micro each, actual cost ~20,000 micro each).
    // Even if 1-2 requests slip in within key quota, final Key used_micro MUST NOT exceed 20,000 AND ledger drift === 0!
    await adminCredit(env, "bob", 50_000);
    const { apiKey: bobKey, key: bobKeyMeta } = await userCreateKey(env, bobToken, {
      name: "Bob Tight Key",
      unlimitedQuota: false,
      quotaLimitMicro: 20_000,
    });

    fetchSpy.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return new Response(
        JSON.stringify({
          id: "cmpl-bob",
          choices: [{ message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 1000, completion_tokens: 500 }, // 7920 + 19800 = 27720 micro > key quota 20000!
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const bobBurst = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.fetch(
          new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${bobKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: "claude-opus-5-5",
              max_tokens: 200,
              messages: [{ role: "user", content: "hi" }],
            }),
          }),
          env,
        ),
      ),
    );

    const okCount = bobBurst.filter((r) => r.status === 200).length;
    const blockedCount = bobBurst.filter((r) => r.status === 402).length;
    expect(okCount).toBeGreaterThanOrEqual(1);
    expect(okCount).toBeLessThanOrEqual(2);
    expect(okCount + blockedCount).toBe(20);

    // Verify Key quota cap strictly honored (zero bypass!)
    const bobKeyRow = dbCtx.sqlite
      .prepare("SELECT used_micro, quota_limit_micro FROM api_keys WHERE id = ?")
      .get(bobKeyMeta.id) as { used_micro: number; quota_limit_micro: number };
    expect(bobKeyRow.used_micro).toBeLessThanOrEqual(bobKeyRow.quota_limit_micro);
    expect(bobKeyRow.used_micro).toBe(20_000);

    // Verify 0-drift financial invariant: initial(0) + recharged(50,000) - sum(cost) === final balance
    const bobWallet = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, total_recharged_micro FROM api_wallets WHERE username = 'bob'")
      .get() as { balance_micro: number; used_micro: number; total_recharged_micro: number };
    const logSum = dbCtx.sqlite
      .prepare("SELECT COALESCE(SUM(cost_micro), 0) AS s FROM api_usage_logs WHERE username = 'bob'")
      .get() as { s: number };
    const ledgerSum = dbCtx.sqlite
      .prepare("SELECT COALESCE(SUM(delta_micro), 0) AS s FROM api_wallet_ledger WHERE username = 'bob'")
      .get() as { s: number };
    const orderSum = dbCtx.sqlite
      .prepare("SELECT COALESCE(SUM(charge_micro), 0) AS s FROM gw_orders WHERE username = 'bob' AND state = 'settled'")
      .get() as { s: number };

    expect(bobWallet.balance_micro).toBe(bobWallet.total_recharged_micro - logSum.s);
    expect(bobWallet.balance_micro).toBe(ledgerSum.s);
    expect(bobWallet.used_micro).toBe(logSum.s);
    expect(orderSum.s).toBe(logSum.s);
    expect(bobWallet.balance_micro).toBe(30_000);
  });

  it("guarantees duplicate settlement idempotency on gw_orders (0 double charge, 0 double refund) and single-batch atomic payment settlement", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    await adminCredit(env, "alice", 100_000);
    const { key } = await userCreateKey(env, aliceToken, {
      name: "Idem Phase 1 Key",
      unlimitedQuota: true,
    });

    // 1. Atomic hold + duplicate 2xx settlement
    const holdOk = await holdBalanceAndKeyQuotaAtomically(dbCtx.db, "alice", key.id, 5_000, {
      requestId: "req_p1_dup_ok",
      modelId: "claude-sonnet-5-5",
      endpoint: "/messages",
      routingProfile: "verified",
    });
    expect(holdOk.ok).toBe(true);

    const settlePayload = {
      requestId: "req_p1_dup_ok",
      username: "alice",
      keyId: key.id,
      modelId: "claude-sonnet-5-5",
      endpoint: "/messages",
      channelId: 1,
      holdMicro: 5_000,
      costMicro: 12_000,
      purchaseMicro: 8_000,
      promptTokens: 1000,
      completionTokens: 200,
      cachedTokens: 0,
      cacheWriteTokens: 500,
      latencyMs: 120,
      httpStatus: 200,
      errorCode: null,
    };
    await settleUsageAtomically(dbCtx.db, settlePayload);
    await settleUsageAtomically(dbCtx.db, settlePayload);
    await settleUsageAtomically(dbCtx.db, settlePayload);

    const w1 = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, request_count FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number; request_count: number };
    expect(w1).toEqual({ balance_micro: 88_000, used_micro: 12_000, request_count: 1 });
    const ord1 = dbCtx.sqlite
      .prepare("SELECT state, charge_micro, purchase_micro, gross_margin_micro, cache_write_tokens FROM gw_orders WHERE request_id = 'req_p1_dup_ok'")
      .get() as Record<string, unknown>;
    expect(ord1).toEqual({
      state: "settled",
      charge_micro: 12_000,
      purchase_micro: 8_000,
      gross_margin_micro: 4_000,
      cache_write_tokens: 500,
    });

    // 2. Atomic hold + duplicate 5xx release -> 0 double refund!
    const holdErr = await holdBalanceAndKeyQuotaAtomically(dbCtx.db, "alice", key.id, 7_000, {
      requestId: "req_p1_dup_err",
      modelId: "claude-sonnet-5-5",
      endpoint: "/messages",
    });
    expect(holdErr.ok).toBe(true);

    const errSettlePayload = {
      ...settlePayload,
      requestId: "req_p1_dup_err",
      holdMicro: 7_000,
      costMicro: 0,
      purchaseMicro: null,
      httpStatus: 503,
      errorCode: "upstream_503",
    };
    await settleUsageAtomically(dbCtx.db, errSettlePayload);
    await settleUsageAtomically(dbCtx.db, errSettlePayload);

    const w2 = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number };
    expect(w2).toEqual({ balance_micro: 88_000, used_micro: 12_000 });
    const ord2 = dbCtx.sqlite
      .prepare("SELECT state, charge_micro FROM gw_orders WHERE request_id = 'req_p1_dup_err'")
      .get() as { state: string; charge_micro: number };
    expect(ord2).toEqual({ state: "released", charge_micro: 0 });

    // 3. Atomic payment settlement: verify marking 'paid' + crediting wallet + ledger run inside ONE db.batch()
    const orderNo = "RP20261224120000ATOMIC000001";
    dbCtx.sqlite
      .prepare(
        `INSERT INTO api_payment_orders (
           order_no, username, amount_micro, pay_amount_fen, channel, provider,
           status, expires_at
         ) VALUES (?, 'alice', 20000000, 2000, 'alipay', 'epay', 'pending', datetime('now', '+30 minutes'))`,
      )
      .run(orderNo);

    const batchSpy = vi.spyOn(dbCtx.db, "batch");
    const payRes = await settlePaymentOrderAtomically(dbCtx.db, {
      orderNo,
      provider: "epay",
      tradeNo: "EPAY-SINGLE-BATCH-1",
      expectedPayAmountFen: 2000,
    });
    expect(payRes.ok).toBe(true);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    const batchArg = batchSpy.mock.calls[0]?.[0] as unknown[];
    expect(batchArg).toHaveLength(4); // order paid + ensure wallet + credit wallet + insert ledger in ONE transaction

    // Concurrent replay is idempotent (no double credit)
    const replayRes = await settlePaymentOrderAtomically(dbCtx.db, {
      orderNo,
      provider: "epay",
      tradeNo: "EPAY-SINGLE-BATCH-1",
      expectedPayAmountFen: 2000,
    });
    expect(replayRes.ok).toBe(true);
    if (replayRes.ok) {
      expect(replayRes.alreadyPaid).toBe(true);
      expect(replayRes.wallet.balanceMicro).toBe(88_000 + 20_000_000);
    }
    batchSpy.mockRestore();
  });

  it("computes exact BigInt 4-price billing for Anthropic cache_creation_input_tokens and exact purchase_micro & gross_margin_micro", async () => {
    // Unit-level BigInt 4-price check (claude-sonnet-5-5: in=3.96, out=19.8, read=0.396, write=4.95)
    // 1,000 uncached + 2,000 cache_write + 3,000 cache_read + 500 output:
    // 1000*3.96 (3960) + 2000*4.95 (9900) + 3000*0.396 (1188) + 500*19.8 (9900) = 24,948 micro_cny
    const calcCharge = calculateTokenCostMicro(
      { inputCnyPerM: 3.96, outputCnyPerM: 19.8, cacheReadCnyPerM: 0.396, cacheWriteCnyPerM: 4.95 },
      { promptTokens: 6000, completionTokens: 500, cachedTokens: 3000, cacheWriteTokens: 2000 },
    );
    expect(calcCharge).toBe(24_948);

    // Purchase cost check (in=2.0, out=10.0, read=0.2, write=2.5):
    // 1000*2 (2000) + 2000*2.5 (5000) + 3000*0.2 (600) + 500*10 (5000) = 12,600 micro_cny
    const calcPurchase = calculatePurchaseCostMicro(
      {
        costInputMicro: 2_000_000,
        costOutputMicro: 10_000_000,
        costCacheReadMicro: 200_000,
        costCacheWriteMicro: 2_500_000,
      },
      { promptTokens: 6000, completionTokens: 500, cachedTokens: 3000, cacheWriteTokens: 2000 },
    );
    expect(calcPurchase).toBe(12_600);

    // Null when channel has no configured purchase cost
    expect(
      calculatePurchaseCostMicro(
        {
          costInputMicro: null,
          costOutputMicro: null,
          costCacheReadMicro: null,
          costCacheWriteMicro: null,
        },
        { promptTokens: 6000, completionTokens: 500 },
      ),
    ).toBeNull();

    // End-to-end /v1/messages SSE test with cache_creation_input_tokens
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    await adminCredit(env, "alice", 10_000_000);
    const { apiKey } = await userCreateKey(env, aliceToken, { name: "Claude 4-Price Key" });
    const ch = await adminCreateChannel(env, {
      name: "claude-verified-ch",
      baseUrl: "https://claude-up.example/v1",
      protocol: "anthropic",
      apiKey: "sk-claude-up-1",
      models: ["claude-sonnet-5-5"],
      supplierSlug: "relaycore-claude",
      qualityTier: "verified",
      costInputCnyPerM: 2.0,
      costOutputCnyPerM: 10.0,
      costCacheReadCnyPerM: 0.2,
      costCacheWriteCnyPerM: 2.5,
    });

    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        sseStreamFromChunks([
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_4p","usage":{"input_tokens":1000,"cache_creation_input_tokens":2000,"cache_read_input_tokens":3000,"output_tokens":1}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":500}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );

    const res = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-5-5",
          stream: true,
          max_tokens: 1024,
          messages: [{ role: "user", content: "cache test" }],
        }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const reqId = res.headers.get("x-request-id")!;
    await res.text();

    const orderRow = dbCtx.sqlite
      .prepare(
        `SELECT channel_id, state, charge_micro, purchase_micro, gross_margin_micro,
                prompt_tokens, completion_tokens, cached_tokens, cache_write_tokens
         FROM gw_orders WHERE request_id = ?`,
      )
      .get(reqId) as Record<string, unknown>;
    expect(orderRow).toEqual({
      channel_id: ch.id,
      state: "settled",
      charge_micro: 24_948,
      purchase_micro: 12_600,
      gross_margin_micro: 12_348,
      prompt_tokens: 6000,
      completion_tokens: 500,
      cached_tokens: 3000,
      cache_write_tokens: 2000,
    });

    const attemptRow = dbCtx.sqlite
      .prepare("SELECT seq, channel_id, result, http_status, purchase_micro FROM gw_attempts WHERE request_id = ?")
      .get(reqId) as Record<string, unknown>;
    expect(attemptRow).toEqual({
      seq: 1,
      channel_id: ch.id,
      result: "ok",
      http_status: 200,
      purchase_micro: 12_600,
    });

    // Usage endpoint exposes cacheWriteTokens & isFreeTrial with ZERO supplier/cost leak
    const usageRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/usage`, {
        headers: { "X-RP-Auth": aliceToken },
      }),
      env,
    );
    const usageText = await usageRes.text();
    expect(usageText).not.toContain("purchase");
    expect(usageText).not.toContain("margin");
    expect(usageText).not.toContain("channelId");
    expect(usageText).not.toContain("relaycore-claude");
    const usageJson = JSON.parse(usageText) as {
      logs: Array<{ cacheWriteTokens: number; isFreeTrial: boolean; costMicro: number }>;
    };
    expect(usageJson.logs[0]).toMatchObject({
      cacheWriteTokens: 2000,
      isFreeTrial: false,
      costMicro: 24_948,
    });
  });

  it("enforces anti-poison-pill multi-source circuit breaker (single user never opens, 2 distinct users open, half-open probe recovers) and scrubs mid-stream SSE error frames", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    const bobToken = await seedSession(kvCtx.kv, "bob");
    await adminCredit(env, "alice", 5_000_000);
    await adminCredit(env, "bob", 5_000_000);
    const { apiKey: aliceKey } = await userCreateKey(env, aliceToken, {
      name: "Alice CB Key",
      routingProfile: "verified",
    });
    const { apiKey: bobKey } = await userCreateKey(env, bobToken, {
      name: "Bob CB Key",
      routingProfile: "verified",
    });

    const chPrimary = await adminCreateChannel(env, {
      name: "cb-primary",
      baseUrl: "https://cb-primary.secret.example/v1",
      protocol: "openai",
      apiKey: "sk-cb-primary-secret-999",
      models: ["gpt-6.1-sol"],
      priority: 1,
      qualityTier: "verified",
    });
    const chBackup = await adminCreateChannel(env, {
      name: "cb-backup",
      baseUrl: "https://cb-backup.secret.example/v1",
      protocol: "openai",
      apiKey: "sk-cb-backup-secret-888",
      models: ["gpt-6.1-sol"],
      priority: 2,
      qualityTier: "standard",
    });

    const callModel = (apiKey: string, ip: string, stream = false) =>
      app.fetch(
        new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "CF-Connecting-IP": ip,
          },
          body: JSON.stringify({
            model: "gpt-6.1-sol",
            stream,
            messages: [{ role: "user", content: "ping" }],
          }),
        }),
        env,
      );

    // 1. Single-user poison-pill: Alice fails 4 times on primary (backup recovers each time) -> circuit MUST STAY CLOSED!
    for (let i = 0; i < 4; i++) {
      fetchSpy
        .mockImplementationOnce(async () => new Response("err", { status: 503 }))
        .mockImplementationOnce(
          async () =>
            new Response(
              JSON.stringify({
                choices: [{ message: { role: "assistant", content: "from-backup" } }],
                usage: { prompt_tokens: 100, completion_tokens: 20 },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
        );
      const r = await callModel(aliceKey, "10.20.30.1");
      expect(r.status).toBe(200);
    }

    const cbAfterSingleUser = dbCtx.sqlite
      .prepare("SELECT state FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(chPrimary.id) as { state: string } | undefined;
    expect(cbAfterSingleUser).toBeUndefined();

    // 2. Second distinct user (Bob) ALSO hits 503 on primary -> multi-source threshold met -> circuit OPENS!
    fetchSpy
      .mockImplementationOnce(async () => new Response("err", { status: 503 }))
      .mockImplementationOnce(
        async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: "from-backup-bob" } }],
              usage: { prompt_tokens: 100, completion_tokens: 20 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      );
    const bobFailRes = await callModel(bobKey, "10.20.30.2");
    expect(bobFailRes.status).toBe(200);

    const cbOpened = dbCtx.sqlite
      .prepare("SELECT state, revision, open_until FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(chPrimary.id) as { state: string; revision: number; open_until: number };
    expect(cbOpened.state).toBe("open");
    expect(cbOpened.open_until).toBeGreaterThan(Date.now());

    // 3. While open, next call skips primary completely and goes straight to backup!
    const calledHosts: string[] = [];
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL) => {
      calledHosts.push(new URL(String(input)).hostname);
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "direct-backup" } }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const skippedRes = await callModel(aliceKey, "10.20.30.1");
    expect(skippedRes.status).toBe(200);
    expect(calledHosts).toEqual(["cb-backup.secret.example"]);

    // 4. Advance open_until past now -> first half_open probe FAILS -> immediately re-opens with doubled backoff (120s) + fails over to backup!
    const beforeFailProbe = Date.now();
    dbCtx.sqlite
      .prepare("UPDATE gw_circuit_states SET open_until = ? WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .run(beforeFailProbe - 1000, chPrimary.id);

    const failProbeHosts: string[] = [];
    fetchSpy
      .mockImplementationOnce(async (input: RequestInfo | URL) => {
        failProbeHosts.push(new URL(String(input)).hostname);
        return new Response("still down", { status: 503 });
      })
      .mockImplementationOnce(async (input: RequestInfo | URL) => {
        failProbeHosts.push(new URL(String(input)).hostname);
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "failover-after-probe" } }],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });
    const failedProbeRes = await callModel(aliceKey, "10.20.30.1");
    expect(failedProbeRes.status).toBe(200);
    expect(failProbeHosts).toEqual(["cb-primary.secret.example", "cb-backup.secret.example"]);

    const cbReopened = dbCtx.sqlite
      .prepare("SELECT state, revision, open_until FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(chPrimary.id) as { state: string; revision: number; open_until: number };
    expect(cbReopened.state).toBe("open");
    // Exponential backoff doubled from 60s to 120s!
    expect(cbReopened.open_until - beforeFailProbe).toBeGreaterThanOrEqual(115_000);

    // 5. Advance open_until past now again -> single half_open probe executes on primary & recovers to 'closed'!
    dbCtx.sqlite
      .prepare("UPDATE gw_circuit_states SET open_until = ? WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .run(Date.now() - 1000, chPrimary.id);

    const probeHosts: string[] = [];
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL) => {
      probeHosts.push(new URL(String(input)).hostname);
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "primary-recovered" } }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const probeRes = await callModel(aliceKey, "10.20.30.1");
    expect(probeRes.status).toBe(200);
    expect(probeHosts).toEqual(["cb-primary.secret.example"]);

    const cbRecovered = dbCtx.sqlite
      .prepare("SELECT state, revision, open_until FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(chPrimary.id) as { state: string; revision: number; open_until: number | null };
    expect(cbRecovered).toEqual({ state: "closed", revision: 1, open_until: null });

    // 6. Mid-stream SSE error frame scrubs upstream host/secret & marks attributable_fail (NOT ok),
    //    while normal text lines containing the word "error" pass through untouched!
    let sseTargetHost = "";
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL) => {
      sseTargetHost = new URL(String(input)).hostname;
      const secret = sseTargetHost.includes("primary")
        ? "sk-cb-primary-secret-999"
        : "sk-cb-backup-secret-888";
      return new Response(
        sseStreamFromChunks([
          'data: {"id":"c1","choices":[{"delta":{"content":"normal text with word error"}}]}\n\n',
          `data: {"type":"error","error":{"type":"overloaded_error","message":"${sseTargetHost} failed with ${secret}"}}\n\n`,
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    });
    const sseErrRes = await callModel(aliceKey, "10.20.30.1", true);
    expect(sseErrRes.status).toBe(200);
    const sseBody = await sseErrRes.text();
    expect(sseBody).toContain("normal text with word error");
    expect(sseBody).not.toContain(sseTargetHost);
    expect(sseBody).not.toContain("sk-cb-primary-secret-999");
    expect(sseBody).not.toContain("sk-cb-backup-secret-888");

    const sseChannelId = sseTargetHost.includes("primary") ? chPrimary.id : chBackup.id;
    const lastHealth = dbCtx.sqlite
      .prepare(
        "SELECT outcome, error_code FROM gw_channel_health_events WHERE channel_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(sseChannelId) as { outcome: string; error_code: string };
    expect(lastHealth.outcome).toBe("attributable_fail");
    expect(lastHealth.error_code).toBe("upstream_stream_error_frame");
  });

  it("routes by verified/economy/fast profiles and enforces 402 price_guard_triggered on maxPriceMultiplier", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    await adminCredit(env, "alice", 10_000_000);

    // Create 3 channels for gpt-6.2-astra:
    // - chEconomy: economy tier, cheapest cost (0.8 CNY/M), slow TTFT (900ms), priority 3
    // - chFast: standard tier, medium cost (1.5 CNY/M), fastest TTFT (120ms), priority 2
    // - chVerified: verified tier, highest cost (2.0 CNY/M), medium TTFT (400ms), priority 1
    const chEconomy = await adminCreateChannel(env, {
      name: "rt-economy",
      baseUrl: "https://rt-economy.example/v1",
      protocol: "openai",
      apiKey: "sk-rt-eco",
      models: ["gpt-6.2-astra"],
      priority: 3,
      supplierSlug: "eco-vendor",
      qualityTier: "economy",
      costInputCnyPerM: 0.8,
      costOutputCnyPerM: 4.0,
    });
    const chFast = await adminCreateChannel(env, {
      name: "rt-fast",
      baseUrl: "https://rt-fast.example/v1",
      protocol: "openai",
      apiKey: "sk-rt-fast",
      models: ["gpt-6.2-astra"],
      priority: 2,
      supplierSlug: "fast-vendor",
      qualityTier: "standard",
      costInputCnyPerM: 1.5,
      costOutputCnyPerM: 7.5,
    });
    const chVerified = await adminCreateChannel(env, {
      name: "rt-verified",
      baseUrl: "https://rt-verified.example/v1",
      protocol: "openai",
      apiKey: "sk-rt-ver",
      models: ["gpt-6.2-astra"],
      priority: 1,
      supplierSlug: "ver-vendor",
      qualityTier: "verified",
      costInputCnyPerM: 2.0,
      costOutputCnyPerM: 10.0,
    });

    // Seed observed TTFTs in health events so fast profile picks chFast deterministically
    const now = Date.now();
    const insertHealth = dbCtx.sqlite.prepare(
      `INSERT INTO gw_channel_health_events
       (channel_id, model_id, protocol, username, ip_cluster, outcome, ttft_ms, latency_ms, created_at)
       VALUES (?, 'gpt-6.2-astra', 'openai', 'seed', 'seed-ip', 'ok', ?, ?, ?)`,
    );
    insertHealth.run(chEconomy.id, 900, 1200, now - 10_000);
    insertHealth.run(chFast.id, 120, 300, now - 10_000);
    insertHealth.run(chVerified.id, 400, 600, now - 10_000);

    const mockOk = (calledHosts: string[]) =>
      fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL) => {
        calledHosts.push(new URL(String(input)).hostname);
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "ok" } }],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

    // 1. Key with economy profile -> picks rt-economy.example
    const { apiKey: ecoKey, key: ecoKeyObj } = await userCreateKey(env, aliceToken, {
      name: "Eco Key",
      routingProfile: "economy",
      maxPriceMultiplier: 0.5,
    });
    expect(ecoKeyObj.routingProfile).toBe("economy");
    expect(ecoKeyObj.maxPriceMultiplier).toBe(0.5);

    const hosts1: string[] = [];
    mockOk(hosts1);
    const r1 = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ecoKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.2-astra", messages: [{ role: "user", content: "hi" }] }),
      }),
      env,
    );
    expect(r1.status).toBe(200);
    expect(hosts1).toEqual(["rt-economy.example"]);

    // 2. PATCH key to fast profile -> picks rt-fast.example
    const patchFast = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys/${ecoKeyObj.id}`, {
        method: "PATCH",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ routingProfile: "fast" }),
      }),
      env,
    );
    expect(patchFast.status).toBe(200);
    const hosts2: string[] = [];
    mockOk(hosts2);
    const r2 = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ecoKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.2-astra", messages: [{ role: "user", content: "hi" }] }),
      }),
      env,
    );
    expect(r2.status).toBe(200);
    expect(hosts2).toEqual(["rt-fast.example"]);

    // 3. PATCH key to verified profile -> picks rt-verified.example
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys/${ecoKeyObj.id}`, {
        method: "PATCH",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ routingProfile: "verified" }),
      }),
      env,
    );
    const hosts3: string[] = [];
    mockOk(hosts3);
    const r3 = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ecoKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.2-astra", messages: [{ role: "user", content: "hi" }] }),
      }),
      env,
    );
    expect(r3.status).toBe(200);
    expect(hosts3).toEqual(["rt-verified.example"]);

    // 4. Price Guard: claude-sonnet-5-5 has input=3.96, official=14.6 -> ratio ≈ 0.2712.
    //    Key with maxPriceMultiplier=0.20 triggers 402 price_guard_triggered!
    const { apiKey: guardedKey } = await userCreateKey(env, aliceToken, {
      name: "Price Guard Key",
      maxPriceMultiplier: 0.2,
    });
    const guardRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${guardedKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5-5", messages: [{ role: "user", content: "hi" }] }),
      }),
      env,
    );
    expect(guardRes.status).toBe(402);
    const guardJson = (await guardRes.json()) as { error: { code: string } };
    expect(guardJson.error.code).toBe("price_guard_triggered");
  });

  it("operates zero-balance Free Trial quota: succeeds at ¥0.00, counts attempts to 3x cap on failure, consumes bonus tokens, falls back to paid wallet when funded, and returns 402 free_quota_exhausted when ¥0", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    const bobToken = await seedSession(kvCtx.kv, "bob");

    // Shrink campaign daily_calls=2 so we can test all boundaries crisply!
    dbCtx.sqlite
      .prepare("UPDATE gw_free_campaigns SET daily_calls = 2, daily_tokens = 10000 WHERE id = 'ds_v41_flash_daily'")
      .run();

    await adminCreateChannel(env, {
      name: "ds-free-ch",
      baseUrl: "https://ds-free.example/v1",
      protocol: "openai",
      apiKey: "sk-ds-free",
      models: ["deepseek-v4.1-flash"],
      supplierSlug: "ds-sup",
      qualityTier: "standard",
      costInputCnyPerM: 0.05,
      costOutputCnyPerM: 0.2,
    });

    // Alice has ¥0.00 balance!
    const { apiKey: aliceKey } = await userCreateKey(env, aliceToken, { name: "Alice Zero Bal Key" });

    const callDs = (apiKey: string) =>
      app.fetch(
        new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "deepseek-v4.1-flash",
            messages: [{ role: "user", content: "free test" }],
          }),
        }),
        env,
      );

    // 1. Two free calls succeed with ¥0.00 wallet!
    for (let i = 0; i < 2; i++) {
      fetchSpy.mockImplementationOnce(async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: `free-${i}` } }],
            usage: { prompt_tokens: 2000, completion_tokens: 500 }, // 2500 tokens -> purchase_micro = 200
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      const r = await callDs(aliceKey);
      expect(r.status).toBe(200);
    }

    // Verify wallet still ¥0.00, gw_orders records is_free_trial=1, charge_micro=0, purchase_micro=200!
    const aliceWallet = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, request_count FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number; request_count: number };
    expect(aliceWallet).toEqual({ balance_micro: 0, used_micro: 0, request_count: 2 });

    const freeOrders = dbCtx.sqlite
      .prepare("SELECT is_free_trial, charge_micro, purchase_micro, gross_margin_micro FROM gw_orders WHERE username = 'alice'")
      .all() as Array<{
      is_free_trial: number;
      charge_micro: number;
      purchase_micro: number;
      gross_margin_micro: number;
    }>;
    expect(freeOrders).toHaveLength(2);
    expect(freeOrders[0]).toEqual({
      is_free_trial: 1,
      charge_micro: 0,
      purchase_micro: 200,
      gross_margin_micro: -200,
    });

    // 2. 3rd call when daily_calls=2 is exhausted AND wallet==0 -> 402 free_quota_exhausted!
    const exhaustedRes = await callDs(aliceKey);
    expect(exhaustedRes.status).toBe(402);
    const exhaustedJson = (await exhaustedRes.json()) as { error: { code: string; message: string } };
    expect(exhaustedJson.error.code).toBe("free_quota_exhausted");
    expect(exhaustedJson.error.message).toContain("北京时间");

    // 3. Grant 3,000 bonus tokens -> 3rd call succeeds & debits 2,500 bonus tokens (500 remaining)!
    dbCtx.sqlite
      .prepare(
        "INSERT INTO gw_free_bonus_ledger (username, delta_tokens, ref_id, note) VALUES ('alice', 3000, 'promo-1', '测试赠送包')",
      )
      .run();

    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "bonus-call" } }],
          usage: { prompt_tokens: 2000, completion_tokens: 500 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const bonusRes = await callDs(aliceKey);
    expect(bonusRes.status).toBe(200);

    const quotaAfterBonus = (await (
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/free-quota`, {
          headers: { "X-RP-Auth": aliceToken },
        }),
        env,
      )
    ).json()) as {
      ok: boolean;
      bjDay: string;
      dailyCallsUsed: number;
      dailyCallsRemaining: number;
      bonusTokensRemaining: number;
      hasActiveKey: boolean;
    };
    expect(quotaAfterBonus.ok).toBe(true);
    expect(quotaAfterBonus.bjDay).toBe(getBeijingDayString());
    expect(quotaAfterBonus.dailyCallsUsed).toBe(3);
    expect(quotaAfterBonus.dailyCallsRemaining).toBe(0);
    expect(quotaAfterBonus.bonusTokensRemaining).toBe(500);
    expect(quotaAfterBonus.hasActiveKey).toBe(true);

    // Consume remaining 500 bonus tokens (clamped to 500 so bonus hits 0, never negative)
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "bonus-last" } }],
          usage: { prompt_tokens: 1000, completion_tokens: 200 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    expect((await callDs(aliceKey)).status).toBe(200);

    // 4. Now free & bonus are exhausted: credit Alice ¥1 -> next call seamlessly falls back to PAID flow!
    await adminCredit(env, "alice", 1_000_000);
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "paid-fallback" } }],
          usage: { prompt_tokens: 10_000, completion_tokens: 1_000 }, // 876 + 350.4 = 1227 micro
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const paidFallbackRes = await callDs(aliceKey);
    expect(paidFallbackRes.status).toBe(200);
    const alicePaidWallet = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number };
    expect(alicePaidWallet.used_micro).toBe(1227);
    expect(alicePaidWallet.balance_micro).toBe(1_000_000 - 1227);

    // 5. Bob fails 6 times (3 * daily_calls = 6) -> attempts hit cap, 7th call blocked with 402 free_quota_exhausted!
    const { apiKey: bobKey } = await userCreateKey(env, bobToken, { name: "Bob Fail Cap Key" });
    for (let i = 0; i < 6; i++) {
      fetchSpy.mockImplementationOnce(async () => new Response("bad req", { status: 400 }));
      const failRes = await callDs(bobKey);
      expect(failRes.status).toBe(400);
    }
    const bobBlocked = await callDs(bobKey);
    expect(bobBlocked.status).toBe(402);
    expect(((await bobBlocked.json()) as { error: { code: string } }).error.code).toBe(
      "free_quota_exhausted",
    );

    const bobUsageRow = dbCtx.sqlite
      .prepare("SELECT attempts, successes, inflight FROM gw_free_daily_usage WHERE username = 'bob'")
      .get() as { attempts: number; successes: number; inflight: number };
    expect(bobUsageRow).toEqual({ attempts: 6, successes: 0, inflight: 0 });
  });

  it("serves exact public contracts on /catalog, /free-quota, /status (zero supplier leak) and admin economics on /admin/gateway/economics", async () => {
    const customEnv = makeEnv(dbCtx.db, kvCtx.kv, {
      GATEWAY_API_ORIGIN: "https://api.agentied.work",
      GATEWAY_BACKUP_API_ORIGIN: "https://api-backup.agentied.work",
    });
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    await adminCredit(customEnv, "alice", 5_000_000);
    const { apiKey } = await userCreateKey(customEnv, aliceToken, { name: "Contract Test Key" });

    const ch = await adminCreateChannel(customEnv, {
      name: "secret-vendor-node-alpha",
      baseUrl: "https://secret-vendor-alpha.example/v1",
      protocol: "both",
      apiKey: "sk-secret-alpha-xyz",
      models: ["*"],
      supplierSlug: "vendor-alpha-private",
      qualityTier: "verified",
      costInputCnyPerM: 0.04,
      costOutputCnyPerM: 0.16,
    });

    // PATCH channel economics
    const patchChRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels/${ch.id}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ costInputCnyPerM: 0.05, costOutputCnyPerM: 0.2 }),
      }),
      customEnv,
    );
    expect(patchChRes.status).toBe(200);
    const patchedCh = (await patchChRes.json()) as {
      channel: {
        supplierSlug: string;
        qualityTier: string;
        costInputCnyPerM: number;
        costOutputCnyPerM: number;
      };
    };
    expect(patchedCh.channel).toMatchObject({
      supplierSlug: "vendor-alpha-private",
      qualityTier: "verified",
      costInputCnyPerM: 0.05,
      costOutputCnyPerM: 0.2,
    });

    // Execute 1 free trial call + 1 paid call so economics & status have real metrics
    fetchSpy
      .mockImplementationOnce(async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "free" } }],
            usage: { prompt_tokens: 1000, completion_tokens: 500 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockImplementationOnce(async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "paid" } }],
            usage: { prompt_tokens: 1000, completion_tokens: 500 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
      }),
      customEnv,
    );
    await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.1-sol", messages: [{ role: "user", content: "hi" }] }),
      }),
      customEnv,
    );

    // 1. GET /api/v1/gateway/catalog
    const catRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/gateway/catalog`), customEnv);
    expect(catRes.status).toBe(200);
    const catText = await catRes.text();
    expect(catText).not.toContain("secret-vendor-node-alpha");
    expect(catText).not.toContain("vendor-alpha-private");
    const catJson = JSON.parse(catText) as {
      ok: boolean;
      baseUrl: string;
      models: Array<{
        id: string;
        officialOutputCnyPerM: number | null;
        cacheWriteCnyPerM: number | null;
      }>;
      freeCampaign: { id: string; modelId: string; dailyCalls: number; dailyTokens: number } | null;
      apiEndpoints: Array<{ id: string; baseUrl: string; rootUrl: string; recommended?: boolean }>;
    };
    expect(catJson.ok).toBe(true);
    expect(catJson.baseUrl).toBe("https://api.agentied.work/v1");
    expect(catJson.apiEndpoints).toEqual([
      {
        id: "primary",
        label: "主线路",
        baseUrl: "https://api.agentied.work/v1",
        rootUrl: "https://api.agentied.work",
        recommended: true,
      },
      {
        id: "backup",
        label: "备用线路",
        baseUrl: "https://api-backup.agentied.work/v1",
        rootUrl: "https://api-backup.agentied.work",
      },
    ]);
    expect(catJson.freeCampaign).toMatchObject({
      id: "ds_v41_flash_daily",
      modelId: "deepseek-v4.1-flash",
      dailyCalls: 30,
      dailyTokens: 300000,
    });
    const sonnet = catJson.models.find((m) => m.id === "claude-sonnet-5-5");
    expect(sonnet?.officialOutputCnyPerM).toBe(73);
    expect(sonnet?.cacheWriteCnyPerM).toBe(4.95);

    // 2. GET /api/v1/gateway/free-quota (auth required + no-store + exact contract)
    const anonFq = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/gateway/free-quota`), customEnv);
    expect(anonFq.status).toBe(401);

    const fqRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/free-quota`, {
        headers: { "X-RP-Auth": aliceToken },
      }),
      customEnv,
    );
    expect(fqRes.status).toBe(200);
    expect(fqRes.headers.get("cache-control")).toBe("no-store");
    const fqJson = (await fqRes.json()) as Record<string, unknown>;
    expect(fqJson).toMatchObject({
      ok: true,
      bjDay: getBeijingDayString(),
      dailyCallsUsed: 1,
      dailyCallsRemaining: 29,
      dailyAttemptsUsed: 1,
      dailyAttemptsLimit: 90,
      dailyTokensUsed: 1500,
      dailyTokensLimit: 300000,
      bonusTokensRemaining: 0,
      hasActiveKey: true,
    });
    expect(fqJson.campaign).toMatchObject({ id: "ds_v41_flash_daily", modelId: "deepseek-v4.1-flash" });

    // 3. GET /api/v1/gateway/status (public, 30s cache, ZERO supplier leakage!)
    const stRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/gateway/status`), customEnv);
    expect(stRes.status).toBe(200);
    expect(stRes.headers.get("cache-control")).toContain("public, max-age=30");
    const stText = await stRes.text();
    expect(stText).not.toContain("secret-vendor-node-alpha");
    expect(stText).not.toContain("vendor-alpha-private");
    expect(stText).not.toContain("secret-vendor-alpha.example");
    const stJson = JSON.parse(stText) as {
      ok: boolean;
      overall: string;
      updatedAt: string;
      successRate24hPct: number;
      avgTtftMs24h: number;
      activeModelCount: number;
      endpoints: unknown[];
    };
    expect(stJson.ok).toBe(true);
    expect(stJson.overall).toBe("healthy");
    expect(stJson.successRate24hPct).toBe(100);
    expect(stJson.avgTtftMs24h).toBeGreaterThanOrEqual(1);
    expect(stJson.activeModelCount).toBe(7);
    expect(stJson.endpoints).toHaveLength(2);

    // 4. GET /api/v1/admin/gateway/economics (admin auth required + exact 24h/7d & channel breakdown)
    const anonEcon = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/economics`),
      customEnv,
    );
    expect(anonEcon.status).toBe(401);

    const econRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/economics`, {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      customEnv,
    );
    expect(econRes.status).toBe(200);
    expect(econRes.headers.get("cache-control")).toBe("no-store");
    const econJson = (await econRes.json()) as {
      ok: boolean;
      window24h: {
        orderCount: number;
        settledCount: number;
        freeTrialCount: number;
        revenueMicro: number;
        purchaseCostMicro: number;
        grossMarginMicro: number;
        freeTrialCostMicro: number;
      };
      window7d: { orderCount: number; revenueMicro: number };
      channels: Array<{
        channelId: number;
        supplierSlug: string;
        qualityTier: string;
        requests24h: number;
        successRate24hPct: number;
      }>;
    };
    expect(econJson.ok).toBe(true);
    // Paid gpt-6.1-sol: 1000*0.45 + 500*2.25 = 450 + 1125 = 1575 revenue;
    // Purchase cost for each call (1000*0.05 + 500*0.2 = 150) -> total purchase 300, free trial cost 150, margin 1275!
    expect(econJson.window24h).toMatchObject({
      orderCount: 2,
      settledCount: 2,
      freeTrialCount: 1,
      revenueMicro: 1575,
      purchaseCostMicro: 300,
      grossMarginMicro: 1275,
      freeTrialCostMicro: 150,
    });
    expect(econJson.window7d.revenueMicro).toBe(1575);
    expect(econJson.channels).toHaveLength(1);
    expect(econJson.channels[0]).toMatchObject({
      channelId: ch.id,
      supplierSlug: "vendor-alpha-private",
      qualityTier: "verified",
      requests24h: 2,
      successRate24hPct: 100,
    });
  });

  // ================= SECURITY & AUDIT REGRESSION TESTS (P0 #1, P1 #2-#12) =================

  it("P0 #1 + P1 #5 + P1 #6: mid-stream SSE error frames (Chat error & Responses response.failed) and 4xx errors scrub supplierSlug, refund 100% paid hold, and never burn free-trial successes", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    await adminCredit(env, "alice", 1_000_000);
    const { apiKey, key } = await userCreateKey(env, aliceToken, {
      name: "SSE Error Scrub Key",
      unlimitedQuota: false,
      quotaLimitMicro: 500_000,
    });

    await adminCreateChannel(env, {
      name: "secret-chan-alpha",
      baseUrl: "https://secret-alpha.example/v1",
      protocol: "both",
      apiKey: "sk-upstream-secret-777",
      models: ["*"],
      supplierSlug: "SecretSlugVendor99",
      qualityTier: "verified",
      costInputCnyPerM: 0.2,
      costOutputCnyPerM: 1.0,
    });

    // 1. Paid Chat SSE mid-stream {"error": ...} WITH usage chunk -> scrubs supplierSlug AND charges ¥0 (refunds hold, 0 drift)!
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        sseStreamFromChunks([
          'data: {"id":"c1","choices":[{"delta":{"content":"partial"}}],"usage":{"prompt_tokens":5000,"completion_tokens":500}}\n\n',
          'data: {"error":{"type":"server_error","message":"Upstream SecretSlugVendor99 overloaded at secret-alpha.example with sk-upstream-secret-777"}}\n\n',
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );

    const chatErrRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.1-sol",
          stream: true,
          messages: [{ role: "user", content: "hello" }],
        }),
      }),
      env,
    );
    expect(chatErrRes.status).toBe(200);
    const chatReqId = chatErrRes.headers.get("x-request-id")!;
    const chatBody = await chatErrRes.text();
    expect(chatBody).not.toContain("SecretSlugVendor99");
    expect(chatBody).not.toContain("secret-alpha.example");
    expect(chatBody).not.toContain("sk-upstream-secret-777");
    expect(chatBody).toContain("[upstream]");

    const chatOrder = dbCtx.sqlite
      .prepare("SELECT state, charge_micro, http_status, error_code FROM gw_orders WHERE request_id = ?")
      .get(chatReqId) as Record<string, unknown>;
    expect(chatOrder).toEqual({
      state: "released",
      charge_micro: 0,
      http_status: 502,
      error_code: "upstream_stream_error_frame",
    });

    // 2. Paid Responses SSE mid-stream {"type":"response.failed","response":{"error":{...}}} -> scrubs supplierSlug AND charges ¥0!
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        sseStreamFromChunks([
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"partial text"}\n\n',
          'event: response.failed\ndata: {"type":"response.failed","response":{"id":"resp_1","status":"failed","usage":{"input_tokens":8000,"output_tokens":400},"error":{"code":"server_error","message":"secretslugvendor99 gateway failure on secret-alpha.example"}}}\n\n',
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );

    const respErrRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/responses`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.1-sol",
          stream: true,
          input: "hello responses",
        }),
      }),
      env,
    );
    expect(respErrRes.status).toBe(200);
    const respReqId = respErrRes.headers.get("x-request-id")!;
    const respBody = await respErrRes.text();
    expect(respBody).toContain("partial text");
    expect(respBody.toLowerCase()).not.toContain("secretslugvendor99");
    expect(respBody).not.toContain("secret-alpha.example");
    expect(respBody).toContain("[upstream]");

    const respOrder = dbCtx.sqlite
      .prepare("SELECT state, charge_micro, http_status, error_code FROM gw_orders WHERE request_id = ?")
      .get(respReqId) as Record<string, unknown>;
    expect(respOrder).toEqual({
      state: "released",
      charge_micro: 0,
      http_status: 502,
      error_code: "upstream_stream_error_frame",
    });

    const respAttempt = dbCtx.sqlite
      .prepare("SELECT result, http_status, error_code, purchase_micro FROM gw_attempts WHERE request_id = ?")
      .get(respReqId) as Record<string, unknown>;
    expect(respAttempt).toEqual({
      result: "stream_error",
      http_status: 502,
      error_code: "upstream_stream_error_frame",
      purchase_micro: null,
    });

    // Wallet & key quota MUST be 100% untouched (0 charge, 0 drift, 0 request_count)
    const walletAfterPaidErrs = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, request_count FROM api_wallets WHERE username = 'alice'")
      .get() as Record<string, unknown>;
    expect(walletAfterPaidErrs).toEqual({ balance_micro: 1_000_000, used_micro: 0, request_count: 0 });
    const keyAfterPaidErrs = dbCtx.sqlite
      .prepare("SELECT used_micro FROM api_keys WHERE id = ?")
      .get(key.id) as { used_micro: number };
    expect(keyAfterPaidErrs.used_micro).toBe(0);

    // 3. Free-trial mid-stream response.failed MUST NOT increment successes or request_count (only attempts)
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        sseStreamFromChunks([
          'data: {"type":"response.failed","response":{"status":"failed","error":{"message":"SecretSlugVendor99 dropped stream"}}}\n\n',
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );
    const freeErrRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/responses`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          stream: true,
          input: "free trial stream fail",
        }),
      }),
      env,
    );
    expect(freeErrRes.status).toBe(200);
    const freeErrBody = await freeErrRes.text();
    expect(freeErrBody).not.toContain("SecretSlugVendor99");

    const freeUsageAfter = dbCtx.sqlite
      .prepare(
        "SELECT attempts, successes, inflight FROM gw_free_daily_usage WHERE username = 'alice' AND campaign_id = 'ds_v41_flash_daily'",
      )
      .get() as { attempts: number; successes: number; inflight: number };
    expect(freeUsageAfter).toEqual({ attempts: 1, successes: 0, inflight: 0 });

    // 4. 4xx JSON error path ALSO scrubs channel.supplierSlug case-insensitively
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          error: { message: "Bad parameter rejected by secretslugvendor99 router" },
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      ),
    );
    const badReqRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.1-sol",
          messages: [{ role: "user", content: "bad" }],
        }),
      }),
      env,
    );
    expect(badReqRes.status).toBe(400);
    const badReqBody = await badReqRes.text();
    expect(badReqBody.toLowerCase()).not.toContain("secretslugvendor99");
    expect(badReqBody).toContain("[upstream]");
  });

  it("P1 #12: client_cancelled before any generated output arrives settles as 499 released with zero charge and does not burn free-trial successes", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    await adminCredit(env, "alice", 500_000);
    const { apiKey, key } = await userCreateKey(env, aliceToken, {
      name: "Client Cancel Key",
      unlimitedQuota: false,
      quotaLimitMicro: 200_000,
    });

    await adminCreateChannel(env, {
      name: "cancel-test-ch",
      baseUrl: "https://cancel-test.example/v1",
      protocol: "openai",
      apiKey: "sk-cancel-test",
      models: ["*"],
    });

    // Role-only frame (zero actual output text/reasoning/tool-call emitted before client aborts)
    const makeSlowStream = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"id":"c_cancel","choices":[{"delta":{"role":"assistant"}}]}\n\n',
            ),
          );
          // Stay open with no content and no usage until client cancels
        },
      });

    // 1. Paid stream cancelled before any usage arrives -> 499 released, ¥0 charge, hold refunded, request_count unchanged
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(makeSlowStream(), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
    );

    const paidRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.1-sol",
          stream: true,
          messages: [{ role: "user", content: "cancel me" }],
        }),
      }),
      env,
    );
    expect(paidRes.status).toBe(200);
    const paidReqId = paidRes.headers.get("x-request-id")!;
    const paidReader = paidRes.body!.getReader();
    await paidReader.read();
    await paidReader.cancel("user_aborted");

    const paidOrder = dbCtx.sqlite
      .prepare("SELECT state, charge_micro, http_status, error_code FROM gw_orders WHERE request_id = ?")
      .get(paidReqId) as Record<string, unknown>;
    expect(paidOrder).toEqual({
      state: "released",
      charge_micro: 0,
      http_status: 499,
      error_code: "client_cancelled",
    });

    const paidAttempt = dbCtx.sqlite
      .prepare("SELECT result, http_status, error_code FROM gw_attempts WHERE request_id = ?")
      .get(paidReqId) as Record<string, unknown>;
    expect(paidAttempt).toEqual({
      result: "client_cancelled",
      http_status: 499,
      error_code: "client_cancelled",
    });

    const walletAfterPaidCancel = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, request_count FROM api_wallets WHERE username = 'alice'")
      .get() as Record<string, unknown>;
    expect(walletAfterPaidCancel).toEqual({ balance_micro: 500_000, used_micro: 0, request_count: 0 });
    const keyAfterPaidCancel = dbCtx.sqlite
      .prepare("SELECT used_micro FROM api_keys WHERE id = ?")
      .get(key.id) as { used_micro: number };
    expect(keyAfterPaidCancel.used_micro).toBe(0);

    // 2. Free-trial stream cancelled with 0 tokens -> 499 released, attempts=1, successes=0, inflight=0, request_count=0
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(makeSlowStream(), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
    );

    const freeRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          stream: true,
          messages: [{ role: "user", content: "cancel free" }],
        }),
      }),
      env,
    );
    expect(freeRes.status).toBe(200);
    const freeReqId = freeRes.headers.get("x-request-id")!;
    const freeReader = freeRes.body!.getReader();
    await freeReader.read();
    await freeReader.cancel("user_aborted");

    const freeOrder = dbCtx.sqlite
      .prepare("SELECT state, charge_micro, http_status, error_code FROM gw_orders WHERE request_id = ?")
      .get(freeReqId) as Record<string, unknown>;
    expect(freeOrder).toEqual({
      state: "released",
      charge_micro: 0,
      http_status: 499,
      error_code: "client_cancelled",
    });

    const freeDaily = dbCtx.sqlite
      .prepare(
        "SELECT attempts, successes, inflight FROM gw_free_daily_usage WHERE username = 'alice' AND campaign_id = 'ds_v41_flash_daily'",
      )
      .get() as { attempts: number; successes: number; inflight: number };
    expect(freeDaily).toEqual({ attempts: 1, successes: 0, inflight: 0 });

    const walletAfterFreeCancel = dbCtx.sqlite
      .prepare("SELECT request_count FROM api_wallets WHERE username = 'alice'")
      .get() as { request_count: number };
    expect(walletAfterFreeCancel.request_count).toBe(0);
  });

  it("P1 #2: bonus-token fallback caps inflight at 1 under a 20-request concurrent burst (prevents concurrent free overdraft)", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    const { apiKey } = await userCreateKey(env, aliceToken, { name: "Bonus Burst Key" });

    await adminCreateChannel(env, {
      name: "ds-bonus-ch",
      baseUrl: "https://ds-bonus.example/v1",
      protocol: "openai",
      apiKey: "sk-ds-bonus",
      models: ["deepseek-v4.1-flash"],
    });

    // Exhaust Alice's daily quota and grant ONLY 1 bonus token
    const bjDay = getBeijingDayString();
    dbCtx.sqlite
      .prepare(
        `INSERT INTO gw_free_daily_usage (campaign_id, username, bj_day, attempts, successes, inflight, used_tokens)
         VALUES ('ds_v41_flash_daily', 'alice', ?, 30, 30, 0, 300000)`,
      )
      .run(bjDay);
    dbCtx.sqlite
      .prepare(
        `INSERT INTO gw_free_bonus_ledger (username, delta_tokens, ref_id, note)
         VALUES ('alice', 1, 'bonus-1tok', '1-token overdraft probe')`,
      )
      .run();

    let maxConcurrentObserved = 0;
    let currentInflight = 0;
    fetchSpy.mockImplementation(async () => {
      currentInflight += 1;
      maxConcurrentObserved = Math.max(maxConcurrentObserved, currentInflight);
      await new Promise((r) => setTimeout(r, 30));
      currentInflight -= 1;
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "bonus-ok" } }],
          usage: { prompt_tokens: 500, completion_tokens: 100 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    // Launch 20 concurrent requests with ¥0 wallet balance and 1 bonus token
    const burst = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.fetch(
          new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: "deepseek-v4.1-flash",
              messages: [{ role: "user", content: "burst" }],
            }),
          }),
          env,
        ),
      ),
    );

    const okCount = burst.filter((r) => r.status === 200).length;
    const rejectedCount = burst.filter((r) => r.status === 402).length;
    expect(okCount).toBe(1);
    expect(rejectedCount).toBe(19);
    expect(maxConcurrentObserved).toBe(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Bonus balance is now 0 and inflight is 0
    const bonusRow = dbCtx.sqlite
      .prepare("SELECT COALESCE(SUM(delta_tokens), 0) AS total FROM gw_free_bonus_ledger WHERE username = 'alice'")
      .get() as { total: number };
    expect(bonusRow.total).toBe(0);
    const usageRow = dbCtx.sqlite
      .prepare("SELECT inflight FROM gw_free_daily_usage WHERE username = 'alice' AND bj_day = ?")
      .get(bjDay) as { inflight: number };
    expect(usageRow.inflight).toBe(0);
  });

  it("P1 #3: fixes all 4 Circuit Breaker race conditions (stale ok, non-probe half_open fail, concurrent trip double-revision, single-user multi-IP solo-trip)", async () => {
    const ch = await adminCreateChannel(env, {
      name: "cb-race-ch",
      baseUrl: "https://cb-race.example/v1",
      protocol: "openai",
      apiKey: "sk-cb-race",
      models: ["gpt-6.1-sol"],
    });

    const t0 = 1_750_000_000_000;

    // 1. Single user switching across 2 IP clusters (Wi-Fi + cellular) CANNOT solo-trip a healthy channel!
    for (let i = 0; i < 4; i++) {
      await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
        channelId: ch.id,
        modelId: "gpt-6.1-sol",
        protocol: "openai",
        username: "solo_user",
        ipCluster: i % 2 === 0 ? "wifi_cluster_aaa" : "cell_cluster_bbb",
        outcome: "attributable_fail",
        errorCode: "upstream_503",
        latencyMs: 100,
        nowMs: t0 + i * 1000,
      });
    }
    const cbAfterSolo = dbCtx.sqlite
      .prepare("SELECT state FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id);
    expect(cbAfterSolo).toBeUndefined();

    // 2. Second distinct user triggers multi-source trip -> circuit OPENS with revision = 2
    await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
      channelId: ch.id,
      modelId: "gpt-6.1-sol",
      protocol: "openai",
      username: "second_user",
      ipCluster: "other_cluster_ccc",
      outcome: "attributable_fail",
      errorCode: "upstream_503",
      latencyMs: 100,
      nowMs: t0 + 5000,
    });
    const cbOpened = dbCtx.sqlite
      .prepare("SELECT state, revision, open_until FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id) as { state: string; revision: number; open_until: number };
    expect(cbOpened.state).toBe("open");
    expect(cbOpened.revision).toBe(2);
    expect(cbOpened.open_until).toBe(t0 + 5000 + 60_000);

    // 3. Stale pre-outage `ok` (non-probe) MUST NOT close an actively open circuit!
    await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
      channelId: ch.id,
      modelId: "gpt-6.1-sol",
      protocol: "openai",
      username: "stale_user",
      ipCluster: "stale_ip",
      outcome: "ok",
      ttftMs: 50,
      latencyMs: 120,
      isHalfOpenProbe: false,
      nowMs: t0 + 10_000, // still well before open_until
    });
    const cbAfterStaleOk = dbCtx.sqlite
      .prepare("SELECT state, revision, open_until FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id) as { state: string; revision: number; open_until: number };
    expect(cbAfterStaleOk).toEqual(cbOpened);

    // 4. Advance past open_until and claim half_open probe via selectOrderedUpstreamChannels
    const tProbe = t0 + 70_000;
    const probeCandidates = await selectOrderedUpstreamChannels(dbCtx.db, "gpt-6.1-sol", "openai", {
      nowMs: tProbe,
      allowClaimHalfOpenProbe: true,
    });
    expect(probeCandidates).toHaveLength(1);
    expect(probeCandidates[0]!.isHalfOpenProbe).toBe(true);
    const cbHalfOpen = dbCtx.sqlite
      .prepare("SELECT state, revision, half_open_lease_until FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id) as { state: string; revision: number; half_open_lease_until: number };
    expect(cbHalfOpen.state).toBe("half_open");
    expect(cbHalfOpen.revision).toBe(3);

    // 5. Non-probe stale failure MUST NOT poison/re-open an active half_open circuit!
    await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
      channelId: ch.id,
      modelId: "gpt-6.1-sol",
      protocol: "openai",
      username: "stale_fail_user",
      ipCluster: "stale_fail_ip",
      outcome: "attributable_fail",
      errorCode: "upstream_503",
      latencyMs: 100,
      isHalfOpenProbe: false,
      nowMs: tProbe + 500,
    });
    const cbAfterNonProbeFail = dbCtx.sqlite
      .prepare("SELECT state, revision FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id) as { state: string; revision: number };
    expect(cbAfterNonProbeFail).toEqual({ state: "half_open", revision: 3 });

    // Non-probe stale `ok` ALSO MUST NOT prematurely close half_open!
    await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
      channelId: ch.id,
      modelId: "gpt-6.1-sol",
      protocol: "openai",
      username: "stale_ok_user",
      ipCluster: "stale_ok_ip",
      outcome: "ok",
      ttftMs: 50,
      latencyMs: 100,
      isHalfOpenProbe: false,
      nowMs: tProbe + 600,
    });
    const cbAfterNonProbeOk = dbCtx.sqlite
      .prepare("SELECT state, revision FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id) as { state: string; revision: number };
    expect(cbAfterNonProbeOk).toEqual({ state: "half_open", revision: 3 });

    // Genuine half_open probe `ok` DOES close circuit cleanly back to revision = 1!
    await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
      channelId: ch.id,
      modelId: "gpt-6.1-sol",
      protocol: "openai",
      username: "probe_user",
      ipCluster: "probe_ip",
      outcome: "ok",
      ttftMs: 80,
      latencyMs: 150,
      isHalfOpenProbe: true,
      nowMs: tProbe + 1000,
    });
    const cbClosed = dbCtx.sqlite
      .prepare("SELECT state, revision, open_until FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id) as { state: string; revision: number; open_until: number | null };
    expect(cbClosed).toEqual({ state: "closed", revision: 1, open_until: null });

    // 6. Concurrent multi-source trips while closed MUST NOT double-increment revision
    const tTrip = tProbe + 400_000; // fresh 5-minute window
    await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
      channelId: ch.id,
      modelId: "gpt-6.1-sol",
      protocol: "openai",
      username: "u1",
      ipCluster: "ip1",
      outcome: "attributable_fail",
      nowMs: tTrip,
    });
    await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
      channelId: ch.id,
      modelId: "gpt-6.1-sol",
      protocol: "openai",
      username: "u2",
      ipCluster: "ip2",
      outcome: "attributable_fail",
      nowMs: tTrip + 10,
    });
    // Trigger 2 concurrent trip evaluations at the same instant
    await Promise.all([
      recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
        channelId: ch.id,
        modelId: "gpt-6.1-sol",
        protocol: "openai",
        username: "u1",
        ipCluster: "ip1",
        outcome: "attributable_fail",
        nowMs: tTrip + 20,
      }),
      recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
        channelId: ch.id,
        modelId: "gpt-6.1-sol",
        protocol: "openai",
        username: "u2",
        ipCluster: "ip2",
        outcome: "attributable_fail",
        nowMs: tTrip + 25,
      }),
    ]);
    const cbAfterConcurrentTrip = dbCtx.sqlite
      .prepare("SELECT state, revision FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id) as { state: string; revision: number };
    expect(cbAfterConcurrentTrip).toEqual({ state: "open", revision: 2 });
  });

  it("P1 #4: 402-rejected requests (paid and exhausted free-trial) NEVER claim or waste a half_open probe lease", async () => {
    const brokeToken = await seedSession(kvCtx.kv, "broke_user");
    const fundedToken = await seedSession(kvCtx.kv, "funded_user");
    await adminCredit(env, "funded_user", 1_000_000);
    const { apiKey: brokeKey } = await userCreateKey(env, brokeToken, { name: "Broke Key" });
    const { apiKey: fundedKey } = await userCreateKey(env, fundedToken, { name: "Funded Key" });

    const ch = await adminCreateChannel(env, {
      name: "probe-guard-ch",
      baseUrl: "https://probe-guard.example/v1",
      protocol: "openai",
      apiKey: "sk-probe-guard",
      models: ["gpt-6.1-sol", "deepseek-v4.1-flash"],
    });

    const pastOpenUntil = Date.now() - 5000;
    // Seed expired 'open' circuits for both a paid model and the free-trial model
    dbCtx.sqlite
      .prepare(
        `INSERT INTO gw_circuit_states (channel_id, model_id, protocol, state, revision, open_until, half_open_lease_until, fail_reason, updated_at)
         VALUES (?, 'gpt-6.1-sol', 'openai', 'open', 2, ?, NULL, 'test_outage', ?)`,
      )
      .run(ch.id, pastOpenUntil, pastOpenUntil - 60_000);
    dbCtx.sqlite
      .prepare(
        `INSERT INTO gw_circuit_states (channel_id, model_id, protocol, state, revision, open_until, half_open_lease_until, fail_reason, updated_at)
         VALUES (?, 'deepseek-v4.1-flash', 'openai', 'open', 2, ?, NULL, 'test_outage', ?)`,
      )
      .run(ch.id, pastOpenUntil, pastOpenUntil - 60_000);

    // Exhaust broke_user's daily free quota too
    dbCtx.sqlite
      .prepare(
        `INSERT INTO gw_free_daily_usage (campaign_id, username, bj_day, attempts, successes, inflight, used_tokens)
         VALUES ('ds_v41_flash_daily', 'broke_user', ?, 30, 30, 0, 300000)`,
      )
      .run(getBeijingDayString());

    // 1. Paid 402 insufficient_quota MUST NOT claim half_open lease
    const paid402 = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${brokeKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.1-sol", messages: [{ role: "user", content: "hi" }] }),
      }),
      env,
    );
    expect(paid402.status).toBe(402);

    const paidCb = dbCtx.sqlite
      .prepare("SELECT state, revision, half_open_lease_until FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id) as { state: string; revision: number; half_open_lease_until: number | null };
    expect(paidCb).toEqual({ state: "open", revision: 2, half_open_lease_until: null });

    // 2. Exhausted free-trial 402 free_quota_exhausted MUST NOT claim half_open lease
    const free402 = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${brokeKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
      }),
      env,
    );
    expect(free402.status).toBe(402);

    const freeCb = dbCtx.sqlite
      .prepare("SELECT state, revision, half_open_lease_until FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'deepseek-v4.1-flash'")
      .get(ch.id) as { state: string; revision: number; half_open_lease_until: number | null };
    expect(freeCb).toEqual({ state: "open", revision: 2, half_open_lease_until: null });

    // 3. Subsequent legitimate funded request CAN immediately claim the half_open probe lease & recover the circuit!
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "recovered" } }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const fundedOk = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${fundedKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.1-sol", messages: [{ role: "user", content: "probe" }] }),
      }),
      env,
    );
    expect(fundedOk.status).toBe(200);
    const recoveredCb = dbCtx.sqlite
      .prepare("SELECT state, revision FROM gw_circuit_states WHERE channel_id = ? AND model_id = 'gpt-6.1-sol'")
      .get(ch.id) as { state: string; revision: number };
    expect(recoveredCb).toEqual({ state: "closed", revision: 1 });
  });

  it("P1 #7 + P1 #8 + P1 #10: blocks depth-20 nested JSON hold bypass, checks output price ratio on price_guard_triggered, and aligns maxPriceMultiplier bounds to [0.05, 20]", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    await adminCredit(env, "alice", 10_000); // ¥0.01

    await adminCreateChannel(env, {
      name: "deep-json-ch",
      baseUrl: "https://deep-json.example/v1",
      protocol: "openai",
      apiKey: "sk-deep-json",
      models: ["*"],
    });

    // 1. P1 #7: Build a depth-20 nested JSON payload containing 300KB of text -> dynamic hold MUST NOT bypass to 16 chars!
    let nested: unknown = "x".repeat(300_000);
    for (let d = 0; d < 20; d++) {
      nested = { layer: nested };
    }
    const deepHold = estimateRequestHoldMicro(
      { inputCnyPerM: 7.92, outputCnyPerM: 39.6, cacheReadCnyPerM: 0.792, cacheWriteCnyPerM: 9.9 },
      { messages: [{ role: "user", content: nested }], max_tokens: 256 },
    );
    expect(deepHold).toBeGreaterThanOrEqual(792_000);

    const { apiKey } = await userCreateKey(env, aliceToken, { name: "Deep JSON Key" });
    const deepRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          max_tokens: 256,
          messages: [{ role: "user", content: nested }],
        }),
      }),
      env,
    );
    expect(deepRes.status).toBe(402);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // 2. P1 #10: maxPriceMultiplier bounds strictly [0.05, 20]
    for (const badVal of [0, -1, 0.04, 20.01, 100]) {
      const badRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
          method: "POST",
          headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
          body: JSON.stringify({ name: `BadMult-${badVal}`, maxPriceMultiplier: badVal }),
        }),
        env,
      );
      expect(badRes.status, `maxPriceMultiplier=${badVal} should be rejected`).toBe(400);
    }

    const { key: minBoundKey } = await userCreateKey(env, aliceToken, {
      name: "MinBound005",
      maxPriceMultiplier: 0.05,
    });
    expect(minBoundKey.maxPriceMultiplier).toBe(0.05);

    const { key: maxBoundKey } = await userCreateKey(env, aliceToken, {
      name: "MaxBound20",
      maxPriceMultiplier: 20,
    });
    expect(maxBoundKey.maxPriceMultiplier).toBe(20);

    // 3. P1 #8: price_guard_triggered checks output ratio too!
    // deepseek-v4.1-flash: input = 0.0876 / 1.0 = 0.0876x (passes 0.12x),
    //                      output = 0.3504 / 2.0 = 0.1752x (> 0.12x -> MUST trigger 402 price_guard_triggered!)
    const { apiKey: outGuardKey } = await userCreateKey(env, aliceToken, {
      name: "Output Ratio Guard Key",
      maxPriceMultiplier: 0.12,
    });
    const outGuardRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${outGuardKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          messages: [{ role: "user", content: "output guard" }],
        }),
      }),
      env,
    );
    expect(outGuardRes.status).toBe(402);
    const outGuardJson = (await outGuardRes.json()) as { error: { code: string } };
    expect(outGuardJson.error.code).toBe("price_guard_triggered");
  });

  it("P1 #11: lazy expired 'held' gw_orders reaper recovers locked paid balance/key-quota and free-trial inflight cleanly with 0 ledger drift", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    const bobToken = await seedSession(kvCtx.kv, "bob");
    await adminCredit(env, "alice", 50_000);
    const { apiKey: aliceKey, key: aliceKeyMeta } = await userCreateKey(env, aliceToken, {
      name: "Alice Reaper Key",
      unlimitedQuota: false,
      quotaLimitMicro: 50_000,
    });

    await adminCreateChannel(env, {
      name: "reaper-ch",
      baseUrl: "https://reaper.example/v1",
      protocol: "openai",
      apiKey: "sk-reaper",
      models: ["*"],
    });

    // 1. Simulate an isolate crash leaving an expired paid 'held' gw_orders row that locked ALL ¥0.05 (50,000 micro) of wallet & key quota!
    const holdOk = await holdBalanceAndKeyQuotaAtomically(dbCtx.db, "alice", aliceKeyMeta.id, 50_000, {
      requestId: "req_crashed_paid_1",
      modelId: "gpt-6.1-sol",
      endpoint: "/chat/completions",
    });
    expect(holdOk.ok).toBe(true);
    dbCtx.sqlite
      .prepare("UPDATE gw_orders SET expires_at = datetime('now', '-5 minutes') WHERE request_id = 'req_crashed_paid_1'")
      .run();

    // Verify wallet balance is currently 0 and key used_micro is 50,000 (completely locked!)
    const lockedWallet = dbCtx.sqlite
      .prepare("SELECT balance_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number };
    expect(lockedWallet.balance_micro).toBe(0);

    // Next request hits insufficient_balance -> lazy reaper automatically reaps req_crashed_paid_1, restores balance/key quota, retries, and SUCCEEDS!
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "recovered-after-reap" } }],
          usage: { prompt_tokens: 1000, completion_tokens: 500 }, // 450 + 1125 = 1575 micro
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const recoveredRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${aliceKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.1-sol",
          messages: [{ role: "user", content: "recover me" }],
        }),
      }),
      env,
    );
    expect(recoveredRes.status).toBe(200);

    // Expired order transitioned cleanly to 'released' with 504 hold_expired
    const reapedOrder = dbCtx.sqlite
      .prepare("SELECT state, charge_micro, http_status, error_code FROM gw_orders WHERE request_id = 'req_crashed_paid_1'")
      .get() as Record<string, unknown>;
    expect(reapedOrder).toEqual({
      state: "released",
      charge_micro: 0,
      http_status: 504,
      error_code: "hold_expired",
    });

    // Re-running reaper or late settleUsageAtomically is 100% idempotent (0 double refund!)
    expect(await reapExpiredHeldOrdersForUser(dbCtx.db, "alice")).toBe(0);
    await settleUsageAtomically(dbCtx.db, {
      requestId: "req_crashed_paid_1",
      username: "alice",
      keyId: aliceKeyMeta.id,
      modelId: "gpt-6.1-sol",
      endpoint: "/chat/completions",
      channelId: null,
      holdMicro: 50_000,
      costMicro: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      latencyMs: 100,
      httpStatus: 502,
      errorCode: "late_error",
    });

    // Verify 0-drift financial invariant!
    const aliceWallet = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, total_recharged_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number; total_recharged_micro: number };
    const aliceKeyAfter = dbCtx.sqlite
      .prepare("SELECT used_micro FROM api_keys WHERE id = ?")
      .get(aliceKeyMeta.id) as { used_micro: number };
    const aliceLogSum = dbCtx.sqlite
      .prepare("SELECT COALESCE(SUM(cost_micro), 0) AS s FROM api_usage_logs WHERE username = 'alice'")
      .get() as { s: number };
    const aliceLedgerSum = dbCtx.sqlite
      .prepare("SELECT COALESCE(SUM(delta_micro), 0) AS s FROM api_wallet_ledger WHERE username = 'alice'")
      .get() as { s: number };

    expect(aliceWallet.balance_micro).toBe(50_000 - 1575);
    expect(aliceWallet.used_micro).toBe(1575);
    expect(aliceKeyAfter.used_micro).toBe(1575);
    expect(aliceWallet.balance_micro).toBe(aliceWallet.total_recharged_micro - aliceLogSum.s);
    expect(aliceWallet.balance_micro).toBe(aliceLedgerSum.s);

    // 2. Simulate an isolate crash leaving an expired free-trial 'held' gw_orders row locking Bob's inflight slot ->
    //    getUserFreeQuotaView reaps it cleanly and restores dailyCallsRemaining!
    dbCtx.sqlite
      .prepare("UPDATE gw_free_campaigns SET daily_calls = 1 WHERE id = 'ds_v41_flash_daily'")
      .run();
    const { key: bobKeyMeta } = await userCreateKey(env, bobToken, { name: "Bob Free Reaper Key" });
    const freeReserve = await reserveFreeTrialSlotAtomically(dbCtx.db, {
      campaignId: "ds_v41_flash_daily",
      requestId: "req_crashed_free_1",
      username: "bob",
      keyId: bobKeyMeta.id,
      modelId: "deepseek-v4.1-flash",
      endpoint: "/chat/completions",
    });
    expect(freeReserve.reserved).toBe(true);
    dbCtx.sqlite
      .prepare("UPDATE gw_orders SET expires_at = datetime('now', '-5 minutes') WHERE request_id = 'req_crashed_free_1'")
      .run();

    const fqRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/free-quota`, {
        headers: { "X-RP-Auth": bobToken },
      }),
      env,
    );
    expect(fqRes.status).toBe(200);
    const fqJson = (await fqRes.json()) as { dailyCallsRemaining: number; dailyCallsUsed: number };
    expect(fqJson.dailyCallsUsed).toBe(0);
    expect(fqJson.dailyCallsRemaining).toBe(1);

    const bobFreeRow = dbCtx.sqlite
      .prepare("SELECT inflight, successes, attempts FROM gw_free_daily_usage WHERE username = 'bob'")
      .get() as { inflight: number; successes: number; attempts: number };
    expect(bobFreeRow).toEqual({ inflight: 0, successes: 0, attempts: 1 });
  });

  it("revokes unused redemption codes by batchNote or single code without affecting redeemed codes", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");

    // Mint 3 codes in batch A and 2 codes in batch B
    const mintA = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({ count: 3, amountCny: 2, batchNote: "ldxp-test-batch-a" }),
      }),
      env,
    );
    expect(mintA.status).toBe(201);
    const bodyA = (await mintA.json()) as { ok: true; codes: string[] };
    expect(bodyA.codes).toHaveLength(3);

    const mintB = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({ count: 2, amountCny: 10, batchNote: "ldxp-test-batch-b" }),
      }),
      env,
    );
    expect(mintB.status).toBe(201);
    const bodyB = (await mintB.json()) as { ok: true; codes: string[] };

    // Redeem 1st code of batch A before revoking the batch
    const redeemOk = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/redeem`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-RP-Auth": aliceToken,
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ code: bodyA.codes[0] }),
      }),
      env,
    );
    expect(redeemOk.status).toBe(200);
    expect(((await redeemOk.json()) as { balanceCny: number }).balanceCny).toBe(2);

    // Revoke entire batch A -> only the 2 unused active codes are revoked; redeemed code stays redeemed
    const revokeBatch = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes/revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({ batchNote: "ldxp-test-batch-a" }),
      }),
      env,
    );
    expect(revokeBatch.status).toBe(200);
    expect(await revokeBatch.json()).toEqual({
      ok: true,
      scope: "batch",
      target: "ldxp-test-batch-a",
      revokedCount: 2,
    });

    // Attempting to redeem a revoked code fails cleanly
    const redeemRevoked = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/redeem`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-RP-Auth": aliceToken,
          Origin: SITE_ORIGIN,
        },
        body: JSON.stringify({ code: bodyA.codes[1] }),
      }),
      env,
    );
    expect(redeemRevoked.status).toBe(400);
    expect(((await redeemRevoked.json()) as { error: string }).error).toBe("code_invalid_or_used");

    // Batch B is untouched; revoking 1 single code by plaintext revokes exactly 1 and leaves the 2nd active
    const revokeSingle = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes/revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({ code: bodyB.codes[0] }),
      }),
      env,
    );
    expect(revokeSingle.status).toBe(200);
    expect(((await revokeSingle.json()) as { revokedCount: number }).revokedCount).toBe(1);

    // Filtering GET /admin/gateway/codes?batchNote=ldxp-test-batch-b returns only batch B (1 active + 1 revoked)
    const listB = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes?batchNote=ldxp-test-batch-b`, {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(listB.status).toBe(200);
    const listBJson = (await listB.json()) as { codes: Array<{ status: string; batchNote: string }> };
    expect(listBJson.codes).toHaveLength(2);
    expect(listBJson.codes.map((c) => c.status).sort()).toEqual(["active", "revoked"]);

    // Rejects ambiguous request with both code and batchNote
    const badRevoke = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes/revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({ code: bodyB.codes[1], batchNote: "ldxp-test-batch-b" }),
      }),
      env,
    );
    expect(badRevoke.status).toBe(400);
  });
});
