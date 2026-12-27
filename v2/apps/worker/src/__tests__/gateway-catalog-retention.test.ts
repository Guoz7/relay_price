import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import {
  calculateTokenCostMicro,
  estimateRequestHoldMicro,
  getModelById,
  recordChannelHealthEventAndEvaluateCircuit,
  sha256Hex,
} from "../lib/gateway-store.js";
import { resetApiRateLimitForTests } from "../lib/shield.js";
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
const MIGRATION_0020_SQL = readFileSync(
  new URL("../../migrations/0020_agentied_top_catalog_sync.sql", import.meta.url),
  "utf8",
);
const MIGRATION_0021_SQL = readFileSync(
  new URL("../../migrations/0021_full_market_catalog_and_recruitment.sql", import.meta.url),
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
const ADMIN_SECRET = "cat-retention-admin-2026";
const SHIELD_SECRET = "cat-retention-shield-2026";

function createTestDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION_0016_SQL);
  sqlite.exec(MIGRATION_0017_SQL);
  sqlite.exec(MIGRATION_0018_SQL);
  sqlite.exec(MIGRATION_0019_SQL);
  // Apply 0020 & 0021 twice to verify idempotency
  sqlite.exec(MIGRATION_0020_SQL);
  sqlite.exec(MIGRATION_0020_SQL);
  sqlite.exec(MIGRATION_0021_SQL);
  sqlite.exec(MIGRATION_0021_SQL);

  const runSingle = (sql: string, bound: unknown[]) => {
    const trimmed = sql.trim().toUpperCase();
    const prep = sqlite.prepare(sql);
    if (trimmed.startsWith("SELECT")) {
      return { success: true as const, results: prep.all(...bound), meta: { changes: 0 } };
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
      return sqlite.prepare(sql).get(...bound) ?? null;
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
  return {
    async get(key: string, type?: string) {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key: string, val: string) {
      store.set(key, val);
    },
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as KVNamespace;
}

describe("0020 agentied.top catalog sync, tiered long-context billing & telemetry", () => {
  let dbCtx: ReturnType<typeof createTestDb>;
  let env: Env;

  beforeEach(() => {
    resetApiRateLimitForTests();
    resetGatewayProxyRateLimitsForTests();
    dbCtx = createTestDb();
    env = {
      DB: dbCtx.db,
      AUTH_KV: createMemoryKv(),
      SITE_ORIGIN,
      ADMIN_SECRET,
      SHIELD_SECRET,
      GATEWAY_ENCRYPTION_SECRET: "test-enc-secret-0020",
    } as unknown as Env;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    dbCtx.close();
  });

  it("syncs all 16 agentied.top mainline flagships and bills exact long-context tiers on gpt-6.3-astra & claude-haiku-5-5", async () => {
    const astra63 = await getModelById(dbCtx.db, "gpt-6.3-astra");
    expect(astra63).not.toBeNull();
    expect(astra63?.inputCnyPerM).toBe(0.8);
    expect(astra63?.outputCnyPerM).toBe(4.0);
    expect(astra63?.cacheReadCnyPerM).toBe(0.04);
    expect(astra63?.cacheWriteCnyPerM).toBe(1.0);
    expect(astra63?.longContextTier).toEqual({
      thresholdTokens: 272000,
      inputCnyPerM: 1.6,
      outputCnyPerM: 6.0,
      cacheReadCnyPerM: 0.08,
      cacheWriteCnyPerM: 2.0,
    });

    // Short context (<= 272K): 50K uncached * 0.8 + 50K cached * 0.04 + 10K out * 4.0 = 40000 + 2000 + 40000 = 82000 micro
    const shortMicro = calculateTokenCostMicro(astra63!, {
      promptTokens: 100_000,
      cachedTokens: 50_000,
      completionTokens: 10_000,
    });
    expect(shortMicro).toBe(82_000);

    // Long context (> 272K): 200K uncached * 1.6 + 100K cached * 0.08 + 10K out * 6.0 = 320000 + 8000 + 60000 = 388000 micro
    const longMicro = calculateTokenCostMicro(astra63!, {
      promptTokens: 300_000,
      cachedTokens: 100_000,
      completionTokens: 10_000,
    });
    expect(longMicro).toBe(388_000);

    // Entry hold on >272K prompt reserves using the long-context tier
    const bigPrompt = "x".repeat(900_000); // ~300,000 est tokens
    const holdMicro = estimateRequestHoldMicro(astra63!, {
      messages: [{ role: "user", content: bigPrompt }],
      max_tokens: 1000,
    });
    expect(holdMicro).toBeGreaterThanOrEqual(480_000);

    // Claude Haiku 5.5 tiering: <= 100K (0.198 / 0.99) vs > 100K (0.99 / 4.95)
    const haiku = await getModelById(dbCtx.db, "claude-haiku-5-5");
    expect(haiku?.longContextTier?.thresholdTokens).toBe(100000);
    expect(
      calculateTokenCostMicro(haiku!, { promptTokens: 50_000, completionTokens: 10_000 }),
    ).toBe(19_800);
    expect(
      calculateTokenCostMicro(haiku!, { promptTokens: 150_000, completionTokens: 10_000 }),
    ).toBe(198_000);
  });

  it("exposes 16 flagship models, per-model live telemetry, and zero supplier secret leakage on GET /api/v1/gateway/catalog", async () => {
    // Seed a channel and 2 health events on gpt-6.3-astra
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({
          name: "confidential-upstream-alpha",
          baseUrl: "https://agentied.top/v1",
          protocol: "both",
          apiKey: "sk-top-secret-upstream-key",
          models: ["gpt-6.3-astra", "claude-fable-5-2", "gemini-4-neon", "gemini-4-hydrogen"],
          supplierSlug: "PrivateSupplierAlpha",
        }),
      }),
      env,
    );

    await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
      channelId: 1,
      modelId: "gpt-6.3-astra",
      protocol: "openai",
      username: "u1",
      ipCluster: "ip1",
      outcome: "ok",
      ttftMs: 420,
      latencyMs: 900,
    });

    const res = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/gateway/catalog`), env);
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain("confidential-upstream-alpha");
    expect(raw).not.toContain("PrivateSupplierAlpha");
    expect(raw).not.toContain("sk-top-secret-upstream-key");

    const json = JSON.parse(raw) as {
      ok: boolean;
      models: Array<{
        id: string;
        family: string;
        supplyStatus: "available" | "recruiting";
        recruitNote: string | null;
        officialInputCnyPerM: number | null;
        longContextTier: { thresholdTokens: number } | null;
        telemetry: {
          calls24h: number;
          successRate24hPct: number | null;
          avgTtftMs24h: number | null;
          recentBuckets: string[];
          activeRouteCount: number;
        } | null;
      }>;
    };
    expect(json.ok).toBe(true);
    expect(json.models).toHaveLength(52);
    const available = json.models.filter((m) => m.supplyStatus === "available");
    const recruiting = json.models.filter((m) => m.supplyStatus === "recruiting");
    expect(available).toHaveLength(35);
    expect(recruiting).toHaveLength(17);

    const families = new Set(json.models.map((m) => m.family));
    expect(families.has("DeepSeek")).toBe(true);
    expect(families.has("GPT")).toBe(true);
    expect(families.has("Claude")).toBe(true);
    expect(families.has("Gemini")).toBe(true);
    expect(families.has("Qwen")).toBe(true);
    expect(families.has("GLM")).toBe(true);
    expect(families.has("Kimi")).toBe(true);
    expect(families.has("MiniMax")).toBe(true);
    expect(families.has("Grok")).toBe(true);
    expect(families.has("Doubao")).toBe(true);

    // Calibrated Anthropic official benchmark on Claude Sonnet 5.6 ($3 * 7.3 = ¥21.9)
    const sonnet56 = json.models.find((m) => m.id === "claude-sonnet-5-6");
    expect(sonnet56?.officialInputCnyPerM).toBe(21.9);

    // Recruiting model has telemetry=null and recruitNote present, and is NOT exposed on /v1/models
    const grok47 = json.models.find((m) => m.id === "grok-4.7");
    expect(grok47?.supplyStatus).toBe("recruiting");
    expect(grok47?.telemetry).toBeNull();
    expect(grok47?.recruitNote).toContain("xAI");

    const testKey = "sk-rp-aabbccddeeff00112233445566778899aabbccddeeff0011";
    const testKeyHash = await sha256Hex(testKey);
    dbCtx.sqlite
      .prepare(
        "INSERT INTO api_keys (username, name, key_hash, key_prefix, status, unlimited_quota) VALUES ('u1', 'k1', ?, 'sk-rp-aabb...0011', 'active', 1)",
      )
      .run(testKeyHash);

    const v1ModelsRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/models`, {
        headers: { Authorization: `Bearer ${testKey}` },
      }),
      env,
    );
    expect(v1ModelsRes.status).toBe(200);
    const v1ModelsJson = (await v1ModelsRes.json()) as { data: Array<{ id: string }> };
    expect(v1ModelsJson.data).toHaveLength(35);
    expect(v1ModelsJson.data.some((m) => m.id === "grok-4.7")).toBe(false);
    expect(v1ModelsJson.data.some((m) => m.id === "gemini-4-carbon")).toBe(false);

    // Recruiting models cannot be invoked through /v1/chat/completions
    const blockedRecruitRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${testKey}`,
        },
        body: JSON.stringify({
          model: "grok-4.7",
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
    );
    expect(blockedRecruitRes.status).toBe(404);

    const astra = json.models.find((m) => m.id === "gpt-6.3-astra");
    expect(astra?.longContextTier?.thresholdTokens).toBe(272000);
    expect(astra?.telemetry).toMatchObject({
      calls24h: 1,
      successRate24hPct: 100,
      avgTtftMs24h: 420,
      recentBuckets: ["ok"],
      activeRouteCount: 1,
    });
  });

  it("classifies upstream 403 content/media rejection (benefit_text_only) as client_error without poisoning channel health", async () => {
    // Seed channel + funded user + key
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({
          name: "chan-text-gate",
          baseUrl: "https://agentied.top/v1",
          protocol: "both",
          apiKey: "sk-upstream-gate",
          models: ["*"],
        }),
      }),
      env,
    );

    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/wallets/bob/credit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({ amountCny: 10, note: "seed" }),
      }),
      env,
    );

    const rawKey = "sk-rp-11223344556677889900aabbccddeeff1122334455667788";
    const keyHash = await sha256Hex(rawKey);
    dbCtx.sqlite
      .prepare(
        "INSERT INTO api_keys (username, name, key_hash, key_prefix, status, unlimited_quota) VALUES ('bob', 'test', ?, 'sk-rp-1122...7788', 'active', 1)",
      )
      .run(keyHash);

    // Record 1 good request first
    await recordChannelHealthEventAndEvaluateCircuit(dbCtx.db, {
      channelId: 1,
      modelId: "deepseek-v4.1-flash",
      protocol: "openai",
      username: "bob",
      ipCluster: "ip1",
      outcome: "ok",
      ttftMs: 310,
      latencyMs: 600,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "benefit_text_only",
            message: "该模型通道仅支持纯文本消息，请移除历史图片附件后重试",
          },
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );

    const proxyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
    );
    expect(proxyRes.status).toBe(400);

    const stRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/gateway/status`), env);
    const stJson = (await stRes.json()) as { overall: string; successRate24hPct: number };
    expect(stJson.overall).toBe("healthy");
    expect(stJson.successRate24hPct).toBe(100);
  });
});
