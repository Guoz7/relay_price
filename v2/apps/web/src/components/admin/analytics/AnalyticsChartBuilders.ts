import type { EChartsCoreOption } from "echarts/core";
import type {
  AnalyticsAtlasSnapshot,
  AnalyticsFrontierPoint,
  AnalyticsMarketVoteItem,
  AnalyticsOps,
  AnalyticsTimeseriesSeries,
} from "@relay/shared";
import {
  baseTooltip,
  buildPropRibbonOption,
  buildTrackedBarOption,
  CHART_PALETTE,
  escHtml,
  fmtCompactPrice,
  type ChartTheme,
} from "../../charts/chartTheme";

export type FrontierMetric = "aa" | "coding" | "vals";
export type FrontierPct = "p50" | "p25";

const FRONTIER_LABEL_POS: Record<string, "top" | "bottom" | "left" | "right"> = {
  "claude-fable-5-2": "top",
  "gpt-6.3-astra": "top",
  "gpt-6.2-astra": "top",
  "gemini-4-carbon": "left",
  "claude-opus-5-5": "top",
  "gpt-6-astra": "bottom",
  "gpt-6.1-sol": "top",
  "gemini-4-hydrogen": "bottom",
  "claude-sonnet-5-5": "bottom",
  "minimax-m4": "top",
  "kimi-k3.1-pro": "top",
  "qwen4-max": "right",
  "glm-5.4": "bottom",
  "grok-4.7": "top",
  "deepseek-v4.1-flash": "top",
};

function paretoStep(pairs: Array<[number, number]>): Array<[number, number]> {
  const byX = new Map<number, number>();
  for (const [x, y] of pairs) {
    const prev = byX.get(x);
    if (prev == null || y > prev) byX.set(x, y);
  }
  const uniq = Array.from(byX.entries()).sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  let best = -Infinity;
  for (const pt of uniq) {
    if (pt[1] > best) {
      best = pt[1];
      out.push(pt);
    }
  }
  return out;
}

/** 01 · Capability-vs-Cost Step Pareto Frontier (Official → Clean Relay). */
export function buildFrontierOption(
  T: ChartTheme,
  items: ReadonlyArray<AnalyticsFrontierPoint>,
  metric: FrontierMetric,
  pct: FrontierPct,
  opts: { compact?: boolean } = {},
): EChartsCoreOption {
  if (!items.length) return {};
  const yTitle =
    metric === "aa" ? "AA 综合智力分" : metric === "coding" ? "AA 编程能力分" : "Vals.ai 综合分";
  const pLabel = pct === "p50" ? "干净中位 P50" : "前25%优选 P25";

  const offP = paretoStep(items.map((r) => [r.offIn, r[metric] ?? 0]));
  const relP = paretoStep(items.map((r) => [r[pct], r[metric] ?? 0]));
  const relSet = new Set(relP.map((p) => `${p[0]}|${p[1]}`));
  const minPrice = Math.min(...items.map((r) => r[pct]), 0.3);
  const yVals = items.map((r) => r[metric] ?? 0);
  const yMin = Math.floor((Math.min(...yVals, 30) - 4) / 5) * 5;
  const yMax = Math.ceil((Math.max(...yVals, 65) + 3) / 5) * 5;
  const compact = Boolean(opts.compact);

  return {
    backgroundColor: "transparent",
    legend: {
      top: 0,
      right: 4,
      itemWidth: 12,
      itemHeight: 7,
      textStyle: { color: T.fg, fontSize: compact ? 10.5 : 11.5 },
      data: ["官方阶梯前沿", "中转阶梯前沿", "官方标价", `中转 ${pLabel}`],
    },
    tooltip: baseTooltip(T, (params) => {
      const p = params as { data?: { raw?: AnalyticsFrontierPoint } };
      const r = p.data?.raw;
      if (!r) return "";
      const rel = r[pct];
      const save = pct === "p50" ? r.saveP50 : r.saveP25;
      return (
        `<b>${escHtml(r.label)}</b>（${escHtml(r.fam)}）` +
        `<br/>${yTitle}：<b>${r[metric]}</b>` +
        `<br/>官方（${escHtml(r.cur)}）：¥${r.offIn}/M` +
        `<br/>中转 ${pLabel}：<b>¥${fmtCompactPrice(rel)}/M</b>（${r.n.toLocaleString()} 站）` +
        `<br/><b style="color:${CHART_PALETTE.brand}">省 ${save}%（${(r.offIn / rel).toFixed(1)}× 价差）</b>`
      );
    }),
    grid: {
      left: compact ? 48 : 56,
      right: compact ? 26 : 38,
      top: compact ? 32 : 38,
      bottom: compact ? 38 : 44,
    },
    xAxis: {
      type: "log",
      min: Number(Math.max(0.1, minPrice * 0.55).toFixed(2)),
      max: 90,
      name: compact ? "输入单价（¥/M，对数）" : "输入单价（¥ / 百万 Token，对数轴，越左越便宜）",
      nameLocation: "middle",
      nameGap: compact ? 24 : 28,
      nameTextStyle: { color: T.muted, fontSize: compact ? 10.5 : 11.5 },
      splitLine: { show: false },
      axisLine: { lineStyle: { color: T.border } },
      axisLabel: { color: T.muted, fontSize: 11, formatter: "¥{value}" },
    },
    yAxis: {
      type: "value",
      min: yMin,
      max: yMax,
      name: yTitle,
      nameTextStyle: { color: T.muted, fontSize: 11, align: "left", padding: [0, 0, 5, -14] },
      splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
      axisLabel: { color: T.muted, fontSize: 11 },
    },
    series: [
      {
        type: "custom",
        silent: true,
        z: 2,
        encode: { x: [0, 1], y: 2 },
        renderItem: (
          _params: unknown,
          api: { value: (idx: number) => number; coord: (pt: [number, number]) => [number, number] },
        ) => {
          const a = api.coord([api.value(0), api.value(2)]);
          const b = api.coord([api.value(1), api.value(2)]);
          if (a[0] - b[0] < 10) return null;
          return {
            type: "group",
            children: [
              {
                type: "line",
                shape: { x1: a[0] - 5, y1: a[1], x2: b[0] + 6, y2: b[1] },
                style: { stroke: "rgba(13,148,136,0.34)", lineWidth: 1.4 },
              },
              {
                type: "polygon",
                shape: {
                  points: [
                    [b[0] + 5, b[1]],
                    [b[0] + 11, b[1] - 3],
                    [b[0] + 11, b[1] + 3],
                  ],
                },
                style: { fill: "rgba(13,148,136,0.68)" },
              },
            ],
          };
        },
        data: items.map((r) => [r.offIn, r[pct], r[metric] ?? 0]),
      },
      {
        name: "官方阶梯前沿",
        type: "line",
        step: "end",
        data: offP,
        symbol: "none",
        z: 1,
        itemStyle: { color: CHART_PALETTE.slateLight },
        lineStyle: { color: CHART_PALETTE.slateLight, width: 1.7, type: "dashed" },
      },
      {
        name: "中转阶梯前沿",
        type: "line",
        step: "end",
        data: relP,
        symbol: "none",
        z: 3,
        itemStyle: { color: CHART_PALETTE.brand },
        lineStyle: { color: CHART_PALETTE.brand, width: 2.2 },
      },
      {
        name: "官方标价",
        type: "scatter",
        z: 4,
        symbolSize: compact ? 6.5 : 7.5,
        itemStyle: { color: T.card, borderColor: CHART_PALETTE.slate, borderWidth: 1.7 },
        data: items.map((r) => ({ value: [r.offIn, r[metric] ?? 0], raw: r })),
      },
      {
        name: `中转 ${pLabel}`,
        type: "scatter",
        z: 5,
        symbolSize: (v: [number, number]) =>
          relSet.has(`${v[0]}|${v[1]}`) ? (compact ? 9 : 10) : compact ? 7 : 8,
        itemStyle: { color: CHART_PALETTE.brand, borderColor: T.card, borderWidth: 1.5 },
        label: {
          show: true,
          distance: 6,
          formatter: (p: { data?: { raw?: AnalyticsFrontierPoint } }) => {
            const r = p.data?.raw;
            return r ? `${r.label} ¥${fmtCompactPrice(r[pct])}` : "";
          },
          color: T.fg,
          fontSize: compact ? 10 : 10.5,
        },
        labelLayout: { hideOverlap: true, moveOverlap: "shiftY" },
        data: items.map((r) => {
          const onF = relSet.has(`${r[pct]}|${r[metric] ?? 0}`);
          return {
            value: [r[pct], r[metric] ?? 0],
            raw: r,
            itemStyle: { color: CHART_PALETTE.brand, opacity: onF ? 1 : 0.72 },
            label: {
              show: compact ? onF : true,
              position: FRONTIER_LABEL_POS[r.slug] ?? "top",
              fontWeight: onF ? 700 : 500,
            },
          };
        }),
      },
    ],
  };
}

