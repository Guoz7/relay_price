import { FEATURE_FLAGS, sanitizeSupplyTrackTitle } from "@relay/shared";
import type { Env } from "../env.js";
import { loadEvidenceStations } from "./curation.js";
import {
  DOMAIN_RULES_VERSION,
  computeDomainCounts,
  evaluatePublicSelfApiSupplyPool,
  evaluateSupplierDomain,
  type DomainCounts,
  type PublicSelfApiSupplyPool,
  type RateGradeCode,
  type ServerDomainEvaluation,
} from "./domain-rules.js";
import {
  hasVerifiableLaEvidence,
  loadLiveRateOverrides,
  normalizeOverrideDomain,
  type LiveRateOverride,
} from "./rate-overrides.js";
import { loadModelsSnapshot, loadStationsSnapshot, type SnapQuoteTuple, type SnapStation } from "./snapshot.js";

export {
  DOMAIN_RULES_VERSION,
  type DomainCounts,
  type PublicSelfApiSupplyPool,
  type RateGradeCode,
  type ServerDomainEvaluation,
};

export const KV_PROCUREMENT_STATE_KEY = "procurement:admin:state:v1";
const INTERNAL_ORIGIN = "https://internal.local";

export type ProcurementCategory = "image" | "video" | "text";

export type ProcurementStage =
  | "shortlisted"
  | "stage25_verified"
  | "gate2_approved"
  | "pilot_testing"
  | "gate3_primary"
  | "gate3_backup"
  | "trap_rejected";

export const VALID_PROCUREMENT_CATEGORIES = new Set<ProcurementCategory>(["image", "video", "text"]);
export const VALID_PROCUREMENT_STAGES = new Set<ProcurementStage>([
  "shortlisted",
  "stage25_verified",
  "gate2_approved",
  "pilot_testing",
  "gate3_primary",
  "gate3_backup",
  "trap_rejected",
]);

export interface ProcurementTrapItem {
  domain: string;
  surfaceQuote: string;
  realFinding: string;
  action: string;
}

export interface ProcurementProjectMeta {
  id: string;
  modelSlug: string;
  title: string;
  category: ProcurementCategory;
  runId: string;
  unitLabel: string; // e.g. "元/张" | "元/次" | "元/M token"
  officialCallCny: number | null;
  officialInputCny: number | null;
  officialOutputCny: number | null;
  maxCallCny: number | null;
  maxInputCny: number | null;
  maxOutputCny: number | null;
  monthlyVolume: number;
  agentiedStatus: string;
  retailPriceNote: string;
  notes: string;
  activeStationsCount: number;
  traps: ProcurementTrapItem[];
  isCustom?: boolean;
  updatedAt: string;
}

export interface ProcurementBaseRow {
  domain: string;
  sourceBase?: "sop_verified" | "market_base" | "manual";
  stationName?: string | null;
  grade?: string | null;
  verifLevel?: string | null;
  verifTps?: number | null;
  verifTtftMs?: number | null;
  hasFree?: boolean;
  hasAnthropic?: boolean;
  cacheCoverage?: number | null;
  offPct?: number | null;
  cheaperPct?: number | null;
  rank: number;
  score: number;
  tier: string;
  kind: "call" | "token";
  group: string;
  rawModel: string;
  callCny: number | null;
  inCny: number | null;
  outCny: number | null;
  cacheCny: number | null;
  rateGrade: string;
  walletRate: number | null;
  loggedIn: boolean;
  modelMissingPostLogin: boolean;
  testKeyReady: boolean;
  testKeyGroup: string;
  shotsCaptured: number;
  verifiedNote: string;
  uptime30d: number | null;
  medianMs: number | null;
  domainAgeDays: number | null;
  modelCount: number | null;
  trafficRank: number | null;
  clusterId: string;
  onboardingGate: string;
  minTopupCny: number | null;
  payMethods: string;
  contact: string;
  notice: string;
}

export interface ProcurementDecisionOverride {
  domain: string;
  stage: ProcurementStage;
  groupOverride?: string | null;
  rawModelOverride?: string | null;
  kindOverride?: "call" | "token" | null;
  verifiedUnitCny?: number | null;
  verifiedOutputCny?: number | null;
  verifiedRateCny?: number | null;
  minTopupCny?: number | null;
  payMethods?: string | null;
  testKeyReady?: boolean | null;
  testKeyGroup?: string | null;
  pilotBudgetCny?: number | null;
  billDriftPct?: number | null;
  productionChannelId?: string | null;
  contactOverride?: string | null;
  adminNote?: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface PublicModelPerf {
  model: string;
  sr: number;
  reqs?: number | null;
  latMs?: number | null;
  tps?: number | null;
  recentBars?: number[];
}

export interface PublicStationTelemetry {
  observedAt?: string;
  totalUsers?: number | null;
  weekTokens?: number | null;
  dailyAvgTokens?: number | null;
  modelWeekTokens?: number | null;
  perf24hReqs?: number | null;
  perf24hSr?: number | null;
  modelPerf24h?: PublicModelPerf | null;
  annCount?: number | null;
  latestAnnAt?: string | null;
  uptimeKuma?: boolean | null;
  capacityScore?: number | null;
  capacityLabel?: string | null;
}

interface RawPublicTelemetryEntry {
  observedAt?: string;
  totalUsers?: number;
  weekTokens?: number;
  weekByModel?: Record<string, number>;
  perf24hReqs?: number;
  perf24hSr?: number;
  perfByModel?: Record<string, PublicModelPerf>;
  annCount?: number;
  latestAnnAt?: string;
  uptimeKuma?: boolean;
}

interface PublicTelemetrySnapshot {
  schema: number;
  generatedAt?: string;
  byDomain: Record<string, RawPublicTelemetryEntry>;
}

export type VerificationTier = "T0" | "T1" | "T2" | "T3" | "T4";

export interface VerificationLayerStatus {
  done: boolean;
  summary: string;
}

export interface EnterpriseVerificationInfo {
  tier: VerificationTier;
  tierLevel: number;
  tierLabel: string;
  clusterId?: string | null;
  clusterSize: number;
  isClusterPrimary: boolean;
  layers: {
    t0: VerificationLayerStatus;
    t1: VerificationLayerStatus;
    t2: VerificationLayerStatus;
    t3: VerificationLayerStatus;
  };
  headline: string;
  blindspots: string[];
  nextAction: string;
  nextCostCny?: number | null;
  nextCostSource?: string;
}

export interface EnterprisePaidVerifyInfo {
  status: string;
  probedAt?: string;
  model?: string;
  group?: string;
  topupCny?: number | null;
  creditedUsd?: number | null;
  effectiveRateCnyPerUsd?: number | null;
  rateMatchesClaimed?: boolean | null;
  antiDowngradeStatus?: string | null;
  context32kOk?: boolean | null;
  cacheHitVerified?: boolean | null;
  cacheBillingDiscountOk?: boolean | null;
  maxConcurrencyPassed?: number | null;
  sustainedTpm?: number | null;
  sustainedAggTps?: number | null;
  spendUsd?: number | null;
}

export interface EnterpriseTierFunnel {
  T0: number;
  T1: number;
  T2: number;
  T3: number;
  T4: number;
  vetoSkipped?: number;
  dedupClusters?: number;
  mirrorDomainsSaved?: number;
}

export interface EnterpriseT3BudgetPack {
  id: string;
  label: string;
  budgetCny: number;
  stationCount: number;
  clusterDomainsCovered: number;
  estimatedSpendCny: number;
  domains: string[];
}

export interface EnterpriseT3QueueItem {
  domain: string;
  currentTier: string;
  trafficTier: string;
  trafficLabel: string;
  weekTokens?: number | null;
  rank?: number | null;
  uptime30d?: number | null;
  peakRate?: number | null;
  minTopupCny?: number | null;
  estimatedCostCny: number;
  costSource: string;
  clusterSize: number;
  roiScore: number;
  payMethods?: string[];
  unlocks?: string[];
}

export interface EnterpriseT3UpgradePlan {
  totalCandidates: number;
  dedupedClusters: number;
  mirrorsSaved: number;
  budgetPacks: EnterpriseT3BudgetPack[];
  topQueue: EnterpriseT3QueueItem[];
}

export interface MarketRowTrustLayer {
  tier: "T0" | "T1" | "T2" | "T3" | "T4";
  tierLevel: number;
  tierLabel: string;
  antiDowngradeStatus: "pass" | "suspect" | "fail" | null;
  antiDowngradeReason: string | null;
  maxConcurrencyPassed: number | null;
  measuredAggTps: number | null;
  measuredTpm: number | null;
  rateLimit429At: number | null;
  billingRatio: number | null;
  billingStatus: "pass" | "fail" | null;
  context32kOk: boolean | null;
  cacheHitVerified: boolean | null;
  vetoReasons: string[];
  headline: string | null;
  blindspots: string[];
  trafficTier?: string | null;
  trafficLabel?: string | null;
  deliveryScore?: number;
  deliveryMaxScore?: number;
  deliveryVerdict?: "enterprise_ready" | "partial_verified" | "veto_rejected" | "untested";
  passedGates?: string[];
  failedGates?: string[];
  clusterSize?: number;
  testedModel?: string | null;
  iqPassed?: number | null;
  iqTotal?: number | null;
  p50Ms?: number | null;
  ttftP50Ms?: number | null;
  peakRate?: number | null;
  peakMedianMs?: number | null;
  sr24h?: number | null;
  priceHikes90d?: number | null;
  hasContact?: boolean;
  contactTypes?: string[];
}

export interface PublicVerificationLayers {
  tier: "T0" | "T1" | "T2" | "T3" | "T4";
  tierLevel: number;
  tierLabel: string;
  deliveryVerdict: "enterprise_ready" | "partial_verified" | "veto_rejected" | "untested";
  deliveryScore: number;
  deliveryMaxScore: number;
  vetoReasons: string[];
  headline: string;
  blindspots: string[];
  clusterSize: number;
  layers: {
    t0: { done: boolean; summary: string };
    t1: { done: boolean; summary: string };
    t2: { done: boolean; summary: string };
    t3: { done: boolean; summary: string };
  };
  metrics: {
    antiDowngradeStatus: string | null;
    antiDowngradeModel: string | null;
    antiDowngradeReason: string | null;
    maxConcurrencyPassed: number | null;
    measuredAggTps: number | null;
    measuredTpm: number | null;
    rateLimit429At: number | null;
    billingRatio: number | null;
    billingStatus: string | null;
    peakRate: number | null;
    uptime30d: number | null;
    context32kOk: boolean | null;
    cacheHitVerified: boolean | null;
    effectiveTopupRate: number | null;
  };
}

export interface EnterpriseDeliveryRecord {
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
  };
  delivery?: {
    score?: number;
    maxScore?: number;
    verdict?: "enterprise_ready" | "partial_verified" | "veto_rejected" | "unprobed" | "untested";
    passedGates?: string[];
    failedGates?: string[];
    vetoReasons?: string[];
  };
  verification?: EnterpriseVerificationInfo;
  paidVerify?: EnterprisePaidVerifyInfo;
}

export type EnterpriseDeliveryStation = EnterpriseDeliveryRecord;

export interface EnterpriseDeliverySnapshot {
  schema?: number;
  generatedAt?: string;
  stats?: Record<string, unknown>;
  tierFunnel?: EnterpriseTierFunnel;
  t3UpgradePlan?: EnterpriseT3UpgradePlan;
  byDomain: Record<string, EnterpriseDeliveryRecord>;
}

export interface ProcurementCandidateRow extends ProcurementBaseRow {
  ledgerEvidence?: LedgerEvidence;
  publicTelemetry?: PublicStationTelemetry | null;
  enterprise?: EnterpriseDeliveryRecord | null;
  rateGradeCode: RateGradeCode;
  domainEvaluation: ServerDomainEvaluation;
  stage: ProcurementStage;
  effectiveUnitCny: number | null;
  effectiveOutputCny: number | null;
  discountPct: number | null;
  pilotBudgetCny: number | null;
  billDriftPct: number | null;
  billVerdict: "PASS" | "CONDITIONAL" | "FAIL" | null;
  productionChannelId: string;
  adminNote: string;
  hasOverride: boolean;
  isManualEntry: boolean;
  loginUrl: string;
  topupUrl: string;
  pricingUrl: string;
  updatedAt: string | null;
}

export interface ProcurementProjectSummary extends ProcurementProjectMeta {
  counts: {
    total: number;
    verified: number;
    gate2Approved: number;
    primary: number;
    backup: number;
    rejected: number;
    marketBase?: number;
    sopCore?: number;
  };
  domainCounts: DomainCounts;
  lowestUnitCny: number | null;
  lowestVerifiedUnitCny: number | null;
  lowestCallUnitCny?: number | null;
}

interface ProcurementCatalogSnapshot {
  schema: number;
  generatedAt: string;
  projects: Array<{
    meta: ProcurementProjectMeta;
    rows: ProcurementBaseRow[];
  }>;
}

interface ProcurementAdminKvState {
  version: string;
  updatedAt: string;
  projectOverrides: Record<string, Partial<ProcurementProjectMeta> & { seedRows?: ProcurementBaseRow[] }>;
  deletedProjects: string[];
  decisions: Record<string, Record<string, ProcurementDecisionOverride>>;
}

const EMPTY_KV_STATE: ProcurementAdminKvState = {
  version: "1",
  updatedAt: "",
  projectOverrides: {},
  deletedProjects: [],
  decisions: {},
};

interface EnterpriseDeliverySnapshotBundle {
  byDomain: Record<string, EnterpriseDeliveryRecord>;
  byDomainMap: Map<string, EnterpriseDeliveryRecord>;
  tierFunnel: EnterpriseTierFunnel | null;
  t3UpgradePlan: EnterpriseT3UpgradePlan | null;
  generatedAt?: string;
}

