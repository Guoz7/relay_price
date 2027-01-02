import type {
  AdminAnalyticsResponse,
  ChannelTagId,
  MarketResponse,
  MarketRow,
  ModelGroupOffer,
  ModelTrafficMetrics,
  PartnerTier,
  PipelineManifest,
  PriceShieldMeta,
  PriceZone,
  PriceZoneMeta,
  SevenGatePassport,
  SiteDetailResponse,
  StationDossier,
} from "@relay/shared";

import { trafficHeaders } from "./traffic";

const API_BASE = "/api/v1";

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code = "api_error") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

let sessionPingInflight: Promise<void> | null = null;

async function ensureEdgeSession(): Promise<void> {
  if (!sessionPingInflight) {
    sessionPingInflight = fetch(`${API_BASE}/session/ping`, {
      method: "GET",
      credentials: "same-origin",
      headers: { "X-RP-Client": "web-v2" },
    })
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        sessionPingInflight = null;
      });
  }
  return sessionPingInflight;
}

async function fetchJson<T>(url: string, init?: RequestInit, retried = false): Promise<T> {
  const headers = new Headers(init?.headers || undefined);
  if (!headers.has("X-RP-Client")) headers.set("X-RP-Client", "web-v2");
  const authToken = typeof localStorage !== "undefined" ? localStorage.getItem("rc_v2_auth_token") : null;
  if (authToken && !headers.has("Authorization") && !url.includes("/admin/")) {
    headers.set("X-RP-Auth", authToken);
  }
  const wantsUnfiltered =
    typeof sessionStorage !== "undefined" && sessionStorage.getItem("rc_v2_unfiltered") === "1";
  if (wantsUnfiltered && authToken && !url.includes("/admin/")) {
    headers.set("X-RP-Unfiltered", "1");
  }
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      credentials: "same-origin",
      headers,
    });
  } catch (networkErr) {
    if (!retried) {
      await new Promise((r) => setTimeout(r, 300));
      return fetchJson<T>(url, init, true);
    }
    const rawMsg = networkErr instanceof Error ? networkErr.message : String(networkErr || "");
    const friendly =
      /failed to fetch|load failed|networkerror|network request failed/i.test(rawMsg)
        ? "网络连接暂时中断（可能是代理通道重置或切换），请点击重试"
        : rawMsg || "网络请求失败，请稍后重试";
    throw new ApiError(friendly, 0, "network_error");
  }
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; error?: string; message?: string }) | null;
  if (
    !retried &&
    res.status === 403 &&
    data &&
    (data.error === "session_required" || data.error === "session_expired")
  ) {
    await ensureEdgeSession();
    return fetchJson<T>(url, init, true);
  }
  if (!res.ok || !data) {
    const code = (data && "error" in data && String(data.error)) || `http_${res.status}`;
    const msg =
      (data && "message" in data && data.message && String(data.message)) ||
      (data && "error" in data && String(data.error)) ||
      `请求失败 (${res.status})`;
    throw new ApiError(msg, res.status, code);
  }
  return data;
}

export type CurationTierFilter = "all" | "tier1" | "tier2" | "tier3";

export interface MarketQueryParams {
  model: string;
  sort: string;
  dir?: string;
  scene?: string;
  tier?: CurationTierFilter;
  minUptime?: number;
  requiresInvoice?: boolean;
  onlyPartner?: boolean;
  budget?: string;
  lane?: "standard" | "all" | "caveat" | "welfare";
  kind?: "token" | "call" | "all";
  minPrice?: string;
  maxPrice?: string;
  maxInput?: string;
  maxOutput?: string;
  maxCache?: string;
  maxTopup?: string;
  onlyVerified?: boolean;
  onlyFree?: boolean;
  onlyBonus?: boolean;
  onlyStable99?: boolean;
  onlyWeb?: boolean;
  onlyClean?: boolean;
  onlyCache?: boolean;
  onlyClaudeCode?: boolean;
  onlyVerifiedRate?: boolean;
  onlyHasSupport?: boolean;
  onlyLowTrial?: boolean;
  onlyModelVerified?: boolean;
  onlyCapVerified?: boolean;
  channel?: ChannelTagId[];
  excludeChannel?: ChannelTagId[];
  onlyCheckin?: boolean;
  onlyOauth?: boolean;
  dedup?: boolean;
  q?: string;
  page?: number;
  pageSize?: number;
}

/**
 * Model-level truth fields that `/api/v1/market` may attach to each row (top level, `curation` or `truth`).
 * Every field is optional so older snapshots keep rendering; an absent field means "not measured", never a default.
 */
export interface RowTruth {
  rateEvidence?: string | null;
  rateExpired?: boolean;
  /** Original-site list price in USD per million tokens (before any topup conversion). */
  rawUsdIn?: number | null;
  rawUsdOut?: number | null;
  /** Honest CNY interval [low, high] for rows whose topup rate is unverified (L-D). */
  cnyInRange?: [number, number] | null;
  cnyOutRange?: [number, number] | null;
  hasModelProbedTtft?: boolean;
  modelProbedTtftMs?: number | null;
  modelProbedTps?: number | null;
  modelProbeSource?: string | null;
  /** Station-level latency from an external prober (not model output speed). */
  externalStationLatencyMs?: number | null;
  externalProbeSource?: string | null;
  uptimeSamples?: number | null;
  /** 2.4 means "2.4 折 of the official API price". */
  officialDiscountFold?: number | null;
  siteReachableRecent?: boolean;
}

export interface MarketProbeHighlights {
  modelCapVerified: number;
  globalProbed: number;
  globalBillingPass: number;
  globalImagePx: number;
  globalPitfalls: number;
}

export interface TrustCapabilitySummary {
  probedAt?: string | null;
  model?: string | null;
  modelMatch?: boolean | null;
  toolCallOk?: boolean | null;
  promptCacheHit?: boolean | null;
  thinkingOk?: boolean | null;
  billingConsistent?: boolean | null;
  billingRatio?: number | null;
  errorStillCharged?: boolean | null;
  concurrencyOk?: boolean | null;
  rateLimited429?: boolean | null;
  context16kOk?: boolean | null;
  imageModel?: string | null;
  imageActualPx?: string | null;
  imageLatencyMs?: number | null;
  ttftMs?: number | null;
  tps?: number | null;
  source?: string | null;
}

export type MarketRowTruthed = MarketRow & RowTruth & { curation?: RowTruth; truth?: RowTruth; liveBench?: LiveBenchStationRecord | null };

export type MarketResponseTruthed = Omit<MarketResponse, "rows" | "model" | "corpus"> & {
  model: MarketResponse["model"] & { officialMonthlyCny?: number | null; traffic?: ModelTrafficMetrics | null };
  corpus?: NonNullable<MarketResponse["corpus"]> & { gatewayWithGroups?: number };
  rows: MarketRowTruthed[];
  probeHighlights?: MarketProbeHighlights | null;
};

const ROW_TRUTH_KEYS: readonly (keyof RowTruth)[] = [
  "rateEvidence",
  "rateExpired",
  "rawUsdIn",
  "rawUsdOut",
  "cnyInRange",
  "cnyOutRange",
  "hasModelProbedTtft",
  "modelProbedTtftMs",
  "modelProbedTps",
  "modelProbeSource",
  "externalStationLatencyMs",
  "externalProbeSource",
  "uptimeSamples",
  "officialDiscountFold",
  "siteReachableRecent",
];

/** Merges truth fields from `row.truth`, `row.curation` and the row itself (first defined value wins). */
export function readRowTruth(row: MarketRowTruthed): RowTruth {
  const sources = [row.truth, row.curation, row].filter(Boolean) as Array<Record<string, unknown>>;
  const out: Record<string, unknown> = {};
  for (const key of ROW_TRUTH_KEYS) {
    for (const src of sources) {
      if (src[key] !== undefined) {
        out[key] = src[key];
        break;
      }
    }
  }
  // The market snapshot already carries model-level verification (real requests against this model);
  // surface it as the probed TTFT/TPS when the dedicated truth fields are absent.
  const mv = row.modelVerif;
  if (out.hasModelProbedTtft === undefined && mv?.level === "model_verified" && mv.ttftMs != null && mv.ttftMs > 0) {
    out.hasModelProbedTtft = true;
    out.modelProbedTtftMs = mv.ttftMs;
    out.modelProbedTps = mv.tps;
    out.modelProbeSource = mv.sourceName;
  }
  return out as RowTruth;
}

export function fetchMarket(p: MarketQueryParams): Promise<MarketResponseTruthed> {
  const qs = new URLSearchParams();
  qs.set("model", p.model);
  qs.set("sort", p.sort);
  if (p.dir) qs.set("dir", p.dir);
  if (p.scene) qs.set("scene", p.scene);
  if (p.tier && p.tier !== "all") qs.set("tier", p.tier);
  if (p.minUptime != null && p.minUptime > 0) qs.set("minUptime", String(p.minUptime));
  if (p.requiresInvoice) qs.set("requiresInvoice", "1");
  if (p.onlyPartner) qs.set("onlyPartner", "1");
  if (p.budget) qs.set("budget", p.budget);
  if (p.lane && p.lane !== "standard") qs.set("lane", p.lane);
  if (p.kind && p.kind !== "token") qs.set("kind", p.kind);
  if (p.minPrice) qs.set("minPrice", p.minPrice);
  if (p.maxPrice) qs.set("maxPrice", p.maxPrice);
  if (p.maxInput) qs.set("maxInput", p.maxInput);
  if (p.maxOutput) qs.set("maxOutput", p.maxOutput);
  if (p.maxCache) qs.set("maxCache", p.maxCache);
  if (p.maxTopup) qs.set("maxTopup", p.maxTopup);
  if (p.onlyVerified) qs.set("onlyVerified", "1");
  if (p.onlyFree) qs.set("onlyFree", "1");
  if (p.onlyBonus) qs.set("onlyBonus", "1");
  if (p.onlyStable99) qs.set("onlyStable99", "1");
  if (p.onlyWeb) qs.set("onlyWeb", "1");
  if (p.onlyClean) qs.set("onlyClean", "1");
  if (p.onlyCache) qs.set("onlyCache", "1");
  if (p.onlyClaudeCode) qs.set("onlyClaudeCode", "1");
  if (p.onlyVerifiedRate) qs.set("onlyVerifiedRate", "1");
  if (p.onlyHasSupport) qs.set("onlyHasSupport", "1");
  if (p.onlyLowTrial) qs.set("onlyLowTrial", "1");
  if (p.onlyModelVerified) qs.set("onlyModelVerified", "1");
  if (p.onlyCapVerified) qs.set("onlyCapVerified", "1");
  if (p.channel && p.channel.length > 0) qs.set("channel", p.channel.join(","));
  if (p.excludeChannel && p.excludeChannel.length > 0) qs.set("excludeChannel", p.excludeChannel.join(","));
  if (p.onlyCheckin) qs.set("onlyCheckin", "1");
  if (p.onlyOauth) qs.set("onlyOauth", "1");
  if (p.dedup === false) qs.set("dedup", "0");
  if (p.q) qs.set("q", p.q);
  qs.set("page", String(p.page || 1));
  qs.set("pageSize", String(p.pageSize || 20));
  return fetchJson<MarketResponseTruthed>(`${API_BASE}/market?${qs.toString()}`);
}

export interface MarketRowDetailResponse {
  ok: true;
  domain: string;
  modelSlug: string;
  station: {
    domain: string;
    name: string;
    topupPrice: number | null;
    topupNote: string | null;
    offPct: number | null;
    hasAnthropic: boolean;
    cacheCoverage: number | null;
    verifCacheRate: number | null;
  };
  official: {
    inCny: number | null;
    outCny: number | null;
    cacheCny: number | null;
  };
  quotes: Array<{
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
    isAnomaly: boolean;
  }>;
  groups: Array<{
    name: string;
    ratio: number;
    selectable?: boolean;
    caveats?: string[];
    desc?: string;
  }>;
  mirrors: Array<{
    domain: string;
    siteToken?: string;
    name: string;
    score: number;
    uptime30d: number | null;
    medianMs: number | null;
    monthlyCny: number | null;
  }>;
  priceHistory: Array<{ day: string; price: number }>;
}

