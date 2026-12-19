import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowUpRight,
  Calculator,
  ExternalLink,
  GitBranch,
  Layers,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import {
  fmtDiscountZh,
  fmtMoney,
  fmtSecZh,
  fmtTenBudget,
  monthlyEstimateCny,
  savingsPct,
  type SevenGatePassport,
} from "@relay/shared";
import { fetchMarketRowDetail, isMaskedDomain, type MarketRowDetailResponse, type RowTruth } from "../lib/api";
import { appStore } from "../lib/store";
import { isRateGuarded as isPassportRateGuarded } from "./PriceDisplay";

interface Props {
  domain: string;
  siteToken?: string;
  stationName: string;
  modelSlug: string;
  modelDisplayName: string;
  activeGroupName?: string;
  highlightMirrors?: boolean;
  passport?: SevenGatePassport | null;
  /** Model-level truth for the row (raw USD price / CNY interval for unverified-rate stations). */
  truth?: Pick<RowTruth, "rawUsdIn" | "rawUsdOut" | "cnyInRange" | "cnyOutRange">;
  onClose: () => void;
}

const LANE_META: Record<string, { label: string; badgeCls: string }> = {
  standard: {
    label: "常规",
    badgeCls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  },
  caveat: {
    label: "特惠",
    badgeCls: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
  },
  welfare: {
    label: "免费",
    badgeCls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  },
};

const CAVEAT_ZH: Record<string, string> = {
  reverse: "疑似逆向/非官渠",
  unofficial: "非官方直连",
  rate_limit: "并发受限",
  ratelimit: "并发受限",
  limited: "额度受限",
  no_cache: "无上下文缓存",
  promo: "活动特惠",
  vip: "需指定等级",
  unstable: "波动偏高",
  slow: "响应偏慢",
  cc: "限特定客户端",
  azure: "Azure 渠道",
};

function formatCaveatZh(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  const lower = clean.toLowerCase();
  if (CAVEAT_ZH[lower]) return CAVEAT_ZH[lower];
  for (const [k, v] of Object.entries(CAVEAT_ZH)) {
    if (lower === k || lower.includes(k)) {
      if (/[\u4e00-\u9fff]/.test(clean)) return clean;
      return v;
    }
  }
  return clean;
}

function fmtRatio(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "1";
  return String(Number(v.toFixed(2)));
}

function fmtPriceVsOfficial(price: number | null | undefined, official: number | null | undefined): string | null {
  if (price == null || official == null || !Number.isFinite(price) || !Number.isFinite(official) || official <= 0) {
    return null;
  }
  if (price === 0) return "免费";
  const pct = savingsPct(price, official);
  if (pct == null) return null;
  if (pct > 0) return `省${Math.min(99, pct)}%`;
  if (pct === 0) return "同官网";
  return `高${Math.abs(pct)}%`;
}

