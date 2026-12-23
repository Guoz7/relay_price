/**
 * Pure server-side domain rules for supplier qualification & public Self-API supply pool projection.
 *
 * Architectural invariants:
 * - Zero I/O, zero D1/KV/React/route imports.
 * - Category-aware evaluation across "text" | "image" | "video".
 * - Missing required metrics ALWAYS evaluate to "pending", NEVER "passed".
 * - Zero refund net deduction (0) is a valid measured value distinct from null/undefined.
 * - T0/T1 passive-only stations NEVER receive verdict = "enterprise_ready".
 * - Site-level hard vetoes (fraud/blacklist/self-use/billing/security) ALWAYS force verdict = "avoid"
 *   across ALL categories ("text" | "image" | "video"), never masked by text-only checks.
 * - rateGradeCode ("L-A" | "L-B" | "L-C" | "L-D" | "UNKNOWN") is decoupled from Chinese display labels.
 * - loggedInVerified is strictly factual from real login/account evidence, NEVER synthesized from manual KV stage.
 * - Public supply pool NEVER promotes legacy manual KV stage into public primary/backup/pilot supply nodes.
 */

export const DOMAIN_RULES_VERSION = "3.0.0";

export type DomainCategory = "text" | "image" | "video";
export type DomainVerdict = "enterprise_ready" | "partial_verified" | "unprobed" | "avoid";
export type DomainDimStatus = "passed" | "failed" | "pending" | "not_applicable";
export type RateGradeCode = "L-A" | "L-B" | "L-C" | "L-D" | "UNKNOWN";

export interface DomainDimensionResult {
  key: "traffic" | "quality" | "billing" | "capacity" | "stability" | "contact";
  label: string;
  status: DomainDimStatus;
  summary: string;
  reasonCodes: string[];
}

export interface ServerDomainEvaluation {
  ruleVersion: string;
  category: DomainCategory;
  verdict: DomainVerdict;
  passedCount: number;
  totalDims: number;
  vetoApplied: boolean;
  vetoScope: "site" | "group" | "none";
  reasonCodes: string[];
  missingRequired: string[];
  rateGradeCode: RateGradeCode;
  rateTrustLabel: string;
  loggedInVerified: boolean;
  dimensions: DomainDimensionResult[];
  evaluatedAt: string;
}

export interface DomainEvaluationPublicTelemetry {
  weekTokens?: number | null;
  dailyAvgTokens?: number | null;
  perf24hReqs?: number | null;
  perf24hSr?: number | null;
  uptimeKuma?: boolean | null;
  modelPerf24h?: {
    model: string;
    sr: number;
    reqs?: number | null;
    latMs?: number | null;
    tps?: number | null;
  } | null;
}

export interface DomainEvaluationEnterpriseEvidence {
  traffic?: {
    tier?: "mega" | "large" | "medium" | "small" | "unknown";
    label?: string;
    rank?: number | null;
    reqs24h?: number | null;
    sr24h?: number | null;
    weekTokens?: number | null;
    ageDays?: number | null;
    clusterSize?: number | null;
  };
  antiDowngrade?: {
    status?: "pass" | "fail" | "suspect" | "untested";
    model?: string | null;
    echoModel?: string | null;
    rtLow?: number | null;
    rtHigh?: number | null;
    iqPassed?: number | null;
    iqTotal?: number | null;
    source?: string | null;
    probedAt?: string | null;
    reason?: string | null;
  };
  billing?: {
    status?: "pass" | "fail" | "untested";
    ratio?: number | null;
    errorStillCharged?: boolean | null;
    /** Measured net deduction (pre-charge minus refund) on failed task. 0 = verified zero net deduction; null/undefined = unmeasured. */
    failedRefundNetCny?: number | null;
    context16kOk?: boolean | null;
    toolCallOk?: boolean | null;
    promptCacheHit?: boolean | null;
    probedAt?: string | null;
  };
  stress?: {
    status?: "pass" | "fail" | "untested";
    maxConcurrencyPassed?: number | null;
    maxConcurrencyTested?: number | null;
    rateLimit429At?: number | null;
    measuredTpm?: number | null;
    measuredAggTps?: number | null;
    p50Ms?: number | null;
    p95Ms?: number | null;
    ttftP50Ms?: number | null;
    l1Concurrency?: number | null;
    channelMonitorCount?: number | null;
    probedAt?: string | null;
  };
  stability?: {
    status?: "pass" | "fail" | "warn" | "untested";
    uptime30d?: number | null;
    peakRate?: number | null;
    peakMedianMs?: number | null;
    peakDropPct?: number | null;
    sr24h?: number | null;
    statusPage24h?: number | null;
    priceHikes90d?: number | null;
  };
  contacts?: {
    hasContact?: boolean;
    wechat?: string[];
    qq?: string[];
    telegram?: string[];
    supportUrl?: string | null;
    shopUrl?: string | null;
    docsUrl?: string | null;
  };
  media?: {
    imageActualPx?: string | null;
    imageModel?: string | null;
    imageLatencyMs?: number | null;
    videoActualSpec?: string | null;
    videoModel?: string | null;
    videoAsyncDelivered?: boolean | null;
    /** Video failed-task net deduction in CNY (pre-charge - refund). 0 = verified full refund; null/undefined = unmeasured. */
    videoFailedRefundNetCny?: number | null;
  };
  delivery?: {
    score?: number;
    maxScore?: number;
    verdict?: "enterprise_ready" | "partial_verified" | "veto_rejected" | "unprobed" | "untested";
    passedGates?: string[];
    failedGates?: string[];
    vetoReasons?: string[];
    vetoScope?: "site" | "group" | "none";
  };
  verification?: {
    tier?: string;
    tierLevel?: number;
    layers?: {
      t0?: { done?: boolean; summary?: string };
      t1?: { done?: boolean; summary?: string };
      t2?: { done?: boolean; summary?: string };
      t3?: { done?: boolean; summary?: string };
    };
  } | null;
  paidVerify?: {
    status?: string;
    model?: string;
    topupCny?: number | null;
    effectiveRateCnyPerUsd?: number | null;
    rateMatchesClaimed?: boolean | null;
    antiDowngradeStatus?: string | null;
    context32kOk?: boolean | null;
    cacheHitVerified?: boolean | null;
    maxConcurrencyPassed?: number | null;
    sustainedTpm?: number | null;
  } | null;
}

export interface DomainEvaluationLedgerEvidence {
  stage?: string;
  tier?: string;
  samples_20plus_ok?: number;
  receipt_tri_match_ok?: number;
  effective_cny_rate?: number | null;
  status?: string;
}