/** 02 · Real Time-Axis 31-Day Price Band (P25–P75) + Daily Crawl Station Count. */
export function buildTimeseriesOption(
  T: ChartTheme,
  series: AnalyticsTimeseriesSeries | null,
  opts: { compact?: boolean } = {},
): EChartsCoreOption {
  if (!series || !series.pts.length) return {};
  const byDate = new Map(series.pts.map((x) => [x[0], x]));
  const yMax =
    series.offIn > 10
      ? Math.ceil((series.offIn * 1.12) / 5) * 5
      : Number((series.offIn * 1.18).toFixed(1));
  const firstDate = series.pts[0]?.[0] ?? "";
  const lastDate = series.pts[series.pts.length - 1]?.[0] ?? "";
  const compact = Boolean(opts.compact);

  return {
    backgroundColor: "transparent",
    legend: {
      top: 0,
      right: 4,
      itemWidth: 12,
      itemHeight: 7,
      textStyle: { color: T.fg, fontSize: compact ? 10.5 : 11.5 },
      data: ["官方标价", "中位价 (P50)", "P25–P75 区间", "每日采样站数"],
    },
    tooltip: baseTooltip(
      T,
      (params) => {
        const list = Array.isArray(params) ? params : [params];
        const val = (list[0] as { value?: [string | number, unknown] } | undefined)?.value;
        if (!val) return "";
        const ds = typeof val[0] === "string" ? val[0] : new Date(val[0]).toISOString().slice(0, 10);
        const r = byDate.get(ds);
        if (!r || r[2] == null) return `<b>${ds}</b><br/>当日无快照采样`;
        const pct = ((1 - r[2] / series.offIn) * 100).toFixed(1);
        return (
          `<b>${ds}</b>（有效采样 ${(r[4] ?? 0).toLocaleString()} 站）` +
          `<br/>官方：<b style="color:${CHART_PALETTE.risk}">¥${series.offIn}</b> · P75：¥${fmtCompactPrice(r[3])}` +
          `<br/>中位 P50：<b style="color:${CHART_PALETTE.brand}">¥${fmtCompactPrice(r[2])} (-${pct}%)</b> · P25：¥${fmtCompactPrice(r[1])}`
        );
      },
      { trigger: "axis", axisPointer: { link: [{ xAxisIndex: "all" }] } },
    ),
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    grid: [
      { left: compact ? 46 : 54, right: 16, top: compact ? 28 : 32, height: "55%" },
      { left: compact ? 46 : 54, right: 16, top: "73%", height: "18%" },
    ],
    xAxis: [
      {
        type: "time",
        gridIndex: 0,
        axisLabel: { show: false },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: T.border } },
        splitLine: { show: false },
      },
      {
        type: "time",
        gridIndex: 1,
        axisLine: { lineStyle: { color: T.border } },
        axisLabel: { color: T.muted, fontSize: 10.5, formatter: "{MM}-{dd}" },
        splitLine: { show: false },
      },
    ],
    yAxis: [
      {
        type: "value",
        gridIndex: 0,
        min: 0,
        max: yMax,
        splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
        axisLabel: { color: T.muted, fontSize: 11, formatter: "¥{value}" },
      },
      {
        type: "value",
        gridIndex: 1,
        splitNumber: 2,
        splitLine: { show: false },
        axisLabel: {
          color: T.muted,
          fontSize: 10,
          formatter: (v: number) => (v >= 1000 ? `${v / 1000}k` : String(v)),
        },
      },
    ],
    series: [
      {
        name: "_p25",
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        stack: "iqr",
        data: series.pts.map((x) => [x[0], x[1]]),
        symbol: "none",
        lineStyle: { opacity: 0 },
        connectNulls: false,
        silent: true,
      },
      {
        name: "P25–P75 区间",
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        stack: "iqr",
        data: series.pts.map((x) => [
          x[0],
          x[1] != null && x[3] != null ? Number((x[3] - x[1]).toFixed(4)) : null,
        ]),
        symbol: "none",
        itemStyle: { color: CHART_PALETTE.brandSoft },
        lineStyle: { opacity: 0 },
        areaStyle: { color: CHART_PALETTE.brandSoft },
        connectNulls: false,
        silent: true,
      },
      {
        name: "官方标价",
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: [
          [firstDate, series.offIn],
          [lastDate, series.offIn],
        ],
        symbol: "none",
        itemStyle: { color: CHART_PALETTE.risk },
        lineStyle: { color: CHART_PALETTE.risk, width: 1.8, type: "dashed" },
      },
      {
        name: "中位价 (P50)",
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: series.pts.map((x) => [x[0], x[2]]),
        symbol: "circle",
        symbolSize: 5,
        connectNulls: false,
        itemStyle: { color: CHART_PALETTE.brand },
        lineStyle: { color: CHART_PALETTE.brand, width: 2.3 },
      },
      {
        name: "每日采样站数",
        type: "bar",
        xAxisIndex: 1,
        yAxisIndex: 1,
        barMaxWidth: 9,
        data: series.pts.map((x) => [x[0], x[4]]),
        itemStyle: { color: "rgba(100,116,139,0.38)", borderRadius: [2, 2, 0, 0] },
      },
    ],
  };
}

