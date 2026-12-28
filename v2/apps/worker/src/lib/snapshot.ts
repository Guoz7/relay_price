import {
  FEATURE_FLAGS,
  OFFICIAL_PLAN_CNY,
  classifyPriceZone,
  extractChannelTagsFromText,
  getSelfOperatedProfile,
  monthlyEstimateCny,
  savingsPct,
  calcOfficialMonthlyCny,
  calcSavingsVsOfficialPct,
  type ChannelTagId,
  type EvidenceGrade,
  type MarketIntelSignals,
  type ModelGroupOffer,
  type ModelTrafficMetrics,
  ModelTrafficMetricsSchema,
  type PartnerTier,
  type PriceZone,
  type SevenGatePassport,
  type StationCapabilityFingerprint,
  type StationDossier,
  type StationDossierExtra,
  type StationOwnerCluster,
  type StationPolicyFlags,
  type StationTimeOfDayStability,
  type VerifReportItem,
} from "@relay/shared";
import type { Env } from "../env.js";
import { encodeSiteToken, maskDomain } from "./shield.js";
import {
  buildPublicShieldMeta,
  computeModelFloor,
  evaluateQuoteShield,
  getGlobalShieldedDomains,
  isDomainInShieldSet,
  isDomainInWatchSet,
  type PriceShieldPolicy,
  type ShieldRequestContext,
} from "./price-shield.js";
import { loadPartnerRegistry, lookupPartnerInMap, type PartnerEntry } from "./partners.js";
import { scoreModelMatch } from "./model-search.js";
import { computeValueScore, countHeartbeatSamples } from "./value.js";
import {
  buildCurationSummary,
  buildRowTruthExtras,
  buildStationDossier,
  classifyGuardedPriceZone,
  countChannelTags,
  evaluateModelProbeEvidence,
  evaluateRateEvidence,
  evaluateRowCuration,
  evaluateStationPassport,
  findGroupDescInSummary,
  hasAnyChannelFilter,
  hasAnyVetoFilter,
  loadEvidenceModel,
  loadEvidenceStations,
  lookupDomainVerifications,
  lookupEvidenceModel,
  lookupEvidenceStation,
  matchesChannelFilters,
  matchesCurationTierFilter,
  matchesVetoFilters,
  normalizeCurationTierParam,
  parseChannelFilters,
  parseVetoFilters,
  pickFreshestTimestamp,
  resetCurationCacheForTests,
  resolveCorrectedTopupScale,
  resolveRowChannelTags,
  sanitizeDossierForPublic,
  scaleOptCny,
  verifTuplesToRecords,
  type EvidenceStationRecord,
  type RateEvidenceEval,
  type RowCurationResult,
} from "./curation.js";
import { dedupeAndFilterPriceChanges, type PriceChangeRow } from "../routes/signals.js";
import { clampPaidSavingsPct, dedupeMarqueeStations, dedupeRecentDeals } from "../routes/market.js";
import {
  buildMarketRowTrustLayer,
  isWholesaleTrap,
  loadMarketTrustMap,
  loadPublicTelemetrySnapshot,
  resolvePublicTelemetryForModel,
  type EnterpriseDeliveryRecord,
  type MarketRowTrustLayer,
} from "./procurement-store.js";

const INTERNAL_ORIGIN = "https://internal.local";

const LANE_NAMES = ["standard", "caveat", "welfare"] as const;
const KIND_NAMES = ["token", "call"] as const;

const FAMILY_LABELS: Record<string, string> = {
  all: "全部品牌",
  claude: "Anthropic",
  deepseek: "DeepSeek",
  gpt: "OpenAI",
  gemini: "Google Gemini",
  qwen: "Alibaba Qwen",
  grok: "xAI",
  glm: "Zhipu GLM",
  minimax: "MiniMax",
  kimi: "Kimi",
};

const GENERIC_BRAND_NAMES = new Set([
  "new api",
  "one api",
  "new-api",
  "one-api",
  "api",
  "ai",
  "sub2api",
  "none",
  "null",
  "unknown",
  "default",
]);

export interface SnapAdSlot {
  id: number;
  placement: string;
  badge: string;
  title: string;
  subtitle: string;
  targetUrl: string;
  stationDomain: string | null;
  promoCode: string | null;
  ctaLabel: string;
  accent: string;
  priority: number;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
  updatedAt: string;
}

export interface SnapFlagshipModel {
  slug: string;
  canonical: string;
  displayName: string;
  family: string;
  stationCount: number;
  officialInCny: number | null;
  officialOutCny: number | null;
  officialCacheCny: number | null;
  medianMonthlyCny: number | null;
}

export type SnapChangeTuple = [
  number,
  string,
  string,
  string,
  string,
  string,
  number | null,
  number | null,
  number | null,
  string,
];

export type SnapVerifTuple = [
  string,
  string,
  string,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  string,
  string | null,
  string | null,
  string,
];

export interface CoreSnapshot {
  schema: number;
  dataVersion: string;
  updatedAt: string;
  corpus: {
    totalIndexed: number;
    activeGateways: number;
    pricedStations: number;
    gatewayOnly?: number;
    gatewayWithGroups?: number;
    closedStations?: number;
    totalModels: number;
    verifiedStations: number;
    flaggedStations: number;
    freeStations: number;
    anomalyQuotes?: number;
  };
  flagships: SnapFlagshipModel[];
  families: Array<{ id: string; count: number }>;
  adSlots: SnapAdSlot[];
  changes: SnapChangeTuple[];
  verifications: Record<string, SnapVerifTuple[]>;
}

export interface SnapStation {
  idx: number;
  domain: string;
  domainLower: string;
  name: string;
  nameLower: string;
  grade: string;
  score: number;
  stage: number;
  status: string;
  isFlagged: boolean;
  hasFree: boolean;
  hasWebChat: boolean;
  hasCaveatGroups: boolean;
  hasAnthropic: boolean;
  flagReason: string | null;
  uptime30d: number | null;
  medianMs: number | null;
  p90Ms: number | null;
  hbStrip: string;
  trafficRank: number | null;
  domainAgeDays: number | null;
  stabilityScore: number;
  offPct: number | null;
  cheaperPct: number | null;
  topupPrice: number | null;
  verifLevel: string;
  verifTps: number | null;
  verifTtftMs: number | null;
  verifCacheRate: number | null;
  modelCount: number;
  groupCount: number;
  cacheCoverage: number | null;
  claudeMon: number | null;
  claudeIn: number | null;
  claudeOut: number | null;
  gptMon: number | null;
  gptIn: number | null;
  gptOut: number | null;
  dsMon: number | null;
  dsIn: number | null;
  dsOut: number | null;
  dimsCompact: string;
  fetchedAt: string;
  updatedAt: string;
  brandCluster: string | null;
  brandKey: string;
  reviewCount: number;
  reviewAvg: number | null;
  serverAddress: string | null;
  topupNote: string | null;
}

export interface StationsSnapshot {
  list: SnapStation[];
  byDomain: Map<string, SnapStation>;
}

export interface SnapModel {
  slug: string;
  canonical: string;
  canonicalLower: string;
  displayName: string;
  displayNameLower: string;
  family: string;
  isFlagship: number;
  officialInCny: number | null;
  officialOutCny: number | null;
  officialCacheCny: number | null;
  stationCount: number;
  medianMonthlyCny: number | null;
  cheapestMonthlyCny: number | null;
  cheapestDomain: string | null;
  recommendedDomain: string | null;
}

export interface ModelsSnapshot {
  list: SnapModel[];
  bySlug: Map<string, SnapModel>;
  byCanonical: Map<string, SnapModel>;
}

export type SnapQuoteTuple = [
  number,
  string,
  number,
  number,
  number,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number,
];

export interface MarketQuotesSnapshot {
  slug: string;
  rows: SnapQuoteTuple[];
}

export type SiteQuoteTuple = [
  number,
  string,
  number,
  number,
  number,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number,
];

export interface SiteQuotesShardSnapshot {
  schema: number;
  shard: string;
  byDomain: Record<string, SiteQuoteTuple[]>;
}

export interface CharityFreeProof {
  freeModels: string[];
  freeGroups: string[];
}

export interface CharityProofSnapshot {
  schema: number;
  updatedAt: string;
  byDomain: Map<string, CharityFreeProof>;
}

export interface LiveBenchGroupRep {
  prefR: number;
  prefG: string;
  minR: number;
  maxR: number;
}

export type LiveBenchParrotRound = [
  string,
  string,
  string,
  number,
  string,
  number | null,
  number | null,
];

export interface LiveBenchParrotFamily {
  pass: number;
  tot: number;
  slots: string;
  model: string;
  rounds: LiveBenchParrotRound[];
}

export interface LiveBenchProbeMetrics {
  n7d: number;
  sr7d: number;
  bars: string;
  ttftLast: number | null;
  ttftAvg: number | null;
  tps: number | null;
  hhmm: string;
  lastAt: string;
  cacheGpt: number | null;
  cacheClaude: number | null;
  cacheDs?: number | null;
  pGpt?: LiveBenchParrotFamily | null;
  pClaude?: LiveBenchParrotFamily | null;
  pDs?: LiveBenchParrotFamily | null;
}

export interface LiveBenchStationRecord {
  sys?: string;
  gpt?: LiveBenchGroupRep;
  claude?: LiveBenchGroupRep;
  ds?: LiveBenchGroupRep;
  lowR?: number;
  fxTxt?: string;
  ent?: string;
  inv?: boolean;
  probe?: LiveBenchProbeMetrics;
}

export interface LiveBenchSnapshot {
  schema: number;
  generatedAt: string;
  probedCount: number;
  byDomain: Map<string, LiveBenchStationRecord>;
}

export type CharityCategory =
  | "all"
  | "full_charity"
  | "model_free"
  | "signup_bonus"
  | "low_price_deal"
  | "checkin";

export type CharityTierTag = Exclude<CharityCategory, "all">;

export type CharityFreeFamily = "all" | "claude" | "gpt" | "deepseek" | "gemini" | "grok";
export type CharityFreeFamilyKey = Exclude<CharityFreeFamily, "all">;

export interface CharityFreeFamilyCounts {
  all: number;
  claude: number;
  gpt: number;
  deepseek: number;
  gemini: number;
  grok: number;
}

const CHARITY_TINY_FREE_MODEL_RE =
  /(?:glm-4(?:\.\d)?v?-flash|qwen.*-(?:0\.5|1\.5|3|4|7|8)b|gemma|llama-3\.[12]-[138]b|nemotron|(?<![a-z])(?:mini|lite|nano|embedding|bge|rerank)(?![a-z]))/i;

const CHARITY_FLAGSHIP_FREE_MODEL_RE =
  /(?:claude-(?:opus|sonnet|haiku)|claude|gpt-6|gpt-5(?!-mini|-nano)|gpt-4o(?!-mini)|deepseek-v4|deepseek-v3|deepseek-r1(?!-distill)|deepseek-chat|deepseek-reasoner|deepseek-flash|gemini-(?:4|3\.[5-9]|2\.5)|grok-(?:4|3)|glm-5|kimi-k3|minimax-m3)/i;

export function isTinyOfficialFreeModel(slug: string): boolean {
  return CHARITY_TINY_FREE_MODEL_RE.test(slug);
}

export function isFlagshipFreeModel(slug: string): boolean {
  return CHARITY_FLAGSHIP_FREE_MODEL_RE.test(slug) && !CHARITY_TINY_FREE_MODEL_RE.test(slug);
}

export function detectFreeModelFamilies(freeModels: ReadonlyArray<string>): CharityFreeFamilyKey[] {
  const out = new Set<CharityFreeFamilyKey>();
  for (const raw of freeModels) {
    const s = raw.toLowerCase();
    if (CHARITY_TINY_FREE_MODEL_RE.test(s)) continue;
    if (s.includes("claude")) out.add("claude");
    if (/gpt-6|gpt-5(?!-mini|-nano)|gpt-4o(?!-mini)/.test(s)) out.add("gpt");
    if (/deepseek-(?:v4|v3|r1(?!-distill)|chat|reasoner|flash)/.test(s) || s.includes("deepseek/")) out.add("deepseek");
    if (/gemini-(?:4|3\.[5-9]|2\.5)/.test(s)) out.add("gemini");
    if (/grok-(?:4|3)/.test(s)) out.add("grok");
  }
  return Array.from(out);
}

export function parseCharityFreeFamily(raw: string | undefined): CharityFreeFamily {
  const s = (raw || "").trim().toLowerCase();
  if (s === "claude" || s === "gpt" || s === "deepseek" || s === "gemini" || s === "grok") {
    return s;
  }
  return "all";
}

export function summarizeCharityFreeFamilyCounts(
  evals: ReadonlyArray<CharityEligibilityResult | null | undefined>,
): CharityFreeFamilyCounts {
  const counts: CharityFreeFamilyCounts = {
    all: 0,
    claude: 0,
    gpt: 0,
    deepseek: 0,
    gemini: 0,
    grok: 0,
  };
  for (const ev of evals) {
    if (!ev || !ev.isDefaultCharity) continue;
    counts.all++;
    for (const fam of ev.freeFamilies) {
      counts[fam]++;
    }
  }
  return counts;
}

export interface CharityCategoryCounts {
  all: number;
  full_charity: number;
  model_free: number;
  signup_bonus: number;
  low_price_deal: number;
  checkin: number;
}

export interface CharityPricingSnapshot {
  dsIn?: number | null;
  claudeIn?: number | null;
  gptIn?: number | null;
  offPct?: number | null;
}

export interface CharityEligibilityResult {
  eligible: boolean;
  charityPriority: 0 | 1 | 2 | 3 | 4;
  hasObservedBonus: boolean;
  hasDeclaredBonus: boolean;
  hasFreeModels: boolean;
  hasFreeGroups: boolean;
  hasFlagshipFreeModels: boolean;
  nonTinyFreeModelCount: number;
  freeFamilies: CharityFreeFamilyKey[];
  hasCheckin: boolean;
  isDefaultCharity: boolean;
  categories: {
    full_charity: boolean;
    model_free: boolean;
    signup_bonus: boolean;
    low_price_deal: boolean;
    checkin: boolean;
  };
  primaryCategory: CharityTierTag | null;
}

export function parseCharityCategory(raw: string | undefined): CharityCategory {
  const s = (raw || "").trim().toLowerCase();
  if (
    s === "full_charity" ||
    s === "model_free" ||
    s === "signup_bonus" ||
    s === "low_price_deal" ||
    s === "checkin"
  ) {
    return s;
  }
  return "all";
}

export function resolveEffectiveCharityCategory(
  rawFreeCategory: string | undefined,
  onlyCheckin: boolean,
): CharityCategory {
  const parsed = parseCharityCategory(rawFreeCategory);
  if (parsed === "all" && onlyCheckin) return "checkin";
  return parsed;
}

export function summarizeCharityCategoryCounts(
  evals: ReadonlyArray<CharityEligibilityResult | null | undefined>,
): CharityCategoryCounts {
  const counts: CharityCategoryCounts = {
    all: 0,
    full_charity: 0,
    model_free: 0,
    signup_bonus: 0,
    low_price_deal: 0,
    checkin: 0,
  };
  for (const ev of evals) {
    if (!ev) continue;
    if (ev.isDefaultCharity) counts.all++;
    if (ev.categories.full_charity) counts.full_charity++;
    if (ev.categories.model_free) counts.model_free++;
    if (ev.categories.signup_bonus) counts.signup_bonus++;
    if (ev.categories.low_price_deal) counts.low_price_deal++;
    if (ev.categories.checkin) counts.checkin++;
  }
  return counts;
}

export function listCharityCategories(ev: CharityEligibilityResult | null | undefined): CharityTierTag[] {
  if (!ev) return [];
  const out: CharityTierTag[] = [];
  if (ev.categories.full_charity) out.push("full_charity");
  if (ev.categories.model_free) out.push("model_free");
  if (ev.categories.signup_bonus) out.push("signup_bonus");
  if (ev.categories.low_price_deal) out.push("low_price_deal");
  if (ev.categories.checkin) out.push("checkin");
  return out;
}

const UTF8_ENCODER = new TextEncoder();
const SITE_QUOTES_SHARD_COUNT = 32;
export const MAX_SITE_QUOTE_SHARDS = 6;

export function fnv1a32(input: string): number {
  const bytes = UTF8_ENCODER.encode(input);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h = Math.imul(h ^ bytes[i]!, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function siteQuotesShardName(domain: string): string {
  const dom = domain.trim().toLowerCase();
  const idx = fnv1a32(dom) & (SITE_QUOTES_SHARD_COUNT - 1);
  return `site-quotes-${idx.toString(16).padStart(2, "0")}.json`;
}

// Per-isolate singleton cache (only populated when env.ASSETS returns 200 OK).
let cachedCore: CoreSnapshot | null = null;
let cachedStations: StationsSnapshot | null = null;
let cachedModels: ModelsSnapshot | null = null;
export interface RawStationDossierExtra extends StationDossierExtra {
  policy?: StationPolicyFlags | null;
  ownerCluster?: StationOwnerCluster | null;
  timeOfDay?: StationTimeOfDayStability | null;
  capability?: StationCapabilityFingerprint | null;
}

const cachedMarkets = new Map<string, MarketQuotesSnapshot>();
const cachedSiteQuoteShards = new Map<string, SiteQuotesShardSnapshot>();
let cachedCharityProof: CharityProofSnapshot | null = null;
let cachedLiveBench: LiveBenchSnapshot | null = null;
let cachedAssetsRef: Fetcher | null = null;
let cachedModelTraffic: { loadedAt: number; bySlug: Record<string, ModelTrafficMetrics> } | null = null;
let cachedStationDossierExtra: { loadedAt: number; byDomain: Record<string, RawStationDossierExtra> } | null = null;

function ensureAssetsContext(env: Env): Fetcher | null {
  if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") return null;
  // In vitest, different test cases can pass different mock ASSETS instances.
  if (cachedAssetsRef && cachedAssetsRef !== env.ASSETS) {
    cachedCore = null;
    cachedStations = null;
    cachedModels = null;
    cachedMarkets.clear();
    cachedSiteQuoteShards.clear();
    cachedCharityProof = null;
    cachedLiveBench = null;
    cachedModelTraffic = null;
    cachedStationDossierExtra = null;
  }
  cachedAssetsRef = env.ASSETS;
  return env.ASSETS;
}

export function resetSnapshotCacheForTests(): void {
  cachedCore = null;
  cachedStations = null;
  cachedModels = null;
  cachedMarkets.clear();
  cachedSiteQuoteShards.clear();
  cachedCharityProof = null;
  cachedLiveBench = null;
  cachedAssetsRef = null;
  cachedModelTraffic = null;
  cachedStationDossierExtra = null;
  resetCurationCacheForTests();
}

/**
 * Loads `live-bench.json` (representative GPT/Claude group multipliers + real multi-round streaming TTFT/TPS,
 * 2-turn prefix cache hit rates, and 12-round Parrot/Fingerprint test receipts).
 * Gracefully returns an empty map when absent (e.g. minimal unit test fixtures).
 */
export async function loadLiveBenchSnapshot(env: Env): Promise<LiveBenchSnapshot> {
  const assets = ensureAssetsContext(env);
  if (!assets) return { schema: 1, generatedAt: "", probedCount: 0, byDomain: new Map() };
  if (cachedLiveBench) return cachedLiveBench;
  const parsed = await fetchInternalJson<{
    schema?: number;
    generatedAt?: string;
    probedCount?: number;
    byDomain?: Record<string, LiveBenchStationRecord>;
  }>(env, "live-bench.json");
  const byDomain = new Map<string, LiveBenchStationRecord>();
  if (parsed?.byDomain && typeof parsed.byDomain === "object" && !Array.isArray(parsed.byDomain)) {
    let probedCnt = 0;
    for (const [rawDom, rec] of Object.entries(parsed.byDomain)) {
      if (!rec || typeof rec !== "object") continue;
      const dom = rawDom.trim().toLowerCase();
      if (!dom) continue;
      if (rec.probe && typeof rec.probe.n7d === "number" && rec.probe.n7d > 0) probedCnt++;
      byDomain.set(dom, rec);
    }
    const snap: LiveBenchSnapshot = {
      schema: typeof parsed.schema === "number" ? parsed.schema : 1,
      generatedAt: typeof parsed.generatedAt === "string" ? parsed.generatedAt : "",
      probedCount: typeof parsed.probedCount === "number" ? parsed.probedCount : probedCnt,
      byDomain,
    };
    if (cachedAssetsRef === assets) cachedLiveBench = snap;
    return snap;
  }
  const emptySnap: LiveBenchSnapshot = { schema: 1, generatedAt: "", probedCount: 0, byDomain };
  if (cachedAssetsRef === assets) cachedLiveBench = emptySnap;
  return emptySnap;
}

/**
 * Loads `charity-proof.json` (verified explicit $0 token chat LLMs & ratio===0 charity groups per domain).
 * Gracefully returns an empty map if absent (e.g. legacy snapshots or minimal test fixtures).
 */
export async function loadCharityProofSnapshot(env: Env): Promise<CharityProofSnapshot> {
  const assets = ensureAssetsContext(env);
  if (!assets) return { schema: 1, updatedAt: "", byDomain: new Map() };
  if (cachedCharityProof) return cachedCharityProof;
  const parsed = await fetchInternalJson<{
    schema?: number;
    updatedAt?: string;
    byDomain?: Record<string, [unknown, unknown]>;
  }>(env, "charity-proof.json");
  const byDomain = new Map<string, CharityFreeProof>();
  if (parsed?.byDomain && typeof parsed.byDomain === "object" && !Array.isArray(parsed.byDomain)) {
    for (const [rawDom, tup] of Object.entries(parsed.byDomain)) {
      if (!Array.isArray(tup)) continue;
      const dom = rawDom.trim().toLowerCase();
      if (!dom) continue;
      const freeModels = Array.isArray(tup[0])
        ? tup[0].filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 6)
        : [];
      const freeGroups = Array.isArray(tup[1])
        ? tup[1].filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 3)
        : [];
      if (freeModels.length > 0 || freeGroups.length > 0) {
        byDomain.set(dom, { freeModels, freeGroups });
      }
    }
    const snap: CharityProofSnapshot = {
      schema: typeof parsed.schema === "number" ? parsed.schema : 1,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      byDomain,
    };
    if (cachedAssetsRef === assets) cachedCharityProof = snap;
    return snap;
  }
  const emptySnap: CharityProofSnapshot = { schema: 1, updatedAt: "", byDomain };
  if (cachedAssetsRef === assets) cachedCharityProof = emptySnap;
  return emptySnap;
}

/**
 * Strict `/free` (公益站) admission, tier classification & priority evaluator shared by snapshot and D1 paths.
 *
 * - Hard-rejects closed registration (`registrationEnabled === false`) and self-use stations (`selfUseMode === true`).
 * - Default `/free` (`freeCategory === "all"` & `!onlyCheckin`) ONLY admits stations with verifiable free quota or explicit $0 chat models/groups.
 * - `freeCategory === "checkin"` (or legacy `onlyCheckin === true`) admits open non-self-use stations with `checkinEnabled === true`.
 * - `freeCategory === "full_charity" | "model_free" | "signup_bonus" | "low_price_deal"` admits stations matching that deterministic tier.
 */
export function evaluateCharityEligibility(
  dossier: StationDossier | null | undefined,
  evSt: EvidenceStationRecord | null | undefined,
  charityProof: CharityFreeProof | null | undefined,
  onlyCheckin: boolean,
  pricing?: CharityPricingSnapshot | null,
  freeCategory?: CharityCategory,
): CharityEligibilityResult {
  const regEnabled = dossier?.registrationEnabled ?? evSt?.registrationEnabled ?? null;
  const selfUse =
    dossier?.selfUseMode === true ||
    (typeof evSt?.featureFlags === "number" && (evSt.featureFlags & FEATURE_FLAGS.selfUseMode) !== 0);
  if (regEnabled === false || selfUse) {
    return {
      eligible: false,
      charityPriority: 4,
      hasObservedBonus: false,
      hasDeclaredBonus: false,
      hasFreeModels: false,
      hasFreeGroups: false,
      hasFlagshipFreeModels: false,
      nonTinyFreeModelCount: 0,
      freeFamilies: [],
      hasCheckin: false,
      isDefaultCharity: false,
      categories: {
        full_charity: false,
        model_free: false,
        signup_bonus: false,
        low_price_deal: false,
        checkin: false,
      },
      primaryCategory: null,
    };
  }

  const bonus = dossier?.signupBonus ?? evSt?.signupBonus ?? null;
  const observedUsd = bonus?.observedUsd ?? 0;
  const hasObservedBonus = observedUsd > 0;
  const hasDeclaredBonus = (bonus?.declaredUsd ?? 0) > 0;
  const freeModels = charityProof?.freeModels ?? [];
  const freeModelCount = freeModels.length;
  const freeGroupCount = charityProof?.freeGroups?.length ?? 0;
  const hasFreeModels = freeModelCount > 0;
  const hasFreeGroups = freeGroupCount > 0;
  const nonTinyFreeModelCount = freeModels.filter((m) => !isTinyOfficialFreeModel(m)).length;
  const hasFlagshipFreeModels = freeModels.some((m) => isFlagshipFreeModel(m));
  const freeFamilies = detectFreeModelFamilies(freeModels);
  const hasCheckin =
    dossier?.checkinEnabled === true ||
    dossier?.signupBonus?.checkinEnabled === true ||
    (typeof evSt?.featureFlags === "number" && (evSt.featureFlags & FEATURE_FLAGS.checkinEnabled) !== 0);
  const minTopupCny = dossier?.minTopupCny ?? evSt?.minTopupCny ?? null;

  const isDefaultCharity = hasObservedBonus || hasDeclaredBonus || hasFreeModels || hasFreeGroups;

  const fullCharity =
    hasFreeGroups || (nonTinyFreeModelCount >= 3 && (minTopupCny == null || minTopupCny === 0));
  const modelFree = hasFreeModels;
  const signupBonus = hasObservedBonus || hasDeclaredBonus;
  const dsIn = pricing?.dsIn ?? null;
  const claudeIn = pricing?.claudeIn ?? null;
  const gptIn = pricing?.gptIn ?? null;
  const offPct = pricing?.offPct ?? null;
  const hasUltraLowPricing =
    (dsIn != null && Number.isFinite(dsIn) && dsIn <= 0.5) ||
    (claudeIn != null && Number.isFinite(claudeIn) && claudeIn <= 6) ||
    (gptIn != null && Number.isFinite(gptIn) && gptIn <= 4) ||
    (offPct != null && Number.isFinite(offPct) && offPct >= 75) ||
    (minTopupCny != null && Number.isFinite(minTopupCny) && minTopupCny > 0 && minTopupCny <= 1);
  const lowPriceDeal = (isDefaultCharity || hasCheckin) && hasUltraLowPricing;

  const categories = {
    full_charity: fullCharity,
    model_free: modelFree,
    signup_bonus: signupBonus,
    low_price_deal: lowPriceDeal,
    checkin: hasCheckin,
  };

  let primaryCategory: CharityTierTag | null = null;
  if (fullCharity) {
    primaryCategory = "full_charity";
  } else if (modelFree) {
    primaryCategory = "model_free";
  } else if (signupBonus) {
    primaryCategory = "signup_bonus";
  } else if (lowPriceDeal) {
    primaryCategory = "low_price_deal";
  } else if (hasCheckin) {
    primaryCategory = "checkin";
  }

  const effectiveCategory: CharityCategory =
    freeCategory && freeCategory !== "all" ? freeCategory : onlyCheckin ? "checkin" : "all";

  let eligible: boolean;
  switch (effectiveCategory) {
    case "full_charity":
      eligible = fullCharity;
      break;
    case "model_free":
      eligible = modelFree;
      break;
    case "signup_bonus":
      eligible = signupBonus;
      break;
    case "low_price_deal":
      eligible = lowPriceDeal;
      break;
    case "checkin":
      eligible = hasCheckin;
      break;
    default:
      eligible = isDefaultCharity;
      break;
  }

  // Priority ladder puts real flagship $0 models & usable 0-ratio charity groups ABOVE small commercial trial credits or official-free tiny models.
  let charityPriority: 0 | 1 | 2 | 3 | 4 = 4;
  if (hasFlagshipFreeModels && (hasFreeGroups || hasObservedBonus)) {
    charityPriority = 0;
  } else if (hasFlagshipFreeModels || hasFreeGroups || (nonTinyFreeModelCount > 0 && hasObservedBonus)) {
    charityPriority = 1;
  } else if (nonTinyFreeModelCount > 0 || (hasObservedBonus && observedUsd >= 1)) {
    charityPriority = 2;
  } else if (hasFreeModels || hasObservedBonus || hasDeclaredBonus) {
    charityPriority = 3;
  }

  return {
    eligible,
    charityPriority,
    hasObservedBonus,
    hasDeclaredBonus,
    hasFreeModels,
    hasFreeGroups,
    hasFlagshipFreeModels,
    nonTinyFreeModelCount,
    freeFamilies,
    hasCheckin,
    isDefaultCharity,
    categories,
    primaryCategory,
  };
}

