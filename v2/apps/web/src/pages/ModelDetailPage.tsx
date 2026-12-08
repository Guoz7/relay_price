import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  RotateCcw,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { fmtAgeShort, fmtMoney, fmtRank, fmtTenBudget } from "@relay/shared";
import { ApiError, fetchModelDetail, type ModelDetailResponse } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { StabilityMeter } from "../components/StabilityMeter";
import { StationIdentity } from "../components/StationIdentity";

type ModelSortKey = "price" | "input" | "output" | "cache" | "score" | "speed";
type SortDir = "asc" | "desc";

const SORT_OPTIONS: Array<{ key: ModelSortKey; label: string; defaultDir: SortDir }> = [
  { key: "price", label: "月估价", defaultDir: "asc" },
  { key: "input", label: "输入价", defaultDir: "asc" },
  { key: "output", label: "输出价", defaultDir: "asc" },
  { key: "cache", label: "缓存价", defaultDir: "asc" },
  { key: "score", label: "综合稳健", defaultDir: "desc" },
  { key: "speed", label: "出字速度", defaultDir: "asc" },
];

const LANE_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "standard", label: "常规主力" },
  { value: "caveat", label: "低价特惠" },
  { value: "welfare", label: "免费福利" },
];

const KIND_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "token", label: "按量 Token" },
  { value: "call", label: "按次计费" },
];

function laneBadge(lane: string) {
  if (lane === "welfare") {
    return {
      label: "免费福利",
      cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
    };
  }
  if (lane === "caveat") {
    return {
      label: "低价特惠",
      cls: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
    };
  }
  return {
    label: "常规主力",
    cls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  };
}

function ModelPaginationLimitCard({ onResetPage }: { onResetPage: () => void }) {
  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-blue-200/85 bg-gradient-to-b from-blue-50/75 via-white to-white p-6 text-center shadow-xs dark:border-blue-900/60 dark:from-blue-950/35 dark:via-slate-900 dark:to-slate-900">
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-blue-100/90 text-blue-600 dark:bg-blue-950/80 dark:text-blue-300">
        <ShieldCheck className="h-5 w-5" />
      </div>
      <h3 className="mt-3 text-[15px] font-bold text-slate-900 dark:text-white">
        已展示前 100+ 精选结果（防批量抓库保护）
      </h3>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
        普通选站建议直接在上方输入站名关键词或价格上限精准定位；或免费登录账号立即解锁全库无限制翻页。
      </p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={onResetPage}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RotateCcw className="h-3.5 w-3.5" /> 返回第 1 页
        </button>
        <button
          type="button"
          onClick={() => appStore.setAuthModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-blue-700"
        >
          免费登录解锁全库
        </button>
      </div>
    </div>
  );
}

