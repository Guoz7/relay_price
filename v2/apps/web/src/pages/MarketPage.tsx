import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Database,
  ExternalLink,
  Gift,
  GitBranch,
  KeyRound,
  MessageCircle,
  RotateCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { fmtAgeShort, fmtMoney, fmtRank, formatRelativeTime, type MarketRow } from "@relay/shared";
import { fetchMarket } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { PriceDisplay } from "../components/PriceDisplay";
import { PriceDisclosurePanel } from "../components/PriceDisclosurePanel";
import { StabilityMeter } from "../components/StabilityMeter";
import { getUnifiedRating, StationIdentity } from "../components/StationIdentity";

const DIM_LABELS = ["接口稳定", "开站资历", "价格透明", "社区口碑", "响应速度", "防暗涨", "分组干净"];

type QuickScene = "chat" | "code" | "free" | null;
type LaneOption = "standard" | "all" | "caveat" | "welfare";
type KindOption = "token" | "call" | "all";
type SortDir = "asc" | "desc";

const DEFAULT_SORT_DIR: Record<string, SortDir> = {
  score: "desc",
  value: "desc",
  price: "asc",
  input: "asc",
  output: "asc",
  cache: "asc",
  topup: "asc",
  speed: "asc",
  uptime: "desc",
  traffic: "asc",
  models: "desc",
};

const SORT_LABELS: Record<string, string> = {
  score: "综合推荐",
  value: "性价比",
  price: "月估价",
  input: "输入单价",
  output: "输出单价",
  cache: "缓存单价",
  topup: "充值折算",
  speed: "出字速度",
  uptime: "30天在线",
  traffic: "人气热度",
  models: "模型数量",
};

const LANE_LABELS: Record<LaneOption, string> = {
  standard: "常规主力组",
  all: "全部渠道(含特惠)",
  caveat: "仅低价特惠组",
  welfare: "仅免费福利组",
};

const KIND_LABELS: Record<KindOption, string> = {
  token: "按量 Token",
  call: "按次计费",
  all: "全部计费",
};

function useDebouncedValue<T>(value: T, delayMs = 220): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

function cleanNumParam(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return "";
  return trimmed;
}

function popularityLabel(rank: number | null): { text: string; hot: boolean } {
  if (rank == null || rank <= 0) return { text: "专精小站", hot: false };
  if (rank <= 50_000) return { text: "超热门大站", hot: true };
  if (rank <= 200_000) return { text: "热门大站", hot: true };
  if (rank <= 1_000_000) return { text: "常用人气站", hot: false };
  return { text: "成长中站点", hot: false };
}