export function fetchMarketRowDetail(domainOrToken: string, model: string): Promise<MarketRowDetailResponse> {
  const qs = new URLSearchParams(
    domainOrToken.startsWith("rp_")
      ? { token: domainOrToken, model }
      : { domain: domainOrToken, model },
  );
  return fetchJson<MarketRowDetailResponse>(`${API_BASE}/market/row-detail?${qs.toString()}`);
}

export type SelfApiSupplyPool = NonNullable<SiteDetailResponse["supplyPool"]> & {
  qualificationSource?: "verified_evidence" | "none";
};

export type SiteDetailWithSupplyResponse = Omit<SiteDetailResponse, "supplyPool"> & {
  supplyPool?: SelfApiSupplyPool;
};

export function fetchSiteDetail(domain: string): Promise<SiteDetailWithSupplyResponse> {
  return fetchJson<SiteDetailWithSupplyResponse>(`${API_BASE}/sites/${encodeURIComponent(domain)}`);
}

export interface SiteQuotesResponse {
  ok: true;
  domain: string;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: Array<{
    model_slug: string;
    canonical: string;
    display_name: string;
    raw_model_name?: string | null;
    rawModelName?: string | null;
    protocols?: string[];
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
    channelTags?: ChannelTagId[];
  }>;
}

export function fetchSiteQuotes(
  domain: string,
  opts: { q?: string; group?: string; lane?: string; channel?: ChannelTagId[]; page?: number },
) {
  const qs = new URLSearchParams();
  if (opts.q) qs.set("q", opts.q);
  if (opts.group && opts.group !== "all") qs.set("group", opts.group);
  if (opts.lane && opts.lane !== "all") qs.set("lane", opts.lane);
  if (opts.channel && opts.channel.length > 0) qs.set("channel", opts.channel.join(","));
  qs.set("page", String(opts.page || 1));
  return fetchJson<SiteQuotesResponse>(`${API_BASE}/sites/${encodeURIComponent(domain)}/quotes?${qs.toString()}`);
}

export interface SiteHealthPoint {
  day: string;
  uptimePct: number | null;
  p50Ms: number | null;
  p90Ms: number | null;
  checksOk: number;
  checksTotal: number;
}

export interface SiteHistoryVerificationItem {
  tier: string;
  verdict: string;
  modelSlug: string;
  uptime24h: number | null;
  ttftMs: number | null;
  tps: number | null;
  cacheHitRate: number | null;
  iqPassed: number | null;
  iqTotal: number | null;
  sourceName: string | null;
  summary: string | null;
  verifiedAt: string;
}

export interface SiteHistoryEntitlement {
  tier: "free" | "pro";
  isSubscriber: boolean;
  priceDaysLimit: number;
  healthDaysLimit: number;
  verifLimit: number;
  hiddenPricePoints: number;
  hiddenHealthDays: number;
  hiddenVerifications: number;
}

export interface SiteHistoryResponse {
  ok: true;
  domain: string;
  siteToken?: string;
  priceSeries: Array<{ modelSlug: string; label: string; points: Array<{ day: string; price: number }> }>;
  healthSeries?: SiteHealthPoint[];
  verifications?: SiteHistoryVerificationItem[];
  entitlement?: SiteHistoryEntitlement;
  peers: Array<{
    domain: string;
    name: string;
    grade: string;
    score: number;
    off_pct: number | null;
    uptime_30d: number | null;
    median_ms: number | null;
    domain_age_days: number | null;
    stability_score: number;
    traffic_rank: number | null;
  }>;
  recentChanges: Array<{
    model_slug: string;
    model_name: string;
    change_type: string;
    old_in_cny: number | null;
    new_in_cny: number | null;
    pct_delta: number | null;
    occurred_at: string;
  }>;
}

export function fetchSiteHistory(domain: string) {
  return fetchJson<SiteHistoryResponse>(`${API_BASE}/sites/${encodeURIComponent(domain)}/history`);
}

export type SiteShotKind = "home" | "pricing" | "status" | "console" | "archive";

export interface SiteShotItem {
  id: string;
  capturedAt: string;
  kind: SiteShotKind;
  hasPricingContent: boolean;
  loginWallDetected: boolean;
  signedUrl: string | null;
  expiresInSec?: number;
  sizeBytes?: number | null;
  watermarkLabel: string;
  source?: "r2" | "kv" | "assets";
}

export interface SiteShotsResponse {
  ok: true;
  domain: string;
  r2Configured: boolean;
  storageReady?: boolean;
  storageMode?: "r2" | "kv" | "assets" | "none";
  coverageDisclaimer: string;
  totalAvailable: number;
  shots: SiteShotItem[];
}

export function fetchSiteShots(domain: string) {
  return fetchJson<SiteShotsResponse>(`${API_BASE}/sites/${encodeURIComponent(domain)}/shots`);
}

export interface SiteLivePriceSample {
  model: string;
  kind: "token" | "call";
  group: string;
  groupRatio: number;
  inputCny: number | null;
  outputCny: number | null;
  callCny: number | null;
  quotaDisplayText: string | null;
}

export interface SiteLivePriceCheckResponse {
  ok: true;
  domain: string;
  checkedAt: string;
  cached: boolean;
  reachable: boolean;
  wafBlocked: boolean;
  statusHttp: number | null;
  pricingHttp: number | null;
  live: {
    declaredPrice: number | null;
    effectiveTopupPrice: number | null;
    topupAdjustedFrom73: boolean;
    modelPlazaQuotaDisplay: boolean;
    quotaDisplayType: string | null;
    customCurrencySymbol: string | null;
    usdExchangeRate: number | null;
    modelCount: number | null;
    samples: SiteLivePriceSample[];
  };
  snapshot: {
    fetchedAt: string | null;
    topupPrice: number | null;
    modelCount: number;
  };
  hasDrift: boolean;
  summary: string;
}

export function fetchSiteLivePriceCheck(domain: string) {
  return fetchJson<SiteLivePriceCheckResponse>(
    `${API_BASE}/sites/${encodeURIComponent(domain)}/live-price-check`,
  );
}

export interface AdminShotUploadResponse {
  ok: true;
  id: string;
  domain: string;
  kind: SiteShotKind;
  mime: "image/webp" | "image/png" | "image/jpeg";
  sizeBytes: number;
  capturedAt: string;
  storage: "r2" | "kv";
}

