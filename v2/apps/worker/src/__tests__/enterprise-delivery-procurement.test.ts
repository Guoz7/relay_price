import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import {
  isUnconfiguredPlaceholderPrice,
  loadEnterpriseDeliverySnapshot,
  loadProcurementWorkspace,
  loadPublicVerificationLayers,
  resetProcurementCacheForTests,
  summarizeSanitizedSupplyPool,
  type EnterpriseDeliveryRecord,
  type EnterpriseT3UpgradePlan,
  type EnterpriseTierFunnel,
  type PublicVerificationLayers,
} from "../lib/procurement-store.js";
import { resetRateOverrideCacheForTests } from "../lib/rate-overrides.js";
import { createSessionCookieHeader, encodeSiteToken, resetApiRateLimitForTests } from "../lib/shield.js";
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
    resetApiRateLimitForTests();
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

  it("loadPublicVerificationLayers returns sanitized PublicVerificationLayers for T0/T2/T3 with zero contact, clusterId, nextAction, or raw-domain leakage", async () => {
    const t0Station: EnterpriseDeliveryRecord = {
      traffic: { tier: "medium", label: "中盘", sr24h: 99.1, ageDays: 210, clusterSize: 2 },
      stability: { status: "pass", uptime30d: 98.4, peakRate: 97.5 },
      contacts: {
        hasContact: true,
        wechat: ["wx_t0_secret_01"],
        qq: ["8899001122"],
        telegram: ["@tg_t0_hidden"],
        supportUrl: "https://support.t0-station.example/help",
        shopUrl: "https://shop.t0-station.example",
        docsUrl: "https://docs.t0-station.example",
      },
      delivery: { score: 2, maxScore: 6, verdict: "unprobed", passedGates: ["traffic", "stability"], failedGates: [], vetoReasons: [] },
      verification: {
        tier: "T0",
        tierLevel: 0,
        tierLabel: "T0 公开基线",
        clusterId: "cluster_t0_secret_99",
        clusterSize: 2,
        isClusterPrimary: true,
        layers: {
          t0: { done: true, summary: "公开基线 t0-station.example 30日可用 98.4%" },
          t1: { done: false, summary: "待登录核验 mirror-t0.relay.top 汇率" },
          t2: { done: false, summary: "未开展免付费实探" },
          t3: { done: false, summary: "未开展付费深测" },
        },
        headline: "仅完成 t0-station.example 公开观测，联系微信:wx_t0_secret_01",
        blindspots: ["未验证防降智（所属 cluster_t0_secret_99）", "访问 https://docs.t0-station.example 待核"],
        nextAction: "python tools/probe_paid.py --domain t0-station.example --budget 10",
        nextCostCny: 10,
        nextCostSource: "min_topup",
      },
    };

    const t2Station: EnterpriseDeliveryRecord = {
      ...ENTERPRISE_READY_RECORD,
      verification: {
        tier: "T2",
        tierLevel: 2,
        tierLabel: "T2 能力实探",
        clusterId: "cluster_t2_alpha",
        clusterSize: 3,
        isClusterPrimary: true,
        layers: {
          t0: { done: true, summary: "超大盘 · 30日可用 99.9%" },
          t1: { done: true, summary: "L1 并发 50 · 通道 12 路" },
          t2: { done: true, summary: "gpt-6.3-astra 防降智通过 · 15路并发" },
          t3: { done: false, summary: "待 10 元付费深测确认 32K" },
        },
        headline: "已完成 T2 实探，支持 gpt-6.3-astra 与 99.7% 晚高峰",
        blindspots: ["尚未付费实测 32K 上下文"],
        nextAction: "topup 10 CNY and run paid_verify",
        nextCostCny: 10,
        nextCostSource: "min_topup",
      },
    };

    const t3Station: EnterpriseDeliveryRecord = {
      traffic: { tier: "mega", label: "超大盘", rank: 12000, reqs24h: 2_500_000, sr24h: 99.8, weekTokens: 1_800_000_000_000, ageDays: 600, clusterSize: 4 },
      antiDowngrade: { status: "pass", model: "claude-sonnet-5-5", reason: null },
      billing: { status: "pass", ratio: 1.0, promptCacheHit: true },
      stress: { status: "pass", maxConcurrencyPassed: 20, rateLimit429At: 40, measuredTpm: 120_000, measuredAggTps: 810 },
      stability: { status: "pass", uptime30d: 99.95, peakRate: 99.6 },
      contacts: {
        hasContact: true,
        wechat: ["wx_t3_vip_owner"],
        qq: ["9988776655"],
        telegram: ["tg_t3_vip_ops"],
        supportUrl: "https://support.t3-paid.example/chat",
        shopUrl: "https://shop.t3-paid.example",
        docsUrl: "https://docs.t3-paid.example",
      },
      delivery: { score: 6, maxScore: 6, verdict: "enterprise_ready", passedGates: ["traffic", "anti_downgrade", "billing", "stress", "stability", "contacts"], failedGates: [], vetoReasons: [] },
      verification: {
        tier: "T3",
        tierLevel: 3,
        tierLabel: "T3 付费实测",
        clusterId: "cluster_t3_internal_07",
        clusterSize: 4,
        isClusterPrimary: true,
        layers: {
          t0: { done: true, summary: "超大盘 · 晚高峰 99.6%" },
          t1: { done: true, summary: "登态分组与充值入口已核" },
          t2: { done: true, summary: "防降智与计费倍率 1.0× 通过" },
          t3: { done: true, summary: "实付 ¥1.0/$ · 32K 与缓存命中通过" },
        },
        headline: "全链路 T3 付费实测通过（含 32K 与缓存实扣）",
        blindspots: [],
        nextAction: "promote to T4 production monitor",
        nextCostCny: 0,
        nextCostSource: "already_verified",
      },
      paidVerify: {
        status: "pass",
        probedAt: "2026-12-21T08:00:00Z",
        model: "claude-sonnet-5-5",
        group: "official-direct",
        topupCny: 10,
        creditedUsd: 10,
        effectiveRateCnyPerUsd: 1.0,
        rateMatchesClaimed: true,
        antiDowngradeStatus: "pass",
        context32kOk: true,
        cacheHitVerified: true,
        cacheBillingDiscountOk: true,
        maxConcurrencyPassed: 30,
        sustainedTpm: 165_000,
        sustainedAggTps: 980,
        spendUsd: 0.42,
      },
    };

    const fetchLog: string[] = [];
    const env = buildEnv(
      {
        "enterprise-delivery.json": {
          schema: 2,
          generatedAt: "2026-12-21T09:00:00Z",
          byDomain: {
            "t0-station.example": t0Station,
            "t2-station.example": t2Station,
            "T3-PAID.EXAMPLE": t3Station,
          },
        },
      },
      (p) => fetchLog.push(p),
    );

    const r0 = await loadPublicVerificationLayers(env, "t0-station.example");
    const r2 = await loadPublicVerificationLayers(env, "t2-station.example");
    const r3 = await loadPublicVerificationLayers(env, "t3-paid.example");
    const rMissing = await loadPublicVerificationLayers(env, "does-not-exist.example");

    // Reuses 60s memo: only 1 ASSETS fetch across all 4 calls, 0 D1 reads
    expect(fetchLog.filter((p) => p.endsWith("enterprise-delivery.json"))).toHaveLength(1);
    expect(rMissing).toBeNull();

    // T0 assertions + strict scrubbing
    expect(r0).not.toBeNull();
    expect(r0!.tier).toBe("T0");
    expect(r0!.tierLevel).toBe(0);
    expect(r0!.deliveryVerdict).toBe("untested");
    expect(r0!.deliveryScore).toBe(2);
    expect(r0!.deliveryMaxScore).toBe(6);
    expect(r0!.clusterSize).toBe(2);
    expect(r0!.layers.t0.done).toBe(true);
    expect(r0!.layers.t3.done).toBe(false);
    expect(r0!.metrics.uptime30d).toBe(98.4);
    expect(r0!.metrics.peakRate).toBe(97.5);
    expect(r0!.metrics.antiDowngradeStatus).toBeNull();

    // T2 assertions (preserves model names & percentages while omitting internal fields)
    expect(r2).not.toBeNull();
    expect(r2!.tier).toBe("T2");
    expect(r2!.tierLevel).toBe(2);
    expect(r2!.deliveryVerdict).toBe("enterprise_ready");
    expect(r2!.layers.t2.summary).toContain("gpt-6.3-astra");
    expect(r2!.headline).toContain("gpt-6.3-astra");
    expect(r2!.headline).toContain("99.7%");
    expect(r2!.metrics.antiDowngradeStatus).toBe("pass");
    expect(r2!.metrics.antiDowngradeModel).toBe("gpt-6.3-astra");
    expect(r2!.metrics.maxConcurrencyPassed).toBe(15);
    expect(r2!.metrics.measuredAggTps).toBe(612);
    expect(r2!.metrics.measuredTpm).toBe(86_000);
    expect(r2!.metrics.billingRatio).toBe(1.0);
    expect(r2!.metrics.cacheHitVerified).toBe(true);

    // T3 assertions (paidVerify overrides concurrency/TPM/TPS and fills 32k/effectiveTopupRate)
    expect(r3).not.toBeNull();
    expect(r3!.tier).toBe("T3");
    expect(r3!.tierLevel).toBe(3);
    expect(r3!.deliveryVerdict).toBe("enterprise_ready");
    expect(r3!.clusterSize).toBe(4);
    expect(r3!.layers.t3.done).toBe(true);
    expect(r3!.metrics.maxConcurrencyPassed).toBe(30);
    expect(r3!.metrics.measuredTpm).toBe(165_000);
    expect(r3!.metrics.measuredAggTps).toBe(980);
    expect(r3!.metrics.rateLimit429At).toBe(40);
    expect(r3!.metrics.context32kOk).toBe(true);
    expect(r3!.metrics.cacheHitVerified).toBe(true);
    expect(r3!.metrics.effectiveTopupRate).toBe(1.0);

    // Zero leakage of contacts, clusterId, nextAction, nextCostCny, spendUsd, or raw domains
    for (const item of [r0!, r2!, r3!]) {
      const obj = item as unknown as Record<string, unknown>;
      expect("contacts" in obj).toBe(false);
      expect("clusterId" in obj).toBe(false);
      expect("nextAction" in obj).toBe(false);
      expect("nextCostCny" in obj).toBe(false);
      expect("nextCostSource" in obj).toBe(false);
      expect("paidVerify" in obj).toBe(false);
      expect("spendUsd" in obj).toBe(false);
    }

    const serialized = JSON.stringify([r0, r2, r3]);
    for (const forbidden of [
      "wx_t0_secret_01",
      "8899001122",
      "tg_t0_hidden",
      "owner_wx_88",
      "1091206273",
      "owner_tg_ops",
      "wx_t3_vip_owner",
      "9988776655",
      "tg_t3_vip_ops",
      "support.t0-station.example",
      "shop.t0-station.example",
      "docs.t0-station.example",
      "support.alpha.example",
      "support.t3-paid.example",
      "cluster_t0_secret_99",
      "cluster_t2_alpha",
      "cluster_t3_internal_07",
      "t0-station.example",
      "mirror-t0.relay.top",
      "t2-station.example",
      "t3-paid.example",
      "probe_paid.py",
      "topup 10 CNY",
      "promote to T4",
    ]) {
      expect(serialized, `PublicVerificationLayers leaked "${forbidden}"`).not.toContain(forbidden);
    }
  });

  it("stays backward-compatible when enterprise-delivery.json lacks verification, tierFunnel, and t3UpgradePlan", async () => {
    const legacyT0: EnterpriseDeliveryRecord = {
      traffic: { tier: "medium", label: "中盘", sr24h: 99.7, ageDays: 300, clusterSize: 2 },
      stability: { status: "pass", uptime30d: 97.1, peakRate: 100 },
      contacts: { hasContact: false, docsUrl: "https://open360.pro/docs/" },
      delivery: { score: 2, maxScore: 6, verdict: "unprobed", passedGates: ["traffic", "stability"], failedGates: [], vetoReasons: [] },
    };

    const env = buildEnv({
      "procurement-catalog.json": {
        schema: 1,
        generatedAt: "2026-12-21T07:00:00Z",
        projects: [
          {
            meta: {
              id: "legacy-proj",
              modelSlug: "gpt-6.3-astra",
              title: "Legacy Compat Project",
              category: "text",
              runId: "run-legacy",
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
              activeStationsCount: 3,
              traps: [],
              updatedAt: "2026-12-21T07:00:00Z",
            },
            rows: [
              { ...makeBaseRow("legacy-t0.example", ""), clusterId: "cluster_shared_a", loggedIn: false },
              { ...makeBaseRow("legacy-t2.example", ""), clusterId: "cluster_shared_a" },
              { ...makeBaseRow("legacy-veto.example", ""), clusterId: "independent" },
            ],
          },
        ],
      },
      "enterprise-delivery.json": {
        schema: 1,
        generatedAt: "2026-12-21T07:00:00Z",
        byDomain: {
          "legacy-t0.example": legacyT0,
          "legacy-t2.example": ENTERPRISE_READY_RECORD,
          "legacy-veto.example": VETO_RECORD,
        },
      },
    });

    // Synthesizes T0 & T2 PublicVerificationLayers without verification field
    const v0 = await loadPublicVerificationLayers(env, "legacy-t0.example");
    expect(v0).not.toBeNull();
    expect(v0!.tier).toBe("T0");
    expect(v0!.tierLevel).toBe(0);
    expect(v0!.deliveryVerdict).toBe("untested");
    expect(v0!.layers.t0.done).toBe(true);
    expect(v0!.layers.t2.done).toBe(false);
    expect(v0!.layers.t3.done).toBe(false);
    expect(v0!.blindspots.length).toBeGreaterThan(0);
    expect(JSON.stringify(v0)).not.toContain("open360.pro");

    const v2 = await loadPublicVerificationLayers(env, "legacy-t2.example");
    expect(v2).not.toBeNull();
    expect(v2!.tier).toBe("T2");
    expect(v2!.tierLevel).toBe(2);
    expect(v2!.deliveryVerdict).toBe("enterprise_ready");
    expect(v2!.layers.t1.done).toBe(true);
    expect(v2!.layers.t2.done).toBe(true);
    expect(v2!.layers.t3.done).toBe(false);
    expect(JSON.stringify(v2)).not.toContain("owner_wx_88");

    const vVeto = await loadPublicVerificationLayers(env, "legacy-veto.example");
    expect(vVeto).not.toBeNull();
    expect(vVeto!.tier).toBe("T2");
    expect(vVeto!.deliveryVerdict).toBe("veto_rejected");
    expect(vVeto!.vetoReasons).toEqual(["降智", "暗倍 16×"]);
    expect(vVeto!.metrics.antiDowngradeReason).toBe("回显降级为 mini");

    // Procurement workspace computes fallback tierFunnel from rows and returns t3UpgradePlan = null
    const ws = await loadProcurementWorkspace(env, "legacy-proj");
    expect(ws.t3UpgradePlan).toBeNull();
    expect(ws.tierFunnel).toEqual({
      T0: 1,
      T1: 0,
      T2: 2,
      T3: 0,
      T4: 0,
      vetoSkipped: 1,
      dedupClusters: 2,
      mirrorDomainsSaved: 1,
    });
  });

  it("returns snapshot tierFunnel and t3UpgradePlan (budgetPacks & topQueue) from procurement store and admin API", async () => {
    const sampleFunnel: EnterpriseTierFunnel = {
      T0: 9800,
      T1: 420,
      T2: 185,
      T3: 46,
      T4: 5,
      vetoSkipped: 63,
      dedupClusters: 7420,
      mirrorDomainsSaved: 3036,
    };
    const samplePlan: EnterpriseT3UpgradePlan = {
      totalCandidates: 120,
      dedupedClusters: 82,
      mirrorsSaved: 38,
      budgetPacks: [
        {
          id: "pack-50",
          label: "¥50 精准首测包",
          budgetCny: 50,
          stationCount: 5,
          clusterDomainsCovered: 14,
          estimatedSpendCny: 48,
          domains: ["alpha-gpt.example", "beta-gpt.example"],
        },
        {
          id: "pack-200",
          label: "¥200 头部全覆盖包",
          budgetCny: 200,
          stationCount: 18,
          clusterDomainsCovered: 47,
          estimatedSpendCny: 192,
          domains: ["alpha-gpt.example", "beta-gpt.example", "gamma-gpt.example"],
        },
      ],
      topQueue: [
        {
          domain: "alpha-gpt.example",
          currentTier: "T2",
          trafficTier: "mega",
          trafficLabel: "超大盘",
          weekTokens: 980_000_000_000,
          rank: 48000,
          uptime30d: 99.9,
          peakRate: 99.7,
          minTopupCny: 10,
          estimatedCostCny: 10,
          costSource: "min_topup_verified",
          clusterSize: 3,
          roiScore: 96.4,
          payMethods: ["alipay", "wechat"],
          unlocks: ["effective_rate", "context_32k", "cache_billing"],
        },
      ],
    };

    const env = buildEnv({
      "procurement-catalog.json": {
        schema: 1,
        generatedAt: "2026-12-21T09:00:00Z",
        projects: [
          {
            meta: {
              id: "gpt-s19",
              modelSlug: "gpt-6.3-astra",
              title: "GPT S19 ROI Test",
              category: "text",
              runId: "run-s19",
              unitLabel: "元/M token",
              officialCallCny: null,
              officialInputCny: 18,
              officialOutputCny: 72,
              maxCallCny: null,
              maxInputCny: 5,
              maxOutputCny: 20,
              monthlyVolume: 500,
              agentiedStatus: "",
              retailPriceNote: "",
              notes: "",
              activeStationsCount: 1,
              traps: [],
              updatedAt: "2026-12-21T09:00:00Z",
            },
            rows: [makeBaseRow("alpha-gpt.example", "")],
          },
        ],
      },
      "enterprise-delivery.json": {
        schema: 2,
        generatedAt: "2026-12-21T09:00:00Z",
        tierFunnel: sampleFunnel,
        t3UpgradePlan: samplePlan,
        byDomain: {
          "alpha-gpt.example": ENTERPRISE_READY_RECORD,
        },
      },
    });

    const ws = await loadProcurementWorkspace(env, "gpt-s19");
    expect(ws.rows).toHaveLength(1);
    expect(ws.tierFunnel).toEqual(sampleFunnel);
    expect(ws.t3UpgradePlan).toEqual(samplePlan);
    expect(ws.t3UpgradePlan?.budgetPacks).toHaveLength(2);
    expect(ws.t3UpgradePlan?.topQueue[0]?.roiScore).toBe(96.4);

    // Admin procurement HTTP endpoint surfaces tierFunnel & t3UpgradePlan alongside rows
    const res = await app.fetch(
      new Request("https://relay.example/api/v1/admin/procurement?project=gpt-s19", {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: true;
      rows: unknown[];
      tierFunnel: EnterpriseTierFunnel;
      t3UpgradePlan: EnterpriseT3UpgradePlan | null;
    };
    expect(json.ok).toBe(true);
    expect(json.rows).toHaveLength(1);
    expect(json.tierFunnel).toEqual(sampleFunnel);
    expect(json.t3UpgradePlan?.budgetPacks[0]?.id).toBe("pack-50");
    expect(json.t3UpgradePlan?.topQueue[0]?.domain).toBe("alpha-gpt.example");
  });

  it("GET /api/v1/sites/:domain snapshot fallback returns sanitized verificationLayers with zero contact/secret leakage", async () => {
    const SITE_DOMAIN = "verified-site.example";
    const UNTRACKED_DOMAIN = "untracked-site.example";
    const FRESH_ISO = "2026-12-21T09:00:00Z";
    const ORIGIN = "https://relay.example";
    const BROWSER_UA =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

    const snapshotFiles: Record<string, unknown> = {
      "core.json": {
        schema: 1,
        dataVersion: "s19-test",
        updatedAt: FRESH_ISO,
        corpus: {
          totalIndexed: 2,
          activeGateways: 2,
          pricedStations: 2,
          totalModels: 1,
          verifiedStations: 1,
          flaggedStations: 0,
          freeStations: 0,
        },
        flagships: [
          {
            slug: "claude-sonnet-5-5",
            canonical: "claude-sonnet-5-5",
            displayName: "Claude Sonnet 5.5",
            family: "claude",
            stationCount: 2,
            officialInCny: 13.34,
            officialOutCny: 66.7,
            officialCacheCny: 0.667,
            medianMonthlyCny: 22,
          },
        ],
        families: [{ id: "claude", count: 1 }],
        adSlots: [],
        changes: [],
        verifications: {},
      },
      "stations.json": {
        schema: 1,
        rows: [
          [
            SITE_DOMAIN,
            "VerifiedSite",
            "A",
            91,
            1,
            "active",
            24,
            null,
            99.8,
            380,
            720,
            "oooooooooooo",
            12000,
            510,
            99,
            50,
            75,
            1.0,
            "L4+",
            88,
            320,
            0.92,
            240,
            6,
            80,
            22,
            4.5,
            18,
            null,
            null,
            null,
            null,
            null,
            null,
            "95,95,95,95,95,95,95",
            FRESH_ISO,
            FRESH_ISO,
            null,
            4,
            4.9,
            "",
            "¥1 = $1",
          ],
          [
            UNTRACKED_DOMAIN,
            "UntrackedSite",
            "B",
            72,
            1,
            "active",
            0,
            null,
            98.0,
            620,
            1100,
            "oooooooooooo",
            null,
            120,
            85,
            20,
            40,
            1.0,
            "L0",
            null,
            null,
            null,
            40,
            2,
            40,
            30,
            6,
            24,
            null,
            null,
            null,
            null,
            null,
            null,
            "70,70,70,70,70,70,70",
            FRESH_ISO,
            FRESH_ISO,
            null,
            0,
            null,
            "",
            "¥1 = $1",
          ],
        ],
      },
      "models.json": {
        schema: 1,
        rows: [
          [
            "claude-sonnet-5-5",
            "claude-sonnet-5-5",
            "Claude Sonnet 5.5",
            "claude",
            1,
            13.34,
            66.7,
            0.667,
            2,
            22,
            10,
            SITE_DOMAIN,
            SITE_DOMAIN,
          ],
        ],
      },
      "market-claude-sonnet-5-5.json": {
        slug: "claude-sonnet-5-5",
        rows: [[0, "official-direct", 1, 0, 0, 4.5, 18.0, 0.45, null, 22.0, 60, 0]],
      },
      "enterprise-delivery.json": {
        schema: 2,
        generatedAt: FRESH_ISO,
        byDomain: {
          [SITE_DOMAIN]: {
            traffic: { tier: "mega", label: "超大盘", rank: 12000, reqs24h: 1_500_000, sr24h: 99.7, ageDays: 510, clusterSize: 3 },
            antiDowngrade: { status: "pass", model: "claude-sonnet-5-5", reason: null },
            billing: { status: "pass", ratio: 1.0, promptCacheHit: true },
            stress: { status: "pass", maxConcurrencyPassed: 16, rateLimit429At: 32, measuredTpm: 110_000, measuredAggTps: 720 },
            stability: { status: "pass", uptime30d: 99.8, peakRate: 99.4 },
            contacts: {
              hasContact: true,
              wechat: ["secret_site_wx_99"],
              qq: ["5566778899"],
              telegram: ["@secret_site_tg"],
              supportUrl: "https://support.verified-site.example/desk",
              shopUrl: "https://shop.verified-site.example",
              docsUrl: "https://docs.verified-site.example",
            },
            delivery: { score: 6, maxScore: 6, verdict: "enterprise_ready", passedGates: ["traffic", "anti_downgrade", "billing", "stress", "stability", "contacts"], failedGates: [], vetoReasons: [] },
            verification: {
              tier: "T3",
              tierLevel: 3,
              tierLabel: "T3 付费实测",
              clusterId: "cluster_site_secret_42",
              clusterSize: 3,
              isClusterPrimary: true,
              layers: {
                t0: { done: true, summary: "超大盘 · 30日可用 99.8%" },
                t1: { done: true, summary: "登态通道已核验" },
                t2: { done: true, summary: "防降智与 1.0× 计费通过" },
                t3: { done: true, summary: "32K 上下文与缓存命中实测通过" },
              },
              headline: "verified-site.example 全链路付费实测通过",
              blindspots: [],
              nextAction: "internal_cmd --secret-cluster cluster_site_secret_42",
              nextCostCny: 0,
              nextCostSource: "done",
            },
            paidVerify: {
              status: "pass",
              probedAt: FRESH_ISO,
              model: "claude-sonnet-5-5",
              effectiveRateCnyPerUsd: 1.0,
              context32kOk: true,
              cacheHitVerified: true,
              maxConcurrencyPassed: 24,
              sustainedTpm: 140_000,
              sustainedAggTps: 880,
              spendUsd: 0.35,
            },
          },
        },
      },
    };

    const quotaDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            throw new Error("D1_ERROR: exceeded daily read quota");
          },
          async all() {
            throw new Error("D1_ERROR: exceeded daily read quota");
          },
          async run() {
            throw new Error("D1_ERROR: exceeded daily read quota");
          },
        };
      },
    } as unknown as D1Database;

    const envQuota: Env = {
      ...buildEnv(snapshotFiles),
      DB: quotaDb,
    };
    const envNoDb: Env = {
      ...buildEnv(snapshotFiles),
      DB: undefined as unknown as D1Database,
    };

    for (const [label, targetEnv] of [
      ["D1 quota fallback", envQuota],
      ["!db early fallback", envNoDb],
    ] as const) {
      resetSnapshotCacheForTests();
      resetProcurementCacheForTests();

      const token = await encodeSiteToken(SITE_DOMAIN, targetEnv);
      const baseHeaders = new Headers({
        "User-Agent": BROWSER_UA,
        "CF-Connecting-IP": "198.51.100.77",
        "Sec-Fetch-Site": "same-origin",
      });
      const cookie = await createSessionCookieHeader(new Request(ORIGIN, { headers: baseHeaders }), targetEnv);
      baseHeaders.set("Cookie", cookie.split(";")[0]!);

      const res = await app.request(
        `${ORIGIN}/api/v1/sites/${encodeURIComponent(token)}`,
        { headers: baseHeaders },
        targetEnv,
      );
      expect(res.status, label).toBe(200);
      const rawText = await res.text();
      const body = JSON.parse(rawText) as {
        ok: true;
        verificationLayers?: PublicVerificationLayers;
      };
      expect(body.ok, label).toBe(true);
      expect(body.verificationLayers, label).toBeDefined();
      expect(body.verificationLayers!.tier).toBe("T3");
      expect(body.verificationLayers!.tierLevel).toBe(3);
      expect(body.verificationLayers!.deliveryVerdict).toBe("enterprise_ready");
      expect(body.verificationLayers!.clusterSize).toBe(3);
      expect(body.verificationLayers!.layers.t3.done).toBe(true);
      expect(body.verificationLayers!.metrics.context32kOk).toBe(true);
      expect(body.verificationLayers!.metrics.cacheHitVerified).toBe(true);
      expect(body.verificationLayers!.metrics.effectiveTopupRate).toBe(1.0);
      expect(body.verificationLayers!.metrics.maxConcurrencyPassed).toBe(24);
      expect(body.verificationLayers!.metrics.measuredTpm).toBe(140_000);

      for (const secret of [
        SITE_DOMAIN,
        "secret_site_wx_99",
        "5566778899",
        "secret_site_tg",
        "support.verified-site.example",
        "shop.verified-site.example",
        "docs.verified-site.example",
        "cluster_site_secret_42",
        "internal_cmd",
      ]) {
        expect(rawText, `${label} leaked "${secret}"`).not.toContain(secret);
      }

      // Station without enterprise-delivery record omits verificationLayers cleanly
      const untrackedToken = await encodeSiteToken(UNTRACKED_DOMAIN, targetEnv);
      const resUntracked = await app.request(
        `${ORIGIN}/api/v1/sites/${encodeURIComponent(untrackedToken)}`,
        { headers: baseHeaders },
        targetEnv,
      );
      expect(resUntracked.status, `${label} untracked`).toBe(200);
      const untrackedBody = (await resUntracked.json()) as {
        ok: true;
        verificationLayers?: PublicVerificationLayers;
      };
      expect(untrackedBody.ok).toBe(true);
      expect("verificationLayers" in untrackedBody).toBe(false);
    }
  });

  it("drops unconfigured $1 New API per-call placeholders and extreme broken image outliers", () => {
    // a6api default quota_type=1 model_price=1 ($1.00 * ¥6.77 = ¥6.77 vs ¥0.13 official -> 52x)
    expect(isUnconfiguredPlaceholderPrice("call", 6.77, 0.13, 0.25, 6.77)).toBe(true);
    expect(isUnconfiguredPlaceholderPrice("call", 6.76, 0.13, 0.25, 6.76)).toBe(true);
    // Extreme 84x outlier (kkone.vip ¥10.95 vs ¥0.13)
    expect(isUnconfiguredPlaceholderPrice("call", 10.95, 0.13, 0.25, 7.3)).toBe(true);
    // Genuine slightly-over-official quote (platform.yeta.ai ¥0.1752 vs ¥0.13) stays
    expect(isUnconfiguredPlaceholderPrice("call", 0.1752, 0.13, 0.25, 7.3)).toBe(false);
    // Genuine video model priced around $1 (veo-3.1 official ¥2.0) is NOT dropped
    expect(isUnconfiguredPlaceholderPrice("call", 7.3, 2.0, 2.0, 7.3)).toBe(false);
    // Token models are never touched by call placeholder check
    expect(isUnconfiguredPlaceholderPrice("token", 6.77, 0.13, 0.25, 6.77)).toBe(false);
  });
});