/** 03 · Weekly Token Traffic Log Dual-Dot (Relay vs OpenRouter) + Independent 24h SR Column. */
export function buildMarketVoteOption(
  T: ChartTheme,
  items: ReadonlyArray<AnalyticsMarketVoteItem>,
  opts: { compact?: boolean } = {},
): EChartsCoreOption {
  if (!items.length) return {};
  const compact = Boolean(opts.compact);
  const sliced = compact ? items.slice(0, 8) : items;
  const mv = [...sliced].reverse();
  const conns: Array<[number, number, number]> = [];
  mv.forEach((r, i) => {
    if (r.orT != null) conns.push([i, Math.min(r.rwT, r.orT), Math.max(r.rwT, r.orT)]);
  });

  return {
    backgroundColor: "transparent",
    legend: {
      top: 0,
      left: compact ? 8 : 140,
      itemWidth: 10,
      itemHeight: 7,
      textStyle: { color: T.fg, fontSize: compact ? 10.5 : 11.5 },
      data: compact
        ? ["中转周量(T)", "OR(缺值空)", "24h 成功率"]
        : ["中转站周吞吐 (T)", "OpenRouter 周吞吐 (缺值留空)", "中转 24h 成功率"],
    },
    tooltip: baseTooltip(
      T,
      (params) => {
        const list = Array.isArray(params) ? params : [params];
        const p0 = list[0] as { value?: unknown; dataIndex?: number } | undefined;
        const rowIdx = Array.isArray(p0?.value) ? Number(p0.value[1]) : (p0?.dataIndex ?? 0);
        const r = mv[rowIdx];
        if (!r) return "";
        return (
          `<b>${escHtml(r.slug)}</b>` +
          `<br/>中转周吞吐：<b style="color:${CHART_PALETTE.brand}">${r.rwT}T</b>（${r.sites.toLocaleString()} 站 · 日 ${r.req24M}M 次）` +
          `<br/>OpenRouter：${r.orT != null ? `<b>${r.orT}T</b>` : '<span style="color:#94a3b8">暂无数据</span>'}` +
          `<br/>24h 实测成功率：<b>${r.sr24 != null ? `${r.sr24}%` : "—"}</b>`
        );
      },
      { trigger: "axis", axisPointer: { type: "shadow" } },
    ),
    grid: compact
      ? [
          { left: 118, right: "34%", top: 30, bottom: 22 },
          { left: "70%", right: 44, top: 30, bottom: 22 },
        ]
      : [
          { left: 148, right: "36%", top: 34, bottom: 26 },
          { left: "69%", right: 56, top: 34, bottom: 26 },
        ],
    xAxis: [
      {
        type: "log",
        gridIndex: 0,
        min: 0.3,
        max: 200,
        splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
        axisLabel: { color: T.muted, fontSize: 10.5, formatter: "{value}T" },
      },
      {
        type: "value",
        gridIndex: 1,
        min: 90,
        max: 100.5,
        splitNumber: compact ? 2 : 4,
        splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
        axisLabel: { color: T.muted, fontSize: 10.5, formatter: "{value}%" },
      },
    ],
    yAxis: [
      {
        type: "category",
        gridIndex: 0,
        data: mv.map((x) => x.slug),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: T.fg,
          fontSize: compact ? 10.5 : 11.5,
          fontFamily: "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace",
        },
      },
      { type: "category", gridIndex: 1, data: mv.map((x) => x.slug), show: false },
    ],
    series: [
      {
        type: "custom",
        xAxisIndex: 0,
        yAxisIndex: 0,
        silent: true,
        z: 1,
        encode: { x: [1, 2], y: 0 },
        renderItem: (
          _params: unknown,
          api: { value: (idx: number) => number; coord: (pt: [number, number]) => [number, number] },
        ) => {
          const a = api.coord([api.value(1), api.value(0)]);
          const b = api.coord([api.value(2), api.value(0)]);
          return {
            type: "line",
            shape: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] },
            style: { stroke: CHART_PALETTE.slateLight, lineWidth: 1.5 },
          };
        },
        data: conns,
      },
      {
        name: compact ? "中转周量(T)" : "中转站周吞吐 (T)",
        type: "scatter",
        xAxisIndex: 0,
        yAxisIndex: 0,
        z: 3,
        symbolSize: compact ? 8 : 9.5,
        itemStyle: { color: CHART_PALETTE.brand },
        data: mv.map((x, i) => [x.rwT, i]),
        label: {
          show: true,
          position: "top",
          distance: 3,
          formatter: (p: { value?: [number, number] }) => `${p.value?.[0] ?? ""}T`,
          color: CHART_PALETTE.brand,
          fontSize: compact ? 9.5 : 10,
          fontWeight: 700,
          fontFamily: "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace",
        },
      },
      {
        name: compact ? "OR(缺值空)" : "OpenRouter 周吞吐 (缺值留空)",
        type: "scatter",
        xAxisIndex: 0,
        yAxisIndex: 0,
        z: 2,
        symbolSize: compact ? 7.5 : 8.5,
        itemStyle: { color: T.card, borderColor: CHART_PALETTE.slate, borderWidth: 1.8 },
        data: mv
          .map((x, i) => (x.orT != null ? ([x.orT, i] as [number, number]) : null))
          .filter((x): x is [number, number] => x !== null),
      },
      {
        name: compact ? "24h 成功率" : "中转 24h 成功率",
        type: "bar",
        xAxisIndex: 1,
        yAxisIndex: 1,
        barWidth: compact ? 8.5 : 10,
        showBackground: true,
        backgroundStyle: { color: T.track, borderRadius: 2 },
        data: mv.map((x) => x.sr24),
        itemStyle: { color: CHART_PALETTE.brand, opacity: 0.82, borderRadius: [0, 2, 2, 0] },
        label: {
          show: true,
          position: "right",
          distance: 5,
          formatter: "{c}%",
          color: T.fg,
          fontSize: compact ? 10 : 10.5,
          fontWeight: 600,
          fontFamily: "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace",
        },
      },
    ],
  };
}

