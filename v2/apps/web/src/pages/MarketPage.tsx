import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { fmtAgeShort, fmtMoney, fmtRank, formatRelativeTime, type MarketRow } from "@relay/shared";
import { fetchMarket } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { PriceDisplay } from "../components/PriceDisplay";
import { StabilityMeter } from "../components/StabilityMeter";
import { StationIdentity } from "../components/StationIdentity";

const DIM_LABELS = ["接口稳定", "开站资历", "价格透明", "社区口碑", "响应速度", "防暗涨", "分组干净"];

export function MarketPage() {
  const { compare } = useAppStore();
  const [model, setModel] = useState("claude-sonnet-5-5");
  const [pmode, setPmode] = useState<"month" | "token">("month");
  const [sort, setSort] = useState("score");
  const [budget, setBudget] = useState("");
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [onlyClean, setOnlyClean] = useState(false);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [inspectRow, setInspectRow] = useState<MarketRow | null>(null);

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: ["market", model, sort, budget, onlyVerified, onlyFree, onlyClean, q.trim(), page],
    queryFn: () =>
      fetchMarket({
        model,
        sort,
        budget,
        onlyVerified,
        onlyFree,
        onlyClean,
        q: q.trim(),
        page,
        pageSize: 20,
      }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const resetPage = () => setPage(1);

  return (
    <div className="space-y-4">
      {/* Compact Consumer-First Title Row */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl dark:text-white">
            不用每月 ¥133 买会员，一眼看清哪家中转站稳又便宜
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            所有数据实时查库 · 价格按每天 50 轮对话估算月费 · 仅展示公开接口在售站点（未人工实测最高 B 级）
            {data?.updatedAt ? ` · ${formatRelativeTime(data.updatedAt)}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/verify"
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700"
          >
            <ShieldCheck className="h-3.5 w-3.5" /> 免费测 Key 验真
          </Link>
        </div>
      </div>

      {/* 5 Clean Executive KPI Cards (Zero Jargon!) */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        <button
          type="button"
          onClick={() => {
            setSort(sort === "price" ? "score" : "price");
            resetPage();
          }}
          className={`rounded-xl border p-3 text-left transition-all ${
            sort === "price"
              ? "border-blue-500 bg-blue-50/40 ring-2 ring-blue-500/20 dark:bg-blue-950/30"
              : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">全网中位月费</div>
          <div className="mt-0.5 text-lg font-extrabold text-rose-700 tnum dark:text-rose-400">
            {data?.kpis.medianMonthlyCny != null ? `≈${fmtMoney(data.kpis.medianMonthlyCny)}/月` : "—"}
          </div>
          <div className="text-[11px] text-slate-500">
            {data?.kpis.medianSavingsPct != null && data.kpis.medianSavingsPct > 0
              ? `比会员省 ${data.kpis.medianSavingsPct}% · 按最便宜排`
              : "点击按最便宜排 ↓"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setSort(sort === "traffic" ? "score" : "traffic");
            resetPage();
          }}
          className={`rounded-xl border p-3 text-left transition-all ${
            sort === "traffic"
              ? "border-blue-500 bg-blue-50/40 ring-2 ring-blue-500/20 dark:bg-blue-950/30"
              : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">热门大站</div>
          <div className="mt-0.5 text-lg font-extrabold text-blue-600 tnum dark:text-blue-400">
            {data?.kpis.topTrafficRank ? fmtRank(data.kpis.topTrafficRank) : "—"}
          </div>
          <div className="truncate text-[11px] text-slate-500">
            {data?.kpis.topTrafficName ? `${data.kpis.topTrafficName} · 按热度排` : "按全球访问热度排"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setOnlyVerified(!onlyVerified);
            resetPage();
          }}
          className={`rounded-xl border p-3 text-left transition-all ${
            onlyVerified
              ? "border-emerald-500 bg-emerald-50/50 ring-2 ring-emerald-500/20 dark:bg-emerald-950/30"
              : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">人工实测通过</div>
          <div className="mt-0.5 text-lg font-extrabold text-emerald-700 tnum dark:text-emerald-400">
            {data ? `${data.kpis.verifiedCount} 家` : "—"}
          </div>
          <div className="text-[11px] text-slate-500">{onlyVerified ? "已筛选只看实测 ✓" : "只看真对话测过 ▸"}</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setOnlyFree(!onlyFree);
            resetPage();
          }}
          className={`rounded-xl border p-3 text-left transition-all ${
            onlyFree
              ? "border-blue-500 bg-blue-50/40 ring-2 ring-blue-500/20 dark:bg-blue-950/30"
              : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          }`}
        >
          <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">0 元免费试</div>
          <div className="mt-0.5 text-lg font-extrabold text-slate-900 tnum dark:text-white">
            {data ? `${data.kpis.freeCount} 家` : "—"}
          </div>
          <div className="text-[11px] text-slate-500">{onlyFree ? "已筛选免费试 ✓" : "免费模型 / 签到先试 ▸"}</div>
        </button>

        <Link
          href="/trust?tab=flagged"
          className="col-span-2 sm:col-span-1 rounded-xl border border-rose-200/80 bg-rose-50/40 p-3 text-left hover:border-rose-300 dark:border-rose-900/60 dark:bg-rose-950/20"
        >
          <div className="flex items-center gap-1 text-[11.5px] font-medium text-rose-700 dark:text-rose-300">
            <ShieldAlert className="h-3.5 w-3.5" /> 避坑预警隔离
          </div>
          <div className="mt-0.5 text-lg font-extrabold text-rose-600 tnum dark:text-rose-400">
            {data ? `${data.kpis.flaggedCount} 家已隔离` : "—"}
          </div>
          <div className="text-[11px] text-rose-600/80 dark:text-rose-300/80">查降智 / 失联黑名单 ↗</div>
        </Link>
      </div>

      {/* Model Switcher + Clean 1-Row Filter Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
          <span className="mr-1 text-xs font-bold text-slate-400">选模型</span>
          {(data?.flagships || []).map((m) => (
            <button
              key={m.slug}
              type="button"
              onClick={() => {
                setModel(m.slug);
                resetPage();
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                model === m.slug
                  ? "bg-blue-600 text-white shadow-xs"
                  : "bg-slate-100/80 text-slate-700 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              }`}
            >
              <span>{m.displayName}</span>
              <span
                className={`rounded px-1 text-[10.5px] tnum ${
                  model === m.slug ? "bg-blue-500/70 text-white" : "bg-white/80 text-slate-500 dark:bg-slate-900 dark:text-slate-400"
                }`}
              >
                {m.stationCount}
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => appStore.setCmdOpen(true)}
            className="ml-auto inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:text-slate-300"
          >
            <Sparkles className="h-3.5 w-3.5" /> 搜全部 8,800+ 模型
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 bg-slate-50/60 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-slate-700 tnum dark:text-slate-200">
              {data ? `${data.pagination.total.toLocaleString()} 家在售` : "加载中…"}
            </span>

            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs dark:border-slate-700 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setPmode("month")}
                className={`rounded-md px-2.5 py-1 font-semibold ${
                  pmode === "month" ? "bg-slate-900 text-white dark:bg-blue-600" : "text-slate-600 dark:text-slate-300"
                }`}
              >
                按月估算
              </button>
              <button
                type="button"
                onClick={() => setPmode("token")}
                className={`rounded-md px-2.5 py-1 font-semibold ${
                  pmode === "token" ? "bg-slate-900 text-white dark:bg-blue-600" : "text-slate-600 dark:text-slate-300"
                }`}
              >
                百万字单价
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs dark:border-slate-700 dark:bg-slate-900">
              {([
                ["score", "综合推荐"],
                ["value", "性价比"],
                ["price", "最便宜"],
                ["traffic", "热门大站"],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setSort(k);
                    resetPage();
                  }}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    sort === k ? "bg-blue-600 text-white" : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <select
              value={budget}
              onChange={(e) => {
                setBudget(e.target.value);
                resetPage();
              }}
              aria-label="按月预算筛选"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="">不限预算</option>
              <option value="m10">≤ ¥10/月</option>
              <option value="m30">≤ ¥30/月</option>
              <option value="m60">≤ ¥60/月</option>
              <option value="d30">省 70% 以上</option>
              <option value="d50">省 50% 以上</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
              <input
                type="checkbox"
                checked={onlyClean}
                onChange={(e) => {
                  setOnlyClean(e.target.checked);
                  resetPage();
                }}
                className="accent-blue-600"
              />
              排除低价组
            </label>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  resetPage();
                }}
                placeholder="筛选站名或域名..."
                className="w-44 rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>
        </div>

        {/* 5-Column High-Density Canonical Table */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/50 text-[11.5px] font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-3">站点 / 综合分</th>
                <th className="px-3 py-2.5">{pmode === "month" ? "估算月费 / 比官网省" : "百万字单价 / 比官网省"}</th>
                <th className="px-3 py-2.5">稳不稳 / 响应</th>
                <th className="hidden md:table-cell px-3 py-2.5">热度 / 资历</th>
                <th className="py-2.5 pl-3 pr-4 text-right">试用与核验</th>
              </tr>
            </thead>
            <tbody className={`divide-y divide-slate-100 dark:divide-slate-800/80 ${isFetching ? "opacity-75" : ""}`}>
              {isLoading && (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-sm text-slate-400">
                    正在从数据库加载实时报价…
                  </td>
                </tr>
              )}
              {isError && (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-sm text-rose-600">
                    加载失败：{error instanceof Error ? error.message : "未知错误"}
                  </td>
                </tr>
              )}
              {!isLoading && !isError && data?.rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-sm text-slate-400">
                    当前筛选条件下暂无站点，可放宽预算或取消勾选筛选。
                  </td>
                </tr>
              )}
              {data?.rows.map((row) => {
                const isCmp = compare.includes(row.domain);
                return (
                  <tr
                    key={row.domain}
                    className="transition-colors hover:bg-slate-50/90 dark:hover:bg-slate-800/40"
                  >
                    <td className="py-3 pl-4 pr-3 max-w-[300px]">
                      <StationIdentity
                        domain={row.domain}
                        name={row.name}
                        grade={row.grade}
                        score={row.score}
                        verifLevel={row.verifLevel}
                        groupCount={row.groupCount}
                        hasCaveatGroups={row.hasCaveatGroups}
                      />
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <PriceDisplay
                        mode={pmode}
                        monthlyCny={row.quote.monthlyCny}
                        inputCny={row.quote.inputCny}
                        outputCny={row.quote.outputCny}
                        savingsPct={row.quote.savingsPct}
                        groupName={row.quote.groupName}
                      />
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <StabilityMeter
                        uptime30d={row.uptime30d}
                        medianMs={row.medianMs}
                        hbStrip={row.hbStrip}
                        verifLevel={row.verifLevel}
                        verifTps={row.verifTps}
                        verifTtftMs={row.verifTtftMs}
                        onClick={() => setInspectRow(row)}
                      />
                    </td>
                    <td className="hidden md:table-cell px-3 py-3 whitespace-nowrap tnum">
                      <div className="text-[13px] font-bold text-slate-800 dark:text-slate-200">
                        {row.trafficRank ? (
                          <span className="text-blue-600 dark:text-blue-400">{fmtRank(row.trafficRank)}</span>
                        ) : (
                          <span>{fmtAgeShort(row.domainAgeDays)}</span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                        {row.trafficRank ? fmtAgeShort(row.domainAgeDays) : `${row.modelCount} 款模型`}
                        {row.reviewCount > 0 && row.reviewAvg != null ? ` · ★${row.reviewAvg}` : ""}
                      </div>
                    </td>
                    <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => appStore.openMiniBrowser(row.domain, row.name)}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-900/60"
                          title="站内小窗打开登录并自动记录监控速度"
                        >
                          <ExternalLink className="h-3 w-3" /> 开窗
                        </button>
                        <button
                          type="button"
                          onClick={() => appStore.openKeyTester(row.domain, row.name)}
                          className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
                        >
                          测Key
                        </button>
                        <button
                          type="button"
                          onClick={() => appStore.toggleCompare(row.domain)}
                          className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                            isCmp
                              ? "border-blue-600 bg-blue-600 text-white"
                              : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                          }`}
                        >
                          {isCmp ? (
                            <span className="inline-flex items-center gap-0.5">
                              <Check className="h-3 w-3" /> 已加
                            </span>
                          ) : (
                            "+对比"
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Clean Server-Side Pagination Footer */}
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            <span className="tnum">
              第 {data.pagination.page} / {data.pagination.totalPages} 页 · 共 {data.pagination.total.toLocaleString()} 家站点
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => Math.min(data.pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Progressive-Disclosure Stability & Score Popover Modal */}
      {inspectRow && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          onClick={() => setInspectRow(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold">{inspectRow.name} · 稳健度拆解</h3>
                <p className="text-xs text-slate-500">综合 {inspectRow.grade} 级 {inspectRow.score.toFixed(1)} 分 · 点击下方看完整 30 天走势</p>
              </div>
              <button type="button" onClick={() => setInspectRow(null)} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-2.5">
              {DIM_LABELS.map((lbl, i) => {
                const v = inspectRow.dims[i] ?? 50;
                return (
                  <div key={lbl} className="flex items-center gap-3 text-xs tnum">
                    <span className="w-16 shrink-0 text-slate-600 dark:text-slate-300">{lbl}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full ${v >= 85 ? "bg-emerald-500" : v >= 60 ? "bg-blue-500" : "bg-amber-500"}`}
                        style={{ width: `${Math.max(4, Math.min(100, v))}%` }}
                      />
                    </div>
                    <span className="w-8 text-right font-bold">{v}</span>
                  </div>
                );
              })}
            </div>
            <div className="mt-5 flex items-center justify-end gap-2">
              <Link
                href={`/site/${encodeURIComponent(inspectRow.domain)}`}
                onClick={() => setInspectRow(null)}
                className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-700"
              >
                查看完整站点档案 →
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
