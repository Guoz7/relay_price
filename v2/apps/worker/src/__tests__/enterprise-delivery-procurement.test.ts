import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import {
  loadEnterpriseDeliverySnapshot,
  loadProcurementWorkspace,
  resetProcurementCacheForTests,
  summarizeSanitizedSupplyPool,
  type EnterpriseDeliveryRecord,
} from "../lib/procurement-store.js";
import { resetRateOverrideCacheForTests } from "../lib/rate-overrides.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

function createMemoryKv(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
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
}

function createZeroReadDb(): D1Database {
  const err = new Error("D1 must not be required for snapshot-backed procurement loading");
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

function createMockAssets(
  files: Record<string, { body: string; contentType?: string; status?: number } | unknown>,
  onFetch?: (pathname: string) => void,
): Fetcher {
  return {
    async fetch(req: Request | string) {
      const url = typeof req === "string" ? req : req.url;
      const pathname = new URL(url).pathname;
      onFetch?.(pathname);
      const name = pathname.replace(/^\/_internal_snap\//, "");
      if (name in files) {
        const entry = files[name];
        if (entry && typeof entry === "object" && "body" in entry && typeof (entry as { body: unknown }).body === "string") {
          const raw = entry as { body: string; contentType?: string; status?: number };
          return new Response(raw.body, {
            status: raw.status ?? 200,
            headers: { "Content-Type": raw.contentType ?? "application/json" },
          });
        }
        return new Response(JSON.stringify(entry), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  } as unknown as Fetcher;
}

function makeBaseRow(domain: string, contact = "") {
  return {
    domain,
    rank: 1,
    score: 86,
    tier: "Stage 2.5 已登核实",
    kind: "token" as const,
    group: "gpt-pro",
    rawModel: "gpt-6.3-astra",
    callCny: null,
    inCny: 2.1,
    outCny: 8.4,
    cacheCny: 0.5,
    rateGrade: "L-A",
    walletRate: 1.0,
    loggedIn: true,
    modelMissingPostLogin: false,
    testKeyReady: true,
    testKeyGroup: "gpt-pro",
    shotsCaptured: 2,
    verifiedNote: "登录实核",
    uptime30d: 99.8,
    medianMs: 420,
    domainAgeDays: 420,
    modelCount: 220,
    trafficRank: 48000,
    clusterId: "independent",
    onboardingGate: "AUTO",
    minTopupCny: 10,
    payMethods: "alipay, wechat",
    contact,
    notice: "",
  };
}

const ENTERPRISE_READY_RECORD: EnterpriseDeliveryRecord = {
  traffic: {
    tier: "mega",
    label: "超大盘",
    rank: 48000,
    reqs24h: 1_250_000,
    sr24h: 99.6,
    weekTokens: 980_000_000_000,
    ageDays: 420,
    clusterSize: 3,
  },
  antiDowngrade: {
    status: "pass",
    model: "gpt-6.3-astra",
    echoModel: "gpt-6.3-astra-2026-11-01",
    rtLow: 13,
    rtHigh: 40,
    iqPassed: 2,
    iqTotal: 2,
    source: "gpt-probe-v2",
    probedAt: "2026-12-21T06:00:00Z",
    reason: null,
  },
  billing: {
    status: "pass",
    ratio: 1.0,
    errorStillCharged: false,
    context16kOk: true,
    toolCallOk: true,
    promptCacheHit: true,
    probedAt: "2026-12-21T06:05:00Z",
  },
  stress: {
    status: "pass",
    maxConcurrencyPassed: 15,
    maxConcurrencyTested: 15,
    rateLimit429At: null,
    measuredTpm: 86_000,
    measuredAggTps: 612,
    p50Ms: 920,
    p95Ms: 1840,
    ttftP50Ms: 310,
    l1Concurrency: 50,
    channelMonitorCount: 12,
    probedAt: "2026-12-21T06:10:00Z",
  },
  stability: {
    status: "pass",
    uptime30d: 99.9,
    peakRate: 99.7,
    peakMedianMs: 460,
    peakDropPct: 0.2,
    sr24h: 99.6,
    statusPage24h: 100,
    priceHikes90d: 0,
  },
  contacts: {
    hasContact: true,
    wechat: ["owner_wx_88"],
    qq: ["1091206273"],
    telegram: ["owner_tg_ops"],
    supportUrl: "https://support.alpha.example/chat",
    shopUrl: "https://shop.alpha.example",
    docsUrl: "https://docs.alpha.example",
  },
  delivery: {
    score: 6,
    maxScore: 6,
    verdict: "enterprise_ready",
    passedGates: ["traffic", "anti_downgrade", "billing", "stress", "stability", "contacts"],
    failedGates: [],
    vetoReasons: [],
  },
};

const VETO_RECORD: EnterpriseDeliveryRecord = {
  traffic: { tier: "small", rank: null, reqs24h: 1200 },
  antiDowngrade: {
    status: "fail",
    model: "gpt-6.3-astra",
    echoModel: "gpt-4o-mini",
    rtLow: 0,
    rtHigh: 0,
    iqPassed: 0,
    iqTotal: 2,
    reason: "回显降级为 mini",
  },
  billing: { status: "fail", ratio: 16, errorStillCharged: true },
  stress: { status: "fail", maxConcurrencyPassed: 0, maxConcurrencyTested: 3, rateLimit429At: 3 },
  stability: { status: "warn", peakRate: 84.2, priceHikes90d: 2 },
  contacts: { hasContact: false, wechat: [], qq: [], telegram: [] },
  delivery: {
    score: 0,
    maxScore: 6,
    verdict: "veto_rejected",
    passedGates: [],
    failedGates: ["anti_downgrade", "billing", "stress"],
    vetoReasons: ["降智", "暗倍 16×"],
  },
};

describe("Enterprise Delivery 6-Dimension Procurement Integration", () => {
  const ADMIN_SECRET = "test-admin-secret-ent-18c";

  beforeEach(() => {
    resetDataVersionCacheForTests();
    resetCurationCacheForTests();
    resetSnapshotCacheForTests();
    resetRateOverrideCacheForTests();
    resetProcurementCacheForTests();
  });

  function buildEnv(files: Record<string, unknown>, onFetch?: (pathname: string) => void): Env {
    return {
      DB: createZeroReadDb(),
      AUTH_KV: createMemoryKv(),
      ASSETS: createMockAssets(files, onFetch),
      ADMIN_SECRET,
      SITE_NAME: "RelayPrice",
      SITE_ORIGIN: "https://relay.example",
      USD_CNY_RATE: "7.3",
      OFFICIAL_PLAN_CNY: "145",
    };
  }

  it("attaches enterprise 6-dimension delivery records to procurement rows and backfills contact only when empty", async () => {
    const fetchLog: string[] = [];
    const env = buildEnv(
      {
        "procurement-catalog.json": {
          schema: 1,
          generatedAt: "2026-12-21T07:00:00Z",
          projects: [
            {
              meta: {
                id: "gpt-6.3-astra",
                modelSlug: "gpt-6.3-astra",
                title: "GPT-6.3 Astra 企业直采",
                category: "text",
                runId: "proc-gpt63-20261221",
                unitLabel: "元/M token",
                officialCallCny: null,
                officialInputCny: 18,
                officialOutputCny: 72,
                maxCallCny: null,
                maxInputCny: 5,
                maxOutputCny: 20,
                monthlyVolume: 500,
                agentiedStatus: "扩充高并发主备",
                retailPriceNote: "",
                notes: "",
                activeStationsCount: 3,
                traps: [],
                updatedAt: "2026-12-21T07:00:00Z",
              },
              rows: [
                makeBaseRow("alpha-gpt.example", ""),
                makeBaseRow("kept-contact.example", "已有大客户经理: 张总 13800000000"),
                makeBaseRow("bad-relay.example", ""),
              ],
            },
          ],
        },
        "enterprise-delivery.json": {
          schema: 1,
          generatedAt: "2026-12-21T07:00:00Z",
          byDomain: {
            "ALPHA-GPT.EXAMPLE": ENTERPRISE_READY_RECORD,
            "kept-contact.example": {
              contacts: {
                hasContact: true,
                wechat: ["should_not_overwrite"],
                telegram: ["@ignored_when_existing"],
              },
              delivery: { score: 4, maxScore: 6, verdict: "partial_verified" },
            },
            "bad-relay.example": VETO_RECORD,
          },
        },
      },
      (p) => fetchLog.push(p),
    );

    const ws = await loadProcurementWorkspace(env, "gpt-6.3-astra");
    expect(ws.rows).toHaveLength(3);

    const alpha = ws.rows.find((r) => r.domain === "alpha-gpt.example");
    expect(alpha?.enterprise?.delivery?.verdict).toBe("enterprise_ready");
    expect(alpha?.enterprise?.antiDowngrade?.status).toBe("pass");
    expect(alpha?.enterprise?.antiDowngrade?.rtHigh).toBe(40);
    expect(alpha?.enterprise?.stress?.measuredTpm).toBe(86_000);
    expect(alpha?.enterprise?.stress?.maxConcurrencyPassed).toBe(15);
    expect(alpha?.enterprise?.billing?.promptCacheHit).toBe(true);
    expect(alpha?.enterprise?.stability?.peakRate).toBe(99.7);
    expect(alpha?.contact).toBe(
      "微信:owner_wx_88 / QQ群:1091206273 / TG:@owner_tg_ops / 客服:https://support.alpha.example/chat",
    );

    const kept = ws.rows.find((r) => r.domain === "kept-contact.example");
    expect(kept?.contact).toBe("已有大客户经理: 张总 13800000000");
    expect(kept?.enterprise?.delivery?.verdict).toBe("partial_verified");

    const bad = ws.rows.find((r) => r.domain === "bad-relay.example");
    expect(bad?.enterprise?.delivery?.verdict).toBe("veto_rejected");
    expect(bad?.enterprise?.billing?.ratio).toBe(16);
    expect(bad?.contact).toBe("");

    // Second load hits 60s in-memory cache without re-fetching enterprise-delivery.json
    const beforeCount = fetchLog.filter((p) => p.endsWith("enterprise-delivery.json")).length;
    expect(beforeCount).toBe(1);
    await loadEnterpriseDeliverySnapshot(env);
    const afterCount = fetchLog.filter((p) => p.endsWith("enterprise-delivery.json")).length;
    expect(afterCount).toBe(1);

    // Cache resets cleanly
    resetProcurementCacheForTests();
    await loadEnterpriseDeliverySnapshot(env);
    expect(fetchLog.filter((p) => p.endsWith("enterprise-delivery.json")).length).toBe(2);

    // Admin API exposes enterprise data while public sanitized supply pool never leaks contacts or domains
    const apiRes = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement?project=gpt-6.3-astra", {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(apiRes.status).toBe(200);
    const apiJson = (await apiRes.json()) as {
      rows: Array<{ domain: string; contact: string; enterprise?: EnterpriseDeliveryRecord | null }>;
    };
    const apiAlpha = apiJson.rows.find((r) => r.domain === "alpha-gpt.example");
    expect(apiAlpha?.enterprise?.stress?.measuredTpm).toBe(86_000);
    expect(apiAlpha?.contact).toContain("微信:owner_wx_88");

    const sanitized = await summarizeSanitizedSupplyPool(env);
    const sanitizedText = JSON.stringify(sanitized);
    expect(sanitizedText).not.toContain("owner_wx_88");
    expect(sanitizedText).not.toContain("1091206273");
    expect(sanitizedText).not.toContain("alpha-gpt.example");
  });

  it("gracefully falls back to empty map when enterprise-delivery.json is missing, HTML, or invalid JSON", async () => {
    // Case 1: 404 absent
    const envMissing = buildEnv({
      "procurement-catalog.json": {
        schema: 1,
        generatedAt: "2026-12-21T07:00:00Z",
        projects: [
          {
            meta: {
              id: "gpt-fallback",
              modelSlug: "gpt-6.3-astra",
              title: "Fallback Test",
              category: "text",
              runId: "run-fallback",
              unitLabel: "元/M token",
              officialCallCny: null,
              officialInputCny: 18,
              officialOutputCny: 72,
              maxCallCny: null,
              maxInputCny: 5,
              maxOutputCny: 20,
              monthlyVolume: 100,
              agentiedStatus: "",
              retailPriceNote: "",
              notes: "",
              activeStationsCount: 1,
              traps: [],
              updatedAt: "2026-12-21T07:00:00Z",
            },
            rows: [makeBaseRow("unprobed.example", "")],
          },
        ],
      },
    });

    expect(await loadEnterpriseDeliverySnapshot(envMissing)).toEqual({});
    const ws = await loadProcurementWorkspace(envMissing, "gpt-fallback");
    expect(ws.rows).toHaveLength(1);
    expect(ws.rows[0]?.enterprise).toBeNull();
    expect(ws.rows[0]?.contact).toBe("");

    // Case 2: SPA HTML fallback
    resetProcurementCacheForTests();
    const envHtml = buildEnv({
      "enterprise-delivery.json": {
        body: "<!doctype html><html><body>SPA</body></html>",
        contentType: "text/html; charset=utf-8",
        status: 200,
      },
    });
    expect(await loadEnterpriseDeliverySnapshot(envHtml)).toEqual({});

    // Case 3: Malformed JSON
    resetProcurementCacheForTests();
    const envBroken = buildEnv({
      "enterprise-delivery.json": {
        body: "{broken-json",
        contentType: "application/json",
        status: 200,
      },
    });
    expect(await loadEnterpriseDeliverySnapshot(envBroken)).toEqual({});
  });

  it("blocks external HTTP visitors from reading /_internal_snap/enterprise-delivery.json with 403", async () => {
    const env = buildEnv({
      "enterprise-delivery.json": {
        schema: 1,
        byDomain: { "alpha-gpt.example": ENTERPRISE_READY_RECORD },
      },
    });
    const res = await app.fetch(new Request("https://relay.example/_internal_snap/enterprise-delivery.json"), env);
    expect(res.status).toBe(403);
  });
});
