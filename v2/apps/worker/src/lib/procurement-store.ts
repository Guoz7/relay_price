import { sanitizeSupplyTrackTitle, type SanitizedSupplyPool } from "@relay/shared";
import type { Env } from "../env.js";
import { loadEvidenceStations } from "./curation.js";
import { loadLiveRateOverrides, normalizeOverrideDomain } from "./rate-overrides.js";
import { loadModelsSnapshot, loadStationsSnapshot, type SnapQuoteTuple, type SnapStation } from "./snapshot.js";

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
  delivery?: {
    score?: number;
    maxScore?: number;
    verdict?: "enterprise_ready" | "partial_verified" | "veto_rejected" | "unprobed";
    passedGates?: string[];
    failedGates?: string[];
    vetoReasons?: string[];
  };
}

export interface ProcurementCandidateRow extends ProcurementBaseRow {
  ledgerEvidence?: LedgerEvidence;
  publicTelemetry?: PublicStationTelemetry | null;
  enterprise?: EnterpriseDeliveryRecord | null;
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

let catalogMemo: { data: ProcurementCatalogSnapshot; loadedAt: number } | null = null;
let publicTelemetryMemo: { data: Record<string, RawPublicTelemetryEntry>; loadedAt: number } | null = null;
let enterpriseDeliveryMemo: { data: Record<string, EnterpriseDeliveryRecord>; loadedAt: number } | null = null;

export function resetProcurementCacheForTests(): void {
  catalogMemo = null;
  publicTelemetryMemo = null;
  enterpriseDeliveryMemo = null;
}

export async function loadEnterpriseDeliverySnapshot(
  env: Env,
): Promise<Record<string, EnterpriseDeliveryRecord>> {
  if (enterpriseDeliveryMemo && Date.now() - enterpriseDeliveryMemo.loadedAt < 60_000) {
    return enterpriseDeliveryMemo.data;
  }
  if (!env.ASSETS) return {};
  try {
    const res = await env.ASSETS.fetch(new Request(`${INTERNAL_ORIGIN}/_internal_snap/enterprise-delivery.json`));
    if (!res.ok) return {};
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) return {};
    const parsed = (await res.json()) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const rawMap =
      parsed.byDomain && typeof parsed.byDomain === "object" && !Array.isArray(parsed.byDomain)
        ? (parsed.byDomain as Record<string, unknown>)
        : parsed.stations && typeof parsed.stations === "object" && !Array.isArray(parsed.stations)
          ? (parsed.stations as Record<string, unknown>)
          : parsed.domains && typeof parsed.domains === "object" && !Array.isArray(parsed.domains)
            ? (parsed.domains as Record<string, unknown>)
            : parsed;
    const normalized: Record<string, EnterpriseDeliveryRecord> = {};
    for (const [key, val] of Object.entries(rawMap)) {
      if (!val || typeof val !== "object" || Array.isArray(val)) continue;
      const dom = key.trim().toLowerCase();
      if (!dom || !dom.includes(".")) continue;
      normalized[dom] = val as EnterpriseDeliveryRecord;
    }
    enterpriseDeliveryMemo = { data: normalized, loadedAt: Date.now() };
    return normalized;
  } catch {
    return {};
  }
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

export function sanitizeProjectId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const clean = raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean.length >= 2 && clean.length <= 64 ? clean : "";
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
      const isFree = tuple[11] === 1;
      if (isFree) continue;

      const kind: "call" | "token" = tuple[4] === 1 ? "call" : "token";
      const inCny = tuple[5];
      const outCny = tuple[6];
      const cacheCny = tuple[7];
      const callCny = tuple[8];

      const dom = st.domainLower;
      const prev = byDomain.get(dom);
      const currPref = kind === primaryKind ? 0 : 1;
      const prevPref = prev ? (prev.kind === primaryKind ? 0 : 1) : 2;
      const currMetric = kind === "call" ? (callCny ?? 999999) : (inCny ?? 999999);
      const prevMetric = prev ? (prev.kind === "call" ? (prev.callCny ?? 999999) : (prev.inCny ?? 999999)) : 999999;
      if (prev && (currPref > prevPref || (currPref === prevPref && currMetric >= prevMetric))) continue;

