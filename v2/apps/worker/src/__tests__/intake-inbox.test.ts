import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../env.js";
import {
  backfillLegacyKvToIntake,
  createInquiryIntakeItem,
  deliverOutboxItem,
  getInboxItemDetail,
  listInboxItems,
} from "../lib/intake.js";
import { INQUIRIES_KV_KEY, INQUIRY_ITEM_PREFIX, type BusinessInquiryRecord } from "../lib/price-shield.js";
import { inboxRoutes } from "../routes/inbox.js";
import { merchantRoutes } from "../routes/merchant.js";
import { dispatchIntakeSummaryWebhook } from "../routes/vault-alerts.js";

const MIGRATION_SQL = readFileSync(
  new URL("../../migrations/0013_intake_inbox.sql", import.meta.url),
  "utf8",
);

const ORIGIN = "https://agentied.work";
const ADMIN_SECRET = "test-admin-secret-intake-2026";

interface SqliteStatementLike {
  all: (...params: unknown[]) => unknown[];
  get: (...params: unknown[]) => unknown;
  run: (...params: unknown[]) => { changes: number | bigint };
}

interface SqliteDatabaseLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
}

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (location: string) => SqliteDatabaseLike;
};

/**
 * Real SQLite-backed D1Database test adapter using Node's built-in `node:sqlite`.
 * Enforces actual SQLite DDL, CHECK constraints, UNIQUE constraints, foreign keys,
 * transactional `batch()`, and accurate `meta.changes`.
 */
