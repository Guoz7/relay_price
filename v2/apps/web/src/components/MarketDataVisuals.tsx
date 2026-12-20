import { Zap } from "lucide-react";
import { PRICE_ZONE_META, type PriceZone, type SevenGatePassport } from "@relay/shared";

/**
 * Standard circular progress gauge for the station's 0-100 algorithmic score.
 * Compact SVG gauge with crisp tabular numeric readout.
 */
export function ScoreRingGauge({
  score,
  isWarn = false,
  size = 28,
  title,
}: {
  score: number;
  isWarn?: boolean;
  size?: number;
  title?: string;
}) {
  const safe = Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 0;
  const strokeWidth = size >= 30 ? 3 : 2.6;
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - safe / 100);
  const strokeCls = isWarn
    ? "stroke-rose-500"
    : safe >= 72
      ? "stroke-emerald-500"
      : safe >= 60
        ? "stroke-blue-500"
        : "stroke-amber-500";
  const textCls = isWarn
    ? "text-rose-600 dark:text-rose-400"
    : safe >= 72
      ? "text-emerald-700 dark:text-emerald-300"
      : safe >= 60
        ? "text-blue-700 dark:text-blue-300"
        : "text-amber-700 dark:text-amber-300";

  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center select-none tnum"
      style={{ width: size, height: size }}
      title={title || `综合分 ${safe}/100`}
      aria-label={`综合分 ${safe}`}
    >
      <svg className="-rotate-90" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={strokeWidth}
          className="stroke-slate-200/90 dark:stroke-slate-700/80"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          className={strokeCls}
        />
      </svg>
      <span
        className={`absolute font-bold leading-none ${size >= 30 ? "text-[10.5px]" : "text-[9.5px]"} ${textCls}`}
      >
        {isWarn ? "!" : safe}
      </span>
    </span>
  );
}

/**
 * Relative-to-official visual price scale bar.
 * Scale runs 0 -> 10折 (official price = 100% bar width).
 * Never paints an L-D unverified rate as a single confirmed discount.
 */
export function OfficialPriceScaleBar({
  fold,
  isFree = false,
  rateGuarded = false,
  isExtremeLow = false,
  compact = false,
}: {
  fold: number | null | undefined;
  isFree?: boolean;
  rateGuarded?: boolean;
  isExtremeLow?: boolean;
  compact?: boolean;
}) {
  if (rateGuarded) {
    return (
      <div className="flex items-center gap-1.5 min-w-0">
        <div
          className={`relative overflow-hidden rounded-full bg-amber-100/80 dark:bg-amber-950/60 ${
            compact ? "h-1.5 w-12" : "h-1.5 w-14"
          }`}
          aria-hidden="true"
        >
          <div className="h-full w-full bg-[repeating-linear-gradient(135deg,rgba(217,119,6,0.45)_0px,rgba(217,119,6,0.45)_3px,transparent_3px,transparent_6px)]" />
        </div>
        <span className="inline-flex shrink-0 items-center rounded bg-amber-50 px-1.5 py-[0.5px] text-[10px] font-semibold text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70">
          汇率待核
        </span>
      </div>
    );
  }

  if (isFree) {
    return (
      <div className="flex items-center gap-1.5 min-w-0">
        <div
          className={`overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-950/70 ${
            compact ? "h-1.5 w-12" : "h-1.5 w-14"
          }`}
          aria-hidden="true"
        >
          <div className="h-full w-[14%] rounded-full bg-emerald-500" />
        </div>
        <span className="inline-flex shrink-0 items-center rounded bg-emerald-50 px-1.5 py-[0.5px] text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70">
          0元体验
        </span>
      </div>
    );
  }

  if (fold == null || !Number.isFinite(fold) || fold <= 0) {
    return null;
  }

  const clampedPct = Math.max(8, Math.min(100, (fold / 10) * 100));
  const fmtFold = fold < 1 ? String(Number(fold.toFixed(2))) : fold.toFixed(1);
  const barCls = isExtremeLow
    ? "bg-amber-500"
    : fold <= 3.5
      ? "bg-emerald-500"
      : fold <= 7.5
        ? "bg-blue-500"
        : fold < 10
          ? "bg-sky-400"
          : "bg-slate-400 dark:bg-slate-500";
  const pillCls = isExtremeLow
    ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70"
    : fold <= 3.5
      ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70"
      : fold <= 7.5
        ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/70"
        : "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700";

  return (
    <div
      className="flex items-center gap-1.5 min-w-0 tnum"
      title={`相对当前模型官网 API 同口径价格约 ${fmtFold} 折（进度条满格 = 官网原价 10 折）`}
    >
      <div
        className={`relative shrink-0 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800 ${
          compact ? "h-1.5 w-11" : "h-1.5 w-14"
        }`}
        aria-hidden="true"
      >
        <div
          className={`h-full rounded-full transition-all ${barCls}`}
          style={{ width: `${clampedPct}%` }}
        />
      </div>
      <span
        className={`inline-flex shrink-0 items-center rounded px-1.5 py-[0.5px] text-[10px] font-semibold leading-tight ${pillCls}`}
      >
        {fold >= 10 ? "≥官网" : `${fmtFold}折`}
      </span>
    </div>
  );
}