/** 04 · 5-Verdict Proportion Ribbon (strictly separating authentic vs verified_live). */
export function buildVerdictRibbonOption(
  T: ChartTheme,
  verdicts: AnalyticsAtlasSnapshot["verdicts"],
  opts: { compact?: boolean } = {},
): EChartsCoreOption {
  const tot =
    verdicts.authentic +
      verdicts.verified_live +
      verdicts.suspect +
      verdicts.downgraded +
      verdicts.fake || 1;
  const p = (n: number) => Number(((n / tot) * 100).toFixed(1));
  const compact = Boolean(opts.compact);

  return buildPropRibbonOption(T, ["裁决"], [
    {
      name: compact ? `正品 ${verdicts.authentic}` : `authentic 正品 (${verdicts.authentic})`,
      color: CHART_PALETTE.brand,
      data: [{ value: p(verdicts.authentic), cnt: verdicts.authentic, tot }],
    },
    {
      name: compact ? `在线 ${verdicts.verified_live}` : `verified_live 在线 (${verdicts.verified_live})`,
      color: CHART_PALETTE.slateDark,
      data: [{ value: p(verdicts.verified_live), cnt: verdicts.verified_live, tot }],
    },
    {
      name: compact ? `存疑 ${verdicts.suspect}` : `suspect 存疑 (${verdicts.suspect})`,
      color: CHART_PALETTE.slateLight,
      lblColor: "#0f172a",
      data: [{ value: p(verdicts.suspect), cnt: verdicts.suspect, tot }],
    },
    {
      name: compact ? `降智 ${verdicts.downgraded}` : `downgraded 降智 (${verdicts.downgraded})`,
      color: CHART_PALETTE.caution,
      data: [{ value: p(verdicts.downgraded), cnt: verdicts.downgraded, tot }],
    },
    {
      name: compact ? `假货 ${verdicts.fake}` : `fake 假货 (${verdicts.fake})`,
      color: CHART_PALETTE.risk,
      showLabel: false,
      data: [{ value: p(verdicts.fake), cnt: verdicts.fake, tot }],
    },
  ]);
}

/** 05 · All 13 Neutral Uniform-Slate Verification Sources. */
export function buildSourcesBarOption(
  T: ChartTheme,
  allSources: AnalyticsAtlasSnapshot["allSources"],
): EChartsCoreOption {
  return buildTrackedBarOption(
    T,
    allSources.map(([name, cnt]) => ({
      label: name,
      val: cnt,
      txt: `${cnt} 站`,
      color: CHART_PALETTE.slate,
    })),
    {
      left: 118,
      right: 64,
      mono: true,
      tipFn: (r) => `<b>${escHtml(r.label)}</b><br/>覆盖验真站点：<b>${r.val} 站</b>（多源可交叉覆盖）`,
    },
  );
}

/** 06A · Enterprise Concurrency Wave Pass Rates (exact pass/tested denominators). */
export function buildStressWavesOption(
  T: ChartTheme,
  waves: AnalyticsAtlasSnapshot["stress"]["waves"],
): EChartsCoreOption {
  return buildTrackedBarOption(
    T,
    waves.map((w) => {
      const pct = w.tested > 0 ? Number(((w.pass / w.tested) * 100).toFixed(1)) : 0;
      return {
        label: `${w.n} 路并发`,
        val: pct,
        txt: `${w.pass}/${w.tested} (${pct}%)`,
        color: CHART_PALETTE.brand,
      };
    }),
    { max: 100, left: 68, right: 114, xFmt: "{value}%", top: 6, bottom: 20 },
  );
}