/** Load CI-persisted model traffic metrics with a short per-isolate cache. */
export async function loadModelTrafficSnapshot(env: Env): Promise<Record<string, ModelTrafficMetrics>> {
  const assets = ensureAssetsContext(env);
  if (!assets) return {};
  if (cachedModelTraffic && Date.now() - cachedModelTraffic.loadedAt < 60_000) return cachedModelTraffic.bySlug;
  const parsed = await fetchInternalJson<{ bySlug?: Record<string, ModelTrafficMetrics> }>(env, "model-traffic.json");
  const bySlug = parsed?.bySlug && typeof parsed.bySlug === "object" && !Array.isArray(parsed.bySlug)
    ? parsed.bySlug : {};
  if (cachedAssetsRef === assets) cachedModelTraffic = { loadedAt: Date.now(), bySlug };
  return bySlug;
}

/** Load sidecar station dossier extra snapshot with a 60s per-isolate TTL cache. */
export async function loadStationDossierExtraSnapshot(env: Env): Promise<Record<string, RawStationDossierExtra>> {
  const assets = ensureAssetsContext(env);
  if (!assets) return {};
  if (cachedStationDossierExtra && Date.now() - cachedStationDossierExtra.loadedAt < 60_000) {
    return cachedStationDossierExtra.byDomain;
  }
  const parsed = await fetchInternalJson<{ byDomain?: Record<string, RawStationDossierExtra> }>(
    env,
    "station-dossier-extra.json",
  );
  const byDomain =
    parsed?.byDomain && typeof parsed.byDomain === "object" && !Array.isArray(parsed.byDomain)
      ? parsed.byDomain
      : {};
  if (cachedAssetsRef === assets) {
    cachedStationDossierExtra = { loadedAt: Date.now(), byDomain };
  }
  return byDomain;
}

function safePublicHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 240) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!u.hostname || !u.hostname.includes(".")) return null;
    return s;
  } catch {
    return null;
  }
}

function sanitizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length > 0) out.push(trimmed);
  }
  return out;
}

function sanitizeRatePct(v: unknown): number | null | undefined {
  if (v === null) return null;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100) return v;
  return undefined;
}

function sanitizeNonNegInt(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return Math.round(v);
  return undefined;
}

function sanitizeNullableNonNegInt(v: unknown): number | null | undefined {
  if (v === null) return null;
  return sanitizeNonNegInt(v);
}

function sanitizeNullableBool(v: unknown): boolean | null | undefined {
  if (v === null) return null;
  if (typeof v === "boolean") return v;
  return undefined;
}

function sanitizeNullableNonNegNum(v: unknown): number | null | undefined {
  if (v === null) return null;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  return undefined;
}

function sanitizeNullableTrimmedStr(v: unknown, maxLen = 120): string | null | undefined {
  if (v === null) return null;
  if (typeof v === "string") {
    const trimmed = v.trim();
    return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
  }
  return undefined;
}

function sanitizeStationPolicy(raw: unknown, revealed: boolean): StationPolicyFlags | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const p = raw as Record<string, unknown>;
  const redlines = sanitizeStringList(p.redlines);
  const perks = sanitizeStringList(p.perks);
  const excerptRaw = revealed && typeof p.excerpt === "string" ? p.excerpt.trim().slice(0, 180) : "";

  const out: StationPolicyFlags = {};
  if (redlines.length > 0) out.redlines = redlines;
  if (perks.length > 0) out.perks = perks;
  if (revealed && excerptRaw.length > 0) out.excerpt = excerptRaw;
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeStationOwnerCluster(raw: unknown, revealed: boolean): StationOwnerCluster | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const oc = raw as Record<string, unknown>;
  const clusterId = typeof oc.clusterId === "string" ? oc.clusterId.trim() : "";
  const size = typeof oc.size === "number" && Number.isInteger(oc.size) && oc.size >= 2 ? oc.size : null;
  if (!clusterId || size === null) return undefined;

  const signals = sanitizeStringList(oc.signals);
  const out: StationOwnerCluster = { clusterId, size };
  if (signals.length > 0) out.signals = signals;
  if (revealed) {
    const siblings = sanitizeStringList(oc.siblings);
    if (siblings.length > 0) out.siblings = siblings;
  }
  return out;
}

function sanitizeStationTimeOfDay(raw: unknown): StationTimeOfDayStability | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const t = raw as Record<string, unknown>;
  const out: StationTimeOfDayStability = {};

  const peakRate = sanitizeRatePct(t.peakRate);
  if (peakRate !== undefined) out.peakRate = peakRate;
  const peakSamples = sanitizeNonNegInt(t.peakSamples);
  if (peakSamples !== undefined) out.peakSamples = peakSamples;
  const peakMedianMs = sanitizeNullableNonNegInt(t.peakMedianMs);
  if (peakMedianMs !== undefined) out.peakMedianMs = peakMedianMs;

  const dayRate = sanitizeRatePct(t.dayRate);
  if (dayRate !== undefined) out.dayRate = dayRate;
  const daySamples = sanitizeNonNegInt(t.daySamples);
  if (daySamples !== undefined) out.daySamples = daySamples;

  const offpeakRate = sanitizeRatePct(t.offpeakRate);
  if (offpeakRate !== undefined) out.offpeakRate = offpeakRate;
  const offpeakSamples = sanitizeNonNegInt(t.offpeakSamples);
  if (offpeakSamples !== undefined) out.offpeakSamples = offpeakSamples;

  const priceHikes90d = sanitizeNonNegInt(t.priceHikes90d);
  if (priceHikes90d !== undefined) out.priceHikes90d = priceHikes90d;
  const priceDrops90d = sanitizeNonNegInt(t.priceDrops90d);
  if (priceDrops90d !== undefined) out.priceDrops90d = priceDrops90d;
  const modelsRemoved90d = sanitizeNonNegInt(t.modelsRemoved90d);
  if (modelsRemoved90d !== undefined) out.modelsRemoved90d = modelsRemoved90d;

  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeStationCapability(raw: unknown): StationCapabilityFingerprint | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const cap = raw as Record<string, unknown>;
  const probedAt = typeof cap.probedAt === "string" ? cap.probedAt.trim() : "";
  const model = typeof cap.model === "string" ? cap.model.trim() : "";
  if (!probedAt || !model) return undefined;

  const out: StationCapabilityFingerprint = { probedAt, model };
  const modelMatch = sanitizeNullableBool(cap.modelMatch);
  if (modelMatch !== undefined) out.modelMatch = modelMatch;
  const toolCallOk = sanitizeNullableBool(cap.toolCallOk);
  if (toolCallOk !== undefined) out.toolCallOk = toolCallOk;
  const promptCacheHit = sanitizeNullableBool(cap.promptCacheHit);
  if (promptCacheHit !== undefined) out.promptCacheHit = promptCacheHit;
  const thinkingOk = sanitizeNullableBool(cap.thinkingOk);
  if (thinkingOk !== undefined) out.thinkingOk = thinkingOk;
  const billingConsistent = sanitizeNullableBool(cap.billingConsistent);
  if (billingConsistent !== undefined) out.billingConsistent = billingConsistent;
  const billingRatio = sanitizeNullableNonNegNum(cap.billingRatio);
  if (billingRatio !== undefined) out.billingRatio = billingRatio;
  const errorStillCharged = sanitizeNullableBool(cap.errorStillCharged);
  if (errorStillCharged !== undefined) out.errorStillCharged = errorStillCharged;
  const concurrencyOk = sanitizeNullableBool(cap.concurrencyOk);
  if (concurrencyOk !== undefined) out.concurrencyOk = concurrencyOk;
  const rateLimited429 = sanitizeNullableBool(cap.rateLimited429);
  if (rateLimited429 !== undefined) out.rateLimited429 = rateLimited429;
  const context16kOk = sanitizeNullableBool(cap.context16kOk);
  if (context16kOk !== undefined) out.context16kOk = context16kOk;
  const imageModel = sanitizeNullableTrimmedStr(cap.imageModel, 120);
  if (imageModel !== undefined) out.imageModel = imageModel;
  const imageActualPx = sanitizeNullableTrimmedStr(cap.imageActualPx, 40);
  if (imageActualPx !== undefined) out.imageActualPx = imageActualPx;
  const imageLatencyMs = sanitizeNullableNonNegInt(cap.imageLatencyMs);
  if (imageLatencyMs !== undefined) out.imageLatencyMs = imageLatencyMs;
  const ttftMs = sanitizeNullableNonNegInt(cap.ttftMs);
  if (ttftMs !== undefined) out.ttftMs = ttftMs;
  const tps = sanitizeNullableNonNegNum(cap.tps);
  if (tps !== undefined) out.tps = tps;
  if (typeof cap.source === "string" && cap.source.trim().length > 0) {
    out.source = cap.source.trim();
  }
  return out;
}

function hasAnyCapabilityMetric(cap: StationCapabilityFingerprint): boolean {
  return (
    cap.modelMatch != null ||
    cap.toolCallOk != null ||
    cap.promptCacheHit != null ||
    cap.thinkingOk != null ||
    cap.billingConsistent != null ||
    cap.billingRatio != null ||
    cap.errorStillCharged != null ||
    cap.concurrencyOk != null ||
    cap.rateLimited429 != null ||
    cap.context16kOk != null ||
    (typeof cap.imageModel === "string" && cap.imageModel.length > 0) ||
    (typeof cap.imageActualPx === "string" && cap.imageActualPx.length > 0) ||
    cap.imageLatencyMs != null ||
    cap.ttftMs != null ||
    cap.tps != null
  );
}

export type StationCapabilityIntel = StationCapabilityFingerprint;

export interface PublicCapabilityIntel {
  probedAt?: string;
  model?: string;
  modelMatch?: boolean;
  toolCallOk?: boolean;
  promptCacheHit?: boolean;
  thinkingOk?: boolean;
  billingConsistent?: boolean;
  billingRatio?: number;
  errorStillCharged?: boolean;
  concurrencyOk?: boolean;
  rateLimited429?: boolean;
  context16kOk?: boolean;
  imageModel?: string;
  imageActualPx?: string;
  imageLatencyMs?: number;
  ttftMs?: number;
  tps?: number;
  source?: string;
}

export interface GlobalProbeHighlights {
  globalProbed: number;
  globalBillingPass: number;
  globalImagePx: number;
  globalPitfalls: number;
}

function lookupDossierExtra(
  dossierExtraMap: Record<string, RawStationDossierExtra>,
  domainLower: string,
  domain?: string,
): RawStationDossierExtra | undefined {
  if (Object.prototype.hasOwnProperty.call(dossierExtraMap, domainLower)) {
    return dossierExtraMap[domainLower];
  }
  if (domain && Object.prototype.hasOwnProperty.call(dossierExtraMap, domain)) {
    return dossierExtraMap[domain];
  }
  return undefined;
}

function hasImageActualPx(cap: StationCapabilityIntel | null | undefined): boolean {
  return Boolean(cap && typeof cap.imageActualPx === "string" && cap.imageActualPx.trim().length > 0);
}

function isCapProbed(cap: StationCapabilityIntel | null | undefined): boolean {
  if (!cap) return false;
  return (
    (typeof cap.source === "string" && cap.source.trim() === "radar_cap_probe") ||
    typeof cap.billingConsistent === "boolean" ||
    typeof cap.errorStillCharged === "boolean" ||
    typeof cap.concurrencyOk === "boolean" ||
    typeof cap.context16kOk === "boolean" ||
    hasImageActualPx(cap)
  );
}

export function isCapSevereFail(cap: StationCapabilityIntel | null | undefined): boolean {
  if (!cap) return false;
  return cap.errorStillCharged === true || cap.billingConsistent === false || cap.modelMatch === false;
}

export function isCapAnyRisk(cap: StationCapabilityIntel | null | undefined): boolean {
  if (!cap) return false;
  return (
    isCapSevereFail(cap) ||
    cap.toolCallOk === false ||
    cap.rateLimited429 === true ||
    cap.context16kOk === false
  );
}

export function isCapVerifiedPass(cap: StationCapabilityIntel | null | undefined): boolean {
  if (!cap) return false;
  return (
    !isCapAnyRisk(cap) &&
    (cap.billingConsistent === true ||
      cap.toolCallOk === true ||
      cap.concurrencyOk === true ||
      cap.context16kOk === true ||
      hasImageActualPx(cap))
  );
}

function sanitizeSafeCapStr(v: unknown, maxLen: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  if (!trimmed || /https?:\/\//i.test(trimmed)) return undefined;
  return trimmed.slice(0, maxLen);
}

export function sanitizePublicCapability(
  raw: StationCapabilityIntel | Record<string, unknown> | null | undefined,
): PublicCapabilityIntel | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const cap = raw as Record<string, unknown>;
  const out: PublicCapabilityIntel = {};

  const probedAt = sanitizeSafeCapStr(cap.probedAt, 64);
  if (probedAt !== undefined) out.probedAt = probedAt;
  const model = sanitizeSafeCapStr(cap.model, 120);
  if (model !== undefined) out.model = model;
  if (typeof cap.modelMatch === "boolean") out.modelMatch = cap.modelMatch;
  if (typeof cap.toolCallOk === "boolean") out.toolCallOk = cap.toolCallOk;
  if (typeof cap.promptCacheHit === "boolean") out.promptCacheHit = cap.promptCacheHit;
  if (typeof cap.thinkingOk === "boolean") out.thinkingOk = cap.thinkingOk;
  if (typeof cap.billingConsistent === "boolean") out.billingConsistent = cap.billingConsistent;
  if (typeof cap.billingRatio === "number" && Number.isFinite(cap.billingRatio) && cap.billingRatio >= 0) {
    out.billingRatio = cap.billingRatio;
  }
  if (typeof cap.errorStillCharged === "boolean") out.errorStillCharged = cap.errorStillCharged;
  if (typeof cap.concurrencyOk === "boolean") out.concurrencyOk = cap.concurrencyOk;
  if (typeof cap.rateLimited429 === "boolean") out.rateLimited429 = cap.rateLimited429;
  if (typeof cap.context16kOk === "boolean") out.context16kOk = cap.context16kOk;
  const imageModel = sanitizeSafeCapStr(cap.imageModel, 120);
  if (imageModel !== undefined) out.imageModel = imageModel;
  const imageActualPx = sanitizeSafeCapStr(cap.imageActualPx, 40);
  if (imageActualPx !== undefined) out.imageActualPx = imageActualPx;
  if (typeof cap.imageLatencyMs === "number" && Number.isFinite(cap.imageLatencyMs) && cap.imageLatencyMs >= 0) {
    out.imageLatencyMs = Math.round(cap.imageLatencyMs);
  }
  if (typeof cap.ttftMs === "number" && Number.isFinite(cap.ttftMs) && cap.ttftMs >= 0) {
    out.ttftMs = Math.round(cap.ttftMs);
  }
  if (typeof cap.tps === "number" && Number.isFinite(cap.tps) && cap.tps >= 0) {
    out.tps = cap.tps;
  }
  const source = sanitizeSafeCapStr(cap.source, 64);
  if (source !== undefined) out.source = source;

  return Object.keys(out).length > 0 ? out : null;
}

function capSeverityRank(cap: StationCapabilityIntel | null | undefined): number {
  if (!cap) return 99;
  if (cap.errorStillCharged === true) return 1;
  if (cap.billingConsistent === false) return 2;
  if (cap.modelMatch === false) return 3;
  if (cap.toolCallOk === false) return 4;
  if (cap.rateLimited429 === true) return 5;
  if (cap.context16kOk === false) return 6;
  return 99;
}

function capProofRichness(cap: StationCapabilityIntel | null | undefined): number {
  if (!cap) return 0;
  let score = 0;
  if (cap.billingConsistent === true) score += 2;
  if (hasImageActualPx(cap)) score += 2;
  if (cap.toolCallOk === true) score += 1;
  if (cap.promptCacheHit === true) score += 1;
  if (cap.concurrencyOk === true) score += 1;
  if (cap.context16kOk === true) score += 1;
  if (cap.thinkingOk === true) score += 1;
  return score;
}

export function computeGlobalProbeHighlights(
  stations: StationsSnapshot | null,
  dossierExtraMap: Record<string, RawStationDossierExtra>,
  shieldCtx?: ShieldRequestContext,
  globalShield?: { domains: Set<string>; reasons: Map<string, string> },
): GlobalProbeHighlights {
  let globalProbed = 0;
  let globalBillingPass = 0;
  let globalImagePx = 0;
  let globalPitfalls = 0;

  if (stations) {
    const seen = new Set<string>();
    for (const s of stations.list) {
      if (s.status !== "active") continue;
      if (seen.has(s.domainLower)) continue;
      seen.add(s.domainLower);
      if (shieldCtx?.active && globalShield && isDomainInShieldSet(s.domainLower, shieldCtx.policy, globalShield)) {
        continue;
      }
      const cap = lookupDossierExtra(dossierExtraMap, s.domainLower, s.domain)?.capability;
      if (!cap) continue;
      if (isCapProbed(cap)) globalProbed++;
      if (cap.billingConsistent === true) globalBillingPass++;
      if (hasImageActualPx(cap)) globalImagePx++;
      if (isCapAnyRisk(cap)) globalPitfalls++;
    }
    return { globalProbed, globalBillingPass, globalImagePx, globalPitfalls };
  }

  const seen = new Set<string>();
  for (const [rawDom, extra] of Object.entries(dossierExtraMap)) {
    const domLower = rawDom.trim().toLowerCase();
    if (!domLower || seen.has(domLower)) continue;
    seen.add(domLower);
    if (shieldCtx?.active && globalShield && isDomainInShieldSet(domLower, shieldCtx.policy, globalShield)) {
      continue;
    }
    const cap = extra?.capability;
    if (!cap) continue;
    if (isCapProbed(cap)) globalProbed++;
    if (cap.billingConsistent === true) globalBillingPass++;
    if (hasImageActualPx(cap)) globalImagePx++;
    if (isCapAnyRisk(cap)) globalPitfalls++;
  }
  return { globalProbed, globalBillingPass, globalImagePx, globalPitfalls };
}

/**
 * Formats sidecar `station-dossier-extra.json` entry with strict anti-scraping redaction.
 * When `!revealed` (domain is masked / caller is unauthenticated), NEVER leaks real URLs,
 * community handles, raw `fullNotice`, `policy.excerpt`, or `ownerCluster.siblings`.
 */
export function formatStationDossierExtra(
  raw: RawStationDossierExtra | null | undefined,
  revealed: boolean,
): StationDossierExtra | null {
  if (!raw || typeof raw !== "object") return null;
  const fullNoticeRaw = typeof raw.fullNotice === "string" ? raw.fullNotice.trim().slice(0, 700) : "";
  const hasFullNotice = fullNoticeRaw.length > 0;
  const docsUrl = safePublicHttpUrl(raw.docsUrl);
  const shopUrl = safePublicHttpUrl(raw.shopUrl);
  const supportUrl = safePublicHttpUrl(raw.supportUrl);
  const qqGroups = Array.isArray(raw.qqGroups)
    ? raw.qqGroups.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()).slice(0, 2)
    : [];
  const telegram = Array.isArray(raw.telegram)
    ? raw.telegram.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()).slice(0, 2)
    : [];
  const wechat = Array.isArray(raw.wechat)
    ? raw.wechat.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()).slice(0, 2)
    : [];
  const discord = safePublicHttpUrl(raw.discord);
  const loginMethods = Array.isArray(raw.loginMethods)
    ? raw.loginMethods.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
    : [];
  const rawTokenPath = typeof raw.tokenPath === "string" ? raw.tokenPath.trim() : "";
  const tokenPath = /^\/[a-z0-9/_-]{1,64}$/i.test(rawTokenPath) ? rawTokenPath : null;
  const contactCounts = {
    docs: docsUrl ? 1 : 0,
    shop: shopUrl ? 1 : 0,
    support: supportUrl ? 1 : 0,
    community: qqGroups.length + telegram.length + wechat.length + (discord ? 1 : 0),
  };

  const policy = sanitizeStationPolicy(raw.policy, revealed);
  const ownerCluster = sanitizeStationOwnerCluster(raw.ownerCluster, revealed);
  const timeOfDay = sanitizeStationTimeOfDay(raw.timeOfDay);
  const capability = sanitizeStationCapability(raw.capability);
  const intelBlocks = {
    ...(policy ? { policy } : {}),
    ...(ownerCluster ? { ownerCluster } : {}),
    ...(timeOfDay ? { timeOfDay } : {}),
    ...(capability ? { capability } : {}),
  };

  if (!revealed) {
    return {
      hasFullNotice,
      loginMethods,
      tokenPath,
      contactCounts,
      ...intelBlocks,
    };
  }

  return {
    fullNotice: hasFullNotice ? fullNoticeRaw : null,
    hasFullNotice,
    docsUrl,
    shopUrl,
    supportUrl,
    qqGroups,
    telegram,
    wechat,
    discord,
    loginMethods,
    tokenPath,
    contactCounts,
    ...intelBlocks,
  };
}

/**
 * Extracts lightweight, strictly redacted intel signals for `/api/v1/market` rows
 * from the in-memory `station-dossier-extra.json` sidecar (0 extra D1 reads).
 * NEVER emits `policy.excerpt`, `ownerCluster.siblings`, URLs, or community handles.
 * Returns `null` when no meaningful signal is present.
 */
export function buildMarketIntelSignals(
  raw: RawStationDossierExtra | null | undefined,
): MarketIntelSignals | null {
  if (!raw || typeof raw !== "object") return null;

  const out: MarketIntelSignals = {};

  const policy = sanitizeStationPolicy(raw.policy, false);
  if (policy?.redlines && policy.redlines.length > 0) {
    out.redlines = policy.redlines;
  }
  if (policy?.perks && policy.perks.length > 0) {
    out.perks = policy.perks;
  }

  const tod = sanitizeStationTimeOfDay(raw.timeOfDay);
  if (tod) {
    const hasEnoughPeak = typeof tod.peakSamples === "number" && tod.peakSamples >= 3;
    const hasEnoughOffpeak = typeof tod.offpeakSamples === "number" && tod.offpeakSamples >= 3;
    if (hasEnoughPeak && tod.peakRate != null) {
      out.peakRate = tod.peakRate;
      out.peakSamples = tod.peakSamples;
    }
    if (hasEnoughPeak && hasEnoughOffpeak && tod.offpeakRate != null && tod.peakRate != null) {
      const drop = Math.round((tod.offpeakRate - tod.peakRate) * 10) / 10;
      out.peakDropPct = Object.is(drop, -0) ? 0 : drop;
    }
    if (typeof tod.priceHikes90d === "number" && tod.priceHikes90d > 0) {
      out.priceHikes90d = tod.priceHikes90d;
    }
  }

  const rawCluster = raw.ownerCluster;
  if (
    rawCluster &&
    typeof rawCluster === "object" &&
    !Array.isArray(rawCluster) &&
    typeof rawCluster.size === "number" &&
    Number.isInteger(rawCluster.size) &&
    rawCluster.size >= 2
  ) {
    out.clusterSize = rawCluster.size;
  }

  const cap = sanitizeStationCapability(raw.capability);
  if (cap && hasAnyCapabilityMetric(cap)) {
    out.capability = cap;
  }

  return Object.keys(out).length > 0 ? out : null;
}

export const UNCENSORED_MODEL_RE =
  /(?:uncensor|abliterat|heretic|spicy|nsfw|unfiltered|no[-_\s]?filter|no[-_\s]?censor|无审查|无限制|破限|破甲|不审核|无过滤|宽审|venice-uncensored|dolphin)/i;
export const UNCENSORED_BAN_RE =
  /(?:禁止破限|破限.{0,6}封号|禁破限|严禁破限|禁止.{0,4}nsfw|ban.{0,8}jailbreak)/i;
export const VIDEO_MODALITY_RE =
  /(?:video|i2v|t2v|r2v|wan3|wan2|wan-|w3\.0|kling|seedance|sora|veo|hailuo|vidu|animate|minimax-h3)/i;
export const IMAGE_MODALITY_RE =
  /(?:image|seedream|flux|sdxl|novelai|illustrious|pony|z-image|midjourney|mj_|banana|kontext)/i;
export const UNCENSORED_PRICE_GUARD_MAX_CNY = 50_000;

export type ModelModality = "text" | "image" | "video";
export type UncensoredTag = "abliterated" | "spicy" | "nsfw" | "unrestricted" | "uncensored";

export interface ModalityCounts {
  all: number;
  text: number;
  image: number;
  video: number;
}

export function isUncensoredParam(raw: string | undefined): boolean {
  const v = (raw || "").trim().toLowerCase();
  return v === "1" || v === "true";
}

export function normalizeModalityParam(raw: string | undefined): "all" | ModelModality {
  const v = (raw || "").trim().toLowerCase();
  if (v === "text" || v === "image" || v === "video") return v;
  return "all";
}

function modelLabelText(m: {
  slug?: string | null;
  canonical?: string | null;
  displayName?: string | null;
  display_name?: string | null;
}): string {
  return `${m.slug || ""} ${m.canonical || ""} ${m.displayName ?? m.display_name ?? ""}`;
}

/** Strict positive explicit match on slug, canonical, or display_name only (never infers standard models). */
export function isExplicitUncensoredModel(m: {
  slug?: string | null;
  canonical?: string | null;
  displayName?: string | null;
  display_name?: string | null;
}): boolean {
  const full = modelLabelText(m);
  if (UNCENSORED_BAN_RE.test(full)) return false;
  return (
    UNCENSORED_MODEL_RE.test(m.slug || "") ||
    UNCENSORED_MODEL_RE.test(m.canonical || "") ||
    UNCENSORED_MODEL_RE.test(m.displayName ?? m.display_name ?? "")
  );
}

