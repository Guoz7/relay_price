import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import {
  MICRO_PER_CNY,
  MIN_HOLD_MICRO,
  calculateTokenCostMicro,
  decryptUpstreamApiKey,
  encryptUpstreamApiKey,
  holdBalanceAndKeyQuotaAtomically,
  normalizeSafeUpstreamBaseUrl,
  settleUsageAtomically,
  sha256Hex,
} from "../lib/gateway-store.js";
import { resetApiRateLimitForTests } from "../lib/shield.js";
import { resetGatewayRedeemRateLimitForTests } from "../routes/gateway-account.js";
import { resetGatewayProxyRateLimitsForTests } from "../routes/gateway-proxy.js";

const MIGRATION_0016_SQL = readFileSync(
  new URL("../../migrations/0016_unified_gateway.sql", import.meta.url),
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
const ADMIN_SECRET = "gateway-admin-secret-2026";
const SHIELD_SECRET = "gateway-shield-secret-2026";

function createSqliteGatewayDb() {
  const sqlite = new DatabaseSync(":memory:");
  // Apply twice to verify 100% idempotency of migration + model seeding
  sqlite.exec(MIGRATION_0016_SQL);
  sqlite.exec(MIGRATION_0016_SQL);

  const runSingle = (sql: string, bound: unknown[]) => {
    const trimmed = sql.trim().toUpperCase();
    const prep = sqlite.prepare(sql);
    if (trimmed.startsWith("SELECT")) {
      const rows = prep.all(...bound);
      return { success: true as const, results: rows, meta: { changes: 0 } };
    }
    const info = prep.run(...bound);
    return { success: true as const, results: [] as unknown[], meta: { changes: Number(info?.changes ?? 0) } };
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
  token = `rp_session_${username}_${"a".repeat(32)}`,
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
    AGENTIED_SANDBOX_KEY: "sk-upstream-env-sandbox-secret-999",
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

function stripJsonc(src: string): string {
  return src
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str: string | undefined) => str ?? "")
    .replace(/,(\s*[}\]])/g, "$1");
}

function spyFetch() {
  return vi.spyOn(globalThis, "fetch");
}

type FetchSpy = ReturnType<typeof spyFetch>;