const VALID_VERIFICATION_TIERS = new Set<VerificationTier>(["T0", "T1", "T2", "T3", "T4"]);
const VERIFICATION_TIER_LEVEL: Record<VerificationTier, number> = {
  T0: 0,
  T1: 1,
  T2: 2,
  T3: 3,
  T4: 4,
};
const VERIFICATION_TIER_LABEL: Record<VerificationTier, string> = {
  T0: "T0 公开基线",
  T1: "T1 登态核验",
  T2: "T2 能力实探",
  T3: "T3 付费实测",
  T4: "T4 生产验收",
};

const PUBLIC_URL_SCRUB_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'*+=%]+/gi;
const PUBLIC_EMAIL_SCRUB_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PUBLIC_CONTACT_SCRUB_RE = /(?:微信|WeChat|QQ群?|Telegram|TG|Discord)\s*[:：]?\s*[@A-Za-z0-9_.-]{3,}/gi;
const PUBLIC_HANDLE_SCRUB_RE = /(?<![A-Za-z0-9_])@[A-Za-z0-9_]{3,}/g;
const PUBLIC_DOMAIN_SCRUB_RE =
  /(?<![A-Za-z0-9_/-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:com|cn|net|org|io|ai|dev|app|pro|top|xyz|vip|cc|co|me|site|online|cloud|tech|store|shop|work|club|fun|icu|live|world|run|one|gg|uk|us|de|jp|sg|hk|tw|example|test|local|invalid|internal|api|chat|link|plus|zone|space|host|page|info|biz|tv|fm|sh|so|to|la|ly|in|is|it|fr|nl|eu|ru|su|im|ac|vc|ws|pw|tk|ml|ga|cf|gq|network|systems|digital|services|solutions|agency|studio|center|today|wiki|moe|cat|red|blue|kim|win|bid|ltd|ink|pub|ooo|asia|mobi|name|tel|gov|edu|mil)(?![A-Za-z0-9_-])/gi;

let catalogMemo: { data: ProcurementCatalogSnapshot; loadedAt: number } | null = null;
let publicTelemetryMemo: { data: Record<string, RawPublicTelemetryEntry>; loadedAt: number } | null = null;
let enterpriseDeliveryMemo: {
  data: EnterpriseDeliverySnapshotBundle;
  loadedAt: number;
  assetsRef?: Fetcher;
} | null = null;

export function resetProcurementCacheForTests(): void {
  catalogMemo = null;
  publicTelemetryMemo = null;
  enterpriseDeliveryMemo = null;
}

function finiteOrNull(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function boolOrNull(val: unknown): boolean | null {
  return typeof val === "boolean" ? val : null;
}

function parseTierFunnel(raw: unknown): EnterpriseTierFunnel | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const hasAny =
    finiteOrNull(obj.T0) !== null ||
    finiteOrNull(obj.T1) !== null ||
    finiteOrNull(obj.T2) !== null ||
    finiteOrNull(obj.T3) !== null ||
    finiteOrNull(obj.T4) !== null;
  if (!hasAny) return null;
  const out: EnterpriseTierFunnel = {
    T0: finiteOrNull(obj.T0) ?? 0,
    T1: finiteOrNull(obj.T1) ?? 0,
    T2: finiteOrNull(obj.T2) ?? 0,
    T3: finiteOrNull(obj.T3) ?? 0,
    T4: finiteOrNull(obj.T4) ?? 0,
  };
  const vetoSkipped = finiteOrNull(obj.vetoSkipped);
  if (vetoSkipped !== null) out.vetoSkipped = vetoSkipped;
  const dedupClusters = finiteOrNull(obj.dedupClusters);
  if (dedupClusters !== null) out.dedupClusters = dedupClusters;
  const mirrorDomainsSaved = finiteOrNull(obj.mirrorDomainsSaved);
  if (mirrorDomainsSaved !== null) out.mirrorDomainsSaved = mirrorDomainsSaved;
  return out;
}

function parseT3UpgradePlan(raw: unknown): EnterpriseT3UpgradePlan | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.budgetPacks) && !Array.isArray(obj.topQueue)) return null;
  return {
    totalCandidates: finiteOrNull(obj.totalCandidates) ?? 0,
    dedupedClusters: finiteOrNull(obj.dedupedClusters) ?? 0,
    mirrorsSaved: finiteOrNull(obj.mirrorsSaved) ?? 0,
    budgetPacks: Array.isArray(obj.budgetPacks) ? (obj.budgetPacks as EnterpriseT3BudgetPack[]) : [],
    topQueue: Array.isArray(obj.topQueue) ? (obj.topQueue as EnterpriseT3QueueItem[]) : [],
  };
}

async function loadEnterpriseDeliverySnapshotDoc(env: Env): Promise<EnterpriseDeliverySnapshotBundle> {
  if (
    enterpriseDeliveryMemo &&
    enterpriseDeliveryMemo.assetsRef === env.ASSETS &&
    Date.now() - enterpriseDeliveryMemo.loadedAt < 60_000
  ) {
    return enterpriseDeliveryMemo.data;
  }
  const empty: EnterpriseDeliverySnapshotBundle = {
    byDomain: {},
    byDomainMap: new Map(),
    tierFunnel: null,
    t3UpgradePlan: null,
  };
  if (!env.ASSETS) return empty;
  try {
    const res = await env.ASSETS.fetch(new Request(`${INTERNAL_ORIGIN}/_internal_snap/enterprise-delivery.json`));
    if (!res.ok) return empty;
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) return empty;
    const parsed = (await res.json()) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return empty;
    const rawMap =
      parsed.byDomain && typeof parsed.byDomain === "object" && !Array.isArray(parsed.byDomain)
        ? (parsed.byDomain as Record<string, unknown>)
        : parsed.stations && typeof parsed.stations === "object" && !Array.isArray(parsed.stations)
          ? (parsed.stations as Record<string, unknown>)
          : parsed.domains && typeof parsed.domains === "object" && !Array.isArray(parsed.domains)
            ? (parsed.domains as Record<string, unknown>)
            : parsed;
    const normalized: Record<string, EnterpriseDeliveryRecord> = {};
    const byDomainMap = new Map<string, EnterpriseDeliveryRecord>();
    for (const [key, val] of Object.entries(rawMap)) {
      if (!val || typeof val !== "object" || Array.isArray(val)) continue;
      const dom = key.trim().toLowerCase();
      if (!dom || !dom.includes(".")) continue;
      const rec = val as EnterpriseDeliveryRecord;
      normalized[dom] = rec;
      byDomainMap.set(dom, rec);
    }
    const bundle: EnterpriseDeliverySnapshotBundle = {
      byDomain: normalized,
      byDomainMap,
      tierFunnel: parseTierFunnel(parsed.tierFunnel),
      t3UpgradePlan: parseT3UpgradePlan(parsed.t3UpgradePlan),
      generatedAt: typeof parsed.generatedAt === "string" ? parsed.generatedAt : undefined,
    };
    enterpriseDeliveryMemo = { data: bundle, loadedAt: Date.now(), assetsRef: env.ASSETS };
    return bundle;
  } catch {
    return empty;
  }
}

export async function loadEnterpriseDeliverySnapshot(
  env: Env,
): Promise<Record<string, EnterpriseDeliveryRecord>> {
  const doc = await loadEnterpriseDeliverySnapshotDoc(env);
  return doc.byDomain;
}

export async function loadMarketTrustMap(
  env: Env,
): Promise<Map<string, EnterpriseDeliveryRecord>> {
  const doc = await loadEnterpriseDeliverySnapshotDoc(env);
  return doc.byDomainMap;
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectSensitiveTokensForScrub(rec: EnterpriseDeliveryRecord, domainLower: string): string[] {
  const tokens = new Set<string>();
  const add = (val: unknown) => {
    if (typeof val !== "string") return;
    const trimmed = val.trim();
    if (trimmed.length >= 4) tokens.add(trimmed);
    const bareHandle = trimmed.replace(/^@+/, "");
    if (bareHandle.length >= 4) tokens.add(bareHandle);
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const host = new URL(trimmed).hostname.trim().toLowerCase();
        if (host.length >= 4) tokens.add(host);
      } catch {
        // ignore malformed url
      }
    }
  };
  if (domainLower) {
    tokens.add(domainLower);
    const bare = domainLower.replace(/^www\./, "");
    if (bare.length >= 4) tokens.add(bare);
  }
  add(rec.verification?.clusterId);
  const ct = rec.contacts;
  if (ct) {
    for (const item of ct.wechat ?? []) add(item);
    for (const item of ct.qq ?? []) add(item);
    for (const item of ct.telegram ?? []) add(item);
    add(ct.supportUrl);
    add(ct.shopUrl);
    add(ct.docsUrl);
  }
  return [...tokens].sort((a, b) => b.length - a.length);
}

function sanitizePublicVerificationText(
  raw: unknown,
  domainLower: string,
  sensitiveTokens: string[],
): string {
  if (typeof raw !== "string") return "";
  let text = raw.trim();
  if (!text) return "";
  text = text.replace(PUBLIC_URL_SCRUB_RE, "已隐藏");
  text = text.replace(PUBLIC_EMAIL_SCRUB_RE, "已隐藏");
  text = text.replace(PUBLIC_CONTACT_SCRUB_RE, "已隐藏");
  text = text.replace(PUBLIC_HANDLE_SCRUB_RE, "已隐藏");
  for (const token of sensitiveTokens) {
    const replacement = token.toLowerCase() === domainLower ? "该站" : "已隐藏";
    text = text.replace(new RegExp(escapeRegExpLiteral(token), "gi"), replacement);
  }
  text = text.replace(PUBLIC_DOMAIN_SCRUB_RE, "已隐藏域名");
  return text.replace(/\s{2,}/g, " ").trim();
}

function isProbedStatus(status: unknown): boolean {
  return status === "pass" || status === "fail" || status === "suspect";
}

function isPaidVerifyDone(paid: EnterprisePaidVerifyInfo | undefined): boolean {
  if (!paid || typeof paid !== "object") return false;
  const st = typeof paid.status === "string" ? paid.status.trim().toLowerCase() : "";
  if (!st || st === "untested" || st === "pending" || st === "skipped") return false;
  return true;
}

function inferVerificationTierFromRecord(rec: EnterpriseDeliveryRecord | null | undefined): VerificationTier {
  if (!rec) return "T0";
  const explicit = rec.verification?.tier;
  if (explicit && VALID_VERIFICATION_TIERS.has(explicit)) return explicit;
  if (isPaidVerifyDone(rec.paidVerify)) return "T3";
  const t2Done =
    isProbedStatus(rec.antiDowngrade?.status) ||
    isProbedStatus(rec.billing?.status) ||
    isProbedStatus(rec.stress?.status) ||
    (finiteOrNull(rec.stress?.maxConcurrencyTested) ?? 0) > 0;
  if (t2Done) return "T2";
  const t1Done =
    (finiteOrNull(rec.stress?.l1Concurrency) ?? 0) > 0 ||
    (finiteOrNull(rec.stress?.channelMonitorCount) ?? 0) > 0;
  if (t1Done) return "T1";
  return "T0";
}

function normalizePublicVerdict(
  raw: unknown,
): PublicVerificationLayers["deliveryVerdict"] {
  if (raw === "enterprise_ready" || raw === "partial_verified" || raw === "veto_rejected") {
    return raw;
  }
  return "untested";
}