      const ev = evStations?.byDomain.get(dom);
      const payList = ev?.payMethods ?? [];
      const badges = ev?.contactBadges ?? [];
      const rf = ev?.rateFlag;
      const rateGrade =
        rf === "VERIFIED"
          ? "L-A"
          : rf === "MULTI_SOURCE"
            ? "L-B"
            : rf === "CLAIMED" || rf === "NOTICE_EXPLICIT_RATE"
              ? "L-C"
              : "L-D";
      const rawModels = emMap[dom];
      const rawModel = Array.isArray(rawModels) && rawModels[0] ? String(rawModels[0]) : meta.modelSlug;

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
        group: String(tuple[1] || "default"),
        rawModel,
        callCny,
        inCny,
        outCny,
        cacheCny,
        rateGrade,
        walletRate: st.topupPrice,
        loggedIn: false,
        modelMissingPostLogin: false,
        testKeyReady: false,
        testKeyGroup: "",
        shotsCaptured: 0,
        verifiedNote: "选站全库同源活跃供货商（待登录核率）",
        uptime30d: st.uptime30d,
        medianMs: st.medianMs,
        domainAgeDays: st.domainAgeDays,
        modelCount: st.modelCount,
        trafficRank: st.trafficRank,
        clusterId: st.brandCluster || "independent",
        onboardingGate: ev?.turnstile ? "TURNSTILE" : ev?.emailVerify ? "EMAIL_CODE" : "AUTO",
        minTopupCny: ev?.minTopupCny ?? null,
        payMethods: payList.join(", ") || "支付宝/微信(待核)",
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
  liveRates: Record<string, { rateCny: number; minTopupCny: number | null; payments: string[]; grade: "L-A" | "L-B" }>,
  stationsByDomain?: Map<string, SnapStation>,
  evByDomain?: Map<string, { noticeExcerpt?: string | null; payMethods?: string[]; contactBadges?: string[]; minTopupCny?: number | null; turnstile?: boolean | null; emailVerify?: boolean | null }>,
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

  for (const b of baseRows) {
    const dom = b.domain.toLowerCase();
    seenDomains.add(dom);
    const ov = decisionsMap[dom];
    const lr = liveRates[dom];
    const st = stationsByDomain?.get(dom);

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
    const rateGrade =
      ov?.verifiedRateCny != null
        ? "L-A(采购核定)"
        : lr
          ? `${lr.grade}(全站核定)`
          : b.rateGrade;

    const minTopupCny =
      ov?.minTopupCny !== undefined && ov?.minTopupCny !== null
        ? ov.minTopupCny
        : lr?.minTopupCny ?? b.minTopupCny;
    const payMethods =
      ov?.payMethods || (lr?.payments?.length ? lr.payments.join(", ") : b.payMethods);

    const billDriftPct = ov?.billDriftPct ?? null;
    const enterprise = enterpriseDeliveryByDomain?.[dom] ?? null;
    const baseContact = ov?.contactOverride ?? b.contact;
    const resolvedContact =
      baseContact && baseContact.trim() ? baseContact : formatEnterpriseContactFallback(enterprise?.contacts);

    out.push({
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
      uptime30d: b.uptime30d ?? st?.uptime30d ?? null,
      medianMs: b.medianMs ?? st?.medianMs ?? null,
      domainAgeDays: b.domainAgeDays ?? st?.domainAgeDays ?? null,
      modelCount: b.modelCount ?? st?.modelCount ?? null,
      trafficRank: b.trafficRank ?? st?.trafficRank ?? null,
      kind,
      group: ov?.groupOverride || b.group,
      rawModel: ov?.rawModelOverride || b.rawModel,
      rateGrade,
      walletRate,
      loggedIn: b.loggedIn || stage !== "shortlisted",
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
      billVerdict: computeBillVerdict(billDriftPct),
      productionChannelId: ov?.productionChannelId || "",
      adminNote: ov?.adminNote || b.verifiedNote || "",
      hasOverride: Boolean(ov),
      isManualEntry: false,
      loginUrl: `https://${dom}/login`,
      topupUrl: `https://${dom}/topup`,
      pricingUrl: `https://${dom}/pricing`,
      updatedAt: ov?.updatedAt ?? null,
      publicTelemetry: resolvePublicTelemetryForModel(publicTelemetryByDomain?.[dom], meta.modelSlug),
      enterprise,
    });
  }