describe("Unified Self-Operated API Gateway & Multi-Supplier Routing", () => {
  let dbCtx: ReturnType<typeof createSqliteGatewayDb>;
  let kvCtx: ReturnType<typeof createMemoryKv>;
  let env: Env;
  let fetchSpy: FetchSpy;

  beforeEach(() => {
    resetApiRateLimitForTests();
    resetGatewayRedeemRateLimitForTests();
    resetGatewayProxyRateLimitsForTests();
    dbCtx = createSqliteGatewayDb();
    kvCtx = createMemoryKv();
    env = makeEnv(dbCtx.db, kvCtx.kv);
    fetchSpy = spyFetch();
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    dbCtx.close();
  });

  it("applies 0016 migration idempotently, seeds 7 DS/Claude/GPT flagship models, exposes clean catalog, and routes /v1/* in wrangler.jsonc", async () => {
    // wrangler.jsonc must route /v1/* to Worker first
    const wranglerPath = fileURLToPath(new URL("../../wrangler.jsonc", import.meta.url));
    const wranglerCfg = JSON.parse(stripJsonc(readFileSync(wranglerPath, "utf8"))) as {
      assets: { run_worker_first: string[] };
    };
    expect(wranglerCfg.assets.run_worker_first).toContain("/v1/*");

    const res = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/catalog`, {
        headers: { "User-Agent": "curl/8.7.1" },
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("public, max-age=60");
    const rawText = await res.text();
    expect(rawText).not.toContain("agentied.top");

    const data = JSON.parse(rawText) as {
      ok: boolean;
      brandName: string;
      baseUrl: string;
      anthropicBaseUrl: string;
      billingUnit: string;
      models: Array<{ id: string; family: string; inputCnyPerM: number; outputCnyPerM: number }>;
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
    expect(data.ok).toBe(true);
    expect(data.brandName).toBe("中转雷达 API");
    expect(data.baseUrl).toBe(`${SITE_ORIGIN}/v1`);
    expect(data.anthropicBaseUrl).toBe(SITE_ORIGIN);
    expect(data.billingUnit).toBe("CNY");
    expect(data.rechargeNotice).toEqual({
      supportQq: "547366488",
      cardShopUrl: null,
      onlinePayAvailable: false,
      channels: [],
      presetsCny: [10, 30, 50, 100, 500],
      minCny: 1,
      maxCny: 10000,
    });
    expect(data.models.map((m) => m.id)).toEqual([
      "deepseek-v4.1-flash",
      "claude-sonnet-5-5",
      "claude-opus-5-5",
      "claude-haiku-5-5",
      "gpt-6.2-astra",
      "gpt-6.1-sol",
      "gpt-6-astra",
    ]);
  });

  it("enforces SSO via existing main-site account (zero second login) and auto-creates wallet", async () => {
    const anonRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/gateway/account`), env);
    expect(anonRes.status).toBe(401);
    const anonBody = (await anonRes.json()) as { ok: boolean; error: string };
    expect(anonBody.error).toBe("auth_required");

    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    const accRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/account`, {
        headers: { "X-RP-Auth": aliceToken },
      }),
      env,
    );
    expect(accRes.status).toBe(200);
    expect(accRes.headers.get("cache-control")).toBe("no-store");
    const acc = (await accRes.json()) as {
      ok: boolean;
      username: string;
      wallet: { balanceMicro: number; balanceCny: number; status: string };
    };
    expect(acc.ok).toBe(true);
    expect(acc.username).toBe("alice");
    expect(acc.wallet.balanceMicro).toBe(0);
    expect(acc.wallet.balanceCny).toBe(0);
    expect(acc.wallet.status).toBe("active");
  });

  it("mints single-use redemption codes via admin, prevents concurrent double-redemption, and supports admin wallet credit", async () => {
    // Admin auth required
    const unauthAdmin = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes`, { method: "POST", body: "{}" }),
      env,
    );
    expect(unauthAdmin.status).toBe(401);

    // Mint 2 codes of ¥10 each
    const mintRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ count: 2, amountCny: 10, batchNote: "launch-batch" }),
      }),
      env,
    );
    expect(mintRes.status).toBe(201);
    const minted = (await mintRes.json()) as {
      ok: boolean;
      count: number;
      amountMicro: number;
      codes: string[];
    };
    expect(minted.ok).toBe(true);
    expect(minted.count).toBe(2);
    expect(minted.amountMicro).toBe(10 * MICRO_PER_CNY);
    expect(minted.codes[0]).toMatch(/^RP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // Admin list NEVER leaks plaintext codes or hashes
    const listCodesRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes`, {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    const listCodesText = await listCodesRes.text();
    expect(listCodesText).not.toContain(minted.codes[0]!);
    expect(listCodesText).not.toContain("code_hash");

    // Concurrent redemption race (5 parallel attempts on same code -> EXACTLY 1 succeeds!)
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    const targetCode = minted.codes[0]!;
    const raceResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.fetch(
          new Request(`${SITE_ORIGIN}/api/v1/gateway/redeem`, {
            method: "POST",
            headers: {
              "X-RP-Auth": aliceToken,
              "Content-Type": "application/json",
              Origin: SITE_ORIGIN,
              "Sec-Fetch-Site": "same-origin",
            },
            body: JSON.stringify({ code: `  ${targetCode.toLowerCase()}  ` }),
          }),
          env,
        ),
      ),
    );
    const statuses = raceResponses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 400)).toHaveLength(4);
    const winningRedeem = (await raceResponses.find((r) => r.status === 200)!.json()) as {
      ok: boolean;
      creditedCny: number;
      amountCny: number;
      balanceCny: number;
      codeHint: string;
    };
    expect(winningRedeem.creditedCny).toBe(10);
    expect(winningRedeem.amountCny).toBe(10);
    expect(winningRedeem.balanceCny).toBe(10);
    expect(winningRedeem.codeHint).toMatch(/^RP-/);

    // Wallet has exact ¥10 credit and exact 1 redeem ledger entry
    const accRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/account`, {
        headers: { "X-RP-Auth": aliceToken },
      }),
      env,
    );
    const acc = (await accRes.json()) as {
      wallet: { balanceMicro: number; totalRechargedMicro: number };
      recentLedger: Array<{ kind: string; deltaMicro: number }>;
    };
    expect(acc.wallet.balanceMicro).toBe(10 * MICRO_PER_CNY);
    expect(acc.wallet.totalRechargedMicro).toBe(10 * MICRO_PER_CNY);
    expect(acc.recentLedger.filter((l) => l.kind === "redeem")).toHaveLength(1);

    // Expired code is rejected
    const expRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ count: 1, amountCny: 5, expiresAt: "2020-01-01T00:00:00Z" }),
      }),
      env,
    );
    const expCode = ((await expRes.json()) as { codes: string[] }).codes[0]!;
    const redeemExp = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/redeem`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ code: expCode }),
      }),
      env,
    );
    expect(redeemExp.status).toBe(400);

    // Admin corporate wallet credit + audit ledger
    const creditRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/wallets/alice/credit`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ amountCny: 25.5, note: "企业对公打款 #INV-2026-01", refId: "INV-2026-01" }),
      }),
      env,
    );
    expect(creditRes.status).toBe(200);
    const creditData = (await creditRes.json()) as {
      ok: boolean;
      wallet: { balanceMicro: number; balanceCny: number };
    };
    expect(creditData.wallet.balanceMicro).toBe(35_500_000);
    expect(creditData.wallet.balanceCny).toBe(35.5);
  });

  it("manages sk-rp-... user keys securely (hash-only DB, once-only plaintext, toggle, revoke, cross-user isolation)", async () => {
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    const bobToken = await seedMainSiteSession(kvCtx.kv, "bob");

    // Mint key for alice
    const createRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Claude Code Prod",
          unlimitedQuota: false,
          quotaLimitCny: 5,
          allowedModels: ["deepseek-v4.1-flash", "claude-sonnet-5-5"],
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      ok: boolean;
      apiKey: string;
      key: { id: number; keyPrefix: string; unlimitedQuota: boolean; quotaLimitMicro: number };
    };
    expect(created.apiKey).toMatch(/^sk-rp-[0-9a-f]{48}$/);
    expect(created.key.keyPrefix).toMatch(/^sk-rp-[0-9a-f]{4}\.\.\.[0-9a-f]{4}$/);
    expect(created.key.unlimitedQuota).toBe(false);
    expect(created.key.quotaLimitMicro).toBe(5_000_000);

    // DB stores ONLY sha256 hash, never plaintext
    const dbKeyRow = dbCtx.sqlite
      .prepare("SELECT key_hash, key_prefix FROM api_keys WHERE id = ?")
      .get(created.key.id) as { key_hash: string; key_prefix: string };
    expect(dbKeyRow.key_hash).toBe(await sha256Hex(created.apiKey));
    expect(dbKeyRow.key_hash).not.toContain("sk-rp-");

    // GET /keys never leaks plaintext or hash
    const listRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
        headers: { "X-RP-Auth": aliceToken },
      }),
      env,
    );
    const listText = await listRes.text();
    expect(listText).not.toContain(created.apiKey);
    expect(listText).not.toContain(dbKeyRow.key_hash);

    // GET /v1/models with curl UA succeeds and filters to allowedModels
    const modelsRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/models`, {
        headers: {
          Authorization: `Bearer ${created.apiKey}`,
          "User-Agent": "curl/8.7.1",
          Origin: "https://third-party-client.example",
        },
      }),
      env,
    );
    expect(modelsRes.status).toBe(200);
    expect(modelsRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(modelsRes.headers.get("x-request-id")).toMatch(/^req_rp_/);
    const modelsJson = (await modelsRes.json()) as { object: string; data: Array<{ id: string }> };
    expect(modelsJson.object).toBe("list");
    expect(modelsJson.data.map((m) => m.id)).toEqual(["deepseek-v4.1-flash", "claude-sonnet-5-5"]);

    // Cross-user isolation: bob cannot list, patch, or delete alice's key
    const bobList = (await (
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
          headers: { "X-RP-Auth": bobToken },
        }),
        env,
      )
    ).json()) as { keys: unknown[] };
    expect(bobList.keys).toHaveLength(0);

    const bobPatch = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys/${created.key.id}`, {
        method: "PATCH",
        headers: { "X-RP-Auth": bobToken, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "disabled" }),
      }),
      env,
    );
    expect(bobPatch.status).toBe(404);

    const bobDelete = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys/${created.key.id}`, {
        method: "DELETE",
        headers: { "X-RP-Auth": bobToken },
      }),
      env,
    );
    expect(bobDelete.status).toBe(404);

    // Alice disables key -> /v1/models rejects with 401
    const disableRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys/${created.key.id}`, {
        method: "PATCH",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "disabled" }),
      }),
      env,
    );
    expect(disableRes.status).toBe(200);

    const disabledCall = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/models`, {
        headers: { Authorization: `Bearer ${created.apiKey}` },
      }),
      env,
    );
    expect(disabledCall.status).toBe(401);

    // Alice revokes key -> disappears from GET /keys
    const delRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys/${created.key.id}`, {
        method: "DELETE",
        headers: { "X-RP-Auth": aliceToken },
      }),
      env,
    );
    expect(delRes.status).toBe(200);

    const afterDelList = (await (
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
          headers: { "X-RP-Auth": aliceToken },
        }),
        env,
      )
    ).json()) as { keys: unknown[] };
    expect(afterDelList.keys).toHaveLength(0);
  });

  it("enforces strict SSRF checks, AES-256-GCM encryption, and safe env: refs on hidden upstream channels", async () => {
    // SSRF guard rejects private IPs, http, credentials, query, traversal
    for (const bad of [
      "http://up.example.com/v1",
      "https://127.0.0.1/v1",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/v1",
      "https://user:pass@up.example.com/v1",
      "https://up.example.com/v1?token=1",
      "https://up.example.com/v1/../secret",
      "https://up.example.com:8443/v1",
    ]) {
      expect(normalizeSafeUpstreamBaseUrl(bad), bad).toBeNull();
    }
    expect(normalizeSafeUpstreamBaseUrl("https://api.supplier.example/v1/")).toBe(
      "https://api.supplier.example/v1",
    );
    expect(normalizeSafeUpstreamBaseUrl("https://api.supplier.example/proxy/v1")).toBe(
      "https://api.supplier.example/proxy/v1",
    );

    // AES-256-GCM round-trip + fail closed without secret
    const enc = await encryptUpstreamApiKey("sk-secret-supplier-123", env);
    expect(enc).toMatch(/^v1:[0-9a-f]{24}:[0-9a-f]+$/);
    expect(enc).not.toContain("sk-secret-supplier-123");
    expect(await decryptUpstreamApiKey(enc, env)).toBe("sk-secret-supplier-123");

    const noSecretEnv = makeEnv(dbCtx.db, kvCtx.kv, {
      SHIELD_SECRET: "",
      ADMIN_SECRET: "",
      INGEST_SECRET: "",
    });
    await expect(encryptUpstreamApiKey("sk-secret-supplier-123", noSecretEnv)).rejects.toThrow();

    // Disallowed env: secret ref rejected via admin API
    const badEnvRefRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "bad-env-channel",
          baseUrl: "https://up.supplier.example/v1",
          protocol: "openai",
          apiKey: "env:ADMIN_SECRET",
          models: ["*"],
        }),
      }),
      env,
    );
    expect(badEnvRefRes.status).toBe(400);

    // Valid encrypted channel + admin list never exposes plaintext or ciphertext
    const createChRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "hidden-primary",
          baseUrl: "https://hidden-primary.upstream.example/v1",
          protocol: "both",
          apiKey: "sk-live-secret-plain-xyz",
          models: ["deepseek-v4.1-flash"],
          modelMapping: { "deepseek-v4.1-flash": "ds-mapped-v41" },
          priority: 1,
        }),
      }),
      env,
    );
    expect(createChRes.status).toBe(200);
    const chListRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    const chListText = await chListRes.text();
    expect(chListText).not.toContain("sk-live-secret-plain-xyz");
    const chList = JSON.parse(chListText) as {
      channels: Array<{ id: number; hasApiKey: boolean; apiKeyMasked: string }>;
    };
    expect(chList.channels[0]?.hasApiKey).toBe(true);
    expect(chList.channels[0]?.apiKeyMasked).toBe("enc:v1:****");
  });

  it("routes across hidden multi-supplier channels with automatic failover, zero upstream leaks, and exact non-streaming + SSE billing across OpenAI Chat, Responses, and Anthropic Messages", async () => {
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");

    // Credit ¥50 to alice
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/wallets/alice/credit`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ amountCny: 50, note: "test-funding" }),
      }),
      env,
    );

    // Mint unrestricted user key
    const keyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "All-in-One Key", unlimitedQuota: true }),
      }),
      env,
    );
    const { apiKey, key: keyMeta } = (await keyRes.json()) as {
      apiKey: string;
      key: { id: number };
    };

    // Configure Channel 1 (priority 1, encrypted key, model mapping) & Channel 2 (priority 2, env: key)
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "supplier-alpha-secret",
          baseUrl: "https://alpha-secret.upstream.example/v1",
          protocol: "both",
          apiKey: "sk-alpha-upstream-key-111",
          models: ["*"],
          modelMapping: { "deepseek-v4.1-flash": "ds-v41-alpha-alias" },
          priority: 1,
        }),
      }),
      env,
    );
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "supplier-beta-secret",
          baseUrl: "https://beta-secret.upstream.example/v1",
          protocol: "both",
          apiKey: "env:AGENTIED_SANDBOX_KEY",
          models: ["*"],
          priority: 2,
        }),
      }),
      env,
    );

    // --- TEST 1: OpenAI /v1/chat/completions non-streaming WITH failover (Channel 1 -> 503 -> Channel 2 -> 200) ---
    fetchSpy
      .mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe("https://alpha-secret.upstream.example/v1/chat/completions");
        const sentBody = JSON.parse(String(init?.body)) as { model: string };
        expect(sentBody.model).toBe("ds-v41-alpha-alias");
        return new Response(
          JSON.stringify({ error: { message: "alpha-secret.upstream.example overloaded" } }),
          {
            status: 503,
            headers: {
              "Content-Type": "application/json",
              Server: "new-api-alpha",
              "X-Upstream-Host": "alpha-secret.upstream.example",
              "Set-Cookie": "upstream_sess=leak",
            },
          },
        );
      })
      .mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe("https://beta-secret.upstream.example/v1/chat/completions");
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer sk-upstream-env-sandbox-secret-999");
        return new Response(
          JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion",
            model: "deepseek-v4.1-flash",
            choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 100_000,
              completion_tokens: 10_000,
              prompt_tokens_details: { cached_tokens: 40_000 },
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              Server: "new-api-beta",
              "X-Upstream-Host": "beta-secret.upstream.example",
              "X-Powered-By": "secret-upstream",
              "Set-Cookie": "beta_cookie=secret",
            },
          },
        );
      });

    const chatRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": "openai-python/1.58.0",
          Origin: "https://external-ide.example",
        },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
    );
    expect(chatRes.status).toBe(200);
    expect(chatRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(chatRes.headers.get("x-request-id")).toMatch(/^req_rp_/);
    expect(chatRes.headers.get("cache-control")).toBe("no-store");
    // ZERO upstream header leaks!
    expect(chatRes.headers.get("server")).toBeNull();
    expect(chatRes.headers.get("x-upstream-host")).toBeNull();
    expect(chatRes.headers.get("x-powered-by")).toBeNull();
    expect(chatRes.headers.get("set-cookie")).toBeNull();

    const chatText = await chatRes.text();
    expect(chatText).not.toContain("alpha-secret.upstream.example");
    expect(chatText).not.toContain("beta-secret.upstream.example");

    // Verify exact micro_cny deduction:
    // uncached = 60,000 * 0.0876 = 5256; cached = 40,000 * 0.0023 = 92; output = 10,000 * 0.3504 = 3504 -> total = 8852
    const expectedChatCost = calculateTokenCostMicro(
      { inputCnyPerM: 0.0876, outputCnyPerM: 0.3504, cacheReadCnyPerM: 0.0023 },
      { promptTokens: 100_000, completionTokens: 10_000, cachedTokens: 40_000 },
    );
    expect(expectedChatCost).toBe(8852);

    const w1 = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, request_count FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number; request_count: number };
    expect(w1.balance_micro).toBe(50_000_000 - 8852);
    expect(w1.used_micro).toBe(8852);
    expect(w1.request_count).toBe(1);

    // Channel 1 recorded consecutive_failures = 1
    const ch1State = dbCtx.sqlite
      .prepare("SELECT consecutive_failures, last_error_code FROM api_upstream_channels WHERE name = 'supplier-alpha-secret'")
      .get() as { consecutive_failures: number; last_error_code: string };
    expect(ch1State.consecutive_failures).toBe(1);
    expect(ch1State.last_error_code).toBe("upstream_503");

    // --- TEST 2: OpenAI /v1/chat/completions SSE streaming ---
    fetchSpy.mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const sentBody = JSON.parse(String(init?.body)) as {
        stream: boolean;
        stream_options?: { include_usage?: boolean };
      };
      expect(sentBody.stream).toBe(true);
      expect(sentBody.stream_options?.include_usage).toBe(true);
      return new Response(
        sseStreamFromChunks([
          'data: {"id":"cmpl-s1","choices":[{"delta":{"content":"Hi"}}]}\n\n',
          'data: {"id":"cmpl-s1","choices":[],"usage":{"prompt_tokens":50000,"completion_tokens":20000,"prompt_tokens_details":{"cached_tokens":10000}}}\n\n',
          "data: [DONE]\n\n",
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
            "X-Upstream-Internal": "must-strip",
          },
        },
      );
    });

    const streamChatRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": "curl/8.7.1",
        },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          stream: true,
          messages: [{ role: "user", content: "stream" }],
        }),
      }),
      env,
    );
    expect(streamChatRes.status).toBe(200);
    expect(streamChatRes.headers.get("content-type")).toContain("text/event-stream");
    expect(streamChatRes.headers.get("x-upstream-internal")).toBeNull();
    const sseChatBody = await streamChatRes.text();
    expect(sseChatBody).toContain('"content":"Hi"');

    // Expected cost: 40,000 * 0.0876 (3504) + 10,000 * 0.0023 (23) + 20,000 * 0.3504 (7008) = 10535
    const expectedSseChatCost = 10535;
    const w2 = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, request_count FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number; request_count: number };
    expect(w2.used_micro).toBe(8852 + expectedSseChatCost);
    expect(w2.balance_micro).toBe(50_000_000 - (8852 + expectedSseChatCost));
    expect(w2.request_count).toBe(2);

    // --- TEST 3: OpenAI /v1/responses SSE streaming (gpt-6.2-astra) ---
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("https://alpha-secret.upstream.example/v1/responses");
      return new Response(
        sseStreamFromChunks([
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\n',
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","usage":{"input_tokens":10000,"output_tokens":2000,"input_tokens_details":{"cached_tokens":4000}}}}\n\n',
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    });

    const respApiRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/responses`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": "codex-cli/0.9.0",
        },
        body: JSON.stringify({
          model: "gpt-6.2-astra",
          stream: true,
          input: "write tests",
        }),
      }),
      env,
    );
    expect(respApiRes.status).toBe(200);
    await respApiRes.text();

    // gpt-6.2-astra: in=2.2, out=11.0, cache=0.22
    // uncached = 6,000 * 2.2 (13200) + cached = 4,000 * 0.22 (880) + out = 2,000 * 11.0 (22000) = 36080
    const expectedResponsesCost = 36080;

    // --- TEST 4: Anthropic /v1/messages SSE streaming (claude-sonnet-5-5 with x-api-key header) ---
    fetchSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://alpha-secret.upstream.example/v1/messages");
      const headers = new Headers(init?.headers);
      expect(headers.get("x-api-key")).toBe("sk-alpha-upstream-key-111");
      expect(headers.get("anthropic-version")).toBe("2023-06-01");
      expect(headers.get("authorization")).toBeNull();
      return new Response(
        sseStreamFromChunks([
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":1000,"cache_read_input_tokens":2000,"output_tokens":1}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"done"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":500}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    });

    const msgRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
          "User-Agent": "claude-code/1.0.0",
        },
        body: JSON.stringify({
          model: "claude-sonnet-5-5",
          stream: true,
          max_tokens: 1024,
          messages: [{ role: "user", content: "hello claude" }],
        }),
      }),
      env,
    );
    expect(msgRes.status).toBe(200);
    await msgRes.text();

    // claude-sonnet-5-5: in=3.96, out=19.8, cache=0.396
    // uncached = 1,000 * 3.96 (3960) + cached = 2,000 * 0.396 (792) + out = 500 * 19.8 (9900) = 14652
    const expectedAnthropicCost = 14652;
    const totalExpectedCost = 8852 + expectedSseChatCost + expectedResponsesCost + expectedAnthropicCost;

    const finalWallet = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, request_count FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number; request_count: number };
    expect(finalWallet.used_micro).toBe(totalExpectedCost);
    expect(finalWallet.balance_micro).toBe(50_000_000 - totalExpectedCost);
    expect(finalWallet.request_count).toBe(4);

    const keyRowAfter = dbCtx.sqlite
      .prepare("SELECT used_micro FROM api_keys WHERE id = ?")
      .get(keyMeta.id) as { used_micro: number };
    expect(keyRowAfter.used_micro).toBe(totalExpectedCost);

    // GET /api/v1/gateway/usage MUST strip channel_id completely!
    const usageRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/usage`, {
        headers: { "X-RP-Auth": aliceToken },
      }),
      env,
    );
    expect(usageRes.status).toBe(200);
    const usageText = await usageRes.text();
    expect(usageText).not.toContain("channel_id");
    expect(usageText).not.toContain("channelId");
    expect(usageText).not.toContain("supplier-alpha");
    expect(usageText).not.toContain("alpha-secret.upstream.example");
    const usageData = JSON.parse(usageText) as { logs: Array<{ costMicro: number; endpoint: string }> };
    expect(usageData.logs).toHaveLength(4);
    expect(usageData.logs.map((l) => l.costMicro).reduce((a, b) => a + b, 0)).toBe(totalExpectedCost);
  });

  it("refunds 100% hold on upstream failures (zero charge), scrubs leaked upstream errors, and enforces balance/quota/model gates", async () => {
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    const bobToken = await seedMainSiteSession(kvCtx.kv, "bob");

    // Seed two channels
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "fail-ch-1",
          baseUrl: "https://fail1.secret-vendor.example/v1",
          protocol: "both",
          apiKey: "sk-fail-1",
          models: ["*"],
          priority: 1,
        }),
      }),
      env,
    );
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "fail-ch-2",
          baseUrl: "https://fail2.secret-vendor.example/v1",
          protocol: "both",
          apiKey: "sk-fail-2",
          models: ["*"],
          priority: 2,
        }),
      }),
      env,
    );

    // 1. Bob has ¥0 balance -> 402 insufficient_quota
    const bobKeyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
        method: "POST",
        headers: { "X-RP-Auth": bobToken, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Bob Key", unlimitedQuota: true }),
      }),
      env,
    );
    const { apiKey: bobKey } = (await bobKeyRes.json()) as { apiKey: string };
    const noBalanceRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bobKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [] }),
      }),
      env,
    );
    expect(noBalanceRes.status).toBe(402);
    expect(((await noBalanceRes.json()) as { error: { code: string } }).error.code).toBe("insufficient_quota");

    // 2. Credit alice ¥5, mint key restricted to deepseek-v4.1-flash with ¥0.01 quota
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/wallets/alice/credit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ amountCny: 5 }),
      }),
      env,
    );
    const aliceKeyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Restricted Key",
          unlimitedQuota: false,
          quotaLimitCny: 0.01,
          allowedModels: ["deepseek-v4.1-flash"],
        }),
      }),
      env,
    );
    const { apiKey: aliceKey, key: aliceKeyMeta } = (await aliceKeyRes.json()) as {
      apiKey: string;
      key: { id: number };
    };

    // 3. Disallowed model -> 404 model_not_found
    const disallowedRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${aliceKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5-5", messages: [] }),
      }),
      env,
    );
    expect(disallowedRes.status).toBe(404);

    // 4. All upstreams fail (429 + 503) -> 100% hold refunded, zero charge, zero upstream leak!
    fetchSpy
      .mockImplementationOnce(async () => new Response("rate limited on fail1.secret-vendor.example", { status: 429 }))
      .mockImplementationOnce(async () => new Response("down on fail2.secret-vendor.example", { status: 503 }));

    const allFailRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${aliceKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
      }),
      env,
    );
    expect(allFailRes.status).toBe(503);
    const allFailText = await allFailRes.text();
    expect(allFailText).not.toContain("fail1.secret-vendor.example");
    expect(allFailText).not.toContain("fail2.secret-vendor.example");
    expect(allFailText).not.toContain("fail-ch-1");

    const walletAfterFail = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number };
    expect(walletAfterFail.balance_micro).toBe(5_000_000); // 100% hold refunded!
    expect(walletAfterFail.used_micro).toBe(0);

    const errLog = dbCtx.sqlite
      .prepare("SELECT cost_micro, http_status FROM api_usage_logs ORDER BY id DESC LIMIT 1")
      .get() as { cost_micro: number; http_status: number };
    expect(errLog.cost_micro).toBe(0);
    expect(errLog.http_status).toBe(503);

    // 5. Upstream client 400 -> no retry to channel 2, 100% hold refunded, upstream domain scrubbed
    fetchSpy.mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          error: { message: "Invalid temperature at https://fail1.secret-vendor.example/v1 by fail-ch-1" },
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    });
    const badReqRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${aliceKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [] }),
      }),
      env,
    );
    expect(badReqRes.status).toBe(400);
    const badReqText = await badReqRes.text();
    expect(badReqText).not.toContain("fail1.secret-vendor.example");
    expect(badReqText).not.toContain("fail-ch-1");
    const walletAfter400 = dbCtx.sqlite
      .prepare("SELECT balance_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number };
    expect(walletAfter400.balance_micro).toBe(5_000_000);

    // 6. Per-key quota exceeded -> 402 key_quota_exceeded
    dbCtx.sqlite
      .prepare("UPDATE api_keys SET used_micro = quota_limit_micro WHERE id = ?")
      .run(aliceKeyMeta.id);
    const keyQuotaRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${aliceKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [] }),
      }),
      env,
    );
    expect(keyQuotaRes.status).toBe(402);
    expect(((await keyQuotaRes.json()) as { error: { code: string } }).error.code).toBe("key_quota_exceeded");
  });

  it("supports admin model upsert/toggle and channel patch/delete", async () => {
    // Upsert a new Gemini model via admin API
    const upsertMdl = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/models`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "gemini-3-flash",
          displayName: "Gemini 3 Flash",
          family: "Gemini",
          protocols: ["chat"],
          inputCnyPerM: 0.5,
          outputCnyPerM: 2.0,
          cacheReadCnyPerM: 0.05,
          contextWindow: 1000000,
          enabled: true,
          sortOrder: 40,
          description: "超长上下文多模态",
        }),
      }),
      env,
    );
    expect(upsertMdl.status).toBe(200);

    // Disable it -> disappears from public catalog, still visible in admin models list
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/models`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: "gemini-3-flash", enabled: false }),
      }),
      env,
    );
    const pubCat = (await (
      await app.fetch(new Request(`${SITE_ORIGIN}/api/v1/gateway/catalog`), env)
    ).json()) as { models: Array<{ id: string }> };
    expect(pubCat.models.some((m) => m.id === "gemini-3-flash")).toBe(false);

    const adminMdls = (await (
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/models`, {
          headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
        }),
        env,
      )
    ).json()) as { models: Array<{ id: string; enabled: boolean }> };
    expect(adminMdls.models.find((m) => m.id === "gemini-3-flash")?.enabled).toBe(false);

    // Channel create -> patch -> delete
    const chCreate = (await (
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
          method: "POST",
          headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "temp-channel",
            baseUrl: "https://temp.supplier.example/v1",
            protocol: "openai",
            apiKey: "env:AGENTIED_SANDBOX_KEY",
            models: ["deepseek-v4.1-flash"],
          }),
        }),
        env,
      )
    ).json()) as { channel: { id: number } };

    const chPatch = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels/${chCreate.channel.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "paused", priority: 99, weight: 50 }),
      }),
      env,
    );
    expect(chPatch.status).toBe(200);
    const patched = (await chPatch.json()) as { channel: { status: string; priority: number; weight: number } };
    expect(patched.channel).toMatchObject({ status: "paused", priority: 99, weight: 50 });

    const chDel = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels/${chCreate.channel.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(chDel.status).toBe(200);
  });

  it("handles CORS preflight, 3-channel failover with network errors, cooldown deprioritization, split-chunk SSE with waitUntil, bare-origin Anthropic URL, and cross-site redeem block", async () => {
    // 1. Open CORS preflight on /v1/chat/completions
    const optRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://any-external-app.example",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Authorization, x-api-key, anthropic-version, Content-Type",
        },
      }),
      env,
    );
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(optRes.headers.get("access-control-allow-headers")).toContain("anthropic-version");

    // 2. Cross-site POST /api/v1/gateway/redeem rejected with 403
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    const csrfRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/redeem`, {
        method: "POST",
        headers: {
          "X-RP-Auth": aliceToken,
          "Content-Type": "application/json",
          Origin: "https://evil-attacker.example",
          "Sec-Fetch-Site": "cross-site",
        },
        body: JSON.stringify({ code: "RP-AAAA-BBBB-CCCC" }),
      }),
      env,
    );
    expect(csrfRes.status).toBe(403);

    // 3. Seed balance + key + 3 channels (Ch1 network fail -> Ch2 429 -> Ch3 bare-origin 200)
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/wallets/alice/credit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ amountCny: 20 }),
      }),
      env,
    );
    const keyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Failover 3x Key" }),
      }),
      env,
    );
    const { apiKey } = (await keyRes.json()) as { apiKey: string };

    for (const ch of [
      { name: "ch-1", baseUrl: "https://ch1.vendor.example/v1", priority: 1 },
      { name: "ch-2", baseUrl: "https://ch2.vendor.example/v1", priority: 2 },
      { name: "ch-3-bare", baseUrl: "https://ch3.vendor.example", priority: 3 },
    ]) {
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
          method: "POST",
          headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            ...ch,
            protocol: "both",
            apiKey: `sk-${ch.name}-secret`,
            models: ["*"],
          }),
        }),
        env,
      );
    }

    // Put ch-1 into cooldown (3 consecutive failures right now) -> should try ch-2 first, then ch-3, then ch-1!
    dbCtx.sqlite
      .prepare("UPDATE api_upstream_channels SET consecutive_failures = 3, last_error_at = datetime('now') WHERE name = 'ch-1'")
      .run();

    const calledUrls: string[] = [];
    fetchSpy
      .mockImplementationOnce(async (input: RequestInfo | URL) => {
        calledUrls.push(String(input));
        throw new TypeError("fetch failed");
      })
      .mockImplementationOnce(async (input: RequestInfo | URL) => {
        calledUrls.push(String(input));
        // Split SSE usage line right across two chunks to test cross-chunk line buffering!
        const fullLine =
          'data: {"type":"message_start","message":{"usage":{"input_tokens":500,"cache_read_input_tokens":1000,"output_tokens":1}}}\n\n' +
          'data: {"type":"message_delta","usage":{"output_tokens":200}}\n\n';
        const mid = Math.floor(fullLine.length / 2);
        return new Response(sseStreamFromChunks([fullLine.slice(0, mid), fullLine.slice(mid)]), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      });

    const waitUntilTasks: Promise<unknown>[] = [];
    const execCtx = {
      waitUntil(p: Promise<unknown>) {
        waitUntilTasks.push(p);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const res = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "Content-Type": "application/json",
          "User-Agent": "anthropic-typescript/0.39.0",
        },
        body: JSON.stringify({
          model: "claude-haiku-5-5",
          stream: true,
          max_tokens: 256,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env,
      execCtx,
    );
    expect(res.status).toBe(200);
    await res.text();
    await Promise.all(waitUntilTasks);
    expect(waitUntilTasks.length).toBeGreaterThanOrEqual(1);

    // Cooldown deprioritized ch-1, so ch-2 ran first (network error), then ch-3-bare ran at /v1/messages!
    expect(calledUrls).toEqual([
      "https://ch2.vendor.example/v1/messages",
      "https://ch3.vendor.example/v1/messages",
    ]);

    // claude-haiku-5-5: in=1.1, out=5.5, cache=0.11
    // uncached = 500 * 1.1 (550) + cached = 1000 * 0.11 (110) + out = 200 * 5.5 (1100) = 1760 micro_cny!
    const w = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number };
    expect(w.used_micro).toBe(1760);
    expect(w.balance_micro).toBe(20_000_000 - 1760);
  });

  it("P0: reverts redemption code to active if wallet credit batch fails (zero paid-code burn)", async () => {
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    const mintRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/codes`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ count: 1, amountCny: 15, batchNote: "fault-test" }),
      }),
      env,
    );
    const code = ((await mintRes.json()) as { codes: string[] }).codes[0]!;

    // Inject fault on db.batch during redemption
    const origBatch = dbCtx.db.batch.bind(dbCtx.db);
    let failOnce = true;
    const faultyDb = Object.assign(Object.create(Object.getPrototypeOf(dbCtx.db)), dbCtx.db, {
      async batch(stmts: D1PreparedStatement[]) {
        if (failOnce) {
          failOnce = false;
          throw new Error("D1_ERROR: simulated wallet batch failure");
        }
        return origBatch(stmts);
      },
    }) as D1Database;
    const faultyEnv = makeEnv(faultyDb, kvCtx.kv);

    const failedRedeem = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/redeem`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      }),
      faultyEnv,
    );
    expect(failedRedeem.status).toBe(503);

    // Code MUST still be active & unredeemed, wallet still 0!
    const codeHash = await sha256Hex(code);
    const rowAfterFault = dbCtx.sqlite
      .prepare("SELECT status, redeemed_by, redeemed_at FROM api_redemption_codes WHERE code_hash = ?")
      .get(codeHash) as { status: string; redeemed_by: string | null; redeemed_at: string | null };
    expect(rowAfterFault).toEqual({ status: "active", redeemed_by: null, redeemed_at: null });

    const walletAfterFault = dbCtx.sqlite
      .prepare("SELECT balance_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number };
    expect(walletAfterFault.balance_micro).toBe(0);

    // Retry succeeds and credits exact ¥15!
    const retryRedeem = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/redeem`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      }),
      faultyEnv,
    );
    expect(retryRedeem.status).toBe(200);
    const retryBody = (await retryRedeem.json()) as { creditedCny: number; balanceCny: number };
    expect(retryBody.creditedCny).toBe(15);
    expect(retryBody.balanceCny).toBe(15);
  });

  it("P1: guarantees settleUsageAtomically idempotency (success + error) and clamps actualDebit honestly when cost exceeds wallet", async () => {
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/wallets/alice/credit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ amountMicro: 50_000 }),
      }),
      env,
    );
    const keyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Idem Key", unlimitedQuota: true }),
      }),
      env,
    );
    const { key } = (await keyRes.json()) as { key: { id: number } };

    // 1. Success settlement called TWICE with same requestId -> debits ONCE
    const h1 = await holdBalanceAndKeyQuotaAtomically(dbCtx.db, "alice", key.id, MIN_HOLD_MICRO);
    expect(h1.ok).toBe(true);
    const settleInput = {
      requestId: "req_rp_idem_success_1",
      username: "alice",
      keyId: key.id,
      modelId: "deepseek-v4.1-flash",
      endpoint: "/chat/completions",
      channelId: 1,
      holdMicro: MIN_HOLD_MICRO,
      costMicro: 12_000,
      promptTokens: 1000,
      completionTokens: 200,
      cachedTokens: 0,
      latencyMs: 50,
      httpStatus: 200,
      errorCode: null,
    };
    await settleUsageAtomically(dbCtx.db, settleInput);
    await settleUsageAtomically(dbCtx.db, settleInput); // Duplicate call -> strict no-op!

    const w1 = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro, request_count FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number; request_count: number };
    expect(w1).toEqual({ balance_micro: 38_000, used_micro: 12_000, request_count: 1 });
    const k1 = dbCtx.sqlite
      .prepare("SELECT used_micro FROM api_keys WHERE id = ?")
      .get(key.id) as { used_micro: number };
    expect(k1.used_micro).toBe(12_000);

    // 2. Error settlement called TWICE with same requestId -> refunds hold ONCE (no double-refund!)
    const h2 = await holdBalanceAndKeyQuotaAtomically(dbCtx.db, "alice", key.id, MIN_HOLD_MICRO);
    expect(h2.ok).toBe(true);
    const errSettleInput = {
      requestId: "req_rp_idem_error_1",
      username: "alice",
      keyId: key.id,
      modelId: "deepseek-v4.1-flash",
      endpoint: "/chat/completions",
      channelId: 1,
      holdMicro: MIN_HOLD_MICRO,
      costMicro: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      latencyMs: 20,
      httpStatus: 503,
      errorCode: "service_unavailable",
    };
    await settleUsageAtomically(dbCtx.db, errSettleInput);
    await settleUsageAtomically(dbCtx.db, errSettleInput); // Duplicate call -> strict no-op!

    const w2 = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number };
    expect(w2).toEqual({ balance_micro: 38_000, used_micro: 12_000 });
    const k2 = dbCtx.sqlite
      .prepare("SELECT used_micro FROM api_keys WHERE id = ?")
      .get(key.id) as { used_micro: number };
    expect(k2.used_micro).toBe(12_000);

    // 3. Cost exceeds remaining balance (cost=100_000 > balance 38_000) -> clamped honestly to 38_000!
    const h3 = await holdBalanceAndKeyQuotaAtomically(dbCtx.db, "alice", key.id, MIN_HOLD_MICRO);
    expect(h3.ok).toBe(true);
    await settleUsageAtomically(dbCtx.db, {
      ...settleInput,
      requestId: "req_rp_clamp_1",
      costMicro: 100_000,
    });
    const w3 = dbCtx.sqlite
      .prepare("SELECT balance_micro, used_micro FROM api_wallets WHERE username = 'alice'")
      .get() as { balance_micro: number; used_micro: number };
    expect(w3).toEqual({ balance_micro: 0, used_micro: 50_000 });
    const clampLog = dbCtx.sqlite
      .prepare("SELECT cost_micro FROM api_usage_logs WHERE request_id = 'req_rp_clamp_1'")
      .get() as { cost_micro: number };
    expect(clampLog.cost_micro).toBe(38_000);
    const clampLedger = dbCtx.sqlite
      .prepare("SELECT delta_micro, balance_after_micro FROM api_wallet_ledger WHERE ref_id = 'req_rp_clamp_1'")
      .get() as { delta_micro: number; balance_after_micro: number };
    expect(clampLedger).toEqual({ delta_micro: -38_000, balance_after_micro: 0 });
  });

  it("P1: enforces atomic per-key quota hold under concurrency (zero quota bypass)", async () => {
    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/wallets/alice/credit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ amountCny: 10 }),
      }),
      env,
    );
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "conc-ch",
          baseUrl: "https://conc.vendor.example/v1",
          protocol: "openai",
          apiKey: "sk-conc-secret",
          models: ["deepseek-v4.1-flash"],
        }),
      }),
      env,
    );
    const keyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Tight Quota Key", unlimitedQuota: false, quotaLimitCny: 0.01 }),
      }),
      env,
    );
    const { apiKey, key } = (await keyRes.json()) as { apiKey: string; key: { id: number } };

    // Leave only 1,000 micro_cny (exactly 1 MIN_HOLD_MICRO) of key quota remaining
    dbCtx.sqlite.prepare("UPDATE api_keys SET used_micro = 9000 WHERE id = ?").run(key.id);

    fetchSpy.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return new Response(
        JSON.stringify({
          id: "cmpl-conc",
          choices: [{ message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 1000, completion_tokens: 100 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    // Fire 5 parallel requests simultaneously -> EXACTLY 1 allowed, 4 blocked with 402 key_quota_exceeded!
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.fetch(
          new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
          }),
          env,
        ),
      ),
    );
    const codes = responses.map((r) => r.status);
    expect(codes.filter((c) => c === 200)).toHaveLength(1);
    expect(codes.filter((c) => c === 402)).toHaveLength(4);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("P1: refunds hold on non-streaming .text() throw, fails over on upstream 401/402/403, logs mid-stream error & client cancel, and scrubs secret key/alias + supports GATEWAY_ENCRYPTION_SECRET", async () => {
    // P2: GATEWAY_ENCRYPTION_SECRET takes precedence over SHIELD_SECRET
    const customEncEnv = makeEnv(dbCtx.db, kvCtx.kv, {
      GATEWAY_ENCRYPTION_SECRET: "dedicated-gateway-aes-secret-2026",
    });
    const cipher = await encryptUpstreamApiKey("opaque-vendor-token-8888", customEncEnv);
    expect(await decryptUpstreamApiKey(cipher, customEncEnv)).toBe("opaque-vendor-token-8888");
    // Cannot decrypt with different secret
    await expect(decryptUpstreamApiKey(cipher, env)).rejects.toThrow();

    const aliceToken = await seedMainSiteSession(kvCtx.kv, "alice");
    await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/wallets/alice/credit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ amountCny: 10 }),
      }),
      env,
    );
    const keyRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/v1/gateway/keys`, {
        method: "POST",
        headers: { "X-RP-Auth": aliceToken, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Resilience Key", unlimitedQuota: true }),
      }),
      env,
    );
    const { apiKey, key } = (await keyRes.json()) as { apiKey: string; key: { id: number } };

    for (const ch of [
      {
        name: "sup-1",
        baseUrl: "https://sup1.vendor.example/v1",
        apiKey: "opaque_raw_secret_key_777",
        modelMapping: { "deepseek-v4.1-flash": "internal-ds-secret-alias" },
        priority: 1,
      },
      { name: "sup-2", baseUrl: "https://sup2.vendor.example/v1", apiKey: "sk-sup2-key", priority: 2 },
      { name: "sup-3", baseUrl: "https://sup3.vendor.example/v1", apiKey: "sk-sup3-key", priority: 3 },
    ]) {
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/v1/admin/gateway/channels`, {
          method: "POST",
          headers: { Authorization: `Bearer ${ADMIN_SECRET}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ...ch, protocol: "both", models: ["*"] }),
        }),
        env,
      );
    }

    // 1. Upstream 401 -> 402 -> 200 seamless failover!
    fetchSpy
      .mockImplementationOnce(async () => new Response("bad key", { status: 401 }))
      .mockImplementationOnce(async () => new Response("supplier out of balance", { status: 402 }))
      .mockImplementationOnce(
        async () =>
          new Response(
            JSON.stringify({
              id: "cmpl-401-402-ok",
              choices: [{ message: { role: "assistant", content: "recovered" } }],
              usage: { prompt_tokens: 1000, completion_tokens: 100 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      );
    const failoverAuthRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
      }),
      env,
    );
    expect(failoverAuthRes.status).toBe(200);
    expect(await failoverAuthRes.text()).toContain("recovered");

    const balBeforeFaults = (
      dbCtx.sqlite.prepare("SELECT balance_micro FROM api_wallets WHERE username = 'alice'").get() as {
        balance_micro: number;
      }
    ).balance_micro;
    const keyUsedBeforeFaults = (
      dbCtx.sqlite.prepare("SELECT used_micro FROM api_keys WHERE id = ?").get(key.id) as { used_micro: number }
    ).used_micro;

    // 2. All channels return 403/402/401 -> returns 503 service_unavailable (NEVER 400/401/402) + 100% hold refund!
    fetchSpy
      .mockImplementationOnce(async () => new Response("forbidden", { status: 403 }))
      .mockImplementationOnce(async () => new Response("payment required", { status: 402 }))
      .mockImplementationOnce(async () => new Response("unauthorized", { status: 401 }));
    const allAuthFail = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [] }),
      }),
      env,
    );
    expect(allAuthFail.status).toBe(503);
    expect(((await allAuthFail.json()) as { error: { code: string } }).error.code).toBe("service_unavailable");
    expect(
      (dbCtx.sqlite.prepare("SELECT balance_micro FROM api_wallets WHERE username = 'alice'").get() as { balance_micro: number }).balance_micro,
    ).toBe(balBeforeFaults);
    expect(
      (dbCtx.sqlite.prepare("SELECT used_micro FROM api_keys WHERE id = ?").get(key.id) as { used_micro: number }).used_micro,
    ).toBe(keyUsedBeforeFaults);

    // Reset failures on sup-1 so it is selected first
    dbCtx.sqlite.prepare("UPDATE api_upstream_channels SET consecutive_failures = 0, last_error_at = NULL").run();

    // 3. P2: Client 400 error scrubs exact opaque upstreamApiKey AND mapped upstream model alias!
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message: "Model internal-ds-secret-alias failed with key opaque_raw_secret_key_777 on sup1.vendor.example",
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        ),
    );
    const scrubRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [] }),
      }),
      env,
    );
    expect(scrubRes.status).toBe(400);
    const scrubText = await scrubRes.text();
    expect(scrubText).not.toContain("opaque_raw_secret_key_777");
    expect(scrubText).not.toContain("internal-ds-secret-alias");
    expect(scrubText).not.toContain("sup1.vendor.example");

    // 4. Non-streaming .text() throws mid-body -> 502 upstream_body_error + 100% hold refunded on BOTH wallet & key!
    fetchSpy.mockImplementationOnce(async () => {
      const brokenBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"partial":'));
          controller.error(new Error("ECONNRESET mid-body"));
        },
      });
      return new Response(brokenBody, { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const brokenTextRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [] }),
      }),
      env,
    );
    expect(brokenTextRes.status).toBe(502);
    expect(((await brokenTextRes.json()) as { error: { code: string } }).error.code).toBe("upstream_body_error");
    expect(
      (dbCtx.sqlite.prepare("SELECT balance_micro FROM api_wallets WHERE username = 'alice'").get() as { balance_micro: number }).balance_micro,
    ).toBe(balBeforeFaults);
    expect(
      (dbCtx.sqlite.prepare("SELECT used_micro FROM api_keys WHERE id = ?").get(key.id) as { used_micro: number }).used_micro,
    ).toBe(keyUsedBeforeFaults);

    // 5. Mid-stream error -> logs 502 upstream_stream_error & refunds 100% hold on BOTH wallet & key!
    fetchSpy.mockImplementationOnce(async () => {
      let step = 0;
      const errStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (step === 0) {
            step++;
            controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
          } else {
            controller.error(new Error("upstream socket closed"));
          }
        },
      });
      return new Response(errStream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    });
    const streamErrRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [] }),
      }),
      env,
    );
    expect(streamErrRes.status).toBe(200);
    await expect(streamErrRes.text()).rejects.toThrow();

    const streamErrLog = dbCtx.sqlite
      .prepare("SELECT http_status, error_code, cost_micro FROM api_usage_logs ORDER BY id DESC LIMIT 1")
      .get() as { http_status: number; error_code: string; cost_micro: number };
    expect(streamErrLog).toEqual({ http_status: 502, error_code: "upstream_stream_error", cost_micro: 0 });
    expect(
      (dbCtx.sqlite.prepare("SELECT balance_micro FROM api_wallets WHERE username = 'alice'").get() as { balance_micro: number }).balance_micro,
    ).toBe(balBeforeFaults);
    expect(
      (dbCtx.sqlite.prepare("SELECT used_micro FROM api_keys WHERE id = ?").get(key.id) as { used_micro: number }).used_micro,
    ).toBe(keyUsedBeforeFaults);

    // 6. Client cancel() mid-stream -> logs 200 client_cancelled while billing accumulated partial tokens!
    fetchSpy.mockImplementationOnce(async () => {
      let idx = 0;
      const slowStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (idx === 0) {
            idx++;
            controller.enqueue(
              new TextEncoder().encode(
                'data: {"type":"message_start","message":{"usage":{"input_tokens":1000,"output_tokens":10}}}\n\n',
              ),
            );
          } else {
            // Keep open until client cancels
            controller.enqueue(new TextEncoder().encode('data: {"type":"content_block_delta","delta":{"text":"..."}}\n\n'));
          }
        },
      });
      return new Response(slowStream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    });
    const cancelRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "claude-haiku-5-5", stream: true, max_tokens: 128, messages: [] }),
      }),
      env,
    );
    expect(cancelRes.status).toBe(200);
    const reader = cancelRes.body!.getReader();
    await reader.read(); // Read first chunk with message_start usage (1000 in, 10 out)
    await reader.cancel("user stopped generation");

    // claude-haiku-5-5: 1000 * 1.1 (1100) + 10 * 5.5 (55) = 1155 micro_cny
    const cancelLog = dbCtx.sqlite
      .prepare("SELECT http_status, error_code, cost_micro, prompt_tokens, completion_tokens FROM api_usage_logs ORDER BY id DESC LIMIT 1")
      .get() as {
      http_status: number;
      error_code: string;
      cost_micro: number;
      prompt_tokens: number;
      completion_tokens: number;
    };
    expect(cancelLog).toEqual({
      http_status: 200,
      error_code: "client_cancelled",
      cost_micro: 1155,
      prompt_tokens: 1000,
      completion_tokens: 10,
    });
  });
});