function buildPublicVerificationLayers(
  rec: EnterpriseDeliveryRecord,
  domainLower: string,
): PublicVerificationLayers {
  const sensitiveTokens = collectSensitiveTokensForScrub(rec, domainLower);
  const scrub = (val: unknown) => sanitizePublicVerificationText(val, domainLower, sensitiveTokens);

  const ver = rec.verification;
  const paid = rec.paidVerify;
  const deliveryVerdict = normalizePublicVerdict(rec.delivery?.verdict);
  const deliveryScore = finiteOrNull(rec.delivery?.score) ?? 0;
  const rawMaxScore = finiteOrNull(rec.delivery?.maxScore);
  const deliveryMaxScore = rawMaxScore !== null && rawMaxScore > 0 ? rawMaxScore : 6;
  const vetoReasons = Array.isArray(rec.delivery?.vetoReasons)
    ? rec.delivery.vetoReasons.map((r) => scrub(r)).filter(Boolean)
    : [];

  const tier = inferVerificationTierFromRecord(rec);
  const tierLevel =
    ver && typeof ver.tierLevel === "number" && Number.isFinite(ver.tierLevel)
      ? ver.tierLevel
      : VERIFICATION_TIER_LEVEL[tier];
  const tierLabel =
    ver && typeof ver.tierLabel === "string" && ver.tierLabel.trim()
      ? scrub(ver.tierLabel) || VERIFICATION_TIER_LABEL[tier]
      : VERIFICATION_TIER_LABEL[tier];

  const rawClusterSize = finiteOrNull(ver?.clusterSize) ?? finiteOrNull(rec.traffic?.clusterSize);
  const clusterSize = rawClusterSize !== null && rawClusterSize >= 1 ? Math.trunc(rawClusterSize) : 1;

  const t0Done = Boolean(rec.traffic || rec.stability || rec.delivery);
  const t1Done =
    (finiteOrNull(rec.stress?.l1Concurrency) ?? 0) > 0 ||
    (finiteOrNull(rec.stress?.channelMonitorCount) ?? 0) > 0;
  const t2Done =
    isProbedStatus(rec.antiDowngrade?.status) ||
    isProbedStatus(rec.billing?.status) ||
    isProbedStatus(rec.stress?.status) ||
    (finiteOrNull(rec.stress?.maxConcurrencyTested) ?? 0) > 0;
  const t3Done = isPaidVerifyDone(paid);

  let layers: PublicVerificationLayers["layers"];
  if (ver?.layers && typeof ver.layers === "object") {
    layers = {
      t0: { done: Boolean(ver.layers.t0?.done), summary: scrub(ver.layers.t0?.summary) },
      t1: { done: Boolean(ver.layers.t1?.done), summary: scrub(ver.layers.t1?.summary) },
      t2: { done: Boolean(ver.layers.t2?.done), summary: scrub(ver.layers.t2?.summary) },
      t3: { done: Boolean(ver.layers.t3?.done), summary: scrub(ver.layers.t3?.summary) },
    };
  } else {
    const t0Parts: string[] = [];
    if (rec.traffic?.label) t0Parts.push(scrub(rec.traffic.label));
    const u30 = finiteOrNull(rec.stability?.uptime30d);
    if (u30 !== null) t0Parts.push(`30日可用 ${u30}%`);
    const pr = finiteOrNull(rec.stability?.peakRate);
    if (pr !== null) t0Parts.push(`晚高峰 ${pr}%`);

    const t1Parts: string[] = [];
    const l1c = finiteOrNull(rec.stress?.l1Concurrency);
    if (l1c !== null && l1c > 0) t1Parts.push(`L1 并发 ${l1c}`);
    const cmc = finiteOrNull(rec.stress?.channelMonitorCount);
    if (cmc !== null && cmc > 0) t1Parts.push(`通道监控 ${cmc} 路`);

    const t2Parts: string[] = [];
    if (rec.antiDowngrade?.status === "pass") t2Parts.push("防降智通过");
    else if (rec.antiDowngrade?.status === "fail") t2Parts.push("防降智异常");
    else if (rec.antiDowngrade?.status === "suspect") t2Parts.push("防降智存疑");
    if (rec.billing?.status === "pass") t2Parts.push("计费核对通过");
    else if (rec.billing?.status === "fail") {
      const ratio = finiteOrNull(rec.billing?.ratio);
      t2Parts.push(ratio !== null ? `计费异常(${ratio}×)` : "计费异常");
    }
    const maxConc = finiteOrNull(rec.stress?.maxConcurrencyPassed);
    if (maxConc !== null && maxConc > 0) t2Parts.push(`并发 ${maxConc} 路通过`);

    const t3Parts: string[] = [];
    if (t3Done) {
      const rate = finiteOrNull(paid?.effectiveRateCnyPerUsd);
      if (rate !== null) t3Parts.push(`实付 ¥${rate}/$`);
      if (paid?.context32kOk === true) t3Parts.push("32K 通过");
      if (paid?.cacheHitVerified === true) t3Parts.push("缓存命中已验");
      const pConc = finiteOrNull(paid?.maxConcurrencyPassed);
      if (pConc !== null && pConc > 0) t3Parts.push(`实测并发 ${pConc} 路`);
    }

    layers = {
      t0: { done: t0Done, summary: t0Parts.join(" · ") || (t0Done ? "公开基线已收录" : "暂无公开基线") },
      t1: { done: t1Done, summary: t1Parts.join(" · ") || "待登录后核验分组与实付汇率" },
      t2: { done: t2Done, summary: t2Parts.join(" · ") || "尚未开展能力实探" },
      t3: { done: t3Done, summary: t3Parts.join(" · ") || (t3Done ? "已完成付费深测" : "尚未开展付费深测") },
    };
  }

  let headline: string;
  if (ver && typeof ver.headline === "string" && ver.headline.trim()) {
    headline = scrub(ver.headline);
  } else if (deliveryVerdict === "veto_rejected") {
    headline = vetoReasons.length > 0 ? `核验未通过：${vetoReasons.join("、")}` : "核验发现高风险异常";
  } else if (deliveryVerdict === "enterprise_ready") {
    headline = `多维交付核验通过（${deliveryScore}/${deliveryMaxScore}）`;
  } else if (t3Done) {
    headline = "已完成付费深测校验";
  } else if (t2Done) {
    headline = "已完成部分能力实探，待付费深测补齐";
  } else {
    headline = "仅完成公开基线观测，尚未实测模型真伪与计费";
  }

  let blindspots: string[];
  if (Array.isArray(ver?.blindspots)) {
    blindspots = ver.blindspots.map((b) => scrub(b)).filter(Boolean);
  } else {
    blindspots = [];
    if (!isProbedStatus(rec.antiDowngrade?.status)) blindspots.push("未验证模型防降智");
    if (!isProbedStatus(rec.billing?.status)) blindspots.push("未验证真实计费倍率与报错扣费");
    if (!isProbedStatus(rec.stress?.status) && !((finiteOrNull(rec.stress?.maxConcurrencyTested) ?? 0) > 0)) {
      blindspots.push("未实测并发限流与 TPM 上限");
    }
    if (!t3Done) blindspots.push("未验证付费充值实付汇率与 32K 长上下文");
  }

  const rawAntiModel = rec.antiDowngrade?.model ?? paid?.model ?? null;
  const antiDowngradeModel =
    typeof rawAntiModel === "string" && rawAntiModel.trim()
      ? scrub(rawAntiModel.trim())
      : null;
  const antiDowngradeReason =
    typeof rec.antiDowngrade?.reason === "string" && rec.antiDowngrade.reason.trim()
      ? scrub(rec.antiDowngrade.reason)
      : null;

  return {
    tier,
    tierLevel,
    tierLabel,
    deliveryVerdict,
    deliveryScore,
    deliveryMaxScore,
    vetoReasons,
    headline,
    blindspots,
    clusterSize,
    layers,
    metrics: {
      antiDowngradeStatus: paid?.antiDowngradeStatus ?? rec.antiDowngrade?.status ?? null,
      antiDowngradeModel,
      antiDowngradeReason,
      maxConcurrencyPassed:
        finiteOrNull(paid?.maxConcurrencyPassed) ?? finiteOrNull(rec.stress?.maxConcurrencyPassed),
      measuredAggTps:
        finiteOrNull(paid?.sustainedAggTps) ?? finiteOrNull(rec.stress?.measuredAggTps),
      measuredTpm:
        finiteOrNull(paid?.sustainedTpm) ?? finiteOrNull(rec.stress?.measuredTpm),
      rateLimit429At: finiteOrNull(rec.stress?.rateLimit429At),
      billingRatio: finiteOrNull(rec.billing?.ratio),
      billingStatus: rec.billing?.status ?? null,
      peakRate: finiteOrNull(rec.stability?.peakRate),
      uptime30d: finiteOrNull(rec.stability?.uptime30d),
      context32kOk: boolOrNull(paid?.context32kOk),
      cacheHitVerified: boolOrNull(paid?.cacheHitVerified) ?? boolOrNull(rec.billing?.promptCacheHit),
      effectiveTopupRate: finiteOrNull(paid?.effectiveRateCnyPerUsd),
    },
  };
}

function normalizeAntiDowngradeStatus(raw: unknown): "pass" | "suspect" | "fail" | null {
  if (raw === "pass" || raw === "suspect" || raw === "fail") return raw;
  return null;
}

function normalizeBillingStatus(raw: unknown): "pass" | "fail" | null {
  if (raw === "pass" || raw === "fail") return raw;
  return null;
}

/**
 * Public-sanitized compact trust layer attached to each row of `GET /api/v1/market`.
 * Shares the exact same sanitization rules as `loadPublicVerificationLayers`:
 * never leaks contacts, clusterId, nextAction, nextCostCny, spendUsd, or raw domains/URLs.
 */
export function buildMarketRowTrustLayer(
  rec: EnterpriseDeliveryRecord | undefined,
  domainLower = "",
): MarketRowTrustLayer | null {
  if (!rec || typeof rec !== "object") return null;
  const dom = domainLower.trim().toLowerCase();
  const pub = buildPublicVerificationLayers(rec, dom);
  const paid = rec.paidVerify;
  const billingRaw = rec.billing as Record<string, unknown> | undefined;
  const antiDowngradeStatus =
    normalizeAntiDowngradeStatus(paid?.antiDowngradeStatus) ??
    normalizeAntiDowngradeStatus(rec.antiDowngrade?.status);
  const billingStatus = normalizeBillingStatus(rec.billing?.status);
  const context32kOk =
    boolOrNull(paid?.context32kOk) ??
    boolOrNull(billingRaw?.context32kOk);
  const cacheHitVerified =
    boolOrNull(paid?.cacheHitVerified) ??
    boolOrNull(rec.billing?.promptCacheHit) ??
    boolOrNull(billingRaw?.cacheHitVerified);

  const contactTypes: string[] = [];
  if (Array.isArray(rec.contacts?.wechat) && rec.contacts.wechat.length > 0) contactTypes.push("微信");
  if (Array.isArray(rec.contacts?.qq) && rec.contacts.qq.length > 0) contactTypes.push("QQ群");
  if (Array.isArray(rec.contacts?.telegram) && rec.contacts.telegram.length > 0) contactTypes.push("TG");
  if (rec.contacts?.supportUrl) contactTypes.push("工单");
  if (rec.contacts?.docsUrl) contactTypes.push("文档");
  const passedGates = Array.isArray(rec.delivery?.passedGates)
    ? rec.delivery.passedGates.map((g) => String(g || "").trim()).filter(Boolean)
    : [];
  const failedGates = Array.isArray(rec.delivery?.failedGates)
    ? rec.delivery.failedGates.map((g) => String(g || "").trim()).filter(Boolean)
    : [];

  return {
    tier: pub.tier,
    tierLevel: pub.tierLevel,
    tierLabel: pub.tierLabel,
    antiDowngradeStatus,
    antiDowngradeReason: pub.metrics.antiDowngradeReason,
    maxConcurrencyPassed: pub.metrics.maxConcurrencyPassed,
    measuredAggTps: pub.metrics.measuredAggTps,
    measuredTpm: pub.metrics.measuredTpm,
    rateLimit429At: pub.metrics.rateLimit429At,
    billingRatio: pub.metrics.billingRatio,
    billingStatus,
    context32kOk,
    cacheHitVerified,
    vetoReasons: pub.vetoReasons,
    headline: pub.headline || null,
    blindspots: pub.blindspots,
    trafficTier: typeof rec.traffic?.tier === "string" && rec.traffic.tier ? rec.traffic.tier : null,
    trafficLabel: typeof rec.traffic?.label === "string" && rec.traffic.label ? rec.traffic.label : null,
    deliveryScore: pub.deliveryScore,
    deliveryMaxScore: pub.deliveryMaxScore,
    deliveryVerdict: pub.deliveryVerdict,
    passedGates,
    failedGates,
    clusterSize: pub.clusterSize,
    testedModel: pub.metrics.antiDowngradeModel,
    iqPassed: finiteOrNull(rec.antiDowngrade?.iqPassed),
    iqTotal: finiteOrNull(rec.antiDowngrade?.iqTotal),
    p50Ms: finiteOrNull(rec.stress?.p50Ms),
    ttftP50Ms: finiteOrNull(rec.stress?.ttftP50Ms),
    peakRate: pub.metrics.peakRate,
    peakMedianMs: finiteOrNull(rec.stability?.peakMedianMs),
    sr24h: finiteOrNull(rec.stability?.sr24h) ?? finiteOrNull(rec.traffic?.sr24h),
    priceHikes90d: finiteOrNull(rec.stability?.priceHikes90d),
    hasContact: Boolean(rec.contacts?.hasContact || contactTypes.length > 0),
    contactTypes,
  };
}

/**
 * Public-sanitized verification funnel layers for `/api/v1/sites/:domain`.
 * Reuses the 60s memoized enterprise-delivery snapshot (0 D1 reads) and strips
 * contacts, clusterId, raw domains, and internal procurement commands.
 */
export async function loadPublicVerificationLayers(
  env: Env,
  domain: string,
): Promise<PublicVerificationLayers | null> {
  const dom = domain.trim().toLowerCase();
  if (!dom) return null;
  const byDomain = await loadEnterpriseDeliverySnapshot(env);
  const rec = byDomain[dom];
  if (!rec) return null;
  return buildPublicVerificationLayers(rec, dom);
}

function computeTierFunnelFromRows(rows: ProcurementCandidateRow[]): EnterpriseTierFunnel {
  const funnel: EnterpriseTierFunnel = {
    T0: 0,
    T1: 0,
    T2: 0,
    T3: 0,
    T4: 0,
    vetoSkipped: 0,
    dedupClusters: 0,
    mirrorDomainsSaved: 0,
  };
  const namedClusters = new Set<string>();
  let standaloneCount = 0;

  for (const row of rows) {
    let tier: VerificationTier;
    if (row.enterprise) {
      tier = inferVerificationTierFromRecord(row.enterprise);
    } else if (row.domainEvaluation.loggedInVerified) {
      tier = "T1";
    } else {
      tier = "T0";
    }
    funnel[tier] += 1;

    if (
      row.domainEvaluation.verdict === "avoid" ||
      row.enterprise?.delivery?.verdict === "veto_rejected"
    ) {
      funnel.vetoSkipped = (funnel.vetoSkipped ?? 0) + 1;
    }

    const cid = (row.enterprise?.verification?.clusterId || row.clusterId || "").trim().toLowerCase();
    if (cid && cid !== "independent" && cid !== "__unbound__") {
      namedClusters.add(cid);
    } else {
      standaloneCount += 1;
    }
  }

  const dedupClusters = namedClusters.size + standaloneCount;
  funnel.dedupClusters = dedupClusters;
  funnel.mirrorDomainsSaved = Math.max(0, rows.length - dedupClusters);
  return funnel;
}

function formatEnterpriseContactFallback(contacts: EnterpriseDeliveryRecord["contacts"]): string {
  if (!contacts) return "";
  const parts: string[] = [];
  const pushUnique = (val: string) => {
    if (val && !parts.includes(val)) parts.push(val);
  };
  for (const raw of (contacts.wechat ?? []).slice(0, 2)) {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (!v) continue;
    pushUnique(/^微信[:：\s]/.test(v) ? v : `微信:${v}`);
  }
  for (const raw of (contacts.qq ?? []).slice(0, 2)) {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (!v) continue;
    pushUnique(/^QQ/i.test(v) ? v : `QQ群:${v}`);
  }
  for (const raw of (contacts.telegram ?? []).slice(0, 2)) {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (!v) continue;
    if (/^(?:TG|Telegram)[:：\s]/i.test(v)) {
      pushUnique(v);
    } else if (/^https?:\/\//i.test(v) || v.startsWith("@")) {
      pushUnique(`TG:${v}`);
    } else {
      pushUnique(`TG:@${v}`);
    }
  }
  const supportUrl = typeof contacts.supportUrl === "string" ? contacts.supportUrl.trim() : "";
  if (supportUrl) {
    pushUnique(`客服:${supportUrl}`);
  }
  return parts.join(" / ");
}

