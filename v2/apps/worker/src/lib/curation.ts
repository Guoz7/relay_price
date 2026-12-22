import {
  CHANNEL_TAG_CATALOG,
  DEFAULT_FUTURE_GRACE_MS,
  FEATURE_FLAGS,
  classifyPriceZone,
  decodeChannelMask,
  extractChannelMaskFromText,
  extractChannelTagsFromText,
  parseChannelTagCsv,
  type Activity24h,
  type ChannelTagId,
  type CurationTier,
  type EvidenceGrade,
  type Gate1Policy,
  type GateStatusItem,
  type ModelGroupOffer,
  type ModelVerifSummary,
  type PriceZone,
  type RateFlag,
  type SevenGatePassport,
  type StationDossier,
  type StationInfraSummary,
  type StationOverallStability,
  type StationSignupBonus,
  type StationStatusPageMeta,
  type SupportGrade,
  type TrialBadge,
  type TrialGrade,
} from "@relay/shared";
import type { Env } from "../env.js";
import {
  hasVerifiableLaEvidence,
  loadLiveRateOverrides,
  normalizeOverrideDomain,
  resetRateOverrideCacheForTests,
  type LiveRateOverride,
} from "./rate-overrides.js";
import { maskDomain } from "./shield.js";
import { countHeartbeatSamples } from "./value.js";

const INTERNAL_ORIGIN = "https://internal.local";
const MAX_MODEL_EVIDENCE_CACHE = 128;

export const GATE1_TTL_HOURS = 168; // 7d
export const GATE2_MODEL_VERIFIED_TTL_HOURS = 48; // 48h (L-A)
export const GATE2_LISTING_TTL_HOURS = 24; // 24h (L-C)
export const GATE3_VERIFIED_TTL_HOURS = 72; // 72h (L-A)
export const GATE3_MULTI_SOURCE_TTL_HOURS = 48; // 48h (L-B)
export const GATE4_ACTIVITY_TTL_HOURS = 48; // 48h
export const GATE5_PERF_TTL_HOURS = 48; // 48h
export const GATE6_TRIAL_TTL_HOURS = 168; // 7d
export const GATE7_SUPPORT_TTL_HOURS = 336; // 14d

const VALID_GATE1_POLICIES = new Set<Gate1Policy>([
  "OPEN",
  "COMPANION",
  "BLOCKED",
  "CF_SHIELD",
  "REDIRECT",
  "TIMEOUT",
  "UNKNOWN",
]);

const VALID_RATE_FLAGS = new Set<RateFlag>([
  "VERIFIED",
  "MULTI_SOURCE",
  "CLAIMED",
  "SUSPECTED_DEFAULT_73",
  "AMBIGUOUS_73",
  "LIKELY_TRUE_USD",
  "USD_FX_CONFLICT",
  "NULL_RATE",
  "ANCHOR_INFERRED_73",
  "NOTICE_EXPLICIT_RATE",
]);

const VALID_TRIAL_GRADES = new Set<TrialGrade>([
  "FREE",
  "CARD_KEY",
  "LOW_ENTRY",
  "MID_ENTRY",
  "HIGH_ENTRY",
  "UNKNOWN",
]);

const VALID_SUPPORT_GRADES = new Set<SupportGrade>(["FULL", "BASIC", "DOCS_ONLY", "NONE"]);

export type ActiveCurationTierParam = "all" | "tier1" | "tier2" | "tier3";

export type EvidenceStationRawTuple = readonly unknown[];

export interface EvidenceStationsRaw {
  schema?: number;
  trackedModels?: string[];
  s?: Record<string, EvidenceStationRawTuple>;
}

/**
 * Decoded per-station evidence record from `_internal_snap/evidence-stations.json`.
 * Supports append-only schema 3 tuples and the shorter schema 2/1 records.
 */
export interface EvidenceStationRecord {
  minTopupCny: number | null;
  fetchedAt: string | null;
  gate1Policy: Gate1Policy;
  gate1Detail: string | null;
  gate1ProbedAt: string | null;
  rateFlag: RateFlag | null;
  rateExtracted: number | null;
  trialGrade: TrialGrade | null;
  regFlags: number;
  registrationEnabled: boolean | null;
  emailVerify: boolean | null;
  turnstile: boolean | null;
  payMethods: string[];
  supportGrade: SupportGrade | null;
  supportSummary: string | null;
  statusPageUrl: string | null;
  enrichedAt: string | null;
  correctedTopupCny?: number | null;
  /** Verbatim notice / top-up page evidence for the rate (optional tuple index 22, backward compatible). */
  rateEvidence?: string | null;
  /** Independent status page live telemetry (optional tuple index 23, backward compatible). */
  statusPageMeta?: StationStatusPageMeta | null;
  /** Public infrastructure summary (optional tuple index 24, backward compatible). */
  infra?: StationInfraSummary | null;
  postLoginGroupsCount?: number | null;
  keyVerifiedModels?: StationDossier["keyVerifiedModels"];
  signupBonus?: StationSignupBonus | null;
  overallStability?: StationOverallStability | null;
  hasSchema2: boolean;
  // Schema 3 zero-open dossier extensions (indices 15..21)
  channelMask?: number;
  featureFlags?: number;
  systemLabel?: string | null;
  noticeExcerpt?: string | null;
  lastAnnouncementAt?: string | null;
  contactBadges?: string[];
  groupSummary?: ModelGroupOffer[];
  hasSchema3?: boolean;
  /** Non-null when derived from a KV live rate override; prevents root-domain fallback bleed. */
  liveOverrideBoundDomain?: string | null;
}

export interface EvidenceStationsLoaded {
  schema: number;
  trackedModels: Set<string>;
  byDomain: Map<string, EvidenceStationRecord>;
  byRoot?: Map<string, EvidenceStationRecord>;
  /** Static pre-override domain map so root fallback never inherits a KV override from the root domain. */
  baseByDomain?: Map<string, EvidenceStationRecord>;
}

export type EvidenceModelTuple = [
  string | null, // 0: rawModelName
  1 | 0 | null, // 1: defaultGroupAvailable
  string[], // 2: protocols
  number?, // 3: modelChannelMask (Schema 3)
  ModelGroupOffer[]?, // 4: modelGroups (Schema 3)
];
export type EvidenceModelLoaded = Map<string, EvidenceModelTuple>;

export interface CurationVerifRecord {
  modelSlug: string;
  tier?: string | null;
  verdict: string;
  verifiedAt: string | null;
  ttftMs: number | null;
  tps: number | null;
  uptime24h: number | null;
  sourceName: string | null;
}

export type VerifTupleLike = readonly [
  string, // 0: tier
  string, // 1: verdict
  string, // 2: modelSlug
  number | null, // 3: uptime24h
  number | null, // 4: ttftMs
  number | null, // 5: tps
  number | null, // 6: cacheHitRate
  number | null, // 7: iqPassed
  number | null, // 8: iqTotal
  string, // 9: sourceName
  string | null, // 10: summary
  string | null, // 11: proofUrl
  string, // 12: verifiedAt
];

/**
 * Strictly neutral, identity-agnostic input for computing a 7-Gate Passport.
 * NEVER accepts site identity, self-operated flags, or partner tier.
 */
export interface SevenGatePassportInput {
  modelSlug?: string | null;
  canonical?: string | null;
  verifLevel?: string | null;
  verifications?: readonly CurationVerifRecord[] | null;
  modelVerif?: ModelVerifSummary | null;
  rawModelName?: string | null;
  defaultGroupAvailable?: boolean | null;
  hasModelListing?: boolean;
  uptime30d?: number | null;
  medianMs?: number | null;
  hbStrip?: string | null;
  activity24h?: Activity24h | null;
  verifCacheRate?: number | null;
  topupPrice?: number | null;
  minTopupCny?: number | null;
  hasFree?: boolean;
  fetchedAt?: string | null;
  evidenceStation?: EvidenceStationRecord | null;
  nowMs?: number;
}

export interface VetoFilters {
  onlyVerifiedRate?: boolean;
  onlyHasSupport?: boolean;
  onlyLowTrial?: boolean;
  onlyModelVerified?: boolean;
  onlyBonus?: boolean;
  onlyStable99?: boolean;
}

export interface VetoFilterableRow {
  passport?: SevenGatePassport | null;
  hasFree?: boolean;
  modelVerif?: Pick<ModelVerifSummary, "level"> | null;
  dossier?: StationDossier | null;
  uptime30d?: number | null;
  hbStrip?: string | null;
}

/**
 * Strictly domain-agnostic & identity-agnostic curation input.
 *
 * GOVERNANCE REDLINE #1:
 * NEVER accept or read domain, self-operated identity, or partner tier in evaluation.
 * Identical technical, verification, and evidence metrics MUST ALWAYS yield identical
 * `curationTier`, `curationReasons`, `modelVerif`, `trialBadge`, `activity24h`, and `passport`.
 */
export interface RowCurationInput {
  modelSlug: string;
  canonical?: string | null;
  verifLevel: string;
  verifications?: readonly CurationVerifRecord[] | null;
  uptime30d: number | null;
  medianMs: number | null;
  hbStrip: string;
  hasFree: boolean;
  priceZone: PriceZone;
  topupPrice?: number | null;
  minTopupCny?: number | null;
  fetchedAt?: string | null;
  rawModelName?: string | null;
  defaultGroupAvail?: 1 | 0 | boolean | null;
  protocols?: readonly string[] | null;
  verifCacheRate?: number | null;
  evidenceStation?: EvidenceStationRecord | null;
  nowMs?: number;
}

export interface RowCurationResult {
  minTopupCny: number | null;
  trialBadge: TrialBadge;
  modelVerif: ModelVerifSummary;
  activity24h: Activity24h;
  /** Website answered recently (scrape success + heartbeat). NOT model-level evidence. */
  siteReachableRecent: boolean;
  /** Valid heartbeat samples behind `uptime30d` (from `hbStrip`). */
  uptimeSamples: number | null;
  /** Explicit station-level (modelSlug="unknown") ping latency & source, strictly isolated from other-model probes. */
  externalStationLatencyMs?: number | null;
  externalProbeSource?: string | null;
  curationTier: CurationTier;
  curationReasons: string[];
  rawModelName: string | null;
  rawModelAliasMismatch: boolean;
  defaultGroupAvailable: boolean | null;
  protocols: string[];
  fetchedAt: string | null;
  passport: SevenGatePassport;
}

export interface CurationSummary {
  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
  activeTier: ActiveCurationTierParam;
  modelVerifiedCount: number;
  aliasMismatchCount: number;
}

const EMPTY_EVIDENCE_STATIONS: EvidenceStationsLoaded = {
  schema: 1,
  trackedModels: new Set<string>(),
  byDomain: new Map<string, EvidenceStationRecord>(),
  byRoot: new Map<string, EvidenceStationRecord>(),
};

const EMPTY_EVIDENCE_MODEL: EvidenceModelLoaded = new Map<string, EvidenceModelTuple>();

// PSL-safe registrable-root helpers mirroring `tools/psl.py` so sibling/root domains
// (e.g. `api.aiberm.com` <-> `aiberm.com`, `b.apiyi.com` <-> `vip.apiyi.com`) recover
// station/model evidence and verifications without shared-host collisions.
const CN_PROVINCES = [
  "bj", "sh", "tj", "cq", "he", "sx", "nm", "ln", "jl", "hl", "js", "zj", "ah", "fj", "jx", "sd", "ha", "hb",
  "hn", "gd", "gx", "hi", "sc", "gz", "yn", "xz", "sn", "gs", "qh", "nx", "xj", "tw", "hk", "mo",
];

const MULTI_LEVEL_TLDS = new Set<string>([
  "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn",
  "co.uk", "org.uk", "me.uk", "co.jp", "ne.jp", "or.jp",
  "com.hk", "com.tw", "org.tw", "com.sg", "com.au", "co.kr", "co.nz", "co.in",
  "com.br", "com.mx", "com.tr", "com.my", "com.vn", "co.id", "my.id", "web.id", "biz.id",
  "it.com", "eu.org", "eu.cc", "pp.ua", "us.kg", "edu.kg", "xx.kg", "dpdns.org", "qzz.io", "indevs.in",
  "uk.com", "us.com", "cn.com", "de.com", "jp.net", "ru.com", "br.com", "sa.com", "uk.net", "gb.net", "za.com",
  "ggff.net", "de5.net", "cc.cd", "us.ci",
  ...CN_PROVINCES.map((p) => `${p}.cn`),
]);

const SHARED_HOST_SUFFIXES = new Set<string>([
  "pages.dev", "workers.dev", "vercel.app", "netlify.app", "github.io", "gitlab.io", "hf.space", "zeabur.app",
  "onrender.com", "railway.app", "up.railway.app", "fly.dev", "herokuapp.com", "azurewebsites.net", "appspot.com",
  "web.app", "firebaseapp.com", "trycloudflare.com", "ngrok-free.app", "ngrok.io", "duckdns.org", "ddns.net",
  "hopto.org", "sytes.net", "serveo.net", "cloudns.ch", "cloudns.org", "cloudns.be", "cloudns.asia", "cloudns.nz",
  "nyc.mn", "hidns.co", "dynv6.net", "is-a.dev", "js.org", "deno.dev", "replit.dev", "repl.co", "clawcloudrun.com",
  "koyeb.app", "glitch.me", "pythonanywhere.com", "streamlit.app", "dedyn.io",
  "sslip.io", "nip.io", "xip.io", "traefik.me", "lvh.me", "localtest.me", "ts.net", "ccwu.cc", "kdns.fr",
  "myddns.me", "abrdns.com", "serv00.net", "ct8.pl", "cloud-ip.cc", "ip.cc", "dns.navy", "no-ip.org",
  "no-ip.biz", "mooo.com", "strangled.net", "chickenkiller.com", "dynu.net", "cpolar.cn", "cpolar.top",
  "natappfree.cc",
]);

export function normalizeDomainHost(domain: string | null | undefined): string {
  let d = (domain || "").trim().toLowerCase();
  const protoIdx = d.indexOf("://");
  if (protoIdx >= 0) d = d.slice(protoIdx + 3);
  d = d.split("/", 1)[0]!.split(":", 1)[0]!.replace(/^\.+|\.+$/g, "");
  return d.startsWith("www.") ? d.slice(4) : d;
}

function longestPublicSuffix(d: string, suffixes: ReadonlySet<string>): string | null {
  let best: string | null = null;
  for (const s of suffixes) {
    if (d.endsWith(`.${s}`) && (best === null || s.length > best.length)) {
      best = s;
    }
  }
  return best;
}

export function sharedHostOf(domain: string | null | undefined): string | null {
  const d = normalizeDomainHost(domain);
  return d ? longestPublicSuffix(d, SHARED_HOST_SUFFIXES) : null;
}

export function multiLevelSuffixOf(domain: string | null | undefined): string | null {
  const d = normalizeDomainHost(domain);
  return d ? longestPublicSuffix(d, MULTI_LEVEL_TLDS) : null;
}

export function isBarePublicSuffix(domain: string | null | undefined): boolean {
  const d = normalizeDomainHost(domain);
  return Boolean(d) && (SHARED_HOST_SUFFIXES.has(d) || MULTI_LEVEL_TLDS.has(d));
}

export function registrableRoot(domain: string | null | undefined): string {
  const d = normalizeDomainHost(domain);
  if (!d) return "";
  const parts = d.split(".").filter(Boolean);
  const suffix = longestPublicSuffix(d, SHARED_HOST_SUFFIXES) || longestPublicSuffix(d, MULTI_LEVEL_TLDS);
  if (suffix) {
    const n = suffix.split(".").length + 1;
    return parts.slice(-n).join(".");
  }
  return parts.length >= 2 ? parts.slice(-2).join(".") : d;
}