export function classifyModelModality(m: {
  slug?: string | null;
  canonical?: string | null;
  displayName?: string | null;
  display_name?: string | null;
}): ModelModality {
  const text = modelLabelText(m);
  if (VIDEO_MODALITY_RE.test(text)) return "video";
  if (IMAGE_MODALITY_RE.test(text)) return "image";
  return "text";
}

export function classifyUncensoredTag(m: {
  slug?: string | null;
  canonical?: string | null;
  displayName?: string | null;
  display_name?: string | null;
}): UncensoredTag {
  const text = modelLabelText(m);
  if (/(?:abliterat|heretic)/i.test(text)) return "abliterated";
  if (/spicy/i.test(text)) return "spicy";
  if (/nsfw/i.test(text)) return "nsfw";
  if (/(?:无限制|无审查|破甲|破限|宽审|不审核|无过滤)/.test(text)) return "unrestricted";
  return "uncensored";
}

export function guardUncensoredMonthlyPrice(val: number | null | undefined, uncensored: boolean): number | null {
  if (val == null || !Number.isFinite(val)) return null;
  if (uncensored && val > UNCENSORED_PRICE_GUARD_MAX_CNY) return null;
  return val;
}

// Validate and whitelist only emitted rows, not the entire 15k+ slug catalog on each cold start.
function publicModelTraffic(metrics: ModelTrafficMetrics | undefined): ModelTrafficMetrics | null {
  if (!metrics) return null;
  const row = ModelTrafficMetricsSchema.safeParse(metrics);
  return row.success && Object.keys(row.data).length ? row.data : null;
}

export function resetSnapshotCaches(): void {
  resetSnapshotCacheForTests();
}

export function isD1QuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || "");
  return /D1_ERROR|exceeded.*limit|row read limit|write limit|quota|7500|too many/i.test(msg);
}

export async function fetchInternalJson<T>(env: Env, filename: string): Promise<T | null> {
  const assets = ensureAssetsContext(env);
  if (!assets) return null;
  try {
    const req = new Request(`${INTERNAL_ORIGIN}/_internal_snap/${filename}`, { method: "GET" });
    const resp = await assets.fetch(req);
    if (!resp.ok) return null;
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    // Guard against SPA fallback returning index.html for unknown snapshot files
    if (ct.includes("text/html")) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

export function resolveBrandKey(domain: string, name: string | null, brandCluster: string | null): string {
  const bc = (brandCluster || "").trim();
  if (bc === "__UNBOUND__") return `d:${domain}`;
  if (bc) return `b:${bc.toLowerCase()}`;
  const nm = (name || "").trim();
  const stripped = nm.replace(/^[ .\-_/|]+|[ .\-_/|]+$/g, "");
  const nmLower = nm.toLowerCase();
  if (
    nm === "" ||
    nmLower === domain.trim().toLowerCase() ||
    stripped.length < 2 ||
    GENERIC_BRAND_NAMES.has(nmLower) ||
    (!nm.includes(" ") && nm.includes(".") && /^[a-z0-9.-]+$/.test(nmLower))
  ) {
    return `d:${domain}`;
  }
  return `b:${nmLower}`;
}

export async function loadCoreSnapshot(env: Env): Promise<CoreSnapshot | null> {
  const assets = ensureAssetsContext(env);
  if (!assets) return null;
  if (cachedCore) return cachedCore;
  const parsed = await fetchInternalJson<CoreSnapshot>(env, "core.json");
  if (!parsed || !Array.isArray(parsed.flagships)) return null;
  cachedCore = parsed;
  return cachedCore;
}

export async function loadStationsSnapshot(env: Env): Promise<StationsSnapshot | null> {
  const assets = ensureAssetsContext(env);
  if (!assets) return null;
  if (cachedStations) return cachedStations;
  const parsed = await fetchInternalJson<{ schema: number; rows: unknown[][] }>(env, "stations.json");
  if (!parsed || !Array.isArray(parsed.rows)) return null;

  const list: SnapStation[] = new Array(parsed.rows.length);
  const byDomain = new Map<string, SnapStation>();
  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i]!;
    const domain = String(r[0] || "");
    const name = String(r[1] || domain);
    const flags = Number(r[6] || 0);
    const brandCluster = r[37] ? String(r[37]) : null;
    const srv = r[40] ? String(r[40]) : null;
    const st: SnapStation = {
      idx: i,
      domain,
      domainLower: domain.toLowerCase(),
      name,
      nameLower: name.toLowerCase(),
      grade: String(r[2] || "C"),
      score: Number(r[3] || 0),
      stage: Number(r[4] || 1),
      status: String(r[5] || "active"),
      isFlagged: (flags & 1) !== 0,
      hasFree: (flags & 2) !== 0,
      hasWebChat: (flags & 4) !== 0,
      hasCaveatGroups: (flags & 8) !== 0,
      hasAnthropic: (flags & 16) !== 0,
      flagReason: r[7] ? String(r[7]) : null,
      uptime30d: r[8] != null ? Number(r[8]) : null,
      medianMs: r[9] != null ? Number(r[9]) : null,
      p90Ms: r[10] != null ? Number(r[10]) : null,
      hbStrip: String(r[11] || "............"),
      trafficRank: r[12] != null ? Number(r[12]) : null,
      domainAgeDays: r[13] != null ? Number(r[13]) : null,
      stabilityScore: Number(r[14] ?? 100),
      offPct: r[15] != null ? Number(r[15]) : null,
      cheaperPct: r[16] != null ? Number(r[16]) : null,
      topupPrice: r[17] != null ? Number(r[17]) : null,
      verifLevel: String(r[18] || "L0"),
      verifTps: r[19] != null ? Number(r[19]) : null,
      verifTtftMs: r[20] != null ? Number(r[20]) : null,
      verifCacheRate: r[21] != null ? Number(r[21]) : null,
      modelCount: Number(r[22] || 0),
      groupCount: r[23] != null ? Number(r[23]) : (String(r[5] || "active") === "active" ? 1 : 0),
      cacheCoverage: r[24] != null ? Number(r[24]) : null,
      claudeMon: r[25] != null ? Number(r[25]) : null,
      claudeIn: r[26] != null ? Number(r[26]) : null,
      claudeOut: r[27] != null ? Number(r[27]) : null,
      gptMon: r[28] != null ? Number(r[28]) : null,
      gptIn: r[29] != null ? Number(r[29]) : null,
      gptOut: r[30] != null ? Number(r[30]) : null,
      dsMon: r[31] != null ? Number(r[31]) : null,
      dsIn: r[32] != null ? Number(r[32]) : null,
      dsOut: r[33] != null ? Number(r[33]) : null,
      dimsCompact: String(r[34] || "50,50,50,50,50,50,50"),
      fetchedAt: String(r[35] || ""),
      updatedAt: String(r[36] || ""),
      brandCluster,
      brandKey: resolveBrandKey(domain, name, brandCluster),
      reviewCount: Number(r[38] || 0),
      reviewAvg: r[39] != null ? Number(r[39]) : null,
      serverAddress: srv,
      topupNote: r[41] ? String(r[41]) : null,
    };
    list[i] = st;
    byDomain.set(st.domainLower, st);
  }
  cachedStations = { list, byDomain };
  return cachedStations;
}

export async function loadModelsSnapshot(env: Env): Promise<ModelsSnapshot | null> {
  const assets = ensureAssetsContext(env);
  if (!assets) return null;
  if (cachedModels) return cachedModels;
  const parsed = await fetchInternalJson<{ schema: number; rows: unknown[][] }>(env, "models.json");
  if (!parsed || !Array.isArray(parsed.rows)) return null;

  const list: SnapModel[] = new Array(parsed.rows.length);
  const bySlug = new Map<string, SnapModel>();
  const byCanonical = new Map<string, SnapModel>();
  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i]!;
    const slug = String(r[0] || "");
    const canonical = String(r[1] || slug);
    const displayName = String(r[2] || canonical);
    const m: SnapModel = {
      slug,
      canonical,
      canonicalLower: canonical.toLowerCase(),
      displayName,
      displayNameLower: displayName.toLowerCase(),
      family: String(r[3] || "other"),
      isFlagship: Number(r[4] || 0),
      officialInCny: r[5] != null ? Number(r[5]) : null,
      officialOutCny: r[6] != null ? Number(r[6]) : null,
      officialCacheCny: r[7] != null ? Number(r[7]) : null,
      stationCount: Number(r[8] || 0),
      medianMonthlyCny: r[9] != null ? Number(r[9]) : null,
      cheapestMonthlyCny: r[10] != null ? Number(r[10]) : null,
      cheapestDomain: r[11] ? String(r[11]) : null,
      recommendedDomain: r[12] ? String(r[12]) : null,
    };
    list[i] = m;
    bySlug.set(slug.toLowerCase(), m);
    byCanonical.set(m.canonicalLower, m);
  }
  cachedModels = { list, bySlug, byCanonical };
  return cachedModels;
}

export async function loadMarketQuotesSnapshot(env: Env, slug: string): Promise<MarketQuotesSnapshot | null> {
  const assets = ensureAssetsContext(env);
  if (!assets) return null;
  const clean = slug.trim().toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(clean)) return null;
  const hit = cachedMarkets.get(clean);
  if (hit) return hit;
  const parsed = await fetchInternalJson<MarketQuotesSnapshot>(env, `market-${clean}.json`);
  if (!parsed || !Array.isArray(parsed.rows)) return null;
  cachedMarkets.set(clean, parsed);
  return parsed;
}

/**
 * Loads the deterministic FNV-1a per-station quotes shard (`site-quotes-00.json`..`site-quotes-1f.json`)
 * with a bounded LRU cache (`MAX_SITE_QUOTE_SHARDS = 6`) to stay well within isolate memory limits.
 */
export async function loadSiteQuotesShard(env: Env, domain: string): Promise<SiteQuotesShardSnapshot | null> {
  const assets = ensureAssetsContext(env);
  if (!assets) return null;
  const dom = domain.trim().toLowerCase();
  if (!dom) return null;
  const filename = siteQuotesShardName(dom);
  const hit = cachedSiteQuoteShards.get(filename);
  if (hit) {
    cachedSiteQuoteShards.delete(filename);
    cachedSiteQuoteShards.set(filename, hit);
    return hit;
  }
  const parsed = await fetchInternalJson<SiteQuotesShardSnapshot>(env, filename);
  if (!parsed || !parsed.byDomain || typeof parsed.byDomain !== "object" || Array.isArray(parsed.byDomain)) {
    return null;
  }
  if (cachedAssetsRef === assets) {
    cachedSiteQuoteShards.delete(filename);
    cachedSiteQuoteShards.set(filename, parsed);
    while (cachedSiteQuoteShards.size > MAX_SITE_QUOTE_SHARDS) {
      const oldestKey = cachedSiteQuoteShards.keys().next().value;
      if (oldestKey === undefined) break;
      cachedSiteQuoteShards.delete(oldestKey);
    }
  }
  return parsed;
}

function cmpNumNullsLast(a: number | null, b: number | null, dir: "ASC" | "DESC"): number {
  const aNull = a == null || !Number.isFinite(a);
  const bNull = b == null || !Number.isFinite(b);
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;
  return dir === "ASC" ? a - b : b - a;
}

function warnRank(s: SnapStation): number {
  if (s.verifLevel === "L2!") return 2;
  if ((s.uptime30d ?? 100) < 85 || s.stabilityScore < 60 || s.grade === "D") return 1;
  return 0;
}

function parseOptNum(v: string | undefined): number | null {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const MARKET_LOWER_BETTER = new Set(["price", "cheapest", "input", "output", "cache", "topup", "speed", "traffic"]);

function sanitizeGate1DetailForPublic(detail: string | null | undefined): string | null {
  if (!detail) return null;
  const trimmed = detail.trim();
  if (!trimmed) return null;
  const redirMatch = /^重定向至\s+([^\s/]+)(.*)$/.exec(trimmed);
  if (redirMatch && redirMatch[1]) {
    const host = redirMatch[1].replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    return `重定向至 ${maskDomain(host)}`;
  }
  if (/https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/https?:\/\/([^\s/]+)/gi, (_m, host: string) => `https://${maskDomain(host)}`);
  }
  return trimmed;
}

/**
 * Scrubs raw URLs / redirect hostnames from a 7-Gate Passport before public API emission
 * while preserving `hasStatusPage` and every grade/status/summary field.
 */
export function sanitizePassportForPublic(passport: SevenGatePassport): SevenGatePassport {
  const safeGate1Detail = sanitizeGate1DetailForPublic(passport.gate1Detail);
  return {
    ...passport,
    gate1Detail: safeGate1Detail,
    statusPageUrl: null,
    gates: passport.gates.map((g) =>
      g.gate === 1
        ? {
            ...g,
            detail: sanitizeGate1DetailForPublic(g.detail),
          }
        : g,
    ),
  };
}

export type MarketScene = "personal" | "production" | "enterprise" | "geek" | "all";

export interface PriceZoneCounts {
  "extreme-low-risk": number;
  "low-watch": number;
  mainstream: number;
  premium: number;
  free: number;
}

export interface StationGovernanceMeta {
  isSelfOperated: boolean;
  isAffiliatePartner: boolean;
  partnerTier: PartnerTier;
  supportsInvoice: boolean;
  supportsContract: boolean;
  supportsSla: boolean;
}

export interface SteadyAlternativeItem {
  domain: string;
  siteToken: string;
  name: string;
  isSelfOperated: boolean;
  /**
   * Display-only marker for a self-operated station that ranks first. It never affects ranking/sort.
   */
  isSelfOpPlacement?: boolean;
  uptime30d: number | null;
  medianMs: number | null;
  score: number;
  verifLevel: string;
  monthlyCny: number | null;
  modelSlug: string | null;
  supportsInvoice: boolean;
}

export function normalizeMarketScene(raw: string | undefined): MarketScene {
  const s = (raw || "").trim().toLowerCase();
  if (s === "personal" || s === "production" || s === "enterprise" || s === "geek") {
    return s;
  }
  return "all";
}

/**
 * Display & explicit compliance-filter helper ONLY.
 * Governance redline #1: NEVER use `isSelfOperated` or `isAffiliatePartner` in ranking/sorting!
 */
export function resolveStationGovernanceMeta(
  domain: string,
  partnerMap: Map<string, PartnerEntry>,
): StationGovernanceMeta {
  const selfProfile = getSelfOperatedProfile(domain);
  const partner = lookupPartnerInMap(partnerMap, domain);
  const isSelfOperated = selfProfile !== null;
  const isAffiliatePartner = Boolean(
    !isSelfOperated &&
      partner &&
      (partner.affiliateEnabled || partner.tier === "certified" || partner.tier === "affiliate"),
  );
  const partnerTier: PartnerTier = isSelfOperated ? "self" : partner ? partner.tier : "standard";
  const supportsInvoice = Boolean(
    selfProfile?.supportsInvoice || (partner && partner.tier === "certified" && partner.supportsInvoice),
  );
  const supportsContract = Boolean(
    selfProfile?.supportsContract || (partner && partner.tier === "certified" && partner.supportsContract),
  );
  const supportsSla = Boolean(
    selfProfile?.supportsSlaDoc || (partner && partner.tier === "certified" && partner.supportsSla),
  );
  return {
    isSelfOperated,
    isAffiliatePartner,
    partnerTier,
    supportsInvoice,
    supportsContract,
    supportsSla,
  };
}

export function matchesMarketScene(
  scene: MarketScene,
  input: {
    uptime30d: number | null;
    score: number;
    priceZone: PriceZone;
    isFlagged: boolean;
    hasFree: boolean;
    supportsInvoice: boolean;
  },
): boolean {
  if (scene === "all") return true;
  if (scene === "personal") {
    const uptimeOk = input.uptime30d == null ? input.score >= 60 : input.uptime30d >= 95;
    return uptimeOk && input.priceZone !== "extreme-low-risk" && input.priceZone !== "free" && !input.isFlagged;
  }
  if (scene === "production") {
    return (
      input.uptime30d != null &&
      input.uptime30d >= 99 &&
      (input.priceZone === "mainstream" || input.priceZone === "premium" || input.priceZone === "low-watch") &&
      !input.isFlagged
    );
  }
  if (scene === "enterprise") {
    return input.supportsInvoice && !input.isFlagged;
  }
  if (scene === "geek") {
    return (
      input.priceZone === "free" ||
      input.priceZone === "extreme-low-risk" ||
      input.priceZone === "low-watch" ||
      input.hasFree
    );
  }
  return true;
}

export function deriveStationPriceZone(
  flagshipQuotes: Array<{ modelSlug: string; monthlyCny: number | null; isFree?: boolean }>,
  medianBySlug: Map<string, number | null>,
  opts: {
    hasFree?: boolean;
    callCny?: number | null;
    callIsFree?: boolean;
    rateGrade: EvidenceGrade;
    rateFlag?: RateEvidenceEval["rateFlag"] | null;
    rateExtracted?: number | null;
    topupPrice?: number | null;
  },
): PriceZone {
  const { hasFree, callCny, callIsFree, ...rate } = opts;
  let firstMonthly: number | null = null;
  for (const q of flagshipQuotes) {
    if (q.monthlyCny == null) continue;
    firstMonthly ??= q.monthlyCny;
    const med = medianBySlug.get(q.modelSlug.toLowerCase()) ?? null;
    const isFree = q.isFree || q.monthlyCny === 0;
    if (isFree || (med != null && med > 0)) {
      return classifyGuardedPriceZone(q.monthlyCny, med, { ...rate, isFree, kind: "token" }).priceZone;
    }
  }
  if (firstMonthly != null) {
    return classifyGuardedPriceZone(firstMonthly, null, { ...rate, kind: "token" }).priceZone;
  }
  if (callCny != null) {
    return classifyGuardedPriceZone(null, null, {
      ...rate,
      kind: "call",
      callCny,
      isFree: callIsFree || callCny === 0,
    }).priceZone;
  }
  if (hasFree) {
    return "free";
  }
  return "mainstream";
}

function resolvePolicyFloorBasis(policy: PriceShieldPolicy): "market_median" | "none" {
  return policy.marketFloorEnabled ? "market_median" : "none";
}

/**
 * Builds the top steady alternatives for `GET /sites/:domain` from one neutral candidate pool.
 * Candidates need real snapshot metrics (`uptime30d >= 99`, `!isFlagged`, `domain !== currentDomain`).
 */
export async function buildSteadyAlternatives(
  env: Env,
  currentDomain: string,
  primaryModelSlug: string | null,
  shieldCtx?: ShieldRequestContext,
  partnerMapOverride?: Map<string, PartnerEntry>,
): Promise<SteadyAlternativeItem[]> {
  const [core, stations, partners, globalShield] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    partnerMapOverride ? Promise.resolve(partnerMapOverride) : loadPartnerRegistry(env),
    shieldCtx?.active
      ? getGlobalShieldedDomains(env, shieldCtx.policy)
      : Promise.resolve({ domains: new Set<string>(), reasons: new Map<string, string>() }),
  ]);
  if (!stations) return [];

  const currentLower = currentDomain.trim().toLowerCase();
  const currentSnap = stations.byDomain.get(currentLower) ?? null;

  const medianBySlug = new Map<string, number | null>();
  if (core) {
    for (const f of core.flagships) {
      medianBySlug.set(f.slug.toLowerCase(), f.medianMonthlyCny);
    }
  }
  const gptSummarySlug = medianBySlug.has("gpt-6.1-sol") ? "gpt-6.1-sol" : "gpt-6-astra";
  const prefSlug = primaryModelSlug ? primaryModelSlug.trim().toLowerCase() : null;

  const pickRealQuote = (st: SnapStation): { modelSlug: string | null; monthlyCny: number | null } => {
    if (prefSlug) {
      if (prefSlug === "claude-sonnet-5-5" && st.claudeMon != null) {
        return { modelSlug: "claude-sonnet-5-5", monthlyCny: st.claudeMon };
      }
      if (prefSlug === "deepseek-v4.1-flash" && st.dsMon != null) {
        return { modelSlug: "deepseek-v4.1-flash", monthlyCny: st.dsMon };
      }
      if ((prefSlug === "gpt-6.1-sol" || prefSlug === "gpt-6-astra") && st.gptMon != null) {
        return { modelSlug: prefSlug, monthlyCny: st.gptMon };
      }
    }
    if (st.claudeMon != null) return { modelSlug: "claude-sonnet-5-5", monthlyCny: st.claudeMon };
    if (st.dsMon != null) return { modelSlug: "deepseek-v4.1-flash", monthlyCny: st.dsMon };
    if (st.gptMon != null) return { modelSlug: gptSummarySlug, monthlyCny: st.gptMon };
    return { modelSlug: null, monthlyCny: null };
  };

  const allCandidates: SnapStation[] = [];

  for (const st of stations.list) {
    if (st.status !== "active" || st.isFlagged) continue;
    if (st.domainLower === currentLower) continue;
    if (st.uptime30d == null || st.uptime30d < 99) continue;
    if (st.verifLevel === "L2!") continue;
    if (currentSnap?.brandKey.startsWith("b:") && st.brandKey === currentSnap.brandKey) continue;
    if (shieldCtx?.active && isDomainInShieldSet(st.domainLower, shieldCtx.policy, globalShield)) {
      continue;
    }

    const q = pickRealQuote(st);
    if (q.modelSlug && q.monthlyCny != null) {
      const med = medianBySlug.get(q.modelSlug) ?? null;
      const zone = classifyPriceZone(q.monthlyCny, med, { isFree: q.monthlyCny === 0, kind: "token" });
      if (zone === "extreme-low-risk") continue;
    }
    allCandidates.push(st);
  }

  const cmpSteady = (a: SnapStation, b: SnapStation) =>
    b.score - a.score ||
    (b.uptime30d ?? 0) - (a.uptime30d ?? 0) ||
    (a.medianMs ?? 999999) - (b.medianMs ?? 999999) ||
    a.domain.localeCompare(b.domain);

  allCandidates.sort(cmpSteady);
  const picked = allCandidates.slice(0, 2);

  return Promise.all(
    picked.map(async (st) => {
      const gov = resolveStationGovernanceMeta(st.domain, partners);
      const q = pickRealQuote(st);
      return {
        domain: maskDomain(st.domain),
        siteToken: await encodeSiteToken(st.domain, env),
        name: st.name,
        isSelfOperated: gov.isSelfOperated,
        isSelfOpPlacement: gov.isSelfOperated && picked.indexOf(st) === 0,
        uptime30d: st.uptime30d,
        medianMs: st.medianMs,
        score: st.score,
        verifLevel: st.verifLevel,
        monthlyCny: q.monthlyCny,
        modelSlug: q.modelSlug,
        supportsInvoice: gov.supportsInvoice,
      };
    }),
  );
}

interface MarketCandidate {
  s: SnapStation;
  groupName: string;
  groupRatio: number;
  lane: string;
  kind: string;
  inputCny: number | null;
  outputCny: number | null;
  cacheCny: number | null;
  callCny: number | null;
  monthlyCny: number | null;
  savingsPct: number | null;
  isFree: boolean;
  priceZone: PriceZone;
  valueScore: number;
  /** Gate-3 grade of the rate behind this quote (L-D rows are isolated from `sort=value` rankings). */
  rateGrade: EvidenceGrade;
  pickKey: number;
  mirrorCount: number;
}

function compareMarketCandidates(a: MarketCandidate, b: MarketCandidate, sort: string, dir: "ASC" | "DESC"): number {
  const wrDiff = warnRank(a.s) - warnRank(b.s);
  const scoreTie = () => b.s.score - a.s.score || a.s.domain.localeCompare(b.s.domain);

  if (sort === "price") {
    const aPrice = a.monthlyCny ?? a.callCny;
    const bPrice = b.monthlyCny ?? b.callCny;
    if ((aPrice == null) !== (bPrice == null)) return aPrice == null ? 1 : -1;
    if ((a.monthlyCny != null) !== (b.monthlyCny != null)) return a.monthlyCny != null ? -1 : 1;
    if (aPrice != null && bPrice != null && aPrice !== bPrice) {
      return dir === "ASC" ? aPrice - bPrice : bPrice - aPrice;
    }
    return wrDiff || scoreTie();
  }
  if (sort === "input") return cmpNumNullsLast(a.inputCny, b.inputCny, dir) || wrDiff || scoreTie();
  if (sort === "output") return cmpNumNullsLast(a.outputCny, b.outputCny, dir) || wrDiff || scoreTie();
  if (sort === "cache") return cmpNumNullsLast(a.cacheCny, b.cacheCny, dir) || wrDiff || scoreTie();
  if (sort === "topup") return cmpNumNullsLast(a.s.topupPrice, b.s.topupPrice, dir) || wrDiff || scoreTie();
  if (sort === "speed") {
    const aSpd = a.s.verifTtftMs ?? a.s.medianMs;
    const bSpd = b.s.verifTtftMs ?? b.s.medianMs;
    return cmpNumNullsLast(aSpd, bSpd, dir) || wrDiff || scoreTie();
  }
  if (sort === "uptime" || sort === "hb") {
    return (
      cmpNumNullsLast(a.s.uptime30d, b.s.uptime30d, dir) ||
      cmpNumNullsLast(a.s.medianMs, b.s.medianMs, "ASC") ||
      wrDiff ||
      a.s.domain.localeCompare(b.s.domain)
    );
  }
  if (sort === "models") {
    const d = dir === "ASC" ? a.s.modelCount - b.s.modelCount : b.s.modelCount - a.s.modelCount;
    return d || wrDiff || scoreTie();
  }
  if (sort === "value") {
    // Truth rule: L-D (unknown / ambiguous / conflicting rate) rows always rank after valid quotes.
    const ldDiff = (a.rateGrade === "L-D" ? 1 : 0) - (b.rateGrade === "L-D" ? 1 : 0);
    if (ldDiff) return ldDiff;
    if (wrDiff) return wrDiff;
    if (a.valueScore !== b.valueScore) return dir === "ASC" ? a.valueScore - b.valueScore : b.valueScore - a.valueScore;
    return scoreTie();
  }
  if (sort === "traffic") return cmpNumNullsLast(a.s.trafficRank, b.s.trafficRank, dir) || wrDiff || scoreTie();

  // Default: score / recommend
  if (wrDiff) return wrDiff;
  if (a.s.score !== b.s.score) return dir === "ASC" ? a.s.score - b.s.score : b.s.score - a.s.score;
  return (a.s.trafficRank ?? 99999999) - (b.s.trafficRank ?? 99999999) || a.s.domain.localeCompare(b.s.domain);
}

function mapVerifTuplesToReports(
  tuples: readonly SnapVerifTuple[] | undefined,
  modelSlug: string,
  canonical: string,
  limit = 3,
): VerifReportItem[] {
  if (!tuples || tuples.length === 0) return [];
  const targetSlug = modelSlug.trim().toLowerCase();
  const targetCanon = canonical.trim().toLowerCase();
  const isModelMatch = (slug: string | null | undefined): boolean => {
    const s = (slug || "").trim().toLowerCase();
    if (!s || s === "unknown") return false;
    return s === targetSlug || s === targetCanon;
  };
  const sorted = [...tuples].sort((a, b) => {
    const am = isModelMatch(a[2]) ? 0 : 1;
    const bm = isModelMatch(b[2]) ? 0 : 1;
    if (am !== bm) return am - bm;
    return String(b[12] || "").localeCompare(String(a[12] || ""));
  });
  return sorted.slice(0, limit).map((v) => ({
    tier: v[0] ? String(v[0]) : null,
    verdict: String(v[1] || "unknown"),
    modelSlug: v[2] ? String(v[2]) : null,
    uptime24h: typeof v[3] === "number" && Number.isFinite(v[3]) ? v[3] : null,
    ttftMs: typeof v[4] === "number" && Number.isFinite(v[4]) ? v[4] : null,
    tps: typeof v[5] === "number" && Number.isFinite(v[5]) ? v[5] : null,
    cacheHitRate: typeof v[6] === "number" && Number.isFinite(v[6]) ? v[6] : null,
    iqPassed: typeof v[7] === "number" && Number.isFinite(v[7]) ? v[7] : null,
    iqTotal: typeof v[8] === "number" && Number.isFinite(v[8]) ? v[8] : null,
    sourceName: v[9] ? String(v[9]) : null,
    summary: v[10] ? String(v[10]) : null,
    sourceUrl: v[11] ? String(v[11]) : null,
    verifiedAt: v[12] ? String(v[12]) : null,
  }));
}

