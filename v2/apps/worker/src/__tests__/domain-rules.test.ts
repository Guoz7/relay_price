import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { resetDataVersionCacheForTests } from "../cache.js";
import { resetCurationCacheForTests } from "../lib/curation.js";
import {
  DOMAIN_RULES_VERSION,
  computeDomainCounts,
  evaluatePublicSelfApiSupplyPool,
  evaluateSupplierDomain,
  normalizeRateGrade,
  type DomainEvaluationInput,
} from "../lib/domain-rules.js";
import {
  KV_PROCUREMENT_STATE_KEY,
  getSelfApiSupplyPoolSummary,
  loadProcurementWorkspace,
  resetProcurementCacheForTests,
  summarizeSanitizedSupplyPool,
  validateStrictProjectId,
  type EnterpriseDeliveryRecord,
  type ProcurementBaseRow,
  type ProcurementProjectMeta,
} from "../lib/procurement-store.js";
import { KV_RATE_OVERRIDES_KEY, resetRateOverrideCacheForTests } from "../lib/rate-overrides.js";
import { createSessionCookieHeader, encodeSiteToken, resetApiRateLimitForTests } from "../lib/shield.js";
import { resetSnapshotCacheForTests } from "../lib/snapshot.js";

const ADMIN_SECRET = "stage3a-domain-rules-secret";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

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