const HB_BAR_META: Record<string, { h: string; cls: string }> = {
  o: { h: "h-3.5", cls: "bg-emerald-500 dark:bg-emerald-400" },
  l: { h: "h-3.5", cls: "bg-emerald-400 dark:bg-emerald-500" },
  s: { h: "h-2.5", cls: "bg-amber-500 dark:bg-amber-400" },
  x: { h: "h-1.5", cls: "bg-rose-500 dark:bg-rose-400" },
  e: { h: "h-1.5", cls: "bg-rose-400 dark:bg-rose-500" },
};

/**
 * Statuspage-style 12-point vertical heartbeat bar chart.
 * When `muted` is true (stale/expired/future sample), bars are toned neutral so stale data is never painted green.
 */
export function HeartbeatBarChart({
  hbStrip,
  muted = false,
  size = "sm",
}: {
  hbStrip: string;
  muted?: boolean;
  size?: "sm" | "md";
}) {
  const strip = (hbStrip || "............").slice(-12).padStart(12, ".");
  const wrapH = size === "md" ? "h-4 gap-[2.5px]" : "h-3.5 gap-[2px]";
  const barW = size === "md" ? "w-[4px]" : "w-[3.5px]";

  return (
    <span
      className={`inline-flex shrink-0 items-end ${wrapH}`}
      aria-label="近 12 次巡检心跳图：绿=正常，橙=偏慢，红=异常，灰=无样本"
      title="近 12 次公开接口巡检柱状图：绿柱=正常、橙柱=偏慢、红柱=异常、灰点=无样本"
    >
      {strip.split("").map((ch, idx) => {
        const meta = HB_BAR_META[ch];
        if (!meta) {
          return (
            <span
              key={idx}
              className={`${barW} h-1 rounded-full bg-slate-200 dark:bg-slate-700`}
            />
          );
        }
        const colorCls =
          muted && (ch === "o" || ch === "l")
            ? "bg-slate-400 dark:bg-slate-500"
            : meta.cls;
        return (
          <span
            key={idx}
            className={`${barW} ${meta.h} rounded-[1.5px] ${colorCls}`}
          />
        );
      })}
    </span>
  );
}

/**
 * Compact latency pill with semantic color band + optional model-probed TTFT/TPS highlight.
 */