function isHardRedFlagTrustLayer(tl: MarketRowTrustLayer | null | undefined): boolean {
  return Boolean(tl && (tl.antiDowngradeStatus === "fail" || tl.billingStatus === "fail"));
}

/**
 * Serves `/api/v1/market` completely from in-memory internal snapshots (0 D1 reads)
 * for all flagship models covered by `market-<slug>.json`. Returns `null` if the requested
 * model is not in the snapshot bundle so the route can fall back to D1.
 */
export async function queryMarketFromSnapshot(
  env: Env,
  query: Record<string, string | undefined>,
  page: number,
  pageSize: number,
  shieldCtx?: ShieldRequestContext,
): Promise<Record<string, unknown> | null> {
  const core = await loadCoreSnapshot(env);
  if (!core) return null;

  const rawModelQuery = (query.model || "").trim();
  const requestedModel = (rawModelQuery || core.flagships[0]?.slug || "claude-sonnet-5-5").toLowerCase();
  let activeFlagship: SnapFlagshipModel | undefined =
    core.flagships.find((f) => f.slug.toLowerCase() === requestedModel || f.canonical.toLowerCase() === requestedModel) ??
    (!rawModelQuery ? core.flagships[0] : undefined);

  if (!activeFlagship && rawModelQuery) {
    const modelsSnap = await loadModelsSnapshot(env);
    const found = modelsSnap?.bySlug.get(requestedModel) ?? modelsSnap?.byCanonical.get(requestedModel);
    if (found) {
      activeFlagship = {
        slug: found.slug,
        canonical: found.canonical,
        displayName: found.displayName,
        family: found.family,
        stationCount: found.stationCount,
        officialInCny: found.officialInCny,
        officialOutCny: found.officialOutCny,
        officialCacheCny: found.officialCacheCny,
        medianMonthlyCny: found.medianMonthlyCny,
      };
    }
  }

  if (!activeFlagship) return null;

  const [stations, mSnap] = await Promise.all([
    loadStationsSnapshot(env),
    loadMarketQuotesSnapshot(env, activeFlagship.slug),
  ]);
  if (!stations || !mSnap) return null;

  const [partnerMap, evidenceStations, evidenceModel, publicTelemetryByDomain, modelTraffic, dossierExtraMap, trustMap, charityProofSnap, liveBenchSnap] = await Promise.all([
    loadPartnerRegistry(env),
    loadEvidenceStations(env),
    loadEvidenceModel(env, activeFlagship.slug),
    loadPublicTelemetrySnapshot(env).catch(() => ({} as Record<string, never>)),
    loadModelTrafficSnapshot(env),
    loadStationDossierExtraSnapshot(env),
    loadMarketTrustMap(env).catch(() => new Map<string, EnterpriseDeliveryRecord>()),
    loadCharityProofSnapshot(env),
    loadLiveBenchSnapshot(env),
  ]);
  const hasCharityProofLoaded = charityProofSnap.byDomain.size > 0;
  const resolveMarketHasFree = (s: SnapStation, evSt: EvidenceStationRecord | null): boolean => {
    if (!hasCharityProofLoaded) return s.hasFree;
    if (evSt?.registrationEnabled === false) return false;
    if (((evSt?.featureFlags ?? 0) & FEATURE_FLAGS.selfUseMode) !== 0) return false;
    const proof = charityProofSnap.byDomain.get(s.domainLower);
    return Boolean(proof && (proof.freeModels.length > 0 || proof.freeGroups.length > 0));
  };
  const resolveMarketFreeEligible = (s: SnapStation, evSt: EvidenceStationRecord | null): boolean => {
    if (!hasCharityProofLoaded) return s.hasFree;
    if (evSt?.registrationEnabled === false) return false;
    if (((evSt?.featureFlags ?? 0) & FEATURE_FLAGS.selfUseMode) !== 0) return false;
    if ((evSt?.signupBonus?.observedUsd ?? 0) > 0 || (evSt?.signupBonus?.declaredUsd ?? 0) > 0) return true;
    const proof = charityProofSnap.byDomain.get(s.domainLower);
    return Boolean(proof && (proof.freeModels.length > 0 || proof.freeGroups.length > 0));
  };

  const planCny = Number(env.OFFICIAL_PLAN_CNY || OFFICIAL_PLAN_CNY) || OFFICIAL_PLAN_CNY;
  const safePlan = Number.isFinite(planCny) && planCny > 0 ? planCny : OFFICIAL_PLAN_CNY;
  const activeMedianCny = activeFlagship.medianMonthlyCny;
  // Savings baseline = the official API for the SAME model/workload (never the ¥133 subscription plan).
  const officialMonthlyCny = calcOfficialMonthlyCny(
    activeFlagship.officialInCny,
    activeFlagship.officialOutCny,
    activeFlagship.officialCacheCny,
  );
  const rateEvalCache = new Map<number, RateEvidenceEval>();

  const rawSort = (query.sort || "score").trim().toLowerCase();
  const sort = rawSort === "cheapest" ? "price" : rawSort;
  const rawDir = (query.dir || "").trim().toLowerCase();
  const dir: "ASC" | "DESC" =
    rawDir === "asc" ? "ASC" : rawDir === "desc" ? "DESC" : MARKET_LOWER_BETTER.has(sort) ? "ASC" : "DESC";

  const sceneApplied = normalizeMarketScene(query.scene);
  const activeTier = normalizeCurationTierParam(query.tier);
  const vetoFilters = parseVetoFilters(query);
  const channelFilters = parseChannelFilters(query);
  const minUptime = parseOptNum(query.minUptime);
  const requiresInvoice = query.requiresInvoice === "1" || query.requiresInvoice === "true";
  const onlyPartner = query.onlyPartner === "1" || query.onlyPartner === "true";

  const budget = query.budget || "";
  const rawLane = (query.lane || "standard").trim().toLowerCase();
  const lane = rawLane === "all" || rawLane === "caveat" || rawLane === "welfare" ? rawLane : "standard";
  const rawKind = (query.kind || "token").trim().toLowerCase();
  const kind = rawKind === "call" || rawKind === "all" ? rawKind : "token";

  const minPrice = parseOptNum(query.minPrice);
  const maxPrice = parseOptNum(query.maxPrice);
  const maxInput = parseOptNum(query.maxInput);
  const maxOutput = parseOptNum(query.maxOutput);
  const maxCache = parseOptNum(query.maxCache);
  const maxTopup = parseOptNum(query.maxTopup);

  const onlyVerified = query.onlyVerified === "1";
  const onlyFree = query.onlyFree === "1";
  const onlyWeb = query.onlyWeb === "1";
  const onlyClean = query.onlyClean === "1";
  const onlyCache = query.onlyCache === "1";
  const onlyClaudeCode = query.onlyClaudeCode === "1";
  const onlyCapVerifiedRaw = (query.onlyCapVerified || "").trim().toLowerCase();
  const onlyCapVerified = onlyCapVerifiedRaw === "1" || onlyCapVerifiedRaw === "true";
  const onlyAntiDowngrade = query.onlyAntiDowngrade === "1";
  const onlyLiveProbed = query.onlyLiveProbed === "1";
  const hideTrapGroups = query.hideTrapGroups === "1";
  const dedup = query.dedup !== "0";
  const q = (query.q || "").trim().toLowerCase();

  const trustLayerCache = new Map<string, MarketRowTrustLayer | null>();
  const getTrustLayer = (domainLower: string): MarketRowTrustLayer | null => {
    if (trustLayerCache.has(domainLower)) return trustLayerCache.get(domainLower) ?? null;
    const built = buildMarketRowTrustLayer(trustMap.get(domainLower), domainLower);
    trustLayerCache.set(domainLower, built);
    return built;
  };

  // Single pass over compact quote tuples:
  // 1) Collect KPI distinct station stats (matching lane/kind before user sub-filters)
  // 2) Collect marquee best-per-station quotes (standard token non-L2!)
  // 3) Collect filtered best-per-station candidates
  const kpiSeen = new Set<number>();
  let kpiVerified = 0;
  let kpiFree = 0;
  let modelCapVerified = 0;
  let liveProbedCount = 0;
  let antiDowngradePassCount = 0;
  let caughtRedFlagCount = 0;
  let topTraffic: { name: string; rank: number } | null = null;

  const marqueeBest = new Map<number, { s: SnapStation; mon: number; sav: number | null; inCny: number | null; outCny: number | null }>();
  const perStationBest = new Map<number, MarketCandidate>();

  const floor = shieldCtx ? computeModelFloor(shieldCtx.policy, activeFlagship.medianMonthlyCny) : null;
  const globalShield = shieldCtx?.active
    ? await getGlobalShieldedDomains(env, shieldCtx.policy)
    : { domains: new Set<string>(), reasons: new Map<string, string>(), watch: new Set<string>() };
  const globalProbeStats = computeGlobalProbeHighlights(stations, dossierExtraMap, shieldCtx, globalShield);
  const shieldedStations = new Set<number>();
  const watchStations = new Set<string>();
  const maskedPreviewRows: Array<{ label: string; grade: string; priceBand: string; reason: string }> = [];

  for (let i = 0; i < mSnap.rows.length; i++) {
    const row = mSnap.rows[i]!;
    const sIdx = row[0];
    const s = stations.list[sIdx];
    if (!s || s.status !== "active" || s.isFlagged) continue;

    const rLane = LANE_NAMES[row[3]] ?? "standard";
    const rKind = KIND_NAMES[row[4]] ?? "token";
    const evStRow = lookupEvidenceStation(evidenceStations, s.domainLower);
    const { effectiveTopupPrice, scale: fxScale } = resolveCorrectedTopupScale(s.topupPrice, evStRow);
    const inCny = scaleOptCny(row[5], fxScale, 4);
    const outCny = scaleOptCny(row[6], fxScale, 4);
    const cacheCny = scaleOptCny(row[7], fxScale, 4);
    const callCny = scaleOptCny(row[8], fxScale, 4);
    const isFree = row[11] === 1;
    let monCny = scaleOptCny(row[9], fxScale, 2);
    // Recompute missing-cache token monthly cost on the fly so legacy snapshot rows with guessed 0.1x cache match PriceDisclosurePanel.
    if (rKind === "token" && !isFree && inCny != null && inCny > 0 && cacheCny == null) {
      const recomputed = monthlyEstimateCny(inCny, outCny, null);
      if (recomputed != null) monCny = Math.round(recomputed * 100) / 100;
    }
    let rateEval = rateEvalCache.get(sIdx);
    if (!rateEval) {
      rateEval = evaluateRateEvidence({
        ev: evStRow,
        topupPrice: effectiveTopupPrice,
        fetchedAt: pickFreshestTimestamp(s.fetchedAt, evStRow?.fetchedAt),
      });
      rateEvalCache.set(sIdx, rateEval);
    }
    const rowRateGrade = rateEval.rateGrade;
    // L-D rates cannot claim savings; everything else is measured against the official API monthly estimate.
    const savPct = rowRateGrade === "L-D" ? null : calcSavingsVsOfficialPct(monCny, officialMonthlyCny);
    const isUnsafeRateForMarquee = rowRateGrade === "L-D";

    const matchesKpiLane = lane === "all" || rLane === lane;
    const matchesKpiKind =
      kind === "token"
        ? rKind === "token" && monCny != null
        : kind === "call"
          ? rKind === "call" && callCny != null
          : (rKind === "token" && monCny != null) || (rKind === "call" && callCny != null);

    if (shieldCtx?.active && floor) {
      const verdict = evaluateQuoteShield(shieldCtx.policy, s.domainLower, monCny, isFree, floor, callCny);
      const isGloballyShielded = isDomainInShieldSet(s.domainLower, shieldCtx.policy, globalShield);
      if (verdict.shielded || isGloballyShielded) {
        if (matchesKpiLane && matchesKpiKind && !shieldedStations.has(sIdx)) {
          shieldedStations.add(sIdx);
          if (shieldCtx.policy.mode === "masked_rows" && maskedPreviewRows.length < 3 && (monCny != null || callCny != null)) {
            const reasonCode = verdict.reason ?? globalShield.reasons.get(s.domainLower) ?? "below_market_floor";
            maskedPreviewRows.push({
              label: `受保护低价渠道 #${maskedPreviewRows.length + 1}`,
              grade: s.grade,
              priceBand:
                monCny != null
                  ? monCny < 1
                    ? "< ¥1/月"
                    : "低于市场稳定基准"
                  : "< ¥0.05/次",
              reason:
                reasonCode === "blacklist"
                  ? "敏感渠道保护"
                  : "显著低于市场均价",
            });
          }
        }
        continue;
      }
      // Low-price risk observation zone: flagged but still fully visible to everyone.
      if (
        (verdict.watch || isDomainInWatchSet(s.domainLower, shieldCtx.policy, globalShield)) &&
        matchesKpiLane &&
        matchesKpiKind
      ) {
        watchStations.add(s.domainLower);
      }
    }

    // Top traffic standard station
    if (rLane === "standard" && s.trafficRank != null) {
      if (!topTraffic || s.trafficRank < topTraffic.rank) {
        topTraffic = { name: s.name, rank: s.trafficRank };
      }
    }

    // Marquee candidate (standard token with monthlyCny, non-L2!, excluding unverified USD FX conflicts)
    if (
      rLane === "standard" &&
      rKind === "token" &&
      monCny != null &&
      s.verifLevel !== "L2!" &&
      !isUnsafeRateForMarquee
    ) {
      const prevM = marqueeBest.get(sIdx);
      if (!prevM || monCny < prevM.mon) {
        marqueeBest.set(sIdx, { s, mon: monCny, sav: savPct, inCny, outCny });
      }
    }

    // KPI scope check
    if (matchesKpiLane && matchesKpiKind && !kpiSeen.has(sIdx)) {
      kpiSeen.add(sIdx);
      if (s.verifLevel === "L2+" || s.verifLevel === "L4+") kpiVerified++;
      if (resolveMarketFreeEligible(s, evStRow)) kpiFree++;
      if (isCapVerifiedPass(lookupDossierExtra(dossierExtraMap, s.domainLower, s.domain)?.capability)) {
        modelCapVerified++;
      }
      const tl = getTrustLayer(s.domainLower);
      if (tl) {
        if (tl.tierLevel >= 2) liveProbedCount++;
        if (tl.antiDowngradeStatus === "pass") antiDowngradePassCount++;
        if (isHardRedFlagTrustLayer(tl)) caughtRedFlagCount++;
      }
    }

    // Full query filters
    if (onlyClean) {
      if (rLane !== "standard" || s.hasCaveatGroups) continue;
    } else if (!matchesKpiLane) {
      continue;
    }
    if (!matchesKpiKind) continue;
    if (onlyVerified && s.verifLevel !== "L2+" && s.verifLevel !== "L4+") continue;
    if (onlyFree && !resolveMarketFreeEligible(s, evStRow)) continue;
    if (onlyWeb && !s.hasWebChat) continue;
    if (onlyCache && cacheCny == null) continue;
    if (onlyClaudeCode && !s.hasAnthropic) continue;
    if (onlyCapVerified && !isCapVerifiedPass(lookupDossierExtra(dossierExtraMap, s.domainLower, s.domain)?.capability)) {
      continue;
    }
    const rowTrustLayer = getTrustLayer(s.domainLower);
    if (onlyAntiDowngrade && rowTrustLayer?.antiDowngradeStatus !== "pass") continue;
    const hasQualLiveBench = Boolean(
      (liveBenchSnap.byDomain.get(s.domainLower)?.probe?.n7d ?? 0) >= 6 &&
        (liveBenchSnap.byDomain.get(s.domainLower)?.probe?.sr7d ?? 0) >= 85,
    );
    if (onlyLiveProbed && (rowTrustLayer?.tierLevel ?? 0) < 2 && !hasQualLiveBench) continue;
    if (hideTrapGroups) {
      const evModRow = lookupEvidenceModel(evidenceModel, s.domainLower);
      if (isWholesaleTrap(row[1], evModRow?.[0] ?? "")) continue;
    }
    if (minPrice !== null && (monCny == null || monCny < minPrice)) continue;
    if (maxPrice !== null && (monCny == null || monCny > maxPrice)) continue;
    if (maxInput !== null && (inCny == null || inCny > maxInput)) continue;
    if (maxOutput !== null && (outCny == null || outCny > maxOutput)) continue;
    if (maxCache !== null && (cacheCny == null || cacheCny > maxCache)) continue;
    if (maxTopup !== null && (effectiveTopupPrice == null || effectiveTopupPrice > maxTopup)) continue;
    if (budget === "m10" && (monCny == null || monCny > 10)) continue;
    if (budget === "m30" && (monCny == null || monCny > 30)) continue;
    if (budget === "m60" && (monCny == null || monCny > 60)) continue;
    if (budget === "d30" && (savPct == null || savPct < 70)) continue;
    if (budget === "d50" && (savPct == null || savPct < 50)) continue;
    if (q && !s.domainLower.includes(q) && !s.nameLower.includes(q)) continue;

    const pickKey =
      sort === "input"
        ? (inCny ?? 999999999)
        : sort === "output"
          ? (outCny ?? 999999999)
          : sort === "cache"
            ? (cacheCny ?? 999999999)
            : (monCny ?? callCny ?? inCny ?? 999999999);

    const prev = perStationBest.get(sIdx);
    if (!prev || pickKey < prev.pickKey) {
      // USD_FX_CONFLICT is priced at the WORST plausible rate for zone / score, and L-D unverified
      // rows are guarded from false extreme-low-risk labeling / scene exclusion.
      const { priceZone, monRisk, callRisk } = classifyGuardedPriceZone(monCny, activeMedianCny, {
        isFree,
        kind: rKind,
        callCny,
        rateGrade: rowRateGrade,
        rateFlag: evStRow?.rateFlag ?? null,
        rateExtracted: evStRow?.rateExtracted ?? null,
        topupPrice: effectiveTopupPrice,
      });
      const probe = evaluateModelProbeEvidence({
        modelSlug: activeFlagship.slug,
        canonical: activeFlagship.canonical,
        verifLevel: s.verifLevel,
        verifications: verifTuplesToRecords(lookupDomainVerifications(core.verifications, s.domain)),
      });
      const valueScore = computeValueScore({
        uptime30d: s.uptime30d,
        hasModelProbedTtft: probe.hasModelProbedTtft,
        modelTtftMs: probe.modelProbedTtftMs,
        hasModelVerified: probe.hasModelVerified,
        uptimeSamples: countHeartbeatSamples(s.hbStrip),
        isRateUnverified: rowRateGrade === "L-D",
        monthlyCny: monRisk,
        medianMonthlyCny: activeMedianCny,
        callCny: callRisk,
        kind: rKind,
        isFree,
        verifLevel: s.verifLevel,
        domainAgeDays: s.domainAgeDays,
        score: s.score,
        isFlagged: s.isFlagged,
        hasCaveatGroups: s.hasCaveatGroups,
        priceZone,
      });
      perStationBest.set(sIdx, {
        s,
        groupName: row[1],
        groupRatio: row[2] ?? 1,
        lane: rLane,
        kind: rKind,
        inputCny: inCny,
        outputCny: outCny,
        cacheCny,
        callCny,
        monthlyCny: monCny,
        savingsPct: savPct,
        isFree,
        priceZone,
        valueScore,
        rateGrade: rowRateGrade,
        pickKey,
        mirrorCount: 1,
      });
    }
  }

  let deduped: MarketCandidate[];
  if (dedup) {
    const byBrand = new Map<string, MarketCandidate[]>();
    for (const c of perStationBest.values()) {
      const list = byBrand.get(c.s.brandKey);
      if (list) list.push(c);
      else byBrand.set(c.s.brandKey, [c]);
    }
    deduped = [];
    for (const grp of byBrand.values()) {
      if (grp.length > 1) {
        grp.sort((a, b) => compareMarketCandidates(a, b, sort, dir));
      }
      const winner = grp[0]!;
      winner.mirrorCount = grp.length;
      deduped.push(winner);
    }
  } else {
    deduped = Array.from(perStationBest.values());
  }

  // Compute priceZoneCounts across deduped matched stations BEFORE applying scene filter
  const priceZoneCounts: PriceZoneCounts = {
    "extreme-low-risk": 0,
    "low-watch": 0,
    mainstream: 0,
    premium: 0,
    free: 0,
  };
  for (const c of deduped) {
    priceZoneCounts[c.priceZone] += 1;
  }

  const sceneMatched = deduped.filter((c) => {
    const gov = resolveStationGovernanceMeta(c.s.domain, partnerMap);
    if (minUptime !== null && minUptime > 0 && (c.s.uptime30d == null || c.s.uptime30d < minUptime)) {
      return false;
    }
    if (requiresInvoice && !gov.supportsInvoice) {
      return false;
    }
    if (onlyPartner && gov.partnerTier === "standard") {
      return false;
    }
    return matchesMarketScene(sceneApplied, {
      uptime30d: c.s.uptime30d,
      score: c.s.score,
      priceZone: c.priceZone,
      isFlagged: c.s.isFlagged,
      hasFree: resolveMarketFreeEligible(c.s, lookupEvidenceStation(evidenceStations, c.s.domainLower)),
      supportsInvoice: gov.supportsInvoice,
    });
  });

  const curatedAll: Array<{
    cand: MarketCandidate;
    curation: RowCurationResult;
    channelTags: ChannelTagId[];
    modelGroups: ModelGroupOffer[];
    dossier: StationDossier | null;
    trustLayer: MarketRowTrustLayer | null;
    isTrapGroup: boolean;
    effectiveHasFree: boolean;
  }> = sceneMatched.map((c) => {
    const evSt = lookupEvidenceStation(evidenceStations, c.s.domainLower);
    const evMod = lookupEvidenceModel(evidenceModel, c.s.domainLower);
    const rawVerifs = lookupDomainVerifications(core.verifications, c.s.domain);
    const effectiveHasFree = resolveMarketHasFree(c.s, evSt);
    const curation = evaluateRowCuration({
      modelSlug: activeFlagship.slug,
      canonical: activeFlagship.canonical,
      verifLevel: c.s.verifLevel,
      verifications: verifTuplesToRecords(rawVerifs),
      uptime30d: c.s.uptime30d,
      medianMs: c.s.medianMs,
      hbStrip: c.s.hbStrip,
      hasFree: effectiveHasFree,
      priceZone: c.priceZone,
      topupPrice: resolveCorrectedTopupScale(c.s.topupPrice, evSt).effectiveTopupPrice,
      minTopupCny: evSt?.minTopupCny ?? null,
      fetchedAt: pickFreshestTimestamp(c.s.fetchedAt, evSt?.fetchedAt),
      rawModelName: evMod?.[0] ?? null,
      defaultGroupAvail: evMod?.[1] ?? null,
      protocols: evMod?.[2] ?? [],
      verifCacheRate: c.s.verifCacheRate,
      evidenceStation: evSt,
    });
    const rowGroupDesc = findGroupDescInSummary(evSt?.groupSummary, c.groupName);
    const channelTags = resolveRowChannelTags({
      modelChannelMask: evMod?.[3] ?? 0,
      rowGroup: c.groupName,
      rowGroupDesc,
      rawModelName: evMod?.[0] ?? activeFlagship.canonical,
      stationChannelMask: evSt?.channelMask ?? 0,
    });
    const modelGroups = evMod?.[4] ?? [];
    const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), c.s.domain);
    const trustLayer = getTrustLayer(c.s.domainLower);
    const isTrapGroup = isWholesaleTrap(c.groupName, evMod?.[0] ?? "");
    return { cand: c, curation, channelTags, modelGroups, dossier, trustLayer, isTrapGroup, effectiveHasFree };
  });

  const vetoMatched = hasAnyVetoFilter(vetoFilters)
    ? curatedAll.filter((x) =>
        matchesVetoFilters(
          {
            passport: x.curation.passport,
            hasFree: x.effectiveHasFree,
            modelVerif: x.curation.modelVerif,
            dossier: x.dossier,
            uptime30d: x.cand.s.uptime30d,
            hbStrip: x.cand.s.hbStrip,
          },
          vetoFilters,
        ),
      )
    : curatedAll;

  // Compute channelTagCounts across scene rows BEFORE applying channel/excludeChannel filters
  const channelTagCounts = countChannelTags(vetoMatched.map((x) => x.channelTags));

  const channelMatched = hasAnyChannelFilter(channelFilters)
    ? vetoMatched.filter((x) => matchesChannelFilters(x.channelTags, x.dossier, channelFilters))
    : vetoMatched;

  const curationSummary = buildCurationSummary(
    channelMatched.map((x) => x.curation),
    activeTier,
  );

  const ranked = channelMatched.filter((x) => matchesCurationTierFilter(x.curation.curationTier, activeTier));
  const isPriceAsc =
    (sort === "price" || sort === "input" || sort === "output" || sort === "cache") && dir === "ASC";
  // `sort=value` always isolates L-D rows after valid quotes (both directions).
  const isolateLd = isPriceAsc || sort === "value";
  const isDefaultTrustSort = sort === "recommend" || sort === "score" || sort === "value";
  const isLiveBenchPrioritySort = isDefaultTrustSort && dir !== "ASC";
  const isQualifiedMarketLive = (domLow: string): boolean => {
    const p = liveBenchSnap.byDomain.get(domLow)?.probe;
    return Boolean(p && p.n7d >= 6 && p.sr7d >= 85);
  };
  ranked.sort((a, b) => {
    if (isDefaultTrustSort) {
      const aRed = isHardRedFlagTrustLayer(a.trustLayer) ? 1 : 0;
      const bRed = isHardRedFlagTrustLayer(b.trustLayer) ? 1 : 0;
      if (aRed !== bRed) return aRed - bRed;
    }
    if (isolateLd) {
      const aLd = a.curation.passport.rateGrade === "L-D" ? 1 : 0;
      const bLd = b.curation.passport.rateGrade === "L-D" ? 1 : 0;
      if (aLd !== bLd) return aLd - bLd;
    }
    if (isLiveBenchPrioritySort) {
      const aLive = isQualifiedMarketLive(a.cand.s.domainLower) && !a.isTrapGroup ? 0 : 1;
      const bLive = isQualifiedMarketLive(b.cand.s.domainLower) && !b.isTrapGroup ? 0 : 1;
      if (aLive !== bLive) return aLive - bLive;
    }
    return compareMarketCandidates(a.cand, b.cand, sort, dir);
  });

  const total = ranked.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const offset = (page - 1) * pageSize;
  const pageSlice = ranked.slice(offset, offset + pageSize);

  // Build marquee candidates prioritized by real popularity (weekly token volume + global traffic rank + catalog scale + reliability)
  const publicTel = await loadPublicTelemetrySnapshot(env);
  const marqueeScored = Array.from(marqueeBest.values())
    .map((m) => {
      const domLow = m.s.domainLower;
      const cleanName = (m.s.name || m.s.domain).trim();
      const telEntry = publicTel[domLow];
      const weekTokens = telEntry && typeof telEntry.weekTokens === "number" && telEntry.weekTokens > 0 ? telEntry.weekTokens : 0;
      const tr = m.s.trafficRank;
      const unstable = (m.s.uptime30d ?? 100) < 90 || m.s.stabilityScore < 60 || m.s.grade === "D" || m.s.score < 58 ? 1 : 0;
      const volBonus =
        weekTokens >= 1e12 ? 42 : weekTokens >= 3e11 ? 34 : weekTokens >= 1e11 ? 26 : weekTokens >= 2e10 ? 18 : 0;
      const trBonus =
        tr != null && tr > 0
          ? tr <= 10_000
            ? 34
            : tr <= 50_000
              ? 26
              : tr <= 150_000
                ? 18
                : tr <= 500_000
                  ? 12
                  : tr <= 2_000_000
                    ? 6
                    : 0
          : 0;
      const scaleBonus =
        (m.s.modelCount >= 300 ? 10 : m.s.modelCount >= 150 ? 7 : m.s.modelCount >= 80 ? 4 : m.s.modelCount >= 30 ? 1 : -4) +
        ((m.s.domainAgeDays ?? 0) >= 730 ? 6 : (m.s.domainAgeDays ?? 0) >= 365 ? 3 : 0);
      const verifBonus = m.s.verifLevel === "L4+" ? 10 : m.s.verifLevel === "L2+" ? 6 : 0;
      const upBonus =
        m.s.uptime30d != null
          ? m.s.uptime30d >= 99
            ? 4
            : m.s.uptime30d >= 95
              ? 2
              : 0
          : -3;
      const rawDomainPenalty =
        cleanName.toLowerCase() === domLow || /^(api|us|relay|newapi|cf|www)\./i.test(cleanName) ? -14 : 0;
      const hasPopSignal = volBonus > 0 || trBonus >= 12 ? 0 : 1;
      const rankScore =
        volBonus + trBonus + scaleBonus + m.s.score * 0.45 + verifBonus + upBonus + rawDomainPenalty - (m.s.hasCaveatGroups ? 2 : 0);
      return { m, unstable, hasPopSignal, rankScore };
    })
    .sort(
      (a, b) =>
        a.unstable - b.unstable ||
        a.hasPopSignal - b.hasPopSignal ||
        b.rankScore - a.rankScore ||
        b.m.s.modelCount - a.m.s.modelCount ||
        b.m.s.score - a.m.s.score ||
        (a.m.s.trafficRank ?? 99999999) - (b.m.s.trafficRank ?? 99999999) ||
        a.m.s.domain.localeCompare(b.m.s.domain),
    )
    .slice(0, 160)
    .map(({ m }) => ({
      domain: m.s.domain,
      name: m.s.name,
      score: m.s.score,
      grade: m.s.grade,
      verif_level: m.s.verifLevel,
      uptime_30d: m.s.uptime30d,
      median_ms: m.s.medianMs,
      topup_price: resolveCorrectedTopupScale(m.s.topupPrice, lookupEvidenceStation(evidenceStations, m.s.domainLower)).effectiveTopupPrice,
      has_free: m.s.hasFree ? 1 : 0,
      model_count: m.s.modelCount,
      brand_cluster: m.s.brandCluster,
      monthly_cny: m.mon,
      savings_pct: m.sav,
      input_cny: m.inCny,
      output_cny: m.outCny,
    }));

  const rawDeals = core.changes
    .filter((ch) => {
      if (!(ch[5] === "down" && ch[6] != null && ch[7] != null && ch[8] != null && ch[6] > 0 && ch[7] > 0 && ch[7] < ch[6] && ch[8] < -5)) {
        return false;
      }
      if (shieldCtx?.active) {
        if (isDomainInShieldSet(ch[1], shieldCtx.policy, globalShield)) {
          return false;
        }
      }
      return true;
    })
    .slice(0, 120)
    .map((ch) => ({
      station_domain: ch[1],
      station_name: ch[2],
      model_slug: ch[3],
      model_name: ch[4],
      old_in_cny: ch[6],
      new_in_cny: ch[7],
      pct_delta: ch[8],
      occurred_at: ch[9],
    }));

  const [rows, marqueeStations, recentDeals] = await Promise.all([
    Promise.all(
      pageSlice.map(async ({ cand: r, curation, channelTags, modelGroups, dossier, trustLayer, isTrapGroup, effectiveHasFree }) => {
        const dims = (r.s.dimsCompact || "50,50,50,50,50,50,50").split(",").map((x) => Number(x) || 50);
        const safeSav = clampPaidSavingsPct(r.savingsPct, r.monthlyCny, safePlan);
        const effTopup = resolveCorrectedTopupScale(r.s.topupPrice, lookupEvidenceStation(evidenceStations, r.s.domainLower)).effectiveTopupPrice;
        const truth = buildRowTruthExtras(curation, {
          inputCny: r.inputCny,
          outputCny: r.outputCny,
          monthlyCny: r.monthlyCny,
          topupPrice: effTopup,
          officialMonthlyCny,
        });
        const siteToken = await encodeSiteToken(r.s.domain, env);
        const maskedDomain = maskDomain(r.s.domain);
        const gov = resolveStationGovernanceMeta(r.s.domain, partnerMap);
        const verifReports = mapVerifTuplesToReports(
          lookupDomainVerifications(core.verifications, r.s.domain),
          activeFlagship.slug,
          activeFlagship.canonical,
          3,
        );
        const ptResolved = resolvePublicTelemetryForModel(
          publicTelemetryByDomain[r.s.domainLower],
          activeFlagship.slug,
        );
        const publicTelemetry =
          ptResolved &&
          (ptResolved.perf24hReqs != null ||
            ptResolved.perf24hSr != null ||
            ptResolved.weekTokens != null ||
            ptResolved.modelWeekTokens != null ||
            ptResolved.totalUsers != null ||
            ptResolved.modelPerf24h != null)
            ? {
                observedAt: ptResolved.observedAt ?? null,
                perf24hReqs: ptResolved.perf24hReqs,
                perf24hSr: ptResolved.perf24hSr,
                weekTokens: ptResolved.weekTokens,
                modelWeekTokens: ptResolved.modelWeekTokens,
                totalUsers: ptResolved.totalUsers,
                modelPerf24h: ptResolved.modelPerf24h,
              }
            : null;
        return {
          domain: maskedDomain,
          siteToken,
          domainMasked: maskedDomain,
          name: r.s.name,
          grade: r.s.grade,
          score: r.s.score,
          valueScore: r.valueScore,
          verifLevel: r.s.verifLevel,
          isFlagged: r.s.isFlagged,
          isSelfOperated: gov.isSelfOperated,
          isAffiliatePartner: gov.isAffiliatePartner,
          partnerTier: gov.partnerTier,
          supportsInvoice: gov.supportsInvoice,
          supportsContract: gov.supportsContract,
          supportsSla: gov.supportsSla,
          lowPriceWatch: watchStations.has(r.s.domainLower),
          uptime30d: r.s.uptime30d,
          medianMs: r.s.medianMs,
          p90Ms: r.s.p90Ms,
          hbStrip: r.s.hbStrip,
          publicTelemetry,
          trafficRank: r.s.trafficRank,
          domainAgeDays: r.s.domainAgeDays,
          modelCount: r.s.modelCount,
          groupCount: r.s.groupCount,
          hasFree: effectiveHasFree,
          hasWebChat: r.s.hasWebChat,
          hasCaveatGroups: r.s.hasCaveatGroups,
          hasAnthropic: r.s.hasAnthropic,
          topupPrice: effTopup,
          minTopupCny: curation.minTopupCny,
          trialBadge: curation.trialBadge,
          modelVerif: curation.modelVerif,
          verifReports,
          activity24h: curation.activity24h,
          ...truth,
          curationTier: curation.curationTier,
          curationReasons: curation.curationReasons,
          passport: sanitizePassportForPublic(curation.passport),
          channelTags,
          modelGroups,
          dossier,
          intelSignals: buildMarketIntelSignals(
            dossierExtraMap[r.s.domainLower] ?? dossierExtraMap[r.s.domain],
          ),
          ...(trustLayer ? { trustLayer } : {}),
          ...(isTrapGroup ? { isTrapGroup: true } : {}),
          cacheCoverage: r.s.cacheCoverage,
          mirrorCount: dedup ? r.mirrorCount : 1,
          mirrorDomains: [] as string[],
          verifTps: r.s.verifTps,
          verifTtftMs: r.s.verifTtftMs,
          verifCacheRate: r.s.verifCacheRate,
          liveBench: liveBenchSnap.byDomain.get(r.s.domainLower) ?? null,
          dims,
          reviewCount: r.s.reviewCount,
          reviewAvg: r.s.reviewAvg,
          quote: {
            modelSlug: activeFlagship.slug,
            rawModelName: curation.rawModelName,
            rawModelAliasMismatch: curation.rawModelAliasMismatch,
            defaultGroupAvailable: curation.defaultGroupAvailable,
            protocols: curation.protocols,
            fetchedAt: curation.fetchedAt,
            groupName: r.groupName,
            groupRatio: r.groupRatio,
            lane: r.lane,
            kind: r.kind,
            priceZone: r.priceZone,
            inputCny: r.inputCny,
            outputCny: r.outputCny,
            cacheCny: r.cacheCny,
            callCny: r.callCny,
            monthlyCny: r.monthlyCny,
            savingsPct: safeSav,
            isFree: r.isFree,
          },
        };
      }),
    ),
    Promise.all(
      dedupeMarqueeStations(marqueeScored, safePlan, officialMonthlyCny).map(async (m) => ({
        ...m,
        siteToken: await encodeSiteToken(m.domain, env),
        domain: maskDomain(m.domain),
      })),
    ),
    Promise.all(
      dedupeRecentDeals(rawDeals).map(async (d) => ({
        ...d,
        siteToken: await encodeSiteToken(d.stationDomain, env),
        stationDomain: maskDomain(d.stationDomain),
      })),
    ),
  ]);

  const famMap = new Map(core.families.map((x) => [x.id, x.count]));
  const families = ["all", "claude", "deepseek", "gpt", "gemini", "qwen", "grok", "glm", "minimax", "kimi"].map(
    (id) => ({
      id,
      label: FAMILY_LABELS[id] || id,
      count: id === "all" ? core.corpus.totalModels : (famMap.get(id) ?? 0),
    }),
  );

  return {
    ok: true as const,
    model: { ...activeFlagship, officialMonthlyCny, traffic: publicModelTraffic(modelTraffic[activeFlagship.slug]) },
    flagships: core.flagships.map((f) => ({
      ...f,
      officialMonthlyCny: calcOfficialMonthlyCny(f.officialInCny, f.officialOutCny, f.officialCacheCny),
    })),
    families,
    kpis: {
      totalMatched: kpiSeen.size || total,
      medianMonthlyCny: activeFlagship.medianMonthlyCny,
      medianSavingsPct: calcSavingsVsOfficialPct(activeFlagship.medianMonthlyCny, officialMonthlyCny),
      topTrafficName: topTraffic?.name ?? null,
      topTrafficRank: topTraffic?.rank ?? null,
      verifiedCount: kpiVerified,
      freeCount: kpiFree,
      flaggedCount: core.corpus.flaggedStations,
    },
    corpus: {
      totalIndexed: core.corpus.totalIndexed,
      activeGateways: core.corpus.activeGateways,
      pricedStations: core.corpus.pricedStations,
      gatewayWithGroups: core.corpus.gatewayWithGroups ?? 0,
      totalModels: core.corpus.totalModels,
      verifiedStations: core.corpus.verifiedStations,
      flaggedStations: core.corpus.flaggedStations,
    },
    pagination: { page, pageSize, total, totalPages },
    rows,
    marqueeStations,
    recentDeals,
    updatedAt: core.updatedAt || null,
    curationSummary,
    sceneApplied,
    priceZoneCounts,
    channelTagCounts,
    probeHighlights: {
      modelCapVerified,
      ...globalProbeStats,
    },
    trustSummary: {
      liveProbedCount,
      antiDowngradePassCount,
      caughtRedFlagCount,
    },
    ...(shieldCtx
      ? {
          priceShield: buildPublicShieldMeta(shieldCtx, {
            shieldedCount: shieldedStations.size,
            lowPriceWatchCount: watchStations.size,
            floorBasis: floor?.basis ?? "none",
            effectiveFloorCny: floor && floor.effectiveFloorCny > 0 ? floor.effectiveFloorCny : null,
          }),
          ...(shieldCtx.active && shieldCtx.policy.mode === "masked_rows" && maskedPreviewRows.length > 0
            ? { maskedPreviewRows }
            : {}),
        }
      : {}),
  };
}

