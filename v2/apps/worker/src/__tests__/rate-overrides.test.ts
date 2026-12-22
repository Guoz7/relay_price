import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import {
  loadEvidenceStations,
  resetCurationCacheForTests,
  resolveCorrectedTopupScale,
} from "../lib/curation.js";
import {
  deleteLiveRateOverride,
  parseMinTopupToCny,
  parseTopupActualToCny,
  recordCrowdRateVote,
  resetRateOverrideCacheForTests,
  upsertLiveRateOverride,
} from "../lib/rate-overrides.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

function createMemoryKv(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const kv = {
    async get(key: string, type?: string) {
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

function makeStationRow(domain: string, name: string, score: number, topupPrice: number | null) {
  const row: unknown[] = new Array(46).fill(null);
  row[0] = domain;
  row[1] = name;
  row[2] = "A";
  row[3] = score;
  row[4] = 1;
  row[5] = "active";
  row[6] = 0; // not flagged
  row[8] = 99.6;
  row[17] = topupPrice;
  row[18] = "L0";
  row[37] = "2026-12-10T16:00:00Z";
  return row;
}

describe("Live KV Rate Overrides, Crowd Consensus & Admin Rate Queue", () => {
  beforeEach(() => {
    resetDataVersionCacheForTests();
    resetCurationCacheForTests();
    resetSnapshotCacheForTests();
    resetRateOverrideCacheForTests();
  });

  it("strictly parses bilingual topupActual strings and rejects ambiguous warning hints", () => {
    expect(parseTopupActualToCny("¥1=$1")).toBe(1);
    expect(parseTopupActualToCny("实充 ¥1.5=$1")).toBe(1.5);
    expect(parseTopupActualToCny("¥7.3=$1")).toBe(7.3);
    expect(parseTopupActualToCny("1元兑换1美金")).toBe(1);
    expect(parseTopupActualToCny("1.2元/刀")).toBe(1.2);
    expect(parseTopupActualToCny("2 RMB / USD")).toBe(2);
    expect(parseTopupActualToCny("¥1=$5")).toBe(0.2);
    expect(parseTopupActualToCny("10美刀=5.5人民币")).toBe(0.55);
    expect(parseTopupActualToCny("$1=¥7.2")).toBe(7.2);
    expect(parseTopupActualToCny("1:1")).toBe(1);

    // Ambiguous companion warnings MUST return null (never auto-write!)
    expect(parseTopupActualToCny("接口标¥1 / 美元汇¥7.3（请看充值页实付确认）")).toBeNull();
    expect(parseTopupActualToCny("汇率存疑待核对")).toBeNull();
    expect(parseTopupActualToCny("999")).toBeNull();
    expect(parseTopupActualToCny("")).toBeNull();

    expect(parseMinTopupToCny("¥10起充")).toBe(10);
    expect(parseMinTopupToCny("5元起充")).toBe(5);
    expect(parseMinTopupToCny(20)).toBe(20);
  });

  it("enforces 7d+ veteran account & >=2 independent agreement for crowd consensus, and never downgrades admin L-A", async () => {
    const nowMs = Date.parse("2026-12-11T00:00:00Z");
    const oldTs = new Date(nowMs - 14 * 86_400_000).toISOString();
    const newTs = new Date(nowMs - 2 * 86_400_000).toISOString();

    const { kv } = createMemoryKv({
      "u:newbie@example.com": JSON.stringify({ username: "newbie@example.com", created_at: newTs }),
      "u:vet1@example.com": JSON.stringify({ username: "vet1@example.com", created_at: oldTs }),
      "u:vet2@example.com": JSON.stringify({ username: "vet2@example.com", created_at: oldTs }),
    });
    const env = { DB: createMockDb(), AUTH_KV: kv } as unknown as Env;

    // 1) Brand new account (<7d) is ineligible
    const rNew = await recordCrowdRateVote(env, "packyapi.com", {
      username: "newbie@example.com",
      rateCny: 1.0,
      nowMs,
    });
    expect(rNew.eligible).toBe(false);
    expect(rNew.promoted).toBe(false);

    // 2) First veteran vote -> recorded, not yet promoted (1/2)
    const r1 = await recordCrowdRateVote(env, "packyapi.com", {
      username: "vet1@example.com",
      rateCny: 1.0,
      minTopupCny: 10,
      payments: ["支付宝"],
      nowMs,
    });
    expect(r1.eligible).toBe(true);
    expect(r1.agreeingUsers).toBe(1);
    expect(r1.promoted).toBe(false);

    // 3) Same user voting twice still counts as 1
    const r1Dup = await recordCrowdRateVote(env, "packyapi.com", {
      username: "vet1@example.com",
      rateCny: 1.0,
      nowMs,
    });
    expect(r1Dup.agreeingUsers).toBe(1);
    expect(r1Dup.promoted).toBe(false);

    // 4) Second independent veteran agreeing within +-8% -> promotes to L-B MULTI_SOURCE!
    const r2 = await recordCrowdRateVote(env, "packyapi.com", {
      username: "vet2@example.com",
      rateCny: 1.02,
      nowMs,
    });
    expect(r2.eligible).toBe(true);
    expect(r2.agreeingUsers).toBe(2);
    expect(r2.promoted).toBe(true);
    expect(r2.effectiveRateCny).toBe(1.01);

    // Verify loadEvidenceStations immediately reflects L-B MULTI_SOURCE
    const loaded = await loadEvidenceStations(env);
    const rec = loaded.byDomain.get("packyapi.com");
    expect(rec?.rateFlag).toBe("MULTI_SOURCE");
    expect(rec?.correctedTopupCny).toBe(1.01);
    expect(rec?.minTopupCny).toBe(10);

    // 5) Admin upgrades to L-A VERIFIED with verifiable paidEvidence; subsequent crowd consensus CANNOT downgrade L-A!
    await upsertLiveRateOverride(env, "packyapi.com", {
      rateCny: 1.0,
      grade: "L-A",
      source: "admin_panel",
      verifiedBy: "admin",
      evidenceRef: "ORD-20261211-0001",
      paidEvidence: {
        rechargeOrderRef: "ORD-20261211-0001",
        paidAmountCny: 10,
        creditedUsd: 10,
        currency: "CNY",
        walletScope: "exact_domain",
      },
    });
    const rAfterAdmin = await recordCrowdRateVote(env, "packyapi.com", {
      username: "vet2@example.com",
      rateCny: 1.0,
      nowMs,
    });
    expect(rAfterAdmin.promoted).toBe(false);

    const loadedAdmin = await loadEvidenceStations(env);
    expect(loadedAdmin.byDomain.get("packyapi.com")?.rateFlag).toBe("VERIFIED");
    expect(loadedAdmin.byDomain.get("packyapi.com")?.correctedTopupCny).toBe(1.0);
  });

  it("end-to-end: admin intel submission & /admin/rate-queue + /admin/rate-overrides immediately update evidence & rescale quotes", async () => {
    const adminToken = "tok_admin_live_override_test_0123456789abcdef";
    const digestBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(adminToken));
    const tokenHash = Array.from(new Uint8Array(digestBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const { kv } = createMemoryKv({
      [`s:${tokenHash}`]: JSON.stringify({
        username: "admin@agentied.work",
        expires_at: "2099-01-01T00:00:00Z",
        created_at: "2026-01-01T00:00:00Z",
      }),
    });

    const assets = createMockAssets({
      "stations.json": {
        rows: [
          makeStationRow("packyapi.com", "PackyAPI", 73.7, 1.0),
          makeStationRow("chatfire.cn", "接JieAPI", 73.5, 1.0),
          makeStationRow("verified.example", "VerifiedAI", 75.0, 1.0),
        ],
      },
      "evidence-stations.json": {
        schema: 3,
        trackedModels: ["claude-sonnet-5-5"],
        s: {
          "packyapi.com": [null, "2026-12-10T12:00:00", "OPEN", null, "2026-12-10T12:00:00", "USD_FX_CONFLICT", 7.0, "UNKNOWN", 0, [], "BASIC", "文档", null, "2026-12-10T12:00:00", null],
          "chatfire.cn": [null, "2026-12-10T12:00:00", "OPEN", null, "2026-12-10T12:00:00", "USD_FX_CONFLICT", 7.3, "UNKNOWN", 0, [], "BASIC", "文档", null, "2026-12-10T12:00:00", null],
          "verified.example": [10, "2026-12-10T12:00:00", "OPEN", null, "2026-12-10T12:00:00", "MULTI_SOURCE", 1.0, "LOW_ENTRY", 0, ["alipay"], "FULL", "QQ群 · 文档", null, "2026-12-10T12:00:00", null],
        },
      },
      "evidence-m-claude-sonnet-5-5.json": {
        "packyapi.com": ["claude-sonnet-5-5", 1, ["anthropic"], 1, []],
        "chatfire.cn": ["claude-sonnet-5-5", 1, ["anthropic"], 1, []],
        "verified.example": ["claude-sonnet-5-5", 1, ["anthropic"], 1, []],
      },
    });

    const env = {
      DB: createMockDb(),
      AUTH_KV: kv,
      ASSETS: assets,
      ADMIN_SECRET: "secret-test-admin",
      SHIELD_SECRET: "shield-test-secret",
    } as unknown as Env;

    // 1) GET /api/v1/admin/rate-queue returns BOTH unverified flagship Top 30 stations
    const q1 = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/rate-queue", {
        headers: { Authorization: "Bearer secret-test-admin" },
      }),
      env,
    );
    expect(q1.status).toBe(200);
    const q1Body = (await q1.json()) as {
      ok: boolean;
      summary: { flagshipTop30Pending: number; liveOverridesCount: number };
      queue: Array<{ domain: string; inFlagshipTop30: boolean }>;
    };
    expect(q1Body.summary.flagshipTop30Pending).toBe(2);
    expect(q1Body.queue.map((r) => r.domain)).toEqual(["packyapi.com", "chatfire.cn"]);
    expect(q1Body.queue[0]!.inFlagshipTop30).toBe(true);

    // 2) Admin submits free-account inspection with redacted screenshot via POST /api/v1/sites/packyapi.com/intel
    // Screenshots are supporting material (L-B / intel_screenshot), NEVER L-A / VERIFIED.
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
    const setCookie = pingRes.headers.get("set-cookie") || "";
    const sessionCookie = setCookie.split(";")[0] || "";

    const intelRes = await app.fetch(
      new Request("https://agentied.work/api/v1/sites/packyapi.com/intel", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0",
          Origin: "https://agentied.work",
          Referer: "https://agentied.work/model/claude-sonnet-5-5",
          "Sec-Fetch-Site": "same-origin",
          Cookie: sessionCookie,
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          category: "pricing",
          topupActual: "¥1.5=$1",
          minTopup: "¥10起充",
          payments: ["支付宝"],
          registerGate: "直接注册",
          trialBonus: "免费新号实测余额 $0.2",
          lineTags: [],
          notes: "[免费账号一手实测] 钱包页实付 1.5元=1美元",
          screenshotWebp: "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=",
          walletRedacted: true,
        }),
      }),
      env,
    );
    expect(intelRes.status).toBe(201);
    const intelBody = (await intelRes.json()) as {
      ok: boolean;
      liveOverrideApplied: boolean;
      liveOverrideGrade: string;
      effectiveRateCny: number;
    };
    expect(intelBody.liveOverrideApplied).toBe(true);
    expect(intelBody.liveOverrideGrade).toBe("L-B");
    expect(intelBody.effectiveRateCny).toBe(1.5);

    // Verify evidence overlay & quote rescaling immediately reflect 1.5x as L-B MULTI_SOURCE (not VERIFIED)
    const evAfter = await loadEvidenceStations(env);
    const packyEv = evAfter.byDomain.get("packyapi.com");
    expect(packyEv?.rateFlag).toBe("MULTI_SOURCE");
    expect(packyEv?.correctedTopupCny).toBe(1.5);
    expect(packyEv?.trialGrade).toBe("FREE");
    const scaled = resolveCorrectedTopupScale(1.0, packyEv);
    expect(scaled.effectiveTopupPrice).toBe(1.5);
    expect(scaled.scale).toBeCloseTo(1.5, 4);

    // 3) Admin quick-verify chatfire.cn via PUT /api/v1/admin/rate-overrides/chatfire.cn
    const putRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/rate-overrides/chatfire.cn", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer secret-test-admin",
        },
        body: JSON.stringify({
          rateCny: 7.2,
          minTopupCny: 20,
          note: "免费号实测按美元汇率充",
          evidenceRef: "intel-7001",
        }),
      }),
      env,
    );
    expect(putRes.status).toBe(200);

    // 4) Queue is now EMPTY (0 flagshipTop30Pending) and overrides lists both stations!
    const q2 = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/rate-queue", {
        headers: { Authorization: "Bearer secret-test-admin" },
      }),
      env,
    );
    const q2Body = (await q2.json()) as {
      summary: { flagshipTop30Pending: number; liveOverridesCount: number };
      queue: unknown[];
      overrides: Array<{ domain: string; rateCny: number }>;
    };
    expect(q2Body.summary.flagshipTop30Pending).toBe(0);
    expect(q2Body.summary.liveOverridesCount).toBe(2);
    expect(q2Body.queue.length).toBe(0);

    // 5) DELETE /api/v1/admin/rate-overrides/chatfire.cn reverts it back to USD_FX_CONFLICT
    const delRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/rate-overrides/chatfire.cn", {
        method: "DELETE",
        headers: { Authorization: "Bearer secret-test-admin" },
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    const evReverted = await loadEvidenceStations(env);
    expect(evReverted.byDomain.get("chatfire.cn")?.rateFlag).toBe("USD_FX_CONFLICT");

    // Clean up helper check
    const delMiss = await deleteLiveRateOverride(env, "chatfire.cn");
    expect(delMiss.removed).toBe(false);
  });
});