export async function loadPublicTelemetrySnapshot(env: Env): Promise<Record<string, RawPublicTelemetryEntry>> {
  if (publicTelemetryMemo && Date.now() - publicTelemetryMemo.loadedAt < 60_000) {
    return publicTelemetryMemo.data;
  }
  if (!env.ASSETS) return {};
  try {
    const res = await env.ASSETS.fetch(new Request(`${INTERNAL_ORIGIN}/_internal_snap/public-telemetry.json`));
    if (!res.ok) return {};
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) return {};
    const parsed = (await res.json()) as PublicTelemetrySnapshot;
    const byDomain = parsed && parsed.byDomain && typeof parsed.byDomain === "object" ? parsed.byDomain : {};
    publicTelemetryMemo = { data: byDomain, loadedAt: Date.now() };
    return byDomain;
  } catch {
    return {};
  }
}

function computeCapacityScore(
  dailyAvgTokens: number | null,
  perf24hReqs: number | null,
): { capacityScore: number | null; capacityLabel: string | null } {
  if (dailyAvgTokens != null && dailyAvgTokens > 0) {
    const dailyB = dailyAvgTokens / 1e9;
    let score: number;
    if (dailyB >= 10) {
      score = Math.min(100, Math.max(65, Math.round(65 + 17.5 * Math.log10(dailyB / 10))));
    } else {
      score = Math.min(58, Math.max(5, Math.round(60 * Math.max(0, (Math.log10(Math.max(dailyB, 0.05)) + 1) / 2))));
    }
    const label =
      dailyB >= 500
        ? "超大盘 (T级)"
        : dailyB >= 100
          ? "头部大盘 (≥100B/日)"
          : dailyB >= 10
            ? "达标大盘 (≥10B/日)"
            : dailyB >= 3
              ? "偏小 (<10B/日 · 慎选)"
              : "小盘 (<3B/日 · 扛不住量)";
    return { capacityScore: score, capacityLabel: label };
  }
  if (perf24hReqs != null && perf24hReqs > 0) {
    const score = Math.min(95, Math.max(10, Math.round(25 + 15 * Math.log10(Math.max(10, perf24hReqs) / 1000))));
    const label =
      perf24hReqs >= 1_000_000
        ? "高并发大盘 (百万次/日)"
        : perf24hReqs >= 100_000
          ? "中大盘 (≥10万次/日)"
          : perf24hReqs >= 10_000
            ? "中盘 (万次/日)"
            : "低请求量 (<1万次/日)";
    return { capacityScore: score, capacityLabel: label };
  }
  return { capacityScore: null, capacityLabel: null };
}

export function resolvePublicTelemetryForModel(
  raw: RawPublicTelemetryEntry | undefined,
  modelSlug: string,
): PublicStationTelemetry | null {
  if (!raw) return null;
  const slug = (modelSlug || "").toLowerCase();
  const weekTokens = typeof raw.weekTokens === "number" && raw.weekTokens > 0 ? raw.weekTokens : null;
  const dailyAvgTokens = weekTokens != null ? Math.round(weekTokens / 7) : null;
  const perf24hReqs = typeof raw.perf24hReqs === "number" && raw.perf24hReqs > 0 ? raw.perf24hReqs : null;
  const modelWeekTokens =
    raw.weekByModel && typeof raw.weekByModel[slug] === "number" && raw.weekByModel[slug]! > 0
      ? raw.weekByModel[slug]!
      : null;
  const modelPerf24h = raw.perfByModel && raw.perfByModel[slug] ? raw.perfByModel[slug]! : null;
  const { capacityScore, capacityLabel } = computeCapacityScore(dailyAvgTokens, perf24hReqs);
  return {
    observedAt: raw.observedAt,
    totalUsers: typeof raw.totalUsers === "number" && Number.isSafeInteger(raw.totalUsers) && raw.totalUsers > 0
      ? raw.totalUsers : null,
    weekTokens,
    dailyAvgTokens,
    modelWeekTokens,
    perf24hReqs,
    perf24hSr: typeof raw.perf24hSr === "number" ? raw.perf24hSr : null,
    modelPerf24h,
    annCount: typeof raw.annCount === "number" ? raw.annCount : null,
    latestAnnAt: raw.latestAnnAt ?? null,
    uptimeKuma: typeof raw.uptimeKuma === "boolean" ? raw.uptimeKuma : null,
    capacityScore,
    capacityLabel,
  };
}

const STRICT_PROJECT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,62}[a-z0-9]$/;

export type ProcurementProjectErrorCode = "invalid_project_id" | "project_not_found";

export type ProjectIdValidationResult =
  | { ok: true; projectId: string }
  | { ok: false; error: "invalid_project_id" };

/**
 * Strictly validates a procurement project ID BEFORE normalization so invalid characters,
 * whitespace, or path-traversal tokens (e.g. "../bad") can never be silently mangled into
 * another project ID.
 */
export function validateStrictProjectId(raw: unknown): ProjectIdValidationResult {
  if (typeof raw !== "string") return { ok: false, error: "invalid_project_id" };
  if (!raw || raw !== raw.trim()) return { ok: false, error: "invalid_project_id" };
  if (raw.includes("..") || raw.includes("/") || raw.includes("\\")) {
    return { ok: false, error: "invalid_project_id" };
  }
  const lower = raw.toLowerCase();
  if (!STRICT_PROJECT_ID_RE.test(lower)) {
    return { ok: false, error: "invalid_project_id" };
  }
  return { ok: true, projectId: lower };
}

export function sanitizeProjectId(raw: unknown): string {
  const res = validateStrictProjectId(raw);
  return res.ok ? res.projectId : "";
}

async function loadCatalogSnapshot(env: Env): Promise<ProcurementCatalogSnapshot> {
  if (catalogMemo && Date.now() - catalogMemo.loadedAt < 30_000) {
    return catalogMemo.data;
  }
  const fallback: ProcurementCatalogSnapshot = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    projects: [],
  };
  if (!env.ASSETS) return fallback;
  try {
    const res = await env.ASSETS.fetch(new Request(`${INTERNAL_ORIGIN}/_internal_snap/procurement-catalog.json`));
    if (!res.ok) {
      console.error("[procurement-store] ASSETS status:", res.status);
      return fallback;
    }
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) {
      console.error("[procurement-store] ASSETS returned text/html instead of JSON");
      return fallback;
    }
    const parsed = (await res.json()) as ProcurementCatalogSnapshot;
    if (!parsed || !Array.isArray(parsed.projects)) {
      console.error("[procurement-store] invalid catalog structure");
      return fallback;
    }
    catalogMemo = { data: parsed, loadedAt: Date.now() };
    return parsed;
  } catch (err) {
    console.error("[procurement-store] catalog load failed:", err instanceof Error ? err.message : String(err));
    return fallback;
  }
}

async function loadKvState(env: Env): Promise<ProcurementAdminKvState> {
  if (!env.AUTH_KV) return { ...EMPTY_KV_STATE, projectOverrides: {}, deletedProjects: [], decisions: {} };
  try {
    const raw = await env.AUTH_KV.get<ProcurementAdminKvState>(KV_PROCUREMENT_STATE_KEY, "json");
    if (!raw || typeof raw !== "object") {
      return { ...EMPTY_KV_STATE, projectOverrides: {}, deletedProjects: [], decisions: {} };
    }
    return {
      version: String(raw.version || "1"),
      updatedAt: String(raw.updatedAt || ""),
      projectOverrides: raw.projectOverrides && typeof raw.projectOverrides === "object" ? raw.projectOverrides : {},
      deletedProjects: Array.isArray(raw.deletedProjects) ? raw.deletedProjects : [],
      decisions: raw.decisions && typeof raw.decisions === "object" ? raw.decisions : {},
    };
  } catch {
    return { ...EMPTY_KV_STATE, projectOverrides: {}, deletedProjects: [], decisions: {} };
  }
}

async function saveKvState(env: Env, state: ProcurementAdminKvState): Promise<boolean> {
  if (!env.AUTH_KV) return false;
  state.updatedAt = new Date().toISOString();
  state.version = state.updatedAt.replace(/[-:.]/g, "").slice(0, 15);
  await env.AUTH_KV.put(KV_PROCUREMENT_STATE_KEY, JSON.stringify(state));
  return true;
}

export const WHOLESALE_TRAP_RE =
  /(?:^|[-_\s/【\[\(（丨|·.《「:])(?:free|免费|公益|试用|测试|福利|(?<![不无非防])降智|低智商|kiro|krio|aws[\s_-]*q(?:uick)?|awsq|(?<![不无非])(?:逆向|反代|官逆)|满血逆|cursor|windsurf|cheap|特供-按量-满血逆|cc-?cheap|c-?cheap)(?:$|[-_\s/】\]\)）丨|·.》」:,]|[\u4e00-\u9fff0-9])|(?:低智商|(?<![不无非防])降智商?|满血逆|(?<![不无非])(?:官逆|逆向|反代)|kiro|krio|awsq|aws[\s_-]*q(?:uick)?|公益|免费|福利|试用|(?:站长|系统|画图|灰度|管理|管混|科研|运营商|自己)测试|测试(?:分组|专用|渠道|频道|组|勿选|中|级|\d))|(?:(?<!no)(?:^|[^a-z])free(?:$|[^a-z])|(?:grok|kiro|gpt|claude|gemini|deepseek|codex|ds)free\b|\bfree(?:grok|gpt|claude|gemini|model))/i;