export interface DomainEvaluationInput {
  category: DomainCategory;
  modelSlug: string;
  evaluatedAt?: string;
  group?: string | null;
  rawModel?: string | null;
  kind?: "call" | "token";
  rateGrade?: string | null;
  rateGradeCode?: RateGradeCode | null;
  walletRate?: number | null;
  /** Strictly factual post-login observation (never synthesized from manual KV stage). */
  loggedInObserved?: boolean;
  /** Explicit factual evidence source for login (manual/stage sources are rejected). */
  loginEvidenceSource?: string | null;
  isManualEntry?: boolean;
  modelMissingPostLogin?: boolean;
  uptime30d?: number | null;
  medianMs?: number | null;
  domainAgeDays?: number | null;
  trafficRank?: number | null;
  contact?: string | null;
  billDriftPct?: number | null;
  billVerdict?: "PASS" | "CONDITIONAL" | "FAIL" | null;
  siteFlagged?: boolean;
  siteFlagReason?: string | null;
  siteBlacklisted?: boolean;
  selfUseMode?: boolean;
  isTrapGroup?: boolean;
  isModelTierMismatch?: boolean;
  publicTelemetry?: DomainEvaluationPublicTelemetry | null;
  enterprise?: DomainEvaluationEnterpriseEvidence | null;
  ledgerEvidence?: DomainEvaluationLedgerEvidence | null;
}

export interface DomainCounts {
  enterprise_ready: number;
  partial_verified: number;
  unprobed: number;
  avoid: number;
}

export interface PublicSelfApiSupplyTrack {
  id: string;
  modelSlug: string;
  title: string;
  category: DomainCategory;
  unitLabel: string;
  officialBenchmarkCny: number | null;
  lowestVerifiedUnitCny: number | null;
  verifiedCount: number;
  primaryCount: number;
  backupCount: number;
  rejectedCount: number;
}

export interface PublicSelfApiSupplyNode {
  alias: string;
  category: DomainCategory;
  modelSlug: string;
  stageLabel: string;
  stageKind: "primary" | "backup" | "pilot" | "verified";
  effectiveUnitCny: number | null;
  unitLabel: string;
  uptime30d: number | null;
  medianMs: number | null;
  rateGrade: string;
  billVerdict: string | null;
}

export interface PublicSelfApiSupplyPool {
  qualificationSource: "verified_evidence" | "none";
  projectCount: number;
  evaluatedSuppliersCount: number;
  verifiedSuppliersCount: number;
  onlineLinesCount: number;
  rejectedTrapsCount: number;
  tracks: PublicSelfApiSupplyTrack[];
  anonymizedNodes: PublicSelfApiSupplyNode[];
}

export interface SupplyPoolProjectInput {
  id: string;
  modelSlug: string;
  title: string;
  category: DomainCategory;
  unitLabel: string;
  officialBenchmarkCny: number | null;
  trapDomains?: string[];
  rows: Array<{
    domain: string;
    rank?: number;
    kind: "call" | "token";
    effectiveUnitCny: number | null;
    uptime30d: number | null;
    medianMs: number | null;
    billVerdict: "PASS" | "CONDITIONAL" | "FAIL" | null;
    domainEvaluation: ServerDomainEvaluation;
    ledgerEvidence?: DomainEvaluationLedgerEvidence | null;
    /**
     * Explicit verified production routing assignment backed by issued telemetry/ledger.
     * NEVER populate from manual KV `stage` ("gate3_primary", "gate3_backup", "pilot_testing").
     */
    verifiedSupplyRole?: "primary" | "backup" | "pilot" | null;
  }>;
}

const VALID_RATE_GRADE_CODES = new Set<RateGradeCode>(["L-A", "L-B", "L-C", "L-D", "UNKNOWN"]);

export const RATE_TRUST_LABELS: Readonly<Record<RateGradeCode, string>> = {
  "L-A": "实充已核",
  "L-B": "多源核定",
  "L-C": "站方自报",
  "L-D": "汇率待核",
  UNKNOWN: "未评级",
};

const INVALID_LOGIN_SOURCES = new Set([
  "",
  "none",
  "manual",
  "manual_stage",
  "stage",
  "inferred",
  "kv_stage",
]);

const SITE_VETO_REASON_RE =
  /黑名单|blacklist|诈骗|跑路|scam|fraud|盗|安全|security|恶意|自用|self[_ -]?use|陷阱|trap|暗倍|偷扣|虚标|报错.*扣|扣费异常|billing|ratio|refund|跑单|倒闭|关停/i;

const TEXT_DOWNGRADE_REASON_RE =
  /降智|downgrade|偷换模型|回显降级|model[_\s-]?swap|reasoning/i;

const DOMAIN_OR_URL_SCRUB_RE =
  /(?:https?:\/\/[^\s]+|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|cn|net|org|io|ai|dev|app|pro|top|xyz|vip|cc|co|me|site|online|cloud|tech|store|shop|work|club|fun|icu|live|world|run|one|gg|uk|us|de|jp|sg|hk|tw|asia|info|biz|link|space|ink|my|id|example|test|local|internal))/gi;