/**
 * Serves `/api/v1/market/row-detail` (L2 progressive price disclosure) from snapshots for flagship models.
 */
export async function queryMarketRowDetailFromSnapshot(
  env: Env,
  domain: string,
  rawModel: string,
  shieldCtx?: ShieldRequestContext,
): Promise<Record<string, unknown> | null> {
  const [core, stations] = await Promise.all([loadCoreSnapshot(env), loadStationsSnapshot(env)]);
  if (!core || !stations) return null;

  const st = stations.byDomain.get(domain.toLowerCase());
  if (!st) return null;

  const targetLower = rawModel.trim().toLowerCase();
  const flagship = core.flagships.find(
    (f) => f.slug.toLowerCase() === targetLower || f.canonical.toLowerCase() === targetLower,
  );
  if (!flagship) return null;

  const [mSnap, globalShield, evidenceStations] = await Promise.all([
    loadMarketQuotesSnapshot(env, flagship.slug),
    shieldCtx?.active
      ? getGlobalShieldedDomains(env, shieldCtx.policy)
      : Promise.resolve({ domains: new Set<string>(), reasons: new Map<string, string>() }),
    loadEvidenceStations(env),
  ]);
  if (!mSnap) return null;

  const evSt = lookupEvidenceStation(evidenceStations, st.domainLower);
  const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), st.domain);

  const planCny = Number(env.OFFICIAL_PLAN_CNY || OFFICIAL_PLAN_CNY) || OFFICIAL_PLAN_CNY;
  const detailOfficialMonthly = calcOfficialMonthlyCny(
    flagship.officialInCny,
    flagship.officialOutCny,
    flagship.officialCacheCny,
  );
  const { effectiveTopupPrice, scale: fxScale } = resolveCorrectedTopupScale(st.topupPrice, evSt);
  const detailRateGrade = evaluateRateEvidence({
    ev: evSt,
    topupPrice: effectiveTopupPrice,
    fetchedAt: pickFreshestTimestamp(st.fetchedAt, evSt?.fetchedAt),
  }).rateGrade;
  const laneOrder: Record<string, number> = { standard: 0, caveat: 1, welfare: 2 };

  const quotes = mSnap.rows
    .filter((r) => r[0] === st.idx)
    .map((r) => {
      const lane = LANE_NAMES[r[3]] ?? "standard";
      const kind = KIND_NAMES[r[4]] ?? "token";
      const isFree = r[11] === 1;
      const inCny = scaleOptCny(r[5], fxScale, 4);
      const outCny = scaleOptCny(r[6], fxScale, 4);
      const cacheCny = scaleOptCny(r[7], fxScale, 4);
      const callCny = scaleOptCny(r[8], fxScale, 4);
      let mon = scaleOptCny(r[9], fxScale, 2);
      if (kind === "token" && !isFree && inCny != null && inCny > 0 && cacheCny == null) {
        const recomputed = monthlyEstimateCny(inCny, outCny, null);
        if (recomputed != null) mon = Math.round(recomputed * 100) / 100;
      }
      const gDesc = findGroupDescInSummary(evSt?.groupSummary, r[1]);
      return {
        groupName: r[1],
        groupRatio: r[2] ?? 1,
        lane,
        kind,
        inputCny: inCny,
        outputCny: outCny,
        cacheCny,
        callCny,
        monthlyCny: mon,
        savingsPct:
          detailRateGrade === "L-D"
            ? null
            : clampPaidSavingsPct(calcSavingsVsOfficialPct(mon, detailOfficialMonthly), mon, planCny),
        isFree,
        isAnomaly: false,
        channelTags: extractChannelTagsFromText([r[1], gDesc, flagship.canonical].filter(Boolean).join(" ")),
      };
    })
    .sort(
      (a, b) =>
        (laneOrder[a.lane] ?? 3) - (laneOrder[b.lane] ?? 3) ||
        (a.monthlyCny ?? a.callCny ?? a.inputCny ?? 999999) - (b.monthlyCny ?? b.callCny ?? b.inputCny ?? 999999),
    );

  // Build mirror cluster siblings from stations snapshot (excluding shielded siblings)
  const isClustered = st.brandKey.startsWith("b:");
  const mirrorStations = isClustered
    ? stations.list
        .filter(
          (x) =>
            x.status === "active" &&
            !x.isFlagged &&
            x.brandKey === st.brandKey &&
            !(shieldCtx?.active && x.domainLower !== st.domainLower && isDomainInShieldSet(x.domainLower, shieldCtx.policy, globalShield)),
        )
        .sort((a, b) => (a.domain === st.domain ? -1 : b.domain === st.domain ? 1 : b.score - a.score))
        .slice(0, 20)
    : [st];

  const minMonByIdx = new Map<number, number>();
  for (const r of mSnap.rows) {
    if (r[4] === 0 && r[9] != null) {
      const cur = minMonByIdx.get(r[0]);
      if (cur == null || r[9] < cur) minMonByIdx.set(r[0], r[9]);
    }
  }

  const [siteToken, mirrors] = await Promise.all([
    encodeSiteToken(st.domain, env),
    Promise.all(
      mirrorStations.map(async (m) => ({
        domain: maskDomain(m.domain),
        siteToken: await encodeSiteToken(m.domain, env),
        name: m.name,
        score: m.score,
        uptime30d: m.uptime30d,
        medianMs: m.medianMs,
        monthlyCny: minMonByIdx.get(m.idx) ?? null,
      })),
    ),
  ]);

  const maskedDomain = maskDomain(st.domain);
  return {
    ok: true as const,
    domain: maskedDomain,
    siteToken,
    modelSlug: flagship.slug,
    station: {
      domain: maskedDomain,
      siteToken,
      name: st.name,
      topupPrice: effectiveTopupPrice,
      topupNote: st.topupNote,
      offPct: st.offPct,
      hasAnthropic: st.hasAnthropic,
      cacheCoverage: st.cacheCoverage,
      verifCacheRate: st.verifCacheRate,
      channelTags: dossier?.channelTags ?? [],
      dossier,
    },
    official: {
      inCny: flagship.officialInCny,
      outCny: flagship.officialOutCny,
      cacheCny: flagship.officialCacheCny,
    },
    quotes,
    groups: quotes.map((q) => ({ name: q.groupName, ratio: q.groupRatio, selectable: true })),
    mirrors,
    priceHistory: [] as Array<{ day: string; price: number }>,
  };
}

function buildEasyRatingSnap(r: SnapStation): { stars: number; label: string; tone: "ok" | "blue" | "warn" | "bad"; hint: string } {
  const isProbed = r.verifLevel === "L2+" || r.verifLevel === "L4+";
  const isUnstable = (r.uptime30d != null && r.uptime30d < 92) || r.stabilityScore < 75;
  const isSlow = (r.medianMs != null && r.medianMs > 3000) || (r.verifTtftMs != null && r.verifTtftMs > 3000);
  if (isProbed && !isUnstable) {
    if (isSlow) {
      return { stars: 3.6, label: "实测偏慢", tone: "warn", hint: "虽有外部真伪核验，但近期响应超过 3 秒，建议先小额试用" };
    }
    const fastBonus = r.verifTtftMs != null && r.verifTtftMs <= 1500 ? 0.2 : 0;
    const scaleBonus = r.trafficRank != null && r.trafficRank <= 500_000 ? 0.1 : 0;
    const cleanBonus = !r.hasCaveatGroups ? 0.1 : 0;
    const stars = Math.min(
      4.9,
      Math.max(4.4, Math.round((4.3 + Math.max(0, r.score - 70) * 0.025 + fastBonus + scaleBonus + cleanBonus) * 10) / 10),
    );
    return { stars, label: "实测靠谱", tone: "ok", hint: "已通过真实对话实测，近期在线率与响应速度均达标" };
  }
  if (isUnstable) {
    return { stars: 2.9, label: "近期波动", tone: "bad", hint: "近期出现掉线或大幅涨价记录，建议先小额试用" };
  }
  if (r.hasCaveatGroups) {
    const base = r.trafficRank && r.trafficRank <= 500_000 ? 3.9 : 3.6;
    return {
      stars: isSlow ? Math.max(3.1, base - 0.3) : base,
      label: "留意分组",
      tone: "warn",
      hint: "含低价特惠或逆向分组，下单前务必核对所选分组",
    };
  }
  if (r.trafficRank && r.trafficRank <= 500_000 && !isSlow) {
    return { stars: 4.3, label: "热门老牌", tone: "blue", hint: "公网访问规模较大且近期稳定，但尚未完成独立真伪实测" };
  }
  if (isSlow) {
    return { stars: 3.4, label: "响应偏慢", tone: "warn", hint: "巡检延迟偏高，日常重度对话可能卡顿" };
  }
  const stars = Math.min(4.2, Math.max(3.4, Math.round((3.2 + r.score * 0.011) * 10) / 10));
  return { stars, label: "正常可用", tone: "blue", hint: "基于 30 天公开巡检与价目透明度评估，建议带 Key 实测后再大额充值" };
}

function lbRecommendTier(s: SnapStation): number {
  const isVer = s.verifLevel === "L2+" || s.verifLevel === "L4+";
  if (
    isVer &&
    s.score >= 70 &&
    (s.uptime30d ?? 100) >= 95 &&
    (s.medianMs ?? 1500) <= 2500 &&
    (s.verifTtftMs ?? 1500) <= 2500 &&
    s.modelCount >= 30 &&
    !s.hasCaveatGroups &&
    (s.claudeMon ?? 99) >= 8 &&
    (s.gptMon ?? 99) >= 5
  ) {
    return 0;
  }
  if (
    s.score >= 70 &&
    (s.uptime30d ?? 0) >= 97 &&
    (s.medianMs ?? 2000) <= 2500 &&
    s.modelCount >= 30 &&
    !s.hasCaveatGroups &&
    (s.claudeMon ?? 99) >= 8 &&
    (s.gptMon ?? 99) >= 5
  ) {
    return 1;
  }
  if (s.score >= 66 && (s.uptime30d ?? 0) >= 95 && (s.medianMs ?? 2500) <= 3000 && s.modelCount >= 25) {
    return 2;
  }
  return 3;
}

const LB_LOWER_BETTER = new Set(["scale", "claude", "gpt", "deepseek", "topup", "speed"]);

/**
 * Serves `/api/v1/leaderboard` completely from in-memory snapshots (0 D1 reads).
 */