export function LatencyBadge({
  medianMs,
  ttftMs,
  tps,
  muted = false,
}: {
  medianMs: number | null | undefined;
  ttftMs?: number | null;
  tps?: number | null;
  muted?: boolean;
}) {
  const fmtLatency = (ms: number) =>
    ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

  if (ttftMs != null && Number.isFinite(ttftMs) && ttftMs > 0) {
    const slow = ttftMs > 3000;
    return (
      <span
        className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-[1px] font-mono text-[10px] font-semibold tnum ${
          slow
            ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70"
            : "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/50 dark:text-blue-300 dark:ring-blue-800/70"
        }`}
        title={`本模型真实首字响应 ${Math.round(ttftMs)}ms${tps ? `，生成速度约 ${Math.round(tps)} tok/s` : ""}`}
      >
        <Zap className="h-2.5 w-2.5 shrink-0" />
        <span>
          {fmtLatency(ttftMs)}
          {tps != null && tps > 0 ? `·${Math.round(tps)}t/s` : ""}
        </span>
      </span>
    );
  }

  if (medianMs == null || !Number.isFinite(medianMs) || medianMs <= 0) {
    return null;
  }

  const cls = muted
    ? medianMs >= 2000
      ? "bg-amber-50/90 text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/45 dark:text-amber-300 dark:ring-amber-800/60"
      : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
    : medianMs < 800
      ? "bg-emerald-50/90 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-800/60"
      : medianMs < 1800
        ? "bg-slate-100/90 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
        : "bg-amber-50 text-amber-700 ring-1 ring-amber-200/75 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70";

  return (
    <span
      className={`inline-flex shrink-0 items-center rounded px-1.5 py-[1px] font-mono text-[10px] font-medium tnum ${cls}`}
      title={`抓价接口响应耗时 ${Math.round(medianMs)}ms（站级 HTTP 耗时，非模型出字速度）`}
    >
      {fmtLatency(medianMs)}
    </span>
  );
}

/**
 * 7-Gate segmented capsule progress bar.
 * Visually shows pass (emerald), fail (rose), and unknown/unprobed (slate) gates at a glance.
 */
export function SevenGateBar({
  passport,
  active = false,
  onClick,
  showLabel = true,
}: {
  passport?: SevenGatePassport | null;
  active?: boolean;
  onClick?: () => void;
  showLabel?: boolean;
}) {
  if (!passport) return null;
  const gates = passport.gates && passport.gates.length > 0 ? passport.gates.slice(0, 7) : null;
  const total = 7;
  const segments: Array<"pass" | "fail" | "unknown"> = gates
    ? Array.from({ length: total }, (_, idx) => {
        const g = gates[idx];
        if (!g) return "unknown";
        const st = (g.status || "").toUpperCase();
        if (st === "PASS" || st === "OK") return "pass";
        if (st === "FAIL" || st === "WARN" || st === "ALERT") return "fail";
        return "unknown";
      })
    : Array.from({ length: total }, (_, idx) => {
        if (idx < passport.passCount) return "pass";
        if (idx < passport.passCount + passport.failCount) return "fail";
        return "unknown";
      });

  const tip = `7 项抗跑路体检：通过 ${passport.passCount} 项、未通过 ${passport.failCount} 项（点击查看逐项明细）`;
  const inner = (
    <>
      <span className="inline-flex items-center gap-[2px]" aria-hidden="true">
        {segments.map((st, idx) => (
          <span
            key={idx}
            className={`h-2 w-2.5 rounded-[2px] ${
              st === "pass"
                ? "bg-emerald-500 dark:bg-emerald-400"
                : st === "fail"
                  ? "bg-rose-500 dark:bg-rose-400"
                  : "bg-slate-200 dark:bg-slate-700"
            }`}
          />
        ))}
      </span>
      {showLabel && (
        <span className="font-mono text-[10.5px] font-semibold tnum">
          {passport.passCount}/7
        </span>
      )}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        aria-expanded={active}
        title={tip}
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors ${
          active
            ? "bg-blue-600 text-white"
            : "bg-slate-100/85 text-slate-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-blue-950/60 dark:hover:text-blue-300"
        }`}
      >
        {inner}
      </button>
    );
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-slate-700 dark:text-slate-200" title={tip}>
      {inner}
    </span>
  );
}

const DIM_LABELS = ["在线", "速度", "价格", "覆盖", "透明", "资历", "验真"];

/**
 * 7-column mini bar sparkchart for `row.dims` algorithmic sub-scores.
 * `compact` renders an inline 14px bar group ideal for main table rows.
 */