const SECRET_TOKEN_SCRUB_RE = /(?:sk-[A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g;

function finiteOrNull(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function pushUnique(arr: string[], code: string): void {
  if (code && !arr.includes(code)) arr.push(code);
}

export function detectModelFamily(
  slug: string | null | undefined,
  category: DomainCategory,
): { family: string; key: string } {
  const s = (slug || "").toLowerCase();
  if (s.includes("gpt-image")) return { family: "GPT Image", key: "gpt-image" };
  if (/(?:^|[-_])(gpt|o1|o3|o4|codex|chatgpt)/.test(s)) return { family: "GPT", key: "gpt" };
  if (s.includes("claude")) return { family: "Claude", key: "claude" };
  if (s.includes("deepseek")) return { family: "DeepSeek", key: "deepseek" };
  if (s.includes("gemini")) return { family: "Gemini", key: "gemini" };
  if (s.includes("seedance")) return { family: "Seedance", key: "seedance" };
  if (s.includes("seedream")) return { family: "Seedream", key: "seedream" };
  if (s.includes("sora")) return { family: "Sora", key: "sora" };
  if (s.includes("veo")) return { family: "Veo", key: "veo" };
  if (s.includes("kling")) return { family: "可灵 Kling", key: "kling" };
  if (s.includes("minimax") || s.includes("hailuo")) return { family: "海螺 MiniMax", key: "minimax" };
  if (s.includes("vidu")) return { family: "Vidu", key: "vidu" };
  if (s.includes("wan")) return { family: "通义万相", key: "wan" };
  if (s.includes("z-image")) return { family: "Z-Image", key: "z-image" };
  if (s.includes("midjourney") || s.includes("mj_")) return { family: "Midjourney", key: "midjourney" };
  if (s.includes("nano-banana")) return { family: "Nano Banana", key: "nano-banana" };
  if (s.includes("flux")) return { family: "Flux", key: "flux" };
  if (s.includes("qwen")) return { family: "通义 Qwen", key: "qwen" };
  if (s.includes("glm")) return { family: "智谱 GLM", key: "glm" };
  if (s.includes("grok")) return { family: "Grok", key: "grok" };
  if (s.includes("kimi")) return { family: "Kimi", key: "kimi" };
  if (s.includes("doubao")) return { family: "豆包", key: "doubao" };
  if (category === "image") return { family: "图片模型", key: "image" };
  if (category === "video") return { family: "视频模型", key: "video" };
  return { family: "文本模型", key: "text" };
}

export function isSameModelFamily(
  probedModel: string | null | undefined,
  projectSlug: string,
  category: DomainCategory,
): boolean {
  if (!probedModel) return false;
  const target = detectModelFamily(projectSlug, category);
  const probed = detectModelFamily(probedModel, category);
  if (target.key === "text" || target.key === "image" || target.key === "video") return true;
  return target.key === probed.key;
}

export function normalizeRateGrade(
  raw: string | null | undefined,
  explicitCode?: RateGradeCode | null,
): { rateGradeCode: RateGradeCode; rateTrustLabel: string } {
  if (explicitCode && VALID_RATE_GRADE_CODES.has(explicitCode)) {
    return {
      rateGradeCode: explicitCode,
      rateTrustLabel: RATE_TRUST_LABELS[explicitCode],
    };
  }
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  let code: RateGradeCode = "UNKNOWN";
  if (s.startsWith("L-A") || s === "VERIFIED") {
    code = "L-A";
  } else if (s.startsWith("L-B") || s === "MULTI_SOURCE") {
    code = "L-B";
  } else if (
    s.startsWith("L-C") ||
    s === "CLAIMED" ||
    s === "NOTICE_EXPLICIT_RATE" ||
    s === "ANCHOR_INFERRED_73"
  ) {
    code = "L-C";
  } else if (
    s.startsWith("L-D") ||
    s === "SUSPECTED_DEFAULT_73" ||
    s === "AMBIGUOUS_73" ||
    s === "USD_FX_CONFLICT" ||
    s === "NULL_RATE"
  ) {
    code = "L-D";
  }
  return {
    rateGradeCode: code,
    rateTrustLabel: RATE_TRUST_LABELS[code],
  };
}

function parseImagePixels(raw: string | null | undefined): { width: number; height: number } | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^(\d{2,5})\s*[x×*]\s*(\d{2,5})$/i);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}

function isPaidVerifyDone(
  paid: DomainEvaluationEnterpriseEvidence["paidVerify"],
): boolean {
  if (!paid || typeof paid !== "object") return false;
  const st = typeof paid.status === "string" ? paid.status.trim().toLowerCase() : "";
  if (st && st !== "untested" && st !== "pending" && st !== "skipped") return true;
  const topup = finiteOrNull(paid.topupCny);
  return topup !== null && topup > 0;
}

function normalizeAntiDowngradeStatus(
  raw: unknown,
): "pass" | "fail" | "suspect" | "untested" {
  if (raw === "pass" || raw === "fail" || raw === "suspect") return raw;
  return "untested";
}

function fmtTokenShort(n: number): string {
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)}M`;
  return `${Math.round(n)}`;
}

/**
 * Pure server-side evaluation of a supplier candidate across all 6 business dimensions.
 */
export function evaluateSupplierDomain(input: DomainEvaluationInput): ServerDomainEvaluation {
  const category: DomainCategory =
    input.category === "image" || input.category === "video" ? input.category : "text";
  const evaluatedAt =
    typeof input.evaluatedAt === "string" && input.evaluatedAt.trim()
      ? input.evaluatedAt.trim()
      : new Date().toISOString();

  const ent = input.enterprise ?? null;
  const tele = input.publicTelemetry ?? null;
  const ledger = input.ledgerEvidence ?? null;

  const { rateGradeCode, rateTrustLabel } = normalizeRateGrade(input.rateGrade, input.rateGradeCode);

  // Strictly factual login verification — NEVER inferred from manual KV stage
  const hasRealL1Session =
    (finiteOrNull(ent?.stress?.l1Concurrency) ?? 0) > 0 ||
    (finiteOrNull(ent?.stress?.channelMonitorCount) ?? 0) > 0;
  const hasPaidVerify = isPaidVerifyDone(ent?.paidVerify);
  const hasLedgerLogin = Boolean(
    ledger &&
      (ledger.receipt_tri_match_ok === 1 ||
        ledger.samples_20plus_ok === 1 ||
        finiteOrNull(ledger.effective_cny_rate) !== null),
  );
  const loginSourceClean =
    typeof input.loginEvidenceSource === "string"
      ? input.loginEvidenceSource.trim().toLowerCase()
      : null;
  const hasObservedLoginFlag =
    input.loggedInObserved === true &&
    !input.isManualEntry &&
    (loginSourceClean === null || !INVALID_LOGIN_SOURCES.has(loginSourceClean));
  const loggedInVerified = Boolean(
    hasObservedLoginFlag ||
      hasRealL1Session ||
      hasPaidVerify ||
      hasLedgerLogin ||
      Boolean(ent?.verification?.layers?.t1?.done && !input.isManualEntry),
  );

  const topReasonCodes: string[] = [];
  const missingRequired: string[] = [];

  // ---------------- Dimension 1: traffic ----------------
  const traffic = ent?.traffic;
  const trafficTier = traffic?.tier;
  const weekTokens = finiteOrNull(traffic?.weekTokens) ?? finiteOrNull(tele?.weekTokens);
  const dailyAvgTokens =
    finiteOrNull(tele?.dailyAvgTokens) ??
    (weekTokens !== null && weekTokens > 0 ? Math.round(weekTokens / 7) : null);
  const reqs24h = finiteOrNull(traffic?.reqs24h) ?? finiteOrNull(tele?.perf24hReqs);
  const rank = finiteOrNull(traffic?.rank) ?? finiteOrNull(input.trafficRank);
  const hasAnyTrafficMetric =
    (trafficTier != null && trafficTier !== "unknown") ||
    (dailyAvgTokens !== null && dailyAvgTokens > 0) ||
    (reqs24h !== null && reqs24h > 0) ||
    (rank !== null && rank > 0);

  let trafficDim: DomainDimensionResult;
  if (!hasAnyTrafficMetric) {
    pushUnique(missingRequired, "traffic_scale");
    trafficDim = {
      key: "traffic",
      label: "流量体量",
      status: "pending",
      summary: "缺少公开体量指标，待观测",
      reasonCodes: ["traffic_unmeasured"],
    };
  } else if (
    trafficTier === "mega" ||
    trafficTier === "large" ||
    (dailyAvgTokens !== null && dailyAvgTokens >= 10e9) ||
    (reqs24h !== null && reqs24h >= 100_000) ||
    (rank !== null && rank > 0 && rank <= 1_000_000)
  ) {
    const parts: string[] = [];
    if (trafficTier === "mega") parts.push("超大盘");
    else if (trafficTier === "large") parts.push("大盘");
    if (dailyAvgTokens !== null && dailyAvgTokens > 0) parts.push(`日均 ${fmtTokenShort(dailyAvgTokens)}`);
    else if (rank !== null && rank > 0) parts.push(`Rank #${Math.round(rank).toLocaleString()}`);
    trafficDim = {
      key: "traffic",
      label: "流量体量",
      status: "passed",
      summary: parts.join(" · ") || "体量达标",
      reasonCodes: ["traffic_scale_sufficient"],
    };
  } else if (
    trafficTier === "small" ||
    (dailyAvgTokens !== null && dailyAvgTokens > 0 && dailyAvgTokens < 3e9)
  ) {
    trafficDim = {
      key: "traffic",
      label: "流量体量",
      status: "failed",
      summary: "站盘体量偏小，抗峰值能力不足",
      reasonCodes: ["traffic_scale_small"],
    };
  } else {
    trafficDim = {
      key: "traffic",
      label: "流量体量",
      status: "pending",
      summary: "中盘体量，大流量承接待进一步核验",
      reasonCodes: ["traffic_below_enterprise_tier"],
    };
  }

  // ---------------- Dimension 2: quality (category-aware) ----------------
  const ad = ent?.antiDowngrade;
  const adStatus =
    normalizeAntiDowngradeStatus(ent?.paidVerify?.antiDowngradeStatus) !== "untested"
      ? normalizeAntiDowngradeStatus(ent?.paidVerify?.antiDowngradeStatus)
      : normalizeAntiDowngradeStatus(ad?.status);
  const probedTextModel = ad?.model ?? ent?.paidVerify?.model ?? null;
  const sameTextFamily = isSameModelFamily(probedTextModel, input.modelSlug, "text");

  const media = ent?.media;
  const mPerf = tele?.modelPerf24h ?? null;
  let qualityDim: DomainDimensionResult;

  if (category === "text") {
    if (input.isModelTierMismatch) {
      qualityDim = {
        key: "quality",
        label: "模型真伪与防降智",
        status: "failed",
        summary: "型号档位不匹配，存在降配混入风险",
        reasonCodes: ["model_tier_mismatch"],
      };
    } else if (adStatus === "fail") {
      qualityDim = {
        key: "quality",
        label: "模型真伪与防降智",
        status: "failed",
        summary: sameTextFamily ? "同族模型实测降智" : "站内他模实测降智",
        reasonCodes: [sameTextFamily ? "anti_downgrade_failed" : "anti_downgrade_failed_other_family"],
      };
    } else if (adStatus === "suspect") {
      qualityDim = {
        key: "quality",
        label: "模型真伪与防降智",
        status: "failed",
        summary: "防降智探针存疑，待人工复核",
        reasonCodes: ["anti_downgrade_suspect"],
      };
    } else if (adStatus === "pass") {
      if (probedTextModel && !sameTextFamily) {
        pushUnique(missingRequired, "text_same_family_probe");
        qualityDim = {
          key: "quality",
          label: "模型真伪与防降智",
          status: "pending",
          summary: `仅测得他模 ${probedTextModel} 通过，目标模型族待复测`,
          reasonCodes: ["anti_downgrade_other_family_only"],
        };
      } else {
        qualityDim = {
          key: "quality",
          label: "模型真伪与防降智",
          status: "passed",
          summary: probedTextModel ? `${probedTextModel} 防降智实测通过` : "防降智实测通过",
          reasonCodes: ["anti_downgrade_passed"],
        };
      }
    } else {
      pushUnique(missingRequired, "text_anti_downgrade_probe");
      qualityDim = {
        key: "quality",
        label: "模型真伪与防降智",
        status: "pending",
        summary: "尚未完成防降智实测",
        reasonCodes: ["anti_downgrade_untested"],
      };
    }
  } else if (category === "image") {
    const px = parseImagePixels(media?.imageActualPx);
    const sameImgFamily = !media?.imageModel || isSameModelFamily(media.imageModel, input.modelSlug, "image");
    if (input.isModelTierMismatch) {
      qualityDim = {
        key: "quality",
        label: "出图真伪与像素核验",
        status: "failed",
        summary: "图片型号档位不匹配",
        reasonCodes: ["model_tier_mismatch"],
      };
    } else if (!px) {
      pushUnique(missingRequired, "image_pixel_probe");
      qualityDim = {
        key: "quality",
        label: "出图真伪与像素核验",
        status: "pending",
        summary: "尚未实测出图实际像素分辨率",
        reasonCodes: ["image_pixel_untested"],
      };
    } else if (px.width < 512 || px.height < 512) {
      qualityDim = {
        key: "quality",
        label: "出图真伪与像素核验",
        status: "failed",
        summary: `实测分辨率 ${px.width}x${px.height} 疑似缩水`,
        reasonCodes: ["image_pixel_undersized"],
      };
    } else if (!sameImgFamily) {
      pushUnique(missingRequired, "image_same_family_probe");
      qualityDim = {
        key: "quality",
        label: "出图真伪与像素核验",
        status: "pending",
        summary: `仅测得他模 ${media?.imageModel} (${px.width}x${px.height})，目标生图族待复测`,
        reasonCodes: ["image_other_family_only"],
      };
    } else {
      qualityDim = {
        key: "quality",
        label: "出图真伪与像素核验",
        status: "passed",
        summary: `实测出图 ${px.width}x${px.height} 通过`,
        reasonCodes: ["image_pixel_verified"],
      };
    }
  } else {
    // video: 24h public telemetry is observational only and NEVER passes quality
    const sameVideoFamily = !media?.videoModel || isSameModelFamily(media.videoModel, input.modelSlug, "video");
    const hasVideoSpec = Boolean(typeof media?.videoActualSpec === "string" && media.videoActualSpec.trim());
    if (input.isModelTierMismatch) {
      qualityDim = {
        key: "quality",
        label: "视频出片与异步交付",
        status: "failed",
        summary: "视频型号存在降配变体风险",
        reasonCodes: ["model_tier_mismatch"],
      };
    } else if (media?.videoAsyncDelivered === false) {
      qualityDim = {
        key: "quality",
        label: "视频出片与异步交付",
        status: "failed",
        summary: "异步视频成片实测失败",
        reasonCodes: ["video_async_delivery_failed"],
      };
    } else if (media?.videoAsyncDelivered === true && hasVideoSpec) {
      if (!sameVideoFamily) {
        pushUnique(missingRequired, "video_same_family_probe");
        qualityDim = {
          key: "quality",
          label: "视频出片与异步交付",
          status: "pending",
          summary: `仅测得他模 ${media?.videoModel} 异步出片，目标视频族待复测`,
          reasonCodes: ["video_other_family_only"],
        };
      } else {
        qualityDim = {
          key: "quality",
          label: "视频出片与异步交付",
          status: "passed",
          summary: `异步出片实测通过 (${media!.videoActualSpec!.trim()})`,
          reasonCodes: ["video_async_delivery_verified"],
        };
      }
    } else if (media?.videoAsyncDelivered === true && !hasVideoSpec) {
      pushUnique(missingRequired, "video_actual_spec");
      qualityDim = {
        key: "quality",
        label: "视频出片与异步交付",
        status: "pending",
        summary: "缺少实测成片分辨率/时长规格",
        reasonCodes: ["video_spec_unmeasured"],
      };
    } else if (mPerf && (mPerf.reqs ?? 0) >= 5 && mPerf.sr < 50) {
      qualityDim = {
        key: "quality",
        label: "视频出片与异步交付",
        status: "failed",
        summary: `近 24h 模型成功率仅 ${mPerf.sr}%`,
        reasonCodes: ["video_24h_sr_degraded"],
      };
    } else {
      pushUnique(missingRequired, "video_async_delivery_probe");
      qualityDim = {
        key: "quality",
        label: "视频出片与异步交付",
        status: "pending",
        summary: mPerf
          ? `近 24h 观测 ${mPerf.sr}%（仅观测，待成片实测）`
          : "尚未完成异步视频成片实测",
        reasonCodes: ["video_async_delivery_untested"],
      };
    }
  }

  // ---------------- Dimension 3: billing & refund net deduction ----------------
  const bill = ent?.billing;
  const rawRefundNet =
    category === "video"
      ? (media?.videoFailedRefundNetCny ?? bill?.failedRefundNetCny)
      : bill?.failedRefundNetCny;
  const failedRefundNetCny = finiteOrNull(rawRefundNet);
  const errorStillCharged = typeof bill?.errorStillCharged === "boolean" ? bill.errorStillCharged : null;
  const billRatio = finiteOrNull(bill?.ratio);
  const billDriftPct = finiteOrNull(input.billDriftPct);

  const billingReasonCodes: string[] = [];
  let billingFailed = false;
  if (failedRefundNetCny !== null && failedRefundNetCny > 0) {
    billingFailed = true;
    pushUnique(billingReasonCodes, "failed_task_net_charged");
  }
  if (errorStillCharged === true) {
    billingFailed = true;
    pushUnique(billingReasonCodes, "error_still_charged");
  }
  if (bill?.status === "fail") {
    billingFailed = true;
    pushUnique(billingReasonCodes, "billing_ratio_failed");
  }
  if (billRatio !== null && billRatio > 1.25) {
    billingFailed = true;
    pushUnique(billingReasonCodes, "billing_ratio_inflated");
  }
  if (input.billVerdict === "FAIL") {
    billingFailed = true;
    pushUnique(billingReasonCodes, "bill_drift_failed");
  }
  if (billDriftPct !== null && Math.abs(billDriftPct) > 30) {
    billingFailed = true;
    pushUnique(billingReasonCodes, "bill_drift_excessive");
  }
  if (ent?.paidVerify?.rateMatchesClaimed === false) {
    billingFailed = true;
    pushUnique(billingReasonCodes, "paid_rate_mismatch");
  }

  const refundVerifiedZero = failedRefundNetCny === 0;
  const refundMeasuredClean = refundVerifiedZero || errorStillCharged === false;
  const refundUnmeasured = failedRefundNetCny === null && errorStillCharged === null;
  if (refundVerifiedZero) {
    pushUnique(billingReasonCodes, "refund_net_zero_verified");
  } else if (errorStillCharged === false) {
    pushUnique(billingReasonCodes, "error_not_charged_verified");
  }

  const hasPricingReconciliation =
    (billRatio !== null && billRatio > 0 && billRatio <= 1.25) ||
    input.billVerdict === "PASS" ||
    ledger?.receipt_tri_match_ok === 1 ||
    ent?.paidVerify?.rateMatchesClaimed === true;

  let billingDim: DomainDimensionResult;
  const billingLabel = category === "text" ? "账单对账与计费口径" : "按次计费与退费净额";

  if (billingFailed) {
    billingDim = {
      key: "billing",
      label: billingLabel,
      status: "failed",
      summary:
        failedRefundNetCny !== null && failedRefundNetCny > 0
          ? `失败任务净扣 ¥${failedRefundNetCny}，未全额退费`
          : errorStillCharged === true
            ? "报错仍扣费异常"
            : billRatio !== null && billRatio > 1.25
              ? `实测扣费倍率异常 (${Number(billRatio.toFixed(2))}×)`
              : "计费对账不通过",
      reasonCodes: billingReasonCodes,
    };
  } else if (category === "video" || category === "image") {
    if (refundUnmeasured) {
      pushUnique(billingReasonCodes, "refund_net_unmeasured");
      pushUnique(missingRequired, "billing_refund_net");
      if (!hasPricingReconciliation) {
        pushUnique(billingReasonCodes, "billing_reconciliation_unmeasured");
        pushUnique(missingRequired, "billing_reconciliation");
      }
      billingDim = {
        key: "billing",
        label: billingLabel,
        status: "pending",
        summary: "缺少失败任务退费净额实测，待核验",
        reasonCodes: billingReasonCodes,
      };
    } else if (!hasPricingReconciliation) {
      pushUnique(billingReasonCodes, "billing_reconciliation_unmeasured");
      pushUnique(missingRequired, "billing_reconciliation");
      billingDim = {
        key: "billing",
        label: billingLabel,
        status: "pending",
        summary: refundVerifiedZero
          ? "失败退费净扣 0 已核，待补齐实扣对账"
          : "退费已核，待补齐单价实扣对账",
        reasonCodes: billingReasonCodes,
      };
    } else {
      pushUnique(billingReasonCodes, "billing_verified");
      billingDim = {
        key: "billing",
        label: billingLabel,
        status: "passed",
        summary: refundVerifiedZero
          ? "实扣一致 · 失败退费净扣 0 元 ✓"
          : "计费与退费核验通过",
        reasonCodes: billingReasonCodes,
      };
    }
  } else {
    // text billing
    if (hasPricingReconciliation) {
      pushUnique(billingReasonCodes, "billing_verified");
      billingDim = {
        key: "billing",
        label: billingLabel,
        status: "passed",
        summary:
          billRatio !== null
            ? `实测倍率 ${Number(billRatio.toFixed(2))}×${refundVerifiedZero ? " · 退费净扣 0" : ""}`
            : "账单对账通过",
        reasonCodes: billingReasonCodes,
      };
    } else {
      pushUnique(billingReasonCodes, "billing_reconciliation_unmeasured");
      pushUnique(missingRequired, "billing_reconciliation");
      billingDim = {
        key: "billing",
        label: billingLabel,
        status: "pending",
        summary: "尚未完成实扣倍率与账单对账",
        reasonCodes: billingReasonCodes,
      };
    }
  }

  if (
    (rateGradeCode === "L-D" || rateGradeCode === "UNKNOWN") &&
    finiteOrNull(ent?.paidVerify?.effectiveRateCnyPerUsd) === null
  ) {
    pushUnique(topReasonCodes, "rate_unverified");
    pushUnique(missingRequired, "rate_verification");
  }

  // ---------------- Dimension 4: capacity (concurrency & TPM) ----------------
  const stress = ent?.stress;
  const maxConcPassed =
    finiteOrNull(ent?.paidVerify?.maxConcurrencyPassed) ??
    finiteOrNull(stress?.maxConcurrencyPassed);
  const measuredTpm =
    finiteOrNull(ent?.paidVerify?.sustainedTpm) ?? finiteOrNull(stress?.measuredTpm);
  const stressStatus = stress?.status;

  let capacityDim: DomainDimensionResult;
  const capacityLabel = category === "text" ? "阶梯并发与实测吞吐" : "队列并发与响应耗时";

  if (stressStatus === "fail") {
    capacityDim = {
      key: "capacity",
      label: capacityLabel,
      status: "failed",
      summary:
        finiteOrNull(stress?.rateLimit429At) !== null
          ? `并发受限 (${stress!.rateLimit429At} 路触发 429)`
          : "阶梯并发压测未通过",
      reasonCodes: ["capacity_stress_failed"],
    };
  } else if (
    (maxConcPassed !== null && maxConcPassed > 0) ||
    (measuredTpm !== null && measuredTpm > 0)
  ) {
    if (
      stressStatus === "pass" ||
      (maxConcPassed !== null && maxConcPassed >= 5) ||
      (measuredTpm !== null && measuredTpm >= 10_000)
    ) {
      const parts: string[] = [];
      if (maxConcPassed !== null && maxConcPassed > 0) parts.push(`${maxConcPassed} 路并发`);
      if (measuredTpm !== null && measuredTpm > 0) parts.push(`${Math.round(measuredTpm).toLocaleString()} TPM`);
      capacityDim = {
        key: "capacity",
        label: capacityLabel,
        status: "passed",
        summary: parts.join(" · ") || "压测通过",
        reasonCodes: ["capacity_verified"],
      };
    } else {
      capacityDim = {
        key: "capacity",
        label: capacityLabel,
        status: "pending",
        summary: "已测并发/吞吐低于企业门槛，待复测",
        reasonCodes: ["capacity_below_enterprise_threshold"],
      };
    }
  } else {
    pushUnique(missingRequired, "capacity_stress_probe");
    capacityDim = {
      key: "capacity",
      label: capacityLabel,
      status: "pending",
      summary: "尚未完成阶梯并发与 TPM 压测",
      reasonCodes: ["capacity_unmeasured"],
    };
  }

  // ---------------- Dimension 5: stability & price history ----------------
  const stab = ent?.stability;
  const uptime30d = finiteOrNull(stab?.uptime30d) ?? finiteOrNull(input.uptime30d);
  const peakRate = finiteOrNull(stab?.peakRate);
  const sr24h = finiteOrNull(stab?.sr24h) ?? finiteOrNull(tele?.perf24hSr);
  const stabStatus = stab?.status;

  let stabilityDim: DomainDimensionResult;
  if (
    stabStatus === "fail" ||
    (uptime30d !== null && uptime30d < 90) ||
    (peakRate !== null && peakRate < 85)
  ) {
    stabilityDim = {
      key: "stability",
      label: "稳定性与调价史",
      status: "failed",
      summary:
        peakRate !== null && peakRate < 85
          ? `晚高峰可用率仅 ${peakRate}%`
          : uptime30d !== null
            ? `30 日可达率仅 ${uptime30d}%`
            : "稳定性不达标",
      reasonCodes: ["stability_degraded"],
    };
  } else if (uptime30d === null && peakRate === null && sr24h === null) {
    pushUnique(missingRequired, "stability_metrics");
    stabilityDim = {
      key: "stability",
      label: "稳定性与调价史",
      status: "pending",
      summary: "缺少 30 日可达率与晚高峰观测数据",
      reasonCodes: ["stability_unmeasured"],
    };
  } else if (
    stabStatus === "warn" ||
    (uptime30d !== null && uptime30d < 97) ||
    (peakRate !== null && peakRate < 95)
  ) {
    stabilityDim = {
      key: "stability",
      label: "稳定性与调价史",
      status: "pending",
      summary: "稳定性存在波动，待持续观察",
      reasonCodes: ["stability_fluctuating"],
    };
  } else if (
    stabStatus === "pass" ||
    (uptime30d !== null && uptime30d >= 97) ||
    (peakRate !== null && peakRate >= 95)
  ) {
    const parts: string[] = [];
    if (uptime30d !== null) parts.push(`30 日 ${uptime30d}%`);
    if (peakRate !== null) parts.push(`晚高峰 ${peakRate}%`);
    stabilityDim = {
      key: "stability",
      label: "稳定性与调价史",
      status: "passed",
      summary: parts.join(" · ") || "稳定性达标",
      reasonCodes: ["stability_verified"],
    };
  } else {
    pushUnique(missingRequired, "stability_metrics");
    stabilityDim = {
      key: "stability",
      label: "稳定性与调价史",
      status: "pending",
      summary: "仅含短期 24h 观测，缺少 30 日稳定性基线",
      reasonCodes: ["stability_baseline_missing"],
    };
  }

  // ---------------- Dimension 6: contact & business reachability ----------------
  const ct = ent?.contacts;
  const hasContact = Boolean(
    ct?.hasContact ||
      (Array.isArray(ct?.wechat) && ct.wechat.length > 0) ||
      (Array.isArray(ct?.qq) && ct.qq.length > 0) ||
      (Array.isArray(ct?.telegram) && ct.telegram.length > 0) ||
      (typeof ct?.supportUrl === "string" && ct.supportUrl.trim()) ||
      (typeof input.contact === "string" && input.contact.trim()),
  );
  const contactDim: DomainDimensionResult = hasContact
    ? {
        key: "contact",
        label: "商务直连与售后支持",
        status: "passed",
        summary: "已登记站方联系方式/客服入口",
        reasonCodes: ["contact_reachable"],
      }
    : {
        key: "contact",
        label: "商务直连与售后支持",
        status: "pending",
        summary: "暂无已核商务联系方式",
        reasonCodes: ["contact_missing"],
      };

  const dimensions: DomainDimensionResult[] = [
    trafficDim,
    qualityDim,
    billingDim,
    capacityDim,
    stabilityDim,
    contactDim,
  ];
  const applicableDims = dimensions.filter((d) => d.status !== "not_applicable");
  const passedCount = applicableDims.filter((d) => d.status === "passed").length;
  const totalDims = applicableDims.length;

  // ---------------- Site-level vs Group-level Veto Evaluation ----------------
  const siteVetoCodes: string[] = [];
  const groupVetoCodes: string[] = [];

  if (input.siteBlacklisted === true) pushUnique(siteVetoCodes, "veto_site_blacklisted");
  if (input.siteFlagged === true) pushUnique(siteVetoCodes, "veto_site_flagged");
  if (input.selfUseMode === true) pushUnique(siteVetoCodes, "veto_site_self_use");
  if (typeof input.siteFlagReason === "string" && input.siteFlagReason.trim() && SITE_VETO_REASON_RE.test(input.siteFlagReason)) {
    pushUnique(siteVetoCodes, "veto_site_flag_reason");
  }
  if (errorStillCharged === true) pushUnique(siteVetoCodes, "veto_site_error_still_charged");
  if (failedRefundNetCny !== null && failedRefundNetCny > 0) {
    pushUnique(siteVetoCodes, "veto_site_failed_task_charged");
  }
  if (bill?.status === "fail") pushUnique(siteVetoCodes, "veto_site_billing_fraud");
  if (billRatio !== null && billRatio > 1.25) pushUnique(siteVetoCodes, "veto_site_billing_ratio_inflated");
  if (input.billVerdict === "FAIL") pushUnique(siteVetoCodes, "veto_site_bill_drift_fail");

  const deliv = ent?.delivery;
  if (deliv?.vetoScope === "site") {
    pushUnique(siteVetoCodes, "veto_site_delivery_rejected");
  }
  const rawVetoReasons = Array.isArray(deliv?.vetoReasons)
    ? deliv.vetoReasons.map((r) => String(r || "").trim()).filter(Boolean)
    : [];
  for (const reason of rawVetoReasons) {
    if (SITE_VETO_REASON_RE.test(reason)) {
      pushUnique(siteVetoCodes, "veto_site_hard_violation");
    } else if (TEXT_DOWNGRADE_REASON_RE.test(reason)) {
      if (category === "text") {
        pushUnique(groupVetoCodes, "veto_group_anti_downgrade");
      } else {
        // Explicit cross-category record; NEVER hides site-level vetoes.
        pushUnique(topReasonCodes, "cross_category_text_downgrade_warning");
      }
    } else if (deliv?.vetoScope === "group") {
      pushUnique(groupVetoCodes, "veto_group_delivery_rejected");
    } else {
      pushUnique(siteVetoCodes, "veto_site_delivery_rejected");
    }
  }
  if (deliv?.verdict === "veto_rejected" && rawVetoReasons.length === 0) {
    if (deliv.vetoScope === "group") {
      pushUnique(groupVetoCodes, "veto_group_delivery_rejected");
    } else {
      pushUnique(siteVetoCodes, "veto_site_delivery_rejected");
    }
  }

  // Group-level / candidate-level vetoes
  if (input.isTrapGroup === true) pushUnique(groupVetoCodes, "veto_group_trap");
  if (input.modelMissingPostLogin === true) {
    pushUnique(groupVetoCodes, "veto_group_model_missing_post_login");
  }
  if (input.isModelTierMismatch === true) {
    pushUnique(groupVetoCodes, "veto_group_model_tier_mismatch");
  }
  if (adStatus === "fail") {
    if (category === "text") {
      pushUnique(groupVetoCodes, "veto_group_anti_downgrade");
    } else {
      pushUnique(topReasonCodes, "cross_category_text_downgrade_warning");
    }
  }

  const vetoScope: "site" | "group" | "none" =
    siteVetoCodes.length > 0 ? "site" : groupVetoCodes.length > 0 ? "group" : "none";
  const vetoApplied = vetoScope !== "none";
  for (const code of siteVetoCodes) pushUnique(topReasonCodes, code);
  for (const code of groupVetoCodes) pushUnique(topReasonCodes, code);

  // ---------------- Active Probe (T2+) Gate ----------------
  const hasActiveTextProbe =
    category === "text" && (adStatus === "pass" || adStatus === "fail" || adStatus === "suspect");
  const hasActiveImageProbe = category === "image" && parseImagePixels(media?.imageActualPx) !== null;
  const hasActiveVideoProbe =
    category === "video" &&
    (media?.videoAsyncDelivered === true || media?.videoAsyncDelivered === false);
  const hasActiveBillingProbe =
    billRatio !== null ||
    failedRefundNetCny !== null ||
    errorStillCharged !== null ||
    input.billVerdict === "PASS" ||
    input.billVerdict === "FAIL";
  const hasActiveStressProbe =
    (finiteOrNull(stress?.maxConcurrencyTested) ?? 0) > 0 ||
    (maxConcPassed ?? 0) > 0 ||
    (measuredTpm ?? 0) > 0;
  const hasActiveLedgerProbe = Boolean(
    ledger && (ledger.samples_20plus_ok === 1 || ledger.receipt_tri_match_ok === 1),
  );
  const hasActiveProbe = Boolean(
    hasActiveTextProbe ||
      hasActiveImageProbe ||
      hasActiveVideoProbe ||
      hasActiveBillingProbe ||
      hasActiveStressProbe ||
      hasPaidVerify ||
      hasActiveLedgerProbe,
  );

  if (!hasActiveProbe) {
    pushUnique(topReasonCodes, "passive_only_unverified");
    pushUnique(missingRequired, "active_t2_probe");
  }

  // ---------------- Final Verdict ----------------
  const anyDimFailed = dimensions.some((d) => d.status === "failed");
  const hasCrossCategoryDowngrade = topReasonCodes.includes("cross_category_text_downgrade_warning");

  let verdict: DomainVerdict;
  if (vetoApplied) {
    verdict = "avoid";
  } else if (!hasActiveProbe) {
    // T0 / T1 passive-only stations MUST NEVER receive "enterprise_ready"
    verdict = loggedInVerified ? "partial_verified" : "unprobed";
  } else if (
    !anyDimFailed &&
    !hasCrossCategoryDowngrade &&
    qualityDim.status === "passed" &&
    billingDim.status === "passed" &&
    stabilityDim.status === "passed" &&
    passedCount >= 4
  ) {
    verdict = "enterprise_ready";
  } else {
    verdict = "partial_verified";
  }

  return {
    ruleVersion: DOMAIN_RULES_VERSION,
    category,
    verdict,
    passedCount,
    totalDims,
    vetoApplied,
    vetoScope,
    reasonCodes: topReasonCodes,
    missingRequired,
    rateGradeCode,
    rateTrustLabel,
    loggedInVerified,
    dimensions,
    evaluatedAt,
  };
}