/** 06B · Burst Normalized Peak TPM Ranking (PASS vs FAIL anti-downgrade). */
export function buildStressTopOption(
  T: ChartTheme,
  top: AnalyticsAtlasSnapshot["stress"]["top"],
): EChartsCoreOption {
  return buildTrackedBarOption(
    T,
    top.map((r) => ({
      label: r.d,
      val: r.tpm,
      txt: `${(r.tpm / 1000).toFixed(0)}K · ${r.conc}并发 · ${
        r.ad === "pass" ? "PASS" : r.ad === "fail" ? "FAIL" : "待核"
      }`,
      color:
        r.ad === "pass"
          ? CHART_PALETTE.brand
          : r.ad === "fail"
            ? CHART_PALETTE.risk
            : CHART_PALETTE.slateLight,
      meta: r,
    })),
    {
      left: 152,
      right: 132,
      mono: true,
      xFmt: (v) => `${v / 1000}K`,
      tipFn: (row) => {
        const r = row.meta;
        if (!r) return "";
        return (
          `<b>${escHtml(r.d)}</b>（${escHtml(r.model)}）` +
          `<br/>短时折算峰值：<b>${r.tpm.toLocaleString()} TPM</b>${
            r.wallS ? `（${r.wallS}s 测 ${r.totTok.toLocaleString()} tok）` : ""
          }` +
          `<br/>聚合 ${r.aggTps} t/s · 过 ${r.conc} 并发 · P50 ${(r.p50Ms / 1000).toFixed(2)}s · 防降智 <b>${r.ad.toUpperCase()}</b>`
        );
      },
    },
  );
}

/** 07 · Full 2-Turn KV Cache Beeswarm Grouped by Protocol (including all 0% runs). */
export function buildCacheSwarmOption(
  T: ChartTheme,
  cache: AnalyticsAtlasSnapshot["cache"],
): EChartsCoreOption {
  const laneIdx: Record<string, number> = {
    "Anthropic 原生": 2,
    "DeepSeek 对话": 1,
    "OpenAI 对话": 0,
  };
  const bCnt: Record<string, number> = {};
  const pts = cache.runs.map((r) => {
    const ly = laneIdx[r.lane] ?? 0;
    const bk = `${ly}_${Math.round(r.pct / 3)}`;
    const idx = bCnt[bk] ?? 0;
    bCnt[bk] = idx + 1;
    const jit = ((idx % 7) - 3) * 0.08;
    return {
      value: [r.pct, Number((ly + jit).toFixed(3))],
      raw: r,
      itemStyle: {
        color: r.pct >= 90 ? CHART_PALETTE.brand : r.pct > 0 ? T.ink : CHART_PALETTE.slateLight,
        opacity: r.pct >= 90 ? 0.92 : 0.6,
      },
    };
  });

  return {
    backgroundColor: "transparent",
    tooltip: baseTooltip(T, (params) => {
      const p = params as { data?: { raw?: AnalyticsAtlasSnapshot["cache"]["runs"][number] } };
      const r = p.data?.raw;
      if (!r) return "";
      return (
        `<b>${escHtml(r.d)}</b>（${escHtml(r.model)}）` +
        `<br/>协议：${escHtml(r.lane)}` +
        `<br/>两轮缓存命中：<b style="color:${r.pct >= 90 ? CHART_PALETTE.brand : CHART_PALETTE.slate}">${r.pct}%</b>（${r.ctok.toLocaleString()}/${r.ptok.toLocaleString()}）`
      );
    }),
    grid: { left: 100, right: 18, top: 24, bottom: 36 },
    xAxis: {
      type: "value",
      min: -2,
      max: 103,
      name: "两轮缓存命中率（% · 青 ≥90% / 深灰 部分 / 浅灰 0%）",
      nameLocation: "middle",
      nameGap: 23,
      nameTextStyle: { color: T.muted, fontSize: 11 },
      splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
      axisLabel: { color: T.muted, fontSize: 11, formatter: "{value}%" },
    },
    yAxis: {
      type: "value",
      min: -0.5,
      max: 2.5,
      interval: 0.5,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: {
        color: T.fg,
        fontSize: 11.5,
        fontWeight: 600,
        formatter: (v: number) =>
          v === 2 ? "Anthropic 原生" : v === 1 ? "DeepSeek 对话" : v === 0 ? "OpenAI 对话" : "",
      },
    },
    series: [
      {
        type: "scatter",
        symbolSize: 8.5,
        data: pts,
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: T.grid, type: "dashed" },
          label: { show: false },
          data: [{ yAxis: 0.5 }, { yAxis: 1.5 }],
        },
        markArea: {
          silent: true,
          itemStyle: { color: CHART_PALETTE.brandSoft },
          data: [[{ xAxis: 90 }, { xAxis: 101 }]],
          label: {
            show: true,
            position: "insideTopRight",
            distance: 4,
            formatter: `≥90% (${cache.ge90Runs}次/${cache.ge90Doms}站)`,
            color: CHART_PALETTE.brand,
            fontSize: 10.5,
            fontWeight: 700,
          },
        },
      },
    ],
  };
}

