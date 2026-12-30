import { useCallback, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from "lucide-react";
import type { AnalyticsNamedBenchGroup, AnalyticsNamedBenchItem } from "@relay/shared";
import { EChartBox } from "../../charts/EChartBox";
import {
  baseTooltip,
  CHART_PALETTE,
  escHtml,
  fmtCompactPrice,
  type ChartTheme,
} from "../../charts/chartTheme";

type BenchMetric = "tps" | "up24" | "pass12" | "ttft" | "lat";
type BenchFilter = "all" | "local" | "exact";
type SortCol = "inCny" | "tps" | "up24" | "pass12" | "ttft" | "lat" | "cachePct";

const METRIC_META: Record<
  BenchMetric,
  { label: string; unit: string; yTitle: string; higherBetter: boolean; allowLog: boolean }
> = {
  tps: { label: "流式吞吐", unit: "t/s", yTitle: "流式输出速度 (token/s)", higherBetter: true, allowLog: true },
  up24: { label: "24h 可用率", unit: "%", yTitle: "24h 探针成功率 (%)", higherBetter: true, allowLog: false },
  pass12: { label: "12轮通过率", unit: "%", yTitle: "本地 12 轮一致性通过率 (%)", higherBetter: true, allowLog: false },
  ttft: { label: "首字 TTFT", unit: "s", yTitle: "首 Token 延迟 TTFT (秒，越低越快)", higherBetter: false, allowLog: true },
  lat: { label: "端到端延迟", unit: "s", yTitle: "整次请求延迟 Latency (秒，越低越快)", higherBetter: false, allowLog: true },
};

const PAGE_SIZE = 10;

interface NamedBenchPanelProps {
  namedBench: Record<string, AnalyticsNamedBenchGroup>;
}

function toDisplayVal(m: BenchMetric, v: number | null): number | null {
  if (v == null) return null;
  return m === "ttft" || m === "lat" ? Number((v / 1000).toFixed(2)) : v;
}

function fmtMetricVal(m: BenchMetric, v: number | null): string {
  const dv = toDisplayVal(m, v);
  if (dv == null) return "—";
  if (m === "tps") return `${dv.toFixed(1)} t/s`;
  if (m === "up24" || m === "pass12") return `${dv.toFixed(1)}%`;
  return `${dv.toFixed(2)}s`;
}

export function NamedBenchPanel({ namedBench }: NamedBenchPanelProps) {
  const modelKeys = useMemo(() => Object.keys(namedBench), [namedBench]);
  const [slug, setSlug] = useState<string>(() => modelKeys[0] ?? "");
  const [metric, setMetric] = useState<BenchMetric>("tps");
  const [yLog, setYLog] = useState<boolean>(false);
  const [filter, setFilter] = useState<BenchFilter>("all");
  const [sortCol, setSortCol] = useState<SortCol>("tps");
  const [sortAsc, setSortAsc] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);
  const [focusDomain, setFocusDomain] = useState<string | null>(null);

  const activeSlug = namedBench[slug] ? slug : (modelKeys[0] ?? "");
  const group = activeSlug ? namedBench[activeSlug] : null;

  // Compute metric availability counts for active model so switching models never shows an empty metric
  const metricCounts = useMemo(() => {
    const rows = group?.rows ?? [];
    return {
      tps: rows.filter((r) => r.tps != null).length,
      up24: rows.filter((r) => r.up24 != null).length,
      pass12: rows.filter((r) => r.pass12 != null).length,
      ttft: rows.filter((r) => r.ttft != null).length,
      lat: rows.filter((r) => r.lat != null).length,
    };
  }, [group]);

  const effectiveMetric: BenchMetric = useMemo(() => {
    if (metricCounts[metric] > 0) return metric;
    for (const m of ["tps", "up24", "lat", "ttft", "pass12"] as const) {
      if (metricCounts[m] > 0) return m;
    }
    return "tps";
  }, [metric, metricCounts]);

  const filteredRows = useMemo(() => {
    if (!group) return [];
    return group.rows.filter((r) => {
      if (filter === "local") return r.hasLocal;
      if (filter === "exact") return r.pMatch === "exact_group";
      return true;
    });
  }, [group, filter]);

  // Sort with nulls ALWAYS pushed to the bottom regardless of asc/desc
  const sortedRows = useMemo(() => {
    return [...filteredRows].sort((a, b) => {
      const av = a[sortCol];
      const bv = b[sortCol];
      if (av == null && bv == null) return a.d.localeCompare(b.d);
      if (av == null) return 1;
      if (bv == null) return -1;
      return sortAsc ? av - bv : bv - av;
    });
  }, [filteredRows, sortCol, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () => sortedRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [sortedRows, safePage],
  );

  // Scatter points: only rows with both a positive price AND the chosen metric
  const scatterRows = useMemo(
    () => filteredRows.filter((r) => r.inCny != null && r.inCny > 0 && r[effectiveMetric] != null),
    [filteredRows, effectiveMetric],
  );

  const handleModelChange = (nextSlug: string) => {
    setSlug(nextSlug);
    setPage(1);
    setFocusDomain(null);
    const nextRows = namedBench[nextSlug]?.rows ?? [];
    if (nextRows.filter((r) => r[metric] != null).length === 0) {
      const fallback = (["tps", "up24", "lat", "ttft", "pass12"] as const).find(
        (m) => nextRows.some((r) => r[m] != null),
      );
      if (fallback) {
        setMetric(fallback);
        setSortCol(fallback);
        setSortAsc(!METRIC_META[fallback].higherBetter);
      }
    }
  };

  const handleMetricChange = (nextMetric: BenchMetric) => {
    setMetric(nextMetric);
    setSortCol(nextMetric);
    setSortAsc(!METRIC_META[nextMetric].higherBetter);
    if (!METRIC_META[nextMetric].allowLog) setYLog(false);
    setPage(1);
  };

  const handleSort = (col: SortCol) => {
    if (sortCol === col) {
      setSortAsc((prev) => !prev);
    } else {
      setSortCol(col);
      setSortAsc(col === "inCny" || col === "ttft" || col === "lat");
    }
    setPage(1);
  };

  const buildScatterOption = useCallback(
    (T: ChartTheme) => {
      if (!group || !scatterRows.length) return {};
      const meta = METRIC_META[effectiveMetric];
      const useLogY = yLog && meta.allowLog;
      const prices = scatterRows.map((r) => r.inCny as number);
      const minX = Number(Math.max(0.01, Math.min(...prices, group.offIn * 0.05) * 0.7).toFixed(3));
      const maxX = Number((Math.max(...prices, group.offIn) * 1.35).toFixed(2));
      const ys = scatterRows
        .map((r) => toDisplayVal(effectiveMetric, r[effectiveMetric]) as number)
        .filter((v) => !useLogY || v > 0);
      const yMinAuto =
        effectiveMetric === "up24" || effectiveMetric === "pass12"
          ? Math.max(0, Math.floor((Math.min(...ys, 90) - 4) / 5) * 5)
          : useLogY
            ? Number(Math.max(0.05, Math.min(...ys, 1) * 0.7).toFixed(2))
            : 0;
      const yMaxAuto =
        effectiveMetric === "up24" || effectiveMetric === "pass12" ? 101 : undefined;

      const localPts = scatterRows.filter((r) => r.hasLocal);
      const remotePts = scatterRows.filter((r) => !r.hasLocal);

      const toPoint = (r: AnalyticsNamedBenchItem) => {
        const yv = toDisplayVal(effectiveMetric, r[effectiveMetric]) as number;
        const isFocus = focusDomain === r.d;
        const isExact = r.pMatch === "exact_group";
        return {
          value: [r.inCny, yv],
          raw: r,
          symbolSize: isFocus ? 14 : isExact ? 10 : 8.5,
          itemStyle: {
            color: r.hasLocal ? CHART_PALETTE.brand : T.card,
            borderColor: isFocus
              ? CHART_PALETTE.risk
              : r.hasLocal
                ? T.card
                : CHART_PALETTE.slateDark,
            borderWidth: isFocus ? 2.6 : 1.7,
            opacity: focusDomain && !isFocus ? 0.38 : 0.94,
          },
          label: {
            show: isFocus || scatterRows.length <= 16,
            position: "top" as const,
            distance: 5,
            formatter: r.d.replace(/^api\./, ""),
            color: isFocus ? CHART_PALETTE.risk : T.fg,
            fontSize: isFocus ? 11 : 10,
            fontWeight: isFocus ? 700 : 500,
          },
        };
      };

      return {
        backgroundColor: "transparent",
        legend: {
          top: 0,
          right: 6,
          itemWidth: 10,
          itemHeight: 8,
          textStyle: { color: T.fg, fontSize: 11 },
          data: ["本地实跑（有 12 轮/缓存证据）", "远端监测 / 第三方口径"],
        },
        tooltip: baseTooltip(T, (params) => {
          const p = params as { data?: { raw?: AnalyticsNamedBenchItem } };
          const r = p.data?.raw;
          if (!r) return "";
          const matchLabel =
            r.pMatch === "exact_group"
              ? `同组精确匹配 (${escHtml(r.grp)})`
              : r.pMatch === "station_min"
                ? `站最低组参考 (${escHtml(r.grp)})`
                : "无公开报价";
          const pctOff =
            r.inCny != null ? `（官价 ${((r.inCny / group.offIn) * 100).toFixed(0)}%）` : "";
          return (
            `<b>${escHtml(r.d)}</b> · <span style="color:${T.muted}">${escHtml(r.rawM)}</span>` +
            `<br/>单价：<b>${r.inCny != null ? `¥${fmtCompactPrice(r.inCny)}/M` : "—"}</b> ${pctOff} · ${matchLabel}` +
            `<br/>吞吐：<b>${fmtMetricVal("tps", r.tps)}</b> · 首字 TTFT：<b>${fmtMetricVal("ttft", r.ttft)}</b> · 端到端：<b>${fmtMetricVal("lat", r.lat)}</b>` +
            `<br/>24h 可用：<b>${fmtMetricVal("up24", r.up24)}</b> · 12轮：<b>${r.consTxt ? escHtml(r.consTxt) : "—"}</b> · 缓存：<b>${r.cachePct != null ? `${r.cachePct}%` : "—"}</b>`
          );
        }),
        grid: { left: 56, right: 24, top: 34, bottom: 42 },
        xAxis: {
          type: "log",
          min: minX,
          max: maxX,
          name: `输入单价（¥/M，对数轴；红虚线 = 官方 ¥${group.offIn}/M）`,
          nameLocation: "middle",
          nameGap: 26,
          nameTextStyle: { color: T.muted, fontSize: 11 },
          splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
          axisLabel: { color: T.muted, fontSize: 11, formatter: "¥{value}" },
        },
        yAxis: {
          type: useLogY ? "log" : "value",
          min: yMinAuto,
          max: yMaxAuto,
          name: meta.yTitle,
          nameTextStyle: { color: T.muted, fontSize: 11, align: "left", padding: [0, 0, 5, -14] },
          splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
          axisLabel: { color: T.muted, fontSize: 11 },
        },
        series: [
          {
            name: "本地实跑（有 12 轮/缓存证据）",
            type: "scatter",
            z: 4,
            itemStyle: { color: CHART_PALETTE.brand, borderColor: T.card, borderWidth: 1.5 },
            labelLayout: { hideOverlap: true },
            data: localPts.map(toPoint),
            markLine: {
              silent: true,
              symbol: "none",
              lineStyle: { color: CHART_PALETTE.risk, width: 1.5, type: "dashed" },
              label: {
                formatter: `官方 ¥${group.offIn}`,
                color: CHART_PALETTE.risk,
                fontSize: 10.5,
                position: "insideEndTop",
              },
              data: [{ xAxis: group.offIn }],
            },
          },
          {
            name: "远端监测 / 第三方口径",
            type: "scatter",
            z: 3,
            itemStyle: { color: T.card, borderColor: CHART_PALETTE.slateDark, borderWidth: 1.7 },
            labelLayout: { hideOverlap: true },
            data: remotePts.map(toPoint),
          },
        ],
      };
    },
    [group, scatterRows, effectiveMetric, yLog, focusDomain],
  );

  const handleChartClick = useCallback((params: unknown) => {
    const p = params as { data?: { raw?: AnalyticsNamedBenchItem } };
    const dom = p.data?.raw?.d;
    if (dom) {
      setFocusDomain((prev) => (prev === dom ? null : dom));
    }
  }, []);

  if (!group) return null;

  const unpricedCount = filteredRows.filter((r) => r.inCny == null && r[effectiveMetric] != null).length;

  return (
    <section className="space-y-3">
      {/* Header + Model Selector */}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
            NAMED BENCHMARKS · STRICT MODEL ISOLATION · {group.rows.length} STATIONS
          </div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
            具名站点「单价 × 实测性能」散点与可排序明细（严格隔离型号）
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 tnum">
            同型号单独成组（Sonnet 5.5 与 4.5/4.6 物理分离）；24h 可用率与 12 轮通过率、TTFT 与端到端延迟严格分列，无本地实跑绝不标正品实测
          </p>
        </div>

        <div className="flex flex-wrap gap-1">
          {modelKeys.map((k) => {
            const g = namedBench[k];
            if (!g) return null;
            return (
              <button
                key={k}
                type="button"
                onClick={() => handleModelChange(k)}
                className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors tnum ${
                  activeSlug === k
                    ? "bg-slate-900 text-white dark:bg-teal-600"
                    : "border border-slate-200 text-slate-600 hover:border-slate-400 dark:border-slate-700 dark:text-slate-300"
                }`}
              >
                {g.label} <span className="opacity-70">({g.rows.length})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Metric Pills + Filter + Y-Scale */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-y border-slate-100 py-2 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1">
          {(["tps", "up24", "pass12", "ttft", "lat"] as const).map((m) => {
            const cnt = metricCounts[m];
            const disabled = cnt === 0;
            return (
              <button
                key={m}
                type="button"
                disabled={disabled}
                onClick={() => handleMetricChange(m)}
                className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors tnum ${
                  effectiveMetric === m
                    ? "bg-teal-600 text-white"
                    : disabled
                      ? "cursor-not-allowed text-slate-300 dark:text-slate-700"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200/80 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {METRIC_META[m].label} ({cnt})
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <div className="flex items-center gap-1">
            {(
              [
                ["all", "全部站点"],
                ["local", "仅本地实跑"],
                ["exact", "仅同组报价"],
              ] as const
            ).map(([id, lbl]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setFilter(id);
                  setPage(1);
                }}
                className={`rounded px-2 py-0.5 font-semibold ${
                  filter === id
                    ? "bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900"
                    : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          {METRIC_META[effectiveMetric].allowLog && (
            <button
              type="button"
              onClick={() => setYLog((v) => !v)}
              className={`rounded border px-2 py-0.5 font-semibold ${
                yLog
                  ? "border-teal-600 bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                  : "border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
              }`}
            >
              Y 轴：{yLog ? "对数" : "线性"}
            </button>
          )}
        </div>
      </div>

      {/* Scatter Plot */}
      {scatterRows.length > 0 ? (
        <EChartBox height={330} buildOption={buildScatterOption} onChartClick={handleChartClick} />
      ) : (
        <div className="rounded-lg border border-dashed border-slate-200 py-10 text-center text-xs text-slate-400 dark:border-slate-800">
          当前筛选下无同时具备公开单价与「{METRIC_META[effectiveMetric].label}」的散点，请查看下方全量明细表或切换筛选。
        </div>
      )}

      {unpricedCount > 0 && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400 tnum">
          注：另有 {unpricedCount} 个有「{METRIC_META[effectiveMetric].label}」实测但缺少公开报价的站点（不强行画入价格轴），已在下方明细表完整保留。
        </p>
      )}

      {/* Linked Sortable & Paginated Table */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[11.5px] tnum">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <th className="py-2 pr-2 font-semibold">站点域名</th>
              <th className="py-2 pr-2 font-semibold">原始型号 / 来源</th>
              <th className="py-2 pr-2 font-semibold">报价口径</th>
              {(
                [
                  ["inCny", "输入价 ¥/M"],
                  ["tps", "吞吐 t/s"],
                  ["ttft", "TTFT"],
                  ["lat", "端到端"],
                  ["up24", "24h 可用"],
                  ["pass12", "12轮一致"],
                  ["cachePct", "缓存命中"],
                ] as const
              ).map(([col, label]) => (
                <th key={col} className="py-2 px-1.5 text-right font-semibold">
                  <button
                    type="button"
                    onClick={() => handleSort(col)}
                    className="inline-flex items-center gap-0.5 hover:text-slate-900 dark:hover:text-white"
                  >
                    {label}
                    {sortCol === col &&
                      (sortAsc ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((r) => {
              const isFocus = focusDomain === r.d;
              const matchCls =
                r.pMatch === "exact_group"
                  ? "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                  : r.pMatch === "station_min"
                    ? "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    : "text-slate-400";
              const matchTxt =
                r.pMatch === "exact_group"
                  ? `同组 · ${r.grp || "default"}`
                  : r.pMatch === "station_min"
                    ? `站最低 · ${r.grp || "default"}`
                    : "无报价";

              return (
                <tr
                  key={`${r.d}-${r.rawM}`}
                  onMouseEnter={() => setFocusDomain(r.d)}
                  onMouseLeave={() => setFocusDomain(null)}
                  className={`border-b border-slate-100 transition-colors dark:border-slate-800/80 ${
                    isFocus ? "bg-teal-50/70 dark:bg-teal-950/40" : "hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                  }`}
                >
                  <td className="py-1.5 pr-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {r.d}
                  </td>
                  <td className="py-1.5 pr-2 text-slate-500 dark:text-slate-400">
                    <span className="font-mono text-[11px]">{r.rawM}</span>
                    {r.hasLocal && (
                      <span className="ml-1.5 rounded bg-teal-50 px-1 py-0.5 text-[10px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                        本地实跑
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 pr-2">
                    <span className={`inline-block rounded px-1.5 py-0.5 text-[10.5px] font-medium ${matchCls}`}>
                      {matchTxt}
                    </span>
                  </td>
                  <td className="py-1.5 px-1.5 text-right font-semibold text-slate-900 dark:text-slate-100">
                    {r.inCny != null ? `¥${fmtCompactPrice(r.inCny)}` : "—"}
                  </td>
                  <td className="py-1.5 px-1.5 text-right text-slate-700 dark:text-slate-200">
                    {r.tps != null ? r.tps.toFixed(1) : "—"}
                  </td>
                  <td className="py-1.5 px-1.5 text-right text-slate-600 dark:text-slate-300">
                    {r.ttft != null ? `${(r.ttft / 1000).toFixed(2)}s` : "—"}
                  </td>
                  <td className="py-1.5 px-1.5 text-right text-slate-600 dark:text-slate-300">
                    {r.lat != null ? `${(r.lat / 1000).toFixed(2)}s` : "—"}
                  </td>
                  <td className="py-1.5 px-1.5 text-right text-slate-700 dark:text-slate-200">
                    {r.up24 != null ? `${r.up24.toFixed(1)}%` : "—"}
                  </td>
                  <td className="py-1.5 px-1.5 text-right text-slate-700 dark:text-slate-200">
                    {r.consTxt ?? "—"}
                  </td>
                  <td className="py-1.5 pl-1.5 text-right">
                    {r.cachePct != null ? (
                      <span
                        className={`rounded px-1.5 py-0.5 font-semibold ${
                          r.cachePct >= 90
                            ? "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                            : "text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {r.cachePct}%
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Clean Pagination */}
      <div className="flex items-center justify-between pt-1 text-[11.5px] text-slate-500 dark:text-slate-400 tnum">
        <span>
          共 {sortedRows.length} 条记录 · 第 {safePage} / {totalPages} 页（悬停行可联动高亮散点）
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-0.5 rounded border border-slate-200 px-2 py-0.5 font-semibold disabled:opacity-40 dark:border-slate-700"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> 上一页
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="inline-flex items-center gap-0.5 rounded border border-slate-200 px-2 py-0.5 font-semibold disabled:opacity-40 dark:border-slate-700"
          >
            下一页 <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </section>
  );
}
