import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ArrowUpRight, Building2, Check, ChevronDown, ChevronRight, ChevronUp, Copy, FileCheck2, FlaskConical,
  KeyRound, Megaphone, RotateCcw, Search, ShieldCheck, SlidersHorizontal, Store, Terminal, Zap,
} from "lucide-react";
import {
  fmtSecZh,
  formatRelativeTime,
  resolveModelBrand,
  sanitizeSupplyTrackTitle,
  standardizeGatewayGroup,
  standardizeModelName,
  type SiteDetailResponse,
} from "@relay/shared";
import { SevenGateDetailCard } from "../components/SevenGateStrip";
import { SevenGateBar, OfficialPriceScaleBar, SevenDimSparkBars, LatencyBadge, HeartbeatBarChart } from "../components/MarketDataVisuals";
import { V3WorkspaceFrame, V3PageHeader, V3SectionHeader, V3SegmentedControl, V3EmptyState } from "../components/V3Primitives";
import { SideDrawer as Drawer, SideDrawerTabs, DRAWER_SCROLL_AREA as scrollArea } from "../components/SideDrawer";
import { StabilityMeter } from "../components/StabilityMeter";
import { SelfApiConsolePanel, type SelfApiConsoleHandle } from "../components/SelfApiConsolePanel";
import { TOOL_INTENT_PRESETS, type ToolIntentId } from "../lib/scenePresets";
import {
  ApiError,
  fetchModelDetail,
  fetchModelsCatalog,
  fetchSiteDetail,
  fetchSiteQuotes,
  type ModelsCatalogRow,
  type SelfApiSupplyPool,
  type SiteDetailWithSupplyResponse,
  type SiteQuotesResponse,
} from "../lib/api";
import {
  fetchSelfApiLiveStatus,
  fetchSelfApiProviders,
  type DirectProviderSummary,
  type SelfApiAnnouncement,
} from "../lib/selfApiClient";
import { normalizeRelayOrigin } from "../lib/clientConfigTemplates";
import { appStore, useAppStore } from "../lib/store";

const DOMAIN = "agentied.top";
const ORIGIN = `https://${DOMAIN}`;
const BASE = `${ORIGIN}/v1`;
const SIGNUP = `${ORIGIN}/?utm_source=relayprice&utm_medium=onekey&utm_campaign=zero_hop`;

type ProviderCtx = {
  slug: string;
  name: string;
  domain: string;
  origin: string;
  baseUrl: string;
  signupUrl: string;
  isSelfOperated: boolean;
  quotaPerCny: number;
};

const DEFAULT_PROVIDER_CTX: ProviderCtx = {
  slug: "agentied",
  name: "Agentied API",
  domain: DOMAIN,
  origin: ORIGIN,
  baseUrl: BASE,
  signupUrl: SIGNUP,
  isSelfOperated: true,
  quotaPerCny: 500000,
};

type Quote = SiteQuotesResponse["rows"][number];
type Benchmark = Pick<ModelsCatalogRow, "slug" | "station_count" | "median_monthly_cny" | "official_in_cny">;
type Station = SiteDetailResponse["station"];
type SupplyPool = SelfApiSupplyPool;
type SupplyTrack = SupplyPool["tracks"][number];
type TrustTab = "report" | "health" | "announcements" | "supply";
type GatewayPanel = { kind: "trust"; tab: TrustTab };
type HealthDay = SiteDetailResponse["recentHealthDays"][number];
type Group = Station["groups"][number];
type Probe = NonNullable<SiteDetailResponse["latestVerification"]>;
type Unit = "1M" | "1K";
type Sort = "default" | "monthly" | "savings";
type View = "cards" | "table" | "supply";
type Panel = "overview" | "health" | "api";
type Selection = { row: Quote; routes: Quote[] };
const SERIES = ["Claude", "GPT", "Gemini", "DeepSeek", "Qwen", "GLM", "Kimi", "MiniMax", "Hunyuan"];
const TABS = [["overview", "概览"], ["health", "性能与稳定性"], ["api", "API 接入"]] as const;
const SORTS = [["default", "默认"], ["monthly", "单价 ↑"], ["savings", "省幅 ↓"]] as const;
const card = "border-b border-slate-100 dark:border-slate-800";
const muted = "text-slate-500 dark:text-slate-400";
const ink = "font-semibold text-slate-900 dark:text-slate-100";
const textLink = "font-semibold text-blue-600 hover:underline dark:text-blue-400";
const action = "inline-flex min-h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 shadow-2xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500";
const secondary = `${action} border border-slate-200 bg-white font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:text-blue-300`;
const primary = `${action} bg-blue-600 font-semibold text-white hover:bg-blue-700`;
const segment = "inline-flex items-center rounded-lg bg-slate-100/90 p-0.5 text-[11.5px] dark:bg-slate-800";
function choice(active: boolean) {
  return `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors ${active
    ? "bg-white text-blue-700 shadow-xs dark:bg-slate-700 dark:text-blue-300"
    : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"}`;
}

const PRIVATE_GROUP_RE = /^(?:自用|gptweek-|p-[0-9a-f]{4}|internal|admin)/i;
function isPrivateGroupName(groupName: string) {
  return PRIVATE_GROUP_RE.test(groupName.trim());
}
function isPrivateOrPausedGroup(groupName: string, groupMeta?: Group) {
  return groupMeta?.selectable === false || isPrivateGroupName(groupName);
}

// 只统一分隔符，保留完整版本、变体、日期和命名空间。
function normalizeModelId(value: string) {
  return value.trim().toLowerCase().replace(/(\d)\.(?=\d)/g, "$1-").replace(/[\s_-]+/g, "-");
}
function matchSupplyTrack(modelSlug: string, family: string, tracks: readonly SupplyTrack[] = []) {
  const slug = normalizeModelId(modelSlug);
  if (!slug || !tracks.length) return undefined;
  const exact = tracks.filter(track => normalizeModelId(track.modelSlug) === slug);
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;

  // 仅补全有明确系列和版本的短型号，不用系列名、标题或部分字符串猜测。
  const brand = normalizeModelId(family);
  if (!((brand === "claude" && /^(opus|sonnet|haiku)-\d/.test(slug)) ||
        (brand === "deepseek" && /^v\d/.test(slug)))) return undefined;
  const qualified = tracks.filter(track => normalizeModelId(track.modelSlug) === `${brand}-${slug}`);
  return qualified.length === 1 ? qualified[0] : undefined;
}
function matchLiveTracks(tracks: readonly SupplyTrack[] | undefined, models: Map<string, Selection>) {
  const matches = new Map<SupplyTrack, Selection>();
  if (!tracks?.length) return matches;
  for (const { routes } of models.values()) {
    for (const row of routes) {
      const unitPrice = row.kind === "call" ? row.call_cny : row.input_cny ?? row.output_cny;
      if (row.is_free !== 1 && (unitPrice == null || !Number.isFinite(unitPrice) || unitPrice < 0)) continue;
      const track =
        matchSupplyTrack(row.model_slug, row.family, tracks) ??
        (row.canonical ? matchSupplyTrack(row.canonical, row.family, tracks) : undefined) ??
        matchSupplyTrack(callId(row), row.family, tracks);
      if (track && !matches.has(track)) matches.set(track, { row, routes });
    }
  }
  return matches;
}
function partitionSupplyTracks(tracks: readonly SupplyTrack[] | undefined, available: Map<SupplyTrack, Selection>) {
  const liveTracks: Array<{ track: SupplyTrack; selection: Selection }> = [];
  const unavailableTracks: SupplyTrack[] = [];
  for (const track of tracks ?? []) {
    const selection = available.get(track);
    if (selection) liveTracks.push({ track, selection });
    else unavailableTracks.push(track);
  }
  return { liveTracks, unavailableTracks };
}

function callId(row: Quote) {
  return row.raw_model_name || row.rawModelName || row.canonical || row.model_slug;
}
function routeId(row: Quote) {
  return JSON.stringify([row.model_slug, row.group_name, row.lane, row.kind, callId(row)]);
}
function uniqueRoutes(rows: Quote[]) {
  return Array.from(new Map(rows.map(row => [routeId(row), row])).values());
}
function routeUnitCost(row: Quote): number {
  if (row.kind === "call") {
    return row.call_cny != null && Number.isFinite(row.call_cny) ? row.call_cny : Number.POSITIVE_INFINITY;
  }
  if (row.input_cny != null && Number.isFinite(row.input_cny)) return row.input_cny;
  if (row.output_cny != null && Number.isFinite(row.output_cny)) return row.output_cny;
  return Number.POSITIVE_INFINITY;
}
function compareUnitCost(a: Quote, b: Quote): number {
  const aCost = routeUnitCost(a);
  const bCost = routeUnitCost(b);
  if (aCost === bCost) return 0;
  return aCost < bCost ? -1 : 1;
}
function versionWeight(id: string): number {
  const m = id.match(/(?:^|[-_\s])v?(\d+)(?:[._-](\d+))?/);
  if (!m) return 0;
  return Number(m[1]) * 100 + Number(m[2] ?? 0);
}
function isSecondaryFree(row: Quote) {
  return row.is_free === 1 || row.group_name.includes("福利");
}
function flagshipPriority(row: Quote): number {
  if (isSecondaryFree(row)) return 300;
  if (row.kind === "call") return 200;

  const id = `${row.model_slug} ${row.canonical || ""} ${callId(row)}`.toLowerCase();
  if (/(?:^|[-_.\s/])(image|imagen|veo|video|sora|kling|wan|seedance|seedream|flux|tts|whisper|embedding|rerank)\d*(?:$|[-_.\s/])/.test(id)) {
    return 160;
  }

  // Priority 0: Core flagship per-token models (DeepSeek V4.1 -> Claude Sonnet/Opus -> GPT-6/5 -> Gemini token -> GLM-5 -> Qwen-3 -> Kimi)
  if (/deepseek/.test(id)) {
    if (/v4[._-]?1(?!\d)[._-]?flash/.test(id)) return 10;
    if (/v4[._-]?1(?!\d)/.test(id)) return 11;
    if (/v4(?!\d)/.test(id)) return 12;
    if (/r1(?!\d)|v3(?!\d)/.test(id)) return 16;
    return 18;
  }
  if (/claude/.test(id)) {
    if (/sonnet/.test(id)) return 20;
    if (/opus/.test(id)) return 22;
    if (/fable/.test(id)) return 24;
    if (/haiku/.test(id)) return 28;
    return 29;
  }
  if (/(?:^|[-_\s/])gpt[-_.\s]?(?:6|5)(?!\d)/.test(id)) {
    if (/(?:^|[-_\s/])gpt[-_.\s]?6[._-]?2(?!\d)/.test(id)) return 30;
    if (/(?:^|[-_\s/])gpt[-_.\s]?6[._-]?1(?!\d)/.test(id)) return 32;
    if (/(?:^|[-_\s/])gpt[-_.\s]?6(?!\d)/.test(id)) return 34;
    return 36;
  }
  if (/(?:^|[-_\s/])gemini[-_.\s]?(?:4|3|2\.5)(?!\d)/.test(id)) {
    if (/(?:^|[-_\s/])gemini[-_.\s]?4(?!\d)/.test(id)) return 40;
    if (/(?:^|[-_\s/])gemini[-_.\s]?3(?!\d)/.test(id)) return 42;
    return 44;
  }
  if (/(?:^|[-_\s/])glm[-_.\s]?5(?!\d)/.test(id)) return 50;
  if (/(?:^|[-_\s/])qwen[-_.\s]?3(?!\d)/.test(id)) return 55;
  if (/kimi/.test(id)) return 60;

  // Priority 1: Other per-token non-free models
  return 100;
}
function byDefaultOrder(a: Quote, b: Quote): number {
  const rankDiff = flagshipPriority(a) - flagshipPriority(b);
  if (rankDiff !== 0) return rankDiff;

  if (a.model_slug === b.model_slug) {
    const freeDiff = Number(isSecondaryFree(a)) - Number(isSecondaryFree(b));
    if (freeDiff !== 0) return freeDiff;
    const anomalyDiff = Number(a.is_anomaly === 1) - Number(b.is_anomaly === 1);
    if (anomalyDiff !== 0) return anomalyDiff;
    const caveatDiff = Number(a.lane === "caveat") - Number(b.lane === "caveat");
    if (caveatDiff !== 0) return caveatDiff;
    const costDiff = compareUnitCost(a, b);
    if (costDiff !== 0) return costDiff;
    return Number(a.group_name !== "default") - Number(b.group_name !== "default");
  }

  const anomalyDiff = Number(a.is_anomaly === 1) - Number(b.is_anomaly === 1);
  if (anomalyDiff !== 0) return anomalyDiff;
  const verDiff = versionWeight(b.model_slug) - versionWeight(a.model_slug);
  if (verDiff !== 0) return verDiff;
  return a.model_slug.localeCompare(b.model_slug, "en");
}
function byPrice(a: Quote, b: Quote) {
  const kindDiff = Number(a.kind === "call") - Number(b.kind === "call");
  if (kindDiff !== 0) return kindDiff;
  const costDiff = compareUnitCost(a, b);
  if (costDiff !== 0) return costDiff;
  const aMonthly = a.monthly_cny != null && Number.isFinite(a.monthly_cny) ? a.monthly_cny : Number.POSITIVE_INFINITY;
  const bMonthly = b.monthly_cny != null && Number.isFinite(b.monthly_cny) ? b.monthly_cny : Number.POSITIVE_INFINITY;
  if (aMonthly === bMonthly) return 0;
  return aMonthly < bMonthly ? -1 : 1;
}
function bySavings(a: Quote, b: Quote) {
  const aSav = a.savings_pct != null && Number.isFinite(a.savings_pct) ? a.savings_pct : null;
  const bSav = b.savings_pct != null && Number.isFinite(b.savings_pct) ? b.savings_pct : null;
  if (aSav === bSav) return 0;
  if (aSav == null) return 1;
  if (bSav == null) return -1;
  return bSav - aSav;
}
function catalog(rows: Quote[], sort: Sort) {
  const ordered = sort === "default"
    ? [...rows].sort(byDefaultOrder)
    : [...rows].sort(sort === "monthly" ? byPrice : bySavings);
  const models = new Map<string, Selection>();
  for (const row of ordered) {
    const existing = models.get(row.model_slug);
    if (existing) existing.routes.push(row);
    else models.set(row.model_slug, { row, routes: [row] });
  }
  return { ordered, models };
}

// 只在展示时换算。小额缓存价保留有效数字，避免四舍五入成免费。
const decimal = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 4 });
function money(value: number | null, unit: Unit = "1M") {
  if (value == null || !Number.isFinite(value)) return "—";
  const amount = unit === "1K" ? value / 1000 : value;
  const title = unit === "1K" ? `¥${amount} /1K · 原价 ¥${value} /1M` : `¥${value}`;
  return <span title={title}>¥{decimal.format(amount)}</span>;
}
function prices(row: Quote, unit: Unit) {
  return row.kind === "call"
    ? [money(row.call_cny), "—", "—"] as const
    : [money(row.input_cny, unit), money(row.output_cny, unit), money(row.cache_cny, unit)] as const;
}
function percent(value: number | null | undefined) {
  if (value == null) return "—";
  if (value > 0 && value < 0.01) return "<0.01%";
  if (value < 100 && value > 99.99) return ">99.99%";
  return `${Number(value.toFixed(2))}%`;
}
function latency(ms: number | null | undefined) {
  return ms == null ? "—" : ms < 1000 ? `${ms} ms` : fmtSecZh(ms);
}
function throughput(tps: number | null | undefined) {
  return tps == null ? "—" : `${tps} tok/s`;
}
function Savings({ row }: { row: Quote }) {
  const value = row.savings_pct;
  if (row.is_anomaly === 1) return <span className="text-xs text-amber-700 dark:text-amber-300">报价待核</span>;
  if (row.is_free === 1) return <OfficialPriceScaleBar fold={null} isFree compact />;
  if (value == null || !Number.isFinite(value)) return null;
  return <OfficialPriceScaleBar fold={10 - 0.1 * value} compact />;
}

// 全页共享热门目录，用于与官网基准单价对比。
function useBenchmarks(signedIn: boolean) {
  return useQuery({
    queryKey: ["self-api-market", signedIn, "popular", 40],
    queryFn: () => fetchModelsCatalog({ pageSize: 40, sort: "popular" }),
    select: data => new Map(data.rows.map(model => [model.slug, model] as const)),
    staleTime: 300_000,
    retry: 1,
  });
}
type Benchmarks = ReturnType<typeof useBenchmarks>;
function MarketPrice({ row, model, compact = false, deltaOnly = false }: {
  row: Quote; model: Benchmark | undefined; compact?: boolean; deltaOnly?: boolean;
}) {
  if (!model || model.slug !== row.model_slug || !Number.isInteger(model.station_count) || model.station_count < 1) return null;
  const officialIn = model.official_in_cny;
  const localIn = row.input_cny;
  if (officialIn == null || !Number.isFinite(officialIn) || officialIn <= 0 || localIn == null || !Number.isFinite(localIn) || localIn < 0) return null;
  const delta = ((officialIn - localIn) / officialIn) * 100;
  const comparison = localIn === officialIn ? "与官价持平" : `比官价${delta > 0 ? "低" : "高"} ${percent(Math.abs(delta))}`;
  const tone = localIn < officialIn && row.is_anomaly !== 1 ? "text-emerald-700 dark:text-emerald-400" : muted;
  if (deltaOnly) return <p className={`text-[11px] font-semibold ${tone}`}>{comparison}</p>;
  return <div className={compact ? `text-[11px] font-normal ${muted}`
    : `flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] leading-4 dark:bg-slate-800/65 ${muted}`}>
    <span>官网输入 {money(officialIn)} /M</span>
    <span className={`${compact ? "block" : "ml-auto"} font-semibold ${tone}`}>{comparison}</span>
  </div>;
}