function scoreEvidenceStationRichness(rec: EvidenceStationRecord): number {
  return (
    (rec.hasSchema3 ? 40 : rec.hasSchema2 ? 20 : 5) +
    (rec.rateFlag ? 10 : 0) +
    (rec.minTopupCny != null ? 5 : 0) +
    (rec.supportGrade ? 4 : 0) +
    (rec.groupSummary && rec.groupSummary.length > 0 ? 4 : 0)
  );
}

function stripSiblingVerifiedRate(rec: EvidenceStationRecord): EvidenceStationRecord {
  if (rec.rateFlag !== "VERIFIED") return rec;
  return {
    ...rec,
    rateFlag: null,
    rateExtracted: null,
    correctedTopupCny: null,
    rateEvidence: null,
  };
}

function buildEvidenceStationRootIndex(byDomain: ReadonlyMap<string, EvidenceStationRecord>): Map<string, EvidenceStationRecord> {
  const byRoot = new Map<string, EvidenceStationRecord>();
  for (const [dom, rec] of byDomain.entries()) {
    // KV live rate overrides are strictly domain-scoped and NEVER enter the root fallback index.
    if (rec.liveOverrideBoundDomain) continue;
    const dNorm = normalizeDomainHost(dom);
    if (!dNorm || sharedHostOf(dNorm) || isBarePublicSuffix(dNorm)) continue;
    const root = registrableRoot(dNorm);
    if (!root || root === dNorm) {
      if (root) byRoot.set(root, rec);
      continue;
    }
    // Never let a sibling subdomain's VERIFIED rate spill into the root fallback index.
    const candidate = stripSiblingVerifiedRate(rec);
    const existing = byRoot.get(root);
    if (!existing) {
      byRoot.set(root, candidate);
    } else if (!byDomain.has(root) && scoreEvidenceStationRichness(candidate) > scoreEvidenceStationRichness(existing)) {
      byRoot.set(root, candidate);
    }
  }
  return byRoot;
}

export function lookupEvidenceStation(
  loaded: EvidenceStationsLoaded | null | undefined,
  domain: string | null | undefined,
): EvidenceStationRecord | null {
  if (!loaded || !domain) return null;
  const dLow = domain.trim().toLowerCase();
  if (!dLow) return null;
  const exact = loaded.byDomain.get(dLow);
  if (exact) return exact;
  const dNorm = normalizeDomainHost(dLow);
  if (!dNorm) return null;
  if (dNorm !== dLow) {
    const normHit = loaded.byDomain.get(dNorm);
    if (normHit) return normHit;
  }
  if (sharedHostOf(dNorm) || isBarePublicSuffix(dNorm)) return null;
  const root = registrableRoot(dNorm);
  if (!root) return null;
  // Root fallback MUST NEVER inherit a KV live rate override from root or sibling domains.
  const rootExact = loaded.baseByDomain ? loaded.baseByDomain.get(root) : loaded.byDomain.get(root);
  if (rootExact && !rootExact.liveOverrideBoundDomain) {
    return rootExact;
  }
  const rootFallback = loaded.byRoot?.get(root) ?? null;
  if (rootFallback && !rootFallback.liveOverrideBoundDomain) {
    return rootFallback;
  }
  return null;
}

const evidenceModelRootCache = new WeakMap<EvidenceModelLoaded, Map<string, EvidenceModelTuple>>();

function scoreEvidenceModelRichness(tuple: EvidenceModelTuple): number {
  return (tuple[2]?.length ?? 0) * 10 + (tuple[0] ? 5 : 0) + (tuple[1] != null ? 2 : 0) + (tuple[4]?.length ?? 0);
}

function getEvidenceModelRootIndex(loaded: EvidenceModelLoaded): Map<string, EvidenceModelTuple> {
  let byRoot = evidenceModelRootCache.get(loaded);
  if (byRoot) return byRoot;
  byRoot = new Map<string, EvidenceModelTuple>();
  for (const [dom, tuple] of loaded.entries()) {
    const dNorm = normalizeDomainHost(dom);
    if (!dNorm || sharedHostOf(dNorm) || isBarePublicSuffix(dNorm)) continue;
    const root = registrableRoot(dNorm);
    if (!root) continue;
    if (root === dNorm) {
      byRoot.set(root, tuple);
      continue;
    }
    const existing = byRoot.get(root);
    if (!existing) {
      byRoot.set(root, tuple);
    } else if (!loaded.has(root) && scoreEvidenceModelRichness(tuple) > scoreEvidenceModelRichness(existing)) {
      byRoot.set(root, tuple);
    }
  }
  evidenceModelRootCache.set(loaded, byRoot);
  return byRoot;
}

export function lookupEvidenceModel(
  loaded: EvidenceModelLoaded | null | undefined,
  domain: string | null | undefined,
): EvidenceModelTuple | undefined {
  if (!loaded || loaded.size === 0 || !domain) return undefined;
  const dLow = domain.trim().toLowerCase();
  if (!dLow) return undefined;
  const exact = loaded.get(dLow);
  if (exact) return exact;
  const dNorm = normalizeDomainHost(dLow);
  if (!dNorm) return undefined;
  if (dNorm !== dLow) {
    const normHit = loaded.get(dNorm);
    if (normHit) return normHit;
  }
  if (sharedHostOf(dNorm) || isBarePublicSuffix(dNorm)) return undefined;
  const root = registrableRoot(dNorm);
  if (!root) return undefined;
  const rootExact = loaded.get(root);
  if (rootExact) return rootExact;
  return getEvidenceModelRootIndex(loaded).get(root);
}

const verifRecordRootCache = new WeakMap<object, { byLower: Map<string, unknown[]>; byRoot: Map<string, unknown[]> }>();

function getVerifIndex<T>(container: Record<string, readonly T[]> | ReadonlyMap<string, readonly T[]>): {
  byLower: Map<string, T[]>;
  byRoot: Map<string, T[]>;
} {
  const cached = verifRecordRootCache.get(container as object);
  if (cached) return cached as { byLower: Map<string, T[]>; byRoot: Map<string, T[]> };
  const byLower = new Map<string, T[]>();
  const byRoot = new Map<string, T[]>();
  const entries: Array<[string, readonly T[]]> =
    container instanceof Map ? Array.from(container.entries()) : Object.entries(container);
  for (const [dom, list] of entries) {
    if (!Array.isArray(list) || list.length === 0) continue;
    const dLow = dom.trim().toLowerCase();
    if (!dLow) continue;
    const existingLow = byLower.get(dLow);
    if (existingLow) existingLow.push(...list);
    else byLower.set(dLow, [...list]);
    const dNorm = normalizeDomainHost(dLow);
    if (!dNorm || sharedHostOf(dNorm) || isBarePublicSuffix(dNorm)) continue;
    const root = registrableRoot(dNorm);
    if (!root) continue;
    if (root === dNorm) {
      // Prefer bare root records first in root bucket
      const prev = byRoot.get(root);
      byRoot.set(root, prev ? [...list, ...prev] : [...list]);
    } else {
      const prev = byRoot.get(root);
      if (prev) prev.push(...list);
      else byRoot.set(root, [...list]);
    }
  }
  const built = { byLower, byRoot };
  verifRecordRootCache.set(container as object, built);
  return built;
}

export function lookupDomainVerifications<T>(
  container: Record<string, readonly T[]> | ReadonlyMap<string, readonly T[]> | null | undefined,
  domain: string | null | undefined,
): T[] {
  if (!container || !domain) return [];
  const dLow = domain.trim().toLowerCase();
  if (!dLow) return [];
  const idx = getVerifIndex(container);
  const exact = idx.byLower.get(dLow);
  if (exact && exact.length > 0) return exact;
  const dNorm = normalizeDomainHost(dLow);
  if (!dNorm) return [];
  if (dNorm !== dLow) {
    const normHit = idx.byLower.get(dNorm);
    if (normHit && normHit.length > 0) return normHit;
  }
  if (sharedHostOf(dNorm) || isBarePublicSuffix(dNorm)) return [];
  const root = registrableRoot(dNorm);
  if (!root) return [];
  const rootExact = idx.byLower.get(root);
  if (rootExact && rootExact.length > 0) return rootExact;
  return idx.byRoot.get(root) ?? [];
}

let cachedAssetsRef: Fetcher | null = null;
let cachedEvidenceStations: EvidenceStationsLoaded | null = null;
let cachedMergedEvidence: { version: string; loaded: EvidenceStationsLoaded } | null = null;
const cachedEvidenceModels = new Map<string, EvidenceModelLoaded>();

function ensureAssetsContext(env: Env): Fetcher | null {
  if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") return null;
  if (cachedAssetsRef && cachedAssetsRef !== env.ASSETS) {
    cachedEvidenceStations = null;
    cachedMergedEvidence = null;
    cachedEvidenceModels.clear();
  }
  cachedAssetsRef = env.ASSETS;
  return env.ASSETS;
}

export function resetCurationCacheForTests(): void {
  cachedEvidenceStations = null;
  cachedMergedEvidence = null;
  cachedEvidenceModels.clear();
  cachedAssetsRef = null;
  resetRateOverrideCacheForTests();
}

function cleanString(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizeNonNegNumber(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) && val >= 0 ? val : null;
}

function sanitizePositiveNumber(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) && val > 0 ? val : null;
}

function sanitizeFiniteNumber(val: number | null | undefined): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

/**
 * Parses ISO-8601 or SQLite UTC timestamps consistently across all host timezones.
 * Naive timestamps without an explicit offset (as produced by Python `utcnow().isoformat()`)
 * are normalized as UTC (`Z`) so TTL math never drifts by local TZ offset.
 */
export function parseTimestampUtcMs(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let iso = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  if (!/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(iso)) {
    iso += "Z";
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function isTimestampExpired(probedAt: string | null | undefined, ttlHours: number, nowMs: number): boolean {
  const ts = parseTimestampUtcMs(probedAt);
  if (ts == null) return false;
  return (nowMs - ts) / 3_600_000 > ttlHours;
}

export function pickFreshestTimestamp(...candidates: Array<string | null | undefined>): string | null {
  let bestStr: string | null = null;
  let bestMs = -Infinity;
  for (const c of candidates) {
    const clean = cleanString(c);
    if (!clean) continue;
    const ms = parseTimestampUtcMs(clean);
    if (ms != null) {
      if (ms > bestMs) {
        bestMs = ms;
        bestStr = clean;
      }
    } else if (bestStr === null) {
      bestStr = clean;
    }
  }
  return bestStr;
}

export function decodeModelGroupOffers(raw: unknown): ModelGroupOffer[] {
  if (!Array.isArray(raw)) return [];
  const out: ModelGroupOffer[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!Array.isArray(item)) continue;
    const group = cleanString(item[0]);
    if (!group) continue;
    const key = group.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const ratio = typeof item[1] === "number" && Number.isFinite(item[1]) ? item[1] : null;
    const rawMask =
      typeof item[2] === "number" && Number.isFinite(item[2]) && item[2] >= 0 ? Math.floor(item[2]) : null;
    const desc = cleanString(item[3]);
    const channelTags =
      rawMask !== null ? decodeChannelMask(rawMask) : extractChannelTagsFromText(`${group} ${desc ?? ""}`);
    out.push({ group, ratio, channelTags, desc });
  }
  return out;
}

function decodeSignupBonus(raw: unknown): StationSignupBonus | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const amount = (v: unknown) => typeof v === "number" && v >= 0.05 && v <= 100 ? v : null;
  const observedUsd = amount(raw[0]);
  const declaredUsd = amount(raw[1]);
  const checkinEnabled = raw[2] === 1;
  if (observedUsd == null && declaredUsd == null && !checkinEnabled) return null;
  // Only a compact ISO timestamp may cross the public boundary, never free text.
  const observedAt = typeof raw[3] === "string" && /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}[Z.+-]?)?$/.test(raw[3])
    ? raw[3] : null;
  return { observedUsd, declaredUsd, checkinEnabled, observedAt };
}

function decodeOverallStability(raw: unknown): StationOverallStability | null {
  if (!Array.isArray(raw) || raw.length !== 5) return null;
  const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
  const uptime = sanitizeNonNegNumber(raw[0]);
  const uptime7d = uptime != null && uptime <= 100 ? uptime : null;
  const samples30d = count(raw[1]);
  const stableDays = count(raw[2]);
  const latency = count(raw[3]);
  const liveStatusMs = latency != null && latency >= 1 && latency <= 60000 ? latency : null;
  const cfChallenged = raw[4] === 1;
  if (uptime7d == null && samples30d == null && stableDays == null && liveStatusMs == null && !cfChallenged) return null;
  return { uptime7d, samples30d, stableDays, liveStatusMs, cfChallenged };
}

/**
 * Decodes an append-only schema 3, schema 2 (14/15-element), or legacy schema 1 (2-element)
 * tuple from `evidence-stations.json`.
 */
