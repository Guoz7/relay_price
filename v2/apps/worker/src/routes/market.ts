import { Hono } from "hono";
import {
  OFFICIAL_PLAN_CNY,
  extractChannelTagsFromText,
  monthlyEstimateCny,
  savingsPct,
  calcOfficialMonthlyCny,
  calcSavingsVsOfficialPct,
  type ChannelTagId,
  type EvidenceGrade,
  type ModelGroupOffer,
  type PriceZone,
  type StationDossier,
  type VerifReportItem,
} from "@relay/shared";
import { type Env, safeJsonParse } from "../env.js";
import {
  ANON_MAX_BROWSE_PAGE,
  authRequiredJson,
  cachedOrDirectJson,
  encodeSiteToken,
  isAuthenticatedUser,
  maskDomain,
  resolveDomainParam,
} from "../lib/shield.js";
import {
  buildMarketIntelSignals,
  computeGlobalProbeHighlights,
  isCapVerifiedPass,
  isD1QuotaError,
  loadStationDossierExtraSnapshot,
  loadStationsSnapshot,
  matchesMarketScene,
  normalizeMarketScene,
  queryMarketFromSnapshot,
  queryMarketRowDetailFromSnapshot,
  resolveStationGovernanceMeta,
  sanitizePassportForPublic,
  type PriceZoneCounts,
  type StationGovernanceMeta,
} from "../lib/snapshot.js";
import { loadPartnerRegistry } from "../lib/partners.js";
import { computeValueScore, countHeartbeatSamples } from "../lib/value.js";
import {
  buildCurationSummary,
  buildRowTruthExtras,
  buildStationDossier,
  classifyGuardedPriceZone,
  countChannelTags,
  evaluateModelProbeEvidence,
  evaluateRateEvidence,
  evaluateRowCuration,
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
  resolveCorrectedTopupScale,
  resolveRowChannelTags,
  sanitizeDossierForPublic,
  scaleOptCny,
  type CurationVerifRecord,
  type RowCurationResult,
} from "../lib/curation.js";
import {
  buildPublicShieldMeta,
  computeModelFloor,
  evaluateQuoteShield,
  getGlobalShieldedDomains,
  type GlobalShieldSets,
  isDomainGloballyShielded,
  isDomainInShieldSet,
  isDomainInWatchSet,
  priceShieldedJson,
  resolveShieldContext,
} from "../lib/price-shield.js";
import {
  buildMarketRowTrustLayer,
  isWholesaleTrap,
  loadMarketTrustMap,
  type EnterpriseDeliveryRecord,
  type MarketRowTrustLayer,
} from "../lib/procurement-store.js";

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

interface ModelDbRow {
  slug: string;
  canonical: string;
  display_name: string;
  family: string;
  station_count: number;
  official_in_cny: number | null;
  official_out_cny: number | null;
  official_cache_cny: number | null;
  median_monthly_cny: number | null;
}

interface MarketJoinRow {
  domain: string;
  name: string;
  grade: string;
  score: number;
  verif_level: string;
  is_flagged: number;
  uptime_30d: number | null;
  median_ms: number | null;
  hb_strip: string;
  traffic_rank: number | null;
  domain_age_days: number | null;
  model_count: number;
  group_count: number;
  has_free: number;
  has_web_chat: number;
  has_caveat_groups: number;
  has_anthropic: number;
  topup_price: number | null;
  cache_coverage: number | null;
  verif_tps: number | null;
  verif_ttft_ms: number | null;
  verif_cache_rate: number | null;
  dims_compact: string;
  stability_score?: number;
  fetched_at?: string | null;
  model_slug: string;
  group_name: string;
  group_ratio: number;
  lane: string;
  kind: string;
  input_cny: number | null;
  output_cny: number | null;
  cache_cny: number | null;
  call_cny: number | null;
  monthly_cny: number | null;
  savings_pct: number | null;
  is_free: number;
  mirror_count: number;
  all_domains: string | null;
  review_count: number;
  review_avg: number | null;
}

const GENERIC_BRAND_NAMES = [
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
];

function parseOptNum(v: string | undefined): number | null {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Normalized brand key for SQLite mirror deduplication.
 * Honors manual governance overrides (`__UNBOUND__` -> isolated by domain; custom -> grouped by brand),
 * otherwise groups domains sharing a valid non-domain brand name while leaving generic/pure-domain names isolated.
 */
export function buildBrandKeySql(alias: string, govAlias?: string): string {
  const genericList = GENERIC_BRAND_NAMES.map((n) => `'${n}'`).join(",");
  const nm = `TRIM(COALESCE(${alias}.name, ''))`;
  const autoSql = `CASE
    WHEN ${nm} = ''
      OR LOWER(${nm}) = LOWER(TRIM(${alias}.domain))
      OR LENGTH(TRIM(${nm}, ' .-_/|')) < 2
      OR LOWER(${nm}) IN (${genericList})
      OR (${nm} NOT LIKE '% %' AND ${nm} LIKE '%.%' AND LOWER(${nm}) NOT GLOB '*[^a-z0-9.-]*')
    THEN 'd:' || ${alias}.domain
    ELSE 'b:' || LOWER(${nm})
  END`;
  if (!govAlias) return autoSql;
  return `CASE
    WHEN ${govAlias}.brand_cluster = '__UNBOUND__' THEN 'd:' || ${alias}.domain
    WHEN ${govAlias}.brand_cluster IS NOT NULL AND TRIM(${govAlias}.brand_cluster) != '' THEN 'b:' || LOWER(TRIM(${govAlias}.brand_cluster))
    ELSE (${autoSql})
  END`;
}

/**
 * Computes effective brand key in JS (matching `buildBrandKeySql` rules) for `row-detail` mirror lookup.
 */
function resolveBrandKeyJs(domain: string, name: string | null, brandCluster: string | null): string {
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
    GENERIC_BRAND_NAMES.includes(nmLower) ||
    (!nm.includes(" ") && nm.includes(".") && /^[a-z0-9.-]+$/.test(nmLower))
  ) {
    return `d:${domain}`;
  }
  return `b:${nmLower}`;
}

export interface MarqueeDbRow {
  domain: string;
  name: string;
  score: number;
  grade: string;
  verif_level: string;
  uptime_30d: number | null;
  median_ms: number | null;
  topup_price: number | null;
  has_free: number;
  model_count: number;
  brand_cluster?: string | null;
  monthly_cny: number | null;
  savings_pct: number | null;
  input_cny: number | null;
  output_cny: number | null;
}

export interface RecentDealDbRow {
  station_domain: string;
  station_name: string;
  model_slug: string;
  model_name: string;
  old_in_cny: number | null;
  new_in_cny: number | null;
  pct_delta: number | null;
  occurred_at: string;
}

/**
 * Caps paid savings at 99%. Truth rule: a missing savings value is NEVER back-filled against the
 * ¥133 subscription plan (`_planCny` is kept only for call-site compatibility); savings are always
 * computed against the official API of the same model (`calcSavingsVsOfficialPct`).
 */
export function clampPaidSavingsPct(
  rawDbSavings: number | null,
  monthlyCny: number | null,
  _planCny?: number,
): number | null {
  const rawSav = rawDbSavings ?? null;
  return rawSav != null && monthlyCny != null && monthlyCny > 0 ? Math.min(99, rawSav) : rawSav;
}

/**
 * Deduplicates pre-ranked marquee candidates by governance-aware brand cluster,
 * returning at most 16 representative stations with paid savingsPct capped at 99.
 */
export function dedupeMarqueeStations(
  rows: MarqueeDbRow[],
  planCny: number,
  /** When provided (even `null`), savings are recomputed against this OFFICIAL API monthly estimate. */
  officialMonthlyCny?: number | null,
) {
  const seenBrands = new Set<string>();
  const out: Array<{
    domain: string;
    name: string;
    score: number;
    grade: string;
    verifLevel: string;
    uptime30d: number | null;
    medianMs: number | null;
    topupPrice: number | null;
    hasFree: boolean;
    modelCount: number;
    monthlyCny: number | null;
    savingsPct: number | null;
    inputCny: number | null;
    outputCny: number | null;
  }> = [];

  for (const r of rows) {
    const brandKey = resolveBrandKeyJs(r.domain, r.name, r.brand_cluster ?? null);
    if (seenBrands.has(brandKey)) continue;
    seenBrands.add(brandKey);
    out.push({
      domain: r.domain,
      name: r.name,
      score: r.score,
      grade: r.grade,
      verifLevel: r.verif_level,
      uptime30d: r.uptime_30d,
      medianMs: r.median_ms,
      topupPrice: r.topup_price,
      hasFree: r.has_free === 1,
      modelCount: r.model_count,
      monthlyCny: r.monthly_cny,
      savingsPct:
        officialMonthlyCny !== undefined
          ? calcSavingsVsOfficialPct(r.monthly_cny, officialMonthlyCny)
          : clampPaidSavingsPct(r.savings_pct, r.monthly_cny, planCny),
      inputCny: r.input_cny,
      outputCny: r.output_cny,
    });
    if (out.length >= 16) break;
  }
  return out;
}

/**
 * Deduplicates ordered price-drop records by `(station_domain, model_slug)` and returns at most 5 deals.
 */