function useQuotes(domain: string, search: string, group: string, signedIn: boolean, enabled = true) {
  const query = useInfiniteQuery({
    enabled: enabled && Boolean(domain),
    queryKey: ["self-api-quotes", domain, signedIn, search, group],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => fetchSiteQuotes(domain, { q: search, group, page: pageParam }),
    getNextPageParam: ({ pagination }) => pagination.page < pagination.totalPages ? pagination.page + 1 : undefined,
    staleTime: 60_000,
    retry: (count, error) => count < 1 && (!(error instanceof ApiError) || error.status === 0 || error.status >= 500),
  });
  const rows = useMemo(() => uniqueRoutes(query.data?.pages.flatMap(page => page.rows) ?? []), [query.data]);
  return { ...query, rows };
}
type Quotes = ReturnType<typeof useQuotes>;
function MoreQuotes({ query, beforeLogin }: { query: Quotes; beforeLogin?: () => void }) {
  const { error, hasNextPage, isFetching, isFetchNextPageError } = query;
  if (!hasNextPage && !error) return null;
  const login = error instanceof ApiError && (error.status === 401 || error.code === "auth_required");
  return (
    <div className={`flex flex-wrap items-center justify-center gap-2 py-3 text-xs ${muted}`}>
      {error && <span role="alert">{login ? "登录后可继续查看报价" : isFetchNextPageError ? "下一页加载失败" : "报价加载失败"}</span>}
      {login ? <button type="button" className={textLink} onClick={() => { beforeLogin?.(); appStore.setAuthModalOpen(true); }}>登录</button> : (
        <button type="button" disabled={isFetching} className={secondary} onClick={() => {
          if (error && !isFetchNextPageError) void query.refetch();
          else void query.fetchNextPage();
        }}>{isFetching ? "加载中…" : error ? "重试" : "加载更多报价"}</button>
      )}
    </div>
  );
}
function useStation(domain: string, signedIn: boolean, enabled = true) {
  return useQuery({
    enabled: enabled && Boolean(domain),
    queryKey: ["site-detail", domain, signedIn],
    queryFn: () => fetchSiteDetail(domain),
    staleTime: 120_000,
    retry: 1,
  });
}
type Detail = ReturnType<typeof useStation>;
function RetryStation({ detail }: { detail: Detail }) {
  return <span role="alert" className="text-xs text-amber-700 dark:text-amber-400">
    站点档案暂不可用 <button type="button" className={textLink} onClick={() => void detail.refetch()}>重试</button>
  </span>;
}

function CopyButton({ value, label, children }: { value: string; label: string; children?: ReactNode }) {
  const [notice, setNotice] = useState("");
  const copyNonceRef = useRef(0);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 1800);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    copyNonceRef.current += 1;
    setNotice("");
  }, [value]);
  useEffect(() => () => {
    copyNonceRef.current += 1;
  }, []);
  async function copy() {
    const nonce = ++copyNonceRef.current;
    try {
      await navigator.clipboard.writeText(value);
      if (copyNonceRef.current !== nonce) return;
      setNotice("已复制");
    } catch {
      if (copyNonceRef.current !== nonce) return;
      setNotice("请手动复制");
    }
  }
  return (
    <button type="button" aria-label={`${label} ${notice}`} title={label} onClick={() => void copy()}
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded text-left transition-colors hover:text-blue-500 focus-visible:outline-blue-500">
      {children}
      {notice ? <span role="status" className="shrink-0 font-sans text-[11px]">{notice}</span> : <Copy className="h-3 w-3 shrink-0" />}
    </button>
  );
}
function UnitSwitch({ unit, change }: { unit: Unit; change: (unit: Unit) => void }) {
  return <div className={segment} role="group" aria-label="Token 计价单位">
    {(["1M", "1K"] as const).map(u => <button key={u} type="button" aria-pressed={unit === u}
      onClick={() => change(u)} className={choice(unit === u)}>/{u}</button>)}
  </div>;
}
function GetKey({ href, isDefault = false }: { href?: string; isDefault?: boolean }) {
  const safeHref = href && /^https?:\/\//i.test(href.trim()) ? href.trim() : isDefault ? SIGNUP : "";
  if (!safeHref) return null;
  return <a href={safeHref} target="_blank" rel="noopener noreferrer" className={primary}>
    <KeyRound className="h-3.5 w-3.5" />获取 API Key<ArrowUpRight className="h-3 w-3" />
  </a>;
}

function protocolName(raw: string) {
  const name = raw.trim().toLowerCase().replace(/^\/?v1\//, "");
  if (["openai", "openai_chat", "chat", "chat/completions", "chat_completions"].includes(name)) return "Chat";
  if (["messages", "anthropic", "anthropic_messages", "claude", "claude/anthropic"].includes(name)) return "Messages";
  if (["responses", "openai_responses"].includes(name)) return "Responses";
  if (name === "gemini") return "Gemini";
  if (/^embeddings?$/.test(name)) return "Embeddings";
  if (name === "images/generations" || name === "image_generation") return "Images";
  return raw.trim();
}
function protocolsFor(rows: Quote[]) {
  return Array.from(new Set(rows.flatMap(r => r.protocols ?? []).map(protocolName).filter(Boolean)));
}
function Protocols({ row }: { row: Quote }) {
  const names = protocolsFor([row]);
  if (!names.length) return null;
  return <span className="inline-flex min-w-0 flex-wrap gap-1" title={row.protocols?.join(" · ")}>
    {names.map(name => <span key={name} className={`break-all rounded-md px-1.5 py-0.5 text-[10.5px] font-medium leading-tight ${
      name === "Messages" ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
        : name === "Responses" ? "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300"
        : "bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-300"}`}>{name}</span>)}
  </span>;
}
function formatCacheHitPct(raw: number | null | undefined): string | null {
  if (raw == null || !Number.isFinite(raw) || raw < 0) return null;
  const pct = raw <= 1 ? raw * 100 : raw;
  return `${Number(pct.toFixed(1))}%`;
}
function matchToolIntent(row: Quote, intent: ToolIntentId | null): boolean {
  if (!intent) return true;
  const protos = protocolsFor([row]);
  const id = `${row.model_slug} ${row.family} ${row.group_name} ${callId(row)}`.toLowerCase();
  if (intent === "claude-code") {
    return protos.includes("Messages") || id.includes("claude");
  }
  if (intent === "codex") {
    return protos.includes("Responses") || id.includes("gpt-") || id.includes("codex") || id.includes("o3") || id.includes("o4");
  }
  if (intent === "cursor") {
    return row.kind !== "call" && (protos.includes("Chat") || protos.includes("Messages") || id.includes("claude") || id.includes("gpt-") || id.includes("deepseek"));
  }
  if (intent === "openclaw") {
    return row.kind !== "call" && (id.includes("deepseek") || id.includes("claude") || id.includes("gpt-") || id.includes("qwen") || id.includes("kimi"));
  }
  if (intent === "image") {
    return (
      protos.includes("Images") ||
      /(?:^|[-_.\s/])(image|flux|seedream|seedance|video|veo|kling|minimax-h|sora|wan|imagen|dall-e|gpt-image|midjourney|mj|ideogram|recraft|qwen-image|z-image)\d*(?:$|[-_.\s/])/i.test(id) ||
      row.group_name.includes("图片") ||
      row.group_name.includes("视频")
    );
  }
  if (intent === "chat") {
    return row.kind !== "call" && (id.includes("deepseek") || id.includes("flash") || id.includes("mini") || row.is_free === 1);
  }
  return true;
}
function usage(rows: Quote[]) {
  const names = protocolsFor(rows);
  const uses = [
    names.includes("Messages") && "Claude Code",
    names.includes("Responses") && "Responses 客户端",
    names.includes("Chat") && "兼容 Chat 的对话应用",
    names.includes("Gemini") && "Gemini 原生接入",
    names.includes("Embeddings") && "向量检索",
    names.includes("Images") && "图像生成",
  ].filter(Boolean);
  return uses.length ? `适用 · ${uses.join("、")}` : "";
}
function groupIndex(station: Station | undefined, rows: Quote[], selected: string) {
  const metadata = new Map(station?.groups.map(g => [g.name, g] as const));
  const offers = new Map<string, Quote[]>();
  for (const row of rows) {
    if (isPrivateOrPausedGroup(row.group_name, metadata.get(row.group_name))) continue;
    const list = offers.get(row.group_name);
    if (list) list.push(row);
    else offers.set(row.group_name, [row]);
  }
  const names = new Set([...metadata.keys(), ...offers.keys(), selected]);
  return [...names].filter(name => name && !isPrivateOrPausedGroup(name, metadata.get(name)))
    .map(name => {
      const group = metadata.get(name);
      const quotes = offers.get(name) ?? [];
      const std = standardizeGatewayGroup(name, group?.desc, group?.caveats);
      const warning = std.caveats.join(" · ") || (quotes.some(r => r.lane === "caveat") ? "含特惠路线，请核对使用条件" : "");
      return {
        name,
        label: std.label,
        sortWeight: std.sortWeight,
        disabled: group?.selectable === false,
        desc: std.summary,
        warning,
        use: usage(quotes),
        count: quotes.length,
      };
    })
    .sort((a, b) => (a.sortWeight - b.sortWeight) || a.label.localeCompare(b.label, "zh-CN"));
}
function RouteLabel({ row, group }: { row: Quote; group: Group | undefined }) {
  const std = standardizeGatewayGroup(row.group_name, group?.desc, group?.caveats);
  return <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11.5px]">
    <strong className={`${ink} break-all`}>{std.label || "标准通道"}</strong>
    {group?.selectable === false ? <span className="text-rose-600 dark:text-rose-400">暂不可选</span>
      : (std.caveats.length > 0 || row.lane === "caveat") ? <span title={std.caveats.join(" · ") || undefined} className="text-amber-700 dark:text-amber-400">有使用条件</span> : null}
  </span>;
}

