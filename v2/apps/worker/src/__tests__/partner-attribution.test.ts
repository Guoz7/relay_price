import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { getAdminGatewayEconomics } from "../lib/gateway-store.js";
import { normalizePartnerCode, parseUtcSqliteTimestamp } from "../lib/partner-token.js";
import { isScraperUserAgent, isSearchEngineBot, isSocialPreviewBot } from "../lib/shield.js";

const nodeRequire = createRequire(import.meta.url);
interface SqliteDb {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown;
    all: (...args: unknown[]) => unknown[];
    run: (...args: unknown[]) => { changes?: number | bigint; lastInsertRowid?: number | bigint };
  };
}
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDb;
};

function createSqliteD1(): { db: D1Database; raw: SqliteDb } {
  const raw = new DatabaseSync(":memory:");
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement => ({
    bind(...args: unknown[]) {
      return makeStmt(sql, args);
    },
    async first<T = Record<string, unknown>>(col?: string): Promise<T | null> {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...(params as any[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (col) return (row[col] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>() {
      const stmt = raw.prepare(sql);
      const results = stmt.all(...(params as any[])) as T[];
      return { success: true, results, meta: { duration: 0, changes: 0, last_row_id: 0 } } as any;
    },
    async run() {
      const stmt = raw.prepare(sql);
      const res = stmt.run(...(params as any[]));
      return {
        success: true,
        results: [],
        meta: {
          duration: 0,
          changes: Number(res.changes ?? 0),
          last_row_id: Number(res.lastInsertRowid ?? 0),
        },
      } as any;
    },
    async raw<T = unknown[]>() {
      const stmt = raw.prepare(sql);
      return stmt.all(...(params as any[])).map((r: any) => Object.values(r)) as T[];
    },
  } as unknown as D1PreparedStatement);

  const db = {
    prepare(sql: string) {
      return makeStmt(sql, []);
    },
    async batch(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out as any;
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;

  return { db, raw };
}

function applyAllMigrations(raw: SqliteDb) {
  const migDir = resolve(process.cwd(), "migrations");
  const files = readdirSync(migDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const prefixes = files.map((f) => f.slice(0, 4));
  expect(new Set(prefixes).size).toBe(prefixes.length);
  for (const f of files) {
    const sql = readFileSync(resolve(migDir, f), "utf8");
    raw.exec(sql);
  }
  return files;
}

function createMemoryKv(): KVNamespace {
  const map = new Map<string, string>();
  return {
    async get(key: string, opts?: unknown) {
      const val = map.get(key) ?? null;
      if (val === null) return null;
      const isJson = opts === "json" || (typeof opts === "object" && opts !== null && (opts as { type?: string }).type === "json");
      return isJson ? JSON.parse(val) : val;
    },
    async put(key: string, value: string) {
      map.set(key, value);
    },
    async delete(key: string) {
      map.delete(key);
    },
    async list() {
      return { keys: Array.from(map.keys()).map((name) => ({ name })), list_complete: true, cacheStatus: null };
    },
  } as unknown as KVNamespace;
}

function createTestEnv(db: D1Database, kv: KVNamespace): Env {
  return {
    DB: db,
    AUTH_KV: kv,
    INGEST_SECRET: "test-admin-secret-2026",
    SHIELD_SECRET: "test-shield-secret-2026",
    SITE_ORIGIN: "https://agentied.work",
    ASSETS: {
      async fetch() {
        return new Response(
          '<!doctype html><html><head><title>App</title><meta name="description" content="desc" /></head><body><div id="root"></div></body></html>',
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      },
    } as any,
  } as unknown as Env;
}

describe("X 20K KOL launch readiness & technical review hardening", () => {
  it("runs all migrations 0001..0023 cleanly twice with zero duplicate prefixes", () => {
    const { raw } = createSqliteD1();
    const files1 = applyAllMigrations(raw);
    expect(files1).toContain("0020_sync_model_output_refs.sql");
    expect(files1).toContain("0021_agentied_top_catalog_sync.sql");
    expect(files1).toContain("0022_full_market_catalog_and_recruitment.sql");
    expect(files1).toContain("0023_partner_attribution.sql");
    expect(() => applyAllMigrations(raw)).not.toThrow();
  });

  it("normalizes multi-format invite codes/URLs, blocks reserved words, and validates UTC timestamps", () => {
    expect(normalizePartnerCode("X20K")).toBe("x20k");
    expect(normalizePartnerCode("https://agentied.work/api?invite=X20K")).toBe("x20k");
    expect(normalizePartnerCode("https://agentied.work/api?aff=kol_01")).toBe("kol_01");
    expect(normalizePartnerCode("https://agentied.work/api?ref=nav")).toBeNull();
    expect(normalizePartnerCode("nav")).toBeNull();

    expect(parseUtcSqliteTimestamp("2027-06-30T00:00:00Z")).toEqual({ ok: true, value: "2027-06-30 00:00:00" });
    expect(parseUtcSqliteTimestamp("2027-06-30")).toEqual({ ok: true, value: "2027-06-30 23:59:59" });
    expect(parseUtcSqliteTimestamp("not-a-date").ok).toBe(false);
  });

  it("excludes NULL-cost orders from gross margin AND subtracts released-order purchase loss", async () => {
    const { db, raw } = createSqliteD1();
    applyAllMigrations(raw);

    raw.exec(`
      INSERT INTO gw_orders (
        request_id, username, key_id, model_id, endpoint, is_free_trial,
        hold_micro, state, channel_id, charge_micro, purchase_micro, gross_margin_micro,
        expires_at, created_at, settled_at
      ) VALUES
        ('req-priced-1', 'u1@example.com', 1, 'deepseek-v4.1-flash', '/v1/chat/completions', 0,
         1000, 'settled', 1, 1000, 400, 600, datetime('now', '+1 hour'), datetime('now'), datetime('now')),
        ('req-unpriced-2', 'u1@example.com', 1, 'claude-opus-5-5', '/v1/messages', 0,
         5000, 'settled', 1, 5000, NULL, NULL, datetime('now', '+1 hour'), datetime('now'), datetime('now')),
        ('req-released-loss-3', 'u1@example.com', 1, 'gpt-6.3-astra', '/v1/responses', 0,
         1000, 'released', 1, 0, 150, -150, datetime('now', '+1 hour'), datetime('now'), datetime('now'));
    `);

    const econ = await getAdminGatewayEconomics(db);
    expect(econ.window24h.revenueMicro).toBe(6000);
    expect(econ.window24h.purchaseCostMicro).toBe(550);
    // 600 - 150 = 450 (unpriced 5000 NOT counted as margin!)
    expect(econ.window24h.grossMarginMicro).toBe(450);
    expect(econ.window24h.unpricedRevenueMicro).toBe(5000);
  });

  it("enforces isolated /admin/gateway/partners, HMAC landingToken, tombstone on delete, and Beijing-month cost-verified statement", async () => {
    const { db, raw } = createSqliteD1();
    applyAllMigrations(raw);
    const kv = createMemoryKv();
    const env = createTestEnv(db, kv);

    // 1. Invalid expiresAt rejected with 400
    const badExpRes = await app.request(
      "https://agentied.work/api/v1/admin/gateway/partners",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-admin-secret-2026" },
        body: JSON.stringify({ code: "x20k", displayName: "X 2W", expiresAt: "2027/01/01" }),
      },
      env,
    );
    expect(badExpRes.status).toBe(400);

    // 2. Create partner under isolated /admin/gateway/partners namespace
    const createRes = await app.request(
      "https://agentied.work/api/v1/admin/gateway/partners",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-admin-secret-2026" },
        body: JSON.stringify({
          code: "x20k",
          displayName: "X 2W 测试博主",
          channelType: "x_twitter",
          attributionWindowDays: 180,
          expiresAt: "2028-01-01T00:00:00Z",
        }),
      },
      env,
    );
    expect(createRes.status).toBe(200);
    const createJson = (await createRes.json()) as any;
    expect(createJson.partner.landingUrl).toBe("/api?partner=x20k");
    expect(createJson.partner.inviteUrl).toBe("/api?invite=x20k");
    expect(createJson.partner.expiresAt).toBe("2028-01-01 00:00:00");

    // List endpoint returns it
    const listRes = await app.request(
      "https://agentied.work/api/v1/admin/gateway/partners",
      { headers: { Authorization: "Bearer test-admin-secret-2026" } },
      env,
    );
    expect(listRes.status).toBe(200);
    expect(((await listRes.json()) as any).partners).toHaveLength(1);

    // 3. Public lookup blocks scrapers (403) and returns HMAC landingToken for browsers (no expiresAt leaked)
    const scraperRes = await app.request(
      "https://agentied.work/api/v1/gateway/partner/x20k",
      { headers: { "User-Agent": "python-requests/2.31" } },
      env,
    );
    expect(scraperRes.status).toBe(403);

    const pubRes = await app.request(
      "https://agentied.work/api/v1/gateway/partner/x20k",
      { headers: { "cf-connecting-ip": "1.2.3.4" } },
      env,
    );
    expect(pubRes.status).toBe(200);
    const pubJson = (await pubRes.json()) as any;
    expect(pubJson.valid).toBe(true);
    expect(pubJson.partner.expiresAt).toBeUndefined();
    const landingToken = pubJson.partner.landingToken as string;
    expect(landingToken).toMatch(/^pl1\./);

    // 4. Reject spoofed registration without HMAC landingToken
    const spoofRes = await app.request(
      "https://agentied.work/api/v1/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "1.2.3.4" },
        body: JSON.stringify({
          username: "spoof@gmail.com",
          displayName: "Spoof",
          authProof: "a".repeat(64),
          vaultSalt: "b".repeat(32),
          partnerCode: "x20k",
          partnerConfirmed: true,
          partnerSourcePath: "/api",
          partnerLandingToken: "pl1.9999999999.deadbeef",
        }),
      },
      env,
    );
    expect(spoofRes.status).toBe(200);
    expect(((await spoofRes.json()) as any).partnerBound).toBeNull();

    // 5. Reject binding from `/` even with valid token
    const homeRes = await app.request(
      "https://agentied.work/api/v1/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "1.2.3.4" },
        body: JSON.stringify({
          username: "home@gmail.com",
          displayName: "Home",
          authProof: "a".repeat(64),
          vaultSalt: "b".repeat(32),
          partnerCode: "x20k",
          partnerConfirmed: true,
          partnerSourcePath: "/",
          partnerLandingToken: landingToken,
        }),
      },
      env,
    );
    expect(homeRes.status).toBe(200);
    expect(((await homeRes.json()) as any).partnerBound).toBeNull();

    // 6. Valid manual_code registration binds cleanly
    const okRes = await app.request(
      "https://agentied.work/api/v1/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "1.2.3.4" },
        body: JSON.stringify({
          username: "xbuyer@gmail.com",
          displayName: "XBuyer",
          authProof: "a".repeat(64),
          vaultSalt: "b".repeat(32),
          partnerCode: "x20k",
          partnerConfirmed: true,
          partnerSourcePath: "/api",
          partnerLandingToken: landingToken,
          partnerEntryMode: "manual_code",
        }),
      },
      env,
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as any;
    expect(okJson.partnerBound).toBe("x20k");

    // 7. Seed priced + unpriced + Fable + free trial + admin_credit and check monthly statement
    raw.exec(`
      INSERT INTO gw_orders (
        request_id, username, key_id, model_id, endpoint, is_free_trial,
        hold_micro, state, channel_id, charge_micro, purchase_micro, gross_margin_micro,
        expires_at, created_at, settled_at
      ) VALUES
        ('ord-ds', 'xbuyer@gmail.com', 1, 'deepseek-v4.1-flash', '/v1/chat/completions', 0,
         100000000, 'settled', 1, 100000000, 45000000, 55000000, datetime('now', '+1 hour'), datetime('now'), datetime('now')),
        ('ord-gpt-unpriced', 'xbuyer@gmail.com', 1, 'gpt-6.3-astra', '/v1/responses', 0,
         100000000, 'settled', 1, 100000000, NULL, NULL, datetime('now', '+1 hour'), datetime('now'), datetime('now')),
        ('ord-fable', 'xbuyer@gmail.com', 1, 'claude-fable-5-2', '/v1/messages', 0,
         100000000, 'settled', 1, 100000000, 100000000, 0, datetime('now', '+1 hour'), datetime('now'), datetime('now')),
        ('ord-free', 'xbuyer@gmail.com', 1, 'deepseek-v4.1-flash', '/v1/chat/completions', 1,
         0, 'settled', 1, 50000000, 20000000, -20000000, datetime('now', '+1 hour'), datetime('now'), datetime('now'));
      INSERT INTO api_wallet_ledger (username, kind, delta_micro, balance_after_micro, ref_id, note, created_at)
      VALUES ('xbuyer@gmail.com', 'admin_credit', 20000000, 20000000, 'gift-1', 'promo gift', datetime('now'));
    `);

    // Invalid month returns 400 (never silent 0!)
    const badMonthRes = await app.request(
      "https://agentied.work/api/v1/admin/gateway/partners/x20k/statement?month=2026-13",
      { headers: { Authorization: "Bearer test-admin-secret-2026" } },
      env,
    );
    expect(badMonthRes.status).toBe(400);

    const stmtRes = await app.request(
      "https://agentied.work/api/v1/admin/gateway/partners/x20k/statement",
      { headers: { Authorization: "Bearer test-admin-secret-2026" } },
      env,
    );
    expect(stmtRes.status).toBe(200);
    const stmtJson = (await stmtRes.json()) as any;
    expect(stmtJson.timezone).toBe("Asia/Shanghai");
    expect(stmtJson.partner.totalBoundUsers).toBe(1);
    expect(stmtJson.partner.newBoundUsersInMonth).toBe(1);
    expect(stmtJson.summary.paidRevenueCny).toBe(300);
    // Only cost-verified DeepSeek (100 * 10% = ¥10) is payable; unpriced GPT (100 * 5% = ¥5) is held in pendingCostAudit;
    // tierEstimatedCommissionCny shows the full static-tier estimate (¥15) for manual cost-audit reconciliation.
    expect(stmtJson.summary.payableCommissionCny).toBe(10);
    expect(stmtJson.summary.pendingCostAuditCommissionCny).toBe(5);
    expect(stmtJson.summary.tierEstimatedCommissionCny).toBe(15);
    expect(stmtJson.deductionAudit.adminCreditCny).toBe(20);

    // 7b. Admin can inspect and update per-model commission tiers directly (preventing margin inversion on low-price models)
    const tiersRes = await app.request(
      "https://agentied.work/api/v1/admin/gateway/partner-tiers",
      { headers: { Authorization: "Bearer test-admin-secret-2026" } },
      env,
    );
    expect(tiersRes.status).toBe(200);
    const tiersJson = (await tiersRes.json()) as any;
    expect(tiersJson.tiers.some((t: any) => t.modelId === "deepseek-v4.1-flash" && t.commissionBps === 1000)).toBe(true);

    const badTierRes = await app.request(
      "https://agentied.work/api/v1/admin/gateway/partner-tiers/gpt-6.3-astra",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-admin-secret-2026" },
        body: JSON.stringify({ tier: "mid", commissionBps: 5000 }),
      },
      env,
    );
    expect(badTierRes.status).toBe(400);

    const putTierRes = await app.request(
      "https://agentied.work/api/v1/admin/gateway/partner-tiers/gpt-6.3-astra",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-admin-secret-2026" },
        body: JSON.stringify({ tier: "thin", commissionBps: 200, note: "low price safeguard" }),
      },
      env,
    );
    expect(putTierRes.status).toBe(200);

    // 8. Deleting account tombstones attribution (preserving pre-revocation legitimate orders, blocking post-revocation & re-farming)
    // Backdate the existing orders slightly so they clearly occurred BEFORE revocation timestamp
    raw.exec(`
      UPDATE gw_orders SET created_at = datetime('now', '-5 minutes'), settled_at = datetime('now', '-5 minutes')
      WHERE username = 'xbuyer@gmail.com';
      UPDATE gw_partner_attributions SET bound_at = datetime('now', '-10 minutes')
      WHERE username = 'xbuyer@gmail.com';
    `);
    const delRes = await app.request(
      "https://agentied.work/api/v1/auth/account",
      {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${okJson.token}`,
        },
        body: JSON.stringify({ authProof: "a".repeat(64) }),
      },
      env,
    );
    expect(delRes.status).toBe(200);

    // Insert a post-revocation order (e.g. +5 minutes) — must NOT count, while pre-revocation orders MUST remain preserved!
    raw.exec(`
      INSERT INTO gw_orders (
        request_id, username, key_id, model_id, endpoint, is_free_trial,
        hold_micro, state, channel_id, charge_micro, purchase_micro, gross_margin_micro,
        expires_at, created_at, settled_at
      ) VALUES (
        'ord-after-revoke', 'xbuyer@gmail.com', 1, 'deepseek-v4.1-flash', '/v1/chat/completions', 0,
        100000000, 'settled', 1, 100000000, 45000000, 55000000, datetime('now', '+2 hours'),
        datetime('now', '+5 minutes'), datetime('now', '+5 minutes')
      );
    `);
    const postDelStmt = await app.request(
      "https://agentied.work/api/v1/admin/gateway/partners/x20k/statement",
      { headers: { Authorization: "Bearer test-admin-secret-2026" } },
      env,
    );
    expect(postDelStmt.status).toBe(200);
    const postDelJson = (await postDelStmt.json()) as any;
    expect(postDelJson.partner.totalBoundUsers).toBe(0);
    // Pre-revocation DeepSeek (¥100 * 10% = ¥10) + updated GPT tier (¥100 * 2% = ¥2) are preserved; post-revocation order excluded!
    expect(postDelJson.summary.paidRevenueCny).toBe(300);
    expect(postDelJson.summary.payableCommissionCny).toBe(10);
    expect(postDelJson.summary.pendingCostAuditCommissionCny).toBe(2);

    // Re-registering with Gmail dot-alias cannot re-farm partner binding
    const reFarmRes = await app.request(
      "https://agentied.work/api/v1/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "1.2.3.4" },
        body: JSON.stringify({
          username: "x.buyer@gmail.com",
          displayName: "XBuyerAgain",
          authProof: "a".repeat(64),
          vaultSalt: "b".repeat(32),
          partnerCode: "x20k",
          partnerConfirmed: true,
          partnerSourcePath: "/api",
          partnerLandingToken: landingToken,
        }),
      },
      env,
    );
    expect(reFarmRes.status).toBe(200);
    expect(((await reFarmRes.json()) as any).partnerBound).toBeNull();
  });

  it("separates social preview bots from search bots, blocks spoofed scraper UAs, and serves /partner 200", async () => {
    expect(isSocialPreviewBot("Twitterbot/1.0")).toBe(true);
    expect(isSearchEngineBot("Twitterbot/1.0")).toBe(false);
    expect(isScraperUserAgent("python-requests/2.31 Twitterbot/1.0")).toBe(true);

    const { db, raw } = createSqliteD1();
    applyAllMigrations(raw);
    const env = createTestEnv(db, createMemoryKv());

    const res = await app.request(
      "https://agentied.work/partner",
      { headers: { "User-Agent": "Twitterbot/1.0" } },
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("public");
    expect(res.headers.get("X-Robots-Tag")).toBeNull();
    const html = await res.text();
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain("自营 API 合伙人计划");
  });
});
