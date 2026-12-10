import type {
  Activity24h,
  CurationTier,
  ModelVerifSummary,
  PriceZone,
  TrialBadge,
} from "@relay/shared";
import type { Env } from "../env.js";

const INTERNAL_ORIGIN = "https://internal.local";
const MAX_MODEL_EVIDENCE_CACHE = 128;

export type ActiveCurationTierParam = "all" | "tier1" | "tier2" | "tier3";

export interface EvidenceStationsRaw {
  schema?: number;
  trackedModels?: string[];
  s?: Record<string, [number | null, string | null]>;
}

export interface EvidenceStationsLoaded {
  schema: number;
  trackedModels: Set<string>;
  byDomain: Map<string, [number | null, string | null]>;
}

export type EvidenceModelTuple = [string | null, 1 | 0 | null, string[]];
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
 * Strictly domain-agnostic & identity-agnostic curation input.
 *
 * GOVERNANCE REDLINE #1:
 * NEVER accept or read domain, self-operated identity, or partner tier in evaluation.
 * Identical technical, verification, and evidence metrics MUST ALWAYS yield identical
 * `curationTier`, `curationReasons`, `modelVerif`, `trialBadge`, and `activity24h`.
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
  minTopupCny?: number | null;
  fetchedAt?: string | null;
  rawModelName?: string | null;
  defaultGroupAvail?: 1 | 0 | boolean | null;
  protocols?: readonly string[] | null;
}

export interface RowCurationResult {
  minTopupCny: number | null;
  trialBadge: TrialBadge;
  modelVerif: ModelVerifSummary;
  activity24h: Activity24h;
  curationTier: CurationTier;
  curationReasons: string[];
  rawModelName: string | null;
  rawModelAliasMismatch: boolean;
  defaultGroupAvailable: boolean | null;
  protocols: string[];
  fetchedAt: string | null;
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
  byDomain: new Map<string, [number | null, string | null]>(),
};

const EMPTY_EVIDENCE_MODEL: EvidenceModelLoaded = new Map<string, EvidenceModelTuple>();

let cachedAssetsRef: Fetcher | null = null;
let cachedEvidenceStations: EvidenceStationsLoaded | null = null;
const cachedEvidenceModels = new Map<string, EvidenceModelLoaded>();

function ensureAssetsContext(env: Env): Fetcher | null {
  if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") return null;
  if (cachedAssetsRef && cachedAssetsRef !== env.ASSETS) {
    cachedEvidenceStations = null;
    cachedEvidenceModels.clear();
  }
  cachedAssetsRef = env.ASSETS;
  return env.ASSETS;
}