export function dedupeRecentDeals(rows: RecentDealDbRow[]) {
  const seen = new Set<string>();
  const out: Array<{
    stationDomain: string;
    stationName: string;
    modelSlug: string;
    modelName: string;
    oldInCny: number | null;
    newInCny: number | null;
    pctDelta: number | null;
    occurredAt: string;
  }> = [];

  for (const r of rows) {
    if (
      r.old_in_cny == null ||
      r.new_in_cny == null ||
      r.pct_delta == null ||
      r.old_in_cny <= 0 ||
      r.new_in_cny <= 0 ||
      r.new_in_cny >= r.old_in_cny ||
      r.pct_delta >= -5
    ) {
      continue;
    }
    const key = `${r.station_domain}\0${r.model_slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      stationDomain: r.station_domain,
      stationName: r.station_name,
      modelSlug: r.model_slug,
      modelName: r.model_name,
      oldInCny: r.old_in_cny,
      newInCny: r.new_in_cny,
      pctDelta: r.pct_delta,
      occurredAt: r.occurred_at,
    });
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Builds ORDER BY clause for `/api/v1/market`.
 * Demotes `L2!` warning stations and unstable/D-grade stations below healthy peers in recommendation sorts,
 * and enforces NULLs-last ordering across all price, latency, uptime, topup, traffic, and model-count sorts.
 */
export function buildMarketOrderSql(sort: string, dir: "ASC" | "DESC", stAlias: string, qAlias: string): string {
  const warnRank = `CASE WHEN ${stAlias}.verif_level = 'L2!' THEN 2 WHEN COALESCE(${stAlias}.uptime_30d, 100) < 85 OR ${stAlias}.stability_score < 60 OR ${stAlias}.grade = 'D' THEN 1 ELSE 0 END`;

  if (sort === "price" || sort === "cheapest") {
    const priceExpr = `COALESCE(${qAlias}.monthly_cny, ${qAlias}.call_cny)`;
    return `CASE WHEN ${priceExpr} IS NULL THEN 1 ELSE 0 END ASC, CASE WHEN ${qAlias}.monthly_cny IS NOT NULL THEN 0 ELSE 1 END ASC, ${priceExpr} ${dir}, ${warnRank} ASC, ${stAlias}.score DESC, ${stAlias}.domain ASC`;
  }
  if (sort === "input") {
    return `CASE WHEN ${qAlias}.input_cny IS NULL THEN 1 ELSE 0 END ASC, ${qAlias}.input_cny ${dir}, ${warnRank} ASC, ${stAlias}.score DESC, ${stAlias}.domain ASC`;
  }
  if (sort === "output") {
    return `CASE WHEN ${qAlias}.output_cny IS NULL THEN 1 ELSE 0 END ASC, ${qAlias}.output_cny ${dir}, ${warnRank} ASC, ${stAlias}.score DESC, ${stAlias}.domain ASC`;
  }
  if (sort === "cache") {
    return `CASE WHEN ${qAlias}.cache_cny IS NULL THEN 1 ELSE 0 END ASC, ${qAlias}.cache_cny ${dir}, ${warnRank} ASC, ${stAlias}.score DESC, ${stAlias}.domain ASC`;
  }
  if (sort === "topup") {
    return `CASE WHEN ${stAlias}.topup_price IS NULL THEN 1 ELSE 0 END ASC, ${stAlias}.topup_price ${dir}, ${warnRank} ASC, ${stAlias}.score DESC, ${stAlias}.domain ASC`;
  }
  if (sort === "speed") {
    const speedExpr = `COALESCE(${stAlias}.verif_ttft_ms, ${stAlias}.median_ms)`;
    return `CASE WHEN ${speedExpr} IS NULL THEN 1 ELSE 0 END ASC, ${speedExpr} ${dir}, ${warnRank} ASC, ${stAlias}.score DESC, ${stAlias}.domain ASC`;
  }
  if (sort === "uptime" || sort === "hb") {
    return `CASE WHEN ${stAlias}.uptime_30d IS NULL THEN 1 ELSE 0 END ASC, ${stAlias}.uptime_30d ${dir}, CASE WHEN ${stAlias}.median_ms IS NULL THEN 1 ELSE 0 END ASC, ${stAlias}.median_ms ASC, ${warnRank} ASC, ${stAlias}.domain ASC`;
  }
  if (sort === "models") {
    return `${stAlias}.model_count ${dir}, ${warnRank} ASC, ${stAlias}.score DESC, ${stAlias}.domain ASC`;
  }
  if (sort === "value") {
    return `${warnRank} ASC, (${stAlias}.score * 0.72 + MAX(0, (1.2 - MIN(2.0, MAX(0.08, COALESCE(${qAlias}.monthly_cny, 133.0) / 133.0))) * 32) - ${stAlias}.has_caveat_groups * 4) ${dir}, ${stAlias}.score DESC, ${stAlias}.domain ASC`;
  }
  if (sort === "traffic") {
    return `CASE WHEN ${stAlias}.traffic_rank IS NULL THEN 1 ELSE 0 END ASC, ${stAlias}.traffic_rank ${dir}, ${warnRank} ASC, ${stAlias}.score DESC, ${stAlias}.domain ASC`;
  }
  // Default / "score" / "recommend"
  return `${warnRank} ASC, ${stAlias}.score ${dir}, COALESCE(${stAlias}.traffic_rank, 99999999) ASC, ${stAlias}.domain ASC`;
}

const MARKET_LOWER_BETTER = new Set(["price", "cheapest", "input", "output", "cache", "topup", "speed", "traffic"]);

function isHardRedFlagTrustLayer(tl: MarketRowTrustLayer | null | undefined): boolean {
  return Boolean(tl && (tl.antiDowngradeStatus === "fail" || tl.billingStatus === "fail"));
}

export const marketRoutes = new Hono<{ Bindings: Env }>();

function withOpenAuthGate<T extends Record<string, unknown>>(
  payload: T,
  authed: boolean,
  pageSize: number,
): T {
  if (authed) return payload;
  const pag = (payload.pagination || {}) as { total?: number };
  return {
    ...payload,
    authGate: {
      required: false,
      previewLimit: pageSize,
      totalAvailable: Number(pag.total ?? 0),
    },
  };
}

marketRoutes.get("/market", async (c) => {
  const authed = await isAuthenticatedUser(c);
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const page = Math.max(1, Number(c.req.query("page") || 1) || 1);
  const rawPageSize = Number(c.req.query("pageSize") || 20) || 20;

  if (!authed && page > ANON_MAX_BROWSE_PAGE) {
    return authRequiredJson(c, "免费登录后可翻看更多页码与全库明细");
  }

  const maxPageSize = authed ? 50 : 20;
  const pageSize = Math.min(maxPageSize, Math.max(10, rawPageSize));
  const shieldCtx = await resolveShieldContext(c);

  return cachedOrDirectJson(c, false, 60, 300, async () => {
    const snapResult = await queryMarketFromSnapshot(c.env, c.req.query(), page, pageSize, shieldCtx);
    if (snapResult) {
      return withOpenAuthGate(snapResult, authed, pageSize);
    }

    const db = c.env.DB;
    const planCny = Number(c.env.OFFICIAL_PLAN_CNY || OFFICIAL_PLAN_CNY) || OFFICIAL_PLAN_CNY;

    const flagshipsRes = await db
      .prepare(
        `SELECT slug, canonical, display_name, family, station_count,
                official_in_cny, official_out_cny, official_cache_cny, median_monthly_cny
         FROM models
         WHERE is_flagship = 1
         ORDER BY flagship_order ASC, station_count DESC
         LIMIT 8`,
      )
      .all<ModelDbRow>();
    const flagships = (flagshipsRes.results ?? []).map((m) => ({
      slug: m.slug,
      canonical: m.canonical,
      displayName: m.display_name,
      family: m.family,
      stationCount: m.station_count,
      officialInCny: m.official_in_cny,
      officialOutCny: m.official_out_cny,
      officialCacheCny: m.official_cache_cny,
      officialMonthlyCny: calcOfficialMonthlyCny(m.official_in_cny, m.official_out_cny, m.official_cache_cny),
      medianMonthlyCny: m.median_monthly_cny,
    }));

    const explicitModelQuery = (c.req.query("model") || "").trim();
    const requestedModel = explicitModelQuery || flagships[0]?.slug || "claude-sonnet-5-5";
    const modelRow =
      (await db
        .prepare(
          `SELECT slug, canonical, display_name, family, station_count,
                  official_in_cny, official_out_cny, official_cache_cny, median_monthly_cny
           FROM models
           WHERE slug = ? OR canonical = ? OR LOWER(slug) = LOWER(?) OR LOWER(canonical) = LOWER(?)
           LIMIT 1`,
        )
        .bind(requestedModel, requestedModel, requestedModel, requestedModel)
        .first<ModelDbRow>()) ?? (!explicitModelQuery ? flagshipsRes.results?.[0] : null);

    const activeModel = modelRow
      ? {
          slug: modelRow.slug,
          canonical: modelRow.canonical,
          displayName: modelRow.display_name,
          family: modelRow.family,
          stationCount: modelRow.station_count,
          officialInCny: modelRow.official_in_cny,
          officialOutCny: modelRow.official_out_cny,
          officialCacheCny: modelRow.official_cache_cny,
          officialMonthlyCny: calcOfficialMonthlyCny(
            modelRow.official_in_cny,
            modelRow.official_out_cny,
            modelRow.official_cache_cny,
          ),
          medianMonthlyCny: modelRow.median_monthly_cny,
        }
      : {
          slug: requestedModel,
          canonical: requestedModel,
          displayName: requestedModel,
          family: "other",
          stationCount: 0,
          officialInCny: null,
          officialOutCny: null,
          officialCacheCny: null,
          officialMonthlyCny: null,
          medianMonthlyCny: null,
        };

    const rawSort = (c.req.query("sort") || "score").trim().toLowerCase();
    const sort = rawSort === "cheapest" ? "price" : rawSort;
    const rawDir = (c.req.query("dir") || "").trim().toLowerCase();
    const dir: "ASC" | "DESC" =
      rawDir === "asc" ? "ASC" : rawDir === "desc" ? "DESC" : MARKET_LOWER_BETTER.has(sort) ? "ASC" : "DESC";

    const sceneApplied = normalizeMarketScene(c.req.query("scene"));
    const activeTier = normalizeCurationTierParam(c.req.query("tier"));
    const vetoFilters = parseVetoFilters(c.req.query());
    const channelFilters = parseChannelFilters(c.req.query());
    const minUptime = parseOptNum(c.req.query("minUptime"));
    const requiresInvoice = c.req.query("requiresInvoice") === "1" || c.req.query("requiresInvoice") === "true";
    const onlyPartner = c.req.query("onlyPartner") === "1" || c.req.query("onlyPartner") === "true";

    const budget = c.req.query("budget") || "";
    const rawLane = (c.req.query("lane") || "standard").trim().toLowerCase();
    const lane = rawLane === "all" || rawLane === "caveat" || rawLane === "welfare" ? rawLane : "standard";
    const rawKind = (c.req.query("kind") || "token").trim().toLowerCase();
    const kind = rawKind === "call" || rawKind === "all" ? rawKind : "token";

    const minPrice = parseOptNum(c.req.query("minPrice"));
    const maxPrice = parseOptNum(c.req.query("maxPrice"));
    const maxInput = parseOptNum(c.req.query("maxInput"));
    const maxOutput = parseOptNum(c.req.query("maxOutput"));
    const maxCache = parseOptNum(c.req.query("maxCache"));
    const maxTopup = parseOptNum(c.req.query("maxTopup"));

    const onlyVerified = c.req.query("onlyVerified") === "1";
    const onlyFree = c.req.query("onlyFree") === "1";
    const onlyWeb = c.req.query("onlyWeb") === "1";
    const onlyClean = c.req.query("onlyClean") === "1";
    const onlyCache = c.req.query("onlyCache") === "1";
    const onlyClaudeCode = c.req.query("onlyClaudeCode") === "1";
    const onlyCapVerifiedRaw = (c.req.query("onlyCapVerified") || "").trim().toLowerCase();
    const onlyCapVerified = onlyCapVerifiedRaw === "1" || onlyCapVerifiedRaw === "true";
    const onlyAntiDowngrade = c.req.query("onlyAntiDowngrade") === "1";
    const onlyLiveProbed = c.req.query("onlyLiveProbed") === "1";
    const hideTrapGroups = c.req.query("hideTrapGroups") === "1";
    const dedup = c.req.query("dedup") !== "0";

    const offset = (page - 1) * pageSize;

    const where: string[] = [
      "s.status = 'active'",
      "s.is_flagged = 0",
      "q.model_slug = ?",
      "q.is_anomaly = 0",
    ];
    const params: unknown[] = [activeModel.slug];

    if (onlyClean) {
      where.push("q.lane = 'standard'", "s.has_caveat_groups = 0");
    } else if (lane !== "all") {
      where.push("q.lane = ?");
      params.push(lane);
    }

    if (kind === "token") {
      where.push("q.kind = 'token'", "q.monthly_cny IS NOT NULL");
    } else if (kind === "call") {
      where.push("q.kind = 'call'", "q.call_cny IS NOT NULL");
    } else {
      where.push("((q.kind = 'token' AND q.monthly_cny IS NOT NULL) OR (q.kind = 'call' AND q.call_cny IS NOT NULL))");
    }

    if (onlyVerified) where.push("s.verif_level IN ('L2+', 'L4+')");
    if (onlyFree) where.push("s.has_free = 1");
    if (onlyWeb) where.push("s.has_web_chat = 1");
    if (onlyCache) where.push("q.cache_cny IS NOT NULL");
    if (onlyClaudeCode) where.push("s.has_anthropic = 1");

    if (minPrice !== null) {
      where.push("q.monthly_cny IS NOT NULL AND q.monthly_cny >= ?");
      params.push(minPrice);
    }
    if (maxPrice !== null) {
      where.push("q.monthly_cny IS NOT NULL AND q.monthly_cny <= ?");
      params.push(maxPrice);
    }
    if (maxInput !== null) {
      where.push("q.input_cny IS NOT NULL AND q.input_cny <= ?");
      params.push(maxInput);
    }
    if (maxOutput !== null) {
      where.push("q.output_cny IS NOT NULL AND q.output_cny <= ?");
      params.push(maxOutput);
    }
    if (maxCache !== null) {
      where.push("q.cache_cny IS NOT NULL AND q.cache_cny <= ?");
      params.push(maxCache);
    }
    // Note: maxTopup is filtered post-SQL after resolveCorrectedTopupScale so correctedTopupCny matches snapshot path.

    if (budget === "m10") where.push("q.monthly_cny <= 10");
    else if (budget === "m30") where.push("q.monthly_cny <= 30");
    else if (budget === "m60") where.push("q.monthly_cny <= 60");
    else if (budget === "d30") where.push("q.savings_pct >= 70");
    else if (budget === "d50") where.push("q.savings_pct >= 50");
    if (q) {
      where.push("(LOWER(s.domain) LIKE ? OR LOWER(s.name) LIKE ?)");
      params.push(`%${q}%`, `%${q}%`);
    }

    const whereSql = where.join(" AND ");
    const brandKeyS = buildBrandKeySql("s", "g");
    const innerOrderSql = buildMarketOrderSql(sort, dir, "b", "b");
    const outerOrderSql = buildMarketOrderSql(sort, dir, "d", "d");

    const pickExpr =
      sort === "input"
        ? "COALESCE(q.input_cny, 999999999)"
        : sort === "output"
          ? "COALESCE(q.output_cny, 999999999)"
          : sort === "cache"
            ? "COALESCE(q.cache_cny, 999999999)"
            : "COALESCE(q.monthly_cny, q.call_cny, q.input_cny, 999999999)";

    // Fast SQLite bare-column MIN() per-station deduplication first, then window-rank
    // by governance-aware normalized brand so mirrors collapse cleanly without hiding counts/domains.
    const dedupSql = `
      SELECT
        s.domain, s.name, s.grade, s.score, s.verif_level, s.is_flagged,
        s.uptime_30d, s.median_ms, s.hb_strip, s.traffic_rank, s.domain_age_days,
        s.model_count, s.group_count, s.has_free, s.has_web_chat, s.has_caveat_groups,
        s.has_anthropic, s.topup_price, s.cache_coverage,
        s.verif_tps, s.verif_ttft_ms, s.verif_cache_rate, s.dims_compact, s.stability_score, s.fetched_at,
        q.model_slug, q.group_name, q.group_ratio, q.lane, q.kind,
        q.input_cny, q.output_cny, q.cache_cny, q.call_cny, q.monthly_cny, q.savings_pct, q.is_free,
        MIN(${pickExpr}) AS _pick_key,
        ${brandKeyS} AS _brand_key
      FROM quotes q
      JOIN stations s ON s.domain = q.station_domain
      LEFT JOIN station_governance g ON g.domain = s.domain
      WHERE ${whereSql}
      GROUP BY q.station_domain
    `;

    const kpiSubWhere: string[] = ["model_slug = ?", "is_anomaly = 0"];
    const kpiParams: unknown[] = [activeModel.slug];
    if (lane !== "all") {
      kpiSubWhere.push("lane = ?");
      kpiParams.push(lane);
    }
    if (kind === "token") {
      kpiSubWhere.push("kind = 'token'", "monthly_cny IS NOT NULL");
    } else if (kind === "call") {
      kpiSubWhere.push("kind = 'call'", "call_cny IS NOT NULL");
    } else {
      kpiSubWhere.push("((kind = 'token' AND monthly_cny IS NOT NULL) OR (kind = 'call' AND call_cny IS NOT NULL))");
    }

    const safePlan = Number.isFinite(planCny) && planCny > 0 ? planCny : OFFICIAL_PLAN_CNY;
    const countSelect = dedup ? `COUNT(DISTINCT ${brandKeyS})` : "COUNT(DISTINCT q.station_domain)";

    let globalShield: GlobalShieldSets = {
      domains: new Set<string>(),
      reasons: new Map<string, string>(),
      watch: new Set<string>(),
    };
    if (shieldCtx.active) {
      globalShield = await getGlobalShieldedDomains(c.env, shieldCtx.policy);
    }

    const floor = shieldCtx.active ? computeModelFloor(shieldCtx.policy, activeModel.medianMonthlyCny) : null;

    const mainRowsQuery = db
      .prepare(
        `WITH base AS (${dedupSql}),
         cluster_stats AS (
           SELECT
             _brand_key,
             COUNT(*) AS mirror_count,
             GROUP_CONCAT(domain, ',') AS all_domains
           FROM base
           GROUP BY _brand_key
         ),
         ranked AS (
           SELECT
             b.*,
             cs.mirror_count,
             cs.all_domains,
             ROW_NUMBER() OVER (PARTITION BY b._brand_key ORDER BY ${innerOrderSql}) AS _brand_rn
           FROM base b
           JOIN cluster_stats cs ON cs._brand_key = b._brand_key
         )
         SELECT
           d.domain, d.name, d.grade, d.score, d.verif_level, d.is_flagged,
           d.uptime_30d, d.median_ms, d.hb_strip, d.traffic_rank, d.domain_age_days,
           d.model_count, d.group_count, d.has_free, d.has_web_chat, d.has_caveat_groups,
           d.has_anthropic, d.topup_price, d.cache_coverage,
           d.verif_tps, d.verif_ttft_ms, d.verif_cache_rate, d.dims_compact, d.stability_score, d.fetched_at,
           d.model_slug, d.group_name, d.group_ratio, d.lane, d.kind,
           d.input_cny, d.output_cny, d.cache_cny, d.call_cny, d.monthly_cny, d.savings_pct, d.is_free,
           d.mirror_count, d.all_domains,
           COALESCE(rv.cnt, 0) AS review_count,
           rv.avg_rating AS review_avg
         FROM ranked d
         LEFT JOIN (
           SELECT station_domain, COUNT(*) AS cnt, AVG(rating) AS avg_rating
           FROM reviews GROUP BY station_domain
         ) rv ON rv.station_domain = d.domain
         ${dedup ? "WHERE d._brand_rn = 1" : ""}
         ORDER BY ${outerOrderSql}
         LIMIT 2000`,
      )
      .bind(...params)
      .all<MarketJoinRow>();

    const [
      countRow,
      rowsRes,
      kpiRow,
      topTrRow,
      famRes,
      corpusRow,
      metaRow,
      marqueeRes,
      dealsRes,
      partnerMap,
      evidenceStations,
      evidenceModel,
      verifsRes,
      dossierExtraMap,
      stationsSnap,
      trustMap,
    ] = await Promise.all([
      db
        .prepare(
          `SELECT ${countSelect} AS cnt
           FROM quotes q
           JOIN stations s ON s.domain = q.station_domain
           LEFT JOIN station_governance g ON g.domain = s.domain
           WHERE ${whereSql}`,
        )
        .bind(...params)
        .first<{ cnt: number }>(),
      mainRowsQuery,
      db
        .prepare(
          `SELECT
             COUNT(*) AS total_matched,
             SUM(CASE WHEN s.verif_level IN ('L2+', 'L4+') THEN 1 ELSE 0 END) AS verified_cnt,
             SUM(CASE WHEN s.has_free = 1 THEN 1 ELSE 0 END) AS free_cnt
           FROM (
             SELECT DISTINCT station_domain
             FROM quotes
             WHERE ${kpiSubWhere.join(" AND ")}
           ) q
           JOIN stations s ON s.domain = q.station_domain
           WHERE s.status = 'active' AND s.is_flagged = 0`,
        )
        .bind(...kpiParams)
        .first<{ total_matched: number; verified_cnt: number; free_cnt: number }>(),
      db
        .prepare(
          `SELECT s.domain, s.name, s.traffic_rank
           FROM stations s
           WHERE s.status = 'active' AND s.is_flagged = 0 AND s.traffic_rank IS NOT NULL
             AND EXISTS (
               SELECT 1 FROM quotes q
               WHERE q.station_domain = s.domain AND q.model_slug = ? AND q.lane = 'standard' AND q.is_anomaly = 0
             )
           ORDER BY s.traffic_rank ASC LIMIT 1`,
        )
        .bind(activeModel.slug)
        .first<{ domain?: string; name: string; traffic_rank: number }>(),
      db
        .prepare(`SELECT family, COUNT(*) AS cnt FROM models WHERE station_count > 0 GROUP BY family ORDER BY cnt DESC`)
        .all<{ family: string; cnt: number }>(),
      db
        .prepare(
          `SELECT
             COUNT(*) AS total_indexed,
             SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 THEN 1 ELSE 0 END) AS active_gateways,
             SUM(CASE WHEN status = 'active' AND is_flagged = 0 AND (model_count > 0 OR claude_mon IS NOT NULL OR gpt_mon IS NOT NULL OR ds_mon IS NOT NULL) THEN 1 ELSE 0 END) AS priced_stations,
             SUM(CASE WHEN status IN ('active', 'gateway') AND is_flagged = 0 AND verif_level IN ('L2+', 'L4+') THEN 1 ELSE 0 END) AS verified_stations,
             SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_stations
           FROM stations`,
        )
        .first<{
          total_indexed: number;
          active_gateways: number;
          priced_stations: number;
          verified_stations: number;
          flagged_stations: number;
        }>(),
      db.prepare(`SELECT value FROM meta WHERE key = 'last_ingest_at'`).first<{ value: string }>(),
      db
        .prepare(
          `SELECT
             s.domain, s.name, s.score, s.grade, s.verif_level,
             s.uptime_30d, s.median_ms, s.topup_price, s.has_free, s.model_count,
             g.brand_cluster,
             q.monthly_cny, q.savings_pct, q.input_cny, q.output_cny,
             MIN(COALESCE(q.monthly_cny, 999999999)) AS _pick_key
           FROM quotes q
           JOIN stations s ON s.domain = q.station_domain
           LEFT JOIN station_governance g ON g.domain = s.domain
           WHERE s.status = 'active'
             AND s.is_flagged = 0
             AND s.verif_level != 'L2!'
             AND q.model_slug = ?
             AND q.lane = 'standard'
             AND q.kind = 'token'
             AND q.is_anomaly = 0
             AND q.monthly_cny IS NOT NULL
           GROUP BY q.station_domain
           ORDER BY
             CASE WHEN COALESCE(s.uptime_30d, 100) < 90 OR s.stability_score < 60 OR s.grade = 'D' OR s.score < 58 THEN 1 ELSE 0 END ASC,
             CASE WHEN s.traffic_rank IS NOT NULL AND s.traffic_rank > 0 AND s.traffic_rank <= 500000 THEN 0 ELSE 1 END ASC,
             (
               CASE
                 WHEN s.traffic_rank IS NOT NULL AND s.traffic_rank > 0 AND s.traffic_rank <= 10000 THEN 34
                 WHEN s.traffic_rank IS NOT NULL AND s.traffic_rank > 0 AND s.traffic_rank <= 50000 THEN 26
                 WHEN s.traffic_rank IS NOT NULL AND s.traffic_rank > 0 AND s.traffic_rank <= 150000 THEN 18
                 WHEN s.traffic_rank IS NOT NULL AND s.traffic_rank > 0 AND s.traffic_rank <= 500000 THEN 12
                 WHEN s.traffic_rank IS NOT NULL AND s.traffic_rank > 0 AND s.traffic_rank <= 2000000 THEN 6
                 ELSE 0
               END
               + CASE WHEN s.model_count >= 300 THEN 10 WHEN s.model_count >= 150 THEN 7 WHEN s.model_count >= 80 THEN 4 WHEN s.model_count >= 30 THEN 1 ELSE -4 END
               + CASE WHEN COALESCE(s.domain_age_days, 0) >= 730 THEN 6 WHEN COALESCE(s.domain_age_days, 0) >= 365 THEN 3 ELSE 0 END
               + s.score * 0.45
               + CASE WHEN s.verif_level = 'L4+' THEN 10 WHEN s.verif_level = 'L2+' THEN 6 ELSE 0 END
               + CASE WHEN s.uptime_30d >= 99 THEN 4 WHEN s.uptime_30d >= 95 THEN 2 WHEN s.uptime_30d IS NULL THEN -3 ELSE 0 END
               + CASE WHEN LOWER(TRIM(COALESCE(s.name, ''))) = LOWER(s.domain) OR LOWER(COALESCE(s.name, '')) LIKE 'api.%' THEN -14 ELSE 0 END
               + MAX(0, (1.2 - MIN(2.0, MAX(0.05, _pick_key / ?))) * 4)
               - s.has_caveat_groups * 2
             ) DESC,
             s.model_count DESC,
             s.score DESC,
             COALESCE(s.traffic_rank, 99999999) ASC,
             s.domain ASC
           LIMIT 160`,
        )
        .bind(activeModel.slug, safePlan)
        .all<MarqueeDbRow>(),
      db
        .prepare(
          `SELECT station_domain, station_name, model_slug, model_name,
                  old_in_cny, new_in_cny, pct_delta, occurred_at
           FROM price_changes
           WHERE change_type = 'down'
             AND old_in_cny > 0
             AND new_in_cny > 0
             AND new_in_cny < old_in_cny
             AND pct_delta < -5
           ORDER BY occurred_at DESC
           LIMIT 120`,
        )
        .all<RecentDealDbRow>(),
      loadPartnerRegistry(c.env),
      loadEvidenceStations(c.env),
      loadEvidenceModel(c.env, activeModel.slug || ""),
      db
        .prepare(
          `SELECT station_domain, model_slug, tier, verdict, uptime_24h, ttft_ms, tps, source_name, summary, proof_url, verified_at
           FROM verifications
           WHERE LOWER(model_slug) IN (?, ?)
           ORDER BY verified_at DESC
           LIMIT 2000`,
        )
        .bind(
          (activeModel.slug || "").toLowerCase(),
          (activeModel.canonical || activeModel.slug || "").toLowerCase(),
        )
        .all<{
          station_domain: string;
          model_slug: string;
          tier: string | null;
          verdict: string;
          uptime_24h: number | null;
          ttft_ms: number | null;
          tps: number | null;
          source_name: string | null;
          summary?: string | null;
          proof_url?: string | null;
          verified_at: string | null;
        }>()
        .catch(() => ({ results: [] })),
      loadStationDossierExtraSnapshot(c.env),
      loadStationsSnapshot(c.env),
      loadMarketTrustMap(c.env).catch(() => new Map<string, EnterpriseDeliveryRecord>()),
    ]);

    const verifsByDomain = new Map<string, CurationVerifRecord[]>();
    const verifReportsByDomain = new Map<string, VerifReportItem[]>();
    for (const v of verifsRes.results ?? []) {
      const dLow = (v.station_domain || "").trim().toLowerCase();
      if (!dLow) continue;
      const rec: CurationVerifRecord = {
        modelSlug: v.model_slug,
        tier: v.tier,
        verdict: v.verdict,
        uptime24h: v.uptime_24h,
        ttftMs: v.ttft_ms,
        tps: v.tps,
        sourceName: v.source_name,
        verifiedAt: v.verified_at,
      };
      const list = verifsByDomain.get(dLow);
      if (list) list.push(rec);
      else verifsByDomain.set(dLow, [rec]);

      const repList = verifReportsByDomain.get(dLow);
      if (!repList || repList.length < 3) {
        const rep: VerifReportItem = {
          tier: v.tier ?? null,
          verdict: v.verdict || "unknown",
          modelSlug: v.model_slug ?? null,
          uptime24h: v.uptime_24h ?? null,
          ttftMs: v.ttft_ms ?? null,
          tps: v.tps ?? null,
          sourceName: v.source_name ?? null,
          summary: v.summary ?? null,
          sourceUrl: v.proof_url ?? null,
          verifiedAt: v.verified_at ?? null,
        };
        if (repList) repList.push(rep);
        else verifReportsByDomain.set(dLow, [rep]);
      }
    }

    let shieldedCount = 0;
    const watchDomains = new Set<string>();
    const maskedPreviewRows: Array<{ label: string; grade: string; priceBand: string; reason: string }> = [];
    let keptRows: MarketJoinRow[];

    if (shieldCtx.active && floor) {
      keptRows = [];
      for (const r of rowsRes.results ?? []) {
        const dLow = r.domain.trim().toLowerCase();
        const verdict = evaluateQuoteShield(shieldCtx.policy, dLow, r.monthly_cny, r.is_free === 1, floor, r.call_cny);
        const isGloballyShielded = isDomainInShieldSet(dLow, shieldCtx.policy, globalShield);
        if (verdict.shielded || isGloballyShielded) {
          shieldedCount++;
          if (
            shieldCtx.policy.mode === "masked_rows" &&
            maskedPreviewRows.length < 3 &&
            (r.monthly_cny != null || r.call_cny != null)
          ) {
            const reasonCode = verdict.reason ?? globalShield.reasons.get(dLow) ?? "below_market_floor";
            maskedPreviewRows.push({
              label: `受保护低价渠道 #${maskedPreviewRows.length + 1}`,
              grade: r.grade,
              priceBand:
                r.monthly_cny != null
                  ? r.monthly_cny < 1
                    ? "< ¥1/月"
                    : "低于市场稳定基准"
                  : "< ¥0.05/次",
              reason:
                reasonCode === "blacklist"
                  ? "敏感渠道保护"
                  : "显著低于市场均价",
            });
          }
          continue;
        }
        if (verdict.watch || isDomainInWatchSet(dLow, shieldCtx.policy, globalShield)) {
          watchDomains.add(dLow);
        }
        keptRows.push(r);
      }
    } else {
      keptRows = rowsRes.results ?? [];
    }

    const medMon = activeModel.medianMonthlyCny;
    const officialMonthlyCny = activeModel.officialMonthlyCny;
    interface EnrichedD1Row {
      r: MarketJoinRow;
      priceZone: PriceZone;
      valueScore: number;
      /** Gate-3 grade of the rate behind this quote (L-D rows are isolated from `sort=value`). */
      rateGrade: EvidenceGrade;
      gov: StationGovernanceMeta;
      trustLayer: MarketRowTrustLayer | null;
      isTrapGroup: boolean;
    }

    const enrichedRows: EnrichedD1Row[] = [];
    for (const rawRow of keptRows) {
      const dLow = (rawRow.domain || "").trim().toLowerCase();
      const evSt = lookupEvidenceStation(evidenceStations, dLow);
      const evModForTrap = lookupEvidenceModel(evidenceModel, dLow);
      const { effectiveTopupPrice, scale: fxScale } = resolveCorrectedTopupScale(rawRow.topup_price, evSt);
      if (maxTopup !== null && (effectiveTopupPrice == null || effectiveTopupPrice > maxTopup)) {
        continue;
      }
      const scaled: MarketJoinRow =
        fxScale !== 1
          ? {
              ...rawRow,
              topup_price: effectiveTopupPrice,
              input_cny: scaleOptCny(rawRow.input_cny, fxScale, 4),
              output_cny: scaleOptCny(rawRow.output_cny, fxScale, 4),
              cache_cny: scaleOptCny(rawRow.cache_cny, fxScale, 4),
              call_cny: scaleOptCny(rawRow.call_cny, fxScale, 4),
              monthly_cny: scaleOptCny(rawRow.monthly_cny, fxScale, 2),
            }
          : {
              ...rawRow,
              topup_price: effectiveTopupPrice,
            };
      const rateEval = evaluateRateEvidence({
        ev: evSt,
        topupPrice: effectiveTopupPrice,
        fetchedAt: pickFreshestTimestamp(scaled.fetched_at, evSt?.fetchedAt),
      });
      const rowRateGrade = rateEval.rateGrade;
      const isFree = scaled.is_free === 1;
      const rKind = scaled.kind || "token";
      // Recompute missing-cache token monthly cost on the fly so stale DB rows with guessed 0.1x cache never disagree with PriceDisclosurePanel.
      let monthlyCny = scaled.monthly_cny;
      if (rKind === "token" && !isFree && scaled.input_cny != null && scaled.input_cny > 0 && scaled.cache_cny == null) {
        const recomputed = monthlyEstimateCny(scaled.input_cny, scaled.output_cny, null);
        if (recomputed != null) monthlyCny = Math.round(recomputed * 100) / 100;
      }
      // Savings baseline = official API for the same model/workload; L-D rates cannot claim savings.
      const r: MarketJoinRow = {
        ...scaled,
        monthly_cny: monthlyCny,
        savings_pct:
          rowRateGrade === "L-D" ? null : calcSavingsVsOfficialPct(monthlyCny, officialMonthlyCny),
      };
      // USD_FX_CONFLICT is priced at the WORST plausible rate for zone / score, and L-D unverified
      // rows are guarded from false extreme-low-risk labeling / scene exclusion.
      const { priceZone, monRisk, callRisk } = classifyGuardedPriceZone(r.monthly_cny, medMon, {
        isFree,
        kind: rKind,
        callCny: r.call_cny,
        rateGrade: rowRateGrade,
        rateFlag: evSt?.rateFlag ?? null,
        rateExtracted: evSt?.rateExtracted ?? null,
        topupPrice: r.topup_price,
      });
      const probe = evaluateModelProbeEvidence({
        modelSlug: activeModel.slug || r.model_slug || "",
        canonical: activeModel.canonical || activeModel.slug || r.model_slug || "",
        verifLevel: r.verif_level,
        verifications: lookupDomainVerifications(verifsByDomain, dLow),
      });
      const valueScore = computeValueScore({
        uptime30d: r.uptime_30d,
        hasModelProbedTtft: probe.hasModelProbedTtft,
        modelTtftMs: probe.modelProbedTtftMs,
        hasModelVerified: probe.hasModelVerified,
        uptimeSamples: countHeartbeatSamples(r.hb_strip),
        isRateUnverified: rowRateGrade === "L-D",
        monthlyCny: monRisk,
        medianMonthlyCny: medMon,
        callCny: callRisk,
        kind: rKind,
        isFree,
        verifLevel: r.verif_level,
        domainAgeDays: r.domain_age_days,
        score: r.score,
        isFlagged: r.is_flagged === 1,
        hasCaveatGroups: r.has_caveat_groups === 1,
        priceZone,
      });
      const gov = resolveStationGovernanceMeta(r.domain, partnerMap);
      const trustLayer = buildMarketRowTrustLayer(trustMap.get(dLow), dLow);
      const isTrapGroup = isWholesaleTrap(r.group_name, evModForTrap?.[0] ?? "");
      enrichedRows.push({ r, priceZone, valueScore, rateGrade: rowRateGrade, gov, trustLayer, isTrapGroup });
    }

    // Compute priceZoneCounts across deduped matched stations BEFORE applying scene filter
    const priceZoneCounts: PriceZoneCounts = {
      "extreme-low-risk": 0,
      "low-watch": 0,
      mainstream: 0,
      premium: 0,
      free: 0,
    };
    const modelCapVerifiedSeen = new Set<string>();
    const trustSummarySeen = new Set<string>();
    let liveProbedCount = 0;
    let antiDowngradePassCount = 0;
    let caughtRedFlagCount = 0;
    for (const item of enrichedRows) {
      priceZoneCounts[item.priceZone] += 1;
      const dLow = (item.r.domain || "").trim().toLowerCase();
      if (!modelCapVerifiedSeen.has(dLow)) {
        const cap = (dossierExtraMap[dLow] ?? dossierExtraMap[item.r.domain])?.capability;
        if (isCapVerifiedPass(cap)) modelCapVerifiedSeen.add(dLow);
      }
      if (!trustSummarySeen.has(dLow)) {
        trustSummarySeen.add(dLow);
        const tl = item.trustLayer;
        if (tl) {
          if (tl.tierLevel >= 2) liveProbedCount++;
          if (tl.antiDowngradeStatus === "pass") antiDowngradePassCount++;
          if (isHardRedFlagTrustLayer(tl)) caughtRedFlagCount++;
        }
      }
    }
    const trustSummary = { liveProbedCount, antiDowngradePassCount, caughtRedFlagCount };
    const globalProbeStats = computeGlobalProbeHighlights(stationsSnap, dossierExtraMap, shieldCtx, globalShield);

    const sceneFiltered = enrichedRows.filter(({ r, priceZone, gov, trustLayer, isTrapGroup }) => {
      if (minUptime !== null && minUptime > 0 && (r.uptime_30d == null || r.uptime_30d < minUptime)) {
        return false;
      }
      if (requiresInvoice && !gov.supportsInvoice) {
        return false;
      }
      if (onlyPartner && gov.partnerTier === "standard") {
        return false;
      }
      if (onlyCapVerified) {
        const dLow = (r.domain || "").trim().toLowerCase();
        const cap = (dossierExtraMap[dLow] ?? dossierExtraMap[r.domain])?.capability;
        if (!isCapVerifiedPass(cap)) return false;
      }
      if (onlyAntiDowngrade && trustLayer?.antiDowngradeStatus !== "pass") {
        return false;
      }
      if (onlyLiveProbed && (trustLayer?.tierLevel ?? 0) < 2) {
        return false;
      }
      if (hideTrapGroups && isTrapGroup) {
        return false;
      }
      return matchesMarketScene(sceneApplied, {
        uptime30d: r.uptime_30d,
        score: r.score,
        priceZone,
        isFlagged: r.is_flagged === 1,
        hasFree: r.has_free === 1,
        supportsInvoice: gov.supportsInvoice,
      });
    });

    const curatedAll: Array<
      EnrichedD1Row & {
        curation: RowCurationResult;
        channelTags: ChannelTagId[];
        modelGroups: ModelGroupOffer[];
        dossier: StationDossier | null;
      }
    > = sceneFiltered.map((item) => {
      const dLow = (item.r.domain || "").trim().toLowerCase();
      const evSt = lookupEvidenceStation(evidenceStations, dLow);
      const evMod = lookupEvidenceModel(evidenceModel, dLow);
      const curation = evaluateRowCuration({
        modelSlug: activeModel.slug || item.r.model_slug || "",
        canonical: activeModel.canonical || activeModel.slug || item.r.model_slug || "",
        verifLevel: item.r.verif_level,
        verifications: lookupDomainVerifications(verifsByDomain, dLow),
        uptime30d: item.r.uptime_30d,
        medianMs: item.r.median_ms,
        hbStrip: item.r.hb_strip || "............",
        hasFree: item.r.has_free === 1,
        priceZone: item.priceZone,
        topupPrice: item.r.topup_price,
        minTopupCny: evSt?.minTopupCny ?? null,
        fetchedAt: pickFreshestTimestamp(item.r.fetched_at, evSt?.fetchedAt),
        rawModelName: evMod?.[0] ?? null,
        defaultGroupAvail: evMod?.[1] ?? null,
        protocols: evMod?.[2] ?? [],
        verifCacheRate: item.r.verif_cache_rate,
        evidenceStation: evSt,
      });
      const rowGroupDesc = findGroupDescInSummary(evSt?.groupSummary, item.r.group_name);
      const channelTags = resolveRowChannelTags({
        modelChannelMask: evMod?.[3] ?? 0,
        rowGroup: item.r.group_name,
        rowGroupDesc,
        rawModelName: evMod?.[0] ?? activeModel.canonical ?? item.r.model_slug,
        stationChannelMask: evSt?.channelMask ?? 0,
      });
      const modelGroups = evMod?.[4] ?? [];
      const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), item.r.domain);
      return { ...item, curation, channelTags, modelGroups, dossier };
    });

    const vetoFiltered = hasAnyVetoFilter(vetoFilters)
      ? curatedAll.filter((x) =>
          matchesVetoFilters(
            {
              passport: x.curation.passport,
              hasFree: x.r.has_free === 1,
              modelVerif: x.curation.modelVerif,
              dossier: x.dossier,
              uptime30d: x.r.uptime_30d,
              hbStrip: x.r.hb_strip,
            },
            vetoFilters,
          ),
        )
      : curatedAll;

    const channelTagCounts = countChannelTags(vetoFiltered.map((x) => x.channelTags));

    const channelFiltered = hasAnyChannelFilter(channelFilters)
      ? vetoFiltered.filter((x) => matchesChannelFilters(x.channelTags, x.dossier, channelFilters))
      : vetoFiltered;

    const curationSummary = buildCurationSummary(
      channelFiltered.map((x) => x.curation),
      activeTier,
    );

    const tierFiltered = channelFiltered.filter((x) =>
      matchesCurationTierFilter(x.curation.curationTier, activeTier),
    );

    // Replace legacy SQL value sort with domain-agnostic computeValueScore (Governance Redline #1)
    if (sort === "value") {
      const rowWarnRank = (r: MarketJoinRow) => {
        if (r.verif_level === "L2!") return 2;
        if ((r.uptime_30d ?? 100) < 85 || (r.stability_score ?? 100) < 60 || r.grade === "D") return 1;
        return 0;
      };
      tierFiltered.sort((a, b) => {
        const redDiff = (isHardRedFlagTrustLayer(a.trustLayer) ? 1 : 0) - (isHardRedFlagTrustLayer(b.trustLayer) ? 1 : 0);
        if (redDiff) return redDiff;
        // Truth rule: L-D (unknown / ambiguous / conflicting rate) rows always rank after valid quotes.
        const ldDiff = (a.rateGrade === "L-D" ? 1 : 0) - (b.rateGrade === "L-D" ? 1 : 0);
        if (ldDiff) return ldDiff;
        const wrDiff = rowWarnRank(a.r) - rowWarnRank(b.r);
        if (wrDiff) return wrDiff;
        if (a.valueScore !== b.valueScore) {
          return dir === "ASC" ? a.valueScore - b.valueScore : b.valueScore - a.valueScore;
        }
        return b.r.score - a.r.score || a.r.domain.localeCompare(b.r.domain);
      });
    } else if (sort === "recommend" || sort === "score") {
      tierFiltered.sort((a, b) => {
        const aRed = isHardRedFlagTrustLayer(a.trustLayer) ? 1 : 0;
        const bRed = isHardRedFlagTrustLayer(b.trustLayer) ? 1 : 0;
        return aRed - bRed;
      });
    } else if (
      (sort === "price" || sort === "input" || sort === "output" || sort === "cache") &&
      dir === "ASC"
    ) {
      // Push L-D rate rows (suspected default 7.3 / null rate / expired rate) after verified/claimed rows
      const pickPrice = (r: MarketJoinRow): number | null => {
        if (sort === "input") return r.input_cny;
        if (sort === "output") return r.output_cny;
        if (sort === "cache") return r.cache_cny;
        return r.monthly_cny ?? r.call_cny;
      };
      tierFiltered.sort((a, b) => {
        const aLd = a.curation.passport.rateGrade === "L-D" ? 1 : 0;
        const bLd = b.curation.passport.rateGrade === "L-D" ? 1 : 0;
        if (aLd !== bLd) return aLd - bLd;
        const ap = pickPrice(a.r);
        const bp = pickPrice(b.r);
        if ((ap == null) !== (bp == null)) return ap == null ? 1 : -1;
        if (sort === "price" && (a.r.monthly_cny != null) !== (b.r.monthly_cny != null)) {
          return a.r.monthly_cny != null ? -1 : 1;
        }
        if (ap != null && bp != null && ap !== bp) return ap - bp;
        return 0;
      });
    }

    const total =
      !shieldCtx.active &&
      sceneApplied === "all" &&
      activeTier === "all" &&
      !hasAnyVetoFilter(vetoFilters) &&
      !hasAnyChannelFilter(channelFilters) &&
      minUptime === null &&
      maxTopup === null &&
      !requiresInvoice &&
      !onlyCapVerified &&
      !onlyAntiDowngrade &&
      !onlyLiveProbed &&
      !hideTrapGroups &&
      (rowsRes.results ?? []).length >= 2000
        ? Math.max(tierFiltered.length, countRow?.cnt ?? 0)
        : tierFiltered.length;
    const pageSliceRows = tierFiltered.slice(offset, offset + pageSize);

    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const famMap = new Map((famRes.results ?? []).map((x) => [x.family, x.cnt]));
    const totalModels = (famRes.results ?? []).reduce((a, b) => a + b.cnt, 0);
    const families = ["all", "claude", "deepseek", "gpt", "gemini", "qwen", "grok", "glm", "minimax", "kimi"].map(
      (id) => ({
        id,
        label: FAMILY_LABELS[id] || id,
        count: id === "all" ? totalModels : famMap.get(id) ?? 0,
      }),
    );

    const rows = await Promise.all(
      pageSliceRows.map(async ({ r, priceZone, valueScore, gov, curation, channelTags, modelGroups, dossier, trustLayer, isTrapGroup }) => {
        const dims = (r.dims_compact || "50,50,50,50,50,50,50").split(",").map((x) => Number(x) || 50);
        const safeSav = clampPaidSavingsPct(r.savings_pct, r.monthly_cny, safePlan);
        const truth = buildRowTruthExtras(curation, {
          inputCny: r.input_cny,
          outputCny: r.output_cny,
          monthlyCny: r.monthly_cny,
          topupPrice: r.topup_price,
          officialMonthlyCny,
        });
        const [siteToken, maskedDomain] = [
          await encodeSiteToken(r.domain, c.env),
          maskDomain(r.domain),
        ];
        return {
          domain: maskedDomain,
          siteToken,
          domainMasked: maskedDomain,
          name: r.name,
          grade: r.grade,
          score: r.score,
          valueScore,
          verifLevel: r.verif_level,
          isFlagged: r.is_flagged === 1,
          isSelfOperated: gov.isSelfOperated,
          isAffiliatePartner: gov.isAffiliatePartner,
          partnerTier: gov.partnerTier,
          supportsInvoice: gov.supportsInvoice,
          supportsContract: gov.supportsContract,
          supportsSla: gov.supportsSla,
          lowPriceWatch: watchDomains.has((r.domain || "").trim().toLowerCase()),
          uptime30d: r.uptime_30d,
          medianMs: r.median_ms,
          hbStrip: r.hb_strip || "............",
          trafficRank: r.traffic_rank,
          domainAgeDays: r.domain_age_days,
          modelCount: r.model_count,
          groupCount: r.group_count,
          hasFree: r.has_free === 1,
          hasWebChat: r.has_web_chat === 1,
          hasCaveatGroups: r.has_caveat_groups === 1,
          hasAnthropic: r.has_anthropic === 1,
          topupPrice: r.topup_price,
          minTopupCny: curation.minTopupCny,
          trialBadge: curation.trialBadge,
          modelVerif: curation.modelVerif,
          verifReports: lookupDomainVerifications(verifReportsByDomain, r.domain),
          activity24h: curation.activity24h,
          ...truth,
          curationTier: curation.curationTier,
          curationReasons: curation.curationReasons,
          passport: sanitizePassportForPublic(curation.passport),
          channelTags,
          modelGroups,
          dossier,
          intelSignals: buildMarketIntelSignals(
            dossierExtraMap[(r.domain || "").trim().toLowerCase()] ?? dossierExtraMap[r.domain],
          ),
          ...(trustLayer ? { trustLayer } : {}),
          ...(isTrapGroup ? { isTrapGroup: true } : {}),
          cacheCoverage: r.cache_coverage,
          mirrorCount: dedup ? (r.mirror_count ?? 1) : 1,
          mirrorDomains: [] as string[],
          verifTps: r.verif_tps,
          verifTtftMs: r.verif_ttft_ms,
          verifCacheRate: r.verif_cache_rate,
          dims,
          reviewCount: r.review_count ?? 0,
          reviewAvg: r.review_avg != null ? Math.round(r.review_avg * 10) / 10 : null,
          quote: {
            modelSlug: r.model_slug,
            rawModelName: curation.rawModelName,
            rawModelAliasMismatch: curation.rawModelAliasMismatch,
            defaultGroupAvailable: curation.defaultGroupAvailable,
            protocols: curation.protocols,
            fetchedAt: curation.fetchedAt,
            groupName: r.group_name,
            groupRatio: r.group_ratio ?? 1,
            lane: r.lane,
            kind: r.kind || "token",
            priceZone,
            inputCny: r.input_cny,
            outputCny: r.output_cny,
            cacheCny: r.cache_cny,
            callCny: r.call_cny,
            monthlyCny: r.monthly_cny,
            savingsPct: safeSav,
            isFree: r.is_free === 1,
          },
        };
      }),
    );

    const filteredMarqueeRaw = (marqueeRes.results ?? []).filter((m) => {
      // Same unsafe-rate exclusion as the snapshot marquee: never headline USD conflicts / ambiguous 7.3 / unknown rates.
      const mFlag = lookupEvidenceStation(evidenceStations, m.domain)?.rateFlag;
      if (mFlag === "USD_FX_CONFLICT" || mFlag === "SUSPECTED_DEFAULT_73" || mFlag === "AMBIGUOUS_73" || mFlag === "NULL_RATE") {
        return false;
      }
      if (!shieldCtx.active || !floor) return true;
      const dLow = m.domain.trim().toLowerCase();
      if (isDomainInShieldSet(dLow, shieldCtx.policy, globalShield)) return false;
      const v = evaluateQuoteShield(shieldCtx.policy, dLow, m.monthly_cny, false, floor);
      return !v.shielded;
    });
    const filteredDealsRaw = (dealsRes.results ?? []).filter((d) => {
      if (!shieldCtx.active) return true;
      return !isDomainInShieldSet(d.station_domain, shieldCtx.policy, globalShield);
    });

    const [marqueeStations, recentDeals] = await Promise.all([
      Promise.all(
        dedupeMarqueeStations(filteredMarqueeRaw, safePlan, officialMonthlyCny).map(async (m) => ({
          ...m,
          siteToken: await encodeSiteToken(m.domain, c.env),
          domain: maskDomain(m.domain),
        })),
      ),
      Promise.all(
        dedupeRecentDeals(filteredDealsRaw).map(async (d) => ({
          ...d,
          siteToken: await encodeSiteToken(d.stationDomain, c.env),
          stationDomain: maskDomain(d.stationDomain),
        })),
      ),
    ]);

    let safeTopTrafficName = topTrRow?.name ?? null;
    let safeTopTrafficRank = topTrRow?.traffic_rank ?? null;
    if (shieldCtx.active && topTrRow?.domain && isDomainInShieldSet(topTrRow.domain, shieldCtx.policy, globalShield)) {
      let bestTop: { name: string; rank: number } | null = null;
      for (const r of keptRows) {
        if (r.traffic_rank != null && (!bestTop || r.traffic_rank < bestTop.rank)) {
          bestTop = { name: r.name, rank: r.traffic_rank };
        }
      }
      safeTopTrafficName = bestTop?.name ?? null;
      safeTopTrafficRank = bestTop?.rank ?? null;
    }

    const resultPayload = {
      ok: true as const,
      model: activeModel,
      flagships,
      families,
      kpis: {
        totalMatched: shieldCtx.active ? total : (kpiRow?.total_matched ?? total),
        medianMonthlyCny: medMon,
        medianSavingsPct: calcSavingsVsOfficialPct(medMon, officialMonthlyCny),
        topTrafficName: safeTopTrafficName,
        topTrafficRank: safeTopTrafficRank,
        verifiedCount: shieldCtx.active
          ? keptRows.filter((r) => r.verif_level === "L2+" || r.verif_level === "L4+").length
          : (kpiRow?.verified_cnt ?? 0),
        freeCount: shieldCtx.active
          ? keptRows.filter((r) => r.has_free === 1).length
          : (kpiRow?.free_cnt ?? 0),
        flaggedCount: corpusRow?.flagged_stations ?? 0,
      },
      corpus: {
        totalIndexed: corpusRow?.total_indexed ?? 0,
        activeGateways: corpusRow?.active_gateways ?? 0,
        pricedStations: corpusRow?.priced_stations ?? 0,
        totalModels,
        verifiedStations: corpusRow?.verified_stations ?? 0,
        flaggedStations: corpusRow?.flagged_stations ?? 0,
      },
      pagination: { page, pageSize, total, totalPages },
      rows,
      marqueeStations,
      recentDeals,
      updatedAt: metaRow?.value ?? null,
      curationSummary,
      sceneApplied,
      priceZoneCounts,
      channelTagCounts,
      probeHighlights: {
        modelCapVerified: modelCapVerifiedSeen.size,
        ...globalProbeStats,
      },
      trustSummary,
      priceShield: buildPublicShieldMeta(shieldCtx, {
        shieldedCount,
        lowPriceWatchCount: watchDomains.size,
        floorBasis: floor?.basis ?? "none",
        effectiveFloorCny: floor && floor.effectiveFloorCny > 0 ? floor.effectiveFloorCny : null,
      }),
      ...(shieldCtx.active && shieldCtx.policy.mode === "masked_rows" && maskedPreviewRows.length > 0
        ? { maskedPreviewRows }
        : {}),
    };
    return withOpenAuthGate(resultPayload, authed, pageSize);
  });
});