function createSqliteD1(opts?: { failAllWrites?: boolean }): { db: D1Database; raw: SqliteDatabaseLike } {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(MIGRATION_SQL);

  type BoundStmt = {
    sql: string;
    params: unknown[];
    bind: (...params: unknown[]) => BoundStmt;
    first: <T = Record<string, unknown>>() => Promise<T | null>;
    all: <T = Record<string, unknown>>() => Promise<{ success: true; results: T[]; meta: { changes: number } }>;
    run: () => Promise<{ success: true; results: unknown[]; meta: { changes: number } }>;
  };

  function runSingle(sql: string, params: unknown[]) {
    if (opts?.failAllWrites && /^\s*(?:INSERT|UPDATE|DELETE)/i.test(sql)) {
      throw new Error("D1_ERROR: simulated storage outage");
    }
    const stmt = raw.prepare(sql);
    const trimmed = sql.trim().toUpperCase();
    if (trimmed.startsWith("SELECT")) {
      const rows = stmt.all(...(params as never[])) as Record<string, unknown>[];
      return { success: true as const, results: rows, meta: { changes: 0 } };
    }
    const info = stmt.run(...(params as never[]));
    return { success: true as const, results: [], meta: { changes: Number(info.changes ?? 0) } };
  }

  const makeStmt = (sql: string, params: unknown[] = []): BoundStmt => ({
    sql,
    params,
    bind(...nextParams: unknown[]) {
      return makeStmt(sql, nextParams);
    },
    async first<T = Record<string, unknown>>() {
      const res = runSingle(sql, params);
      return (res.results[0] as T | undefined) ?? null;
    },
    async all<T = Record<string, unknown>>() {
      const res = runSingle(sql, params);
      return { success: true as const, results: res.results as T[], meta: res.meta };
    },
    async run() {
      return runSingle(sql, params);
    },
  });

  const db = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(stmts: BoundStmt[]) {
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

  return { db, raw };
}

interface PaginatedKvEntry {
  value: string;
  expiration?: number;
}

/**
 * Memory KV supporting deterministic multi-page cursor pagination,
 * including empty intermediate pages that still carry a `cursor` (per Cloudflare KV spec).
 */
function createPaginatedMemoryKv(
  initial: Record<string, string | PaginatedKvEntry> = {},
  opts?: { pageSize?: number; injectEmptyPageAt?: number },
) {
  const store = new Map<string, PaginatedKvEntry>();
  for (const [k, v] of Object.entries(initial)) {
    store.set(k, typeof v === "string" ? { value: v } : v);
  }
  const pageSize = opts?.pageSize ?? 2;
  const injectEmptyPageAt = opts?.injectEmptyPageAt;
  let listCalls = 0;

  const kv = {
    async get(key: string, type?: string) {
      const entry = store.get(key);
      if (!entry) return null;
      if (type === "json") return JSON.parse(entry.value);
      return entry.value;
    },
    async put(key: string, value: string, putOpts?: { expirationTtl?: number }) {
      const exp = putOpts?.expirationTtl ? Math.floor(Date.now() / 1000) + putOpts.expirationTtl : undefined;
      store.set(key, { value: String(value), expiration: exp });
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(listOpts?: { prefix?: string; limit?: number; cursor?: string }) {
      listCalls++;
      const prefix = listOpts?.prefix ?? "";
      const matching = Array.from(store.entries())
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b));

      const rawCursor = listOpts?.cursor ?? "0";
      if (rawCursor.startsWith("empty:")) {
        const idx = Number(rawCursor.slice("empty:".length)) || 0;
        const slice = matching.slice(idx, idx + pageSize);
        const nextIdx = idx + slice.length;
        const done = nextIdx >= matching.length;
        return {
          keys: slice.map(([name, entry]) => ({ name, expiration: entry.expiration })),
          list_complete: done,
          ...(done ? {} : { cursor: String(nextIdx) }),
          cacheStatus: null,
        };
      }

      const start = Number(rawCursor) || 0;
      if (injectEmptyPageAt !== undefined && start === injectEmptyPageAt && start < matching.length) {
        return {
          keys: [],
          list_complete: false,
          cursor: `empty:${start}`,
          cacheStatus: null,
        };
      }

      const slice = matching.slice(start, start + pageSize);
      const nextIdx = start + slice.length;
      const done = nextIdx >= matching.length;
      return {
        keys: slice.map(([name, entry]) => ({ name, expiration: entry.expiration })),
        list_complete: done,
        ...(done ? {} : { cursor: String(nextIdx) }),
        cacheStatus: null,
      };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;

  return { kv, store, getListCalls: () => listCalls };
}

function createTestApp() {
  const testApp = new Hono<{ Bindings: Env }>();
  testApp.route("/api/v1", merchantRoutes);
  testApp.route("/api", merchantRoutes);
  testApp.route("/api/v1", inboxRoutes);
  return testApp;
}

function makeEnv(overrides?: Partial<Env>): Env {
  const { db } = createSqliteD1();
  const { kv } = createPaginatedMemoryKv();
  return {
    DB: db,
    AUTH_KV: kv,
    ASSETS: { fetch: async () => new Response("not found", { status: 404 }) } as unknown as Fetcher,
    ADMIN_SECRET,
    SHIELD_SECRET: "test-shield-secret",
    SITE_NAME: "RelayPrice",
    SITE_ORIGIN: ORIGIN,
    USD_CNY_RATE: "7.2",
    OFFICIAL_PLAN_CNY: "144",
    ...overrides,
  };
}

describe("Stage 1A Unified D1 Intake Service & Admin Inbox", () => {
  const testApp = createTestApp();

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes both /api/v1/submit and /api/submit to D1 only (accepted=true, receiptState=queued_d1, storedInKv=false)", async () => {
    const { db } = createSqliteD1();
    const { kv, store } = createPaginatedMemoryKv();
    const env = makeEnv({ DB: db, AUTH_KV: kv });

    for (const path of ["/api/v1/submit", "/api/submit"]) {
      const domain = path === "/api/v1/submit" ? "alpha-relay.example" : "beta-relay.example";
      const res = await testApp.fetch(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "收录",
            domain,
            pricing: `https://${domain}/api/pricing`,
            ratio: "1",
            contact: "owner@example.com",
            note: "公开接口已放行",
          }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        ok: boolean;
        accepted: boolean;
        receiptState: string;
        storedInKv: boolean;
        ticketId: string;
        itemId: string;
      };
      expect(data.ok).toBe(true);
      expect(data.accepted).toBe(true);
      expect(data.receiptState).toBe("queued_d1");
      expect(data.storedInKv).toBe(false);
      expect(data.ticketId).toMatch(/^sub_\d{8}_[0-9a-f]{8}$/);

      const detail = await getInboxItemDetail(env, data.itemId);
      expect(detail).not.toBeNull();
      expect(detail!.item.domain).toBe(domain);
      expect(detail!.item.status).toBe("queued");
      expect(detail!.events).toHaveLength(1);
      expect(detail!.events[0]?.eventType).toBe("created");
      expect(detail!.notifications).toHaveLength(1);
    }

    // Zero writes to KV for new submissions
    expect(store.size).toBe(0);
  });

  it("fails closed with HTTP 503 and no fake ticketId when D1 write fails", async () => {
    const { db } = createSqliteD1({ failAllWrites: true });
    const env = makeEnv({ DB: db });

    const res = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "纠错",
          domain: "outage-check.example",
          note: "模拟数据库写入故障",
        }),
      }),
      env,
    );

    expect(res.status).toBe(503);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.ok).toBe(false);
    expect(data.accepted).toBe(false);
    expect(data.receiptState).toBe("failed");
    expect(data.storedInKv).toBe(false);
    expect(data.ticketId).toBeUndefined();
    expect(String(data.error)).toContain("未入队");
  });

  it("blocks secret key leaks (sk-...) across note, pricing, contact, and ratio fields with HTTP 400", async () => {
    const env = makeEnv();
    const leak = "sk-live1234567890abcdefghij";
    const cases: Array<Record<string, string>> = [
      { note: `测试 key ${leak}` },
      { pricing: `https://example.com/pricing?key=${leak}` },
      { contact: `email ${leak}` },
      { ratio: leak },
    ];

    for (const fields of cases) {
      const res = await testApp.fetch(
        new Request(`${ORIGIN}/api/v1/submit`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "供Key实测认证",
            domain: "secret-check.example",
            ...fields,
          }),
        }),
        env,
      );
      expect(res.status).toBe(400);
      const data = (await res.json()) as { ok: boolean; accepted: boolean; code: string };
      expect(data.ok).toBe(false);
      expect(data.accepted).toBe(false);
      expect(data.code).toBe("secret_leak_blocked");
    }

    const listed = await listInboxItems(env);
    expect(listed.items).toHaveLength(0);
  });

  it("supports idempotent retries (same key + same payload returns original ticketId; different payload returns 409)", async () => {
    const env = makeEnv();
    const idemKey = "client-req-idem-001";
    const basePayload = {
      kind: "收录",
      domain: "idem-station.example",
      pricing: "https://idem-station.example/api/pricing",
      ratio: "1.2",
      contact: "ops@idem-station.example",
      note: "首次提交",
    };

    const first = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify(basePayload),
      }),
      env,
    );
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { ticketId: string; deduped: boolean };
    expect(firstBody.deduped).toBe(false);

    // Same key + identical payload -> returns original ticketId with deduped=true
    const retry = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify(basePayload),
      }),
      env,
    );
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as { ticketId: string; deduped: boolean };
    expect(retryBody.ticketId).toBe(firstBody.ticketId);
    expect(retryBody.deduped).toBe(true);

    // Same key + different payload -> 409 conflict
    const conflict = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({ ...basePayload, note: "篡改后的不同说明" }),
      }),
      env,
    );
    expect(conflict.status).toBe(409);
    const conflictBody = (await conflict.json()) as { ok: boolean; code: string };
    expect(conflictBody.ok).toBe(false);
    expect(conflictBody.code).toBe("idempotency_conflict");

    // Confirm only 1 row exists in D1
    const listed = await listInboxItems(env);
    expect(listed.items).toHaveLength(1);
  });

  it("enforces optimistic concurrency (409 on stale expectedRevision, 0 extra events) and transition rules", async () => {
    const env = makeEnv();
    const adminHeaders = {
      Authorization: `Bearer ${ADMIN_SECRET}`,
      "Content-Type": "application/json",
    };

    // Create a station ticket
    const submitRes = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "纠错",
          domain: "transition-test.example",
          note: "倍率偏差待核",
        }),
      }),
      env,
    );
    const { itemId } = (await submitRes.json()) as { itemId: string };

    // 1) queued -> triaged (revision 1 -> 2)
    const r1 = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "triaged",
          expectedRevision: 1,
          assignee: "ops-alice",
          reason: "已认领开始核对",
        }),
      }),
      env,
    );
    expect(r1.status).toBe(200);
    const b1 = (await r1.json()) as { item: { status: string; revision: number }; events: unknown[] };
    expect(b1.item.status).toBe("triaged");
    expect(b1.item.revision).toBe(2);
    expect(b1.events).toHaveLength(2);

    // 2) Stale expectedRevision=1 -> 409 revision_conflict AND 0 new events added
    const stale = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "rejected",
          expectedRevision: 1,
          reason: "并发误点",
        }),
      }),
      env,
    );
    expect(stale.status).toBe(409);
    const staleBody = (await stale.json()) as { error: string; currentRevision: number };
    expect(staleBody.error).toBe("revision_conflict");
    expect(staleBody.currentRevision).toBe(2);

    const afterStale = await getInboxItemDetail(env, itemId);
    expect(afterStale!.events).toHaveLength(2);
    expect(afterStale!.item.status).toBe("triaged");

    // 3) triaged -> applied (revision 2 -> 3)
    const r2 = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "applied",
          expectedRevision: 2,
          evidenceRef: "run-20261223-01",
          reason: "已按标准流程发布并回读确认",
        }),
      }),
      env,
    );
    expect(r2.status).toBe(200);

    // 4) applied -> rejected is forbidden (mutual exclusion of terminal states)
    const mutualExcl = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "rejected",
          expectedRevision: 3,
          reason: "尝试直接切换终态",
        }),
      }),
      env,
    );
    expect(mutualExcl.status).toBe(400);
    expect(((await mutualExcl.json()) as { error: string }).error).toBe("invalid_transition");

    // 5) applied -> triaged without reason -> 400 reopen_reason_required
    const reopenNoReason = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "triaged",
          expectedRevision: 3,
        }),
      }),
      env,
    );
    expect(reopenNoReason.status).toBe(400);
    expect(((await reopenNoReason.json()) as { error: string }).error).toBe("reopen_reason_required");

    // 6) applied -> triaged WITH reason -> 200 reopened (revision 3 -> 4)
    const reopened = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({
          status: "triaged",
          expectedRevision: 3,
          reason: "客户反馈另有分组价格需补充复测",
        }),
      }),
      env,
    );
    expect(reopened.status).toBe(200);
    const reopenedBody = (await reopened.json()) as {
      item: { status: string; revision: number };
      event: { eventType: string };
    };
    expect(reopenedBody.item.status).toBe("triaged");
    expect(reopenedBody.item.revision).toBe(4);
    expect(reopenedBody.event.eventType).toBe("reopened");

    // 7) Inquiry closed reopen also requires reason
    const inqRec: BusinessInquiryRecord = {
      id: "inq_test_001",
      kind: "enterprise",
      contact: "buyer@corp.example",
      organization: "Corp Inc",
      domain: "",
      budget: "¥1w–5w",
      invoiceType: "增值税专票",
      message: "团队按量采购咨询",
      username: null,
      status: "new",
      createdAt: "2026-12-22T10:00:00.000Z",
      updatedAt: "2026-12-22T10:00:00.000Z",
    };
    const inqCreated = await createInquiryIntakeItem(env, inqRec, "iphash1");
    expect(inqCreated.ok).toBe(true);
    if (!inqCreated.ok) throw new Error("expected ok");

    const closeInq = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(inqCreated.item.id)}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ status: "closed", expectedRevision: 1 }),
      }),
      env,
    );
    expect(closeInq.status).toBe(200);

    const reopenInqNoReason = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(inqCreated.item.id)}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ status: "contacted", expectedRevision: 2 }),
      }),
      env,
    );
    expect(reopenInqNoReason.status).toBe(400);
    expect(((await reopenInqNoReason.json()) as { error: string }).error).toBe("reopen_reason_required");
  });

  it("backfills legacy KV across paginated cursors (including empty intermediate pages), prefers single-item inquiry over list, reports anomalies, stays idempotent, and creates 0 outbox rows", async () => {
    const { db, raw } = createSqliteD1();
    const { kv, getListCalls } = createPaginatedMemoryKv(
      {
        "submit:sub_20261220_0001": {
          value: JSON.stringify({
            ticketId: "sub_20261220_0001",
            kind: "纠错",
            domain: "same-domain.example",
            note: "第一次纠错：DeepSeek 倍率",
            receivedAt: "2026-12-20T08:00:00.000Z",
            status: "queued",
          }),
          expiration: 1800000000,
        },
        "submit:sub_20261221_0002": {
          value: JSON.stringify({
            ticketId: "sub_20261221_0002",
            kind: "纠错",
            domain: "same-domain.example",
            note: "第二次纠错：Claude 分组（同域不得合并）",
            receivedAt: "2026-12-21T08:00:00.000Z",
            status: "queued",
          }),
        },
        "submit:sub_20261222_0003": {
          value: "{corrupt-json-here",
        },
        "submit:sub_20261222_0004": {
          value: JSON.stringify({
            ticketId: "sub_20261222_0004",
            kind: "收录",
            domain: "fourth-site.example",
            note: "跨分页第四条",
            receivedAt: "2026-12-22T09:00:00.000Z",
            status: "queued",
          }),
        },
        [INQUIRIES_KV_KEY]: JSON.stringify([
          {
            id: "inq_shared_01",
            kind: "enterprise",
            contact: "old@corp.example",
            organization: "Old Name",
            domain: "",
            message: "旧列表中的内容",
            username: null,
            status: "new",
            createdAt: "2026-12-19T08:00:00.000Z",
            updatedAt: "2026-12-19T08:00:00.000Z",
          },
          {
            id: "inq_list_only_02",
            kind: "business",
            contact: "listonly@site.example",
            organization: "ListOnly Org",
            domain: "listonly.example",
            message: "只存在于旧列表",
            username: null,
            status: "new",
            createdAt: "2026-12-18T08:00:00.000Z",
            updatedAt: "2026-12-18T08:00:00.000Z",
          },
        ]),
        [`${INQUIRY_ITEM_PREFIX}inq_shared_01`]: JSON.stringify({
          id: "inq_shared_01",
          kind: "enterprise",
          contact: "updated@corp.example",
          organization: "Updated Single-Item Org",
          domain: "",
          message: "单条键已更新为已跟进",
          username: null,
          status: "contacted",
          createdAt: "2026-12-19T08:00:00.000Z",
          updatedAt: "2026-12-20T12:00:00.000Z",
        }),
        [`${INQUIRY_ITEM_PREFIX}inq_bad_03`]: "not-json",
      },
      { pageSize: 2, injectEmptyPageAt: 2 },
    );

    const env = makeEnv({ DB: db, AUTH_KV: kv });

    const firstRun = await backfillLegacyKvToIntake(env, "ops-backfill");
    expect(firstRun.ok).toBe(true);
    if (!firstRun.ok) throw new Error("expected backfill ok");

    // Paginated multiple pages including empty intermediate page
    expect(getListCalls()).toBeGreaterThanOrEqual(4);
    expect(firstRun.rawSubmit).toBe(4);
    expect(firstRun.rawInquiryItems).toBe(2);
    expect(firstRun.rawInquiryList).toBe(2);
    // 3 valid submits (two same-domain NOT merged!) + 2 valid unique inquiries = 5
    expect(firstRun.dedupedTotal).toBe(5);
    expect(firstRun.inserted).toBe(5);
    expect(firstRun.alreadyExisted).toBe(0);
    expect(firstRun.anomalies).toHaveLength(2);
    expect(firstRun.anomalies.map((a) => a.key).sort()).toEqual([
      `${INQUIRY_ITEM_PREFIX}inq_bad_03`,
      "submit:sub_20261222_0003",
    ]);

    // Single-item inquiry MUST override legacy inq:list:v1 entry
    const sharedDetail = await getInboxItemDetail(env, "inq_shared_01");
    expect(sharedDetail).not.toBeNull();
    expect(sharedDetail!.item.status).toBe("contacted");
    expect(sharedDetail!.item.organization).toBe("Updated Single-Item Org");
    expect(sharedDetail!.item.contact).toBe("updated@corp.example");
    expect(sharedDetail!.events).toHaveLength(1);
    expect(sharedDetail!.events[0]?.eventType).toBe("imported");

    // Distinct same-domain tickets MUST stay separate
    const sameDom1 = await getInboxItemDetail(env, "sub_20261220_0001");
    const sameDom2 = await getInboxItemDetail(env, "sub_20261221_0002");
    expect(sameDom1?.item.domain).toBe("same-domain.example");
    expect(sameDom2?.item.domain).toBe("same-domain.example");
    expect(sameDom1?.item.legacyKvExpiresAt).toBe(new Date(1800000000 * 1000).toISOString());

    // ZERO outbox notifications created for historical imports!
    const outboxCount = raw.prepare("SELECT COUNT(*) AS cnt FROM notification_outbox").get() as { cnt: number };
    expect(outboxCount.cnt).toBe(0);

    // Re-running backfill is 100% idempotent (0 new inserts, 5 alreadyExisted, still 0 outbox rows)
    const secondRun = await backfillLegacyKvToIntake(env, "ops-backfill");
    expect(secondRun.ok).toBe(true);
    if (!secondRun.ok) throw new Error("expected second backfill ok");
    expect(secondRun.inserted).toBe(0);
    expect(secondRun.alreadyExisted).toBe(5);
    const outboxAfterSecond = raw.prepare("SELECT COUNT(*) AS cnt FROM notification_outbox").get() as { cnt: number };
    expect(outboxAfterSecond.cnt).toBe(0);
  });

  it("dispatchIntakeSummaryWebhook sends ONLY safe metadata + admin deep link, never falls back to ALERT_WEBHOOK_URL, and returns unconfigured when unset", async () => {
    // 1) When INTAKE_WEBHOOK_URL and INQUIRY_WEBHOOK_URL are unset (even if ALERT_WEBHOOK_URL IS set!), MUST return unconfigured
    const envWithOnlyAlert = makeEnv({
      INTAKE_WEBHOOK_URL: undefined,
      INQUIRY_WEBHOOK_URL: undefined,
      ALERT_WEBHOOK_URL: "https://open.feishu.cn/open-apis/bot/v2/hook/should-never-be-called",
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const unconf = await dispatchIntakeSummaryWebhook(envWithOnlyAlert, {
      eventId: "ev_unconf_1",
      itemId: "in_submit_sub_20261223_aaaa",
      externalId: "sub_20261223_aaaa",
      source: "submit",
      kind: "收录",
      domain: "safe.example",
      createdAt: "2026-12-23T01:00:00.000Z",
    });
    expect(unconf).toEqual({
      ok: false,
      delivered: false,
      provider: "unconfigured",
      httpStatus: 0,
      error: "webhook_unconfigured",
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2) When INTAKE_WEBHOOK_URL is set, sends safe summary ONLY with zero private/secret fields
    let capturedBody = "";
    fetchSpy.mockImplementationOnce(async (_url, init) => {
      capturedBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ code: 0, msg: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const envWithHook = makeEnv({
      INTAKE_WEBHOOK_URL: "https://open.feishu.cn/open-apis/bot/v2/hook/test-intake-hook",
    });
    const sensitiveExtra = {
      eventId: "ev_safe_01",
      itemId: "in_submit_sub_20261223_bbbb",
      externalId: "sub_20261223_bbbb",
      source: "submit" as const,
      kind: "纠错",
      domain: "safe-site.example",
      createdAt: "2026-12-23T02:00:00.000Z",
      // Extra fields that a careless caller might attach at runtime MUST NEVER leak
      contact: "private-ceo@secret-corp.example",
      note: "confidential note body",
      message: "private message",
      pricing: "https://secret-pricing.example/internal",
      apiKey: "sk-must-never-leak-1234567890",
    };

    const delivered = await dispatchIntakeSummaryWebhook(envWithHook, sensitiveExtra);
    expect(delivered.ok).toBe(true);
    expect(delivered.delivered).toBe(true);
    expect(delivered.provider).toBe("feishu");

    expect(capturedBody).toContain("ev_safe_01");
    expect(capturedBody).toContain("sub_20261223_bbbb");
    expect(capturedBody).toContain("safe-site.example");
    expect(capturedBody).toContain(`${ORIGIN}/admin?tab=inbox&item=in_submit_sub_20261223_bbbb`);
    expect(capturedBody).not.toContain("private-ceo@secret-corp.example");
    expect(capturedBody).not.toContain("confidential note body");
    expect(capturedBody).not.toContain("private message");
    expect(capturedBody).not.toContain("secret-pricing.example");
    expect(capturedBody).not.toContain("sk-must-never-leak");
  });

  it("tracks outbox failure and allows manual retry via POST /api/v1/admin/inbox/:id/retry-notify while enforcing admin auth & CSRF protection", async () => {
    const env = makeEnv({
      INTAKE_WEBHOOK_URL: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key",
    });

    // Unauthenticated inbox request -> 401
    const unauth = await testApp.fetch(new Request(`${ORIGIN}/api/v1/admin/inbox`), env);
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toBe("no-store");

    // Cross-origin mutating request authenticated via X-RP-Auth (no Bearer header) -> 403
    const sessionTok = "a".repeat(48);
    const tokenHashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sessionTok));
    const tokenHash = Array.from(new Uint8Array(tokenHashBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    await env.AUTH_KV!.put(
      `s:${tokenHash}`,
      JSON.stringify({ username: "admin@agentied.work", expires_at: "2099-01-01T00:00:00.000Z" }),
    );

    const crossOriginMut = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/backfill-kv`, {
        method: "POST",
        headers: {
          "X-RP-Auth": sessionTok,
          Origin: "https://evil.example",
        },
      }),
      env,
    );
    expect(crossOriginMut.status).toBe(403);
    expect(((await crossOriginMut.json()) as { error: string }).error).toBe("cross_origin_forbidden");

    // First delivery attempt fails (HTTP 500)
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockResolvedValueOnce(new Response("upstream error", { status: 500 }));

    const createRes = await createInquiryIntakeItem(
      env,
      {
        id: "inq_retry_01",
        kind: "enterprise",
        contact: "retry@corp.example",
        organization: "Retry Corp",
        domain: "retry.example",
        message: "测试提醒失败后手动重试",
        username: null,
        status: "new",
        createdAt: "2026-12-23T03:00:00.000Z",
        updatedAt: "2026-12-23T03:00:00.000Z",
      },
      "iphash-retry",
    );
    expect(createRes.ok).toBe(true);
    if (!createRes.ok || !createRes.outboxId) throw new Error("expected outboxId");

    const firstAttempt = await deliverOutboxItem(env, createRes.outboxId);
    expect(firstAttempt?.status).toBe("failed");
    expect(firstAttempt?.attempts).toBe(1);
    expect(firstAttempt?.httpStatus).toBe(500);

    // Manual retry succeeds (HTTP 200, errcode=0) with SAME eventId
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const retryRes = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(createRes.item.id)}/retry-notify`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(retryRes.status).toBe(200);
    const retryBody = (await retryRes.json()) as {
      ok: boolean;
      delivered: boolean;
      notification: { status: string; attempts: number; eventId: string };
    };
    expect(retryBody.delivered).toBe(true);
    expect(retryBody.notification.status).toBe("sent");
    expect(retryBody.notification.attempts).toBe(2);
    expect(retryBody.notification.eventId).toBe(createRes.eventId);
  });

  it("supports cursor pagination, source/status filtering, search, and rejects concurrent SQL UPDATE race with 409 and 0 extra events", async () => {
    const { db, raw } = createSqliteD1();
    const env = makeEnv({ DB: db });
    const adminHeaders = {
      Authorization: `Bearer ${ADMIN_SECRET}`,
      "Content-Type": "application/json",
    };

    // Seed 3 items across both sources with distinct timestamps
    const s1 = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "收录", domain: "page-one.example", note: "关键词Alpha" }),
      }),
      env,
    );
    const s1Body = (await s1.json()) as { itemId: string };
    const s2 = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "纠错", domain: "page-two.example", note: "关键词Beta" }),
      }),
      env,
    );
    const s2Body = (await s2.json()) as { itemId: string };
    const inq = await createInquiryIntakeItem(
      env,
      {
        id: "inq_page_03",
        kind: "enterprise",
        contact: "buyer@page3.example",
        organization: "Page3 LLC",
        domain: "page-three.example",
        message: "关键词Gamma",
        username: null,
        status: "new",
        createdAt: "2026-12-23T05:00:00.000Z",
        updatedAt: "2026-12-23T05:00:00.000Z",
      },
      "iphash-page",
    );
    expect(inq.ok).toBe(true);

    // Ensure deterministic created_at ordering for cursor pagination test
    raw.prepare("UPDATE intake_items SET created_at = '2026-12-23T01:00:00.000Z' WHERE id = ?").run(s1Body.itemId);
    raw.prepare("UPDATE intake_items SET created_at = '2026-12-23T02:00:00.000Z' WHERE id = ?").run(s2Body.itemId);

    // Page 1 (limit=2)
    const p1Res = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox?limit=2`, { headers: adminHeaders }),
      env,
    );
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as {
      items: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor: string | null;
      counts: { pendingSubmit: number; pendingInquiry: number; total: number };
    };
    expect(p1.items).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextCursor).toBeTruthy();
    expect(p1.counts.pendingSubmit).toBe(2);
    expect(p1.counts.pendingInquiry).toBe(1);
    expect(p1.counts.total).toBe(3);

    // Page 2 using cursor
    const p2Res = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox?limit=2&cursor=${encodeURIComponent(p1.nextCursor!)}`, {
        headers: adminHeaders,
      }),
      env,
    );
    expect(p2Res.status).toBe(200);
    const p2 = (await p2Res.json()) as { items: Array<{ id: string }>; hasMore: boolean };
    expect(p2.items).toHaveLength(1);
    expect(p2.items[0]?.id).toBe(s1Body.itemId);
    expect(p2.hasMore).toBe(false);

    // Search + source filter
    const qRes = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox?source=submit&q=${encodeURIComponent("关键词Beta")}`, {
        headers: adminHeaders,
      }),
      env,
    );
    const qBody = (await qRes.json()) as { items: Array<{ id: string }> };
    expect(qBody.items.map((i) => i.id)).toEqual([s2Body.itemId]);

    // Simulate a true concurrent UPDATE race (initial SELECT sees revision=1, UPDATE hits 0 rows)
    const racingDb = {
      ...db,
      prepare(sql: string) {
        const stmt = db.prepare(sql);
        if (/UPDATE\s+intake_items/i.test(sql)) {
          return {
            bind(...params: unknown[]) {
              // Advance revision right before conditional UPDATE runs to simulate concurrent winner
              raw.prepare("UPDATE intake_items SET revision = revision + 1 WHERE id = ?").run(s1Body.itemId);
              return stmt.bind(...params);
            },
          };
        }
        return stmt;
      },
    } as unknown as D1Database;

    const raceRes = await testApp.fetch(
      new Request(`${ORIGIN}/api/v1/admin/inbox/${encodeURIComponent(s1Body.itemId)}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ status: "triaged", expectedRevision: 1 }),
      }),
      { ...env, DB: racingDb },
    );
    expect(raceRes.status).toBe(409);
    const raceBody = (await raceRes.json()) as { error: string; currentRevision: number };
    expect(raceBody.error).toBe("revision_conflict");
    expect(raceBody.currentRevision).toBe(2);

    const eventsAfterRace = raw
      .prepare("SELECT COUNT(*) AS cnt FROM intake_events WHERE item_id = ?")
      .get(s1Body.itemId) as { cnt: number };
    expect(eventsAfterRace.cnt).toBe(1);
  });

  it("dispatchIntakeSummaryWebhook uses INQUIRY_WEBHOOK_URL when INTAKE_WEBHOOK_URL is unset and still redacts private fields", async () => {
    let sentUrl = "";
    let sentBody = "";
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (url, init) => {
      sentUrl = String(url);
      sentBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const env = makeEnv({
      INTAKE_WEBHOOK_URL: undefined,
      INQUIRY_WEBHOOK_URL: "https://hooks.example.com/intake-fallback",
    });

    const res = await dispatchIntakeSummaryWebhook(env, {
      eventId: "ev_inq_fallback",
      itemId: "in_inquiry_inq_fallback_1",
      externalId: "inq_fallback_1",
      source: "inquiry",
      kind: "enterprise",
      domain: "enterprise.example",
      createdAt: "2026-12-23T06:00:00.000Z",
    });
    expect(res.ok).toBe(true);
    expect(res.delivered).toBe(true);
    expect(res.provider).toBe("generic");
    expect(sentUrl).toBe("https://hooks.example.com/intake-fallback");
    expect(sentBody).toContain("ev_inq_fallback");
    expect(sentBody).toContain("inq_fallback_1");
    expect(sentBody).toContain(`${ORIGIN}/admin?tab=inbox&item=in_inquiry_inq_fallback_1`);
  });
});