function hasModelToken(text: string, tokens: readonly string[]): boolean {
  if (!text) return false;
  for (const tok of tokens) {
    const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?:^|[^a-z0-9])${esc}(?:$|[^a-z0-9])`, "i").test(text)) {
      return true;
    }
  }
  return false;
}

export function isWholesaleTrap(group: string, rawModel = ""): boolean {
  return Boolean(
    (group && WHOLESALE_TRAP_RE.test(group)) ||
      (rawModel && WHOLESALE_TRAP_RE.test(rawModel)),
  );
}

export function isUnconfiguredPlaceholderPrice(
  kind: "call" | "token",
  unitCny: number | null | undefined,
  officialCallCny: number | null | undefined,
  maxCallCny: number | null | undefined,
  walletRate: number | null | undefined,
): boolean {
  if (kind !== "call" || unitCny == null || !Number.isFinite(unitCny) || unitCny <= 0) return false;
  if (officialCallCny == null || !Number.isFinite(officialCallCny) || officialCallCny <= 0) return false;
  if (
    officialCallCny <= 0.5 &&
    walletRate != null &&
    Number.isFinite(walletRate) &&
    walletRate >= 3.0 &&
    Math.abs(unitCny / walletRate - 1.0) <= 0.03 &&
    unitCny >= officialCallCny * 8.0
  ) {
    return true;
  }
  if (unitCny >= officialCallCny * 15.0) {
    if (maxCallCny == null || !Number.isFinite(maxCallCny) || maxCallCny <= 0 || unitCny > maxCallCny * 4.0) {
      return true;
    }
  }
  return false;
}

export function isModelTierMismatch(slug: string, rawModel: string): boolean {
  const s = (slug || "").trim().toLowerCase();
  const m = (rawModel || "").trim().toLowerCase();
  if (!s || !m || s === m) return false;
  if (s.includes("astra") && hasModelToken(m, ["sol", "mini", "nano", "flash", "flashx", "lite"])) {
    return true;
  }
  if (s.includes("opus-5-5") && (/opus[-_.]4[-_.]/.test(m) || hasModelToken(m, ["sonnet", "haiku", "fable"]))) {
    return true;
  }
  if (s.includes("sonnet-5-5") && (/sonnet[-_.]4[-_.]/.test(m) || hasModelToken(m, ["haiku", "opus", "fable"]))) {
    return true;
  }
  if (hasModelToken(s, ["pro", "max"]) && hasModelToken(m, ["flash", "flashx", "mini", "lite", "turbo", "air"])) {
    return true;
  }
  if (s.includes("carbon") && hasModelToken(m, ["argon", "hydrogen", "flash", "flashx", "lite", "mini"])) {
    return true;
  }
  if (s.includes("glm-5.3") && (hasModelToken(m, ["flash", "flashx"]) || /(?:^|[^0-9])5[-_.]4(?:$|[^0-9])/.test(m))) {
    return true;
  }
  if (s.includes("glm-5.4") && (hasModelToken(m, ["flash", "flashx"]) || /(?:^|[^0-9])5[-_.]3(?:$|[^0-9])/.test(m))) {
    return true;
  }
  if (s.includes("seedance") && !hasModelToken(s, ["flash", "fast", "lite"]) && hasModelToken(m, ["flash", "fast", "lite"])) {
    return true;
  }
  return false;
}

/**
 * Dynamically hydrates candidate rows from `_internal_snap/market-<slug>.json`
 * (the exact same full active base powering 选站 MarketPage) with zero artificial 120-row cutoff.
 */
async function hydrateDynamicRowsFromMarketSnap(
  env: Env,
  meta: ProcurementProjectMeta,
  existingStationsSnap?: Awaited<ReturnType<typeof loadStationsSnapshot>> | null,
  existingEvStations?: Awaited<ReturnType<typeof loadEvidenceStations>> | null,
): Promise<ProcurementBaseRow[]> {
  if (!env.ASSETS || !meta.modelSlug) return [];
  try {
    const slugEnc = encodeURIComponent(meta.modelSlug);
    const [mqRes, emRes, stationsSnap, evStations] = await Promise.all([
      env.ASSETS.fetch(new Request(`${INTERNAL_ORIGIN}/_internal_snap/market-${slugEnc}.json`)),
      env.ASSETS.fetch(new Request(`${INTERNAL_ORIGIN}/_internal_snap/evidence-m-${slugEnc}.json`)).catch(() => null),
      existingStationsSnap ? Promise.resolve(existingStationsSnap) : loadStationsSnapshot(env),
      existingEvStations ? Promise.resolve(existingEvStations) : loadEvidenceStations(env),
    ]);
    if (!mqRes.ok) return [];
    const mqCt = (mqRes.headers.get("content-type") || "").toLowerCase();
    if (mqCt.includes("text/html")) return [];
    const mqDoc = (await mqRes.json()) as { rows?: SnapQuoteTuple[] };
    if (!mqDoc || !Array.isArray(mqDoc.rows) || !stationsSnap) return [];

    let emMap: Record<string, string[]> = {};
    if (emRes && emRes.ok && !(emRes.headers.get("content-type") || "").toLowerCase().includes("text/html")) {
      try {
        emMap = (await emRes.json()) as Record<string, string[]>;
      } catch {
        emMap = {};
      }
    }

    const primaryKind: "call" | "token" = meta.category === "text" ? "token" : "call";
    const byDomain = new Map<string, ProcurementBaseRow>();
    for (const tuple of mqDoc.rows) {
      if (!Array.isArray(tuple) || tuple.length < 12) continue;
      const st = stationsSnap.list[tuple[0]];
      if (!st || st.isFlagged || st.status !== "active") continue;
      const laneNum = Number(tuple[3] ?? 0);
      const isFree = tuple[11] === 1;
      if (isFree || laneNum === 2) continue;

      const dom = st.domainLower;
      const groupName = String(tuple[1] || "default");
      const rawModels = emMap[dom];
      const rawModel = Array.isArray(rawModels) && rawModels[0] ? String(rawModels[0]) : meta.modelSlug;
      if (isWholesaleTrap(groupName, rawModel)) continue;
      if (isModelTierMismatch(meta.modelSlug, rawModel)) continue;

      const kind: "call" | "token" = tuple[4] === 1 ? "call" : "token";
      if (meta.category === "text" && kind !== "token") continue;
      const inCny = tuple[5];
      const outCny = tuple[6];
      const cacheCny = tuple[7];
      const callCny = tuple[8];

      const prev = byDomain.get(dom);
      const currPref = kind === primaryKind ? 0 : 1;
      const prevPref = prev ? (prev.kind === primaryKind ? 0 : 1) : 2;
      const currMetric = kind === "call" ? (callCny ?? 999999) : (inCny ?? 999999);
      const prevMetric = prev ? (prev.kind === "call" ? (prev.callCny ?? 999999) : (prev.inCny ?? 999999)) : 999999;
      if (prev && (currPref > prevPref || (currPref === prevPref && currMetric >= prevMetric))) continue;

      const ev = evStations?.byDomain.get(dom);
      const payList = (ev?.payMethods ?? []).filter((p) => p && p !== "支付宝/微信(待核)" && p !== "支付待核");
      const badges = ev?.contactBadges ?? [];
      const rf = ev?.rateFlag;
      const baseRateGrade =
        rf === "VERIFIED"
          ? "L-A"
          : rf === "MULTI_SOURCE"
            ? "L-B"
            : rf === "CLAIMED" || rf === "NOTICE_EXPLICIT_RATE"
              ? "L-C"
              : "L-D";
      const curTopup = st.topupPrice != null && st.topupPrice > 0 ? st.topupPrice : 1;
      const targetFxRate = ev?.rateExtracted != null && ev.rateExtracted >= 5 ? ev.rateExtracted : 7.3;
      const fxConflict = rf === "USD_FX_CONFLICT" && baseRateGrade !== "L-A" && curTopup <= 1.5;
      const fxScale = fxConflict ? targetFxRate / curTopup : 1;
      const rateGrade = fxConflict ? "L-D" : baseRateGrade;
      const adjInCny = inCny != null ? Math.round(inCny * fxScale * 10000) / 10000 : null;
      const adjOutCny = outCny != null ? Math.round(outCny * fxScale * 10000) / 10000 : null;
      const adjCacheCny = cacheCny != null ? Math.round(cacheCny * fxScale * 10000) / 10000 : null;
      const adjCallCny = callCny != null ? Math.round(callCny * fxScale * 1000000) / 1000000 : null;
      const effWalletRate = fxConflict ? targetFxRate : st.topupPrice;
      if (isUnconfiguredPlaceholderPrice(kind, adjCallCny, meta.officialCallCny, meta.maxCallCny, effWalletRate)) {
        continue;
      }

      byDomain.set(dom, {
        domain: dom,
        sourceBase: "market_base",
        stationName: st.name,
        grade: st.grade,
        verifLevel: st.verifLevel,
        verifTps: st.verifTps,
        verifTtftMs: st.verifTtftMs,
        hasFree: st.hasFree,
        hasAnthropic: st.hasAnthropic,
        cacheCoverage: st.cacheCoverage,
        offPct: st.offPct,
        cheaperPct: st.cheaperPct,
        rank: 0,
        score: st.score,
        tier: "选站全库同源",
        kind,
        group: groupName,
        rawModel,
        callCny: adjCallCny,
        inCny: adjInCny,
        outCny: adjOutCny,
        cacheCny: adjCacheCny,
        rateGrade,
        walletRate: fxConflict ? targetFxRate : st.topupPrice,
        loggedIn: false,
        modelMissingPostLogin: false,
        testKeyReady: false,
        testKeyGroup: "",
        shotsCaptured: 0,
        verifiedNote: fxConflict
          ? `⚠️ 汇率歧义(已按¥${targetFxRate}保守折算 · 选站全库同源 · 待登录核率)`
          : "选站全库同源活跃供货商（待登录核率）",
        uptime30d: st.uptime30d,
        medianMs: st.medianMs,
        domainAgeDays: st.domainAgeDays,
        modelCount: st.modelCount,
        trafficRank: st.trafficRank,
        clusterId: st.brandCluster || "independent",
        onboardingGate: ev?.turnstile ? "TURNSTILE" : ev?.emailVerify ? "EMAIL_CODE" : "AUTO",
        minTopupCny: ev?.minTopupCny ?? null,
        payMethods: payList.length > 0 ? `公告提及:${payList.slice(0, 3).join("/")}(未核)` : "支付待核",
        contact: badges.join(" · "),
        notice: ev?.noticeExcerpt || "",
      });
    }

    const sorted = [...byDomain.values()].sort((a, b) => {
      const pa = a.kind === primaryKind ? 0 : 1;
      const pb = b.kind === primaryKind ? 0 : 1;
      if (pa !== pb) return pa - pb;
      const ma = a.kind === "call" ? (a.callCny ?? 999999) : (a.inCny ?? 999999);
      const mb = b.kind === "call" ? (b.callCny ?? 999999) : (b.inCny ?? 999999);
      if (ma !== mb) return ma - mb;
      return b.score - a.score;
    });
    return sorted;
  } catch {
    return [];
  }
}

function deriveDefaultStage(base: ProcurementBaseRow): ProcurementStage {
  if (base.modelMissingPostLogin) return "trap_rejected";
  if (base.loggedIn) return "stage25_verified";
  return "shortlisted";
}

function computeBillVerdict(driftPct: number | null | undefined): "PASS" | "CONDITIONAL" | "FAIL" | null {
  if (driftPct == null || !Number.isFinite(driftPct)) return null;
  const abs = Math.abs(driftPct);
  if (abs <= 15) return "PASS";
  if (abs <= 30) return "CONDITIONAL";
  return "FAIL";
}

function computeWeightedDiscountPct(
  kind: "call" | "token",
  effectiveUnitCny: number | null,
  effectiveOutputCny: number | null,
  callBaseline: number | null,
  tokenInBaseline: number | null,
  tokenOutBaseline: number | null,
): number | null {
  if (effectiveUnitCny == null || effectiveUnitCny <= 0) return null;
  if (kind === "call") {
    if (!callBaseline || callBaseline <= 0) return null;
    return Math.round((1 - effectiveUnitCny / callBaseline) * 1000) / 10;
  }
  if (!tokenInBaseline || tokenInBaseline <= 0) return null;
  const effOut = effectiveOutputCny != null && effectiveOutputCny > 0 ? effectiveOutputCny : effectiveUnitCny;
  const offOut = tokenOutBaseline != null && tokenOutBaseline > 0 ? tokenOutBaseline : tokenInBaseline;
  const effBlend = effectiveUnitCny * 0.8 + effOut * 0.2;
  const offBlend = tokenInBaseline * 0.8 + offOut * 0.2;
  if (!Number.isFinite(effBlend) || !Number.isFinite(offBlend) || offBlend <= 0) return null;
  return Math.round((1 - effBlend / offBlend) * 1000) / 10;
}

function syncOfficialTextBaselineFromModelsSnap(
  meta: ProcurementProjectMeta,
  modelsSnap: Awaited<ReturnType<typeof loadModelsSnapshot>> | null,
  ov?: Partial<ProcurementProjectMeta> | null,
): void {
  if (meta.category !== "text" || !modelsSnap) return;
  const slugLower = (meta.modelSlug || "").trim().toLowerCase();
  const snapModel = modelsSnap.bySlug.get(meta.modelSlug) ?? modelsSnap.bySlug.get(slugLower) ?? modelsSnap.byCanonical.get(slugLower);
  if (!snapModel) return;
  if (snapModel.stationCount > (meta.activeStationsCount || 0)) {
    meta.activeStationsCount = snapModel.stationCount;
  }
  if (ov?.officialInputCny == null && snapModel.officialInCny != null && snapModel.officialInCny > 0) {
    meta.officialInputCny = Math.round(snapModel.officialInCny * 10000) / 10000;
  }
  if (ov?.officialOutputCny == null && snapModel.officialOutCny != null && snapModel.officialOutCny > 0) {
    meta.officialOutputCny = Math.round(snapModel.officialOutCny * 10000) / 10000;
  }
}

function mergeCandidateRows(
  meta: ProcurementProjectMeta,
  baseRows: ProcurementBaseRow[],
  decisionsMap: Record<string, ProcurementDecisionOverride>,
  liveRates: Record<string, LiveRateOverride>,
  stationsByDomain?: Map<string, SnapStation>,
  evByDomain?: Map<
    string,
    {
      noticeExcerpt?: string | null;
      payMethods?: string[];
      contactBadges?: string[];
      minTopupCny?: number | null;
      turnstile?: boolean | null;
      emailVerify?: boolean | null;
      featureFlags?: number;
    }
  >,
  publicTelemetryByDomain?: Record<string, RawPublicTelemetryEntry>,
  enterpriseDeliveryByDomain?: Record<string, EnterpriseDeliveryRecord>,
): ProcurementCandidateRow[] {
  const seenDomains = new Set<string>();
  const out: ProcurementCandidateRow[] = [];

  const callBaseline =
    meta.officialCallCny != null && meta.officialCallCny > 0 ? meta.officialCallCny : null;
  const tokenInBaseline =
    meta.officialInputCny != null && meta.officialInputCny > 0 ? meta.officialInputCny : null;
  const tokenOutBaseline =
    meta.officialOutputCny != null && meta.officialOutputCny > 0 ? meta.officialOutputCny : null;
  const primaryKind: "call" | "token" = meta.category === "text" ? "token" : "call";
  const evaluatedAt = new Date().toISOString();

  for (const b of baseRows) {
    const dom = b.domain.toLowerCase();
    seenDomains.add(dom);
    const ov = decisionsMap[dom];
    const lr = liveRates[dom];
    const st = stationsByDomain?.get(dom);
    const ev = evByDomain?.get(dom);

    const stage: ProcurementStage = ov?.stage ?? deriveDefaultStage(b);
    const kind = ov?.kindOverride ?? b.kind;
    const rawBaseUnit = kind === "call" ? b.callCny : b.inCny;
    const effectiveUnitCny =
      ov?.verifiedUnitCny !== undefined && ov?.verifiedUnitCny !== null ? ov.verifiedUnitCny : rawBaseUnit;
    const effectiveOutputCny =
      ov?.verifiedOutputCny !== undefined && ov?.verifiedOutputCny !== null ? ov.verifiedOutputCny : b.outCny;

    const discountPct = computeWeightedDiscountPct(
      kind,
      effectiveUnitCny,
      effectiveOutputCny,
      callBaseline,
      tokenInBaseline,
      tokenOutBaseline,
    );

    const walletRate =
      ov?.verifiedRateCny ?? lr?.rateCny ?? b.walletRate ?? null;
    if (
      !ov &&
      isUnconfiguredPlaceholderPrice(kind, effectiveUnitCny, callBaseline, meta.maxCallCny, walletRate)
    ) {
      continue;
    }
    const effectiveLiveRateGrade: "L-A" | "L-B" | null = lr
      ? hasVerifiableLaEvidence(lr)
        ? "L-A"
        : "L-B"
      : null;
    const rateGrade =
      ov?.verifiedRateCny != null
        ? "L-B(采购核定)"
        : effectiveLiveRateGrade
          ? `${effectiveLiveRateGrade}(全站核定)`
          : b.rateGrade;
    const explicitRateGradeCode: RateGradeCode | null =
      ov?.verifiedRateCny != null ? "L-B" : effectiveLiveRateGrade;

    const minTopupCny =
      ov?.minTopupCny !== undefined && ov?.minTopupCny !== null
        ? ov.minTopupCny
        : lr?.minTopupCny ?? b.minTopupCny;
    const payMethods =
      ov?.payMethods || (lr?.payments?.length ? lr.payments.join(", ") : b.payMethods);

    const billDriftPct = ov?.billDriftPct ?? null;
    const billVerdict = computeBillVerdict(billDriftPct);
    const enterprise = enterpriseDeliveryByDomain?.[dom] ?? null;
    const publicTelemetry = resolvePublicTelemetryForModel(publicTelemetryByDomain?.[dom], meta.modelSlug);
    const baseContact = ov?.contactOverride ?? b.contact;
    const resolvedContact =
      baseContact && baseContact.trim() ? baseContact : formatEnterpriseContactFallback(enterprise?.contacts);
    const resolvedGroup = ov?.groupOverride || b.group;
    const resolvedRawModel = ov?.rawModelOverride || b.rawModel;
    const resolvedUptime30d = b.uptime30d ?? st?.uptime30d ?? null;
    const resolvedMedianMs = b.medianMs ?? st?.medianMs ?? null;
    const resolvedDomainAgeDays = b.domainAgeDays ?? st?.domainAgeDays ?? null;
    const resolvedTrafficRank = b.trafficRank ?? st?.trafficRank ?? null;
    const selfUseMode = Boolean(ev?.featureFlags && (ev.featureFlags & FEATURE_FLAGS.selfUseMode) !== 0);

    const domainEvaluation = evaluateSupplierDomain({
      category: meta.category,
      modelSlug: meta.modelSlug,
      evaluatedAt,
      group: resolvedGroup,
      rawModel: resolvedRawModel,
      kind,
      rateGrade,
      rateGradeCode: explicitRateGradeCode,
      walletRate,
      // Strictly factual post-login observation; NEVER synthesized from manual KV stage
      loggedInObserved: Boolean(b.loggedIn),
      loginEvidenceSource: b.loggedIn
        ? b.sourceBase === "manual"
          ? "manual"
          : "sop_postlogin"
        : "none",
      isManualEntry: false,
      modelMissingPostLogin: Boolean(b.modelMissingPostLogin),
      uptime30d: resolvedUptime30d,
      medianMs: resolvedMedianMs,
      domainAgeDays: resolvedDomainAgeDays,
      trafficRank: resolvedTrafficRank,
      contact: resolvedContact,
      billDriftPct,
      billVerdict,
      siteFlagged: Boolean(st?.isFlagged),
      siteFlagReason: st?.flagReason ?? null,
      selfUseMode,
      isTrapGroup: isWholesaleTrap(resolvedGroup, resolvedRawModel),
      isModelTierMismatch: isModelTierMismatch(meta.modelSlug, resolvedRawModel),
      publicTelemetry,
      enterprise,
    });

    const rowObj: ProcurementCandidateRow = {
      ...b,
      sourceBase: b.sourceBase ?? "sop_verified",
      stationName: b.stationName ?? st?.name ?? null,
      grade: b.grade ?? st?.grade ?? null,
      verifLevel: b.verifLevel ?? st?.verifLevel ?? null,
      verifTps: b.verifTps ?? st?.verifTps ?? null,
      verifTtftMs: b.verifTtftMs ?? st?.verifTtftMs ?? null,
      hasFree: b.hasFree ?? st?.hasFree ?? false,
      hasAnthropic: b.hasAnthropic ?? st?.hasAnthropic ?? false,
      cacheCoverage: b.cacheCoverage ?? st?.cacheCoverage ?? null,
      offPct: b.offPct ?? st?.offPct ?? null,
      cheaperPct: b.cheaperPct ?? st?.cheaperPct ?? null,
      uptime30d: resolvedUptime30d,
      medianMs: resolvedMedianMs,
      domainAgeDays: resolvedDomainAgeDays,
      modelCount: b.modelCount ?? st?.modelCount ?? null,
      trafficRank: resolvedTrafficRank,
      kind,
      group: resolvedGroup,
      rawModel: resolvedRawModel,
      rateGrade,
      rateGradeCode: domainEvaluation.rateGradeCode,
      walletRate,
      // Strictly factual login state from verified evidence; manual stage NEVER flips this
      loggedIn: domainEvaluation.loggedInVerified,
      testKeyReady: ov?.testKeyReady ?? b.testKeyReady,
      testKeyGroup: ov?.testKeyGroup ?? b.testKeyGroup,
      minTopupCny,
      payMethods,
      contact: resolvedContact,
      stage,
      effectiveUnitCny,
      effectiveOutputCny,
      discountPct,
      pilotBudgetCny: ov?.pilotBudgetCny ?? null,
      billDriftPct,
      billVerdict,
      productionChannelId: ov?.productionChannelId || "",
      adminNote: ov?.adminNote || b.verifiedNote || "",
      hasOverride: Boolean(ov),
      isManualEntry: false,
      loginUrl: `https://${dom}/login`,
      topupUrl: `https://${dom}/topup`,
      pricingUrl: `https://${dom}/pricing`,
      updatedAt: ov?.updatedAt ?? null,
      publicTelemetry,
      enterprise,
      domainEvaluation,
    };
    ROW_SITE_VETO_CTX.set(rowObj, {
      siteFlagged: Boolean(st?.isFlagged),
      siteFlagReason: st?.flagReason ?? null,
      selfUseMode,
    });
    out.push(rowObj);
  }

  // Append manually added off-catalog B2B suppliers (hydrated from stations + evidence + public telemetry)
  for (const [dom, ov] of Object.entries(decisionsMap)) {
    if (seenDomains.has(dom)) continue;
    const lr = liveRates[dom];
    const st = stationsByDomain?.get(dom);
    const ev = evByDomain?.get(dom);
    const enterprise = enterpriseDeliveryByDomain?.[dom] ?? null;
    const publicTelemetry = resolvePublicTelemetryForModel(publicTelemetryByDomain?.[dom], meta.modelSlug);
    const kind: "call" | "token" = ov.kindOverride ?? (meta.category === "text" ? "token" : "call");
    const effectiveUnitCny = ov.verifiedUnitCny ?? null;
    const effectiveOutputCny = ov.verifiedOutputCny ?? null;
    const discountPct = computeWeightedDiscountPct(
      kind,
      effectiveUnitCny,
      effectiveOutputCny,
      callBaseline,
      tokenInBaseline,
      tokenOutBaseline,
    );
    const billDriftPct = ov.billDriftPct ?? null;
    const billVerdict = computeBillVerdict(billDriftPct);
    const manualBaseContact = ov.contactOverride || (ev?.contactBadges?.length ? ev.contactBadges.join(" · ") : "");
    const resolvedManualContact =
      manualBaseContact && manualBaseContact.trim()
        ? manualBaseContact
        : formatEnterpriseContactFallback(enterprise?.contacts);
    const resolvedGroup = ov.groupOverride || "default";
    const resolvedRawModel = ov.rawModelOverride || meta.modelSlug;
    const effectiveLiveRateGrade: "L-A" | "L-B" | null = lr
      ? hasVerifiableLaEvidence(lr)
        ? "L-A"
        : "L-B"
      : null;
    const manualRateGrade =
      ov.verifiedRateCny != null
        ? "L-B(采购核定)"
        : effectiveLiveRateGrade ?? "手动录入";
    const manualExplicitRateCode: RateGradeCode | null =
      ov.verifiedRateCny != null ? "L-B" : effectiveLiveRateGrade;
    const manualWalletRate = ov.verifiedRateCny ?? lr?.rateCny ?? null;
    const selfUseMode = Boolean(ev?.featureFlags && (ev.featureFlags & FEATURE_FLAGS.selfUseMode) !== 0);

    const domainEvaluation = evaluateSupplierDomain({
      category: meta.category,
      modelSlug: meta.modelSlug,
      evaluatedAt,
      group: resolvedGroup,
      rawModel: resolvedRawModel,
      kind,
      rateGrade: manualRateGrade,
      rateGradeCode: manualExplicitRateCode,
      walletRate: manualWalletRate,
      // Manual entries NEVER synthesize loggedIn from KV stage
      loggedInObserved: false,
      loginEvidenceSource: "manual",
      isManualEntry: true,
      modelMissingPostLogin: false,
      uptime30d: st?.uptime30d ?? null,
      medianMs: st?.medianMs ?? null,
      domainAgeDays: st?.domainAgeDays ?? null,
      trafficRank: st?.trafficRank ?? null,
      contact: resolvedManualContact,
      billDriftPct,
      billVerdict,
      siteFlagged: Boolean(st?.isFlagged),
      siteFlagReason: st?.flagReason ?? null,
      selfUseMode,
      isTrapGroup: isWholesaleTrap(resolvedGroup, resolvedRawModel),
      isModelTierMismatch: isModelTierMismatch(meta.modelSlug, resolvedRawModel),
      publicTelemetry,
      enterprise,
    });

    const manualRowObj: ProcurementCandidateRow = {
      domain: dom,
      sourceBase: "manual",
      stationName: st?.name ?? null,
      grade: st?.grade ?? null,
      verifLevel: st?.verifLevel ?? null,
      verifTps: st?.verifTps ?? null,
      verifTtftMs: st?.verifTtftMs ?? null,
      hasFree: st?.hasFree ?? false,
      hasAnthropic: st?.hasAnthropic ?? false,
      cacheCoverage: st?.cacheCoverage ?? null,
      offPct: st?.offPct ?? null,
      cheaperPct: st?.cheaperPct ?? null,
      rank: 0,
      score: st?.score ?? 80,
      tier: "管理员手动录入",
      kind,
      group: resolvedGroup,
      rawModel: resolvedRawModel,
      callCny: kind === "call" ? effectiveUnitCny : null,
      inCny: kind === "token" ? effectiveUnitCny : null,
      outCny: kind === "token" ? effectiveOutputCny : null,
      cacheCny: null,
      rateGrade: manualRateGrade,
      rateGradeCode: domainEvaluation.rateGradeCode,
      walletRate: manualWalletRate,
      // Manual entries have no observed post-login session unless backed by real L1/paid/ledger evidence
      loggedIn: domainEvaluation.loggedInVerified,
      modelMissingPostLogin: false,
      testKeyReady: Boolean(ov.testKeyReady),
      testKeyGroup: ov.testKeyGroup || ov.groupOverride || "",
      shotsCaptured: 0,
      verifiedNote: ov.adminNote || "",
      uptime30d: st?.uptime30d ?? null,
      medianMs: st?.medianMs ?? null,
      domainAgeDays: st?.domainAgeDays ?? null,
      modelCount: st?.modelCount ?? null,
      trafficRank: st?.trafficRank ?? null,
      clusterId: st?.brandCluster || "",
      onboardingGate: ev?.turnstile ? "TURNSTILE" : ev?.emailVerify ? "EMAIL_CODE" : "MANUAL",
      minTopupCny: ov.minTopupCny ?? lr?.minTopupCny ?? ev?.minTopupCny ?? null,
      payMethods: ov.payMethods || (lr?.payments?.length ? lr.payments.join(", ") : ev?.payMethods?.length ? ev.payMethods.join(", ") : "人工录入"),
      contact: resolvedManualContact,
      notice: ev?.noticeExcerpt || "",
      stage: ov.stage,
      effectiveUnitCny,
      effectiveOutputCny,
      discountPct,
      pilotBudgetCny: ov.pilotBudgetCny ?? null,
      billDriftPct,
      billVerdict,
      productionChannelId: ov.productionChannelId || "",
      adminNote: ov.adminNote || "",
      hasOverride: true,
      isManualEntry: true,
      loginUrl: `https://${dom}/login`,
      topupUrl: `https://${dom}/topup`,
      pricingUrl: `https://${dom}/pricing`,
      updatedAt: ov.updatedAt,
      publicTelemetry,
      enterprise,
      domainEvaluation,
    };
    ROW_SITE_VETO_CTX.set(manualRowObj, {
      siteFlagged: Boolean(st?.isFlagged),
      siteFlagReason: st?.flagReason ?? null,
      selfUseMode,
    });
    out.push(manualRowObj);
  }

  const stagePriority: Record<ProcurementStage, number> = {
    gate3_primary: 0,
    gate3_backup: 1,
    pilot_testing: 2,
    gate2_approved: 3,
    stage25_verified: 4,
    shortlisted: 5,
    trap_rejected: 6,
  };

  out.sort((a, b) => {
    const sp = stagePriority[a.stage] - stagePriority[b.stage];
    if (sp !== 0) return sp;
    const saBase = a.sourceBase === "market_base" ? 1 : 0;
    const sbBase = b.sourceBase === "market_base" ? 1 : 0;
    if (saBase !== sbBase) return saBase - sbBase;
    const ka = a.kind === primaryKind ? 0 : 1;
    const kb = b.kind === primaryKind ? 0 : 1;
    if (ka !== kb) return ka - kb;
    const ua = a.effectiveUnitCny ?? 999999;
    const ub = b.effectiveUnitCny ?? 999999;
    if (ua !== ub) return ua - ub;
    return (a.rank || 999) - (b.rank || 999);
  });

  return out;
}

