import type { MarketResponse, SiteDetailResponse } from "@relay/shared";

const API_BASE = "/api/v1";

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => null)) as T & { ok?: boolean; error?: string } | null;
  if (!res.ok || !data) {
    throw new Error((data && "error" in data && String(data.error)) || `请求失败 (${res.status})`);
  }
  return data;
}

export interface MarketQueryParams {
  model: string;
  sort: string;
  dir?: string;
  budget?: string;
  onlyVerified?: boolean;
  onlyFree?: boolean;
  onlyWeb?: boolean;
  onlyClean?: boolean;
  q?: string;
  page?: number;
  pageSize?: number;
}

export function fetchMarket(p: MarketQueryParams): Promise<MarketResponse> {
  const qs = new URLSearchParams();
  qs.set("model", p.model);
  qs.set("sort", p.sort);
  if (p.dir) qs.set("dir", p.dir);
  if (p.budget) qs.set("budget", p.budget);
  if (p.onlyVerified) qs.set("onlyVerified", "1");
  if (p.onlyFree) qs.set("onlyFree", "1");
  if (p.onlyWeb) qs.set("onlyWeb", "1");
  if (p.onlyClean) qs.set("onlyClean", "1");
  if (p.q) qs.set("q", p.q);
  qs.set("page", String(p.page || 1));
  qs.set("pageSize", String(p.pageSize || 20));
  return fetchJson<MarketResponse>(`${API_BASE}/market?${qs.toString()}`);
}

export function fetchSiteDetail(domain: string): Promise<SiteDetailResponse> {
  return fetchJson<SiteDetailResponse>(`${API_BASE}/sites/${encodeURIComponent(domain)}`);
}

export interface SiteQuotesResponse {
  ok: true;
  domain: string;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: Array<{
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
  }>;
}

export function fetchSiteQuotes(domain: string, opts: { q?: string; group?: string; lane?: string; page?: number }) {
  const qs = new URLSearchParams();
  if (opts.q) qs.set("q", opts.q);
  if (opts.group && opts.group !== "all") qs.set("group", opts.group);
  if (opts.lane && opts.lane !== "all") qs.set("lane", opts.lane);
  qs.set("page", String(opts.page || 1));
  return fetchJson<SiteQuotesResponse>(`${API_BASE}/sites/${encodeURIComponent(domain)}/quotes?${qs.toString()}`);
}

export interface SiteHistoryResponse {
  ok: true;
  domain: string;
  priceSeries: Array<{ modelSlug: string; label: string; points: Array<{ day: string; price: number }> }>;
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
  stations: Array<{ domain: string; name: string; grade: string; score: number; uptime_30d: number | null; traffic_rank: number | null }>;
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
  }>;
}

export function fetchModelDetail(slug: string, opts: { sort?: string; onlyClean?: boolean; onlyVerified?: boolean; page?: number }) {
  const qs = new URLSearchParams();
  if (opts.sort) qs.set("sort", opts.sort);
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
  counts: { verified: number; flagged: number; free: number };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: Array<{
    domain: string;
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
  }>;
}

export function fetchTrust(tab: string, page = 1) {
  return fetchJson<TrustResponse>(`${API_BASE}/trust?tab=${encodeURIComponent(tab)}&page=${page}`);
}

export interface CompareResponse {
  ok: true;
  stations: Array<{
    domain: string;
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
  }>;
  models: Array<{ slug: string; canonical: string; display_name: string; official_in_cny: number | null; official_out_cny: number | null }>;
  matrix: Record<string, Record<string, { monthlyCny: number | null; inputCny: number | null; outputCny: number | null; savingsPct: number | null }>>;
}

export function fetchCompare(domains: string[]) {
  return fetchJson<CompareResponse>(`${API_BASE}/compare?s=${encodeURIComponent(domains.join(","))}`);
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
}

export function verifyApiKey(body: { baseUrl: string; apiKey: string; model: string; protocol: "openai" | "anthropic" }) {
  return fetchJson<KeyVerifyResult>(`${API_BASE}/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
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

export interface LeaderboardRow {
  domain: string;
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
  stabilityScore: number;
  trafficRank: number | null;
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
}

export interface LeaderboardResponse {
  ok: true;
  updatedAt?: string | null;
  summary: {
    totalIndexed?: number;
    totalStations: number;
    verifiedCount: number;
    rankedScaleCount: number;
    cacheReadyCount: number;
    stableCount?: number;
  };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  rows: LeaderboardRow[];
}

export function fetchLeaderboard(opts: {
  sort: string;
  onlyVerified?: boolean;
  onlyClean?: boolean;
  onlyFree?: boolean;
  onlyClaudeCode?: boolean;
  onlyCache?: boolean;
  q?: string;
  page?: number;
}) {
  const qs = new URLSearchParams();
  qs.set("sort", opts.sort);
  if (opts.onlyVerified) qs.set("onlyVerified", "1");
  if (opts.onlyClean) qs.set("onlyClean", "1");
  if (opts.onlyFree) qs.set("onlyFree", "1");
  if (opts.onlyClaudeCode) qs.set("onlyClaudeCode", "1");
  if (opts.onlyCache) qs.set("onlyCache", "1");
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
  return fetchJson<{ ok: true; createdAt: string }>(`${API_BASE}/sites/${encodeURIComponent(domain)}/intel`, {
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

export function authRegister(body: {
  username: string;
  displayName: string;
  authProof: string;
  vaultSalt: string;
  vaultCipher?: string | null;
  vaultIv?: string | null;
  siteCount?: number;
}) {
  return fetchJson<AuthSessionResponse>(`${API_BASE}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function authLogin(body: { username: string; authProof: string }) {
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