export function PriceDisclosurePanel({
  domain,
  siteToken,
  stationName,
  modelSlug,
  modelDisplayName,
  activeGroupName,
  highlightMirrors = false,
  passport,
  truth,
  onClose,
}: Props) {
  const [rounds, setRounds] = useState(50);
  const [cacheHit, setCacheHit] = useState(50);
  const [selectedQuoteKey, setSelectedQuoteKey] = useState<string | null>(null);
  const targetId = siteToken || domain;
  const detailHref = siteToken
    ? `/s/${encodeURIComponent(siteToken)}`
    : `/site/${encodeURIComponent(domain)}`;

  const rateGate = passport?.gates?.find((g) => g.key === "rate");
  const isRateGuarded = isPassportRateGuarded(passport);
  const rateGuardReason =
    rateGate?.summary ||
    (passport?.rateFlag === "USD_FX_CONFLICT"
      ? "标美元/汇率冲突，疑似按美元实汇充值"
      : "充值系数未核实或疑似默认 7.3");

  const { data, isLoading, isError, error, refetch } = useQuery<MarketRowDetailResponse>({
    queryKey: ["market-row-detail", targetId, modelSlug],
    queryFn: () => fetchMarketRowDetail(targetId, modelSlug),
    staleTime: 120_000,
  });

  useEffect(() => {
    setSelectedQuoteKey(null);
  }, [targetId, modelSlug, activeGroupName]);

  const quotes = data?.quotes ?? [];
  const selectedQuote = useMemo(() => {
    if (quotes.length === 0) return null;
    if (selectedQuoteKey) {
      const hit = quotes.find((q) => `${q.groupName}::${q.lane}::${q.kind}` === selectedQuoteKey);
      if (hit) return hit;
    }
    if (activeGroupName) {
      const byGroup = quotes.find((q) => q.groupName === activeGroupName);
      if (byGroup) return byGroup;
    }
    return quotes.find((q) => q.lane === "standard" && !q.isAnomaly) ?? quotes[0]!;
  }, [quotes, selectedQuoteKey, activeGroupName]);

  const groupMetaMap = useMemo(() => {
    const map = new Map<string, MarketRowDetailResponse["groups"][number]>();
    for (const g of data?.groups ?? []) {
      map.set(g.name.toLowerCase(), g);
    }
    return map;
  }, [data?.groups]);

  const selectedGroupMeta = selectedQuote ? groupMetaMap.get(selectedQuote.groupName.toLowerCase()) : undefined;

  const isSelectedPerCall =
    selectedQuote != null &&
    (selectedQuote.kind === "call" || (selectedQuote.callCny != null && selectedQuote.inputCny == null));

  const stationCacheMissing = selectedQuote != null && selectedQuote.cacheCny == null;
  // A station that does not publish a cache price is priced as 0% cache hit, never with a guessed discount.
  const stationCacheHit = stationCacheMissing ? 0 : cacheHit;

  const customMonthlyCny = useMemo(() => {
    if (!selectedQuote || isRateGuarded) return null;
    if (isSelectedPerCall) {
      if (selectedQuote.callCny == null) return null;
      return selectedQuote.callCny * rounds * 30;
    }
    return monthlyEstimateCny(
      selectedQuote.inputCny,
      selectedQuote.outputCny,
      selectedQuote.cacheCny,
      rounds,
      stationCacheHit,
    );
  }, [selectedQuote, isSelectedPerCall, rounds, stationCacheHit, isRateGuarded]);

  const officialCustomMonthlyCny = useMemo(() => {
    if (!data?.official || isSelectedPerCall) return null;
    if (data.official.inCny == null) return null;
    return monthlyEstimateCny(
      data.official.inCny,
      data.official.outCny,
      data.official.cacheCny,
      rounds,
      data.official.cacheCny == null ? 0 : cacheHit,
    );
  }, [data?.official, isSelectedPerCall, rounds, cacheHit]);

  const customTenText = useMemo(() => {
    if (customMonthlyCny == null) return "";
    if (customMonthlyCny === 0) return "0元免费";
    if (isSelectedPerCall && selectedQuote?.callCny && selectedQuote.callCny > 0) {
      const calls = Math.floor(10 / selectedQuote.callCny);
      const days = Math.max(1, Math.round(calls / Math.max(1, rounds)));
      return `¥10≈${calls.toLocaleString()}次(${days}天)`;
    }
    const raw = fmtTenBudget(customMonthlyCny);
    return raw ? raw.replace("¥10约用", "¥10≈") : "";
  }, [customMonthlyCny, isSelectedPerCall, selectedQuote, rounds]);

  const priceTrend = useMemo(() => {
    const hist = data?.priceHistory ?? [];
    if (hist.length < 2) return null;
    const first = hist[0]!;
    const last = hist[hist.length - 1]!;
    if (!first.price || !Number.isFinite(first.price) || !Number.isFinite(last.price)) return null;
    const deltaPct = Math.round(((last.price - first.price) / first.price) * 100);
    return { days: hist.length, firstPrice: first.price, lastPrice: last.price, deltaPct };
  }, [data?.priceHistory]);

  if (isLoading) {
    return (
      <div className="px-3 py-2.5 dark:bg-slate-900/70">
        <div className="flex items-center justify-between gap-2 text-[11.5px] text-blue-600 dark:text-blue-400">
          <div className="flex items-center gap-1.5">
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
            <span>正在加载 {stationName} · {modelDisplayName} 价格拆解...</span>
          </div>
          <button type="button" onClick={onClose} className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="px-3 py-2 dark:bg-slate-900/70">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200/80 bg-rose-50/70 px-3 py-1.5 text-[11.5px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          <span>加载价格明细失败：{error instanceof Error ? error.message : "请稍后重试"}</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void refetch()}
              className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200 dark:bg-slate-900 dark:text-rose-300"
            >
              <RefreshCw className="h-3 w-3" /> 重试
            </button>
            <button type="button" onClick={onClose} className="rounded px-1.5 py-0.5 text-[11px] text-slate-500">
              收起
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { station, official, mirrors } = data;
  const tp = station.topupPrice;
  const activeLane = selectedQuote
    ? (LANE_META[selectedQuote.lane] ?? {
        label: selectedQuote.lane || "其他",
        badgeCls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
      })
    : null;

  const inDiff = isRateGuarded ? null : fmtPriceVsOfficial(selectedQuote?.inputCny, official.inCny);
  const outDiff = isRateGuarded ? null : fmtPriceVsOfficial(selectedQuote?.outputCny, official.outCny);
  const cacheDiff = isRateGuarded ? null : fmtPriceVsOfficial(selectedQuote?.cacheCny, official.cacheCny);

  const truthRangeText = (() => {
    const parts: string[] = [];
    if (truth?.rawUsdIn != null) {
      parts.push(`原站标价 输入 $${truth.rawUsdIn}/M${truth.rawUsdOut != null ? ` · 输出 $${truth.rawUsdOut}/M` : ""}`);
    }
    const [inLo, inHi] = truth?.cnyInRange ?? [];
    if (inLo != null && inHi != null) {
      const [outLo, outHi] = truth?.cnyOutRange ?? [];
      parts.push(
        `折合人民币区间：输入 ${fmtMoney(inLo)}–${fmtMoney(inHi)}${
          outLo != null && outHi != null ? ` · 输出 ${fmtMoney(outLo)}–${fmtMoney(outHi)}` : ""
        }`,
      );
    }
    return parts.join("；");
  })();

  return (
    <div className="rounded-lg border border-slate-200/85 bg-white dark:border-slate-800 dark:bg-slate-950/75">
      {/* Ultra-Compact Single-Line Header + Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-100 bg-slate-50/80 px-2.5 py-1.5 text-[11.5px] dark:border-slate-800/80 dark:bg-slate-900/60">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <SlidersHorizontal className="h-3 w-3 shrink-0 text-blue-600 dark:text-blue-400" />
          <span className="font-bold text-slate-900 dark:text-white">{station.name || stationName}</span>
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">{modelDisplayName}</span>
          {selectedQuote && activeLane && (
            <span className={`inline-flex items-center rounded px-1.5 py-0.2 text-[10.5px] font-semibold ${activeLane.badgeCls}`}>
              {selectedQuote.groupName} · {activeLane.label} · ×{fmtRatio(selectedQuote.groupRatio)}
            </span>
          )}
          {station.hasAnthropic && (
            <span className="inline-flex items-center rounded bg-indigo-50 px-1.5 py-0.2 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              Claude Code原生
            </span>
          )}
          {!isRateGuarded && priceTrend && (
            <span
              className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-[10px] font-semibold tnum ${
                priceTrend.deltaPct < 0
                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : priceTrend.deltaPct > 0
                    ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                    : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
              }`}
              title={`近 ${priceTrend.days} 天该模型输入价（分组未标注）：${fmtMoney(priceTrend.firstPrice)} → ${fmtMoney(priceTrend.lastPrice)} / 百万 Token`}
            >
              {priceTrend.deltaPct < 0 ? (
                <>
                  <TrendingDown className="h-2.5 w-2.5" /> {priceTrend.days}天降{Math.abs(priceTrend.deltaPct)}%
                </>
              ) : priceTrend.deltaPct > 0 ? (
                <>
                  <TrendingUp className="h-2.5 w-2.5" /> {priceTrend.days}天涨{priceTrend.deltaPct}%
                </>
              ) : (
                <>{priceTrend.days}天平稳</>
              )}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
          <button
            type="button"
            onClick={() => appStore.openMiniBrowser(targetId, station.name || stationName)}
            className="inline-flex items-center gap-0.5 rounded bg-blue-50 px-2 py-0.5 font-semibold text-blue-700 hover:bg-blue-600 hover:text-white dark:bg-blue-950/60 dark:text-blue-300"
          >
            <ExternalLink className="h-2.5 w-2.5" /> 开窗
          </button>
          <Link
            href={detailHref}
            className="inline-flex items-center gap-0.5 rounded border border-slate-200/90 bg-white px-2 py-0.5 font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            完整档案 <ArrowUpRight className="h-3 w-3" />
          </Link>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-slate-400 hover:bg-slate-200/70 hover:text-slate-800 dark:hover:bg-slate-800"
          >
            <X className="h-3 w-3" /> 收起
          </button>
        </div>
      </div>

      {/* L-D Rate Guard Banner (prevents contradictory CNY prices when Gate 3 is unverified/conflicting) */}
      {isRateGuarded && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-amber-200/85 bg-amber-50/85 px-2.5 py-1.5 text-[11px] font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/45 dark:text-amber-200">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            <strong>汇率未核实（L-D 拦截）：</strong>
            {rateGuardReason} — 已屏蔽按未核实系数折算的人民币单价与月估试算，请开窗或进充值页核对真实付款币种。
            {truthRangeText && <span className="ml-1 font-normal">{truthRangeText}</span>}
          </span>
        </div>
      )}

      {/* High-Density 12-Col Row: Left 7 cols Cost Breakdown + Group Switcher | Right 5 cols Inline Estimator */}
      <div className="grid grid-cols-1 divide-y divide-slate-100 lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-slate-800/80">
        {/* Left 7 Cols: Cost Breakdown + Formula + Inline Group Switcher */}
        <div className="p-2.5 lg:col-span-7 space-y-2">
          {selectedQuote ? (
            <>
              {/* 4 Compact KPI Cells */}
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 tnum">
                {isSelectedPerCall ? (
                  <div className="col-span-2 rounded-md border border-indigo-100 bg-indigo-50/45 px-2 py-1.5 dark:border-indigo-900/50 dark:bg-indigo-950/30">
                    <div className="flex items-center justify-between text-[10.5px] text-slate-500">
                      <span>按次实付</span>
                      {!isRateGuarded && selectedQuote.callCny && selectedQuote.callCny > 0 ? (
                        <span className="text-[10px] text-indigo-600 dark:text-indigo-300">
                          ¥10≈{Math.floor(10 / selectedQuote.callCny).toLocaleString()}次
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 text-[13.5px] font-bold text-indigo-700 dark:text-indigo-300">
                      {isRateGuarded ? "— 汇率未核实" : `${fmtMoney(selectedQuote.callCny)}/次`}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="rounded-md border border-slate-100 bg-slate-50/75 px-2 py-1.5 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500">
                        <span>输入/百万</span>
                        {inDiff && <span className="font-semibold text-emerald-700 dark:text-emerald-400">{inDiff}</span>}
                      </div>
                      <div className="mt-0.5 flex items-baseline justify-between gap-1">
                        <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                          {isRateGuarded ? "—" : fmtMoney(selectedQuote.inputCny)}
                        </span>
                        <span className="truncate text-[10px] text-slate-400">
                          {official.inCny != null ? `官${fmtMoney(official.inCny)}` : ""}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-md border border-slate-100 bg-slate-50/75 px-2 py-1.5 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500">
                        <span>输出/百万</span>
                        {outDiff && <span className="font-semibold text-emerald-700 dark:text-emerald-400">{outDiff}</span>}
                      </div>
                      <div className="mt-0.5 flex items-baseline justify-between gap-1">
                        <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                          {isRateGuarded ? "—" : fmtMoney(selectedQuote.outputCny)}
                        </span>
                        <span className="truncate text-[10px] text-slate-400">
                          {official.outCny != null ? `官${fmtMoney(official.outCny)}` : ""}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-md border border-slate-100 bg-slate-50/75 px-2 py-1.5 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500">
                        <span>缓存读取</span>
                        {cacheDiff && <span className="font-semibold text-blue-600 dark:text-blue-400">{cacheDiff}</span>}
                      </div>
                      <div className="mt-0.5 flex items-baseline justify-between gap-1">
                        <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                          {isRateGuarded
                            ? "—"
                            : selectedQuote.cacheCny != null
                              ? fmtMoney(selectedQuote.cacheCny)
                              : "未标明"}
                        </span>
                        <span className="truncate text-[10px] text-slate-400">
                          {official.cacheCny != null ? `官${fmtMoney(official.cacheCny)}` : ""}
                        </span>
                      </div>
                    </div>
                  </>
                )}

                <div
                  className={`rounded-md border border-slate-100 bg-slate-50/75 px-2 py-1.5 dark:border-slate-800 dark:bg-slate-900/60 ${
                    isSelectedPerCall ? "col-span-2" : ""
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500">
                    <span>充值折算</span>
                    <span className="font-mono text-slate-400">×{fmtRatio(selectedQuote.groupRatio)}</span>
                  </div>
                  <div className="mt-0.5 flex items-baseline justify-between gap-1">
                    <span className={`text-[12.5px] font-bold ${isRateGuarded ? "text-amber-700 dark:text-amber-400" : "text-slate-900 dark:text-white"}`}>
                      {isRateGuarded
                        ? "未核实"
                        : tp != null && tp > 0
                          ? `¥${Number(tp.toFixed(2))}=$1`
                          : "未公开"}
                    </span>
                    <span className="truncate text-[10px] text-slate-400">
                      {!isRateGuarded && station.offPct != null ? fmtDiscountZh(station.offPct) : ""}
                    </span>
                  </div>
                </div>
              </div>

              {/* Compact 1-Line Formula + Group Note */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded bg-blue-50/55 px-2 py-1 text-[10.5px] text-slate-600 tnum dark:bg-blue-950/30 dark:text-slate-300">
                <span className="font-semibold text-blue-700 dark:text-blue-300">公式</span>
                {isRateGuarded ? (
                  <span>站内标价 × 实际充值汇率（待核实）× 分组倍率 ×{fmtRatio(selectedQuote.groupRatio)}</span>
                ) : tp != null && tp > 0 ? (
                  <span>
                    标价 × <b>¥{Number(tp.toFixed(2))}=$1</b> × <b>×{fmtRatio(selectedQuote.groupRatio)}</b> = 实付
                    {station.topupNote ? `（${station.topupNote}）` : ""}
                  </span>
                ) : (
                  <span>标价 × 基准折算 × <b>×{fmtRatio(selectedQuote.groupRatio)}</b>（未公开充值折价）</span>
                )}
                {selectedGroupMeta &&
                  ((selectedGroupMeta.caveats && selectedGroupMeta.caveats.length > 0) || selectedGroupMeta.desc) && (
                    <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      {[...(selectedGroupMeta.caveats ?? []).map(formatCaveatZh), selectedGroupMeta.desc?.trim() || ""]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
              </div>
            </>
          ) : (
            <div className="rounded bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-500 dark:bg-slate-900">
              该站点暂未返回该模型的结构化分项单价。
            </div>
          )}

          {/* Compact Inline Group Switcher Chips (zero wasted 3-col box when only 1-2 groups) */}
          {quotes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5 tnum">
              <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-slate-500">
                <Layers className="h-3 w-3 text-blue-500" />
                <span>全部渠道({quotes.length})</span>
              </span>
              {quotes.map((q) => {
                const qKey = `${q.groupName}::${q.lane}::${q.kind}`;
                const isSelected =
                  selectedQuote != null &&
                  `${selectedQuote.groupName}::${selectedQuote.lane}::${selectedQuote.kind}` === qKey;
                const laneInfo = LANE_META[q.lane] ?? {
                  label: q.lane || "其他",
                  badgeCls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
                };
                const gMeta = groupMetaMap.get(q.groupName.toLowerCase());
                const perCall = q.kind === "call" || (q.callCny != null && q.inputCny == null);
                const priceTxt = isRateGuarded
                  ? "未核实"
                  : perCall
                    ? `${fmtMoney(q.callCny)}/次`
                    : q.isFree || q.monthlyCny === 0
                      ? "免费"
                      : `${fmtMoney(q.monthlyCny)}/月`;

                return (
                  <button
                    key={qKey}
                    type="button"
                    onClick={() => setSelectedQuoteKey(qKey)}
                    title={gMeta?.desc || `${q.groupName} · ${laneInfo.label} · ×${fmtRatio(q.groupRatio)}`}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-all ${
                      isSelected
                        ? "border-blue-500 bg-blue-50/75 text-slate-900 ring-1 ring-blue-500/20 dark:border-blue-500 dark:bg-blue-950/45 dark:text-white"
                        : "border-slate-200/85 bg-slate-50/60 text-slate-700 hover:border-slate-300 hover:bg-white dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-300"
                    }`}
                  >
                    <span className="font-mono font-semibold">{q.groupName}</span>
                    <span className={`rounded px-1 py-0.2 text-[9.5px] font-medium ${laneInfo.badgeCls}`}>
                      {laneInfo.label}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">×{fmtRatio(q.groupRatio)}</span>
                    <span className={`font-semibold ${isRateGuarded ? "text-amber-700 dark:text-amber-400" : "text-rose-600 dark:text-rose-400"}`}>
                      {priceTxt}
                    </span>
                    {!perCall && !isRateGuarded && (
                      <span className="hidden sm:inline text-[10px] text-slate-400">
                        入{fmtMoney(q.inputCny)}/出{fmtMoney(q.outputCny)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right 5 Cols: Ultra-Compact Inline Monthly Estimator */}
        <div className="flex flex-col justify-between p-2.5 lg:col-span-5 tnum">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1 text-[11.5px] font-semibold text-slate-800 dark:text-slate-100">
              <Calculator className="h-3 w-3 text-blue-600 dark:text-blue-400" />
              <span>用量算月费 · 对比官网 API</span>
              <div className="ml-1 inline-flex items-center gap-0.5 text-[10px]">
                {([
                  [20, "轻"],
                  [50, "日"],
                  [150, "重"],
                ] as const).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setRounds(val)}
                    title={`${lbl}度（${val}轮/天）`}
                    className={`rounded px-1.5 py-0.2 font-semibold transition-colors ${
                      rounds === val
                        ? "bg-blue-600 text-white"
                        : "bg-slate-100 text-slate-500 hover:text-slate-800 dark:bg-slate-800 dark:text-slate-400"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-baseline gap-1.5">
              <span className={`text-[15px] font-bold ${isRateGuarded ? "text-amber-700 dark:text-amber-400" : "text-rose-600 dark:text-rose-400"}`}>
                {isRateGuarded ? "— 未核实" : customMonthlyCny != null ? `${fmtMoney(customMonthlyCny)}/月` : "—"}
              </span>
              {!isRateGuarded && customTenText && (
                <span className="rounded bg-slate-100 px-1.5 py-0.2 text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                  {customTenText}
                </span>
              )}
            </div>
          </div>

          <div className="mt-2 space-y-1.5">
            <div className="flex items-center gap-2 text-[11px]">
              <label htmlFor={`rounds-${targetId}`} className="w-[54px] shrink-0 text-slate-500 dark:text-slate-400">
                {isSelectedPerCall ? "每天次数" : "每天轮数"}
              </label>
              <input
                id={`rounds-${targetId}`}
                type="range"
                min={10}
                max={300}
                step={5}
                value={rounds}
                disabled={isRateGuarded}
                onChange={(e) => setRounds(Number(e.target.value))}
                className="h-1.5 flex-1 cursor-pointer appearance-none rounded-lg bg-slate-200 accent-blue-600 disabled:opacity-40 dark:bg-slate-700"
              />
              <span className="w-[54px] shrink-0 text-right font-semibold text-blue-600 dark:text-blue-400">
                {rounds} {isSelectedPerCall ? "次/天" : "轮/天"}
              </span>
            </div>

            {!isSelectedPerCall && (
              <div className="flex items-center gap-2 text-[11px]">
                <label htmlFor={`cache-${targetId}`} className="w-[54px] shrink-0 text-slate-500 dark:text-slate-400">
                  缓存命中
                </label>
                <input
                  id={`cache-${targetId}`}
                  type="range"
                  min={0}
                  max={90}
                  step={5}
                  value={stationCacheMissing ? 0 : cacheHit}
                  disabled={isRateGuarded || stationCacheMissing}
                  title={stationCacheMissing ? "该站未公开缓存价，按未命中计算" : undefined}
                  onChange={(e) => setCacheHit(Number(e.target.value))}
                  className="h-1.5 flex-1 cursor-pointer appearance-none rounded-lg bg-slate-200 accent-blue-600 disabled:opacity-40 dark:bg-slate-700"
                />
                <span className="w-[54px] shrink-0 text-right font-semibold text-blue-600 dark:text-blue-400">
                  {stationCacheMissing ? "未公开" : `${cacheHit}%`}
                </span>
              </div>
            )}
          </div>

          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10.5px] text-slate-400">
            {isRateGuarded ? (
              <span className="text-amber-700 dark:text-amber-400">
                需确认实充比例后方可试算月费（同用量官网 API 约 {officialCustomMonthlyCny != null ? fmtMoney(officialCustomMonthlyCny) : "—"}/月）
              </span>
            ) : officialCustomMonthlyCny != null && customMonthlyCny != null && officialCustomMonthlyCny > 0 ? (
              <span>
                同用量官网 API 约 {fmtMoney(officialCustomMonthlyCny)}/月
                {customMonthlyCny < officialCustomMonthlyCny
                  ? `（省 ${fmtMoney(officialCustomMonthlyCny - customMonthlyCny)}）`
                  : customMonthlyCny > officialCustomMonthlyCny
                    ? `（高 ${fmtMoney(customMonthlyCny - officialCustomMonthlyCny)}）`
                    : ""}
              </span>
            ) : (
              <span>按选定分组与实付折算估算</span>
            )}
            {!isRateGuarded && !isSelectedPerCall && stationCacheMissing && (
              <span>该站未公开缓存价，按未命中计算</span>
            )}
          </div>
        </div>
      </div>

      {/* Ultra-Compact Mirrors Strip (only when >1 mirror domains) */}
      {mirrors.length > 1 && (
        <div
          className={`flex flex-wrap items-center gap-1.5 border-t px-2.5 py-1.5 text-[11px] tnum ${
            highlightMirrors
              ? "border-blue-300 bg-blue-50/40 dark:border-blue-800 dark:bg-blue-950/25"
              : "border-slate-100 bg-slate-50/50 dark:border-slate-800/80 dark:bg-slate-900/40"
          }`}
        >
          <span className="inline-flex items-center gap-1 font-semibold text-indigo-700 dark:text-indigo-300">
            <GitBranch className="h-3 w-3" />
            <span>同源镜像({mirrors.length})</span>
          </span>
          {mirrors.map((m) => {
            const mId = m.siteToken || m.domain;
            const mHref = m.siteToken ? `/s/${encodeURIComponent(m.siteToken)}` : `/site/${encodeURIComponent(m.domain)}`;
            const isCurrent =
              (siteToken && m.siteToken ? m.siteToken === siteToken : false) ||
              m.domain === domain ||
              m.domain === station.domain;
            const secTxt = fmtSecZh(m.medianMs);
            const mMasked = isMaskedDomain(m.domain);
            return (
              <span
                key={mId}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${
                  isCurrent
                    ? "border-blue-300 bg-blue-50/70 dark:border-blue-800 dark:bg-blue-950/40"
                    : "border-slate-200/80 bg-white dark:border-slate-700 dark:bg-slate-900"
                }`}
              >
                <Link href={mHref} className="font-mono font-semibold text-slate-800 hover:text-blue-600 dark:text-slate-100">
                  {m.domain}
                </Link>
                {mMasked && <ShieldCheck className="h-2.5 w-2.5 text-slate-400" />}
                <span className="text-[10px] text-slate-400">
                  {m.uptime30d != null ? `${Math.round(m.uptime30d)}%` : "—"}·{secTxt || "—"}
                </span>
                {m.monthlyCny != null && !isRateGuarded && (
                  <span className="text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                    {fmtMoney(m.monthlyCny)}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => appStore.openMiniBrowser(mId, m.name || m.domain)}
                  className="text-blue-600 hover:text-blue-800 dark:text-blue-400"
                  title={`开窗 ${m.name || m.domain}`}
                >
                  <ExternalLink className="h-2.5 w-2.5" />
                </button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