export async function queryLeaderboardFromSnapshot(
  env: Env,
  query: Record<string, string | undefined>,
  tier: "priced" | "verified" | "gateway" | "flagged",
  page: number,
  pageSize: number,
  shieldCtx?: ShieldRequestContext,
): Promise<Record<string, unknown> | null> {
  const [core, stations, evidenceStations, charityProofSnap, liveBenchSnap, lbPartnerMap, publicTelemetryByDomain] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    loadEvidenceStations(env),
    loadCharityProofSnapshot(env),
    loadLiveBenchSnapshot(env),
    loadPartnerRegistry(env),
    loadPublicTelemetrySnapshot(env).catch(() => ({} as Record<string, never>)),
  ]);
  if (!core || !stations) return null;

  const isQualifiedLiveBench = (domLow: string): boolean => {
    const p = liveBenchSnap.byDomain.get(domLow)?.probe;
    return Boolean(p && p.n7d >= 6 && p.sr7d >= 85);
  };
  const maxLiveCachePct = (domLow: string): number | null => {
    const p = liveBenchSnap.byDomain.get(domLow)?.probe;
    if (!p) return null;
    const vals = [p.cacheGpt, p.cacheClaude].filter((v): v is number => typeof v === "number" && v > 0);
    return vals.length > 0 ? Math.max(...vals) : null;
  };

  const globalShield = shieldCtx?.active
    ? await getGlobalShieldedDomains(env, shieldCtx.policy)
    : { domains: new Set<string>(), reasons: new Map<string, string>() };
  let shieldedCount = 0;

  const sort = (query.sort || "recommend").trim().toLowerCase();
  const rawDir = (query.dir || "").trim().toLowerCase();
  const dir: "ASC" | "DESC" =
    rawDir === "asc" ? "ASC" : rawDir === "desc" ? "DESC" : LB_LOWER_BETTER.has(sort) ? "ASC" : "DESC";

  const channelFilters = parseChannelFilters(query);

  const maxClaude = parseOptNum(query.maxClaude);
  const maxGpt = parseOptNum(query.maxGpt);
  const maxDs = parseOptNum(query.maxDs);
  const maxTopup = parseOptNum(query.maxTopup);
  const onlyVerified = query.onlyVerified === "1";
  const onlyClean = query.onlyClean === "1";
  const onlyFree = query.onlyFree === "1";
  const onlyClaudeCode = query.onlyClaudeCode === "1";
  const onlyCache = query.onlyCache === "1";
  const q = (query.q || "").trim().toLowerCase();

  let pricedTotal = 0;
  let rankedScaleCnt = 0;
  let cacheReadyCnt = 0;
  let stableCnt = 0;

  const filtered: SnapStation[] = [];
  for (const s of stations.list) {
    if (shieldCtx?.active && isDomainInShieldSet(s.domainLower, shieldCtx.policy, globalShield)) {
      shieldedCount++;
      continue;
    }
    const isPricedActive =
      s.status === "active" && !s.isFlagged && (s.claudeMon != null || s.gptMon != null || s.dsMon != null);
    if (isPricedActive) {
      pricedTotal++;
      if (s.trafficRank != null) rankedScaleCnt++;
      if ((s.cacheCoverage ?? 0) >= 60 || (s.verifCacheRate ?? 0) >= 0.5 || (maxLiveCachePct(s.domainLower) ?? 0) >= 50) cacheReadyCnt++;
      if ((s.uptime30d ?? 0) >= 98 && (s.medianMs ?? 9999) <= 2500) stableCnt++;
    }

    const hasLiveVerif = s.verifLevel === "L2+" || s.verifLevel === "L4+" || isQualifiedLiveBench(s.domainLower);

    if (tier === "verified") {
      if ((s.status !== "active" && s.status !== "gateway") || s.isFlagged) continue;
      if (!hasLiveVerif) continue;
    } else if (tier === "gateway") {
      if ((s.status !== "active" && s.status !== "gateway") || s.isFlagged) continue;
      if (s.claudeMon != null || s.gptMon != null || s.dsMon != null) continue;
    } else if (tier === "flagged") {
      if (!s.isFlagged) continue;
    } else {
      if (!isPricedActive) continue;
    }

    if (onlyVerified && !hasLiveVerif) continue;
    if (onlyClean && s.hasCaveatGroups) continue;
    if (onlyClaudeCode && !s.hasAnthropic) continue;
    if (onlyCache && !((s.verifCacheRate ?? 0) >= 0.5 || (s.cacheCoverage ?? 0) >= 60 || (maxLiveCachePct(s.domainLower) ?? 0) >= 50)) continue;
    if (maxClaude !== null && (s.claudeMon == null || s.claudeMon > maxClaude)) continue;
    if (maxGpt !== null && (s.gptMon == null || s.gptMon > maxGpt)) continue;
    if (maxDs !== null && (s.dsMon == null || s.dsMon > maxDs)) continue;
    if (maxTopup !== null && (s.topupPrice == null || s.topupPrice > maxTopup)) continue;
    if (q && !s.domainLower.includes(q) && !s.nameLower.includes(q)) continue;

    if (sort === "scale" && s.trafficRank == null) continue;
    if (sort === "claude" && (s.claudeMon == null || s.claudeMon < 2.0)) continue;
    if (sort === "gpt" && (s.gptMon == null || s.gptMon < 1.0)) continue;
    if (sort === "deepseek" && (s.dsMon == null || s.dsMon < 0.2)) continue;
    if (sort === "topup" && s.topupPrice == null) continue;

    filtered.push(s);
  }

  filtered.sort((a, b) => {
    const tie = () => b.score - a.score || a.domain.localeCompare(b.domain);
    if (sort === "scale") return cmpNumNullsLast(a.trafficRank, b.trafficRank, dir) || tie();
    if (sort === "claude") return cmpNumNullsLast(a.claudeMon, b.claudeMon, dir) || tie();
    if (sort === "gpt") return cmpNumNullsLast(a.gptMon, b.gptMon, dir) || tie();
    if (sort === "deepseek") return cmpNumNullsLast(a.dsMon, b.dsMon, dir) || tie();
    if (sort === "topup") return cmpNumNullsLast(a.topupPrice, b.topupPrice, dir) || tie();
    if (sort === "cache") {
      const aLiveC = maxLiveCachePct(a.domainLower);
      const bLiveC = maxLiveCachePct(b.domainLower);
      const aEffC = aLiveC ?? (a.verifCacheRate != null ? a.verifCacheRate * 100 : null);
      const bEffC = bLiveC ?? (b.verifCacheRate != null ? b.verifCacheRate * 100 : null);
      const aHas = aEffC != null || a.cacheCoverage != null;
      const bHas = bEffC != null || b.cacheCoverage != null;
      if (aHas !== bHas) return aHas ? -1 : 1;
      return (
        cmpNumNullsLast(aEffC ?? -1, bEffC ?? -1, dir) ||
        cmpNumNullsLast(a.cacheCoverage ?? -1, b.cacheCoverage ?? -1, dir) ||
        tie()
      );
    }
    if (sort === "models") return (dir === "ASC" ? a.modelCount - b.modelCount : b.modelCount - a.modelCount) || tie();
    if (sort === "uptime") {
      return (
        cmpNumNullsLast(a.uptime30d, b.uptime30d, dir) ||
        (a.medianMs ?? 999999) - (b.medianMs ?? 999999) ||
        tie()
      );
    }
    if (sort === "speed") {
      const aSpd = liveBenchSnap.byDomain.get(a.domainLower)?.probe?.ttftLast ?? a.verifTtftMs ?? a.medianMs;
      const bSpd = liveBenchSnap.byDomain.get(b.domainLower)?.probe?.ttftLast ?? b.verifTtftMs ?? b.medianMs;
      return cmpNumNullsLast(aSpd, bSpd, dir) || tie();
    }
    if (sort === "score") {
      return (
        (dir === "ASC" ? a.score - b.score : b.score - a.score) ||
        (a.trafficRank ?? 99999999) - (b.trafficRank ?? 99999999) ||
        a.domain.localeCompare(b.domain)
      );
    }
    if (sort === "verified") {
      const aLive = isQualifiedLiveBench(a.domainLower);
      const bLive = isQualifiedLiveBench(b.domainLower);
      const aV = aLive || a.verifLevel === "L2+" || a.verifLevel === "L4+";
      const bV = bLive || b.verifLevel === "L2+" || b.verifLevel === "L4+";
      const aTps = liveBenchSnap.byDomain.get(a.domainLower)?.probe?.tps ?? a.verifTps ?? 0;
      const bTps = liveBenchSnap.byDomain.get(b.domainLower)?.probe?.tps ?? b.verifTps ?? 0;
      if (dir === "ASC") {
        return (aV ? 0 : 1) - (bV ? 0 : 1) || aTps - bTps || a.score - b.score || a.domain.localeCompare(b.domain);
      }
      if (aLive !== bLive) return aLive ? -1 : 1;
      const aRank = aV && (a.medianMs ?? 1500) <= 3000 ? 0 : aV ? 1 : 2;
      const bRank = bV && (b.medianMs ?? 1500) <= 3000 ? 0 : bV ? 1 : 2;
      return aRank - bRank || bTps - aTps || tie();
    }

    // Default: recommend
    if (dir === "ASC") {
      return (
        a.score - b.score ||
        a.modelCount - b.modelCount ||
        (b.trafficRank ?? 99999999) - (a.trafficRank ?? 99999999) ||
        a.domain.localeCompare(b.domain)
      );
    }
    if (!onlyFree && (tier === "priced" || tier === "verified")) {
      const aLive = isQualifiedLiveBench(a.domainLower);
      const bLive = isQualifiedLiveBench(b.domainLower);
      if (aLive !== bLive) return aLive ? -1 : 1;
      if (aLive && bLive) {
        const aLb = liveBenchSnap.byDomain.get(a.domainLower);
        const bLb = liveBenchSnap.byDomain.get(b.domainLower);
        const aDualProbe = aLb?.probe?.pGpt && aLb?.probe?.pClaude ? 0 : 1;
        const bDualProbe = bLb?.probe?.pGpt && bLb?.probe?.pClaude ? 0 : 1;
        if (aDualProbe !== bDualProbe) return aDualProbe - bDualProbe;
        const aDualGrp = aLb?.gpt && aLb?.claude ? 0 : 1;
        const bDualGrp = bLb?.gpt && bLb?.claude ? 0 : 1;
        if (aDualGrp !== bDualGrp) return aDualGrp - bDualGrp;
        const aCleanPass =
          (aLb?.probe?.sr7d ?? 0) >= 99 &&
          (!aLb?.probe?.pGpt || aLb.probe.pGpt.pass === aLb.probe.pGpt.tot) &&
          (!aLb?.probe?.pClaude || aLb.probe.pClaude.pass === aLb.probe.pClaude.tot)
            ? 0
            : 1;
        const bCleanPass =
          (bLb?.probe?.sr7d ?? 0) >= 99 &&
          (!bLb?.probe?.pGpt || bLb.probe.pGpt.pass === bLb.probe.pGpt.tot) &&
          (!bLb?.probe?.pClaude || bLb.probe.pClaude.pass === bLb.probe.pClaude.tot)
            ? 0
            : 1;
        if (aCleanPass !== bCleanPass) return aCleanPass - bCleanPass;
        const aCacheCnt = (aLb?.probe?.cacheGpt != null ? 1 : 0) + (aLb?.probe?.cacheClaude != null ? 1 : 0);
        const bCacheCnt = (bLb?.probe?.cacheGpt != null ? 1 : 0) + (bLb?.probe?.cacheClaude != null ? 1 : 0);
        if (aCacheCnt !== bCacheCnt) return bCacheCnt - aCacheCnt;
      }
    }
    const ta = lbRecommendTier(a);
    const tb = lbRecommendTier(b);
    if (ta !== tb) return ta - tb;
    const pa = a.trafficRank != null && a.trafficRank <= 500000 ? 0 : 1;
    const pb = b.trafficRank != null && b.trafficRank <= 500000 ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return (
      b.score - a.score ||
      b.modelCount - a.modelCount ||
      (a.trafficRank ?? 99999999) - (b.trafficRank ?? 99999999) ||
      a.domain.localeCompare(b.domain)
    );
  });

  const effectiveFreeCategory = resolveEffectiveCharityCategory(query.freeCategory, channelFilters.onlyCheckin);
  const effectiveFreeFamily = onlyFree ? parseCharityFreeFamily(query.freeFamily) : "all";
  const nonCheckinChannelFilters = { ...channelFilters, onlyCheckin: false };
  const requireCheckinIntersection = onlyFree && effectiveFreeCategory !== "checkin" && channelFilters.onlyCheckin;

  const enrichedLb = filtered.map((s) => {
    const evSt = lookupEvidenceStation(evidenceStations, s.domainLower);
    const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), s.domain);
    const channelTags = dossier?.channelTags ?? [];
    const charityProof = charityProofSnap.byDomain.get(s.domainLower) ?? null;
    const charityEval = onlyFree
      ? evaluateCharityEligibility(
          dossier,
          evSt,
          charityProof,
          channelFilters.onlyCheckin,
          { dsIn: s.dsIn, claudeIn: s.claudeIn, gptIn: s.gptIn, offPct: s.offPct },
          effectiveFreeCategory,
        )
      : null;
    return { s, evSt, dossier, channelTags, charityProof, charityEval };
  });

  const charityCountBase = onlyFree
    ? enrichedLb.filter((x) => {
        if (requireCheckinIntersection && x.charityEval?.hasCheckin !== true) return false;
        if (
          hasAnyChannelFilter(nonCheckinChannelFilters) &&
          !matchesChannelFilters(x.channelTags, x.dossier, nonCheckinChannelFilters)
        ) {
          return false;
        }
        return true;
      })
    : [];

  const freeFamilyCounts = onlyFree
    ? summarizeCharityFreeFamilyCounts(charityCountBase.map((x) => x.charityEval))
    : undefined;

  const freeCategoryCounts = onlyFree
    ? summarizeCharityCategoryCounts(
        charityCountBase
          .filter((x) => effectiveFreeFamily === "all" || x.charityEval?.freeFamilies.includes(effectiveFreeFamily))
          .map((x) => x.charityEval),
      )
    : undefined;

  const charityEligibleLb = onlyFree
    ? enrichedLb.filter(
        (x) =>
          x.charityEval?.eligible === true &&
          (!requireCheckinIntersection || x.charityEval?.hasCheckin === true) &&
          (effectiveFreeFamily === "all" || x.charityEval?.freeFamilies.includes(effectiveFreeFamily)),
      )
    : enrichedLb;

  if (onlyFree && sort === "recommend" && dir !== "ASC") {
    const familyFlagshipRank = (x: (typeof charityEligibleLb)[number]): number => {
      const fams = x.charityEval?.freeFamilies ?? [];
      const models = (x.charityProof?.freeModels ?? []).map((m) => m.toLowerCase());
      const up = x.s.uptime30d;
      const healthy = up == null || up >= 90;
      if (!healthy) return 4;
      if (effectiveFreeFamily !== "all") {
        // When user explicitly picks a family (e.g. Gemini), prioritize newer/stronger models of THAT family!
        if (effectiveFreeFamily === "gemini") {
          if (models.some((m) => /gemini-4/.test(m))) return 0;
          if (models.some((m) => /gemini-3\.[789]/.test(m))) return 1;
          return 2;
        }
        if (effectiveFreeFamily === "claude") {
          if (models.some((m) => /claude-(?:opus|sonnet)-5/.test(m))) return 0;
          if (models.some((m) => /claude-(?:opus|sonnet)/.test(m))) return 1;
          return 2;
        }
        if (effectiveFreeFamily === "gpt") {
          if (models.some((m) => /gpt-6(?:\.[12])?-(?:astra|sol)/.test(m))) return 0;
          if (models.some((m) => /gpt-6/.test(m))) return 1;
          return 2;
        }
        if (effectiveFreeFamily === "deepseek") {
          if (models.some((m) => /deepseek-v4\.1|deepseek-v4-pro/.test(m))) return 0;
          if (models.some((m) => /deepseek-(?:v4|r1|v3)/.test(m))) return 1;
          return 2;
        }
        if (effectiveFreeFamily === "grok") {
          if (models.some((m) => /grok-4\.[67]/.test(m))) return 0;
          return 1;
        }
      }
      if (fams.includes("claude")) return 0;
      if (fams.includes("gpt")) return 1;
      if (fams.includes("deepseek") || fams.includes("gemini") || fams.includes("grok")) return 2;
      return 3;
    };
    charityEligibleLb.sort((a, b) => {
      const pa = a.charityEval?.charityPriority ?? 4;
      const pb = b.charityEval?.charityPriority ?? 4;
      if (pa !== pb) return pa - pb;
      if (a.charityEval?.hasFlagshipFreeModels && b.charityEval?.hasFlagshipFreeModels) {
        const da = familyFlagshipRank(a);
        const db = familyFlagshipRank(b);
        if (da !== db) return da - db;
      }
      return 0;
    });
  }

  if (tier === "gateway" && sort === "recommend" && dir !== "ASC") {
    // Prioritize closed/gateway stations with real harvested group multipliers & platforms above blank gateways.
    charityEligibleLb.sort((a, b) => {
      const aG = Math.max(a.dossier?.groupSummary?.length ?? 0, a.s.groupCount);
      const bG = Math.max(b.dossier?.groupSummary?.length ?? 0, b.s.groupCount);
      const aHas = aG > 0 ? 0 : 1;
      const bHas = bG > 0 ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      if (aG !== bG) return bG - aG;
      return (a.s.trafficRank ?? 99999999) - (b.s.trafficRank ?? 99999999) || b.s.score - a.s.score;
    });
  }

  // Compute channelTagCounts across matched tier stations BEFORE applying channel/excludeChannel filters
  const channelTagCounts = countChannelTags(charityEligibleLb.map((x) => x.channelTags));

  const activeChannelFilters = onlyFree ? nonCheckinChannelFilters : channelFilters;

  const channelFilteredLb = hasAnyChannelFilter(activeChannelFilters)
    ? charityEligibleLb.filter((x) => matchesChannelFilters(x.channelTags, x.dossier, activeChannelFilters))
    : charityEligibleLb;

  const gatewayOnlyCount = Math.max(0, core.corpus.activeGateways - core.corpus.pricedStations);
  const gatewayWithGroupsCount =
    core.corpus.gatewayWithGroups ??
    (tier === "gateway"
      ? enrichedLb.filter((x) => (x.dossier?.groupSummary?.length ?? 0) > 0 || x.s.groupCount > 0).length
      : 0);
  const total =
    tier === "gateway" &&
    !q &&
    !onlyVerified &&
    !onlyClean &&
    !onlyFree &&
    !onlyClaudeCode &&
    !onlyCache &&
    !hasAnyChannelFilter(channelFilters)
      ? Math.max(channelFilteredLb.length, gatewayOnlyCount)
      : channelFilteredLb.length;
  const offset = (page - 1) * pageSize;
  const pageSlice = channelFilteredLb.slice(offset, offset + pageSize);

  const maskedRows = await Promise.all(
    pageSlice.map(async ({ s: r, evSt, dossier, channelTags, charityProof, charityEval }) => {
      const siteToken = await encodeSiteToken(r.domain, env);
      const masked = maskDomain(r.domain);
      const effectiveTopup = resolveCorrectedTopupScale(r.topupPrice, evSt).effectiveTopupPrice;
      const rawVerifs = lookupDomainVerifications(core.verifications, r.domain);
      const passport = sanitizePassportForPublic(
        evaluateStationPassport({
          verifLevel: r.verifLevel,
          verifications: verifTuplesToRecords(rawVerifs),
          hasModelListing: r.modelCount > 0 || r.claudeMon != null || r.gptMon != null || r.dsMon != null,
          uptime30d: r.uptime30d,
          medianMs: r.medianMs,
          hbStrip: r.hbStrip,
          hasFree: r.hasFree,
          topupPrice: effectiveTopup,
          verifCacheRate: r.verifCacheRate,
          fetchedAt: r.fetchedAt || null,
          evidenceStation: evSt,
        }),
      );
      // Display-only identity (row tint / badge). Resolved AFTER sorting + pagination, never read by any comparator.
      const lbGov = resolveStationGovernanceMeta(r.domain, lbPartnerMap);
      return {
        domain: masked,
        siteToken,
        domainMasked: masked,
        name: r.name,
        grade: r.grade,
        score: r.score,
        easyRating: buildEasyRatingSnap(r),
        isSelfOperated: lbGov.isSelfOperated,
        isAffiliatePartner: lbGov.isAffiliatePartner,
        partnerTier: lbGov.partnerTier,
        verifLevel: r.verifLevel,
        verifTps: r.verifTps,
        verifTtftMs: r.verifTtftMs,
        verifCacheRate: r.verifCacheRate,
        cacheCoverage: r.cacheCoverage,
        uptime30d: r.uptime30d,
        medianMs: r.medianMs,
        hbStrip: r.hbStrip || "",
        stabilityScore: r.stabilityScore,
        trafficRank: r.trafficRank,
        topupPrice: effectiveTopup,
        offPct: r.offPct,
        modelCount: r.modelCount,
        groupCount: r.groupCount,
        hasFree: r.hasFree,
        hasWebChat: r.hasWebChat,
        hasCaveatGroups: r.hasCaveatGroups,
        hasAnthropic: r.hasAnthropic,
        dims: (r.dimsCompact || "50,50,50,50,50,50,50").split(",").map((x) => Number(x) || 50),
        reviewCount: r.reviewCount,
        reviewAvg: r.reviewAvg,
        claude: r.claudeMon != null ? { mon: r.claudeMon, inCny: r.claudeIn, outCny: r.claudeOut } : null,
        gpt: r.gptMon != null ? { mon: r.gptMon, inCny: r.gptIn, outCny: r.gptOut } : null,
        deepseek: r.dsMon != null ? { mon: r.dsMon, inCny: r.dsIn, outCny: r.dsOut } : null,
        channelTags,
        dossier,
        passport,
        freeProof: charityProof
          ? { freeModels: charityProof.freeModels, freeGroups: charityProof.freeGroups }
          : null,
        ...(onlyFree
          ? {
              charityTier: charityEval?.primaryCategory ?? null,
              charityCategories: listCharityCategories(charityEval),
            }
          : {}),
        weekTokens: resolvePublicTelemetryForModel(publicTelemetryByDomain[r.domainLower], "")?.weekTokens ?? null,
        liveBench: liveBenchSnap.byDomain.get(r.domainLower) ?? null,
      };
    }),
  );

  return {
    ok: true as const,
    updatedAt: core.updatedAt || null,
    tier,
    summary: {
      totalIndexed: core.corpus.totalIndexed,
      gatewayOnlyCount,
      gatewayWithGroupsCount,
      flaggedCount: core.corpus.flaggedStations,
      totalStations: core.corpus.pricedStations || pricedTotal,
      verifiedCount: core.corpus.verifiedStations,
      liveProbedCount: liveBenchSnap.probedCount,
      rankedScaleCount: rankedScaleCnt,
      cacheReadyCount: cacheReadyCnt,
      stableCount: stableCnt,
    },
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows: maskedRows,
    channelTagCounts,
    ...(onlyFree && freeCategoryCounts ? { freeCategoryCounts } : {}),
    ...(onlyFree && freeFamilyCounts ? { freeFamilyCounts } : {}),
    ...(shieldCtx
      ? {
          priceShield: buildPublicShieldMeta(shieldCtx, {
            shieldedCount,
            floorBasis: resolvePolicyFloorBasis(shieldCtx.policy),
          }),
        }
      : {}),
  };
}

/**
 * Serves `/api/v1/models` completely from `models.json` (0 D1 reads).
 */