  // Append manually added off-catalog B2B suppliers (hydrated from stations + evidence + public telemetry)
  for (const [dom, ov] of Object.entries(decisionsMap)) {
    if (seenDomains.has(dom)) continue;
    const lr = liveRates[dom];
    const st = stationsByDomain?.get(dom);
    const ev = evByDomain?.get(dom);
    const enterprise = enterpriseDeliveryByDomain?.[dom] ?? null;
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
    const manualBaseContact = ov.contactOverride || (ev?.contactBadges?.length ? ev.contactBadges.join(" · ") : "");
    const resolvedManualContact =
      manualBaseContact && manualBaseContact.trim()
        ? manualBaseContact
        : formatEnterpriseContactFallback(enterprise?.contacts);

    out.push({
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
      group: ov.groupOverride || "default",
      rawModel: ov.rawModelOverride || meta.modelSlug,
      callCny: kind === "call" ? effectiveUnitCny : null,
      inCny: kind === "token" ? effectiveUnitCny : null,
      outCny: kind === "token" ? effectiveOutputCny : null,
      cacheCny: null,
      rateGrade: ov.verifiedRateCny != null ? "L-A(采购核定)" : lr ? lr.grade : "手动录入",
      walletRate: ov.verifiedRateCny ?? lr?.rateCny ?? 1.0,
      loggedIn: ov.stage !== "shortlisted",
      modelMissingPostLogin: ov.stage === "trap_rejected",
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
      billVerdict: computeBillVerdict(billDriftPct),
      productionChannelId: ov.productionChannelId || "",
      adminNote: ov.adminNote || "",
      hasOverride: true,
      isManualEntry: true,
      loginUrl: `https://${dom}/login`,
      topupUrl: `https://${dom}/topup`,
      pricingUrl: `https://${dom}/pricing`,
      updatedAt: ov.updatedAt,
      publicTelemetry: resolvePublicTelemetryForModel(publicTelemetryByDomain?.[dom], meta.modelSlug),
      enterprise,
    });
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
    if (r.loggedIn || r.stage !== "shortlisted") verified += 1;
    if (r.stage === "gate2_approved" || r.stage === "pilot_testing") gate2Approved += 1;
    if (r.stage === "gate3_primary") primary += 1;
    if (r.stage === "gate3_backup") backup += 1;

    if (r.effectiveUnitCny != null && r.effectiveUnitCny > 0) {
      if (r.kind === primaryKind) {
        if (lowestUnit == null || r.effectiveUnitCny < lowestUnit) lowestUnit = r.effectiveUnitCny;
        if (r.loggedIn && (lowestVerified == null || r.effectiveUnitCny < lowestVerified)) {
          lowestVerified = r.effectiveUnitCny;
        }
      }
      if (r.kind === "call") {
        if (lowestCallUnit == null || r.effectiveUnitCny < lowestCallUnit) lowestCallUnit = r.effectiveUnitCny;
      }
    }
  }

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
    lowestUnitCny: lowestUnit,
    lowestVerifiedUnitCny: lowestVerified,
    lowestCallUnitCny: primaryKind === "token" ? lowestCallUnit : null,
  };
}

