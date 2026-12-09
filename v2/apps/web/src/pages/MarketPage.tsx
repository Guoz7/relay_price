import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Copy,
  Database,
  ExternalLink,
  Gift,
  GitBranch,
  LayoutGrid,
  List,
  MessageCircle,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import {
  fmtAgeShort,
  fmtMoney,
  fmtRank,
  fmtTenBudget,
  formatRelativeTime,
  type MarketRow,
} from "@relay/shared";
import { ApiError, fetchMarket, fetchPublicAds, type AdSlotItem } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { AuthGateWall } from "../components/AuthGateWall";
import { PriceShieldBanner } from "../components/PriceShieldBanner";
import { getAdAccentTheme, HomeShowcaseDeck, normalizeAdHref } from "../components/HomeShowcaseDeck";
import { PriceDisplay } from "../components/PriceDisplay";
import { PriceDisclosurePanel } from "../components/PriceDisclosurePanel";
import { StabilityMeter } from "../components/StabilityMeter";
import { getUnifiedRating, StationIdentity } from "../components/StationIdentity";

const DIM_LABELS = ["接口稳定", "开站资历", "价格透明", "社区口碑", "响应速度", "防暗涨", "分组干净"];

type QuickScene = "chat" | "code" | "free" | null;
type LaneOption = "standard" | "all" | "caveat" | "welfare";
type KindOption = "token" | "call" | "all";
type SortDir = "asc" | "desc";
type DensityMode = "compact" | "comfortable";
type ViewMode = "table" | "cards";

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
      title={
        title ||
        `按${label}${isActive ? (activeDir === "asc" ? "（当前升序，点击切降序）" : "（当前降序，点击切升序）") : "排序"}`
      }
      className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11.5px] font-medium transition-colors ${
        isActive
          ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
          : "text-slate-500 hover:bg-slate-200/60 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      }`}
    >
      <span>{label}</span>
      <span
        className={`text-[10px] leading-none ${
          isActive ? "text-blue-600 dark:text-blue-300" : "text-slate-300 dark:text-slate-600"
        }`}
      >
        {isActive ? (activeDir === "asc" ? "↑" : "↓") : "↕"}
      </span>
    </button>
  );
}

