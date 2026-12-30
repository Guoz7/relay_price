import { useCallback, useMemo, useState } from "react";
import { ArrowRight, Search } from "lucide-react";
import { formatRelativeTime, type AnalyticsOps } from "@relay/shared";
import { EChartBox } from "../../charts/EChartBox";
import type { ChartTheme } from "../../charts/chartTheme";
import {
  buildOpsDailyActivityOption,
  buildOpsErrorReasonsOption,
  buildOpsLivenessRibbonsOption,
  buildOpsNoticeSignalsOption,
  type OpsDailyMode,
} from "./AnalyticsChartBuilders";

type AlertTab = "outages" | "probes";
type OutageFilter = "all" | "active" | "ge3";
type FeedTab = "notice_diff" | "notice_signal" | "config";
type ConfigKindFilter = "all" | "groupRatio" | "topupRate" | "fxRate";

const SIGNAL_TAG_CLS: Record<string, string> = {
  "停服/跑路风险": "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
  "迁移/换域名": "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
  "故障/维护": "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  "调价/折扣": "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300",
  "上新/扩容": "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300",
  "封号/合规风控": "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
};

const CONFIG_KIND_LABEL: Record<"groupRatio" | "topupRate" | "fxRate", string> = {
  groupRatio: "分组倍率",
  topupRate: "充值比例",
  fxRate: "站内汇率",
};

function fmtTimeShort(ts: string | null | undefined): string {
  if (!ts) return "—";
  const rel = formatRelativeTime(ts);
  if (rel) return rel;
  return ts.slice(5, 16).replace("T", " ");
}

interface OpsDynamicsPanelProps {
  ops: AnalyticsOps;
  onJumpStations?: () => void;
}

