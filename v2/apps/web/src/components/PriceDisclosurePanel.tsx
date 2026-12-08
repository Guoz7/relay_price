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
  OFFICIAL_PLAN_CNY,
  savingsPct,
} from "@relay/shared";
import { fetchMarketRowDetail, isMaskedDomain, type MarketRowDetailResponse } from "../lib/api";
import { appStore } from "../lib/store";

interface Props {
  domain: string;
  siteToken?: string;
  stationName: string;
  modelSlug: string;
  modelDisplayName: string;
  activeGroupName?: string;
  highlightMirrors?: boolean;
  onClose: () => void;
}

const LANE_META: Record<string, { label: string; badgeCls: string }> = {
  standard: {
    label: "常规主力",
    badgeCls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  },
  caveat: {
    label: "低价特惠",
    badgeCls: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
  },
  welfare: {
    label: "免费福利",
    badgeCls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  },
};

const CAVEAT_ZH: Record<string, string> = {
  reverse: "疑似逆向/非官渠",
  unofficial: "非官方直连渠道",
  rate_limit: "并发或频率受限",
  ratelimit: "并发或频率受限",
  limited: "额度/并发受限",
  no_cache: "不支持上下文缓存",
  promo: "活动特惠分组",
  vip: "需会员/指定等级",
  unstable: "波动偏高",
  slow: "响应偏慢",
  cc: "可能仅限特定客户端",
  azure: "Azure 渠道(风控较严)",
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
  if (pct > 0) return `省 ${Math.min(99, pct)}%`;
  if (pct === 0) return "与官网接近";
  return `高 ${Math.abs(pct)}%`;
}

