import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  LayoutGrid,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  formatRelativeTime,
  type AnalyticsAtlasSnapshot,
  type AnalyticsFrontierPoint,
  type PipelineManifest,
} from "@relay/shared";
import { fetchAdminAnalytics } from "../../lib/api";
import { EChartBox } from "../charts/EChartBox";
import { fmtCompactPrice, type ChartTheme } from "../charts/chartTheme";
import {
  buildCacheSwarmOption,
  buildFrontierOption,
  buildMarketVoteOption,
  buildOpsLivenessRibbonsOption,
  buildPaymentBarsOption,
  buildSourcesBarOption,
  buildStressTopOption,
  buildStressWavesOption,
  buildSupplyRibbonsOption,
  buildTimeseriesOption,
  buildTrialBarsOption,
  buildUpsetOption,
  buildVerdictRibbonOption,
  type FrontierMetric,
  type FrontierPct,
} from "./analytics/AnalyticsChartBuilders";
import { FrontierBenchTable } from "./analytics/FrontierBenchTable";
import { NamedBenchPanel } from "./analytics/NamedBenchPanel";
import { OpsDynamicsPanel } from "./analytics/OpsDynamicsPanel";

export type AnalyticsViewId = "overview" | "ops" | "pricing" | "delivery" | "risk" | "supply";

export type AdminDrillAction =
  | { tab: "stations"; tier?: "flagged" | "priced" | "all" }
  | { tab: "anomalies" }
  | { tab: "procurement" }
  | { tab: "rate_queue" };

interface AdminAnalyticsTabProps {
  secret: string;
  onDrillDown: (action: AdminDrillAction) => void;
}

type OverviewFeedKind = "notice" | "signal" | "config";

function fmtFresh(ts: string | null | undefined): string {
  if (!ts) return "未记录";
  const rel = formatRelativeTime(ts);
  return rel ? `${rel}` : ts.slice(0, 16).replace("T", " ");
}

function FreshnessStrip({
  atlas,
  pipeline,
  isFetching,
  onRefresh,
  onDrillDown,
}: {
  atlas: AnalyticsAtlasSnapshot;
  pipeline: PipelineManifest | null;
  isFetching: boolean;
  onRefresh: () => void;
  onDrillDown: (action: AdminDrillAction) => void;
}) {
  const f = atlas.freshness;
  const pStatus = pipeline?.overallStatus ?? "healthy";
  const statusCls =
    pStatus === "healthy"
      ? "bg-teal-50 text-teal-700 ring-1 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-900"
      : pStatus === "degraded"
        ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900"
        : "bg-rose-50 text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900";

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 pb-3 text-[11.5px] text-slate-500 dark:border-slate-800 dark:text-slate-400 tnum">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
        <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold ${statusCls}`}>
          <ShieldCheck className="h-3 w-3" />
          管线 {pStatus === "healthy" ? "正常" : pStatus === "degraded" ? "降级" : "异常"}
        </span>
        <span className="inline-flex items-center gap-1">
          <Clock className="h-3 w-3 text-slate-400" />
          快照：<strong className="font-medium text-slate-700 dark:text-slate-200">{fmtFresh(f.builtAt)}</strong>
        </span>
        {f.livenessAt && <span>探活 {fmtFresh(f.livenessAt)}</span>}
        {f.noticesAt && <span>公告 {fmtFresh(f.noticesAt)}</span>}
        <span>行情 {fmtFresh(f.marketAt)}</span>
        <span>验真 {fmtFresh(f.verificationsAt)}</span>
        <span>流量 {fmtFresh(f.trafficAt)}</span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => onDrillDown({ tab: "procurement" })}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300"
        >
          采购台 <ArrowRight className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => onDrillDown({ tab: "anomalies" })}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300"
        >
          异常报价 <ArrowRight className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => onDrillDown({ tab: "stations", tier: "flagged" })}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:border-rose-400 hover:text-rose-600 dark:border-slate-700 dark:text-slate-300"
        >
          风险隔离 <ArrowRight className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-3 w-3 ${isFetching ? "animate-spin" : ""}`} />
          刷新
        </button>
      </div>
    </div>
  );
}