export async function queryModelsFromSnapshot(
  env: Env,
  query: Record<string, string | undefined>,
  page: number,
  pageSize: number,
  shieldCtx?: ShieldRequestContext,
): Promise<Record<string, unknown> | null> {
  const [core, mSnap, modelTraffic] = await Promise.all([
    loadCoreSnapshot(env),
    loadModelsSnapshot(env),
    loadModelTrafficSnapshot(env),
  ]);
  if (!core || !mSnap) return null;

  const globalShield = shieldCtx?.active
    ? await getGlobalShieldedDomains(env, shieldCtx.policy)
    : { domains: new Set<string>(), reasons: new Map<string, string>(), watch: new Set<string>() };

  const family = (query.family || "all").trim().toLowerCase();
  const sort = (query.sort || "popular").trim().toLowerCase();
  const q = (query.q || "").trim().toLowerCase();
  const maxMonthly = parseOptNum(query.maxMonthly);
  const minStations = parseOptNum(query.minStations);
  const uncensored = isUncensoredParam(query.uncensored);
  const modalityFilter = normalizeModalityParam(query.modality);

  const modelScores = new Map<string, number>();
  const baseMatched = mSnap.list.filter((m) => {
    if (uncensored && !isExplicitUncensoredModel(m)) return false;
    if (q) {
      const s = scoreModelMatch(m, q);
      if (s <= 0) return false;
      modelScores.set(m.slug, s);
    }
    if (maxMonthly !== null) {
      const ref =
        guardUncensoredMonthlyPrice(m.medianMonthlyCny, uncensored) ??
        guardUncensoredMonthlyPrice(m.cheapestMonthlyCny, uncensored);
      if (ref == null || ref > maxMonthly) return false;
    }
    if (minStations !== null && m.stationCount < Math.floor(minStations)) return false;
    return true;
  });

  let modalityCounts: ModalityCounts | undefined;
  if (uncensored) {
    modalityCounts = { all: 0, text: 0, image: 0, video: 0 };
    for (const m of baseMatched) {
      const mod = classifyModelModality(m);
      modalityCounts.all++;
      modalityCounts[mod]++;
    }
  }

  const modalityMatched =
    modalityFilter === "all"
      ? baseMatched
      : baseMatched.filter((m) => classifyModelModality(m) === modalityFilter);

  const filtered =
    family === "all" ? modalityMatched : modalityMatched.filter((m) => m.family === family);

  filtered.sort((a, b) => {
    const tie = () => b.stationCount - a.stationCount || a.canonical.localeCompare(b.canonical);
    if (q && sort === "popular") {
      const scoreDiff = (modelScores.get(b.slug) ?? 0) - (modelScores.get(a.slug) ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
    }
    if (sort === "cheapest") {
      return (
        cmpNumNullsLast(
          guardUncensoredMonthlyPrice(a.cheapestMonthlyCny, uncensored),
          guardUncensoredMonthlyPrice(b.cheapestMonthlyCny, uncensored),
          "ASC",
        ) || tie()
      );
    }
    if (sort === "median_asc") {
      return (
        cmpNumNullsLast(
          guardUncensoredMonthlyPrice(a.medianMonthlyCny, uncensored),
          guardUncensoredMonthlyPrice(b.medianMonthlyCny, uncensored),
          "ASC",
        ) || tie()
      );
    }
    if (sort === "median_desc") {
      return (
        cmpNumNullsLast(
          guardUncensoredMonthlyPrice(a.medianMonthlyCny, uncensored),
          guardUncensoredMonthlyPrice(b.medianMonthlyCny, uncensored),
          "DESC",
        ) || tie()
      );
    }
    if (sort === "official_asc") return cmpNumNullsLast(a.officialInCny, b.officialInCny, "ASC") || tie();
    if (sort === "heat") {
      const ah = modelTraffic[a.slug]?.heatScore;
      const bh = modelTraffic[b.slug]?.heatScore;
      return cmpNumNullsLast(
        ah != null && ah >= 0 && ah <= 100 ? ah : null,
        bh != null && bh >= 0 && bh <= 100 ? bh : null,
        "DESC",
      ) || tie();
    }
    return b.isFlagship - a.isFlagship || tie();
  });

  const total = filtered.length;
  const offset = (page - 1) * pageSize;
  const rows = filtered.slice(offset, offset + pageSize).map((m) => {
    let cheapestDomain: string | null = m.cheapestDomain ? maskDomain(m.cheapestDomain) : null;
    let cheapestMonthly: number | null = guardUncensoredMonthlyPrice(m.cheapestMonthlyCny, uncensored);
    const medianMonthly: number | null = guardUncensoredMonthlyPrice(m.medianMonthlyCny, uncensored);
    let recommendedDomain: string | null = m.recommendedDomain ? maskDomain(m.recommendedDomain) : null;

    if (shieldCtx?.active) {
      // Only an explicit safety/fraud blacklist hides a station; low-price stations stay visible.
      const cheapDomLower = (m.cheapestDomain || "").trim().toLowerCase();
      if (cheapDomLower && isDomainInShieldSet(cheapDomLower, shieldCtx.policy, globalShield)) {
        cheapestDomain = null;
        cheapestMonthly = null;
      }
      const recDomLower = (m.recommendedDomain || "").trim().toLowerCase();
      if (recDomLower && isDomainInShieldSet(recDomLower, shieldCtx.policy, globalShield)) {
        recommendedDomain = null;
      }
    }

    const isUncensoredHit = uncensored || isExplicitUncensoredModel(m);
    return {
      slug: m.slug,
      canonical: m.canonical,
      display_name: m.displayName,
      family: m.family,
      is_flagship: m.isFlagship,
      official_in_cny: m.officialInCny,
      official_out_cny: m.officialOutCny,
      official_cache_cny: m.officialCacheCny,
      station_count: m.stationCount,
      median_monthly_cny: medianMonthly,
      cheapest_monthly_cny: cheapestMonthly,
      cheapest_domain: cheapestDomain,
      recommended_domain: recommendedDomain,
      traffic: publicModelTraffic(modelTraffic[m.slug]),
      ...(isUncensoredHit
        ? {
            modality: classifyModelModality(m),
            uncensoredTag: classifyUncensoredTag(m),
          }
        : {}),
    };
  });

  let families: Array<{ id: string; count: number }>;
  if (uncensored) {
    const famMap = new Map<string, number>();
    for (const m of modalityMatched) {
      famMap.set(m.family, (famMap.get(m.family) ?? 0) + 1);
    }
    const sortedFams = Array.from(famMap.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([id, count]) => ({ id, count }));
    families = [{ id: "all", count: modalityMatched.length }, ...sortedFams];
  } else {
    families = [{ id: "all", count: core.corpus.totalModels }, ...core.families];
  }

  return {
    ok: true as const,
    families,
    ...(modalityCounts ? { modalityCounts } : {}),
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows,
  };
}

/**
 * Serves `/api/v1/models/:slug` from snapshots for flagship models (0 D1 reads), or
 * returns metadata-only fallback if `allowFallbackOnly` is true (e.g. when D1 is quota-exceeded).
 */
export async function queryModelDetailFromSnapshot(
  env: Env,
  slug: string,
  query: Record<string, string | undefined>,
  page: number,
  pageSize: number,
  allowMetadataFallback = false,
  shieldCtx?: ShieldRequestContext,
): Promise<Record<string, unknown> | null> {
  const [mCatalog, stations] = await Promise.all([loadModelsSnapshot(env), loadStationsSnapshot(env)]);
  if (!mCatalog || !stations) return null;

  const clean = slug.trim().toLowerCase();
  const model = mCatalog.bySlug.get(clean) ?? mCatalog.byCanonical.get(clean);
  if (!model) {
    return allowMetadataFallback ? { ok: false, error: "model_not_found", slug: clean } : null;
  }

  const mQuotes = await loadMarketQuotesSnapshot(env, model.slug);
  if (!mQuotes) {
    if (!allowMetadataFallback) return null;
    const floor = shieldCtx ? computeModelFloor(shieldCtx.policy, model.medianMonthlyCny) : null;
    return {
      ok: true as const,
      model: {
        slug: model.slug,
        canonical: model.canonical,
        display_name: model.displayName,
        family: model.family,
        is_flagship: model.isFlagship,
        official_in_cny: model.officialInCny,
        official_out_cny: model.officialOutCny,
        official_cache_cny: model.officialCacheCny,
        station_count: model.stationCount,
        median_monthly_cny: model.medianMonthlyCny,
        cheapest_monthly_cny: model.cheapestMonthlyCny,
      },
      pagination: { page: 1, pageSize, total: 0, totalPages: 1 },
      rows: [],
      channelTagCounts: countChannelTags([]),
      degradedMode: "snapshot_only",
      ...(shieldCtx
        ? {
            priceShield: buildPublicShieldMeta(shieldCtx, {
              shieldedCount: 0,
              floorBasis: floor?.basis ?? "none",
              effectiveFloorCny: floor && floor.effectiveFloorCny > 0 ? floor.effectiveFloorCny : null,
            }),
          }
        : {}),
    };
  }

  const sort = (query.sort || "price").trim().toLowerCase();
  const rawDir = (query.dir || "").trim().toLowerCase();
  const dir: "ASC" | "DESC" = rawDir === "asc" ? "ASC" : rawDir === "desc" ? "DESC" : sort === "score" ? "DESC" : "ASC";
  const rawLane = (query.lane || "all").trim().toLowerCase();
  const lane = rawLane === "standard" || rawLane === "caveat" || rawLane === "welfare" ? rawLane : "all";
  const rawKind = (query.kind || "all").trim().toLowerCase();
  const kind = rawKind === "token" || rawKind === "call" ? rawKind : "all";
  const maxInput = parseOptNum(query.maxInput);
  const maxOutput = parseOptNum(query.maxOutput);
  const maxMonthly = parseOptNum(query.maxMonthly);
  const onlyClean = query.onlyClean === "1";
  const onlyVerified = query.onlyVerified === "1";

  const bestPerStation = new Map<
    number,
    {
      s: SnapStation;
      group_name: string;
      lane: string;
      kind: string;
      input_cny: number | null;
      output_cny: number | null;
      cache_cny: number | null;
      call_cny: number | null;
      monthly_cny: number | null;
      savings_pct: number | null;
      pick: number;
    }
  >();

  const floor = shieldCtx ? computeModelFloor(shieldCtx.policy, model.medianMonthlyCny) : null;
  const globalShield = shieldCtx?.active
    ? await getGlobalShieldedDomains(env, shieldCtx.policy)
    : { domains: new Set<string>(), reasons: new Map<string, string>(), watch: new Set<string>() };
  const shieldedStations = new Set<number>();
  const watchStations = new Set<number>();

  for (const r of mQuotes.rows) {
    const s = stations.list[r[0]];
    if (!s || s.status !== "active" || s.isFlagged) continue;
    if (shieldCtx?.active && floor) {
      const verdict = evaluateQuoteShield(shieldCtx.policy, s.domainLower, r[9], r[11] === 1, floor, r[8]);
      if (verdict.shielded || isDomainInShieldSet(s.domainLower, shieldCtx.policy, globalShield)) {
        shieldedStations.add(r[0]);
        continue;
      }
      if (verdict.watch || isDomainInWatchSet(s.domainLower, shieldCtx.policy, globalShield)) {
        watchStations.add(r[0]);
      }
    }
    const rLane = LANE_NAMES[r[3]] ?? "standard";
    const rKind = KIND_NAMES[r[4]] ?? "token";
    if (onlyClean && (rLane !== "standard" || s.hasCaveatGroups)) continue;
    if (!onlyClean && lane !== "all" && rLane !== lane) continue;
    if (kind === "token" && (rKind !== "token" || r[9] == null)) continue;
    if (kind === "call" && (rKind !== "call" || r[8] == null)) continue;
    if (kind === "all" && !((rKind === "token" && r[9] != null) || (rKind === "call" && r[8] != null))) continue;
    if (maxInput !== null && (r[5] == null || r[5] > maxInput)) continue;
    if (maxOutput !== null && (r[6] == null || r[6] > maxOutput)) continue;
    if (maxMonthly !== null && (r[9] == null || r[9] > maxMonthly)) continue;
    if (onlyVerified && s.verifLevel !== "L2+" && s.verifLevel !== "L4+") continue;

    const pick =
      sort === "input"
        ? (r[5] ?? 999999999)
        : sort === "output"
          ? (r[6] ?? 999999999)
          : sort === "cache"
            ? (r[7] ?? 999999999)
            : (r[9] ?? r[8] ?? r[5] ?? 999999999);
    const prev = bestPerStation.get(r[0]);
    if (!prev || pick < prev.pick) {
      bestPerStation.set(r[0], {
        s,
        group_name: r[1],
        lane: rLane,
        kind: rKind,
        input_cny: r[5],
        output_cny: r[6],
        cache_cny: r[7],
        call_cny: r[8],
        monthly_cny: r[9],
        savings_pct: r[10],
        pick,
      });
    }
  }

  const [evidenceStations, evidenceModel, mdPartnerMap] = await Promise.all([
    loadEvidenceStations(env),
    loadEvidenceModel(env, model.slug),
    loadPartnerRegistry(env),
  ]);
  const channelFilters = parseChannelFilters(query);

  const list = Array.from(bestPerStation.values());
  list.sort((a, b) => {
    const tie = () => b.s.score - a.s.score || a.s.domain.localeCompare(b.s.domain);
    if (sort === "score") return (dir === "ASC" ? a.s.score - b.s.score : b.s.score - a.s.score) || cmpNumNullsLast(a.monthly_cny, b.monthly_cny, "ASC") || a.s.domain.localeCompare(b.s.domain);
    if (sort === "speed") return cmpNumNullsLast(a.s.verifTtftMs ?? a.s.medianMs, b.s.verifTtftMs ?? b.s.medianMs, dir) || tie();
    if (sort === "input") return cmpNumNullsLast(a.input_cny, b.input_cny, dir) || tie();
    if (sort === "output") return cmpNumNullsLast(a.output_cny, b.output_cny, dir) || tie();
    if (sort === "cache") return cmpNumNullsLast(a.cache_cny, b.cache_cny, dir) || tie();
    return cmpNumNullsLast(a.monthly_cny ?? a.call_cny, b.monthly_cny ?? b.call_cny, dir) || tie();
  });

  const enrichedList = list.map((item) => {
    const evSt = lookupEvidenceStation(evidenceStations, item.s.domainLower);
    const evMod = lookupEvidenceModel(evidenceModel, item.s.domainLower);
    const rowGroupDesc = findGroupDescInSummary(evSt?.groupSummary, item.group_name);
    const channelTags = resolveRowChannelTags({
      modelChannelMask: evMod?.[3] ?? 0,
      rowGroup: item.group_name,
      rowGroupDesc,
      rawModelName: evMod?.[0] ?? model.canonical,
      stationChannelMask: evSt?.channelMask ?? 0,
    });
    const modelGroups = evMod?.[4] ?? [];
    const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), item.s.domain);
    return { item, channelTags, modelGroups, dossier };
  });

  const channelTagCounts = countChannelTags(enrichedList.map((x) => x.channelTags));
  const filteredList = hasAnyChannelFilter(channelFilters)
    ? enrichedList.filter((x) => matchesChannelFilters(x.channelTags, x.dossier, channelFilters))
    : enrichedList;

  const total = filteredList.length;
  const offset = (page - 1) * pageSize;
  const maskedRows = await Promise.all(
    filteredList.slice(offset, offset + pageSize).map(async ({ item, channelTags, modelGroups, dossier }) => {
      // Display-only identity (row tint / badge). Resolved AFTER sorting + pagination, never read by any comparator.
      const mdGov = resolveStationGovernanceMeta(item.s.domain, mdPartnerMap);
      return {
      domain: maskDomain(item.s.domain),
      siteToken: await encodeSiteToken(item.s.domain, env),
      name: item.s.name,
      grade: item.s.grade,
      score: item.s.score,
      isSelfOperated: mdGov.isSelfOperated,
      isAffiliatePartner: mdGov.isAffiliatePartner,
      partnerTier: mdGov.partnerTier,
      uptime_30d: item.s.uptime30d,
      median_ms: item.s.medianMs,
      hb_strip: item.s.hbStrip,
      verif_level: item.s.verifLevel,
      traffic_rank: item.s.trafficRank,
      domain_age_days: item.s.domainAgeDays,
      has_caveat_groups: item.s.hasCaveatGroups ? 1 : 0,
      group_name: item.group_name,
      lane: item.lane,
      kind: item.kind,
      input_cny: item.input_cny,
      output_cny: item.output_cny,
      cache_cny: item.cache_cny,
      call_cny: item.call_cny,
      monthly_cny: item.monthly_cny,
      savings_pct: item.savings_pct,
      channelTags,
      modelGroups,
      dossier,
      };
    }),
  );

  return {
    ok: true as const,
    model: {
      slug: model.slug,
      canonical: model.canonical,
      display_name: model.displayName,
      family: model.family,
      is_flagship: model.isFlagship,
      official_in_cny: model.officialInCny,
      official_out_cny: model.officialOutCny,
      official_cache_cny: model.officialCacheCny,
      station_count: model.stationCount,
      median_monthly_cny: model.medianMonthlyCny,
      cheapest_monthly_cny: model.cheapestMonthlyCny,
    },
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows: maskedRows,
    channelTagCounts,
    ...(shieldCtx
      ? {
          priceShield: buildPublicShieldMeta(shieldCtx, {
            shieldedCount: shieldedStations.size,
            lowPriceWatchCount: watchStations.size,
            floorBasis: floor?.basis ?? "none",
            effectiveFloorCny: floor && floor.effectiveFloorCny > 0 ? floor.effectiveFloorCny : null,
          }),
        }
      : {}),
  };
}

/**
 * Serves `/api/v1/changes` completely from `core.json` (0 D1 reads).
 */
export async function queryChangesFromSnapshot(
  env: Env,
  type: string,
  q: string,
  page: number,
  pageSize: number,
  shieldCtx?: ShieldRequestContext,
): Promise<Record<string, unknown> | null> {
  const core = await loadCoreSnapshot(env);
  if (!core) return null;

  const globalShield = shieldCtx?.active
    ? await getGlobalShieldedDomains(env, shieldCtx.policy)
    : { domains: new Set<string>(), reasons: new Map<string, string>() };

  let shieldedCount = 0;
  const rawRows: PriceChangeRow[] = [];
  for (const c of core.changes) {
    if (shieldCtx?.active && isDomainInShieldSet(c[1], shieldCtx.policy, globalShield)) {
      shieldedCount++;
      continue;
    }
    rawRows.push({
      id: c[0],
      station_domain: c[1],
      station_name: c[2],
      model_slug: c[3],
      model_name: c[4],
      change_type: c[5],
      old_in_cny: c[6],
      new_in_cny: c[7],
      pct_delta: c[8],
      occurred_at: c[9],
    });
  }

  const merged = dedupeAndFilterPriceChanges(rawRows);
  let down = 0;
  let up = 0;
  let nw = 0;
  for (const r of merged) {
    if (r.change_type === "down") down++;
    else if (r.change_type === "up") up++;
    else if (r.change_type === "new") nw++;
  }

  const filtered = merged.filter((r) => {
    if ((type === "up" || type === "down" || type === "new") && r.change_type !== type) return false;
    if (q) {
      return (
        r.station_domain.toLowerCase().includes(q) ||
        r.station_name.toLowerCase().includes(q) ||
        r.model_name.toLowerCase().includes(q) ||
        r.model_slug.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const total = filtered.length;
  const offset = (page - 1) * pageSize;
  const maskedRows = await Promise.all(
    filtered.slice(offset, offset + pageSize).map(async (r) => ({
      ...r,
      station_domain: maskDomain(r.station_domain),
      siteToken: await encodeSiteToken(r.station_domain, env),
    })),
  );

  return {
    ok: true as const,
    counts: { down, up, new: nw },
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows: maskedRows,
    ...(shieldCtx
      ? {
          priceShield: buildPublicShieldMeta(shieldCtx, {
            shieldedCount,
            floorBasis: resolvePolicyFloorBasis(shieldCtx.policy),
          }),
        }
      : {}),
  };
}

/**
 * Serves `/api/v1/trust` completely from `stations.json` + `core.json` + `station-dossier-extra.json` (0 D1 reads).
 */
export async function queryTrustFromSnapshot(
  env: Env,
  tab: string,
  page: number,
  pageSize: number,
  shieldCtx?: ShieldRequestContext,
  kind = "all",
): Promise<Record<string, unknown> | null> {
  const [core, stations, dossierExtraMap] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    loadStationDossierExtraSnapshot(env),
  ]);
  if (!core || !stations) return null;

  const normKind = (kind || "all").trim().toLowerCase() || "all";
  const globalShield = shieldCtx?.active
    ? await getGlobalShieldedDomains(env, shieldCtx.policy)
    : { domains: new Set<string>(), reasons: new Map<string, string>() };
  let shieldedCount = 0;
  let verifiedCnt = 0;
  let flaggedCnt = 0;
  let freeCnt = 0;
  let probeRiskCnt = 0;
  let probePassCnt = 0;
  const probeRiskBreakdown = {
    overbill: 0,
    errcharge: 0,
    rate429: 0,
    ctx16k: 0,
    tool: 0,
    mismatch: 0,
  };
  const probePassBreakdown = {
    billing: 0,
    cache: 0,
    ctx16k: 0,
    image: 0,
  };
  const seenProbeRisk = new Set<string>();
  const seenProbePass = new Set<string>();

  const list: Array<{ s: SnapStation; cap: StationCapabilityIntel | undefined }> = [];
  for (const s of stations.list) {
    const cap = lookupDossierExtra(dossierExtraMap, s.domainLower, s.domain)?.capability ?? undefined;
    const isVerified = s.status === "active" && !s.isFlagged && (s.verifLevel === "L2+" || s.verifLevel === "L4+");
    const isFree = s.status === "active" && !s.isFlagged && s.hasFree;
    const isProbeRisk = isCapAnyRisk(cap);
    const isProbePass = s.status === "active" && !s.isFlagged && isCapVerifiedPass(cap);

    let matchesTab = false;
    if (tab === "flagged") {
      matchesTab = s.isFlagged;
    } else if (tab === "free") {
      matchesTab = isFree;
    } else if (tab === "probe_risk") {
      if (isProbeRisk && cap) {
        if (normKind === "overbill") matchesTab = cap.billingConsistent === false;
        else if (normKind === "errcharge") matchesTab = cap.errorStillCharged === true;
        else if (normKind === "rate429") matchesTab = cap.rateLimited429 === true;
        else if (normKind === "ctx16k") matchesTab = cap.context16kOk === false;
        else if (normKind === "tool") matchesTab = cap.toolCallOk === false;
        else if (normKind === "mismatch") matchesTab = cap.modelMatch === false;
        else matchesTab = true;
      }
    } else if (tab === "probe_pass") {
      if (isProbePass && cap) {
        if (normKind === "billing") matchesTab = cap.billingConsistent === true;
        else if (normKind === "cache") matchesTab = cap.promptCacheHit === true;
        else if (normKind === "ctx16k") matchesTab = cap.context16kOk === true;
        else if (normKind === "image") matchesTab = hasImageActualPx(cap);
        else matchesTab = true;
      }
    } else {
      matchesTab = isVerified;
    }

    if (shieldCtx?.active && isDomainInShieldSet(s.domainLower, shieldCtx.policy, globalShield)) {
      if (matchesTab) shieldedCount++;
      continue;
    }

    if (isVerified) verifiedCnt++;
    if (s.isFlagged) flaggedCnt++;
    if (isFree) freeCnt++;
    if (isProbeRisk && cap && !seenProbeRisk.has(s.domainLower)) {
      seenProbeRisk.add(s.domainLower);
      probeRiskCnt++;
      if (cap.billingConsistent === false) probeRiskBreakdown.overbill++;
      if (cap.errorStillCharged === true) probeRiskBreakdown.errcharge++;
      if (cap.rateLimited429 === true) probeRiskBreakdown.rate429++;
      if (cap.context16kOk === false) probeRiskBreakdown.ctx16k++;
      if (cap.toolCallOk === false) probeRiskBreakdown.tool++;
      if (cap.modelMatch === false) probeRiskBreakdown.mismatch++;
    }
    if (isProbePass && cap && !seenProbePass.has(s.domainLower)) {
      seenProbePass.add(s.domainLower);
      probePassCnt++;
      if (cap.billingConsistent === true) probePassBreakdown.billing++;
      if (cap.promptCacheHit === true) probePassBreakdown.cache++;
      if (cap.context16kOk === true) probePassBreakdown.ctx16k++;
      if (hasImageActualPx(cap)) probePassBreakdown.image++;
    }
    if (matchesTab) list.push({ s, cap });
  }

  if (tab === "flagged") {
    list.sort(
      (a, b) =>
        (a.s.status === "active" ? 0 : 1) - (b.s.status === "active" ? 0 : 1) ||
        b.s.updatedAt.localeCompare(a.s.updatedAt),
    );
  } else if (tab === "probe_risk") {
    list.sort(
      (a, b) =>
        capSeverityRank(a.cap) - capSeverityRank(b.cap) ||
        b.s.score - a.s.score ||
        a.s.domain.localeCompare(b.s.domain),
    );
  } else if (tab === "probe_pass") {
    list.sort(
      (a, b) =>
        capProofRichness(b.cap) - capProofRichness(a.cap) ||
        b.s.score - a.s.score ||
        a.s.domain.localeCompare(b.s.domain),
    );
  } else {
    list.sort(
      (a, b) =>
        b.s.score - a.s.score ||
        (a.s.trafficRank ?? 99999999) - (b.s.trafficRank ?? 99999999) ||
        a.s.domain.localeCompare(b.s.domain),
    );
  }

  const total = list.length;
  const offset = (page - 1) * pageSize;
  const maskedRows = await Promise.all(
    list.slice(offset, offset + pageSize).map(async ({ s, cap }) => ({
      domain: maskDomain(s.domain),
      siteToken: await encodeSiteToken(s.domain, env),
      name: s.name,
      grade: s.grade,
      score: s.score,
      status: s.status,
      is_flagged: s.isFlagged ? 1 : 0,
      flag_reason: s.flagReason,
      uptime_30d: s.uptime30d,
      median_ms: s.medianMs,
      hb_strip: s.hbStrip,
      traffic_rank: s.trafficRank,
      domain_age_days: s.domainAgeDays,
      off_pct: s.offPct,
      verif_level: s.verifLevel,
      verif_tps: s.verifTps,
      verif_ttft_ms: s.verifTtftMs,
      verif_cache_rate: s.verifCacheRate,
      has_free: s.hasFree ? 1 : 0,
      has_web_chat: s.hasWebChat ? 1 : 0,
      model_count: s.modelCount,
      group_count: s.groupCount,
      capability: cap ? sanitizePublicCapability(cap) : null,
    })),
  );

  return {
    ok: true as const,
    tab,
    kind: normKind,
    counts: {
      ...(shieldCtx?.active
        ? {
            verified: verifiedCnt,
            flagged: flaggedCnt,
            free: freeCnt,
          }
        : {
            verified: core.corpus.verifiedStations,
            flagged: core.corpus.flaggedStations,
            free: core.corpus.freeStations,
          }),
      probeRisk: probeRiskCnt,
      probePass: probePassCnt,
      probeRiskBreakdown,
      probePassBreakdown,
    },
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows: maskedRows,
    ...(shieldCtx
      ? {
          priceShield: buildPublicShieldMeta(shieldCtx, {
            shieldedCount,
            floorBasis: resolvePolicyFloorBasis(shieldCtx.policy),
          }),
        }
      : {}),
  };
}

/**
 * Serves `/api/v1/search` completely from `models.json` + `stations.json` (0 D1 reads).
 */
export async function querySearchFromSnapshot(
  env: Env,
  q: string,
  shieldCtx?: ShieldRequestContext,
): Promise<Record<string, unknown> | null> {
  const [core, stations, models] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    loadModelsSnapshot(env),
  ]);
  if (!core || !stations || !models) return null;

  const globalShield = shieldCtx?.active
    ? await getGlobalShieldedDomains(env, shieldCtx.policy)
    : { domains: new Set<string>(), reasons: new Map<string, string>() };

  const clean = q.trim().toLowerCase();
  const matchedModels = !clean
    ? core.flagships.slice(0, 8).map((m) => ({
        slug: m.slug,
        canonical: m.canonical,
        display_name: m.displayName,
        family: m.family,
        station_count: m.stationCount,
        median_monthly_cny: m.medianMonthlyCny,
      }))
    : models.list
        .map((m) => ({ model: m, matchScore: scoreModelMatch(m, clean) }))
        .filter((x) => x.matchScore > 0)
        .sort(
          (a, b) =>
            b.matchScore - a.matchScore ||
            b.model.isFlagship - a.model.isFlagship ||
            b.model.stationCount - a.model.stationCount ||
            a.model.canonical.localeCompare(b.model.canonical),
        )
        .slice(0, 10)
        .map(({ model: m }) => ({
          slug: m.slug,
          canonical: m.canonical,
          display_name: m.displayName,
          family: m.family,
          station_count: m.stationCount,
          median_monthly_cny: m.medianMonthlyCny,
        }));

  const matchedStations = !clean
    ? stations.list
        .filter((s) => s.status === "active" && !s.isFlagged && !(shieldCtx?.active && isDomainInShieldSet(s.domainLower, shieldCtx.policy, globalShield)))
        .slice(0, 8)
    : stations.list
        .filter(
          (s) =>
            (s.status === "active" || (s.status === "gateway" && s.groupCount > 0)) &&
            !(shieldCtx?.active && isDomainInShieldSet(s.domainLower, shieldCtx.policy, globalShield)) &&
            (s.domainLower.includes(clean) || s.nameLower.includes(clean)),
        )
        .sort(
          (a, b) =>
            (a.status === "active" ? 0 : 1) - (b.status === "active" ? 0 : 1) ||
            (a.isFlagged ? 1 : 0) - (b.isFlagged ? 1 : 0) ||
            b.score - a.score ||
            b.groupCount - a.groupCount,
        )
        .slice(0, 10);

  const maskedStations = await Promise.all(
    matchedStations.map(async (s) => ({
      domain: maskDomain(s.domain),
      siteToken: await encodeSiteToken(s.domain, env),
      name: s.name,
      grade: s.grade,
      score: s.score,
      uptime_30d: s.uptime30d,
      traffic_rank: s.trafficRank,
    })),
  );

  return {
    ok: true as const,
    models: matchedModels,
    stations: maskedStations,
  };
}

/**
 * Serves `/api/v1/compare` completely from `stations.json` + flagship quotes (0 D1 reads).
 */
export async function queryCompareFromSnapshot(
  env: Env,
  doms: string[],
  shieldCtx?: ShieldRequestContext,
): Promise<Record<string, unknown> | null> {
  const [core, stations, evidenceStations] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    loadEvidenceStations(env),
  ]);
  if (!core || !stations) return null;
  if (!doms.length) return { ok: true as const, stations: [], models: [], matrix: {} };

  const globalShield = shieldCtx?.active
    ? await getGlobalShieldedDomains(env, shieldCtx.policy)
    : { domains: new Set<string>(), reasons: new Map<string, string>() };

  let shieldedCount = 0;
  const selected = doms
    .map((d) => stations.byDomain.get(d.toLowerCase()))
    .filter((s): s is SnapStation => {
      if (!s) return false;
      if (shieldCtx?.active && isDomainInShieldSet(s.domainLower, shieldCtx.policy, globalShield)) {
        shieldedCount++;
        return false;
      }
      return true;
    });
  if (!selected.length) {
    return {
      ok: true as const,
      stations: [],
      models: [],
      matrix: {},
      ...(shieldCtx
        ? {
            priceShield: buildPublicShieldMeta(shieldCtx, {
              shieldedCount,
              floorBasis: resolvePolicyFloorBasis(shieldCtx.policy),
            }),
          }
        : {}),
    };
  }

  const tokenByDom = new Map<string, string>();
  await Promise.all(
    selected.map(async (s) => {
      tokenByDom.set(s.domain, await encodeSiteToken(s.domain, env));
    }),
  );

  const flagships = core.flagships.slice(0, 6);
  const idxSet = new Set(selected.map((s) => s.idx));
  const matrix: Record<string, Record<string, unknown>> = {};

  await Promise.all(
    flagships.map(async (f) => {
      const mq = await loadMarketQuotesSnapshot(env, f.slug);
      if (!mq) return;
      for (const r of mq.rows) {
        if (!idxSet.has(r[0]) || r[3] !== 0) continue; // standard lane only
        const st = stations.list[r[0]]!;
        const key = tokenByDom.get(st.domain)!;
        if (!matrix[f.slug]) matrix[f.slug] = {};
        const prev = matrix[f.slug]![key] as { monthlyCny: number | null; inputCny: number | null; outputCny: number | null; savingsPct: number | null } | undefined;
        if (!prev || (r[9] != null && (prev.monthlyCny == null || r[9] < prev.monthlyCny))) {
          matrix[f.slug]![key] = {
            monthlyCny: r[9],
            inputCny: r[5],
            outputCny: r[6],
            savingsPct: r[10],
          };
        }
      }
    }),
  );

  return {
    ok: true as const,
    stations: selected.map((s) => {
      const evSt = lookupEvidenceStation(evidenceStations, s.domainLower);
      const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), s.domain);
      const rawVerifs = lookupDomainVerifications(core.verifications, s.domain);
      const passport = sanitizePassportForPublic(
        evaluateStationPassport({
          verifLevel: s.verifLevel,
          verifications: verifTuplesToRecords(rawVerifs),
          hasModelListing: s.modelCount > 0 || s.claudeMon != null || s.gptMon != null || s.dsMon != null,
          uptime30d: s.uptime30d,
          medianMs: s.medianMs,
          hbStrip: s.hbStrip,
          hasFree: s.hasFree,
          topupPrice: resolveCorrectedTopupScale(s.topupPrice, evSt).effectiveTopupPrice,
          verifCacheRate: s.verifCacheRate,
          fetchedAt: s.fetchedAt || null,
          evidenceStation: evSt,
        }),
      );
      return {
        domain: maskDomain(s.domain),
        siteToken: tokenByDom.get(s.domain)!,
        name: s.name,
        grade: s.grade,
        score: s.score,
        uptime_30d: s.uptime30d,
        median_ms: s.medianMs,
        traffic_rank: s.trafficRank,
        domain_age_days: s.domainAgeDays,
        stability_score: s.stabilityScore,
        off_pct: s.offPct,
        verif_level: s.verifLevel,
        has_free: s.hasFree ? 1 : 0,
        has_web_chat: s.hasWebChat ? 1 : 0,
        has_caveat_groups: s.hasCaveatGroups ? 1 : 0,
        model_count: s.modelCount,
        group_count: s.groupCount,
        channelTags: dossier?.channelTags ?? [],
        dossier,
        passport,
      };
    }),
    models: flagships.map((f) => ({
      slug: f.slug,
      canonical: f.canonical,
      display_name: f.displayName,
      official_in_cny: f.officialInCny,
      official_out_cny: f.officialOutCny,
    })),
    matrix,
    ...(shieldCtx
      ? {
          priceShield: buildPublicShieldMeta(shieldCtx, {
            shieldedCount,
            floorBasis: resolvePolicyFloorBasis(shieldCtx.policy),
          }),
        }
      : {}),
  };
}

/**
 * Fallback for `/api/v1/sites/:domain` when D1 is unavailable (0 D1 reads).
 */
