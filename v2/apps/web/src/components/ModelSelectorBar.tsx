import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Search,
  X,
} from "lucide-react";
import { fmtMoney, type MarketModelTab, type ModelTrafficMetrics } from "@relay/shared";
import { fetchModelsCatalog } from "../lib/api";
import { ModelFamilyLogo } from "./ModelFamilyLogo";
import { fmtTokenShort } from "./StationZeroOpenDossier";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";

const FAMILY_LABELS: Record<string, string> = {
  all: "精选热门",
  claude: "Claude",
  gpt: "GPT",
  deepseek: "DeepSeek",
  gemini: "Gemini",
  qwen: "Qwen",
  grok: "Grok",
  glm: "GLM",
  minimax: "MiniMax",
  kimi: "Kimi",
};

interface QuickModelTab {
  slug: string;
  displayName: string;
  family: string;
  stationCount: number;
}

interface Props {
  activeModel: string;
  resolvedModelMeta?: MarketModelTab | null;
  flagships?: MarketModelTab[];
  families?: Array<{ id: string; label?: string; count: number }>;
  isFetching: boolean;
  isError: boolean;
  totalMatched?: number | null;
  stationCountForActive?: number | null;
  medianMonthlyCny?: number | null;
  totalModelsCount?: number | null;
  modelTraffic?: ModelTrafficMetrics | null;
  onSelectModel: (slug: string) => void;
}

export function ModelTrafficSummary({ traffic, inline = false }: { traffic?: ModelTrafficMetrics | null; inline?: boolean }) {
  if (!traffic) return null;
  const { relay24hSr: rate, relay24hLatMs: latency } = traffic;
  const weekly = fmtTokenShort(traffic.relayWeekTokens) ?? fmtTokenShort(traffic.orWeeklyTokens);
  const success = rate != null && rate > 0 && rate <= 100 ? (rate < 0.1 ? "<0.1%" : `${Number(rate.toFixed(1))}%`) : null;
  const delay = !inline && latency != null && Number.isFinite(latency) && latency > 0 ? `${latency}ms` : null;
  const daily = [success, delay].filter(Boolean).join(" · ");
  if (!daily && !weekly) return null;
  const text = [daily && `全网 24h ${daily}`, weekly && `周 ${weekly} Token`].filter(Boolean).join(" · ");
  return (
    <span
      className={`tnum text-slate-500 dark:text-slate-400 ${inline
        ? "hidden xl:inline whitespace-nowrap"
        : "col-span-2 block text-right text-[10.5px] leading-4 md:text-left md:mt-0.5"} ${delay ? "font-mono" : ""}`}
      title={inline ? "全网汇总非单站" : "该模型在全网各站汇总实测，不代表任何单站稳定性"}
    >
      {inline && "· "}{text}
    </span>
  );
}

function useDebouncedText(val: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(val);
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(val), delayMs);
    return () => window.clearTimeout(t);
  }, [val, delayMs]);
  return debounced;
}

/**
 * Clean 2-level progressive model selector (zero duplication):
 * 1) Family Tabs (`精选热门`, `Claude`, `GPT`, `DeepSeek`, `Gemini`, `Qwen`, ...) + inline search Combobox
 * 2) Single horizontally scrollable Tabs strip (`<` / `>`) showing models in the selected family
 */