function InlineSponsorBanner({ slot }: { slot: AdSlotItem }) {
  const [copied, setCopied] = useState(false);
  const theme = getAdAccentTheme(slot.accent);
  const { href, external } = normalizeAdHref(slot.targetUrl);

  const handleCopy = async () => {
    if (!slot.promoCode) return;
    try {
      await navigator.clipboard.writeText(slot.promoCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const ctaCls = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${theme.cta}`;

  return (
    <div
      className={`relative flex flex-wrap items-center justify-between gap-2.5 overflow-hidden rounded-lg border px-3.5 py-2 pl-4 ${theme.inlineWrap}`}
    >
      <span className={`absolute inset-y-0 left-0 w-[3px] ${theme.ribbon}`} aria-hidden="true" />
      <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
        <span
          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-[2px] text-[10.5px] font-semibold leading-none ${theme.badge}`}
        >
          {slot.badge || "赞助"}
        </span>
        <span className="truncate text-[13px] font-semibold text-slate-900 dark:text-white">
          {slot.title}
        </span>
        {slot.subtitle && (
          <span className="hidden md:inline truncate text-[12px] text-slate-500 dark:text-slate-400">
            {slot.subtitle}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {slot.promoCode && (
          <button
            type="button"
            onClick={handleCopy}
            title={`点击复制优惠码：${slot.promoCode}`}
            className="inline-flex items-center gap-1 rounded border border-dashed border-slate-300 bg-white/90 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-600" />
                <span className="text-emerald-700 dark:text-emerald-300">已复制</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3 text-slate-400" />
                <span>{slot.promoCode}</span>
              </>
            )}
          </button>
        )}

        {external ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className={ctaCls}>
            <span>{slot.ctaLabel || "立即直达"}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        ) : (
          <Link href={href} className={ctaCls}>
            <span>{slot.ctaLabel || "立即直达"}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
    </div>
  );
}

function PaginationLimitCard({ onResetPage }: { onResetPage: () => void }) {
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

export function MarketPage() {
  const { compare, authToken, siteTokenMap, unfilteredMode } = useAppStore();
  const [scene, setScene] = useState<QuickScene>("chat");
  const [model, setModel] = useState("deepseek-v4.1-flash");
  const [pmode, setPmode] = useState<"month" | "token">("month");
  const [sort, setSort] = useState("value");
  const [dir, setDir] = useState<SortDir>("desc");
  const [budget, setBudget] = useState("");

  // High-density defaults: compact table view
  const [density, setDensity] = useState<DensityMode>("compact");
  const [viewMode, setViewMode] = useState<ViewMode>("table");

  // Advanced price, channel & capability filters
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
      Boolean(authToken),
      unfilteredMode,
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
    retry: (count, err) =>
      !(
        err instanceof ApiError &&
        (err.status === 401 || err.status === 403 || err.status === 429 || err.code === "pagination_limit" || err.code === "auth_required")
      ) && count < 2,
  });

  const isPaginationLimit = isError && error instanceof ApiError && error.code === "pagination_limit";
  const isAuthRequired =
    isError && error instanceof ApiError && (error.status === 401 || error.code === "auth_required");
  const isAnonPreview = Boolean(data?.authGate?.required) || !authToken;

  const requireAuth = (reason: string): boolean => {
    if (authToken) return true;
    appStore.openAuthGate(reason, "register");
    return false;
  };

  const isRowInCompare = (row: MarketRow) => {
    const siteId = row.siteToken || row.domain;
    const mapped = siteTokenMap[siteId];
    return (
      compare.includes(siteId) ||
      compare.includes(row.domain) ||
      Boolean(mapped && compare.includes(mapped))
    );
  };

  const toggleRowCompare = (row: MarketRow) => {
    const siteId = row.siteToken || row.domain;
    if (!compare.includes(siteId) && compare.includes(row.domain)) {
      appStore.toggleCompare(row.domain);
    } else {
      appStore.toggleCompare(siteId);
    }
  };

  // Shared cache with HomeShowcaseDeck (single deduplicated network call)
  const adsQuery = useQuery({
    queryKey: ["public-ads"],
    queryFn: () => fetchPublicAds(),
    staleTime: 120_000,
    retry: 1,
  });

  const inlineSponsor = useMemo(() => {
    const slots = adsQuery.data?.slots ?? [];
    return (
      slots
        .filter((s) => s.isActive && s.placement === "inline_feed")
        .sort((a, b) => a.priority - b.priority || a.id - b.id)[0] ?? null
    );
  }, [adsQuery.data?.slots]);

  const resetPage = () => {
    setPage(1);
    setExpandedRow(null);
  };

  const handleSort = (nextSort: string) => {
    if (!requireAuth("登录后即可按性价比、月估价、输入/输出单价、缓存价与速度自由排序")) return;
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
    if (!requireAuth("登录后即可展开完整多分组计费公式、镜像站与用量测算")) return;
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
    if (!requireAuth("登录后即可切换 Claude 写代码专场及全部 17,754 款模型比价")) return;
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
    if (!requireAuth("登录后即可筛选 0 元免费试用站点与免费福利组")) return;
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
    if (onlyVerified) {
      chips.push({
        key: "onlyVerified",
        label: "仅人工实测站",
        clear: () => {
          setOnlyVerified(false);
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
  }, [
    minPrice,
    maxPrice,
    maxInput,
    maxOutput,
    maxCache,
    maxTopup,
    lane,
    kind,
    onlyVerified,
    onlyCache,
    onlyClaudeCode,
    onlyClean,
    dedup,
  ]);

  const activeAdvancedCount = activeAdvancedChips.length;

  const visibleFlagships = useMemo(() => {
    const top6 = (data?.flagships || []).slice(0, 6);
    if (data?.model && !top6.some((m) => m.slug === data.model.slug)) {
      return [...top6, data.model];
    }
    return top6;
  }, [data?.flagships, data?.model]);

  const inspectRating = inspectRow
    ? getUnifiedRating(inspectRow.score, inspectRow.verifLevel, inspectRow.grade)
    : null;

  const corpus = data?.corpus;
  const totalModelsCount = corpus?.totalModels ?? data?.families?.find((f) => f.id === "all")?.count ?? null;
  const isCompact = density === "compact";
  const pageSize = data?.pagination.pageSize ?? 20;
  const pageOffset = ((data?.pagination.page ?? page) - 1) * pageSize;

  return (
    <div className="space-y-3">
      <style>{`@keyframes rp-progress-slide{0%{transform:translateX(-100%)}100%{transform:translateX(350%)}}`}</style>

      {/* Ultra-Compact Top Command Bar (~48-54px) */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
          <h1 className="text-[20px] sm:text-[22px] font-semibold leading-tight text-slate-900 dark:text-white whitespace-nowrap">
            AI 中转站实时比价
          </h1>

          {corpus ? (
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-tight text-slate-500 tnum dark:text-slate-400">
              <Database className="h-3 w-3 shrink-0 text-emerald-500" />
              <Link
                href="/stations?tier=gateway"
                title="查看含存活网关在内的全库收录站点"
                className="font-semibold text-slate-700 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400"
              >
                {corpus.totalIndexed.toLocaleString()} 收录
              </Link>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <Link
                href="/stations"
                title="进入公开比价全站排行榜"
                className="font-semibold text-slate-700 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400"
              >
                {corpus.pricedStations.toLocaleString()} 比价
              </Link>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <Link
                href="/models"
                title="进入全模型比价大厅"
                className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                {corpus.totalModels.toLocaleString()} 模型
              </Link>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <Link
                href="/stations?tier=verified"
                title="查看通过真实对话人工实测的站点"
                className="font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
              >
                {corpus.verifiedStations} 实测
              </Link>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <Link
                href="/trust?tab=flagged"
                title="查看因异常/疑似降智/失联已隔离的风险站点"
                className="inline-flex items-center gap-0.5 font-semibold text-rose-600 hover:underline dark:text-rose-400"
              >
                <ShieldAlert className="h-3 w-3" />
                <span>{corpus.flaggedStations} 隔离</span>
              </Link>
              {data?.updatedAt && (
                <span className="hidden xl:inline text-slate-400 dark:text-slate-500">
                  · {formatRelativeTime(data.updatedAt)}
                </span>
              )}
            </div>
          ) : (
            <span className="text-[12px] text-slate-400">
              按实付单价与 30 天在线率实时比价
              {data?.updatedAt ? ` · ${formatRelativeTime(data.updatedAt)}` : ""}
            </span>
          )}
        </div>

        {/* Right: 3 Compact Scenario Pills + Dual-View Switcher */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={applyChatScene}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                scene === "chat"
                  ? "border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/80 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <MessageCircle className="h-3 w-3 shrink-0" />
              <span>日常聊天</span>
            </button>

            <button
              type="button"
              onClick={applyCodeScene}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                scene === "code"
                  ? "border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-500/80 dark:bg-indigo-950/60 dark:text-indigo-300"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <Code2 className="h-3 w-3 shrink-0" />
              <span>写代码 Claude</span>
            </button>

            <button
              type="button"
              onClick={applyFreeScene}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                scene === "free"
                  ? "border-emerald-500 bg-emerald-50 text-emerald-700 dark:border-emerald-500/80 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <Gift className="h-3 w-3 shrink-0" />
              <span>0 元免费试</span>
            </button>

            <button
              type="button"
              onClick={() => appStore.openConfigGenerator()}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-blue-200 bg-blue-50/75 px-2.5 py-1 text-[12px] font-semibold text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
              title="一键生成 Claude Code / Codex / Cursor / Cherry Studio 配置"
            >
              <Zap className="h-3 w-3 shrink-0" />
              <span>一键配客户端</span>
            </button>
          </div>

          <div className="inline-flex rounded-lg border border-slate-200/90 bg-slate-100/85 p-0.5 text-[12px] dark:border-slate-800 dark:bg-slate-900">
            <Link
              href="/"
              className="inline-flex items-center whitespace-nowrap rounded-md bg-white px-2.5 py-1 font-semibold text-blue-600 shadow-2xs dark:bg-slate-800 dark:text-blue-400"
            >
              按模型选站
            </Link>
            <Link
              href="/stations"
              className="inline-flex items-center whitespace-nowrap rounded-md px-2.5 py-1 font-medium text-slate-600 transition-colors hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
            >
              三旗舰横评
            </Link>
          </div>
        </div>
      </div>

      {/* Commercial Spotlight Ads + Live Price Drops + Rolling Multi-Station Marquee */}
      <HomeShowcaseDeck
        marqueeStations={data?.marqueeStations}
        fallbackRows={data?.rows}
        recentDeals={data?.recentDeals}
        modelDisplayName={data?.model.displayName || model}
        isLoading={isLoading}
      />

      {/* High-Density Comparison Table / Card Grid Container */}
      <div className="overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        {/* Toolbar Row 1: 6 Flagships + All Models + ⌘K */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-100 px-3.5 py-2 dark:border-slate-800">
          <span className="mr-0.5 shrink-0 text-[12px] font-medium text-slate-400">选模型</span>
          {visibleFlagships.map((m) => (
            <button
              key={m.slug}
              type="button"
              onClick={() => {
                if (m.slug !== model && !requireAuth(`登录后即可切换 ${m.displayName} 及全部 17,754 款模型实时比价`)) {
                  return;
                }
                setModel(m.slug);
                if (scene === "chat" && m.family !== "deepseek") setScene(null);
                if (scene === "code" && m.family !== "claude") setScene(null);
                resetPage();
              }}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-[12.5px] font-medium transition-colors ${
                model === m.slug
                  ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
                  : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              <span>{m.displayName}</span>
              <span
                className={`text-[11px] tnum ${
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
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-blue-50 px-2.5 py-1 text-[12px] font-semibold text-blue-700 ring-1 ring-blue-200/80 transition-colors hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800 dark:hover:bg-blue-900/60"
            >
              <Sparkles className="h-3 w-3" />
              <span>
                全部 {totalModelsCount ? totalModelsCount.toLocaleString() : "13,605"} 模型 ▸
              </span>
            </Link>
            <button
              type="button"
              onClick={() => appStore.setCmdOpen(true)}
              title="快捷键 ⌘K / Ctrl+K 全局快搜任意模型或站点"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200/90 bg-slate-50/80 px-2 py-1 text-[11.5px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:bg-white hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300"
            >
              <Search className="h-3 w-3 text-slate-400" />
              <kbd className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">⌘K</kbd>
            </button>
          </div>
        </div>

        {/* Toolbar Row 2: Single Aggregated High-Density Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/50 px-3.5 py-2 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12.5px] font-semibold text-slate-700 tnum dark:text-slate-200 whitespace-nowrap">
              {data ? `${data.pagination.total.toLocaleString()} 家` : "加载中…"}
            </span>

            {data?.kpis.medianMonthlyCny != null && (
              <span
                className="hidden xl:inline-flex items-center whitespace-nowrap rounded bg-rose-50/80 px-1.5 py-0.5 text-[11px] font-medium text-rose-700 tnum dark:bg-rose-950/50 dark:text-rose-300"
                title="当前模型全网中位月估费用"
              >
                中位 {fmtMoney(data.kpis.medianMonthlyCny)}/月
              </span>
            )}

            {/* Month / Token Toggle */}
            <div className="inline-flex rounded-md bg-slate-200/70 p-0.5 text-[12px] dark:bg-slate-800/90">
              <button
                type="button"
                onClick={() => setPmode("month")}
                className={`whitespace-nowrap rounded px-2 py-1 font-medium transition-all ${
                  pmode === "month"
                    ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-white"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                按月
              </button>
              <button
                type="button"
                onClick={() => setPmode("token")}
                title="按实际 Token 消耗计费（每百万 Token ≈ 60 万汉字）"
                className={`whitespace-nowrap rounded px-2 py-1 font-medium transition-all ${
                  pmode === "token"
                    ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-white"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                按量
              </button>
            </div>

            {/* Quick Sort */}
            <div className="inline-flex rounded-md bg-slate-200/70 p-0.5 text-[12px] dark:bg-slate-800/90">
              {(
                [
                  ["score", "推荐"],
                  ["value", "性价比"],
                  ["price", "最便宜"],
                  ["traffic", "热门"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => handleSort(k)}
                  className={`whitespace-nowrap rounded px-2 py-1 font-medium transition-all ${
                    sort === k
                      ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                  }`}
                >
                  {lbl}
                  {sort === k ? (dir === "asc" ? "↑" : "↓") : ""}
                </button>
              ))}
            </div>

            {/* Budget Select */}
            <select
              value={budget}
              onChange={(e) => {
                if (!requireAuth("登录后即可按月预算、折扣幅度与价格上限精准筛选")) return;
                setBudget(e.target.value);
                resetPage();
              }}
              aria-label="按月预算筛选"
              className="rounded-md border border-slate-200/90 bg-white px-2 py-1 text-[12px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="">不限预算</option>
              <option value="m10">≤ ¥10/月</option>
              <option value="m30">≤ ¥30/月</option>
              <option value="m60">≤ ¥60/月</option>
              <option value="d30">省 70%+</option>
              <option value="d50">省 50%+</option>
            </select>

            {/* Quick Verified Filter */}
            <button
              type="button"
              onClick={() => {
                if (!requireAuth("登录后即可筛选通过人工真实对话实测的站点")) return;
                setOnlyVerified((v) => !v);
                setScene(null);
                resetPage();
              }}
              title="仅看通过人工真实对话实测的站点"
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-[12px] font-medium transition-colors tnum ${
                onlyVerified
                  ? "border-emerald-400 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : "border-slate-200/90 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              <span>仅实测</span>
              {data?.kpis.verifiedCount != null && (
                <span className="text-[11px] opacity-75">{data.kpis.verifiedCount}</span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Station Search */}
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={q}
                onFocus={() => {
                  if (!authToken) {
                    appStore.openAuthGate("登录后即可搜索全库 22,320 家站点与域名", "register");
                  }
                }}
                onChange={(e) => {
                  if (!requireAuth("登录后即可搜索全库 22,320 家站点与域名")) return;
                  setQ(e.target.value);
                  resetPage();
                }}
                placeholder="搜站名/域名..."
                className="w-32 sm:w-36 xl:w-44 rounded-md border border-slate-200/90 bg-white py-1 pl-8 pr-2.5 text-[12px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            {/* Advanced Filters Drawer Toggle */}
            <button
              type="button"
              onClick={() => {
                if (!requireAuth("登录后即可使用输入/输出/缓存单价上限与分组渠道高级筛选")) return;
                setShowAdvanced((v) => !v);
              }}
              aria-expanded={showAdvanced}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                showAdvanced || activeAdvancedCount > 0
                  ? "border-blue-300 bg-blue-50/80 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>高级筛选</span>
              {activeAdvancedCount > 0 && (
                <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-blue-600 px-1 text-[10.5px] font-semibold text-white tnum">
                  {activeAdvancedCount}
                </span>
              )}
              {showAdvanced ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>

            {/* Density Toggle: Compact (default) / Comfortable */}
            {viewMode === "table" && (
              <div
                className="inline-flex rounded-md bg-slate-200/70 p-0.5 text-[11.5px] dark:bg-slate-800/90"
                title="切换表格行高密度"
              >
                <button
                  type="button"
                  onClick={() => setDensity("compact")}
                  className={`whitespace-nowrap rounded px-2 py-1 font-medium transition-all ${
                    density === "compact"
                      ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-white"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                  }`}
                >
                  紧凑
                </button>
                <button
                  type="button"
                  onClick={() => setDensity("comfortable")}
                  className={`whitespace-nowrap rounded px-2 py-1 font-medium transition-all ${
                    density === "comfortable"
                      ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-white"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                  }`}
                >
                  舒适
                </button>
              </div>
            )}

            {/* View Mode Toggle: Table (default) / Cards */}
            <div
              className="inline-flex rounded-md bg-slate-200/70 p-0.5 text-[11.5px] dark:bg-slate-800/90"
              title="切换列表视图与多站卡片网格视图"
            >
              <button
                type="button"
                onClick={() => setViewMode("table")}
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 font-medium transition-all ${
                  viewMode === "table"
                    ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                <List className="h-3 w-3" />
                <span>列表</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("cards")}
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 font-medium transition-all ${
                  viewMode === "cards"
                    ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                <LayoutGrid className="h-3 w-3" />
                <span>卡片</span>
              </button>
            </div>
          </div>
        </div>

        {/* Active Filter Summary Strip when Advanced Panel is collapsed */}
        {!showAdvanced &&
          (activeAdvancedChips.length > 0 || !["score", "value", "price", "traffic"].includes(sort)) && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 bg-blue-50/35 px-3.5 py-1.5 text-[11.5px] dark:border-slate-800 dark:bg-blue-950/20">
              {!["score", "value", "price", "traffic"].includes(sort) && (
                <span className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-medium text-blue-700 ring-1 ring-blue-200/80 dark:bg-slate-900 dark:text-blue-300 dark:ring-blue-800">
                  排序：{SORT_LABELS[sort] || sort} {dir === "asc" ? "↑" : "↓"}
                </span>
              )}
              {activeAdvancedChips.map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-medium text-slate-700 ring-1 ring-slate-200/90 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"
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
                  className="ml-1 inline-flex items-center gap-1 text-[11.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  <RotateCcw className="h-3 w-3" /> 重置筛选
                </button>
              )}
            </div>
          )}

        {/* Expandable Advanced Price, Channel & Capability Filter Drawer */}
        {showAdvanced && (
          <div className="space-y-3.5 border-b border-slate-200/80 bg-slate-50/75 px-4 py-3.5 text-[12px] dark:border-slate-800 dark:bg-slate-950/60">
            {/* Section 1: Price Ceilings & Topup Ratio */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  价格区间与充值折算
                </span>
                <span className="text-[11px] text-slate-400">
                  输入单价/输出单价/缓存单价单位均为人民币每百万 Token
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5 tnum">
                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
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
                      className="w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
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
                      className="w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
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
                    className="mt-1 w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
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
                    className="mt-1 w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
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
                    className="mt-1 w-full rounded border border-slate-200 bg-slate-50/60 px-2 py-1 text-[12px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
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
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">渠道分层</span>
                <div className="inline-flex flex-wrap rounded-md border border-slate-200/80 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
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
                      className={`whitespace-nowrap rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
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
                <span className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">计费模式</span>
                <div className="inline-flex rounded-md border border-slate-200/80 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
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
                      className={`whitespace-nowrap rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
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
                <span className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">全维排序</span>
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
                  className="rounded-md border border-slate-200/90 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
                  className="rounded-md border border-slate-200/90 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  {dir === "asc" ? "升序 ↑" : "降序 ↓"}
                </button>
              </div>
            </div>

            {/* Section 3: Capabilities, Dedup & Reset */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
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

                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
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
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
                className="inline-flex items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-600 hover:border-rose-300 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                <RotateCcw className="h-3 w-3" /> 重置筛选
              </button>
            </div>
          </div>
        )}

        {/* Flowing Blue Progress Bar (zero silent freeze on model/filter switch) */}
        <div className="relative h-[2px] w-full overflow-hidden bg-transparent">
          {isFetching && (
            <div
              className="h-full w-1/3 rounded-full bg-gradient-to-r from-blue-400 via-blue-600 to-indigo-500"
              style={{ animation: "rp-progress-slide 1.1s cubic-bezier(0.4, 0, 0.2, 1) infinite" }}
            />
          )}
        </div>

        {/* Free Trial Tip Banner */}
        {onlyFree && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 bg-emerald-50/75 px-4 py-1.5 text-[12px] text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
            <div className="flex items-center gap-1.5">
              <Gift className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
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
              className="shrink-0 whitespace-nowrap font-medium text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-300"
            >
              查看全部站点
            </button>
          </div>
        )}

        {/* Main Content: 7-Column High-Density Table OR 4-Column Compact Card Grid */}
        <div className="relative">
          {isFetching && !isLoading && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-start justify-center bg-white/40 pt-14 backdrop-blur-[1px] dark:bg-slate-950/40">
              <div className="inline-flex items-center gap-2 rounded-full border border-blue-200/90 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-blue-700 shadow-md dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300">
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
                正在加载该模型最新报价...
              </div>
            </div>
          )}

          {viewMode === "table" ? (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200/80 bg-slate-50/70 text-[11.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                    <th className="w-8 py-2 pl-3 pr-1.5 text-center">#</th>
                    <th className="py-2 px-2.5">
                      <div className="flex items-center gap-1">
                        <span>站点</span>
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <SortBtn
                          field="score"
                          label="推荐度"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                        />
                      </div>
                    </th>
                    <th className="py-2 px-2.5">
                      <div className="flex items-center gap-1">
                        <SortBtn
                          field="price"
                          label="月估"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                        />
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <SortBtn
                          field="topup"
                          label="折算"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按充值折算汇率排序（¥=$1 越低越划算）"
                        />
                      </div>
                    </th>
                    <th className="hidden lg:table-cell py-2 px-2.5">
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <SortBtn
                          field="input"
                          label="输入"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                        />
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <SortBtn
                          field="output"
                          label="输出"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                        />
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <SortBtn
                          field="cache"
                          label="缓存"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                        />
                        <span className="ml-0.5 text-[10.5px] font-normal text-slate-400">(¥/百万)</span>
                      </div>
                    </th>
                    <th className="py-2 px-2.5">
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <SortBtn
                          field="uptime"
                          label="稳不稳"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按近 30 天在线率排序"
                        />
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <SortBtn
                          field="speed"
                          label="出字"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按首字/接口响应延迟排序（越低越快）"
                        />
                      </div>
                    </th>
                    <th className="hidden md:table-cell py-2 px-2.5">
                      <div className="flex items-center gap-0.5 whitespace-nowrap">
                        <SortBtn
                          field="models"
                          label="规模"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                        />
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <SortBtn
                          field="traffic"
                          label="能力"
                          activeSort={sort}
                          activeDir={dir}
                          onSelect={handleSort}
                          title="按全网使用人气排序"
                        />
                      </div>
                    </th>
                    <th className="py-2 pl-2 pr-3.5 text-right whitespace-nowrap">操作</th>
                  </tr>
                </thead>

                <tbody
                  className={`divide-y divide-slate-100 transition-opacity duration-150 dark:divide-slate-800/80 ${
                    isFetching && !isLoading ? "opacity-55" : ""
                  }`}
                >
                  {isLoading && (
                    <>
                      <tr>
                        <td
                          colSpan={7}
                          className="py-4 text-center text-[12.5px] font-medium text-blue-600 dark:text-blue-400"
                        >
                          <span className="inline-flex items-center gap-2">
                            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
                            正在加载该模型最新报价...
                          </span>
                        </td>
                      </tr>
                      {Array.from({ length: 8 }).map((_, idx) => (
                        <tr key={idx} className="animate-pulse">
                          <td className="py-2.5 pl-3 pr-1.5 text-center">
                            <div className="mx-auto h-3.5 w-4 rounded bg-slate-100 dark:bg-slate-800" />
                          </td>
                          <td className="py-2.5 px-2.5">
                            <div className="flex items-center gap-2">
                              <div className="h-[26px] w-[26px] rounded-lg bg-slate-100 dark:bg-slate-800" />
                              <div className="space-y-1.5">
                                <div className="h-3.5 w-32 rounded bg-slate-100 dark:bg-slate-800" />
                                <div className="h-2.5 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-2.5">
                            <div className="space-y-1.5">
                              <div className="h-3.5 w-24 rounded bg-slate-100 dark:bg-slate-800" />
                              <div className="h-2.5 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                            </div>
                          </td>
                          <td className="hidden lg:table-cell py-2.5 px-2.5">
                            <div className="space-y-1.5">
                              <div className="h-3.5 w-28 rounded bg-slate-100 dark:bg-slate-800" />
                              <div className="h-2.5 w-16 rounded bg-slate-100 dark:bg-slate-800" />
                            </div>
                          </td>
                          <td className="py-2.5 px-2.5">
                            <div className="h-3.5 w-28 rounded bg-slate-100 dark:bg-slate-800" />
                          </td>
                          <td className="hidden md:table-cell py-2.5 px-2.5">
                            <div className="h-3.5 w-20 rounded bg-slate-100 dark:bg-slate-800" />
                          </td>
                          <td className="py-2.5 pl-2 pr-3.5 text-right">
                            <div className="ml-auto h-6 w-32 rounded bg-slate-100 dark:bg-slate-800" />
                          </td>
                        </tr>
                      ))}
                    </>
                  )}

                  {isError && (
                    <tr>
                      <td
                        colSpan={7}
                        className={isPaginationLimit || isAuthRequired ? "p-4 sm:p-6" : "py-10 text-center text-sm text-rose-600"}
                      >
                        {isAuthRequired ? (
                          <AuthGateWall compact title="登录后即可解锁筛选、搜索与全模型比价" />
                        ) : isPaginationLimit ? (
                          <PaginationLimitCard onResetPage={resetPage} />
                        ) : (
                          <>加载失败：{error instanceof Error ? error.message : "未知错误"}</>
                        )}
                      </td>
                    </tr>
                  )}

                  {!isLoading && !isError && data?.rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-sm text-slate-400">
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

                  {!isLoading && !isError && data?.priceShield && (
                    <tr className="bg-slate-50/40 dark:bg-slate-950/30">
                      <td colSpan={7} className="px-3 py-2">
                        <PriceShieldBanner
                          priceShield={data.priceShield}
                          maskedPreviewRows={data.maskedPreviewRows}
                          contextLabel={`market:${model}`}
                        />
                      </td>
                    </tr>
                  )}

                  {!isError && data?.rows.map((row, idx) => {
                    const rankNum = pageOffset + idx + 1;
                    const siteId = row.siteToken || row.domain;
                    const displayDomain = row.domainMasked || row.domain;
                    const isCmp = isRowInCompare(row);
                    const pop = popularityLabel(row.trafficRank);
                    const popTip = [
                      row.trafficRank ? `全球访问热度 ${fmtRank(row.trafficRank)}` : "未进入全球百万流量榜",
                      `域名资历：${fmtAgeShort(row.domainAgeDays)}`,
                      `支持 ${row.modelCount} 款模型 · ${row.groupCount} 个渠道分组`,
                      row.reviewCount > 0 && row.reviewAvg != null
                        ? `社区口碑 ★${row.reviewAvg} (${row.reviewCount} 条评价)`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    const isExpanded = expandedRow?.domain === siteId;
                    const mirrorCount = row.mirrorCount ?? 1;
                    const isPerCall =
                      row.quote.kind === "call" ||
                      (row.quote.callCny != null && row.quote.inputCny == null && row.quote.monthlyCny == null);
                    const cleanGroup = row.quote.groupName?.trim() || "";
                    const showGroupChip = cleanGroup !== "" && cleanGroup.toLowerCase() !== "default";
                    const hasCacheCap =
                      row.quote.cacheCny != null || (row.cacheCoverage != null && row.cacheCoverage > 0);
                    const cellPy = isCompact ? "py-2" : "py-3.5";

                    const mirrorBtn =
                      mirrorCount > 1 ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleExpand(siteId, "mirrors");
                          }}
                          title={
                            row.mirrorDomains && row.mirrorDomains.length > 0
                              ? `同源镜像域：${row.mirrorDomains.join("、")}（点击展开全部镜像对比）`
                              : `共收录 ${mirrorCount} 个同源域名，点击展开`
                          }
                          className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1 py-[1px] text-[10px] font-medium leading-tight transition-colors ${
                            isExpanded && expandedRow?.focus === "mirrors"
                              ? "bg-indigo-600 text-white"
                              : "bg-indigo-50/90 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
                          }`}
                        >
                          <GitBranch className="h-2.5 w-2.5" />
                          <span>
                            含{mirrorCount}域{isExpanded && expandedRow?.focus === "mirrors" ? "▴" : "▾"}
                          </span>
                        </button>
                      ) : undefined;

                    return (
                      <Fragment key={siteId}>
                        <tr
                          className={`transition-colors ${
                            isExpanded
                              ? "bg-blue-50/35 dark:bg-blue-950/20"
                              : "hover:bg-slate-50/80 dark:hover:bg-slate-800/35"
                          }`}
                        >
                          {/* Col 1: # Rank */}
                          <td
                            className={`w-8 ${cellPy} pl-3 pr-1.5 text-center align-middle text-[11.5px] font-medium tnum ${
                              rankNum <= 3
                                ? "font-semibold text-blue-600 dark:text-blue-400"
                                : "text-slate-400 dark:text-slate-500"
                            }`}
                          >
                            {rankNum}
                          </td>

                          {/* Col 2: Station / Rating */}
                          <td className={`${cellPy} px-2.5 max-w-[290px] xl:max-w-[330px] align-middle`}>
                            <StationIdentity
                              domain={displayDomain}
                              siteToken={row.siteToken}
                              name={row.name}
                              grade={row.grade}
                              score={row.score}
                              verifLevel={row.verifLevel}
                              groupCount={row.groupCount}
                              hasCaveatGroups={row.hasCaveatGroups}
                              hasFree={row.hasFree}
                              compact={isCompact}
                              domainSuffix={mirrorBtn}
                            />
                          </td>

                          {/* Col 3: Monthly Estimate / Topup */}
                          <td className={`${cellPy} px-2.5 whitespace-nowrap align-middle`}>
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
                              onToggleDetail={() => toggleExpand(siteId, "overview")}
                              compact={isCompact}
                            />
                          </td>

                          {/* Col 4: Direct Input / Output / Cache (¥/1M tokens) */}
                          <td className={`hidden lg:table-cell ${cellPy} px-2.5 whitespace-nowrap align-middle tnum`}>
                            {isPerCall ? (
                              <div>
                                <div className="font-mono text-[12px] font-semibold leading-[17px] text-indigo-700 dark:text-indigo-300">
                                  <span className="mr-1 font-sans text-[11px] font-normal text-slate-400">按次</span>
                                  {fmtMoney(row.quote.callCny)}/次
                                </div>
                                <div className="mt-0.5 text-[11px] leading-[15px] text-slate-400">
                                  {showGroupChip ? cleanGroup : "按调用次数计费"}
                                </div>
                              </div>
                            ) : (
                              <div>
                                <div className="flex items-baseline gap-1 font-mono text-[12px] leading-[17px]">
                                  <span className="font-sans text-[10.5px] text-slate-400">入</span>
                                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                                    {fmtMoney(row.quote.inputCny)}
                                  </span>
                                  <span className="text-slate-300 dark:text-slate-700">·</span>
                                  <span className="font-sans text-[10.5px] text-slate-400">出</span>
                                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                                    {fmtMoney(row.quote.outputCny)}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-[15px]">
                                  {row.quote.cacheCny != null ? (
                                    <span
                                      className="font-mono font-medium text-blue-600 dark:text-blue-400"
                                      title={`缓存读取单价：${fmtMoney(row.quote.cacheCny)} / 百万 Token`}
                                    >
                                      <span className="mr-0.5 font-sans text-[10.5px] font-normal text-blue-500/80">
                                        缓
                                      </span>
                                      {fmtMoney(row.quote.cacheCny)}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 dark:text-slate-500">缓 —</span>
                                  )}
                                  {showGroupChip && (
                                    <span
                                      className="max-w-[84px] truncate rounded bg-slate-100 px-1 py-[1px] text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                                      title={`当前报价分组：${cleanGroup}`}
                                    >
                                      {cleanGroup}
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}
                          </td>

                          {/* Col 5: Stability / Speed */}
                          <td className={`${cellPy} px-2.5 whitespace-nowrap align-middle`}>
                            <StabilityMeter
                              uptime30d={row.uptime30d}
                              medianMs={row.medianMs}
                              hbStrip={row.hbStrip}
                              verifLevel={row.verifLevel}
                              verifTps={row.verifTps}
                              verifTtftMs={row.verifTtftMs}
                              onClick={() => setInspectRow(row)}
                              compact={isCompact}
                            />
                          </td>

                          {/* Col 6: Scale / Capabilities */}
                          <td
                            className={`hidden md:table-cell ${cellPy} px-2.5 whitespace-nowrap align-middle tnum`}
                            title={popTip}
                          >
                            <div className="text-[12px] font-medium leading-[17px] text-slate-700 dark:text-slate-200">
                              {row.modelCount}款 · {row.groupCount}组
                            </div>
                            <div className="mt-0.5 flex items-center gap-1 leading-[15px]">
                              {row.hasAnthropic && (
                                <span
                                  className="inline-flex items-center rounded bg-indigo-50 px-1 py-[1px] text-[10px] font-semibold leading-tight text-indigo-700 ring-1 ring-indigo-200/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-900"
                                  title="支持 Claude Code / Anthropic 原生接口协议"
                                >
                                  CC
                                </span>
                              )}
                              {hasCacheCap && (
                                <span
                                  className="inline-flex items-center rounded bg-blue-50 px-1 py-[1px] text-[10px] font-medium leading-tight text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900"
                                  title="支持长对话上下文缓存折扣"
                                >
                                  缓存
                                </span>
                              )}
                              {pop.hot ? (
                                <span className="inline-flex items-center rounded bg-amber-50 px-1 py-[1px] text-[10px] font-medium leading-tight text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900">
                                  热门
                                </span>
                              ) : (
                                !row.hasAnthropic &&
                                !hasCacheCap && (
                                  <span className="text-[10.5px] text-slate-400 dark:text-slate-500">
                                    {pop.text}
                                  </span>
                                )
                              )}
                            </div>
                          </td>

                          {/* Col 7: Compact Actions */}
                          <td className={`${cellPy} pl-2 pr-3.5 text-right whitespace-nowrap align-middle`}>
                            <div className="inline-flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => appStore.openMiniBrowser(siteId, row.name)}
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-blue-50 font-medium text-blue-700 transition-colors hover:bg-blue-600 hover:text-white dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-600 dark:hover:text-white ${
                                  isCompact ? "px-2 py-1 text-[11.5px]" : "px-2.5 py-1.5 text-[12.5px]"
                                }`}
                                title="站内小窗打开登录并自动记录监控速度"
                              >
                                <ExternalLink className="h-3 w-3" /> 开窗
                              </button>
                              <button
                                type="button"
                                onClick={() => appStore.openKeyTester(siteId, row.name)}
                                className={`whitespace-nowrap rounded-md border border-slate-200/90 bg-white font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 ${
                                  isCompact ? "px-2 py-1 text-[11.5px]" : "px-2.5 py-1.5 text-[12.5px]"
                                }`}
                              >
                                测Key
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleRowCompare(row)}
                                className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded-md border font-medium transition-colors ${
                                  isCompact ? "px-1.5 py-1 text-[11.5px]" : "px-2 py-1.5 text-[12.5px]"
                                } ${
                                  isCmp
                                    ? "border-blue-500 bg-blue-600 text-white hover:bg-blue-700"
                                    : "border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                }`}
                              >
                                {isCmp ? (
                                  <>
                                    <Check className="h-3 w-3" /> PK
                                  </>
                                ) : (
                                  "+PK"
                                )}
                              </button>
                            </div>
                          </td>
                        </tr>

                        {/* L2 Inline Progressive Disclosure Panel */}
                        {isExpanded && data && (
                          <tr className="bg-slate-50/75 dark:bg-slate-900/60">
                            <td colSpan={7} className="p-0">
                              <PriceDisclosurePanel
                                domain={displayDomain}
                                siteToken={row.siteToken}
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

                        {/* Native Inline Sponsor Row after Row #5 */}
                        {idx === 4 && inlineSponsor && (
                          <tr className="bg-slate-50/40 dark:bg-slate-950/30">
                            <td colSpan={7} className="px-3 py-2">
                              <InlineSponsorBanner slot={inlineSponsor} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            /* 4-Column Compact Multi-Station Card Grid View */
            <div
              className={`p-3.5 transition-opacity duration-150 ${
                isFetching && !isLoading ? "opacity-55" : ""
              }`}
            >
              {isLoading ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 animate-pulse">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div
                      key={i}
                      className="h-44 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900"
                    />
                  ))}
                </div>
              ) : isError ? (
                isAuthRequired ? (
                  <div className="py-3">
                    <AuthGateWall compact title="登录后即可解锁筛选、搜索与全模型比价" />
                  </div>
                ) : isPaginationLimit ? (
                  <div className="py-3">
                    <PaginationLimitCard onResetPage={resetPage} />
                  </div>
                ) : (
                  <div className="py-10 text-center text-sm text-rose-600">
                    加载失败：{error instanceof Error ? error.message : "未知错误"}
                  </div>
                )
              ) : data?.rows.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-400">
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
                </div>
              ) : (
                <div className="space-y-3">
                  {data?.priceShield && (
                    <PriceShieldBanner
                      priceShield={data.priceShield}
                      maskedPreviewRows={data.maskedPreviewRows}
                      contextLabel={`market:${model}`}
                    />
                  )}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {data?.rows.map((row, idx) => {
                    const rankNum = pageOffset + idx + 1;
                    const siteId = row.siteToken || row.domain;
                    const displayDomain = row.domainMasked || row.domain;
                    const isCmp = isRowInCompare(row);
                    const isExpanded = expandedRow?.domain === siteId;
                    const mirrorCount = row.mirrorCount ?? 1;
                    const isPerCall =
                      row.quote.kind === "call" ||
                      (row.quote.callCny != null && row.quote.inputCny == null && row.quote.monthlyCny == null);
                    const isFree = isPerCall ? row.quote.callCny === 0 : row.quote.monthlyCny === 0;
                    const cappedSav =
                      !isFree && row.quote.savingsPct != null && row.quote.savingsPct > 0
                        ? Math.min(99, Math.round(row.quote.savingsPct))
                        : null;
                    const tenShort = fmtTenBudget(row.quote.monthlyCny)
                      .replace("¥10约用", "¥10约")
                      .replace("个月", "月");
                    const hasCacheCap =
                      row.quote.cacheCny != null || (row.cacheCoverage != null && row.cacheCoverage > 0);

                    return (
                      <Fragment key={siteId}>
                        <div
                          className={`flex flex-col justify-between rounded-xl border p-3 transition-all ${
                            isExpanded
                              ? "border-blue-400 bg-blue-50/25 ring-2 ring-blue-500/15 dark:border-blue-700 dark:bg-blue-950/20"
                              : "border-slate-200/85 bg-white hover:border-blue-300/80 hover:shadow-xs dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700"
                          }`}
                        >
                          <div>
                            {/* Card Header: Rank + Compact StationIdentity */}
                            <div className="flex items-start gap-1.5">
                              <span
                                className={`mt-1 w-5 shrink-0 text-center text-[11px] font-semibold tnum ${
                                  rankNum <= 3
                                    ? "text-blue-600 dark:text-blue-400"
                                    : "text-slate-400 dark:text-slate-500"
                                }`}
                              >
                                #{rankNum}
                              </span>
                              <div className="min-w-0 flex-1">
                                <StationIdentity
                                  domain={displayDomain}
                                  siteToken={row.siteToken}
                                  name={row.name}
                                  grade={row.grade}
                                  score={row.score}
                                  verifLevel={row.verifLevel}
                                  groupCount={row.groupCount}
                                  hasCaveatGroups={row.hasCaveatGroups}
                                  hasFree={row.hasFree}
                                  compact
                                />
                              </div>
                            </div>

                            {/* Price & Direct Token Rate Box */}
                            <div className="mt-2.5 rounded-lg bg-slate-50/85 px-2.5 py-2 tnum dark:bg-slate-950/60">
                              <div className="flex items-center justify-between gap-1.5">
                                {isPerCall ? (
                                  <span className="text-[14.5px] font-semibold text-indigo-700 dark:text-indigo-300">
                                    {fmtMoney(row.quote.callCny)}
                                    <span className="text-[11px] font-normal text-slate-400">/次</span>
                                  </span>
                                ) : isFree ? (
                                  <span className="text-[14.5px] font-semibold text-emerald-600 dark:text-emerald-400">
                                    月估 ¥0
                                  </span>
                                ) : (
                                  <span className="text-[14.5px] font-semibold text-rose-600 dark:text-rose-400">
                                    {fmtMoney(row.quote.monthlyCny)}
                                    <span className="text-[11px] font-normal text-slate-400">/月</span>
                                  </span>
                                )}

                                <div className="flex items-center gap-1">
                                  {cappedSav != null && (
                                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                      省{cappedSav}%
                                    </span>
                                  )}
                                  {row.topupPrice != null && row.topupPrice > 0 && (
                                    <span className="rounded bg-white px-1 py-0.5 text-[10px] font-medium leading-none text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700">
                                      ¥{Number(row.topupPrice.toFixed(2))}=$1
                                    </span>
                                  )}
                                </div>
                              </div>

                              {!isPerCall && (
                                <div className="mt-1 flex flex-wrap items-center justify-between gap-1 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                                  <span>
                                    <span className="font-sans text-slate-400">入</span>
                                    {fmtMoney(row.quote.inputCny)} ·{" "}
                                    <span className="font-sans text-slate-400">出</span>
                                    {fmtMoney(row.quote.outputCny)}
                                  </span>
                                  {row.quote.cacheCny != null ? (
                                    <span className="text-blue-600 dark:text-blue-400">
                                      <span className="font-sans">缓</span>
                                      {fmtMoney(row.quote.cacheCny)}
                                    </span>
                                  ) : (
                                    tenShort && <span className="font-sans text-slate-400">{tenShort}</span>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Stability + Capabilities */}
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <StabilityMeter
                                uptime30d={row.uptime30d}
                                medianMs={row.medianMs}
                                hbStrip={row.hbStrip}
                                verifLevel={row.verifLevel}
                                verifTps={row.verifTps}
                                verifTtftMs={row.verifTtftMs}
                                onClick={() => setInspectRow(row)}
                                compact
                              />
                              <div className="flex items-center gap-1 shrink-0 text-[10.5px] tnum">
                                <span className="text-slate-400">{row.modelCount}款</span>
                                {row.hasAnthropic && (
                                  <span className="rounded bg-indigo-50 px-1 py-[1px] text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                                    CC
                                  </span>
                                )}
                                {hasCacheCap && (
                                  <span className="rounded bg-blue-50 px-1 py-[1px] text-[10px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                                    缓存
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Card Footer Actions */}
                          <div className="mt-2.5 flex items-center justify-between gap-1.5 border-t border-slate-100 pt-2 dark:border-slate-800">
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => toggleExpand(siteId, "overview")}
                                className={`rounded px-1.5 py-1 text-[11px] font-medium transition-colors ${
                                  isExpanded
                                    ? "bg-blue-600 text-white"
                                    : "bg-slate-100 text-slate-600 hover:bg-blue-50 hover:text-blue-700 dark:bg-slate-800 dark:text-slate-300"
                                }`}
                              >
                                {isExpanded ? "收起明细 ▴" : "展开价格明细 ▾"}
                              </button>
                              {mirrorCount > 1 && (
                                <button
                                  type="button"
                                  onClick={() => toggleExpand(siteId, "mirrors")}
                                  className="rounded bg-indigo-50 px-1.5 py-1 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300"
                                >
                                  {mirrorCount}域
                                </button>
                              )}
                            </div>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => appStore.openMiniBrowser(siteId, row.name)}
                                className="inline-flex items-center gap-0.5 rounded bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-600 hover:text-white dark:bg-blue-950/70 dark:text-blue-300"
                              >
                                <ExternalLink className="h-3 w-3" /> 开窗
                              </button>
                              <button
                                type="button"
                                onClick={() => appStore.openKeyTester(siteId, row.name)}
                                className="rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                              >
                                测Key
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleRowCompare(row)}
                                className={`rounded border px-1.5 py-1 text-[11px] font-medium ${
                                  isCmp
                                    ? "border-blue-500 bg-blue-600 text-white"
                                    : "border-slate-200 bg-white text-slate-600 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                }`}
                              >
                                {isCmp ? "✓PK" : "+PK"}
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Full-width L2 Disclosure Panel inside Card Grid */}
                        {isExpanded && data && (
                          <div className="col-span-full overflow-hidden rounded-xl border border-blue-200/80 dark:border-blue-900/60">
                            <PriceDisclosurePanel
                              domain={displayDomain}
                              siteToken={row.siteToken}
                              stationName={row.name}
                              modelSlug={data.model.slug}
                              modelDisplayName={data.model.displayName}
                              activeGroupName={row.quote.groupName}
                              highlightMirrors={expandedRow?.focus === "mirrors"}
                              onClose={() => setExpandedRow(null)}
                            />
                          </div>
                        )}

                        {/* Native Inline Sponsor Row after Row #1 (4th card) */}
                        {idx === 3 && inlineSponsor && (
                          <div className="col-span-full">
                            <InlineSponsorBanner slot={inlineSponsor} />
                          </div>
                        )}
                      </Fragment>
                    );
                  })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Clean Server-Side Pagination Footer OR Strict Auth Gate Wall */}
        {data && isAnonPreview ? (
          <div className="border-t border-slate-100 p-4 dark:border-slate-800">
            <AuthGateWall
              compact
              previewCount={data.rows.length}
              totalAvailable={data.authGate?.totalAvailable ?? data.pagination.total}
            />
          </div>
        ) : (
          data && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2.5 text-xs text-slate-500 dark:border-slate-800">
              <span className="tnum">
                第 {data.pagination.page} / {data.pagination.totalPages} 页 · 共{" "}
                {data.pagination.total.toLocaleString()} 家站点
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => {
                    setPage((p) => Math.max(1, p - 1));
                    setExpandedRow(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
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
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
                >
                  下一页 <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )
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
                        className={`h-full rounded-full ${
                          v >= 85 ? "bg-emerald-500" : v >= 60 ? "bg-blue-500" : "bg-amber-500"
                        }`}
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
                href={
                  inspectRow.siteToken
                    ? `/s/${encodeURIComponent(inspectRow.siteToken)}`
                    : `/site/${encodeURIComponent(inspectRow.domain)}`
                }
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