/** 08 · Three Strictly Separated 100% Proportion Ribbons (Peak / Domain Age / Online Min-Topup). */
export function buildSupplyRibbonsOption(
  T: ChartTheme,
  e: AnalyticsAtlasSnapshot["supply"],
): EChartsCoreOption {
  const pp = (v: number) => (e.peakN > 0 ? Number(((v / e.peakN) * 100).toFixed(1)) : 0);
  const ap = (v: number) => (e.ageN > 0 ? Number(((v / e.ageN) * 100).toFixed(1)) : 0);
  const tp = (v: number) => (e.onlineN > 0 ? Number(((v / e.onlineN) * 100).toFixed(1)) : 0);

  return buildPropRibbonOption(
    T,
    [
      `在线起充 (n=${e.onlineN.toLocaleString()})`,
      `域名年限 (n=${e.ageN.toLocaleString()})`,
      `晚高峰可用 (n=${e.peakN.toLocaleString()})`,
    ],
    [
      {
        name: "晚高峰 ≥99%",
        color: CHART_PALETTE.brand,
        lblFmt: "≥99%: {c}%",
        data: [null, null, { value: pp(e.peak99), cnt: e.peak99, tot: e.peakN }],
      },
      {
        name: "晚高峰 70–99%",
        color: CHART_PALETTE.slateLight,
        showLabel: false,
        data: [null, null, { value: pp(e.peak70), cnt: e.peak70, tot: e.peakN }],
      },
      {
        name: "晚高峰 <70%",
        color: CHART_PALETTE.risk,
        lblFmt: "<70%: {c}%",
        data: [null, null, { value: pp(e.peakLow), cnt: e.peakLow, tot: e.peakN }],
      },
      {
        name: "域名 ≥2年",
        color: CHART_PALETTE.slateDark,
        lblFmt: "≥2年 {c}%",
        data: [null, { value: ap(e.age2y), cnt: e.age2y, tot: e.ageN }, null],
      },
      {
        name: "域名 1–2年",
        color: CHART_PALETTE.slate,
        lblFmt: "{c}%",
        data: [null, { value: ap(e.age1y), cnt: e.age1y, tot: e.ageN }, null],
      },
      {
        name: "域名 6–12月",
        color: CHART_PALETTE.slateLight,
        lblFmt: "6–12月 {c}%",
        lblColor: "#0f172a",
        data: [null, { value: ap(e.age6m), cnt: e.age6m, tot: e.ageN }, null],
      },
      {
        name: "域名 <6月",
        color: CHART_PALETTE.slatePale,
        lblFmt: "<6月 {c}%",
        lblColor: "#0f172a",
        data: [null, { value: ap(e.ageNew), cnt: e.ageNew, tot: e.ageN }, null],
      },
      {
        name: "起充 ≤1",
        color: CHART_PALETTE.brand,
        lblFmt: "≤1: {c}%",
        data: [{ value: tp(e.onLe1), cnt: e.onLe1, tot: e.onlineN }, null, null],
      },
      {
        name: "起充 1–10",
        color: CHART_PALETTE.brandLight,
        lblFmt: "1–10: {c}%",
        lblColor: "#0f172a",
        data: [{ value: tp(e.onLe10), cnt: e.onLe10, tot: e.onlineN }, null, null],
      },
      {
        name: "起充 >10",
        color: CHART_PALETTE.slateLight,
        showLabel: false,
        data: [{ value: tp(e.onLe50 + e.onGt50), cnt: e.onLe50 + e.onGt50, tot: e.onlineN }, null, null],
      },
    ],
  );
}

/** 09 · Payment Channel Coverage (10px Tracked Bars · exact payN denominator). */
export function buildPaymentBarsOption(
  T: ChartTheme,
  e: AnalyticsAtlasSnapshot["supply"],
): EChartsCoreOption {
  const pct = (v: number) => (e.payN > 0 ? Number(((v / e.payN) * 100).toFixed(1)) : 0);
  const rows = [
    { label: "支付宝", cnt: e.pays.alipay, color: CHART_PALETTE.brand },
    { label: "微信支付", cnt: e.pays.wechat, color: CHART_PALETTE.brand },
    { label: "外币卡 / Stripe", cnt: e.pays.card, color: CHART_PALETTE.slate },
    { label: "加密货币", cnt: e.pays.crypto, color: CHART_PALETTE.slate },
  ];
  return buildTrackedBarOption(
    T,
    rows.map((r) => ({
      label: r.label,
      val: pct(r.cnt),
      txt: `${pct(r.cnt)}% (${r.cnt.toLocaleString()})`,
      color: r.color,
      meta: r.cnt,
    })),
    {
      max: 100,
      left: 108,
      right: 112,
      xFmt: "{value}%",
      tipFn: (row) =>
        `<b>${escHtml(row.label)}</b><br/>支持站点：<b>${(row.meta ?? 0).toLocaleString()} / ${e.payN.toLocaleString()}</b>（${row.val}%）`,
    },
  );
}

/** 10 · Zero-Cost Trial Coverage (Signup Bonus & Daily Check-in · exact bonusN denominator). */
export function buildTrialBarsOption(
  T: ChartTheme,
  e: AnalyticsAtlasSnapshot["supply"],
): EChartsCoreOption {
  const pct = (v: number) => (e.bonusN > 0 ? Number(((v / e.bonusN) * 100).toFixed(1)) : 0);
  const rows = [
    { label: "注册即赠额度", cnt: e.bonusObs, color: CHART_PALETTE.brand },
    { label: "支持每日签到", cnt: e.checkin, color: CHART_PALETTE.slateDark },
  ];
  return buildTrackedBarOption(
    T,
    rows.map((r) => ({
      label: r.label,
      val: pct(r.cnt),
      txt: `${pct(r.cnt)}% (${r.cnt.toLocaleString()})`,
      color: r.color,
      meta: r.cnt,
    })),
    {
      max: 100,
      left: 108,
      right: 112,
      xFmt: "{value}%",
      tipFn: (row) =>
        `<b>${escHtml(row.label)}</b><br/>命中站点：<b>${(row.meta ?? 0).toLocaleString()} / ${e.bonusN.toLocaleString()}</b>（${row.val}%）`,
    },
  );
}

