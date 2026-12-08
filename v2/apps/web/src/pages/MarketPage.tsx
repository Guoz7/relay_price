import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  ExternalLink,
  Gift,
  KeyRound,
  MessageCircle,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { fmtAgeShort, fmtMoney, fmtRank, formatRelativeTime, type MarketRow } from "@relay/shared";
import { fetchMarket } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { PriceDisplay } from "../components/PriceDisplay";
import { StabilityMeter } from "../components/StabilityMeter";
import { getUnifiedRating, StationIdentity } from "../components/StationIdentity";

const DIM_LABELS = ["接口稳定", "开站资历", "价格透明", "社区口碑", "响应速度", "防暗涨", "分组干净"];

type QuickScene = "chat" | "code" | "free" | null;

function popularityLabel(rank: number | null): { text: string; hot: boolean } {
  if (rank == null || rank <= 0) return { text: "专精小站", hot: false };
  if (rank <= 50_000) return { text: "超热门大站", hot: true };
  if (rank <= 200_000) return { text: "热门大站", hot: true };
  if (rank <= 1_000_000) return { text: "常用人气站", hot: false };
  return { text: "成长中站点", hot: false };
}

export function MarketPage() {
  const { compare } = useAppStore();
  const [scene, setScene] = useState<QuickScene>("chat");
  const [model, setModel] = useState("deepseek-v4.1-flash");
  const [pmode, setPmode] = useState<"month" | "token">("month");
  const [sort, setSort] = useState("value");
  const [budget, setBudget] = useState("");
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [onlyClean, setOnlyClean] = useState(true);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [inspectRow, setInspectRow] = useState<MarketRow | null>(null);

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: ["market", model, sort, budget, onlyVerified, onlyFree, onlyClean, q.trim(), page],
    queryFn: () =>
      fetchMarket({
        model,
        sort,
        budget,
        onlyVerified,
        onlyFree,
        onlyClean,
        q: q.trim(),
        page,
        pageSize: 20,
      }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const resetPage = () => setPage(1);

  const applyChatScene = () => {
    const target =
      data?.flagships?.find((m) => m.family === "deepseek" || m.slug.includes("deepseek"))?.slug ||
      "deepseek-v4.1-flash";
    setScene("chat");
    setModel(target);
    setSort("value");
    setOnlyClean(true);
    setOnlyFree(false);
    setOnlyVerified(false);
    setBudget("");
    resetPage();
  };

  const applyCodeScene = () => {
    const target =
      data?.flagships?.find((m) => m.family === "claude" || m.slug.includes("claude"))?.slug ||
      "claude-sonnet-5-5";
    setScene("code");
    setModel(target);
    setSort("score");
    setOnlyClean(true);
    setOnlyFree(false);
    setOnlyVerified(false);
    setBudget("");
    resetPage();
  };

  const applyFreeScene = () => {
    setScene("free");
    setOnlyFree(true);
    setOnlyClean(false);
    setOnlyVerified(false);
    setSort("score");
    setBudget("");
    resetPage();
  };

  const cappedMedianSavings =
    data?.kpis.medianSavingsPct != null && data.kpis.medianMonthlyCny != null
      ? data.kpis.medianMonthlyCny === 0
        ? 100
        : Math.min(99, data.kpis.medianSavingsPct)
      : null;

  const inspectRating = inspectRow
    ? getUnifiedRating(inspectRow.score, inspectRow.verifLevel, inspectRow.grade)
    : null;

  return (
    <div className="space-y-5">
      <style>{`@keyframes rp-progress-slide{0%{transform:translateX(-100%)}100%{transform:translateX(350%)}}`}</style>

      {/* Calm Consumer-First Header + Unified Dual-View Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.35] text-slate-900 sm:text-[26px] dark:text-white">
            3 秒挑一家靠谱又省钱的 AI 中转站
          </h1>
          <p className="mt-1.5 text-[14px] leading-relaxed text-slate-500 dark:text-slate-400">
            按实际使用量付费，不用每月 ¥133 买会员，先免费试水再小额充值
            {data?.updatedAt ? ` · ${formatRelativeTime(data.updatedAt)}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200/90 bg-slate-100/80 p-1 text-[13px] dark:border-slate-800 dark:bg-slate-900">
            <Link
              href="/"
              className="inline-flex items-center whitespace-nowrap rounded-lg bg-white px-3.5 py-1.5 font-semibold text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
            >
              按模型选站
            </Link>
            <Link
              href="/stations"
              className="inline-flex items-center whitespace-nowrap rounded-lg px-3.5 py-1.5 font-medium text-slate-600 transition-colors hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
            >
              三旗舰横评
            </Link>
          </div>
          <Link
            href="/verify"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-[13px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <KeyRound className="h-3.5 w-3.5 text-slate-400" /> 测我的 Key
          </Link>
        </div>
      </div>

      {/* Beginner 3-Second Quick-Pick Scenario Selector (3-choose-1) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <button
          type="button"
          onClick={applyChatScene}
          className={`flex items-start gap-3 rounded-2xl border p-4 text-left transition-all ${
            scene === "chat"
              ? "border-blue-500 bg-blue-50/50 ring-2 ring-blue-500/15 dark:border-blue-500/80 dark:bg-blue-950/35"
              : "border-slate-200/85 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              scene === "chat"
                ? "bg-blue-600 text-white"
                : "bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400"
            }`}
          >
            <MessageCircle className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[14.5px] font-semibold text-slate-900 dark:text-white">日常聊天省钱</span>
              {scene === "chat" && (
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-900/70 dark:text-blue-300">
                  当前
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[12.5px] leading-snug text-slate-500 dark:text-slate-400">
              默认高性价比主力模型，自动隐藏低价噱头渠道
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={applyCodeScene}
          className={`flex items-start gap-3 rounded-2xl border p-4 text-left transition-all ${
            scene === "code"
              ? "border-indigo-500 bg-indigo-50/50 ring-2 ring-indigo-500/15 dark:border-indigo-500/80 dark:bg-indigo-950/35"
              : "border-slate-200/85 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              scene === "code"
                ? "bg-indigo-600 text-white"
                : "bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400"
            }`}
          >
            <Code2 className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[14.5px] font-semibold text-slate-900 dark:text-white">写代码专用 (Claude)</span>
              {scene === "code" && (
                <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-900/70 dark:text-indigo-300">
                  当前
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[12.5px] leading-snug text-slate-500 dark:text-slate-400">
              直达 Claude 主力模型，优先挑更稳、少断线的站
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={applyFreeScene}
          className={`flex items-start gap-3 rounded-2xl border p-4 text-left transition-all ${
            scene === "free"
              ? "border-emerald-500 bg-emerald-50/50 ring-2 ring-emerald-500/15 dark:border-emerald-500/80 dark:bg-emerald-950/35"
              : "border-slate-200/85 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              scene === "free"
                ? "bg-emerald-600 text-white"
                : "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400"
            }`}
          >
            <Gift className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[14.5px] font-semibold text-slate-900 dark:text-white">0 元免费先试</span>
              {scene === "free" && (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-900/70 dark:text-emerald-300">
                  当前
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[12.5px] leading-snug text-slate-500 dark:text-slate-400">
              先看送体验金或含免费模型的站，不花钱先试跑
            </p>
          </div>
        </button>
      </div>

      {/* 5 Calm Executive KPI Cards */}
      <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-5">
        <button
          type="button"
          onClick={() => {
            setSort(sort === "price" ? "value" : "price");
            setScene(null);
            resetPage();
          }}
          className={`rounded-2xl border p-4 text-left transition-all ${
            sort === "price"
              ? "border-blue-500 bg-blue-50/40 ring-2 ring-blue-500/15 dark:bg-blue-950/30"
              : "border-slate-200/80 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <div className="text-[13px] font-medium text-slate-500 dark:text-slate-400">全网中位月费</div>
          <div className="mt-1.5 text-[21px] font-semibold leading-tight text-rose-600 tnum dark:text-rose-400">
            {data?.kpis.medianMonthlyCny != null ? `月估 ${fmtMoney(data.kpis.medianMonthlyCny)}` : "—"}
          </div>
          <div className="mt-1 text-[12.5px] text-slate-500">
            {cappedMedianSavings != null && cappedMedianSavings > 0
              ? `比会员省 ${cappedMedianSavings}% · 按最便宜排`
              : "点击按最便宜排 ↓"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setSort(sort === "traffic" ? "value" : "traffic");
            setScene(null);
            resetPage();
          }}
          title={
            data?.kpis.topTrafficRank
              ? `当前模型访问人气第一：${data.kpis.topTrafficName}（全球热度 ${fmtRank(data.kpis.topTrafficRank)}）`
              : "按全网使用人气排序"
          }
          className={`rounded-2xl border p-4 text-left transition-all ${
            sort === "traffic"
              ? "border-blue-500 bg-blue-50/40 ring-2 ring-blue-500/15 dark:bg-blue-950/30"
              : "border-slate-200/80 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <div className="text-[13px] font-medium text-slate-500 dark:text-slate-400">最热门大站</div>
          <div className="mt-1.5 truncate text-[19px] font-semibold leading-tight text-blue-600 dark:text-blue-400">
            {data?.kpis.topTrafficName || "—"}
          </div>
          <div className="mt-1 truncate text-[12.5px] text-slate-500">
            {sort === "traffic" ? "已按人气从高到低 ✓" : "用的人最多 · 点击排序"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setOnlyVerified(!onlyVerified);
            setScene(null);
            resetPage();
          }}
          className={`rounded-2xl border p-4 text-left transition-all ${
            onlyVerified
              ? "border-emerald-500 bg-emerald-50/50 ring-2 ring-emerald-500/15 dark:bg-emerald-950/30"
              : "border-slate-200/80 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <div className="text-[13px] font-medium text-slate-500 dark:text-slate-400">人工实测通过</div>
          <div className="mt-1.5 text-[21px] font-semibold leading-tight text-emerald-600 tnum dark:text-emerald-400">
            {data ? `${data.kpis.verifiedCount} 家` : "—"}
          </div>
          <div className="mt-1 text-[12.5px] text-slate-500">{onlyVerified ? "已筛选只看实测 ✓" : "只看真对话测过 ▸"}</div>
        </button>

        <button
          type="button"
          onClick={() => {
            const next = !onlyFree;
            setOnlyFree(next);
            setScene(next ? "free" : null);
            resetPage();
          }}
          className={`rounded-2xl border p-4 text-left transition-all ${
            onlyFree
              ? "border-emerald-500 bg-emerald-50/40 ring-2 ring-emerald-500/15 dark:bg-emerald-950/30"
              : "border-slate-200/80 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <div className="text-[13px] font-medium text-slate-500 dark:text-slate-400">0 元免费试</div>
          <div className="mt-1.5 text-[21px] font-semibold leading-tight text-slate-900 tnum dark:text-white">
            {data ? `${data.kpis.freeCount} 家` : "—"}
          </div>
          <div className="mt-1 text-[12.5px] text-slate-500">{onlyFree ? "已筛选免费试 ✓" : "送体验金 / 免费模型 ▸"}</div>
        </button>

        <Link
          href="/trust?tab=flagged"
          className="col-span-2 sm:col-span-1 rounded-2xl border border-slate-200/80 bg-white p-4 text-left transition-all hover:border-rose-300 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center gap-1.5 text-[13px] font-medium text-slate-500 dark:text-slate-400">
            <ShieldAlert className="h-4 w-4 text-rose-500" /> 避坑预警隔离
          </div>
          <div className="mt-1.5 text-[21px] font-semibold leading-tight text-rose-600 tnum dark:text-rose-400">
            {data ? `${data.kpis.flaggedCount} 家已隔离` : "—"}
          </div>
          <div className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">查降智 / 失联黑名单 ↗</div>
        </Link>
      </div>

      {/* Model Switcher + Airy Filter Bar + Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-100 px-5 py-3 dark:border-slate-800">
          <span className="mr-1 shrink-0 text-[12.5px] font-medium text-slate-400">选模型</span>
          {(data?.flagships || []).map((m) => (
            <button
              key={m.slug}
              type="button"
              onClick={() => {
                setModel(m.slug);
                if (scene === "chat" && m.family !== "deepseek") setScene(null);
                if (scene === "code" && m.family !== "claude") setScene(null);
                resetPage();
              }}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                model === m.slug
                  ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
                  : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              <span>{m.displayName}</span>
              <span
                className={`text-[11.5px] tnum ${
                  model === m.slug ? "text-blue-500 dark:text-blue-400" : "text-slate-400"
                }`}
              >
                {m.stationCount}
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => appStore.setCmdOpen(true)}
            className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/90 bg-slate-50/70 px-2.5 py-1.5 text-[12.5px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:bg-white hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300"
          >
            <Sparkles className="h-3.5 w-3.5 text-slate-400" /> 搜全部模型
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/40 px-5 py-3 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[13px] font-medium text-slate-500 tnum dark:text-slate-400">
              {data ? `共 ${data.pagination.total.toLocaleString()} 家` : "加载中…"}
            </span>

            <div className="inline-flex rounded-lg bg-slate-100/90 p-0.5 text-[13px] dark:bg-slate-800/80">
              <button
                type="button"
                onClick={() => setPmode("month")}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 font-medium transition-all ${
                  pmode === "month"
                    ? "bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                按月估算
              </button>
              <button
                type="button"
                onClick={() => setPmode("token")}
                title="按实际 Token 消耗计费（1 百万 Token ≈ 60 万汉字）"
                className={`whitespace-nowrap rounded-md px-3 py-1.5 font-medium transition-all ${
                  pmode === "token"
                    ? "bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                按量单价
              </button>
            </div>

            <div className="inline-flex flex-wrap rounded-lg bg-slate-100/90 p-0.5 text-[13px] dark:bg-slate-800/80">
              {([
                ["score", "综合推荐"],
                ["value", "性价比"],
                ["price", "最便宜"],
                ["traffic", "热门大站"],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setSort(k);
                    setScene(null);
                    resetPage();
                  }}
                  className={`whitespace-nowrap rounded-md px-3 py-1.5 font-medium transition-all ${
                    sort === k
                      ? "bg-white text-blue-600 shadow-xs dark:bg-slate-700 dark:text-blue-300"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <select
              value={budget}
              onChange={(e) => {
                setBudget(e.target.value);
                resetPage();
              }}
              aria-label="按月预算筛选"
              className="rounded-lg border border-slate-200/90 bg-white px-3 py-2 text-[13px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="">不限预算</option>
              <option value="m10">≤ ¥10/月</option>
              <option value="m30">≤ ¥30/月</option>
              <option value="m60">≤ ¥60/月</option>
              <option value="d30">省 70% 以上</option>
              <option value="d50">省 50% 以上</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label
              title="自动过滤超低价逆向、限流或特惠噱头线路，只保留常规主力渠道，减少踩坑"
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-3 py-2 text-[13px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <input
                type="checkbox"
                checked={onlyClean}
                onChange={(e) => {
                  setOnlyClean(e.target.checked);
                  if (!e.target.checked && (scene === "chat" || scene === "code")) setScene(null);
                  resetPage();
                }}
                className="accent-blue-600"
              />
              隐藏低价噱头渠道
            </label>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  resetPage();
                }}
                placeholder="筛选站名或域名..."
                className="w-44 sm:w-48 rounded-lg border border-slate-200/90 bg-white py-2 pl-9 pr-3 text-[13px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>
        </div>

        {/* Flowing Blue Progress Bar (zero silent freeze on model/filter switch!) */}
        <div className="relative h-[3px] w-full overflow-hidden bg-transparent">
          {isFetching && (
            <div
              className="h-full w-1/3 rounded-full bg-gradient-to-r from-blue-400 via-blue-600 to-indigo-500"
              style={{ animation: "rp-progress-slide 1.1s cubic-bezier(0.4, 0, 0.2, 1) infinite" }}
            />
          )}
        </div>

        {/* Warm Plain-Chinese Tip Banner when Free Trial mode is active */}
        {onlyFree && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 bg-emerald-50/75 px-5 py-2.5 text-[13px] text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
            <div className="flex items-center gap-2">
              <Gift className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>以下站点通常注册送体验金或含免费模型，建议先 0 元试跑再决定是否充值</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setOnlyFree(false);
                if (scene === "free") setScene(null);
                resetPage();
              }}
              className="shrink-0 whitespace-nowrap text-xs font-medium text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-300"
            >
              查看全部站点
            </button>
          </div>
        )}

        {/* Instant Fetching Status Banner when switching model/filter */}
        {isFetching && !isLoading && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-center gap-2 border-b border-blue-100 bg-blue-50/85 px-4 py-2 text-[13px] font-medium text-blue-700 dark:border-blue-900/60 dark:bg-blue-950/60 dark:text-blue-300"
          >
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
            <span>正在加载该模型最新报价...</span>
          </div>
        )}

        {/* 5-Column Airy Canonical Table */}
        <div className="relative overflow-x-auto">
          {isFetching && !isLoading && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-start justify-center bg-white/45 pt-16 backdrop-blur-[1px] dark:bg-slate-950/45">
              <div className="inline-flex items-center gap-2.5 rounded-full border border-blue-200/90 bg-white px-4 py-2 text-[13px] font-medium text-blue-700 shadow-md dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
                正在加载该模型最新报价...
              </div>
            </div>
          )}

          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/40 text-[12.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                <th className="py-3.5 pl-5 pr-4">站点 / 推荐度</th>
                <th
                  className="px-4 py-3.5"
                  title={
                    pmode === "month"
                      ? "按每天约 50 轮日常对话估算月费，以及 ¥10 预计能用多久"
                      : "按实际 Token 消耗计费（1 百万 Token ≈ 60 万汉字）"
                  }
                >
                  {pmode === "month" ? "月估花费 / ¥10 约用" : "按量单价 / 比官网省"}
                </th>
                <th className="px-4 py-3.5">稳不稳 / 出字速度</th>
                <th className="hidden md:table-cell px-4 py-3.5">人气规模 / 模型数</th>
                <th className="py-3.5 pl-4 pr-5 text-right">试用与核验</th>
              </tr>
            </thead>
            <tbody
              className={`divide-y divide-slate-100 transition-opacity duration-150 dark:divide-slate-800/80 ${
                isFetching && !isLoading ? "opacity-50" : ""
              }`}
            >
              {isLoading && (
                <>
                  <tr>
                    <td colSpan={5} className="py-5 text-center text-[13px] font-medium text-blue-600 dark:text-blue-400">
                      <span className="inline-flex items-center gap-2">
                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
                        正在加载该模型最新报价...
                      </span>
                    </td>
                  </tr>
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <tr key={idx} className="animate-pulse">
                      <td className="py-4 pl-5 pr-4">
                        <div className="flex items-center gap-3.5">
                          <div className="h-10 w-10 rounded-xl bg-slate-100 dark:bg-slate-800" />
                          <div className="space-y-2">
                            <div className="h-4 w-36 rounded bg-slate-100 dark:bg-slate-800" />
                            <div className="h-3 w-28 rounded bg-slate-100 dark:bg-slate-800" />
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <div className="space-y-2">
                          <div className="h-4 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                          <div className="h-3 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <div className="space-y-2">
                          <div className="h-4 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                          <div className="h-3 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                        </div>
                      </td>
                      <td className="hidden md:table-cell px-4 py-4">
                        <div className="h-4 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                      </td>
                      <td className="py-4 pl-4 pr-5 text-right">
                        <div className="ml-auto h-8 w-40 rounded-lg bg-slate-100 dark:bg-slate-800" />
                      </td>
                    </tr>
                  ))}
                </>
              )}
              {isError && (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-sm text-rose-600">
                    加载失败：{error instanceof Error ? error.message : "未知错误"}
                  </td>
                </tr>
              )}
              {!isLoading && !isError && data?.rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-sm text-slate-400">
                    当前筛选条件下暂无站点，可放宽预算或取消勾选筛选。
                  </td>
                </tr>
              )}
              {data?.rows.map((row) => {
                const isCmp = compare.includes(row.domain);
                const pop = popularityLabel(row.trafficRank);
                const popTip = [
                  row.trafficRank ? `全球访问热度 ${fmtRank(row.trafficRank)}` : "未进入全球百万流量榜",
                  `域名资历：${fmtAgeShort(row.domainAgeDays)}`,
                  `支持 ${row.modelCount} 款模型`,
                ].join(" · ");

                return (
                  <tr
                    key={row.domain}
                    className="transition-colors hover:bg-slate-50/75 dark:hover:bg-slate-800/35"
                  >
                    <td className="py-4 pl-5 pr-4 max-w-[330px]">
                      <StationIdentity
                        domain={row.domain}
                        name={row.name}
                        grade={row.grade}
                        score={row.score}
                        verifLevel={row.verifLevel}
                        groupCount={row.groupCount}
                        hasCaveatGroups={row.hasCaveatGroups}
                        hasFree={row.hasFree}
                      />
                    </td>
                    <td className="px-4 py-4 whitespace-nowrap">
                      <PriceDisplay
                        mode={pmode}
                        monthlyCny={row.quote.monthlyCny}
                        inputCny={row.quote.inputCny}
                        outputCny={row.quote.outputCny}
                        savingsPct={row.quote.savingsPct}
                        groupName={row.quote.groupName}
                      />
                    </td>
                    <td className="px-4 py-4 whitespace-nowrap">
                      <StabilityMeter
                        uptime30d={row.uptime30d}
                        medianMs={row.medianMs}
                        hbStrip={row.hbStrip}
                        verifLevel={row.verifLevel}
                        verifTps={row.verifTps}
                        verifTtftMs={row.verifTtftMs}
                        onClick={() => setInspectRow(row)}
                      />
                    </td>
                    <td className="hidden md:table-cell px-4 py-4 whitespace-nowrap tnum" title={popTip}>
                      <div
                        className={`text-[13.5px] font-semibold ${
                          pop.hot ? "text-blue-600 dark:text-blue-400" : "text-slate-700 dark:text-slate-200"
                        }`}
                      >
                        {pop.text}
                      </div>
                      <div className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
                        {row.modelCount} 款模型
                        {row.reviewCount > 0 && row.reviewAvg != null ? ` · 口碑 ★${row.reviewAvg}` : ""}
                      </div>
                    </td>
                    <td className="py-4 pl-4 pr-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => appStore.openMiniBrowser(row.domain, row.name)}
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-blue-50 px-3 py-1.5 text-[13px] font-medium text-blue-700 transition-colors hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-900/60"
                          title="站内小窗打开登录并自动记录监控速度"
                        >
                          <ExternalLink className="h-3.5 w-3.5" /> 开窗
                        </button>
                        <button
                          type="button"
                          onClick={() => appStore.openKeyTester(row.domain, row.name)}
                          className="whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-[13px] font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          测 Key
                        </button>
                        <button
                          type="button"
                          onClick={() => appStore.toggleCompare(row.domain)}
                          className={`whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                            isCmp
                              ? "border-blue-600 bg-blue-600 text-white"
                              : "border-slate-200/90 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                          }`}
                        >
                          {isCmp ? (
                            <span className="inline-flex items-center gap-0.5">
                              <Check className="h-3.5 w-3.5" /> 已加
                            </span>
                          ) : (
                            "+ 对比"
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Clean Server-Side Pagination Footer */}
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            <span className="tnum">
              第 {data.pagination.page} / {data.pagination.totalPages} 页 · 共 {data.pagination.total.toLocaleString()} 家站点
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => Math.min(data.pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Progressive-Disclosure Stability & Score Popover Modal */}
      {inspectRow && inspectRating && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          onClick={() => setInspectRow(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold">{inspectRow.name} · 靠谱度拆解</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {inspectRating.tone === "warn"
                    ? `${inspectRating.label} · 稳健参考分 ${inspectRow.score.toFixed(1)} / 100`
                    : `推荐度 ★ ${inspectRating.stars.toFixed(1)} ${inspectRating.label} · 稳健参考分 ${inspectRow.score.toFixed(1)} / 100`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectRow(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="关闭弹窗"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-2.5">
              {DIM_LABELS.map((lbl, i) => {
                const v = inspectRow.dims[i] ?? 50;
                return (
                  <div key={lbl} className="flex items-center gap-3 text-xs tnum">
                    <span className="w-16 shrink-0 text-slate-600 dark:text-slate-300">{lbl}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full ${v >= 85 ? "bg-emerald-500" : v >= 60 ? "bg-blue-500" : "bg-amber-500"}`}
                        style={{ width: `${Math.max(4, Math.min(100, v))}%` }}
                      />
                    </div>
                    <span className="w-8 text-right font-bold">{v}</span>
                  </div>
                );
              })}
            </div>
            <div className="mt-5 flex items-center justify-end gap-2">
              <Link
                href={`/site/${encodeURIComponent(inspectRow.domain)}`}
                onClick={() => setInspectRow(null)}
                className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-700"
              >
                查看完整站点档案 →
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