function createZeroReadDb(): D1Database {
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

function makeProjectMeta(overrides?: Partial<ProcurementProjectMeta>): ProcurementProjectMeta {
  return {
    id: "gpt-6.3-astra",
    modelSlug: "gpt-6.3-astra",
    title: "GPT 6.3 Astra 采购专项",
    category: "text",
    runId: "run-stage3a",
    unitLabel: "元/M token",
    officialCallCny: null,
    officialInputCny: 18,
    officialOutputCny: 72,
    maxCallCny: null,
    maxInputCny: 6,
    maxOutputCny: 24,
    monthlyVolume: 500,
    agentiedStatus: "扩充主备",
    retailPriceNote: "",
    notes: "",
    activeStationsCount: 2,
    traps: [],
    updatedAt: "2026-12-23T00:00:00Z",
    ...overrides,
  };
}

function makeBaseRow(domain: string, overrides?: Partial<ProcurementBaseRow>): ProcurementBaseRow {
  return {
    domain,
    rank: 1,
    score: 85,
    tier: "选站全库同源",
    kind: "token",
    group: "default",
    rawModel: "gpt-6.3-astra",
    callCny: null,
    inCny: 2.2,
    outCny: 8.8,
    cacheCny: 0.4,
    rateGrade: "L-B",
    walletRate: 1.0,
    loggedIn: false,
    modelMissingPostLogin: false,
    testKeyReady: false,
    testKeyGroup: "",
    shotsCaptured: 0,
    verifiedNote: "",
    uptime30d: 99.6,
    medianMs: 380,
    domainAgeDays: 420,
    modelCount: 180,
    trafficRank: 65_000,
    clusterId: "independent",
    onboardingGate: "AUTO",
    minTopupCny: 10,
    payMethods: "alipay",
    contact: "微信:ops_secret_contact",
    notice: "",
    ...overrides,
  };
}

const FULL_TEXT_ENTERPRISE: EnterpriseDeliveryRecord = {
  traffic: {
    tier: "mega",
    label: "超大盘",
    rank: 42_000,
    reqs24h: 1_400_000,
    sr24h: 99.7,
    weekTokens: 920_000_000_000,
    ageDays: 500,
    clusterSize: 2,
  },
  antiDowngrade: {
    status: "pass",
    model: "gpt-6.3-astra",
    echoModel: "gpt-6.3-astra-2026-11-01",
    rtLow: 12,
    rtHigh: 44,
    iqPassed: 2,
    iqTotal: 2,
    source: "probe-v2",
    probedAt: "2026-12-22T06:00:00Z",
    reason: null,
  },
  billing: {
    status: "pass",
    ratio: 1.0,
    errorStillCharged: false,
    context16kOk: true,
    toolCallOk: true,
    promptCacheHit: true,
    probedAt: "2026-12-22T06:00:00Z",
  },
  stress: {
    status: "pass",
    maxConcurrencyPassed: 16,
    maxConcurrencyTested: 20,
    rateLimit429At: 20,
    measuredTpm: 92_000,
    measuredAggTps: 640,
    p50Ms: 410,
    p95Ms: 1120,
    ttftP50Ms: 320,
    l1Concurrency: 40,
    channelMonitorCount: 8,
    probedAt: "2026-12-22T06:00:00Z",
  },
  stability: {
    status: "pass",
    uptime30d: 99.9,
    peakRate: 99.5,
    peakMedianMs: 450,
    peakDropPct: 0.4,
    sr24h: 99.7,
    statusPage24h: 100,
    priceHikes90d: 0,
  },
  contacts: {
    hasContact: true,
    wechat: ["wx_vendor_secret_99"],
    qq: ["8899776655"],
    telegram: ["@tg_vendor_secret"],
    supportUrl: "https://support.secret-vendor.example/chat",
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

function makeEnv(
  files: Record<string, unknown>,
  kvInitial?: Record<string, string>,
  opts?: { noDb?: boolean },
) {
  const { kv, store } = createMemoryKv(kvInitial);
  const env = {
    DB: opts?.noDb ? undefined : createZeroReadDb(),
    AUTH_KV: kv,
    ASSETS: createMockAssets(files),
    ADMIN_SECRET,
    SHIELD_SECRET: "stage3a-shield-secret",
    SITE_ORIGIN: "https://agentied.work",
  } as unknown as Env;
  return { env, store };
}

beforeEach(() => {
  resetDataVersionCacheForTests();
  resetCurationCacheForTests();
  resetSnapshotCacheForTests();
  resetRateOverrideCacheForTests();
  resetProcurementCacheForTests();
  resetApiRateLimitForTests();
});

describe("1. domain-rules.ts purity and frozen shared contract", () => {
  it("has zero D1/KV/React/route imports and exports DOMAIN_RULES_VERSION = 3.0.0", () => {
    const src = readFileSync(new URL("../lib/domain-rules.ts", import.meta.url), "utf8");
    expect(DOMAIN_RULES_VERSION).toBe("3.0.0");
    expect(src).not.toMatch(/\bimport\b.+from\s+["'](?:react|hono|\.\.\/routes|\.\.\/env|@cloudflare)/);
    expect(src).not.toMatch(/^\s*import\s+/m);
  });

  it("evaluates text, image, and video categories with exact ServerDomainEvaluation contract", () => {
    const textEval = evaluateSupplierDomain({
      category: "text",
      modelSlug: "gpt-6.3-astra",
      rateGrade: "L-A(全站核定)",
      loggedInObserved: true,
      loginEvidenceSource: "sop_postlogin",
      enterprise: FULL_TEXT_ENTERPRISE,
      evaluatedAt: "2026-12-23T00:00:00.000Z",
    });
    expect(textEval.ruleVersion).toBe("3.0.0");
    expect(textEval.category).toBe("text");
    expect(textEval.verdict).toBe("enterprise_ready");
    expect(textEval.passedCount).toBe(6);
    expect(textEval.totalDims).toBe(6);
    expect(textEval.vetoApplied).toBe(false);
    expect(textEval.vetoScope).toBe("none");
    expect(textEval.rateGradeCode).toBe("L-A");
    expect(textEval.rateTrustLabel).toBe("实充已核");
    expect(textEval.loggedInVerified).toBe(true);
    expect(textEval.dimensions.map((d) => d.key)).toEqual([
      "traffic",
      "quality",
      "billing",
      "capacity",
      "stability",
      "contact",
    ]);

    // Text cross-family probe MUST remain pending and never enterprise_ready
    const crossFamilyText = evaluateSupplierDomain({
      category: "text",
      modelSlug: "claude-sonnet-5-5",
      rateGrade: "L-A",
      loggedInObserved: true,
      enterprise: FULL_TEXT_ENTERPRISE, // antiDowngrade.model = gpt-6.3-astra
    });
    expect(crossFamilyText.dimensions.find((d) => d.key === "quality")?.status).toBe("pending");
    expect(crossFamilyText.missingRequired).toContain("text_same_family_probe");
    expect(crossFamilyText.verdict).toBe("partial_verified");

    // Image category: requires real pixel verification & refund check
    const imgPassed = evaluateSupplierDomain({
      category: "image",
      modelSlug: "seedream-5.5",
      rateGrade: "L-B(采购核定)",
      loggedInObserved: true,
      enterprise: {
        traffic: { tier: "large", rank: 120_000 },
        media: { imageActualPx: "2048x2048", imageModel: "seedream-5.5", imageLatencyMs: 6500 },
        billing: { status: "pass", ratio: 1.0, failedRefundNetCny: 0 },
        stability: { status: "pass", uptime30d: 99.4, peakRate: 98.5 },
        contacts: { hasContact: true, wechat: ["wx_img"] },
      },
    });
    expect(imgPassed.verdict).toBe("enterprise_ready");
    expect(imgPassed.dimensions.find((d) => d.key === "quality")?.status).toBe("passed");
    expect(imgPassed.dimensions.find((d) => d.key === "billing")?.status).toBe("passed");

    // Image category: text antiDowngrade pass alone NEVER passes image quality
    const imgNoPixels = evaluateSupplierDomain({
      category: "image",
      modelSlug: "seedream-5.5",
      rateGrade: "L-A",
      loggedInObserved: true,
      enterprise: {
        traffic: { tier: "mega" },
        antiDowngrade: { status: "pass", model: "gpt-6.3-astra" },
        billing: { status: "pass", ratio: 1.0, failedRefundNetCny: 0 },
        stability: { status: "pass", uptime30d: 99.9, peakRate: 99.5 },
        contacts: { hasContact: true },
      },
    });
    expect(imgNoPixels.dimensions.find((d) => d.key === "quality")?.status).toBe("pending");
    expect(imgNoPixels.missingRequired).toContain("image_pixel_probe");
    expect(imgNoPixels.verdict).toBe("partial_verified");

    // Video category: passive 24h telemetry alone NEVER passes async video delivery
    const videoPassive = evaluateSupplierDomain({
      category: "video",
      modelSlug: "seedance-2.0",
      rateGrade: "L-C",
      publicTelemetry: {
        weekTokens: 120_000_000_000,
        perf24hReqs: 500_000,
        perf24hSr: 99.5,
        modelPerf24h: { model: "seedance-2.0", sr: 99.2, reqs: 2000, latMs: 45_000 },
      },
      uptime30d: 99.5,
      contact: "TG:@vid_support",
    });
    expect(videoPassive.dimensions.find((d) => d.key === "quality")?.status).toBe("pending");
    expect(videoPassive.dimensions.find((d) => d.key === "billing")?.status).toBe("pending");
    expect(videoPassive.verdict).toBe("unprobed");
    expect(videoPassive.reasonCodes).toContain("passive_only_unverified");
  });

  it("distinguishes measured zero refund net-deduction (0) from null/undefined (unmeasured) and >0 (failed veto)", () => {
    const baseVideo: DomainEvaluationInput = {
      category: "video",
      modelSlug: "minimax-h3",
      rateGrade: "L-B",
      loggedInObserved: true,
      enterprise: {
        traffic: { tier: "large", rank: 90_000 },
        media: {
          videoAsyncDelivered: true,
          videoActualSpec: "1080p 6s",
          videoModel: "minimax-h3",
        },
        billing: { status: "pass", ratio: 1.0 },
        stability: { status: "pass", uptime30d: 99.2, peakRate: 98.1 },
        contacts: { hasContact: true },
      },
    };

    // 1. Measured 0 net deduction -> valid measured pass -> enterprise_ready
    const zeroRefund = evaluateSupplierDomain({
      ...baseVideo,
      enterprise: {
        ...baseVideo.enterprise,
        media: { ...baseVideo.enterprise!.media, videoFailedRefundNetCny: 0 },
      },
    });
    const zeroBill = zeroRefund.dimensions.find((d) => d.key === "billing")!;
    expect(zeroBill.status).toBe("passed");
    expect(zeroBill.reasonCodes).toContain("refund_net_zero_verified");
    expect(zeroRefund.missingRequired).not.toContain("billing_refund_net");
    expect(zeroRefund.verdict).toBe("enterprise_ready");

    // 2. null refund net deduction -> unmeasured pending, NEVER passed or enterprise_ready
    const nullRefund = evaluateSupplierDomain({
      ...baseVideo,
      enterprise: {
        ...baseVideo.enterprise,
        media: { ...baseVideo.enterprise!.media, videoFailedRefundNetCny: null },
        billing: { status: "pass", ratio: 1.0, failedRefundNetCny: null, errorStillCharged: null },
      },
    });
    const nullBill = nullRefund.dimensions.find((d) => d.key === "billing")!;
    expect(nullBill.status).toBe("pending");
    expect(nullBill.reasonCodes).toContain("refund_net_unmeasured");
    expect(nullRefund.missingRequired).toContain("billing_refund_net");
    expect(nullRefund.verdict).toBe("partial_verified");

    // 3. undefined refund net deduction -> unmeasured pending
    const undefRefund = evaluateSupplierDomain(baseVideo);
    expect(undefRefund.dimensions.find((d) => d.key === "billing")?.status).toBe("pending");
    expect(undefRefund.verdict).toBe("partial_verified");

    // 4. Positive net deduction (> 0) -> failed + site veto -> avoid
    const chargedRefund = evaluateSupplierDomain({
      ...baseVideo,
      enterprise: {
        ...baseVideo.enterprise,
        media: { ...baseVideo.enterprise!.media, videoFailedRefundNetCny: 0.45 },
      },
    });
    expect(chargedRefund.dimensions.find((d) => d.key === "billing")?.status).toBe("failed");
    expect(chargedRefund.vetoApplied).toBe(true);
    expect(chargedRefund.vetoScope).toBe("site");
    expect(chargedRefund.verdict).toBe("avoid");
    expect(chargedRefund.reasonCodes).toContain("veto_site_failed_task_charged");
  });

  it("forces missing required metrics to pending even when legacy status labels claim pass", () => {
    const emptyPass = evaluateSupplierDomain({
      category: "text",
      modelSlug: "gpt-6.3-astra",
      rateGrade: "L-D",
      enterprise: {
        billing: { status: "pass" }, // missing ratio/refund/drift
        stress: { status: "pass" }, // missing concurrency/TPM
        stability: { status: "pass" }, // missing uptime/peakRate/sr24h
      },
    });
    expect(emptyPass.dimensions.find((d) => d.key === "traffic")?.status).toBe("pending");
    expect(emptyPass.dimensions.find((d) => d.key === "quality")?.status).toBe("pending");
    expect(emptyPass.dimensions.find((d) => d.key === "billing")?.status).toBe("pending");
    expect(emptyPass.dimensions.find((d) => d.key === "capacity")?.status).toBe("pending");
    expect(emptyPass.dimensions.find((d) => d.key === "stability")?.status).toBe("pending");
    expect(emptyPass.passedCount).toBe(0);
    expect(emptyPass.verdict).toBe("unprobed");
    expect(emptyPass.reasonCodes).toContain("passive_only_unverified");
  });

  it("never gives T0 or T1 passive-only stations verdict = enterprise_ready", () => {
    // T0 passive only (even with mega traffic + 99.9% uptime + contacts)
    const t0 = evaluateSupplierDomain({
      category: "text",
      modelSlug: "gpt-6.3-astra",
      rateGrade: "L-C",
      loggedInObserved: false,
      enterprise: {
        traffic: { tier: "mega", rank: 15_000, weekTokens: 1_500_000_000_000 },
        stability: { status: "pass", uptime30d: 99.95, peakRate: 99.8 },
        contacts: { hasContact: true, wechat: ["wx_t0"] },
        verification: { tier: "T0", tierLevel: 0 },
      },
    });
    expect(t0.verdict).toBe("unprobed");
    expect(t0.verdict).not.toBe("enterprise_ready");
    expect(t0.reasonCodes).toContain("passive_only_unverified");

    // T1 logged-in passive only (l1Concurrency + channelMonitorCount + L-A rate, NO T2 active probes)
    const t1 = evaluateSupplierDomain({
      category: "text",
      modelSlug: "gpt-6.3-astra",
      rateGrade: "L-A",
      loggedInObserved: true,
      loginEvidenceSource: "sop_postlogin",
      enterprise: {
        traffic: { tier: "mega", rank: 15_000, weekTokens: 1_500_000_000_000 },
        stability: { status: "pass", uptime30d: 99.95, peakRate: 99.8 },
        stress: { l1Concurrency: 50, channelMonitorCount: 12 },
        contacts: { hasContact: true, wechat: ["wx_t1"] },
        verification: { tier: "T1", tierLevel: 1 },
      },
    });
    expect(t1.loggedInVerified).toBe(true);
    expect(t1.verdict).toBe("partial_verified");
    expect(t1.verdict).not.toBe("enterprise_ready");
    expect(t1.reasonCodes).toContain("passive_only_unverified");
  });

  it("enforces site-level vetoes across ALL categories (text/image/video) and never lets text downgrade mask site fraud", () => {
    for (const category of ["text", "image", "video"] as const) {
      // 1. Site blacklist
      const bl = evaluateSupplierDomain({
        category,
        modelSlug: category === "text" ? "gpt-6.3-astra" : category === "image" ? "seedream-5.5" : "minimax-h3",
        siteBlacklisted: true,
        enterprise: FULL_TEXT_ENTERPRISE,
      });
      expect(bl.vetoApplied).toBe(true);
      expect(bl.vetoScope).toBe("site");
      expect(bl.verdict).toBe("avoid");
      expect(bl.reasonCodes).toContain("veto_site_blacklisted");

      // 2. Self-use trap station
      const su = evaluateSupplierDomain({
        category,
        modelSlug: "seedream-5.5",
        selfUseMode: true,
        enterprise: FULL_TEXT_ENTERPRISE,
      });
      expect(su.vetoApplied).toBe(true);
      expect(su.vetoScope).toBe("site");
      expect(su.verdict).toBe("avoid");
      expect(su.reasonCodes).toContain("veto_site_self_use");

      // 3. Combined text downgrade + site fraud/dark-multiplier veto: MUST stay site-level avoid on ALL categories
      const combined = evaluateSupplierDomain({
        category,
        modelSlug: category === "text" ? "gpt-6.3-astra" : category === "image" ? "seedream-5.5" : "minimax-h3",
        enterprise: {
          traffic: { tier: "mega" },
          antiDowngrade: { status: "fail", model: "gpt-6.3-astra", reason: "回显降级为 mini" },
          media: {
            imageActualPx: "2048x2048",
            imageModel: "seedream-5.5",
            videoAsyncDelivered: true,
            videoActualSpec: "1080p 5s",
            videoModel: "minimax-h3",
            videoFailedRefundNetCny: 0,
          },
          billing: { status: "pass", ratio: 1.0, errorStillCharged: false },
          stability: { status: "pass", uptime30d: 99.9, peakRate: 99.5 },
          delivery: {
            verdict: "veto_rejected",
            vetoReasons: ["降智", "暗倍 16× 欺诈扣费"],
          },
        },
      });
      expect(combined.vetoApplied).toBe(true);
      expect(combined.vetoScope).toBe("site");
      expect(combined.verdict).toBe("avoid");
      expect(combined.reasonCodes).toContain("veto_site_hard_violation");
    }

    // Text-only downgrade failure on non-text category (with NO site fraud veto): records cross-category warning explicitly
    const textOnlyOnImage = evaluateSupplierDomain({
      category: "image",
      modelSlug: "seedream-5.5",
      enterprise: {
        traffic: { tier: "mega" },
        antiDowngrade: { status: "fail", model: "gpt-6.3-astra" },
        media: { imageActualPx: "2048x2048", imageModel: "seedream-5.5" },
        billing: { status: "pass", ratio: 1.0, failedRefundNetCny: 0 },
        stability: { status: "pass", uptime30d: 99.9, peakRate: 99.5 },
        delivery: { verdict: "veto_rejected", vetoReasons: ["降智"] },
      },
    });
    expect(textOnlyOnImage.vetoScope).toBe("none");
    expect(textOnlyOnImage.reasonCodes).toContain("cross_category_text_downgrade_warning");
    expect(textOnlyOnImage.verdict).toBe("partial_verified");

    // Text-only downgrade failure on text category -> group-scoped avoid
    const textOnlyOnText = evaluateSupplierDomain({
      category: "text",
      modelSlug: "gpt-6.3-astra",
      enterprise: {
        ...FULL_TEXT_ENTERPRISE,
        antiDowngrade: { status: "fail", model: "gpt-6.3-astra" },
        delivery: { verdict: "veto_rejected", vetoReasons: ["降智"] },
      },
    });
    expect(textOnlyOnText.vetoApplied).toBe(true);
    expect(textOnlyOnText.vetoScope).toBe("group");
    expect(textOnlyOnText.verdict).toBe("avoid");
  });

  it("decouples rateGradeCode from Chinese display labels and refuses manual/stage login synthesis", () => {
    expect(normalizeRateGrade("L-A(全站核定)")).toEqual({ rateGradeCode: "L-A", rateTrustLabel: "实充已核" });
    expect(normalizeRateGrade("L-B(采购核定)")).toEqual({ rateGradeCode: "L-B", rateTrustLabel: "多源核定" });
    expect(normalizeRateGrade("L-C")).toEqual({ rateGradeCode: "L-C", rateTrustLabel: "站方自报" });
    expect(normalizeRateGrade("USD_FX_CONFLICT")).toEqual({ rateGradeCode: "L-D", rateTrustLabel: "汇率待核" });
    expect(normalizeRateGrade("自定义中文文案不影响编码", "L-A")).toEqual({
      rateGradeCode: "L-A",
      rateTrustLabel: "实充已核",
    });
    expect(normalizeRateGrade("手动录入")).toEqual({ rateGradeCode: "UNKNOWN", rateTrustLabel: "未评级" });

    // Manual entry / manual_stage source NEVER yields loggedInVerified = true
    const manualStageAttempt = evaluateSupplierDomain({
      category: "text",
      modelSlug: "gpt-6.3-astra",
      loggedInObserved: true,
      loginEvidenceSource: "manual_stage",
      isManualEntry: false,
    });
    expect(manualStageAttempt.loggedInVerified).toBe(false);

    const manualRowAttempt = evaluateSupplierDomain({
      category: "text",
      modelSlug: "gpt-6.3-astra",
      loggedInObserved: true,
      isManualEntry: true,
    });
    expect(manualRowAttempt.loggedInVerified).toBe(false);
  });
});

describe("2. procurement-store.ts & admin.ts: no stage->login synthesis + domainCounts + strict project validation", () => {
  const catalogFixture = {
    "procurement-catalog.json": {
      schema: 1,
      generatedAt: "2026-12-23T00:00:00Z",
      projects: [
        {
          meta: makeProjectMeta({ id: "gpt-6.3-astra", modelSlug: "gpt-6.3-astra" }),
          rows: [
            makeBaseRow("verified-pro.example", { loggedIn: true, rateGrade: "L-A" }),
            makeBaseRow("unlogged-stage-test.example", { loggedIn: false, rateGrade: "L-D" }),
          ],
        },
        {
          meta: makeProjectMeta({
            id: "seedream-5.5",
            modelSlug: "seedream-5.5",
            title: "Seedream 5.5 图像采购",
            category: "image",
            unitLabel: "元/张",
            officialCallCny: 0.25,
            officialInputCny: null,
            officialOutputCny: null,
          }),
          rows: [
            makeBaseRow("img-unprobed.example", {
              kind: "call",
              rawModel: "seedream-5.5",
              callCny: 0.12,
              inCny: null,
              outCny: null,
              loggedIn: false,
            }),
          ],
        },
      ],
    },
    "enterprise-delivery.json": {
      schema: 2,
      generatedAt: "2026-12-23T00:00:00Z",
      byDomain: {
        "verified-pro.example": FULL_TEXT_ENTERPRISE,
      },
    },
  };

  it("never synthesizes loggedIn or loggedInVerified from manual KV stage and syncs summary.domainCounts with row.domainEvaluation", async () => {
    const manualKvState = {
      version: "1",
      updatedAt: "2026-12-23T00:00:00Z",
      projectOverrides: {},
      deletedProjects: [],
      decisions: {
        "gpt-6.3-astra": {
          // Existing unlogged row pushed to gate3_primary manually
          "unlogged-stage-test.example": {
            domain: "unlogged-stage-test.example",
            stage: "gate3_primary",
            adminNote: "人工标记主力",
            updatedBy: "admin@agentied.work",
            updatedAt: "2026-12-23T00:00:00Z",
          },
          // Brand-new manual off-catalog supplier marked gate3_backup
          "manual-only-vendor.example": {
            domain: "manual-only-vendor.example",
            stage: "gate3_backup",
            verifiedUnitCny: 1.5,
            adminNote: "人工录入热备",
            updatedBy: "admin@agentied.work",
            updatedAt: "2026-12-23T00:00:00Z",
          },
        },
      },
    };
    const { env, store } = makeEnv(catalogFixture, {
      [KV_PROCUREMENT_STATE_KEY]: JSON.stringify(manualKvState),
    });

    const ws = await loadProcurementWorkspace(env, "gpt-6.3-astra");
    expect(ws.error).toBeUndefined();
    expect(ws.activeProject?.id).toBe("gpt-6.3-astra");
    expect(ws.rows).toHaveLength(3);

    const verifiedRow = ws.rows.find((r) => r.domain === "verified-pro.example")!;
    const unloggedRow = ws.rows.find((r) => r.domain === "unlogged-stage-test.example")!;
    const manualRow = ws.rows.find((r) => r.domain === "manual-only-vendor.example")!;

    // Verified row has real enterprise evidence
    expect(verifiedRow.loggedIn).toBe(true);
    expect(verifiedRow.domainEvaluation.loggedInVerified).toBe(true);
    expect(verifiedRow.domainEvaluation.verdict).toBe("enterprise_ready");
    expect(verifiedRow.rateGradeCode).toBe(verifiedRow.domainEvaluation.rateGradeCode);

    // Unlogged row with manual stage=gate3_primary MUST keep loggedIn=false and loggedInVerified=false
    expect(unloggedRow.stage).toBe("gate3_primary");
    expect(unloggedRow.loggedIn).toBe(false);
    expect(unloggedRow.domainEvaluation.loggedInVerified).toBe(false);
    expect(unloggedRow.domainEvaluation.verdict).toBe("unprobed");
    expect(unloggedRow.domainEvaluation.reasonCodes).toContain("passive_only_unverified");
    expect(unloggedRow.rateGradeCode).toBe("L-D");

    // Manual off-catalog row with stage=gate3_backup MUST keep loggedIn=false and loggedInVerified=false
    expect(manualRow.stage).toBe("gate3_backup");
    expect(manualRow.loggedIn).toBe(false);
    expect(manualRow.domainEvaluation.loggedInVerified).toBe(false);
    expect(manualRow.domainEvaluation.verdict).toBe("unprobed");
    expect(manualRow.rateGradeCode).toBe("UNKNOWN");

    // summary.domainCounts matches exact tally of row.domainEvaluation.verdict
    const expectedCounts = computeDomainCounts(ws.rows.map((r) => r.domainEvaluation));
    expect(ws.activeProject?.domainCounts).toEqual(expectedCounts);
    expect(ws.activeProject?.domainCounts).toEqual({
      enterprise_ready: 1,
      partial_verified: 0,
      unprobed: 2,
      avoid: 0,
    });
    // summary.counts.verified ONLY counts factual loggedInVerified rows (1, NOT 3!)
    expect(ws.activeProject?.counts.verified).toBe(1);

    // Manual stage update via HTTP NEVER touches rate:overrides:v1
    const stageRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/procurement/decisions/gpt-6.3-astra/unlogged-stage-test.example", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ADMIN_SECRET}`,
        },
        body: JSON.stringify({ stage: "gate3_primary" }),
      }),
      env,
    );
    expect(stageRes.status).toBe(200);
    expect(store.has(KV_RATE_OVERRIDES_KEY)).toBe(false);
    const stageJson = (await stageRes.json()) as {
      rows: Array<{ domain: string; loggedIn: boolean; domainEvaluation: { loggedInVerified: boolean } }>;
    };
    const updatedUnlogged = stageJson.rows.find((r) => r.domain === "unlogged-stage-test.example");
    expect(updatedUnlogged?.loggedIn).toBe(false);
    expect(updatedUnlogged?.domainEvaluation.loggedInVerified).toBe(false);
  });

  it("validates project IDs strictly without mangling invalid chars into another project", () => {
    expect(validateStrictProjectId("gpt-6.3-astra")).toEqual({ ok: true, projectId: "gpt-6.3-astra" });
    expect(validateStrictProjectId("nonexistent-proj")).toEqual({ ok: true, projectId: "nonexistent-proj" });
    for (const bad of ["", "   ", "a", "../bad", "foo/bar", "foo\\bar", "bad id", "-leading", ".dot", "bad$char", null, undefined]) {
      expect(validateStrictProjectId(bad), `expected invalid for ${JSON.stringify(bad)}`).toEqual({
        ok: false,
        error: "invalid_project_id",
      });
    }
  });

  it("enforces strict 400 invalid_project_id / 404 project_not_found on GET, PUT/PATCH decision, batch-stage, and DELETE (never falls back to projects[0])", async () => {
    const { env, store } = makeEnv(catalogFixture);
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${ADMIN_SECRET}`,
    };

    // 1. GET with omitted project -> 200 default first project
    const getDefault = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/procurement", { headers: authHeaders }),
      env,
    );
    expect(getDefault.status).toBe(200);
    const defaultBody = (await getDefault.json()) as { activeProject: { id: string } | null };
    expect(defaultBody.activeProject?.id).toBe("gpt-6.3-astra");

    // 2. GET with empty / whitespace / invalid chars -> 400 invalid_project_id
    for (const q of ["", "%20%20", "..%2Fbad", "bad%20id", "a"]) {
      const res = await app.fetch(
        new Request(`https://agentied.work/api/v1/admin/procurement?project=${q}`, { headers: authHeaders }),
        env,
      );
      expect(res.status, `GET ?project=${q}`).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, error: "invalid_project_id" });
    }

    // 3. GET with valid but nonexistent project -> 404 project_not_found (NEVER projects[0]!)
    const getMissing = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/procurement?project=nonexistent-proj", { headers: authHeaders }),
      env,
    );
    expect(getMissing.status).toBe(404);
    expect(await getMissing.json()).toMatchObject({
      ok: false,
      error: "project_not_found",
      projectId: "nonexistent-proj",
    });

    // Store-level loadProcurementWorkspace also refuses fallback
    const wsMissing = await loadProcurementWorkspace(env, "nonexistent-proj");
    expect(wsMissing.error).toBe("project_not_found");
    expect(wsMissing.activeProject).toBeNull();
    expect(wsMissing.rows).toEqual([]);

    // 4. PUT and PATCH decision on invalid and nonexistent project
    for (const method of ["PUT", "PATCH"] as const) {
      for (const badParam of ["bad$id", "bad%20id", "-leading", "a"]) {
        const badDec = await app.fetch(
          new Request(`https://agentied.work/api/v1/admin/procurement/decisions/${badParam}/vendor.example`, {
            method,
            headers: authHeaders,
            body: JSON.stringify({ stage: "gate3_primary" }),
          }),
          env,
        );
        expect(badDec.status, `${method} invalid projectId ${badParam}`).toBe(400);
        expect(await badDec.json()).toMatchObject({ ok: false, error: "invalid_project_id" });
      }

      const missingDec = await app.fetch(
        new Request("https://agentied.work/api/v1/admin/procurement/decisions/nonexistent-proj/vendor.example", {
          method,
          headers: authHeaders,
          body: JSON.stringify({ stage: "gate3_primary" }),
        }),
        env,
      );
      expect(missingDec.status, `${method} nonexistent projectId`).toBe(404);
      expect(await missingDec.json()).toMatchObject({
        ok: false,
        error: "project_not_found",
        projectId: "nonexistent-proj",
      });
    }

    // 5. POST batch-stage on empty/invalid and nonexistent project
    for (const badPid of ["", "   ", "../bad"]) {
      const badBatch = await app.fetch(
        new Request("https://agentied.work/api/v1/admin/procurement/batch-stage", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            projectId: badPid,
            stage: "gate3_primary",
            domains: ["vendor.example"],
          }),
        }),
        env,
      );
      expect(badBatch.status, `batch-stage badPid=${JSON.stringify(badPid)}`).toBe(400);
      expect(await badBatch.json()).toMatchObject({ ok: false, error: "invalid_project_id" });
    }

    const missingBatch = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/procurement/batch-stage", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: "nonexistent-proj",
          stage: "gate3_primary",
          domains: ["vendor.example"],
        }),
      }),
      env,
    );
    expect(missingBatch.status).toBe(404);
    expect(await missingBatch.json()).toMatchObject({
      ok: false,
      error: "project_not_found",
      projectId: "nonexistent-proj",
    });

    // 6. DELETE project & decision on invalid and nonexistent project
    for (const badParam of ["bad$id", "bad%20id", "-leading", "a"]) {
      const badDel = await app.fetch(
        new Request(`https://agentied.work/api/v1/admin/procurement/projects/${badParam}`, {
          method: "DELETE",
          headers: authHeaders,
        }),
        env,
      );
      expect(badDel.status, `DELETE invalid projectId ${badParam}`).toBe(400);
      expect(await badDel.json()).toMatchObject({ ok: false, error: "invalid_project_id" });
    }

    const missingDel = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/procurement/projects/nonexistent-proj", {
        method: "DELETE",
        headers: authHeaders,
      }),
      env,
    );
    expect(missingDel.status).toBe(404);
    expect(await missingDel.json()).toMatchObject({
      ok: false,
      error: "project_not_found",
      projectId: "nonexistent-proj",
    });

    const missingDecDel = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/procurement/decisions/nonexistent-proj/vendor.example", {
        method: "DELETE",
        headers: authHeaders,
      }),
      env,
    );
    expect(missingDecDel.status).toBe(404);
    expect(await missingDecDel.json()).toMatchObject({
      ok: false,
      error: "project_not_found",
      projectId: "nonexistent-proj",
    });

    // Nothing was written to KV by any rejected call
    expect(store.has(KV_PROCUREMENT_STATE_KEY)).toBe(false);

    // 7. PUT create project STILL accepts new valid IDs, then DELETE removes it cleanly
    const createRes = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/procurement/projects/claude-opus-5.5", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          modelSlug: "claude-opus-5-5",
          title: "Claude Opus 5.5 新立项",
          category: "text",
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(200);
    const createdBody = (await createRes.json()) as { ok: boolean; activeProject: { id: string } };
    expect(createdBody.ok).toBe(true);
    expect(createdBody.activeProject.id).toBe("claude-opus-5.5");

    const delCreated = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/procurement/projects/claude-opus-5.5", {
        method: "DELETE",
        headers: authHeaders,
      }),
      env,
    );
    expect(delCreated.status).toBe(200);

    // Deleted project now returns 404 project_not_found
    const getDeleted = await app.fetch(
      new Request("https://agentied.work/api/v1/admin/procurement?project=claude-opus-5.5", {
        headers: authHeaders,
      }),
      env,
    );
    expect(getDeleted.status).toBe(404);
    expect(await getDeleted.json()).toMatchObject({ ok: false, error: "project_not_found" });
  });
});