/** 11 · Horizontal UpSet 4-Family Clean Catalog Intersection. */
export function buildUpsetOption(
  T: ChartTheme,
  e: AnalyticsAtlasSnapshot["supply"],
): EChartsCoreOption {
  const up = [...e.upset].reverse();
  const dotPts: Array<[number, number, number]> = [];
  const segs: Array<[number, number, number]> = [];
  up.forEach((row, ri) => {
    const xs: number[] = [];
    row.bits.forEach((b, fi) => {
      dotPts.push([fi, ri, b]);
      if (b) xs.push(fi);
    });
    if (xs.length >= 2) segs.push([ri, Math.min(...xs), Math.max(...xs)]);
  });

  return {
    backgroundColor: "transparent",
    tooltip: baseTooltip(T, (params) => {
      const p = params as { seriesIndex?: number; dataIndex?: number; value?: number[] };
      const ri = p.seriesIndex === 0 ? (p.dataIndex ?? 0) : Number(p.value?.[1] ?? 0);
      const row = up[ri];
      if (!row) return "";
      const pct = e.union4 > 0 ? ((row.n / e.union4) * 100).toFixed(1) : "0";
      return `<b>${escHtml(row.lbl)}</b><br/>同站干净收录：<b>${row.n.toLocaleString()} 站</b>（占并集 ${pct}%）`;
    }),
    grid: [
      { left: 18, width: 236, top: 26, bottom: 24 },
      { left: 276, right: 98, top: 26, bottom: 24 },
    ],
    xAxis: [
      {
        type: "category",
        gridIndex: 0,
        position: "top",
        data: ["OpenAI", "Claude", "Gemini", "DeepSeek"],
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { interval: 0, color: T.fg, fontSize: 11, fontWeight: 700 },
      },
      {
        type: "value",
        gridIndex: 1,
        splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
        axisLabel: {
          color: T.muted,
          fontSize: 11,
          formatter: (v: number) => (v >= 1000 ? `${v / 1000}k` : String(v)),
        },
      },
    ],
    yAxis: [
      { type: "category", gridIndex: 0, data: up.map((u) => u.lbl), show: false },
      { type: "category", gridIndex: 1, data: up.map((u) => u.lbl), show: false },
    ],
    series: [
      {
        type: "bar",
        xAxisIndex: 1,
        yAxisIndex: 1,
        barWidth: 10,
        showBackground: true,
        backgroundStyle: { color: T.track, borderRadius: 2 },
        data: up.map((u, idx) => {
          const isTop = idx === up.length - 1;
          return {
            value: u.n,
            itemStyle: {
              color: isTop ? CHART_PALETTE.brand : T.ink,
              opacity: isTop ? 1 : 0.72,
              borderRadius: [0, 2, 2, 0],
            },
          };
        }),
        label: {
          show: true,
          position: "right",
          distance: 8,
          color: T.fg,
          fontSize: 11,
          fontWeight: 600,
          fontFamily: "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace",
          formatter: (p: { value: number }) =>
            `${p.value.toLocaleString()} (${e.union4 > 0 ? ((p.value / e.union4) * 100).toFixed(1) : "0"}%)`,
        },
      },
      {
        type: "custom",
        xAxisIndex: 0,
        yAxisIndex: 0,
        silent: true,
        z: 2,
        encode: { x: [1, 2], y: 0 },
        renderItem: (
          _params: unknown,
          api: { value: (idx: number) => number; coord: (pt: [number, number]) => [number, number] },
        ) => {
          const a = api.coord([api.value(1), api.value(0)]);
          const b = api.coord([api.value(2), api.value(0)]);
          return {
            type: "line",
            shape: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] },
            style: { stroke: T.fg, lineWidth: 1.8, opacity: 0.6 },
          };
        },
        data: segs,
      },
      {
        type: "scatter",
        xAxisIndex: 0,
        yAxisIndex: 0,
        z: 3,
        symbolSize: 10.5,
        data: dotPts.map(([fi, ri, b]) => {
          const isTop = ri === up.length - 1;
          return {
            value: [fi, ri],
            itemStyle: { color: b ? (isTop ? CHART_PALETTE.brand : T.fg) : T.border },
          };
        }),
      },
    ],
  };
}

/** 12 · Liveness & Status-Page Separated 100% Proportion Ribbons (Active / Universe / Status Pages). */
export function buildOpsLivenessRibbonsOption(
  T: ChartTheme,
  ops: AnalyticsOps,
  opts: { compact?: boolean } = {},
): EChartsCoreOption {
  const act = ops.activeHealth;
  const actTot = ops.activeTotal || 1;
  const uni = ops.universeHealth;
  const uniTot = ops.universeTotal || 1;
  const sp = ops.statusPages;
  const spTot = sp.operational + sp.degraded + sp.observed || 1;
  const p = (v: number, tot: number) => Number(((v / tot) * 100).toFixed(1));
  const compact = Boolean(opts.compact);

  const rowLabels = [
    `状态页 (${sp.total.toLocaleString()})`,
    `全库索引 (${ops.universeTotal.toLocaleString()})`,
    `活跃公开 (${ops.activeTotal.toLocaleString()})`,
  ];

  return buildPropRibbonOption(T, rowLabels, [
    {
      name: "在线健康 (0失败/正常)",
      color: CHART_PALETTE.brand,
      lblFmt: "{c}%",
      data: [
        { value: p(sp.operational, spTot), cnt: sp.operational, tot: spTot },
        { value: p(uni.ok, uniTot), cnt: uni.ok, tot: uniTot },
        { value: p(act.ok, actTot), cnt: act.ok, tot: actTot },
      ],
    },
    {
      name: "偶发波动 / 观测中",
      color: CHART_PALETTE.slateLight,
      lblColor: "#0f172a",
      showLabel: !compact,
      data: [
        { value: p(sp.observed, spTot), cnt: sp.observed, tot: spTot },
        { value: p(uni.warn1_2, uniTot), cnt: uni.warn1_2, tot: uniTot },
        { value: p(act.warn1_2, actTot), cnt: act.warn1_2, tot: actTot },
      ],
    },
    {
      name: "连续降级 (3–5失败)",
      color: CHART_PALETTE.caution,
      showLabel: false,
      data: [
        null,
        { value: p(uni.degraded3_5, uniTot), cnt: uni.degraded3_5, tot: uniTot },
        { value: p(act.degraded3_5, actTot), cnt: act.degraded3_5, tot: actTot },
      ],
    },
    {
      name: "持续失联 (6–15失败)",
      color: CHART_PALETTE.slateDark,
      showLabel: false,
      data: [
        null,
        { value: p(uni.down6_15, uniTot), cnt: uni.down6_15, tot: uniTot },
        null,
      ],
    },
    {
      name: "异常 / 停服",
      color: CHART_PALETTE.risk,
      lblFmt: "{c}%",
      data: [
        { value: p(sp.degraded, spTot), cnt: sp.degraded, tot: spTot },
        { value: p(uni.deadGt15, uniTot), cnt: uni.deadGt15, tot: uniTot },
        { value: p(act.downGt5, actTot), cnt: act.downGt5, tot: actTot },
      ],
    },
  ]);
}

