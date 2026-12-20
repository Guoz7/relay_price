import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowRight, ChevronLeft, ChevronRight, RotateCcw, Search, X } from "lucide-react";
import { fmtMoney } from "@relay/shared";
import { AuthGateWall } from "../components/AuthGateWall";
import { ModelFamilyLogo } from "../components/ModelFamilyLogo";
import { ModelTrafficSummary } from "../components/ModelSelectorBar";
import { SelectionSubNav } from "../components/SelectionSubNav";
import {
  V3EmptyState,
  V3PageHeader,
  V3SectionHeader,
  V3SegmentedControl,
  V3Toolbar,
  V3WorkspaceFrame,
} from "../components/V3Primitives";
import {
  ApiError,
  fetchModelsCatalog,
  type ModelsCatalogRow,
} from "../lib/api";
import { useAppStore } from "../lib/store";
import { usePageSeo } from "../lib/usePageSeo";

type ModalityFilter = "all" | "text" | "image" | "video";
type CatalogSort = "popular" | "heat" | "median_asc";

const MODALITY_LABELS: Record<ModalityFilter, string> = {
  all: "全部",
  text: "文本·推理",
  image: "生图",
  video: "视频",
};

const FAMILY_LABELS: Record<string, string> = {
  all: "全部厂商",
  deepseek: "DeepSeek",
  glm: "GLM",
  kimi: "Kimi",
  qwen: "Qwen",
  grok: "Grok",
  gpt: "GPT",
  claude: "Claude",
  gemini: "Gemini",
  doubao: "Doubao",
  minimax: "MiniMax",
  other: "其他开源",
};

const FAMILY_ORDER = [
  "all",
  "deepseek",
  "glm",
  "kimi",
  "qwen",
  "grok",
  "gpt",
  "claude",
  "gemini",
  "doubao",
  "minimax",
  "other",
];

const SORT_OPTIONS: Array<{ value: CatalogSort; label: string }> = [
  { value: "popular", label: "在售站数" },
  { value: "heat", label: "实测热度" },
  { value: "median_asc", label: "最低月估" },
];

function tagBadgeMeta(tag?: ModelsCatalogRow["uncensoredTag"]): { label: string; cls: string } {
  switch (tag) {
    case "abliterated":
      return {
        label: "去拒答",
        cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
      };
    case "spicy":
      return {
        label: "Spicy",
        cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
      };
    case "nsfw":
      return {
        label: "NSFW",
        cls: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900",
      };
    case "unrestricted":
      return {
        label: "无限制",
        cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
      };
    default:
      return {
        label: "无审查",
        cls: "bg-slate-100 text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
      };
  }
}

function modalityLabel(modality?: ModelsCatalogRow["modality"]): string {
  if (modality === "image") return "生图";
  if (modality === "video") return "视频";
  return "文本";
}

function fmtPriceCompact(val: number | null | undefined): string | null {
  if (val == null || !Number.isFinite(val) || val <= 0 || val > 50000) return null;
  return fmtMoney(val);
}