export function resetCurationCacheForTests(): void {
  cachedEvidenceStations = null;
  cachedEvidenceModels.clear();
  cachedAssetsRef = null;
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

export async function loadEvidenceStations(env: Env): Promise<EvidenceStationsLoaded> {
  const assets = ensureAssetsContext(env);
  if (!assets) return EMPTY_EVIDENCE_STATIONS;
  if (cachedEvidenceStations) return cachedEvidenceStations;

  const parsed = await fetchEvidenceJson<EvidenceStationsRaw>(env, "evidence-stations.json");
  if (!parsed || !parsed.s || typeof parsed.s !== "object") {
    cachedEvidenceStations = EMPTY_EVIDENCE_STATIONS;
    return cachedEvidenceStations;
  }

  const trackedModels = new Set<string>();
  if (Array.isArray(parsed.trackedModels)) {
    for (const m of parsed.trackedModels) {
      const clean = String(m || "").trim().toLowerCase();
      if (clean) trackedModels.add(clean);
    }
  }

  const byDomain = new Map<string, [number | null, string | null]>();
  for (const [key, val] of Object.entries(parsed.s)) {
    if (!Array.isArray(val)) continue;
    const dLow = key.trim().toLowerCase();
    if (!dLow) continue;
    const rawMin = val[0];
    const minTopup =
      typeof rawMin === "number" && Number.isFinite(rawMin) && rawMin >= 0 ? rawMin : null;
    const rawFetched = val[1];
    const fetchedAt = typeof rawFetched === "string" && rawFetched.trim() ? rawFetched.trim() : null;
    byDomain.set(dLow, [minTopup, fetchedAt]);
  }

  cachedEvidenceStations = {
    schema: Number(parsed.schema || 1),
    trackedModels,
    byDomain,
  };
  return cachedEvidenceStations;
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
    map.set(dLow, [rawName, defAvail, protos]);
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

function sanitizeFiniteNumber(val: number | null | undefined): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function evaluateModelVerif(
  modelSlug: string,
  canonical: string,
  verifLevel: string,
  verifications: readonly CurationVerifRecord[] | null | undefined,
): ModelVerifSummary {
  const normSlug = normalizeModelId(modelSlug);
  const normCanon = normalizeModelId(canonical);
  const canonKeySlug = normalizeModelCanonicalKey(modelSlug);
  const canonKeyCanon = normalizeModelCanonicalKey(canonical);

  const sorted =
    verifications && verifications.length > 0
      ? [...verifications].sort((a, b) => (b.verifiedAt || "").localeCompare(a.verifiedAt || ""))
      : [];

  const matchesTargetModel = (rec: CurationVerifRecord): boolean => {
    const recModel = normalizeModelId(rec.modelSlug);
    if (!recModel || recModel === "unknown") return false;
    if (recModel === normSlug || recModel === normCanon) return true;
    const recKey = normalizeModelCanonicalKey(rec.modelSlug);
    return recKey === canonKeySlug || recKey === canonKeyCanon;
  };

  let matchedPass: CurationVerifRecord | null = null;
  let matchedAny: CurationVerifRecord | null = null;
  let otherPass: CurationVerifRecord | null = null;

  for (const rec of sorted) {
    const isTarget = matchesTargetModel(rec);
    const bad = isDisqualifiedVerdict(rec.verdict);
    if (isTarget) {
      if (!matchedAny) matchedAny = rec;
      if (!bad && !matchedPass) matchedPass = rec;
    } else if (!bad && !otherPass) {
      otherPass = rec;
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

  const vl = (verifLevel || "L0").trim();
  if (vl === "L2+" || vl === "L4+") {
    const fallbackRec = matchedAny ?? otherPass ?? sorted[0] ?? null;
    return {
      level: "station_only",
      ...pickFields(fallbackRec),
    };
  }

  const unverifiedRec = matchedAny ?? sorted[0] ?? null;
  return {
    level: "unverified",
    ...pickFields(unverifiedRec),
  };
}

/**
 * Pure, strictly neutral row curation evaluator.
 * Produces `(site x model)` verification status, trial threshold badge,
 * honest 24h activity state, raw model alias mismatch check, and 3-tier curation with Chinese reasons.
 */
export function evaluateRowCuration(input: RowCurationInput): RowCurationResult {
  const modelSlug = (input.modelSlug || "").trim();
  const canonical = (input.canonical || modelSlug).trim();
  const vl = (input.verifLevel || "L0").trim();
  const uptime30d = sanitizeFiniteNumber(input.uptime30d);
  const medianMs = sanitizeFiniteNumber(input.medianMs);

  // 1. (site x model) verification distinction
  const modelVerif = evaluateModelVerif(modelSlug, canonical, vl, input.verifications);

  // 2. Min top-up threshold & trial badge
  const minTopupCny =
    typeof input.minTopupCny === "number" && Number.isFinite(input.minTopupCny) && input.minTopupCny >= 0
      ? input.minTopupCny
      : null;

  let trialBadge: TrialBadge = "unknown";
  if (input.hasFree) {
    trialBadge = "free_trial";
  } else if (minTopupCny != null && minTopupCny <= 5) {
    trialBadge = "low_min_topup";
  } else if (minTopupCny != null && minTopupCny >= 10) {
    trialBadge = "high_min_topup";
  }

  // 3. Honest 24h activity status (never fabricate "active" for L0 scrape-only rows)
  let activity24h: Activity24h = "unknown";
  if (modelVerif.uptime24h === 0) {
    activity24h = "idle_24h";
  } else if (
    (modelVerif.level === "model_verified" && (modelVerif.uptime24h == null || modelVerif.uptime24h > 0)) ||
    (uptime30d != null && uptime30d >= 95 && hasRecentAliveTick(input.hbStrip) && vl !== "L0" && vl !== "L2!")
  ) {
    activity24h = "active";
  }

  // 4. Raw model name, alias mismatch, default group availability, protocols, fetchedAt
  const rawModelName =
    typeof input.rawModelName === "string" && input.rawModelName.trim() ? input.rawModelName.trim() : null;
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
  const fetchedAt =
    typeof input.fetchedAt === "string" && input.fetchedAt.trim() ? input.fetchedAt.trim() : null;

  // 5. Three-tier curation & transparent Chinese reasons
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

  if (cautionReasons.length > 0) {
    if (rawModelAliasMismatch) {
      cautionReasons.push("站点原始模型名含自定义前缀/别名，调用前请核对");
    }
    return {
      minTopupCny,
      trialBadge,
      modelVerif,
      activity24h,
      curationTier: "tier3_caution",
      curationReasons: cautionReasons,
      rawModelName,
      rawModelAliasMismatch,
      defaultGroupAvailable,
      protocols,
      fetchedAt,
    };
  }

  const isStationLevelHighTrust =
    (vl === "L2+" || vl === "L4+") && (uptime30d ?? 0) >= 97 && (medianMs ?? 9999) <= 2500;
  const passesVerificationGate = modelVerif.level === "model_verified" || isStationLevelHighTrust;
  const passesUptimeGate = (uptime30d ?? 0) >= 95;
  const passesTopupGate = minTopupCny == null || minTopupCny <= 10 || input.hasFree;
  const passesNonFreeGate = input.priceZone !== "free";

  if (passesVerificationGate && passesUptimeGate && passesTopupGate && passesNonFreeGate) {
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
      curationTier: "tier1_verified",
      curationReasons: verifiedReasons,
      rawModelName,
      rawModelAliasMismatch,
      defaultGroupAvailable,
      protocols,
      fetchedAt,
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
    curationTier: "tier2_indexed",
    curationReasons: indexedReasons,
    rawModelName,
    rawModelAliasMismatch,
    defaultGroupAvailable,
    protocols,
    fetchedAt,
  };
}