export function OpsDynamicsPanel({ ops, onJumpStations }: OpsDynamicsPanelProps) {
  const [dailyMode, setDailyMode] = useState<OpsDailyMode>("notices");
  const [alertTab, setAlertTab] = useState<AlertTab>("outages");
  const [outageFilter, setOutageFilter] = useState<OutageFilter>("all");
  const [outageQ, setOutageQ] = useState<string>("");

  const [feedTab, setFeedTab] = useState<FeedTab>("notice_diff");
  const [signalFilter, setSignalFilter] = useState<string>("all");
  const [cfgFilter, setCfgFilter] = useState<ConfigKindFilter>("all");
  const [feedQ, setFeedQ] = useState<string>("");

  const buildLivenessOpt = useCallback(
    (T: ChartTheme) => buildOpsLivenessRibbonsOption(T, ops, { compact: false }),
    [ops],
  );
  const buildErrorsOpt = useCallback(
    (T: ChartTheme) => buildOpsErrorReasonsOption(T, ops.errorReasons),
    [ops.errorReasons],
  );
  const buildSignalsOpt = useCallback(
    (T: ChartTheme) => buildOpsNoticeSignalsOption(T, ops.notices.signalCounts),
    [ops.notices.signalCounts],
  );
  const buildDailyOpt = useCallback(
    (T: ChartTheme) => buildOpsDailyActivityOption(T, ops, dailyMode),
    [ops, dailyMode],
  );

  const filteredOutages = useMemo(() => {
    const q = outageQ.trim().toLowerCase();
    return ops.recentOutages.filter((r) => {
      if (outageFilter === "active" && !r.isActive) return false;
      if (outageFilter === "ge3" && r.cf < 3) return false;
      if (q && !r.d.includes(q) && !r.err.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [ops.recentOutages, outageFilter, outageQ]);

  const filteredProbes = useMemo(() => {
    const q = outageQ.trim().toLowerCase();
    return ops.activeProbes.rows.filter((r) => !q || r.d.includes(q));
  }, [ops.activeProbes.rows, outageQ]);

  const filteredUpdates = useMemo(() => {
    const q = feedQ.trim().toLowerCase();
    return ops.notices.recentUpdates.filter((r) => {
      if (signalFilter !== "all" && !r.tags.includes(signalFilter)) return false;
      if (
        q &&
        !r.d.includes(q) &&
        !r.newExcerpt.toLowerCase().includes(q) &&
        !(r.oldExcerpt || "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [ops.notices.recentUpdates, signalFilter, feedQ]);

  const filteredHighSignal = useMemo(() => {
    const q = feedQ.trim().toLowerCase();
    return ops.notices.highSignal.filter((r) => {
      if (signalFilter !== "all" && !r.tags.includes(signalFilter)) return false;
      if (q && !r.d.includes(q) && !r.excerpt.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [ops.notices.highSignal, signalFilter, feedQ]);

  const filteredConfigs = useMemo(() => {
    const q = feedQ.trim().toLowerCase();
    return ops.configChanges.recent.filter((r) => {
      if (cfgFilter !== "all" && r.kind !== cfgFilter) return false;
      if (q && !r.d.includes(q) && !r.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [ops.configChanges.recent, cfgFilter, feedQ]);

  const activeOkPct =
    ops.activeTotal > 0 ? ((ops.activeHealth.ok / ops.activeTotal) * 100).toFixed(1) : "0";
  const signalTags = useMemo(() => ops.notices.signalCounts.map(([k]) => k), [ops.notices.signalCounts]);

  return (
    <div className="space-y-6">
      {/* ==================== SECTION A: LIVENESS & DAILY ACTIVITY ==================== */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="space-y-4 lg:col-span-7">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                  01 / LIVE LIVENESS &amp; STATUS PAGES · {ops.universeTotal.toLocaleString()} TRACKED DOMAINS
                </div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  全库探活健康态分布（活跃公开站 / 全库索引 / 独立状态页）
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tnum">
                  活跃站健康率 <strong className="text-teal-600 dark:text-teal-400">{activeOkPct}%</strong>（{ops.activeHealth.ok.toLocaleString()}/{ops.activeTotal.toLocaleString()}）
                  · 最近批次 {fmtTimeShort(ops.lastRunAt)}（{ops.lastRunOk} 成功 / {ops.lastRunFail} 失败，共 {ops.lastRunDomains} 站）
                </p>
              </div>
              {onJumpStations && (
                <button
                  type="button"
                  onClick={onJumpStations}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300"
                >
                  站点上下架治理 <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </div>
            <EChartBox height={158} buildOption={buildLivenessOpt} />
          </div>

          <hr className="border-slate-100 dark:border-slate-800" />

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                  02 / DAILY CADENCE · NOTICES / CONFIG / PROBES
                </div>
                <h3 className="text-[14px] font-extrabold text-slate-900 dark:text-white">
                  每日站点动态节奏（公告变动 / 配置调价 / 探活覆盖）
                </h3>
              </div>
              <div className="flex gap-1">
                {(
                  [
                    ["notices", "公告变动"],
                    ["config", "倍率/汇率异动"],
                    ["probes", "每日探活量"],
                  ] as const
                ).map(([id, lbl]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setDailyMode(id)}
                    className={`rounded px-2.5 py-1 text-[11px] font-semibold ${
                      dailyMode === id
                        ? "bg-slate-900 text-white dark:bg-teal-600"
                        : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <EChartBox height={210} buildOption={buildDailyOpt} />
          </div>
        </section>

        <section className="space-y-4 border-t border-slate-100 pt-5 lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0 dark:border-slate-800">
          <div className="space-y-1.5">
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
              03 / FAILURE TAXONOMY · TOP 10 ERRORS
            </div>
            <h3 className="text-[14px] font-extrabold text-slate-900 dark:text-white">
              探活失败归因分布（红 = 超时/连接/5xx）
            </h3>
            <EChartBox height={225} buildOption={buildErrorsOpt} />
          </div>

          <hr className="border-slate-100 dark:border-slate-800" />

          <div className="space-y-1.5">
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
              04 / NOTICE SIGNALS · {ops.notices.trackedStations.toLocaleString()} TRACKED STATIONS
            </div>
            <h3 className="text-[14px] font-extrabold text-slate-900 dark:text-white">
              全库公告语义信号分类（实时识别迁移/停服/维护/调价）
            </h3>
            <EChartBox height={165} buildOption={buildSignalsOpt} />
          </div>
        </section>
      </div>

      <hr className="border-slate-200/80 dark:border-slate-800" />

      {/* ==================== SECTION B: OUTAGE ALERTS & 7D ACTIVE PROBES ==================== */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
              05 / OUTAGE WATCHLIST &amp; 7-DAY ACTIVE PROBES
            </div>
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
              近期掉线预警名单与 7 日主动探针明细
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setAlertTab("outages")}
                className={`rounded px-2.5 py-1 text-[11px] font-semibold tnum ${
                  alertTab === "outages"
                    ? "bg-slate-900 text-white dark:bg-teal-600"
                    : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                }`}
              >
                刚掉线 / 异常预警 ({ops.recentOutages.length})
              </button>
              <button
                type="button"
                onClick={() => setAlertTab("probes")}
                className={`rounded px-2.5 py-1 text-[11px] font-semibold tnum ${
                  alertTab === "probes"
                    ? "bg-slate-900 text-white dark:bg-teal-600"
                    : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                }`}
              >
                7日主动探针 ({ops.activeProbes.total})
              </button>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={outageQ}
                onChange={(e) => setOutageQ(e.target.value)}
                placeholder="搜域名或错误码…"
                className="w-40 rounded-md border border-slate-200 bg-transparent py-1 pl-7 pr-2 text-[11.5px] text-slate-700 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:text-slate-200"
              />
            </div>
          </div>
        </div>

        {alertTab === "outages" && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {(
                [
                  ["all", "全部预警"],
                  ["active", "仅公开活跃站"],
                  ["ge3", "连续失败 ≥3 次"],
                ] as const
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setOutageFilter(id)}
                  className={`rounded px-2 py-0.5 font-semibold ${
                    outageFilter === id
                      ? "bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900"
                      : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                  }`}
                >
                  {lbl}
                </button>
              ))}
              <span className="ml-auto text-slate-500 dark:text-slate-400 tnum">
                显示 {filteredOutages.slice(0, 15).length} / {filteredOutages.length} 条（按最近探测与模型规模排序）
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[11.5px] tnum">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <th className="py-1.5 pr-2 font-semibold">站点域名</th>
                    <th className="py-1.5 pr-2 font-semibold">库状态</th>
                    <th className="py-1.5 px-2 text-right font-semibold">连续失败</th>
                    <th className="py-1.5 px-2 font-semibold">错误原因</th>
                    <th className="py-1.5 px-2 text-right font-semibold">Status/Pricing</th>
                    <th className="py-1.5 px-2 text-right font-semibold">模型数</th>
                    <th className="py-1.5 px-2 text-right font-semibold">上次成功</th>
                    <th className="py-1.5 pl-2 text-right font-semibold">最近探测</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOutages.slice(0, 15).map((r) => (
                    <tr
                      key={r.d}
                      className="border-b border-slate-100 hover:bg-slate-50/70 dark:border-slate-800/80 dark:hover:bg-slate-800/40"
                    >
                      <td className="py-1.5 pr-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                        {r.d}
                      </td>
                      <td className="py-1.5 pr-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                            r.isActive
                              ? "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                              : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                          }`}
                        >
                          {r.isActive ? "公开活跃" : "曾在线"}
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-right">
                        <span
                          className={`font-bold ${
                            r.cf >= 5
                              ? "text-rose-600 dark:text-rose-400"
                              : r.cf >= 3
                                ? "text-amber-700 dark:text-amber-400"
                                : "text-slate-700 dark:text-slate-300"
                          }`}
                        >
                          {r.cf} 次
                        </span>
                      </td>
                      <td className="py-1.5 px-2 font-mono text-slate-700 dark:text-slate-300">{r.err}</td>
                      <td className="py-1.5 px-2 text-right font-mono text-slate-500 dark:text-slate-400">
                        {r.statusHttp ?? "—"} / {r.pricingHttp ?? "—"}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-700 dark:text-slate-200">
                        {r.models > 0 ? r.models : "—"}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-500 dark:text-slate-400">
                        {r.lastOkAt ? r.lastOkAt.slice(5, 16).replace("T", " ") : "—"}
                      </td>
                      <td className="py-1.5 pl-2 text-right text-slate-600 dark:text-slate-300">
                        {r.lastAttemptAt.slice(5, 16).replace("T", " ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {alertTab === "probes" && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[11.5px] tnum">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="py-1.5 pr-2 font-semibold">探针站点（7日窗口）</th>
                  <th className="py-1.5 px-2 text-right font-semibold">成功率</th>
                  <th className="py-1.5 px-2 text-right font-semibold">成功 / 样本</th>
                  <th className="py-1.5 px-2 text-right font-semibold">均值 TTFT</th>
                  <th className="py-1.5 px-2 text-right font-semibold">缓存命中</th>
                  <th className="py-1.5 pl-2 text-right font-semibold">计费偏差</th>
                </tr>
              </thead>
              <tbody>
                {filteredProbes.slice(0, 18).map((r) => (
                  <tr
                    key={r.d}
                    className="border-b border-slate-100 dark:border-slate-800/80"
                  >
                    <td className="py-1.5 pr-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {r.d}
                    </td>
                    <td className="py-1.5 px-2 text-right">
                      <span
                        className={`rounded px-1.5 py-0.5 font-semibold ${
                          r.sr >= 90
                            ? "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                            : r.sr > 0
                              ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                              : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                        }`}
                      >
                        {r.sr}%
                      </span>
                    </td>
                    <td className="py-1.5 px-2 text-right text-slate-600 dark:text-slate-300">
                      {r.ok} / {r.tot}
                    </td>
                    <td className="py-1.5 px-2 text-right text-slate-600 dark:text-slate-300">
                      {r.ttftMs != null ? `${(r.ttftMs / 1000).toFixed(2)}s` : "—"}
                    </td>
                    <td className="py-1.5 px-2 text-right text-slate-600 dark:text-slate-300">
                      {r.cachePct != null ? `${r.cachePct}%` : "—"}
                    </td>
                    <td className="py-1.5 pl-2 text-right text-slate-600 dark:text-slate-300">
                      {r.driftPct != null ? `${r.driftPct}%` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <hr className="border-slate-200/80 dark:border-slate-800" />

      {/* ==================== SECTION C: DAILY ANNOUNCEMENT UPDATES & CONFIG FEED ==================== */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400">
              06 / STATION DYNAMICS STREAM · {ops.notices.updatedTotal.toLocaleString()} NOTICE DIFFS ·{" "}
              {ops.configChanges.totalEvents.toLocaleString()} CONFIG CHANGES
            </div>
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
              每日站点公告更新对比（OLD → NEW）、高危信号与倍率异动流
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              基于 `notice-changes.json` 自动去噪比对（剔除排版/分隔符抖动）与 `station-config-changes.json` 每日实时追踪
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-1">
              {(
                [
                  ["notice_diff", `公告更新对比 (${ops.notices.recentUpdates.length})`],
                  ["notice_signal", `高危/运营信号 (${ops.notices.highSignal.length})`],
                  ["config", `倍率/汇率异动 (${ops.configChanges.recent.length})`],
                ] as const
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFeedTab(id)}
                  className={`rounded px-2.5 py-1 text-[11px] font-semibold tnum ${
                    feedTab === id
                      ? "bg-slate-900 text-white dark:bg-teal-600"
                      : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={feedQ}
                onChange={(e) => setFeedQ(e.target.value)}
                placeholder="搜域名或公告关键词…"
                className="w-44 rounded-md border border-slate-200 bg-transparent py-1 pl-7 pr-2 text-[11.5px] text-slate-700 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:text-slate-200"
              />
            </div>
          </div>
        </div>

        {/* Sub-filters */}
        {feedTab !== "config" ? (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => setSignalFilter("all")}
              className={`rounded px-2 py-0.5 font-semibold ${
                signalFilter === "all"
                  ? "bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900"
                  : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
              }`}
            >
              全部信号
            </button>
            {signalTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setSignalFilter(tag)}
                className={`rounded px-2 py-0.5 font-semibold ${
                  signalFilter === tag
                    ? "bg-teal-600 text-white"
                    : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                }`}
              >
                {tag}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {(
              [
                ["all", `全部 (${ops.configChanges.totalEvents.toLocaleString()})`],
                ["groupRatio", `分组倍率 (${ops.configChanges.byType.groupRatio.toLocaleString()})`],
                ["topupRate", `充值比例 (${ops.configChanges.byType.topupRate.toLocaleString()})`],
                ["fxRate", `站内汇率 (${ops.configChanges.byType.fxRate.toLocaleString()})`],
              ] as const
            ).map(([id, lbl]) => (
              <button
                key={id}
                type="button"
                onClick={() => setCfgFilter(id)}
                className={`rounded px-2 py-0.5 font-semibold tnum ${
                  cfgFilter === id
                    ? "bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900"
                    : "border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        )}

        {/* Tab 1: Notice OLD -> NEW Diff Stream */}
        {feedTab === "notice_diff" && (
          <div className="divide-y divide-slate-100 border-t border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {filteredUpdates.slice(0, 14).map((ev, idx) => (
              <div key={`${ev.d}-${ev.at}-${idx}`} className="py-2.5 space-y-1 text-[12px]">
                <div className="flex flex-wrap items-center gap-2 tnum">
                  <span className="font-mono font-bold text-slate-900 dark:text-slate-100">{ev.d}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      ev.changeType === "updated"
                        ? "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                        : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {ev.changeType === "updated" ? "公告更新" : "新捕获"}
                  </span>
                  {ev.tags.map((t) => (
                    <span
                      key={t}
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        SIGNAL_TAG_CLS[t] ?? "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {t}
                    </span>
                  ))}
                  <span className="ml-auto text-[11px] text-slate-400">
                    {ev.at.slice(0, 10)}
                  </span>
                </div>
                {ev.oldExcerpt && (
                  <div className="text-[11.5px] text-slate-400 line-through decoration-slate-300 dark:text-slate-500">
                    旧：{ev.oldExcerpt}
                  </div>
                )}
                <div className="text-[12px] text-slate-700 dark:text-slate-200">
                  新：{ev.newExcerpt}
                </div>
              </div>
            ))}
            {filteredUpdates.length === 0 && (
              <div className="py-8 text-center text-xs text-slate-400">当前筛选下暂无公告更新记录</div>
            )}
          </div>
        )}

        {/* Tab 2: High-Signal Live Notices */}
        {feedTab === "notice_signal" && (
          <div className="divide-y divide-slate-100 border-t border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {filteredHighSignal.slice(0, 16).map((row) => (
              <div key={`${row.d}-${row.at}`} className="py-2.5 space-y-1 text-[12px]">
                <div className="flex flex-wrap items-center gap-2 tnum">
                  <span className="font-mono font-bold text-slate-900 dark:text-slate-100">{row.d}</span>
                  {row.tags.map((t) => (
                    <span
                      key={t}
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        SIGNAL_TAG_CLS[t] ?? "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {t}
                    </span>
                  ))}
                  <span className="ml-auto text-[11px] text-slate-400">{row.at.slice(0, 10)}</span>
                </div>
                <p className="text-[12px] text-slate-700 dark:text-slate-200">{row.excerpt}</p>
              </div>
            ))}
            {filteredHighSignal.length === 0 && (
              <div className="py-8 text-center text-xs text-slate-400">当前筛选下暂无命中信号的公告</div>
            )}
          </div>
        )}

        {/* Tab 3: Station Config & Pricing Multiplier Changes */}
        {feedTab === "config" && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[11.5px] tnum">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="py-1.5 pr-2 font-semibold">站点域名</th>
                  <th className="py-1.5 pr-2 font-semibold">类型</th>
                  <th className="py-1.5 pr-2 font-semibold">变动详情</th>
                  <th className="py-1.5 pl-2 text-right font-semibold">发现时间</th>
                </tr>
              </thead>
              <tbody>
                {filteredConfigs.slice(0, 18).map((r, i) => (
                  <tr
                    key={`${r.d}-${r.at}-${i}`}
                    className="border-b border-slate-100 dark:border-slate-800/80"
                  >
                    <td className="py-1.5 pr-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {r.d}
                    </td>
                    <td className="py-1.5 pr-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                          r.kind === "topupRate"
                            ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                            : r.kind === "fxRate"
                              ? "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                              : "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                        }`}
                      >
                        {CONFIG_KIND_LABEL[r.kind]}
                      </span>
                    </td>
                    <td className="py-1.5 pr-2 text-slate-700 dark:text-slate-200">{r.text}</td>
                    <td className="py-1.5 pl-2 text-right text-slate-500 dark:text-slate-400">
                      {r.at.slice(5, 16).replace("T", " ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