export function decodeEvidenceStationTuple(val: EvidenceStationRawTuple): EvidenceStationRecord {
  const minTopupCny = sanitizeNonNegNumber(val[0]);
  const fetchedAt = cleanString(val[1]);
  const hasSchema2 = val.length >= 11;
  const hasSchema3 = val.length >= 16;

  const rawG1 = cleanString(val[2]);
  const gate1Policy: Gate1Policy =
    rawG1 && VALID_GATE1_POLICIES.has(rawG1 as Gate1Policy) ? (rawG1 as Gate1Policy) : "UNKNOWN";
  const gate1Detail = cleanString(val[3]);
  const gate1ProbedAt = cleanString(val[4]);

  const rawRateFlag = cleanString(val[5]);
  const rateFlag: RateFlag | null =
    rawRateFlag && VALID_RATE_FLAGS.has(rawRateFlag as RateFlag) ? (rawRateFlag as RateFlag) : null;
  const rateExtracted = sanitizePositiveNumber(val[6]);

  const rawTrialGrade = cleanString(val[7]);
  const trialGrade: TrialGrade | null =
    rawTrialGrade && VALID_TRIAL_GRADES.has(rawTrialGrade as TrialGrade) ? (rawTrialGrade as TrialGrade) : null;

  const rawRegFlags = typeof val[8] === "number" && Number.isFinite(val[8]) && val[8] >= 0 ? Math.floor(val[8]) : 0;
  const regKnown = (rawRegFlags & 1) !== 0;
  const registrationEnabled = regKnown ? (rawRegFlags & 2) !== 0 : null;
  const emailVerify = regKnown ? (rawRegFlags & 4) !== 0 : (rawRegFlags & 4) !== 0 ? true : null;
  const turnstile = regKnown ? (rawRegFlags & 8) !== 0 : (rawRegFlags & 8) !== 0 ? true : null;

  const payMethods: string[] = [];
  if (Array.isArray(val[9])) {
    const seenPay = new Set<string>();
    for (const p of val[9]) {
      const s = cleanString(p);
      if (s && !seenPay.has(s)) {
        seenPay.add(s);
        payMethods.push(s);
      }
    }
  }

  const rawSupportGrade = cleanString(val[10]);
  const supportGrade: SupportGrade | null =
    rawSupportGrade && VALID_SUPPORT_GRADES.has(rawSupportGrade as SupportGrade)
      ? (rawSupportGrade as SupportGrade)
      : null;
  const supportSummary = cleanString(val[11]);
  const statusPageUrl = cleanString(val[12]);
  const enrichedAt = cleanString(val[13]);
  const correctedTopupCny = sanitizePositiveNumber(val[14]);

  // Schema 3 indices 15..21
  const channelMask =
    typeof val[15] === "number" && Number.isFinite(val[15]) && val[15] >= 0 ? Math.floor(val[15]) : 0;
  const featureFlags =
    typeof val[16] === "number" && Number.isFinite(val[16]) && val[16] >= 0 ? Math.floor(val[16]) : 0;
  const systemLabel = cleanString(val[17]);
  const noticeExcerpt = cleanString(val[18]);
  const lastAnnouncementAt = cleanString(val[19]);
  const contactBadges: string[] = [];
  if (Array.isArray(val[20])) {
    const seenBadge = new Set<string>();
    for (const b of val[20]) {
      const s = cleanString(b);
      if (s && !seenBadge.has(s)) {
        seenBadge.add(s);
        contactBadges.push(s);
      }
    }
  }
  const groupSummary = decodeModelGroupOffers(val[21]);
  // Optional trailing index 22 (rateEvidence). Legacy 22-length tuples simply do not have it.
  const rateEvidence = val.length > 22 ? cleanString(val[22]) : null;
  // Optional trailing index 23 (statusPageMeta: [uptime24h, status, engine, checkedAt])
  let statusPageMeta: StationStatusPageMeta | null = null;
  if (val.length > 23 && Array.isArray(val[23])) {
    const spArr = val[23] as unknown[];
    const spUp = sanitizeNonNegNumber(spArr[0]);
    const uptime24h = spUp != null && spUp <= 100 ? spUp : null;
    const status = cleanString(spArr[1]);
    const engine = cleanString(spArr[2]);
    const checkedAt = cleanString(spArr[3]);
    if (uptime24h != null || status || engine) {
      statusPageMeta = { uptime24h, status, engine, checkedAt };
    }
  }
  // Optional trailing index 24 (infra: [country, cdn, tlsValid(1/0), tlsDays, h3(1/0)])
  let infra: StationInfraSummary | null = null;
  if (val.length > 24 && Array.isArray(val[24])) {
    const infArr = val[24] as unknown[];
    const country = cleanString(infArr[0]);
    const cdn = cleanString(infArr[1]);
    const tlsValid = infArr[2] === 1 || infArr[2] === true ? true : infArr[2] === 0 || infArr[2] === false ? false : null;
    const tlsDays = typeof infArr[3] === "number" && Number.isFinite(infArr[3]) ? Math.round(infArr[3]) : null;
    const h3 = infArr[4] === 1 || infArr[4] === true ? true : infArr[4] === 0 || infArr[4] === false ? false : null;
    if (country || cdn || tlsValid != null || h3 != null) {
      infra = { country, cdn, tlsValid, tlsDays, h3 };
    }
  }

  const groupsCount = val.length > 25 ? val[25] : null;
  const postLoginGroupsCount = typeof groupsCount === "number" && Number.isSafeInteger(groupsCount) && groupsCount > 0
    ? groupsCount : null;
  let keyVerifiedModels: StationDossier["keyVerifiedModels"] = null;
  if (val.length > 26 && Array.isArray(val[26])) {
    const [count, protocols, probedAt] = val[26];
    if (typeof count === "number" && Number.isSafeInteger(count) && count > 0 && Array.isArray(protocols)) {
      keyVerifiedModels = {
        count,
        protocols: protocols.slice(0, 8).filter((p): p is string => typeof p === "string"),
        probedAt: cleanString(probedAt)?.slice(0, 24) ?? null,
      };
    }
  }

  return {
    minTopupCny,
    fetchedAt,
    gate1Policy,
    gate1Detail,
    gate1ProbedAt,
    rateFlag,
    rateExtracted,
    trialGrade,
    regFlags: rawRegFlags,
    registrationEnabled,
    emailVerify,
    turnstile,
    payMethods,
    supportGrade,
    supportSummary,
    statusPageUrl,
    enrichedAt,
    correctedTopupCny,
    rateEvidence,
    statusPageMeta,
    infra,
    postLoginGroupsCount,
    keyVerifiedModels,
    signupBonus: decodeSignupBonus(val[27]),
    overallStability: decodeOverallStability(val[28]),
    hasSchema2,
    channelMask,
    featureFlags,
    systemLabel,
    noticeExcerpt,
    lastAnnouncementAt,
    contactBadges,
    groupSummary,
    hasSchema3,
  };
}

/**
 * Builds a zero-open StationDossier from a decoded EvidenceStationRecord.
 * Returns `null` when no station evidence record is available.
 */