describe("3. evaluatePublicSelfApiSupplyPool & sites.ts: never promotes manual KV stage and never leaks vendor domains/secrets", () => {
  const selfSiteSnapshots = (extraFiles?: Record<string, unknown>) => ({
    "core.json": {
      schema: 1,
      dataVersion: "stage3a-sites",
      updatedAt: "2026-12-23T00:00:00Z",
      corpus: {
        totalIndexed: 1,
        activeGateways: 1,
        pricedStations: 1,
        totalModels: 1,
        verifiedStations: 1,
        flaggedStations: 0,
        freeStations: 0,
      },
      flagships: [
        {
          slug: "deepseek-v4.1-flash",
          canonical: "deepseek-v4.1-flash",
          displayName: "DeepSeek V4.1 Flash",
          family: "deepseek",
          stationCount: 1,
          officialInCny: 2,
          officialOutCny: 8,
          officialCacheCny: 0.2,
          medianMonthlyCny: 10,
        },
      ],
      families: [{ id: "deepseek", count: 1 }],
      adSlots: [],
      changes: [],
      verifications: {},
    },
    "stations.json": {
      schema: 1,
      rows: [
        [
          "agentied.top",
          "Agentied API",
          "A",
          92,
          1,
          "active",
          0,
          null,
          99.9,
          280,
          420,
          "oooooooooooo",
          50000,
          365,
          95,
          80,
          20,
          1.0,
          "L2+",
          88,
          320,
          0.9,
          120,
          6,
          1,
          0,
          0,
          0,
          "2026-12-23T00:00:00Z",
          "agentied",
          "agentied",
          1,
        ],
      ],
    },
    ...extraFiles,
  });

  it("returns empty anonymizedNodes + qualificationSource='none' when only manual KV primary/backup/pilot stages exist", async () => {
    const manualOnlyKv = {
      version: "1",
      updatedAt: "2026-12-23T00:00:00Z",
      projectOverrides: {},
      deletedProjects: [],
      decisions: {
        "gpt-6.3-astra": {
          "secret-primary-vendor.example": {
            domain: "secret-primary-vendor.example",
            stage: "gate3_primary",
            verifiedUnitCny: 1.8,
            productionChannelId: "chan_991_sk-secret1234567890abcd",
            contactOverride: "微信:secret_owner_888",
            adminNote: "秘密主力上游 secret-primary-vendor.example",
            updatedBy: "admin@agentied.work",
            updatedAt: "2026-12-23T00:00:00Z",
          },
          "secret-backup-vendor.example": {
            domain: "secret-backup-vendor.example",
            stage: "gate3_backup",
            verifiedUnitCny: 2.1,
            updatedBy: "admin@agentied.work",
            updatedAt: "2026-12-23T00:00:00Z",
          },
          "secret-pilot-vendor.example": {
            domain: "secret-pilot-vendor.example",
            stage: "pilot_testing",
            verifiedUnitCny: 2.3,
            updatedBy: "admin@agentied.work",
            updatedAt: "2026-12-23T00:00:00Z",
          },
        },
      },
    };

    const { env } = makeEnv(
      selfSiteSnapshots({
        "procurement-catalog.json": {
          schema: 1,
          generatedAt: "2026-12-23T00:00:00Z",
          projects: [
            {
              meta: makeProjectMeta({ id: "gpt-6.3-astra", modelSlug: "gpt-6.3-astra" }),
              rows: [
                makeBaseRow("secret-primary-vendor.example", { loggedIn: false }),
              ],
            },
          ],
        },
      }),
      { [KV_PROCUREMENT_STATE_KEY]: JSON.stringify(manualOnlyKv) },
      { noDb: true },
    );

    const pool = await summarizeSanitizedSupplyPool(env);
    expect(pool.qualificationSource).toBe("none");
    expect(pool.anonymizedNodes).toEqual([]);
    expect(pool.onlineLinesCount).toBe(0);
    expect(pool.verifiedSuppliersCount).toBe(0);
    expect(pool.tracks[0]?.primaryCount).toBe(0);
    expect(pool.tracks[0]?.backupCount).toBe(0);
    expect(pool.tracks[0]?.verifiedCount).toBe(0);

    // Public GET /api/v1/sites/:domain returns the sanitized supplyPool with qualificationSource="none"
    const siteToken = await encodeSiteToken("agentied.top", env);
    const siteHeaders = new Headers({
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": "198.51.100.88",
      "Sec-Fetch-Site": "same-origin",
    });
    const sessionCookie = await createSessionCookieHeader(
      new Request("https://agentied.work", { headers: siteHeaders }),
      env,
    );
    siteHeaders.set("Cookie", sessionCookie.split(";")[0]!);

    const res = await app.fetch(
      new Request(`https://agentied.work/api/v1/sites/${encodeURIComponent(siteToken)}`, {
        headers: siteHeaders,
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      supplyPool?: {
        qualificationSource: string;
        onlineLinesCount: number;
        anonymizedNodes: unknown[];
        tracks: Array<{ primaryCount: number; backupCount: number }>;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.supplyPool).toBeDefined();
    expect(body.supplyPool?.qualificationSource).toBe("none");
    expect(body.supplyPool?.anonymizedNodes).toEqual([]);
    expect(body.supplyPool?.onlineLinesCount).toBe(0);
    expect(body.supplyPool?.tracks[0]?.primaryCount).toBe(0);
    expect(body.supplyPool?.tracks[0]?.backupCount).toBe(0);

    // Zero vendor domain, contact, or credential leakage
    const serialized = JSON.stringify(body.supplyPool);
    for (const secret of [
      "secret-primary-vendor.example",
      "secret-backup-vendor.example",
      "secret-pilot-vendor.example",
      "sk-secret1234567890abcd",
      "secret_owner_888",
      "chan_991",
      "主力直连",
      "异构热备",
      "三单试跑",
    ]) {
      expect(serialized, `supplyPool leaked "${secret}"`).not.toContain(secret);
    }
  });

  it("emits qualificationSource='verified_evidence' with anonymized verified nodes ONLY when real verified evidence exists, never exposing domains/secrets", async () => {
    const { env } = makeEnv(
      selfSiteSnapshots({
        "procurement-catalog.json": {
          schema: 1,
          generatedAt: "2026-12-23T00:00:00Z",
          projects: [
            {
              meta: makeProjectMeta({ id: "gpt-6.3-astra", modelSlug: "gpt-6.3-astra" }),
              rows: [
                makeBaseRow("verified-real-upstream.example", {
                  loggedIn: true,
                  rateGrade: "L-A",
                  contact: "微信:private_upstream_wx",
                }),
                makeBaseRow("unprobed-manual-primary.example", {
                  loggedIn: false,
                  rateGrade: "L-D",
                }),
              ],
            },
          ],
        },
        "enterprise-delivery.json": {
          schema: 2,
          generatedAt: "2026-12-23T00:00:00Z",
          byDomain: {
            "verified-real-upstream.example": FULL_TEXT_ENTERPRISE,
          },
        },
      }),
      {
        [KV_PROCUREMENT_STATE_KEY]: JSON.stringify({
          version: "1",
          updatedAt: "2026-12-23T00:00:00Z",
          projectOverrides: {},
          deletedProjects: [],
          decisions: {
            "verified-real-upstream.example": {},
            "gpt-6.3-astra": {
              "verified-real-upstream.example": {
                domain: "verified-real-upstream.example",
                stage: "gate3_primary",
                updatedBy: "admin@agentied.work",
                updatedAt: "2026-12-23T00:00:00Z",
              },
              "unprobed-manual-primary.example": {
                domain: "unprobed-manual-primary.example",
                stage: "gate3_primary",
                updatedBy: "admin@agentied.work",
                updatedAt: "2026-12-23T00:00:00Z",
              },
            },
          },
        }),
      },
      { noDb: true },
    );

    const pool = await getSelfApiSupplyPoolSummary(env);
    expect(pool.qualificationSource).toBe("verified_evidence");
    expect(pool.verifiedSuppliersCount).toBe(1);
    expect(pool.anonymizedNodes).toHaveLength(1);
    expect(pool.anonymizedNodes[0]?.alias).toBe("严选节点 #01");
    // Manual KV gate3_primary NEVER promotes stageKind to "primary"
    expect(pool.anonymizedNodes[0]?.stageKind).toBe("verified");
    expect(pool.anonymizedNodes[0]?.stageLabel).toBe("实测已验");
    expect(pool.onlineLinesCount).toBe(0);
    expect(pool.tracks[0]?.primaryCount).toBe(0);
    expect(pool.tracks[0]?.verifiedCount).toBe(1);

    const serialized = JSON.stringify(pool);
    for (const secret of [
      "verified-real-upstream.example",
      "unprobed-manual-primary.example",
      "private_upstream_wx",
      "wx_vendor_secret_99",
      "8899776655",
      "tg_vendor_secret",
      "support.secret-vendor.example",
    ]) {
      expect(serialized, `pool leaked "${secret}"`).not.toContain(secret);
    }

    // Pure evaluatePublicSelfApiSupplyPool also scrubs domains/tokens/IPs if passed in titles
    const direct = evaluatePublicSelfApiSupplyPool([
      {
        id: "proj-1",
        modelSlug: "gpt-6.3-astra",
        title: "GPT 6.3 via https://leak.vendor.com api.skyapi.asia 10.20.30.40 sk-1234567890abcdef",
        category: "text",
        unitLabel: "元/M token",
        officialBenchmarkCny: 18,
        rows: [],
      },
    ]);
    expect(direct.qualificationSource).toBe("none");
    expect(direct.anonymizedNodes).toEqual([]);
    expect(direct.tracks[0]?.title).not.toContain("leak.vendor.com");
    expect(direct.tracks[0]?.title).not.toContain("api.skyapi.asia");
    expect(direct.tracks[0]?.title).not.toContain("10.20.30.40");
    expect(direct.tracks[0]?.title).not.toContain("sk-1234567890abcdef");
  });

  it("preserves site-level veto when attachLedger re-evaluates a flagged station with D1 ledger rows", async () => {
    const ledgerMockDb = {
      prepare() {
        return {
          bind() {
            return {
              async all() {
                return {
                  results: [
                    {
                      domain: "flagged-ledger.example",
                      model_slug: "gpt-6.3-astra",
                      group_name: "default",
                      stage: "L4_VERIFIED",
                      tier: "T3",
                      samples_20plus_ok: 1,
                      receipt_tri_match_ok: 1,
                      effective_cny_rate: 1.0,
                      status: "passed",
                      updated_at: "2026-12-23T00:00:00Z",
                    },
                  ],
                };
              },
            };
          },
        };
      },
    };
    const { env } = makeEnv(
      {
        ...selfSiteSnapshots({
          "procurement-catalog.json": {
            schema: 1,
            generatedAt: "2026-12-23T00:00:00Z",
            projects: [
              {
                meta: makeProjectMeta({
                  id: "gpt-ledger-veto",
                  modelSlug: "gpt-6.3-astra",
                  runId: "run-ledger-veto-1",
                }),
                rows: [
                  makeBaseRow("flagged-ledger.example", {
                    loggedIn: true,
                    rateGrade: "L-A",
                    walletRate: 1,
                    uptime30d: 99.8,
                    medianMs: 420,
                  }),
                ],
              },
            ],
          },
          "enterprise-delivery.json": {
            schema: 2,
            generatedAt: "2026-12-23T00:00:00Z",
            byDomain: {
              "flagged-ledger.example": FULL_TEXT_ENTERPRISE,
            },
          },
        }),
        "stations.json": {
          schema: 1,
          rows: [
            [
              "flagged-ledger.example",
              "Flagged Station",
              "D",
              20,
              0,
              "flagged",
              1,
              "黑名单：存在跑路或暗倍风险",
              99.8,
              420,
              600,
              "oooooooooooo",
              10000,
              400,
              90,
              80,
              20,
              1.0,
              "L2+",
              88,
              320,
              0.9,
              120,
              6,
              1,
              0,
              0,
              0,
              "2026-12-23T00:00:00Z",
              "flagged",
              "flagged",
              1,
            ],
          ],
        },
      },
      {},
      { noDb: true },
    );
    env.DB = ledgerMockDb as unknown as Env["DB"];

    const ws = await loadProcurementWorkspace(env, "gpt-ledger-veto");
    expect(ws.error).toBeUndefined();
    const row = ws.rows.find((r) => r.domain === "flagged-ledger.example");
    expect(row).toBeDefined();
    expect(row?.ledgerEvidence?.stage).toBe("L4_VERIFIED");
    expect(row?.ledgerEvidence?.receipt_tri_match_ok).toBe(1);
    expect(row?.domainEvaluation.vetoApplied).toBe(true);
    expect(row?.domainEvaluation.vetoScope).toBe("site");
    expect(row?.domainEvaluation.verdict).toBe("avoid");
  });
});