export function AdminAnalyticsTab({ secret, onDrillDown }: AdminAnalyticsTabProps) {
  const [view, setView] = useState<AnalyticsViewId>("overview");
  const [fMetric, setFMetric] = useState<FrontierMetric>("aa");
  const [fPct, setFPct] = useState<FrontierPct>("p50");
  const [tsModel, setTsModel] = useState<string>("claude-opus-5-5");
  const [previewBenchSlug, setPreviewBenchSlug] = useState<string>("gpt-6.1-sol");
  const [overviewFeed, setOverviewFeed] = useState<OverviewFeedKind>("notice");

  const analyticsQ = useQuery({
    queryKey: ["admin-analytics", secret],
    queryFn: () => fetchAdminAnalytics(secret),
    enabled: Boolean(secret),
    staleTime: 60_000,
    retry: false,
  });

  const atlas = analyticsQ.data?.atlas ?? null;
  const pipeline = analyticsQ.data?.pipeline ?? null;
  const ops = atlas?.ops ?? null;

  const tsSlugs = useMemo(() => (atlas ? Object.keys(atlas.timeseries) : []), [atlas]);
  const activeTsSlug = useMemo(
    () => (atlas && atlas.timeseries[tsModel] ? tsModel : tsSlugs[0] ?? ""),
    [atlas, tsModel, tsSlugs],
  );
  const activeTs = atlas && activeTsSlug ? atlas.timeseries[activeTsSlug] ?? null : null;

  const frontierItems = useMemo<AnalyticsFrontierPoint[]>(() => {
    if (!atlas) return [];
    return atlas.frontier.filter((r) => r[fMetric] != null);
  }, [atlas, fMetric]);

  const frontierLeader = useMemo(() => {
    if (!frontierItems.length) return null;
    return [...frontierItems].sort((a, b) => (b[fMetric] ?? 0) - (a[fMetric] ?? 0))[0] ?? null;
  }, [frontierItems, fMetric]);

  /* ==================== MEMOIZED SHARED CHART BUILDERS ==================== */
  const buildOpsRibbonCompact = useCallback(
    (T: ChartTheme) => (ops ? buildOpsLivenessRibbonsOption(T, ops, { compact: true }) : {}),
    [ops],
  );
  const buildTsFull = useCallback(
    (T: ChartTheme) => buildTimeseriesOption(T, activeTs, { compact: false }),
    [activeTs],
  );
  const buildTsCompact = useCallback(
    (T: ChartTheme) => buildTimeseriesOption(T, activeTs, { compact: true }),
    [activeTs],
  );
  const buildFrontierFull = useCallback(
    (T: ChartTheme) => buildFrontierOption(T, frontierItems, fMetric, fPct, { compact: false }),
    [frontierItems, fMetric, fPct],
  );
  const buildFrontierCompact = useCallback(
    (T: ChartTheme) => buildFrontierOption(T, frontierItems, fMetric, fPct, { compact: true }),
    [frontierItems, fMetric, fPct],
  );
  const buildVoteFull = useCallback(
    (T: ChartTheme) => (atlas ? buildMarketVoteOption(T, atlas.marketVote, { compact: false }) : {}),
    [atlas],
  );
  const buildVoteCompact = useCallback(
    (T: ChartTheme) => (atlas ? buildMarketVoteOption(T, atlas.marketVote, { compact: true }) : {}),
    [atlas],
  );
  const buildVerdictFull = useCallback(
    (T: ChartTheme) => (atlas ? buildVerdictRibbonOption(T, atlas.verdicts, { compact: false }) : {}),
    [atlas],
  );
  const buildVerdictCompact = useCallback(
    (T: ChartTheme) => (atlas ? buildVerdictRibbonOption(T, atlas.verdicts, { compact: true }) : {}),
    [atlas],
  );
  const buildSourcesOpt = useCallback(
    (T: ChartTheme) => (atlas ? buildSourcesBarOption(T, atlas.allSources) : {}),
    [atlas],
  );
  const buildWavesOpt = useCallback(
    (T: ChartTheme) => (atlas ? buildStressWavesOption(T, atlas.stress.waves) : {}),
    [atlas],
  );
  const buildStressTopOpt = useCallback(
    (T: ChartTheme) => (atlas ? buildStressTopOption(T, atlas.stress.top) : {}),
    [atlas],
  );
  const buildCacheOpt = useCallback(
    (T: ChartTheme) => (atlas ? buildCacheSwarmOption(T, atlas.cache) : {}),
    [atlas],
  );
  const buildSupplyRibbonsOpt = useCallback(
    (T: ChartTheme) => (atlas ? buildSupplyRibbonsOption(T, atlas.supply) : {}),
    [atlas],
  );
  const buildPaymentsOpt = useCallback(
    (T: ChartTheme) => (atlas ? buildPaymentBarsOption(T, atlas.supply) : {}),
    [atlas],
  );
  const buildTrialsOpt = useCallback(
    (T: ChartTheme) => (atlas ? buildTrialBarsOption(T, atlas.supply) : {}),
    [atlas],
  );
  const buildUpsetOpt = useCallback(
    (T: ChartTheme) => (atlas ? buildUpsetOption(T, atlas.supply) : {}),
    [atlas],
  );

  /* ==================== EXECUTIVE PULSE METRICS (L1) ==================== */
  const pulse = useMemo(() => {
    if (!atlas) return null;
    const medianSave = (() => {
      const vals = atlas.frontier.map((x) => x.saveP50).sort((a, b) => a - b);
      return vals.length ? vals[Math.floor(vals.length / 2)] : 0;
    })();
    const namedTotal = Object.values(atlas.namedBench ?? {}).reduce((acc, g) => acc + g.rows.length, 0);
    const namedModels = Object.keys(atlas.namedBench ?? {}).length;
    const w15 = atlas.stress.waves[2];
    const w15Pct = w15 && w15.tested > 0 ? ((w15.pass / w15.tested) * 100).toFixed(0) : "—";
    const riskFlagged = atlas.verdicts.downgraded + atlas.verdicts.fake;
    const totalWeeklyT = atlas.marketVote.reduce((s, r) => s + r.rwT, 0);
    const peak99Pct =
      atlas.supply.peakN > 0 ? ((atlas.supply.peak99 / atlas.supply.peakN) * 100).toFixed(1) : "0";
    const onLe1Pct =
      atlas.supply.onlineN > 0 ? ((atlas.supply.onLe1 / atlas.supply.onlineN) * 100).toFixed(1) : "0";
    const alipayPct =
      atlas.supply.payN > 0 ? ((atlas.supply.pays.alipay / atlas.supply.payN) * 100).toFixed(1) : "0";
    const activeAbnormal = ops
      ? ops.activeHealth.warn1_2 + ops.activeHealth.degraded3_5 + ops.activeHealth.downGt5
      : 0;
    return {
      medianSave,
      namedTotal,
      namedModels,
      w15,
      w15Pct,
      riskFlagged,
      totalWeeklyT,
      peak99Pct,
      onLe1Pct,
      alipayPct,
      activeAbnormal,
    };
  }, [atlas, ops]);

  /* ==================== OVERVIEW QUICK BENCH PREVIEW ==================== */
  const previewBenchSlugs = useMemo(() => {
    if (!atlas?.namedBench) return [];
    const preferred = ["gpt-6.1-sol", "deepseek-v4.1-flash", "claude-sonnet-5-5"];
    return preferred.filter((k) => Boolean(atlas.namedBench[k]));
  }, [atlas]);

  const activePreviewSlug =
    atlas?.namedBench?.[previewBenchSlug] ? previewBenchSlug : (previewBenchSlugs[0] ?? "");
  const previewBenchGroup = activePreviewSlug ? atlas?.namedBench?.[activePreviewSlug] ?? null : null;
  const previewBenchRows = useMemo(() => {
    if (!previewBenchGroup) return [];
    return [...previewBenchGroup.rows]
      .sort((a, b) => {
        if (a.hasLocal !== b.hasLocal) return a.hasLocal ? -1 : 1;
        return (b.tps ?? -1) - (a.tps ?? -1);
      })
      .slice(0, 5);
  }, [previewBenchGroup]);

  if (analyticsQ.isLoading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400 dark:border-slate-800 dark:bg-slate-900">
        正在加载全景态势控制面板…
      </div>
    );
  }

  if (analyticsQ.isError || !atlas || !pulse) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-6 text-xs text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200">
        <div className="flex items-center gap-2 font-bold">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          全景态势快照暂不可用
        </div>
        <p className="mt-1.5 leading-relaxed">
          {analyticsQ.error instanceof Error
            ? analyticsQ.error.message
            : "尚未检测到 `_internal_snap/analytics-atlas.json`，请在构建或流水线中运行 `python v2/scripts/build_analytics_snapshot.py`。"}
        </p>
      </div>
    );
  }

  const latestTsPoint = activeTs ? [...activeTs.pts].reverse().find((x) => x[2] != null) ?? null : null;

  const domainNav: Array<{
    id: AnalyticsViewId;
    title: string;
    kpi: string;
    sub: string;
  }> = [
    ...(ops
      ? [
          {
            id: "ops" as const,
            title: "探活与动态",
            kpi: `${ops.activeHealth.ok.toLocaleString()} 在线 / ${pulse.activeAbnormal} 异常`,
            sub: `公告更新 ${ops.notices.updatedTotal.toLocaleString()} · 调倍率 ${ops.configChanges.totalEvents.toLocaleString()}`,
          },
        ]
      : []),
    {
      id: "pricing",
      title: "行情与定价",
      kpi: `中位省 ${pulse.medianSave}%`,
      sub: `${atlas.frontier.length} 旗舰 · ${atlas.meta.tsSampledDays}/${atlas.meta.tsCalDays}日采样`,
    },
    {
      id: "delivery",
      title: "进货与交付",
      kpi: `${pulse.namedTotal} 具名实测`,
      sub: `15并发 ${pulse.w15Pct}% · ≥90%缓存 ${atlas.cache.ge90Doms}站`,
    },
    {
      id: "risk",
      title: "风控与验真",
      kpi: `${atlas.verdicts.authentic} 正品 / ${pulse.riskFlagged} 降智假`,
      sub: `${atlas.meta.vSources}源交叉 · 周量 ${pulse.totalWeeklyT.toFixed(1)}T`,
    },
    {
      id: "supply",
      title: "供给与生态",
      kpi: `${atlas.supply.all4.toLocaleString()} 全家桶站`,
      sub: `晚高峰≥99% ${pulse.peak99Pct}% · 支付 ${atlas.supply.payN.toLocaleString()}`,
    },
  ];

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 space-y-5">
      {/* ==================== L1: FRESHNESS + 5-BUSINESS PULSE BAR ==================== */}
      <FreshnessStrip
        atlas={atlas}
        pipeline={pipeline}
        isFetching={analyticsQ.isFetching}
        onRefresh={() => void analyticsQ.refetch()}
        onDrillDown={onDrillDown}
      />

      <div className="grid grid-cols-1 gap-2 border-b border-slate-200/80 pb-4 dark:border-slate-800 sm:grid-cols-2 lg:grid-cols-6">
        <button
          type="button"
          onClick={() => setView("overview")}
          className={`flex flex-col justify-between rounded-lg px-3 py-2.5 text-left transition-colors ${
            view === "overview"
              ? "bg-slate-900 text-white dark:bg-teal-600"
              : "bg-slate-50 text-slate-700 hover:bg-slate-100 dark:bg-slate-800/70 dark:text-slate-200 dark:hover:bg-slate-800"
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold opacity-80">
            <span className="inline-flex items-center gap-1">
              <LayoutGrid className="h-3.5 w-3.5" />
              全局统领
            </span>
            <span>P0–P2</span>
          </div>
          <div className="mt-1 text-sm font-extrabold tnum">
            {atlas.meta.activeStations.toLocaleString()} 活跃站
          </div>
          <div className="mt-0.5 truncate text-[10.5px] opacity-75">探活/动态 + 四业务同屏</div>
        </button>

        {domainNav.map((item) => {
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setView(item.id)}
              className={`flex flex-col justify-between rounded-lg border px-3 py-2.5 text-left transition-colors ${
                active
                  ? "border-teal-600 bg-teal-50/60 dark:border-teal-500 dark:bg-teal-950/40"
                  : "border-slate-200/90 hover:border-slate-300 hover:bg-slate-50/70 dark:border-slate-800 dark:hover:border-slate-700 dark:hover:bg-slate-800/40"
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <span>{item.title}</span>
                <ArrowRight
                  className={`h-3 w-3 transition-transform ${
                    active ? "translate-x-0.5 text-teal-600 dark:text-teal-400" : "opacity-50"
                  }`}
                />
              </div>
              <div
                className={`mt-1 truncate text-[13px] font-extrabold tnum ${
                  active ? "text-teal-700 dark:text-teal-300" : "text-slate-900 dark:text-white"
                }`}
              >
                {item.kpi}
              </div>
              <div className="mt-0.5 truncate text-[10.5px] text-slate-500 dark:text-slate-400 tnum">
                {item.sub}
              </div>
            </button>
          );
        })}
      </div>

      {/* ==================== L2: EXECUTIVE OVERVIEW (P0 LIVE OPS + ALL DOMAINS) ==================== */}
      {view === "overview" && (
        <div className="space-y-6">
          {/* P0 ROW (7:5) — LIVE LIVENESS & OUTAGE WATCH | DAILY ANNOUNCEMENTS & CONFIG STREAM */}
          {ops && (
            <>
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* Left: Liveness Ribbons + Top 5 Recent Outages */}
                <section className="space-y-2.5 lg:col-span-7">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <div>
                      <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                        P0 站点探活与状态 · {ops.universeTotal.toLocaleString()} TRACKED · LAST RUN {fmtFresh(ops.lastRunAt)}
                      </div>
                      <h2 className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                        实时探活健康态与刚刚掉线预警
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setView("ops")}
                      className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-teal-600 hover:underline dark:text-teal-400"
                    >
                      完整探活与故障表 <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>

                  <EChartBox height={144} buildOption={buildOpsRibbonCompact} />

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[11.5px] tnum">
                      <thead>
                        <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
                          <th className="py-1 pr-2 font-semibold">最近异常预警（前 5）</th>
                          <th className="py-1 px-2 text-right font-semibold">连败</th>
                          <th className="py-1 px-2 font-semibold">报错</th>
                          <th className="py-1 px-2 text-right font-semibold">模型</th>
                          <th className="py-1 pl-2 text-right font-semibold">探测时间</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ops.recentOutages.slice(0, 5).map((r) => (
                          <tr
                            key={r.d}
                            className="border-b border-slate-100 dark:border-slate-800/80"
                          >
                            <td className="py-1 pr-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                              {r.d}
                              {r.isActive && (
                                <span className="ml-1.5 rounded bg-teal-50 px-1 py-0.5 text-[9.5px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                                  活跃
                                </span>
                              )}
                            </td>
                            <td className="py-1 px-2 text-right font-bold text-rose-600 dark:text-rose-400">
                              {r.cf}次
                            </td>
                            <td className="py-1 px-2 font-mono text-slate-600 dark:text-slate-300">
                              {r.err}
                            </td>
                            <td className="py-1 px-2 text-right text-slate-600 dark:text-slate-300">
                              {r.models || "—"}
                            </td>
                            <td className="py-1 pl-2 text-right text-slate-500 dark:text-slate-400">
                              {r.lastAttemptAt.slice(5, 16).replace("T", " ")}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* Right: Daily Site Announcements & Config Dynamics Feed */}
                <section className="space-y-2.5 border-t border-slate-100 pt-5 lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0 dark:border-slate-800">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <div>
                      <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                        P0 每日站点动态 · {ops.notices.trackedStations.toLocaleString()} NOTICES TRACKED
                      </div>
                      <h2 className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                        公告更新、高危信号与倍率异动
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setView("ops")}
                      className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-teal-600 hover:underline dark:text-teal-400"
                    >
                      动态流工作台 <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>

                  <div className="flex gap-1">
                    {(
                      [
                        ["notice", "公告更新"],
                        ["signal", "迁移/停服/维护"],
                        ["config", "倍率/汇率异动"],
                      ] as const
                    ).map(([id, lbl]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setOverviewFeed(id)}
                        className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                          overviewFeed === id
                            ? "bg-slate-900 text-white dark:bg-teal-600"
                            : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <div className="divide-y divide-slate-100 border-t border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                    {overviewFeed === "notice" &&
                      ops.notices.recentUpdates.slice(0, 5).map((ev, i) => (
                        <div key={`${ev.d}-${i}`} className="py-2 space-y-0.5">
                          <div className="flex items-center gap-1.5 text-[11px] tnum">
                            <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                              {ev.d}
                            </span>
                            {ev.tags.slice(0, 2).map((t) => (
                              <span
                                key={t}
                                className={`rounded px-1 py-0.2 text-[9.5px] font-semibold ${
                                  t.includes("停服") || t.includes("迁移")
                                    ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                    : t.includes("故障")
                                      ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                      : "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                                }`}
                              >
                                {t}
                              </span>
                            ))}
                            <span className="ml-auto text-slate-400">{ev.at.slice(5, 10)}</span>
                          </div>
                          <p className="line-clamp-2 text-[11.5px] text-slate-600 dark:text-slate-300">
                            {ev.newExcerpt}
                          </p>
                        </div>
                      ))}

                    {overviewFeed === "signal" &&
                      ops.notices.highSignal.slice(0, 5).map((row) => (
                        <div key={`${row.d}-${row.at}`} className="py-2 space-y-0.5">
                          <div className="flex items-center gap-1.5 text-[11px] tnum">
                            <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                              {row.d}
                            </span>
                            {row.tags.slice(0, 2).map((t) => (
                              <span
                                key={t}
                                className={`rounded px-1 py-0.2 text-[9.5px] font-semibold ${
                                  t.includes("停服") || t.includes("迁移")
                                    ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                    : t.includes("故障")
                                      ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                      : "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                                }`}
                              >
                                {t}
                              </span>
                            ))}
                            <span className="ml-auto text-slate-400">{row.at.slice(5, 10)}</span>
                          </div>
                          <p className="line-clamp-2 text-[11.5px] text-slate-600 dark:text-slate-300">
                            {row.excerpt}
                          </p>
                        </div>
                      ))}

                    {overviewFeed === "config" &&
                      ops.configChanges.recent.slice(0, 6).map((row, i) => (
                        <div key={`${row.d}-${i}`} className="py-2 space-y-0.5">
                          <div className="flex items-center gap-1.5 text-[11px] tnum">
                            <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                              {row.d}
                            </span>
                            <span className="ml-auto text-slate-400">{row.at.slice(5, 10)}</span>
                          </div>
                          <p className="line-clamp-1 text-[11.5px] text-slate-600 dark:text-slate-300">
                            {row.text}
                          </p>
                        </div>
                      ))}
                  </div>
                </section>
              </div>

              <hr className="border-slate-200/80 dark:border-slate-800" />
            </>
          )}

          {/* P1 ROW (7:5) — Real-Time Price & Crawl Pulse | Market Demand & 24h SR */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <section className="space-y-2 lg:col-span-7">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                    P1 行情与采集 · {atlas.meta.tsSampledDays}/{atlas.meta.tsCalDays} SAMPLED DAYS
                  </div>
                  <h2 className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                    31 日价格带（P25–P75）与每日有效采样站数
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setView("pricing")}
                  className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-teal-600 hover:underline dark:text-teal-400"
                >
                  展开定价业务 <ArrowRight className="h-3 w-3" />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1">
                  {tsSlugs.map((slug) => (
                    <button
                      key={slug}
                      type="button"
                      onClick={() => setTsModel(slug)}
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                        activeTsSlug === slug
                          ? "bg-slate-900 text-white dark:bg-teal-600"
                          : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                      }`}
                    >
                      {atlas.timeseries[slug]?.label ?? slug}
                    </button>
                  ))}
                </div>
                {activeTs && latestTsPoint && latestTsPoint[2] != null && (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 tnum">
                    官 <strong className="text-rose-600">¥{activeTs.offIn}</strong> → 中位{" "}
                    <strong className="text-teal-600 dark:text-teal-400">
                      ¥{fmtCompactPrice(latestTsPoint[2])} (-{((1 - latestTsPoint[2] / activeTs.offIn) * 100).toFixed(0)}%)
                    </strong>
                  </span>
                )}
              </div>

              <EChartBox height={285} buildOption={buildTsCompact} />
            </section>

            <section className="space-y-2 border-t border-slate-100 pt-5 lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0 dark:border-slate-800">
              <div className="flex items-end justify-between gap-2">
                <div>
                  <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                    P1 需求与稳定 · TOP 8 WEEKLY TRAFFIC
                  </div>
                  <h2 className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                    主力模型周吞吐 × 24h 成功率
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setView("risk")}
                  className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-teal-600 hover:underline dark:text-teal-400"
                >
                  全部 10 款 <ArrowRight className="h-3 w-3" />
                </button>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                定位进货优先级：青点 = 中转周吞吐，灰圈 = OpenRouter（缺值留空）
              </p>
              <EChartBox height={285} buildOption={buildVoteCompact} />
            </section>
          </div>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          {/* P2 ROW (7:5) — Capability-Cost Frontier | Cross-Business Health Stack */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <section className="space-y-2 lg:col-span-7">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                    P2 定价锚点 · {frontierItems.length} FLAGSHIP MODELS
                  </div>
                  <h2 className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                    主力模型智力-成本阶梯前沿
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ["aa", "AA"],
                      ["coding", "编程"],
                      ["vals", "Vals"],
                    ] as const
                  ).map(([id, lbl]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setFMetric(id)}
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                        fMetric === id
                          ? "bg-slate-900 text-white dark:bg-teal-600"
                          : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setFPct((p) => (p === "p50" ? "p25" : "p50"))}
                    className="rounded border border-teal-600/50 bg-teal-50/70 px-2 py-0.5 text-[11px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                  >
                    {fPct === "p50" ? "中位 P50" : "优选 P25"}
                  </button>
                </div>
              </div>
              <EChartBox height={325} buildOption={buildFrontierCompact} />
            </section>

            {/* Right Stack: Verification + Concurrency + Supply Snapshot */}
            <section className="flex flex-col justify-between space-y-4 border-t border-slate-100 pt-5 lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0 dark:border-slate-800">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                    P2 风控验真 · {atlas.meta.vStations.toLocaleString()} STATIONS / {atlas.meta.vSources} SOURCES
                  </div>
                  <button
                    type="button"
                    onClick={() => setView("risk")}
                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-teal-600 hover:underline dark:text-teal-400"
                  >
                    全 {atlas.meta.vSources} 源明细 <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                <EChartBox height={74} buildOption={buildVerdictCompact} />
              </div>

              <hr className="border-slate-100 dark:border-slate-800" />

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                    P2 并发与缓存 · {atlas.stress.probed} PROBED / {atlas.cache.ok} CACHE RUNS
                  </div>
                  <button
                    type="button"
                    onClick={() => setView("delivery")}
                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-teal-600 hover:underline dark:text-teal-400"
                  >
                    压测与缓存 <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                <EChartBox height={104} buildOption={buildWavesOpt} />
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 tnum">
                  <span>
                    计费精确 <strong className="text-slate-800 dark:text-slate-200">{atlas.stress.billOk}/{atlas.stress.billMeas}</strong>（超扣 {atlas.stress.billOver}）
                  </span>
                  <span>
                    报错扣费 <strong className="text-slate-800 dark:text-slate-200">{atlas.stress.errTrue}/{atlas.stress.errFalse}</strong>
                  </span>
                  <span>
                    缓存≥90% <strong className="text-teal-600 dark:text-teal-400">{atlas.cache.ge90Doms} 站</strong>
                  </span>
                </div>
              </div>

              <hr className="border-slate-100 dark:border-slate-800" />

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                    P2 供给与生态 · {atlas.supply.union4.toLocaleString()} MULTI-FAMILY STATIONS
                  </div>
                  <button
                    type="button"
                    onClick={() => setView("supply")}
                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-teal-600 hover:underline dark:text-teal-400"
                  >
                    UpSet 与支付 <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs tnum sm:grid-cols-4">
                  <div>
                    <div className="text-[10.5px] text-slate-500">晚高峰 ≥99%</div>
                    <div className="font-bold text-slate-900 dark:text-white">{pulse.peak99Pct}%</div>
                  </div>
                  <div>
                    <div className="text-[10.5px] text-slate-500">四家族全收</div>
                    <div className="font-bold text-teal-600 dark:text-teal-400">
                      {atlas.supply.all4.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10.5px] text-slate-500">在线起充 ≤1</div>
                    <div className="font-bold text-slate-900 dark:text-white">{pulse.onLe1Pct}%</div>
                  </div>
                  <div>
                    <div className="text-[10.5px] text-slate-500">支持支付宝</div>
                    <div className="font-bold text-slate-900 dark:text-white">{pulse.alipayPct}%</div>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          {/* P2 QUICK BENCHMARK PREVIEW */}
          {previewBenchGroup && (
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3">
                  <div>
                    <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                      P2 具名实测速览 · {pulse.namedModels} MODELS / {pulse.namedTotal} MEASURED ROWS
                    </div>
                    <h2 className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                      热门型号本地实跑前列（按吞吐排序）
                    </h2>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {previewBenchSlugs.map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setPreviewBenchSlug(k)}
                        className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                          activePreviewSlug === k
                            ? "bg-slate-900 text-white dark:bg-teal-600"
                            : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                        }`}
                      >
                        {atlas.namedBench[k]?.label ?? k}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setView("delivery")}
                  className="inline-flex items-center gap-1 rounded-md border border-teal-600/50 bg-teal-50/70 px-2.5 py-1 text-xs font-semibold text-teal-700 hover:bg-teal-100/70 dark:bg-teal-950/60 dark:text-teal-300"
                >
                  打开 7 模型 {pulse.namedTotal} 条完整散点与分页表 <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[11.5px] tnum">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <th className="py-1.5 pr-2 font-semibold">站点域名</th>
                      <th className="py-1.5 pr-2 font-semibold">报价口径</th>
                      <th className="py-1.5 px-2 text-right font-semibold">输入价 ¥/M</th>
                      <th className="py-1.5 px-2 text-right font-semibold">吞吐 t/s</th>
                      <th className="py-1.5 px-2 text-right font-semibold">TTFT</th>
                      <th className="py-1.5 px-2 text-right font-semibold">12轮一致</th>
                      <th className="py-1.5 pl-2 text-right font-semibold">缓存命中</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewBenchRows.map((r) => (
                      <tr
                        key={`${r.d}-${r.rawM}`}
                        className="border-b border-slate-100 dark:border-slate-800/80"
                      >
                        <td className="py-1.5 pr-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {r.d}
                        </td>
                        <td className="py-1.5 pr-2 text-slate-500 dark:text-slate-400">
                          {r.pMatch === "exact_group"
                            ? `同组 · ${r.grp}`
                            : r.pMatch === "station_min"
                              ? `站最低 · ${r.grp}`
                              : "无报价"}
                        </td>
                        <td className="py-1.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                          {r.inCny != null ? `¥${fmtCompactPrice(r.inCny)}` : "—"}
                        </td>
                        <td className="py-1.5 px-2 text-right font-semibold text-teal-700 dark:text-teal-300">
                          {r.tps != null ? `${r.tps.toFixed(1)}` : "—"}
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-600 dark:text-slate-300">
                          {r.ttft != null ? `${(r.ttft / 1000).toFixed(2)}s` : "—"}
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-700 dark:text-slate-200">
                          {r.consTxt ?? "—"}
                        </td>
                        <td className="py-1.5 pl-2 text-right text-slate-600 dark:text-slate-300">
                          {r.cachePct != null ? `${r.cachePct}%` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* ==================== L3-0: LIVE OPS & SITE DYNAMICS WORKSPACE (探活与动态) ==================== */}
      {view === "ops" && ops && (
        <OpsDynamicsPanel
          ops={ops}
          onJumpStations={() => onDrillDown({ tab: "stations", tier: "all" })}
        />
      )}

      {/* ==================== L3-1: PRICING WORKSPACE (行情与定价) ==================== */}
      {view === "pricing" && (
        <div className="space-y-6">
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                  01 / CAPABILITY-COST FRONTIER · CLEAN NON-KIRO MARKET
                </div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  主力模型智力-成本阶梯前沿（官方标价 → 全网干净价）
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  灰圈 = 官方标价，青点 = 剔除 kiro / 逆向 / 福利后的干净中位（P50）或前 25% 优选价（P25）
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex gap-1">
                  {(
                    [
                      ["aa", "AA 智力"],
                      ["coding", "AA 编程"],
                      ["vals", "Vals.ai"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setFMetric(id)}
                      className={`rounded px-2.5 py-1 text-[11px] font-semibold ${
                        fMetric === id
                          ? "bg-slate-900 text-white dark:bg-teal-600"
                          : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex gap-1">
                  {(
                    [
                      ["p50", "干净中位 P50"],
                      ["p25", "前25%优选 P25"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setFPct(id)}
                      className={`rounded px-2.5 py-1 text-[11px] font-semibold ${
                        fPct === id
                          ? "bg-slate-900 text-white dark:bg-teal-600"
                          : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {frontierLeader && (
              <div className="flex flex-wrap gap-x-5 gap-y-1 border-y border-slate-100 py-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400 tnum">
                <span>
                  当前维度榜首 <strong className="text-slate-900 dark:text-white">{frontierLeader.label}</strong>（{frontierLeader[fMetric]} 分）：官 ¥
                  {frontierLeader.offIn} →{" "}
                  <strong className="text-teal-600 dark:text-teal-400">
                    ¥{fmtCompactPrice(frontierLeader[fPct])}/M (-{fPct === "p50" ? frontierLeader.saveP50 : frontierLeader.saveP25}%)
                  </strong>
                </span>
                <span>共纳管 {frontierItems.length} 款带公开评测分主力模型</span>
              </div>
            )}

            <EChartBox height={410} buildOption={buildFrontierFull} />
          </section>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          <section className="space-y-2.5">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                  02 / 31-DAY PRICE SERIES · {atlas.meta.tsSampledDays}/{atlas.meta.tsCalDays} SAMPLED DAYS
                </div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  31 日行情价格带（P25–P75）与每日有效采样站数
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  真实时间轴如实保留缺日；下方柱图用于第一时间发现采集掉量，注：历史轨迹按原快照目录汇总
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                {tsSlugs.map((slug) => (
                  <button
                    key={slug}
                    type="button"
                    onClick={() => setTsModel(slug)}
                    className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      activeTsSlug === slug
                        ? "bg-slate-900 text-white dark:bg-teal-600"
                        : "border border-slate-200 text-slate-600 hover:border-slate-400 dark:border-slate-700 dark:text-slate-300"
                    }`}
                  >
                    {atlas.timeseries[slug]?.label ?? slug}
                  </button>
                ))}
              </div>
            </div>

            {activeTs && latestTsPoint && latestTsPoint[2] != null && (
              <div className="flex flex-wrap gap-x-5 gap-y-1 border-y border-slate-100 py-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400 tnum">
                <span>
                  官方标价（{activeTs.cur}）：<strong className="text-rose-600 dark:text-rose-400">¥{activeTs.offIn}/M</strong>
                </span>
                <span>
                  最新日（{latestTsPoint[0]} · {(latestTsPoint[4] ?? 0).toLocaleString()} 站）：中位{" "}
                  <strong className="text-teal-600 dark:text-teal-400">
                    ¥{fmtCompactPrice(latestTsPoint[2])}/M (-{((1 - latestTsPoint[2] / activeTs.offIn) * 100).toFixed(1)}%)
                  </strong>
                </span>
                <span>
                  P25 优选：<strong className="text-slate-800 dark:text-slate-200">¥{fmtCompactPrice(latestTsPoint[1])}/M</strong>
                </span>
              </div>
            )}

            <EChartBox height={330} buildOption={buildTsFull} />
          </section>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          <FrontierBenchTable items={atlas.frontier} />
        </div>
      )}

      {/* ==================== L3-2: DELIVERY & PROCUREMENT WORKSPACE (进货与交付) ==================== */}
      {view === "delivery" && (
        <div className="space-y-6">
          <NamedBenchPanel namedBench={atlas.namedBench ?? {}} />

          <hr className="border-slate-200/80 dark:border-slate-800" />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                    ENTERPRISE STRESS · {atlas.stress.probed} PROBED
                  </div>
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                    分档并发通过率与短时峰值折算 TPM
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 tnum">
                    15并发 {pulse.w15 ? `${pulse.w15.pass}/${pulse.w15.tested}` : "—"} · 计费精确 {atlas.stress.billOk}/{atlas.stress.billMeas}（超扣 {atlas.stress.billOver}）· 报错扣费已测 {atlas.stress.errTrue}/{atlas.stress.errFalse}（另 {atlas.stress.errUnk} 未知）
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onDrillDown({ tab: "procurement" })}
                  className="shrink-0 inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300"
                >
                  采购台 <ArrowRight className="h-3 w-3" />
                </button>
              </div>
              <EChartBox height={112} buildOption={buildWavesOpt} />
              <EChartBox height={315} buildOption={buildStressTopOpt} />
            </section>

            <section className="space-y-2">
              <div>
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                  2-TURN KV CACHE · {atlas.cache.ok}/{atlas.cache.total} SUCCESSFUL
                </div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  全量 {atlas.cache.ok} 次两轮缓存分布与高命中站
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tnum">
                  ≥90% 原生透传 {atlas.cache.ge90Runs} 次（{atlas.cache.ge90Doms} 站）· 0% 吞缓存 {atlas.cache.zeroRuns} 次
                </p>
              </div>
              <EChartBox height={250} buildOption={buildCacheOpt} />
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[11.5px] tnum">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <th className="py-1.5 pr-2 font-semibold">≥90% 具名站（前 8）</th>
                      <th className="py-1.5 pr-2 font-semibold">型号</th>
                      <th className="py-1.5 pr-2 text-right font-semibold">缓存 / Prompt</th>
                      <th className="py-1.5 text-right font-semibold">命中率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {atlas.cache.top.slice(0, 8).map((r) => (
                      <tr
                        key={`${r.d}-${r.model}`}
                        className="border-b border-slate-100 dark:border-slate-800/80"
                      >
                        <td className="py-1.5 pr-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {r.d}
                        </td>
                        <td className="py-1.5 pr-2 text-slate-500 dark:text-slate-400">{r.model}</td>
                        <td className="py-1.5 pr-2 text-right text-slate-600 dark:text-slate-300">
                          {r.ctok.toLocaleString()} / {r.ptok.toLocaleString()}
                        </td>
                        <td className="py-1.5 text-right">
                          <span className="rounded bg-teal-50 px-1.5 py-0.5 font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                            {r.pct}%
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* ==================== L3-3: RISK & VERIFICATION WORKSPACE (风控与验真) ==================== */}
      {view === "risk" && (
        <div className="space-y-6">
          <section className="space-y-2">
            <div>
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                WEEKLY TOKEN TRAFFIC · LOG DUAL-DOT + 24H SUCCESS RATE
              </div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                主力模型周吞吐（对数双点）× 独立 24h 实测成功率
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                对照全网真实跑量与 OpenRouter 参考量（缺值留空不补 0），识别高需求高可用模型
              </p>
            </div>
            <EChartBox height={370} buildOption={buildVoteFull} />
          </section>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          <section className="space-y-2.5">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                  {atlas.meta.vSources}-SOURCE VERIFICATION · {atlas.meta.vStations.toLocaleString()} STATIONS /{" "}
                  {atlas.meta.vEvents.toLocaleString()} EVENTS
                </div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  五类裁决比例带 × 全 {atlas.meta.vSources} 源同色中立覆盖
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tnum">
                  严格区分 authentic 正品（{atlas.verdicts.authentic}）与 verified_live 实测在线（{atlas.verdicts.verified_live}），直面降智（{atlas.verdicts.downgraded}）与假货（{atlas.verdicts.fake}）
                </p>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => onDrillDown({ tab: "anomalies" })}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
                >
                  排查异常报价 <ArrowRight className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onDrillDown({ tab: "stations", tier: "flagged" })}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2.5 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/50"
                >
                  风险隔离站 <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>

            <EChartBox height={82} buildOption={buildVerdictFull} />
            <EChartBox height={355} buildOption={buildSourcesOpt} />
          </section>
        </div>
      )}

      {/* ==================== L3-4: SUPPLY & ECOSYSTEM WORKSPACE (供给与生态) ==================== */}
      {view === "supply" && (
        <div className="space-y-6">
          <section className="space-y-2">
            <div>
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                MULTI-FAMILY INTERSECTION · {atlas.supply.union4.toLocaleString()} CLEAN STATIONS
              </div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                同站多家族干净目录交集：四大家族全收（{atlas.supply.all4.toLocaleString()} 站）居首
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                直观衡量“一把 Key 跨家族调用”的真实供给密度（同站干净目录含 OpenAI / Claude / Gemini / DeepSeek）
              </p>
            </div>
            <EChartBox height={335} buildOption={buildUpsetOpt} />
          </section>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          <section className="space-y-2">
            <div>
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                SUPPLY HEALTH · THREE SEPARATED 100% PROPORTION RIBBONS
              </div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                晚高峰可用率、域名年限与已开启在线起充门槛
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 tnum">
                严格按独立分母绘图：起充门槛已排除 {atlas.supply.offlineTopupN.toLocaleString()} 家关闭在线充值的站点，仅统计已开在线充值的 {atlas.supply.onlineN.toLocaleString()} 站
              </p>
            </div>
            <EChartBox height={160} buildOption={buildSupplyRibbonsOpt} />
          </section>

          <hr className="border-slate-200/80 dark:border-slate-800" />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="space-y-2">
              <div>
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                  PAYMENT RAILS · n={atlas.supply.payN.toLocaleString()} OBSERVED STATIONS
                </div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  已检出支付通道覆盖率（多选）
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  人民币直付通道覆盖情况，评估国内个人与企业采购的无门槛接入度
                </p>
              </div>
              <EChartBox height={175} buildOption={buildPaymentsOpt} />
            </section>

            <section className="space-y-2">
              <div>
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                  ZERO-COST TRIAL · n={atlas.supply.bonusN.toLocaleString()} OBSERVED STATIONS
                </div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  零成本试错机制（注册赠额 / 每日签到）
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  新站验真与低成本初测能力分布（仅按可观测分母统计）
                </p>
              </div>
              <EChartBox height={175} buildOption={buildTrialsOpt} />
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