function Heartbeat({ strip }: { strip: string }) {
  return <HeartbeatBarChart hbStrip={strip.replace(/1/g,"o").replace(/0/g,"x").replace(/W/g,"s")} muted />;
}
function positive(value: number | null | undefined) {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}
function stationMetrics(data?: SiteDetailResponse) {
  const s = data?.station;
  const metrics: [string, ReactNode][] = [];
  const ttft = positive(s?.verifTtftMs) ?? positive(data?.latestVerification?.ttftMs);
  const tps = positive(s?.verifTps) ?? positive(data?.latestVerification?.tps);
  if (s?.uptime30d != null) metrics.push(["30 天在线率", percent(s.uptime30d)]);
  if (positive(s?.medianMs)) metrics.push(["接口中位延迟", <LatencyBadge medianMs={s?.medianMs} muted />]);
  if (ttft) metrics.push(["首字 TTFT", <LatencyBadge medianMs={null} ttftMs={ttft} />]);
  if (tps) metrics.push(["输出 TPS", throughput(tps)]);
  return metrics;
}
function StatusDot({ label, tone }: { label: string; tone: "ok" | "warn" | "bad" | "unknown" }) {
  const color = tone === "ok" ? "text-emerald-700 dark:text-emerald-400" : tone === "warn" ? "text-amber-700 dark:text-amber-400"
    : tone === "bad" ? "text-rose-700 dark:text-rose-400" : muted;
  return <span className={`inline-flex items-center gap-1.5 font-medium ${color}`}>
    <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />{label}
  </span>;
}
function SiteStatus({ station }: { station: Station | undefined }) {
  if (!station) return <StatusDot label="站点状态待确认" tone="unknown" />;
  if (station.isFlagged || station.verifLevel === "L2!") return <StatusDot label="站点核验预警" tone="warn" />;
  if (station.status === "gateway") return <StatusDot label="网关在线 · 登录见价" tone="ok" />;
  if (station.status !== "active") return <StatusDot label="站点状态异常" tone="bad" />;
  const last = station.hbStrip?.slice(-1);
  if (last && /[xe0]/.test(last)) return <StatusDot label="站点近检异常" tone="bad" />;
  if (last && /[sW]/.test(last)) return <StatusDot label="站点响应偏慢" tone="warn" />;
  if (!last || !/[ol1]/.test(last)) return <StatusDot label="近期巡检待确认" tone="unknown" />;
  return <StatusDot label="站点接口正常" tone="ok" />;
}
function Verdict({ probe }: { probe: Probe }) {
  const verdict = probe.verdict;
  if (["pass", "authentic", "verified_live"].includes(verdict)) return <StatusDot label="模型实测通过" tone="ok" />;
  if (["fail", "fake", "downgraded"].includes(verdict)) return <StatusDot tone="bad"
    label={verdict === "downgraded" ? "模型降级预警" : verdict === "fake" ? "模型验真异常" : "模型实测未通过"} />;
  return <span title={verdict}><StatusDot label="模型实测待确认" tone="warn" /></span>;
}
function ProbeSpeed({ probe }: { probe: Probe }) {
  return <>
    {positive(probe.ttftMs) && <span>首字 <LatencyBadge medianMs={null} ttftMs={probe.ttftMs} /></span>}
    {positive(probe.tps) && <span>输出 {throughput(probe.tps)}</span>}
  </>;
}
function ModelStatus({ station, probe, compact = false }: { station: Station | undefined; probe: Probe | undefined; compact?: boolean }) {
  if (compact) {
    const summary = probe ? [probe.sourceName, probe.verifiedAt, "拨测未区分分组",
      positive(probe.ttftMs) && `首字 ${latency(probe.ttftMs)}`, positive(probe.tps) && `输出 ${throughput(probe.tps)}`]
      : ["暂无该模型的独立拨测记录", station?.uptime30d != null && `站点 30 天在线率 ${percent(station.uptime30d)}`];
    return <span className="inline-flex items-center text-[11px]" title={summary.filter(Boolean).join(" · ")}>
      {probe ? <Verdict probe={probe} /> : <SiteStatus station={station} />}
    </span>;
  }
  return <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] ${muted}`}>
    {probe ? <>
      <Verdict probe={probe} /><ProbeSpeed probe={probe} />
      <time dateTime={probe.verifiedAt} title={`${probe.sourceName} · ${probe.verifiedAt} · 拨测未区分分组`}>{formatRelativeTime(probe.verifiedAt)}</time>
    </> : <>
      <SiteStatus station={station} />
      {station?.uptime30d != null && <span>30 天 {percent(station.uptime30d)}</span>}
      {station && <span className="sr-only">暂无该模型的独立拨测记录</span>}
    </>}
  </div>;
}
function Availability({ days }: { days: HealthDay[] }) {
  const [day, setDay] = useState("");
  const sorted = days.filter(d => Number.isFinite(Date.parse(d.dayUtc))).sort((a, b) => Date.parse(a.dayUtc) - Date.parse(b.dayUtc));
  const first = sorted[0];
  const last = sorted.at(-1);
  if (!first || !last || !sorted.some(d => d.checksTotal > 0)) {
    return <V3EmptyState title="暂无每日巡检样本" description="采样后可查看成功率与延迟趋势。" />;
  }
  const start = Date.parse(first.dayUtc);
  const offset = (d: HealthDay) => Math.round((Date.parse(d.dayUtc) - start) / 86400000);
  const span = offset(last) + 1;
  const left = 62, width = 390, step = width / span;
  const barWidth = Math.min(30, step * 0.64);
  const bandWidth = Math.min(42, step);
  const rateBase = 102, rateHeight = 78;
  const delayBase = 230, delayHeight = 88;
  const rateY = (rate: number) => rateBase - rate / 100 * rateHeight;
  const points = sorted.map(d => ({
    day: d.dayUtc, index: offset(d), x: left + (offset(d) + 0.5) * step,
    rate: d.checksTotal > 0 ? 100 * d.checksOk / d.checksTotal : null,
    counts: `${d.checksOk}/${d.checksTotal}`,
    p50: d.checksTotal > 0 ? positive(d.p50Ms) : null,
    p90: d.checksTotal > 0 ? positive(d.p90Ms) : null,
  }));
  const active = points.find(p => p.day === day) ?? points.at(-1);
  if (!active) return null;
  const peak = Math.max(...points.map(p => Math.max(p.p50 ?? 0, p.p90 ?? 0)));
  const interval = peak < 100 ? 10 : peak < 1000 ? 100 : 500;
  const scale = Math.max(1, Math.ceil(peak / interval)) * interval;
  const y = (ms: number) => delayBase - ms / scale * delayHeight;
  const curves = [
    { key: "p50", label: "P50 中位延迟", color: "#3b82f6" },
    { key: "p90", label: "P90 延迟", color: "#f59e0b" },
  ] as const;
  const visible = curves.filter(c => points.some(p => p[c.key] != null));
  const base = peak ? delayBase : rateBase;
  const ticks = Math.min(5, span);
  const label = (p: typeof points[number]) => [p.day, p.rate == null ? "无样本" : `成功 ${percent(p.rate)}（${p.counts}）`,
    p.p50 != null && `P50 ${latency(p.p50)}`, p.p90 != null && `P90 ${latency(p.p90)}`].filter(Boolean).join(" · ");
  return <section className={`${card} space-y-3 p-4 sm:p-5`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className={`text-sm ${ink}`}>全站接口 · 每日成功率与延迟</h4>
      <span className="rounded-full bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">{points.length} 天记录 · UTC</span>
    </div>
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] ${muted}`}>
      <span><i className="inline-block size-2 rounded-sm bg-emerald-500/85" /> ≥98%</span>
      <span><i className="inline-block size-2 rounded-sm bg-amber-500/85" /> 90%–&lt;98%</span>
      <span><i className="inline-block size-2 rounded-sm bg-rose-500/85" /> &lt;90%</span>
      {points.some(p => p.rate == null) && <span><i className="inline-block size-2 rounded-sm bg-slate-400" /> 无样本</span>}
      {visible.map(c => <span key={c.key} className="inline-flex items-center gap-1">
        <i className={`w-4 border-t-2 ${c.key === "p90" ? "border-dashed" : ""}`} style={{ borderColor: c.color }} />{c.label}
      </span>)}
    </div>
    <svg viewBox={`0 0 480 ${base + 36}`} className="group block h-auto w-full select-none text-[12px]" role="group" aria-label="按日期查看全站接口巡检结果，左右方向键切换日期">
      <rect x={active.x - bandWidth / 2} y={10} width={bandWidth} height={base} rx={5} className="fill-blue-50/80 group-focus-within:fill-blue-100 dark:fill-blue-500/15 dark:group-focus-within:fill-blue-500/25" />
      {[0, 0.5, 1].map(t => <g key={t} className="fill-slate-500 dark:fill-slate-400">
        <path d={`M${left} ${rateY(100 * t)}h${width}${peak ? ` M${left} ${y(scale * t)}h${width}` : ""}`}
          className="stroke-slate-200 dark:stroke-slate-700" strokeWidth={0.8} strokeDasharray="3 4" />
        <text x={left - 9} y={rateY(100 * t) + 4} textAnchor="end">{100 * t}%</text>
        {peak > 0 && <text x={left - 9} y={y(scale * t) + 4} textAnchor="end">{scale * t >= 1000 ? `${scale * t / 1000}s` : `${scale * t}ms`}</text>}
      </g>)}
      <line x1={active.x} x2={active.x} y1={10} y2={base + 10} strokeDasharray="2 3" className="stroke-blue-400/40 group-focus-within:stroke-blue-500" />
      {points.map(p => {
        const height = Math.max(2, rateBase - rateY(p.rate ?? 0));
        return <rect key={p.day} x={p.x - barWidth / 2} y={rateBase - height} width={barWidth} height={height} rx={Math.min(3, barWidth / 3)}
          className={p.rate == null ? "fill-slate-400" : p.rate >= 98 ? "fill-emerald-500" : p.rate >= 90 ? "fill-amber-500" : "fill-rose-500"}
          opacity={p === active ? 0.95 : 0.85} />;
      })}
      <circle cx={active.x} cy={10} r={4} strokeWidth={1.5} className="fill-blue-500 stroke-white dark:stroke-slate-900" />
      {visible.map(c => <g key={c.key} stroke={c.color} fill={c.color}>
        {points.map((p, i) => {
          const ms = p[c.key];
          if (ms == null) return null;
          const prev = points[i - 1];
          const previous = prev?.[c.key];
          return <g key={p.day}>
            {prev && previous != null && prev.index + 1 === p.index && <line x1={prev.x} y1={y(previous)} x2={p.x} y2={y(ms)}
              strokeWidth={1.8} strokeLinecap="round" strokeDasharray={c.key === "p90" ? "4 4" : undefined} />}
            <circle cx={p.x} cy={y(ms)} r={2.3} strokeWidth={1} className="stroke-white dark:stroke-slate-900" />
          </g>;
        })}
      </g>)}
      {visible.map(c => {
        const ms = active[c.key];
        if (ms == null) return null;
        return <g key={c.key} fill={c.color}>
          <circle cx={active.x} cy={y(ms)} r={8} opacity={0.15} />
          <circle cx={active.x} cy={y(ms)} r={4.5} strokeWidth={2} className="stroke-white dark:stroke-slate-900" />
        </g>;
      })}
      {Array.from({ length: ticks }, (_, i) => {
        const index = Math.round(i * (span - 1) / Math.max(1, ticks - 1));
        return <text key={index} x={left + (index + 0.5) * step} y={base + 28} textAnchor="middle" className={index === active.index ? "fill-blue-600 font-semibold dark:fill-blue-400" : "fill-slate-500 dark:fill-slate-400"}>
          {new Date(start + index * 86400000).toISOString().slice(5, 10)}
        </text>;
      })}
      {points.map((p, i) => <rect key={p.day} x={p.x - step / 2} y={7} width={step} height={base} fill="transparent"
        role="button" tabIndex={p === active ? 0 : -1} aria-label={label(p)} aria-pressed={p === active} className="cursor-crosshair outline-none"
        onPointerEnter={() => setDay(p.day)} onFocus={() => setDay(p.day)} onClick={() => setDay(p.day)}
        onKeyDown={e => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            setDay(p.day);
            return;
          }
          const next = e.key === "ArrowLeft" ? i - 1 : e.key === "ArrowRight" ? i + 1 : e.key === "Home" ? 0 : e.key === "End" ? points.length - 1 : null;
          if (next == null) return;
          e.preventDefault();
          e.currentTarget.parentElement?.querySelectorAll<SVGRectElement>('[role="button"]')[next]?.focus();
        }}><title>{label(p)}</title></rect>)}
    </svg>
    <div aria-live="polite" aria-atomic="true" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-blue-50/50 px-3 py-2.5 text-[11.5px] leading-5 ring-1 ring-inset ring-blue-100/70 dark:bg-blue-950/30 dark:ring-blue-900/50">
      <time dateTime={active.day} className="font-semibold text-blue-700 dark:text-blue-300">{active.day}</time>
      {active.rate == null ? <span className={muted}>无样本</span> : <span>成功 <strong className={ink}>{percent(active.rate)}</strong> <span className={muted}>({active.counts})</span></span>}
      {visible.map(c => <span key={c.key} className={muted}>{c.key.toUpperCase()} <strong className={ink}>{latency(active[c.key])}</strong></span>)}
    </div>
    <p className={`text-[11px] leading-relaxed ${muted}`}>悬停或点选日期查看样本。{peak ? "折线记录抓价接口耗时，缺测处断开。" : "暂无接口延迟样本。"}
      {visible.some(c => c.key === "p90") && "P90 表示当日约 90% 的采样请求在该时间内完成。"}
    </p>
  </section>;
}
function probeRecords(data?: SiteDetailResponse) {
  const records = [...(data?.verifications ?? [])];
  const latest = data?.latestVerification;
  if (latest && !records.some(v => v.verifiedAt === latest.verifiedAt && v.modelSlug === latest.modelSlug && v.sourceName === latest.sourceName)) {
    records.push(latest);
  }
  return records.sort((a, b) => Date.parse(b.verifiedAt) - Date.parse(a.verifiedAt));
}
function ProbeReport({ probe, expanded }: { probe: Probe; expanded: boolean }) {
  const { modelSlug, tier, verifiedAt, sourceName, summary, iqPassed, iqTotal, cacheHitRate } = probe;
  const proof = probe.proofUrl?.trim();
  return <details open={expanded} className={`${card} group/report px-3.5 text-xs`}>
    <summary className="flex cursor-pointer list-none items-center gap-2 py-3 [&::-webkit-details-marker]:hidden">
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <code className={`${ink} break-all`}>{modelSlug}</code>
          <span className="inline-flex items-center gap-1.5"><Verdict probe={probe} /> · {tier}</span>
        </div>
        <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] ${muted}`}>
          {iqPassed != null && iqTotal != null && iqTotal > 0 && <strong className={ink}>IQ 实测 {iqPassed}/{iqTotal}</strong>}
          <ProbeSpeed probe={probe} />
          {formatCacheHitPct(cacheHitRate) && (
            <span title="按统一百分比量纲展示实测缓存命中率">缓存命中 {formatCacheHitPct(cacheHitRate)}</span>
          )}
        </div>
        <div className={`flex flex-wrap gap-x-2 text-[11px] ${muted}`}>
          <span>{sourceName}</span><time dateTime={verifiedAt} title={verifiedAt}>{formatRelativeTime(verifiedAt)}</time>
          <span className="ml-auto text-blue-600 dark:text-blue-400 group-open/report:hidden">展开报告</span>
        </div>
      </div>
      <ChevronRight className="size-4 shrink-0 text-slate-400 transition-transform group-open/report:rotate-90" />
    </summary>
    <div className="space-y-2 border-t border-slate-100 py-3 leading-relaxed dark:border-slate-800">
      <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] ${muted}`}>
        <time dateTime={verifiedAt}>{verifiedAt}</time><span>原始结论 · {probe.verdict}</span>
      </div>
      {summary && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{summary}</p>}
      {proof && /^https?:\/\/[^\s]+$/i.test(proof) && <a href={proof} target="_blank" rel="noopener noreferrer" className={textLink}>查看原始凭证 ↗</a>}
    </div>
  </details>;
}
function VerificationReport({ data, slug }: { data: SiteDetailResponse; slug?: string }) {
  const [showAll, setAll] = useState<boolean | null>(null);
  const records = probeRecords(data);
  const matches = records.filter(v => v.modelSlug === slug);
  const all = showAll ?? (matches.length === 0);
  const list = slug && !all ? matches : records;
  const { passport } = data;
  return <section className="space-y-3 text-xs tnum">
    {passport ? <details className="group/gates">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 rounded-lg bg-blue-50/70 px-3 py-2.5 dark:bg-blue-950/40 [&::-webkit-details-marker]:hidden">
        <ShieldCheck className="size-4 text-blue-600 dark:text-blue-400" />
        <strong className={ink}>站点体检</strong><SevenGateBar passport={passport} />
        {passport.failCount > 0 && <span className="text-rose-600 dark:text-rose-400">{passport.failCount} 项预警</span>}
        <span className={`ml-auto inline-flex items-center gap-1 ${textLink}`}>逐项核查<ChevronRight className="size-3.5 transition-transform group-open/gates:rotate-90" /></span>
      </summary>
      <div className="mt-2 [&_.flex-1]:basis-40"><SevenGateDetailCard passport={passport} /></div>
    </details> : <p className={muted}>暂无全站 7-Gate 报告。</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <V3SectionHeader title="拨测验真报告" count={list.length} />
      {slug && <div className={segment} role="group" aria-label="拨测范围">
        <button type="button" className={choice(!all)} aria-pressed={!all} onClick={() => setAll(false)}>当前模型 {matches.length}</button>
        <button type="button" className={choice(all)} aria-pressed={all} onClick={() => setAll(true)}>全站 {records.length}</button>
      </div>}
    </div>
    {slug && all && !matches.length && !!list.length && <p className={muted}>该模型暂无独立记录，下方为全站其他模型的拨测结果。</p>}
    {list.length === 0 && <V3EmptyState title="暂无对应的拨测记录" action={records.length > 0 && <button className={textLink} onClick={()=>setAll(true)}>查看全站报告</button>} />}
    {list.map((v, i) => <ProbeReport key={`${all}-${v.verifiedAt}-${v.modelSlug}-${i}`} probe={v} expanded={i === 0} />)}
  </section>;
}
function Health({ detail, row, groupName, rows }: { detail: Detail; row?: Quote; groupName: string; rows: Quote[] }) {
  const slug = row?.model_slug;
  const data = detail.data;
  if (!data) return detail.isError ? <RetryStation detail={detail} /> : <p>正在加载探活数据…</p>;
  const { station, recentHealthDays } = data;
  const probe = probeRecords(data).find(v => v.modelSlug === slug);
  const services = [station.supportsSla && "SLA", station.supportsContract && "合同", station.supportsInvoice && "发票"].filter(Boolean);
  const metrics = stationMetrics(data);
  const group = groupName ? groupIndex(station, rows, groupName).find(g => g.name === groupName) : undefined;
  return (
    <div className="space-y-5 text-xs tnum">
      {(row || group) && <section className={`${card} space-y-2.5 p-4 leading-relaxed`}>
        {row && <>
          <h3 className={`text-[13px] ${ink}`}>当前模型 · {standardizeModelName(row.model_slug, row.display_name)}</h3>
          {probe ? <ModelStatus station={station} probe={probe} /> : <p className={muted}>暂无该模型的独立拨测记录。</p>}
        </>}
        {group && <>
          <div className="flex flex-wrap items-center gap-2">
            <strong className={ink}>{group.label}</strong>
            <span className={muted}>{group.disabled ? "暂不可选" : group.count ? "有报价" : "已选通道"}</span>
          </div>
          {group.desc && <p>{group.desc}</p>}
          {group.use && <p className={muted}>{group.use}</p>}
          {group.warning && <p className="text-amber-700 dark:text-amber-400">注意 · {group.warning}</p>}
        </>}
        <p className={`text-[11px] ${muted}`}>拨测按模型记录，暂无分组独立在线率。下方巡检覆盖全站抓价接口。</p>
      </section>}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2"><h3 className={`text-sm ${ink}`}>全站探活与拨测</h3><SiteStatus station={station} /></div>
          <span className={`inline-flex items-center gap-2 text-[11px] ${muted}`}>近期心跳 <Heartbeat strip={station.hbStrip || ""} /></span>
        </div>
        {station.dims.length === 7 && station.dims.every(d => d.known) && <SevenDimSparkBars dims={station.dims.map(d => d.score)} />}
        {metrics.length > 0 && <dl className="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-2">
          {metrics.map(([label, value]) => <div key={label} className="rounded-xl border border-slate-100 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/30">
            <dt className={`${muted} text-[11px]`}>{label}</dt><dd className={`mt-1 text-[15px] tracking-tight ${ink}`}>{value}</dd>
          </div>)}
        </dl>}
        {!metrics.some(([label]) => label.includes("TTFT") || label.includes("TPS")) && <p className={muted}>暂无站级对话测速数据，可查看下方拨测记录。</p>}
      </section>
      {services.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2">
        <span>企业服务 · {services.join(" / ")}</span><Link href="/business" className={textLink}>企业采购 ↗</Link>
      </div>}
      <Availability days={recentHealthDays ?? []} />
      <VerificationReport data={data} slug={slug} />
    </div>
  );
}

const LANGS = ["cURL", "Python", "Node.js", "PowerShell"] as const;
type Language = typeof LANGS[number] | "Claude Code";
function requestExample(row: Quote) {
  const model = callId(row);
  const protocols = (row.protocols ?? []).map(p => protocolName(p) === "Messages" ? "messages" : p).join(" ").toLowerCase();
  const messages = [{ role: "user", content: "Hello" }];
  if (/anthropic|messages/.test(protocols)) {
    return { path: "messages", body: { model, max_tokens: 256, messages } };
  }
  if (/responses/.test(protocols)) return { path: "responses", body: { model, input: "Hello" } };
  if (/embedding/.test(protocols)) return { path: "embeddings", body: { model, input: "Hello" } };
  if (/images\/generations|image_generation/.test(protocols)) {
    return { path: "images/generations", body: { model, prompt: "A mountain lake at sunrise" } };
  }
  // 未标明接口的按次、多媒体模型只示范查询可见模型，避免把它们当作对话模型。
  if (!/chat|completions/.test(protocols) && (row.kind === "call" || /image|video|audio|embedding|rerank|tts|whisper/i.test(`${row.family} ${model}`) || (protocols && protocols !== "openai"))) {
    return { path: "models", body: null };
  }
  return { path: "chat/completions", body: { model, messages } };
}
function supportsMessages(row: Quote, station?: Station) {
  if (row.protocols?.length) return requestExample(row).path === "messages";
  return /claude/i.test(row.model_slug) && Boolean(station?.endpoints?.some(e => /messages|anthropic/i.test(e)));
}
function setupHref(row: Quote, ctx: ProviderCtx, station?: Station) {
  const messages = supportsMessages(row, station);
  const params = new URLSearchParams({
    mode: ctx.isSelfOperated && ctx.domain === DOMAIN ? "onekey" : "custom",
    baseUrl: ctx.baseUrl,
    name: ctx.name || station?.name || ctx.domain,
    model: row.model_slug,
    rawModel: callId(row),
    group: row.group_name,
    client: messages ? "claude_code" : /gpt|codex/i.test(row.model_slug) ? "codex_cli" : "cherry_studio",
  });
  if (messages) params.set("protocol", "anthropic");
  return `/setup?${params.toString()}`;
}
function apiKeyEnvVar(ctx: ProviderCtx): string {
  return ctx.slug === "agentied" ? "AGENTIED_API_KEY" : "RELAY_API_KEY";
}
function buildSnippet(row: Quote, language: Language, ctx: ProviderCtx) {
  const envVar = apiKeyEnvVar(ctx);
  if (language === "Claude Code") {
    const claudeBaseUrl = normalizeRelayOrigin(ctx.baseUrl, ctx.origin);
    return [
      `export ANTHROPIC_BASE_URL='${claudeBaseUrl}'`,
      `export ANTHROPIC_AUTH_TOKEN="$${envVar}"`,
      `export ANTHROPIC_MODEL='${callId(row).replace(/'/g, "'\"'\"'")}'`,
      "claude",
    ].join("\n");
  }
  const { path, body } = requestExample(row);
  const url = `${ctx.baseUrl}/${path}`;
  const method = body ? "POST" : "GET";
  const anthropic = path === "messages";
  const header = anthropic ? "x-api-key" : "Authorization";
  const prefix = anthropic ? "" : "Bearer ";
  const json = JSON.stringify(body, null, 2);
  const extra: Record<string, string> = {};
  if (body) extra["Content-Type"] = "application/json";
  if (anthropic) extra["anthropic-version"] = "2023-06-01";
  const entries = Object.entries(extra);
  if (language === "Python") {
    return [
      "import os", "import requests", "",
      "headers = {", `    "${header}": "${prefix}" + os.environ["${envVar}"],`,
      ...entries.map(([k, v]) => `    "${k}": "${v}",`), "}",
      ...(body ? [`payload = ${json}`] : []), "",
      `response = requests.${method.toLowerCase()}(`, `    "${url}",`, "    headers=headers,",
      ...(body ? ["    json=payload,"] : []), "    timeout=60,", ")", "response.raise_for_status()", "print(response.json())",
    ].join("\n");
  }
  if (language === "Node.js") {
    return [
      ...(body ? [`const payload = ${json};`, ""] : []), `const response = await fetch("${url}", {`, `  method: "${method}",`,
      "  headers: {", `    "${header}": "${prefix}" + process.env.${envVar},`,
      ...entries.map(([k, v]) => `    "${k}": "${v}",`), "  },",
      ...(body ? ["  body: JSON.stringify(payload),"] : []), "});", "if (!response.ok) throw new Error(await response.text());", "console.log(await response.json());",
    ].join("\n");
  }
  if (language === "PowerShell") {
    return [
      "$params = @{", `  Uri = '${url}'`, `  Method = '${method}'`, "  Headers = @{",
      `    '${header}' = \"${prefix}$env:${envVar}\"`,
      ...(anthropic ? ["    'anthropic-version' = '2023-06-01'"] : []), "  }",
      ...(body ? ["  ContentType = 'application/json; charset=utf-8'", `  Body = '${json.replace(/'/g, "''")}'`] : []),
      "}", "Invoke-RestMethod @params",
    ].join("\n");
  }
  return [
    `curl -sS '${url}'`, `  -H "${header}: ${prefix}$${envVar}"`,
    ...entries.map(([k, v]) => `  -H '${k}: ${v}'`),
    ...(body ? [`  --data-raw '${json.replace(/'/g, "'\"'\"'")}'`] : []),
  ].join(" \\\n");
}
function ApiAccess({ row, station, ctx }: { row: Quote; station?: Station; ctx: ProviderCtx }) {
  const [language, setLang] = useState<Language>("cURL");
  const languages: readonly Language[] = supportsMessages(row, station) ? [...LANGS, "Claude Code"] : LANGS;
  const lang = languages.includes(language) ? language : "cURL";
  const { path, body } = requestExample(row);
  const code = buildSnippet(row, lang, ctx);
  const envVar = apiKeyEnvVar(ctx);
  const groupStd = standardizeGatewayGroup(row.group_name);
  return (
    <div className="space-y-4 text-xs">
      <div className={`${card} space-y-3 p-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={ink}>1 · 创建 Key，绑定对应通道</h3><GetKey href={ctx.signupUrl} isDefault={ctx.slug === "agentied"} />
        </div>
        <div className={`space-y-1.5 leading-relaxed ${muted}`}>
          <p>在网关令牌设置中绑定 <strong className={ink}>{groupStd.label}</strong>（对应底层令牌分组标识：<CopyButton label="复制令牌分组标识" value={row.group_name}><code className={`${ink} break-all`}>{row.group_name}</code></CopyButton>）。</p>
          <p>此处切换展示不同通道的实时报价，实际请求路由由所持 Key 绑定的通道决定。</p>
        </div>
        <h3 className={`${ink} border-t border-slate-100 pt-3 dark:border-slate-800`}>2 · 填写接口地址与调用名</h3>
        {([["Base URL", lang === "Claude Code" ? normalizeRelayOrigin(ctx.baseUrl, ctx.origin) : ctx.baseUrl], ["模型 ID", callId(row)]] as const).map(([label, value]) => (
          <div key={label} className="flex items-start gap-2">
            <span className={`w-16 shrink-0 ${muted}`}>{label}</span>
            <CopyButton label={`复制${label}`} value={value}><code className="break-all">{value}</code></CopyButton>
          </div>
        ))}
        <Link href={setupHref(row, ctx, station)} className={`${textLink} inline-flex items-center gap-1`}><Zap className="h-3.5 w-3.5" />一键配客户端 →</Link>
      </div>
      <div className="space-y-2">
        <h3 className={ink}>3 · {lang === "Claude Code" ? "启动 Claude Code" : body ? "发送请求" : "查询 Key 可用的模型"}</h3>
        <p className={`leading-relaxed ${muted}`}>先将密钥保存到环境变量 <code className="break-all">{envVar}</code>。
          {lang === "Python" && "Python 示例需要 requests。"}
          {lang === "Node.js" && "使用 Node.js 18+，保存为 .mjs 文件运行。"}
          {lang === "Claude Code" ? " 在 Bash 或 Zsh 里运行以下命令。" : !body ? " 该报价未明确对应的生成接口，先查询模型列表并核对上方 ID。" : !row.protocols?.length ? " 以下为 OpenAI 兼容请求示例，具体协议请以站点文档为准。" : null}
        </p>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="示例语言">
          {languages.map(l => <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)}
            className={`rounded-md px-2.5 py-1.5 font-medium ${l === lang ? "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300" : `${muted} hover:text-blue-500`}`}>{l}</button>)}
        </div>
        <div className="overflow-hidden rounded-xl bg-slate-950 text-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-2.5 text-[11px]">
            <code className="text-blue-300">{lang === "Claude Code" ? "Claude Code · Shell" : `${body ? "POST" : "GET"} /v1/${path}`}</code>
            <CopyButton value={code} label="复制示例代码">复制代码</CopyButton>
          </div>
          <pre className="whitespace-pre-wrap p-3.5 font-mono text-[12px] leading-5 [overflow-wrap:anywhere]"><code>{code}</code></pre>
        </div>
        {station?.docsUrl && /^https?:\/\//i.test(station.docsUrl) && <a href={station.docsUrl} target="_blank" rel="noopener noreferrer" className={textLink}>站点 API 文档 ↗</a>}
      </div>
    </div>
  );
}

function PriceGrid({ row, unit }: { row: Quote; unit: Unit }) {
  const [input, output, cache] = prices(row, unit);
  const items: [string, ReactNode][] = row.kind === "call" ? [["每次调用", input]]
    : [[`输入 /${unit}`, input], [`输出 /${unit}`, output], [`缓存 /${unit}`, cache]];
  return <dl className={`grid gap-x-2 py-0.5 tnum ${row.kind === "call" ? "grid-cols-1" : "grid-cols-3"}`}>
    {items.map(([label, value], i) => <div key={label} className="min-w-0">
      <dt className={`${muted} text-[11px] leading-4`}>{label}{row.kind !== "call" && <span className="sr-only"> Token</span>}</dt>
      <dd className={`mt-1 text-[14px] leading-5 tracking-tight [overflow-wrap:anywhere] ${i === 2
        ? "font-medium text-slate-600 dark:text-slate-300" : ink}`}>{value}</dd>
    </div>)}
  </dl>;
}
const UNVERIFIED_SUPPLY_NOTICE = "暂未公开展示已签发节点，正在按企业验收标准逐批实测";

function isSupplyPoolVerified(pool?: SupplyPool | null): boolean {
  return pool?.qualificationSource === "verified_evidence";
}

function formatSupplyRateGrade(raw: string | null | undefined): string {
  const g = (raw || "").trim().toUpperCase();
  if (g.startsWith("L-A")) return "实付已核";
  if (g.startsWith("L-B")) return "多源核验";
  if (g.startsWith("L-C")) return "站方自报";
  if (g.startsWith("L-D")) return "待核实";
  return "待核实";
}

function formatSupplyBillVerdict(raw: string | null | undefined): string {
  const v = (raw || "").trim().toUpperCase();
  if (v === "PASS") return "对账一致";
  if (v === "CONDITIONAL") return "有条件通过";
  if (v === "FAIL") return "对账异常";
  return "待核对";
}

function TrackCounts({ track, verified = false }: { track: SupplyTrack; verified?: boolean }) {
  if (!verified) {
    return <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tnum">
      <span>按企业验收标准逐批实测中</span>
      {track.rejectedCount > 0 && <span className="text-amber-700 dark:text-amber-400">拦截 {track.rejectedCount} 处风险</span>}
    </span>;
  }
  const hasLivePool = track.primaryCount > 0 || track.backupCount > 0;
  return <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tnum">
    <span>已实核 {track.verifiedCount} 家</span>
    {hasLivePool && <span>{track.primaryCount}主/{track.backupCount}备</span>}
    {track.rejectedCount > 0 && <span className="text-amber-700 dark:text-amber-400">拦截 {track.rejectedCount} 处风险</span>}
  </span>;
}
function SupplyBadge({ row, tracks, verified = false, open }: { row: Quote; tracks: SupplyTrack[] | undefined; verified?: boolean; open: () => void }) {
  const track = matchSupplyTrack(row.model_slug, row.family, tracks);
  if (!track) return null;
  return <button type="button" aria-haspopup="dialog" onClick={open} title={`查看 ${track.title} 寻源与报价`}
    className="mt-1 inline-flex max-w-full items-center gap-1 rounded-md bg-blue-50/75 px-2 py-1 text-left text-[11px] leading-4 text-blue-700 transition-colors hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-900/60">
    <span className="shrink-0 font-medium">单模型寻源</span><TrackCounts track={track} verified={verified} /><ChevronRight className="size-3 shrink-0" />
  </button>;
}
function ReferencePrice({ value, label }: { value: number | null | undefined; label: string }) {
  if (value == null || !Number.isFinite(value)) return <>—</>;
  return <><strong className={ink}>{money(value)}</strong> <span className={`text-[11px] ${muted}`}>{label}</span></>;
}
function SupplyComparison({ row, benchmark, track, verified = false, unit, change }: {
  row: Quote; benchmark: Benchmark | undefined; track: SupplyTrack | undefined; verified?: boolean; unit: Unit; change: (unit: Unit) => void;
}) {
  const market = benchmark?.slug === row.model_slug ? benchmark : undefined;
  const official = track?.officialBenchmarkCny;
  const groupStd = standardizeGatewayGroup(row.group_name);
  const cell = "min-w-0 space-y-1 rounded-lg bg-slate-50/90 p-2.5 dark:bg-slate-800/60";
  return <section className={`${card} space-y-3 p-3.5`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className={`text-sm ${ink}`}>全网比价 × 单模型独立寻源</h3>
      {row.kind !== "call" && <UnitSwitch unit={unit} change={change} />}
    </div>
    {track && <div className={`flex flex-wrap gap-x-2 text-[11px] ${muted}`}><strong className={ink}>{sanitizeSupplyTrackTitle(track.modelSlug, track.title)}</strong><TrackCounts track={track} verified={verified} /></div>}
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="min-w-0 space-y-1 rounded-lg bg-blue-50 p-2.5 dark:bg-blue-950/50">
        <h4 className="font-semibold text-blue-700 dark:text-blue-300">当前网关零售报价 · {groupStd.label}</h4>
        <PriceGrid row={row} unit={unit} />
        <div className="flex flex-wrap items-center justify-between gap-1">
          <Savings row={row} />
        </div>
      </div>
      <div className={cell}>
        <h4 className={ink}>全网在售规模</h4>
        <p><strong className={`text-sm ${ink}`}>{market?.station_count ?? "—"}</strong> <span className={muted}>家站点收录</span></p>
        <MarketPrice row={row} model={market} deltaOnly />
      </div>
      <div className={cell}>
        <h4 className={muted}>官方基准参考</h4>
        <ReferencePrice value={official ?? market?.official_in_cny} label={official != null && track ? track.unitLabel : "输入 / 1M Token"} />
      </div>
      {track && <div className={cell}>
        <h4 className={muted}>{verified ? "已核供应价（非零售价）" : "采购参考价（实测核验中）"}</h4>
        <ReferencePrice value={track.lowestVerifiedUnitCny} label={track.unitLabel} />
      </div>}
    </div>
    <p className={muted}>实际扣费以所选分组的实时报价为准。</p>
  </section>;
}
function Overview({ routes, query, row, choose, station, unit, change, close, benchmark, track, verified = false }: {
  close: () => void; benchmark: Benchmark | undefined; track: SupplyTrack | undefined; verified?: boolean;
  routes: Quote[]; query: Quotes; row: Quote; choose: (row: Quote) => void; station: Station | undefined;
  unit: Unit; change: (unit: Unit) => void;
}) {
  const group = station?.groups.find(g => g.name === row.group_name);
  const groupStd = standardizeGatewayGroup(row.group_name, group?.desc, group?.caveats);
  return (
    <div className="space-y-4 text-xs tnum">
      <SupplyComparison row={row} benchmark={benchmark} track={track} verified={verified} unit={unit} change={change} />
      <div className={`space-y-1.5 leading-relaxed ${muted}`}>
        <p className="break-all">调用名 <CopyButton value={callId(row)} label="复制调用名"><code className={ink}>{callId(row)}</code></CopyButton></p>
        <div className="flex flex-wrap items-center gap-2"><RouteLabel row={row} group={group} /><Protocols row={row} /></div>
        {groupStd.summary && <p>{groupStd.summary}</p>}
        {!!groupStd.caveats.length && <p className="text-amber-700 dark:text-amber-400">{groupStd.caveats.join(" · ")}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
        <h3 className={`text-sm ${ink}`}>同模型通道比价 <span className={`ml-1 text-xs font-normal ${muted}`}>已载入 {routes.length} 条</span></h3>
        <Link href={`/model/${encodeURIComponent(row.model_slug)}`} className={textLink}>比全网 ↗</Link>
      </div>
      <div className="space-y-2">
        {routes.map(route => {
          const active = routeId(row) === routeId(route);
          const [input, output, cache] = prices(route, unit);
          const meta = station?.groups.find(g => g.name === route.group_name);
          const routeStd = standardizeGatewayGroup(route.group_name, meta?.desc, meta?.caveats);
          const unavailable = meta?.selectable === false;
          const use = usage([route]);
          return <button type="button" key={routeId(route)} aria-pressed={active} disabled={unavailable} onClick={() => choose(route)}
            className={`block w-full space-y-2 rounded-xl border p-3.5 text-left transition-colors disabled:opacity-60 ${active
              ? "border-blue-300/80 bg-blue-50/50 ring-1 ring-blue-500/20 dark:border-blue-700 dark:bg-blue-950/40"
              : "border-slate-200/80 bg-white hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900"}`}>
            <span className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {active && <Check className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />}
                <RouteLabel row={route} group={meta} />
              </span>
              <Savings row={route} />
            </span>
            <span className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${muted}`}>
              {route.kind === "call" ? <span>单次 <b className={ink}>{input}</b></span> : <>
                <span>输入 <b className={ink}>{input}</b></span><span>输出 <b className={ink}>{output}</b></span>
                <span>缓存 {cache}</span><span>/{unit} Token</span>
              </>}
            </span>
            <span className={`flex flex-wrap items-center gap-1.5 text-[11px] empty:hidden ${muted}`}><Protocols row={route} />{use}</span>
            {routeStd.summary && <span className={`block leading-relaxed ${muted}`}>{routeStd.summary}</span>}
            {!!routeStd.caveats.length && <span className="block text-amber-700 dark:text-amber-400">注意 · {routeStd.caveats.join(" · ")}</span>}
            {callId(route) !== callId(row) && <code className={`${muted} block break-all`}>{callId(route)}</code>}
          </button>;
        })}
      </div>
      {query.isPending && <p className={muted}>正在查找其他分组…</p>}
      <MoreQuotes query={query} beforeLogin={close} />
      <p className={`${muted} leading-relaxed`}>选择一条报价查看接入参数。分组单价来自站点报价，已包含相应倍率。</p>
    </div>
  );
}

