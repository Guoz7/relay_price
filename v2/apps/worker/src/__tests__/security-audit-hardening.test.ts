import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import { isPrivateHost, type Env } from "../env.js";
import {
  MAX_CONCURRENT_PAID_HELD_ORDERS,
  calculateTokenCostMicro,
  estimateRequestHoldMicro,
  getBeijingDayString,
  mintRedemptionCodes,
  redeemCodeAtomically,
  sha256Hex,
} from "../lib/gateway-store.js";
import { resetApiRateLimitForTests } from "../lib/shield.js";
import { resetAuthLoginRateLimitForTests } from "../routes/auth.js";
import { resetRegisterRateLimitForTests } from "../lib/email-guard.js";
import {
  resetGatewayPayRateLimitForTests,
  resetGatewayRedeemRateLimitForTests,
} from "../routes/gateway-account.js";
import {
  MAX_GATEWAY_BODY_BYTES,
  resetGatewayProxyRateLimitsForTests,
} from "../routes/gateway-proxy.js";
import { resetMerchantRateLimitsForTests } from "../routes/merchant.js";

const MIGRATION_0003_SQL = readFileSync(
  new URL("../../migrations/0003_user_vault.sql", import.meta.url),
  "utf8",
);
const MIGRATION_0013_SQL = readFileSync(
  new URL("../../migrations/0013_intake_inbox.sql", import.meta.url),
  "utf8",
);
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
      run: (...args: unknown[]) => { changes?: number | bigint; lastInsertRowid?: number | bigint };
    };
    close: () => void;
  };
};

const SITE_ORIGIN = "https://agentied.work";
const ADMIN_SECRET = "sec-audit-admin-secret-2026";
const SHIELD_SECRET = "sec-audit-shield-secret-2026";

function createFullSecuritySqliteDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION_0003_SQL);
  sqlite.exec(MIGRATION_0013_SQL);
  sqlite.exec(MIGRATION_0016_SQL);
  sqlite.exec(MIGRATION_0017_SQL);
  sqlite.exec(MIGRATION_0018_SQL);
  sqlite.exec(MIGRATION_0019_SQL);

  let selectQueryCount = 0;

  const makeStmt = (sql: string, bound: unknown[] = []) => ({
    sql,
    bound,
    bind(...args: unknown[]) {
      return makeStmt(sql, args);
    },
    async first<T>() {
      if (/^\s*SELECT\b/i.test(sql)) selectQueryCount += 1;
      const row = sqlite.prepare(sql).get(...bound);
      return (row ?? null) as T | null;
    },
    async all<T>() {
      if (/^\s*SELECT\b/i.test(sql)) selectQueryCount += 1;
      const rows = sqlite.prepare(sql).all(...bound) as T[];
      return { results: rows, success: true, meta: { changes: 0 } };
    },
    async run() {
      const info = sqlite.prepare(sql).run(...bound);
      return {
        success: true,
        meta: {
          changes: Number(info.changes ?? 0),
          last_row_id: Number(info.lastInsertRowid ?? 0),
        },
      };
    },
  });

  const db = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(stmts: Array<{ sql: string; bound: unknown[] }>) {
      const out: Array<{ results?: unknown[]; success: boolean; meta: { changes: number } }> = [];
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        for (const s of stmts) {
          if (/^\s*SELECT\b/i.test(s.sql)) {
            selectQueryCount += 1;
            const rows = sqlite.prepare(s.sql).all(...s.bound);
            out.push({ results: rows, success: true, meta: { changes: 0 } });
          } else {
            const info = sqlite.prepare(s.sql).run(...s.bound);
            out.push({ success: true, meta: { changes: Number(info.changes ?? 0) } });
          }
        }
        sqlite.exec("COMMIT");
      } catch (err) {
        try {
          sqlite.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw err;
      }
      return out;
    },
  } as unknown as D1Database;

  return {
    sqlite,
    db,
    getSelectCount: () => selectQueryCount,
    resetSelectCount: () => {
      selectQueryCount = 0;
    },
    close: () => sqlite.close(),
  };
}

function createMemoryKv() {
  const store = new Map<string, string>();
  let putCalls = 0;
  let deleteCalls = 0;
  let failNextPutPrefix: string | null = null;
  let failNextDeletePrefix: string | null = null;
  const kv = {
    async get(key: string, type?: string) {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key: string, value: string) {
      putCalls += 1;
      if (failNextPutPrefix && key.startsWith(failNextPutPrefix)) {
        failNextPutPrefix = null;
        throw new Error("simulated_kv_put_failure");
      }
      store.set(key, String(value));
    },
    async delete(key: string) {
      deleteCalls += 1;
      if (failNextDeletePrefix && key.startsWith(failNextDeletePrefix)) {
        failNextDeletePrefix = null;
        throw new Error("simulated_kv_delete_failure");
      }
      store.delete(key);
    },
    async list(opts?: { prefix?: string; limit?: number }) {
      const prefix = opts?.prefix ?? "";
      const keys = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .slice(0, opts?.limit ?? 1000)
        .map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  } as unknown as KVNamespace;
  return {
    kv,
    store,
    getPutCalls: () => putCalls,
    resetPutCalls: () => {
      putCalls = 0;
    },
    getDeleteCalls: () => deleteCalls,
    failNextPutOnce: (prefix: string) => {
      failNextPutPrefix = prefix;
    },
    failNextDeleteOnce: (prefix: string) => {
      failNextDeletePrefix = prefix;
    },
  };
}

function makeEnv(db: D1Database, kv?: KVNamespace): Env {
  return {
    DB: db,
    AUTH_KV: kv,
    ASSETS: {
      fetch: async () =>
        new Response(
          '<!doctype html><html><head><title>RelayPrice</title><meta name="description" content="d"/></head><body><div id="root"></div></body></html>',
          { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
        ),
    } as unknown as Fetcher,
    SITE_NAME: "中转雷达",
    SITE_ORIGIN,
    USD_CNY_RATE: "6.67",
    OFFICIAL_PLAN_CNY: "133",
    ADMIN_SECRET,
    SHIELD_SECRET,
    GATEWAY_ENCRYPTION_SECRET: "sec-audit-enc-secret-2026",
  };
}

async function seedSession(kv: KVNamespace, username: string): Promise<string> {
  const token = `tok_${username}_${"a".repeat(36)}`.slice(0, 48);
  const hash = await sha256Hex(token);
  await kv.put(
    `s:${hash}`,
    JSON.stringify({
      username,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      created_at: new Date().toISOString(),
    }),
  );
  return token;
}

async function adminCreateChannel(env: Env, models: string[] = ["*"]) {
  const res = await app.fetch(
    new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ADMIN_SECRET}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "sec-test-ch",
        baseUrl: "https://sec-upstream.example/v1",
        protocol: "both",
        apiKey: "sk-sec-upstream",
        models,
        priority: 1,
      }),
    }),
    env,
  );
  expect(res.status).toBe(200);
}

async function adminCredit(env: Env, username: string, amountMicro: number) {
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

async function userCreateKey(env: Env, sessionToken: string, name = "Sec Key") {
  const res = await app.fetch(
    new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
      method: "POST",
      headers: { "X-RP-Auth": sessionToken, "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }),
    env,
  );
  expect(res.status).toBe(201);
  return (await res.json()) as { apiKey: string; key: { id: number } };
}

function spyFetchFailClosed() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    throw new Error(`unexpected_outbound_fetch:${String(input)}`);
  });
}

type FetchSpy = ReturnType<typeof spyFetchFailClosed>;