function SortBtn({
  field,
  label,
  activeSort,
  activeDir,
  onSelect,
  title,
}: {
  field: string;
  label: string;
  activeSort: string;
  activeDir: SortDir;
  onSelect: (field: string) => void;
  title?: string;
}) {
  const isActive = activeSort === field;
  return (
    <button
      type="button"
      onClick={() => onSelect(field)}
      title={title || `按${label}${isActive ? (activeDir === "asc" ? "（当前升序，点击切降序）" : "（当前降序，点击切升序）") : "排序"}`}
      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[12px] font-medium transition-colors ${
        isActive
          ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
          : "text-slate-500 hover:bg-slate-200/60 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      }`}
    >
      <span>{label}</span>
      <span className={`text-[10.5px] leading-none ${isActive ? "text-blue-600 dark:text-blue-300" : "text-slate-300 dark:text-slate-600"}`}>
        {isActive ? (activeDir === "asc" ? "↑" : "↓") : "↕"}
      </span>
    </button>
  );
}

export function MarketPage() {
  const { compare } = useAppStore();
  const [scene, setScene] = useState<QuickScene>("chat");
  const [model, setModel] = useState("deepseek-v4.1-flash");
  const [pmode, setPmode] = useState<"month" | "token">("month");
  const [sort, setSort] = useState("value");
  const [dir, setDir] = useState<SortDir>("desc");
  const [budget, setBudget] = useState("");

  // Advanced price, channel & capability filters (default: standard lane, onlyClean = false -> 1,000+ real stations!)
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [lane, setLane] = useState<LaneOption>("standard");
  const [kind, setKind] = useState<KindOption>("token");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [maxInput, setMaxInput] = useState("");
  const [maxOutput, setMaxOutput] = useState("");
  const [maxCache, setMaxCache] = useState("");
  const [maxTopup, setMaxTopup] = useState("");
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [onlyClean, setOnlyClean] = useState(false);
  const [onlyCache, setOnlyCache] = useState(false);
  const [onlyClaudeCode, setOnlyClaudeCode] = useState(false);
  const [dedup, setDedup] = useState(true);

  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [inspectRow, setInspectRow] = useState<MarketRow | null>(null);
  const [expandedRow, setExpandedRow] = useState<{ domain: string; focus?: "overview" | "mirrors" } | null>(null);

  const dq = useDebouncedValue(q.trim(), 220);
  const dMinPrice = useDebouncedValue(cleanNumParam(minPrice), 260);
  const dMaxPrice = useDebouncedValue(cleanNumParam(maxPrice), 260);
  const dMaxInput = useDebouncedValue(cleanNumParam(maxInput), 260);
  const dMaxOutput = useDebouncedValue(cleanNumParam(maxOutput), 260);
  const dMaxCache = useDebouncedValue(cleanNumParam(maxCache), 260);
  const dMaxTopup = useDebouncedValue(cleanNumParam(maxTopup), 260);

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: [
      "market",
      model,
      sort,
      dir,
      budget,
      lane,
      kind,
      dMinPrice,
      dMaxPrice,
      dMaxInput,
      dMaxOutput,
      dMaxCache,
      dMaxTopup,
      onlyVerified,
      onlyFree,
      onlyClean,
      onlyCache,
      onlyClaudeCode,
      dedup,
      dq,
      page,
    ],
    queryFn: () =>
      fetchMarket({
        model,
        sort,
        dir,
        budget,
        lane,
        kind,
        minPrice: dMinPrice || undefined,
        maxPrice: dMaxPrice || undefined,
        maxInput: dMaxInput || undefined,
        maxOutput: dMaxOutput || undefined,
        maxCache: dMaxCache || undefined,
        maxTopup: dMaxTopup || undefined,
        onlyVerified,
        onlyFree,
        onlyClean,
        onlyCache,
        onlyClaudeCode,
        dedup,
        q: dq,
        page,
        pageSize: 20,
      }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const resetPage = () => {
    setPage(1);
    setExpandedRow(null);
  };

  const handleSort = (nextSort: string) => {
    if (sort === nextSort) {
      setDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSort(nextSort);
      setDir(DEFAULT_SORT_DIR[nextSort] ?? "desc");
    }
    setScene(null);
    resetPage();
  };

  const toggleExpand = (domain: string, focus: "overview" | "mirrors" = "overview") => {
    setExpandedRow((prev) => {
      if (prev && prev.domain === domain && (focus === "overview" || prev.focus === focus)) {
        return null;
      }
      return { domain, focus };
    });
  };

  const resetAllFilters = () => {
    setBudget("");
    setLane("standard");
    setKind("token");
    setMinPrice("");
    setMaxPrice("");
    setMaxInput("");
    setMaxOutput("");
    setMaxCache("");
    setMaxTopup("");
    setOnlyVerified(false);
    setOnlyFree(false);
    setOnlyClean(false);
    setOnlyCache(false);
    setOnlyClaudeCode(false);
    setDedup(true);
    setQ("");
    setScene(null);
    resetPage();
  };

  const applyChatScene = () => {
    const target =
      data?.flagships?.find((m) => m.family === "deepseek" || m.slug.includes("deepseek"))?.slug ||
      "deepseek-v4.1-flash";
    setScene("chat");
    setModel(target);
    setSort("value");
    setDir("desc");
    setLane("standard");
    setKind("token");
    setOnlyClean(false);
    setOnlyFree(false);
    setOnlyVerified(false);
    setOnlyCache(false);
    setOnlyClaudeCode(false);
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
    setDir("desc");
    setLane("standard");
    setKind("token");
    setOnlyClean(false);
    setOnlyFree(false);
    setOnlyVerified(false);
    setOnlyCache(false);
    setOnlyClaudeCode(false);
    setBudget("");
    resetPage();
  };

  const applyFreeScene = () => {
    setScene("free");
    setOnlyFree(true);
    setOnlyClean(false);
    setOnlyVerified(false);
    setLane("all");
    setKind("all");
    setSort("score");
    setDir("desc");
    setBudget("");
    resetPage();
  };

  const activeAdvancedChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; clear: () => void }> = [];
    if (minPrice.trim() || maxPrice.trim()) {
      const txt =
        minPrice.trim() && maxPrice.trim()
          ? `月估 ¥${minPrice.trim()}–¥${maxPrice.trim()}`
          : minPrice.trim()
            ? `月估 ≥ ¥${minPrice.trim()}`
            : `月估 ≤ ¥${maxPrice.trim()}`;
      chips.push({
        key: "monthly",
        label: txt,
        clear: () => {
          setMinPrice("");
          setMaxPrice("");
          resetPage();
        },
      });
    }
    if (maxInput.trim()) {
      chips.push({
        key: "maxInput",
        label: `输入 ≤ ¥${maxInput.trim()}`,
        clear: () => {
          setMaxInput("");
          resetPage();
        },
      });
    }
    if (maxOutput.trim()) {
      chips.push({
        key: "maxOutput",
        label: `输出 ≤ ¥${maxOutput.trim()}`,
        clear: () => {
          setMaxOutput("");
          resetPage();
        },
      });
    }
    if (maxCache.trim()) {
      chips.push({
        key: "maxCache",
        label: `缓存 ≤ ¥${maxCache.trim()}`,
        clear: () => {
          setMaxCache("");
          resetPage();
        },
      });
    }
    if (maxTopup.trim()) {
      chips.push({
        key: "maxTopup",
        label: `充值折算 ≤ ¥${maxTopup.trim()}=$1`,
        clear: () => {
          setMaxTopup("");
          resetPage();
        },
      });
    }
    if (lane !== "standard") {
      chips.push({
        key: "lane",
        label: LANE_LABELS[lane],
        clear: () => {
          setLane("standard");
          resetPage();
        },
      });
    }
    if (kind !== "token") {
      chips.push({
        key: "kind",
        label: KIND_LABELS[kind],
        clear: () => {
          setKind("token");
          resetPage();
        },
      });
    }
    if (onlyCache) {
      chips.push({
        key: "onlyCache",
        label: "仅标明缓存折扣",
        clear: () => {
          setOnlyCache(false);
          resetPage();
        },
      });
    }
    if (onlyClaudeCode) {
      chips.push({
        key: "onlyClaudeCode",
        label: "Claude Code 原生",
        clear: () => {
          setOnlyClaudeCode(false);
          resetPage();
        },
      });
    }
    if (onlyClean) {
      chips.push({
        key: "onlyClean",
        label: "仅纯常规站",
        clear: () => {
          setOnlyClean(false);
          resetPage();
        },
      });
    }
    if (!dedup) {
      chips.push({
        key: "dedup",
        label: "已展开全部镜像域",
        clear: () => {
          setDedup(true);
          resetPage();
        },
      });
    }
    return chips;
  }, [minPrice, maxPrice, maxInput, maxOutput, maxCache, maxTopup, lane, kind, onlyCache, onlyClaudeCode, onlyClean, dedup]);

  const activeAdvancedCount = activeAdvancedChips.length;

  const visibleFlagships = useMemo(() => {
    const top6 = (data?.flagships || []).slice(0, 6);
    if (data?.model && !top6.some((m) => m.slug === data.model.slug)) {
      return [...top6, data.model];
    }
    return top6;
  }, [data?.flagships, data?.model]);

  const cappedMedianSavings =
    data?.kpis.medianSavingsPct != null && data.kpis.medianMonthlyCny != null
      ? data.kpis.medianMonthlyCny === 0
        ? 100
        : Math.min(99, data.kpis.medianSavingsPct)
      : null;

  const inspectRating = inspectRow
    ? getUnifiedRating(inspectRow.score, inspectRow.verifLevel, inspectRow.grade)
    : null;

  const corpus = data?.corpus;
  const totalModelsCount = corpus?.totalModels ?? data?.families?.find((f) => f.id === "all")?.count ?? null;

  return (
    <div className="space-y-5">
      <style>{`@keyframes rp-progress-slide{0%{transform:translateX(-100%)}100%{transform:translateX(350%)}}`}</style>

      {/* Calm Consumer-First Header + Full-Corpus Scale Strip + Dual-View Switcher */}
      <div className="space-y-2.5">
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

        {/* Full-Corpus Live Scale Strip (22,320 stations / 4,351 priced / 13,605 models) */}
        {corpus && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-slate-200/75 bg-white/80 px-3.5 py-2 text-[12.5px] text-slate-600 shadow-2xs tnum dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300">
            <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
              <Database className="h-3.5 w-3.5" />
              <span className="font-medium">全库实时索引</span>
            </span>
            <Link
              href="/stations?tier=gateway"
              title="点击进入全库站点分层，查看含存活网关在内的全部收录站点"
              className="font-semibold text-slate-900 underline decoration-slate-300 decoration-dotted underline-offset-4 transition-colors hover:text-blue-600 hover:decoration-blue-400 dark:text-white dark:decoration-slate-600 dark:hover:text-blue-400"
            >
              {corpus.totalIndexed.toLocaleString()} 家站点
            </Link>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span>
              公开比价{" "}
              <Link
                href="/stations"
                className="font-semibold text-slate-900 underline decoration-slate-300 decoration-dotted underline-offset-4 transition-colors hover:text-blue-600 hover:decoration-blue-400 dark:text-white dark:decoration-slate-600 dark:hover:text-blue-400"
              >
                {corpus.pricedStations.toLocaleString()} 家
              </Link>
            </span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span>
              收录模型{" "}
              <Link
                href="/models"
                title="进入全模型比价大厅，浏览与检索全部模型实时报价"
                className="font-semibold text-blue-600 underline decoration-blue-300 decoration-dotted underline-offset-4 transition-colors hover:text-blue-700 dark:text-blue-400 dark:decoration-blue-700"
              >
                {corpus.totalModels.toLocaleString()} 款
              </Link>
            </span>
            {corpus.verifiedStations > 0 && (
              <>
                <span className="hidden sm:inline text-slate-300 dark:text-slate-700">·</span>
                <Link
                  href="/stations?tier=verified"
                  className="hidden sm:inline text-slate-500 transition-colors hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400"
                >
                  人工实测 <b className="font-semibold text-emerald-700 dark:text-emerald-400">{corpus.verifiedStations}</b> 家
                </Link>
              </>
            )}
          </div>
        )}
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
              默认高性价比主力模型，只展示常规主力渠道报价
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
            if (sort === "price") {
              setSort("value");
              setDir("desc");
            } else {
              setSort("price");
              setDir("asc");
            }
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
            if (sort === "traffic") {
              setSort("value");
              setDir("desc");
            } else {
              setSort("traffic");
              setDir("asc");
            }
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
          href="/stations?tier=flagged"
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

      {/* Model Switcher + Airy Filter Bar + Expandable Advanced Price Filters + Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        {/* Top Model Bar: 6 Popular Flagships + Prominent All-Models Link + ⌘K Search */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-100 px-5 py-3 dark:border-slate-800">
          <span className="mr-1 shrink-0 text-[12.5px] font-medium text-slate-400">选模型</span>
          {visibleFlagships.map((m) => (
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

          <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
            <Link
              href="/models"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-blue-50 px-3 py-1.5 text-[12.5px] font-semibold text-blue-700 ring-1 ring-blue-200/80 transition-colors hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800 dark:hover:bg-blue-900/60"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>
                全部 {totalModelsCount ? totalModelsCount.toLocaleString() : "13,605"} 款模型 ▸
              </span>
            </Link>
            <button
              type="button"
              onClick={() => appStore.setCmdOpen(true)}
              title="快捷键 ⌘K / Ctrl+K 全局快搜任意模型或站点"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/90 bg-slate-50/80 px-2.5 py-1.5 text-[12px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:bg-white hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300"
            >
              <Search className="h-3.5 w-3.5 text-slate-400" />
              <kbd className="font-mono text-[11px] text-slate-500 dark:text-slate-400">⌘K</kbd>
            </button>
          </div>
        </div>

        {/* Clean Primary Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/40 px-5 py-3 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[13px] font-medium text-slate-600 tnum dark:text-slate-300">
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
                  onClick={() => handleSort(k)}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1.5 font-medium transition-all ${
                    sort === k
                      ? "bg-white text-blue-600 shadow-xs dark:bg-slate-700 dark:text-blue-300"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                  }`}
                >
                  {lbl}
                  {sort === k ? (dir === "asc" ? " ↑" : " ↓") : ""}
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
              className="rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-[13px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="">不限预算</option>
              <option value="m10">≤ ¥10/月</option>
              <option value="m30">≤ ¥30/月</option>
              <option value="m60">≤ ¥60/月</option>
              <option value="d30">省 70% 以上</option>
              <option value="d50">省 50% 以上</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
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
                className="w-40 sm:w-44 rounded-lg border border-slate-200/90 bg-white py-1.5 pl-9 pr-3 text-[13px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors ${
                showAdvanced || activeAdvancedCount > 0
                  ? "border-blue-300 bg-blue-50/80 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>高级价格筛选</span>
              {activeAdvancedCount > 0 && (
                <span className="inline-flex h-4.5 min-w-[18px] items-center justify-center rounded-full bg-blue-600 px-1 text-[11px] font-semibold text-white tnum">
                  {activeAdvancedCount}
                </span>
              )}
              {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {/* Active Filter Summary Strip when Advanced Panel is collapsed */}
        {!showAdvanced && (activeAdvancedChips.length > 0 || !["score", "value", "price", "traffic"].includes(sort)) && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 bg-blue-50/35 px-5 py-2 text-[12px] dark:border-slate-800 dark:bg-blue-950/20">
            {!["score", "value", "price", "traffic"].includes(sort) && (
              <span className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 font-medium text-blue-700 ring-1 ring-blue-200/80 dark:bg-slate-900 dark:text-blue-300 dark:ring-blue-800">
                当前排序：{SORT_LABELS[sort] || sort} {dir === "asc" ? "↑" : "↓"}
              </span>
            )}
            {activeAdvancedChips.map((chip) => (
              <span
                key={chip.key}
                className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 font-medium text-slate-700 ring-1 ring-slate-200/90 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"
              >
                {chip.label}
                <button
                  type="button"
                  onClick={chip.clear}
                  className="text-slate-400 hover:text-rose-600"
                  aria-label={`清除${chip.label}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            {activeAdvancedChips.length > 0 && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="ml-1 inline-flex items-center gap-1 text-[12px] font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                <RotateCcw className="h-3 w-3" /> 重置筛选
              </button>
            )}
          </div>
        )}

        {/* Expandable Advanced Price, Channel & Capability Filter Drawer */}
        {showAdvanced && (
          <div className="space-y-4 border-b border-slate-200/80 bg-slate-50/75 px-5 py-4 text-[12.5px] dark:border-slate-800 dark:bg-slate-950/60">
            {/* Section 1: Price Ceilings & Topup Ratio */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">价格区间与充值折算</span>
                <span className="text-[11.5px] text-slate-400">输入单价/输出单价/缓存单价单位均为人民币每百万 Token</span>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5 tnum">
                <div className="rounded-xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-medium text-slate-500">月估范围（¥/月）</div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={minPrice}
                      onChange={(e) => {
                        setMinPrice(e.target.value);
                        resetPage();
                      }}
                      placeholder="最低"
                      className="w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                    <span className="text-slate-400">–</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={maxPrice}
                      onChange={(e) => {
                        setMaxPrice(e.target.value);
                        resetPage();
                      }}
                      placeholder="最高"
                      className="w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                  <label htmlFor="flt-max-input" className="block text-[11px] font-medium text-slate-500">
                    输入单价上限（≤¥/百万）
                  </label>
                  <input
                    id="flt-max-input"
                    type="number"
                    min="0"
                    step="any"
                    value={maxInput}
                    onChange={(e) => {
                      setMaxInput(e.target.value);
                      resetPage();
                    }}
                    placeholder="如 15"
                    className="mt-1 w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="rounded-xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                  <label htmlFor="flt-max-output" className="block text-[11px] font-medium text-slate-500">
                    输出单价上限（≤¥/百万）
                  </label>
                  <input
                    id="flt-max-output"
                    type="number"
                    min="0"
                    step="any"
                    value={maxOutput}
                    onChange={(e) => {
                      setMaxOutput(e.target.value);
                      resetPage();
                    }}
                    placeholder="如 60"
                    className="mt-1 w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="rounded-xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                  <label htmlFor="flt-max-cache" className="block text-[11px] font-medium text-slate-500">
                    缓存单价上限（≤¥/百万）
                  </label>
                  <input
                    id="flt-max-cache"
                    type="number"
                    min="0"
                    step="any"
                    value={maxCache}
                    onChange={(e) => {
                      setMaxCache(e.target.value);
                      resetPage();
                    }}
                    placeholder="如 2"
                    className="mt-1 w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="rounded-xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                    <span>充值折算上限（¥=$1）</span>
                    {maxTopup && (
                      <button
                        type="button"
                        onClick={() => {
                          setMaxTopup("");
                          resetPage();
                        }}
                        className="text-blue-600 hover:underline"
                      >
                        不限
                      </button>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-1">
                    {(["1", "2", "5"] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => {
                          setMaxTopup(maxTopup === v ? "" : v);
                          resetPage();
                        }}
                        className={`shrink-0 rounded px-1.5 py-1 text-[11px] font-medium transition-colors ${
                          maxTopup === v
                            ? "bg-blue-600 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        ≤¥{v}
                      </button>
                    ))}
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      value={maxTopup}
                      onChange={(e) => {
                        setMaxTopup(e.target.value);
                        resetPage();
                      }}
                      placeholder="自定义"
                      className="min-w-0 flex-1 rounded border border-slate-200 bg-slate-50/60 px-1.5 py-1 text-[11.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Section 2: Channel Lane & Billing Kind */}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">渠道分层</span>
                <div className="inline-flex flex-wrap rounded-lg border border-slate-200/80 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                  {(
                    [
                      ["standard", "常规主力组"],
                      ["all", "全部渠道(含特惠)"],
                      ["caveat", "仅低价特惠组"],
                      ["welfare", "仅免费福利组"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setLane(val);
                        setScene(null);
                        resetPage();
                      }}
                      className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                        lane === val
                          ? "bg-blue-600 text-white"
                          : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">计费模式</span>
                <div className="inline-flex rounded-lg border border-slate-200/80 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                  {(
                    [
                      ["token", "按量 Token"],
                      ["call", "按次计费"],
                      ["all", "全部"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setKind(val);
                        setScene(null);
                        resetPage();
                      }}
                      className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                        kind === val
                          ? "bg-blue-600 text-white"
                          : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">快捷排序</span>
                <select
                  value={sort}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSort(next);
                    setDir(DEFAULT_SORT_DIR[next] ?? "desc");
                    setScene(null);
                    resetPage();
                  }}
                  aria-label="全维度排序方式"
                  className="rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  {Object.entries(SORT_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      按{lbl}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setDir((d) => (d === "asc" ? "desc" : "asc"));
                    resetPage();
                  }}
                  className="rounded-lg border border-slate-200/90 bg-white px-2 py-1 text-[12px] font-medium text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  {dir === "asc" ? "升序 ↑" : "降序 ↓"}
                </button>
              </div>
            </div>

            {/* Section 3: Capabilities, Dedup & Reset */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/70 pt-3 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={onlyCache}
                    onChange={(e) => {
                      setOnlyCache(e.target.checked);
                      resetPage();
                    }}
                    className="accent-blue-600"
                  />
                  仅标明缓存折扣
                </label>

                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={onlyClaudeCode}
                    onChange={(e) => {
                      setOnlyClaudeCode(e.target.checked);
                      resetPage();
                    }}
                    className="accent-blue-600"
                  />
                  支持 Claude Code 原生
                </label>

                <label
                  title="排除同时提供低价特惠/逆向分组的站点，只保留全站纯常规渠道站"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <input
                    type="checkbox"
                    checked={onlyClean}
                    onChange={(e) => {
                      setOnlyClean(e.target.checked);
                      resetPage();
                    }}
                    className="accent-blue-600"
                  />
                  仅纯常规站(无低价组)
                </label>

                <label
                  title="默认折叠同品牌多域名镜像以避免刷屏；取消勾选可展开显示全部域名"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <input
                    type="checkbox"
                    checked={dedup}
                    onChange={(e) => {
                      setDedup(e.target.checked);
                      resetPage();
                    }}
                    className="accent-blue-600"
                  />
                  折叠同源镜像
                  <span className="text-[11px] font-normal text-slate-400">(关=展全部域)</span>
                </label>
              </div>

              <button
                type="button"
                onClick={resetAllFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-600 hover:border-rose-300 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                <RotateCcw className="h-3.5 w-3.5" /> 重置筛选
              </button>
            </div>
          </div>
        )}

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
                if (scene === "free") {
                  setScene(null);
                  setLane("standard");
                  setKind("token");
                }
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

        {/* 5-Column Airy Canonical Table with Clickable Multi-Dimension Sorting & Inline Disclosure */}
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
              <tr className="border-b border-slate-200/80 bg-slate-50/50 text-[12px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                <th className="py-3 pl-5 pr-4">
                  <div className="flex items-center gap-1.5">
                    <span>站点</span>
                    <span className="text-slate-300 dark:text-slate-700">/</span>
                    <SortBtn field="score" label="稳健度" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                  </div>
                </th>
                <th className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-1">
                    <SortBtn field="price" label="月估价" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                    <SortBtn field="input" label="输入价" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                    <SortBtn field="output" label="输出价" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                    <SortBtn field="cache" label="缓存价" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                  </div>
                </th>
                <th className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-1">
                    <SortBtn field="uptime" label="稳不稳" activeSort={sort} activeDir={dir} onSelect={handleSort} title="按近 30 天在线率排序" />
                    <SortBtn field="speed" label="出字速度" activeSort={sort} activeDir={dir} onSelect={handleSort} title="按首字/接口响应延迟排序（越低越快）" />
                  </div>
                </th>
                <th className="hidden md:table-cell px-4 py-3">
                  <div className="flex flex-wrap items-center gap-1">
                    <SortBtn field="traffic" label="人气" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                    <SortBtn field="models" label="模型数" activeSort={sort} activeDir={dir} onSelect={handleSort} />
                  </div>
                </th>
                <th className="py-3 pl-4 pr-5 text-right">试用与核验</th>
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
                    <div>当前筛选条件下暂无站点，可放宽价格上限或重置高级筛选。</div>
                    {activeAdvancedCount > 0 && (
                      <button
                        type="button"
                        onClick={resetAllFilters}
                        className="mt-2.5 inline-flex items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> 一键重置筛选
                      </button>
                    )}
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
                const isExpanded = expandedRow?.domain === row.domain;
                const mirrorCount = row.mirrorCount ?? 1;

                return (
                  <Fragment key={row.domain}>
                    <tr
                      className={`transition-colors ${
                        isExpanded
                          ? "bg-blue-50/35 dark:bg-blue-950/20"
                          : "hover:bg-slate-50/75 dark:hover:bg-slate-800/35"
                      }`}
                    >
                      <td className="py-4 pl-5 pr-4 max-w-[340px]">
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
                        {mirrorCount > 1 && (
                          <div className="mt-1.5 pl-[54px]">
                            <button
                              type="button"
                              onClick={() => toggleExpand(row.domain, "mirrors")}
                              title={
                                row.mirrorDomains && row.mirrorDomains.length > 0
                                  ? `同源镜像域：${row.mirrorDomains.join("、")}（点击就地展开全部镜像对比）`
                                  : `共收录 ${mirrorCount} 个同源域名，点击就地展开`
                              }
                              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                                isExpanded && expandedRow?.focus === "mirrors"
                                  ? "bg-indigo-600 text-white"
                                  : "bg-indigo-50/90 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
                              }`}
                            >
                              <GitBranch className="h-3 w-3" />
                              <span>含 {mirrorCount} 个同源域 {isExpanded ? "▴" : "▾"}</span>
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-4 whitespace-nowrap align-top">
                        <PriceDisplay
                          mode={pmode}
                          monthlyCny={row.quote.monthlyCny}
                          inputCny={row.quote.inputCny}
                          outputCny={row.quote.outputCny}
                          savingsPct={row.quote.savingsPct}
                          groupName={row.quote.groupName}
                          topupPrice={row.topupPrice}
                          cacheCny={row.quote.cacheCny}
                          kind={row.quote.kind}
                          callCny={row.quote.callCny}
                          groupCount={row.groupCount}
                          expanded={isExpanded}
                          onToggleDetail={() => toggleExpand(row.domain, "overview")}
                        />
                      </td>
                      <td className="px-4 py-4 whitespace-nowrap align-top">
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
                      <td className="hidden md:table-cell px-4 py-4 whitespace-nowrap align-top tnum" title={popTip}>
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
                      <td className="py-4 pl-4 pr-5 text-right whitespace-nowrap align-top">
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
                    {isExpanded && (
                      <tr className="bg-slate-50/75 dark:bg-slate-900/60">
                        <td colSpan={5} className="p-0">
                          <PriceDisclosurePanel
                            domain={row.domain}
                            stationName={row.name}
                            modelSlug={data.model.slug}
                            modelDisplayName={data.model.displayName}
                            activeGroupName={row.quote.groupName}
                            highlightMirrors={expandedRow?.focus === "mirrors"}
                            onClose={() => setExpandedRow(null)}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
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
                onClick={() => {
                  setPage((p) => Math.max(1, p - 1));
                  setExpandedRow(null);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => {
                  setPage((p) => Math.min(data.pagination.totalPages, p + 1));
                  setExpandedRow(null);
                }}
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