// 原生模态层负责焦点限制和 Escape，内容单独滚动，关闭后保留目录位置。
// Drawer & scrollArea now imported directly from ../components/SideDrawer for unified UI consistency.

function SupplyMetrics({ pool }: { pool: SupplyPool }) {
  const verified = isSupplyPoolVerified(pool);
  const metrics = verified
    ? ([
        ["立项评估", pool.projectCount, "项", ink],
        ["全网初筛", pool.evaluatedSuppliersCount, "家", ink],
        ["实核通过", pool.verifiedSuppliersCount, "家", "text-blue-700 dark:text-blue-300"],
        ["价格/混池拦截", pool.rejectedTrapsCount, "处", "text-amber-700 dark:text-amber-400"],
        ["已签发实测线", pool.onlineLinesCount, "线", "text-emerald-700 dark:text-emerald-400"],
      ] as const)
    : ([
        ["立项评估", pool.projectCount, "项", ink],
        ["全网初筛", pool.evaluatedSuppliersCount, "家", ink],
        ["价格/混池拦截", pool.rejectedTrapsCount, "处", "text-amber-700 dark:text-amber-400"],
      ] as const);
  return <section className="space-y-2.5">
    <h3 className={`text-sm ${ink}`}>从初筛到实测验收</h3>
    {!verified && (
      <p className={`border-l-2 border-slate-300 pl-2.5 text-xs leading-relaxed dark:border-slate-700 ${muted}`}>
        {UNVERIFIED_SUPPLY_NOTICE}
      </p>
    )}
    <dl className={`grid gap-2 ${verified ? "grid-cols-3 sm:grid-cols-5" : "grid-cols-3"}`}>
      {metrics.map(([label, value, unit, color]) => <div key={label} className={`${card} p-2.5`}>
        <dt className={`text-[11px] ${muted}`}>{label}</dt>
        <dd className={`mt-1 text-lg font-semibold tracking-tight ${color}`}>{value}<span className={`ml-1 text-[11px] font-normal ${muted}`}>{unit}</span></dd>
      </div>)}
    </dl>
  </section>;
}

const categoryLabels = { text: "文本", image: "图像", video: "视频" } as const;

