import type { EChartsCoreOption } from "echarts/core";

/**
 * Single unified 2+1 editorial palette across all console analytics charts:
 *   - Brand Teal (#0d9488): verified positive metrics & relay advantages
 *   - Architectural Slate (#334155 / #64748b / #94a3b8 / #cbd5e1): neutral references & comparisons
 *   - Crimson (#e11d48): official ceiling lines & failure / risk alerts only
 */
export const CHART_PALETTE = {
  brand: "#0d9488",
  brandSoft: "rgba(13,148,136,0.16)",
  brandLight: "#5eead4",
  slateDark: "#334155",
  slate: "#64748b",
  slateLight: "#94a3b8",
  slatePale: "#cbd5e1",
  caution: "#d97706",
  risk: "#e11d48",
} as const;

export interface ChartTheme {
  isDark: boolean;
  fg: string;
  muted: string;
  border: string;
  card: string;
  track: string;
  grid: string;
  ink: string;
}

export function readChartTheme(): ChartTheme {
  const isDark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");
  return isDark
    ? {
        isDark: true,
        fg: "#f1f5f9",
        muted: "#94a3b8",
        border: "#1e293b",
        card: "#0f172a",
        track: "rgba(148,163,184,0.11)",
        grid: "rgba(148,163,184,0.14)",
        ink: "#cbd5e1",
      }
    : {
        isDark: false,
        fg: "#0f172a",
        muted: "#64748b",
        border: "#e2e8f0",
        card: "#ffffff",
        track: "rgba(15,23,42,0.05)",
        grid: "rgba(15,23,42,0.08)",
        ink: "#334155",
      };
}

export function escHtml(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return c;
    }
  });
}

export function fmtCompactPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (v >= 10) return v.toFixed(1);
  if (v >= 1) return v.toFixed(2);
  return v.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

export function baseTooltip(
  theme: ChartTheme,
  formatter: (params: unknown) => string,
  extra?: Record<string, unknown>,
) {
  return {
    backgroundColor: theme.card,
    borderColor: theme.border,
    borderWidth: 1,
    textStyle: { color: theme.fg, fontSize: 12 },
    formatter,
    ...extra,
  };
}

export interface TrackedBarRow<TMeta = unknown> {
  label: string;
  val: number;
  txt: string;
  color?: string;
  meta?: TMeta;
}

/** Unified 10px tracked horizontal bar chart primitive. */
export function buildTrackedBarOption<TMeta = unknown>(
  theme: ChartTheme,
  rows: ReadonlyArray<TrackedBarRow<TMeta>>,
  opts: {
    max?: number | null;
    left?: number;
    right?: number;
    top?: number;
    bottom?: number;
    mono?: boolean;
    xFmt?: string | ((v: number) => string);
    tipFn?: (row: TrackedBarRow<TMeta>) => string;
  } = {},
): EChartsCoreOption {
  const rev = [...rows].reverse();
  return {
    backgroundColor: "transparent",
    tooltip: baseTooltip(
      theme,
      (params) => {
        const list = Array.isArray(params) ? params : [params];
        const idx = (list[0] as { dataIndex?: number } | undefined)?.dataIndex ?? 0;
        const row = rev[idx];
        if (!row) return "";
        return opts.tipFn
          ? opts.tipFn(row)
          : `<b>${escHtml(row.label)}</b><br/>${escHtml(row.txt)}`;
      },
      { trigger: "axis", axisPointer: { type: "none" } },
    ),
    grid: {
      left: opts.left ?? 112,
      right: opts.right ?? 86,
      top: opts.top ?? 8,
      bottom: opts.bottom ?? 22,
    },
    xAxis: {
      type: "value",
      min: 0,
      max: opts.max ?? undefined,
      splitLine: { lineStyle: { color: theme.grid, type: "dashed" } },
      axisLabel: {
        color: theme.muted,
        fontSize: 11,
        formatter: opts.xFmt ?? "{value}",
      },
    },
    yAxis: {
      type: "category",
      data: rev.map((r) => r.label),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.fg,
        fontSize: 11.5,
        fontFamily: opts.mono ? "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" : undefined,
      },
    },
    series: [
      {
        type: "bar",
        barWidth: 10,
        showBackground: true,
        backgroundStyle: { color: theme.track, borderRadius: 2 },
        data: rev.map((r) => ({
          value: r.val,
          itemStyle: { color: r.color ?? CHART_PALETTE.brand, borderRadius: [0, 2, 2, 0] },
        })),
        label: {
          show: true,
          position: "right",
          distance: 8,
          color: theme.fg,
          fontSize: 11,
          fontWeight: 600,
          fontFamily: "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace",
          formatter: (p: { dataIndex: number }) => rev[p.dataIndex]?.txt ?? "",
        },
      },
    ],
  };
}

export interface PropRibbonSeries {
  name: string;
  color: string;
  lblFmt?: string;
  lblColor?: string;
  showLabel?: boolean;
  data: Array<{ value: number; cnt: number; tot: number } | null>;
}

/** Unified 18px 100% stacked proportion ribbon primitive. */
export function buildPropRibbonOption(
  theme: ChartTheme,
  rowLabels: string[],
  seriesList: PropRibbonSeries[],
): EChartsCoreOption {
  return {
    backgroundColor: "transparent",
    legend: {
      bottom: 0,
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: theme.fg, fontSize: 11 },
    },
    tooltip: baseTooltip(
      theme,
      (params) => {
        const p = params as { seriesName?: string; value?: number; data?: { cnt: number; tot: number } };
        if (!p.data) return "";
        return `<b>${escHtml(p.seriesName)}</b><br/>${p.data.cnt.toLocaleString()} / ${p.data.tot.toLocaleString()} 站（${p.value}%）`;
      },
      { trigger: "item" },
    ),
    grid: {
      left: rowLabels.length > 1 ? 148 : 4,
      right: 8,
      top: 8,
      bottom: 32,
    },
    xAxis: { type: "value", max: 100, show: false },
    yAxis: {
      type: "category",
      data: rowLabels,
      show: rowLabels.length > 1,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: theme.fg, fontSize: 11.5, fontWeight: 600 },
    },
    series: seriesList.map((s) => ({
      name: s.name,
      type: "bar",
      stack: "p",
      barWidth: 18,
      data: s.data,
      itemStyle: { color: s.color, borderColor: theme.card, borderWidth: 1 },
      label: {
        show: s.showLabel !== false,
        formatter: (p: { value?: number }) => {
          const v = Number(p.value ?? 0);
          if (v < 4) return "";
          return (s.lblFmt ?? "{c}%").replace("{c}", String(v));
        },
        color: s.lblColor ?? "#fff",
        fontSize: 10.5,
        fontWeight: 700,
      },
    })),
  };
}