describe("Security Audit P0 & P1 Hardening Regression Suite", () => {
  let dbCtx: ReturnType<typeof createFullSecuritySqliteDb>;
  let kvCtx: ReturnType<typeof createMemoryKv>;
  let env: Env;
  let fetchSpy: FetchSpy;

  beforeEach(() => {
    resetApiRateLimitForTests();
    resetAuthLoginRateLimitForTests();
    resetRegisterRateLimitForTests();
    resetGatewayRedeemRateLimitForTests();
    resetGatewayPayRateLimitForTests();
    resetGatewayProxyRateLimitsForTests();
    resetMerchantRateLimitsForTests();
    dbCtx = createFullSecuritySqliteDb();
    kvCtx = createMemoryKv();
    env = makeEnv(dbCtx.db, kvCtx.kv);
    // N6: Default fetch mock fails closed so unmocked branches can never leak outbound network calls
    fetchSpy = spyFetchFailClosed();
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    dbCtx.close();
  });

  it("P0-1 & B2: distinguishes final usage, partial start usage, and forwarded output deltas on stream cancellation across Chat, Messages, and Responses", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    await adminCredit(env, "alice", 2_000_000);
    const { apiKey } = await userCreateKey(env, aliceToken);
    await adminCreateChannel(env);

    const makeContentStreamWithoutUsage = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              `data: {"id":"c_freeride","choices":[{"delta":{"content":"${"Answer text ".repeat(30)}"}}]}\n\n`,
            ),
          );
        },
      });

    // 1. Paid Chat stream aborted AFTER receiving text -> MUST bill fallback tokens (not ¥0 499 refund)
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(makeContentStreamWithoutUsage(), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
    );

    const paidRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          stream: true,
          messages: [{ role: "user", content: "Write a detailed answer." }],
        }),
      }),
      env,
    );
    expect(paidRes.status).toBe(200);
    const paidReqId = paidRes.headers.get("x-request-id")!;
    const reader = paidRes.body!.getReader();
    await reader.read();
    await reader.cancel("client_closed_before_usage");

    const paidOrder = dbCtx.sqlite
      .prepare("SELECT state, charge_micro, http_status, error_code, completion_tokens FROM gw_orders WHERE request_id = ?")
      .get(paidReqId) as {
      state: string;
      charge_micro: number;
      http_status: number;
      error_code: string;
      completion_tokens: number;
    };
    expect(paidOrder.state).toBe("settled");
    expect(paidOrder.http_status).toBe(200);
    expect(paidOrder.error_code).toBe("client_cancelled");
    expect(paidOrder.completion_tokens).toBeGreaterThanOrEqual(100);
    expect(paidOrder.charge_micro).toBeGreaterThan(0);

    // 2. Anthropic Messages: `message_start` (input=1000, output=0) ONLY + cancel BEFORE any text -> 499 released, ¥0!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"message_start","message":{"usage":{"input_tokens":1000,"output_tokens":0}}}\n\n',
                ),
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const msgStartOnlyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          stream: true,
          max_tokens: 1024,
          messages: [{ role: "user", content: "hello" }],
        }),
      }),
      env,
    );
    const msgStartOnlyReqId = msgStartOnlyRes.headers.get("x-request-id")!;
    const r2 = msgStartOnlyRes.body!.getReader();
    await r2.read();
    await r2.cancel("cancelled_before_any_output");

    const msgStartOnlyOrder = dbCtx.sqlite
      .prepare("SELECT state, charge_micro, http_status, error_code FROM gw_orders WHERE request_id = ?")
      .get(msgStartOnlyReqId) as {
      state: string;
      charge_micro: number;
      http_status: number;
      error_code: string;
    };
    expect(msgStartOnlyOrder).toEqual({
      state: "released",
      charge_micro: 0,
      http_status: 499,
      error_code: "client_cancelled",
    });

    // 3. Anthropic Messages: `message_start` (in=1000, cache_read=400, out=1) + 600 chars delta + cancel BEFORE `message_delta`
    //    -> preserves real prompt/cache counts AND estimates completionTokens >= 200 (not stuck at 1)!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"message_start","message":{"usage":{"input_tokens":1000,"cache_read_input_tokens":400,"output_tokens":1}}}\n\n' +
                    `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"${"x".repeat(600)}"}}\n\n`,
                ),
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const msgPartialRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          stream: true,
          max_tokens: 1024,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
    );
    const msgPartialReqId = msgPartialRes.headers.get("x-request-id")!;
    const r3 = msgPartialRes.body!.getReader();
    await r3.read();
    await r3.cancel("cancelled_mid_generation");

    const msgPartialOrder = dbCtx.sqlite
      .prepare(
        "SELECT state, http_status, prompt_tokens, cached_tokens, completion_tokens, charge_micro FROM gw_orders WHERE request_id = ?",
      )
      .get(msgPartialReqId) as {
      state: string;
      http_status: number;
      prompt_tokens: number;
      cached_tokens: number;
      completion_tokens: number;
      charge_micro: number;
    };
    expect(msgPartialOrder.state).toBe("settled");
    expect(msgPartialOrder.http_status).toBe(200);
    expect(msgPartialOrder.prompt_tokens).toBe(1400);
    expect(msgPartialOrder.cached_tokens).toBe(400);
    expect(msgPartialOrder.completion_tokens).toBe(200);
    expect(msgPartialOrder.charge_micro).toBeGreaterThan(1500);

    // 4. Anthropic Messages: `content_block_start` tool_use + cancel -> billed!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"message_start","message":{"usage":{"input_tokens":200,"output_tokens":0}}}\n\n' +
                    'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"search_database_records","input":{"query":"active_orders"}}}\n\n',
                ),
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const msgToolRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          stream: true,
          max_tokens: 512,
          messages: [{ role: "user", content: "call tool" }],
        }),
      }),
      env,
    );
    const msgToolReqId = msgToolRes.headers.get("x-request-id")!;
    const r4 = msgToolRes.body!.getReader();
    await r4.read();
    await r4.cancel("cancelled_after_tool_use");
    const msgToolOrder = dbCtx.sqlite
      .prepare("SELECT state, http_status, prompt_tokens, completion_tokens FROM gw_orders WHERE request_id = ?")
      .get(msgToolReqId) as { state: string; http_status: number; prompt_tokens: number; completion_tokens: number };
    expect(msgToolOrder.state).toBe("settled");
    expect(msgToolOrder.http_status).toBe(200);
    expect(msgToolOrder.prompt_tokens).toBe(200);
    expect(msgToolOrder.completion_tokens).toBeGreaterThanOrEqual(15);

    // 5. Anthropic Messages with final `message_delta` (output_tokens=500) -> exact upstream 500 billed (no estimation)
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"message_start","message":{"usage":{"input_tokens":500,"output_tokens":1}}}\n\n' +
                    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n' +
                    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":500}}\n\n' +
                    'data: {"type":"message_stop"}\n\n',
                ),
              );
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const msgFinalRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          stream: true,
          max_tokens: 1024,
          messages: [{ role: "user", content: "complete" }],
        }),
      }),
      env,
    );
    const msgFinalReqId = msgFinalRes.headers.get("x-request-id")!;
    await msgFinalRes.text();
    const msgFinalOrder = dbCtx.sqlite
      .prepare("SELECT state, prompt_tokens, completion_tokens FROM gw_orders WHERE request_id = ?")
      .get(msgFinalReqId) as { state: string; prompt_tokens: number; completion_tokens: number };
    expect(msgFinalOrder).toEqual({ state: "settled", prompt_tokens: 500, completion_tokens: 500 });

    // 5b. B2: Final explicit `output_tokens: 0` MUST override `message_start` placeholder `output_tokens: 1`!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"message_start","message":{"usage":{"input_tokens":1000,"output_tokens":1}}}\n\n' +
                    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":0}}\n\n' +
                    'data: {"type":"message_stop"}\n\n',
                ),
              );
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const msgZeroOverrideRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          stream: true,
          max_tokens: 1024,
          messages: [{ role: "user", content: "explicit zero final" }],
        }),
      }),
      env,
    );
    const msgZeroOverrideReqId = msgZeroOverrideRes.headers.get("x-request-id")!;
    await msgZeroOverrideRes.text();
    const msgZeroOverrideOrder = dbCtx.sqlite
      .prepare("SELECT state, prompt_tokens, completion_tokens FROM gw_orders WHERE request_id = ?")
      .get(msgZeroOverrideReqId) as { state: string; prompt_tokens: number; completion_tokens: number };
    expect(msgZeroOverrideOrder).toEqual({ state: "settled", prompt_tokens: 1000, completion_tokens: 0 });

    // 5c. B2: Downward final correction (partial output=50 -> final output=20) MUST bill final 20 (not max 50)!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"message_start","message":{"usage":{"input_tokens":500,"output_tokens":50}}}\n\n' +
                    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":20}}\n\n' +
                    'data: {"type":"message_stop"}\n\n',
                ),
              );
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const msgDownwardRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          stream: true,
          max_tokens: 1024,
          messages: [{ role: "user", content: "downward correction" }],
        }),
      }),
      env,
    );
    const msgDownwardReqId = msgDownwardRes.headers.get("x-request-id")!;
    await msgDownwardRes.text();
    const msgDownwardOrder = dbCtx.sqlite
      .prepare("SELECT state, prompt_tokens, completion_tokens FROM gw_orders WHERE request_id = ?")
      .get(msgDownwardReqId) as { state: string; prompt_tokens: number; completion_tokens: number };
    expect(msgDownwardOrder).toEqual({ state: "settled", prompt_tokens: 500, completion_tokens: 20 });

    // 5d. B2: Empty `usage: {}` on `message_delta` MUST NOT confirm final output -> fallback estimation still runs on cancel!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"message_start","message":{"usage":{"input_tokens":500,"output_tokens":1}}}\n\n' +
                    `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"${"z".repeat(300)}"}}\n\n` +
                    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{}}\n\n',
                ),
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const msgEmptyUsageRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          stream: true,
          max_tokens: 1024,
          messages: [{ role: "user", content: "empty final usage" }],
        }),
      }),
      env,
    );
    const msgEmptyUsageReqId = msgEmptyUsageRes.headers.get("x-request-id")!;
    const r5d = msgEmptyUsageRes.body!.getReader();
    await r5d.read();
    await r5d.cancel("cancel_after_empty_usage_obj");
    const msgEmptyUsageOrder = dbCtx.sqlite
      .prepare("SELECT state, prompt_tokens, completion_tokens FROM gw_orders WHERE request_id = ?")
      .get(msgEmptyUsageReqId) as { state: string; prompt_tokens: number; completion_tokens: number };
    expect(msgEmptyUsageOrder).toEqual({ state: "settled", prompt_tokens: 500, completion_tokens: 100 });

    // 5e. B2: Final `message_delta` arrives BEFORE stream closes, then client cancels -> exact final 42 billed (not re-estimated)!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"message_start","message":{"usage":{"input_tokens":300,"output_tokens":1}}}\n\n' +
                    `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"${"q".repeat(900)}"}}\n\n` +
                    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}\n\n',
                ),
              );
              // Keep stream open after final message_delta until caller cancels
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const msgCancelAfterFinalRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          stream: true,
          max_tokens: 1024,
          messages: [{ role: "user", content: "cancel after final" }],
        }),
      }),
      env,
    );
    const msgCancelAfterFinalReqId = msgCancelAfterFinalRes.headers.get("x-request-id")!;
    const r5e = msgCancelAfterFinalRes.body!.getReader();
    await r5e.read();
    await r5e.cancel("cancel_after_final_usage");
    const msgCancelAfterFinalOrder = dbCtx.sqlite
      .prepare("SELECT state, prompt_tokens, completion_tokens FROM gw_orders WHERE request_id = ?")
      .get(msgCancelAfterFinalReqId) as { state: string; prompt_tokens: number; completion_tokens: number };
    expect(msgCancelAfterFinalOrder).toEqual({ state: "settled", prompt_tokens: 300, completion_tokens: 42 });

    // 6. OpenAI Responses `.delta` + cancel -> fallback billed; `response.output_item.added` (name-only, no arguments/delta) -> billed!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  `data: {"type":"response.output_text.delta","delta":"${"Resp ".repeat(60)}"}\n\n`,
                ),
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const respCancelRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/responses`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.1-sol", stream: true, input: "hello" }),
      }),
      env,
    );
    const respCancelReqId = respCancelRes.headers.get("x-request-id")!;
    const r6 = respCancelRes.body!.getReader();
    await r6.read();
    await r6.cancel("cancelled_responses");
    const respCancelOrder = dbCtx.sqlite
      .prepare("SELECT state, http_status, completion_tokens FROM gw_orders WHERE request_id = ?")
      .get(respCancelReqId) as { state: string; http_status: number; completion_tokens: number };
    expect(respCancelOrder.state).toBe("settled");
    expect(respCancelOrder.http_status).toBe(200);
    expect(respCancelOrder.completion_tokens).toBeGreaterThanOrEqual(90);

    // 6b. OpenAI Responses `response.output_item.added` with function_call name ONLY (no delta/arguments substring!) + cancel -> billed!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_1","name":"execute_production_query"}}\n\n',
                ),
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const respToolItemRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/responses`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.1-sol", stream: true, input: "tool" }),
      }),
      env,
    );
    const respToolItemReqId = respToolItemRes.headers.get("x-request-id")!;
    const r6b = respToolItemRes.body!.getReader();
    await r6b.read();
    await r6b.cancel("cancelled_after_output_item_added");
    const respToolItemOrder = dbCtx.sqlite
      .prepare("SELECT state, http_status, completion_tokens FROM gw_orders WHERE request_id = ?")
      .get(respToolItemReqId) as { state: string; http_status: number; completion_tokens: number };
    expect(respToolItemOrder.state).toBe("settled");
    expect(respToolItemOrder.http_status).toBe(200);
    expect(respToolItemOrder.completion_tokens).toBeGreaterThanOrEqual(8);

    // 7. Free-trial stream aborted AFTER receiving text -> MUST count 1 success & fallback tokens
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(makeContentStreamWithoutUsage(), {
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
          messages: [{ role: "user", content: "Free answer" }],
        }),
      }),
      env,
    );
    const freeReader = freeRes.body!.getReader();
    await freeReader.read();
    await freeReader.cancel("client_closed_before_usage");

    const freeDaily = dbCtx.sqlite
      .prepare(
        "SELECT attempts, successes, inflight, used_tokens FROM gw_free_daily_usage WHERE username = 'alice' AND bj_day = ?",
      )
      .get(getBeijingDayString()) as {
      attempts: number;
      successes: number;
      inflight: number;
      used_tokens: number;
    };
    expect(freeDaily.successes).toBe(1);
    expect(freeDaily.inflight).toBe(0);
    expect(freeDaily.used_tokens).toBeGreaterThan(100);
  });

  it("P0-2, B1, N4 & N5: exclusively allocates concurrent forward budgets (zero double-allocation), validates Anthropic thinking contract, and deterministically caps 5 concurrent paid holds", async () => {
    const opusPrice = { inputCnyPerM: 7.92, outputCnyPerM: 39.6, cacheReadCnyPerM: 0.792, cacheWriteCnyPerM: 9.9 };
    const holdWithThinking = estimateRequestHoldMicro(opusPrice, {
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 4096,
      thinking: { type: "enabled", budget_tokens: 4000 },
    });
    expect(holdWithThinking).toBeGreaterThan(150_000);

    await adminCreateChannel(env);

    // 1. B1 exact concurrency counterexample: ¥0.80 (800,000 micro) wallet, 2 concurrent Opus requests with max_tokens=12000
    //    MUST exclusively partition the ¥0.80 wallet so SUM(max bill of forwarded requests) <= 800,000 micro!
    const b1Token = await seedSession(kvCtx.kv, "b1user");
    await adminCredit(env, "b1user", 800_000);
    const { apiKey: b1Key } = await userCreateKey(env, b1Token, "B1 Key");

    const capturedB1MaxTokens: number[] = [];
    const b1Waiters: Array<() => void> = [];
    let b1EnteredResolve!: () => void;
    const b1TwoEntered = new Promise<void>((r) => {
      b1EnteredResolve = r;
    });

    fetchSpy.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body || "{}")) as { max_tokens?: number };
      const forwardedMax = Number(body.max_tokens ?? 0);
      capturedB1MaxTokens.push(forwardedMax);
      if (capturedB1MaxTokens.length === 2) {
        b1EnteredResolve();
      }
      await new Promise<void>((resolve) => {
        b1Waiters.push(resolve);
      });
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: forwardedMax },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const b1Req1 = app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${b1Key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          max_tokens: 12000,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
    );
    const b1Req2 = app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${b1Key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          max_tokens: 12000,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
    );

    const withTimeout = <T>(promise: Promise<T> | T, ms: number, label: string): Promise<T> =>
      Promise.race([
        Promise.resolve(promise),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error(`timed_out_waiting_for_${label}`)), ms),
        ),
      ]);

    let b1Results: Response[] = [];
    try {
      await withTimeout(b1TwoEntered, 3000, "b1TwoEntered");

      // While both are in-flight: wallet balance MUST be 0 (fully exclusively reserved) and a 3rd request MUST get 402!
      const inflightWallet = dbCtx.sqlite
        .prepare("SELECT balance_micro FROM api_wallets WHERE username = 'b1user'")
        .get() as { balance_micro: number };
      const inflightHoldSum = dbCtx.sqlite
        .prepare("SELECT COALESCE(SUM(hold_micro), 0) AS s FROM gw_orders WHERE username = 'b1user' AND state = 'held'")
        .get() as { s: number };
      expect(inflightWallet.balance_micro).toBe(0);
      expect(inflightHoldSum.s).toBe(800_000);

      const b1Req3 = await app.fetch(
        new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${b1Key}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "claude-opus-5-5",
            max_tokens: 12000,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
        env,
      );
      expect(b1Req3.status).toBe(402);
    } finally {
      while (b1Waiters.length > 0) b1Waiters.shift()!();
      b1Results = await Promise.all([b1Req1, b1Req2]);
    }

    expect(b1Results.every((r) => r.status === 200)).toBe(true);
    expect(capturedB1MaxTokens).toHaveLength(2);
    const [smallerMax, largerMax] = [...capturedB1MaxTokens].sort((a, b) => a - b);
    expect(largerMax).toBe(12000);
    expect(smallerMax).toBeLessThan(8200);
    expect(smallerMax).toBeGreaterThan(8000);

    // Total worst-case billed price across BOTH concurrent requests MUST NOT exceed initial ¥0.80 wallet!
    const totalMaxBilledMicro =
      calculateTokenCostMicro(opusPrice, { promptTokens: 10, completionTokens: largerMax! }) +
      calculateTokenCostMicro(opusPrice, { promptTokens: 10, completionTokens: smallerMax! });
    expect(totalMaxBilledMicro).toBeLessThanOrEqual(800_000);

    // Post-settlement exact ledger invariant
    const b1WalletAfter = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, total_recharged_micro FROM api_wallets WHERE username = 'b1user'")
      .get() as { balance_micro: number; used_micro: number; total_recharged_micro: number };
    const b1OrderSum = dbCtx.sqlite
      .prepare("SELECT COALESCE(SUM(charge_micro), 0) AS s FROM gw_orders WHERE username = 'b1user' AND state = 'settled'")
      .get() as { s: number };
    const b1LedgerSum = dbCtx.sqlite
      .prepare("SELECT COALESCE(SUM(delta_micro), 0) AS s FROM api_wallet_ledger WHERE username = 'b1user'")
      .get() as { s: number };
    expect(b1OrderSum.s).toBe(totalMaxBilledMicro);
    expect(b1WalletAfter.used_micro).toBe(totalMaxBilledMicro);
    expect(b1WalletAfter.balance_micro).toBe(b1WalletAfter.total_recharged_micro - totalMaxBilledMicro);
    expect(b1LedgerSum.s).toBe(b1WalletAfter.balance_micro);

    // 2. N4: Anthropic `thinking` validation & no silent strip on low balance
    const bobToken = await seedSession(kvCtx.kv, "bob");
    await adminCredit(env, "bob", 20_000);
    const { apiKey: bobKey } = await userCreateKey(env, bobToken);

    const badThinkingLow = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": bobKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          max_tokens: 2048,
          thinking: { type: "enabled", budget_tokens: 512 },
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
    );
    expect(badThinkingLow.status).toBe(400);

    const badThinkingMax = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": bobKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          max_tokens: 2000,
          thinking: { type: "enabled", budget_tokens: 2000 },
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
    );
    expect(badThinkingMax.status).toBe(400);

    const badThinkingInvalidMax = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": bobKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          max_tokens: "not-a-number",
          thinking: { type: "enabled", budget_tokens: 1500 },
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
    );
    expect(badThinkingInvalidMax.status).toBe(400);

    // Low balance (¥0.02 = ~503 Opus tokens < 1025 required for thinking) -> MUST reject 402 without stripping thinking or calling upstream!
    fetchSpy.mockClear();
    const lowBalThinking = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": bobKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          max_tokens: 4000,
          thinking: { type: "enabled", budget_tokens: 2000 },
          messages: [{ role: "user", content: "think deeply" }],
        }),
      }),
      env,
    );
    expect(lowBalThinking.status).toBe(402);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    // Verify bob's wallet balance is untouched (zero leaked hold)
    expect(
      (dbCtx.sqlite.prepare("SELECT balance_micro FROM api_wallets WHERE username = 'bob'").get() as { balance_micro: number }).balance_micro,
    ).toBe(20_000);

    // Regular non-thinking low-balance request with omitted max_tokens still clamps honestly to locked ¥0.02 budget
    let capturedForwardBody: Record<string, unknown> | null = null;
    fetchSpy.mockImplementationOnce(async (_url, init) => {
      capturedForwardBody = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 50 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const lowBalRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bobKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          messages: [{ role: "user", content: "write a book" }],
        }),
      }),
      env,
    );
    expect(lowBalRes.status).toBe(200);
    expect(capturedForwardBody).not.toBeNull();
    expect(capturedForwardBody!.max_tokens as number).toBeLessThanOrEqual(505);
    expect(capturedForwardBody!.max_tokens as number).toBeGreaterThanOrEqual(450);

    // 3. N5: Deterministic barrier concurrency test for MAX_CONCURRENT_PAID_HELD_ORDERS (5 allowed, 6th -> 429 too_many_concurrent + Retry-After: 5)
    const carolToken = await seedSession(kvCtx.kv, "carol");
    await adminCredit(env, "carol", 50_000_000);
    const { apiKey: carolKey } = await userCreateKey(env, carolToken);

    const carolResolvers: Array<() => void> = [];
    let allFiveEnteredResolve!: () => void;
    const allFiveEntered = new Promise<void>((r) => {
      allFiveEnteredResolve = r;
    });

    fetchSpy.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          carolResolvers.push(() =>
            resolve(
              new Response(
                JSON.stringify({
                  choices: [{ message: { role: "assistant", content: "done" } }],
                  usage: { prompt_tokens: 10, completion_tokens: 10 },
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
              ),
            ),
          );
          if (carolResolvers.length === MAX_CONCURRENT_PAID_HELD_ORDERS) {
            allFiveEnteredResolve();
          }
        }),
    );

    const fiveInflight = Array.from({ length: MAX_CONCURRENT_PAID_HELD_ORDERS }, () =>
      app.fetch(
        new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${carolKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "gpt-6.1-sol",
            messages: [{ role: "user", content: "hold" }],
          }),
        }),
        env,
      ),
    );

    let sixthRes!: Response;
    let fiveRes: Response[] = [];
    try {
      await withTimeout(allFiveEntered, 3000, "allFiveEntered");
      sixthRes = await withTimeout(
        app.fetch(
          new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${carolKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: "gpt-6.1-sol",
              messages: [{ role: "user", content: "overflow" }],
            }),
          }),
          env,
        ),
        3000,
        "sixthRequest429",
      );
    } finally {
      while (carolResolvers.length > 0) carolResolvers.shift()!();
      fiveRes = await Promise.all(fiveInflight);
    }

    expect(sixthRes.status).toBe(429);
    expect(sixthRes.headers.get("retry-after")).toBe("5");
    const sixthJson = (await sixthRes.json()) as { error?: { code?: string } };
    expect(sixthJson.error?.code).toBe("too_many_concurrent");
    expect(fiveRes.every((r) => r.status === 200)).toBe(true);
  });

  it("P0-3, N2 & N6: enforces chunked 4 MiB body cap (no Content-Length), negative-caches only not_found keys (disabled->re-enabled works immediately), and throttles invalid-key floods", async () => {
    const aliceToken = await seedSession(kvCtx.kv, "alice");
    await adminCredit(env, "alice", 1_000_000);
    const { apiKey, key } = await userCreateKey(env, aliceToken);

    // 1. Oversized chunked body (> 4 MiB) WITHOUT Content-Length header -> rejected 413 by streaming byte cap
    const chunkSize = 256 * 1024;
    const totalChunks = Math.ceil((MAX_GATEWAY_BODY_BYTES + 4096) / chunkSize);
    let sentChunks = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sentChunks >= totalChunks) {
          controller.close();
          return;
        }
        sentChunks += 1;
        controller.enqueue(new Uint8Array(chunkSize).fill(65));
      },
    });
    const oversizedChunkedRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: oversizedStream,
        // @ts-expect-error Node fetch Request duplex option for streaming bodies
        duplex: "half",
      }),
      env,
    );
    expect(oversizedChunkedRes.status).toBe(413);

    // 1b. Exact 4 MiB boundary (=== MAX_GATEWAY_BODY_BYTES) MUST NOT be rejected as 413!
    const exactPrefix = '{"model":"nonexistent-boundary-model","pad":"';
    const exactSuffix = '"}';
    const exactPadLen = MAX_GATEWAY_BODY_BYTES - exactPrefix.length - exactSuffix.length;
    const exactBoundaryBody = `${exactPrefix}${"a".repeat(exactPadLen)}${exactSuffix}`;
    expect(Buffer.byteLength(exactBoundaryBody, "utf8")).toBe(MAX_GATEWAY_BODY_BYTES);
    const exactBoundaryRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: exactBoundaryBody,
      }),
      env,
    );
    expect(exactBoundaryRes.status).toBe(404); // Parsed cleanly, passed 4 MiB guard, reached model check!

    // 2. Repeated truly unknown sk-rp-... key hits negative cache with 0 D1 reads on 2nd request
    const fakeKey = "sk-rp-invalid0000000000000000000000000000";
    dbCtx.resetSelectCount();
    const first401 = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/models`, {
        headers: { Authorization: `Bearer ${fakeKey}`, "CF-Connecting-IP": "203.0.113.10" },
      }),
      env,
    );
    expect(first401.status).toBe(401);
    expect(dbCtx.getSelectCount()).toBe(1);

    dbCtx.resetSelectCount();
    const second401 = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/models`, {
        headers: { Authorization: `Bearer ${fakeKey}`, "CF-Connecting-IP": "203.0.113.10" },
      }),
      env,
    );
    expect(second401.status).toBe(401);
    expect(dbCtx.getSelectCount()).toBe(0);

    // 3. N2: Temporarily disabled key is NOT negative-cached -> works immediately across all PoPs when re-enabled!
    dbCtx.sqlite.prepare("UPDATE api_keys SET status = 'disabled' WHERE id = ?").run(key.id);
    const disabled401 = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/models`, {
        headers: { Authorization: `Bearer ${apiKey}`, "CF-Connecting-IP": "203.0.113.11" },
      }),
      env,
    );
    expect(disabled401.status).toBe(401);

    // Simulate re-enable on another PoP (direct D1 update WITHOUT calling clearGatewayInvalidKeyCache!)
    dbCtx.sqlite.prepare("UPDATE api_keys SET status = 'active' WHERE id = ?").run(key.id);
    const reenabled200 = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/models`, {
        headers: { Authorization: `Bearer ${apiKey}`, "CF-Connecting-IP": "203.0.113.11" },
      }),
      env,
    );
    expect(reenabled200.status).toBe(200);

    // 4. Flooding 21 invalid-key attempts from one IP triggers 429 rate_limited
    let got429 = false;
    for (let i = 0; i < 22; i++) {
      const r = await app.fetch(
        new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer sk-rp-spray-${i.toString().padStart(20, "0")}`,
            "Content-Type": "application/json",
            "CF-Connecting-IP": "203.0.113.20",
          },
          body: "{}",
        }),
        env,
      );
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    expect(got429).toBe(true);
  });

  it("P1-1, B4, N1, N3 & N6: /submit enforces 0 KV writes + idempotent retry at quota cap; /merchant verify_claim coordinates atomic CAS, retry on KV failure, method binding & pending_review status", async () => {
    // 1. /api/v1/submit caps at 10/hour per IP with ZERO kv.put calls, while allowing idempotent retry of #10!
    kvCtx.resetPutCalls();
    let tenthTicketId = "";
    for (let i = 0; i < 10; i++) {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.5",
      };
      if (i === 9) headers["Idempotency-Key"] = "idem-submit-10";
      const res = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/submit`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            kind: "收录",
            domain: `relay-sub-${i}.example`,
            contact: "owner@example.com",
            note: "test",
          }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      if (i === 9) {
        const j = (await res.json()) as { ticketId: string };
        tenthTicketId = j.ticketId;
      }
    }
    expect(kvCtx.getPutCalls()).toBe(0);
    expect(kvCtx.store.size).toBe(0);

    // 11th brand-new ticket -> 429 with dynamic remaining Retry-After
    const submit11 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.5" },
        body: JSON.stringify({
          kind: "收录",
          domain: "relay-sub-11.example",
          contact: "owner@example.com",
          note: "overflow",
        }),
      }),
      env,
    );
    expect(submit11.status).toBe(429);
    const submitRetryAfter = Number(submit11.headers.get("retry-after"));
    expect(submitRetryAfter).toBeGreaterThanOrEqual(1);
    expect(submitRetryAfter).toBeLessThanOrEqual(3600);

    // N1: Idempotent retry of ticket #10 succeeds (200 deduped: true) even at 10/10 cap!
    const retry10 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.5",
          "Idempotency-Key": "idem-submit-10",
        },
        body: JSON.stringify({
          kind: "收录",
          domain: "relay-sub-9.example",
          contact: "owner@example.com",
          note: "test",
        }),
      }),
      env,
    );
    expect(retry10.status).toBe(200);
    const retry10Json = (await retry10.json()) as { deduped: boolean; ticketId: string };
    expect(retry10Json.deduped).toBe(true);
    expect(retry10Json.ticketId).toBe(tenthTicketId);
    expect(kvCtx.getPutCalls()).toBe(0);

    // 2. B4: /api/v1/merchant verify_claim rejects fabricated challenge AND method mismatch BEFORE outbound fetch
    const forgedVerify = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.6" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "victim-scan.example",
          method: "well_known_txt",
          code: "forgedcode123456",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(forgedVerify.status).toBe(422);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Initialize real claim with `well_known_txt` -> delivers one-time manage_token upfront (inactive until verified)
    const initReal = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.6" },
        body: JSON.stringify({
          action: "init_claim",
          domain: "claim-ok.example",
          method: "well_known_txt",
        }),
      }),
      env,
    );
    expect(initReal.status).toBe(200);
    const initJson = (await initReal.json()) as {
      claim_id: string;
      claim_version: number;
      code: string;
      marker: string;
      manage_token: string | null;
    };
    expect(initJson.manage_token).toMatch(/^agm_/);

    // Pre-verification token MUST NOT authorize publish_notice yet (403)
    const preVerifyNotice = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${initJson.manage_token}`,
          "CF-Connecting-IP": "198.51.100.6",
        },
        body: JSON.stringify({
          action: "publish_notice",
          domain: "claim-ok.example",
          kind: "promo",
          title: "开业测试优惠活动",
          summary: "本活动仅用于验证认领前令牌不可用",
        }),
      }),
      env,
    );
    expect(preVerifyNotice.status).toBe(403);

    // Wrong method rejected 422 before outbound fetch
    const wrongMethod = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.6" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-ok.example",
          method: "dns_txt",
          code: initJson.code,
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(wrongMethod.status).toBe(422);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // 2a. B4: Transient KV write failure on `merchant_claim:` -> stages in D1 (`persisting`), returns 503; retry finishes KV + D1 AND the initial manage_token works for publish_notice!
    const claimOkKvKey = `merchant_claim:claim-ok.example:${initJson.claim_id}`;
    kvCtx.failNextPutOnce("merchant_claim:");
    fetchSpy.mockImplementationOnce(async () => new Response(initJson.marker, { status: 200 }));
    const failedSave = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.6" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-ok.example",
          method: "well_known_txt",
          code: initJson.code,
          brand_name: "Claim OK",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(failedSave.status).toBe(503);
    expect(kvCtx.store.has(claimOkKvKey)).toBe(false);
    const persistingRow = dbCtx.sqlite
      .prepare("SELECT status, staged_merchant_json FROM merchant_claim_challenges WHERE claim_id = ?")
      .get(initJson.claim_id) as { status: string; staged_merchant_json: string | null };
    expect(persistingRow.status).toBe("persisting");
    expect(persistingRow.staged_merchant_json).toBeTruthy();

    // Retry on `persisting` completes KV write + D1 completion cleanly with ZERO extra outbound proof fetches!
    fetchSpy.mockClear();
    const retryAfterKvFail = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.6" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-ok.example",
          method: "well_known_txt",
          code: initJson.code,
          brand_name: "Tampered On Retry",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(retryAfterKvFail.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(kvCtx.store.get(claimOkKvKey)).toBe(persistingRow.staged_merchant_json);

    // Token received once at init_claim now activates and authorizes `publish_notice` cleanly!
    const noticeAfterKvRetry = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${initJson.manage_token}`,
          "CF-Connecting-IP": "198.51.100.6",
        },
        body: JSON.stringify({
          action: "publish_notice",
          domain: "claim-ok.example",
          kind: "promo",
          title: "秋季限时充赠活动",
          summary: "认领重试恢复后，使用初始化阶段获得的令牌可正常发布活动",
        }),
      }),
      env,
    );
    expect(noticeAfterKvRetry.status).toBe(200);

    // 2b. B4: KV write succeeds, then D1 `completed` update fails -> returns 503 (NOT 200!), stays `persisting`, retry keeps exact KV AND initial manage_token works!
    const initD1Fail = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.14" },
        body: JSON.stringify({
          action: "init_claim",
          domain: "claim-d1fail.example",
          method: "well_known_txt",
        }),
      }),
      env,
    );
    const initD1FailJson = (await initD1Fail.json()) as {
      claim_id: string;
      code: string;
      marker: string;
      manage_token: string;
    };
    const claimD1FailKvKey = `merchant_claim:claim-d1fail.example:${initD1FailJson.claim_id}`;
    dbCtx.sqlite.exec(`
      CREATE TRIGGER fail_claim_complete BEFORE UPDATE ON merchant_claim_challenges
      WHEN NEW.claim_id = '${initD1FailJson.claim_id}' AND NEW.status = 'completed'
      BEGIN
        SELECT RAISE(ABORT, 'simulated_d1_complete_failure');
      END;
    `);
    fetchSpy.mockImplementationOnce(async () => new Response(initD1FailJson.marker, { status: 200 }));
    const d1CompleteFailed = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.14" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-d1fail.example",
          method: "well_known_txt",
          code: initD1FailJson.code,
          brand_name: "Original Brand",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(d1CompleteFailed.status).toBe(503);
    const kvAfterD1Fail = kvCtx.store.get(claimD1FailKvKey)!;
    expect(kvAfterD1Fail).toBeTruthy();
    const rowAfterD1Fail = dbCtx.sqlite
      .prepare("SELECT status, lock_token FROM merchant_claim_challenges WHERE claim_id = ?")
      .get(initD1FailJson.claim_id) as { status: string; lock_token: string | null };
    expect(rowAfterD1Fail.status).toBe("persisting");
    expect(rowAfterD1Fail.lock_token).toBeNull();

    // Drop trigger and retry -> completes 200 with ZERO change to KV record AND initial manage_token authorizes publish_notice!
    dbCtx.sqlite.exec("DROP TRIGGER fail_claim_complete;");
    fetchSpy.mockClear();
    const d1CompleteRetry = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.14" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-d1fail.example",
          method: "well_known_txt",
          code: initD1FailJson.code,
          brand_name: "Overwriter Brand",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(d1CompleteRetry.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(kvCtx.store.get(claimD1FailKvKey)).toBe(kvAfterD1Fail);
    const completedD1Row = dbCtx.sqlite
      .prepare("SELECT status FROM merchant_claim_challenges WHERE claim_id = ?")
      .get(initD1FailJson.claim_id) as { status: string };
    expect(completedD1Row.status).toBe("completed");

    const noticeAfterD1Retry = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${initD1FailJson.manage_token}`,
          "CF-Connecting-IP": "198.51.100.14",
        },
        body: JSON.stringify({
          action: "publish_notice",
          domain: "claim-d1fail.example",
          kind: "promo",
          title: "D1恢复后正常发布",
          summary: "验证D1完成重试恢复后，首次申请令牌可正常使用",
        }),
      }),
      env,
    );
    expect(noticeAfterD1Retry.status).toBe(200);

    // 2b-2. B4 Domain Version Isolation: Claim A (v1) fails in `persisting`, Claim B (v2) completes for SAME domain,
    //       then delayed Claim A retry completes -> MUST NOT overwrite B's active pointer, KV snapshot, profile, or B's token!
    const initDualA = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.17" },
        body: JSON.stringify({ action: "init_claim", domain: "dual-claim.example", method: "well_known_txt" }),
      }),
      env,
    );
    const dualA = (await initDualA.json()) as {
      claim_id: string;
      claim_version: number;
      code: string;
      marker: string;
      manage_token: string;
    };
    expect(dualA.claim_version).toBe(1);

    // Claim A enters `persisting` and hits KV 503
    kvCtx.failNextPutOnce(`merchant_claim:dual-claim.example:${dualA.claim_id}`);
    fetchSpy.mockImplementationOnce(async () => new Response(dualA.marker, { status: 200 }));
    const verifyDualAFail = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.17" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "dual-claim.example",
          method: "well_known_txt",
          code: dualA.code,
          brand_name: "Brand A Stale",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(verifyDualAFail.status).toBe(503);

    // Merchant creates & completes Claim B (v2) for SAME domain
    const initDualB = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.17" },
        body: JSON.stringify({ action: "init_claim", domain: "dual-claim.example", method: "well_known_txt" }),
      }),
      env,
    );
    const dualB = (await initDualB.json()) as {
      claim_id: string;
      claim_version: number;
      code: string;
      marker: string;
      manage_token: string;
    };
    expect(dualB.claim_version).toBe(2);
    fetchSpy.mockImplementationOnce(async () => new Response(dualB.marker, { status: 200 }));
    const verifyDualB = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.17" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "dual-claim.example",
          method: "well_known_txt",
          code: dualB.code,
          brand_name: "Brand B Active",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(verifyDualB.status).toBe(200);
    const dualBKvKey = `merchant_claim:dual-claim.example:${dualB.claim_id}`;
    const dualBSnapshotBefore = kvCtx.store.get(dualBKvKey)!;
    expect(dualBSnapshotBefore).toContain("Brand B Active");

    // Delayed retry of older Claim A (v1) runs AFTER B is active -> MUST report `superseded: true` and NOT roll back active pointer!
    const retryDualA = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.17" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "dual-claim.example",
          method: "well_known_txt",
          code: dualA.code,
          brand_name: "Brand A Stale",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(retryDualA.status).toBe(200);
    const retryDualAJson = (await retryDualA.json()) as { superseded: boolean; active_claim_id: string };
    expect(retryDualAJson.superseded).toBe(true);
    expect(retryDualAJson.active_claim_id).toBe(dualB.claim_id);

    // Verify B's active pointer, KV snapshot, public GET profile, and B's manage_token ALL remain intact (A's token rejected 401!)
    const activePtrRow = dbCtx.sqlite
      .prepare("SELECT active_claim_id, active_version, kv_key FROM merchant_active_claims WHERE domain = 'dual-claim.example'")
      .get() as { active_claim_id: string; active_version: number; kv_key: string };
    expect(activePtrRow).toEqual({
      active_claim_id: dualB.claim_id,
      active_version: 2,
      kv_key: dualBKvKey,
    });
    expect(kvCtx.store.get(dualBKvKey)).toBe(dualBSnapshotBefore);

    const getDualRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant?domain=dual-claim.example`),
      env,
    );
    const getDualJson = (await getDualRes.json()) as { merchant: { brand_name: string } | null };
    expect(getDualJson.merchant?.brand_name).toBe("Brand B Active");

    const noticeWithTokenA = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${dualA.manage_token}`,
          "CF-Connecting-IP": "198.51.100.17",
        },
        body: JSON.stringify({
          action: "publish_notice",
          domain: "dual-claim.example",
          kind: "promo",
          title: "旧令牌不应生效",
          summary: "旧申请恢复后其令牌不可覆盖新认领令牌",
        }),
      }),
      env,
    );
    expect(noticeWithTokenA.status).toBe(401);

    const noticeWithTokenB = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${dualB.manage_token}`,
          "CF-Connecting-IP": "198.51.100.17",
        },
        body: JSON.stringify({
          action: "publish_notice",
          domain: "dual-claim.example",
          kind: "promo",
          title: "新认领令牌保持生效",
          summary: "旧申请延迟恢复后新认领令牌依然可用",
        }),
      }),
      env,
    );
    expect(noticeWithTokenB.status).toBe(200);

    // 2b-3. B4 Read Fail-Closed & Legacy Exclusion: seed legacy `merchant:dual-claim.example` alongside active pointer B!
    //       - D1 pointer query failure -> GET single, GET list, and publish_notice MUST fail closed 503 (NEVER fall back to legacy)!
    //       - Active pointer B snapshot temporarily missing -> GET single returns null & GET list omits (NEVER fall back to legacy)!
    //       - Paginated list (`limit=1`) where `dual-claim.example` is past page 1 -> legacy `merchant:dual-claim.example` MUST STILL be excluded!
    //       - Legacy-only domain WITH confirmed NO pointer (`legacy-only.example`) -> STILL readable normally!
    const legacyTokenPlain = "agm_legacy_old_token_0001";
    const legacyTokenSha = await sha256Hex(legacyTokenPlain);
    await kvCtx.kv.put(
      "merchant:dual-claim.example",
      JSON.stringify({
        domain: "dual-claim.example",
        brand_name: "Legacy Stale Brand",
        status: "verified",
        tier: "claimed",
        official_url: "https://dual-claim.example/",
        manage_token_sha256: legacyTokenSha,
      }),
    );
    await kvCtx.kv.put(
      "merchant:legacy-only.example",
      JSON.stringify({
        domain: "legacy-only.example",
        brand_name: "Legacy Only Shop",
        status: "verified",
        tier: "claimed",
        official_url: "https://legacy-only.example/",
        manage_token_sha256: legacyTokenSha,
      }),
    );

    // (i) D1 pointer SELECT error -> 503 on GET single, GET list, publish_notice, AND completed receipt replay!
    let activeClaimIdSelectHits = 0;
    const failingPtrDb = {
      prepare(sql: string) {
        if (/^\s*SELECT\b[\s\S]*\bFROM\s+merchant_active_claims\b/i.test(sql)) {
          const isActiveIdQuery = /\bactive_claim_id\b/i.test(sql);
          const errStmt = {
            bind() {
              return errStmt;
            },
            async first() {
              if (isActiveIdQuery) activeClaimIdSelectHits += 1;
              throw new Error("D1_ERROR: simulated_active_ptr_outage");
            },
            async all() {
              if (isActiveIdQuery) activeClaimIdSelectHits += 1;
              throw new Error("D1_ERROR: simulated_active_ptr_outage");
            },
            async run() {
              throw new Error("D1_ERROR: simulated_active_ptr_outage");
            },
          };
          return errStmt;
        }
        return dbCtx.db.prepare(sql);
      },
      batch: (stmts: D1PreparedStatement[]) => dbCtx.db.batch(stmts),
    } as unknown as D1Database;
    const outageEnv = makeEnv(failingPtrDb, kvCtx.kv);

    const outageGetSingle = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant?domain=dual-claim.example`),
      outageEnv,
    );
    expect(outageGetSingle.status).toBe(503);

    const outageGetList = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`),
      outageEnv,
    );
    expect(outageGetList.status).toBe(503);

    const outagePublishWithLegacy = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${legacyTokenPlain}`,
          "CF-Connecting-IP": "198.51.100.18",
        },
        body: JSON.stringify({
          action: "publish_notice",
          domain: "dual-claim.example",
          kind: "promo",
          title: "故障期不应退回旧凭据",
          summary: "D1 指针查询失败时必须拒绝退回历史 KV 凭据",
        }),
      }),
      outageEnv,
    );
    expect(outagePublishWithLegacy.status).toBe(503);

    activeClaimIdSelectHits = 0;
    const outageReplay = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.18" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "dual-claim.example",
          method: "well_known_txt",
          code: dualA.code,
          no_tamper_pledge: true,
        }),
      }),
      outageEnv,
    );
    expect(outageReplay.status).toBe(503);
    expect(activeClaimIdSelectHits).toBe(1);
    const outageReplayJson = (await outageReplay.json()) as { error?: string };
    expect(outageReplayJson.error).toContain("认领生效版本确认暂时不可用");

    // (ii) Known active pointer B exists, snapshot temporarily absent -> NEVER fall back to legacy!
    kvCtx.store.delete(dualBKvKey);
    const missingSnapSingle = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant?domain=dual-claim.example`),
      env,
    );
    expect(missingSnapSingle.status).toBe(200);
    expect(((await missingSnapSingle.json()) as { merchant: unknown }).merchant).toBeNull();

    const missingSnapList = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/merchant`), env);
    expect(missingSnapList.status).toBe(200);
    const missingListJson = (await missingSnapList.json()) as {
      merchants: Array<{ domain: string; brand_name: string }>;
    };
    expect(missingListJson.merchants.find((m) => m.domain === "dual-claim.example")).toBeUndefined();
    // Legacy-only domain with NO pointer still appears cleanly!
    expect(missingListJson.merchants.find((m) => m.domain === "legacy-only.example")?.brand_name).toBe(
      "Legacy Only Shop",
    );

    // Restore B's snapshot & test pagination (`limit=1`) excluding `dual-claim.example`'s legacy key when B is past page 1!
    kvCtx.store.set(dualBKvKey, dualBSnapshotBefore);
    dbCtx.sqlite
      .prepare("UPDATE merchant_active_claims SET updated_at_ms = 1 WHERE domain = 'dual-claim.example'")
      .run();
    const pagedListRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/merchant?limit=1`), env);
    expect(pagedListRes.status).toBe(200);
    const pagedListJson = (await pagedListRes.json()) as {
      merchants: Array<{ domain: string; brand_name: string }>;
    };
    expect(pagedListJson.merchants.find((m) => m.domain === "dual-claim.example")).toBeUndefined();

    // After recovery, single GET, full list, and publish_notice all reflect B (NOT legacy!)
    const recoveredSingle = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant?domain=dual-claim.example`),
      env,
    );
    expect(((await recoveredSingle.json()) as { merchant: { brand_name: string } | null }).merchant?.brand_name).toBe(
      "Brand B Active",
    );
    const recoveredList = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/merchant`), env);
    const recoveredListJson = (await recoveredList.json()) as {
      merchants: Array<{ domain: string; brand_name: string }>;
    };
    expect(recoveredListJson.merchants.find((m) => m.domain === "dual-claim.example")?.brand_name).toBe(
      "Brand B Active",
    );
    expect(recoveredListJson.merchants.find((m) => m.domain === "legacy-only.example")?.brand_name).toBe(
      "Legacy Only Shop",
    );

    // 2b-4. B4 Persisting resume when KV binding is absent -> MUST fail closed 503, keep `persisting` & NOT advance pointer!
    const initNoKvResume = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.19" },
        body: JSON.stringify({ action: "init_claim", domain: "resume-nokv.example", method: "well_known_txt" }),
      }),
      env,
    );
    const noKvResumeJson = (await initNoKvResume.json()) as { claim_id: string; code: string; marker: string };
    kvCtx.failNextPutOnce("merchant_claim:resume-nokv.example:");
    fetchSpy.mockImplementationOnce(async () => new Response(noKvResumeJson.marker, { status: 200 }));
    const stageNoKvFail = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.19" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "resume-nokv.example",
          method: "well_known_txt",
          code: noKvResumeJson.code,
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(stageNoKvFail.status).toBe(503);

    // Retry on an instance WITHOUT AUTH_KV binding -> MUST return 503, stay `persisting`, and NOT create an active pointer!
    const retryWithoutKvBinding = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.19" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "resume-nokv.example",
          method: "well_known_txt",
          code: noKvResumeJson.code,
          no_tamper_pledge: true,
        }),
      }),
      makeEnv(dbCtx.db, undefined),
    );
    expect(retryWithoutKvBinding.status).toBe(503);
    const stillPersisting = dbCtx.sqlite
      .prepare("SELECT status, staged_merchant_json, lock_token FROM merchant_claim_challenges WHERE claim_id = ?")
      .get(noKvResumeJson.claim_id) as {
      status: string;
      staged_merchant_json: string | null;
      lock_token: string | null;
    };
    expect(stillPersisting.status).toBe("persisting");
    expect(stillPersisting.staged_merchant_json).toBeTruthy();
    expect(stillPersisting.lock_token).toBeNull();
    expect(
      dbCtx.sqlite.prepare("SELECT active_claim_id FROM merchant_active_claims WHERE domain = 'resume-nokv.example'").get(),
    ).toBeUndefined();

    // 2c. B4: Stale 30s takeover isolation — old slow worker finishing AFTER new worker took over MUST be fenced by `lock_token`!
    const initStale = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.15" },
        body: JSON.stringify({
          action: "init_claim",
          domain: "claim-stale.example",
          method: "well_known_txt",
        }),
      }),
      env,
    );
    const initStaleJson = (await initStale.json()) as { claim_id: string; code: string; marker: string };
    const claimStaleKvKey = `merchant_claim:claim-stale.example:${initStaleJson.claim_id}`;
    let releaseOldWorker!: () => void;
    let oldWorkerParkedResolve!: () => void;
    const oldWorkerParked = new Promise<void>((r) => {
      oldWorkerParkedResolve = r;
    });
    fetchSpy.mockImplementationOnce(async () => {
      oldWorkerParkedResolve();
      await new Promise<void>((r) => {
        releaseOldWorker = r;
      });
      return new Response(initStaleJson.marker, { status: 200 });
    });

    const oldWorkerPromise = app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.15" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-stale.example",
          method: "well_known_txt",
          code: initStaleJson.code,
          brand_name: "Stale Old Worker",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    await oldWorkerParked;

    // Backdate `updated_at_ms` by 35s to simulate >30s timeout takeover by Worker 2
    dbCtx.sqlite
      .prepare("UPDATE merchant_claim_challenges SET updated_at_ms = ? WHERE claim_id = ?")
      .run(Date.now() - 35_000, initStaleJson.claim_id);

    fetchSpy.mockImplementationOnce(async () => new Response(initStaleJson.marker, { status: 200 }));
    const newWorkerRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.15" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-stale.example",
          method: "well_known_txt",
          code: initStaleJson.code,
          brand_name: "Winner V2",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(newWorkerRes.status).toBe(200);
    const winnerKv = kvCtx.store.get(claimStaleKvKey)!;
    expect(winnerKv).toContain("Winner V2");

    // Now release the old stale worker -> MUST NOT overwrite KV or roll back D1 completed state!
    releaseOldWorker();
    const oldWorkerRes = await oldWorkerPromise;
    expect(kvCtx.store.get(claimStaleKvKey)).toBe(winnerKv);
    const staleFinalRow = dbCtx.sqlite
      .prepare("SELECT status FROM merchant_claim_challenges WHERE claim_id = ?")
      .get(initStaleJson.claim_id) as { status: string };
    expect(staleFinalRow.status).toBe("completed");
    expect([200, 409]).toContain(oldWorkerRes.status);

    // 2d. B4: Fresh concurrent double-submit on SAME challenge -> ONE wins (200), other gets 409, replay returns existing receipt with manage_token: null!
    const initConc = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.16" },
        body: JSON.stringify({
          action: "init_claim",
          domain: "claim-conc.example",
          method: "well_known_txt",
        }),
      }),
      env,
    );
    const initConcJson = (await initConc.json()) as {
      claim_id: string;
      code: string;
      marker: string;
      manage_token: string;
    };
    expect(initConcJson.manage_token).toMatch(/^agm_/);
    const claimConcKvKey = `merchant_claim:claim-conc.example:${initConcJson.claim_id}`;

    let releaseProofFetch!: () => void;
    let proofFetchStartedResolve!: () => void;
    const proofFetchStarted = new Promise<void>((r) => {
      proofFetchStartedResolve = r;
    });
    fetchSpy.mockImplementationOnce(async () => {
      proofFetchStartedResolve();
      await new Promise<void>((r) => {
        releaseProofFetch = r;
      });
      return new Response(initConcJson.marker, { status: 200 });
    });

    const verifyReq1 = app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.16" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-conc.example",
          method: "well_known_txt",
          code: initConcJson.code,
          brand_name: "Claim OK",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    await proofFetchStarted;
    const verifyReq2 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.16" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-conc.example",
          method: "well_known_txt",
          code: initConcJson.code,
          brand_name: "Overwriter",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(verifyReq2.status).toBe(409);

    releaseProofFetch();
    const verifyRes1 = await verifyReq1;
    expect(verifyRes1.status).toBe(200);
    const verifyJson1 = (await verifyRes1.json()) as {
      verified: boolean;
      status: string;
      manage_token: string | null;
      claim: { brand_name: string };
    };
    expect(verifyJson1.verified).toBe(true);
    expect(verifyJson1.status).toBe("verified");
    expect(verifyJson1.manage_token).toBeNull();
    const savedMerchantRaw = kvCtx.store.get(claimConcKvKey)!;

    // Duplicate retry AFTER completion -> returns existing receipt (already_completed: true, manage_token: null), NEVER overwrites merchant KV!
    const replayAfterComplete = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.16" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "claim-conc.example",
          method: "well_known_txt",
          code: initConcJson.code,
          brand_name: "Tampered Brand",
          no_tamper_pledge: true,
        }),
      }),
      env,
    );
    expect(replayAfterComplete.status).toBe(200);
    const replayJson = (await replayAfterComplete.json()) as {
      already_completed: boolean;
      manage_token: string | null;
      claim: { brand_name: string };
    };
    expect(replayJson.already_completed).toBe(true);
    expect(replayJson.manage_token).toBeNull();
    expect(replayJson.claim.brand_name).toBe("Claim OK");
    expect(kvCtx.store.get(claimConcKvKey)).toBe(savedMerchantRaw);

    // No-KV deployment returns consistent `verified: false, status: "pending_review", proof_verified: true`
    const noKvEnv = makeEnv(dbCtx.db, undefined);
    const initNoKv = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.12" },
        body: JSON.stringify({ action: "init_claim", domain: "nokv-shop.example", method: "well_known_txt" }),
      }),
      noKvEnv,
    );
    const initNoKvJson = (await initNoKv.json()) as { code: string; marker: string };
    fetchSpy.mockImplementationOnce(async () => new Response(initNoKvJson.marker, { status: 200 }));
    const verifyNoKv = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.12" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: "nokv-shop.example",
          method: "well_known_txt",
          code: initNoKvJson.code,
          no_tamper_pledge: true,
        }),
      }),
      noKvEnv,
    );
    expect(verifyNoKv.status).toBe(200);
    const verifyNoKvJson = (await verifyNoKv.json()) as {
      verified: boolean;
      status: string;
      proof_verified: boolean;
      kv_saved: boolean;
    };
    expect(verifyNoKvJson.verified).toBe(false);
    expect(verifyNoKvJson.status).toBe("pending_review");
    expect(verifyNoKvJson.proof_verified).toBe(true);
    expect(verifyNoKvJson.kv_saved).toBe(false);

    // 3. /api/v1/merchant init_claim caps at 5/hour per IP (6th -> 429 with remaining hour Retry-After)
    for (let i = 0; i < 5; i++) {
      const r = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.7" },
          body: JSON.stringify({ action: "init_claim", domain: `shop-${i}.example` }),
        }),
        env,
      );
      expect(r.status).toBe(200);
    }
    const init6 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/merchant`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.7" },
        body: JSON.stringify({ action: "init_claim", domain: "shop-6.example" }),
      }),
      env,
    );
    expect(init6.status).toBe(429);
    const initRetry = Number(init6.headers.get("retry-after"));
    expect(initRetry).toBeGreaterThanOrEqual(1);
    expect(initRetry).toBeLessThanOrEqual(3600);
  });

  it("P1-2, B3 & N3: enforces login failure window, atomically rolls back single-batch D1 account deletion on failure, fails closed on partial schema, and recovers from transient KV deletion failure", async () => {
    const authProof = "p".repeat(64);
    const regRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.30" },
        body: JSON.stringify({
          username: "secuser@gmail.com",
          authProof,
          vaultSalt: "s".repeat(32),
        }),
      }),
      env,
    );
    expect(regRes.status).toBe(200);
    const { token } = (await regRes.json()) as { token: string };

    await adminCredit(env, "secuser@gmail.com", 500_000);
    const { apiKey } = await userCreateKey(env, token, "Delete Test Key");

    // 1. 8 failed login attempts lock out the 9th with 429 and accurate remaining Retry-After
    for (let i = 0; i < 8; i++) {
      const bad = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": `198.51.100.${40 + i}`,
          },
          body: JSON.stringify({
            username: "secuser@gmail.com",
            authProof: "w".repeat(64),
          }),
        }),
        env,
      );
      expect(bad.status).toBe(401);
    }
    const locked = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.99" },
        body: JSON.stringify({
          username: "secuser@gmail.com",
          authProof,
        }),
      }),
      env,
    );
    expect(locked.status).toBe(429);
    const loginRetry = Number(locked.headers.get("retry-after"));
    expect(loginRetry).toBeGreaterThanOrEqual(1);
    expect(loginRetry).toBeLessThanOrEqual(900);

    // 2. B3: D1-only deployment — simulate SQL failure on api_wallets freeze -> ENTIRE single-batch deletion MUST roll back!
    const d1OnlyEnv = makeEnv(dbCtx.db, undefined);
    const regD1Res = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.31" },
        body: JSON.stringify({
          username: "d1only@gmail.com",
          authProof,
          vaultSalt: "v".repeat(32),
        }),
      }),
      d1OnlyEnv,
    );
    expect(regD1Res.status).toBe(200);
    const { token: d1Token } = (await regD1Res.json()) as { token: string };
    await adminCredit(d1OnlyEnv, "d1only@gmail.com", 100_000);
    const { key: d1Key } = await userCreateKey(d1OnlyEnv, d1Token, "D1 Rollback Key");
    // Seed a vault item for this user too so we verify vault + key + wallet + session + account all roll back together
    dbCtx.sqlite
      .prepare(
        "CREATE TABLE IF NOT EXISTS vault_site_items (owner_key TEXT NOT NULL, domain TEXT NOT NULL, cipher TEXT NOT NULL, iv TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (owner_key, domain))",
      )
      .run();
    dbCtx.sqlite
      .prepare("INSERT INTO vault_site_items (owner_key, domain, cipher, iv, updated_at) VALUES ('u:d1only@gmail.com', 'vault.example', 'cipher', 'iv', datetime('now'))")
      .run();
    // Attach a trigger that fails api_wallets UPDATE during the atomic batch
    dbCtx.sqlite.exec(`
      CREATE TRIGGER fail_wallet_freeze BEFORE UPDATE ON api_wallets
      WHEN NEW.username = 'd1only@gmail.com' AND NEW.status = 'frozen'
      BEGIN
        SELECT RAISE(ABORT, 'simulated_wallet_freeze_failure');
      END;
    `);
    const failedDelD1 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/auth/account`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${d1Token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ authProof }),
      }),
      d1OnlyEnv,
    );
    expect(failedDelD1.status).toBe(500);
    // Account, session, vault, gateway key, and wallet MUST ALL still exist intact (zero partial delete!)
    const d1UserStillThere = dbCtx.sqlite
      .prepare("SELECT id FROM user_accounts WHERE username = 'd1only@gmail.com'")
      .get();
    const d1SessionStillThere = dbCtx.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM user_sessions WHERE user_id = (SELECT id FROM user_accounts WHERE username = 'd1only@gmail.com')")
      .get() as { cnt: number };
    const d1KeyStillActive = dbCtx.sqlite
      .prepare("SELECT status FROM api_keys WHERE id = ?")
      .get(d1Key.id) as { status: string };
    const d1VaultStillThere = dbCtx.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM vault_site_items WHERE owner_key = 'u:d1only@gmail.com'")
      .get() as { cnt: number };
    expect(d1UserStillThere).toBeTruthy();
    expect(d1SessionStillThere.cnt).toBeGreaterThanOrEqual(1);
    expect(d1KeyStillActive.status).toBe("active");
    expect(d1VaultStillThere.cnt).toBe(1);

    // Drop trigger and retry -> now succeeds cleanly in one atomic batch!
    dbCtx.sqlite.exec("DROP TRIGGER fail_wallet_freeze;");
    const okDelD1 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/auth/account`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${d1Token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ authProof }),
      }),
      d1OnlyEnv,
    );
    expect(okDelD1.status).toBe(200);
    expect(
      dbCtx.sqlite.prepare("SELECT id FROM user_accounts WHERE username = 'd1only@gmail.com'").get(),
    ).toBeUndefined();
    expect(
      (dbCtx.sqlite.prepare("SELECT status FROM api_wallets WHERE username = 'd1only@gmail.com'").get() as { status: string }).status,
    ).toBe("frozen");

    // 3. B3: KV deployment — simulate transient KV delete error on user record -> returns 500, caller retries with SAME token -> succeeds!
    kvCtx.failNextDeleteOnce("u:");
    const failKvDel = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/auth/account`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ authProof }),
      }),
      env,
    );
    expect(failKvDel.status).toBe(500);

    // On retry, simulate transient failure on the final redundant `s:` session delete AFTER `u:` is deleted
    // -> MUST still return consistent 200 { ok: true } instead of misleading 500!
    kvCtx.failNextDeleteOnce("s:");
    const retryKvDel = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/auth/account`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ authProof }),
      }),
      env,
    );
    expect(retryKvDel.status).toBe(200);

    const keyAfterDelete = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/models`, {
        headers: { Authorization: `Bearer ${apiKey}`, "CF-Connecting-IP": "198.51.100.100" },
      }),
      env,
    );
    expect(keyAfterDelete.status).toBe(401);
    const walletRow = dbCtx.sqlite
      .prepare("SELECT status FROM api_wallets WHERE username = 'secuser@gmail.com'")
      .get() as { status: string };
    expect(walletRow.status).toBe("frozen");

    // 4. B3: Partial gateway schema migration (api_keys exists, api_wallets missing) fails closed 503 without deleting account
    const partialDbCtx = createFullSecuritySqliteDb();
    try {
      partialDbCtx.sqlite.exec("DROP TABLE api_wallets;");
      const partialEnv = makeEnv(partialDbCtx.db, undefined);
      const regPartial = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/auth/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.32" },
          body: JSON.stringify({
            username: "partial@gmail.com",
            authProof,
            vaultSalt: "z".repeat(32),
          }),
        }),
        partialEnv,
      );
      expect(regPartial.status).toBe(200);
      const { token: partialToken } = (await regPartial.json()) as { token: string };
      const delPartial = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/auth/account`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${partialToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ authProof }),
        }),
        partialEnv,
      );
      expect(delPartial.status).toBe(503);
      expect(
        partialDbCtx.sqlite.prepare("SELECT id FROM user_accounts WHERE username = 'partial@gmail.com'").get(),
      ).toBeTruthy();
    } finally {
      partialDbCtx.close();
    }
  });

  it("P1-3, P1-4, C1 & N6: single-timestamp atomic redemption handles races, expiry & frozen wallets; isPrivateHost blocks private IPv6 and allows public IPv6; HTML sets security headers", async () => {
    // 1. Single-batch atomic redemption: 10 parallel calls from SAME user on SAME code -> credited EXACTLY ONCE
    const minted = await mintRedemptionCodes(dbCtx.db, "admin", {
      count: 1,
      amountMicro: 10_000_000,
      batchNote: "atomic-test",
    });
    expect(minted.ok).toBe(true);
    if (!minted.ok) throw new Error(minted.error);
    const code = minted.codes[0]!;
    const race = await Promise.all(
      Array.from({ length: 10 }, () => redeemCodeAtomically(dbCtx.db, "dave", code)),
    );
    expect(race.filter((r) => r.ok)).toHaveLength(1);
    expect(race.filter((r) => !r.ok)).toHaveLength(9);

    const daveWallet = dbCtx.sqlite
      .prepare("SELECT balance_micro FROM api_wallets WHERE username = 'dave'")
      .get() as { balance_micro: number };
    expect(daveWallet.balance_micro).toBe(10_000_000);
    const ledgerCount = dbCtx.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM api_wallet_ledger WHERE username = 'dave' AND kind = 'redeem'")
      .get() as { cnt: number };
    expect(ledgerCount.cnt).toBe(1);

    // 2. C1: Cross-account concurrent same-code race -> exactly 1 winner & 1 ledger row
    const mintedCross = await mintRedemptionCodes(dbCtx.db, "admin", {
      count: 1,
      amountMicro: 5_000_000,
      batchNote: "cross-acct",
    });
    expect(mintedCross.ok).toBe(true);
    if (!mintedCross.ok) throw new Error(mintedCross.error);
    const crossCode = mintedCross.codes[0]!;
    const crossRace = await Promise.all(
      ["u1", "u2", "u3", "u4", "u5"].map((u) => redeemCodeAtomically(dbCtx.db, u, crossCode)),
    );
    expect(crossRace.filter((r) => r.ok)).toHaveLength(1);
    expect(
      (dbCtx.sqlite.prepare("SELECT COUNT(*) AS cnt FROM api_wallet_ledger WHERE ref_id LIKE 'RP-%' AND delta_micro = 5000000").get() as { cnt: number }).cnt,
    ).toBe(1);

    // 3. C1: Frozen wallet cannot redeem (403 wallet_frozen) AND code stays active for another user!
    const mintedFrozen = await mintRedemptionCodes(dbCtx.db, "admin", {
      count: 1,
      amountMicro: 2_000_000,
      batchNote: "frozen-test",
    });
    if (!mintedFrozen.ok) throw new Error(mintedFrozen.error);
    dbCtx.sqlite
      .prepare("INSERT INTO api_wallets (username, status, balance_micro) VALUES ('frozen_u', 'frozen', 0)")
      .run();
    const frozenRes = await redeemCodeAtomically(dbCtx.db, "frozen_u", mintedFrozen.codes[0]!);
    expect(frozenRes.ok).toBe(false);
    if (!frozenRes.ok) expect(frozenRes.error).toBe("wallet_frozen");
    // Code MUST still be redeemable by an active user
    const activeRedeem = await redeemCodeAtomically(dbCtx.db, "active_u", mintedFrozen.codes[0]!);
    expect(activeRedeem.ok).toBe(true);

    // 4. C1: Expired code rejected cleanly with 0 balance increase & 0 ledger rows
    const mintedExp = await mintRedemptionCodes(dbCtx.db, "admin", {
      count: 1,
      amountMicro: 3_000_000,
      expiresAt: "2020-01-01 00:00:00",
      batchNote: "expired-test",
    });
    if (!mintedExp.ok) throw new Error(mintedExp.error);
    const expRes = await redeemCodeAtomically(dbCtx.db, "exp_u", mintedExp.codes[0]!);
    expect(expRes.ok).toBe(false);
    const expWallet = dbCtx.sqlite
      .prepare("SELECT balance_micro, total_recharged_micro FROM api_wallets WHERE username = 'exp_u'")
      .get() as { balance_micro: number; total_recharged_micro: number } | undefined;
    expect(expWallet?.balance_micro ?? 0).toBe(0);
    expect(expWallet?.total_recharged_micro ?? 0).toBe(0);
    expect(
      (dbCtx.sqlite.prepare("SELECT COUNT(*) AS cnt FROM api_wallet_ledger WHERE username = 'exp_u'").get() as { cnt: number }).cnt,
    ).toBe(0);

    // 5. IPv6 & reserved IPv4 SSRF blocking AND public IPv6 allow-listing in isPrivateHost
    for (const host of [
      "::",
      "::1",
      "[::1]",
      "0000:0000:0000:0000:0000:0000:0000:0001",
      "::ffff:127.0.0.1",
      "[::ffff:7f00:1]",
      "::ffff:169.254.169.254",
      "fd12:3456:789a::1",
      "fe80::1",
      "ff02::1",
      "64:ff9b::127.0.0.1",
      "198.18.0.1",
      "224.0.0.1",
    ]) {
      expect(isPrivateHost(host), `expected ${host} blocked`).toBe(true);
    }
    for (const pub of [
      "api.openai.com",
      "8.8.8.8",
      "2606:4700:4700::1111",
      "[2001:4860:4860::8888]",
    ]) {
      expect(isPrivateHost(pub), `expected ${pub} allowed`).toBe(false);
    }

    // 6. HTML security headers from serveSpaWithSeo
    const htmlRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api`, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0" },
      }),
      env,
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(htmlRes.headers.get("strict-transport-security")).toContain("max-age=31536000");
    expect(htmlRes.headers.get("permissions-policy")).toContain("camera=()");
  });
});