function summarizeProject(meta: ProcurementProjectMeta, rows: ProcurementCandidateRow[]): ProcurementProjectSummary {
  let verified = 0;
  let gate2Approved = 0;
  let primary = 0;
  let backup = 0;
  let rejected = 0;
  let marketBase = 0;
  let sopCore = 0;
  const primaryKind: "call" | "token" = meta.category === "text" ? "token" : "call";
  let lowestUnit: number | null = null;
  let lowestVerified: number | null = null;
  let lowestCallUnit: number | null = null;

  for (const r of rows) {
    if (r.sourceBase === "market_base") marketBase += 1;
    else sopCore += 1;
    if (r.stage === "trap_rejected") {
      rejected += 1;
      continue;
    }
    if (r.domainEvaluation.loggedInVerified) verified += 1;
    if (r.stage === "gate2_approved" || r.stage === "pilot_testing") gate2Approved += 1;
    if (r.stage === "gate3_primary") primary += 1;
    if (r.stage === "gate3_backup") backup += 1;

    if (r.effectiveUnitCny != null && r.effectiveUnitCny > 0) {
      if (r.kind === primaryKind) {
        if (lowestUnit == null || r.effectiveUnitCny < lowestUnit) lowestUnit = r.effectiveUnitCny;
        if (r.domainEvaluation.loggedInVerified && (lowestVerified == null || r.effectiveUnitCny < lowestVerified)) {
          lowestVerified = r.effectiveUnitCny;
        }
      }
      if (r.kind === "call") {
        if (lowestCallUnit == null || r.effectiveUnitCny < lowestCallUnit) lowestCallUnit = r.effectiveUnitCny;
      }
    }
  }

  const domainCounts = computeDomainCounts(rows.map((r) => r.domainEvaluation));

  return {
    ...meta,
    counts: {
      total: rows.length,
      verified,
      gate2Approved,
      primary,
      backup,
      rejected,
      marketBase,
      sopCore,
    },
    domainCounts,
    lowestUnitCny: lowestUnit,
    lowestVerifiedUnitCny: lowestVerified,
    lowestCallUnitCny: primaryKind === "token" ? lowestCallUnit : null,
  };
}

