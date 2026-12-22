import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import {
  evaluateRateEvidence,
  loadEvidenceStations,
  lookupEvidenceStation,
  resetCurationCacheForTests,
} from "../lib/curation.js";
import { resetProcurementCacheForTests } from "../lib/procurement-store.js";
import {
  hasVerifiableLaEvidence,
  KV_RATE_OVERRIDES_KEY,
  LA_PAID_EVIDENCE_ERROR_CODE,
  loadLiveRateOverrides,
  resetRateOverrideCacheForTests,
  upsertLiveRateOverride,
  validateLaPaidEvidence,
  type PaidRechargeEvidence,
} from "../lib/rate-overrides.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

function createMemoryKv(initial?: Record<string, string>, opts?: { failOverridesGet?: boolean }) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const kv = {
    async get(key: string, type?: string) {
      if (opts?.failOverridesGet && key === KV_RATE_OVERRIDES_KEY) {
        throw new Error("kv transient read error");
      }
      const val = store.get(key) ?? null;
      if (val === null) return null;
      if (type === "json") return JSON.parse(val);
      return val;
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

function createMockAssets(files: Record<string, unknown>): Fetcher {
  return {
    async fetch(req: Request | string) {
      const url = typeof req === "string" ? req : req.url;
      const pathname = new URL(url).pathname;
      const name = pathname.replace(/^\/_internal_snap\//, "");
      if (name in files) {
        return new Response(JSON.stringify(files[name]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  } as unknown as Fetcher;
}

const VALID_PAID_EVIDENCE: PaidRechargeEvidence = {
  rechargeOrderRef: "ALIPAY2026122200018899",
  paidAmountCny: 15,
  creditedUsd: 10,
  currency: "CNY",
  verifiedAt: "2026-12-22T12:00:00.000Z",
  walletScope: "exact_domain",
};

describe("Stage 1B: 4x L-A Rate-Override Hardening + Root-Domain Isolation", () => {
  const ADMIN_SECRET = "secret-hardening-test-2026";

  beforeEach(() => {
    resetDataVersionCacheForTests();
    resetCurationCacheForTests();
    resetSnapshotCacheForTests();
    resetRateOverrideCacheForTests();
    resetProcurementCacheForTests();
  });

  function makeEnv(initial?: Record<string, string>, files?: Record<string, unknown>, kvOpts?: { failOverridesGet?: boolean }) {
    const { kv, store } = createMemoryKv(initial, kvOpts);
    const env = {
      DB: createMockDb(),
      AUTH_KV: kv,
      ASSETS: createMockAssets(files ?? {}),
      ADMIN_SECRET,
      SHIELD_SECRET: "shield-hardening-test",
    } as unknown as Env;
    return { env, store };
  }

  describe("1. admin.ts regular rate override (PUT /api/v1/admin/rate-overrides/:domain)", () => {
    it("defaults to L-B when grade/confidence is omitted", async () => {
      const { env } = makeEnv();
      const res = await app.fetch(
        new Request("https://agentied.work/api/v1/admin/rate-overrides/alpha.example.com", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${ADMIN_SECRET}`,
          },
          body: JSON.stringify({ rateCny: 1.5, note: "人工核定" }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; override: { grade: string; rateCny: number; source: string } };
      expect(body.ok).toBe(true);
      expect(body.override.grade).toBe("L-B");
      expect(body.override.rateCny).toBe(1.5);
      expect(body.override.source).toBe("admin_panel");

      const loaded = await loadEvidenceStations(env);
      const ev = lookupEvidenceStation(loaded, "alpha.example.com");
      expect(ev?.rateFlag).toBe("MULTI_SOURCE");
    });

    it("rejects L-A without verifiable paidEvidence with HTTP 400 la_requires_verifiable_paid_evidence", async () => {
      const { env, store } = makeEnv();
      const cases = [
        { rateCny: 1.5, grade: "L-A" },
        { rateCny: 1.5, confidence: "L-A" },
        { rateCny: 1.5, grade: "L-B", rateFlag: "VERIFIED" },
        { rateCny: 1.5, grade: "L-A", evidenceRef: "intel-99999" },
        {
          rateCny: 1.5,
          grade: "L-A",
          paidEvidence: { rechargeOrderRef: "ok", paidAmountCny: 15, creditedUsd: 10 },
        },
        {
          rateCny: 1.5,
          grade: "L-A",
          paidEvidence: { rechargeOrderRef: "manual", paidAmountCny: 15, creditedUsd: 10 },
        },
        {
          rateCny: 1.5,
          grade: "L-A",
          paidEvidence: { rechargeOrderRef: "confirmed", paidAmountCny: 15, creditedUsd: 10 },
        },
        {
          rateCny: 1.5,
          grade: "L-A",
          paidEvidence: { rechargeOrderRef: "intel-shot:alpha.example.com@2026-12-22", paidAmountCny: 15, creditedUsd: 10 },
        },
        {
          rateCny: 1.5,
          grade: "L-A",
          paidEvidence: { rechargeOrderRef: "proc:seedream-5.5", paidAmountCny: 15, creditedUsd: 10 },
        },
        {
          rateCny: 1.5,
          grade: "L-A",
          paidEvidence: { rechargeOrderRef: "stage:gate3_primary", paidAmountCny: 15, creditedUsd: 10 },
        },
        {
          rateCny: 1.5,
          grade: "L-A",
          paidEvidence: { rechargeOrderRef: "ALIPAY2026122200018899", paidAmountCny: 0, creditedUsd: 10 },
        },
        {
          rateCny: 1.5,
          grade: "L-A",
          paidEvidence: { rechargeOrderRef: "ALIPAY2026122200018899", paidAmountCny: 15, creditedUsd: -2 },
        },
        {
          // Rate mismatch: 20 / 10 = 2.0 vs claimed 1.5 (> 5% drift)
          rateCny: 1.5,
          grade: "L-A",
          paidEvidence: { rechargeOrderRef: "ALIPAY2026122200018899", paidAmountCny: 20, creditedUsd: 10 },
        },
      ];

      for (const payload of cases) {
        const res = await app.fetch(
          new Request("https://agentied.work/api/v1/admin/rate-overrides/alpha.example.com", {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${ADMIN_SECRET}`,
            },
            body: JSON.stringify(payload),
          }),
          env,
        );
        expect(res.status).toBe(400);
        const body = (await res.json()) as { ok: boolean; error: string; message: string };
        expect(body.ok).toBe(false);
        expect(body.error).toBe(LA_PAID_EVIDENCE_ERROR_CODE);
        expect(body.message).toContain("L-A");
      }
      expect(store.has(KV_RATE_OVERRIDES_KEY)).toBe(false);
    });

    it("accepts L-A with valid paidEvidence and stores non-secret paidEvidence metadata", async () => {
      const { env } = makeEnv();
      const res = await app.fetch(
        new Request("https://agentied.work/api/v1/admin/rate-overrides/alpha.example.com", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${ADMIN_SECRET}`,
          },
          body: JSON.stringify({
            rateCny: 1.5,
            grade: "L-A",
            paidEvidence: VALID_PAID_EVIDENCE,
            note: "支付宝实充到账核验",
          }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        override: {
          grade: string;
          rateCny: number;
          evidenceRef?: string;
          paidEvidence?: PaidRechargeEvidence;
        };
      };
      expect(body.ok).toBe(true);
      expect(body.override.grade).toBe("L-A");
      expect(body.override.evidenceRef).toBe("ALIPAY2026122200018899");
      expect(body.override.paidEvidence?.paidAmountCny).toBe(15);
      expect(body.override.paidEvidence?.creditedUsd).toBe(10);
      expect(body.override.paidEvidence?.walletScope).toBe("exact_domain");

      const store = await loadLiveRateOverrides(env);
      expect(hasVerifiableLaEvidence(store.entries["alpha.example.com"])).toBe(true);
    });
  });

  describe("2. admin.ts procurement sync (PUT /api/v1/admin/procurement/decisions/:projectId/:domain)", () => {
    const procurementAssets = {
      "procurement-catalog.json": {
        schema: 1,
        generatedAt: "2026-12-22T00:00:00Z",
        projects: [
          {
            meta: {
              id: "claude-pro-bulk",
              modelSlug: "claude-sonnet-5-5",
              title: "Claude 采购专项",
              category: "text",
              runId: "proc-20261222",
              unitLabel: "元/M token",
              officialCallCny: null,
              officialInputCny: 20,
              officialOutputCny: 100,
              maxCallCny: null,
              maxInputCny: 10,
              maxOutputCny: 50,
              monthlyVolume: 100,
              agentiedStatus: "评估中",
              retailPriceNote: "",
              notes: "",
              activeStationsCount: 1,
              traps: [],
              updatedAt: "2026-12-22T00:00:00Z",
            },
            rows: [],
          },
        ],
      },
    };

    it("saves project rate independently, syncs L-B (procurement_manual) without paidEvidence, and never forges L-A from project name", async () => {
      const { env } = makeEnv(undefined, procurementAssets);
      const res = await app.fetch(
        new Request("https://agentied.work/api/v1/admin/procurement/decisions/claude-pro-bulk/supplier.example.com", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${ADMIN_SECRET}`,
          },
          body: JSON.stringify({
            stage: "gate3_primary",
            verifiedRateCny: 1.5,
            syncLiveRateOverride: true,
          }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        decision: { verifiedRateCny: number | null; stage: string };
        liveRateSync: { attempted: boolean; ok: boolean; confidence: string | null; error?: string };
      };
      expect(body.ok).toBe(true);
      expect(body.decision.verifiedRateCny).toBe(1.5);
      expect(body.liveRateSync).toEqual({ attempted: true, ok: true, confidence: "L-B" });

      const overrides = await loadLiveRateOverrides(env);
      const ov = overrides.entries["supplier.example.com"];
      expect(ov?.grade).toBe("L-B");
      expect(ov?.source).toBe("procurement_manual");
      expect(ov?.evidenceRef).toBeUndefined();
    });

    it("rejects forged L-A attempt via procurement sync while keeping project decision saved and returning explicit liveRateSync error", async () => {
      const { env } = makeEnv(undefined, procurementAssets);
      const res = await app.fetch(
        new Request("https://agentied.work/api/v1/admin/procurement/decisions/claude-pro-bulk/forge.example.com", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${ADMIN_SECRET}`,
          },
          body: JSON.stringify({
            stage: "gate3_primary",
            verifiedRateCny: 1.5,
            syncLiveRateOverride: true,
            grade: "L-A",
            paidEvidence: {
              rechargeOrderRef: "proc-claude-pro-bulk",
              paidAmountCny: 15,
              creditedUsd: 10,
            },
          }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        decision: { verifiedRateCny: number | null };
        liveRateSync: { attempted: boolean; ok: boolean; confidence: string | null; error?: string };
      };
      expect(body.ok).toBe(true);
      expect(body.decision.verifiedRateCny).toBe(1.5);
      expect(body.liveRateSync.attempted).toBe(true);
      expect(body.liveRateSync.ok).toBe(false);
      expect(body.liveRateSync.confidence).toBeNull();
      expect(body.liveRateSync.error).toBe(LA_PAID_EVIDENCE_ERROR_CODE);

      const overrides = await loadLiveRateOverrides(env);
      expect(overrides.entries["forge.example.com"]).toBeUndefined();
    });

    it("allows procurement sync to write L-A ONLY when full verifiable paidEvidence is explicitly passed", async () => {
      const { env } = makeEnv(undefined, procurementAssets);
      const res = await app.fetch(
        new Request("https://agentied.work/api/v1/admin/procurement/decisions/claude-pro-bulk/paid-proc.example.com", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${ADMIN_SECRET}`,
          },
          body: JSON.stringify({
            stage: "gate3_primary",
            verifiedRateCny: 1.5,
            syncLiveRateOverride: true,
            paidEvidence: VALID_PAID_EVIDENCE,
          }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        liveRateSync: { attempted: boolean; ok: boolean; confidence: string | null };
      };
      expect(body.liveRateSync).toEqual({ attempted: true, ok: true, confidence: "L-A" });

      const overrides = await loadLiveRateOverrides(env);
      const ov = overrides.entries["paid-proc.example.com"];
      expect(ov?.grade).toBe("L-A");
      expect(ov?.source).toBe("procurement_manual");
      expect(hasVerifiableLaEvidence(ov)).toBe(true);
    });
  });

  describe("3. intel.ts admin screenshot approval (POST /api/v1/sites/:domain/intel)", () => {
    it("writes L-B with source=intel_screenshot and NEVER writes L-A / VERIFIED", async () => {
      const adminToken = "tok-admin-intel-hardening-0123456789abcdef";
      const digestBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(adminToken));
      const tokenHash = Array.from(new Uint8Array(digestBuf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

      const { env } = makeEnv({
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

      const res = await app.fetch(
        new Request("https://agentied.work/api/v1/sites/shot.example.com/intel", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0",
            Origin: "https://agentied.work",
            Referer: "https://agentied.work/site/shot.example.com",
            "Sec-Fetch-Site": "same-origin",
            Cookie: sessionCookie,
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            category: "pricing",
            topupActual: "¥1.5=$1",
            screenshotWebp: "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=",
            walletRedacted: true,
          }),
        }),
        env,
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        ok: boolean;
        liveOverrideApplied: boolean;
        liveOverrideGrade: string | null;
      };
      expect(body.liveOverrideApplied).toBe(true);
      expect(body.liveOverrideGrade).toBe("L-B");

      const overrides = await loadLiveRateOverrides(env);
      const ov = overrides.entries["shot.example.com"];
      expect(ov?.grade).toBe("L-B");
      expect(ov?.source).toBe("intel_screenshot");
      expect(ov?.evidenceRef).toMatch(/^intel-shot:shot\.example\.com@/);
      expect(hasVerifiableLaEvidence(ov)).toBe(false);

      const loaded = await loadEvidenceStations(env);
      const ev = lookupEvidenceStation(loaded, "shot.example.com");
      expect(ev?.rateFlag).toBe("MULTI_SOURCE");
      expect(ev?.rateFlag).not.toBe("VERIFIED");
    });
  });

  describe("4. rate-overrides.ts crowd_consensus runtime guard & KV read-failure safety", () => {
    it("rejects crowd_consensus, intel_screenshot, and procurement_stage attempting L-A at runtime even with paidEvidence", async () => {
      const { env, store } = makeEnv();

      for (const forbiddenSource of ["crowd_consensus", "intel_screenshot", "procurement_stage"] as const) {
        const check = validateLaPaidEvidence({
          source: forbiddenSource,
          rateCny: 1.5,
          paidEvidence: VALID_PAID_EVIDENCE,
        });
        expect(check.ok).toBe(false);
        if (!check.ok) {
          expect(check.error).toBe(LA_PAID_EVIDENCE_ERROR_CODE);
        }

        // Bypass TS narrowing to verify runtime guard has ZERO exemptions
        const res = await upsertLiveRateOverride(env, "crowd-bypass.example.com", {
          rateCny: 1.5,
          grade: "L-A",
          source: forbiddenSource,
          paidEvidence: VALID_PAID_EVIDENCE,
        } as unknown as Parameters<typeof upsertLiveRateOverride>[2]);
        expect(res.ok).toBe(false);
        expect(res.error).toBe(LA_PAID_EVIDENCE_ERROR_CODE);
      }

      expect(store.has(KV_RATE_OVERRIDES_KEY)).toBe(false);
    });

    it("aborts upsert on KV read error instead of wiping existing overrides", async () => {
      const existing = JSON.stringify({
        version: "ro1",
        updatedAt: "2026-12-22T00:00:00.000Z",
        entries: {
          "keep.example.com": {
            rateCny: 1.5,
            minTopupCny: null,
            payments: [],
            trialBonus: null,
            grade: "L-B",
            source: "admin_panel",
            verifiedBy: "admin",
            verifiedAt: "2026-12-22T00:00:00.000Z",
            note: "existing",
          },
        },
      });
      const { env, store } = makeEnv({ [KV_RATE_OVERRIDES_KEY]: existing }, undefined, { failOverridesGet: true });
      const res = await upsertLiveRateOverride(env, "new.example.com", {
        rateCny: 2.0,
        grade: "L-B",
        source: "admin_panel",
      });
      expect(res.ok).toBe(false);
      expect(res.error).toBe("kv_read_failed");
      expect(store.get(KV_RATE_OVERRIDES_KEY)).toBe(existing);
    });
  });

  describe("5. curation.ts root-domain isolation & legacy L-A downgrade", () => {
    it("exact-domain L-A on a.example.com produces VERIFIED on a.example.com and NEVER bleeds onto sibling b.example.com or example.com", async () => {
      const { env } = makeEnv();
      const up = await upsertLiveRateOverride(env, "a.example.com", {
        rateCny: 1.5,
        grade: "L-A",
        source: "admin_panel",
        paidEvidence: VALID_PAID_EVIDENCE,
      });
      expect(up.ok).toBe(true);

      const loaded = await loadEvidenceStations(env);

      const evA = lookupEvidenceStation(loaded, "a.example.com");
      expect(evA?.rateFlag).toBe("VERIFIED");
      expect(evA?.correctedTopupCny).toBe(1.5);
      const evalA = evaluateRateEvidence({ ev: evA, topupPrice: 1.0 });
      expect(evalA.rateFlag).toBe("VERIFIED");
      expect(evalA.rateGrade).toBe("L-A");

      const evB = lookupEvidenceStation(loaded, "b.example.com");
      expect(evB).toBeNull();
      const evalB = evaluateRateEvidence({ ev: evB, topupPrice: 1.0 });
      expect(evalB.rateFlag).not.toBe("VERIFIED");
      expect(evalB.rateGrade).not.toBe("L-A");

      const evRoot = lookupEvidenceStation(loaded, "example.com");
      expect(evRoot).toBeNull();
    });

    it("exact-domain L-A on root domain example.com NEVER bleeds onto subdomain b.example.com", async () => {
      const { env } = makeEnv();
      const up = await upsertLiveRateOverride(env, "example.com", {
        rateCny: 1.5,
        grade: "L-A",
        source: "admin_panel",
        paidEvidence: VALID_PAID_EVIDENCE,
      });
      expect(up.ok).toBe(true);

      const loaded = await loadEvidenceStations(env);
      expect(lookupEvidenceStation(loaded, "example.com")?.rateFlag).toBe("VERIFIED");
      expect(lookupEvidenceStation(loaded, "b.example.com")).toBeNull();
    });

    it("verified_shared_wallet L-A applies ONLY to explicitly listed verifiedDomains and never to unlisted siblings", async () => {
      const { env } = makeEnv();
      const up = await upsertLiveRateOverride(env, "a.example.com", {
        rateCny: 1.5,
        grade: "L-A",
        source: "admin_panel",
        paidEvidence: {
          ...VALID_PAID_EVIDENCE,
          walletScope: "verified_shared_wallet",
          verifiedDomains: ["a.example.com", "b.example.com"],
        },
      });
      expect(up.ok).toBe(true);

      const loaded = await loadEvidenceStations(env);
      expect(lookupEvidenceStation(loaded, "a.example.com")?.rateFlag).toBe("VERIFIED");
      expect(lookupEvidenceStation(loaded, "b.example.com")?.rateFlag).toBe("VERIFIED");
      expect(lookupEvidenceStation(loaded, "c.example.com")).toBeNull();
    });

    it("L-B override on a.example.com never bleeds to b.example.com and never turns any domain into VERIFIED", async () => {
      const { env } = makeEnv();
      const up = await upsertLiveRateOverride(env, "a.example.com", {
        rateCny: 1.2,
        grade: "L-B",
        source: "intel_screenshot",
        evidenceRef: "intel-shot:a.example.com@2026-12-22",
      });
      expect(up.ok).toBe(true);

      const loaded = await loadEvidenceStations(env);
      expect(lookupEvidenceStation(loaded, "a.example.com")?.rateFlag).toBe("MULTI_SOURCE");
      expect(lookupEvidenceStation(loaded, "b.example.com")).toBeNull();
    });

    it("legacy KV L-A entry without paidEvidence NEVER produces VERIFIED or L-A", async () => {
      const legacyKv = JSON.stringify({
        version: "ro-legacy-20261101",
        updatedAt: "2026-11-01T00:00:00.000Z",
        entries: {
          "legacy.example.com": {
            rateCny: 1.5,
            minTopupCny: 10,
            payments: ["alipay"],
            trialBonus: null,
            grade: "L-A",
            source: "admin_free_account",
            verifiedBy: "admin",
            verifiedAt: new Date().toISOString(),
            note: "历史免充截图核定",
            evidenceRef: "intel-shot:legacy.example.com@2026-11-01",
          },
        },
      });
      const { env } = makeEnv({ [KV_RATE_OVERRIDES_KEY]: legacyKv });

      const store = await loadLiveRateOverrides(env);
      expect(store.entries["legacy.example.com"]?.grade).toBe("L-A");
      expect(hasVerifiableLaEvidence(store.entries["legacy.example.com"])).toBe(false);

      const loaded = await loadEvidenceStations(env);
      const ev = lookupEvidenceStation(loaded, "legacy.example.com");
      expect(ev?.rateFlag).toBe("MULTI_SOURCE");
      expect(ev?.rateFlag).not.toBe("VERIFIED");

      const evalRes = evaluateRateEvidence({ ev, topupPrice: 1.0 });
      expect(evalRes.rateFlag).toBe("MULTI_SOURCE");
      expect(evalRes.rateGrade).toBe("L-B");
      expect(evalRes.rateGrade).not.toBe("L-A");

      // And sibling domain does not inherit it either
      expect(lookupEvidenceStation(loaded, "other.example.com")).toBeNull();
    });
  });
});