/** 13 · Top 10 Probe Error Reasons (10px Tracked Bars). */
export function buildOpsErrorReasonsOption(
  T: ChartTheme,
  reasons: ReadonlyArray<[string, number]>,
): EChartsCoreOption {
  const riskRe = /502|503|504|Timeout|URLError/i;
  return buildTrackedBarOption(
    T,
    reasons.map(([label, cnt]) => ({
      label,
      val: cnt,
      txt: `${cnt.toLocaleString()} 站`,
      color: riskRe.test(label) ? CHART_PALETTE.risk : CHART_PALETTE.slate,
    })),
    {
      left: 112,
      right: 78,
      mono: true,
      xFmt: (v) => (v >= 1000 ? `${v / 1000}k` : String(v)),
      tipFn: (r) => `<b>${escHtml(r.label)}</b><br/>最近失败站数：<b>${r.val.toLocaleString()} 站</b>`,
    },
  );
}

/** 14 · Notice Semantic Signal Categories (10px Tracked Bars). */
export function buildOpsNoticeSignalsOption(
  T: ChartTheme,
  signalCounts: ReadonlyArray<[string, number]>,
): EChartsCoreOption {
  const colorOf = (label: string) => {
    if (label.includes("停服") || label.includes("迁移")) return CHART_PALETTE.risk;
    if (label.includes("故障") || label.includes("维护")) return CHART_PALETTE.caution;
    if (label.includes("调价") || label.includes("上新")) return CHART_PALETTE.brand;
    return CHART_PALETTE.slate;
  };
  return buildTrackedBarOption(
    T,
    signalCounts.map(([label, cnt]) => ({
      label,
      val: cnt,
      txt: `${cnt.toLocaleString()} 站`,
      color: colorOf(label),
    })),
    {
      left: 98,
      right: 72,
      tipFn: (r) => `<b>${escHtml(r.label)}</b><br/>命中公告站数：<b>${r.val.toLocaleString()} 站</b>`,
    },
  );
}

export type OpsDailyMode = "notices" | "config" | "probes";

/** 15 · Daily Station Dynamics Bar Chart (Notice Updates / Config Changes / Probe Volume). */
export function buildOpsDailyActivityOption(
  T: ChartTheme,
  ops: AnalyticsOps,
  mode: OpsDailyMode,
): EChartsCoreOption {
  if (mode === "notices") {
    const rows = ops.notices.daily;
    return {
      backgroundColor: "transparent",
      legend: {
        top: 0,
        right: 4,
        itemWidth: 10,
        itemHeight: 8,
        textStyle: { color: T.fg, fontSize: 11 },
        data: ["公告文本更新", "新捕获公告"],
      },
      tooltip: baseTooltip(
        T,
        (params) => {
          const list = Array.isArray(params) ? params : [params];
          const idx = (list[0] as { dataIndex?: number } | undefined)?.dataIndex ?? 0;
          const r = rows[idx];
          if (!r) return "";
          return `<b>${r[0]}</b><br/>公告文本更新：<b style="color:${CHART_PALETTE.brand}">${r[1].toLocaleString()} 站</b><br/>新捕获公告：<b>${r[2].toLocaleString()} 站</b>`;
        },
        { trigger: "axis", axisPointer: { type: "shadow" } },
      ),
      grid: { left: 48, right: 16, top: 30, bottom: 26 },
      xAxis: {
        type: "category",
        data: rows.map((r) => r[0].slice(5)),
        axisLine: { lineStyle: { color: T.border } },
        axisLabel: { color: T.muted, fontSize: 10.5 },
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
        axisLabel: { color: T.muted, fontSize: 10.5 },
      },
      series: [
        {
          name: "公告文本更新",
          type: "bar",
          stack: "n",
          barMaxWidth: 16,
          data: rows.map((r) => r[1]),
          itemStyle: { color: CHART_PALETTE.brand, borderRadius: [0, 0, 0, 0] },
        },
        {
          name: "新捕获公告",
          type: "bar",
          stack: "n",
          barMaxWidth: 16,
          data: rows.map((r) => r[2]),
          itemStyle: { color: CHART_PALETTE.slateLight, borderRadius: [2, 2, 0, 0] },
        },
      ],
    };
  }

  const pairs = mode === "config" ? ops.configChanges.daily : ops.probeDaily;
  const seriesName = mode === "config" ? "配置/倍率变动数" : "探测覆盖站数";
  const barColor = mode === "config" ? CHART_PALETTE.brand : CHART_PALETTE.slateDark;
  return {
    backgroundColor: "transparent",
    tooltip: baseTooltip(
      T,
      (params) => {
        const list = Array.isArray(params) ? params : [params];
        const idx = (list[0] as { dataIndex?: number } | undefined)?.dataIndex ?? 0;
        const r = pairs[idx];
        if (!r) return "";
        return `<b>${r[0]}</b><br/>${seriesName}：<b>${r[1].toLocaleString()}</b>`;
      },
      { trigger: "axis", axisPointer: { type: "shadow" } },
    ),
    grid: { left: 48, right: 16, top: 20, bottom: 26 },
    xAxis: {
      type: "category",
      data: pairs.map((r) => r[0].slice(5)),
      axisLine: { lineStyle: { color: T.border } },
      axisLabel: { color: T.muted, fontSize: 10.5 },
    },
    yAxis: {
      type: "value",
      splitLine: { lineStyle: { color: T.grid, type: "dashed" } },
      axisLabel: {
        color: T.muted,
        fontSize: 10.5,
        formatter: (v: number) => (v >= 1000 ? `${v / 1000}k` : String(v)),
      },
    },
    series: [
      {
        name: seriesName,
        type: "bar",
        barMaxWidth: 16,
        data: pairs.map((r) => r[1]),
        itemStyle: { color: barColor, borderRadius: [2, 2, 0, 0] },
      },
    ],
  };
}