export function ModelSelectorBar({
  activeModel,
  resolvedModelMeta,
  flagships,
  families,
  isFetching,
  isError,
  totalMatched,
  stationCountForActive,
  medianMonthlyCny: _medianMonthlyCny,
  totalModelsCount,
  modelTraffic,
  onSelectModel,
}: Props) {
  const [familyTab, setFamilyTab] = useState("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const debouncedModelSearch = useDebouncedText(modelSearch.trim(), 200);
  const comboboxRef = useRef<HTMLDivElement>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const hasCenteredRef = useRef(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  // Close dropdown on outside click or Escape
  useEffect(() => {
    if (!searchOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (comboboxRef.current && !comboboxRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSearchOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [searchOpen]);

  // Fetch models for the active family when switched away from 精选热门, or popular overflow for 精选热门
  const catalogQuery = useQuery({
    queryKey: ["market-family-models", familyTab],
    queryFn: () =>
      fetchModelsCatalog({
        family: familyTab === "all" ? undefined : familyTab,
        sort: "popular",
        pageSize: 20,
        page: 1,
      }),
    staleTime: 300_000,
    retry: 1,
  });

  // Inline Combobox search across all models when user types (fetch top 40 so popular models aren't buried by 1-2 station aliases)
  const searchQuery = useQuery({
    queryKey: ["market-model-combobox", debouncedModelSearch],
    queryFn: () =>
      fetchModelsCatalog({
        q: debouncedModelSearch,
        sort: "popular",
        pageSize: 40,
        page: 1,
      }),
    enabled: searchOpen && debouncedModelSearch.length > 0,
    staleTime: 180_000,
    retry: 1,
  });

  const comboboxRows = useMemo(() => {
    const rows = searchQuery.data?.rows ?? [];
    if (rows.length <= 1) return rows;
    const qLow = debouncedModelSearch.toLowerCase();
    return [...rows]
      .sort((a, b) => {
        const aExact = a.slug.toLowerCase() === qLow || a.canonical.toLowerCase() === qLow ? 1 : 0;
        const bExact = b.slug.toLowerCase() === qLow || b.canonical.toLowerCase() === qLow ? 1 : 0;
        if (aExact !== bExact && (a.station_count >= 10 || b.station_count >= 10)) {
          return bExact - aExact;
        }
        return b.station_count - a.station_count;
      })
      .slice(0, 14);
  }, [searchQuery.data?.rows, debouncedModelSearch]);

  const activeSlugLower = (
    (!isFetching && !isError && resolvedModelMeta?.slug) ||
    activeModel
  ).toLowerCase();

  // Models shown in the single scrollable strip based on the selected familyTab (zero duplicate drawer)
  const tabItems = useMemo<QuickModelTab[]>(() => {
    const map = new Map<string, QuickModelTab>();
    if (familyTab === "all") {
      for (const m of flagships || []) {
        const k = m.slug.toLowerCase();
        if (!map.has(k)) {
          map.set(k, {
            slug: m.slug,
            displayName: m.slug === "deepseek-v3.2" ? "DeepSeek V3.2" : m.displayName,
            family: m.family,
            stationCount: m.stationCount,
          });
        }
      }
    }
    for (const row of catalogQuery.data?.rows || []) {
      const k = row.slug.toLowerCase();
      if (!map.has(k)) {
        map.set(k, {
          slug: row.slug,
          displayName: row.display_name || row.canonical || row.slug,
          family: row.family || "",
          stationCount: row.station_count || 0,
        });
      }
    }
    const items = Array.from(map.values());
    // Ensure currently active model is visible when browsing its own family or default 精选热门
    const activeFam = (resolvedModelMeta?.family || "").toLowerCase();
    const belongsHere = familyTab === "all" || (activeFam && activeFam === familyTab);
    if (belongsHere && activeSlugLower && !map.has(activeSlugLower)) {
      items.unshift({
        slug: resolvedModelMeta?.slug || activeModel,
        displayName: resolvedModelMeta?.displayName || activeModel,
        family: resolvedModelMeta?.family || "",
        stationCount: resolvedModelMeta?.stationCount || 0,
      });
    }
    return items;
  }, [familyTab, flagships, catalogQuery.data?.rows, resolvedModelMeta, activeSlugLower, activeModel]);

  const activeTabValue = useMemo(() => {
    const found = tabItems.find((m) => m.slug.toLowerCase() === activeSlugLower);
    return found ? found.slug : "";
  }, [tabItems, activeSlugLower]);

  const updateScrollEdges = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateScrollEdges();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => updateScrollEdges());
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateScrollEdges, tabItems.length, familyTab]);

  // Reset scroll to left when switching families unless the active model sits in this strip
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!activeTabValue) {
      el.scrollTo({ left: 0, behavior: "smooth" });
      updateScrollEdges();
      return;
    }
    const escaped = activeTabValue.replace(/["\\]/g, "\\$&");
    const target = el.querySelector<HTMLElement>(`[data-model-slug="${escaped}"]`);
    if (target) {
      const targetLeft = target.offsetLeft - Math.max(0, (el.clientWidth - target.offsetWidth) / 2);
      el.scrollTo({
        left: Math.max(0, targetLeft),
        behavior: hasCenteredRef.current ? "smooth" : "auto",
      });
      hasCenteredRef.current = true;
      updateScrollEdges();
    }
  }, [activeTabValue, tabItems.length, familyTab, updateScrollEdges]);

  const scrollStripBy = (delta: number) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: "smooth" });
  };

  const handleSelect = (slug: string) => {
    if (!slug) return;
    onSelectModel(slug);
    setSearchOpen(false);
  };

  const familyList = useMemo(() => {
    if (families && families.length > 0) {
      return families.filter((f) => f.id !== "other").slice(0, 10);
    }
    return Object.entries(FAMILY_LABELS).map(([id, label]) => ({ id, label, count: 0 }));
  }, [families]);

  return (
    <div className="rp-no-print rounded-t-2xl border-b border-slate-100 bg-white dark:border-slate-800 dark:bg-slate-900">
      {/* Level 1: Quiet Family Underline Tabs + Clean Count & Global Model Finder Popover */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-100 px-3 sm:px-4 dark:border-slate-800/90">
        <div className="relative min-w-0 flex-1">
          <div className="rp-no-scrollbar w-full overflow-x-auto pr-6">
            <Tabs value={familyTab} onValueChange={setFamilyTab}>
              <TabsList className="inline-flex h-auto w-max flex-nowrap items-center justify-start gap-0.5 bg-transparent p-0 dark:bg-transparent">
                {familyList.map((f) => {
                  const label = FAMILY_LABELS[f.id] || f.label || f.id;
                  return (
                    <TabsTrigger
                      key={f.id}
                      value={f.id}
                      className="relative flex-none shrink-0 gap-1.5 rounded-none border-0 bg-transparent px-2.5 py-2.5 text-[12px] font-medium text-slate-500 shadow-none transition-colors hover:text-slate-900 after:pointer-events-none after:absolute after:inset-x-1.5 after:bottom-0 after:h-[2px] after:rounded-full after:bg-transparent data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-blue-600 data-[state=active]:shadow-none data-[state=active]:after:bg-blue-600 dark:text-slate-400 dark:hover:text-slate-100 dark:data-[state=active]:bg-transparent dark:data-[state=active]:text-blue-400 dark:data-[state=active]:after:bg-blue-400"
                    >
                      <ModelFamilyLogo family={f.id} size={14} />
                      <span>{label}</span>
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </Tabs>
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-white via-white/85 to-transparent dark:from-slate-900 dark:via-slate-900/85"
          />
        </div>

        <div className="relative flex w-full sm:w-auto shrink-0 items-center justify-between sm:justify-end gap-2.5 pb-2 sm:py-1.5 tnum">
          <div className="order-2 sm:order-1 flex shrink-0 items-center gap-1.5 text-[11.5px]">
            <span
              className="whitespace-nowrap font-semibold text-slate-700 dark:text-slate-200"
              title={
                stationCountForActive
                  ? `当前筛选及同品牌去重后共 ${(totalMatched ?? 0).toLocaleString()} 家可选（全库目录共收录 ${stationCountForActive.toLocaleString()} 个域名，含缺价、非主力分组与场景过滤项）`
                  : "当前筛选条件下可选站点数"
              }
            >
              {totalMatched != null ? `${totalMatched.toLocaleString()} 家可选` : "加载中…"}
            </span>
            {resolvedModelMeta?.officialInCny != null && resolvedModelMeta?.officialOutCny != null && (
              <span
                className="hidden xl:inline whitespace-nowrap text-slate-400 dark:text-slate-500"
                title={`官网参考价：输入 ${fmtMoney(resolvedModelMeta.officialInCny)} / 输出 ${fmtMoney(resolvedModelMeta.officialOutCny)} 每百万 Token`}
              >
                · 官网 {fmtMoney(resolvedModelMeta.officialInCny)}/{fmtMoney(resolvedModelMeta.officialOutCny)}
              </span>
            )}
            <ModelTrafficSummary traffic={modelTraffic} inline />
          </div>

          {/* Prominent Always-Visible Direct Model Search Combobox across all 15,545 models */}
          <div ref={comboboxRef} className="order-1 sm:order-2 static sm:relative flex-1 sm:flex-none flex items-center gap-1.5">
            <div className="relative flex-1 sm:w-52 lg:w-60 xl:w-[270px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-blue-500 dark:text-blue-400" />
              <Input
                type="text"
                value={modelSearch}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setModelSearch(e.target.value);
                  setSearchOpen(true);
                }}
                placeholder={`搜全部 ${totalModelsCount ? totalModelsCount.toLocaleString() : "15,545"} 款模型 / 别名...`}
                aria-label="搜索全部模型切换"
                className="h-8.5 w-full rounded-xl border-blue-200/90 bg-blue-50/40 pl-8.5 pr-8 sm:pr-14 text-[12px] font-medium text-slate-800 shadow-2xs transition-colors placeholder:font-normal placeholder:text-slate-500 hover:border-blue-300 hover:bg-blue-50/60 focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/15 dark:border-blue-800/75 dark:bg-blue-950/35 dark:text-slate-100 dark:placeholder:text-slate-400 dark:focus:bg-slate-900"
              />
              {modelSearch ? (
                <button
                  type="button"
                  onClick={() => setModelSearch("")}
                  aria-label="清空模型搜索"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <span className="pointer-events-none hidden sm:inline-flex absolute right-2 top-1/2 -translate-y-1/2 items-center rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-blue-600 ring-1 ring-blue-200/80 dark:bg-slate-900 dark:text-blue-300 dark:ring-blue-800">
                  切模型
                </span>
              )}
            </div>

            <Link
              href="/models"
              className="hidden lg:inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg px-2 py-1 text-[11.5px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-blue-600 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-blue-400"
            >
              <span>全模型库</span>
              <ArrowUpRight className="h-3 w-3" />
            </Link>

            {searchOpen && (
              <div className="absolute inset-x-0 top-full z-40 mt-1.5 sm:inset-x-auto sm:right-0 sm:w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-slate-200/95 bg-white shadow-[0_16px_40px_-10px_rgba(15,23,42,0.20)] ring-1 ring-slate-950/[0.04] dark:border-slate-700 dark:bg-slate-900">
                <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-3 py-1.5 text-[10.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                  <span>全模型库快速切换</span>
                  <span>按在售站点数排序</span>
                </div>
                {debouncedModelSearch.length === 0 ? (
                  <div className="p-3 text-[11.5px] text-slate-500 dark:text-slate-400">
                    <div className="leading-relaxed">
                      直接输入关键词切换任意模型（如{" "}
                      <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                        opus
                      </code>
                      、
                      <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                        qwen3
                      </code>
                      、
                      <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                        grok
                      </code>
                      ），覆盖全库 {totalModelsCount ? totalModelsCount.toLocaleString() : "15,545"} 款在售模型。
                    </div>
                    <Link
                      href="/models"
                      className="mt-2 inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      <span>浏览完整模型目录</span>
                      <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  </div>
                ) : searchQuery.isLoading ? (
                  <div className="p-4 text-center text-[11.5px] text-slate-400">正在搜索全库模型...</div>
                ) : comboboxRows.length > 0 ? (
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100/80 dark:divide-slate-800">
                    {comboboxRows.map((row) => {
                      const isCurrent = row.slug.toLowerCase() === activeSlugLower;
                      return (
                        <button
                          key={row.slug}
                          type="button"
                          onClick={() => handleSelect(row.slug)}
                          className={`flex w-full items-center justify-between gap-2.5 px-3 py-2 text-left text-[12px] transition-colors ${
                            isCurrent
                              ? "bg-blue-50/90 font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                              : "text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800/80"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 truncate font-medium">
                              <span className="truncate">
                                {row.display_name || row.canonical || row.slug}
                              </span>
                              {isCurrent && (
                                <Badge className="h-4 px-1.5 text-[9.5px] bg-blue-600 text-white">
                                  当前
                                </Badge>
                              )}
                            </div>
                            {row.canonical && row.canonical !== row.display_name && (
                              <div className="truncate font-mono text-[10px] text-slate-400 mt-0.5">
                                {row.canonical}
                              </div>
                            )}
                          </div>
                          <span className="shrink-0 text-[11px] text-slate-400 tnum">
                            {row.station_count.toLocaleString()} 家
                          </span>
                        </button>
                      );
                    })}
                    <Link
                      href={`/models?q=${encodeURIComponent(debouncedModelSearch)}`}
                      className="flex items-center justify-between bg-slate-50/85 px-3 py-2 text-[11px] font-semibold text-blue-600 hover:bg-blue-50/70 dark:bg-slate-950/60 dark:text-blue-400"
                    >
                      <span>在全模型库查看完整对比</span>
                      <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  </div>
                ) : (
                  <div className="p-4 text-center text-[11.5px] text-slate-400">
                    未找到“{debouncedModelSearch}”对应在售模型
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Level 2: Calm Text-First Scrollable Model Tabs (Single Blue Active Focal Point, Zero Boxy Clutter) */}
      <div className="flex items-center gap-2 px-3 py-1.5 sm:px-4">
        <div className="relative flex min-w-0 flex-1 items-center gap-1">
          {canScrollLeft && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => scrollStripBy(-280)}
              aria-label="向左滑动更多型号"
              title="向左滑动更多型号"
              className="hidden sm:inline-flex h-7 w-7 shrink-0 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </Button>
          )}

          <div className="relative min-w-0 flex-1 overflow-hidden">
            {canScrollLeft && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-0 z-[1] w-7 bg-gradient-to-r from-white via-white/85 to-transparent dark:from-slate-900 dark:via-slate-900/85"
              />
            )}
            {canScrollRight && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-0 z-[1] w-9 bg-gradient-to-l from-white via-white/85 to-transparent dark:from-slate-900 dark:via-slate-900/85"
              />
            )}

            <div
              ref={scrollRef}
              onScroll={updateScrollEdges}
              onWheel={(e) => {
                const el = scrollRef.current;
                if (!el || el.scrollWidth <= el.clientWidth) return;
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                  el.scrollLeft += e.deltaY;
                }
              }}
              className="rp-no-scrollbar w-full overflow-x-auto py-0.5"
            >
              {catalogQuery.isLoading && familyTab !== "all" ? (
                <div className="flex items-center gap-2 animate-pulse">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="h-7 w-28 shrink-0 rounded-lg bg-slate-100 dark:bg-slate-800" />
                  ))}
                </div>
              ) : (
                <Tabs value={activeTabValue} onValueChange={handleSelect}>
                  <TabsList className="inline-flex h-auto w-max flex-nowrap items-center justify-start gap-1 bg-transparent p-0 dark:bg-transparent">
                    {tabItems.map((m) => (
                      <TabsTrigger
                        key={m.slug}
                        value={m.slug}
                        data-model-slug={m.slug}
                        title={
                          m.stationCount > 0
                            ? `${m.displayName}（全库目录共收录 ${m.stationCount.toLocaleString()} 个域名，含未报价与备选分组）`
                            : m.displayName
                        }
                        className="flex-none shrink-0 rounded-lg bg-transparent px-2.5 py-1 text-[12.5px] font-medium text-slate-600 shadow-none transition-colors hover:bg-slate-100/80 hover:text-slate-900 data-[state=active]:bg-blue-600 data-[state=active]:font-semibold data-[state=active]:text-white data-[state=active]:shadow-2xs dark:text-slate-300 dark:hover:bg-slate-800/80 dark:data-[state=active]:bg-blue-600 dark:data-[state=active]:text-white"
                      >
                        <span>{m.displayName}</span>
                        {familyTab !== "all" && m.stationCount > 0 && (
                          <span className="ml-1 text-[10px] font-normal opacity-55 tnum">
                            {m.stationCount}
                          </span>
                        )}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              )}
            </div>
          </div>

          {canScrollRight && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => scrollStripBy(280)}
              aria-label="向右滑动更多型号"
              title="向右滑动更多型号"
              className="hidden sm:inline-flex h-7 w-7 shrink-0 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