export function computeDomainCounts(
  evaluations: ReadonlyArray<ServerDomainEvaluation>,
): DomainCounts {
  const counts: DomainCounts = {
    enterprise_ready: 0,
    partial_verified: 0,
    unprobed: 0,
    avoid: 0,
  };
  for (const ev of evaluations) {
    counts[ev.verdict] += 1;
  }
  return counts;
}

function scrubPublicSupplyText(raw: string): string {
  return raw
    .replace(SECRET_TOKEN_SCRUB_RE, "")
    .replace(DOMAIN_OR_URL_SCRUB_RE, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function hasVerifiedSupplyEvidence(
  evalResult: ServerDomainEvaluation,
  ledger: DomainEvaluationLedgerEvidence | null | undefined,
): boolean {
  if (evalResult.verdict === "avoid") return false;
  if (evalResult.verdict === "enterprise_ready") return true;
  const ledgerVerified = Boolean(
    ledger &&
      ledger.receipt_tri_match_ok === 1 &&
      ledger.samples_20plus_ok === 1 &&
      typeof ledger.status === "string" &&
      ledger.status.trim().toLowerCase() === "verified",
  );
  return ledgerVerified;
}

/**
 * Pure sanitizer for SelfApiPage's public `supplyPool`.
 *
 * Security & truthfulness invariants:
 * - NEVER reads or promotes manual KV `stage` ("gate3_primary", "gate3_backup", "pilot_testing", etc.)
 *   into public primary/backup/pilot supply nodes or counts.
 * - Only rows backed by real verified domain evaluation ("enterprise_ready") or closed-loop ledger
 *   verification qualify for anonymized supply nodes.
 * - When no real verified supply exists, returns empty `anonymizedNodes: []`, `onlineLinesCount: 0`,
 *   and explicit `qualificationSource: "none"`.
 * - Never emits vendor domains, URLs, contacts, admin notes, channel IDs, or credentials.
 */
export function evaluatePublicSelfApiSupplyPool(
  projects: ReadonlyArray<SupplyPoolProjectInput>,
): PublicSelfApiSupplyPool {
  const evaluatedDomains = new Set<string>();
  const verifiedDomains = new Set<string>();
  const rejectedDomains = new Set<string>();
  let onlineLinesCount = 0;

  type NodeCandidate = {
    domainKey: string;
    rankScore: number;
    category: DomainCategory;
    modelSlug: string;
    stageLabel: string;
    stageKind: "primary" | "backup" | "pilot" | "verified";
    effectiveUnitCny: number | null;
    unitLabel: string;
    uptime30d: number | null;
    medianMs: number | null;
    rateGrade: string;
    billVerdict: string | null;
  };

  const nodeByDomain = new Map<string, NodeCandidate>();
  const tracks: PublicSelfApiSupplyTrack[] = [];

  for (const proj of projects) {
    for (const trapDom of proj.trapDomains ?? []) {
      const d = trapDom.trim().toLowerCase();
      if (d) {
        evaluatedDomains.add(d);
        rejectedDomains.add(d);
      }
    }

    const primaryKind: "call" | "token" = proj.category === "text" ? "token" : "call";
    let trackVerifiedCount = 0;
    let trackPrimaryCount = 0;
    let trackBackupCount = 0;
    let trackRejectedCount = 0;
    let lowestVerifiedUnitCny: number | null = null;

    for (const r of proj.rows) {
      const dom = r.domain.trim().toLowerCase();
      if (!dom) continue;
      evaluatedDomains.add(dom);

      const ev = r.domainEvaluation;
      if (ev.verdict === "avoid") {
        rejectedDomains.add(dom);
        trackRejectedCount += 1;
        continue;
      }

      if (!hasVerifiedSupplyEvidence(ev, r.ledgerEvidence)) {
        continue;
      }

      verifiedDomains.add(dom);
      trackVerifiedCount += 1;

      if (
        r.kind === primaryKind &&
        r.effectiveUnitCny !== null &&
        Number.isFinite(r.effectiveUnitCny) &&
        r.effectiveUnitCny > 0
      ) {
        if (lowestVerifiedUnitCny === null || r.effectiveUnitCny < lowestVerifiedUnitCny) {
          lowestVerifiedUnitCny = r.effectiveUnitCny;
        }
      }

      const verifiedRole = r.verifiedSupplyRole ?? null;
      let stageKind: NodeCandidate["stageKind"] = "verified";
      let stageLabel = "实测已验";
      let stageWeight = 3;

      if (verifiedRole === "primary") {
        stageKind = "primary";
        stageLabel = "实测主力";
        stageWeight = 0;
        trackPrimaryCount += 1;
        onlineLinesCount += 1;
      } else if (verifiedRole === "backup") {
        stageKind = "backup";
        stageLabel = "实测热备";
        stageWeight = 1;
        trackBackupCount += 1;
        onlineLinesCount += 1;
      } else if (verifiedRole === "pilot") {
        stageKind = "pilot";
        stageLabel = "实测试跑";
        stageWeight = 2;
        onlineLinesCount += 1;
      }

      const cand: NodeCandidate = {
        domainKey: dom,
        rankScore: stageWeight * 1000 + (r.rank && r.rank > 0 ? r.rank : 999),
        category: proj.category,
        modelSlug: proj.modelSlug,
        stageLabel,
        stageKind,
        effectiveUnitCny:
          r.effectiveUnitCny !== null && Number.isFinite(r.effectiveUnitCny)
            ? r.effectiveUnitCny
            : null,
        unitLabel:
          r.kind === "call"
            ? proj.category === "text"
              ? "元/次"
              : proj.unitLabel
            : "元/M token",
        uptime30d: finiteOrNull(r.uptime30d),
        medianMs: finiteOrNull(r.medianMs),
        rateGrade: ev.rateGradeCode === "UNKNOWN" ? "—" : ev.rateGradeCode,
        billVerdict: r.billVerdict ?? null,
      };
      const prev = nodeByDomain.get(dom);
      if (!prev || cand.rankScore < prev.rankScore) {
        nodeByDomain.set(dom, cand);
      }
    }

    const safeTitle = scrubPublicSupplyText(proj.title) || scrubPublicSupplyText(proj.modelSlug) || proj.id;
    tracks.push({
      id: proj.id,
      modelSlug: proj.modelSlug,
      title: safeTitle,
      category: proj.category,
      unitLabel: proj.unitLabel,
      officialBenchmarkCny: finiteOrNull(proj.officialBenchmarkCny),
      lowestVerifiedUnitCny,
      verifiedCount: trackVerifiedCount,
      primaryCount: trackPrimaryCount,
      backupCount: trackBackupCount,
      rejectedCount: trackRejectedCount,
    });
  }

  const sortedNodes = [...nodeByDomain.values()]
    .sort((a, b) => a.rankScore - b.rankScore)
    .slice(0, 12);

  const qualificationSource: "verified_evidence" | "none" =
    sortedNodes.length > 0 ? "verified_evidence" : "none";

  return {
    qualificationSource,
    projectCount: projects.length,
    evaluatedSuppliersCount: evaluatedDomains.size,
    verifiedSuppliersCount: verifiedDomains.size,
    onlineLinesCount,
    rejectedTrapsCount: rejectedDomains.size,
    tracks,
    anonymizedNodes: sortedNodes.map((n, idx) => ({
      alias: `严选节点 #${String(idx + 1).padStart(2, "0")}`,
      category: n.category,
      modelSlug: n.modelSlug,
      stageLabel: n.stageLabel,
      stageKind: n.stageKind,
      effectiveUnitCny: n.effectiveUnitCny,
      unitLabel: n.unitLabel,
      uptime30d: n.uptime30d,
      medianMs: n.medianMs,
      rateGrade: n.rateGrade,
      billVerdict: n.billVerdict,
    })),
  };
}