function resolveExistingProjectKey(keys: Iterable<string>, targetId: string): string | null {
  const targetLower = targetId.toLowerCase();
  let lowerHit: string | null = null;
  for (const k of keys) {
    if (k === targetId) return k;
    if (lowerHit === null && k.toLowerCase() === targetLower) lowerHit = k;
  }
  return lowerHit;
}

async function loadAllMergedProjects(
  env: Env,
  selectedProjectId?: string,
): Promise<{
  generatedAt: string;
  stateUpdatedAt: string;
  summaries: ProcurementProjectSummary[];
  mergedRowsById: Map<string, ProcurementCandidateRow[]>;
  enterpriseTierFunnel: EnterpriseTierFunnel | null;
  enterpriseT3UpgradePlan: EnterpriseT3UpgradePlan | null;
}> {
  const [
    catalog,
    kvState,
    rateStore,
    stationsSnap,
    modelsSnap,
    evStations,
    publicTelemetry,
    enterpriseDeliveryDoc,
  ] = await Promise.all([
    loadCatalogSnapshot(env),
    loadKvState(env),
    loadLiveRateOverrides(env),
    loadStationsSnapshot(env).catch(() => null),
    loadModelsSnapshot(env).catch(() => null),
    loadEvidenceStations(env).catch(() => null),
    loadPublicTelemetrySnapshot(env),
    loadEnterpriseDeliverySnapshotDoc(env),
  ]);
  const enterpriseDeliveryByDomain = enterpriseDeliveryDoc.byDomain;

  const deletedSet = new Set(kvState.deletedProjects);
  const liveRates = rateStore.entries || {};
  const baseById = new Map<string, { meta: ProcurementProjectMeta; rows: ProcurementBaseRow[] }>();

  for (const p of catalog.projects) {
    if (!p?.meta?.id || deletedSet.has(p.meta.id)) continue;
    const ov = kvState.projectOverrides[p.meta.id];
    const mergedMeta: ProcurementProjectMeta = ov ? { ...p.meta, ...ov, id: p.meta.id } : { ...p.meta };
    syncOfficialTextBaselineFromModelsSnap(mergedMeta, modelsSnap, ov);
    baseById.set(p.meta.id, { meta: mergedMeta, rows: Array.isArray(p.rows) ? p.rows : [] });
  }

  // Add custom admin-created projects not in static catalog
  for (const [pid, ov] of Object.entries(kvState.projectOverrides)) {
    if (baseById.has(pid) || deletedSet.has(pid)) continue;
    const { seedRows, ...cleanOv } = ov;
    const customMeta: ProcurementProjectMeta = {
      id: pid,
      modelSlug: cleanOv.modelSlug || pid,
      title: cleanOv.title || pid,
      category: cleanOv.category && VALID_PROCUREMENT_CATEGORIES.has(cleanOv.category) ? cleanOv.category : "image",
      runId: cleanOv.runId || "admin-live-snap",
      unitLabel: cleanOv.unitLabel || (cleanOv.category === "text" ? "元/M token" : "元/次"),
      officialCallCny: cleanOv.officialCallCny ?? null,
      officialInputCny: cleanOv.officialInputCny ?? null,
      officialOutputCny: cleanOv.officialOutputCny ?? null,
      maxCallCny: cleanOv.maxCallCny ?? null,
      maxInputCny: cleanOv.maxInputCny ?? null,
      maxOutputCny: cleanOv.maxOutputCny ?? null,
      monthlyVolume: cleanOv.monthlyVolume ?? 10000,
      agentiedStatus: cleanOv.agentiedStatus || "管理员自定义采购立项",
      retailPriceNote: cleanOv.retailPriceNote || "",
      notes: cleanOv.notes || "",
      activeStationsCount: cleanOv.activeStationsCount ?? 0,
      traps: Array.isArray(cleanOv.traps) ? cleanOv.traps : [],
      isCustom: true,
      updatedAt: cleanOv.updatedAt || kvState.updatedAt || new Date().toISOString(),
    };
    syncOfficialTextBaselineFromModelsSnap(customMeta, modelsSnap, ov);
    const providedRows = Array.isArray(seedRows) && seedRows.length > 0 ? seedRows : null;
    const dynRows =
      providedRows ?? (await hydrateDynamicRowsFromMarketSnap(env, customMeta, stationsSnap, evStations));
    if (!customMeta.activeStationsCount) {
      customMeta.activeStationsCount = dynRows.length;
    }
    baseById.set(pid, { meta: customMeta, rows: dynRows });
  }

  // Always hydrate the active project with the full 选站 market-<slug>.json base (no 120-row cap)
  // When selectedProjectId is explicitly provided but missing, NEVER fall back to hydrating projects[0].
  const firstId = baseById.keys().next().value as string | undefined;
  const activeTargetId =
    selectedProjectId !== undefined
      ? resolveExistingProjectKey(baseById.keys(), selectedProjectId) ?? undefined
      : firstId;
  if (activeTargetId) {
    const activeBundle = baseById.get(activeTargetId)!;
    const marketRows = await hydrateDynamicRowsFromMarketSnap(env, activeBundle.meta, stationsSnap, evStations);
    if (marketRows.length > 0) {
      const seen = new Set(activeBundle.rows.map((r) => r.domain.toLowerCase()));
      const mergedBase: ProcurementBaseRow[] = activeBundle.rows.map((r) => ({
        ...r,
        sourceBase: r.sourceBase ?? "sop_verified",
      }));
      for (const mr of marketRows) {
        if (!seen.has(mr.domain.toLowerCase())) {
          seen.add(mr.domain.toLowerCase());
          mergedBase.push(mr);
        }
      }
      activeBundle.rows = mergedBase;
      if (mergedBase.length > (activeBundle.meta.activeStationsCount || 0)) {
        activeBundle.meta.activeStationsCount = mergedBase.length;
      }
    }
  }

  const summaries: ProcurementProjectSummary[] = [];
  const mergedRowsById = new Map<string, ProcurementCandidateRow[]>();

  for (const [pid, bundle] of baseById.entries()) {
    const decMap = kvState.decisions[pid] || {};
    const merged = mergeCandidateRows(
      bundle.meta,
      bundle.rows,
      decMap,
      liveRates,
      stationsSnap?.byDomain,
      evStations?.byDomain,
      publicTelemetry,
      enterpriseDeliveryByDomain,
    );
    mergedRowsById.set(pid, merged);
    summaries.push(summarizeProject(bundle.meta, merged));
  }

  return {
    generatedAt: catalog.generatedAt,
    stateUpdatedAt: kvState.updatedAt,
    summaries,
    mergedRowsById,
    enterpriseTierFunnel: enterpriseDeliveryDoc.tierFunnel,
    enterpriseT3UpgradePlan: enterpriseDeliveryDoc.t3UpgradePlan,
  };
}

// Optional sidecars only: no score, gate, wallet or routing decisions depend on them.
const ledgerFields = "model_slug,group_name,stage,tier,samples_20plus_ok,receipt_tri_match_ok,effective_cny_rate,status,updated_at";
export interface LedgerEvidence {
  model_slug: string;
  group_name: string;
  stage: string;
  tier: string;
  samples_20plus_ok: number;
  receipt_tri_match_ok: number;
  effective_cny_rate: number | null;
  status: string;
  updated_at: string;
}

function numListAvg(vals: Array<number | null | undefined>): number | null {
  const valid = vals.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (!valid.length) return null;
  return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
}

export async function loadSiteObservations(env: Env, domain: string) {
  const domLower = domain.trim().toLowerCase();
  const [teleMap, dbRes] = await Promise.all([
    loadPublicTelemetrySnapshot(env).catch(() => ({} as Record<string, RawPublicTelemetryEntry>)),
    (async () => {
      try {
        const query = (sql: string) => env.DB.prepare(sql).bind(domain);
        const [profile, channels, spots, ledger] = await env.DB.batch<Record<string, unknown>>([
          query(`SELECT auth_state,source_type,concurrency,usd_to_cny_rate,balance_visible,logged_in_groups_json,observed_at
                 FROM station_postlogin_l1 WHERE domain=?`),
          query(`SELECT channel_name,primary_model,scope,availability_24h,availability_7d,primary_latency_ms,ping_latency_ms,
                        timeline_json,observed_at,uptime,status,cache_rate
                 FROM channel_monitors c WHERE c.domain=? AND c.observed_at=(
                   SELECT observed_at FROM station_postlogin_l1 WHERE domain=c.domain
                 ) ORDER BY channel_name LIMIT 100`),
          query(`SELECT group_name,model_slug,source_kind,observed_at,tier,iq_score,authenticity_score,reasoning_tokens,ttft_ms,ok,passed
                 FROM spot_verifications WHERE domain=? ORDER BY observed_at DESC LIMIT 20`),
          query(`SELECT ${ledgerFields} FROM procurement_ledger WHERE domain=? ORDER BY updated_at DESC LIMIT 20`),
        ]);
        return { profile, channels, spots, ledger };
      } catch {
        // Snapshot-only dev, pre-0008 DB, or exhausted D1 quota.
        return null;
      }
    })(),
  ]);

  const rawTele = teleMap[domLower] ?? teleMap[domain] ?? null;
  const publicTelemetry = rawTele
    ? {
        weekTokens: rawTele.weekTokens ?? null,
        dailyAvgTokens: rawTele.weekTokens != null ? Math.round(rawTele.weekTokens / 7) : null,
        perf24hReqs: rawTele.perf24hReqs ?? null,
        perf24hSr: rawTele.perf24hSr ?? null,
        annCount: rawTele.annCount ?? null,
        uptimeKuma: rawTele.uptimeKuma ?? null,
        perfByModel: Object.entries(rawTele.perfByModel || {})
          .map(([model, m]) => ({
            model,
            sr: m.sr ?? null,
            ttftSec: m.latMs != null && Number.isFinite(m.latMs) && m.latMs > 0 ? Math.round((m.latMs / 1000) * 100) / 100 : null,
            tps: m.tps ?? null,
            reqs: m.reqs ?? null,
            recentBars: m.recentBars ?? [],
          }))
          .sort((a, b) => (b.reqs ?? 0) - (a.reqs ?? 0))
          .slice(0, 12),
      }
    : null;

  const row = dbRes?.profile?.results[0];
  const l1 = row
    ? (() => {
        const { logged_in_groups_json, concurrency, ...fields } = row;
        return {
          ...fields,
          concurrency: typeof concurrency === "number" ? concurrency : null,
          tier: "L1",
          logged_in_groups: JSON.parse(String(logged_in_groups_json || "[]")) as string[],
          channels: (dbRes?.channels?.results ?? []).map(({ timeline_json, ...c }) => ({
            ...c,
            timeline: JSON.parse(String(timeline_json || "[]")),
          })),
        };
      })()
    : null;
  const spots = dbRes?.spots?.results ?? [];
  const procurement = dbRes?.ledger?.results ?? [];

  if (!l1 && !spots.length && !procurement.length && !publicTelemetry) return undefined;

  const chanList = (l1?.channels ?? []) as Array<Record<string, unknown>>;
  const latList = chanList
    .map((c) => {
      const p = c.primary_latency_ms;
      const g = c.ping_latency_ms;
      return typeof p === "number" && p > 0 ? p : typeof g === "number" && g > 0 ? g : null;
    })
    .filter((v): v is number => v != null)
    .sort((a, b) => a - b);

  const summary = {
    hasL1: Boolean(l1),
    loggedInGroupsCount: l1 ? l1.logged_in_groups.length : 0,
    concurrency: typeof l1?.concurrency === "number" ? l1.concurrency : null,
    channelsCount: chanList.length,
    avgAvail24h: numListAvg(
      chanList.map((c) => (typeof c.availability_24h === "number" ? c.availability_24h : null)),
    ),
    avgAvail7d: numListAvg(
      chanList.map((c) => (typeof c.availability_7d === "number" ? c.availability_7d : null)),
    ),
    medianLatencyMs: latList.length > 0 ? latList[Math.floor(latList.length / 2)] : null,
    spotCount: spots.length,
    passedSpotCount: spots.filter((s) => s.passed === 1 || (s.ok === 1 && s.passed !== 0)).length,
    latestSpotAt: typeof spots[0]?.observed_at === "string" ? spots[0].observed_at : null,
    weekTokens: publicTelemetry?.weekTokens ?? null,
    dailyAvgTokens: publicTelemetry?.dailyAvgTokens ?? null,
    perf24hReqs: publicTelemetry?.perf24hReqs ?? null,
    perf24hSr: publicTelemetry?.perf24hSr ?? null,
  };

  const evidence = {
    provenance: { L0: "公开探活", L1: "站方自报", L2: "外部拨测", L3: "我方点测", L4: "实扣闭环" },
    affectsScore: false,
    l1,
    spots,
    procurement,
    publicTelemetry,
    summary,
  };
  // A channel/group name may itself contain a domain. Preserve public masking.
  const serialized = JSON.stringify(evidence, (_, v) =>
    typeof v === "string" && v.toLowerCase().includes(domain.toLowerCase()) ? "已隐藏" : v,
  );
  return JSON.parse(serialized) as typeof evidence;
}

// Preserves site-level veto inputs across D1 attachLedger() re-evaluations without leaking internal fields into DTOs.
const ROW_SITE_VETO_CTX = new WeakMap<
  ProcurementCandidateRow,
  { siteFlagged: boolean; siteFlagReason: string | null; selfUseMode: boolean }
>();