function UnavailableTracksDisclosure({
  tracks,
  domain = DOMAIN,
  verified = false,
  compact = false,
  inDrawer = false,
}: {
  tracks: SupplyTrack[];
  domain?: string;
  verified?: boolean;
  compact?: boolean;
  inDrawer?: boolean;
}) {
  if (!tracks.length) return null;
  const gridClass = inDrawer
    ? "grid gap-2.5 sm:grid-cols-2"
    : compact
      ? "grid gap-2 md:grid-cols-2 xl:grid-cols-3"
      : "grid gap-2.5 md:grid-cols-2 xl:grid-cols-3";
  return (
    <details
      className={`group/unavail overflow-hidden ${
        compact
          ? "border-t border-slate-100 bg-slate-50/45 dark:border-slate-800 dark:bg-slate-950/35"
          : `${card} border-slate-200/80 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-900/60`
      }`}
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs select-none sm:px-3.5 [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex shrink-0 items-center rounded-full bg-rose-50 px-2 py-0.5 text-[10.5px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200/70 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/70">
            暂不提供服务
          </span>
          <span className="font-medium text-slate-700 dark:text-slate-200">
            暂不提供自助服务 · {tracks.length} 款暂未上线（支持定制询单）
          </span>
        </span>
        <span className={`ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] ${muted}`}>
          <span className="group-open/unavail:hidden">展开查看</span>
          <span className="hidden group-open/unavail:inline">收起</span>
          <ChevronRight className="size-3.5 transition-transform group-open/unavail:rotate-90" />
        </span>
      </summary>
      <div className="space-y-2.5 border-t border-slate-200/70 px-3 py-3 text-xs sm:px-3.5 dark:border-slate-800">
        <p className={`text-[11px] leading-relaxed ${muted}`}>
          以下模型仅在内部寻源库评估，当前 <code className="font-mono">{domain}</code> 尚未开放自助直连，不提供 API 接入命令或调用示例。
        </p>
        <div className={gridClass}>
          {tracks.map((track) => {
            const title = sanitizeSupplyTrackTitle(track.modelSlug, track.title);
            return (
              <article
                key={track.id}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-slate-200/80 bg-white/80 p-3 text-xs [overflow-wrap:anywhere] dark:border-slate-800 dark:bg-slate-900/70"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">{title}</h4>
                    <code className={`block break-all text-[11px] ${muted}`}>{track.modelSlug}</code>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      {categoryLabels[track.category]}
                    </span>
                    <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200/70 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900/70">
                      暂不提供服务
                    </span>
                  </div>
                </div>
                <p className={`text-[11px] leading-relaxed ${muted}`}>
                  当前 {domain} 尚未开放该模型自助直连，不提供接入命令
                </p>
                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 dark:border-slate-800">
                  <span className={`text-[10.5px] ${muted}`}>
                    <TrackCounts track={track} verified={verified} />
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      appStore.openInquiryModal(
                        "enterprise",
                        `预约开通暂未上线模型：${title} (${track.modelSlug})`,
                      )
                    }
                    className="inline-flex min-h-[30px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:text-blue-300"
                  >
                    预约开通 / 询单
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </details>
  );
}

function PausedGroupsDisclosure({
  groups,
}: {
  groups: Array<{ name: string; label: string; summary: string }>;
}) {
  if (!groups.length) return null;
  return (
    <details className="group/paused overflow-hidden border-t border-slate-100 bg-slate-50/45 dark:border-slate-800 dark:bg-slate-950/35">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11.5px] select-none sm:px-3.5 [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex shrink-0 items-center rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            暂不提供服务
          </span>
          <span className={muted}>
            已暂停公开通道 · {groups.length} 个分组当前暂不提供自助服务
          </span>
        </span>
        <span className={`ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] ${muted}`}>
          <span className="group-open/paused:hidden">展开查看</span>
          <span className="hidden group-open/paused:inline">收起</span>
          <ChevronRight className="size-3.5 transition-transform group-open/paused:rotate-90" />
        </span>
      </summary>
      <div className="flex flex-wrap gap-2 border-t border-slate-200/70 px-3 py-2.5 text-[11px] sm:px-3.5 dark:border-slate-800">
        {groups.map((g) => (
          <div
            key={g.name}
            className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-slate-200/75 bg-white/80 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900/70"
          >
            <strong className="font-medium text-slate-700 dark:text-slate-200">{g.label}</strong>
            <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
              暂不提供服务
            </span>
            {g.summary && <span className={`[overflow-wrap:anywhere] ${muted}`}>· {g.summary}</span>}
          </div>
        ))}
      </div>
    </details>
  );
}

function SupplyTracks({
  liveTracks,
  unavailableTracks,
  domain = DOMAIN,
  verified,
  quotesPending,
  quotesError,
  openModel,
}: {
  liveTracks: Array<{ track: SupplyTrack; selection: Selection }>;
  unavailableTracks: SupplyTrack[];
  domain?: string;
  verified: boolean;
  quotesPending: boolean;
  quotesError: boolean;
  openModel: (selection: Selection) => void;
}) {
  return <section className="space-y-3">
    <div className="space-y-1">
      <V3SectionHeader title="可直连模型通道比价" count={liveTracks.length} />
      <p className={muted}>逐条核对实际扣费，排查虚低报价和混池风险。下方仅展示当前 {domain} 已实时开放自助直连的模型，未上线模型归入底部折叠区。</p>
    </div>
    {quotesPending ? (
      <p className={`${card} p-4 text-center ${muted}`}>正在核对 {domain} 实时可直连报价…</p>
    ) : quotesError ? (
      <p className={`${card} p-4 text-center text-amber-700 dark:text-amber-400`}>网关实时报价暂不可用，无法核对可直连状态。</p>
    ) : liveTracks.length === 0 ? (
      <p className={`${card} p-4 text-center ${muted}`}>当前已载入的网关报价中暂无匹配的可直连寻源线。</p>
    ) : (
      <div className={`${card} overflow-hidden`}>
        <table aria-label="可直连模型的基准价与内部核价对比" className="w-full table-fixed text-right text-[11px] sm:text-xs">
          <thead className={`bg-slate-50 dark:bg-slate-800/70 ${muted}`}>
            <tr>
              <th scope="col" className="w-[38%] p-2 text-left font-medium sm:p-3">品类 / 模型</th>
              <th scope="col" className="px-1 py-2 font-medium">官方<span className="block">基准价</span></th>
              <th scope="col" className="px-1 py-2 font-medium">内部严选<span className="block">核价参考</span></th>
              <th scope="col" className="p-2 font-medium sm:p-3">直连状态</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {liveTracks.map(({ track, selection }) => {
              const { officialBenchmarkCny: benchmark, lowestVerifiedUnitCny: lowest } = track;
              const lower = lowest != null && benchmark != null && lowest < benchmark;
              const title = sanitizeSupplyTrackTitle(track.modelSlug, track.title);
              return <tr key={track.id}>
                <th scope="row" className="p-2 text-left font-normal sm:p-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <strong className={ink}>{title}</strong>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      <span className="size-1.5 rounded-full bg-emerald-500" />可直连接入
                    </span>
                  </div>
                  <code className={`block break-all text-[11px] ${muted}`}>{track.modelSlug}</code>
                  <span className={muted}>
                    {track.unitLabel}
                    {verified && (track.primaryCount > 0 || track.backupCount > 0)
                      ? ` · ${track.primaryCount}主/${track.backupCount}备`
                      : " · 逐批实测中"}
                  </span>
                </th>
                <td className="px-1 py-2">{money(benchmark)}</td>
                <td className="px-1 py-2">
                  <strong className={lower ? "text-emerald-700 dark:text-emerald-400" : ink}>{money(lowest)}</strong>
                  <span className={`block text-[11px] ${muted}`}>
                    {verified ? `已实核 ${track.verifiedCount}` : "实测核验中"}
                  </span>
                </td>
                <td className="p-2 sm:p-3">
                  <button
                    type="button"
                    onClick={() => openModel(selection)}
                    className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                  >
                    报价接入<ChevronRight className="size-3" />
                  </button>
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    )}
    {!quotesPending && !quotesError && (
      <UnavailableTracksDisclosure tracks={unavailableTracks} domain={domain} verified={verified} inDrawer />
    )}
  </section>;
}

function SupplyMatrix({ detail, quotes, models, domain = DOMAIN, open }: {
  detail: Detail; quotes: Quotes; models: Map<string, Selection>; domain?: string; open: (selection: Selection) => void;
}) {
  const [filter, setFilter] = useState("");
  const pool = detail.data?.supplyPool;
  const verified = isSupplyPoolVerified(pool);
  const available = useMemo(() => matchLiveTracks(pool?.tracks, models), [pool?.tracks, models]);
  if (!pool) return <div className={`p-8 text-center text-xs ${muted}`} role="status">
    {detail.isPending ? "正在加载寻源池…" : detail.isError ? <RetryStation detail={detail} /> : "暂无可展示的单模型寻源线。"}
  </div>;
  const q = filter.trim().toLowerCase();
  const matchedTracks = pool.tracks.filter(t => {
    const title = sanitizeSupplyTrackTitle(t.modelSlug, t.title);
    return !q || `${title} ${t.modelSlug} ${categoryLabels[t.category]}`.toLowerCase().includes(q);
  });
  const allPartition = partitionSupplyTracks(pool.tracks, available);
  const { liveTracks, unavailableTracks } = partitionSupplyTracks(matchedTracks, available);
  const pending = !quotes.data && quotes.isPending;
  const unavailable = !quotes.data && quotes.isError;
  return <section className="space-y-3 bg-slate-50/50 p-3 text-xs leading-5 tnum sm:p-3.5 dark:bg-slate-950/40" aria-label="单模型寻源矩阵">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className={muted}>
        <p><strong className={ink}>
          {verified
            ? `全池初筛 ${pool.evaluatedSuppliersCount} 家 · 已签发实核 ${pool.verifiedSuppliersCount} 家`
            : `全池初筛 ${pool.evaluatedSuppliersCount} 家 · 逐批实测中`}
        </strong>
          <span className="ml-2" aria-live="polite">
            {pending
              ? `正在核对 ${domain} 实时报价…`
              : unavailable
                ? "网关报价暂不可用"
                : `可直连接入 ${allPartition.liveTracks.length} 款 · 暂未上线 ${allPartition.unavailableTracks.length} 款`}
          </span>
        </p>
        <p className="text-[11px]">
          {verified
            ? `主列表仅展示当前 ${domain} 已实时开放自助直连的模型；暂未上线模型归入底部折叠区，不提供接入命令。`
            : UNVERIFIED_SUPPLY_NOTICE}
        </p>
      </div>
      <label className="relative w-full sm:w-52">
        <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-slate-400" />
        <input type="search" aria-label="搜索寻源项目、型号或分类" placeholder="搜项目、型号或分类" value={filter} onChange={e => setFilter(e.target.value)}
          className="h-8 w-full rounded-lg border border-slate-200 bg-white pr-2 pl-7 focus:border-blue-400 focus:ring-2 focus:ring-blue-500/15 focus:outline-none dark:border-slate-700 dark:bg-slate-900" />
      </label>
    </div>
    {pending ? (
      <div role="status" className={`py-8 text-center ${muted}`}>正在核对 {domain} 可直连模型报价…</div>
    ) : unavailable ? (
      <div role="alert" className="rounded-lg border border-amber-200/80 bg-amber-50/70 p-4 text-center text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
        当前无法读取 {domain} 实时报价，暂无法核对可直连模型列表。
      </div>
    ) : (
      <>
        {liveTracks.length > 0 ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {liveTracks.map(({ track, selection }) => {
              const title = sanitizeSupplyTrackTitle(track.modelSlug, track.title);
              return <article key={track.id} className={`${card} flex min-w-0 flex-col gap-2.5 p-3.5 [overflow-wrap:anywhere]`}>
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className={`text-[13px] ${ink}`}>{title}</h3>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70">
                        <span className="size-1.5 rounded-full bg-emerald-500" />可直连接入
                      </span>
                      <span className={`shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] dark:bg-slate-800 ${muted}`}>{categoryLabels[track.category]}</span>
                    </div>
                  </div>
                  <code className={`block break-all text-[11px] ${muted}`}>{track.modelSlug}</code>
                </div>
                <div className={`flex flex-wrap gap-x-2 text-[11px] ${muted}`}>
                  <TrackCounts track={track} verified={verified} />
                </div>
                <dl className="mt-auto grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                  <div><dt className={`text-[11px] ${muted}`}>内部最低核价参考</dt><dd><ReferencePrice value={track.lowestVerifiedUnitCny} label={track.unitLabel} /></dd></div>
                  <div><dt className={`text-[11px] ${muted}`}>官方基准参考</dt><dd><ReferencePrice value={track.officialBenchmarkCny} label={track.unitLabel} /></dd></div>
                </dl>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={() => open(selection)}
                  aria-label={`${title} 当前网关可直连接入，查看实时报价与 API 接入`}
                  className="inline-flex items-center gap-1.5 self-start rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-emerald-700"
                >
                  <span>查看实时报价与 API 接入</span>
                  <ChevronRight className="size-3" />
                </button>
              </article>;
            })}
          </div>
        ) : (
          <p role="status" className={`py-6 text-center ${muted}`}>
            {q
              ? "当前可直连列表中没有匹配的模型，可展开下方「暂不提供自助服务」查看暂未上线项。"
              : "已载入的网关报价中暂无匹配的可直连寻源线。"}
          </p>
        )}
        <UnavailableTracksDisclosure tracks={unavailableTracks} domain={domain} verified={verified} />
      </>
    )}
    <MoreQuotes query={quotes} />
  </section>;
}

const VERIFIED_NODE_LABELS: Record<SupplyPool["anonymizedNodes"][number]["stageKind"], string> = {
  primary: "实测主用",
  backup: "实测热备",
  pilot: "实测试跑",
  verified: "已实核",
};

const VERIFIED_NODE_COLORS: Record<SupplyPool["anonymizedNodes"][number]["stageKind"], string> = {
  primary: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  backup: "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
  pilot: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  verified: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
};

function SupplyNodes({
  nodes,
  verified,
}: {
  nodes: SupplyPool["anonymizedNodes"];
  verified: boolean;
}) {
  const showVerifiedNodes = verified && nodes.length > 0;
  return <section className="space-y-2.5">
    <h3 className={`text-sm ${ink}`}>
      已签发匿名节点
      {showVerifiedNodes && <span className={`ml-1 text-xs font-normal ${muted}`}>{nodes.length} 个</span>}
    </h3>
    {!showVerifiedNodes ? (
      <p className={`border-y border-slate-200 py-4 text-xs leading-relaxed dark:border-slate-800 ${muted}`}>
        {UNVERIFIED_SUPPLY_NOTICE}
      </p>
    ) : (
      <div className="grid gap-2.5 sm:grid-cols-2">
        {nodes.map((node, index) => {
          const roleLabel = VERIFIED_NODE_LABELS[node.stageKind] ?? "已实核";
          const roleTone = VERIFIED_NODE_COLORS[node.stageKind] ?? VERIFIED_NODE_COLORS.verified;
          return <article key={`${node.alias}-${node.modelSlug}`} className={`${card} min-w-0 space-y-2.5 p-3`}>
            <div>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <h4 className={ink}>严选节点 #{String(index + 1).padStart(2, "0")}</h4>
                <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${roleTone}`}>{roleLabel}</span>
              </div>
              <p className={`text-[11.5px] font-medium ${ink}`}>{standardizeModelName(node.modelSlug)}</p>
              <code className={`block break-all text-[11px] ${muted}`}>{node.modelSlug}</code>
            </div>
            <dl className="grid grid-cols-2 gap-2">
              <div><dt className={muted}>核定单价</dt><dd className={ink}>{money(node.effectiveUnitCny)} {node.effectiveUnitCny != null && node.unitLabel}</dd></div>
              <div><dt className={muted}>汇率核验</dt><dd className={ink}>{formatSupplyRateGrade(node.rateGrade)}</dd></div>
              <div><dt className={muted}>30 天在线率</dt><dd className={ink}>{percent(node.uptime30d)}</dd></div>
              <div><dt className={muted}>中位响应延迟</dt><dd><LatencyBadge medianMs={node.medianMs} muted /></dd></div>
              <div className="col-span-2 flex items-baseline gap-2 border-t border-slate-100 pt-2 dark:border-slate-800">
                <dt className={`shrink-0 ${muted}`}>三单核账</dt><dd>{formatSupplyBillVerdict(node.billVerdict)}</dd>
              </div>
            </dl>
          </article>;
        })}
      </div>
    )}
  </section>;
}

const TRUST_TABS: ReadonlyArray<readonly [TrustTab, string]> = [
  ["report", "验真报告"],
  ["health", "性能与稳定性"],
  ["announcements", "站内公告"],
  ["supply", "多渠道寻源池"],
];

function AnnouncementsPanel({ announcements }: { announcements: SelfApiAnnouncement[] }) {
  const list = announcements.filter((a) => (a.content || "").trim().length > 0);
  if (list.length === 0) {
    return <V3EmptyState title="暂无站内公告" description="当前没有需要关注的维护或调价通知。" />;
  }
  return (
    <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
      {list.map((item) => (
        <article key={String(item.id)} className="space-y-1 py-3 first:pt-0">
          <div className="flex flex-wrap items-center gap-2">
            {item.publishDate && (
              <time dateTime={item.publishDate} className={`font-mono text-[11px] ${muted}`}>
                {item.publishDate}
              </time>
            )}
            {item.type && (
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                {item.type}
              </span>
            )}
          </div>
          <p className="whitespace-pre-wrap leading-relaxed text-slate-800 [overflow-wrap:anywhere] dark:text-slate-200">
            {item.content.trim()}
          </p>
          {item.extra && item.extra.trim() && (
            <p className={`whitespace-pre-wrap text-[11px] leading-relaxed [overflow-wrap:anywhere] ${muted}`}>
              {item.extra.trim()}
            </p>
          )}
        </article>
      ))}
    </div>
  );
}

function TrustDrawer({
  initialTab,
  ctx,
  detail,
  announcements,
  activeGroup,
  rows,
  pool,
  models,
  quotesPending,
  quotesError,
  openModel,
  close,
  browse,
}: {
  initialTab: TrustTab;
  ctx: ProviderCtx;
  detail: Detail;
  announcements: SelfApiAnnouncement[];
  activeGroup: string;
  rows: Quote[];
  pool: SupplyPool | undefined;
  models: Map<string, Selection>;
  quotesPending: boolean;
  quotesError: boolean;
  openModel: (selection: Selection) => void;
  close: () => void;
  browse: () => void;
}) {
  const [tab, setTab] = useState<TrustTab>(initialTab);
  useEffect(() => setTab(initialTab), [initialTab]);

  const verified = isSupplyPoolVerified(pool);
  const available = useMemo(() => matchLiveTracks(pool?.tracks, models), [pool?.tracks, models]);
  const { liveTracks, unavailableTracks } = useMemo(
    () => partitionSupplyTracks(pool?.tracks, available),
    [pool?.tracks, available],
  );
  const validAnnouncementCount = announcements.filter((a) => (a.content || "").trim().length > 0).length;
  const tabItems: ReadonlyArray<readonly [TrustTab, string]> = TRUST_TABS.map(([id, label]) =>
    id === "announcements" && validAnnouncementCount > 0
      ? [id, `${label} (${validAnnouncementCount})`]
      : [id, label],
  );

  return (
    <Drawer
      title="验真与公告"
      subtitle={`${ctx.name} (${ctx.domain}) · 透明体检、拨测稳定性、公告与寻源池`}
      close={close}
      tabs={
        <SideDrawerTabs<TrustTab>
          items={tabItems}
          active={tab}
          onChange={setTab}
          ariaLabel="验真与公告分类"
          idPrefix="trust-tab"
        />
      }
      footer={
        tab === "supply" ? (
          <>
            <span className={`inline-flex items-center ${muted}`}>选择已开放模型，查看分组报价与接入代码</span>
            <button type="button" onClick={browse} className={primary}>
              回到模型列表 →
            </button>
          </>
        ) : undefined
      }
    >
      <div key={tab} role="tabpanel" className={`${scrollArea} space-y-5 text-xs leading-5 tnum`}>
        {tab === "report" &&
          (detail.data ? (
            <VerificationReport data={detail.data} />
          ) : detail.isError ? (
            <RetryStation detail={detail} />
          ) : (
            <p className={muted}>正在读取验真报告…</p>
          ))}
        {tab === "health" && <Health detail={detail} groupName={activeGroup} rows={rows} />}
        {tab === "announcements" && <AnnouncementsPanel announcements={announcements} />}
        {tab === "supply" &&
          (pool ? (
            <>
              <SupplyMetrics pool={pool} />
              <SupplyTracks
                liveTracks={liveTracks}
                unavailableTracks={unavailableTracks}
                domain={ctx.domain}
                verified={verified}
                quotesPending={quotesPending}
                quotesError={quotesError}
                openModel={openModel}
              />
              <SupplyNodes nodes={pool.anonymizedNodes.slice(0, 12)} verified={verified} />
            </>
          ) : (
            <p className={muted}>供应链数据暂不可用。</p>
          ))}
      </div>
    </Drawer>
  );
}

function ModelDrawer({ selection, detail, ctx, signedIn, unit, change, close, market }: {
  market: Benchmarks;
  ctx: ProviderCtx;
  selection: Selection; detail: Detail; signedIn: boolean; unit: Unit; change: (unit: Unit) => void; close: () => void;
}) {
  const [tab, setTab] = useState<Panel>("overview");
  const [selectedId, setSelectedId] = useState(routeId(selection.row));
  const station = detail.data?.station;
  const { model_slug: slug, canonical } = selection.row;
  const benchmark = market.data?.get(slug);
  // 只为打开概览的非热门模型补查，避免逐卡请求。
  const fallback = useQuery({
    queryKey: ["self-api-model-market", signedIn, slug],
    queryFn: () => fetchModelDetail(slug, {}),
    enabled: tab === "overview" && !market.isPending && !benchmark && Boolean(slug),
    staleTime: 300_000,
    retry: 1,
  });
  // 站点搜索使用 canonical / display_name 模糊匹配，再用 slug 精确隔离同名版本。
  const query = useQuotes(ctx.domain, canonical || selection.row.display_name || slug, "", signedIn);
  const groupMetaMap = new Map(station?.groups.map(g => [g.name, g] as const));
  const routes = uniqueRoutes([...selection.routes, ...query.rows.filter(r => r.model_slug === slug)])
    .filter(r => !isPrivateOrPausedGroup(r.group_name, groupMetaMap.get(r.group_name)))
    .sort(byPrice);
  const row = routes.find(r => routeId(r) === selectedId) ?? routes[0] ?? selection.row;
  const blocked = isPrivateOrPausedGroup(row.group_name, groupMetaMap.get(row.group_name));
  const tabs = <div role="tablist" aria-label="模型详情" className="rp-no-scrollbar flex gap-5 overflow-x-auto px-4 sm:gap-8 sm:px-6">
    {TABS.map(([id, label], index) => <button key={id} type="button" id={`tab-${id}`} role="tab" aria-selected={tab === id}
      tabIndex={tab === id ? 0 : -1} aria-controls={`panel-${id}`} onClick={() => setTab(id)}
      onKeyDown={e => {
        const next = e.key === "ArrowRight" ? index + 1 : e.key === "ArrowLeft" ? index - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
        if (next == null) return;
        e.preventDefault();
        const target = TABS[(next + TABS.length) % TABS.length];
        if (target) {
          setTab(target[0]);
          document.getElementById(`tab-${target[0]}`)?.focus();
        }
      }}
      className={`relative shrink-0 whitespace-nowrap px-0.5 pt-1 pb-3 text-[13px] font-semibold transition-colors focus-visible:-outline-offset-2 ${tab === id
        ? "text-blue-700 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-blue-600 dark:text-blue-300 dark:after:bg-blue-400"
        : `${muted} hover:text-blue-500`}`}>
      {label}
    </button>)}
  </div>;
  return (
    <Drawer title={standardizeModelName(row.model_slug, row.display_name)} close={close} tabs={tabs}
      subtitle={<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="rounded-md bg-blue-50 px-2 font-medium text-blue-700 dark:bg-blue-950 dark:text-blue-300">当前通道 · {standardizeGatewayGroup(row.group_name).label}</span>
        <code className="break-all text-[11.5px]">{callId(row)}</code>
      </span>}
      footer={<>
        <Link href={`/playground?model=${encodeURIComponent(slug)}&rawModel=${encodeURIComponent(callId(row))}&baseUrl=${encodeURIComponent(ctx.baseUrl)}&name=${encodeURIComponent(ctx.name)}&group=${encodeURIComponent(row.group_name)}`} className={secondary}><FlaskConical className="h-3.5 w-3.5" />试跑模型</Link>
        {tab === "api" || blocked
          ? <button type="button" className={secondary} onClick={() => setTab("overview")}>切换通道</button>
          : <button type="button" className={primary} onClick={() => setTab("api")}>接入此通道 <ChevronRight className="h-3.5 w-3.5" /></button>}
      </>}>
      <div key={tab} id={`panel-${tab}`} role="tabpanel" tabIndex={0} aria-labelledby={`tab-${tab}`} className={scrollArea}>
        {tab === "overview" && <Overview benchmark={benchmark ?? fallback.data?.model}
          track={matchSupplyTrack(row.model_slug, row.family, detail.data?.supplyPool?.tracks)}
          verified={isSupplyPoolVerified(detail.data?.supplyPool)}
          close={close} routes={routes} query={query} row={row} choose={r => setSelectedId(routeId(r))}
          station={station} unit={unit} change={change} />}
        {tab === "health" && <Health detail={detail} row={row} groupName={row.group_name} rows={[row]} />}
        {tab === "api" && (blocked ? <p className="text-sm">该分组暂不提供服务，请切换到其他可用分组。</p> : <ApiAccess row={row} station={station} ctx={ctx} />)}
      </div>
    </Drawer>
  );
}

function ModelCards({ models, unit, open, data, market }: {
  market: Benchmarks;
  models: Selection[]; unit: Unit; open: (selection: Selection) => void; data: SiteDetailWithSupplyResponse | undefined;
}) {
  const records = probeRecords(data);
  return (
    <div className="grid grid-cols-1 gap-3 bg-slate-50/50 p-2.5 tnum sm:p-3.5 md:grid-cols-2 xl:grid-cols-3 dark:bg-slate-950/40">
      {models.map(model => {
        const { row, routes } = model;
        const name = standardizeModelName(row.model_slug, row.display_name);
        const probe = records.find(v => v.modelSlug === row.model_slug);
        const brand = resolveModelBrand(row.model_slug, row.family);
        const color = brand.tone === "orange" ? "bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300"
          : brand.tone === "emerald" ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
          : brand.tone === "violet" ? "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300"
          : "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300";
        const group = data?.station.groups.find(g => g.name === row.group_name);
        const groupStd = standardizeGatewayGroup(row.group_name, group?.desc, group?.caveats);
        const alternative = routes.find(r => r.group_name !== row.group_name) ?? routes[1];
        const altStd = alternative ? standardizeGatewayGroup(alternative.group_name) : null;
        const note = groupStd.caveats.join(" · ") || groupStd.summary || usage([row]);
        return (
          <article key={row.model_slug} className={`${card} group relative flex min-w-0 cursor-pointer flex-col gap-3.5 p-3.5 transition-all duration-200 hover:border-blue-300/80 hover:shadow-sm focus-within:border-blue-500 sm:p-4 dark:hover:border-blue-600`}
            onClick={e => {
              if (e.target instanceof Element && !e.target.closest("button") && !window.getSelection()?.toString()) open(model);
            }}>
            <div className="flex items-start gap-2.5">
              <div className={`flex size-9 shrink-0 items-center justify-center rounded-xl text-[13px] font-bold uppercase ring-1 ring-inset ring-current/10 ${color}`} aria-hidden="true">
                {brand.badge}
              </div>
              <div className="min-w-0 flex-1">
                <h3 className={`line-clamp-2 text-[15px] leading-5 tracking-tight [overflow-wrap:anywhere] ${ink}`} title={name}>{name}</h3>
                <div className={`mt-0.5 flex w-fit max-w-full font-mono text-[11px] ${muted}`}>
                  <CopyButton value={callId(row)} label={`复制调用名 ${callId(row)}`}><span className="truncate">{callId(row)}</span></CopyButton>
                </div>
              </div>
              <div className="flex max-w-[42%] flex-col items-end gap-1 text-right empty:hidden">
                <Savings row={row} />
              </div>
            </div>
            <div className="space-y-2">
              <PriceGrid row={row} unit={unit} />
              <MarketPrice row={row} model={market.data?.get(row.model_slug)} />
              <SupplyBadge row={row} tracks={data?.supplyPool?.tracks} verified={isSupplyPoolVerified(data?.supplyPool)} open={() => open(model)} />
            </div>
            <div className="mt-auto space-y-2">
              <div className="flex flex-wrap items-center gap-1.5" title={note || undefined}>
                <RouteLabel row={row} group={group} />
                <Protocols row={row} />
              </div>
              {alternative && altStd && <button type="button" aria-haspopup="dialog" onClick={() => open({ row: alternative, routes })}
                className={`flex w-full min-w-0 items-center gap-1.5 rounded-md text-left text-[11px] transition-colors hover:text-blue-600 dark:hover:text-blue-400 ${muted}`}>
                <span className="truncate">另选 {alternative.group_name === row.group_name ? callId(alternative) : altStd.label}</span>
                <span className="ml-auto shrink-0">{alternative.kind === "call" ? <>单次 {money(alternative.call_cny)}</> : <>输入 {money(alternative.input_cny, unit)} /{unit}</>}</span>
                <ChevronRight className="size-3 shrink-0" />
              </button>}
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
                <ModelStatus station={data?.station} probe={probe} compact />
                <div className="ml-auto flex shrink-0 items-center gap-2.5">
                  <Link href={`/model/${encodeURIComponent(row.model_slug)}`} onClick={e => e.stopPropagation()}
                    className={`inline-flex items-center gap-0.5 text-[11px] font-medium hover:text-blue-600 dark:hover:text-blue-400 ${muted}`}
                    title={`去全市场比价榜横向对比 ${name}`}>
                    比全网 ↗
                  </Link>
                  <button type="button" aria-haspopup="dialog" aria-label={`查看 ${name} 详情${routes.length > 1 ? `，比较 ${routes.length} 条路线` : ""}`} onClick={() => open(model)}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded py-0.5 font-semibold text-blue-600 group-hover:text-blue-700 dark:text-blue-400 dark:group-hover:text-blue-300">
                    {routes.length > 1 ? `${routes.length} 条路线 · 详情` : "详情"} <ChevronRight className="size-3.5 transition-transform motion-safe:group-hover:translate-x-0.5" />
                  </button>
                </div>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
function Comparison({
  results,
  groupedByModel,
  ctx,
  unit,
  compact,
  expandedKey,
  onToggleExpand,
  open,
  data,
  market,
}: {
  market: Benchmarks;
  results: ReturnType<typeof catalog>;
  groupedByModel: boolean;
  ctx: ProviderCtx;
  unit: Unit;
  compact: boolean;
  expandedKey: string | null;
  onToggleExpand: (key: string) => void;
  open: (selection: Selection) => void;
  data: SiteDetailWithSupplyResponse | undefined;
}) {
  const records = probeRecords(data);
  const cellPy = compact ? "py-1.5" : "py-2.5";
  const station = data?.station;
  const items = useMemo(
    () =>
      groupedByModel
        ? Array.from(results.models.values()).map((sel) => ({ row: sel.row, altRoutes: sel.routes }))
        : results.ordered.map((row) => ({
            row,
            altRoutes: results.models.get(row.model_slug)?.routes ?? [row],
          })),
    [groupedByModel, results],
  );

  return (
    <>
      {/* Desktop Compact Table */}
      <div className="hidden lg:block overflow-x-auto">
        <table className="w-full min-w-[920px] text-left text-[12px] leading-tight tnum">
        <thead className="border-b border-slate-200/80 bg-slate-50/70 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-400">
          <tr>
            <th scope="col" className="w-9 py-2 pl-3 pr-1 text-center">#</th>
            <th scope="col" className="w-[27%] py-2 px-2">模型 · 路线 · 协议</th>
            <th scope="col" className="w-[21%] py-2 px-2">实付单价</th>
            <th scope="col" className="w-[18%] py-2 px-2">可用性 · 实测</th>
            <th scope="col" className="hidden lg:table-cell w-[15%] py-2 px-2">缓存 · 寻源</th>
            <th scope="col" className="w-[176px] py-2 pl-1 pr-3 text-right whitespace-nowrap">操作</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
          {items.map(({ row, altRoutes }, idx) => {
            const key = routeId(row);
            const isExpanded = expandedKey === key;
            const [input, output, cache] = prices(row, unit);
            const name = standardizeModelName(row.model_slug, row.display_name);
            const show = () => open({ row, routes: altRoutes });
            const group = station?.groups.find((g) => g.name === row.group_name);
            const groupStd = standardizeGatewayGroup(row.group_name, group?.desc, group?.caveats);
            const probe = records.find((v) => v.modelSlug === row.model_slug);
            const brand = resolveModelBrand(row.model_slug, row.family);
            const badgeTone =
              brand.tone === "orange"
                ? "bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300"
                : brand.tone === "emerald"
                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                  : brand.tone === "violet"
                    ? "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300"
                    : "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300";
            const track = matchSupplyTrack(row.model_slug, row.family, data?.supplyPool?.tracks);
            const bench = market.data?.get(row.model_slug);
            const cachePct = formatCacheHitPct(probe?.cacheHitRate);
            const hasCachePrice = row.kind !== "call" && row.cache_cny != null;

            return (
              <Fragment key={key}>
                <tr
                  onClick={() => onToggleExpand(key)}
                  className={`group cursor-pointer transition-colors ${
                    isExpanded
                      ? "bg-blue-50/55 dark:bg-blue-950/30"
                      : "hover:bg-slate-50/90 dark:hover:bg-slate-800/40"
                  }`}
                >
                  <td className={`${cellPy} pl-3 pr-1 text-center text-[11px] font-medium text-slate-400`}>
                    {idx + 1}
                  </td>
                  <td className={`${cellPy} px-2`}>
                    <div className="flex items-start gap-2 min-w-0">
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-lg text-[10.5px] font-bold uppercase ring-1 ring-inset ring-current/10 ${badgeTone}`}
                      >
                        {brand.badge}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[13px] font-semibold text-slate-900 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400">
                            {name}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            {groupStd.label || "标准通道"}
                          </span>
                          {(groupStd.caveats.length > 0 || row.lane === "caveat") && (
                            <span
                              title={groupStd.caveats.join(" · ") || "特惠/条件分组"}
                              className="rounded bg-amber-50 px-1 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                            >
                              有条件
                            </span>
                          )}
                          <Protocols row={row} />
                        </div>
                        <div className={`mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10.5px] ${muted}`}>
                          <span onClick={(e) => e.stopPropagation()}>
                            <CopyButton value={callId(row)} label={`复制调用名 ${callId(row)}`}>
                              <span className="max-w-[210px] truncate">{callId(row)}</span>
                            </CopyButton>
                          </span>
                          {altRoutes.length > 1 && (
                            <span className="font-sans text-[10.5px] text-blue-600 dark:text-blue-400">
                              +{altRoutes.length - 1} 备选组
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </td>

                  <td className={`${cellPy} px-2`}>
                    <div className="flex flex-wrap items-baseline gap-1.5">
                      {row.kind === "call" ? (
                        <strong className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                          {input}<span className="text-[10.5px] font-normal text-slate-400"> /次</span>
                        </strong>
                      ) : (
                        <strong className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                          {input}<span className="text-[10.5px] font-normal text-slate-400"> /{unit}入</span>
                        </strong>
                      )}
                      <Savings row={row} />
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500 dark:text-slate-400">
                      {row.kind !== "call" && (
                        <span>入 {input} · 出 {output}{hasCachePrice && <> · 缓 {cache}</>} <span className="text-[10px] text-slate-400">/{unit}</span></span>
                      )}
                      <MarketPrice row={row} model={bench} deltaOnly />
                    </div>
                  </td>

                  <td className={`${cellPy} px-2`}>
                    <StabilityMeter
                      scope="model"
                      compact
                      uptime30d={station?.uptime30d ?? null}
                      medianMs={station?.medianMs ?? null}
                      hbStrip={station?.hbStrip ?? ""}
                      verifLevel={station?.verifLevel ?? "L0"}
                      modelVerifLevel={probe ? "model_verified" : "station_only"}
                      defaultGroupAvailable={row.group_name === "default"}
                      truth={
                        probe
                          ? {
                              hasModelProbedTtft: positive(probe.ttftMs) != null,
                              modelProbedTtftMs: probe.ttftMs ?? null,
                              modelProbedTps: probe.tps ?? null,
                              modelProbeSource: probe.sourceName || (ctx.slug === "agentied" ? "Agentied 实测" : "实测"),
                              uptimeSamples: null,
                              externalStationLatencyMs: null,
                              externalProbeSource: null,
                              siteReachableRecent: station?.status === "active",
                            }
                          : undefined
                      }
                    />
                  </td>

                  <td className={`hidden lg:table-cell ${cellPy} px-2`}>
                    <div className="space-y-0.5 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {cachePct ? (
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">缓存命中 {cachePct}</span>
                        ) : hasCachePrice ? (
                          <span className="font-medium text-slate-700 dark:text-slate-200">支持缓存价</span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </div>
                      {track && track.verifiedCount > 0 ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            show();
                          }}
                          className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                        >
                          <TrackCounts track={track} verified={isSupplyPoolVerified(data?.supplyPool)} />
                        </button>
                      ) : (
                        <Link
                          href={`/model/${encodeURIComponent(row.model_slug)}`}
                          onClick={(e) => e.stopPropagation()}
                          className="text-[10.5px] text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
                        >
                          全网比价 ↗
                        </Link>
                      )}
                    </div>
                  </td>

                  <td
                    className={`${cellPy} pl-1 pr-3 text-right whitespace-nowrap`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="inline-flex items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          appStore.openConfigGenerator({
                            name: ctx.name,
                            baseUrl: ctx.baseUrl,
                            model: callId(row),
                            rawModel: callId(row),
                            group: row.group_name,
                            protocol: supportsMessages(row, station) ? "anthropic" : "openai",
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-blue-700"
                        title="弹出客户端配置生成器（Claude Code / Codex / Cursor / Cherry Studio）"
                      >
                        <Terminal className="h-3 w-3" />
                        配端
                      </button>
                      <Link
                        href={`/playground?model=${encodeURIComponent(row.model_slug)}&rawModel=${encodeURIComponent(callId(row))}&baseUrl=${encodeURIComponent(ctx.baseUrl)}&name=${encodeURIComponent(ctx.name)}&group=${encodeURIComponent(row.group_name)}`}
                        className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        title="带入此模型与线路去实测沙盒验证 TTFT 与原始回显"
                      >
                        <FlaskConical className="h-3 w-3" />
                        试跑
                      </Link>
                      <button
                        type="button"
                        onClick={() => onToggleExpand(key)}
                        aria-expanded={isExpanded}
                        className="inline-flex items-center rounded-md border border-slate-200/90 bg-slate-50 px-1.5 py-1 text-[11px] font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        title={isExpanded ? "收起路线详情" : "展开多分组对比、官网锚点与接入指引"}
                      >
                        {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </td>
                </tr>

                {/* L1 Inline Progressive Disclosure Row (mirrors MarketPage expandedRow) */}
                {isExpanded && (
                  <tr className="bg-slate-50/75 dark:bg-slate-950/60">
                    <td colSpan={6} className="px-4 py-3">
                      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
                        <div className="space-y-2 lg:col-span-7">
                          <V3SectionHeader title="同模型分组路线" count={altRoutes.length} right={<MarketPrice row={row} model={bench} />} />
                          <div className="border-b border-slate-100 dark:border-slate-800">
                            <div className="divide-y divide-slate-100 dark:divide-slate-800">
                              {altRoutes.map((alt) => {
                                const altG = station?.groups.find((g) => g.name === alt.group_name);
                                const altStd = standardizeGatewayGroup(alt.group_name, altG?.desc, altG?.caveats);
                                const [ai, ao, ac] = prices(alt, unit);
                                const activeAlt = routeId(alt) === key;
                                return (
                                  <div
                                    key={routeId(alt)}
                                    className={`flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11.5px] ${
                                      activeAlt ? "bg-blue-50/50 dark:bg-blue-950/30" : ""
                                    }`}
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                      <strong className="font-semibold text-slate-800 dark:text-slate-100">
                                        {altStd.label || alt.group_name}
                                      </strong>
                                      <code className="text-[10.5px] text-slate-500">{callId(alt)}</code>
                                      {altStd.caveats.length > 0 && (
                                        <span className="text-[10.5px] text-amber-700 dark:text-amber-400">
                                          · {altStd.caveats[0]}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-3 shrink-0">
                                      <span className="text-slate-600 dark:text-slate-300">
                                        {alt.kind === "call" ? (
                                          <>每次 {ai}</>
                                        ) : (
                                          <>入 {ai} / 出 {ao}{alt.cache_cny != null && <> / 缓 {ac}</>}</>
                                        )}
                                      </span>
                                      <Savings row={alt} />
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
                          <div className="space-y-1.5 text-[11.5px]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-slate-800 dark:text-slate-100">快速接入信息</span>
                              <span className="text-[10.5px] text-slate-400">
                                {ctx.isSelfOperated && ctx.quotaPerCny === 500000 ? "1:1 人民币 · 统一余额" : "按站方额度口径 · 统一余额"}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1 font-mono text-[11px] dark:bg-slate-950">
                              <span className="truncate text-slate-600 dark:text-slate-300">Base URL: {ctx.baseUrl}</span>
                              <CopyButton value={ctx.baseUrl} label="复制 Base URL" />
                            </div>
                            <div className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1 font-mono text-[11px] dark:bg-slate-950">
                              <span className="truncate text-slate-600 dark:text-slate-300">Model: {callId(row)}</span>
                              <CopyButton value={callId(row)} label="复制模型调用名" />
                            </div>
                            {row.group_name !== "default" && (
                              <p className="text-[11px] text-amber-700 dark:text-amber-400">
                                提示：该路线属「{groupStd.label || row.group_name}」分组，在 {ctx.name} 控制台新建 Key 时请选择对应分组。
                              </p>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-slate-100 pt-2 dark:border-slate-800">
                            <Link
                              href={`/model/${encodeURIComponent(row.model_slug)}`}
                              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:text-slate-300"
                            >
                              全网比价榜 ↗
                            </Link>
                            <button
                              type="button"
                              onClick={() => appStore.openMiniBrowser(ctx.domain, ctx.name)}
                              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:text-slate-300"
                            >
                              站内开窗建 Key
                            </button>
                            <button
                              type="button"
                              onClick={show}
                               className={primary}
                            >
                              完整验真与接入抽屉 →
                            </button>
                          </div>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>

      {/* Native Mobile Route Card List (< lg: zero horizontal table scroll) */}
      <div className="lg:hidden divide-y divide-slate-100 tnum dark:divide-slate-800/80">
        {items.map(({ row, altRoutes }, idx) => {
          const key = routeId(row);
          const isExpanded = expandedKey === key;
          const [input, output, cache] = prices(row, unit);
          const name = standardizeModelName(row.model_slug, row.display_name);
          const show = () => open({ row, routes: altRoutes });
          const group = station?.groups.find((g) => g.name === row.group_name);
          const groupStd = standardizeGatewayGroup(row.group_name, group?.desc, group?.caveats);
          const probe = records.find((v) => v.modelSlug === row.model_slug);
          const brand = resolveModelBrand(row.model_slug, row.family);
          const badgeTone =
            brand.tone === "orange"
              ? "bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300"
              : brand.tone === "emerald"
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                : brand.tone === "violet"
                  ? "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300"
                  : "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300";
          const track = matchSupplyTrack(row.model_slug, row.family, data?.supplyPool?.tracks);
          const bench = market.data?.get(row.model_slug);
          const cachePct = formatCacheHitPct(probe?.cacheHitRate);
          const hasCachePrice = row.kind !== "call" && row.cache_cny != null;
          const uptimeTxt = station?.uptime30d != null ? `可达 ${Math.round(station.uptime30d)}%` : null;
          const speedTxt = positive(probe?.ttftMs)
            ? `首字 ${latency(probe?.ttftMs)}`
            : positive(station?.medianMs)
              ? latency(station?.medianMs)
              : null;

          return (
            <article
              key={key}
              onClick={() => onToggleExpand(key)}
              className={`cursor-pointer px-3 py-2.5 transition-colors ${
                isExpanded
                  ? "bg-blue-50/45 dark:bg-blue-950/25"
                  : "active:bg-slate-50 dark:active:bg-slate-800/40"
              }`}
            >
              {/* Row 1: Model badge + Name + Route badge | Monthly estimate + Savings */}
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[10.5px] font-bold uppercase ring-1 ring-inset ring-current/10 ${badgeTone}`}
                  >
                    {brand.badge}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-1.5 min-w-0">
                      <span className="shrink-0 text-[10.5px] font-medium text-slate-400">#{idx + 1}</span>
                      <h3 className="min-w-0 break-words text-[13.5px] font-semibold leading-snug text-slate-900 dark:text-slate-100">
                        {name}
                      </h3>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <span className="inline-flex max-w-full truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {groupStd.label || "标准通道"}
                      </span>
                      {(groupStd.caveats.length > 0 || row.lane === "caveat") && (
                        <span className="rounded bg-amber-50 px-1 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                          有条件
                        </span>
                      )}
                      {altRoutes.length > 1 && (
                        <span className="text-[10.5px] font-medium text-blue-600 dark:text-blue-400">
                          +{altRoutes.length - 1}组
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                  {row.kind === "call" ? (
                    <strong className="whitespace-nowrap text-[14.5px] font-bold leading-tight text-slate-900 dark:text-white">
                      {input}
                      <span className="text-[10.5px] font-normal text-slate-400">/次</span>
                    </strong>
                  ) : (
                    <strong className="whitespace-nowrap text-[14.5px] font-bold leading-tight text-slate-900 dark:text-white">
                      {input}
                      <span className="text-[10.5px] font-normal text-slate-400">/{unit}入</span>
                    </strong>
                  )}
                  <Savings row={row} />
                </div>
              </div>

              {/* Row 2: Compact Unit Pricing + Availability/Probe + 1-Tap Actions */}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 rounded-lg bg-slate-50/85 px-2.5 py-1.5 dark:bg-slate-950/55">
                <div className="min-w-0 flex-1 space-y-0.5 text-[11px] leading-4 text-slate-600 dark:text-slate-300">
                  {row.kind !== "call" ? (
                    <div className="flex flex-wrap items-center gap-x-1.5">
                      <span>
                        入 <b className="font-semibold text-slate-800 dark:text-slate-100">{input}</b>
                      </span>
                      <span className="text-slate-300 dark:text-slate-700">·</span>
                      <span>
                        出 <b className="font-semibold text-slate-800 dark:text-slate-100">{output}</b>
                      </span>
                      {hasCachePrice && (
                        <>
                          <span className="text-slate-300 dark:text-slate-700">·</span>
                          <span>缓 {cache}</span>
                        </>
                      )}
                      <span className="text-[10px] text-slate-400">/{unit}</span>
                    </div>
                  ) : (
                    <div>按次计费 · 统一余额直扣</div>
                  )}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                    {(uptimeTxt || speedTxt) && (
                      <span className="inline-flex items-center gap-1">
                        <span>{[uptimeTxt, speedTxt].filter(Boolean).join(" · ")}</span>
                      </span>
                    )}
                    {probe && (
                      <Verdict probe={probe} />
                    )}
                    {cachePct && (
                      <span className="font-medium text-emerald-700 dark:text-emerald-400">缓存命中 {cachePct}</span>
                    )}
                  </div>
                </div>

                <div
                  className="flex shrink-0 items-center gap-1.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() =>
                      appStore.openConfigGenerator({
                        name: ctx.name,
                        baseUrl: ctx.baseUrl,
                        model: callId(row),
                        rawModel: callId(row),
                        group: row.group_name,
                        protocol: supportsMessages(row, station) ? "anthropic" : "openai",
                      })
                    }
                    className="inline-flex min-h-[34px] items-center justify-center gap-1 whitespace-nowrap rounded-md bg-blue-600 px-2.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-blue-700"
                    title="弹出客户端配置生成器（Claude Code / Codex / Cursor / Cherry Studio）"
                  >
                    <Terminal className="h-3 w-3 shrink-0" />
                    <span>配端</span>
                  </button>
                  <Link
                    href={`/playground?model=${encodeURIComponent(row.model_slug)}&rawModel=${encodeURIComponent(callId(row))}&baseUrl=${encodeURIComponent(ctx.baseUrl)}&name=${encodeURIComponent(ctx.name)}&group=${encodeURIComponent(row.group_name)}`}
                    className="inline-flex min-h-[34px] items-center justify-center gap-0.5 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <FlaskConical className="h-3 w-3 shrink-0" />
                    <span>试跑</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => onToggleExpand(key)}
                    aria-expanded={isExpanded}
                    aria-label={isExpanded ? "收起路线详情" : "展开路线详情"}
                    className="inline-flex min-h-[34px] w-8 items-center justify-center rounded-md border border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {/* L1 Inline Detail Drawer on Mobile (flat hairline dividers, zero card-in-card nesting) */}
              {isExpanded && (
                <div
                  className="mt-2.5 space-y-2.5 border-t border-slate-200/80 pt-2.5 text-[11.5px] dark:border-slate-800"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <Protocols row={row} />
                    {track && track.verifiedCount > 0 && (
                      <button
                        type="button"
                        onClick={show}
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        <TrackCounts track={track} verified={isSupplyPoolVerified(data?.supplyPool)} />
                      </button>
                    )}
                  </div>

                  <MarketPrice row={row} model={bench} />

                  {/* All group routes for this model */}
                  <div className="space-y-1 border-t border-slate-100 pt-2 dark:border-slate-800">
                    <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                      同模型全部分组路线（{altRoutes.length} 条）
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {altRoutes.map((alt) => {
                        const altG = station?.groups.find((g) => g.name === alt.group_name);
                        const altStd = standardizeGatewayGroup(alt.group_name, altG?.desc, altG?.caveats);
                        const [ai, ao, ac] = prices(alt, unit);
                        const activeAlt = routeId(alt) === key;
                        return (
                          <div
                            key={routeId(alt)}
                            className={`space-y-1 py-2 text-[11px] ${
                              activeAlt ? "bg-blue-50/45 px-2 -mx-2 rounded dark:bg-blue-950/25" : ""
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <strong className="font-semibold text-slate-800 dark:text-slate-100">
                                {altStd.label || alt.group_name}
                              </strong>
                              <Savings row={alt} />
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-1 text-slate-600 dark:text-slate-300">
                              <code className="break-all text-[10.5px] text-slate-500">{callId(alt)}</code>
                              <span>
                                {alt.kind === "call" ? (
                                  <>每次 {ai}</>
                                ) : (
                                  <>
                                    入 {ai} / 出 {ao}
                                    {alt.cache_cny != null && <> / 缓 {ac}</>}
                                  </>
                                )}
                              </span>
                            </div>
                            {altStd.caveats.length > 0 && (
                              <div className="text-[10.5px] text-amber-700 dark:text-amber-400">
                                注意：{altStd.caveats[0]}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Quick Endpoints & Copy */}
                  <div className="space-y-1.5 border-t border-slate-100 pt-2 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-slate-800 dark:text-slate-100">快速接入信息</span>
                      <span className="text-[10.5px] text-slate-400">
                        {ctx.isSelfOperated && ctx.quotaPerCny === 500000 ? "1:1 人民币 · 统一余额" : "按站方额度口径 · 统一余额"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1.5 font-mono text-[11px] dark:bg-slate-950">
                      <span className="min-w-0 truncate text-slate-600 dark:text-slate-300">Base: {ctx.baseUrl}</span>
                      <CopyButton value={ctx.baseUrl} label="复制 Base URL" />
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1.5 font-mono text-[11px] dark:bg-slate-950">
                      <span className="min-w-0 truncate text-slate-600 dark:text-slate-300">Model: {callId(row)}</span>
                      <CopyButton value={callId(row)} label="复制模型调用名" />
                    </div>
                    {row.group_name !== "default" && (
                      <p className="text-[11px] leading-snug text-amber-700 dark:text-amber-400">
                        提示：该路线属「{groupStd.label || row.group_name}」分组，在 {ctx.name} 控制台新建 Key 时请选择对应分组。
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <Link
                        href={`/model/${encodeURIComponent(row.model_slug)}`}
                        className="inline-flex min-h-[34px] items-center rounded-md border border-slate-200 px-2.5 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:text-slate-300"
                      >
                        全网比价榜 ↗
                      </Link>
                      <button
                        type="button"
                        onClick={() => appStore.openMiniBrowser(ctx.domain, ctx.name)}
                        className="inline-flex min-h-[34px] items-center rounded-md border border-slate-200 px-2.5 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:text-slate-300"
                      >
                        站内开窗建 Key
                      </button>
                      <button
                        type="button"
                        onClick={show}
                        className="ml-auto inline-flex min-h-[34px] items-center rounded-md bg-slate-900 px-2.5 text-[11px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-700 dark:text-white"
                      >
                        完整验真与接入 →
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </>
  );
}

export function SelfApiPage() {
  const { authToken } = useAppStore();
  const signedIn = Boolean(authToken);
  const [selectedProviderSlug, setSelectedProviderSlug] = useState("");
  const [toolIntent, setToolIntent] = useState<ToolIntentId | null>(null);
  const [series, setSeries] = useState("");
  const [group, setGroup] = useState("");
  const [onlyCache, setOnlyCache] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("default");
  const [unit, setUnit] = useState<Unit>("1M");
  const [view, setView] = useState<View>("table");
  const [density, setDensity] = useState<"compact" | "comfortable">("compact");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<Selection | GatewayPanel | null>(null);

  const providersQuery = useQuery({
    queryKey: ["self-api-providers"],
    queryFn: fetchSelfApiProviders,
    staleTime: 120_000,
    retry: 1,
  });
  const providers: DirectProviderSummary[] = useMemo(
    () => (providersQuery.data?.providers ?? []).filter((p) => p.status !== "paused"),
    [providersQuery.data?.providers],
  );
  const hasLoadedEmptyProviders = Boolean(providersQuery.data) && providers.length === 0;
  const activeProvider = useMemo(
    () =>
      providers.find((p) => p.slug === selectedProviderSlug) ??
      providers.find((p) => p.slug === providersQuery.data?.defaultProvider) ??
      providers[0],
    [providers, providersQuery.data?.defaultProvider, selectedProviderSlug],
  );
  const providerSlug = hasLoadedEmptyProviders
    ? ""
    : activeProvider?.slug || selectedProviderSlug || "agentied";

  const liveStatusQuery = useQuery({
    enabled: !hasLoadedEmptyProviders && Boolean(providerSlug),
    queryKey: ["self-api-live-status", providerSlug],
    queryFn: () => fetchSelfApiLiveStatus(providerSlug),
    staleTime: 60_000,
    retry: 1,
  });
  const liveStatus = liveStatusQuery.data;

  const ctx = useMemo<ProviderCtx>(() => {
    const domain = activeProvider?.domain || DEFAULT_PROVIDER_CTX.domain;
    const origin = (liveStatus?.origin || activeProvider?.origin || `https://${domain}`).replace(/\/+$/, "");
    const baseUrl = (liveStatus?.baseUrl || activeProvider?.baseUrl || `${origin}/v1`).replace(/\/+$/, "");
    const name = activeProvider?.name || liveStatus?.providerName || DEFAULT_PROVIDER_CTX.name;
    const signupUrl =
      activeProvider?.registerUrl ||
      liveStatus?.registerUrl ||
      (domain === DOMAIN ? SIGNUP : `${origin}/register`);
    const isSelfOperated =
      activeProvider != null
        ? Boolean(activeProvider.isSelfOperated)
        : liveStatus?.isSelfOperated != null
          ? Boolean(liveStatus.isSelfOperated)
          : DEFAULT_PROVIDER_CTX.isSelfOperated;
    const quotaPerCny =
      liveStatus?.quotaPerCny ??
      activeProvider?.quotaPerCny ??
      DEFAULT_PROVIDER_CTX.quotaPerCny;
    return { slug: providerSlug, name, domain, origin, baseUrl, signupUrl, isSelfOperated, quotaPerCny };
  }, [activeProvider, liveStatus, providerSlug]);

  const detail = useStation(ctx.domain, signedIn, !hasLoadedEmptyProviders);
  const supplyPool = detail.data?.supplyPool;
  const market = useBenchmarks(signedIn);
  const station = detail.data?.station;

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(input.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [input]);

  // Clear group filter, expanded row & drawer cleanly when switching direct-connect provider
  useEffect(() => {
    setGroup("");
    setExpandedKey(null);
    setDrawer(null);
  }, [providerSlug]);

  const matrix = view === "supply";
  const seriesQuery = series === "Hunyuan" ? "hy" : series;
  const baseQuotes = useQuotes(ctx.domain, "", "", signedIn, !hasLoadedEmptyProviders);
  const groupMetaMap = useMemo(
    () => new Map(station?.groups.map((g) => [g.name, g] as const)),
    [station],
  );
  const activeGroup = group && !isPrivateOrPausedGroup(group, groupMetaMap.get(group)) ? group : "";
  const quotes = useQuotes(
    ctx.domain,
    matrix ? "" : search || seriesQuery,
    matrix ? "" : activeGroup,
    signedIn,
    !hasLoadedEmptyProviders,
  );
  const unfiltered = useQuotes(ctx.domain, search || seriesQuery, "", signedIn, false);
  const knownRows = useMemo(
    () =>
      activeGroup && !matrix
        ? uniqueRoutes([...unfiltered.rows.filter((r) => r.group_name !== activeGroup), ...quotes.rows])
        : quotes.rows,
    [activeGroup, matrix, unfiltered.rows, quotes.rows],
  );
  const groups = useMemo(() => groupIndex(station, knownRows, activeGroup), [station, knownRows, activeGroup]);
  const pausedGroups = useMemo(() => {
    if (!station?.groups.length) return [];
    return station.groups
      .filter((g) => g.selectable === false && !isPrivateGroupName(g.name))
      .map((g) => {
        const std = standardizeGatewayGroup(g.name, g.desc, g.caveats);
        return {
          name: g.name,
          label: std.label || g.name,
          summary: std.summary,
        };
      });
  }, [station]);

  const liveCatalog = useMemo(() => {
    const publicRows = baseQuotes.rows.filter(
      (row) => !isPrivateOrPausedGroup(row.group_name, groupMetaMap.get(row.group_name)),
    );
    return catalog(publicRows, "default");
  }, [baseQuotes.rows, groupMetaMap]);

  const liveTrackMap = useMemo(
    () => matchLiveTracks(supplyPool?.tracks, liveCatalog.models),
    [supplyPool?.tracks, liveCatalog.models],
  );
  const { liveTracks, unavailableTracks } = useMemo(
    () => partitionSupplyTracks(supplyPool?.tracks, liveTrackMap),
    [supplyPool?.tracks, liveTrackMap],
  );
  const liveReachable = liveStatus?.upstreamReachable;
  const showLiveFresh = Boolean(
    liveStatus?.ok && !liveStatusQuery.isError && liveReachable !== false,
  );
  const liveModelCount = Math.max(
    liveReachable === false ? 0 : (liveStatus?.modelCount ?? 0),
    station?.modelCount ?? 0,
    liveCatalog.models.size,
  );
  const liveTrackCount = liveTracks.length;
  const announcements = useMemo(
    () => (liveStatus?.announcements ?? []).filter((a) => (a.content || "").trim().length > 0),
    [liveStatus?.announcements],
  );

  const results = useMemo(() => {
    const family = series.toLowerCase();
    const q = search.toLowerCase();
    const rows = knownRows.filter((row) => {
      if (isPrivateOrPausedGroup(row.group_name, groupMetaMap.get(row.group_name))) return false;
      if (matrix) return true;
      if (toolIntent && !matchToolIntent(row, toolIntent)) return false;
      if (onlyCache && (row.kind === "call" || row.cache_cny == null)) return false;
      if (onlyFree && row.is_free !== 1) return false;
      const brand = resolveModelBrand(row.model_slug, row.family);
      const stdName = standardizeModelName(row.model_slug, row.display_name);
      const stdGroup = standardizeGatewayGroup(row.group_name);
      const identity = `${row.canonical} ${row.model_slug} ${row.display_name} ${stdName} ${callId(row)}`.toLowerCase();
      if (family && brand.family.toLowerCase() !== family && !`${row.family} ${identity}`.toLowerCase().includes(family)) return false;
      return !q || `${identity} ${row.group_name} ${stdGroup.label}`.toLowerCase().includes(q);
    });
    if (matrix || !activeGroup) return catalog(rows, matrix ? "default" : sort);
    const current = catalog(rows.filter((r) => r.group_name === activeGroup), sort);
    for (const row of rows) {
      if (row.group_name !== activeGroup) current.models.get(row.model_slug)?.routes.push(row);
    }
    return current;
  }, [knownRows, groupMetaMap, activeGroup, series, search, toolIntent, onlyCache, onlyFree, sort, matrix]);

  const activeAdvancedCount = (onlyCache ? 1 : 0) + (onlyFree ? 1 : 0) + (unit === "1K" ? 1 : 0);
  const filtered = Boolean(toolIntent || series || activeGroup || onlyCache || onlyFree || input.trim() || sort !== "default");

  function reset() {
    setToolIntent(null);
    setSeries("");
    setGroup("");
    setOnlyCache(false);
    setOnlyFree(false);
    setInput("");
    setSearch("");
    setSort("default");
    setExpandedKey(null);
  }

  const busy = quotes.isPending || input.trim() !== search;
  const total = quotes.data?.pages[0]?.pagination.total;
  const close = () => setDrawer(null);
  const consoleRef = useRef<SelfApiConsoleHandle>(null);
  const directory = useRef<HTMLElement>(null);
  const teamBillingRef = useRef<HTMLElement>(null);
  const scrolledTeamHash = useRef(false);

  function openSupplierOnboarding() {
    appStore.openInquiryModal("business", "自营多渠道供应商 / 认证店铺接入申请");
  }

  function openEnterpriseInquiry() {
    appStore.openInquiryModal("enterprise", "自营 API 页 · 团队直采与对公开票");
  }

  const firstNonCallRow = useMemo(
    () =>
      liveCatalog.ordered.find((r) => r.kind !== "call" && r.group_name === "default") ??
      liveCatalog.ordered.find((r) => r.kind !== "call"),
    [liveCatalog.ordered],
  );
  const headerDefaultModel =
    ctx.slug === "agentied"
      ? (firstNonCallRow ? callId(firstNonCallRow) : "deepseek-v4.1-flash")
      : (firstNonCallRow ? callId(firstNonCallRow) : "");
  const headerPlaygroundHref = useMemo(() => {
    const qs = new URLSearchParams();
    if (firstNonCallRow) {
      qs.set("model", firstNonCallRow.model_slug);
      qs.set("rawModel", callId(firstNonCallRow));
      qs.set("group", firstNonCallRow.group_name);
    } else if (ctx.slug === "agentied") {
      qs.set("model", "deepseek-v4.1-flash");
      qs.set("rawModel", "deepseek-v4.1-flash");
    }
    qs.set("baseUrl", ctx.baseUrl);
    qs.set("name", ctx.name);
    return `/playground?${qs.toString()}`;
  }, [firstNonCallRow, ctx.slug, ctx.baseUrl, ctx.name]);

  function handleConfigureKey(apiKey: string, tokenGroup?: string) {
    const cleanGroup = (tokenGroup || "").trim();
    const matchedRow = cleanGroup
      ? liveCatalog.ordered.find((r) => r.group_name === cleanGroup && r.kind !== "call")
      : undefined;
    const pickedRow = matchedRow ?? firstNonCallRow;
    const model = matchedRow
      ? callId(matchedRow)
      : ctx.slug === "agentied"
        ? (/claude/i.test(cleanGroup) ? "claude-sonnet-5-5" : "deepseek-v4.1-flash")
        : pickedRow
          ? callId(pickedRow)
          : "";
    const protocol: "openai" | "anthropic" =
      pickedRow && supportsMessages(pickedRow, station)
        ? "anthropic"
        : /claude/i.test(cleanGroup || model)
          ? "anthropic"
          : "openai";
    appStore.openConfigGenerator({
      name: ctx.name,
      baseUrl: ctx.baseUrl,
      apiKey: apiKey || undefined,
      group: cleanGroup || undefined,
      model,
      rawModel: model,
      protocol,
    });
  }

  useEffect(() => {
    if (scrolledTeamHash.current) return;
    if (typeof window === "undefined" || window.location.hash !== "#team-billing") return;
    if (quotes.isPending || detail.isPending) return;
    scrolledTeamHash.current = true;
    requestAnimationFrame(() => {
      teamBillingRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    });
  }, [quotes.isPending, detail.isPending]);

  function browseModels() {
    close();
    reset();
    setView("table");
    requestAnimationFrame(() => {
      directory.current?.focus({ preventScroll: true });
      directory.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      });
    });
  }

  const toggleExpand = (key: string) => {
    setExpandedKey((prev) => (prev === key ? null : key));
  };

  if (hasLoadedEmptyProviders) {
    return (
      <div className="min-w-0 space-y-2 pb-10 text-slate-700 dark:text-slate-200">
        <V3WorkspaceFrame>
          <V3PageHeader
            title={
              <span className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                <span>自营聚合 API</span>
                <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                  直连通道暂已暂停
                </span>
                <button
                  type="button"
                  onClick={openSupplierOnboarding}
                  className="text-[11.5px] font-medium text-slate-400 transition-colors hover:text-blue-600 dark:text-slate-500 dark:hover:text-blue-400"
                >
                  合作供应商接入
                </button>
              </span>
            }
          />
          <div className="px-4 py-10">
            <V3EmptyState
              title="当前暂无可用的直连供应商"
              description="所有已登记直连通道当前处于维护或暂停状态，暂不支持登录、建 Key 或直连报价查询。"
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void providersQuery.refetch()}
                    className={secondary}
                  >
                    刷新通道列表
                  </button>
                  <button
                    type="button"
                    onClick={openSupplierOnboarding}
                    className={primary}
                  >
                    申请合作供应商接入
                  </button>
                </div>
              }
            />
          </div>
        </V3WorkspaceFrame>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-2 pb-10 text-slate-700 dark:text-slate-200">
      <V3WorkspaceFrame>
        <V3PageHeader
          title={
            <span className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
              <span className="shrink-0">自营聚合 API</span>
              {providers.length > 1 ? (
                <span
                  role="tablist"
                  aria-label="切换直连供应商"
                  className="rp-no-scrollbar inline-flex max-w-full items-center overflow-x-auto rounded-lg bg-slate-100/90 p-0.5 text-[11.5px] font-medium dark:bg-slate-800"
                >
                  {providers.map((p) => {
                    const active = p.slug === providerSlug;
                    return (
                      <button
                        key={p.slug}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        title={p.name}
                        onClick={() => setSelectedProviderSlug(p.slug)}
                        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 transition-colors ${
                          active
                            ? "bg-white font-semibold text-blue-700 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                            : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                        }`}
                      >
                        <span className="max-w-[180px] truncate">{p.name}</span>
                        {p.isSelfOperated && (
                          <span className="shrink-0 text-[10px] text-blue-600/80 dark:text-blue-300/80">自营</span>
                        )}
                      </button>
                    );
                  })}
                </span>
              ) : (
                <span
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    ctx.isSelfOperated
                      ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                      : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {ctx.name} · {ctx.isSelfOperated ? "自营示范" : "认证合作站"}
                </span>
              )}
              <button
                type="button"
                onClick={openSupplierOnboarding}
                className="text-[11.5px] font-medium text-slate-400 transition-colors hover:text-blue-600 dark:text-slate-500 dark:hover:text-blue-400"
              >
                合作供应商接入
              </button>
            </span>
          }
          meta={
            <>
              <CopyButton label="复制接口地址" value={ctx.baseUrl}>
                <code className="font-mono">{ctx.baseUrl}</code>
              </CopyButton>
              <span>
                {ctx.isSelfOperated && ctx.quotaPerCny === 500000 ? "1:1 人民币" : "按站方额度口径"}
              </span>
              {liveReachable === false ? (
                <StatusDot label="实时接口暂不可达" tone="warn" />
              ) : showLiveFresh ? (
                <StatusDot label="在线" tone="ok" />
              ) : (
                <SiteStatus station={station} />
              )}
              {liveModelCount > 0 && <span>{liveModelCount} 款模型</span>}
              {station?.uptime30d != null && <span>30天在线 {percent(station.uptime30d)}</span>}
              {positive(station?.medianMs) != null && <span>响应 {latency(station?.medianMs)}</span>}
              <button
                type="button"
                onClick={() => setDrawer({ kind: "trust", tab: "report" })}
                className={`${textLink} inline-flex items-center gap-1`}
              >
                <Megaphone className="h-3 w-3 shrink-0" />
                <span>验真与公告</span>
                {announcements.length > 0 && (
                  <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-blue-100 px-1 text-[10px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                    {announcements.length}
                  </span>
                )}
              </button>
            </>
          }
          actions={
            <>
              <button
                type="button"
                onClick={() =>
                  appStore.openConfigGenerator({
                    name: ctx.name,
                    baseUrl: ctx.baseUrl,
                    model: headerDefaultModel,
                    rawModel: headerDefaultModel,
                    group: firstNonCallRow?.group_name,
                    protocol: firstNonCallRow && supportsMessages(firstNonCallRow, station) ? "anthropic" : "openai",
                  })
                }
                className="inline-flex min-h-[34px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 sm:py-1 text-[12px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Zap className="h-3.5 w-3.5 shrink-0" />
                <span>一键配客户端</span>
              </button>
              <button
                type="button"
                onClick={() => consoleRef.current?.focusPanel()}
                className="inline-flex min-h-[34px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1.5 sm:py-1 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700"
              >
                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                <span>开始建 Key</span>
              </button>
            </>
          }
        />

        <SelfApiConsolePanel
          ref={consoleRef}
          provider={activeProvider}
          liveStatus={liveStatus}
          onConfigureKey={handleConfigureKey}
          onOpenEnterpriseInquiry={openEnterpriseInquiry}
        />

        {detail.isError && !station && (
          <div className="border-b border-amber-200 bg-amber-50/70 px-3.5 py-1.5 text-[11.5px] dark:border-amber-900 dark:bg-amber-950/40">
            <RetryStation detail={detail} />
          </div>
        )}

        {/* Main Model Route Directory */}
        <section
          ref={directory}
          tabIndex={-1}
          aria-label="模型路线目录"
          className="scroll-mt-16 min-w-0"
        >
          {/* Compact Control Row 1: Usage Intents + Playground Link + View Switch */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 sm:px-4 dark:border-slate-800">
            {!matrix ? (
              <V3SegmentedControl<ToolIntentId | "">
                ariaLabel="按用法选路线"
                className="flex-wrap"
                value={toolIntent ?? ""}
                onChange={(id) => setToolIntent(id && id !== toolIntent ? id : null)}
                options={[
                  { value: "", label: "全部用法" },
                  ...TOOL_INTENT_PRESETS.map((tp) => ({ value: tp.id, label: tp.label, title: tp.shortDesc })),
                ]}
              />
            ) : (
              <span className="text-[12.5px] font-semibold text-slate-900 dark:text-slate-100">
                多渠道单模型供应池
              </span>
            )}

            <div className="flex shrink-0 items-center gap-2 text-[11px]">
              <Link
                href={headerPlaygroundHref}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-200 bg-emerald-50/80 px-2 py-1 font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300"
              >
                <FlaskConical className="h-3 w-3 shrink-0" />
                <span>实测对比</span>
              </Link>
              <V3SegmentedControl<View>
                ariaLabel="目录视图"
                value={view}
                onChange={setView}
                options={[
                  { value: "table", label: "列表" },
                  { value: "cards", label: "卡片" },
                  { value: "supply", label: "供应池", count: liveTrackCount },
                ]}
              />
            </div>
          </div>

          {matrix ? (
            <SupplyMatrix detail={detail} quotes={baseQuotes} models={liveCatalog.models} domain={ctx.domain} open={setDrawer} />
          ) : (
            <>
              {/* Compact Control Row 2: Search + Series + Group + Sort + Advanced Filter Popover */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/40 px-3 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <div className="relative min-w-[140px] flex-1 sm:max-w-[200px]">
                    <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      placeholder="搜模型 / 分组…"
                      aria-label="搜索模型或分组"
                      className="h-7 w-full rounded-md border border-slate-200/90 bg-white pr-2 pl-7 text-[16px] sm:text-[11.5px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                    />
                  </div>

                  <select
                    aria-label="模型系列"
                    value={series}
                    onChange={(e) => setSeries(e.target.value)}
                    className="h-7 rounded-md border border-slate-200/90 bg-white px-2 text-[16px] text-slate-700 focus:border-blue-500 focus:outline-none sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="">全部系列</option>
                    {SERIES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="分组通道"
                    value={activeGroup}
                    onChange={(e) => setGroup(e.target.value)}
                    className="h-7 max-w-[180px] rounded-md border border-slate-200/90 bg-white px-2 text-[16px] text-slate-700 focus:border-blue-500 focus:outline-none sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="">全部分组</option>
                    {groups.map((g) => (
                      <option key={g.name} value={g.name} disabled={g.disabled} title={g.warning || g.desc}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <V3SegmentedControl<Sort>
                    ariaLabel="排序"
                    value={sort}
                    onChange={setSort}
                    options={SORTS.map(([value, label]) => ({ value, label }))}
                  />

                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    aria-expanded={showAdvanced}
                    className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11.5px] font-medium transition-colors ${
                      showAdvanced || activeAdvancedCount > 0
                        ? "border-blue-300 bg-blue-50/90 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                        : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    }`}
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    <span>筛选</span>
                    {activeAdvancedCount > 0 && (
                      <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-semibold text-white tnum">
                        {activeAdvancedCount}
                      </span>
                    )}
                    {showAdvanced ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                </div>
              </div>

              {/* Collapsible Progressive-Disclosure Filter Row */}
              {showAdvanced && (
                <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 bg-slate-50/90 px-3.5 py-2 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/70">
                  <div className="flex flex-wrap items-center gap-2">
                    <UnitSwitch unit={unit} change={setUnit} />
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                      <input type="checkbox" className="accent-blue-600" checked={onlyCache} onChange={(e) => setOnlyCache(e.target.checked)} />
                      仅缓存价
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                      <input type="checkbox" className="accent-blue-600" checked={onlyFree} onChange={(e) => setOnlyFree(e.target.checked)} />
                      仅免费
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {view === "table" && (
                      <div className="inline-flex rounded-md border border-slate-200/90 bg-white p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-900">
                        <button
                          type="button"
                          onClick={() => setDensity("compact")}
                          className={`rounded px-2 py-0.5 font-medium ${
                            density === "compact"
                              ? "bg-slate-900 text-white dark:bg-blue-700 dark:text-white"
                              : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                          }`}
                        >
                          紧凑
                        </button>
                        <button
                          type="button"
                          onClick={() => setDensity("comfortable")}
                          className={`rounded px-2 py-0.5 font-medium ${
                            density === "comfortable"
                              ? "bg-slate-900 text-white dark:bg-blue-700 dark:text-white"
                              : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                          }`}
                        >
                          舒适
                        </button>
                      </div>
                    )}
                    {filtered && (
                      <button
                        type="button"
                        onClick={reset}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-600 hover:border-rose-300 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      >
                        <RotateCcw className="h-3 w-3" /> 重置
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div aria-busy={busy || quotes.isFetching}>
                {busy ? (
                  <div role="status" className={`py-12 text-center text-xs ${muted}`}>
                    正在加载 {ctx.domain} 实时报价…
                  </div>
                ) : results.ordered.length === 0 ? (
                  quotes.isError && !quotes.data ? null : (
                    <V3EmptyState
                      title="暂无匹配模型"
                      description={quotes.hasNextPage ? "可继续加载其他报价。" : "可放宽筛选条件重试。"}
                      action={filtered && <button className={textLink} onClick={reset}>重置筛选</button>}
                    />
                  )
                ) : view === "cards" ? (
                  <ModelCards market={market} data={detail.data} models={Array.from(results.models.values())} unit={unit} open={setDrawer} />
                ) : (
                  <Comparison
                    market={market}
                    data={detail.data}
                    results={results}
                    groupedByModel={!activeGroup}
                    ctx={ctx}
                    unit={unit}
                    compact={density === "compact"}
                    expandedKey={expandedKey}
                    onToggleExpand={toggleExpand}
                    open={setDrawer}
                  />
                )}
                {!busy && (
                  <div className="flex flex-wrap items-center justify-center gap-x-3 border-t border-slate-100 px-3 text-[11.5px] dark:border-slate-800">
                    {total != null && (
                      <span className={`py-2 tnum ${muted}`}>
                        共 {results.models.size} 款模型
                        {quotes.rows.length < total ? ` · 已载入 ${quotes.rows.length} / ${total} 条分组报价` : ""}
                      </span>
                    )}
                    <MoreQuotes query={quotes} />
                  </div>
                )}
                {!busy && !search && !baseQuotes.isPending && !baseQuotes.isError && (
                  <UnavailableTracksDisclosure tracks={unavailableTracks} domain={ctx.domain} verified={isSupplyPoolVerified(supplyPool)} compact />
                )}
                <PausedGroupsDisclosure groups={pausedGroups} />
              </div>
            </>
          )}
        </section>

        {/* Single Concise Flat Bottom Strip: Multi-Provider Onboarding + Enterprise Billing */}
        <section
          id="team-billing"
          ref={teamBillingRef}
          className="scroll-mt-20 flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200/80 px-3.5 py-2.5 text-xs sm:px-4 dark:border-slate-800"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100">
              <Store className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              多渠道供应商入驻
            </span>
            <span className={muted}>支持认证中转站与卡密渠道商直连上线</span>
            <span className="hidden text-slate-300 sm:inline dark:text-slate-700">|</span>
            <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100">
              <Building2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              团队直采与对公开票
            </span>
            <span className={muted}>子 Key 分权、月度对账、三流一致开票</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openSupplierOnboarding}
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              申请供应商接入
            </button>
            <button
              type="button"
              onClick={openEnterpriseInquiry}
              className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-blue-700"
            >
              <FileCheck2 className="h-3 w-3" />
              对接对公 / 开票
            </button>
            <Link href="/business" className={`${textLink} text-[11px]`}>
              对公流程 →
            </Link>
            <Link href="/governance" className="text-[11px] text-slate-400 hover:text-blue-600">
              透明度说明
            </Link>
          </div>
        </section>
      </V3WorkspaceFrame>

      {drawer && "kind" in drawer ? (
        <TrustDrawer
          initialTab={drawer.tab}
          ctx={ctx}
          detail={detail}
          announcements={announcements}
          activeGroup={activeGroup}
          rows={quotes.rows}
          pool={supplyPool}
          models={liveCatalog.models}
          quotesPending={!baseQuotes.data && baseQuotes.isPending}
          quotesError={!baseQuotes.data && baseQuotes.isError}
          openModel={(selection) => setDrawer(selection)}
          close={close}
          browse={browseModels}
        />
      ) : drawer ? (
        <ModelDrawer
          market={market}
          ctx={ctx}
          selection={drawer}
          detail={detail}
          signedIn={signedIn}
          unit={unit}
          change={setUnit}
          close={close}
        />
      ) : null}
    </div>
  );
}