export async function querySiteDetailFromSnapshot(
  env: Env,
  domain: string,
  shieldCtx?: ShieldRequestContext,
  revealedOverride?: boolean,
): Promise<Record<string, unknown> | null> {
  const [core, stations, partnerMap, evidenceStations, dossierExtraMap] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    loadPartnerRegistry(env),
    loadEvidenceStations(env),
    loadStationDossierExtraSnapshot(env),
  ]);
  if (!core || !stations) return null;
  const st = stations.byDomain.get(domain.toLowerCase());
  if (!st) return { ok: false, error: "station_not_found", domain: maskDomain(domain) };

  const revealed = revealedOverride ?? Boolean(shieldCtx?.username);
  const dossierExtra = formatStationDossierExtra(
    dossierExtraMap[st.domainLower] ?? dossierExtraMap[st.domain],
    revealed,
  );

  const evSt = lookupEvidenceStation(evidenceStations, st.domainLower);
  const { effectiveTopupPrice: siteEffectiveTopup, scale: siteFxScale } = resolveCorrectedTopupScale(st.topupPrice, evSt);

  const flagshipQuotes: Array<{
    modelSlug: string;
    canonical: string;
    displayName: string;
    groupName: string;
    inputCny: number | null;
    outputCny: number | null;
    cacheCny: number | null;
    monthlyCny: number | null;
    savingsPct: number | null;
  }> = [];
  const medianBySlug = new Map<string, number | null>();
  let fallbackCallCny: number | null = null;
  let fallbackCallIsFree = false;

  for (const f of core.flagships) {
    medianBySlug.set(f.slug.toLowerCase(), f.medianMonthlyCny);
    const mq = await loadMarketQuotesSnapshot(env, f.slug);
    if (!mq) continue;
    let best: SnapQuoteTuple | null = null;
    for (const r of mq.rows) {
      if (r[0] !== st.idx || r[3] !== 0) continue;
      if (r[4] === 1) {
        const scaledCall = scaleOptCny(r[8], siteFxScale, 4);
        if (scaledCall != null && (fallbackCallCny == null || scaledCall < fallbackCallCny)) {
          fallbackCallCny = scaledCall;
          fallbackCallIsFree = r[11] === 1;
        }
        continue;
      }
      if (!best || (r[9] ?? 999999) < (best[9] ?? 999999)) best = r;
    }
    if (best) {
      flagshipQuotes.push({
        modelSlug: f.slug,
        canonical: f.canonical,
        displayName: f.displayName,
        groupName: best[1],
        inputCny: scaleOptCny(best[5], siteFxScale, 4),
        outputCny: scaleOptCny(best[6], siteFxScale, 4),
        cacheCny: scaleOptCny(best[7], siteFxScale, 4),
        monthlyCny: scaleOptCny(best[9], siteFxScale, 2),
        savingsPct: best[10],
      });
    }
  }

  if (flagshipQuotes.length < 6) {
    const [shard, mSnap] = await Promise.all([
      loadSiteQuotesShard(env, st.domain),
      loadModelsSnapshot(env),
    ]);
    const shardRows =
      shard && mSnap
        ? Object.prototype.hasOwnProperty.call(shard.byDomain, st.domainLower)
          ? shard.byDomain[st.domainLower]
          : Object.prototype.hasOwnProperty.call(shard.byDomain, st.domain)
            ? shard.byDomain[st.domain]
            : undefined
        : undefined;
    if (mSnap && Array.isArray(shardRows) && shardRows.length > 0) {
      const seenSlugs = new Set(flagshipQuotes.map((fq) => fq.modelSlug.toLowerCase()));
      const bestByModel = new Map<string, { m: SnapModel; t: SiteQuoteTuple; order: number }>();
      let order = 0;
      for (const t of shardRows) {
        if (t[3] !== 0) continue; // standard lane only
        if (t[4] === 1) {
          const scaledCall = scaleOptCny(t[8], siteFxScale, 4);
          if (scaledCall != null && (fallbackCallCny == null || scaledCall < fallbackCallCny)) {
            fallbackCallCny = scaledCall;
            fallbackCallIsFree = t[11] === 1;
          }
          continue;
        }
        if (t[4] !== 0) continue; // token kind only
        const m = mSnap.list[t[0]];
        if (!m) continue;
        const slugLower = m.slug.toLowerCase();
        if (m.medianMonthlyCny != null && !medianBySlug.has(slugLower)) {
          medianBySlug.set(slugLower, m.medianMonthlyCny);
        }
        if (seenSlugs.has(slugLower)) continue;
        const prev = bestByModel.get(slugLower);
        if (!prev) {
          bestByModel.set(slugLower, { m, t, order: order++ });
        } else if ((t[9] ?? 999999) < (prev.t[9] ?? 999999)) {
          prev.t = t;
        }
      }
      const candidates = Array.from(bestByModel.values()).sort(
        (a, b) =>
          b.m.isFlagship - a.m.isFlagship ||
          b.m.stationCount - a.m.stationCount ||
          a.order - b.order,
      );
      for (const { m, t } of candidates) {
        if (flagshipQuotes.length >= 6) break;
        flagshipQuotes.push({
          modelSlug: m.slug,
          canonical: m.canonical,
          displayName: m.displayName,
          groupName: String(t[1] || "default"),
          inputCny: scaleOptCny(t[5], siteFxScale, 4),
          outputCny: scaleOptCny(t[6], siteFxScale, 4),
          cacheCny: scaleOptCny(t[7], siteFxScale, 4),
          monthlyCny: scaleOptCny(t[9], siteFxScale, 2),
          savingsPct: t[10],
        });
      }
    }
  }

  if (flagshipQuotes.length === 0) {
    if (st.claudeMon != null) {
      flagshipQuotes.push({
        modelSlug: "claude-sonnet-5-5",
        canonical: "claude-sonnet-5-5",
        displayName: "Claude 旗舰",
        groupName: "default",
        inputCny: scaleOptCny(st.claudeIn, siteFxScale, 4),
        outputCny: scaleOptCny(st.claudeOut, siteFxScale, 4),
        cacheCny: null,
        monthlyCny: scaleOptCny(st.claudeMon, siteFxScale, 2),
        savingsPct: null,
      });
    }
    if (st.gptMon != null) {
      flagshipQuotes.push({
        modelSlug: "gpt-6-astra",
        canonical: "gpt-6-astra",
        displayName: "GPT 旗舰",
        groupName: "default",
        inputCny: scaleOptCny(st.gptIn, siteFxScale, 4),
        outputCny: scaleOptCny(st.gptOut, siteFxScale, 4),
        cacheCny: null,
        monthlyCny: scaleOptCny(st.gptMon, siteFxScale, 2),
        savingsPct: null,
      });
    }
    if (st.dsMon != null) {
      flagshipQuotes.push({
        modelSlug: "deepseek-v4.1-flash",
        canonical: "deepseek-v4.1-flash",
        displayName: "DeepSeek 旗舰",
        groupName: "default",
        inputCny: scaleOptCny(st.dsIn, siteFxScale, 4),
        outputCny: scaleOptCny(st.dsOut, siteFxScale, 4),
        cacheCny: null,
        monthlyCny: scaleOptCny(st.dsMon, siteFxScale, 2),
        savingsPct: null,
      });
    }
  }

  const rawVerifTuples = lookupDomainVerifications(core.verifications, st.domain);
  const verifs = rawVerifTuples.map((v) => ({
    tier: v[0],
    verdict: v[1],
    modelSlug: v[2],
    uptime24h: v[3],
    ttftMs: v[4],
    tps: v[5],
    cacheHitRate: v[6],
    iqPassed: v[7],
    iqTotal: v[8],
    sourceName: v[9],
    summary: v[10],
    proofUrl: v[11],
    verifiedAt: v[12],
  }));

  const gov = resolveStationGovernanceMeta(st.domain, partnerMap);
  const primaryModelSlug = flagshipQuotes[0]?.modelSlug ?? null;
  const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), st.domain);
  const stationChannelTags = dossier?.channelTags ?? [];
  const passport = sanitizePassportForPublic(
    evaluateStationPassport({
      verifLevel: st.verifLevel,
      verifications: verifTuplesToRecords(rawVerifTuples),
      primaryModelSlug,
      hasModelListing: flagshipQuotes.length > 0 || st.modelCount > 0,
      uptime30d: st.uptime30d,
      medianMs: st.medianMs,
      hbStrip: st.hbStrip,
      hasFree: st.hasFree,
      topupPrice: siteEffectiveTopup,
      verifCacheRate: st.verifCacheRate,
      fetchedAt: pickFreshestTimestamp(st.fetchedAt, evSt?.fetchedAt),
      evidenceStation: evSt,
    }),
  );
  const priceZone = deriveStationPriceZone(flagshipQuotes, medianBySlug, {
    hasFree: st.hasFree,
    callCny: fallbackCallCny,
    callIsFree: fallbackCallIsFree,
    rateGrade: passport.rateGrade,
    rateFlag: evSt?.rateFlag ?? null,
    rateExtracted: evSt?.rateExtracted ?? null,
    topupPrice: siteEffectiveTopup,
  });
  const enrichedFlagshipQuotes = flagshipQuotes.map((fq) => ({
    ...fq,
    channelTags: extractChannelTagsFromText(
      [fq.groupName, findGroupDescInSummary(evSt?.groupSummary, fq.groupName), fq.canonical].filter(Boolean).join(" "),
    ),
  }));
  const [siteToken, steadyAlternatives] = await Promise.all([
    encodeSiteToken(st.domain, env),
    buildSteadyAlternatives(env, st.domain, primaryModelSlug, shieldCtx, partnerMap),
  ]);
  const maskedDomain = maskDomain(st.domain);

  return {
    ok: true as const,
    station: {
      domain: maskedDomain,
      siteToken,
      isDomainMasked: true,
      name: st.name,
      score: st.score,
      grade: st.grade,
      stage: st.stage,
      status: st.status,
      isFlagged: st.isFlagged,
      flagReason: st.flagReason,
      uptime30d: st.uptime30d,
      medianMs: st.medianMs,
      p90Ms: st.p90Ms,
      hbStrip: st.hbStrip,
      trafficRank: st.trafficRank,
      domainAgeDays: st.domainAgeDays,
      stabilityScore: st.stabilityScore,
      offPct: st.offPct,
      cheaperPct: st.cheaperPct,
      topupPrice: siteEffectiveTopup,
      topupNote:
        siteFxScale !== 1 && siteEffectiveTopup != null
          ? `按美元实汇结算（¥${siteEffectiveTopup} = $1 额度）`
          : st.topupNote,
      verifLevel: st.verifLevel,
      verifTps: st.verifTps,
      verifTtftMs: st.verifTtftMs,
      verifCacheRate: st.verifCacheRate,
      modelCount: st.modelCount,
      groupCount: st.groupCount,
      hasFree: st.hasFree,
      hasWebChat: st.hasWebChat,
      hasCaveatGroups: st.hasCaveatGroups,
      endpoints: [] as string[],
      tags: [] as string[],
      groups: (dossier?.groupSummary ?? []).map((g) => ({
        name: g.group,
        ratio: g.ratio ?? 1,
        desc: g.desc || "",
        caveats: [] as string[],
      })),
      dims: (() => {
        const meta: ReadonlyArray<readonly [string, string]> = [
          ["stability", "接口稳定"],
          ["longevity", "开站资历"],
          ["transparency", "价格透明"],
          ["reputation", "系统综合口碑分"],
          ["latency", "响应速度"],
          ["price_stability", "防暗涨"],
          ["purity_protocol", "分组干净"],
        ];
        const parts = (st.dimsCompact || "").split(",").map((x) => Number(x));
        return meta.map(([key, label], idx) => ({
          key,
          label,
          score: Number.isFinite(parts[idx]) ? parts[idx]! : 50,
          known: Boolean(st.dimsCompact && Number.isFinite(parts[idx])),
          note: "",
        }));
      })(),
      deepProfile: evSt
        ? (() => {
            const infraObj: Record<string, unknown> = {};
            if (evSt.infra) {
              if (evSt.infra.country) infraObj.countryLabel = evSt.infra.country;
              if (evSt.infra.cdn) infraObj.cdn = evSt.infra.cdn;
              if (evSt.infra.tlsValid != null) infraObj.tlsValid = evSt.infra.tlsValid;
              if (evSt.infra.tlsDays != null) infraObj.tlsDays = evSt.infra.tlsDays;
              if (evSt.infra.h3 != null) infraObj.h3 = evSt.infra.h3;
            }
            if (evSt.statusPageMeta) {
              const sp: Record<string, unknown> = {};
              if (evSt.statusPageMeta.uptime24h != null) sp.uptime24h = evSt.statusPageMeta.uptime24h;
              if (evSt.statusPageMeta.status) sp.status = evSt.statusPageMeta.status;
              if (evSt.statusPageMeta.engine) sp.engine = evSt.statusPageMeta.engine;
              if (evSt.statusPageMeta.checkedAt) sp.checkedAt = evSt.statusPageMeta.checkedAt;
              if (Object.keys(sp).length > 0) {
                infraObj.statusPage = sp;
              }
            }
            return {
              engine: evSt.systemLabel ? { system: evSt.systemLabel } : undefined,
              onboarding: {
                registerEnabled: evSt.registrationEnabled,
                emailVerif: evSt.emailVerify,
                turnstile: evSt.turnstile,
                checkinEnabled: Boolean(dossier?.checkinEnabled),
              },
              billing: {
                payMethods: evSt.payMethods,
                minTopup: evSt.minTopupCny,
              },
              capabilities: {
                anthropicApi: st.hasAnthropic,
                cacheReadCov: st.cacheCoverage,
                webPlayground: Boolean(dossier?.webPlayground),
                ...(evSt.infra?.h3 != null ? { http3: evSt.infra.h3 } : {}),
              },
              ...(Object.keys(infraObj).length > 0 ? { infra: infraObj } : {}),
              support: {
                noticeExcerpt: dossier?.noticeExcerpt ?? null,
                statusPageUrl: dossier?.statusPageUrl ?? null,
              },
            };
          })()
        : {},
      serverAddress: null,
      docsUrl: null,
      fetchedAt: st.fetchedAt,
      isSelfOperated: gov.isSelfOperated,
      isAffiliatePartner: gov.isAffiliatePartner,
      partnerTier: gov.partnerTier,
      supportsInvoice: gov.supportsInvoice,
      supportsContract: gov.supportsContract,
      supportsSla: gov.supportsSla,
      priceZone,
      channelTags: stationChannelTags,
      dossier,
    },
    steadyAlternatives,
    flagshipQuotes: enrichedFlagshipQuotes,
    latestVerification: verifs[0] ?? null,
    verifications: verifs,
    recentHealthDays: [],
    reviewSummary: { count: st.reviewCount, avg: st.reviewAvg },
    passport,
    dossierExtra,
  };
}

/**
 * Serves `/api/v1/sites/:domain/quotes` from deterministic 32-shard per-station snapshots
 * (up to 500 priced models/station, 0 D1 reads), with fallback to `core.flagships` when
 * shards are absent (unless `opts?.shardOnly` is true, in which case `null` is returned).
 */
export async function querySiteQuotesFromSnapshot(
  env: Env,
  domain: string,
  page: number,
  pageSize: number,
  filters?: { q?: string; lane?: string; group?: string },
  opts?: { shardOnly?: boolean },
): Promise<Record<string, unknown> | null> {
  const [stations, evidenceStations, shard, mSnap] = await Promise.all([
    loadStationsSnapshot(env),
    loadEvidenceStations(env),
    loadSiteQuotesShard(env, domain),
    loadModelsSnapshot(env),
  ]);
  if (!stations) return null;
  const st = stations.byDomain.get(domain.trim().toLowerCase());
  const evSt = st ? lookupEvidenceStation(evidenceStations, st.domainLower) : null;
  const { scale: qFxScale } = resolveCorrectedTopupScale(st?.topupPrice ?? null, evSt);

  const rawLane = (filters?.lane || "").trim().toLowerCase();
  const laneFilter = rawLane && rawLane !== "all" ? rawLane : "";
  const rawGroup = (filters?.group || "").trim().toLowerCase();
  const groupFilter = rawGroup && rawGroup !== "all" ? rawGroup : "";
  const qFilter = (filters?.q || "").trim().toLowerCase();

  interface SnapSiteQuoteRow {
    model_slug: string;
    canonical: string;
    display_name: string;
    family: string;
    lane: string;
    group_name: string;
    group_ratio: number;
    kind: string;
    input_cny: number | null;
    output_cny: number | null;
    cache_cny: number | null;
    call_cny: number | null;
    monthly_cny: number | null;
    savings_pct: number | null;
    is_free: number;
    is_anomaly: number;
    channelTags: ChannelTagId[];
  }

  const shardRows =
    st && shard && mSnap
      ? Object.prototype.hasOwnProperty.call(shard.byDomain, st.domainLower)
        ? shard.byDomain[st.domainLower]
        : Object.prototype.hasOwnProperty.call(shard.byDomain, st.domain)
          ? shard.byDomain[st.domain]
          : undefined
      : undefined;

  if (st && mSnap && Array.isArray(shardRows) && shardRows.length > 0) {
    const decorated: Array<{ row: SnapSiteQuoteRow; isFlagship: number }> = [];
    for (const t of shardRows) {
      const m = mSnap.list[t[0]];
      if (!m) continue;
      const lane = LANE_NAMES[t[3]] ?? "standard";
      if (laneFilter && lane !== laneFilter) continue;
      const groupName = String(t[1] || "");
      if (groupFilter && groupName.toLowerCase() !== groupFilter) continue;
      if (qFilter) {
        const matchesQ =
          m.canonicalLower.includes(qFilter) ||
          m.displayNameLower.includes(qFilter) ||
          m.slug.toLowerCase().includes(qFilter) ||
          groupName.toLowerCase().includes(qFilter);
        if (!matchesQ) continue;
      }
      const gDesc = findGroupDescInSummary(evSt?.groupSummary, groupName);
      decorated.push({
        isFlagship: m.isFlagship,
        row: {
          model_slug: m.slug,
          canonical: m.canonical,
          display_name: m.displayName,
          family: m.family,
          lane,
          group_name: groupName,
          group_ratio: t[2],
          kind: KIND_NAMES[t[4]] ?? "token",
          input_cny: scaleOptCny(t[5], qFxScale, 4),
          output_cny: scaleOptCny(t[6], qFxScale, 4),
          cache_cny: scaleOptCny(t[7], qFxScale, 4),
          call_cny: scaleOptCny(t[8], qFxScale, 4),
          monthly_cny: scaleOptCny(t[9], qFxScale, 2),
          savings_pct: t[10],
          is_free: t[11],
          is_anomaly: 0,
          channelTags: extractChannelTagsFromText([groupName, gDesc, m.canonical].filter(Boolean).join(" ")),
        },
      });
    }

    decorated.sort((a, b) => {
      const flagDiff = b.isFlagship - a.isFlagship;
      if (flagDiff !== 0) return flagDiff;
      const anomDiff = a.row.is_anomaly - b.row.is_anomaly;
      if (anomDiff !== 0) return anomDiff;
      const priceA = a.row.monthly_cny ?? a.row.call_cny ?? a.row.input_cny ?? 999999;
      const priceB = b.row.monthly_cny ?? b.row.call_cny ?? b.row.input_cny ?? 999999;
      if (priceA !== priceB) return priceA - priceB;
      const slugDiff = a.row.model_slug.localeCompare(b.row.model_slug);
      if (slugDiff !== 0) return slugDiff;
      return a.row.group_name.localeCompare(b.row.group_name);
    });

    const total = decorated.length;
    const offset = (page - 1) * pageSize;
    return {
      ok: true as const,
      domain: maskDomain(domain),
      siteToken: await encodeSiteToken(domain, env),
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      rows: decorated.slice(offset, offset + pageSize).map((d) => d.row),
    };
  }

  if (opts?.shardOnly) return null;

  const core = await loadCoreSnapshot(env);
  if (!core) return null;

  const rows: SnapSiteQuoteRow[] = [];
  if (st) {
    const marketSnaps = await Promise.all(
      core.flagships.map((f) => loadMarketQuotesSnapshot(env, f.slug)),
    );
    for (let i = 0; i < core.flagships.length; i++) {
      const f = core.flagships[i]!;
      const mq = marketSnaps[i];
      if (!mq) continue;
      for (const r of mq.rows) {
        if (r[0] !== st.idx) continue;
        const lane = LANE_NAMES[r[3]] ?? "standard";
        if (laneFilter && lane !== laneFilter) continue;
        const groupName = String(r[1] || "");
        if (groupFilter && groupName.toLowerCase() !== groupFilter) continue;
        if (qFilter) {
          const matchesQ =
            f.canonical.toLowerCase().includes(qFilter) ||
            f.displayName.toLowerCase().includes(qFilter) ||
            f.slug.toLowerCase().includes(qFilter) ||
            groupName.toLowerCase().includes(qFilter);
          if (!matchesQ) continue;
        }
        const gDesc = findGroupDescInSummary(evSt?.groupSummary, groupName);
        rows.push({
          model_slug: f.slug,
          canonical: f.canonical,
          display_name: f.displayName,
          family: f.family,
          lane,
          group_name: groupName,
          group_ratio: r[2],
          kind: KIND_NAMES[r[4]] ?? "token",
          input_cny: scaleOptCny(r[5], qFxScale, 4),
          output_cny: scaleOptCny(r[6], qFxScale, 4),
          cache_cny: scaleOptCny(r[7], qFxScale, 4),
          call_cny: scaleOptCny(r[8], qFxScale, 4),
          monthly_cny: scaleOptCny(r[9], qFxScale, 2),
          savings_pct: r[10],
          is_free: r[11],
          is_anomaly: 0,
          channelTags: extractChannelTagsFromText([groupName, gDesc, f.canonical].filter(Boolean).join(" ")),
        });
      }
    }
  }

  rows.sort((a, b) => {
    const anomDiff = a.is_anomaly - b.is_anomaly;
    if (anomDiff !== 0) return anomDiff;
    const monA = a.monthly_cny ?? 999999;
    const monB = b.monthly_cny ?? 999999;
    if (monA !== monB) return monA - monB;
    const slugDiff = a.model_slug.localeCompare(b.model_slug);
    if (slugDiff !== 0) return slugDiff;
    return a.group_name.localeCompare(b.group_name);
  });

  const total = rows.length;
  const offset = (page - 1) * pageSize;
  return {
    ok: true as const,
    domain: maskDomain(domain),
    siteToken: await encodeSiteToken(domain, env),
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    rows: rows.slice(offset, offset + pageSize),
  };
}

/**
 * Fallback for `/api/v1/sites/:domain/history` when D1 is unavailable (0 D1 reads).
 */
export async function querySiteHistoryFromSnapshot(
  env: Env,
  domain: string,
  shieldCtx?: ShieldRequestContext,
): Promise<Record<string, unknown> | null> {
  const [core, stations, globalShield] = await Promise.all([
    loadCoreSnapshot(env),
    loadStationsSnapshot(env),
    shieldCtx?.active
      ? getGlobalShieldedDomains(env, shieldCtx.policy)
      : Promise.resolve({ domains: new Set<string>(), reasons: new Map<string, string>() }),
  ]);
  if (!core || !stations) return null;
  const st = stations.byDomain.get(domain.toLowerCase());
  const peers = st
    ? await Promise.all(
        (() => {
          const seenNames = new Set<string>();
          const seenClusters = new Set<string>();
          const seenBrands = new Set<string>();
          const selfName = st.name.trim().toLowerCase();
          if (selfName) seenNames.add(selfName);
          const selfCluster = (st.brandCluster || "").trim().toLowerCase();
          if (selfCluster && selfCluster !== "__unbound__") seenClusters.add(selfCluster);
          if (st.brandKey.startsWith("b:")) seenBrands.add(st.brandKey);

          const candidates = stations.list
            .filter((s) => {
              if (s.status !== "active" || s.isFlagged) return false;
              if (s.domainLower === st.domainLower) return false;
              if (Math.abs(s.score - st.score) > 10) return false;
              if (shieldCtx?.active && isDomainInShieldSet(s.domainLower, shieldCtx.policy, globalShield)) {
                return false;
              }
              return true;
            })
            .sort(
              (a, b) =>
                Math.abs(a.score - st.score) - Math.abs(b.score - st.score) ||
                (a.trafficRank ?? 99999999) - (b.trafficRank ?? 99999999) ||
                a.domain.localeCompare(b.domain),
            );

          const picked: SnapStation[] = [];
          for (const p of candidates) {
            const nameKey = p.name.trim().toLowerCase();
            const clusterKey = (p.brandCluster || "").trim().toLowerCase();
            if (nameKey && seenNames.has(nameKey)) continue;
            if (clusterKey && clusterKey !== "__unbound__" && seenClusters.has(clusterKey)) continue;
            if (p.brandKey.startsWith("b:") && seenBrands.has(p.brandKey)) continue;
            if (nameKey) seenNames.add(nameKey);
            if (clusterKey && clusterKey !== "__unbound__") seenClusters.add(clusterKey);
            if (p.brandKey.startsWith("b:")) seenBrands.add(p.brandKey);
            picked.push(p);
            if (picked.length >= 5) break;
          }
          return picked;
        })().map(async (p) => ({
          domain: maskDomain(p.domain),
          siteToken: await encodeSiteToken(p.domain, env),
          name: p.name,
          grade: p.grade,
          score: p.score,
          off_pct: p.offPct,
          uptime_30d: p.uptime30d,
          median_ms: p.medianMs,
          domain_age_days: p.domainAgeDays,
          stability_score: p.stabilityScore,
          traffic_rank: p.trafficRank,
        })),
      )
    : [];

  const recentChanges = core.changes
    .filter((c) => c[1].toLowerCase() === domain.toLowerCase())
    .slice(0, 12)
    .map((c) => ({
      model_slug: c[3],
      model_name: c[4],
      change_type: c[5],
      old_in_cny: c[6],
      new_in_cny: c[7],
      pct_delta: c[8],
      occurred_at: c[9],
    }));

  return {
    ok: true as const,
    domain: maskDomain(domain),
    siteToken: await encodeSiteToken(domain, env),
    priceSeries: [],
    peers,
    recentChanges,
  };
}

/**
 * Returns active ads from `core.json` filtered by schedule & optional placement.
 */
export async function getAdsFromSnapshot(env: Env, placement?: string): Promise<SnapAdSlot[] | null> {
  const core = await loadCoreSnapshot(env);
  if (!core) return null;
  const nowMs = Date.now();
  return core.adSlots.filter((s) => {
    if (!s.isActive) return false;
    if (placement && s.placement !== placement) return false;
    if (s.startsAt && Date.parse(s.startsAt) > nowMs) return false;
    if (s.endsAt && Date.parse(s.endsAt) < nowMs) return false;
    return true;
  });
}

export async function getSnapshotStationByDomain(env: Env, domain: string): Promise<SnapStation | null> {
  const stations = await loadStationsSnapshot(env);
  if (!stations) return null;
  return stations.byDomain.get(domain.toLowerCase()) ?? null;
}

export async function getSnapshotModelBySlug(env: Env, slug: string): Promise<SnapModel | null> {
  const models = await loadModelsSnapshot(env);
  if (!models) return null;
  const clean = slug.trim().toLowerCase();
  return models.bySlug.get(clean) ?? models.byCanonical.get(clean) ?? null;
}

export async function getSitemapSlugsFromSnapshot(env: Env): Promise<string[] | null> {
  const models = await loadModelsSnapshot(env);
  if (!models) return null;
  return models.list
    .filter((m) => m.stationCount >= 50)
    .slice(0, 80)
    .map((m) => m.slug);
}
