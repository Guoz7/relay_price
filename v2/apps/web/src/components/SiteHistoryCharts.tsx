import { useId, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Crown,
  Lock,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
  XCircle,
  Zap,
} from "lucide-react";
import { fmtMoney, fmtSecZh, formatRelativeTime } from "@relay/shared";
import type {
  SiteHealthPoint,
  SiteHistoryResponse,
  SiteHistoryVerificationItem,
} from "../lib/api";
import { appStore } from "../lib/store";

export interface SiteHistoryChartsProps {
  history: SiteHistoryResponse;
  onUpgradeClick?: () => void;
}

const VERIF_SOURCE_LABELS: Record<string, string> = {
  agentied: "本站探针实测",
  tokenscanai: "TokenAPI Scan 红黑榜",
  relaypulse: "RelayPulse 真Token拨测",
  chunduai: "纯度AI 验真榜",
  aisuce: "Ai速测 评测榜",
  apijiance: "绿光API检测",
  welfare_hub: "公益站 6h 巡检",
  hvoyai: "HvoyAI 禾维实测",
  aiapipk: "AIAPIPK 盲测",
  routerhubs: "RouterHubs 监测",
  helpaio: "HelpAIO 实测",
  veridrop: "Veridrop 检测",
};

function formatCacheRatePct(rate: number | null): string {
  if (rate == null || !Number.isFinite(rate)) return "—";
  const pct = rate <= 1 ? rate * 100 : rate;
  return `${Math.round(pct * 10) / 10}%`;
}

function medianOf(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const a = sorted[mid - 1];
  const b = sorted[mid];
  return a != null && b != null ? (a + b) / 2 : null;
}

function pickTickIndices(length: number, maxTicks: number): number[] {
  if (length <= 0) return [];
  if (length <= maxTicks) return Array.from({ length }, (_, i) => i);
  const out = new Set<number>([0, length - 1]);
  const steps = Math.max(1, maxTicks - 1);
  for (let i = 1; i < steps; i++) {
    out.add(Math.round((i / steps) * (length - 1)));
  }
  return Array.from(out).sort((a, b) => a - b);
}

function getUptimePalette(uptimePct: number | null): {
  barFill: string;
  barHoverFill: string;
  badgeCls: string;
  label: string;
} {
  if (uptimePct == null) {
    return {
      barFill: "#94a3b8",
      barHoverFill: "#64748b",
      badgeCls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
      label: "暂无采样",
    };
  }
  if (uptimePct >= 98) {
    return {
      barFill: "#10b981",
      barHoverFill: "#059669",
      badgeCls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
      label: "稳定 ≥98%",
    };
  }
  if (uptimePct >= 90) {
    return {
      barFill: "#f59e0b",
      barHoverFill: "#d97706",
      badgeCls: "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
      label: "轻微波动 90–98%",
    };
  }
  return {
    barFill: "#ef4444",
    barHoverFill: "#dc2626",
    badgeCls: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
    label: "异常 <90%",
  };
}