interface RowDetailStationDb {
  domain: string;
  name: string;
  score: number;
  uptime_30d: number | null;
  median_ms: number | null;
  topup_price: number | null;
  off_pct: number | null;
  has_anthropic: number;
  cache_coverage: number | null;
  verif_cache_rate: number | null;
  fetched_at: string | null;
  topup_note: string | null;
  groups_json: string | null;
  brand_cluster: string | null;
}

marketRoutes.get("/market/row-detail", async (c) => {
  const rawTarget = (c.req.query("token") || c.req.query("domain") || "").trim();
  const domain = await resolveDomainParam(rawTarget, c.env);
  const rawModel = (c.req.query("model") || "").trim();
  if (!domain || !rawModel) {
    return c.json({ ok: false, error: "missing_domain_or_model" }, 400);
  }

  const shieldCtx = await resolveShieldContext(c);
  if (shieldCtx.active) {
    const verdict = await isDomainGloballyShielded(c.env, shieldCtx.policy, domain);
    if (verdict.shielded) {
      return priceShieldedJson(c, shieldCtx.policy);
    }
  }

  const snapDetail = await queryMarketRowDetailFromSnapshot(c.env, domain, rawModel, shieldCtx);
  if (snapDetail) {
    return cachedOrDirectJson(c, false, 300, 3600, async () => snapDetail);
  }

  const db = c.env.DB;
  let st: RowDetailStationDb | null = null;
  try {
    st = await db
      .prepare(
        `SELECT s.domain, s.name, s.score, s.uptime_30d, s.median_ms, s.topup_price, s.off_pct,
                s.has_anthropic, s.cache_coverage, s.verif_cache_rate, s.fetched_at,
                d.topup_note, d.groups_json, g.brand_cluster
         FROM stations s
         LEFT JOIN station_details d ON d.domain = s.domain
         LEFT JOIN station_governance g ON g.domain = s.domain
         WHERE s.domain = ? LIMIT 1`,
      )
      .bind(domain)
      .first<RowDetailStationDb>();
  } catch (err) {
    if (isD1QuotaError(err)) {
      return c.json({ ok: false, error: "d1_quota_degraded", domain: maskDomain(domain) }, 503);
    }
    throw err;
  }

  if (!st) {
    return c.json({ ok: false, error: "station_not_found", domain: maskDomain(domain) }, 404);
  }

  return cachedOrDirectJson(c, false, 300, 3600, async () => {
    const planCny = Number(c.env.OFFICIAL_PLAN_CNY || OFFICIAL_PLAN_CNY) || OFFICIAL_PLAN_CNY;
    const modelRow = await db
      .prepare(
        `SELECT slug, official_in_cny, official_out_cny, official_cache_cny
         FROM models WHERE slug = ? OR canonical = ? LIMIT 1`,
      )
      .bind(rawModel, rawModel)
      .first<{
        slug: string;
        official_in_cny: number | null;
        official_out_cny: number | null;
        official_cache_cny: number | null;
      }>();

    const modelSlug = modelRow?.slug ?? rawModel.toLowerCase();
    const detailOfficialMonthly = modelRow
      ? calcOfficialMonthlyCny(modelRow.official_in_cny, modelRow.official_out_cny, modelRow.official_cache_cny)
      : null;
    const brandKey = resolveBrandKeyJs(st.domain, st.name, st.brand_cluster);
    const isClusteredBrand = brandKey.startsWith("b:");
    const brandKeySql = buildBrandKeySql("s", "g");

    const [quotesRes, historyRes, mirrorsRes, evidenceStations] = await Promise.all([
      db
        .prepare(
          `SELECT group_name, group_ratio, lane, kind, input_cny, output_cny, cache_cny,
                  call_cny, monthly_cny, savings_pct, is_free, is_anomaly
           FROM quotes
           WHERE station_domain = ? AND model_slug = ?
           ORDER BY is_anomaly ASC,
             CASE lane WHEN 'standard' THEN 0 WHEN 'caveat' THEN 1 WHEN 'welfare' THEN 2 ELSE 3 END ASC,
             COALESCE(monthly_cny, call_cny, input_cny, 999999) ASC`,
        )
        .bind(domain, modelSlug)
        .all<{
          group_name: string;
          group_ratio: number;
          lane: string;
          kind: string;
          input_cny: number | null;
          output_cny: number | null;
          cache_cny: number | null;
          call_cny: number | null;
          monthly_cny: number | null;
          savings_pct: number | null;
          is_free: number;
          is_anomaly: number;
        }>(),
      db
        .prepare(
          `SELECT day_utc AS day, input_cny AS price
           FROM station_price_history
           WHERE station_domain = ? AND model_slug = ?
           ORDER BY day_utc DESC
           LIMIT 14`,
        )
        .bind(domain, modelSlug)
        .all<{ day: string; price: number }>(),
      isClusteredBrand
        ? db
            .prepare(
              `SELECT s.domain, s.name, s.score, s.uptime_30d, s.median_ms,
                      (SELECT MIN(q.monthly_cny)
                       FROM quotes q
                       WHERE q.station_domain = s.domain AND q.model_slug = ? AND q.is_anomaly = 0 AND q.kind = 'token') AS monthly_cny
               FROM stations s
               LEFT JOIN station_governance g ON g.domain = s.domain
               WHERE s.status = 'active' AND s.is_flagged = 0 AND (${brandKeySql}) = ?
               ORDER BY CASE WHEN s.domain = ? THEN 0 ELSE 1 END ASC, s.score DESC, s.domain ASC
               LIMIT 20`,
            )
            .bind(modelSlug, brandKey, domain)
            .all<{
              domain: string;
              name: string;
              score: number;
              uptime_30d: number | null;
              median_ms: number | null;
              monthly_cny: number | null;
            }>()
        : Promise.resolve({ results: null }),
      loadEvidenceStations(c.env),
    ]);

    const parsedGroups = safeJsonParse<
      Array<{ name: string; ratio: number; selectable?: boolean; caveats?: string[]; desc?: string }>
    >(st.groups_json, []);
    const groupMetaMap = new Map(parsedGroups.map((g) => [String(g.name || "").trim().toLowerCase(), g]));
    const evSt = lookupEvidenceStation(evidenceStations, st.domain);
    const dossier = sanitizeDossierForPublic(buildStationDossier(evSt), st.domain);
    const { effectiveTopupPrice, scale: fxScale } = resolveCorrectedTopupScale(st.topup_price, evSt);
    const detailRateGrade = evaluateRateEvidence({
      ev: evSt,
      topupPrice: effectiveTopupPrice,
      fetchedAt: pickFreshestTimestamp(st.fetched_at, evSt?.fetchedAt),
    }).rateGrade;

    const quotes = (quotesRes.results ?? []).map((q) => {
      const isFree = q.is_free === 1;
      const rKind = q.kind || "token";
      const inCny = scaleOptCny(q.input_cny, fxScale, 4);
      const outCny = scaleOptCny(q.output_cny, fxScale, 4);
      const cacheCny = scaleOptCny(q.cache_cny, fxScale, 4);
      const callCny = scaleOptCny(q.call_cny, fxScale, 4);
      let mon = scaleOptCny(q.monthly_cny, fxScale, 2);
      if (rKind === "token" && !isFree && inCny != null && inCny > 0 && cacheCny == null) {
        const recomputed = monthlyEstimateCny(inCny, outCny, null);
        if (recomputed != null) mon = Math.round(recomputed * 100) / 100;
      }
      const safeSav =
        detailRateGrade === "L-D"
          ? null
          : clampPaidSavingsPct(calcSavingsVsOfficialPct(mon, detailOfficialMonthly), mon, planCny);
      const gm = groupMetaMap.get(String(q.group_name || "").trim().toLowerCase());
      const gDesc = gm?.desc || findGroupDescInSummary(evSt?.groupSummary, q.group_name);
      const caveatsStr = Array.isArray(gm?.caveats) ? gm.caveats.join(" ") : "";
      return {
        groupName: q.group_name,
        groupRatio: q.group_ratio ?? 1,
        lane: q.lane,
        kind: q.kind,
        inputCny: inCny,
        outputCny: outCny,
        cacheCny,
        callCny,
        monthlyCny: mon,
        savingsPct: safeSav,
        isFree,
        isAnomaly: q.is_anomaly === 1,
        channelTags: extractChannelTagsFromText([q.group_name, gDesc, caveatsStr, modelSlug].filter(Boolean).join(" ")),
      };
    });

    const minMon = quotes
      .filter((q) => !q.isAnomaly && q.monthlyCny != null)
      .reduce<number | null>((best, q) => (best == null || q.monthlyCny! < best ? q.monthlyCny! : best), null);

    const globalShieldRow = shieldCtx.active
      ? await getGlobalShieldedDomains(c.env, shieldCtx.policy)
      : { domains: new Set<string>(), reasons: new Map<string, string>() };

    const rawMirrors =
      mirrorsRes.results && mirrorsRes.results.length > 0
        ? mirrorsRes.results
            .filter(
              (m) =>
                !shieldCtx.active ||
                m.domain.toLowerCase() === st.domain.toLowerCase() ||
                !isDomainInShieldSet(m.domain, shieldCtx.policy, globalShieldRow),
            )
            .map((m) => ({
              domain: m.domain,
              name: m.name,
              score: m.score,
              uptime30d: m.uptime_30d,
              medianMs: m.median_ms,
              monthlyCny: m.monthly_cny,
            }))
        : [
            {
              domain: st.domain,
              name: st.name,
              score: st.score,
              uptime30d: st.uptime_30d,
              medianMs: st.median_ms,
              monthlyCny: minMon,
            },
          ];

    const [siteToken, mirrors] = await Promise.all([
      encodeSiteToken(st.domain, c.env),
      Promise.all(
        rawMirrors.map(async (m) => ({
          ...m,
          siteToken: await encodeSiteToken(m.domain, c.env),
          domain: maskDomain(m.domain),
        })),
      ),
    ]);
    const maskedDomain = maskDomain(st.domain);

    return {
      ok: true as const,
      domain: maskedDomain,
      siteToken,
      modelSlug,
      station: {
        domain: maskedDomain,
        siteToken,
        name: st.name,
        topupPrice: effectiveTopupPrice,
        topupNote: st.topup_note,
        offPct: st.off_pct,
        hasAnthropic: st.has_anthropic === 1,
        cacheCoverage: st.cache_coverage,
        verifCacheRate: st.verif_cache_rate,
        channelTags: dossier?.channelTags ?? [],
        dossier,
      },
      official: {
        inCny: modelRow?.official_in_cny ?? null,
        outCny: modelRow?.official_out_cny ?? null,
        cacheCny: modelRow?.official_cache_cny ?? null,
      },
      quotes,
      groups: parsedGroups,
      mirrors,
      priceHistory: [...(historyRes.results ?? [])].reverse(),
    };
  });
});