export function ModelDetailPage() {
  const params = useParams<{ slug: string }>();
  const slug = decodeURIComponent(params.slug || "").toLowerCase();
  const { compare, authToken, siteTokenMap } = useAppStore();
  const lastModelRef = useRef<ModelDetailResponse["model"] | null>(null);

  const [sort, setSort] = useState<ModelSortKey>("price");
  const [dir, setDir] = useState<SortDir>("asc");
  const [lane, setLane] = useState("all");
  const [kind, setKind] = useState("all");
  const [maxInputRaw, setMaxInputRaw] = useState("");
  const [maxOutputRaw, setMaxOutputRaw] = useState("");
  const [maxMonthlyRaw, setMaxMonthlyRaw] = useState("");
  const [debouncedCaps, setDebouncedCaps] = useState({ maxInput: "", maxOutput: "", maxMonthly: "" });
  const [onlyClean, setOnlyClean] = useState(false);
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = {
        maxInput: maxInputRaw.trim(),
        maxOutput: maxOutputRaw.trim(),
        maxMonthly: maxMonthlyRaw.trim(),
      };
      setDebouncedCaps((prev) => {
        if (
          prev.maxInput !== next.maxInput ||
          prev.maxOutput !== next.maxOutput ||
          prev.maxMonthly !== next.maxMonthly
        ) {
          setPage(1);
        }
        return next;
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [maxInputRaw, maxOutputRaw, maxMonthlyRaw]);

  const handleSortClick = (nextKey: ModelSortKey) => {
    if (sort === nextKey) {
      setDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      const def = SORT_OPTIONS.find((o) => o.key === nextKey)?.defaultDir ?? "asc";
      setSort(nextKey);
      setDir(def);
    }
    setPage(1);
  };

  const hasActiveFilter =
    lane !== "all" ||
    kind !== "all" ||
    Boolean(maxInputRaw.trim()) ||
    Boolean(maxOutputRaw.trim()) ||
    Boolean(maxMonthlyRaw.trim()) ||
    onlyClean ||
    onlyVerified ||
    sort !== "price" ||
    dir !== "asc";

  const resetAll = () => {
    setSort("price");
    setDir("asc");
    setLane("all");
    setKind("all");
    setMaxInputRaw("");
    setMaxOutputRaw("");
    setMaxMonthlyRaw("");
    setDebouncedCaps({ maxInput: "", maxOutput: "", maxMonthly: "" });
    setOnlyClean(false);
    setOnlyVerified(false);
    setPage(1);
  };

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: [
      "model-detail",
      slug,
      sort,
      dir,
      lane,
      kind,
      debouncedCaps.maxInput,
      debouncedCaps.maxOutput,
      debouncedCaps.maxMonthly,
      onlyClean,
      onlyVerified,
      page,
      Boolean(authToken),
    ],
    queryFn: () =>
      fetchModelDetail(slug, {
        sort,
        dir,
        lane,
        kind,
        maxInput: debouncedCaps.maxInput,
        maxOutput: debouncedCaps.maxOutput,
        maxMonthly: debouncedCaps.maxMonthly,
        onlyClean,
        onlyVerified,
        page,
      }),
    enabled: !!slug,
    placeholderData: keepPreviousData,
    retry: (count, err) =>
      !(err instanceof ApiError && (err.status === 403 || err.status === 429 || err.code === "pagination_limit")) &&
      count < 2,
  });

  if (data?.ok && data.model) {
    lastModelRef.current = data.model;
  }

  const isPaginationLimit = isError && error instanceof ApiError && error.code === "pagination_limit";

  if (isLoading) {
    return <div className="py-16 text-center text-sm text-slate-400">正在查库加载模型全网实时比价…</div>;
  }

  if (isPaginationLimit && !lastModelRef.current) {
    return (
      <div className="py-6">
        <ModelPaginationLimitCard onResetPage={() => setPage(1)} />
      </div>
    );
  }

  if ((!isPaginationLimit && isError) || (!data?.ok && !lastModelRef.current)) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
        <p className="font-bold text-slate-900 dark:text-white">未找到模型：{slug}</p>
        <div className="mt-3 flex items-center justify-center gap-4 text-sm">
          <Link href="/models" className="text-blue-600 hover:underline">
            ← 返回全模型库
          </Link>
          <Link href="/" className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
            前往选好站首页
          </Link>
        </div>
      </div>
    );
  }

  const model = data?.model ?? lastModelRef.current!;
  const rows = isPaginationLimit ? [] : (data?.rows ?? []);
  const pagination = data?.pagination ?? { page, pageSize: 30, total: 0, totalPages: 1 };
  const friendlyTitle =
    model.display_name && model.display_name.trim() ? model.display_name.trim() : model.canonical;

  return (
    <div className="space-y-4">
      {/* Breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-2">
          <Link
            href="/models"
            className="inline-flex items-center gap-1 font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 全模型库
          </Link>
          <span>/</span>
          <span className="font-mono text-slate-700 dark:text-slate-300">{model.canonical}</span>
        </div>
        {isFetching && <span className="text-blue-600 dark:text-blue-400">正在同步最新报价…</span>}
      </div>

      {/* Model Summary Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-blue-600 dark:text-blue-400">单模型全网实时比价</span>
            {model.family && (
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {model.family}
              </span>
            )}
          </div>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            {friendlyTitle}
          </h1>
          {friendlyTitle.toLowerCase() !== model.canonical.toLowerCase() && (
            <div className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400">{model.canonical}</div>
          )}
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tnum">
            官网参考价：
            {model.official_in_cny != null || model.official_out_cny != null ? (
              <>
                输入 <strong className="text-slate-700 dark:text-slate-200">{fmtMoney(model.official_in_cny)}</strong> /
                输出 <strong className="text-slate-700 dark:text-slate-200">{fmtMoney(model.official_out_cny)}</strong>
                {model.official_cache_cny != null && (
                  <>
                    {" "}
                    / 缓存{" "}
                    <strong className="text-slate-700 dark:text-slate-200">{fmtMoney(model.official_cache_cny)}</strong>
                  </>
                )}
                <span>（每百万 Token）</span>
              </>
            ) : (
              "暂无公开官网参考价"
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 tnum">
          <div className="rounded-xl bg-slate-50 px-3.5 py-2 dark:bg-slate-950">
            <div className="text-[11px] text-slate-500">在售站点</div>
            <div className="text-base font-extrabold text-slate-900 dark:text-white">
              {model.station_count.toLocaleString("zh-CN")} 家
            </div>
          </div>
          <div className="rounded-xl bg-emerald-50/70 px-3.5 py-2 dark:bg-emerald-950/40">
            <div className="text-[11px] text-emerald-700 dark:text-emerald-300">全网最低月估</div>
            <div className="text-base font-extrabold text-emerald-700 dark:text-emerald-400">
              {model.cheapest_monthly_cny != null
                ? model.cheapest_monthly_cny === 0
                  ? "¥0 免费"
                  : `≈${fmtMoney(model.cheapest_monthly_cny)}/月`
                : "—"}
            </div>
          </div>
          <div className="rounded-xl bg-rose-50/70 px-3.5 py-2 dark:bg-rose-950/40">
            <div className="text-[11px] text-rose-700 dark:text-rose-300">全网中位月费</div>
            <div className="text-base font-extrabold text-rose-700 dark:text-rose-400">
              {model.median_monthly_cny != null ? `≈${fmtMoney(model.median_monthly_cny)}/月` : "—"}
            </div>
          </div>
        </div>
      </div>

      {/* Multi-Dimensional Filter & Sort Console */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {/* Row 1: Sort & Direction + Quick Checkboxes */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 text-xs dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-500 dark:text-slate-400">排序：</span>
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-50/80 p-0.5 dark:border-slate-700 dark:bg-slate-950">
              {SORT_OPTIONS.map((opt) => {
                const active = sort === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => handleSortClick(opt.key)}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 font-semibold transition-colors ${
                      active
                        ? "bg-blue-600 text-white shadow-xs"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {active && (dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                setDir((d) => (d === "asc" ? "desc" : "asc"));
                setPage(1);
              }}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              title="切换正序或倒序排列"
            >
              <ArrowUpDown className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              {dir === "asc" ? "从低到高 ↑" : "从高到低 ↓"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3.5">
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={onlyVerified}
                onChange={(e) => {
                  setOnlyVerified(e.target.checked);
                  setPage(1);
                }}
                className="accent-blue-600"
              />
              只看已实测
            </label>
            <label
              className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200"
              title="仅保留标准常规渠道且全站不含低价特惠分组的纯粹站点"
            >
              <input
                type="checkbox"
                checked={onlyClean}
                onChange={(e) => {
                  setOnlyClean(e.target.checked);
                  setPage(1);
                }}
                className="accent-blue-600"
              />
              仅纯常规站
            </label>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetAll}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <RotateCcw className="h-3 w-3" /> 重置
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Lane, Kind & Precision Price Ceilings */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/40 px-4 py-3 text-xs dark:border-slate-800 dark:bg-slate-950/30">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-slate-500 dark:text-slate-400">渠道类型：</span>
              {LANE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setLane(opt.value);
                    setPage(1);
                  }}
                  className={`whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition-colors ${
                    lane === opt.value
                      ? "bg-blue-600 text-white"
                      : "bg-white text-slate-600 ring-1 ring-slate-200/80 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-slate-500 dark:text-slate-400">计费方式：</span>
              {KIND_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setKind(opt.value);
                    setPage(1);
                  }}
                  className={`whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition-colors ${
                    kind === opt.value
                      ? "bg-blue-600 text-white"
                      : "bg-white text-slate-600 ring-1 ring-slate-200/80 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 tnum">
            <label className="inline-flex items-center gap-1.5">
              <span className="whitespace-nowrap text-slate-500 dark:text-slate-400">输入价上限</span>
              <input
                type="number"
                min="0"
                step="any"
                value={maxInputRaw}
                onChange={(e) => setMaxInputRaw(e.target.value)}
                placeholder="¥/百万"
                className="w-22 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="whitespace-nowrap text-slate-500 dark:text-slate-400">输出价上限</span>
              <input
                type="number"
                min="0"
                step="any"
                value={maxOutputRaw}
                onChange={(e) => setMaxOutputRaw(e.target.value)}
                placeholder="¥/百万"
                className="w-22 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="whitespace-nowrap text-slate-500 dark:text-slate-400">月估上限</span>
              <input
                type="number"
                min="0"
                step="any"
                value={maxMonthlyRaw}
                onChange={(e) => setMaxMonthlyRaw(e.target.value)}
                placeholder="¥/月"
                className="w-20 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
          </div>
        </div>

        {/* Comparison Table */}
        {isPaginationLimit ? (
          <div className="p-6">
            <ModelPaginationLimitCard onResetPage={() => setPage(1)} />
          </div>
        ) : rows.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">当前筛选条件下暂无在售站点</p>
            <p className="mt-1 text-xs text-slate-500">请尝试放宽价格上限或切换渠道类型与计费方式</p>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetAll}
                className="mt-3 inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <RotateCcw className="h-3.5 w-3.5" /> 重置筛选条件
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/50 text-[11.5px] font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-950/30">
                  <th className="py-2.5 pl-4 pr-3">站点</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleSortClick("price")}
                      className="inline-flex items-center gap-1 hover:text-blue-600"
                    >
                      估算月费 / 节省
                      {sort === "price" && (dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap">
                    单价明细（每百万 Token / 按次）· 分组
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleSortClick("score")}
                      className="inline-flex items-center gap-1 hover:text-blue-600"
                    >
                      稳不稳 / 响应
                      {(sort === "score" || sort === "speed") &&
                        (dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                    </button>
                  </th>
                  <th className="hidden lg:table-cell px-3 py-2.5 whitespace-nowrap">热度 / 站龄</th>
                  <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">对比 / 试用</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((r) => {
                  const siteId = r.siteToken || r.domain;
                  const displayDomain =
                    "domainMasked" in r && typeof r.domainMasked === "string" && r.domainMasked
                      ? r.domainMasked
                      : r.domain;
                  const mappedDom = siteTokenMap[siteId];
                  const isFree =
                    r.monthly_cny === 0 ||
                    (r.kind !== "call" && r.input_cny === 0 && (r.output_cny == null || r.output_cny === 0)) ||
                    (r.kind === "call" && r.call_cny === 0);
                  const lb = laneBadge(r.lane);
                  const inCompare =
                    compare.includes(siteId) ||
                    compare.includes(r.domain) ||
                    Boolean(mappedDom && compare.includes(mappedDom));
                  const tenBudget = fmtTenBudget(r.monthly_cny);
                  const cappedSavings =
                    !isFree && r.savings_pct != null && r.savings_pct > 0
                      ? Math.min(99, Math.round(r.savings_pct))
                      : null;

                  return (
                    <tr
                      key={`${siteId}-${r.group_name}-${r.lane}-${r.kind}`}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                    >
                      <td className="py-3.5 pl-4 pr-3">
                        <StationIdentity
                          domain={displayDomain}
                          siteToken={r.siteToken}
                          name={r.name}
                          grade={r.grade}
                          score={r.score}
                          verifLevel={r.verif_level}
                          hasCaveatGroups={r.has_caveat_groups === 1}
                        />
                      </td>

                      {/* Monthly / Per-Call Main Price */}
                      <td className="px-3 py-3.5 whitespace-nowrap tnum">
                        {isFree ? (
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[16px] font-bold text-emerald-600 dark:text-emerald-400">¥0 免费</span>
                              <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                0 元可用
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-emerald-700/80 dark:text-emerald-300/80">
                              免费福利渠道
                            </div>
                          </div>
                        ) : r.kind === "call" && r.monthly_cny == null ? (
                          <div>
                            <div className="text-[15.5px] font-bold text-indigo-600 dark:text-indigo-400">
                              {fmtMoney(r.call_cny)}
                              <span className="text-[12px] font-normal text-slate-500">/次</span>
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">按次固定扣费</div>
                          </div>
                        ) : (
                          <div>
                            <div className="flex items-baseline gap-1.5">
                              <span className="text-[16px] font-bold text-rose-600 dark:text-rose-400">
                                <span className="mr-0.5 text-[12px] font-normal text-slate-500">月估</span>
                                {fmtMoney(r.monthly_cny)}
                              </span>
                              {cappedSavings != null && (
                                <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  省 {cappedSavings}%
                                </span>
                              )}
                              {r.savings_pct != null && r.savings_pct < 0 && (
                                <span className="rounded-md bg-rose-50 px-1.5 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                                  高 {Math.abs(Math.round(r.savings_pct))}%
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                              {tenBudget ? tenBudget.replace("¥10约用", "¥10 约用 ") : "按实际用量扣费"}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* Unit Breakdown: Input / Output / Cache / Per-Call + Group & Lane */}
                      <td className="px-3 py-3.5 whitespace-nowrap tnum">
                        {r.kind === "call" ? (
                          <div className="text-[12.5px] font-medium text-slate-700 dark:text-slate-200">
                            按次单价：<span className="font-bold text-indigo-600 dark:text-indigo-400">{fmtMoney(r.call_cny)} / 次</span>
                            {(r.input_cny != null || r.output_cny != null) && (
                              <span className="ml-2 text-xs text-slate-400">
                                （输入 {fmtMoney(r.input_cny)} / 输出 {fmtMoney(r.output_cny)}）
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px]">
                            <span className="text-slate-600 dark:text-slate-300">
                              输入 <strong className="text-slate-900 dark:text-white">{fmtMoney(r.input_cny)}</strong>
                            </span>
                            <span className="text-slate-600 dark:text-slate-300">
                              输出 <strong className="text-slate-900 dark:text-white">{fmtMoney(r.output_cny)}</strong>
                            </span>
                            <span className="text-slate-500 dark:text-slate-400">
                              缓存{" "}
                              <strong className={r.cache_cny != null ? "text-emerald-700 dark:text-emerald-400" : "font-normal text-slate-400"}>
                                {r.cache_cny != null ? fmtMoney(r.cache_cny) : "—"}
                              </strong>
                            </span>
                            {r.call_cny != null && (
                              <span className="text-indigo-600 dark:text-indigo-400">
                                按次 <strong>{fmtMoney(r.call_cny)}/次</strong>
                              </span>
                            )}
                          </div>
                        )}

                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            分组: {r.group_name || "default"}
                          </span>
                          <span className={`rounded px-1.5 py-0.5 font-medium ${lb.cls}`}>{lb.label}</span>
                          <span className="rounded bg-blue-50/70 px-1.5 py-0.5 font-medium text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                            {r.kind === "call" ? "按次计费" : "按量 Token"}
                          </span>
                        </div>
                      </td>

                      <td className="px-3 py-3.5 whitespace-nowrap">
                        <StabilityMeter
                          uptime30d={r.uptime_30d}
                          medianMs={r.median_ms}
                          hbStrip={r.hb_strip}
                          verifLevel={r.verif_level}
                        />
                      </td>

                      <td className="hidden lg:table-cell px-3 py-3.5 text-xs text-slate-500 tnum">
                        {r.traffic_rank ? fmtRank(r.traffic_rank) : fmtAgeShort(r.domain_age_days)}
                      </td>

                      <td className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => appStore.toggleCompare(siteId)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
                              inCompare
                                ? "border-blue-600 bg-blue-600 text-white"
                                : "border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            }`}
                            title={inCompare ? "从横评篮移除" : "加入多站对比"}
                          >
                            {inCompare ? <Check className="h-3 w-3" /> : <Scale className="h-3 w-3" />}
                            对比
                          </button>
                          <button
                            type="button"
                            onClick={() => appStore.openMiniBrowser(siteId, r.name)}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                          >
                            <ExternalLink className="h-3 w-3" /> 开窗
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!isPaginationLimit && pagination.totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            <span className="tnum">
              第 <strong className="text-slate-800 dark:text-slate-200">{pagination.page}</strong> /{" "}
              {pagination.totalPages} 页 · 共{" "}
              <strong className="text-slate-800 dark:text-slate-200">{pagination.total.toLocaleString("zh-CN")}</strong>{" "}
              条报价
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