function PriceTrendChart({
  priceSeries,
  isFree,
  hiddenPricePoints,
}: {
  priceSeries: SiteHistoryResponse["priceSeries"];
  isFree: boolean;
  hiddenPricePoints: number;
}) {
  const gradId = useId().replace(/:/g, "");
  const [selectedSlug, setSelectedSlug] = useState<string>("");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const activeSeries = useMemo(() => {
    if (priceSeries.length === 0) return null;
    return priceSeries.find((s) => s.modelSlug === selectedSlug) ?? priceSeries[0] ?? null;
  }, [priceSeries, selectedSlug]);

  const points = activeSeries?.points ?? [];
  const stats = useMemo(() => {
    if (points.length === 0) return null;
    let minPt = points[0]!;
    let maxPt = points[0]!;
    for (const p of points) {
      if (p.price < minPt.price) minPt = p;
      if (p.price > maxPt.price) maxPt = p;
    }
    const firstPt = points[0]!;
    const lastPt = points[points.length - 1]!;
    const deltaPct =
      firstPt.price > 0 ? Math.round(((lastPt.price - firstPt.price) / firstPt.price) * 1000) / 10 : null;
    return { minPt, maxPt, firstPt, lastPt, deltaPct };
  }, [points]);

  const W = 680;
  const H = 220;
  const pad = { top: 20, right: 18, bottom: 30, left: 60 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const coords = useMemo(() => {
    if (points.length === 0 || !stats) {
      return { yMin: 0, yMax: 1, yTicks: [] as number[], items: [] as Array<{ x: number; y: number; day: string; price: number }> };
    }
    const rawMin = stats.minPt.price;
    const rawMax = stats.maxPt.price;
    const span = rawMax - rawMin;
    const margin = span > 0 ? span * 0.14 : Math.max(rawMax * 0.15, 0.05);
    const yMin = Math.max(0, rawMin - margin);
    const yMax = rawMax + margin;
    const ySpan = Math.max(1e-6, yMax - yMin);

    const yTicks = [0, 0.33, 0.66, 1].map((t) => yMin + ySpan * (1 - t));
    const items = points.map((pt, idx) => {
      const x =
        points.length === 1
          ? pad.left + plotW / 2
          : pad.left + (idx / (points.length - 1)) * plotW;
      const y = pad.top + (1 - (pt.price - yMin) / ySpan) * plotH;
      return { x, y, day: pt.day, price: pt.price };
    });

    return { yMin, yMax, yTicks, items };
  }, [points, stats, plotW, plotH, pad.left, pad.top]);

  const linePath = useMemo(() => {
    if (coords.items.length === 0) return "";
    if (coords.items.length === 1) {
      const only = coords.items[0]!;
      return `M ${pad.left} ${only.y.toFixed(1)} L ${W - pad.right} ${only.y.toFixed(1)}`;
    }
    return coords.items
      .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(" ");
  }, [coords.items, pad.left, pad.right, W]);

  const areaPath = useMemo(() => {
    if (coords.items.length === 0) return "";
    const baselineY = (pad.top + plotH).toFixed(1);
    if (coords.items.length === 1) {
      const only = coords.items[0]!;
      return `M ${pad.left} ${only.y.toFixed(1)} L ${W - pad.right} ${only.y.toFixed(1)} L ${W - pad.right} ${baselineY} L ${pad.left} ${baselineY} Z`;
    }
    const first = coords.items[0]!;
    const last = coords.items[coords.items.length - 1]!;
    return `${linePath} L ${last.x.toFixed(1)} ${baselineY} L ${first.x.toFixed(1)} ${baselineY} Z`;
  }, [coords.items, linePath, pad.left, pad.right, pad.top, plotH, W]);

  const xTickIndices = useMemo(() => pickTickIndices(coords.items.length, 6), [coords.items.length]);
  const hovered = hoverIdx != null ? coords.items[hoverIdx] ?? null : null;
  const hoverPrev = hoverIdx != null && hoverIdx > 0 ? coords.items[hoverIdx - 1] ?? null : null;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              历史输入价格走势（每百万 Token · 元）
            </h3>
            <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 tnum">
              {isFree ? `近 ${Math.max(points.length, 0)} 天窗口（免费版最多 3 天）` : `近 ${points.length} 天曲线`}
            </span>
            {isFree && hiddenPricePoints > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 tnum">
                <Lock className="h-3 w-3" /> 已折叠 {hiddenPricePoints} 个历史点
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            追踪本站按日采样输入单价波动，快速识别暗中涨价或降价促销节点
          </p>
        </div>

        {/* Model Switcher Capsules */}
        {priceSeries.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {priceSeries.map((s) => {
              const isActive = s.modelSlug === activeSeries?.modelSlug;
              return (
                <button
                  key={s.modelSlug}
                  type="button"
                  onClick={() => {
                    setSelectedSlug(s.modelSlug);
                    setHoverIdx(null);
                  }}
                  className={`rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition-colors tnum ${
                    isActive
                      ? "bg-blue-600 text-white shadow-xs"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                  }`}
                >
                  {s.label || s.modelSlug}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* KPI Callout Strip */}
      {stats && (
        <div className="mt-3 grid grid-cols-3 gap-2.5 tnum">
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="text-[11px] text-slate-500">当前最新价</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                {fmtMoney(stats.lastPt.price)}
              </span>
              {stats.deltaPct != null && stats.deltaPct !== 0 && (
                <span
                  className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-bold ${
                    stats.deltaPct > 0
                      ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                      : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  }`}
                >
                  {stats.deltaPct > 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                  {stats.deltaPct > 0 ? `+${stats.deltaPct}%` : `${stats.deltaPct}%`}
                </span>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="text-[11px] text-slate-500">区间最低</div>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span className="text-sm font-extrabold text-emerald-700 dark:text-emerald-400">
                {fmtMoney(stats.minPt.price)}
              </span>
              <span className="text-[10.5px] text-slate-400">{stats.minPt.day.slice(5)}</span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="text-[11px] text-slate-500">区间最高</div>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span className="text-sm font-extrabold text-rose-700 dark:text-rose-400">
                {fmtMoney(stats.maxPt.price)}
              </span>
              <span className="text-[10.5px] text-slate-400">{stats.maxPt.day.slice(5)}</span>
            </div>
          </div>
        </div>
      )}

      {/* SVG Line Chart */}
      {coords.items.length > 0 ? (
        <div
          className="relative mt-3 select-none"
          onMouseLeave={() => setHoverIdx(null)}
        >
          {hovered && (
            <div
              className="pointer-events-none absolute top-1 z-10 -translate-x-1/2 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] shadow-md backdrop-blur-xs dark:border-slate-700 dark:bg-slate-900/95 tnum"
              style={{
                left: `${Math.min(86, Math.max(14, (hovered.x / W) * 100))}%`,
              }}
            >
              <div className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">{hovered.day}</div>
              <div className="font-extrabold text-slate-900 dark:text-white">
                {fmtMoney(hovered.price)} <span className="font-normal text-slate-400">/ 1M 输入</span>
              </div>
              {hoverPrev && hoverPrev.price > 0 && (
                <div className="text-[10px] text-slate-500">
                  较前日{" "}
                  {(() => {
                    const diff = Math.round(((hovered.price - hoverPrev.price) / hoverPrev.price) * 1000) / 10;
                    return diff === 0 ? "持平" : diff > 0 ? `+${diff}%` : `${diff}%`;
                  })()}
                </div>
              )}
            </div>
          )}

          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="h-52 w-full overflow-visible sm:h-56"
            role="img"
            aria-label={`${activeSeries?.label ?? "模型"}历史价格走势图`}
          >
            <defs>
              <linearGradient id={`priceArea-${gradId}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2563eb" stopOpacity={0.28} />
                <stop offset="100%" stopColor="#2563eb" stopOpacity={0.02} />
              </linearGradient>
            </defs>

            {/* Horizontal Y gridlines */}
            {coords.yTicks.map((tickVal, idx) => {
              const y = pad.top + (idx / Math.max(1, coords.yTicks.length - 1)) * plotH;
              return (
                <g key={idx}>
                  <line
                    x1={pad.left}
                    y1={y}
                    x2={W - pad.right}
                    y2={y}
                    stroke="currentColor"
                    className="text-slate-200/80 dark:text-slate-800"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={pad.left - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-slate-400 font-mono text-[10px]"
                  >
                    {fmtMoney(tickVal)}
                  </text>
                </g>
              );
            })}

            {/* Area Fill & Price Polyline */}
            <path d={areaPath} fill={`url(#priceArea-${gradId})`} />
            <path
              d={linePath}
              fill="none"
              stroke="#2563eb"
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* X-axis Date Labels */}
            {xTickIndices.map((idx) => {
              const item = coords.items[idx];
              if (!item) return null;
              return (
                <text
                  key={idx}
                  x={item.x}
                  y={H - 8}
                  textAnchor="middle"
                  className="fill-slate-400 font-mono text-[10px]"
                >
                  {item.day.slice(5)}
                </text>
              );
            })}

            {/* Data Dots (subtle for sparse data + always mark latest & hovered) */}
            {coords.items.map((item, idx) => {
              const isLatest = idx === coords.items.length - 1;
              const isHovered = idx === hoverIdx;
              const showDot = coords.items.length <= 32 || isLatest || isHovered;
              if (!showDot) return null;
              return (
                <g key={item.day}>
                  {isHovered && (
                    <line
                      x1={item.x}
                      y1={pad.top}
                      x2={item.x}
                      y2={pad.top + plotH}
                      stroke="#3b82f6"
                      strokeWidth={1}
                      strokeDasharray="3 3"
                      opacity={0.65}
                    />
                  )}
                  <circle
                    cx={item.x}
                    cy={item.y}
                    r={isHovered ? 5.5 : isLatest ? 4 : 2.5}
                    className={
                      isHovered
                        ? "fill-blue-600 stroke-white dark:stroke-slate-900"
                        : isLatest
                          ? "fill-blue-600 stroke-white dark:stroke-slate-900"
                          : "fill-blue-500/80"
                    }
                    strokeWidth={isHovered || isLatest ? 2 : 0}
                  />
                </g>
              );
            })}

            {/* Full-height invisible hover columns for 1:1 responsive precision */}
            {coords.items.map((item, idx) => {
              const prevX = idx > 0 ? coords.items[idx - 1]!.x : pad.left;
              const nextX = idx < coords.items.length - 1 ? coords.items[idx + 1]!.x : W - pad.right;
              const leftBound = idx === 0 ? pad.left : (prevX + item.x) / 2;
              const rightBound = idx === coords.items.length - 1 ? W - pad.right : (item.x + nextX) / 2;
              return (
                <rect
                  key={item.day}
                  x={leftBound}
                  y={pad.top}
                  width={Math.max(4, rightBound - leftBound)}
                  height={plotH}
                  fill="transparent"
                  className="cursor-crosshair"
                  onMouseEnter={() => setHoverIdx(idx)}
                />
              );
            })}
          </svg>
        </div>
      ) : (
        <div className="mt-3 rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-400 dark:border-slate-800">
          暂无该站点的按日价格走势样本（新收录站点或快照降级期间仅展示下方稳定性与验真曲线）
        </div>
      )}
    </section>
  );
}

function HealthHeartbeatChart({
  healthSeries,
  isFree,
  hiddenHealthDays,
}: {
  healthSeries: SiteHealthPoint[];
  isFree: boolean;
  hiddenHealthDays: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const summary = useMemo(() => {
    const uptimes = healthSeries
      .map((d) => d.uptimePct)
      .filter((v): v is number => v != null && Number.isFinite(v));
    const latencies = healthSeries
      .map((d) => d.p50Ms)
      .filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
    const avgUptime =
      uptimes.length > 0
        ? Math.round((uptimes.reduce((s, v) => s + v, 0) / uptimes.length) * 10) / 10
        : null;
    const medianLatencyMs = medianOf(latencies);
    return { avgUptime, medianLatencyMs };
  }, [healthSeries]);

  const W = 680;
  const H = 205;
  const pad = { top: 22, right: 48, bottom: 28, left: 44 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const geometry = useMemo(() => {
    if (healthSeries.length === 0) {
      return { bars: [] as Array<{ x: number; w: number; y: number; h: number; pt: SiteHealthPoint; centerX: number; latY: number | null }>, latPath: "", maxLatency: 1000 };
    }
    const maxLatRaw = Math.max(
      200,
      ...healthSeries.map((d) => (d.p50Ms != null && d.p50Ms > 0 ? d.p50Ms : 0)),
    );
    const maxLatency = Math.ceil((maxLatRaw * 1.15) / 100) * 100;

    const slotW = plotW / healthSeries.length;
    const barW = Math.min(34, Math.max(4, slotW * 0.66));

    const bars = healthSeries.map((pt, idx) => {
      const centerX = pad.left + idx * slotW + slotW / 2;
      const x = centerX - barW / 2;
      const pct = pt.uptimePct != null ? Math.max(0, Math.min(100, pt.uptimePct)) : null;
      const rawH = pct != null ? (pct / 100) * plotH : 4;
      const h = pct === 0 ? 4 : Math.max(3, rawH);
      const y = pad.top + plotH - h;
      const latY =
        pt.p50Ms != null && pt.p50Ms > 0
          ? pad.top + (1 - Math.min(1, pt.p50Ms / maxLatency)) * plotH
          : null;
      return { x, w: barW, y, h, pt, centerX, latY };
    });

    const latPts = bars.filter((b): b is typeof b & { latY: number } => b.latY != null);
    const latPath =
      latPts.length >= 2
        ? latPts.map((b, i) => `${i === 0 ? "M" : "L"} ${b.centerX.toFixed(1)} ${b.latY.toFixed(1)}`).join(" ")
        : "";

    return { bars, latPath, maxLatency };
  }, [healthSeries, plotW, plotH, pad.left, pad.top]);

  const xTicks = useMemo(() => pickTickIndices(geometry.bars.length, 6), [geometry.bars.length]);
  const hoveredBar = hoverIdx != null ? geometry.bars[hoverIdx] ?? null : null;
  const avgPalette = getUptimePalette(summary.avgUptime);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
              <Activity className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              30 天稳定性心跳柱状图 &amp; 延迟趋势
            </h3>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300 tnum">
              {isFree ? "24h 窗口（免费版）" : `近 ${healthSeries.length} 天`}
            </span>
            {isFree && hiddenHealthDays > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 tnum">
                <Lock className="h-3 w-3" /> 另有 {hiddenHealthDays} 天心跳锁定
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            按日可用率柱状分布（绿 ≥98% · 黄 90–98% · 红 &lt;90%）叠加中位延迟折线
          </p>
        </div>

        {/* Summary & Median Latency Badges */}
        <div className="flex flex-wrap items-center gap-2 tnum">
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-bold ${avgPalette.badgeCls}`}>
            平均可用率 {summary.avgUptime != null ? `${summary.avgUptime}%` : "—"}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-[11.5px] font-bold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
            <Clock className="h-3.5 w-3.5" />
            中位延迟{" "}
            {summary.medianLatencyMs != null
              ? `${fmtSecZh(summary.medianLatencyMs)} (${Math.round(summary.medianLatencyMs)}ms)`
              : "待采样"}
          </span>
        </div>
      </div>

      {geometry.bars.length > 0 ? (
        <div
          className="relative mt-3 select-none"
          onMouseLeave={() => setHoverIdx(null)}
        >
          {hoveredBar && (
            <div
              className="pointer-events-none absolute top-1 z-10 -translate-x-1/2 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] shadow-md backdrop-blur-xs dark:border-slate-700 dark:bg-slate-900/95 tnum"
              style={{
                left: `${Math.min(84, Math.max(16, (hoveredBar.centerX / W) * 100))}%`,
              }}
            >
              <div className="font-mono text-[10.5px] text-slate-500">{hoveredBar.pt.day}</div>
              <div className="font-extrabold text-slate-900 dark:text-white">
                可用率 {hoveredBar.pt.uptimePct != null ? `${hoveredBar.pt.uptimePct}%` : "—"}
                {hoveredBar.pt.checksTotal > 0 && (
                  <span className="ml-1 font-normal text-slate-400">
                    ({hoveredBar.pt.checksOk}/{hoveredBar.pt.checksTotal})
                  </span>
                )}
              </div>
              <div className="text-[10.5px] text-indigo-600 dark:text-indigo-400">
                中位延迟{" "}
                {hoveredBar.pt.p50Ms != null
                  ? `${fmtSecZh(hoveredBar.pt.p50Ms)} (${Math.round(hoveredBar.pt.p50Ms)}ms)`
                  : "—"}
                {hoveredBar.pt.p90Ms != null ? ` · P90 ${Math.round(hoveredBar.pt.p90Ms)}ms` : ""}
              </div>
            </div>
          )}

          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="h-48 w-full overflow-visible sm:h-52"
            role="img"
            aria-label="30天稳定性心跳柱状图与延迟趋势"
          >
            {/* Left Y-axis ticks for Uptime % */}
            {[100, 98, 90, 50, 0].map((pct) => {
              const y = pad.top + (1 - pct / 100) * plotH;
              const isThreshold = pct === 98 || pct === 90;
              return (
                <g key={pct}>
                  <line
                    x1={pad.left}
                    y1={y}
                    x2={W - pad.right}
                    y2={y}
                    stroke={pct === 98 ? "#10b981" : pct === 90 ? "#f59e0b" : "currentColor"}
                    className={isThreshold ? "opacity-45" : "text-slate-200/80 dark:text-slate-800"}
                    strokeDasharray={isThreshold ? "4 3" : "2 3"}
                  />
                  {pct !== 98 && (
                    <text
                      x={pad.left - 7}
                      y={y + 3.5}
                      textAnchor="end"
                      className="fill-slate-400 font-mono text-[10px]"
                    >
                      {pct}%
                    </text>
                  )}
                </g>
              );
            })}

            {/* Right Y-axis ticks for Latency ms */}
            {[0, Math.round(geometry.maxLatency / 2), geometry.maxLatency].map((ms) => {
              const y = pad.top + (1 - ms / geometry.maxLatency) * plotH;
              return (
                <text
                  key={ms}
                  x={W - pad.right + 7}
                  y={y + 3.5}
                  textAnchor="start"
                  className="fill-indigo-400 font-mono text-[9.5px]"
                >
                  {ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`}
                </text>
              );
            })}

            {/* Uptime Bars */}
            {geometry.bars.map((b, idx) => {
              const palette = getUptimePalette(b.pt.uptimePct);
              const isHovered = idx === hoverIdx;
              return (
                <g key={b.pt.day}>
                  <rect
                    x={b.x}
                    y={b.y}
                    width={b.w}
                    height={b.h}
                    rx={Math.min(4, b.w / 2)}
                    fill={isHovered ? palette.barHoverFill : palette.barFill}
                    opacity={hoverIdx != null && !isHovered ? 0.65 : 0.92}
                  />
                </g>
              );
            })}

            {/* Latency Trend Line & Points */}
            {geometry.latPath && (
              <path
                d={geometry.latPath}
                fill="none"
                stroke="#6366f1"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {geometry.bars.map((b, idx) => {
              if (b.latY == null) return null;
              const isHovered = idx === hoverIdx;
              if (!isHovered && geometry.bars.length > 20 && idx % 2 !== 0 && idx !== geometry.bars.length - 1) {
                return null;
              }
              return (
                <circle
                  key={`lat-${b.pt.day}`}
                  cx={b.centerX}
                  cy={b.latY}
                  r={isHovered ? 4.5 : 2.5}
                  className="fill-indigo-500 stroke-white dark:stroke-slate-900"
                  strokeWidth={1.5}
                />
              );
            })}

            {/* X-axis Date Labels */}
            {xTicks.map((idx) => {
              const bar = geometry.bars[idx];
              if (!bar) return null;
              return (
                <text
                  key={bar.pt.day}
                  x={bar.centerX}
                  y={H - 6}
                  textAnchor="middle"
                  className="fill-slate-400 font-mono text-[10px]"
                >
                  {bar.pt.day.slice(5)}
                </text>
              );
            })}

            {/* Hover hit strips */}
            {geometry.bars.map((b, idx) => {
              const slotW = plotW / geometry.bars.length;
              return (
                <rect
                  key={`hit-${b.pt.day}`}
                  x={pad.left + idx * slotW}
                  y={pad.top}
                  width={Math.max(4, slotW)}
                  height={plotH}
                  fill="transparent"
                  className="cursor-crosshair"
                  onMouseEnter={() => setHoverIdx(idx)}
                />
              );
            })}
          </svg>

          {/* Compact Legend */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" /> ≥98% 稳定
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-xs bg-amber-500" /> 90–98% 波动
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-xs bg-rose-500" /> &lt;90% 异常
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-0.5 w-4 rounded-full bg-indigo-500" /> 中位延迟趋势 (ms/s)
              </span>
            </div>
            <span className="tnum">共 {healthSeries.length} 个日度采样点</span>
          </div>
        </div>
      ) : (
        <div className="mt-3 rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-400 dark:border-slate-800">
          暂无按日心跳与延迟采样数据
        </div>
      )}
    </section>
  );
}

function VerificationTimeline({
  verifications,
  isFree,
  hiddenVerifications,
  onUpgrade,
}: {
  verifications: SiteHistoryVerificationItem[];
  isFree: boolean;
  hiddenVerifications: number;
  onUpgrade: () => void;
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
              <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              深度验真历史时间轴
            </h3>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300 tnum">
              {isFree ? "仅展示最新 1 条（免费版）" : `已展示 ${verifications.length} 条档案`}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            记录真 Token 对话实测的 TTFT 首字延迟、TPS 吐字速度、缓存命中率与 IQ 智商通过率
          </p>
        </div>
      </div>

      {verifications.length > 0 ? (
        <div className="mt-4 space-y-3 border-l-2 border-slate-200 pl-4 dark:border-slate-800">
          {verifications.map((v, idx) => {
            const isOk = v.verdict === "authentic" || v.verdict === "verified_live";
            const isBad = v.verdict === "fake" || v.verdict === "downgraded";
            const iqPct =
              v.iqPassed != null && v.iqTotal != null && v.iqTotal > 0
                ? Math.round((v.iqPassed / v.iqTotal) * 100)
                : null;
            const srcLabel = (v.sourceName && VERIF_SOURCE_LABELS[v.sourceName]) || v.sourceName || "独立探针";

            return (
              <div
                key={`${v.verifiedAt}-${v.modelSlug}-${idx}`}
                className="relative rounded-xl border border-slate-100 bg-slate-50/75 p-3.5 dark:border-slate-800 dark:bg-slate-950/50"
              >
                {/* Timeline node */}
                <span
                  className={`absolute -left-[25px] top-4 flex h-4 w-4 items-center justify-center rounded-full ring-4 ring-white dark:ring-slate-900 ${
                    isOk
                      ? "bg-emerald-500 text-white"
                      : isBad
                        ? "bg-rose-500 text-white"
                        : "bg-amber-500 text-white"
                  }`}
                >
                  {isOk ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : isBad ? (
                    <XCircle className="h-3 w-3" />
                  ) : (
                    <AlertTriangle className="h-2.5 w-2.5" />
                  )}
                </span>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-white dark:bg-blue-600">
                      {v.tier}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                        isOk
                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : isBad
                            ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                            : "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                      }`}
                    >
                      {isOk ? "验真通过" : isBad ? "异常 / 降智警示" : "存在波动"}
                    </span>
                    <span className="rounded bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700">
                      {v.modelSlug}
                    </span>
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {srcLabel}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 text-[11px] text-slate-400 tnum">
                    <span>{v.verifiedAt.slice(0, 16).replace("T", " ")}</span>
                    {formatRelativeTime(v.verifiedAt) && (
                      <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {formatRelativeTime(v.verifiedAt)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Telemetry Grid: TTFT / TPS / Cache Hit / IQ Pass Rate */}
                <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4 tnum">
                  <div className="rounded-lg border border-slate-100 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                    <div className="text-[10.5px] text-slate-400">TTFT 首字延迟</div>
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      {v.ttftMs != null ? `${fmtSecZh(v.ttftMs)} (${Math.round(v.ttftMs)}ms)` : "—"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                    <div className="text-[10.5px] text-slate-400">TPS 生成速度</div>
                    <div className="flex items-center gap-1 text-xs font-bold text-slate-800 dark:text-slate-100">
                      {v.tps != null ? (
                        <>
                          <Zap className="h-3 w-3 text-amber-500" />
                          {v.tps} tok/s
                        </>
                      ) : (
                        "—"
                      )}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                    <div className="text-[10.5px] text-slate-400">缓存命中率</div>
                    <div className="text-xs font-bold text-emerald-700 dark:text-emerald-400">
                      {formatCacheRatePct(v.cacheHitRate)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                    <div className="text-[10.5px] text-slate-400">IQ 智商通过率</div>
                    <div
                      className={`text-xs font-bold ${
                        iqPct == null
                          ? "text-slate-500"
                          : iqPct >= 90
                            ? "text-emerald-700 dark:text-emerald-400"
                            : iqPct >= 70
                              ? "text-amber-700 dark:text-amber-300"
                              : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {v.iqPassed != null && v.iqTotal != null && v.iqTotal > 0
                        ? `${v.iqPassed}/${v.iqTotal} (${iqPct}%)`
                        : v.uptime24h != null
                          ? `24h在线 ${v.uptime24h}%`
                          : "—"}
                    </div>
                  </div>
                </div>

                {v.summary && (
                  <p className="mt-2 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                    {v.summary}
                  </p>
                )}
              </div>
            );
          })}

          {isFree && hiddenVerifications > 0 && (
            <div className="relative flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-indigo-200 bg-indigo-50/50 px-3.5 py-2.5 text-xs dark:border-indigo-900/60 dark:bg-indigo-950/20">
              <span className="flex items-center gap-1.5 font-medium text-indigo-900 dark:text-indigo-200 tnum">
                <Lock className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                还有 <strong>{hiddenVerifications}</strong> 条历史深度验真记录已折叠
              </span>
              <button
                type="button"
                onClick={onUpgrade}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-700"
              >
                <Crown className="h-3 w-3" /> 解锁 30 天验真档案
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-3 rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-400 dark:border-slate-800">
          暂无深度验真历史记录
        </div>
      )}
    </section>
  );
}

export function SiteHistoryCharts({ history, onUpgradeClick }: SiteHistoryChartsProps) {
  const entitlement = history.entitlement;
  const isFree = Boolean(entitlement && !entitlement.isSubscriber);
  const isPro = Boolean(entitlement?.isSubscriber);

  const handleUpgrade = () => {
    if (onUpgradeClick) {
      onUpgradeClick();
    } else {
      appStore.openInquiryModal("subscription", "site_history_charts");
    }
  };

  const hiddenPricePoints = entitlement?.hiddenPricePoints ?? 0;
  const hiddenHealthDays = entitlement?.hiddenHealthDays ?? 0;
  const hiddenVerifications = entitlement?.hiddenVerifications ?? 0;
  const hasHidden = hiddenPricePoints > 0 || hiddenHealthDays > 0 || hiddenVerifications > 0;

  return (
    <div className="space-y-4">
      {/* Free -> Pro Conversion Lock Bar */}
      {isFree && (
        <div className="relative overflow-hidden rounded-2xl border border-indigo-200/85 bg-gradient-to-r from-blue-50/90 via-indigo-50/75 to-amber-50/75 p-4 shadow-xs dark:border-indigo-800/60 dark:from-blue-950/35 dark:via-indigo-950/30 dark:to-amber-950/20">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5 min-w-0">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-xs">
                <Crown className="h-4 w-4" />
              </span>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    历史深度档案窗口限制
                  </span>
                  {hasHidden && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100/90 px-2 py-0.5 text-[10.5px] font-bold text-amber-900 dark:bg-amber-900/50 dark:text-amber-200 tnum">
                      <Lock className="h-3 w-3" />
                      {[
                        hiddenPricePoints > 0 ? `+${hiddenPricePoints} 报价点` : "",
                        hiddenHealthDays > 0 ? `+${hiddenHealthDays} 天心跳` : "",
                        hiddenVerifications > 0 ? `+${hiddenVerifications} 条验真` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  免费版展示近 3 天价格 / 24h 心跳 / 最新 1 条验真；升级 Pro ¥29/月解锁 90 天历史价格 K 线 + 30 天心跳 + 30 天验真档案
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleUpgrade}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:from-blue-700 hover:to-indigo-700"
            >
              <Sparkles className="h-3.5 w-3.5" />
              升级 Pro ¥29/月解锁全部
            </button>
          </div>
        </div>
      )}

      {isPro && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-2 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <Crown className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            Pro 订阅已生效 · 已全量解锁 90 天历史价格曲线 + 30 天心跳监控 + 30 天深度验真档案
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            私有直出 · 不经过边缘缓存
          </span>
        </div>
      )}

      {/* Chart 1: 90-day / 3-day Price Curve */}
      <PriceTrendChart
        priceSeries={history.priceSeries}
        isFree={isFree}
        hiddenPricePoints={hiddenPricePoints}
      />

      {/* Chart 2: 30-day / 24h Heartbeat & Latency Trend */}
      <HealthHeartbeatChart
        healthSeries={history.healthSeries ?? []}
        isFree={isFree}
        hiddenHealthDays={hiddenHealthDays}
      />

      {/* Chart 3: Verification History Timeline */}
      <VerificationTimeline
        verifications={history.verifications ?? []}
        isFree={isFree}
        hiddenVerifications={hiddenVerifications}
        onUpgrade={handleUpgrade}
      />
    </div>
  );
}
