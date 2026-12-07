import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { ExternalLink, Search, ShieldAlert, ShieldCheck, Sparkles, TrendingDown, TrendingUp } from "lucide-react";
import { fmtAgeShort, fmtDiscountZh, fmtMoney, fmtRank, formatRelativeTime } from "@relay/shared";
import { fetchChanges, fetchTrust } from "../lib/api";
import { appStore } from "../lib/store";
import { StabilityMeter } from "../components/StabilityMeter";
import { StationIdentity } from "../components/StationIdentity";

export function SignalsPage({ defaultMode = "changes" }: { defaultMode?: "changes" | "trust" }) {
  const [location] = useLocation();
  const [mode, setMode] = useState<"changes" | "trust">(location.startsWith("/trust") ? "trust" : defaultMode);

  // Changes state
  const [chgType, setChgType] = useState("all");
  const [chgQ, setChgQ] = useState("");
  const [chgPage, setChgPage] = useState(1);

  // Trust state
  const initTab = new URLSearchParams(window.location.search).get("tab") || "verified";
  const [trustTab, setTrustTab] = useState(initTab);
  const [trustPage, setTrustPage] = useState(1);

  const changesQ = useQuery({
    queryKey: ["changes", chgType, chgQ.trim(), chgPage],
    queryFn: () => fetchChanges({ type: chgType, q: chgQ.trim(), page: chgPage }),
    enabled: mode === "changes",
    placeholderData: keepPreviousData,
  });

  const trustQ = useQuery({
    queryKey: ["trust", trustTab, trustPage],
    queryFn: () => fetchTrust(trustTab, trustPage),
    enabled: mode === "trust",
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight">调价动态与避坑红黑榜</h1>
          <p className="mt-1 text-xs text-slate-500">所有涨降价变动、已实测白名单、风险隔离黑名单与 0 元试水全部直连实时库</p>
        </div>
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 text-xs font-bold dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setMode("changes")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 ${
              mode === "changes" ? "bg-blue-600 text-white" : "text-slate-600 dark:text-slate-300"
            }`}
          >
            <TrendingDown className="h-3.5 w-3.5" /> 近期调价监控
          </button>
          <button
            type="button"
            onClick={() => setMode("trust")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 ${
              mode === "trust" ? "bg-blue-600 text-white" : "text-slate-600 dark:text-slate-300"
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5" /> 红黑榜与免费试
          </button>
        </div>
      </div>

      {mode === "changes" && (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {([
                ["all", `全部 (${(changesQ.data?.counts.down || 0) + (changesQ.data?.counts.up || 0) + (changesQ.data?.counts.new || 0)})`],
                ["down", `降价 (${changesQ.data?.counts.down || 0})`],
                ["up", `涨价预警 (${changesQ.data?.counts.up || 0})`],
                ["new", `上新 (${changesQ.data?.counts.new || 0})`],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setChgType(k);
                    setChgPage(1);
                  }}
                  className={`rounded-lg px-2.5 py-1 font-semibold ${
                    chgType === k ? "bg-slate-900 text-white dark:bg-blue-600" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={chgQ}
                onChange={(e) => {
                  setChgQ(e.target.value);
                  setChgPage(1);
                }}
                placeholder="筛选站名或模型..."
                className="w-48 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tnum">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-slate-500 dark:border-slate-800 dark:bg-slate-950/30">
                  <th className="py-2.5 pl-4 pr-3">变动</th>
                  <th className="px-3 py-2.5">站点</th>
                  <th className="px-3 py-2.5">模型</th>
                  <th className="px-3 py-2.5 text-right">原价 → 新价（输入/百万）</th>
                  <th className="py-2.5 pl-3 pr-4 text-right">时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {changesQ.data?.rows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 pl-4 pr-3">
                      {r.change_type === "down" ? (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          <TrendingDown className="h-3 w-3" /> 降价
                        </span>
                      ) : r.change_type === "up" ? (
                        <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-1.5 py-0.5 font-bold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                          <TrendingUp className="h-3 w-3" /> 涨价
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 font-bold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                          <Sparkles className="h-3 w-3" /> 上新
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-semibold">
                      <Link href={`/site/${encodeURIComponent(r.station_domain)}`} className="hover:text-blue-600">
                        {r.station_name}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 font-mono">
                      <Link href={`/model/${encodeURIComponent(r.model_slug)}`} className="hover:text-blue-600">
                        {r.model_name}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <span className="text-slate-400">{fmtMoney(r.old_in_cny)}</span>
                      <span className="mx-1.5 text-slate-400">→</span>
                      <span className="font-extrabold text-rose-700 dark:text-rose-400">{fmtMoney(r.new_in_cny)}</span>
                      {r.pct_delta != null && (
                        <span className={`ml-1.5 font-bold ${r.pct_delta < 0 ? "text-emerald-600" : "text-rose-600"}`}>
                          {r.pct_delta > 0 ? `+${r.pct_delta}%` : `${r.pct_delta}%`}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pl-3 pr-4 text-right text-slate-400">{formatRelativeTime(r.occurred_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {changesQ.data && changesQ.data.pagination.totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
              <span>
                第 {changesQ.data.pagination.page} / {changesQ.data.pagination.totalPages} 页
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={chgPage <= 1}
                  onClick={() => setChgPage((p) => p - 1)}
                  className="rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={chgPage >= changesQ.data.pagination.totalPages}
                  onClick={() => setChgPage((p) => p + 1)}
                  className="rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {mode === "trust" && (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3 text-xs dark:border-slate-800">
            {[
              ["verified", `人工实测通过 (${trustQ.data?.counts.verified ?? 0})`, ShieldCheck],
              ["flagged", `避坑预警隔离 (${trustQ.data?.counts.flagged ?? 0})`, ShieldAlert],
              ["free", `0 元免费试水 (${trustQ.data?.counts.free ?? 0})`, Sparkles],
            ].map(([k, lbl, Icon]) => {
              const Ic = Icon as typeof ShieldCheck;
              return (
                <button
                  key={k as string}
                  type="button"
                  onClick={() => {
                    setTrustTab(k as string);
                    setTrustPage(1);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold ${
                    trustTab === k ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  <Ic className="h-3.5 w-3.5" /> {lbl as string}
                </button>
              );
            })}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/50 text-[11.5px] font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-950/30">
                  <th className="py-2.5 pl-4 pr-3">站点</th>
                  <th className="px-3 py-2.5">{trustTab === "flagged" ? "隔离原因" : "相对官网价"}</th>
                  <th className="px-3 py-2.5">稳定性 / 响应</th>
                  <th className="hidden md:table-cell px-3 py-2.5">热度 / 资历</th>
                  <th className="py-2.5 pl-3 pr-4 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {trustQ.data?.rows.map((r) => (
                  <tr key={r.domain} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 pl-4 pr-3">
                      <StationIdentity
                        domain={r.domain}
                        name={r.name}
                        grade={r.grade}
                        score={r.score}
                        verifLevel={r.verif_level}
                        groupCount={r.group_count}
                      />
                    </td>
                    <td className="px-3 py-3 text-xs">
                      {trustTab === "flagged" ? (
                        <span className="rounded bg-rose-50 px-2 py-0.5 font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                          {r.flag_reason || "连续失联 / 异常"}
                        </span>
                      ) : (
                        <span className="font-bold text-rose-700 dark:text-rose-400">{fmtDiscountZh(r.off_pct)}</span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <StabilityMeter
                        uptime30d={r.uptime_30d}
                        medianMs={r.median_ms}
                        hbStrip={r.hb_strip}
                        verifLevel={r.verif_level}
                        verifTps={r.verif_tps}
                        verifTtftMs={r.verif_ttft_ms}
                      />
                    </td>
                    <td className="hidden md:table-cell px-3 py-3 text-xs text-slate-500 tnum">
                      {r.traffic_rank ? fmtRank(r.traffic_rank) : fmtAgeShort(r.domain_age_days)}
                    </td>
                    <td className="py-3 pl-3 pr-4 text-right">
                      <button
                        type="button"
                        onClick={() => appStore.openMiniBrowser(r.domain, r.name)}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                      >
                        <ExternalLink className="h-3 w-3" /> 开窗
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