export function buildStationDossier(ev: EvidenceStationRecord | null | undefined): StationDossier | null {
  if (!ev) return null;
  const flags =
    typeof ev.featureFlags === "number" && Number.isFinite(ev.featureFlags) && ev.featureFlags >= 0
      ? Math.floor(ev.featureFlags)
      : 0;
  const oauthProviders: string[] = [];
  if ((flags & FEATURE_FLAGS.githubOauth) !== 0) oauthProviders.push("GitHub");
  if ((flags & FEATURE_FLAGS.linuxdoOauth) !== 0) oauthProviders.push("LinuxDO");
  if ((flags & FEATURE_FLAGS.telegramOauth) !== 0) oauthProviders.push("Telegram");
  if ((flags & FEATURE_FLAGS.wechatLogin) !== 0) oauthProviders.push("微信");

  return {
    systemLabel: ev.systemLabel ?? null,
    registrationEnabled: ev.registrationEnabled ?? null,
    emailVerify: ev.emailVerify ?? null,
    turnstile: ev.turnstile ?? null,
    oauthProviders,
    checkinEnabled: (flags & FEATURE_FLAGS.checkinEnabled) !== 0,
    webPlayground: (flags & FEATURE_FLAGS.webPlayground) !== 0,
    drawingEnabled: (flags & FEATURE_FLAGS.drawingEnabled) !== 0,
    videoTaskEnabled: (flags & FEATURE_FLAGS.videoTaskEnabled) !== 0,
    subscriptionEnabled: (flags & FEATURE_FLAGS.subscriptionEnabled) !== 0,
    selfUseMode: (flags & FEATURE_FLAGS.selfUseMode) !== 0,
    hasShot: (flags & FEATURE_FLAGS.hasShot) !== 0,
    payMethods: Array.isArray(ev.payMethods) ? [...ev.payMethods] : [],
    minTopupCny: ev.minTopupCny ?? null,
    supportGrade: ev.supportGrade ?? null,
    supportSummary: ev.supportSummary ?? null,
    contactBadges: Array.isArray(ev.contactBadges) ? [...ev.contactBadges] : [],
    statusPageUrl: ev.statusPageUrl ?? null,
    statusPageMeta: ev.statusPageMeta ?? null,
    infra: ev.infra ?? null,
    postLoginGroupsCount: ev.postLoginGroupsCount ?? null,
    keyVerifiedModels: ev.keyVerifiedModels ?? null,
    signupBonus: ev.signupBonus ?? null,
    overallStability: ev.overallStability ?? null,
    noticeExcerpt: ev.noticeExcerpt ?? null,
    lastAnnouncementAt: ev.lastAnnouncementAt ?? null,
    channelTags: decodeChannelMask(ev.channelMask ?? 0),
    groupSummary: Array.isArray(ev.groupSummary) ? ev.groupSummary.map((g) => ({ ...g, channelTags: [...g.channelTags] })) : [],
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scrubTextForMaskedDomain(text: string | null | undefined, realDomain?: string | null): string | null {
  if (!text) return null;
  let out = text.replace(/https?:\/\/([^\s/]+)([^\s]*)/gi, (_m, host: string) => `https://${maskDomain(host)}`);
  const dom = (realDomain || "").trim().toLowerCase();
  if (dom && dom.includes(".")) {
    const masked = maskDomain(dom);
    out = out.replace(new RegExp(escapeRegExp(dom), "gi"), masked);
    const bare = dom.replace(/^(?:api|www|ai|open|chat)\./, "");
    if (bare !== dom && bare.includes(".") && bare.length >= 5) {
      out = out.replace(new RegExp(escapeRegExp(bare), "gi"), maskDomain(bare));
    }
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Scrubs unmasked URLs / real domain strings from a StationDossier before public API emission.
 * Always blanks `statusPageUrl` when the station domain is masked, while preserving generic `"状态页"` badge.
 */
export function sanitizeDossierForPublic(
  dossier: StationDossier | null | undefined,
  realDomain?: string | null,
  opts?: { domainMasked?: boolean },
): StationDossier | null {
  if (!dossier) return null;
  const domainMasked = opts?.domainMasked !== false;
  const badges = dossier.contactBadges
    .map((b) => (domainMasked ? scrubTextForMaskedDomain(b, realDomain) : b))
    .filter((b): b is string => Boolean(b));
  if (dossier.statusPageUrl && !badges.some((b) => b.includes("状态页"))) {
    badges.push("状态页");
  }
  return {
    ...dossier,
    postLoginGroupsCount: dossier.postLoginGroupsCount ?? null,
    keyVerifiedModels: dossier.keyVerifiedModels ?? null,
    signupBonus: dossier.signupBonus ?? null,
    overallStability: dossier.overallStability ?? null,
    statusPageUrl: domainMasked ? null : dossier.statusPageUrl,
    noticeExcerpt: domainMasked ? scrubTextForMaskedDomain(dossier.noticeExcerpt, realDomain) : dossier.noticeExcerpt,
    contactBadges: badges,
    groupSummary: dossier.groupSummary.map((g) => ({
      ...g,
      desc: domainMasked ? scrubTextForMaskedDomain(g.desc, realDomain) : g.desc,
    })),
  };
}

export interface ResolveRowChannelTagsInput {
  modelChannelMask?: number | null;
  rowGroup?: string | null;
  rowGroupDesc?: string | null;
  rowCaveats?: readonly string[] | string | null;
  rawModelName?: string | null;
  stationChannelMask?: number | null;
}

/**
 * Resolves strictly model-specific channel tags for a market/model row by combining:
 * 1) Precomputed `modelChannelMask` from `evidence-m-<slug>.json` (when available), plus
 * 2) Live regex extraction over `rowGroup`, `rowGroupDesc`, `rowCaveats`, and `rawModelName`
 *    (covering all 18,000+ models even outside split evidence files).
 * Station-wide tags remain isolated in `dossier.channelTags` so model-level filtering never
 * cross-contaminates across unrelated models on the same station.
 */
export function resolveRowChannelTags(input: ResolveRowChannelTagsInput): ChannelTagId[] {
  const baseMask =
    typeof input.modelChannelMask === "number" && Number.isFinite(input.modelChannelMask) && input.modelChannelMask > 0
      ? Math.floor(input.modelChannelMask)
      : 0;
  const caveatsStr = Array.isArray(input.rowCaveats)
    ? input.rowCaveats.join(" ")
    : typeof input.rowCaveats === "string"
      ? input.rowCaveats
      : "";
  const liveParts = [input.rowGroup, input.rowGroupDesc, caveatsStr, input.rawModelName].filter(
    (x): x is string => typeof x === "string" && x.trim().length > 0,
  );
  const liveMask = liveParts.length > 0 ? extractChannelMaskFromText(liveParts.join(" ")) : 0;
  return decodeChannelMask(baseMask | liveMask);
}

export interface ChannelFilterParams {
  includeChannels: ChannelTagId[];
  excludeChannels: ChannelTagId[];
  onlyCheckin: boolean;
  onlyOauth: boolean;
}

export function parseChannelFilters(query: Record<string, string | undefined>): ChannelFilterParams {
  const isOn = (v: string | undefined) => v === "1" || v === "true";
  return {
    includeChannels: parseChannelTagCsv(query.channel),
    excludeChannels: parseChannelTagCsv(query.excludeChannel),
    onlyCheckin: isOn(query.onlyCheckin),
    onlyOauth: isOn(query.onlyOauth),
  };
}

export function hasAnyChannelFilter(filters: ChannelFilterParams): boolean {
  return (
    filters.includeChannels.length > 0 ||
    filters.excludeChannels.length > 0 ||
    filters.onlyCheckin ||
    filters.onlyOauth
  );
}

export function matchesChannelFilters(
  tags: readonly ChannelTagId[],
  dossier: StationDossier | null | undefined,
  filters: ChannelFilterParams,
): boolean {
  if (filters.includeChannels.length > 0) {
    if (tags.length === 0) return false;
    const tagSet = new Set(tags);
    if (!filters.includeChannels.some((t) => tagSet.has(t))) return false;
  }
  if (filters.excludeChannels.length > 0 && tags.length > 0) {
    const tagSet = new Set(tags);
    if (filters.excludeChannels.some((t) => tagSet.has(t))) return false;
  }
  if (filters.onlyCheckin && dossier?.checkinEnabled !== true) {
    return false;
  }
  if (filters.onlyOauth && (dossier?.oauthProviders?.length ?? 0) === 0) {
    return false;
  }
  return true;
}

export function countChannelTags(tagLists: Iterable<readonly ChannelTagId[]>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const meta of CHANNEL_TAG_CATALOG) {
    counts[meta.id] = 0;
  }
  for (const tags of tagLists) {
    const seen = new Set<ChannelTagId>();
    for (const tag of tags) {
      if (!seen.has(tag) && Object.prototype.hasOwnProperty.call(counts, tag)) {
        seen.add(tag);
        counts[tag] = (counts[tag] ?? 0) + 1;
      }
    }
  }
  return counts;
}

export function findGroupDescInSummary(
  groupSummary: readonly ModelGroupOffer[] | undefined,
  groupName: string | null | undefined,
): string | null {
  if (!groupSummary || groupSummary.length === 0 || !groupName) return null;
  const target = groupName.trim().toLowerCase();
  if (!target) return null;
  for (const item of groupSummary) {
    if (item.group.trim().toLowerCase() === target) {
      return item.desc;
    }
  }
  return null;
}

/**
 * Resolves runtime CNY topup-rate rescaling for commercial USD-settlement stations
 * (e.g. RixAPI / OpenLux / QuickRouter / 4Z API) whose stored D1/snapshot `topupPrice`
 * was historically computed from `price=1` instead of `price * usd_exchange_rate`.
 * Automatically becomes a 1.0x no-op once D1 is re-ingested with the corrected rate.
 */
export function resolveCorrectedTopupScale(
  storedTopupPrice: number | null | undefined,
  evSt: EvidenceStationRecord | null | undefined,
): { effectiveTopupPrice: number | null; scale: number } {
  const corrected = evSt?.correctedTopupCny ?? null;
  const stored =
    typeof storedTopupPrice === "number" && Number.isFinite(storedTopupPrice) && storedTopupPrice > 0
      ? storedTopupPrice
      : null;
  if (corrected != null && corrected > 0 && stored != null && Math.abs(corrected - stored) / stored > 0.05) {
    return {
      effectiveTopupPrice: Math.round(corrected * 100) / 100,
      scale: corrected / stored,
    };
  }
  if (corrected != null && corrected > 0 && stored == null) {
    return {
      effectiveTopupPrice: Math.round(corrected * 100) / 100,
      scale: 1,
    };
  }
  return { effectiveTopupPrice: stored, scale: 1 };
}

export function scaleOptCny(val: number | null | undefined, scale: number, decimals = 4): number | null {
  if (val == null || !Number.isFinite(val)) return null;
  if (scale === 1) return val;
  const factor = 10 ** decimals;
  return Math.round(val * scale * factor) / factor;
}

async function fetchEvidenceJson<T>(env: Env, filename: string): Promise<T | null> {
  const assets = ensureAssetsContext(env);
  if (!assets) return null;
  try {
    const req = new Request(`${INTERNAL_ORIGIN}/_internal_snap/${filename}`, { method: "GET" });
    const resp = await assets.fetch(req);
    if (!resp.ok) return null;
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

function applyLiveOverrideToRecord(
  base: EvidenceStationRecord | undefined,
  ov: LiveRateOverride,
  boundDomain: string,
): EvidenceStationRecord {
  const nextMinTopup = ov.minTopupCny ?? base?.minTopupCny ?? null;
  const nextPayMethods = Array.from(new Set([...(base?.payMethods ?? []), ...ov.payments])).slice(0, 6);
  let nextTrialGrade: TrialGrade = base?.trialGrade ?? "UNKNOWN";
  if (
    ov.trialBonus &&
    /(?:\$|¥|元|送|免费|赠).*[1-9]|(?:0\.[1-9])/.test(ov.trialBonus) &&
    !/无赠送|\$0(?:\.0+)?(?![0-9.])/.test(ov.trialBonus)
  ) {
    nextTrialGrade = "FREE";
  } else if (nextTrialGrade !== "FREE" && nextMinTopup != null) {
    nextTrialGrade = nextMinTopup <= 10 ? "LOW_ENTRY" : nextMinTopup <= 50 ? "MID_ENTRY" : "HIGH_ENTRY";
  }
  // Only L-A entries carrying verifiable paid-recharge evidence map to VERIFIED.
  // Legacy unverified L-A entries downgrade safely to MULTI_SOURCE (L-B display) instead of false VERIFIED.
  const isVerifiedLa = hasVerifiableLaEvidence(ov);
  const legacyUnverifiedLa = ov.grade === "L-A" && !isVerifiedLa;
  const rateEvidence = legacyUnverifiedLa
    ? (ov.note ? `${ov.note}（待补实充凭证，按 L-B 展示）` : `历史核价待补实充凭证 ¥${ov.rateCny}=$1`)
    : (ov.note || `实时核实 ¥${ov.rateCny}=$1 (${ov.verifiedBy})`);
  return {
    minTopupCny: nextMinTopup,
    fetchedAt: base?.fetchedAt ?? ov.verifiedAt,
    gate1Policy: base?.gate1Policy ?? "UNKNOWN",
    gate1Detail: base?.gate1Detail ?? null,
    gate1ProbedAt: base?.gate1ProbedAt ?? null,
    rateFlag: isVerifiedLa ? "VERIFIED" : "MULTI_SOURCE",
    rateExtracted: ov.rateCny,
    correctedTopupCny: ov.rateCny,
    rateEvidence,
    trialGrade: nextTrialGrade,
    regFlags: base?.regFlags ?? 0,
    registrationEnabled: base?.registrationEnabled ?? null,
    emailVerify: base?.emailVerify ?? null,
    turnstile: base?.turnstile ?? null,
    payMethods: nextPayMethods,
    supportGrade: base?.supportGrade ?? "NONE",
    supportSummary: base?.supportSummary ?? null,
    statusPageUrl: base?.statusPageUrl ?? null,
    enrichedAt: ov.verifiedAt,
    hasSchema2: base?.hasSchema2 ?? true,
    channelMask: base?.channelMask ?? 0,
    featureFlags: base?.featureFlags ?? 0,
    systemLabel: base?.systemLabel ?? null,
    noticeExcerpt: base?.noticeExcerpt ?? null,
    lastAnnouncementAt: base?.lastAnnouncementAt ?? null,
    contactBadges: base?.contactBadges ?? [],
    groupSummary: base?.groupSummary ?? [],
    postLoginGroupsCount: base?.postLoginGroupsCount ?? null,
    keyVerifiedModels: base?.keyVerifiedModels ?? null,
    signupBonus: base?.signupBonus ?? null,
    overallStability: base?.overallStability ?? null,
    hasSchema3: base?.hasSchema3 ?? false,
    liveOverrideBoundDomain: boundDomain,
  };
}

export async function loadEvidenceStations(env: Env): Promise<EvidenceStationsLoaded> {
  const assets = ensureAssetsContext(env);
  let base: EvidenceStationsLoaded = EMPTY_EVIDENCE_STATIONS;

  if (assets) {
    if (cachedEvidenceStations) {
      base = cachedEvidenceStations;
    } else {
      const parsed = await fetchEvidenceJson<EvidenceStationsRaw>(env, "evidence-stations.json");
      if (!parsed || !parsed.s || typeof parsed.s !== "object") {
        cachedEvidenceStations = EMPTY_EVIDENCE_STATIONS;
        base = EMPTY_EVIDENCE_STATIONS;
      } else {
        const trackedModels = new Set<string>();
        if (Array.isArray(parsed.trackedModels)) {
          for (const m of parsed.trackedModels) {
            const clean = String(m || "").trim().toLowerCase();
            if (clean) trackedModels.add(clean);
          }
        }

        const byDomain = new Map<string, EvidenceStationRecord>();
        for (const [key, val] of Object.entries(parsed.s)) {
          if (!Array.isArray(val)) continue;
          const dLow = key.trim().toLowerCase();
          if (!dLow) continue;
          byDomain.set(dLow, decodeEvidenceStationTuple(val));
        }

        cachedEvidenceStations = {
          schema: Number(parsed.schema || 1),
          trackedModels,
          byDomain,
          byRoot: buildEvidenceStationRootIndex(byDomain),
        };
        base = cachedEvidenceStations;
      }
    }
  }

  const overrides = await loadLiveRateOverrides(env);
  const overrideEntries = Object.entries(overrides.entries);
  if (overrideEntries.length === 0) {
    return base;
  }

  const mergeKey = `${base.schema}:${base.byDomain.size}:${overrides.version}:${overrides.updatedAt}:${overrideEntries.length}`;
  if (cachedMergedEvidence && cachedMergedEvidence.version === mergeKey) {
    return cachedMergedEvidence.loaded;
  }

  const mergedByDomain = new Map<string, EvidenceStationRecord>(base.byDomain);
  for (const [dom, ov] of overrideEntries) {
    mergedByDomain.set(dom, applyLiveOverrideToRecord(mergedByDomain.get(dom), ov, dom));
    // Only expand a verified L-A override to other domains when explicitly declared as a verified shared wallet.
    if (
      hasVerifiableLaEvidence(ov) &&
      ov.paidEvidence?.walletScope === "verified_shared_wallet" &&
      Array.isArray(ov.paidEvidence.verifiedDomains)
    ) {
      for (const rawSharedDom of ov.paidEvidence.verifiedDomains) {
        const sharedDom = normalizeOverrideDomain(rawSharedDom);
        if (!sharedDom || sharedDom === dom) continue;
        // Never overwrite an exact-domain KV override on the target domain.
        if (overrides.entries[sharedDom]) continue;
        mergedByDomain.set(sharedDom, applyLiveOverrideToRecord(mergedByDomain.get(sharedDom), ov, sharedDom));
      }
    }
  }
  // Keep pre-override base.byRoot and base.byDomain intact so KV overrides NEVER bleed across sibling domains via registrableRoot.
  const mergedLoaded: EvidenceStationsLoaded = {
    schema: base.schema,
    trackedModels: base.trackedModels,
    byDomain: mergedByDomain,
    byRoot: base.byRoot,
    baseByDomain: base.byDomain,
  };
  cachedMergedEvidence = { version: mergeKey, loaded: mergedLoaded };
  return mergedLoaded;
}

export async function loadEvidenceModel(env: Env, slug: string): Promise<EvidenceModelLoaded> {
  const assets = ensureAssetsContext(env);
  if (!assets) return EMPTY_EVIDENCE_MODEL;

  const clean = (slug || "").trim().toLowerCase();
  if (!clean || !/^[a-z0-9._-]+$/.test(clean)) return EMPTY_EVIDENCE_MODEL;

  const hit = cachedEvidenceModels.get(clean);
  if (hit) return hit;

  const parsed = await fetchEvidenceJson<Record<string, unknown>>(env, `evidence-m-${clean}.json`);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (cachedEvidenceModels.size >= MAX_MODEL_EVIDENCE_CACHE) {
      cachedEvidenceModels.clear();
    }
    cachedEvidenceModels.set(clean, EMPTY_EVIDENCE_MODEL);
    return EMPTY_EVIDENCE_MODEL;
  }

  const map = new Map<string, EvidenceModelTuple>();
  for (const [key, val] of Object.entries(parsed)) {
    if (!Array.isArray(val)) continue;
    const dLow = key.trim().toLowerCase();
    if (!dLow) continue;
    const rawName = typeof val[0] === "string" && val[0].trim() ? val[0].trim() : null;
    const rawDef = val[1];
    const defAvail = rawDef === 1 ? 1 : rawDef === 0 ? 0 : null;
    const protos = Array.isArray(val[2])
      ? val[2]
          .map((p) => (typeof p === "string" ? p.trim() : ""))
          .filter(Boolean)
      : [];
    const modelChannelMask =
      typeof val[3] === "number" && Number.isFinite(val[3]) && val[3] >= 0 ? Math.floor(val[3]) : 0;
    const modelGroups = decodeModelGroupOffers(val[4]);
    map.set(dLow, [rawName, defAvail, protos, modelChannelMask, modelGroups]);
  }

  if (cachedEvidenceModels.size >= MAX_MODEL_EVIDENCE_CACHE) {
    cachedEvidenceModels.clear();
  }
  cachedEvidenceModels.set(clean, map);
  return map;
}

export function verifTuplesToRecords(tuples: readonly VerifTupleLike[] | undefined): CurationVerifRecord[] {
  if (!tuples || tuples.length === 0) return [];
  return tuples.map((v) => ({
    tier: v[0] ?? null,
    verdict: String(v[1] || ""),
    modelSlug: String(v[2] || ""),
    uptime24h: typeof v[3] === "number" && Number.isFinite(v[3]) ? v[3] : null,
    ttftMs: typeof v[4] === "number" && Number.isFinite(v[4]) ? v[4] : null,
    tps: typeof v[5] === "number" && Number.isFinite(v[5]) ? v[5] : null,
    sourceName: v[9] ? String(v[9]) : null,
    verifiedAt: v[12] ? String(v[12]) : null,
  }));
}

export function normalizeCurationTierParam(raw: string | undefined): ActiveCurationTierParam {
  const s = (raw || "").trim().toLowerCase();
  if (s === "tier1" || s === "tier1_verified") return "tier1";
  if (s === "tier2" || s === "tier2_indexed") return "tier2";
  if (s === "tier3" || s === "tier3_caution") return "tier3";
  return "all";
}

export function matchesCurationTierFilter(tier: CurationTier, activeTier: ActiveCurationTierParam): boolean {
  if (activeTier === "all") return true;
  if (activeTier === "tier1") return tier === "tier1_verified";
  if (activeTier === "tier2") return tier === "tier2_indexed";
  if (activeTier === "tier3") return tier === "tier3_caution";
  return true;
}

export function parseVetoFilters(query: Record<string, string | undefined>): VetoFilters {
  const isOn = (v: string | undefined) => v === "1" || v === "true";
  return {
    onlyVerifiedRate: isOn(query.onlyVerifiedRate),
    onlyHasSupport: isOn(query.onlyHasSupport),
    onlyLowTrial: isOn(query.onlyLowTrial),
    onlyModelVerified: isOn(query.onlyModelVerified),
    onlyBonus: isOn(query.onlyBonus),
    onlyStable99: isOn(query.onlyStable99),
  };
}

export function hasAnyVetoFilter(filters: VetoFilters): boolean {
  return Boolean(
    filters.onlyVerifiedRate ||
      filters.onlyHasSupport ||
      filters.onlyLowTrial ||
      filters.onlyModelVerified ||
      filters.onlyBonus ||
      filters.onlyStable99,
  );
}

/**
 * Evaluates the One-Click Veto Filters against a curated row.
 */
export function matchesVetoFilters(row: VetoFilterableRow, filters: VetoFilters): boolean {
  if (filters.onlyVerifiedRate) {
    const rg = row.passport?.rateGrade;
    if (rg !== "L-A" && rg !== "L-B") return false;
  }
  if (filters.onlyHasSupport) {
    const sg = row.passport?.supportGrade;
    if (sg !== "FULL" && sg !== "BASIC") return false;
  }
  if (filters.onlyLowTrial) {
    const tg = row.passport?.trialGrade;
    const isLow = tg === "FREE" || tg === "LOW_ENTRY" || tg === "CARD_KEY" || Boolean(row.hasFree);
    if (!isLow) return false;
  }
  if (filters.onlyModelVerified) {
    if (row.modelVerif?.level !== "model_verified") return false;
  }
  if (filters.onlyBonus) {
    const bonus = row.dossier?.signupBonus;
    if (!((bonus?.observedUsd ?? 0) > 0 || (bonus?.declaredUsd ?? 0) > 0)) return false;
  }
  if (filters.onlyStable99) {
    if (row.uptime30d == null || !Number.isFinite(row.uptime30d) || row.uptime30d < 99) return false;
    if ((row.dossier?.overallStability?.samples30d ?? 0) < 8 && countHeartbeatSamples(row.hbStrip) < 8) return false;
  }
  return true;
}

export function buildCurationSummary(
  items: ReadonlyArray<Pick<RowCurationResult, "curationTier" | "modelVerif" | "rawModelAliasMismatch">>,
  activeTier: ActiveCurationTierParam,
): CurationSummary {
  let tier1Count = 0;
  let tier2Count = 0;
  let tier3Count = 0;
  let modelVerifiedCount = 0;
  let aliasMismatchCount = 0;

  for (const item of items) {
    if (item.curationTier === "tier1_verified") tier1Count++;
    else if (item.curationTier === "tier2_indexed") tier2Count++;
    else if (item.curationTier === "tier3_caution") tier3Count++;

    if (item.modelVerif.level === "model_verified") modelVerifiedCount++;
    if (item.rawModelAliasMismatch) aliasMismatchCount++;
  }

  return {
    tier1Count,
    tier2Count,
    tier3Count,
    activeTier,
    modelVerifiedCount,
    aliasMismatchCount,
  };
}

function normalizeModelId(raw: string | null | undefined): string {
  return (raw || "").trim().toLowerCase();
}

function normalizeModelCanonicalKey(raw: string | null | undefined): string {
  return normalizeModelId(raw).replace(/\s+/g, "-");
}

function isDisqualifiedVerdict(verdict: string | null | undefined): boolean {
  const v = (verdict || "").trim().toLowerCase();
  if (!v) return true;
  return (
    v === "fail" ||
    v === "failed" ||
    v === "fake" ||
    v === "error" ||
    v === "suspect" ||
    v === "downgraded"
  );
}

function hasRecentAliveTick(hbStrip: string | null | undefined): boolean {
  const clean = (hbStrip || "").trim();
  if (!clean) return false;
  // Support both compact production heartbeat markers (`o`/`l`) and test/spec markers (`1`/`+`)
  const recentWindow = clean.slice(-4);
  return /[1+olOL]/.test(recentWindow);
}

function isFreshValidVerifTimestamp(verifiedAt: string | null | undefined, nowMs: number): boolean {
  const ts = parseTimestampUtcMs(verifiedAt);
  if (ts == null) return false;
  if (ts - nowMs > DEFAULT_FUTURE_GRACE_MS) return false;
  return (nowMs - ts) / 3_600_000 <= GATE2_MODEL_VERIFIED_TTL_HOURS;
}

function sortVerifsNewestFirst(verifications: readonly CurationVerifRecord[] | null | undefined): CurationVerifRecord[] {
  if (!verifications || verifications.length === 0) return [];
  return [...verifications].sort((a, b) => {
    const ta = parseTimestampUtcMs(a.verifiedAt);
    const tb = parseTimestampUtcMs(b.verifiedAt);
    if (ta != null && tb != null && ta !== tb) return tb - ta;
    if (ta != null && tb == null) return -1;
    if (ta == null && tb != null) return 1;
    return (b.verifiedAt || "").localeCompare(a.verifiedAt || "");
  });
}

function extractStationPingProbe(
  verifications: readonly CurationVerifRecord[] | null | undefined,
  nowMs: number = Date.now(),
): { latencyMs: number | null; sourceName: string | null } {
  for (const rec of sortVerifsNewestFirst(verifications)) {
    if (normalizeModelId(rec.modelSlug) !== "unknown") continue;
    if (isDisqualifiedVerdict(rec.verdict)) continue;
    const ts = parseTimestampUtcMs(rec.verifiedAt);
    if (ts != null && ts - nowMs > DEFAULT_FUTURE_GRACE_MS) continue;
    const ttft = sanitizePositiveNumber(rec.ttftMs);
    if (ttft != null) {
      return { latencyMs: ttft, sourceName: cleanString(rec.sourceName) };
    }
  }
  return { latencyMs: null, sourceName: null };
}

function evaluateModelVerif(
  modelSlug: string,
  canonical: string,
  verifLevel: string,
  verifications: readonly CurationVerifRecord[] | null | undefined,
  nowMs: number = Date.now(),
): ModelVerifSummary {
  const normSlug = normalizeModelId(modelSlug);
  const normCanon = normalizeModelId(canonical);
  const canonKeySlug = normalizeModelCanonicalKey(modelSlug);
  const canonKeyCanon = normalizeModelCanonicalKey(canonical);

  const sorted = sortVerifsNewestFirst(verifications);

  const matchesTargetModel = (rec: CurationVerifRecord): boolean => {
    const recModel = normalizeModelId(rec.modelSlug);
    if (!recModel || recModel === "unknown") return false;
    if (!normSlug && !normCanon) return false;
    if (recModel === normSlug || recModel === normCanon) return true;
    const recKey = normalizeModelCanonicalKey(rec.modelSlug);
    return recKey === canonKeySlug || recKey === canonKeyCanon;
  };

  let matchedPass: CurationVerifRecord | null = null;
  let matchedAny: CurationVerifRecord | null = null;

  for (const rec of sorted) {
    if (!matchesTargetModel(rec)) continue;
    const bad = isDisqualifiedVerdict(rec.verdict);
    if (!matchedAny) matchedAny = rec;
    if (!bad && isFreshValidVerifTimestamp(rec.verifiedAt, nowMs) && !matchedPass) {
      matchedPass = rec;
    }
  }

  const pickFields = (rec: CurationVerifRecord | null) => ({
    verdict: rec?.verdict ? rec.verdict.trim() : null,
    verifiedAt: rec?.verifiedAt ? rec.verifiedAt.trim() : null,
    ttftMs: sanitizeFiniteNumber(rec?.ttftMs),
    tps: sanitizeFiniteNumber(rec?.tps),
    uptime24h: sanitizeFiniteNumber(rec?.uptime24h),
    sourceName: rec?.sourceName ? rec.sourceName.trim() : null,
  });

  if (matchedPass) {
    return {
      level: "model_verified",
      ...pickFields(matchedPass),
    };
  }

  // Strict cross-model isolation: never copy another model's verdict/TTFT/TPS/uptime/source into modelVerif.
  const vl = (verifLevel || "L0").trim();
  if (vl === "L2+" || vl === "L4+") {
    return {
      level: "station_only",
      ...pickFields(matchedAny),
    };
  }

  return {
    level: "unverified",
    ...pickFields(matchedAny),
  };
}

/**
 * Website-level reachability: scrape success rate + live heartbeat tick. This says the SITE answered
 * recently. It is NOT proof that any particular model works and must never be shown as 24h usage activity.
 */
export function evaluateSiteReachableRecent(
  uptime30d: number | null | undefined,
  hbStrip: string | null | undefined,
  verifLevel: string | null | undefined,
): boolean {
  const vl = (verifLevel || "L0").trim();
  return uptime30d != null && uptime30d >= 95 && hasRecentAliveTick(hbStrip) && vl !== "L2!";
}

/**
 * Honest 24h activity. `active` requires MODEL-level recent probe evidence (a passing verification of
 * THIS model that is not older than the activity TTL). Scrape success + heartbeat alone only prove the
 * website is reachable (see `evaluateSiteReachableRecent`) and yield `unknown`.
 */
function evaluateActivity24h(
  modelVerif: ModelVerifSummary,
  _uptime30d: number | null,
  _hbStrip: string | null | undefined,
  _verifLevel: string,
  nowMs: number = Date.now(),
): Activity24h {
  if (
    modelVerif.level === "model_verified" &&
    !isTimestampExpired(modelVerif.verifiedAt, GATE4_ACTIVITY_TTL_HOURS, nowMs)
  ) {
    if (modelVerif.uptime24h === 0) return "idle_24h";
    if (modelVerif.uptime24h == null || modelVerif.uptime24h > 0) return "active";
  }
  return "unknown";
}

/** Model-level vs station-level probe evidence derived from the (site x model) verification summary. */
export interface ModelProbeEvidence {
  /** A passing verification of THIS model exists (not a model=unknown ping). */
  hasModelVerified: boolean;
  /** THIS model produced a TTFT in a model-level probe. */
  hasModelProbedTtft: boolean;
  modelProbedTtftMs: number | null;
  modelProbedTps: number | null;
  modelProbeSource: string | null;
  /** Station-level external latency (model=unknown ping). Never a model TTFT. */
  externalStationLatencyMs: number | null;
  externalProbeSource: string | null;
}

export function deriveModelProbeEvidence(
  modelVerif: ModelVerifSummary,
  verifications?: readonly CurationVerifRecord[] | null,
  nowMs: number = Date.now(),
): ModelProbeEvidence {
  const ttft = sanitizePositiveNumber(modelVerif.ttftMs);
  const tps = sanitizePositiveNumber(modelVerif.tps);
  const source = cleanString(modelVerif.sourceName);
  if (modelVerif.level === "model_verified") {
    return {
      hasModelVerified: true,
      hasModelProbedTtft: ttft != null,
      modelProbedTtftMs: ttft,
      modelProbedTps: tps,
      modelProbeSource: source,
      externalStationLatencyMs: null,
      externalProbeSource: null,
    };
  }
  // Only explicit station-level pings (modelSlug === "unknown") qualify as externalStationLatencyMs.
  const stationPing = extractStationPingProbe(verifications, nowMs);
  return {
    hasModelVerified: false,
    hasModelProbedTtft: false,
    modelProbedTtftMs: null,
    modelProbedTps: null,
    modelProbeSource: null,
    externalStationLatencyMs: stationPing.latencyMs,
    externalProbeSource: stationPing.latencyMs != null ? stationPing.sourceName : null,
  };
}

/** Light-weight probe evidence for a (site x model) pair, usable before the full curation runs. */
export function evaluateModelProbeEvidence(input: {
  modelSlug: string;
  canonical?: string | null;
  verifLevel: string;
  verifications?: readonly CurationVerifRecord[] | null;
  nowMs?: number;
}): ModelProbeEvidence {
  const slug = (input.modelSlug || "").trim();
  const canonical = (input.canonical || slug).trim();
  const nowMs = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  return deriveModelProbeEvidence(
    evaluateModelVerif(slug, canonical, (input.verifLevel || "L0").trim(), input.verifications, nowMs),
    input.verifications,
    nowMs,
  );
}

/** Number of valid heartbeat samples inside a heartbeat strip (placeholders are not samples). */
const countHbSamples = countHeartbeatSamples;

const ROUND4 = (n: number): number => Math.round(n * 10000) / 10000;

export interface RateRangeFields {
  rawUsdIn: number | null;
  rawUsdOut: number | null;
  cnyInRange: [number, number] | null;
  cnyOutRange: [number, number] | null;
}

/**
 * Computes the honest price range for L-D rate flags directly from the already-stored CNY prices
 * (no tuple change needed):
 * - AMBIGUOUS_73 / SUSPECTED_DEFAULT_73: `lo = in / 7.3`, `hi = in`, `rawUsd = in / 7.3`
 * - USD_FX_CONFLICT: `lo = in`, `hi = in * (rateExtracted || 7.3)`, `rawUsd = in / (topupPrice || 1)`
 * Other flags return all-null (their price is single-valued).
 */
export function computeRateRangeFields(input: {
  rateFlag: RateFlag | null | undefined;
  rateExtracted?: number | null;
  topupPrice?: number | null;
  inputCny?: number | null;
  outputCny?: number | null;
}): RateRangeFields {
  const empty: RateRangeFields = { rawUsdIn: null, rawUsdOut: null, cnyInRange: null, cnyOutRange: null };
  const flag = input.rateFlag;
  const inCny = sanitizeNonNegNumber(input.inputCny);
  const outCny = sanitizeNonNegNumber(input.outputCny);
  if (flag === "AMBIGUOUS_73" || flag === "SUSPECTED_DEFAULT_73") {
    const topup = sanitizePositiveNumber(input.topupPrice);
    if (topup != null && topup < 3.65) {
      return {
        rawUsdIn: inCny != null ? ROUND4(inCny / topup) : null,
        rawUsdOut: outCny != null ? ROUND4(outCny / topup) : null,
        cnyInRange: inCny != null ? [ROUND4(inCny), ROUND4((inCny / topup) * 7.3)] : null,
        cnyOutRange: outCny != null ? [ROUND4(outCny), ROUND4((outCny / topup) * 7.3)] : null,
      };
    }
    const denom = topup ?? 7.3;
    return {
      rawUsdIn: inCny != null ? ROUND4(inCny / denom) : null,
      rawUsdOut: outCny != null ? ROUND4(outCny / denom) : null,
      cnyInRange: inCny != null ? [ROUND4(inCny / denom), ROUND4(inCny)] : null,
      cnyOutRange: outCny != null ? [ROUND4(outCny / denom), ROUND4(outCny)] : null,
    };
  }
  if (flag === "USD_FX_CONFLICT") {
    const worstFx = sanitizePositiveNumber(input.rateExtracted) ?? 7.3;
    const topup = sanitizePositiveNumber(input.topupPrice) ?? 1;
    if (topup >= worstFx * 0.8) {
      return {
        rawUsdIn: inCny != null ? ROUND4(inCny / topup) : null,
        rawUsdOut: outCny != null ? ROUND4(outCny / topup) : null,
        cnyInRange: inCny != null ? [ROUND4(inCny / topup), ROUND4(inCny)] : null,
        cnyOutRange: outCny != null ? [ROUND4(outCny / topup), ROUND4(outCny)] : null,
      };
    }
    return {
      rawUsdIn: inCny != null ? ROUND4(inCny / topup) : null,
      rawUsdOut: outCny != null ? ROUND4(outCny / topup) : null,
      cnyInRange: inCny != null ? [ROUND4(inCny), ROUND4(inCny * worstFx)] : null,
      cnyOutRange: outCny != null ? [ROUND4(outCny), ROUND4(outCny * worstFx)] : null,
    };
  }
  return empty;
}

/**
 * Worst-case multiplier for pricing / ranking a row whose rate is in conflict: a `USD_FX_CONFLICT`
 * station priced at the optimistic ¥1 basis must be treated at `rateExtracted || 7.3`. Others: 1.
 */
export function worstCaseFxMultiplier(
  rateFlag: RateFlag | null | undefined,
  rateExtracted?: number | null,
  topupPrice?: number | null,
): number {
  if (rateFlag !== "USD_FX_CONFLICT") return 1;
  const worstFx = sanitizePositiveNumber(rateExtracted) ?? 7.3;
  const topup = sanitizePositiveNumber(topupPrice);
  if (topup != null && topup >= worstFx * 0.8) return 1;
  return worstFx;
}

/**
 * Classifies a row's price zone while protecting unverified L-D rate rows from false
 * `extreme-low-risk` labels and scene exclusions when their plausible CNY interval cannot
 * confirm an extreme-low price.
 */
export function classifyGuardedPriceZone(
  monthlyCny: number | null | undefined,
  medianMonthlyCny: number | null | undefined,
  opts: {
    isFree?: boolean;
    kind?: string;
    callCny?: number | null;
    rateGrade: EvidenceGrade;
    rateFlag?: RateFlag | null;
    rateExtracted?: number | null;
    topupPrice?: number | null;
  },
): { priceZone: PriceZone; monRisk: number | null; callRisk: number | null } {
  const riskFx = worstCaseFxMultiplier(opts.rateFlag, opts.rateExtracted, opts.topupPrice);
  const monRisk =
    monthlyCny != null && Number.isFinite(monthlyCny)
      ? riskFx !== 1
        ? Math.round(monthlyCny * riskFx * 100) / 100
        : monthlyCny
      : null;
  const callRisk =
    opts.callCny != null && Number.isFinite(opts.callCny)
      ? riskFx !== 1
        ? Math.round(opts.callCny * riskFx * 10000) / 10000
        : opts.callCny
      : null;
  const baseZone = classifyPriceZone(monRisk, medianMonthlyCny, {
    isFree: opts.isFree,
    kind: opts.kind,
    callCny: callRisk,
  });
  const confirmedFlag = opts.rateFlag === "VERIFIED" || opts.rateFlag === "MULTI_SOURCE";
  const isLdGuarded =
    !opts.isFree &&
    ((opts.rateGrade === "L-D" && !confirmedFlag) ||
      opts.rateFlag === "USD_FX_CONFLICT" ||
      opts.rateFlag === "SUSPECTED_DEFAULT_73" ||
      opts.rateFlag === "NULL_RATE");
  if (isLdGuarded && baseZone === "extreme-low-risk") {
    const hiMult = opts.rateFlag === "NULL_RATE" ? 7.3 : 1;
    const hiZone = classifyPriceZone(
      monRisk != null ? Math.round(monRisk * hiMult * 100) / 100 : null,
      medianMonthlyCny,
      {
        isFree: false,
        kind: opts.kind,
        callCny: callRisk != null ? Math.round(callRisk * hiMult * 10000) / 10000 : null,
      },
    );
    const guardedZone: PriceZone = hiZone === "mainstream" || hiZone === "premium" ? "mainstream" : "low-watch";
    return { priceZone: guardedZone, monRisk, callRisk };
  }
  return { priceZone: baseZone, monRisk, callRisk };
}

/** Price relative to the official API in "fold" (2.4 = 2.4 折). `null` for L-D rates / unknown baselines. */
export function computeOfficialDiscountFold(
  stationMonthlyCny: number | null | undefined,
  officialMonthlyCny: number | null | undefined,
  rateGrade: EvidenceGrade,
): number | null {
  if (rateGrade === "L-D") return null;
  if (stationMonthlyCny == null || officialMonthlyCny == null) return null;
  if (!Number.isFinite(stationMonthlyCny) || !Number.isFinite(officialMonthlyCny) || officialMonthlyCny <= 0) return null;
  if (stationMonthlyCny < 0) return null;
  return Math.round((stationMonthlyCny / officialMonthlyCny) * 100) / 10;
}

/** Flat table-truth fields spread into every public market row (snapshot + D1 paths share this). */
export interface RowTruthExtras extends RateRangeFields {
  siteReachableRecent: boolean;
  rateEvidence: string | null;
  rateExpired: boolean;
  hasModelProbedTtft: boolean;
  modelProbedTtftMs: number | null;
  modelProbedTps: number | null;
  modelProbeSource: string | null;
  externalStationLatencyMs: number | null;
  externalProbeSource: string | null;
  uptimeSamples: number | null;
  officialDiscountFold: number | null;
}

export function buildRowTruthExtras(
  curation: Pick<
    RowCurationResult,
    "passport" | "modelVerif" | "siteReachableRecent" | "uptimeSamples" | "externalStationLatencyMs" | "externalProbeSource"
  >,
  money: {
    inputCny: number | null;
    outputCny: number | null;
    monthlyCny: number | null;
    topupPrice: number | null;
    officialMonthlyCny: number | null;
  },
): RowTruthExtras {
  const passport = curation.passport;
  const probe = deriveModelProbeEvidence(curation.modelVerif);
  const extLatency =
    probe.hasModelVerified ? null : sanitizePositiveNumber(curation.externalStationLatencyMs ?? probe.externalStationLatencyMs);
  const extSource =
    extLatency != null ? cleanString(curation.externalProbeSource ?? probe.externalProbeSource) : null;
  const ranges = computeRateRangeFields({
    rateFlag: passport.rateFlag,
    rateExtracted: passport.rateExtracted ?? null,
    topupPrice: money.topupPrice,
    inputCny: money.inputCny,
    outputCny: money.outputCny,
  });
  return {
    ...ranges,
    siteReachableRecent: curation.siteReachableRecent,
    rateEvidence: passport.rateEvidence ?? null,
    rateExpired: passport.rateExpired ?? false,
    hasModelProbedTtft: probe.hasModelProbedTtft,
    modelProbedTtftMs: probe.modelProbedTtftMs,
    modelProbedTps: probe.modelProbedTps,
    modelProbeSource: probe.modelProbeSource,
    externalStationLatencyMs: extLatency,
    externalProbeSource: extSource,
    uptimeSamples: curation.uptimeSamples,
    officialDiscountFold: computeOfficialDiscountFold(money.monthlyCny, money.officialMonthlyCny, passport.rateGrade),
  };
}

function buildTrialDetail(
  regEnabled: boolean | null,
  emailVerify: boolean | null,
  turnstile: boolean | null,
  payMethods: readonly string[],
): string | null {
  const parts: string[] = [];
  if (regEnabled === true) parts.push("开放注册");
  else if (regEnabled === false) parts.push("暂停注册");
  if (emailVerify === true) parts.push("需邮箱验证");
  if (turnstile === true) parts.push("含人机验证");
  if (payMethods.length > 0) parts.push(`支付: ${payMethods.slice(0, 4).join("/")}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Result of the Gate-3 (exchange rate truth) evaluation, shared by the passport and the value score. */
export interface RateEvidenceEval {
  rateFlag: RateFlag;
  rateExtracted: number | null;
  rateGrade: EvidenceGrade;
  gate3: GateStatusItem;
  /** True when an L-A/L-B verification outlived its TTL (grade is kept, never dropped to L-D). */
  rateExpired: boolean;
  /** Verbatim notice / top-up page evidence for the rate (tuple index 22), when present. */
  rateEvidence: string | null;
}

/**
 * Pure Gate-3 evaluator: derives `(rateFlag, rateGrade)` from decoded station evidence and the
 * interface-reported top-up price.
 *
 * TTL rule (table-truth): an expired L-A degrades to L-B and an expired L-B stays L-B, both with
 * `expired: true`. A human/dual-source verified rate is NEVER mixed with a totally unknown L-D.
 */
export function evaluateRateEvidence(input: {
  ev?: EvidenceStationRecord | null;
  topupPrice?: number | null;
  fetchedAt?: string | null;
  nowMs?: number;
}): RateEvidenceEval {
  const nowMs = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const ev = input.ev ?? null;
  const topupPrice = sanitizeFiniteNumber(input.topupPrice);
  const fetchedAt = cleanString(input.fetchedAt) ?? cleanString(ev?.fetchedAt);
  const rateEvidence = cleanString(ev?.rateEvidence);

  let rateFlag: RateFlag;
  let rateExtracted: number | null;
  if (ev?.rateFlag != null) {
    rateFlag = ev.rateFlag;
    rateExtracted = ev.rateExtracted ?? (topupPrice != null && topupPrice > 0 ? topupPrice : null);
  } else {
    if (topupPrice == null) {
      rateFlag = "NULL_RATE";
      rateExtracted = null;
    } else if (Math.abs(topupPrice - 7.3) < 0.05) {
      rateFlag = "AMBIGUOUS_73";
      rateExtracted = topupPrice;
    } else {
      rateFlag = "CLAIMED";
      rateExtracted = topupPrice;
    }
  }

  const rateProbedAt = ev?.enrichedAt ?? fetchedAt;
  const baseDetail = rateExtracted != null ? `标称充值系数: ${rateExtracted}` : null;
  const rateDetail = rateEvidence ? (baseDetail ? `${baseDetail} · 依据: ${rateEvidence}` : `依据: ${rateEvidence}`) : baseDetail;
  const mk = (
    grade: EvidenceGrade,
    status: GateStatusItem["status"],
    summary: string,
    ttlHours: number,
    expired: boolean,
    detail: string | null = rateDetail,
  ): GateStatusItem => ({
    gate: 3,
    key: "rate",
    label: "汇率",
    grade,
    status,
    summary,
    detail,
    probedAt: rateProbedAt,
    ttlHours,
    expired,
  });

  let rateGrade: EvidenceGrade;
  let gate3: GateStatusItem;

  if (rateFlag === "VERIFIED") {
    const g3Expired = isTimestampExpired(rateProbedAt, GATE3_VERIFIED_TTL_HOURS, nowMs);
    // Expired L-A keeps a verified footprint: degrade to L-B + expired (never to L-D).
    rateGrade = g3Expired ? "L-B" : "L-A";
    gate3 = mk(
      rateGrade,
      g3Expired ? "warn" : "pass",
      g3Expired ? "充值系数核实已过72h保鲜期，待复验（保留 L-B，非未知）" : "充值系数已核实",
      GATE3_VERIFIED_TTL_HOURS,
      g3Expired,
    );
  } else if (rateFlag === "MULTI_SOURCE") {
    const g3Expired = isTimestampExpired(rateProbedAt, GATE3_MULTI_SOURCE_TTL_HOURS, nowMs);
    rateGrade = "L-B"; // expired L-B stays L-B (+ expired flag)
    gate3 = mk(
      rateGrade,
      g3Expired ? "warn" : "pass",
      g3Expired ? "多源汇率确认已过48h保鲜期，待复验（保留 L-B，非未知）" : "公告/页面交叉确认汇率",
      GATE3_MULTI_SOURCE_TTL_HOURS,
      g3Expired,
    );
  } else if (rateFlag === "NOTICE_EXPLICIT_RATE") {
    // Explicit notice / top-up page rate. L-B only when the interface-reported rate corroborates it.
    const corroborated =
      rateExtracted != null &&
      topupPrice != null &&
      topupPrice > 0 &&
      Math.abs(topupPrice - rateExtracted) / rateExtracted <= 0.05;
    if (corroborated) {
      const g3Expired = isTimestampExpired(rateProbedAt, GATE3_MULTI_SOURCE_TTL_HOURS, nowMs);
      rateGrade = "L-B";
      gate3 = mk(
        rateGrade,
        g3Expired ? "warn" : "pass",
        g3Expired ? "公告明文汇率与接口一致，已过48h保鲜期待复验（保留 L-B）" : "公告/充值页明文汇率，且与接口自报一致",
        GATE3_MULTI_SOURCE_TTL_HOURS,
        g3Expired,
      );
    } else {
      rateGrade = "L-C";
      gate3 = mk(
        rateGrade,
        "warn",
        "公告/充值页明文汇率（无接口或第二来源印证）",
        GATE3_MULTI_SOURCE_TTL_HOURS,
        false,
      );
    }
  } else if (rateFlag === "ANCHOR_INFERRED_73") {
    // Never L-B: anchor inference is a probabilistic reading, not a second independent source.
    rateGrade = "L-C";
    gate3 = mk(
      rateGrade,
      "warn",
      "锚定推断为美元 7.3（非站点明文，未实扣核实）",
      GATE3_MULTI_SOURCE_TTL_HOURS,
      false,
    );
  } else if (rateFlag === "USD_FX_CONFLICT") {
    rateGrade = "L-D";
    gate3 = mk(
      "L-D",
      "fail",
      rateExtracted != null
        ? `标美元/汇率冲突（接口 price=1 但美元汇率 ¥${rateExtracted}），疑似按美元实汇充值，拒绝按 ¥1 误导折算`
        : "标美元/汇率冲突，疑似按美元实汇充值，拒绝按 ¥1 误导折算",
      GATE3_MULTI_SOURCE_TTL_HOURS,
      false,
    );
  } else if (rateFlag === "SUSPECTED_DEFAULT_73") {
    rateGrade = "L-D";
    gate3 = mk("L-D", "fail", "疑似出厂默认 7.3（1:1站忘改），拒绝误导折算", GATE3_MULTI_SOURCE_TTL_HOURS, false);
  } else if (rateFlag === "NULL_RATE") {
    rateGrade = "L-D";
    gate3 = mk("L-D", "fail", "充值系数未知，无法折算人民币", GATE3_MULTI_SOURCE_TTL_HOURS, false, rateEvidence ? `依据: ${rateEvidence}` : null);
  } else if (rateFlag === "AMBIGUOUS_73") {
    rateGrade = "L-D";
    gate3 = mk("L-D", "warn", "7.3 汇率存疑，待差分核实", GATE3_MULTI_SOURCE_TTL_HOURS, false);
  } else {
    // CLAIMED or LIKELY_TRUE_USD
    rateGrade = "L-C";
    gate3 = mk("L-C", "warn", "接口自报汇率，未实扣核实", GATE3_MULTI_SOURCE_TTL_HOURS, false);
  }

  return { rateFlag, rateExtracted, rateGrade, gate3, rateExpired: gate3.expired, rateEvidence };
}


/**
 * Pure, strictly neutral 7-Gate Passport evaluator with 4-level Evidence Grades (L-A/L-B/L-C/L-D)
 * and automatic TTL expiration degradation.
 *
 * GOVERNANCE REDLINE #1: 0% self-operated or domain bias — uses only technical and evidence signals.
 */
export function computeSevenGatePassport(input: SevenGatePassportInput): SevenGatePassport {
  const nowMs = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const ev = input.evidenceStation ?? null;
  const vl = (input.verifLevel || "L0").trim();
  const uptime30d = sanitizeFiniteNumber(input.uptime30d);
  const medianMs = sanitizeFiniteNumber(input.medianMs);
  const topupPrice = sanitizeFiniteNumber(input.topupPrice);
  const minTopupCny =
    sanitizeNonNegNumber(input.minTopupCny) ?? sanitizeNonNegNumber(ev?.minTopupCny);
  const fetchedAt = cleanString(input.fetchedAt) ?? cleanString(ev?.fetchedAt);
  const rawModelName = cleanString(input.rawModelName);
  const defaultGroupAvailable = input.defaultGroupAvailable ?? null;
  const hasFree = Boolean(input.hasFree);
  const verifCacheRate = sanitizeFiniteNumber(input.verifCacheRate);

  const modelVerif: ModelVerifSummary =
    input.modelVerif ??
    evaluateModelVerif(
      (input.modelSlug || "").trim(),
      (input.canonical || input.modelSlug || "").trim(),
      vl,
      input.verifications,
      nowMs,
    );

  const activity24h: Activity24h =
    input.activity24h ?? evaluateActivity24h(modelVerif, uptime30d, input.hbStrip, vl, nowMs);

  // -------------------------------------------------------------------------
  // Gate 1: Window / Iframe Pre-flight Policy (TTL 168h / 7d)
  // -------------------------------------------------------------------------
  const rawG1Policy: Gate1Policy = ev?.gate1Policy ?? "UNKNOWN";
  const rawG1Detail = ev?.gate1Detail ?? null;
  const g1ProbedAt = ev?.gate1ProbedAt ?? null;
  const g1Expired = rawG1Policy !== "UNKNOWN" && isTimestampExpired(g1ProbedAt, GATE1_TTL_HOURS, nowMs);

  let gate1Policy: Gate1Policy = g1Expired ? "UNKNOWN" : rawG1Policy;
  let gate1: GateStatusItem;
  if (g1Expired) {
    gate1 = {
      gate: 1,
      key: "window",
      label: "开窗",
      grade: "L-D",
      status: "unknown",
      summary: "嵌框策略预探已过7天保鲜期，待复探",
      detail: rawG1Detail,
      probedAt: g1ProbedAt,
      ttlHours: GATE1_TTL_HOURS,
      expired: true,
    };
  } else {
    switch (gate1Policy) {
      case "OPEN":
        gate1 = {
          gate: 1,
          key: "window",
          label: "开窗",
          grade: "L-B",
          status: "pass",
          summary: "允许站内预览（无 XFO/CSP 拦截）",
          detail: rawG1Detail,
          probedAt: g1ProbedAt,
          ttlHours: GATE1_TTL_HOURS,
          expired: false,
        };
        break;
      case "COMPANION":
        gate1 = {
          gate: 1,
          key: "window",
          label: "开窗",
          grade: "L-B",
          status: "pass",
          summary: "推荐伴侣真窗（含 SameSite 登录 Cookie）",
          detail: rawG1Detail,
          probedAt: g1ProbedAt,
          ttlHours: GATE1_TTL_HOURS,
          expired: false,
        };
        break;
      case "BLOCKED":
        gate1 = {
          gate: 1,
          key: "window",
          label: "开窗",
          grade: "L-B",
          status: "warn",
          summary: "站点禁止嵌框，已切换直达官网",
          detail: rawG1Detail,
          probedAt: g1ProbedAt,
          ttlHours: GATE1_TTL_HOURS,
          expired: false,
        };
        break;
      case "CF_SHIELD":
        gate1 = {
          gate: 1,
          key: "window",
          label: "开窗",
          grade: "L-B",
          status: "warn",
          summary: "存在人机验证盾，已切换直达官网",
          detail: rawG1Detail,
          probedAt: g1ProbedAt,
          ttlHours: GATE1_TTL_HOURS,
          expired: false,
        };
        break;
      case "REDIRECT":
        gate1 = {
          gate: 1,
          key: "window",
          label: "开窗",
          grade: "L-B",
          status: "warn",
          summary: "入口跳转至其他域名，已切换直达官网",
          detail: rawG1Detail,
          probedAt: g1ProbedAt,
          ttlHours: GATE1_TTL_HOURS,
          expired: false,
        };
        break;
      case "TIMEOUT":
        gate1 = {
          gate: 1,
          key: "window",
          label: "开窗",
          grade: "L-C",
          status: "fail",
          summary: "入口探测超时，可达性未确认",
          detail: rawG1Detail,
          probedAt: g1ProbedAt,
          ttlHours: GATE1_TTL_HOURS,
          expired: false,
        };
        break;
      default:
        gate1Policy = "UNKNOWN";
        gate1 = {
          gate: 1,
          key: "window",
          label: "开窗",
          grade: "L-D",
          status: "unknown",
          summary: "未预探嵌框策略，推荐伴侣真窗/直达",
          detail: rawG1Detail,
          probedAt: g1ProbedAt,
          ttlHours: GATE1_TTL_HOURS,
          expired: false,
        };
        break;
    }
  }

  // -------------------------------------------------------------------------
  // Gate 2: Model Availability & Real Call Verification (TTL 48h L-A / 24h L-C)
  // -------------------------------------------------------------------------
  const modelDetail = rawModelName ? `原始模型 ID: ${rawModelName}` : null;
  const hasExpiredModelPass =
    modelVerif.level !== "model_verified" &&
    Boolean(modelVerif.verdict) &&
    !isDisqualifiedVerdict(modelVerif.verdict) &&
    Boolean(modelVerif.verifiedAt) &&
    isTimestampExpired(modelVerif.verifiedAt, GATE2_MODEL_VERIFIED_TTL_HOURS, nowMs);
  let gate2: GateStatusItem;
  if (modelVerif.level === "model_verified") {
    const g2ProbedAt = modelVerif.verifiedAt;
    const g2Expired = isTimestampExpired(g2ProbedAt, GATE2_MODEL_VERIFIED_TTL_HOURS, nowMs);
    if (!g2Expired) {
      gate2 = {
        gate: 2,
        key: "model",
        label: "模型",
        grade: "L-A",
        status: "pass",
        summary: "单模型真实调用通过（含真伪核验）",
        detail: modelDetail,
        probedAt: g2ProbedAt,
        ttlHours: GATE2_MODEL_VERIFIED_TTL_HOURS,
        expired: false,
      };
    } else {
      gate2 = {
        gate: 2,
        key: "model",
        label: "模型",
        grade: "L-D",
        status: defaultGroupAvailable === false ? "fail" : "warn",
        summary:
          defaultGroupAvailable === false
            ? "实测已过48h保鲜期，且非默认组普通 Key 不可用"
            : "单模型实测已过48h保鲜期，待复验",
        detail: modelDetail,
        probedAt: g2ProbedAt,
        ttlHours: GATE2_MODEL_VERIFIED_TTL_HOURS,
        expired: true,
      };
    }
  } else if (hasExpiredModelPass) {
    gate2 = {
      gate: 2,
      key: "model",
      label: "模型",
      grade: "L-D",
      status: defaultGroupAvailable === false ? "fail" : "warn",
      summary:
        defaultGroupAvailable === false
          ? "实测已过48h保鲜期，且非默认组普通 Key 不可用"
          : "单模型实测已过48h保鲜期，待复验",
      detail: modelDetail,
      probedAt: modelVerif.verifiedAt,
      ttlHours: GATE2_MODEL_VERIFIED_TTL_HOURS,
      expired: true,
    };
  } else if (defaultGroupAvailable === false) {
    const g2Expired = isTimestampExpired(fetchedAt, GATE2_LISTING_TTL_HOURS, nowMs);
    gate2 = {
      gate: 2,
      key: "model",
      label: "模型",
      grade: g2Expired ? "L-D" : "L-C",
      status: "fail",
      summary: g2Expired ? "非默认组，普通 Key 不可用（价目表已过24h）" : "非默认组，普通 Key 不可用",
      detail: modelDetail,
      probedAt: fetchedAt,
      ttlHours: GATE2_LISTING_TTL_HOURS,
      expired: g2Expired,
    };
  } else if (rawModelName || input.hasModelListing) {
    const g2Expired = isTimestampExpired(fetchedAt, GATE2_LISTING_TTL_HOURS, nowMs);
    gate2 = {
      gate: 2,
      key: "model",
      label: "模型",
      grade: g2Expired ? "L-D" : "L-C",
      status: "warn",
      summary: g2Expired ? "价目表采集已过24h保鲜期，未实调" : "价目表声称有，未实调",
      detail: modelDetail,
      probedAt: fetchedAt,
      ttlHours: GATE2_LISTING_TTL_HOURS,
      expired: g2Expired,
    };
  } else {
    gate2 = {
      gate: 2,
      key: "model",
      label: "模型",
      grade: "L-D",
      status: "unknown",
      summary: "暂无目标模型价目与实调记录",
      detail: null,
      probedAt: fetchedAt,
      ttlHours: GATE2_LISTING_TTL_HOURS,
      expired: false,
    };
  }

  // -------------------------------------------------------------------------
  // Gate 3: Exchange Rate & Top-up Multiplier Truth (TTL 72h L-A / 48h L-B)
  // -------------------------------------------------------------------------
  const rateEval = evaluateRateEvidence({ ev, topupPrice, fetchedAt, nowMs });
  const { rateFlag, rateExtracted, rateGrade, gate3 } = rateEval;

  // -------------------------------------------------------------------------
  // Gate 4: 24h Activity & Status Page Observability (TTL 48h)
  // -------------------------------------------------------------------------
  const statusPageUrl = ev?.statusPageUrl ?? null;
  const hasStatusPage = Boolean(statusPageUrl);
  let gate4: GateStatusItem;

  if (hasStatusPage && (uptime30d ?? 0) >= 95) {
    const g4ProbedAt = pickFreshestTimestamp(ev?.enrichedAt, modelVerif.verifiedAt, fetchedAt);
    const g4Expired = isTimestampExpired(g4ProbedAt, GATE4_ACTIVITY_TTL_HOURS, nowMs);
    gate4 = g4Expired
      ? {
          gate: 4,
          key: "activity",
          label: "活跃",
          grade: "L-D",
          status: "unknown",
          summary: "状态页与活跃证据已过48h保鲜期，待复检",
          detail: "公开状态页可观测",
          probedAt: g4ProbedAt,
          ttlHours: GATE4_ACTIVITY_TTL_HOURS,
          expired: true,
        }
      : {
          gate: 4,
          key: "activity",
          label: "活跃",
          grade: "L-B",
          status: "pass",
          summary: `具备公开状态页且近30天在线率 ${Math.round((uptime30d ?? 0) * 10) / 10}%`,
          detail: "公开状态页可观测",
          probedAt: g4ProbedAt,
          ttlHours: GATE4_ACTIVITY_TTL_HOURS,
          expired: false,
        };
  } else if (activity24h === "active") {
    const g4ProbedAt = pickFreshestTimestamp(modelVerif.verifiedAt, fetchedAt);
    const g4Expired = isTimestampExpired(g4ProbedAt, GATE4_ACTIVITY_TTL_HOURS, nowMs);
    gate4 = g4Expired
      ? {
          gate: 4,
          key: "activity",
          label: "活跃",
          grade: "L-D",
          status: "unknown",
          summary: "近24h活跃证据已过48h保鲜期，待复检",
          detail: null,
          probedAt: g4ProbedAt,
          ttlHours: GATE4_ACTIVITY_TTL_HOURS,
          expired: true,
        }
      : {
          gate: 4,
          key: "activity",
          label: "活跃",
          grade: "L-B",
          status: "pass",
          summary: "近期实测或认证巡检保持活跃",
          detail: uptime30d != null ? `近30天在线率 ${Math.round(uptime30d * 10) / 10}%` : null,
          probedAt: g4ProbedAt,
          ttlHours: GATE4_ACTIVITY_TTL_HOURS,
          expired: false,
        };
  } else if (activity24h === "idle_24h") {
    const g4ProbedAt = modelVerif.verifiedAt ?? fetchedAt;
    const g4Expired = isTimestampExpired(g4ProbedAt, GATE4_ACTIVITY_TTL_HOURS, nowMs);
    gate4 = g4Expired
      ? {
          gate: 4,
          key: "activity",
          label: "活跃",
          grade: "L-D",
          status: "unknown",
          summary: "活跃度检测已过48h保鲜期，待复检",
          detail: null,
          probedAt: g4ProbedAt,
          ttlHours: GATE4_ACTIVITY_TTL_HOURS,
          expired: true,
        }
      : {
          gate: 4,
          key: "activity",
          label: "活跃",
          grade: "L-A",
          status: "fail",
          summary: "近24h无调用",
          detail: "24h 实测可用率为 0%",
          probedAt: g4ProbedAt,
          ttlHours: GATE4_ACTIVITY_TTL_HOURS,
          expired: false,
        };
  } else {
    gate4 = {
      gate: 4,
      key: "activity",
      label: "活跃",
      grade: "L-D",
      status: "unknown",
      summary: "无公开调用量（第三方401隔离）",
      detail: null,
      probedAt: fetchedAt,
      ttlHours: GATE4_ACTIVITY_TTL_HOURS,
      expired: false,
    };
  }

  // -------------------------------------------------------------------------
  // Gate 5: Latency & True Prompt Caching Performance (TTL 48h)
  // -------------------------------------------------------------------------
  let gate5: GateStatusItem;
  if ((modelVerif.level === "model_verified" || hasExpiredModelPass) && (modelVerif.ttftMs != null || modelVerif.tps != null)) {
    const g5ProbedAt = modelVerif.verifiedAt;
    const g5Expired = isTimestampExpired(g5ProbedAt, GATE5_PERF_TTL_HOURS, nowMs);
    const perfParts: string[] = [];
    if (modelVerif.ttftMs != null) perfParts.push(`TTFT ${Math.round(modelVerif.ttftMs)}ms`);
    if (modelVerif.tps != null) perfParts.push(`${Math.round(modelVerif.tps * 10) / 10} tok/s`);
    if (
      modelVerif.level === "model_verified" && !g5Expired && verifCacheRate != null &&
      (input.modelSlug?.trim() || input.canonical?.trim())
    ) {
      perfParts.push(`站级缓存命中 ${Math.round(verifCacheRate * 100)}%`);
    }
    const perfDetail = perfParts.length > 0 ? perfParts.join(" · ") : null;

    gate5 = g5Expired
      ? {
          gate: 5,
          key: "perf",
          label: "速度/缓存",
          grade: "L-D",
          status: "warn",
          summary: "单模型延迟/吞吐实测已过48h保鲜期，待复测",
          detail: perfDetail,
          probedAt: g5ProbedAt,
          ttlHours: GATE5_PERF_TTL_HOURS,
          expired: true,
        }
      : {
          gate: 5,
          key: "perf",
          label: "速度/缓存",
          grade: "L-A",
          status: "pass",
          summary: "单模型延迟/吞吐已实测",
          detail: perfDetail,
          probedAt: g5ProbedAt,
          ttlHours: GATE5_PERF_TTL_HOURS,
          expired: false,
        };
  } else if (medianMs != null && (uptime30d ?? 0) >= 95) {
    gate5 = {
      gate: 5,
      key: "perf",
      label: "速度/缓存",
      grade: "L-B",
      status: "warn",
      summary: "仅站级探活，单模型延迟/真缓存未实测",
      detail: `站级中位延迟 ${Math.round(medianMs)}ms · 30日在线率 ${Math.round((uptime30d ?? 0) * 10) / 10}%`,
      probedAt: fetchedAt,
      ttlHours: GATE5_PERF_TTL_HOURS,
      expired: false,
    };
  } else {
    gate5 = {
      gate: 5,
      key: "perf",
      label: "速度/缓存",
      grade: "L-D",
      status: "unknown",
      summary: "单模型延迟与真缓存未实测",
      detail: null,
      probedAt: fetchedAt,
      ttlHours: GATE5_PERF_TTL_HOURS,
      expired: false,
    };
  }

  // -------------------------------------------------------------------------
  // Gate 6: Registration Friction & Trial Entry Threshold (TTL 168h / 7d)
  // -------------------------------------------------------------------------
  const registrationEnabled = ev?.registrationEnabled ?? null;
  const emailVerify = ev?.emailVerify ?? null;
  const turnstile = ev?.turnstile ?? null;
  const payMethods = ev?.payMethods ? [...ev.payMethods] : [];

  let trialGrade: TrialGrade = ev?.trialGrade ?? "UNKNOWN";
  if (trialGrade === "UNKNOWN") {
    if (hasFree) {
      trialGrade = "FREE";
    } else if (minTopupCny != null) {
      if (minTopupCny <= 10) trialGrade = "LOW_ENTRY";
      else if (minTopupCny <= 50) trialGrade = "MID_ENTRY";
      else trialGrade = "HIGH_ENTRY";
    }
  }

  const trialProbedAt = ev?.enrichedAt ?? fetchedAt;
  const trialDetail = buildTrialDetail(registrationEnabled, emailVerify, turnstile, payMethods);
  let gate6: GateStatusItem;

  if (registrationEnabled === false) {
    const g6Expired = isTimestampExpired(trialProbedAt, GATE6_TRIAL_TTL_HOURS, nowMs);
    gate6 = {
      gate: 6,
      key: "trial",
      label: "试用",
      grade: g6Expired ? "L-D" : "L-B",
      status: "fail",
      summary: g6Expired ? "站点已暂停注册（检测已过7天保鲜期）" : "站点已暂停注册",
      detail: trialDetail,
      probedAt: trialProbedAt,
      ttlHours: GATE6_TRIAL_TTL_HOURS,
      expired: g6Expired,
    };
  } else if (trialGrade === "UNKNOWN") {
    gate6 = {
      gate: 6,
      key: "trial",
      label: "试用",
      grade: "L-D",
      status: "unknown",
      summary: "起充门槛与注册条件未明",
      detail: trialDetail,
      probedAt: trialProbedAt,
      ttlHours: GATE6_TRIAL_TTL_HOURS,
      expired: false,
    };
  } else {
    const g6Expired = isTimestampExpired(trialProbedAt, GATE6_TRIAL_TTL_HOURS, nowMs);
    if (g6Expired) {
      gate6 = {
        gate: 6,
        key: "trial",
        label: "试用",
        grade: "L-D",
        status: "unknown",
        summary: "起充门槛信息已过7天保鲜期，待复检",
        detail: trialDetail,
        probedAt: trialProbedAt,
        ttlHours: GATE6_TRIAL_TTL_HOURS,
        expired: true,
      };
    } else {
      switch (trialGrade) {
        case "FREE":
          gate6 = {
            gate: 6,
            key: "trial",
            label: "试用",
            grade: "L-B",
            status: "pass",
            summary: "支持免费试用/赠送体验额度",
            detail: trialDetail,
            probedAt: trialProbedAt,
            ttlHours: GATE6_TRIAL_TTL_HOURS,
            expired: false,
          };
          break;
        case "LOW_ENTRY":
          gate6 = {
            gate: 6,
            key: "trial",
            label: "试用",
            grade: "L-B",
            status: "pass",
            summary: minTopupCny != null ? `低起充门槛（¥${minTopupCny} ≤ ¥10）` : "低起充门槛（≤¥10）",
            detail: trialDetail,
            probedAt: trialProbedAt,
            ttlHours: GATE6_TRIAL_TTL_HOURS,
            expired: false,
          };
          break;
        case "CARD_KEY":
          gate6 = {
            gate: 6,
            key: "trial",
            label: "试用",
            grade: "L-B",
            status: "warn",
            summary: "支持发卡/兑换码小额试水",
            detail: trialDetail,
            probedAt: trialProbedAt,
            ttlHours: GATE6_TRIAL_TTL_HOURS,
            expired: false,
          };
          break;
        case "MID_ENTRY":
          gate6 = {
            gate: 6,
            key: "trial",
            label: "试用",
            grade: "L-B",
            status: "warn",
            summary: minTopupCny != null ? `中等起充门槛（¥${minTopupCny}）` : "中等起充门槛（¥10–¥50）",
            detail: trialDetail,
            probedAt: trialProbedAt,
            ttlHours: GATE6_TRIAL_TTL_HOURS,
            expired: false,
          };
          break;
        case "HIGH_ENTRY":
          gate6 = {
            gate: 6,
            key: "trial",
            label: "试用",
            grade: "L-B",
            status: "fail",
            summary: minTopupCny != null ? `高起充门槛（¥${minTopupCny}）` : "高起充门槛（>¥50）",
            detail: trialDetail,
            probedAt: trialProbedAt,
            ttlHours: GATE6_TRIAL_TTL_HOURS,
            expired: false,
          };
          break;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Gate 7: Customer Support & Community Observability (TTL 336h / 14d)
  // -------------------------------------------------------------------------
  const supportProbedAt = ev?.enrichedAt ?? fetchedAt;
  const supportSummary = ev?.supportSummary ?? null;
  let supportGrade: SupportGrade;
  let gate7: GateStatusItem;

  if (ev?.supportGrade != null) {
    supportGrade = ev.supportGrade;
    const g7Expired = isTimestampExpired(supportProbedAt, GATE7_SUPPORT_TTL_HOURS, nowMs);
    if (g7Expired) {
      gate7 = {
        gate: 7,
        key: "support",
        label: "售后",
        grade: "L-D",
        status: supportGrade === "NONE" ? "fail" : "warn",
        summary: "售后/社群信息已过14天保鲜期，待复核",
        detail: supportSummary,
        probedAt: supportProbedAt,
        ttlHours: GATE7_SUPPORT_TTL_HOURS,
        expired: true,
      };
    } else {
      switch (supportGrade) {
        case "FULL":
          gate7 = {
            gate: 7,
            key: "support",
            label: "售后",
            grade: "L-B",
            status: "pass",
            summary: supportSummary || "客服群 · 文档 · 状态页齐全",
            detail: supportSummary,
            probedAt: supportProbedAt,
            ttlHours: GATE7_SUPPORT_TTL_HOURS,
            expired: false,
          };
          break;
        case "BASIC":
          gate7 = {
            gate: 7,
            key: "support",
            label: "售后",
            grade: "L-B",
            status: "pass",
            summary: supportSummary || "已检测到人工客服/交流群",
            detail: supportSummary,
            probedAt: supportProbedAt,
            ttlHours: GATE7_SUPPORT_TTL_HOURS,
            expired: false,
          };
          break;
        case "DOCS_ONLY":
          gate7 = {
            gate: 7,
            key: "support",
            label: "售后",
            grade: "L-C",
            status: "warn",
            summary: supportSummary || "仅公开文档/公告（无人工客服）",
            detail: supportSummary,
            probedAt: supportProbedAt,
            ttlHours: GATE7_SUPPORT_TTL_HOURS,
            expired: false,
          };
          break;
        case "NONE":
          gate7 = {
            gate: 7,
            key: "support",
            label: "售后",
            grade: "L-B",
            status: "fail",
            summary: "三无站点（无群无客服无文档）",
            detail: supportSummary,
            probedAt: supportProbedAt,
            ttlHours: GATE7_SUPPORT_TTL_HOURS,
            expired: false,
          };
          break;
      }
    }
  } else {
    // Legacy schema-1 tuple or missing station enrichment record
    supportGrade = "NONE";
    gate7 = {
      gate: 7,
      key: "support",
      label: "售后",
      grade: "L-D",
      status: "unknown",
      summary: "售后/社群信息暂未采集",
      detail: null,
      probedAt: supportProbedAt,
      ttlHours: GATE7_SUPPORT_TTL_HOURS,
      expired: false,
    };
  }

  const gates: GateStatusItem[] = [gate1, gate2, gate3, gate4, gate5, gate6, gate7];
  const passCount = gates.filter((g) => g.status === "pass").length;
  const failCount = gates.filter((g) => g.status === "fail").length;
  const anyExpired = gates.some((g) => g.expired);

  const strictVerified =
    !anyExpired &&
    (gate1.grade === "L-A" || gate1.grade === "L-B") &&
    gate1.status !== "fail" &&
    gate2.grade === "L-A" &&
    (gate3.grade === "L-A" || gate3.grade === "L-B") &&
    gate5.grade === "L-A" &&
    (supportGrade === "FULL" || supportGrade === "BASIC");

  return {
    gate1Policy,
    gate1Detail: rawG1Detail,
    rateGrade,
    rateFlag,
    rateExtracted,
    rateEvidence: rateEval.rateEvidence,
    rateExpired: rateEval.rateExpired,
    supportGrade,
    supportSummary,
    trialGrade,
    registrationEnabled,
    emailVerify,
    turnstile,
    payMethods,
    hasStatusPage,
    statusPageUrl,
    strictVerified,
    passCount,
    failCount,
    gates,
  };
}

/**
 * Computes a station-level 7-Gate Passport for `GET /api/v1/sites/:domain`.
 * Only an explicit primary model can supply model-level verification. With no target,
 * retain station-level listings and telemetry without borrowing a passing model.
 */
export function evaluateStationPassport(input: {
  verifLevel: string;
  verifications?: readonly CurationVerifRecord[] | null;
  primaryModelSlug?: string | null;
  hasModelListing?: boolean;
  uptime30d: number | null;
  medianMs: number | null;
  hbStrip: string;
  hasFree: boolean;
  topupPrice: number | null;
  verifCacheRate?: number | null;
  fetchedAt?: string | null;
  evidenceStation?: EvidenceStationRecord | null;
  nowMs?: number;
}): SevenGatePassport {
  const targetModelSlug = cleanString(input.primaryModelSlug);

  return computeSevenGatePassport({
    modelSlug: targetModelSlug,
    canonical: targetModelSlug,
    verifLevel: input.verifLevel,
    verifications: input.verifications,
    rawModelName: targetModelSlug,
    hasModelListing: Boolean(input.hasModelListing),
    uptime30d: input.uptime30d,
    medianMs: input.medianMs,
    hbStrip: input.hbStrip,
    verifCacheRate: input.verifCacheRate ?? null,
    topupPrice: input.topupPrice,
    minTopupCny: input.evidenceStation?.minTopupCny ?? null,
    hasFree: input.hasFree,
    fetchedAt: input.evidenceStation?.fetchedAt ?? input.fetchedAt ?? null,
    evidenceStation: input.evidenceStation ?? null,
    nowMs: input.nowMs,
  });
}

/**
 * Pure, strictly neutral row curation evaluator.
 * Produces `(site x model)` verification status, trial threshold badge,
 * honest 24h activity state, raw model alias mismatch check, 7-Gate Passport,
 * and 3-tier curation with transparent Chinese reasons.
 */
export function evaluateRowCuration(input: RowCurationInput): RowCurationResult {
  const nowMs = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const modelSlug = (input.modelSlug || "").trim();
  const canonical = (input.canonical || modelSlug).trim();
  const vl = (input.verifLevel || "L0").trim();
  const uptime30d = sanitizeFiniteNumber(input.uptime30d);
  const medianMs = sanitizeFiniteNumber(input.medianMs);

  // 1. (site x model) verification distinction
  const modelVerif = evaluateModelVerif(modelSlug, canonical, vl, input.verifications, nowMs);
  const stationPing = extractStationPingProbe(input.verifications, nowMs);

  // 2. Min top-up threshold & trial badge
  const rawMinTopup =
    input.minTopupCny !== undefined ? input.minTopupCny : (input.evidenceStation?.minTopupCny ?? null);
  const minTopupCny = sanitizeNonNegNumber(rawMinTopup);

  let trialBadge: TrialBadge = "unknown";
  if (input.hasFree) {
    trialBadge = "free_trial";
  } else if (minTopupCny != null && minTopupCny <= 5) {
    trialBadge = "low_min_topup";
  } else if (minTopupCny != null && minTopupCny < 10) {
    trialBadge = "mid_min_topup";
  } else if (minTopupCny != null && minTopupCny >= 10) {
    trialBadge = "high_min_topup";
  }

  // 3. Honest 24h activity status (never fabricate "active" for L0 scrape-only rows)
  const activity24h = evaluateActivity24h(modelVerif, uptime30d, input.hbStrip, vl, input.nowMs);
  const siteReachableRecent = evaluateSiteReachableRecent(uptime30d, input.hbStrip, vl);
  const hbSampleCount = countHbSamples(input.hbStrip);
  const uptimeSamples = hbSampleCount > 0 ? hbSampleCount : null;

  // 4. Raw model name, alias mismatch, default group availability, protocols, fetchedAt
  const rawModelName = cleanString(input.rawModelName);
  const rawModelAliasMismatch = Boolean(
    rawModelName &&
      rawModelName.toLowerCase() !== modelSlug.toLowerCase() &&
      rawModelName.toLowerCase() !== canonical.toLowerCase(),
  );

  let defaultGroupAvailable: boolean | null = null;
  if (input.defaultGroupAvail === 1 || input.defaultGroupAvail === true) {
    defaultGroupAvailable = true;
  } else if (input.defaultGroupAvail === 0 || input.defaultGroupAvail === false) {
    defaultGroupAvailable = false;
  }

  const protocols = Array.isArray(input.protocols)
    ? input.protocols.map((p) => String(p || "").trim()).filter(Boolean)
    : [];
  const fetchedAt = cleanString(input.fetchedAt) ?? cleanString(input.evidenceStation?.fetchedAt);

  // 5. 7-Gate Deterministic Passport
  const passport = computeSevenGatePassport({
    modelSlug,
    canonical,
    verifLevel: vl,
    modelVerif,
    rawModelName,
    defaultGroupAvailable,
    hasModelListing: true,
    uptime30d,
    medianMs,
    hbStrip: input.hbStrip,
    activity24h,
    verifCacheRate: input.verifCacheRate ?? null,
    topupPrice: input.topupPrice ?? null,
    minTopupCny,
    hasFree: input.hasFree,
    fetchedAt,
    evidenceStation: input.evidenceStation ?? null,
    nowMs: input.nowMs,
  });

  const gate7 = passport.gates[6];
  const isAuditedNoSupport = passport.supportGrade === "NONE" && gate7?.status === "fail";
  const hasRateInput = input.evidenceStation?.rateFlag != null || input.topupPrice !== undefined;

  // 6. Three-tier curation & transparent Chinese reasons (Opus 7-Gate Tier Rules)
  const cautionReasons: string[] = [];
  if (input.priceZone === "extreme-low-risk") {
    cautionReasons.push("报价处于极低价风险带（低于中位价 15%），建议先小额实测");
  }
  if (defaultGroupAvailable === false) {
    cautionReasons.push("默认分组（default）暂不可用该模型，需核对可用分组与倍率");
  }
  if (minTopupCny != null && minTopupCny >= 50) {
    cautionReasons.push(`起充门槛偏高（¥${minTopupCny} ≥ ¥50）`);
  }
  if (activity24h === "idle_24h") {
    cautionReasons.push("近 24h 实测可用率为 0%，疑似近期无响应");
  }
  if (isAuditedNoSupport) {
    cautionReasons.push("三无站点（无群/无客服/无文档），售后缺失风险高");
  }
  if (passport.rateFlag === "SUSPECTED_DEFAULT_73") {
    cautionReasons.push("充值系数疑似出厂默认 7.3（1:1 站忘改），拒绝误导折算人民币");
  }
  if (passport.rateFlag === "USD_FX_CONFLICT") {
    cautionReasons.push("接口标称 price=1 但美元汇率 ≥5 且为 USD 计价，疑似需按美元实汇充值，拒绝误导折算");
  }
  if (passport.registrationEnabled === false) {
    cautionReasons.push("站点当前已暂停新用户注册");
  }

  if (cautionReasons.length > 0) {
    if (rawModelAliasMismatch) {
      cautionReasons.push("站点原始模型名含自定义前缀/别名，调用前请核对");
    }
    return {
      minTopupCny,
      trialBadge,
      modelVerif,
      activity24h,
      siteReachableRecent,
      uptimeSamples,
      externalStationLatencyMs: stationPing.latencyMs,
      externalProbeSource: stationPing.sourceName,
      curationTier: "tier3_caution",
      curationReasons: cautionReasons,
      rawModelName,
      rawModelAliasMismatch,
      defaultGroupAvailable,
      protocols,
      fetchedAt,
      passport,
    };
  }

  const isStationLevelHighTrust =
    (vl === "L2+" || vl === "L4+") && (uptime30d ?? 0) >= 97 && (medianMs ?? 9999) <= 2500;
  const passesVerificationGate = modelVerif.level === "model_verified" || isStationLevelHighTrust;
  const passesUptimeGate = (uptime30d ?? 0) >= 95;
  const passesTopupGate = minTopupCny == null || minTopupCny <= 10 || input.hasFree;
  const passesNonFreeGate = input.priceZone !== "free";
  // L-D never qualifies; an expired (stale) L-A/L-B rate keeps its grade but needs re-verification before tier1.
  const passesRateGate = !hasRateInput || (passport.rateGrade !== "L-D" && !passport.rateExpired);

  if (passesVerificationGate && passesUptimeGate && passesTopupGate && passesNonFreeGate && passesRateGate) {
    const verifiedReasons: string[] = [];
    if (modelVerif.level === "model_verified") {
      verifiedReasons.push("该模型已通过独立真伪与可用性实测");
    } else {
      verifiedReasons.push("站点已通过实测认证，且近 30 天在线率 ≥97%、延迟 ≤2.5s");
    }
    if (uptime30d != null) {
      verifiedReasons.push(`近 30 天在线率 ${Math.round(uptime30d * 10) / 10}%`);
    }
    if (input.hasFree) {
      verifiedReasons.push("支持免费体验通道");
    } else if (minTopupCny != null && minTopupCny <= 5) {
      verifiedReasons.push(`低起充门槛（¥${minTopupCny}）`);
    }
    if (rawModelAliasMismatch) {
      verifiedReasons.push("站点原始模型名含自定义前缀/别名，调用前请核对");
    }

    return {
      minTopupCny,
      trialBadge,
      modelVerif,
      activity24h,
      siteReachableRecent,
      uptimeSamples,
      externalStationLatencyMs: stationPing.latencyMs,
      externalProbeSource: stationPing.sourceName,
      curationTier: "tier1_verified",
      curationReasons: verifiedReasons,
      rawModelName,
      rawModelAliasMismatch,
      defaultGroupAvailable,
      protocols,
      fetchedAt,
      passport,
    };
  }

  // tier2_indexed: explicitly list why it did not qualify for tier1_verified
  const indexedReasons: string[] = [];
  if (!passesVerificationGate) {
    if (modelVerif.level === "station_only") {
      indexedReasons.push("站点有其他模型实测，该模型尚未单独实测且未达严选稳态门槛");
    } else {
      indexedReasons.push("仅爬取报价，该模型尚未单独实测");
    }
  }
  if (!passesRateGate) {
    indexedReasons.push(
      passport.rateGrade === "L-D"
        ? "充值汇率未核实（L-D），暂不纳入严选池"
        : `充值汇率核实已过保鲜期（保留 ${passport.rateGrade}，待复验），暂不纳入严选池`,
    );
  }
  if (activity24h === "unknown") {
    indexedReasons.push("近 24h 调用活跃度未验证");
  }
  if (!passesUptimeGate) {
    indexedReasons.push(uptime30d == null ? "暂无 30 天持续在线率数据" : "近 30 天在线率低于 95%");
  }
  if (!passesTopupGate && minTopupCny != null) {
    indexedReasons.push(`起充门槛 ≥¥10（当前 ¥${minTopupCny}）且无免费试`);
  }
  if (!passesNonFreeGate) {
    indexedReasons.push("免费体验通道不纳入主力严选池");
  }
  if (rawModelAliasMismatch) {
    indexedReasons.push("站点原始模型名含自定义前缀/别名，调用前请核对");
  }
  if (indexedReasons.length === 0) {
    indexedReasons.push("已收录公开价目，建议先小额实测");
  }

  return {
    minTopupCny,
    trialBadge,
    modelVerif,
    activity24h,
    siteReachableRecent,
    uptimeSamples,
    externalStationLatencyMs: stationPing.latencyMs,
    externalProbeSource: stationPing.sourceName,
    curationTier: "tier2_indexed",
    curationReasons: indexedReasons,
    rawModelName,
    rawModelAliasMismatch,
    defaultGroupAvailable,
    protocols,
    fetchedAt,
    passport,
  };
}