export function PriceDisclosurePanel({
  domain,
  siteToken,
  stationName,
  modelSlug,
  modelDisplayName,
  activeGroupName,
  highlightMirrors = false,
  onClose,
}: Props) {
  const [rounds, setRounds] = useState(50);
  const [cacheHit, setCacheHit] = useState(50);
  const [selectedQuoteKey, setSelectedQuoteKey] = useState<string | null>(null);
  const targetId = siteToken || domain;
  const detailHref = siteToken
    ? `/s/${encodeURIComponent(siteToken)}`
    : `/site/${encodeURIComponent(domain)}`;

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

  const customMonthlyCny = useMemo(() => {
    if (!selectedQuote) return null;
    if (isSelectedPerCall) {
      if (selectedQuote.callCny == null) return null;
      return selectedQuote.callCny * rounds * 30;
    }
    return monthlyEstimateCny(
      selectedQuote.inputCny,
      selectedQuote.outputCny,
      selectedQuote.cacheCny,
      rounds,
      cacheHit,
    );
  }, [selectedQuote, isSelectedPerCall, rounds, cacheHit]);

  const officialCustomMonthlyCny = useMemo(() => {
    if (!data?.official || isSelectedPerCall) return null;
    if (data.official.inCny == null) return null;
    return monthlyEstimateCny(
      data.official.inCny,
      data.official.outCny,
      data.official.cacheCny,
      rounds,
      cacheHit,
    );
  }, [data?.official, isSelectedPerCall, rounds, cacheHit]);

  const customTenText = useMemo(() => {
    if (customMonthlyCny == null) return "";
    if (customMonthlyCny === 0) return "0 元免费用";
    if (isSelectedPerCall && selectedQuote?.callCny && selectedQuote.callCny > 0) {
      const calls = Math.floor(10 / selectedQuote.callCny);
      const days = Math.max(1, Math.round(calls / Math.max(1, rounds)));
      return `¥10 可调用约 ${calls.toLocaleString()} 次（约用 ${days} 天）`;
    }
    const raw = fmtTenBudget(customMonthlyCny);
    return raw ? raw.replace("¥10约用", "¥10 可用 ") : "";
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
      <div className="border-t border-slate-200/80 px-5 py-5 dark:border-slate-800">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[13px] font-medium text-blue-600 dark:text-blue-400">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent dark:border-blue-400 dark:border-t-transparent" />
            <span>正在加载 {stationName} 的 {modelDisplayName} 价格拆解与全部分组...</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 dark:hover:bg-slate-800"
            aria-label="收起明细面板"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 animate-pulse">
          <div className="h-40 rounded-xl bg-white/90 p-4 ring-1 ring-slate-200/70 dark:bg-slate-900 dark:ring-slate-800">
            <div className="h-4 w-40 rounded bg-slate-200/80 dark:bg-slate-800" />
            <div className="mt-4 grid grid-cols-3 gap-3">
              <div className="h-14 rounded-lg bg-slate-100 dark:bg-slate-800/70" />
              <div className="h-14 rounded-lg bg-slate-100 dark:bg-slate-800/70" />
              <div className="h-14 rounded-lg bg-slate-100 dark:bg-slate-800/70" />
            </div>
            <div className="mt-3 h-7 w-full rounded-lg bg-slate-100 dark:bg-slate-800/70" />
          </div>
          <div className="h-40 rounded-xl bg-white/90 p-4 ring-1 ring-slate-200/70 dark:bg-slate-900 dark:ring-slate-800">
            <div className="h-4 w-44 rounded bg-slate-200/80 dark:bg-slate-800" />
            <div className="mt-4 space-y-3">
              <div className="h-8 w-full rounded bg-slate-100 dark:bg-slate-800/70" />
              <div className="h-8 w-full rounded bg-slate-100 dark:bg-slate-800/70" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="border-t border-slate-200/80 px-5 py-4 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200/80 bg-rose-50/70 px-4 py-3 text-[13px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          <span>加载价格明细失败：{error instanceof Error ? error.message : "请稍后重试"}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refetch()}
              className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50 dark:bg-slate-900 dark:text-rose-300 dark:ring-rose-800"
            >
              <RefreshCw className="h-3 w-3" /> 重试
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
            >
              收起
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { station, official, mirrors } = data;
  const tp = station.topupPrice;
  const activeLane = selectedQuote ? LANE_META[selectedQuote.lane] ?? {
    label: selectedQuote.lane || "其他渠道",
    badgeCls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  } : null;

  const inDiff = fmtPriceVsOfficial(selectedQuote?.inputCny, official.inCny);
  const outDiff = fmtPriceVsOfficial(selectedQuote?.outputCny, official.outCny);
  const cacheDiff = fmtPriceVsOfficial(selectedQuote?.cacheCny, official.cacheCny);

  return (
    <div className="border-t border-blue-200/70 bg-slate-50/85 px-4 py-4 sm:px-5 dark:border-blue-900/50 dark:bg-slate-900/70">
      {/* Compact Header */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <span className="font-semibold text-slate-900 dark:text-white">{station.name || stationName}</span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="font-mono text-[12px] text-slate-500 dark:text-slate-400">{modelDisplayName}</span>
          {selectedQuote && activeLane && (
            <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium ${activeLane.badgeCls}`}>
              当前分组：{selectedQuote.groupName}（{activeLane.label} · ×{fmtRatio(selectedQuote.groupRatio)}）
            </span>
          )}
          {station.hasAnthropic && (
            <span className="inline-flex items-center rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              支持 Claude Code 原生协议
            </span>
          )}
          {priceTrend && (
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium tnum ${
                priceTrend.deltaPct < 0
                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : priceTrend.deltaPct > 0
                    ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              }`}
              title={`近 ${priceTrend.days} 天月估变化：${fmtMoney(priceTrend.firstPrice)} → ${fmtMoney(priceTrend.lastPrice)}`}
            >
              {priceTrend.deltaPct < 0 ? (
                <>
                  <TrendingDown className="h-3 w-3" /> 近 {priceTrend.days} 天降价 {Math.abs(priceTrend.deltaPct)}%
                </>
              ) : priceTrend.deltaPct > 0 ? (
                <>
                  <TrendingUp className="h-3 w-3" /> 近 {priceTrend.days} 天上涨 {priceTrend.deltaPct}%
                </>
              ) : (
                <>近 {priceTrend.days} 天价格平稳</>
              )}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Link
            href={detailHref}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            完整站点档案 <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <X className="h-3.5 w-3.5" /> 收起
          </button>
        </div>
      </div>

      {/* Main 2-Column Progressive Grid: Left = Cost Breakdown + Official Compare, Right = Interactive Usage Calculator */}
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-12">
        {/* Module 1: Real Cost Breakdown + Official Comparison */}
        <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs lg:col-span-7 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900 dark:text-white">
              <SlidersHorizontal className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>真实成本拆解与官网对照</span>
            </div>
            <span className="text-[11.5px] text-slate-400">
              {isSelectedPerCall ? "单位：人民币 / 次" : "单位：人民币 / 百万 Token（约 60 万汉字）"}
            </span>
          </div>

          {selectedQuote ? (
            <>
              <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4 tnum">
                {isSelectedPerCall ? (
                  <div className="col-span-2 rounded-lg border border-indigo-100 bg-indigo-50/40 p-2.5 dark:border-indigo-900/50 dark:bg-indigo-950/30">
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400">按次实付单价</div>
                    <div className="mt-1 text-[17px] font-semibold text-indigo-700 dark:text-indigo-300">
                      {fmtMoney(selectedQuote.callCny)}
                      <span className="text-[12px] font-normal text-slate-500"> / 次</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      {selectedQuote.callCny && selectedQuote.callCny > 0
                        ? `¥10 可用约 ${Math.floor(10 / selectedQuote.callCny).toLocaleString()} 次`
                        : "按调用次数计费"}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex items-center justify-between gap-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                        <span>输入单价</span>
                        {inDiff && (
                          <span className="rounded bg-emerald-50 px-1 py-0.2 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                            {inDiff}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[15.5px] font-semibold text-slate-900 dark:text-white">
                        {fmtMoney(selectedQuote.inputCny)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        {official.inCny != null ? `官网 ${fmtMoney(official.inCny)}` : "无官网参考"}
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex items-center justify-between gap-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                        <span>输出单价</span>
                        {outDiff && (
                          <span className="rounded bg-emerald-50 px-1 py-0.2 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                            {outDiff}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[15.5px] font-semibold text-slate-900 dark:text-white">
                        {fmtMoney(selectedQuote.outputCny)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        {official.outCny != null ? `官网 ${fmtMoney(official.outCny)}` : "无官网参考"}
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex items-center justify-between gap-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                        <span>缓存读取价</span>
                        {cacheDiff && (
                          <span className="rounded bg-blue-50 px-1 py-0.2 text-[10.5px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                            {cacheDiff}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[15.5px] font-semibold text-slate-900 dark:text-white">
                        {selectedQuote.cacheCny != null ? fmtMoney(selectedQuote.cacheCny) : "未标明"}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        {official.cacheCny != null
                          ? `官网 ${fmtMoney(official.cacheCny)}`
                          : station.verifCacheRate != null
                            ? `实测命中 ${Math.round(station.verifCacheRate * 100)}%`
                            : "长对话重复上下文"}
                      </div>
                    </div>
                  </>
                )}

                <div
                  className={`rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-900/60 ${
                    isSelectedPerCall ? "col-span-2" : ""
                  }`}
                >
                  <div className="text-[11.5px] text-slate-500 dark:text-slate-400">充值折算 / 全站折扣</div>
                  <div className="mt-1 text-[15px] font-semibold text-slate-900 dark:text-white">
                    {tp != null && tp > 0 ? `¥${Number(tp.toFixed(2))}=$1` : "未公开折价"}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {station.offPct != null ? fmtDiscountZh(station.offPct) : `分组倍率 ×${fmtRatio(selectedQuote.groupRatio)}`}
                  </div>
                </div>
              </div>

              {/* Plain-Chinese Cost Formula */}
              <div className="mt-3 rounded-lg bg-blue-50/65 px-3 py-2 text-[12px] leading-relaxed text-slate-700 dark:bg-blue-950/35 dark:text-slate-200 tnum">
                <span className="font-semibold text-blue-700 dark:text-blue-300">实付公式：</span>
                {tp != null && tp > 0 ? (
                  <>
                    站内标价 × 充值折算{" "}
                    <b className="font-semibold text-slate-900 dark:text-white">¥{Number(tp.toFixed(2))}=$1</b> × 分组倍率{" "}
                    <b className="font-semibold text-slate-900 dark:text-white">×{fmtRatio(selectedQuote.groupRatio)}</b>{" "}
                    = 实付人民币
                    {station.topupNote ? (
                      <span className="ml-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                        （{station.topupNote}）
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>
                    站内标价 × 基准折算（该站未公开充值折价）× 分组倍率{" "}
                    <b className="font-semibold text-slate-900 dark:text-white">×{fmtRatio(selectedQuote.groupRatio)}</b>{" "}
                    = 估算实付人民币
                  </>
                )}
              </div>

              {selectedGroupMeta && ((selectedGroupMeta.caveats && selectedGroupMeta.caveats.length > 0) || selectedGroupMeta.desc) && (
                <div className="mt-2.5 flex flex-wrap items-start gap-1.5 rounded-lg border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-[12px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="min-w-0">
                    <span className="font-semibold">当前分组提示：</span>
                    {[
                      ...(selectedGroupMeta.caveats ?? []).map(formatCaveatZh),
                      selectedGroupMeta.desc?.trim() || "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="mt-3 rounded-lg bg-slate-50 p-3 text-[12.5px] text-slate-500 dark:bg-slate-900">
              该站点暂未返回该模型的结构化分项单价。
            </div>
          )}
        </div>

        {/* Module 3: Interactive Personal Usage Estimator Slider */}
        <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs lg:col-span-5 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900 dark:text-white">
              <Calculator className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>按你的用量实时算月费</span>
            </div>
            <div className="flex items-center gap-1 text-[11px]">
              {([
                [20, "轻度"],
                [50, "日常"],
                [150, "重度"],
              ] as const).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setRounds(val)}
                  className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                    rounds === val
                      ? "bg-blue-100 text-blue-700 dark:bg-blue-900/70 dark:text-blue-300"
                      : "bg-slate-100 text-slate-500 hover:text-slate-800 dark:bg-slate-800 dark:text-slate-400"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-3 space-y-3">
            <div>
              <div className="flex items-center justify-between text-[12px]">
                <label htmlFor={`rounds-${targetId}`} className="font-medium text-slate-600 dark:text-slate-300">
                  {isSelectedPerCall ? "每天调用几次" : "每天聊几轮"}
                </label>
                <span className="font-semibold text-blue-600 tnum dark:text-blue-400">
                  {rounds} {isSelectedPerCall ? "次/天" : "轮/天"}
                </span>
              </div>
              <input
                id={`rounds-${targetId}`}
                type="range"
                min={10}
                max={300}
                step={5}
                value={rounds}
                onChange={(e) => setRounds(Number(e.target.value))}
                className="mt-1 h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-200 accent-blue-600 dark:bg-slate-700"
              />
              <div className="mt-0.5 flex justify-between text-[10.5px] text-slate-400 tnum">
                <span>10 轮</span>
                <span>50 轮(默认)</span>
                <span>150 轮</span>
                <span>300 轮</span>
              </div>
            </div>

            {!isSelectedPerCall && (
              <div>
                <div className="flex items-center justify-between text-[12px]">
                  <label htmlFor={`cache-${targetId}`} className="font-medium text-slate-600 dark:text-slate-300">
                    长对话缓存命中率
                  </label>
                  <span className="font-semibold text-blue-600 tnum dark:text-blue-400">{cacheHit}%</span>
                </div>
                <input
                  id={`cache-${targetId}`}
                  type="range"
                  min={0}
                  max={90}
                  step={5}
                  value={cacheHit}
                  onChange={(e) => setCacheHit(Number(e.target.value))}
                  className="mt-1 h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-200 accent-blue-600 dark:bg-slate-700"
                />
                <div className="mt-0.5 flex justify-between text-[10.5px] text-slate-400 tnum">
                  <span>0% (单轮短问)</span>
                  <span>50% (默认)</span>
                  <span>90% (写代码长上下文)</span>
                </div>
              </div>
            )}
          </div>

          <div className="mt-3.5 rounded-xl border border-rose-100/90 bg-gradient-to-r from-rose-50/70 to-amber-50/40 px-3.5 py-2.5 tnum dark:border-rose-900/50 dark:from-rose-950/35 dark:to-slate-900">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="text-[12.5px] text-slate-700 dark:text-slate-200">
                按你的习惯每月大约花
                <span className="ml-1.5 text-[19px] font-semibold text-rose-600 dark:text-rose-400">
                  {customMonthlyCny != null ? fmtMoney(customMonthlyCny) : "—"}
                </span>
              </div>
              {customTenText && (
                <span className="rounded-md bg-white/90 px-2 py-0.5 text-[12px] font-semibold text-slate-800 ring-1 ring-slate-200/70 dark:bg-slate-900 dark:text-slate-100 dark:ring-slate-700">
                  {customTenText}
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
              {officialCustomMonthlyCny != null && customMonthlyCny != null && officialCustomMonthlyCny > 0 ? (
                <span>
                  同用量官网 API 约 {fmtMoney(officialCustomMonthlyCny)}/月
                  {customMonthlyCny < officialCustomMonthlyCny
                    ? `（省 ${fmtMoney(officialCustomMonthlyCny - customMonthlyCny)}）`
                    : ""}
                </span>
              ) : customMonthlyCny != null && customMonthlyCny < OFFICIAL_PLAN_CNY ? (
                <span>比 ¥{OFFICIAL_PLAN_CNY}/月官方会员省 {fmtMoney(OFFICIAL_PLAN_CNY - customMonthlyCny)}</span>
              ) : null}
              {!isSelectedPerCall && selectedQuote && selectedQuote.cacheCny == null && (
                <span className="text-slate-400">· 未公开缓存价，暂按常规 1 折估算</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Module 2: All Channel Groups Comparison Switcher */}
      {quotes.length > 0 && (
        <div className="mt-3.5 rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs dark:border-slate-800 dark:bg-slate-950/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900 dark:text-white">
              <Layers className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>该站全部分组报价横向对比（共 {quotes.length} 个渠道）</span>
            </div>
            <span className="text-[11.5px] text-slate-400">点击任意分组卡片可切换上方拆解与月费试算</span>
          </div>

          <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {quotes.map((q) => {
              const qKey = `${q.groupName}::${q.lane}::${q.kind}`;
              const isSelected =
                selectedQuote != null &&
                `${selectedQuote.groupName}::${selectedQuote.lane}::${selectedQuote.kind}` === qKey;
              const laneInfo = LANE_META[q.lane] ?? {
                label: q.lane || "其他渠道",
                badgeCls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
              };
              const gMeta = groupMetaMap.get(q.groupName.toLowerCase());
              const caveats = (gMeta?.caveats ?? []).map(formatCaveatZh).filter(Boolean);
              const perCall = q.kind === "call" || (q.callCny != null && q.inputCny == null);

              return (
                <button
                  key={qKey}
                  type="button"
                  onClick={() => setSelectedQuoteKey(qKey)}
                  className={`flex flex-col justify-between rounded-xl border p-3 text-left transition-all tnum ${
                    isSelected
                      ? "border-blue-500 bg-blue-50/45 ring-2 ring-blue-500/15 dark:border-blue-500/80 dark:bg-blue-950/35"
                      : "border-slate-200/80 bg-slate-50/40 hover:border-slate-300 hover:bg-white dark:border-slate-800 dark:bg-slate-900/50 dark:hover:border-slate-700"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[13px] font-semibold text-slate-900 dark:text-white">
                          {q.groupName}
                        </span>
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium ${laneInfo.badgeCls}`}>
                          {laneInfo.label}
                        </span>
                      </div>
                      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        ×{fmtRatio(q.groupRatio)}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-baseline justify-between gap-1.5">
                      {perCall ? (
                        <span className="text-[14px] font-semibold text-indigo-700 dark:text-indigo-300">
                          {fmtMoney(q.callCny)}/次
                        </span>
                      ) : (
                        <span className="text-[13.5px] font-semibold text-rose-600 dark:text-rose-400">
                          {q.isFree || q.monthlyCny === 0 ? "月估 ¥0" : `月估 ${fmtMoney(q.monthlyCny)}`}
                        </span>
                      )}
                      {!perCall && (
                        <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                          入 {fmtMoney(q.inputCny)} / 出 {fmtMoney(q.outputCny)}
                        </span>
                      )}
                    </div>

                    {!perCall && q.cacheCny != null && (
                      <div className="mt-0.5 text-[11px] text-blue-600 dark:text-blue-400">
                        缓存读取 {fmtMoney(q.cacheCny)} / 百万 Token
                      </div>
                    )}
                  </div>

                  {(caveats.length > 0 || q.isAnomaly || gMeta?.desc) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-slate-200/60 pt-1.5 text-[11px] dark:border-slate-800">
                      {q.isAnomaly && (
                        <span className="rounded bg-rose-50 px-1.5 py-0.5 font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                          报价异常·请核实
                        </span>
                      )}
                      {caveats.slice(0, 3).map((cv) => (
                        <span
                          key={cv}
                          className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                        >
                          {cv}
                        </span>
                      ))}
                      {caveats.length === 0 && gMeta?.desc && (
                        <span className="truncate text-slate-500 dark:text-slate-400" title={gMeta.desc}>
                          {gMeta.desc}
                        </span>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Module 4: Collapsed Same-Brand Mirror Domains Drawer */}
      {mirrors.length > 1 && (
        <div
          className={`mt-3.5 rounded-xl border bg-white p-4 shadow-2xs dark:bg-slate-950/60 ${
            highlightMirrors
              ? "border-blue-400 ring-2 ring-blue-500/15 dark:border-blue-600"
              : "border-slate-200/80 dark:border-slate-800"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900 dark:text-white">
              <GitBranch className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>同源镜像域名（共 {mirrors.length} 个已收录域名）</span>
            </div>
            <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
              默认折叠避免刷屏，所有收录域名与报价完整保留，可在高级筛选关闭折叠
            </span>
          </div>

          <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 tnum">
            {mirrors.map((m) => {
              const mId = m.siteToken || m.domain;
              const mHref = m.siteToken
                ? `/s/${encodeURIComponent(m.siteToken)}`
                : `/site/${encodeURIComponent(m.domain)}`;
              const isCurrent =
                (siteToken && m.siteToken ? m.siteToken === siteToken : false) ||
                m.domain === domain ||
                m.domain === station.domain;
              const secTxt = fmtSecZh(m.medianMs);
              const mMasked = isMaskedDomain(m.domain);
              return (
                <div
                  key={mId}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12px] ${
                    isCurrent
                      ? "border-blue-200 bg-blue-50/45 dark:border-blue-900/70 dark:bg-blue-950/30"
                      : "border-slate-200/75 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-900/40"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <Link
                        href={mHref}
                        className="truncate font-mono font-semibold text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                      >
                        {m.domain}
                      </Link>
                      {mMasked && (
                        <span
                          className="inline-flex shrink-0 items-center text-slate-400/90 dark:text-slate-500"
                          title="域名已防搬运脱敏，点站内开窗或复制接口地址时自动解锁完整地址"
                        >
                          <ShieldCheck className="h-3 w-3" />
                        </span>
                      )}
                      {isCurrent && (
                        <span className="shrink-0 rounded bg-blue-100 px-1.5 py-0.2 text-[10px] font-medium text-blue-700 dark:bg-blue-900/70 dark:text-blue-300">
                          当前
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>30天 {m.uptime30d != null ? `${Math.round(m.uptime30d)}%` : "—"}</span>
                      <span>·</span>
                      <span>{secTxt || "—"}</span>
                      <span>·</span>
                      <span className="font-medium text-rose-600 dark:text-rose-400">
                        {m.monthlyCny != null ? `月估 ${fmtMoney(m.monthlyCny)}` : "无该模型价"}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => appStore.openMiniBrowser(mId, m.name || m.domain)}
                      className="rounded-md bg-blue-50 p-1.5 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                      title={`小窗打开 ${m.name || m.domain}`}
                      aria-label={`小窗打开 ${m.name || m.domain}`}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                    <Link
                      href={mHref}
                      className="rounded-md border border-slate-200/80 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    >
                      详情
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Compact Bottom Quick Action Footer */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px]">
        <span className="text-[11.5px] text-slate-400">
          以上报价按人民币统一折算，实际下单前可在站点档案核对最新渠道分组与接口配置
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => appStore.openMiniBrowser(targetId, station.name || stationName)}
            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 font-medium text-blue-700 hover:bg-blue-600 hover:text-white dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-600 dark:hover:text-white"
          >
            <ExternalLink className="h-3 w-3" /> 站内开窗试水
          </button>
          <Link
            href={detailHref}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            完整站点档案 ↗
          </Link>
        </div>
      </div>
    </div>
  );
}