function FeaturedModalityColumn({
  title,
  total,
  rows,
  isLoading,
  onFilter,
}: {
  title: string;
  total?: number;
  rows: ModelsCatalogRow[];
  isLoading: boolean;
  onFilter: () => void;
}) {
  return (
    <div className="min-w-0 divide-y divide-slate-100 dark:divide-slate-800/80">
      <div className="flex items-center justify-between gap-2 bg-slate-50/60 px-3.5 py-2 dark:bg-slate-950/50">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[12.5px] font-semibold text-slate-900 dark:text-white">{title}</span>
          {typeof total === "number" && total > 0 && (
            <span className="text-[11px] text-slate-500 tnum dark:text-slate-400">
              {total.toLocaleString()} 款
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onFilter}
          className="text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
        >
          看全部 →
        </button>
      </div>

      {isLoading ? (
        <div className="px-3.5 py-6 text-center text-[12px] text-slate-400">加载实时榜单…</div>
      ) : rows.length === 0 ? (
        <div className="px-3.5 py-6 text-center text-[12px] text-slate-400">暂无显式标称型号</div>
      ) : (
        rows.map((r) => {
          const badge = tagBadgeMeta(r.uncensoredTag);
          const minPrice = fmtPriceCompact(r.cheapest_monthly_cny);
          const href = `/?model=${encodeURIComponent(r.slug)}`;
          return (
            <Link
              key={r.slug}
              href={href}
              className="group flex items-center justify-between gap-2 px-3.5 py-2 transition-colors hover:bg-blue-50/40 dark:hover:bg-blue-950/25"
            >
              <div className="flex min-w-0 items-center gap-2">
                <ModelFamilyLogo family={r.family} size={14} />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="truncate text-[12.5px] font-medium text-slate-900 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400">
                      {r.display_name || r.canonical}
                    </span>
                    <span className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium leading-none ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>
                  {r.canonical && r.canonical !== r.display_name && (
                    <div className="truncate font-mono text-[10.5px] text-slate-400 dark:text-slate-500">
                      {r.canonical}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2 text-right tnum">
                {minPrice && (
                  <span className="hidden sm:inline text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    {minPrice}
                  </span>
                )}
                <span className="text-[11.5px] font-semibold text-slate-800 dark:text-slate-200">
                  {r.station_count} 站
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-600 dark:text-slate-600 dark:group-hover:text-blue-400" />
              </div>
            </Link>
          );
        })
      )}
    </div>
  );
}

export function UncensoredModelsPage() {
  usePageSeo({
    title: "无审查顶级模型汇总 · 文本/生图/视频显式无审查比价 | 中转雷达",
    description:
      "汇总全网中转站显式标称无审查（uncensored / abliterated / spicy / nsfw / 无限制）的顶级文本、生图与视频模型，实时对比在售站数、实付价格与稳定性。",
    canonicalPath: "/uncensored",
  });

  const { authToken } = useAppStore();
  const [modality, setModality] = useState<ModalityFilter>("all");
  const [family, setFamily] = useState("all");
  const [sort, setSort] = useState<CatalogSort>("popular");
  const [qInput, setQInput] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQ(qInput.trim());
      setPage(1);
    }, 200);
    return () => window.clearTimeout(t);
  }, [qInput]);

  // Top featured strips across the 3 core modalities (live API, zero hardcoded placeholders)
  const topTextQ = useQuery({
    queryKey: ["uncensored-featured", "text", Boolean(authToken)],
    queryFn: () =>
      fetchModelsCatalog({ uncensored: true, modality: "text", sort: "popular", page: 1, pageSize: 6 }),
    staleTime: 300_000,
    retry: 1,
  });
  const topImageQ = useQuery({
    queryKey: ["uncensored-featured", "image", Boolean(authToken)],
    queryFn: () =>
      fetchModelsCatalog({ uncensored: true, modality: "image", sort: "popular", page: 1, pageSize: 6 }),
    staleTime: 300_000,
    retry: 1,
  });
  const topVideoQ = useQuery({
    queryKey: ["uncensored-featured", "video", Boolean(authToken)],
    queryFn: () =>
      fetchModelsCatalog({ uncensored: true, modality: "video", sort: "popular", page: 1, pageSize: 6 }),
    staleTime: 300_000,
    retry: 1,
  });

  // Main searchable & filterable table
  const catalogQ = useQuery({
    queryKey: ["uncensored-catalog", modality, family, debouncedQ, sort, page, Boolean(authToken)],
    queryFn: () =>
      fetchModelsCatalog({
        uncensored: true,
        modality,
        family: family === "all" ? undefined : family,
        q: debouncedQ || undefined,
        sort,
        page,
        pageSize: 40,
      }),
    staleTime: 180_000,
    retry: (count, err) => !(err instanceof ApiError && err.status === 401) && count < 1,
  });

  const isAuthGate = catalogQ.error instanceof ApiError && catalogQ.error.status === 401;
  const counts = catalogQ.data?.modalityCounts ?? topTextQ.data?.modalityCounts;

  const familyOptions = useMemo(() => {
    const map: Record<string, number> = {};
    for (const f of catalogQ.data?.families ?? []) {
      map[f.id] = f.count;
    }
    const keys = FAMILY_ORDER.filter((id) => id === "all" || id === family || (map[id] ?? 0) > 0);
    return keys.map((id) => ({
      value: id,
      label: FAMILY_LABELS[id] || id,
      icon: id === "all" ? undefined : <ModelFamilyLogo family={id} size={13} />,
      count: id === "all" ? undefined : map[id],
    }));
  }, [catalogQ.data?.families, family]);

  const modalityOptions = useMemo(
    () =>
      (["all", "text", "image", "video"] as ModalityFilter[]).map((m) => ({
        value: m,
        label: MODALITY_LABELS[m],
        count: counts ? counts[m] : undefined,
      })),
    [counts],
  );

  const hasActiveFilter = modality !== "all" || family !== "all" || Boolean(debouncedQ) || sort !== "popular";
  const resetFilters = () => {
    setModality("all");
    setFamily("all");
    setQInput("");
    setDebouncedQ("");
    setSort("popular");
    setPage(1);
  };

  const rows = catalogQ.data?.rows ?? [];
  const pagination = catalogQ.data?.pagination ?? { page: 1, pageSize: 40, total: 0, totalPages: 1 };

  const headerMeta = counts && counts.all > 0
    ? `共 ${counts.all.toLocaleString()} 款显式标称型号 · 文本 ${counts.text} · 生图 ${counts.image} · 视频 ${counts.video}`
    : undefined;

  return (
    <V3WorkspaceFrame className="min-w-0 tnum">
      <V3PageHeader
        leading={<SelectionSubNav />}
        title="无审查顶级模型汇总"
        subtitle="仅收录中转站显式标称 uncensored / abliterated / spicy / nsfw / 无限制 的型号；不含标准版，实际审核策略以各站实测为准。"
        meta={headerMeta}
        actions={
          <Link
            href="/models"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            全模型库 →
          </Link>
        }
      />

      {/* Top 3-column hairline featured matrix (Text / Image / Video) */}
      <div className="border-b border-slate-200/80 dark:border-slate-800">
        <V3SectionHeader
          title="顶级无审查旗舰速览"
          right={<span className="text-[11px] text-slate-500 dark:text-slate-400">按在售站点数实时排序 · 点型号直达全网比价</span>}
        />
        <div className="grid grid-cols-1 divide-y divide-slate-200/80 lg:grid-cols-3 lg:divide-x lg:divide-y-0 dark:divide-slate-800">
          <FeaturedModalityColumn
            title="顶级文本 / 推理"
            total={counts?.text}
            rows={topTextQ.data?.rows ?? []}
            isLoading={topTextQ.isLoading}
            onFilter={() => {
              setModality("text");
              setFamily("all");
              setPage(1);
            }}
          />
          <FeaturedModalityColumn
            title="顶级生图"
            total={counts?.image}
            rows={topImageQ.data?.rows ?? []}
            isLoading={topImageQ.isLoading}
            onFilter={() => {
              setModality("image");
              setFamily("all");
              setPage(1);
            }}
          />
          <FeaturedModalityColumn
            title="顶级视频"
            total={counts?.video}
            rows={topVideoQ.data?.rows ?? []}
            isLoading={topVideoQ.isLoading}
            onFilter={() => {
              setModality("video");
              setFamily("all");
              setPage(1);
            }}
          />
        </div>
      </div>

      {/* Full searchable & filterable directory */}
      <V3Toolbar>
        <div className="relative min-w-0 w-full sm:min-w-[220px] sm:max-w-xs sm:flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="搜无审查模型（如 deepseek / seedream / wan / kimi）"
            className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pl-8 pr-7 text-[12.5px] text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
          {qInput && (
            <button
              type="button"
              onClick={() => {
                setQInput("");
                setDebouncedQ("");
                setPage(1);
              }}
              aria-label="清空搜索"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <V3SegmentedControl
          ariaLabel="模型类型"
          options={modalityOptions}
          value={modality}
          onChange={(v) => {
            setModality(v);
            setPage(1);
          }}
        />
        <V3SegmentedControl
          ariaLabel="排序"
          options={SORT_OPTIONS}
          value={sort}
          onChange={(v) => {
            setSort(v);
            setPage(1);
          }}
        />
        <V3SegmentedControl
          ariaLabel="厂商筛选"
          options={familyOptions}
          value={family}
          onChange={(v) => {
            setFamily(v);
            setPage(1);
          }}
        />

        {hasActiveFilter && (
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-2.5 py-1 text-[12px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCcw className="h-3 w-3" /> 重置
          </button>
        )}
      </V3Toolbar>

      {isAuthGate ? (
        <div className="p-4">
          <AuthGateWall
            title="登录后可继续翻阅深页无审查模型目录"
            subtitle="第 1 页全量旗舰与筛选结果免登录开放；如需翻看后续页面，登录免费账号即可继续。"
          />
        </div>
      ) : catalogQ.isLoading ? (
        <div className="px-4 py-12 text-center text-[13px] text-slate-400">正在加载无审查模型目录…</div>
      ) : rows.length === 0 ? (
        <V3EmptyState
          title="当前条件下没有匹配的显式无审查模型"
          description="仅收录站方明确标注无审查/去拒答/NSFW/Spicy/无限制的型号，可尝试清空关键词或切换分类。"
          action={
            hasActiveFilter ? (
              <button
                type="button"
                onClick={resetFilters}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                重置全部筛选
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          {/* Desktop hairline table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/50 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                  <th className="px-4 py-2">模型与显式标注</th>
                  <th className="px-3 py-2">类型</th>
                  <th className="px-3 py-2 text-right">在售站数</th>
                  <th className="px-3 py-2 text-right">最低 / 中位参考</th>
                  <th className="px-3 py-2">全网 24h 与周耗</th>
                  <th className="px-4 py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {rows.map((r) => {
                  const badge = tagBadgeMeta(r.uncensoredTag);
                  const minPrice = fmtPriceCompact(r.cheapest_monthly_cny);
                  const medPrice = fmtPriceCompact(r.median_monthly_cny);
                  const href = `/?model=${encodeURIComponent(r.slug)}`;
                  return (
                    <tr
                      key={r.slug}
                      className="transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <ModelFamilyLogo family={r.family} size={15} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <Link
                                href={href}
                                className="truncate font-semibold text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                              >
                                {r.display_name || r.canonical}
                              </Link>
                              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none ${badge.cls}`}>
                                {badge.label}
                              </span>
                            </div>
                            <div className="truncate font-mono text-[11px] text-slate-400 dark:text-slate-500">
                              {r.slug}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-[12px] text-slate-600 dark:text-slate-300">
                        {modalityLabel(r.modality)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold text-slate-900 dark:text-slate-100">
                        {r.station_count.toLocaleString()} 家
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap text-slate-700 dark:text-slate-200">
                        {minPrice ? (
                          <span>
                            <span className="font-semibold text-slate-900 dark:text-white">{minPrice}</span>
                            {medPrice && medPrice !== minPrice && (
                              <span className="ml-1 text-[11px] text-slate-400">/ 中位 {medPrice}</span>
                            )}
                          </span>
                        ) : (
                          <span className="text-slate-400">按次/站内计价</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <ModelTrafficSummary traffic={r.traffic} />
                        {!r.traffic && <span className="text-[11px] text-slate-400">—</span>}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <Link
                          href={href}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-blue-700"
                        >
                          比价选站 <ArrowRight className="h-3 w-3" />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile 390px hairline list (zero horizontal overflow) */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/80">
            {rows.map((r) => {
              const badge = tagBadgeMeta(r.uncensoredTag);
              const minPrice = fmtPriceCompact(r.cheapest_monthly_cny);
              const href = `/?model=${encodeURIComponent(r.slug)}`;
              return (
                <Link
                  key={r.slug}
                  href={href}
                  className="block px-3 py-2.5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <ModelFamilyLogo family={r.family} size={14} />
                      <span className="truncate text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                        {r.display_name || r.canonical}
                      </span>
                      <span className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium leading-none ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>
                    <span className="shrink-0 text-[12px] font-semibold text-blue-600 dark:text-blue-400">
                      {r.station_count} 站 →
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="truncate font-mono">{r.slug}</span>
                    <span>
                      {modalityLabel(r.modality)}
                      {minPrice ? ` · 低至 ${minPrice}` : ""}
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>

          {/* Pagination */}
          {pagination.totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2.5 text-[12px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <span>
                第 {pagination.page} / {pagination.totalPages} 页 · 共 {pagination.total.toLocaleString()} 款
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={pagination.page <= 1}
                  onClick={() => {
                    setPage((p) => Math.max(1, p - 1));
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> 上一页
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => {
                    setPage((p) => Math.min(pagination.totalPages, p + 1));
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  下一页 <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </V3WorkspaceFrame>
  );
}