async function loadAllMergedProjects(
  env: Env,
  selectedProjectId?: string,
): Promise<{
  generatedAt: string;
  stateUpdatedAt: string;
  summaries: ProcurementProjectSummary[];
  mergedRowsById: Map<string, ProcurementCandidateRow[]>;
}> {
  const [
    catalog,
    kvState,
    rateStore,
    stationsSnap,
    modelsSnap,
    evStations,
    publicTelemetry,
    enterpriseDeliveryByDomain,
  ] = await Promise.all([
    loadCatalogSnapshot(env),
    loadKvState(env),
    loadLiveRateOverrides(env),
    loadStationsSnapshot(env).catch(() => null),
    loadModelsSnapshot(env).catch(() => null),
    loadEvidenceStations(env).catch(() => null),
    loadPublicTelemetrySnapshot(env),
    loadEnterpriseDeliverySnapshot(env),
  ]);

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
  const firstId = baseById.keys().next().value as string | undefined;
  const activeTargetId =
    selectedProjectId && baseById.has(selectedProjectId) ? selectedProjectId : firstId;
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

async function attachLedger(env: Env, project: ProcurementProjectSummary, rows: ProcurementCandidateRow[]) {
  if (!rows.length || !project.runId) return;
  try {
    const res = await env.DB.prepare(
      `SELECT domain,${ledgerFields} FROM procurement_ledger WHERE model_slug=? AND run_id=?`,
    ).bind(project.modelSlug, project.runId).all<LedgerEvidence & { domain: string }>();
    const lookup = new Map((res.results ?? []).map(({ domain, ...entry }) => [JSON.stringify([domain, entry.group_name]), entry]));
    for (const row of rows) {
      const entry = lookup.get(JSON.stringify([row.domain.toLowerCase(), row.group]));
      if (entry) row.ledgerEvidence = entry;
    }
  } catch {
    // Preserve the existing KV/snapshot workspace when D1 is unavailable.
  }
}

export async function loadProcurementWorkspace(
  env: Env,
  selectedProjectId?: string,
): Promise<{
  generatedAt: string;
  stateUpdatedAt: string;
  projects: ProcurementProjectSummary[];
  activeProject: ProcurementProjectSummary | null;
  rows: ProcurementCandidateRow[];
}> {
  const { generatedAt, stateUpdatedAt, summaries, mergedRowsById } = await loadAllMergedProjects(
    env,
    selectedProjectId,
  );

  const targetId =
    selectedProjectId && mergedRowsById.has(selectedProjectId)
      ? selectedProjectId
      : summaries[0]?.id ?? null;

  const activeProject = summaries.find(s => s.id === targetId) ?? null;
  const rows = targetId ? mergedRowsById.get(targetId) ?? [] : [];
  if (activeProject) await attachLedger(env, activeProject, rows);
  return { generatedAt, stateUpdatedAt, projects: summaries, activeProject, rows };
}

/**
 * Public read-only summary for the self-operated gateway page: exposes distinct anonymized supplier counts,
 * track-level procurement vs official benchmarks, and sanitized node tiers without any upstream domains, keys, or notes.
 */
export async function summarizeSanitizedSupplyPool(env: Env): Promise<SanitizedSupplyPool> {
  const { summaries, mergedRowsById } = await loadAllMergedProjects(env);

  const evaluatedDomains = new Set<string>();
  const verifiedDomains = new Set<string>();
  const rejectedDomains = new Set<string>();
  let onlineLinesCount = 0;

  type NodeCandidate = {
    domain: string;
    rankScore: number;
    category: ProcurementCategory;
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

  for (const proj of summaries) {
    for (const trap of proj.traps ?? []) {
      const dom = normalizeOverrideDomain(trap.domain);
      if (dom) {
        evaluatedDomains.add(dom);
        rejectedDomains.add(dom);
      }
    }
    const rows = mergedRowsById.get(proj.id) ?? [];
    for (const r of rows) {
      evaluatedDomains.add(r.domain);
      if (r.stage === "trap_rejected") {
        rejectedDomains.add(r.domain);
        continue;
      }
      if (r.loggedIn || r.stage !== "shortlisted") {
        verifiedDomains.add(r.domain);
      }
      const isOnline = r.stage === "gate3_primary" || r.stage === "gate3_backup" || r.stage === "pilot_testing";
      if (isOnline) onlineLinesCount += 1;

      if (isOnline || r.stage === "stage25_verified" || r.stage === "gate2_approved") {
        const stageKind: NodeCandidate["stageKind"] =
          r.stage === "gate3_primary"
            ? "primary"
            : r.stage === "gate3_backup"
              ? "backup"
              : r.stage === "pilot_testing"
                ? "pilot"
                : "verified";
        const stageLabel =
          stageKind === "primary"
            ? "主力直连"
            : stageKind === "backup"
              ? "异构热备"
              : stageKind === "pilot"
                ? "三单试跑中"
                : "已登核价";
        const stageWeight =
          stageKind === "primary" ? 0 : stageKind === "backup" ? 1 : stageKind === "pilot" ? 2 : 3;
        const cand: NodeCandidate = {
          domain: r.domain,
          rankScore: stageWeight * 1000 + (r.rank || 999),
          category: proj.category,
          modelSlug: proj.modelSlug,
          stageLabel,
          stageKind,
          effectiveUnitCny: r.effectiveUnitCny,
          unitLabel:
            r.kind === "call"
              ? proj.category === "text"
                ? "元/次"
                : proj.unitLabel
              : "元/M token",
          uptime30d: r.uptime30d,
          medianMs: r.medianMs,
          rateGrade: r.rateGrade || "—",
          billVerdict: r.billVerdict ?? null,
        };
        const prev = nodeByDomain.get(r.domain);
        if (!prev || cand.rankScore < prev.rankScore) {
          nodeByDomain.set(r.domain, cand);
        }
      }
    }
  }

  const sortedNodes = [...nodeByDomain.values()].sort((a, b) => a.rankScore - b.rankScore).slice(0, 12);

  return {
    projectCount: summaries.length,
    evaluatedSuppliersCount: evaluatedDomains.size,
    verifiedSuppliersCount: verifiedDomains.size,
    onlineLinesCount,
    rejectedTrapsCount: rejectedDomains.size,
    tracks: summaries.map((p) => ({
      id: p.id,
      modelSlug: p.modelSlug,
      title: sanitizeSupplyTrackTitle(p.modelSlug, p.title),
      category: p.category,
      unitLabel: p.unitLabel,
      officialBenchmarkCny:
        p.category === "text" ? p.officialInputCny : p.officialCallCny,
      lowestVerifiedUnitCny: p.lowestVerifiedUnitCny ?? null,
      verifiedCount: p.counts.verified,
      primaryCount: p.counts.primary,
      backupCount: p.counts.backup,
      rejectedCount: p.counts.rejected,
    })),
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

export async function upsertProcurementProject(
  env: Env,
  projectId: string,
  patch: Partial<ProcurementProjectMeta> & { seedRows?: ProcurementBaseRow[] },
): Promise<{ ok: boolean; projectId: string }> {
  const pid = sanitizeProjectId(projectId);
  if (!pid) return { ok: false, projectId: "" };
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
  return { ok: saved, projectId: pid };
}

export async function deleteProcurementProject(
  env: Env,
  projectId: string,
): Promise<{ ok: boolean; removed: boolean }> {
  const pid = sanitizeProjectId(projectId);
  if (!pid) return { ok: false, removed: false };
  const state = await loadKvState(env);
  const hadCustom = Boolean(state.projectOverrides[pid]);
  delete state.projectOverrides[pid];
  if (!state.deletedProjects.includes(pid)) {
    state.deletedProjects.push(pid);
  }
  const saved = await saveKvState(env, state);
  return { ok: saved, removed: hadCustom || true };
}

export async function upsertProcurementDecision(
  env: Env,
  projectId: string,
  rawDomain: string,
  patch: Partial<ProcurementDecisionOverride>,
): Promise<{ ok: boolean; decision?: ProcurementDecisionOverride }> {
  const pid = sanitizeProjectId(projectId);
  const dom = normalizeOverrideDomain(rawDomain);
  if (!pid || !dom) return { ok: false };

  const state = await loadKvState(env);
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
  return { ok: saved, decision: next };
}

export async function batchUpdateProcurementStage(
  env: Env,
  projectId: string,
  domains: string[],
  stage: ProcurementStage,
  pilotBudgetCny?: number | null,
  adminNote?: string | null,
): Promise<{ ok: boolean; updatedCount: number }> {
  const pid = sanitizeProjectId(projectId);
  if (!pid || !VALID_PROCUREMENT_STAGES.has(stage)) return { ok: false, updatedCount: 0 };

  const state = await loadKvState(env);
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
  return { ok: saved, updatedCount: count };
}

export async function deleteProcurementDecision(
  env: Env,
  projectId: string,
  rawDomain: string,
): Promise<{ ok: boolean; removed: boolean }> {
  const pid = sanitizeProjectId(projectId);
  const dom = normalizeOverrideDomain(rawDomain);
  if (!pid || !dom) return { ok: false, removed: false };

  const state = await loadKvState(env);
  const projDecs = state.decisions[pid];
  if (!projDecs || !projDecs[dom]) return { ok: true, removed: false };

  delete projDecs[dom];
  const saved = await saveKvState(env, state);
  return { ok: saved, removed: true };
}