export function uploadAdminShot(
  adminSecret: string,
  payload: {
    domain: string;
    kind: SiteShotKind;
    image: string;
    redacted: true;
  },
) {
  return fetchJson<AdminShotUploadResponse>(`${API_BASE}/admin/shots/upload`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminSecret.trim()}`,
    },
    body: JSON.stringify(payload),
  });
}

export function deleteAdminShot(adminSecret: string, id: string) {
  return fetchJson<{ ok: true; id: string }>(`${API_BASE}/admin/shots/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${adminSecret.trim()}`,
    },
  });
}

export interface SiteTelemetryResponse {
  ok: true;
  domain: string;
  windowHours: number;
  sampleCount: number;
  trustedUsers: number;
  passRatePct: number | null;
  medianTtftMs: number | null;
  toolPassRatePct: number | null;
  cacheHitRatePct: number | null;
  l0Status: string;
  communityAlert: {
    active: boolean;
    pendingReview: boolean;
    reason: string | null;
    weightedFailScore: number;
    distinctTrustedFailUsers: number;
    oldestFailAgeMin: number | null;
  };
  freeProbeCount?: number;
  byokProbeCount?: number;
  lastProbeMode?: "byok" | "playground" | "companion_free" | null;
  quarantinedTtftCount?: number;
  clusterCollapsedCount?: number;
  antiPoisoningPolicy: string;
  updatedAt: string;
}

export function fetchSiteTelemetry(domain: string) {
  return fetchJson<SiteTelemetryResponse>(`${API_BASE}/sites/${encodeURIComponent(domain)}/telemetry`);
}

export function reportSiteTelemetry(body: {
  domain: string;
  model: string;
  ok: boolean;
  httpStatus?: number;
  ttftMs?: number | null;
  toolOk?: boolean | null;
  cacheHit?: boolean | null;
  probeMode?: "byok" | "playground" | "companion_free";
  hasResponseId?: boolean | null;
}) {
  return fetchJson<{ ok: true; accepted: boolean; weight: number; flaggedSuspicious?: boolean }>(
    `${API_BASE}/telemetry/report`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

export interface SiteReviewItem {
  id: number;
  authorLabel: string;
  rating: number;
  tags: string[];
  comment: string;
  createdAt: string;
}

export function fetchSiteReviews(domain: string) {
  return fetchJson<{ ok: true; domain: string; reviews: SiteReviewItem[] }>(`${API_BASE}/sites/${encodeURIComponent(domain)}/reviews`);
}

export function postSiteReview(domain: string, body: { rating: number; authorLabel: string; tags: string[]; comment: string }) {
  return fetchJson<{ ok: true; createdAt: string }>(`${API_BASE}/sites/${encodeURIComponent(domain)}/reviews`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export interface SearchResponse {
  ok: true;
  models: Array<{ slug: string; canonical: string; display_name: string; family: string; station_count: number; median_monthly_cny: number | null }>;
  stations: Array<{ domain: string; siteToken?: string; name: string; grade: string; score: number; uptime_30d: number | null; traffic_rank: number | null }>;
}

export function fetchSearch(q: string) {
  return fetchJson<SearchResponse>(`${API_BASE}/search?q=${encodeURIComponent(q)}`);
}

export interface ModelDetailResponse {
  ok: true;
  model: {
    slug: string;
    canonical: string;
    display_name: string;
    family: string;
    official_in_cny: number | null;
    official_out_cny: number | null;
    official_cache_cny: number | null;
    station_count: number;
    median_monthly_cny: number | null;
    cheapest_monthly_cny: number | null;
  };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: Array<{
    domain: string;
    siteToken?: string;
    name: string;
    grade: string;
    score: number;
    uptime_30d: number | null;
    median_ms: number | null;
    hb_strip: string;
    verif_level: string;
    traffic_rank: number | null;
    domain_age_days: number | null;
    has_caveat_groups: number;
    group_name: string;
    lane: string;
    kind: string;
    input_cny: number | null;
    output_cny: number | null;
    cache_cny: number | null;
    call_cny: number | null;
    monthly_cny: number | null;
    savings_pct: number | null;
    isSelfOperated?: boolean;
    isAffiliatePartner?: boolean;
    partnerTier?: PartnerTier;
  }>;
}

export interface ModelsCatalogRow {
  slug: string;
  canonical: string;
  display_name: string;
  family: string;
  is_flagship: number;
  official_in_cny: number | null;
  official_out_cny: number | null;
  official_cache_cny?: number | null;
  station_count: number;
  median_monthly_cny: number | null;
  cheapest_monthly_cny: number | null;
  cheapest_domain: string | null;
  recommended_domain: string | null;
  traffic?: ModelTrafficMetrics | null;
  modality?: "text" | "image" | "video";
  uncensoredTag?: "abliterated" | "uncensored" | "spicy" | "nsfw" | "unrestricted" | null;
}

export interface ModelsCatalogResponse {
  ok: true;
  families?: Array<{ id: string; count: number }>;
  modalityCounts?: { all: number; text: number; image: number; video: number };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: ModelsCatalogRow[];
}

export function fetchModelsCatalog(opts: {
  family?: string;
  q?: string;
  sort?: "popular" | "cheapest" | "median_asc" | "median_desc" | "official_asc" | "heat";
  maxMonthly?: string;
  minStations?: string;
  uncensored?: boolean;
  modality?: "all" | "text" | "image" | "video";
  page?: number;
  pageSize?: number;
}) {
  const qs = new URLSearchParams();
  if (opts.family && opts.family !== "all") qs.set("family", opts.family);
  if (opts.q) qs.set("q", opts.q);
  if (opts.sort) qs.set("sort", opts.sort);
  if (opts.maxMonthly) qs.set("maxMonthly", opts.maxMonthly);
  if (opts.minStations) qs.set("minStations", opts.minStations);
  if (opts.uncensored) qs.set("uncensored", "1");
  if (opts.modality && opts.modality !== "all") qs.set("modality", opts.modality);
  qs.set("page", String(opts.page || 1));
  qs.set("pageSize", String(opts.pageSize || 40));
  return fetchJson<ModelsCatalogResponse>(`${API_BASE}/models?${qs.toString()}`);
}

export function fetchModelDetail(
  slug: string,
  opts: {
    sort?: string;
    dir?: string;
    lane?: string;
    kind?: string;
    maxInput?: string;
    maxOutput?: string;
    maxMonthly?: string;
    onlyClean?: boolean;
    onlyVerified?: boolean;
    page?: number;
  },
) {
  const qs = new URLSearchParams();
  if (opts.sort) qs.set("sort", opts.sort);
  if (opts.dir) qs.set("dir", opts.dir);
  if (opts.lane && opts.lane !== "all") qs.set("lane", opts.lane);
  if (opts.kind && opts.kind !== "all") qs.set("kind", opts.kind);
  if (opts.maxInput) qs.set("maxInput", opts.maxInput);
  if (opts.maxOutput) qs.set("maxOutput", opts.maxOutput);
  if (opts.maxMonthly) qs.set("maxMonthly", opts.maxMonthly);
  if (opts.onlyClean) qs.set("onlyClean", "1");
  if (opts.onlyVerified) qs.set("onlyVerified", "1");
  qs.set("page", String(opts.page || 1));
  return fetchJson<ModelDetailResponse>(`${API_BASE}/models/${encodeURIComponent(slug)}?${qs.toString()}`);
}

export interface ChangesResponse {
  ok: true;
  counts: { down: number; up: number; new: number };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: Array<{
    id: number;
    station_domain: string;
    siteToken?: string;
    station_name: string;
    model_slug: string;
    model_name: string;
    change_type: "up" | "down" | "new";
    old_in_cny: number | null;
    new_in_cny: number | null;
    pct_delta: number | null;
    occurred_at: string;
  }>;
}

export function fetchChanges(opts: { type?: string; q?: string; page?: number }) {
  const qs = new URLSearchParams();
  if (opts.type && opts.type !== "all") qs.set("type", opts.type);
  if (opts.q) qs.set("q", opts.q);
  qs.set("page", String(opts.page || 1));
  return fetchJson<ChangesResponse>(`${API_BASE}/changes?${qs.toString()}`);
}

export interface TrustResponse {
  ok: true;
  tab: string;
  kind?: string;
  counts: {
    verified: number;
    flagged: number;
    free: number;
    probeRisk?: number;
    probePass?: number;
    probeRiskBreakdown?: {
      overbill: number;
      errcharge: number;
      rate429: number;
      ctx16k: number;
      tool: number;
      mismatch: number;
    };
    probePassBreakdown?: {
      billing: number;
      cache: number;
      ctx16k: number;
      image: number;
    };
  };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: Array<{
    domain: string;
    siteToken?: string;
    name: string;
    grade: string;
    score: number;
    status: string;
    is_flagged: number;
    flag_reason: string | null;
    uptime_30d: number | null;
    median_ms: number | null;
    hb_strip: string;
    traffic_rank: number | null;
    domain_age_days: number | null;
    off_pct: number | null;
    verif_level: string;
    verif_tps: number | null;
    verif_ttft_ms: number | null;
    verif_cache_rate: number | null;
    has_free: number;
    has_web_chat: number;
    model_count: number;
    group_count: number;
    channelTags?: ChannelTagId[];
    dossier?: StationDossier | null;
    passport?: SevenGatePassport | null;
    capability?: TrustCapabilitySummary | null;
  }>;
}

export function fetchTrust(tab: string, page = 1, kind?: string) {
  const kindQs = kind && kind !== "all" ? `&kind=${encodeURIComponent(kind)}` : "";
  return fetchJson<TrustResponse>(`${API_BASE}/trust?tab=${encodeURIComponent(tab)}&page=${page}${kindQs}`);
}

/** 「自营推荐位」与「自然高稳推荐」同列表返回，由 isSelfOpPlacement 区分。 */
export type SteadyAlternative = NonNullable<SiteDetailResponse["steadyAlternatives"]>[number] & {
  isSelfOpPlacement?: boolean;
};

// ---------- 实测广场：综合证据流 & 汇率审计日志 ----------

export type CommunityFeedType =
  | "price_change"
  | "model_verified"
  | "risk_flag"
  | "rate_audit"
  | "intel_report";

export type CommunityEvidenceLevel = "E1" | "E2" | "E3";

/** 服务端模板生成的结构化事件：不含未审核自由文本与截图。 */
export interface CommunityFeedEvent {
  id: string;
  ts: string;
  type: CommunityFeedType;
  /** 已脱敏的域名，仅用于展示 */
  domain: string;
  siteToken?: string;
  model?: string;
  rate?: number | null;
  payment?: string[];
  minTopup?: number | null;
  evidenceLevel: CommunityEvidenceLevel;
  title: string;
  price?: { oldInCny: number | null; newInCny: number | null; pctDelta: number | null };
  perf?: { ttftMs: number | null; tps: number | null };
  actor?: string;
  grade?: string | null;
}

export interface CommunityFeedResponse {
  ok: true;
  type: string;
  limit: number;
  count: number;
  events: CommunityFeedEvent[];
  evidenceLegend: Record<CommunityEvidenceLevel, string>;
}

export function fetchCommunityFeed(type: CommunityFeedType | "all" = "all", limit = 50) {
  return fetchJson<CommunityFeedResponse>(
    `${API_BASE}/community/feed?type=${encodeURIComponent(type)}&limit=${limit}`,
  );
}

export type RateAuditAction = "admin_override" | "admin_delete" | "consensus_promote";

/** 公开脱敏投影：管理员邮箱显示为「管理员」，note 已截断，无截图。 */
export interface RateAuditLogItem {
  id: string;
  ts: string;
  actor: string;
  action: RateAuditAction;
  domain: string;
  grade: string | null;
  rateFlag: string | null;
  rate: number | null;
  prevRate?: number | null;
  prevGrade?: string | null;
  evidenceRef?: string | null;
  note: string;
}

export function fetchRateAuditLog(limit = 50) {
  return fetchJson<{ ok: true; count: number; records: RateAuditLogItem[] }>(
    `${API_BASE}/governance/rate-audit-log?limit=${limit}`,
  );
}
export interface CompareResponse {
  ok: true;
  stations: Array<{
    domain: string;
    siteToken?: string;
    name: string;
    grade: string;
    score: number;
    uptime_30d: number | null;
    median_ms: number | null;
    traffic_rank: number | null;
    domain_age_days: number | null;
    stability_score: number;
    off_pct: number | null;
    verif_level: string;
    has_free: number;
    has_web_chat: number;
    has_caveat_groups: number;
    model_count: number;
    group_count: number;
    channelTags?: ChannelTagId[];
    dossier?: StationDossier | null;
    passport?: SevenGatePassport | null;
  }>;
  models: Array<{ slug: string; canonical: string; display_name: string; official_in_cny: number | null; official_out_cny: number | null }>;
  matrix: Record<string, Record<string, { monthlyCny: number | null; inputCny: number | null; outputCny: number | null; savingsPct: number | null }>>;
}

export function fetchCompare(domains: string[]) {
  return fetchJson<CompareResponse>(`${API_BASE}/compare?s=${encodeURIComponent(domains.join(","))}`);
}

export interface WelfareWebhookStatus {
  sent: boolean;
  delivered: boolean;
  already_unlocked: boolean;
  http_status: number;
}

export interface KeyVerifyResult {
  ok: boolean;
  httpStatus: number;
  elapsedMs: number;
  requestedModel?: string;
  returnedModel?: string | null;
  replyPreview?: string;
  error?: string;
  usage?: { promptTokens: number | null; completionTokens: number | null };
  checkedAt: string;
  welfare_webhook?: WelfareWebhookStatus;
}

export function verifyApiKey(body: {
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol: "openai" | "anthropic";
  radarTicket?: string;
}) {
  return fetchJson<KeyVerifyResult>(`${API_BASE}/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type DeepVerifyCheckId = "ttft" | "tool" | "cache" | "iq";

export interface DeepVerifyCheckItem {
  status: "pass" | "warn" | "fail" | "skipped";
  elapsedMs: number;
  httpStatus?: number;
  detail: string;
  ttftMs?: number | null;
  tps?: number | null;
  returnedModel?: string | null;
  toolCalled?: boolean;
  toolName?: string | null;
  cacheReadTokens?: number | null;
  cacheCreationTokens?: number | null;
  promptTokens?: number | null;
}

export interface DeepVerifyResponse {
  ok: boolean;
  checkedAt: string;
  model: string;
  protocol: "openai" | "anthropic";
  summary: {
    passed: number;
    warned: number;
    failed: number;
    total: number;
    verdict: "excellent" | "partial" | "failed";
  };
  checks: Partial<Record<DeepVerifyCheckId, DeepVerifyCheckItem>>;
  error?: string;
}

export function deepVerifyApiKey(body: {
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol: "openai" | "anthropic" | "auto";
  checks?: DeepVerifyCheckId[];
}) {
  return fetchJson<DeepVerifyResponse>(`${API_BASE}/verify/deep-check`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type VerifyTierId = string;
export type ExecutableVerifyTierId = string;
export type FinalVerifyVerdict = string;
export type VerifyProtocol = string;
export type VerifySuiteCheckId = string;
export type VerifyCheckReceiptV2 = Record<string, unknown>;
export type VerifyCommonsEntry = { ttlExpiresAt?: string; [key: string]: unknown };
export type VerifyPackageSpec = Record<string, unknown>;
export type VerifyReportV2 = Record<string, unknown>;
export type VerifySuiteRequest = Record<string, unknown>;
export type VerifySuiteResponse = Record<string, unknown>;
export type VerifyTierSpec = Record<string, unknown>;

export interface VerifyTiersResponse {
  ok: true;
  phase: string;
  tiers: VerifyTierSpec[];
  packages: VerifyPackageSpec[];
  notice: string;
}

export interface VerifyCommonsResponse {
  ok: true;
  entries: VerifyCommonsEntry[];
  freshHit: VerifyCommonsEntry | null;
}

export interface PublishVerifyCommonsResponse {
  ok: boolean;
  published: boolean;
  entry?: VerifyCommonsEntry;
  poolKey?: string;
  reason?: string;
  message?: string;
}

export interface VerifyReportSignatureResponse {
  ok: boolean;
  reportId?: string;
  verified: boolean;
  reason: string;
  alg?: string;
  sigPrefix?: string;
}

export interface VerifyReportDetailResponse {
  ok: true;
  report: VerifyReportV2;
  signatureCheck: {
    verified: boolean;
    reason: string;
  };
}

export function verifySuiteApiKey(body: VerifySuiteRequest): Promise<VerifySuiteResponse> {
  return fetchJson<VerifySuiteResponse>(`${API_BASE}/verify/suite`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function fetchVerifyTiers(): Promise<VerifyTiersResponse> {
  return fetchJson<VerifyTiersResponse>(`${API_BASE}/verify/tiers`);
}

export async function fetchVerifyCommons(params?: {
  stationDomain?: string;
  model?: string;
  canonicalGroup?: string;
  protocol?: string;
  limit?: number;
}): Promise<VerifyCommonsResponse> {
  const sp = new URLSearchParams();
  if (params?.stationDomain?.trim()) sp.set("stationDomain", params.stationDomain.trim());
  if (params?.model?.trim()) sp.set("model", params.model.trim());
  if (params?.canonicalGroup?.trim()) sp.set("canonicalGroup", params.canonicalGroup.trim());
  if (params?.protocol?.trim()) sp.set("protocol", params.protocol.trim());
  if (params?.limit != null && Number.isFinite(params.limit)) sp.set("limit", String(params.limit));
  const qs = sp.toString() ? `?${sp.toString()}` : "";
  const data = await fetchJson<VerifyCommonsResponse & { count?: number; riskBoundaryNote?: string }>(
    `${API_BASE}/verify/commons${qs}`,
  );
  const entries = Array.isArray(data.entries) ? data.entries : [];
  const freshHit =
    data.freshHit !== undefined
      ? data.freshHit
      : (entries.find((e) => {
          const exp = Date.parse(e.ttlExpiresAt || "");
          return !Number.isFinite(exp) || exp > Date.now();
        }) ?? null);
  return {
    ok: true,
    entries,
    freshHit,
  };
}

export function fetchVerifyReport(reportId: string): Promise<VerifyReportDetailResponse> {
  return fetchJson<VerifyReportDetailResponse>(`${API_BASE}/verify/report/${encodeURIComponent(reportId)}`);
}

export function publishVerifyToCommons(report: VerifyReportV2): Promise<PublishVerifyCommonsResponse> {
  return fetchJson<PublishVerifyCommonsResponse>(`${API_BASE}/verify/commons/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ report }),
  });
}

export function verifyReportSig(report: VerifyReportV2): Promise<VerifyReportSignatureResponse> {
  return fetchJson<VerifyReportSignatureResponse>(`${API_BASE}/verify/report/verify-signature`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ report }),
  });
}

export interface LeaderboardQuote {
  mon: number;
  inCny: number | null;
  outCny: number | null;
}

export interface EasyRating {
  stars: number;
  label: string;
  tone: "ok" | "blue" | "warn" | "bad";
  hint: string;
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
export interface CharityFreeFamilyCounts {
  all?: number;
  claude: number;
  gpt: number;
  deepseek: number;
  gemini: number;
  grok: number;
}

export interface CharityCategoryCounts {
  all: number;
  full_charity: number;
  model_free: number;
  signup_bonus: number;
  low_price_deal: number;
  checkin: number;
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

export interface LeaderboardRow {
  domain: string;
  siteToken?: string;
  domainMasked?: string;
  name: string;
  grade: string;
  score: number;
  easyRating: EasyRating;
  verifLevel: string;
  verifTps: number | null;
  verifTtftMs: number | null;
  verifCacheRate: number | null;
  cacheCoverage: number | null;
  uptime30d: number | null;
  medianMs: number | null;
  hbStrip?: string;
  stabilityScore: number;
  trafficRank: number | null;
  weekTokens?: number | null;
  topupPrice: number | null;
  offPct: number | null;
  modelCount: number;
  groupCount: number;
  hasFree: boolean;
  hasWebChat: boolean;
  hasCaveatGroups: boolean;
  hasAnthropic: boolean;
  dims: number[];
  reviewCount: number;
  reviewAvg: number | null;
  claude: LeaderboardQuote | null;
  gpt: LeaderboardQuote | null;
  deepseek: LeaderboardQuote | null;
  isSelfOperated?: boolean;
  isAffiliatePartner?: boolean;
  /** Identity tier for visual highlight only; never used for ranking. */
  partnerTier?: PartnerTier;
  channelTags?: ChannelTagId[];
  modelGroups?: ModelGroupOffer[];
  dossier?: StationDossier | null;
  passport?: SevenGatePassport | null;
  freeProof?: { freeModels: string[]; freeGroups: string[] } | null;
  charityTier?: CharityTierTag | null;
  charityCategories?: CharityTierTag[];
  liveBench?: LiveBenchStationRecord | null;
}

export interface LeaderboardResponse {
  ok: true;
  updatedAt?: string | null;
  summary: {
    totalIndexed?: number;
    gatewayOnlyCount?: number;
    gatewayWithGroupsCount?: number;
    flaggedCount?: number;
    totalStations: number;
    verifiedCount: number;
    liveProbedCount?: number;
    rankedScaleCount: number;
    cacheReadyCount: number;
    stableCount?: number;
  };
  tier?: string;
  channelTagCounts?: Record<string, number>;
  freeCategoryCounts?: CharityCategoryCounts;
  freeFamilyCounts?: CharityFreeFamilyCounts;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: LeaderboardRow[];
  priceShield?: PriceShieldMeta;
}

export function fetchLeaderboard(opts: {
  sort: string;
  dir?: string;
  tier?: "priced" | "verified" | "gateway" | "flagged";
  maxClaude?: string;
  maxGpt?: string;
  maxDs?: string;
  maxTopup?: string;
  onlyVerified?: boolean;
  onlyClean?: boolean;
  onlyFree?: boolean;
  freeCategory?: CharityCategory;
  freeFamily?: CharityFreeFamily;
  onlyClaudeCode?: boolean;
  onlyCache?: boolean;
  channel?: ChannelTagId[];
  excludeChannel?: ChannelTagId[];
  onlyCheckin?: boolean;
  onlyOauth?: boolean;
  q?: string;
  page?: number;
}) {
  const qs = new URLSearchParams();
  qs.set("sort", opts.sort);
  if (opts.dir) qs.set("dir", opts.dir);
  if (opts.tier && opts.tier !== "priced") qs.set("tier", opts.tier);
  if (opts.maxClaude) qs.set("maxClaude", opts.maxClaude);
  if (opts.maxGpt) qs.set("maxGpt", opts.maxGpt);
  if (opts.maxDs) qs.set("maxDs", opts.maxDs);
  if (opts.maxTopup) qs.set("maxTopup", opts.maxTopup);
  if (opts.onlyVerified) qs.set("onlyVerified", "1");
  if (opts.onlyClean) qs.set("onlyClean", "1");
  if (opts.onlyFree) qs.set("onlyFree", "1");
  if (opts.freeCategory && opts.freeCategory !== "all") qs.set("freeCategory", opts.freeCategory);
  if (opts.freeFamily && opts.freeFamily !== "all") qs.set("freeFamily", opts.freeFamily);
  if (opts.onlyClaudeCode) qs.set("onlyClaudeCode", "1");
  if (opts.onlyCache) qs.set("onlyCache", "1");
  if (opts.channel && opts.channel.length > 0) qs.set("channel", opts.channel.join(","));
  if (opts.excludeChannel && opts.excludeChannel.length > 0) qs.set("excludeChannel", opts.excludeChannel.join(","));
  if (opts.onlyCheckin) qs.set("onlyCheckin", "1");
  if (opts.onlyOauth) qs.set("onlyOauth", "1");
  if (opts.q) qs.set("q", opts.q);
  qs.set("page", String(opts.page || 1));
  return fetchJson<LeaderboardResponse>(`${API_BASE}/leaderboard?${qs.toString()}`);
}

export interface EmbedProbeResponse {
  ok: true;
  domain: string;
  embeddable: boolean;
  reason: string;
  status: number;
  probeMs: number;
  finalUrl: string;
}

export function probeSiteEmbed(domain: string) {
  return fetchJson<EmbedProbeResponse>(`${API_BASE}/probe-embed?domain=${encodeURIComponent(domain)}`);
}

export interface SiteIntelItem {
  id: number;
  category: string;
  topupActual: string;
  minTopup: string;
  payments: string[];
  registerGate: string;
  trialBonus: string;
  lineTags: string[];
  notes: string;
  screenshotWebp: string | null;
  walletRedacted: boolean;
  createdAt: string;
}

export function fetchSiteIntel(domain: string) {
  return fetchJson<{ ok: true; domain: string; items: SiteIntelItem[] }>(
    `${API_BASE}/sites/${encodeURIComponent(domain)}/intel`,
  );
}

export function postSiteIntel(
  domain: string,
  body: {
    category: "pricing" | "console" | "speed" | "issue" | "other";
    topupActual: string;
    minTopup: string;
    payments: string[];
    registerGate: string;
    trialBonus: string;
    lineTags: string[];
    notes: string;
    screenshotWebp?: string | null;
    walletRedacted: boolean;
  },
) {
  return fetchJson<{
    ok: true;
    createdAt: string;
    storage?: string;
    liveOverrideApplied?: boolean;
    liveOverrideGrade?: "L-A" | "L-B" | null;
    effectiveRateCny?: number | null;
    crowdEligible?: boolean;
    crowdAgreeingUsers?: number;
    crowdNeededUsers?: number;
  }>(`${API_BASE}/sites/${encodeURIComponent(domain)}/intel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export interface AuthUserProfile {
  username: string;
  displayName: string;
  vaultSalt: string;
  vaultVersion: number;
  siteCount: number;
  updatedAt: string;
  isAdmin?: boolean;
}

export interface AuthVaultBlob {
  cipher: string | null;
  iv: string | null;
  version: number;
}

export interface AuthSessionResponse {
  ok: true;
  token: string;
  user: AuthUserProfile;
  vault: AuthVaultBlob;
}

export interface AuthConfigResponse {
  ok: true;
  turnstileSitekey: string | null;
  strictAuthGate: boolean;
  registerDailyIpLimit: number;
  emailRequired: boolean;
}

export function fetchAuthConfig() {
  return fetchJson<AuthConfigResponse>(`${API_BASE}/auth/config`);
}

export function authRegister(body: {
  username: string;
  displayName: string;
  authProof: string;
  vaultSalt: string;
  vaultCipher?: string | null;
  vaultIv?: string | null;
  siteCount?: number;
  turnstileToken?: string;
  partnerCode?: string;
  partnerConfirmed?: boolean;
  partnerSourcePath?: string;
  partnerLandingToken?: string;
  partnerEntryMode?: "link" | "manual_code";
}) {
  return fetchJson<AuthSessionResponse>(`${API_BASE}/auth/register`, {
    method: "POST",
    headers: { ...trafficHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export interface GatewayPartnerPublicInfo {
  code: string;
  displayName: string;
  channelType: string;
  attributionWindowDays: number;
  landingToken: string;
  disclosure: string;
}

export function fetchGatewayPartnerInfo(code: string) {
  return fetchJson<{ ok: true; valid: boolean; partner: GatewayPartnerPublicInfo | null }>(
    `${API_BASE}/gateway/partner/${encodeURIComponent(code.trim().toLowerCase())}`,
  );
}

export function authLogin(body: { username: string; authProof: string; turnstileToken?: string }) {
  return fetchJson<AuthSessionResponse>(`${API_BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function authMe(token: string) {
  return fetchJson<{ ok: true; user: AuthUserProfile; vault: AuthVaultBlob }>(`${API_BASE}/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function authSyncVault(
  token: string,
  body: { vaultCipher: string; vaultIv: string; siteCount: number; displayName?: string },
) {
  return fetchJson<{ ok: true; vaultVersion: number; siteCount: number; updatedAt: string }>(`${API_BASE}/auth/vault`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

export function authLogout(token: string) {
  return fetchJson<{ ok: true }>(`${API_BASE}/auth/logout`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function authClearVault(token: string) {
  return fetchJson<{ ok: true; vaultVersion: number }>(`${API_BASE}/auth/vault`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function authDeleteAccount(token: string, authProof: string) {
  return fetchJson<{ ok: true }>(`${API_BASE}/auth/account`, {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ authProof }),
  });
}

// ---------- Decoupled Data Governance Admin API (/api/v1/admin/*) ----------

export interface AdminOverviewResponse {
  ok: true;
  counts: {
    totalIndexed: number;
    pricedActive: number;
    gatewayOnly: number;
    closedOrHidden: number;
    flaggedCount: number;
    verifiedCount: number;
    totalModels: number;
    anomalyQuotes: number;
    governanceOverrides: number;
    unboundMirrors: number;
  };
  lastIngestAt: string | null;
  dataVersion: string | null;
}

export interface AdminStationRow {
  domain: string;
  name: string;
  status: string;
  grade: string;
  score: number;
  is_flagged: number;
  flag_reason: string | null;
  verif_level: string;
  topup_price: number | null;
  model_count: number;
  group_count: number;
  uptime_30d: number | null;
  median_ms: number | null;
  claude_mon: number | null;
  gpt_mon: number | null;
  ds_mon: number | null;
  override_status: string | null;
  override_flagged: number | null;
  override_flag_reason: string | null;
  override_topup_price: number | null;
  override_verif_level: string | null;
  brand_cluster: string | null;
  admin_note: string | null;
  gov_updated_at: string | null;
}

export interface AdminClusterGroup {
  clusterKey: string;
  displayBrand: string;
  count: number;
  domains: Array<{
    domain: string;
    name: string;
    score: number;
    status: string;
    isFlagged: boolean;
    modelCount: number;
    brandCluster: string | null;
  }>;
}

export interface AdminAnomalyRow {
  station_domain: string;
  station_name: string;
  model_slug: string;
  group_name: string;
  lane: string;
  kind: string;
  input_cny: number | null;
  output_cny: number | null;
  monthly_cny: number | null;
  is_anomaly: number;
}

function adminHeaders(secret: string): HeadersInit {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${secret.trim()}`,
  };
}

export function fetchAdminOverview(secret: string) {
  return fetchJson<AdminOverviewResponse>(`${API_BASE}/admin/overview`, {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

export function fetchAdminAnalytics(secret: string) {
  return fetchJson<AdminAnalyticsResponse>(`${API_BASE}/admin/analytics`, {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

export function fetchAdminStations(
  secret: string,
  opts: { q?: string; tier?: string; page?: number; pageSize?: number },
) {
  const qs = new URLSearchParams();
  if (opts.q) qs.set("q", opts.q);
  if (opts.tier) qs.set("tier", opts.tier);
  qs.set("page", String(opts.page || 1));
  qs.set("pageSize", String(opts.pageSize || 30));
  return fetchJson<{
    ok: true;
    pagination: { page: number; pageSize: number; total: number; totalPages: number };
    rows: AdminStationRow[];
  }>(`${API_BASE}/admin/stations?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

export function patchAdminStation(
  secret: string,
  domain: string,
  body: {
    status?: string | null;
    isFlagged?: boolean | null;
    flagReason?: string | null;
    topupPrice?: number | null;
    verifLevel?: string | null;
    brandCluster?: string | null;
    adminNote?: string | null;
  },
) {
  return fetchJson<{ ok: true; domain: string }>(`${API_BASE}/admin/stations/${encodeURIComponent(domain)}`, {
    method: "PATCH",
    headers: adminHeaders(secret),
    body: JSON.stringify(body),
  });
}

export function deleteAdminStationOverride(secret: string, domain: string) {
  return fetchJson<{ ok: true; domain: string }>(`${API_BASE}/admin/stations/${encodeURIComponent(domain)}/override`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

export function fetchAdminClusters(secret: string, q = "") {
  const qs = q ? `?q=${encodeURIComponent(q)}` : "";
  return fetchJson<{ ok: true; clusters: AdminClusterGroup[] }>(`${API_BASE}/admin/clusters${qs}`, {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

export function fetchAdminAnomalies(secret: string, opts: { q?: string; page?: number }) {
  const qs = new URLSearchParams();
  if (opts.q) qs.set("q", opts.q);
  qs.set("page", String(opts.page || 1));
  return fetchJson<{
    ok: true;
    pagination: { page: number; pageSize: number; total: number; totalPages: number };
    rows: AdminAnomalyRow[];
  }>(`${API_BASE}/admin/anomalies?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

export function patchAdminQuoteAnomaly(
  secret: string,
  body: { stationDomain: string; modelSlug: string; groupName: string; lane: string; isAnomaly: boolean },
) {
  return fetchJson<{ ok: true }>(`${API_BASE}/admin/quotes/anomaly`, {
    method: "PATCH",
    headers: adminHeaders(secret),
    body: JSON.stringify(body),
  });
}

// ---------- Commercial Ad Slots (/api/v1/ads & /api/v1/admin/ads) ----------

export interface AdSlotItem {
  id: number;
  placement: "hero_spotlight" | "inline_feed" | "marquee_featured" | string;
  badge: string;
  title: string;
  subtitle: string;
  targetUrl: string;
  stationDomain: string | null;
  promoCode: string | null;
  ctaLabel: string;
  accent: "blue" | "emerald" | "indigo" | "amber" | "slate" | string;
  priority: number;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
  updatedAt: string;
}

export function fetchPublicAds(placement?: string) {
  const qs = placement ? `?placement=${encodeURIComponent(placement)}` : "";
  return fetchJson<{ ok: true; slots: AdSlotItem[] }>(`${API_BASE}/ads${qs}`);
}

export function fetchAdminAds(secret: string) {
  return fetchJson<{ ok: true; slots: AdSlotItem[] }>(`${API_BASE}/admin/ads`, {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

export function createAdminAd(
  secret: string,
  body: Omit<AdSlotItem, "id" | "updatedAt">,
) {
  return fetchJson<{ ok: true; id: number }>(`${API_BASE}/admin/ads`, {
    method: "POST",
    headers: adminHeaders(secret),
    body: JSON.stringify(body),
  });
}

export function patchAdminAd(
  secret: string,
  id: number,
  body: Partial<Omit<AdSlotItem, "id" | "updatedAt">>,
) {
  return fetchJson<{ ok: true; id: number }>(`${API_BASE}/admin/ads/${id}`, {
    method: "PATCH",
    headers: adminHeaders(secret),
    body: JSON.stringify(body),
  });
}

export function deleteAdminAd(secret: string, id: number) {
  return fetchJson<{ ok: true; id: number }>(`${API_BASE}/admin/ads/${id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

// ---------- Market Price Shield & Business Inquiries ----------

export type BusinessContactInfo = PriceShieldMeta["businessContact"];

export interface PriceShieldPolicyConfig {
  enabled: boolean;
  mode: "aggregate" | "masked_rows";
  showShieldedCount: boolean;
  marketFloorEnabled: boolean;
  marketMedianRatio: number;
  whitelistDomains: string[];
  blacklistDomains: string[];
  businessContact: BusinessContactInfo;
  updatedAt: string;
}

export interface PriceShieldImpactSummary {
  globalShieldedCount: number;
  models: Array<{
    slug: string;
    displayName: string;
    medianMonthlyCny: number | null;
    marketFloorCny: number;
    effectiveFloorCny: number;
    totalStations: number;
    shieldedStations: number;
  }>;
}

export interface PublicShieldPolicyResponse {
  ok: true;
  enabled: boolean;
  mode: "aggregate" | "masked_rows";
  showShieldedCount: boolean;
  businessContact: BusinessContactInfo;
  updatedAt: string;
}

export type InquiryKind = "enterprise" | "business" | "whitelist";

export interface BusinessInquiryItem {
  id: string;
  kind: InquiryKind;
  contact: string;
  organization: string;
  domain: string;
  budget?: string;
  invoiceType?: string;
  message: string;
  username: string | null;
  status: "new" | "contacted" | "closed";
  createdAt: string;
  updatedAt: string;
}

export function fetchPublicShieldPolicy() {
  return fetchJson<PublicShieldPolicyResponse>(`${API_BASE}/shield/policy/public`);
}

export function submitBusinessInquiry(payload: {
  kind: InquiryKind;
  contact: string;
  organization?: string;
  domain?: string;
  budget?: string;
  invoiceType?: string;
  sourcePage?: string;
  message: string;
}) {
  return fetchJson<{ ok: true; id: string; createdAt: string }>(`${API_BASE}/inquiries`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function fetchAdminPriceShield(secret: string) {
  return fetchJson<{
    ok: true;
    policy: PriceShieldPolicyConfig;
    impact: PriceShieldImpactSummary;
  }>(`${API_BASE}/admin/price-shield`, {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

export function saveAdminPriceShield(secret: string, policy: Partial<PriceShieldPolicyConfig>) {
  return fetchJson<{
    ok: true;
    policy: PriceShieldPolicyConfig;
    impact: PriceShieldImpactSummary;
  }>(`${API_BASE}/admin/price-shield`, {
    method: "PUT",
    headers: adminHeaders(secret),
    body: JSON.stringify(policy),
  });
}

export function fetchAdminInquiries(secret: string) {
  return fetchJson<{ ok: true; items: BusinessInquiryItem[] }>(`${API_BASE}/admin/inquiries`, {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
}

export function patchAdminInquiryStatus(secret: string, id: string, status: "new" | "contacted" | "closed") {
  return fetchJson<{ ok: true; record: BusinessInquiryItem }>(
    `${API_BASE}/admin/inquiries/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: adminHeaders(secret),
      body: JSON.stringify({ status }),
    },
  );
}

// ---------- Unified Admin Intake Inbox (/api/v1/admin/inbox) ----------

export type AdminInboxSource = "submit" | "inquiry";
export type AdminInboxOutboxStatus = "pending" | "sent" | "failed" | "unconfigured";

export interface AdminInboxNotification {
  id: string;
  itemId: string;
  eventId: string;
  channel: string;
  status: AdminInboxOutboxStatus;
  attempts: number;
  provider: string;
  httpStatus: number;
  errorCode: string;
  lastAttemptAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminInboxItem {
  id: string;
  source: AdminInboxSource;
  externalId: string;
  kind: string;
  domain: string;
  status: string;
  revision: number;
  idempotencyKey: string | null;
  contentHash: string;
  contact: string;
  organization: string;
  pricingUrl: string;
  ratioClaim: string;
  budget: string;
  invoiceType: string;
  sourcePage: string;
  note: string;
  submitterUsername: string;
  ipHash: string;
  assignee: string;
  resolutionReason: string;
  evidenceRef: string;
  legacyKvKey: string | null;
  legacyKvExpiresAt: string | null;
  importBatch: string | null;
  createdAt: string;
  updatedAt: string;
  latestNotification?: AdminInboxNotification | null;
}

export interface AdminInboxEvent {
  id: string;
  itemId: string;
  revision: number;
  eventType: string;
  fromStatus: string;
  toStatus: string;
  actor: string;
  reason: string;
  evidenceRef: string;
  createdAt: string;
}

export interface AdminInboxCounts {
  pendingSubmit: number;
  queuedSubmit: number;
  pendingInquiry: number;
  newInquiry: number;
  failedOutbox: number;
  unconfiguredOutbox: number;
  total: number;
}

export interface AdminInboxListResponse {
  ok: true;
  items: AdminInboxItem[];
  counts: AdminInboxCounts;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface AdminInboxDetailResponse {
  ok: true;
  item: AdminInboxItem;
  events: AdminInboxEvent[];
  notifications: AdminInboxNotification[];
}

export interface AdminInboxBackfillResponse {
  ok: true;
  importBatch: string;
  rawSubmit: number;
  rawInquiryItems: number;
  rawInquiryList: number;
  dedupedTotal: number;
  inserted: number;
  alreadyExisted: number;
  anomalies: Array<{ source: AdminInboxSource; key: string; reason: string }>;
}

export function fetchAdminInbox(
  secret: string,
  params?: {
    source?: "all" | AdminInboxSource;
    status?: string;
    kind?: string;
    q?: string;
    limit?: number;
    cursor?: string;
  },
) {
  const qs = new URLSearchParams();
  if (params?.source && params.source !== "all") qs.set("source", params.source);
  if (params?.status && params.status !== "all") qs.set("status", params.status);
  if (params?.kind) qs.set("kind", params.kind);
  if (params?.q) qs.set("q", params.q);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.cursor) qs.set("cursor", params.cursor);
  const queryStr = qs.toString();
  return fetchJson<AdminInboxListResponse>(
    `${API_BASE}/admin/inbox${queryStr ? `?${queryStr}` : ""}`,
    {
      headers: { Authorization: `Bearer ${secret.trim()}` },
    },
  );
}

export function fetchAdminInboxDetail(secret: string, id: string) {
  return fetchJson<AdminInboxDetailResponse>(
    `${API_BASE}/admin/inbox/${encodeURIComponent(id)}`,
    {
      headers: { Authorization: `Bearer ${secret.trim()}` },
    },
  );
}

export function patchAdminInboxItem(
  secret: string,
  id: string,
  body: {
    status: string;
    expectedRevision: number;
    reason?: string;
    evidenceRef?: string;
    assignee?: string;
  },
) {
  return fetchJson<AdminInboxDetailResponse & { event: AdminInboxEvent }>(
    `${API_BASE}/admin/inbox/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: adminHeaders(secret),
      body: JSON.stringify(body),
    },
  );
}

export function retryAdminInboxNotify(secret: string, id: string) {
  return fetchJson<{
    ok: true;
    delivered: boolean;
    alreadySent: boolean;
    notification: AdminInboxNotification;
  }>(`${API_BASE}/admin/inbox/${encodeURIComponent(id)}/retry-notify`, {
    method: "POST",
    headers: adminHeaders(secret),
  });
}

export function backfillAdminInboxKv(secret: string) {
  return fetchJson<AdminInboxBackfillResponse>(`${API_BASE}/admin/inbox/backfill-kv`, {
    method: "POST",
    headers: adminHeaders(secret),
  });
}

// ---------- Vault Price-Hike & Outage Watchlist Alerts ----------

export interface VaultAlertItem {
  id: string;
  kind: "price_hike" | "outage_risk" | "price_drop";
  severity: "high" | "medium" | "info";
  domain: string;
  stationName: string;
  title: string;
  detail: string;
  modelSlug?: string;
  modelName?: string;
  oldInCny?: number | null;
  newInCny?: number | null;
  pctDelta?: number | null;
  uptime30d?: number | null;
  occurredAt: string;
}

export interface VaultAlertCheckResponse {
  ok: true;
  checkedCount: number;
  thresholdPct: number;
  truncatedCount: number;
  counts: {
    total: number;
    priceHikes: number;
    outageRisks: number;
    priceDrops: number;
  };
  alerts: VaultAlertItem[];
  stationHealth: Record<
    string,
    {
      domain: string;
      name: string;
      status: string;
      isFlagged: boolean;
      flagReason: string | null;
      uptime30d: number | null;
      medianMs: number | null;
      hbStrip: string | null;
      score: number;
      grade: string;
    }
  >;
  snapshotUpdatedAt: string | null;
  marketSampleHikes: Array<{
    stationName: string;
    maskedDomain: string;
    modelName: string;
    pctDelta: number | null;
    occurredAt: string;
  }>;
}

export interface VaultAlertPrefs {
  enabled: boolean;
  email: string;
  hikeThresholdPct: number;
  notifyOutage: boolean;
  notifyPriceDrop: boolean;
  webhookUrl: string;
  watchedDomains: string[];
  updatedAt: string;
}

export function checkVaultAlerts(
  items: Array<{ domain?: string; siteToken?: string; name?: string }>,
  thresholdPct = 10,
) {
  return fetchJson<VaultAlertCheckResponse>(`${API_BASE}/vault/alerts/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items, thresholdPct }),
  });
}

export function fetchVaultAlertPrefs() {
  return fetchJson<{
    ok: true;
    prefs: VaultAlertPrefs;
  }>(`${API_BASE}/vault/alerts/prefs`);
}

export function saveVaultAlertPrefs(prefs: Partial<VaultAlertPrefs>) {
  return fetchJson<{ ok: true; prefs: VaultAlertPrefs }>(`${API_BASE}/vault/alerts/prefs`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(prefs),
  });
}

export interface VaultAlertTestResponse {
  ok: boolean;
  delivered: boolean;
  provider: "feishu" | "wecom" | "dingtalk" | "generic";
  httpStatus: number;
  message: string;
  error?: string;
}

export function testVaultAlertWebhook(webhookUrl?: string) {
  return fetchJson<VaultAlertTestResponse>(`${API_BASE}/vault/alerts/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(webhookUrl ? { webhookUrl } : {}),
  });
}

// ---------- Anti-Scraping Reveal & Signed Outbound Redirects ----------

export interface RevealSiteResponse {
  ok: true;
  siteToken: string;
  domain: string;
  baseUrl: string;
  registerUrl: string;
  tokenUrl: string;
  goUrl: string;
  goRegisterUrl: string;
  goTokenUrl: string;
  expiresInSec: number;
  remainingMinute?: number;
}

const revealCache = new Map<string, { data: RevealSiteResponse; exp: number }>();

export function isMaskedDomain(value: string | null | undefined): boolean {
  return Boolean(value && value.includes("*"));
}

export function getCachedReveal(tokenOrDomain: string): RevealSiteResponse | null {
  const hit = revealCache.get(tokenOrDomain);
  if (hit && hit.exp > Date.now()) return hit.data;
  return null;
}

export async function revealSite(
  tokenOrDomain: string,
  intent: "visit" | "register" | "token" | "copy_url" | "open_window" = "visit",
): Promise<RevealSiteResponse> {
  const key = tokenOrDomain.trim();
  const cached = getCachedReveal(key);
  if (cached && intent !== "visit" && intent !== "register" && intent !== "token") {
    return cached;
  }
  const res = await fetchJson<RevealSiteResponse>(`${API_BASE}/reveal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(key.startsWith("rp_") ? { token: key, intent } : { domain: key, intent }),
  });
  const exp = Date.now() + Math.max(60, (res.expiresInSec || 300) - 30) * 1000;
  revealCache.set(key, { data: res, exp });
  if (res.siteToken) revealCache.set(res.siteToken, { data: res, exp });
  if (res.domain) revealCache.set(res.domain, { data: res, exp });
  return res;
}

// ---------- Public Governance Transparency & Admin Partner / Governance Log API ----------

export type PartnerRegistryTier = "certified" | "affiliate" | "standard";

export interface PartnerEntry {
  domain: string;
  tier: PartnerRegistryTier;
  affiliateEnabled: boolean;
  affiliateParamName: string;
  affiliateCode: string;
  affiliateUrl: string;
  supportsInvoice: boolean;
  supportsContract: boolean;
  supportsSla: boolean;
  note: string;
  updatedAt: string;
}

export type GovernanceLogAction =
  | "flag"
  | "unflag"
  | "blacklist"
  | "unblacklist"
  | "policy_change"
  | "partner_certified"
  | "affiliate_updated"
  | "appeal_resolved";

export interface GovernanceLogEntry {
  id: string;
  action: GovernanceLogAction;
  targetDomain: string;
  reason: string;
  notifiedTarget: boolean;
  actor: string;
  createdAt: string;
}

export interface PublicGovernanceResponse {
  ok: true;
  updatedAt: string;
  redlinesCount: number;
  algorithm: {
    weights: {
      stability: number;
      latency: number;
      price: number;
      trust: number;
      feature: number;
    };
    extremeLowCapRatio: number;
    extremeLowRiskMultiplier: number;
    selfOperatedBoost: number;
  };
  priceZones: Record<PriceZone, PriceZoneMeta>;
  policySummary: {
    enabled: boolean;
    mode: string;
    marketFloorEnabled: boolean;
    blacklistCount: number;
  };
  partnerStats: {
    certifiedCount: number;
    affiliateCount: number;
    selfOperatedDomains: string[];
  };
  logs: GovernanceLogEntry[];
}

export interface AdminUpsertPartnerPayload {
  tier?: PartnerRegistryTier;
  affiliateEnabled?: boolean;
  affiliateParamName?: string;
  affiliateCode?: string;
  affiliateUrl?: string;
  supportsInvoice?: boolean;
  supportsContract?: boolean;
  supportsSla?: boolean;
  note?: string;
  notifiedTarget?: boolean;
}

export interface AdminCreateGovernanceLogPayload {
  action: GovernanceLogAction;
  targetDomain: string;
  reason: string;
  notifiedTarget?: boolean;
}

export function fetchPublicGovernance() {
  return fetchJson<PublicGovernanceResponse>(`${API_BASE}/governance/public`);
}

export function fetchGovernancePipelineStatus(): Promise<{ ok: true; manifest: PipelineManifest | null }> {
  return fetchJson<{ ok: true; manifest: PipelineManifest | null }>(`${API_BASE}/governance/pipeline-status`);
}

export function adminListPartners(adminSecret: string) {
  return fetchJson<{ ok: true; items: PartnerEntry[] }>(`${API_BASE}/admin/partners`, {
    headers: { Authorization: `Bearer ${adminSecret.trim()}` },
  });
}

export function adminUpsertPartner(
  adminSecret: string,
  domain: string,
  payload: AdminUpsertPartnerPayload,
) {
  return fetchJson<{ ok: true; item: PartnerEntry }>(
    `${API_BASE}/admin/partners/${encodeURIComponent(domain.trim().toLowerCase())}`,
    {
      method: "PUT",
      headers: adminHeaders(adminSecret),
      body: JSON.stringify(payload),
    },
  );
}

export function adminDeletePartner(adminSecret: string, domain: string) {
  return fetchJson<{ ok: true; deleted: boolean }>(
    `${API_BASE}/admin/partners/${encodeURIComponent(domain.trim().toLowerCase())}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminSecret.trim()}` },
    },
  );
}

export interface GatewayPartnerAdminItem {
  code: string;
  displayName: string;
  channelType: string;
  status: "active" | "paused" | "revoked";
  attributionWindowDays: number;
  expiresAt: string | null;
  notes: string | null;
  activeBoundUsers: number;
  landingUrl: string;
  inviteUrl: string;
  inviteCode: string;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayPartnerUpsertPayload {
  code: string;
  displayName: string;
  channelType?: string;
  status?: "active" | "paused" | "revoked";
  attributionWindowDays?: number;
  expiresAt?: string | null;
  notes?: string | null;
}

export interface GatewayPartnerStatementBreakdownRow {
  modelId: string;
  tier: string;
  commissionBps: number;
  settledOrders: number;
  activePayingUsers: number;
  paidRevenueMicro: number;
  paidRevenueCny: number;
  payableCommissionMicro: number;
  payableCommissionCny: number;
  pendingCostAuditCommissionMicro: number;
  pendingCostAuditCommissionCny: number;
  tierEstimatedCommissionMicro?: number;
  tierEstimatedCommissionCny?: number;
  unpricedRevenueMicro: number;
  unpricedRevenueCny: number;
}

export interface GatewayPartnerStatementResponse {
  ok: true;
  month: string;
  timezone: string;
  windowUtc: { startUtc: string; endUtc: string };
  partner: {
    code: string;
    displayName: string;
    channelType: string;
    status: string;
    totalBoundUsers: number;
    newBoundUsersInMonth: number;
  };
  summary: {
    paidRevenueMicro: number;
    paidRevenueCny: number;
    pricedRevenueMicro: number;
    pricedRevenueCny: number;
    unpricedRevenueMicro: number;
    unpricedRevenueCny: number;
    payableCommissionMicro: number;
    payableCommissionCny: number;
    pendingCostAuditCommissionMicro: number;
    pendingCostAuditCommissionCny: number;
    tierEstimatedCommissionMicro?: number;
    tierEstimatedCommissionCny?: number;
  };
  deductionAudit: {
    adminCreditMicro: number;
    adminCreditCny: number;
    adminDebitMicro: number;
    adminDebitCny: number;
    usageRefundMicro: number;
    usageRefundCny: number;
    note: string;
  };
  unmappedModels: string[];
  breakdown: GatewayPartnerStatementBreakdownRow[];
}

export interface GatewayPartnerTierItem {
  modelId: string;
  tier: "high" | "mid" | "thin" | "excluded";
  commissionBps: number;
  note: string | null;
  updatedAt?: string;
}

export function adminListGatewayPartners(adminSecret: string) {
  return fetchJson<{ ok: true; partners: GatewayPartnerAdminItem[] }>(`${API_BASE}/admin/gateway/partners`, {
    headers: { Authorization: `Bearer ${adminSecret.trim()}` },
  });
}

export function adminUpsertGatewayPartner(adminSecret: string, payload: GatewayPartnerUpsertPayload) {
  return fetchJson<{ ok: true; partner: GatewayPartnerAdminItem }>(`${API_BASE}/admin/gateway/partners`, {
    method: "POST",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify(payload),
  });
}

export function adminGetGatewayPartnerStatement(adminSecret: string, code: string, month?: string) {
  const qs = month && month.trim() ? `?month=${encodeURIComponent(month.trim())}` : "";
  return fetchJson<GatewayPartnerStatementResponse>(
    `${API_BASE}/admin/gateway/partners/${encodeURIComponent(code.trim().toLowerCase())}/statement${qs}`,
    {
      headers: { Authorization: `Bearer ${adminSecret.trim()}` },
    },
  );
}

export function adminListGatewayPartnerTiers(adminSecret: string) {
  return fetchJson<{ ok: true; tiers: GatewayPartnerTierItem[] }>(`${API_BASE}/admin/gateway/partner-tiers`, {
    headers: { Authorization: `Bearer ${adminSecret.trim()}` },
  });
}

export function adminUpsertGatewayPartnerTier(
  adminSecret: string,
  modelId: string,
  payload: { tier: "high" | "mid" | "thin" | "excluded"; commissionBps: number; note?: string | null },
) {
  return fetchJson<{ ok: true; item: GatewayPartnerTierItem }>(
    `${API_BASE}/admin/gateway/partner-tiers/${encodeURIComponent(modelId.trim())}`,
    {
      method: "PUT",
      headers: adminHeaders(adminSecret),
      body: JSON.stringify(payload),
    },
  );
}

export function adminListGovernanceLogs(adminSecret: string, limit?: number) {
  const qs = limit != null && Number.isFinite(limit) ? `?limit=${encodeURIComponent(String(limit))}` : "";
  return fetchJson<{ ok: true; items: GovernanceLogEntry[] }>(`${API_BASE}/admin/governance-log${qs}`, {
    headers: { Authorization: `Bearer ${adminSecret.trim()}` },
  });
}

export function adminCreateGovernanceLog(
  adminSecret: string,
  payload: AdminCreateGovernanceLogPayload,
) {
  return fetchJson<{ ok: true; item: GovernanceLogEntry }>(`${API_BASE}/admin/governance-log`, {
    method: "POST",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify(payload),
  });
}

export interface AdminRateQueueItem {
  domain: string;
  name: string;
  score: number;
  rank: number;
  storedTopupPrice: number | null;
  rateFlag: string;
  rateExtracted: number | null;
  inFlagshipTop30: boolean;
  flagshipTop30Models: string[];
  flagshipModelsCount: number;
  minTopupCny: number | null;
  payMethods: string[];
  noticeExcerpt: string | null;
  systemLabel: string | null;
}

export interface AdminLiveRateOverrideItem {
  domain: string;
  name: string;
  rank: number | null;
  storedTopupPrice: number | null;
  rateCny: number;
  minTopupCny: number | null;
  payments: string[];
  trialBonus: string | null;
  grade: "L-A" | "L-B";
  source: "admin_free_account" | "admin_panel" | "crowd_consensus";
  verifiedBy: string;
  verifiedAt: string;
  note: string;
}

export interface AdminRateQueueResponse {
  ok: true;
  summary: {
    flagshipTop30Pending: number;
    top1000Pending: number;
    liveOverridesCount: number;
    overridesVersion: string;
    kvEnabled: boolean;
  };
  queue: AdminRateQueueItem[];
  totalMatching: number;
  overrides: AdminLiveRateOverrideItem[];
}

export function fetchAdminRateQueue(
  adminSecret: string,
  params?: { q?: string; flag?: string; limit?: number },
): Promise<AdminRateQueueResponse> {
  const sp = new URLSearchParams();
  if (params?.q) sp.set("q", params.q);
  if (params?.flag) sp.set("flag", params.flag);
  if (params?.limit != null) sp.set("limit", String(params.limit));
  const qs = sp.toString() ? `?${sp.toString()}` : "";
  return fetchJson<AdminRateQueueResponse>(`${API_BASE}/admin/rate-queue${qs}`, {
    headers: { Authorization: `Bearer ${adminSecret.trim()}` },
  });
}

export function upsertAdminRateOverride(
  adminSecret: string,
  domain: string,
  payload: {
    rateCny: number;
    minTopupCny?: number | null;
    payments?: string[];
    trialBonus?: string | null;
    note?: string;
    evidenceRef: string;
    grade: "L-A" | "L-B";
  },
) {
  return fetchJson<{
    ok: true;
    domain: string;
    override: AdminLiveRateOverrideItem;
    version: string;
  }>(`${API_BASE}/admin/rate-overrides/${encodeURIComponent(domain)}`, {
    method: "PUT",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify(payload),
  });
}

export function deleteAdminRateOverride(adminSecret: string, domain: string) {
  return fetchJson<{ ok: true; domain: string; removed: boolean; version: string }>(
    `${API_BASE}/admin/rate-overrides/${encodeURIComponent(domain)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminSecret.trim()}` },
    },
  );
}

export interface RequestEnrichResponse {
  ok: true;
  domain?: string;
  queued: boolean;
  alreadyQueued: boolean;
  tier: "demand" | "demand_explicit" | "urgent";
  requestCount24h: number;
  fieldsNeeded: string[];
  etaHint: string;
  reason?: string;
}

export function requestSiteEnrich(
  domainOrToken: string,
  fieldsNeeded?: string[],
): Promise<RequestEnrichResponse> {
  const payload =
    Array.isArray(fieldsNeeded) && fieldsNeeded.length > 0 ? { fieldsNeeded } : {};
  return fetchJson<RequestEnrichResponse>(
    `${API_BASE}/sites/${encodeURIComponent(domainOrToken)}/request-enrich`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
}

export interface QualitySloResponse {
  ok: true;
  source?: "snapshot" | "live_fallback";
  generatedAt?: string;
  dataVersion?: string | null;
  corpus?: {
    totalIndexed: number;
    activeGateways: number;
    pricedStations: number;
    verifiedStations: number;
    evidenceStations: number;
  };
  completeness?: {
    avgScore: number;
    highCompletenessCount: number;
    lowCompletenessCount: number;
  };
  coverage?: {
    gate1Pct: number;
    rateVerifiedPct: number;
    minTopupPct: number;
    payMethodsPct: number;
    supportPct: number;
    noticePct: number;
  };
  [key: string]: unknown;
}

export function fetchQualitySlo(): Promise<QualitySloResponse> {
  return fetchJson<QualitySloResponse>(`${API_BASE}/quality/slo`);
}

// ---------- Admin Enterprise Procurement Workbench ----------

export type ProcurementCategory = "image" | "video" | "text";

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

export type ProcurementStage =
  | "shortlisted"
  | "stage25_verified"
  | "gate2_approved"
  | "pilot_testing"
  | "gate3_primary"
  | "gate3_backup"
  | "trap_rejected";

export interface ProcurementTrapItem {
  domain: string;
  surfaceQuote: string;
  realFinding: string;
  action: string;
}

export interface ProcurementProjectSummary {
  id: string;
  modelSlug: string;
  title: string;
  category: ProcurementCategory;
  runId: string;
  unitLabel: string;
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
  domainCounts?: Record<DomainVerdict, number>;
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

export interface ProcurementCandidateRow {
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
  publicTelemetry?: PublicStationTelemetry | null;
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
  domainEvaluation?: ServerDomainEvaluation;
  rateGradeCode?: RateGradeCode;
}

export type ProcurementRow = ProcurementCandidateRow;

export interface AdminProcurementWorkspaceResponse {
  ok: true;
  generatedAt: string;
  stateUpdatedAt: string;
  projects: ProcurementProjectSummary[];
  activeProject: ProcurementProjectSummary | null;
  rows: ProcurementCandidateRow[];
  summary?: {
    domainCounts?: Record<DomainVerdict, number>;
  };
}

export type ProcurementProjectResponse = AdminProcurementWorkspaceResponse;

export function fetchAdminProcurement(adminSecret: string, projectId?: string) {
  const qs = projectId ? `?project=${encodeURIComponent(projectId)}` : "";
  return fetchJson<AdminProcurementWorkspaceResponse>(`${API_BASE}/admin/procurement${qs}`, {
    headers: { Authorization: `Bearer ${adminSecret.trim()}` },
  });
}

export function upsertAdminProcurementProject(
  adminSecret: string,
  projectId: string,
  payload: Partial<{
    modelSlug: string;
    title: string;
    category: ProcurementCategory;
    unitLabel: string;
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
    runId: string;
    activeStationsCount: number;
    seedRows: Array<Record<string, unknown>>;
  }>,
) {
  return fetchJson<AdminProcurementWorkspaceResponse>(
    `${API_BASE}/admin/procurement/projects/${encodeURIComponent(projectId)}`,
    {
      method: "PUT",
      headers: adminHeaders(adminSecret),
      body: JSON.stringify(payload),
    },
  );
}

export function deleteAdminProcurementProject(adminSecret: string, projectId: string) {
  return fetchJson<AdminProcurementWorkspaceResponse>(
    `${API_BASE}/admin/procurement/projects/${encodeURIComponent(projectId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminSecret.trim()}` },
    },
  );
}

export function upsertAdminProcurementDecision(
  adminSecret: string,
  projectId: string,
  domain: string,
  payload: Partial<{
    stage: ProcurementStage;
    groupOverride: string | null;
    rawModelOverride: string | null;
    kindOverride: "call" | "token";
    verifiedUnitCny: number | null;
    verifiedOutputCny: number | null;
    verifiedRateCny: number | null;
    minTopupCny: number | null;
    payMethods: string | null;
    testKeyReady: boolean;
    testKeyGroup: string | null;
    pilotBudgetCny: number | null;
    billDriftPct: number | null;
    productionChannelId: string | null;
    contactOverride: string | null;
    adminNote: string | null;
    syncLiveRateOverride: boolean;
  }>,
) {
  return fetchJson<AdminProcurementWorkspaceResponse>(
    `${API_BASE}/admin/procurement/decisions/${encodeURIComponent(projectId)}/${encodeURIComponent(domain)}`,
    {
      method: "PUT",
      headers: adminHeaders(adminSecret),
      body: JSON.stringify(payload),
    },
  );
}

export function batchAdminProcurementStage(
  adminSecret: string,
  payload: {
    projectId: string;
    domains: string[];
    stage: ProcurementStage;
    pilotBudgetCny?: number | null;
    adminNote?: string;
  },
) {
  return fetchJson<AdminProcurementWorkspaceResponse & { updatedCount: number }>(
    `${API_BASE}/admin/procurement/batch-stage`,
    {
      method: "POST",
      headers: adminHeaders(adminSecret),
      body: JSON.stringify(payload),
    },
  );
}

export function deleteAdminProcurementDecision(adminSecret: string, projectId: string, domain: string) {
  return fetchJson<AdminProcurementWorkspaceResponse>(
    `${API_BASE}/admin/procurement/decisions/${encodeURIComponent(projectId)}/${encodeURIComponent(domain)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminSecret.trim()}` },
    },
  );
}

export interface LivePostLoginGroupPrice {
  group: string;
  ratio: number;
  effectiveCallCny: number | null;
  effectiveInCny: number | null;
  effectiveOutCny: number | null;
  cacheReadCny?: number | null;
}

export interface LivePostLoginPricingRow {
  modelName: string;
  kind: "call" | "token";
  quotaType: number;
  enableGroups: string[];
  usableInAccount: boolean;
  bestGroup: string;
  groupRatio: number;
  modelPriceUsd: number | null;
  modelRatio: number | null;
  completionRatio: number | null;
  billingExpr: string;
  isDefault375Trap: boolean;
  effectiveCallCny: number | null;
  effectiveInCny: number | null;
  effectiveOutCny: number | null;
  cacheReadCny?: number | null;
  longContextNote?: string;
  groupPrices?: LivePostLoginGroupPrice[];
}

export interface LivePostLoginScreenshotItem {
  runId: string;
  subdir: "shots" | "root";
  file: string;
  label: string;
  sizeKb: number;
}

export interface LivePostLoginInspectResponse {
  ok: boolean;
  domain: string;
  effectiveOrigin?: string;
  systemName?: string;
  loginOk: boolean;
  autoRegistered?: boolean;
  captchaRequired?: boolean;
  hasVaultAccount?: boolean;
  usernameHint?: string | null;
  reason?: string;
  fetchedAt?: string;
  loginUrl: string;
  account?: {
    username: string;
    userId: number | string | null;
    assignedGroup: string;
    balanceCny: number;
    usedCny: number;
    requestCount: number;
  };
  wallet?: {
    walletRateCnyPerUsd: number;
    quotaPerUnit: number;
    topUpLink: string | null;
    turnstileCheck: boolean;
    emailVerification: boolean;
  };
  usableGroups?: Array<{
    group: string;
    description: string;
    ratio: number;
  }>;
  totalModelsCount?: number;
  matchedModels?: LivePostLoginPricingRow[];
  catalogModels?: LivePostLoginPricingRow[];
  tokens?: Array<{
    id: number | string | null;
    name: string;
    group: string;
    status: number;
    unlimitedQuota: boolean;
    remainQuotaCny: number;
    keyMasked: string;
  }>;
  screenshots?: LivePostLoginScreenshotItem[];
}

const LOCAL_PROC_BRIDGE_ORIGIN = "http://127.0.0.1:8791";

function isLocalDevHost(): boolean {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1";
}

function localProcUrl(path: string): string {
  return isLocalDevHost() ? path : `${LOCAL_PROC_BRIDGE_ORIGIN}${path}`;
}

async function localProcFetch(
  adminSecret: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  const tok = adminSecret.trim();
  if (tok) {
    if (!headers.has("Authorization")) headers.set("Authorization", `Bearer ${tok}`);
    if (!headers.has("X-RP-Auth")) headers.set("X-RP-Auth", tok);
  }
  return fetch(localProcUrl(path), { ...init, headers });
}

export async function inspectProcurementCandidateLive(
  adminSecret: string,
  payload: {
    domain: string;
    projectId: string;
    modelSlug: string;
    username?: string;
    password?: string;
  },
): Promise<LivePostLoginInspectResponse> {
  try {
    const res = await localProcFetch(adminSecret, "/api/local-proc/live-inspect", {
      method: "POST",
      headers: adminHeaders(adminSecret),
      body: JSON.stringify(payload),
    });
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      const data = (await res.json()) as LivePostLoginInspectResponse & { error?: string };
      if (res.ok && data.ok) {
        if (data.loginOk && !isLocalDevHost()) {
          // Best-effort sync sanitized snapshot (no password/cookie/raw key) to cloud admin KV
          void fetch(
            `${API_BASE}/admin/procurement/inspect-cache/${encodeURIComponent(payload.domain.trim().toLowerCase())}`,
            {
              method: "PUT",
              headers: adminHeaders(adminSecret),
              body: JSON.stringify({
                ...data,
                screenshots: [],
              }),
            },
          ).catch(() => {});
        }
        return data;
      }
      if (res.status !== 404) {
        throw new Error(data.error || data.reason || `HTTP ${res.status}`);
      }
    }
  } catch (err) {
    // Only fall back to cloud cache on network/bridge-offline errors unless manual login was explicitly submitted
    if (payload.username) {
      throw err instanceof Error ? err : new Error("本地登录探针桥未启动（请确认 tools/procurement_live_bridge.py 运行在 8791 端口）");
    }
  }

  // Cloud admin cache / D1 L1 fallback (works from any device when local bridge is offline)
  const qs = new URLSearchParams();
  if (payload.modelSlug) qs.set("modelSlug", payload.modelSlug);
  const cloudRes = await fetch(
    `${API_BASE}/admin/procurement/inspect-cache/${encodeURIComponent(payload.domain.trim().toLowerCase())}${qs.toString() ? `?${qs.toString()}` : ""}`,
    { headers: adminHeaders(adminSecret) },
  );
  const cloudCt = cloudRes.headers.get("content-type") || "";
  if (!cloudCt.includes("application/json")) {
    throw new Error("本地 8791 探针桥离线且云端缓存不可用");
  }
  const cloudData = (await cloudRes.json()) as LivePostLoginInspectResponse & { error?: string };
  if (!cloudRes.ok || !cloudData.ok) {
    throw new Error(cloudData.error || cloudData.reason || `HTTP ${cloudRes.status}`);
  }
  return cloudData;
}

export async function openProcurementLoggedInBrowser(
  adminSecret: string,
  domain: string,
  targetView: "pricing" | "topup" | "token" | "overview" = "pricing",
): Promise<{ ok: boolean; launched?: boolean; message?: string }> {
  const res = await localProcFetch(adminSecret, "/api/local-proc/open-browser", {
    method: "POST",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify({ domain, targetView }),
  });
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("application/json")) {
    throw new Error("local_bridge_offline");
  }
  const data = (await res.json()) as { ok: boolean; launched?: boolean; message?: string; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export interface LiveCreateTokenResponse {
  ok: boolean;
  domain?: string;
  effectiveOrigin?: string;
  token?: {
    id: number | string | null;
    name: string;
    group: string;
    status: number;
    unlimitedQuota: boolean;
    remainQuotaCny: number;
    keyMasked: string;
    savedToVault?: boolean;
  };
  error?: string;
}

export interface LiveExportChannelResponse {
  ok: boolean;
  domain?: string;
  upstreamGroup?: string;
  keyMasked?: string;
  channelJson?: Record<string, unknown>;
  error?: string;
}

export interface LiveProbeModelResponse {
  ok: boolean;
  domain?: string;
  model?: string;
  protocol?: string;
  upstreamGroup?: string;
  keyMasked?: string;
  runsAttempted?: number;
  successCount?: number;
  successRatePct?: number;
  avgTtftMs?: number | null;
  avgTotalMs?: number | null;
  avgTps?: number | null;
  returnedModels?: string[];
  attempts?: Array<{
    index: number;
    ok: boolean;
    httpStatus: number;
    ttftMs: number | null;
    totalMs: number;
    tps: number | null;
    returnedModel: string | null;
    promptTokens: number;
    completionTokens: number;
    preview: string;
    error: string | null;
  }>;
  billingCheck?: {
    walletRateCnyPerUsd: number;
    matchedLogCount: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    totalBilledCny: number;
    logs: Array<{
      createdAt: number;
      modelName: string;
      group: string;
      promptTokens: number;
      completionTokens: number;
      quota: number;
      billedCny: number;
      useTimeSec: number | null;
      isStream: boolean;
    }>;
  };
  error?: string;
}

export async function createProcurementStationToken(
  adminSecret: string,
  payload: {
    domain: string;
    group: string;
    name?: string;
    quotaCny?: number;
    unlimitedQuota?: boolean;
  },
): Promise<LiveCreateTokenResponse> {
  const res = await localProcFetch(adminSecret, "/api/local-proc/create-token", {
    method: "POST",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as LiveCreateTokenResponse;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function exportProcurementNewApiChannel(
  adminSecret: string,
  payload: {
    domain: string;
    tokenId?: number | string | null;
    group?: string;
    models?: string[];
    channelType?: number;
  },
): Promise<LiveExportChannelResponse> {
  const res = await localProcFetch(adminSecret, "/api/local-proc/export-channel", {
    method: "POST",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as LiveExportChannelResponse;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function probeProcurementStationModel(
  adminSecret: string,
  payload: {
    domain: string;
    model: string;
    group?: string;
    tokenId?: number | string | null;
    runs?: number;
    protocol?: "auto" | "openai" | "anthropic";
  },
): Promise<LiveProbeModelResponse> {
  const res = await localProcFetch(adminSecret, "/api/local-proc/probe-model", {
    method: "POST",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as LiveProbeModelResponse;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchProcurementScreenshotBlobUrl(
  adminSecret: string,
  shot: LivePostLoginScreenshotItem,
  domain: string,
): Promise<string> {
  const qs = new URLSearchParams({
    run: shot.runId,
    domain,
    subdir: shot.subdir,
    file: shot.file,
  });
  const res = await localProcFetch(adminSecret, `/api/local-proc/screenshot?${qs.toString()}`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export interface RelayCompareModelSearchHit {
  slug: string;
  displayName: string;
  family: string;
  stationCount: number;
  officialInCny: number | null;
  officialOutCny: number | null;
  medianMonthlyCny: number | null;
  hasMarketSnap: boolean;
}

export async function searchRelayCompareModels(
  adminSecret: string,
  query: string,
): Promise<{ ok: boolean; items: RelayCompareModelSearchHit[] }> {
  const qs = new URLSearchParams({ q: query });
  const res = await localProcFetch(adminSecret, `/api/local-proc/search-models?${qs.toString()}`);
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("application/json")) {
    throw new Error("local_bridge_offline");
  }
  const data = (await res.json()) as { ok: boolean; items: RelayCompareModelSearchHit[]; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function createDynamicModelProcurement(
  adminSecret: string,
  payload: {
    slug: string;
    title: string;
    category: ProcurementCategory;
    officialCallCny?: number | null;
    officialInputCny?: number | null;
    officialOutputCny?: number | null;
    maxCallCny?: number | null;
    maxInputCny?: number | null;
    maxOutputCny?: number | null;
    monthlyVolume?: number;
    liveSweep?: boolean;
  },
): Promise<{
  ok: boolean;
  projectId: string;
  runId: string;
  activeStationsCount: number;
  shortlistedCount: number;
  seedRows: Array<Record<string, unknown>>;
}> {
  const res = await localProcFetch(adminSecret, "/api/local-proc/create-model-project", {
    method: "POST",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify(payload),
  });
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("application/json")) {
    throw new Error("local_bridge_offline");
  }
  const data = (await res.json()) as {
    ok: boolean;
    projectId: string;
    runId: string;
    activeStationsCount: number;
    shortlistedCount: number;
    seedRows: Array<Record<string, unknown>>;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function importExistingProcurementAccounts(
  adminSecret: string,
  payload: {
    linesText?: string;
    commonUsername?: string;
    commonPassword?: string;
    targetDomains?: string[];
  },
): Promise<{
  ok: boolean;
  attempted: number;
  loggedInCount: number;
  results: Array<{ domain: string; status: string; detail?: string }>;
}> {
  const res = await localProcFetch(adminSecret, "/api/local-proc/import-accounts", {
    method: "POST",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify(payload),
  });
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("application/json")) {
    throw new Error("local_bridge_offline");
  }
  const data = (await res.json()) as {
    ok: boolean;
    attempted: number;
    loggedInCount: number;
    results: Array<{ domain: string; status: string; detail?: string }>;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export interface AssistedQueueCandidateItem {
  domain: string;
  category: string;
  projects: number;
  systemName: string;
  loggedIn: boolean;
  prepared: {
    username: string;
    password: string;
    email: string;
  };
}

export interface AssistedQueueStatus {
  running: boolean;
  total?: number;
  activeIndex?: number;
  currentDomain?: string | null;
  savedCount?: number;
  results?: Array<{ domain: string; status: string; username?: string; hasToken?: boolean }>;
}

export async function fetchAssistedOnboardingQueue(
  adminSecret: string,
  params?: { domains?: string[]; email?: string },
): Promise<{
  ok: boolean;
  items: AssistedQueueCandidateItem[];
  queueState: AssistedQueueStatus;
  defaultEmail: string;
}> {
  const qs = new URLSearchParams();
  if (params?.domains?.length) qs.set("domains", params.domains.join(","));
  if (params?.email) qs.set("email", params.email);
  const res = await localProcFetch(adminSecret, `/api/local-proc/assisted-queue?${qs.toString()}`);
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("application/json")) {
    throw new Error("local_bridge_offline");
  }
  const data = (await res.json()) as {
    ok: boolean;
    items: AssistedQueueCandidateItem[];
    queueState: AssistedQueueStatus;
    defaultEmail: string;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function startAssistedOnboardingQueue(
  adminSecret: string,
  payload: {
    domains: string[];
    customEmail?: string;
    openGmail?: boolean;
  },
): Promise<{
  ok: boolean;
  started: boolean;
  total: number;
  queueState: AssistedQueueStatus;
  message: string;
}> {
  const res = await localProcFetch(adminSecret, "/api/local-proc/start-assisted-queue", {
    method: "POST",
    headers: adminHeaders(adminSecret),
    body: JSON.stringify(payload),
  });
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("application/json")) {
    throw new Error("local_bridge_offline");
  }
  const data = (await res.json()) as {
    ok: boolean;
    started: boolean;
    total: number;
    queueState: AssistedQueueStatus;
    message: string;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export interface PoolChatChannel {
  id?: string;
  label: string;
  baseUrl: string;
  apiKey: string;
  modelName: string;
  protocol?: "openai" | "anthropic";
}

export interface PoolChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface PoolChatAttempt {
  label: string;
  domain: string;
  modelName: string;
  ok: boolean;
  httpStatus: number;
  elapsedMs: number;
  error?: string;
}

export interface PoolChatResponse {
  ok: boolean;
  reply?: string;
  usedChannel?: {
    label: string;
    domain: string;
    modelName: string;
    protocol: "openai" | "anthropic";
  };
  returnedModel?: string | null;
  elapsedMs?: number;
  usage?: {
    inputTokens: number | null;
    outputTokens: number | null;
  };
  attempts: PoolChatAttempt[];
  error?: string;
  message?: string;
}

export async function runPoolChat(req: {
  channels: PoolChatChannel[];
  messages: PoolChatMessage[];
  maxTokens?: number;
  temperature?: number;
}): Promise<PoolChatResponse> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/playground/pool-chat`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "X-RP-Client": "web-v2",
      },
      body: JSON.stringify(req),
    });
  } catch (networkErr) {
    const rawMsg = networkErr instanceof Error ? networkErr.message : String(networkErr || "");
    const friendly =
      /failed to fetch|load failed|networkerror|network request failed/i.test(rawMsg)
        ? "网络连接暂时中断，请检查网络或代理后重试"
        : rawMsg || "网络请求失败，请稍后重试";
    throw new ApiError(friendly, 0, "network_error");
  }

  const data = (await res.json().catch(() => null)) as PoolChatResponse | null;
  if (!res.ok || !data) {
    const code = (data && data.error) || `http_${res.status}`;
    const msg = (data && (data.message || data.error)) || `请求失败 (${res.status})`;
    throw new ApiError(msg, res.status, code);
  }
  return data;
}

export function adminCollection<T>(secret: string, domain?: string) {
  return fetchJson<T>(API_BASE + "/admin/collection" + (domain ? "/queue" : ""), {
    method: domain ? "POST" : "GET",
    headers: { Authorization: "Bearer " + secret.trim(), "Content-Type": "application/json" },
    body: domain ? JSON.stringify({domain}) : undefined,
  });
}