async function attachLedger(
  env: Env,
  project: ProcurementProjectSummary,
  rows: ProcurementCandidateRow[],
): Promise<boolean> {
  if (!rows.length || !project.runId) return false;
  try {
    const res = await env.DB.prepare(
      `SELECT domain,${ledgerFields} FROM procurement_ledger WHERE model_slug=? AND run_id=?`,
    ).bind(project.modelSlug, project.runId).all<LedgerEvidence & { domain: string }>();
    const lookup = new Map((res.results ?? []).map(({ domain, ...entry }) => [JSON.stringify([domain, entry.group_name]), entry]));
    let attached = false;
    for (const row of rows) {
      const entry = lookup.get(JSON.stringify([row.domain.toLowerCase(), row.group]));
      if (entry) {
        const vetoCtx = ROW_SITE_VETO_CTX.get(row);
        row.ledgerEvidence = entry;
        row.domainEvaluation = evaluateSupplierDomain({
          category: project.category,
          modelSlug: project.modelSlug,
          evaluatedAt: row.domainEvaluation.evaluatedAt,
          group: row.group,
          rawModel: row.rawModel,
          kind: row.kind,
          rateGrade: row.rateGrade,
          rateGradeCode: row.rateGradeCode,
          walletRate: row.walletRate,
          loggedInObserved: row.loggedIn,
          loginEvidenceSource: row.isManualEntry ? "manual" : row.loggedIn ? "sop_postlogin" : "none",
          isManualEntry: row.isManualEntry,
          modelMissingPostLogin: row.modelMissingPostLogin,
          uptime30d: row.uptime30d,
          medianMs: row.medianMs,
          domainAgeDays: row.domainAgeDays,
          trafficRank: row.trafficRank,
          contact: row.contact,
          billDriftPct: row.billDriftPct,
          billVerdict: row.billVerdict,
          siteFlagged: vetoCtx?.siteFlagged ?? false,
          siteFlagReason: vetoCtx?.siteFlagReason ?? null,
          selfUseMode: vetoCtx?.selfUseMode ?? false,
          isTrapGroup: isWholesaleTrap(row.group, row.rawModel),
          isModelTierMismatch: isModelTierMismatch(project.modelSlug, row.rawModel),
          publicTelemetry: row.publicTelemetry,
          enterprise: row.enterprise,
          ledgerEvidence: entry,
        });
        row.rateGradeCode = row.domainEvaluation.rateGradeCode;
        row.loggedIn = row.domainEvaluation.loggedInVerified;
        attached = true;
      }
    }
    return attached;
  } catch {
    // Preserve the existing KV/snapshot workspace when D1 is unavailable.
    return false;
  }
}

export async function loadProcurementWorkspace(
  env: Env,
  selectedProjectId?: string,
): Promise<{
  error?: ProcurementProjectErrorCode;
  generatedAt: string;
  stateUpdatedAt: string;
  projects: ProcurementProjectSummary[];
  activeProject: ProcurementProjectSummary | null;
  rows: ProcurementCandidateRow[];
  tierFunnel: EnterpriseTierFunnel;
  t3UpgradePlan: EnterpriseT3UpgradePlan | null;
}> {
  let validatedProjectId: string | undefined;
  if (selectedProjectId !== undefined) {
    const check = validateStrictProjectId(selectedProjectId);
    if (!check.ok) {
      const base = await loadAllMergedProjects(env);
      return {
        error: "invalid_project_id",
        generatedAt: base.generatedAt,
        stateUpdatedAt: base.stateUpdatedAt,
        projects: base.summaries,
        activeProject: null,
        rows: [],
        tierFunnel: base.enterpriseTierFunnel ?? computeTierFunnelFromRows([]),
        t3UpgradePlan: base.enterpriseT3UpgradePlan ?? null,
      };
    }
    validatedProjectId = check.projectId;
  }

  const {
    generatedAt,
    stateUpdatedAt,
    summaries,
    mergedRowsById,
    enterpriseTierFunnel,
    enterpriseT3UpgradePlan,
  } = await loadAllMergedProjects(env, validatedProjectId);

  const resolvedExistingId =
    validatedProjectId !== undefined
      ? resolveExistingProjectKey(mergedRowsById.keys(), validatedProjectId)
      : summaries[0]?.id ?? null;

  if (validatedProjectId !== undefined && resolvedExistingId === null) {
    return {
      error: "project_not_found",
      generatedAt,
      stateUpdatedAt,
      projects: summaries,
      activeProject: null,
      rows: [],
      tierFunnel: enterpriseTierFunnel ?? computeTierFunnelFromRows([]),
      t3UpgradePlan: enterpriseT3UpgradePlan ?? null,
    };
  }

  const targetId = resolvedExistingId;

  let activeProject = summaries.find((s) => s.id === targetId) ?? null;
  const rows = targetId ? mergedRowsById.get(targetId) ?? [] : [];
  if (activeProject) {
    const didAttach = await attachLedger(env, activeProject, rows);
    if (didAttach) {
      const refreshed = summarizeProject(activeProject, rows);
      activeProject = refreshed;
      const idx = summaries.findIndex((s) => s.id === refreshed.id);
      if (idx >= 0) summaries[idx] = refreshed;
    }
  }
  const tierFunnel = enterpriseTierFunnel ?? computeTierFunnelFromRows(rows);
  const t3UpgradePlan = enterpriseT3UpgradePlan ?? null;
  return {
    generatedAt,
    stateUpdatedAt,
    projects: summaries,
    activeProject,
    rows,
    tierFunnel,
    t3UpgradePlan,
  };
}

/**
 * Public read-only summary for the self-operated gateway page: delegates through pure domain rules
 * so legacy manual KV stages NEVER leak as public primary/backup/pilot supply nodes, while preserving
 * DTO backward-compatibility and zero vendor domain/contact/credential leakage.
 */
export async function summarizeSanitizedSupplyPool(env: Env): Promise<PublicSelfApiSupplyPool> {
  const { summaries, mergedRowsById } = await loadAllMergedProjects(env);

  const projectInputs = summaries.map((proj) => {
    const rows = mergedRowsById.get(proj.id) ?? [];
    const trapDomains = (proj.traps ?? [])
      .map((t) => normalizeOverrideDomain(t.domain))
      .filter((d): d is string => Boolean(d));
    return {
      id: proj.id,
      modelSlug: proj.modelSlug,
      title: sanitizeSupplyTrackTitle(proj.modelSlug, proj.title),
      category: proj.category,
      unitLabel: proj.unitLabel,
      officialBenchmarkCny:
        proj.category === "text" ? proj.officialInputCny : proj.officialCallCny,
      trapDomains,
      rows: rows.map((r) => ({
        domain: r.domain,
        rank: r.rank,
        kind: r.kind,
        effectiveUnitCny: r.effectiveUnitCny,
        uptime30d: r.uptime30d,
        medianMs: r.medianMs,
        billVerdict: r.billVerdict,
        domainEvaluation: r.domainEvaluation,
        ledgerEvidence: r.ledgerEvidence ?? null,
        // Strictly never promote manual KV `r.stage` to public primary/backup/pilot role
        verifiedSupplyRole: null,
      })),
    };
  });

  return evaluatePublicSelfApiSupplyPool(projectInputs);
}

export const getSelfApiSupplyPoolSummary = summarizeSanitizedSupplyPool;

async function checkProjectExists(
  env: Env,
  projectId: string,
  kvState?: ProcurementAdminKvState,
): Promise<boolean> {
  const [catalog, state] = await Promise.all([
    loadCatalogSnapshot(env),
    kvState ? Promise.resolve(kvState) : loadKvState(env),
  ]);
  if (resolveExistingProjectKey(state.deletedProjects, projectId) !== null) return false;
  if (resolveExistingProjectKey(Object.keys(state.projectOverrides), projectId) !== null) return true;
  return (
    resolveExistingProjectKey(
      catalog.projects.map((p) => p?.meta?.id).filter((id): id is string => Boolean(id)),
      projectId,
    ) !== null
  );
}

export async function upsertProcurementProject(
  env: Env,
  projectId: string,
  patch: Partial<ProcurementProjectMeta> & { seedRows?: ProcurementBaseRow[] },
): Promise<{ ok: boolean; projectId: string; error?: "invalid_project_id" | "kv_unavailable" }> {
  const check = validateStrictProjectId(projectId);
  if (!check.ok) return { ok: false, projectId: "", error: "invalid_project_id" };
  const pid = check.projectId;
  const state = await loadKvState(env);
  state.deletedProjects = state.deletedProjects.filter((x) => x !== pid);
  const existing = state.projectOverrides[pid] || {};
  state.projectOverrides[pid] = {
    ...existing,
    ...patch,
    id: pid,
    updatedAt: new Date().toISOString(),
  };
  const saved = await saveKvState(env, state);
  return saved ? { ok: true, projectId: pid } : { ok: false, projectId: pid, error: "kv_unavailable" };
}

export async function deleteProcurementProject(
  env: Env,
  projectId: string,
): Promise<{
  ok: boolean;
  removed: boolean;
  error?: "invalid_project_id" | "project_not_found" | "kv_unavailable";
}> {
  const check = validateStrictProjectId(projectId);
  if (!check.ok) return { ok: false, removed: false, error: "invalid_project_id" };
  const pid = check.projectId;
  const state = await loadKvState(env);
  if (!(await checkProjectExists(env, pid, state))) {
    return { ok: false, removed: false, error: "project_not_found" };
  }
  const hadCustom = Boolean(state.projectOverrides[pid]);
  delete state.projectOverrides[pid];
  if (!state.deletedProjects.includes(pid)) {
    state.deletedProjects.push(pid);
  }
  const saved = await saveKvState(env, state);
  return saved
    ? { ok: true, removed: hadCustom || true }
    : { ok: false, removed: false, error: "kv_unavailable" };
}

export async function upsertProcurementDecision(
  env: Env,
  projectId: string,
  rawDomain: string,
  patch: Partial<ProcurementDecisionOverride>,
): Promise<{
  ok: boolean;
  decision?: ProcurementDecisionOverride;
  error?: "invalid_project_id" | "invalid_domain" | "project_not_found" | "kv_unavailable";
}> {
  const check = validateStrictProjectId(projectId);
  if (!check.ok) return { ok: false, error: "invalid_project_id" };
  const pid = check.projectId;
  const dom = normalizeOverrideDomain(rawDomain);
  if (!dom) return { ok: false, error: "invalid_domain" };

  const state = await loadKvState(env);
  if (!(await checkProjectExists(env, pid, state))) {
    return { ok: false, error: "project_not_found" };
  }

  const projDecs = state.decisions[pid] || {};
  const prev = projDecs[dom];
  const stage: ProcurementStage =
    patch.stage && VALID_PROCUREMENT_STAGES.has(patch.stage)
      ? patch.stage
      : prev?.stage ?? "shortlisted";

  const next: ProcurementDecisionOverride = {
    ...prev,
    ...patch,
    domain: dom,
    stage,
    updatedBy: patch.updatedBy || "admin@agentied.work",
    updatedAt: new Date().toISOString(),
  };
  projDecs[dom] = next;
  state.decisions[pid] = projDecs;

  const saved = await saveKvState(env, state);
  return saved ? { ok: true, decision: next } : { ok: false, error: "kv_unavailable" };
}

export async function batchUpdateProcurementStage(
  env: Env,
  projectId: string,
  domains: string[],
  stage: ProcurementStage,
  pilotBudgetCny?: number | null,
  adminNote?: string | null,
): Promise<{
  ok: boolean;
  updatedCount: number;
  error?: "invalid_project_id" | "invalid_stage" | "project_not_found" | "kv_unavailable";
}> {
  const check = validateStrictProjectId(projectId);
  if (!check.ok) return { ok: false, updatedCount: 0, error: "invalid_project_id" };
  const pid = check.projectId;
  if (!VALID_PROCUREMENT_STAGES.has(stage)) return { ok: false, updatedCount: 0, error: "invalid_stage" };

  const state = await loadKvState(env);
  if (!(await checkProjectExists(env, pid, state))) {
    return { ok: false, updatedCount: 0, error: "project_not_found" };
  }

  const projDecs = state.decisions[pid] || {};
  const nowIso = new Date().toISOString();
  let count = 0;

  for (const rawDom of domains) {
    const dom = normalizeOverrideDomain(rawDom);
    if (!dom) continue;
    const prev = projDecs[dom];
    projDecs[dom] = {
      ...prev,
      domain: dom,
      stage,
      pilotBudgetCny: pilotBudgetCny !== undefined ? pilotBudgetCny : prev?.pilotBudgetCny ?? null,
      adminNote: adminNote ? adminNote : prev?.adminNote ?? null,
      updatedBy: "admin@agentied.work",
      updatedAt: nowIso,
    };
    count += 1;
  }

  state.decisions[pid] = projDecs;
  const saved = await saveKvState(env, state);
  return saved
    ? { ok: true, updatedCount: count }
    : { ok: false, updatedCount: 0, error: "kv_unavailable" };
}

export async function deleteProcurementDecision(
  env: Env,
  projectId: string,
  rawDomain: string,
): Promise<{
  ok: boolean;
  removed: boolean;
  error?: "invalid_project_id" | "invalid_domain" | "project_not_found" | "kv_unavailable";
}> {
  const check = validateStrictProjectId(projectId);
  if (!check.ok) return { ok: false, removed: false, error: "invalid_project_id" };
  const pid = check.projectId;
  const dom = normalizeOverrideDomain(rawDomain);
  if (!dom) return { ok: false, removed: false, error: "invalid_domain" };

  const state = await loadKvState(env);
  if (!(await checkProjectExists(env, pid, state))) {
    return { ok: false, removed: false, error: "project_not_found" };
  }

  const projDecs = state.decisions[pid];
  if (!projDecs || !projDecs[dom]) return { ok: true, removed: false };

  delete projDecs[dom];
  const saved = await saveKvState(env, state);
  return saved ? { ok: true, removed: true } : { ok: false, removed: false, error: "kv_unavailable" };
}