export function SevenDimSparkBars({
  dims,
  compact = false,
}: {
  dims?: number[] | null;
  compact?: boolean;
}) {
  if (!dims || dims.length === 0) return null;
  const items = dims.slice(0, 7);
  const fullTip = items
    .map((v, idx) => `${DIM_LABELS[idx] ?? `维${idx + 1}`}${Number.isFinite(v) ? Math.round(v) : 0}`)
    .join(" · ");

  if (compact) {
    return (
      <span
        className="inline-flex h-[14px] shrink-0 items-end gap-[2.5px]"
        aria-label={`七维能力评分：${fullTip}`}
        title={`七维能力评分（在线/速度/价格/覆盖/透明/资历/验真）：${fullTip}`}
      >
        {items.map((v, idx) => {
          const clamped = Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0;
          const barH = Math.max(3, Math.round((clamped / 100) * 14));
          const barCls =
            clamped >= 85
              ? "bg-emerald-500/90 dark:bg-emerald-400"
              : clamped >= 65
                ? "bg-blue-500/85 dark:bg-blue-400"
                : clamped >= 40
                  ? "bg-amber-500/85 dark:bg-amber-400"
                  : "bg-rose-400/85 dark:bg-rose-400";
          return (
            <span
              key={idx}
              className={`w-[3.5px] rounded-t-[1.5px] ${barCls}`}
              style={{ height: `${barH}px` }}
            />
          );
        })}
      </span>
    );
  }

  return (
    <div className="inline-flex items-end gap-1.5" aria-label={`七维能力评分柱图：${fullTip}`}>
      {items.map((v, idx) => {
        const clamped = Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0;
        const barH = Math.max(4, Math.round((clamped / 100) * 18));
        const barCls =
          clamped >= 85
            ? "bg-emerald-500 dark:bg-emerald-400"
            : clamped >= 65
              ? "bg-blue-500 dark:bg-blue-400"
              : "bg-amber-500 dark:bg-amber-400";
        const label = DIM_LABELS[idx] ?? `维${idx + 1}`;
        return (
          <div
            key={idx}
            className="flex flex-col items-center gap-0.5"
            title={`${label}：${clamped}/100`}
          >
            <div className="flex h-[18px] items-end">
              <span
                className={`w-2 rounded-t-[2px] ${barCls}`}
                style={{ height: `${barH}px` }}
              />
            </div>
            <span className="text-[9.5px] leading-none text-slate-400 dark:text-slate-500">
              {label.slice(0, 1)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

const ZONE_BAR_ORDER: PriceZone[] = ["free", "extreme-low-risk", "low-watch", "mainstream", "premium"];
const ZONE_BAR_COLOR: Record<PriceZone, string> = {
  free: "bg-teal-500",
  "extreme-low-risk": "bg-rose-400",
  "low-watch": "bg-amber-400",
  mainstream: "bg-emerald-500",
  premium: "bg-blue-500",
};

/**
 * Interactive stacked horizontal bar showing how stations are distributed across price zones.
 */
export function PriceZoneDistributionBar({
  counts,
  highlightZone,
  onSelectZone,
}: {
  counts: Partial<Record<PriceZone, number>>;
  highlightZone: PriceZone | null;
  onSelectZone: (zone: PriceZone) => void;
}) {
  const entries = ZONE_BAR_ORDER.map((zone) => ({
    zone,
    count: counts[zone] ?? 0,
    meta: PRICE_ZONE_META[zone],
  })).filter((e) => e.count > 0);

  const total = entries.reduce((sum, e) => sum + e.count, 0);
  if (total <= 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 min-w-0 tnum">
      <div
        className="flex h-2 w-28 sm:w-36 shrink-0 overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800"
        role="img"
        aria-label="当前模型各价格带站点分布比例条"
      >
        {entries.map(({ zone, count, meta }) => {
          const pct = Math.max(3, (count / total) * 100);
          const dimmed = highlightZone != null && highlightZone !== zone;
          return (
            <button
              key={zone}
              type="button"
              onClick={() => onSelectZone(zone)}
              title={`${meta.label}：${count} 家（${Math.round((count / total) * 100)}%），点击高亮或切换`}
              className={`h-full transition-opacity ${ZONE_BAR_COLOR[zone]} ${
                dimmed ? "opacity-30 hover:opacity-75" : "hover:brightness-110"
              }`}
              style={{ width: `${pct}%` }}
              aria-label={`${meta.shortLabel} ${count} 家`}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
        {entries.map(({ zone, count, meta }) => {
          const active = highlightZone === zone;
          return (
            <button
              key={zone}
              type="button"
              onClick={() => onSelectZone(zone)}
              title={`${meta.label}：${meta.description}`}
              className={`inline-flex items-center gap-1 rounded px-1 py-[0.5px] transition-colors ${
                active
                  ? "bg-blue-600 font-semibold text-white"
                  : "text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? "bg-white" : ZONE_BAR_COLOR[zone]}`} />
              <span>{meta.shortLabel}</span>
              <span className="font-semibold">{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
