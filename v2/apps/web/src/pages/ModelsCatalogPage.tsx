import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Filter,
  Layers,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { fmtMoney, fmtTenBudget } from "@relay/shared";
import { ApiError, fetchModelsCatalog, isMaskedDomain, type ModelsCatalogRow } from "../lib/api";
import { AuthGateWall } from "../components/AuthGateWall";
import { SelectionSubNav } from "../components/SelectionSubNav";
import { usePageSeo } from "../lib/usePageSeo";

type CatalogSort = "popular" | "cheapest" | "median_asc" | "median_desc" | "official_asc";

const FAMILY_CAPSULES: Array<{ id: string; label: string }> = [
  { id: "all", label: "全部" },
  { id: "claude", label: "Claude" },
  { id: "gpt", label: "GPT" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "gemini", label: "Gemini" },
  { id: "qwen", label: "Qwen" },
  { id: "grok", label: "Grok" },
  { id: "glm", label: "GLM" },
  { id: "minimax", label: "MiniMax" },
  { id: "kimi", label: "Kimi" },
];

const FAMILY_BADGE_MAP: Record<string, { label: string; cls: string }> = {
  claude: {
    label: "Claude",
    cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
  },
  gpt: {
    label: "GPT",
    cls: "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  },
  deepseek: {
    label: "DeepSeek",
    cls: "bg-blue-50 text-blue-800 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  },
  gemini: {
    label: "Gemini",
    cls: "bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200/80 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-900",
  },
  qwen: {
    label: "Qwen",
    cls: "bg-violet-50 text-violet-800 ring-1 ring-violet-200/80 dark:bg-violet-950/60 dark:text-violet-300 dark:ring-violet-900",
  },
  grok: {
    label: "Grok",
    cls: "bg-slate-100 text-slate-800 ring-1 ring-slate-300/80 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
  },
  glm: {
    label: "GLM",
    cls: "bg-cyan-50 text-cyan-800 ring-1 ring-cyan-200/80 dark:bg-cyan-950/60 dark:text-cyan-300 dark:ring-cyan-900",
  },
  minimax: {
    label: "MiniMax",
    cls: "bg-pink-50 text-pink-800 ring-1 ring-pink-200/80 dark:bg-pink-950/60 dark:text-pink-300 dark:ring-pink-900",
  },
  kimi: {
    label: "Kimi",
    cls: "bg-teal-50 text-teal-800 ring-1 ring-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-900",
  },
};

const MAX_MONTHLY_OPTIONS = [
  { value: "", label: "不限" },
  { value: "5", label: "≤¥5" },
  { value: "15", label: "≤¥15" },
  { value: "50", label: "≤¥50" },
];

const MIN_STATIONS_OPTIONS = [
  { value: "", label: "不限" },
  { value: "5", label: "≥5 家" },
  { value: "20", label: "≥20 家" },
  { value: "100", label: "≥100 家" },
];

const CHANNEL_QUICK_ROUTES: ReadonlyArray<{
  label: string;
  href: string;
  tone: "blue" | "rose" | "emerald";
  title: string;
}> = [
  {
    label: "Claude 自称官转/云端",
    href: "/model/claude-sonnet-5-5?channel=official_direct,cloud_enterprise",
    tone: "blue",
    title: "直达 Claude Sonnet 5.5 统一比价榜，仅看自称官转/直连或 AWS/Vertex/Azure 云端企业渠道",
  },
  {
    label: "Claude 排除反代/Kiro",
    href: "/model/claude-sonnet-5-5?excludeChannel=kiro,ide_proxy,antigravity,cli_channel,official_reverse",
    tone: "rose",
    title: "直达 Claude Sonnet 5.5 统一比价榜，一键排除 Kiro/IDE反代/反重力/CLI/官逆渠道",
  },
  {
    label: "GPT-6 官转/Azure",
    href: "/model/gpt-6-astra?channel=official_direct,cloud_enterprise",
    tone: "blue",
    title: "直达 GPT-6 统一比价榜，仅看自称官转/直连与 Azure/云端企业渠道",
  },
  {
    label: "DeepSeek 主力直连",
    href: "/model/deepseek-v4.1-flash?excludeChannel=promo_mix,official_reverse",
    tone: "emerald",
    title: "直达 DeepSeek V4.1 Flash 统一比价榜，排除特惠混池与官逆渠道",
  },
];

const SORT_OPTIONS: Array<{ value: CatalogSort; label: string }> = [
  { value: "popular", label: "在售站最多" },
  { value: "cheapest", label: "最低月费" },
  { value: "median_asc", label: "中位月费从低到高" },
  { value: "median_desc", label: "中位月费从高到低" },
  { value: "official_asc", label: "官网参考价" },
];

function getFamilyMeta(rawFamily: string) {
  const key = (rawFamily || "").trim().toLowerCase();
  if (FAMILY_BADGE_MAP[key]) return FAMILY_BADGE_MAP[key];
  return {
    label: rawFamily && rawFamily !== "other" ? rawFamily.toUpperCase() : "其他模型",
    cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
  };
}

function buildPageNumbers(current: number, totalPages: number): Array<number | "ellipsis"> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages: Array<number | "ellipsis"> = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(totalPages - 1, current + 1);
  if (left > 2) pages.push("ellipsis");
  for (let p = left; p <= right; p++) pages.push(p);
  if (right < totalPages - 1) pages.push("ellipsis");
  pages.push(totalPages);
  return pages;
}

export function ModelsCatalogPage() {
  usePageSeo({
    title: "AI 模型 API 中转站报价目录 · 全模型单价对比 | RelayPrice",
    description:
      "RelayPrice 全模型 AI API 中转站报价目录：按品牌家族检索模型，对比全网站点公开输入、输出与缓存读取每百万 Token 单价、官网参考价与在售站数，点击进入统一比价榜核对渠道与分组。",
    canonicalPath: "/models",
  });
  const [, setLocation] = useLocation();
  const searchStr = useSearch();
  const initParams = useMemo(() => new URLSearchParams(searchStr || ""), [searchStr]);

  const [family, setFamily] = useState(() => initParams.get("family") || "all");
  const [qInput, setQInput] = useState(() => initParams.get("q") || "");
  const [debouncedQ, setDebouncedQ] = useState(() => (initParams.get("q") || "").trim());
  const [maxMonthly, setMaxMonthly] = useState(() => initParams.get("maxMonthly") || "");
  const [minStations, setMinStations] = useState(() => initParams.get("minStations") || "");
  const [sort, setSort] = useState<CatalogSort>(() => {
    const raw = initParams.get("sort");
    if (
      raw === "popular" ||
      raw === "cheapest" ||
      raw === "median_asc" ||
      raw === "median_desc" ||
      raw === "official_asc"
    ) {
      return raw;
    }
    return "popular";
  });
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = qInput.trim();
      setDebouncedQ((prev) => {
        if (prev !== next) setPage(1);
        return next;
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [qInput]);

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: ["models-catalog", family, debouncedQ, sort, maxMonthly, minStations, page],
    queryFn: () =>
      fetchModelsCatalog({
        family,
        q: debouncedQ,
        sort,
        maxMonthly,
        minStations,
        page,
        pageSize: 40,
      }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const corpusTotalRef = useRef<number>(13605);
  const familyCountMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (!data?.families || data.families.length === 0) return map;
    let sumNonAll = 0;
    let explicitAll: number | null = null;
    for (const item of data.families) {
      const id = (item.id || "").toLowerCase();
      map[id] = item.count;
      if (id === "all") explicitAll = item.count;
      else sumNonAll += item.count;
    }
    const derivedTotal = explicitAll ?? (sumNonAll > 0 ? sumNonAll : null);
    if (derivedTotal != null && derivedTotal > 0) {
      map.all = derivedTotal;
      corpusTotalRef.current = derivedTotal;
    }
    return map;
  }, [data?.families]);

  const isUnfiltered = family === "all" && !debouncedQ && !maxMonthly && !minStations;
  if (isUnfiltered && data?.pagination?.total && data.pagination.total > 0) {
    corpusTotalRef.current = data.pagination.total;
  }

  const corpusTotal = corpusTotalRef.current;
  const hasActiveFilter = !isUnfiltered || sort !== "popular";

  const resetFilters = () => {
    setFamily("all");
    setQInput("");
    setDebouncedQ("");
    setMaxMonthly("");
    setMinStations("");
    setSort("popular");
    setPage(1);
  };

  const changePage = (nextPage: number) => {
    setPage(nextPage);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const rows: ModelsCatalogRow[] = data?.rows ?? [];
  const pagination = data?.pagination ?? { page: 1, pageSize: 40, total: 0, totalPages: 1 };
  const pageItems = buildPageNumbers(pagination.page, pagination.totalPages);

  return (
    <div className="min-w-0 space-y-2 pb-10">
      {/* Ultra-Compact Top Command Bar (aligned with MarketPage / LeaderboardPage) */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-[20px] font-semibold leading-tight text-slate-900 sm:text-[22px] dark:text-white tnum">
            AI API 大模型中转价格库
          </h1>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-tight text-slate-500 tnum dark:text-slate-400">
            <Layers className="h-3 w-3 shrink-0 text-blue-600 dark:text-blue-400" />
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              {corpusTotal.toLocaleString("zh-CN")} 款收录
            </span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span className="font-semibold text-blue-600 dark:text-blue-400">
              {isLoading ? "筛选加载中…" : `当前命中 ${pagination.total.toLocaleString("zh-CN")} 款`}
            </span>
            <span className="hidden md:inline text-slate-400">
              · 横跨官网参考价与全网站点公开报价，点击进入统一比价榜
            </span>
          </div>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <SelectionSubNav />
        </div>
      </div>

      {/* Compact Filter Surface */}
      <div className="rounded-xl border border-slate-200/85 bg-white p-3 shadow-[0_1px_3px_rgba(15,23,42,0.03)] sm:p-3.5 dark:border-slate-800 dark:bg-slate-900">
        {/* Compact 1-Line Channel-Preference Quick Bar */}
        <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto rounded-lg border border-slate-200/80 bg-slate-50/75 px-2.5 py-1.5 text-[11.5px] sm:flex-wrap sm:overflow-visible sm:px-3 dark:border-slate-800 dark:bg-slate-950/50">
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold text-slate-600 dark:text-slate-300">
            <Filter className="h-3.5 w-3.5 text-blue-500" />
            <span>按渠道偏好直达：</span>
          </span>
          {CHANNEL_QUICK_ROUTES.map((item) => {
            const cls =
              item.tone === "rose"
                ? "border-rose-200/85 bg-rose-50/75 text-rose-700 hover:bg-rose-100/90 dark:border-rose-900/70 dark:bg-rose-950/45 dark:text-rose-300"
                : item.tone === "emerald"
                  ? "border-emerald-200/85 bg-emerald-50/75 text-emerald-700 hover:bg-emerald-100/90 dark:border-emerald-900/70 dark:bg-emerald-950/45 dark:text-emerald-300"
                  : "border-blue-200/85 bg-blue-50/75 text-blue-700 hover:bg-blue-100/90 dark:border-blue-900/70 dark:bg-blue-950/45 dark:text-blue-300";
            return (
              <Link
                key={item.href}
                href={item.href}
                title={item.title}
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11.5px] font-semibold transition-colors ${cls}`}
              >
                {item.tone === "rose" ? (
                  <ShieldAlert className="h-3 w-3 shrink-0" />
                ) : (
                  <ShieldCheck className="h-3 w-3 shrink-0" />
                )}
                <span>{item.label}</span>
              </Link>
            );
          })}
        </div>

        {/* Brand Family Capsules */}
        <div className="rp-no-scrollbar mt-2.5 flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto border-t border-slate-100 pt-2.5 sm:mt-3 sm:flex-wrap sm:overflow-visible sm:pt-3 dark:border-slate-800/80">
          {FAMILY_CAPSULES.map((item) => {
            const active = family === item.id;
            const cnt = familyCountMap[item.id];
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setFamily(item.id);
                  setPage(1);
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-all ${
                  active
                    ? "bg-blue-600 text-white shadow-xs"
                    : "bg-slate-100/90 text-slate-600 hover:bg-slate-200/75 hover:text-slate-900 dark:bg-slate-800/90 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <span>{item.label}</span>
                {cnt != null && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[11px] tnum ${
                      active
                        ? "bg-white/20 text-white"
                        : "bg-white/80 text-slate-500 dark:bg-slate-900/80 dark:text-slate-400"
                    }`}
                  >
                    {cnt.toLocaleString("zh-CN")}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Filter & Sort Controls */}
      <div className="rounded-2xl border border-slate-200/85 bg-white p-3 shadow-xs sm:p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
          {/* Search Input */}
          <div className="relative min-w-0 w-full sm:min-w-[240px] sm:max-w-sm sm:flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={qInput}
              onChange={(e) => setQInput(e.target.value)}
              placeholder="搜模型名或 slug（如 claude-sonnet、deepseek、gpt-4o）..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-8 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            {qInput && (
              <button
                type="button"
                onClick={() => {
                  setQInput("");
                  setDebouncedQ("");
                  setPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="清空搜索词"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Sort Selector */}
          <div className="flex min-w-0 max-w-full w-full flex-wrap items-center gap-1.5 text-[12.5px] sm:w-auto sm:gap-2">
            <span className="hidden font-medium text-slate-500 sm:inline dark:text-slate-400">排序方式：</span>
            <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/90 bg-slate-50/80 p-1 sm:flex-wrap sm:overflow-visible dark:border-slate-800 dark:bg-slate-950">
              {SORT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setSort(opt.value);
                    setPage(1);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 font-medium transition-colors sm:py-1 ${
                    sort === opt.value
                      ? "bg-white font-semibold text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Secondary Row: Max Monthly & Min Stations */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[12.5px] sm:mt-3 sm:gap-3 sm:pt-3 dark:border-slate-800/80">
          <div className="flex min-w-0 max-w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-4">
            <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible">
              <span className="shrink-0 whitespace-nowrap font-medium text-slate-500 dark:text-slate-400">月估上限：</span>
              {MAX_MONTHLY_OPTIONS.map((opt) => (
                <button
                  key={opt.value || "all"}
                  type="button"
                  onClick={() => {
                    setMaxMonthly(opt.value);
                    setPage(1);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition-colors tnum ${
                    maxMonthly === opt.value
                      ? "bg-blue-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible">
              <span className="shrink-0 whitespace-nowrap font-medium text-slate-500 dark:text-slate-400">最少在售站数：</span>
              {MIN_STATIONS_OPTIONS.map((opt) => (
                <button
                  key={opt.value || "all"}
                  type="button"
                  onClick={() => {
                    setMinStations(opt.value);
                    setPage(1);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition-colors tnum ${
                    minStations === opt.value
                      ? "bg-blue-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3">
            {isFetching && !isLoading && (
              <span className="text-[12px] text-blue-600 dark:text-blue-400">正在刷新结果…</span>
            )}
            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-2.5 py-1 text-[12px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <RotateCcw className="h-3 w-3" /> 重置筛选
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Results Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/85 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {isLoading ? (
          <div className="py-20 text-center text-sm text-slate-400">正在加载全模型比价目录…</div>
        ) : isError ? (
          error instanceof ApiError && (error.status === 401 || error.code === "auth_required") ? (
            <div className="p-6">
              <AuthGateWall
                compact
                title="登录后继续查看第 6 页及全量模型目录"
                subtitle="免费注册后自动恢复当前搜索词与筛选页码，支持查看全网比价与最低价站点。"
              />
            </div>
          ) : (
            <div className="p-10 text-center">
              <p className="text-sm font-semibold text-rose-600">
                加载模型库失败：{error instanceof Error ? error.message : "请稍后重试"}
              </p>
              <button
                type="button"
                onClick={resetFilters}
                className="mt-3 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                重置条件重试
              </button>
            </div>
          )
        ) : rows.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">没有找到符合当前筛选条件的模型</p>
            <p className="mt-1 text-xs text-slate-500">可尝试放宽月估上限、最少在售站数或清空搜索词</p>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <RotateCcw className="h-3.5 w-3.5" /> 清空全部筛选条件
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Mobile Model Card List (< md) */}
            <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800/80">
              {rows.map((r) => {
                const fam = getFamilyMeta(r.family);
                const isCallDefaultModel =
                  /seedream|gpt-image|flux|midjourney|nano-banana|qwen-image|wan2|z-image|grok-imagine|seedance|veo-|sora-|kling|vidu|suno|minimax-h/i.test(
                    r.slug,
                  );
                const modelHref = `/model/${encodeURIComponent(r.slug)}${isCallDefaultModel ? "?kind=call" : ""}`;
                const friendlyName =
                  r.display_name && r.display_name.trim() ? r.display_name.trim() : r.canonical;
                const hasOfficial = r.official_in_cny != null || r.official_out_cny != null;
                const tenTip = fmtTenBudget(r.median_monthly_cny);
                const pickDomain = r.cheapest_domain || r.recommended_domain;
                const pickLabel = r.cheapest_domain ? "最低" : "推荐";
                const canLinkPick = Boolean(pickDomain && !isMaskedDomain(pickDomain));

                return (
                  <article key={`m-${r.slug}`} className="space-y-2.5 p-3.5">
                    {/* Top Row: Name + Family + Covered Stations */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={modelHref}
                            className="break-words text-[14.5px] font-semibold leading-snug text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                          >
                            {friendlyName}
                          </Link>
                          {r.is_flagship === 1 && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-indigo-700 ring-1 ring-indigo-200/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-900">
                              <Sparkles className="h-2.5 w-2.5" /> 旗舰
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11.5px] text-slate-500 dark:text-slate-400">
                          {r.canonical}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span
                          className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ${fam.cls}`}
                        >
                          {fam.label}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold tnum ${
                            r.station_count >= 100
                              ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                        >
                          {r.station_count.toLocaleString("zh-CN")} 家在售
                        </span>
                      </div>
                    </div>

                    {/* Price Comparison Strip */}
                    <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 tnum dark:border-slate-800 dark:bg-slate-950/40">
                      <div className="min-w-0">
                        <div className="text-[10.5px] font-medium text-slate-400">全网最低月估</div>
                        {r.cheapest_monthly_cny != null ? (
                          <>
                            <div
                              className={`mt-0.5 text-[14px] font-bold ${
                                r.cheapest_monthly_cny === 0
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-slate-900 dark:text-slate-100"
                              }`}
                            >
                              {r.cheapest_monthly_cny === 0 ? "¥0 免费" : `${fmtMoney(r.cheapest_monthly_cny)}/月`}
                            </div>
                            {pickDomain && (
                              <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                {pickLabel}：
                                {canLinkPick ? (
                                  <Link
                                    href={`/s/${encodeURIComponent(pickDomain)}`}
                                    className="text-blue-600 hover:underline dark:text-blue-400"
                                  >
                                    {pickDomain}
                                  </Link>
                                ) : (
                                  <span>{pickDomain}</span>
                                )}
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="mt-0.5 text-xs text-slate-400">—</div>
                        )}
                      </div>

                      <div className="min-w-0 border-l border-slate-200/70 pl-2.5 dark:border-slate-800">
                        <div className="text-[10.5px] font-medium text-slate-400">全网中位月估</div>
                        {r.median_monthly_cny != null ? (
                          <>
                            <div className="mt-0.5 text-[14px] font-bold text-rose-600 dark:text-rose-400">
                              ≈{fmtMoney(r.median_monthly_cny)}/月
                            </div>
                            {tenTip && (
                              <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                                {tenTip.replace("¥10约用", "¥10 约用 ")}
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="mt-0.5 text-xs text-slate-400">—</div>
                        )}
                      </div>
                    </div>

                    {/* Footer: Official Price Ref + 1-Tap CTA */}
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <div className="min-w-0 truncate text-[11.5px] text-slate-500 tnum dark:text-slate-400">
                        {hasOfficial ? (
                          <>
                            官网参考{" "}
                            <span className="font-medium text-slate-700 dark:text-slate-200">
                              {fmtMoney(r.official_in_cny)}/{fmtMoney(r.official_out_cny)}
                            </span>
                          </>
                        ) : (
                          <span>含 15 标签筛选 · 免开站档案</span>
                        )}
                      </div>
                      <Link
                        href={modelHref}
                        className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3.5 text-[12.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-blue-700"
                      >
                        去比价 <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-200/80 bg-slate-50/60 text-[12px] font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                  <th className="py-3 pl-4 pr-3">模型名称 / 标准标识 (Slug)</th>
                  <th className="px-3 py-3 whitespace-nowrap">品牌家族</th>
                  <th className="px-3 py-3 whitespace-nowrap">在售站数</th>
                  <th className="hidden md:table-cell px-3 py-3 whitespace-nowrap">官网参考价（每百万 Token）</th>
                  <th className="px-3 py-3 whitespace-nowrap">全网最低月估</th>
                  <th className="px-3 py-3 whitespace-nowrap">全网中位月估</th>
                  <th className="py-3 pl-3 pr-4 text-right whitespace-nowrap">比价</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {rows.map((r) => {
                  const fam = getFamilyMeta(r.family);
                  const isCallDefaultModel =
                    /seedream|gpt-image|flux|midjourney|nano-banana|qwen-image|wan2|z-image|grok-imagine|seedance|veo-|sora-|kling|vidu|suno|minimax-h/i.test(
                      r.slug,
                    );
                  const modelHref = `/model/${encodeURIComponent(r.slug)}${isCallDefaultModel ? "?kind=call" : ""}`;
                  const friendlyName =
                    r.display_name && r.display_name.trim() ? r.display_name.trim() : r.canonical;
                  const showCanonicalSub =
                    friendlyName.toLowerCase() !== r.canonical.toLowerCase() ||
                    r.slug.toLowerCase() !== r.canonical.toLowerCase();
                  const hasOfficial = r.official_in_cny != null || r.official_out_cny != null;
                  const tenTip = fmtTenBudget(r.median_monthly_cny);

                  return (
                    <tr
                      key={r.slug}
                      title="点击进入该模型统一比价榜：支持 15 项渠道来源筛选（官转/云端/号池/排除反代）与免开站全量档案"
                      onClick={(e) => {
                        const target = e.target as HTMLElement;
                        if (target.closest("a,button")) return;
                        setLocation(modelHref);
                      }}
                      className="group cursor-pointer transition-colors hover:bg-blue-50/40 dark:hover:bg-slate-800/50"
                    >
                      <td className="py-3.5 pl-4 pr-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Link
                            href={modelHref}
                            className="text-[14.5px] font-semibold text-slate-900 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400"
                          >
                            {friendlyName}
                          </Link>
                          {r.is_flagship === 1 && (
                            <span className="inline-flex items-center gap-0.5 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-900">
                              <Sparkles className="h-2.5 w-2.5" /> 热门旗舰
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 font-mono text-[12px] text-slate-500 dark:text-slate-400">
                          <span>{r.canonical}</span>
                          {showCanonicalSub && r.slug !== r.canonical && (
                            <span className="text-slate-400 dark:text-slate-500">({r.slug})</span>
                          )}
                        </div>
                      </td>

                      <td className="px-3 py-3.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11.5px] font-semibold ${fam.cls}`}
                        >
                          {fam.label}
                        </span>
                      </td>

                      <td className="px-3 py-3.5 whitespace-nowrap tnum">
                        <span
                          className={`inline-flex items-center rounded-lg px-2.5 py-1 text-[13px] font-semibold ${
                            r.station_count >= 100
                              ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                              : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          }`}
                        >
                          {r.station_count.toLocaleString("zh-CN")} 家
                        </span>
                      </td>

                      <td className="hidden md:table-cell px-3 py-3.5 whitespace-nowrap tnum">
                        {hasOfficial ? (
                          <div>
                            <div className="text-[13px] font-medium text-slate-700 dark:text-slate-200">
                              {fmtMoney(r.official_in_cny)}{" "}
                              <span className="text-slate-400">/</span> {fmtMoney(r.official_out_cny)}
                            </div>
                            <div className="text-[11px] text-slate-400">输入 / 输出</div>
                          </div>
                        ) : (
                          <span className="text-[12px] text-slate-400">暂无公开基准</span>
                        )}
                      </td>

                      <td className="px-3 py-3.5 whitespace-nowrap tnum">
                        {r.cheapest_monthly_cny != null ? (
                          <div>
                            <div
                              className={`text-[14px] font-bold ${
                                r.cheapest_monthly_cny === 0
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-slate-900 dark:text-slate-100"
                              }`}
                            >
                              {r.cheapest_monthly_cny === 0 ? "¥0 免费" : `${fmtMoney(r.cheapest_monthly_cny)}/月`}
                            </div>
                            {r.cheapest_domain && (
                              <div className="max-w-[140px] truncate font-mono text-[11px] text-slate-400">
                                {r.cheapest_domain}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>

                      <td className="px-3 py-3.5 whitespace-nowrap tnum">
                        {r.median_monthly_cny != null ? (
                          <div>
                            <div className="text-[14.5px] font-bold text-rose-600 dark:text-rose-400">
                              ≈{fmtMoney(r.median_monthly_cny)}/月
                            </div>
                            {tenTip && (
                              <div className="text-[11.5px] text-slate-500 dark:text-slate-400">
                                {tenTip.replace("¥10约用", "¥10 约用 ")}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>

                      <td className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap">
                        <div className="inline-flex flex-col items-end gap-0.5">
                          <Link
                            href={modelHref}
                            title="打开统一模型比价榜：支持 15 项渠道来源筛选与免开站站点档案"
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 text-[12.5px] font-semibold text-blue-700 transition-colors hover:bg-blue-600 hover:text-white dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-600 dark:hover:text-white"
                          >
                            全网比价 <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                          <span className="text-[10px] text-slate-400 dark:text-slate-500">
                            含15标签筛选 · 免开站档案
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}

        {/* Complete Pagination Controls */}
        {pagination.totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-100 px-3.5 py-3 text-[12.5px] text-slate-500 sm:gap-3 sm:px-4 sm:py-3.5 dark:border-slate-800 dark:text-slate-400">
            <div className="tnum">
              共 <span className="font-semibold text-slate-800 dark:text-slate-200">{pagination.total.toLocaleString("zh-CN")}</span> 款模型 · 第{" "}
              <span className="font-semibold text-slate-800 dark:text-slate-200">{pagination.page}</span> /{" "}
              {pagination.totalPages.toLocaleString("zh-CN")} 页
            </div>

            <div className="flex flex-wrap items-center gap-1.5 tnum">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => changePage(1)}
                className="hidden rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 sm:inline-block dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                首页
              </button>
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => changePage(pagination.page - 1)}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-3 py-1 font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 sm:min-h-0 sm:px-2.5 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>

              {pageItems.map((item, idx) =>
                item === "ellipsis" ? (
                  <span key={`e-${idx}`} className="hidden px-1 text-slate-400 sm:inline">
                    …
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    onClick={() => changePage(item)}
                    className={`hidden min-w-[32px] rounded-lg px-2.5 py-1 font-semibold transition-colors sm:inline-block ${
                      item === pagination.page
                        ? "bg-blue-600 text-white"
                        : "border border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    {item}
                  </button>
                ),
              )}

              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => changePage(pagination.page + 1)}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-3 py-1 font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 sm:min-h-0 sm:px-2.5 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => changePage(pagination.totalPages)}
                className="hidden rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 sm:inline-block dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                末页
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
