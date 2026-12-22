import { beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import {
  appendRateAudit,
  deleteLiveRateOverride,
  KV_RATE_AUDIT_PREFIX,
  listRateAuditRecords,
  recordCrowdRateVote,
  resetRateOverrideCacheForTests,
  upsertLiveRateOverride,
} from "../lib/rate-overrides.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

/** Memory KV with prefix + cursor paged list (page size honours `limit`). */
function createMemoryKv(initial?: Record<string, string>, opts?: { failAuditPut?: boolean }) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const kv = {
    async get(key: string, type?: string) {
      const val = store.get(key) ?? null;
      if (val === null) return null;
      if (type === "json") return JSON.parse(val);
      return val;
    },
    async put(key: string, value: string) {
      if (opts?.failAuditPut && key.startsWith(KV_RATE_AUDIT_PREFIX)) throw new Error("kv put boom");
      store.set(key, String(value));
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(o?: { prefix?: string; cursor?: string; limit?: number }) {
      const all = Array.from(store.keys())
        .filter((k) => k.startsWith(o?.prefix ?? ""))
        .sort();
      const start = o?.cursor ? Number(o.cursor) : 0;
      const size = o?.limit ?? 1000;
      const slice = all.slice(start, start + size);
      const complete = start + size >= all.length;
      return {
        keys: slice.map((name) => ({ name })),
        list_complete: complete,
        cursor: complete ? undefined : String(start + size),
        cacheStatus: null,
      };
    },
    async getWithMetadata() {
      return { value: null, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;
  return { kv, store };
}

function createMockDb(): D1Database {
  const err = new Error("D1_ERROR: daily row read limit exceeded");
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

function auditKeys(store: Map<string, string>): string[] {
  return Array.from(store.keys())
    .filter((k) => k.startsWith(KV_RATE_AUDIT_PREFIX))
    .sort();
}

function makeEnv(initial?: Record<string, string>, opts?: { failAuditPut?: boolean }) {
  const { kv, store } = createMemoryKv(initial, opts);
  const env = {
    DB: createMockDb(),
    AUTH_KV: kv,
    ADMIN_SECRET: "secret-test-admin",
    SHIELD_SECRET: "shield-test-secret",
  } as unknown as Env;
  return { env, store };
}

function adminPut(env: Env, domain: string, body: Record<string, unknown>) {
  return app.fetch(
    new Request(`https://agentied.work/api/v1/admin/rate-overrides/${domain}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: "Bearer secret-test-admin" },
      body: JSON.stringify(body),
    }),
    env,
  );
}

describe("Rate audit log (append-only, independent keys)", () => {
  beforeEach(() => {
    resetDataVersionCacheForTests();
    resetCurationCacheForTests();
    resetSnapshotCacheForTests();
    resetRateOverrideCacheForTests();
  });

  it("appends each record under its own key (no array key) and reads newest-first", async () => {
    const { env, store } = makeEnv();
    const a = await appendRateAudit(env, {
      ts: "2026-12-11T02:40:00.000Z",
      actor: "admin@agentied.work",
      action: "admin_override",
      domain: "a.example.com",
      grade: "L-A",
      rateFlag: "VERIFIED",
      rate: 1.5,
      evidenceRef: "intel-123",
      note: "first",
    });
    const b = await appendRateAudit(env, {
      ts: "2026-12-11T02:41:00.000Z",
      actor: "consensus",
      action: "consensus_promote",
      domain: "b.example.com",
      grade: "L-B",
      rateFlag: "MULTI_SOURCE",
      rate: 1.0,
      note: "second",
    });
    expect(a && b).toBeTruthy();
    const keys = auditKeys(store);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[0]).toMatch(/^rate:audit:v1:2026-12-11T02:40:00\.000Z-[0-9a-f]{6}$/);
    expect(keys[1]).toMatch(/^rate:audit:v1:2026-12-11T02:41:00\.000Z-[0-9a-f]{6}$/);
    // never a single aggregate array key
    expect(store.has("rate:audit:v1")).toBe(false);
    for (const k of keys) {
      expect(Array.isArray(JSON.parse(store.get(k)!))).toBe(false);
    }

    const list = await listRateAuditRecords(env, 50);
    expect(list.map((r) => r.note)).toEqual(["second", "first"]);
    expect(list[1]!.id).toBe(a!.id);
    const limited = await listRateAuditRecords(env, 1);
    expect(limited.map((r) => r.note)).toEqual(["second"]);
  });

  it("pages through KV cursors and keeps the newest `limit` records", async () => {
    const { env } = makeEnv();
    for (let i = 0; i < 12; i++) {
      await appendRateAudit(env, {
        ts: new Date(Date.UTC(2026, 11, 11, 0, i)).toISOString(),
        actor: "system",
        action: "admin_override",
        domain: "p.example.com",
        grade: "L-B",
        rateFlag: "MULTI_SOURCE",
        rate: 1,
        note: `n${i}`,
      });
    }
    const kvAny = env.AUTH_KV as unknown as { list: (o?: unknown) => Promise<unknown> };
    const origList = kvAny.list.bind(env.AUTH_KV);
    const spy = vi.fn((o?: { limit?: number }) => origList({ ...(o ?? {}), limit: 5 }));
    kvAny.list = spy as unknown as typeof kvAny.list;
    const list = await listRateAuditRecords(env, 3);
    expect(list.map((r) => r.note)).toEqual(["n11", "n10", "n9"]);
    expect(spy.mock.calls.length).toBeGreaterThan(1);
    // limit is capped at 200 without throwing
    expect((await listRateAuditRecords(env, 9999)).length).toBe(12);
  });

  it("records admin override, admin delete and consensus promotion", async () => {
    const nowMs = Date.parse("2026-12-11T00:00:00Z");
    const oldTs = new Date(nowMs - 14 * 86_400_000).toISOString();
    const { env } = makeEnv({
      "u:vet1@example.com": JSON.stringify({ username: "vet1@example.com", created_at: oldTs }),
      "u:vet2@example.com": JSON.stringify({ username: "vet2@example.com", created_at: oldTs }),
    });

    // consensus promotion
    await recordCrowdRateVote(env, "crowd.example.com", { username: "vet1@example.com", rateCny: 1.0, nowMs });
    const r2 = await recordCrowdRateVote(env, "crowd.example.com", {
      username: "vet2@example.com",
      rateCny: 1.02,
      nowMs,
    });
    expect(r2.promoted).toBe(true);

    // admin override + delete (lib level)
    await upsertLiveRateOverride(env, "adm.example.com", {
      rateCny: 2,
      grade: "L-A",
      source: "admin_panel",
      evidenceRef: "voucher-9",
      paidEvidence: {
        rechargeOrderRef: "voucher-9",
        paidAmountCny: 20,
        creditedUsd: 10,
        currency: "CNY",
        walletScope: "exact_domain",
      },
      note: "wallet page",
    });
    await upsertLiveRateOverride(env, "adm.example.com", {
      rateCny: 2.5,
      grade: "L-A",
      source: "admin_panel",
      evidenceRef: "voucher-10",
      paidEvidence: {
        rechargeOrderRef: "voucher-10",
        paidAmountCny: 25,
        creditedUsd: 10,
        currency: "CNY",
        walletScope: "exact_domain",
      },
    });
    const del = await deleteLiveRateOverride(env, "adm.example.com");
    expect(del.removed).toBe(true);
    // deleting a non-existent override writes nothing
    await deleteLiveRateOverride(env, "adm.example.com");

    const list = await listRateAuditRecords(env, 50);
    expect(list.map((r) => r.action)).toEqual([
      "admin_delete",
      "admin_override",
      "admin_override",
      "consensus_promote",
    ]);
    const [dRec, o2, o1, cRec] = list;
    expect(cRec!.actor).toBe("consensus");
    expect(cRec!.domain).toBe("crowd.example.com");
    expect(cRec!.grade).toBe("L-B");
    expect(cRec!.rate).toBe(1.01);
    expect(o1!.actor).toBe("admin@agentied.work");
    expect(o1!.rateFlag).toBe("VERIFIED");
    expect(o1!.evidenceRef).toBe("voucher-9");
    expect(o2!.prevRate).toBe(2);
    expect(o2!.prevGrade).toBe("L-A");
    expect(dRec!.prevRate).toBe(2.5);
    expect(dRec!.domain).toBe("adm.example.com");
  });

  it("audit write failure does not block the main flow", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { env } = makeEnv(undefined, { failAuditPut: true });
    const up = await upsertLiveRateOverride(env, "ok.example.com", {
      rateCny: 1.2,
      grade: "L-A",
      source: "admin_panel",
      evidenceRef: "RCPT-20261211-01",
      paidEvidence: {
        rechargeOrderRef: "RCPT-20261211-01",
        paidAmountCny: 12,
        creditedUsd: 10,
        currency: "CNY",
        walletScope: "exact_domain",
      },
    });
    expect(up.ok).toBe(true);
    expect(warn).toHaveBeenCalled();
    expect((await listRateAuditRecords(env)).length).toBe(0);
    warn.mockRestore();
  });

  it("PUT admin override: defaults to L-B; L-A without paidEvidence -> 400, with valid paidEvidence -> 200 + audit, DELETE audited", async () => {
    const { env, store } = makeEnv();

    // Requesting L-A without paidEvidence is rejected with 400 la_requires_verifiable_paid_evidence
    const bad = await adminPut(env, "chatfire.cn", { rateCny: 1.5, grade: "L-A" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("la_requires_verifiable_paid_evidence");
    const refOnly = await adminPut(env, "chatfire.cn", { rateCny: 1.5, grade: "L-A", evidenceRef: "intel-4242" });
    expect(refOnly.status).toBe(400);
    expect(((await refOnly.json()) as { error: string }).error).toBe("la_requires_verifiable_paid_evidence");
    const verifiedFlag = await adminPut(env, "chatfire.cn", { rateCny: 1.5, grade: "L-B", rateFlag: "VERIFIED" });
    expect(verifiedFlag.status).toBe(400);
    expect(((await verifiedFlag.json()) as { error: string }).error).toBe("la_requires_verifiable_paid_evidence");
    expect(auditKeys(store)).toHaveLength(0);
    expect(store.has("rate:overrides:v1")).toBe(false);

    // Valid L-A with verifiable paidEvidence succeeds and records audit
    const ok = await adminPut(env, "chatfire.cn", {
      rateCny: 1.5,
      grade: "L-A",
      evidenceRef: "  ORD-20261211-4242  ",
      paidEvidence: {
        rechargeOrderRef: "ORD-20261211-4242",
        paidAmountCny: 15,
        creditedUsd: 10,
        currency: "CNY",
        walletScope: "exact_domain",
      },
      note: "wallet",
    });
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as { override: { evidenceRef?: string; grade: string } };
    expect(okBody.override.grade).toBe("L-A");
    expect(okBody.override.evidenceRef).toBe("ORD-20261211-4242");

    const del = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/rate-overrides/chatfire.cn", {
        method: "DELETE",
        headers: { Authorization: "Bearer secret-test-admin" },
      }),
      env,
    );
    expect(del.status).toBe(200);

    const list = await listRateAuditRecords(env);
    expect(list.map((r) => r.action)).toEqual(["admin_delete", "admin_override"]);
    expect(list[1]!.evidenceRef).toBe("ORD-20261211-4242");
    expect(list[1]!.rate).toBe(1.5);
  });

  it("public GET /governance/rate-audit-log hides admin email, truncates note, exposes no screenshots", async () => {
    const { env } = makeEnv();
    await appendRateAudit(env, {
      ts: "2026-12-11T02:40:00.000Z",
      actor: "admin@agentied.work",
      action: "admin_override",
      domain: "x.example.com",
      grade: "L-A",
      rateFlag: "VERIFIED",
      rate: 1.5,
      evidenceRef: "intel-1",
      note: `contact admin@agentied.work ${"长".repeat(300)}`,
      // simulate a stray legacy field that must never leak
      ...({ screenshot: "data:image/webp;base64,AAAA", dataUrl: "data:image/png;base64,BBBB" } as object),
    } as Parameters<typeof appendRateAudit>[1]);
    await appendRateAudit(env, {
      ts: "2026-12-11T02:41:00.000Z",
      actor: "someone@example.com",
      action: "admin_delete",
      domain: "y.example.com",
      grade: null,
      rateFlag: "REVOKED",
      rate: null,
      prevRate: 2,
      prevGrade: "L-A",
      note: "short",
    });

    const res = await app.fetch(new Request("https://agentied.work/api/v1/governance/rate-audit-log"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/public, max-age=60/);
    const text = await res.text();
    expect(text).not.toContain("admin@agentied.work");
    expect(text).not.toContain("someone@example.com");
    expect(text).not.toMatch(/data:image|screenshot|dataUrl/i);
    const body = JSON.parse(text) as { ok: boolean; records: Array<Record<string, unknown>> };
    expect(body.ok).toBe(true);
    expect(body.records.map((r) => r.domain)).toEqual(["y.example.com", "x.example.com"]);
    expect(body.records.every((r) => r.actor === "管理员")).toBe(true);
    for (const r of body.records) {
      expect(String(r.note).length).toBeLessThanOrEqual(120);
    }
    expect(body.records[1]!.evidenceRef).toBe("intel-1");
  });

  it("R2: admin POST /sites/:domain/intel without redacted screenshot records intel ONLY (no override); with redacted screenshot applies L-B (intel_screenshot) + audit, never L-A", async () => {
    const adminToken = "tok-admin-r2-test-0123456789abcdef";
    const digestBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(adminToken));
    const tokenHash = Array.from(new Uint8Array(digestBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const { env, store } = makeEnv({
      [`s:${tokenHash}`]: JSON.stringify({
        username: "admin@agentied.work",
        expires_at: "2099-01-01T00:00:00Z",
        created_at: "2026-01-01T00:00:00Z",
      }),
    });
    const pingRes = await app.fetch(
      new Request("https://agentied.work/api/v1/session/ping", {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0",
          "Sec-Fetch-Site": "same-origin",
          Referer: "https://agentied.work/",
        },
      }),
      env,
    );
    const sessionCookie = (pingRes.headers.get("set-cookie") || "").split(";")[0] || "";
    const headers = {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0",
      Origin: "https://agentied.work",
      Referer: "https://agentied.work/site/r2.example.com",
      "Sec-Fetch-Site": "same-origin",
      Cookie: sessionCookie,
      Authorization: `Bearer ${adminToken}`,
    };

    // 1) Text-only submission -> 201 recorded, NO L-A override, NO audit entry
    const textOnly = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/r2.example.com/intel", {
        method: "POST",
        headers,
        body: JSON.stringify({
          category: "pricing",
          topupActual: "¥1.5=$1",
          notes: "just text without screenshot",
          walletRedacted: true,
        }),
      }),
      env,
    );
    expect(textOnly.status).toBe(201);
    const textOnlyBody = (await textOnly.json()) as { liveOverrideApplied: boolean; liveOverrideGrade: string | null };
    expect(textOnlyBody.liveOverrideApplied).toBe(false);
    expect(textOnlyBody.liveOverrideGrade).toBeNull();
    expect(store.has("rate:overrides:v1")).toBe(false);
    expect(auditKeys(store)).toHaveLength(0);

    // 2) Screenshot attached but walletRedacted=false -> rejected 400 by redaction guard, NO override/audit
    const unredacted = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/r2.example.com/intel", {
        method: "POST",
        headers,
        body: JSON.stringify({
          category: "pricing",
          topupActual: "¥1.5=$1",
          screenshotWebp: "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=",
          walletRedacted: false,
        }),
      }),
      env,
    );
    expect(unredacted.status).toBe(400);
    expect(auditKeys(store)).toHaveLength(0);

    // 3) Redacted screenshot attached -> L-B (intel_screenshot) override + audit record with intel-shot evidenceRef, NEVER L-A
    const withShot = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/r2.example.com/intel", {
        method: "POST",
        headers,
        body: JSON.stringify({
          category: "pricing",
          topupActual: "¥1.5=$1",
          screenshotWebp: "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=",
          walletRedacted: true,
        }),
      }),
      env,
    );
    expect(withShot.status).toBe(201);
    const withShotBody = (await withShot.json()) as { liveOverrideApplied: boolean; liveOverrideGrade: string | null };
    expect(withShotBody.liveOverrideApplied).toBe(true);
    expect(withShotBody.liveOverrideGrade).toBe("L-B");
    const audits = await listRateAuditRecords(env);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.grade).toBe("L-B");
    expect(audits[0]!.rateFlag).toBe("MULTI_SOURCE");
    expect(audits[0]!.evidenceRef).toMatch(/^intel-shot:r2\.example\.com@/);
  });
});
