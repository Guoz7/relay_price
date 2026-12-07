import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link } from "wouter";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, ExternalLink, Search, ShieldCheck } from "lucide-react";
import { fmtMoney, fmtSecZh, stationMonogram } from "@relay/shared";
import { fetchLeaderboard, type LeaderboardQuote, type LeaderboardRow } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

function ModelPriceCell({ q, mode }: { q: LeaderboardQuote | null; mode: "month" | "token" }) {
  if (!q) return <span className="text-xs text-slate-300 dark:text-slate-700">未上架</span>;
  if (mode === "token") {
    return (
      <div className="tnum">
        <div className="text-[14px] font-extrabold text-rose-700 dark:text-rose-400">
          {fmtMoney(q.inCny)}
          <span className="text-[11px] font-medium text-slate-400"> / {fmtMoney(q.outCny)}</span>
        </div>
        <div className="text-[11px] text-slate-400">≈{fmtMoney(q.mon)}/月</div>
      </div>
    );
  }
  return (
    <div className="tnum">
      <div className="text-[15.5px] font-extrabold text-rose-700 dark:text-rose-400">
        {fmtMoney(q.mon)}
        <span className="text-[11px] font-semibold text-slate-400">/月</span>
      </div>
      <div className="text-[11px] text-slate-400">
        {fmtMoney(q.inCny)} / {fmtMoney(q.outCny)}
      </div>
    </div>
  );
}

function TopupCell({ row }: { row: LeaderboardRow }) {
  const tp = row.topupPrice;
  const isDiscount = tp != null && tp <= 2.5;
  return (
    <div className="tnum">
      {tp != null ? (
        <div className="flex items-center gap-1.5">
          <span
            className={`text-[13.5px] font-extrabold ${
              isDiscount ? "text-emerald-700 dark:text-emerald-400" : "text-slate-800 dark:text-slate-200"
            }`}
          >
            ¥{Number(tp.toFixed(2))} = $1
          </span>
          {isDiscount && (
            <span className="rounded bg-emerald-50 px-1 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              折价充
            </span>
          )}
        </div>
      ) : (
        <span className="text-xs text-slate-400">充值比例未公开</span>
      )}
      <div className="mt-0.5 text-[11px]">
        {row.hasCaveatGroups ? (
          <span
            className="text-amber-700 dark:text-amber-400"
            title="含低价特惠或逆向分组，下单前请核对分组名称"
          >
            ⚠ 含低价特惠组
          </span>
        ) : (
          <span className="text-slate-400">纯常规分组</span>
        )}
      </div>
    </div>
  );
}

function StatusCell({ row }: { row: LeaderboardRow }) {
  const isProbed = row.verifLevel === "L2+" || row.verifLevel === "L4+";
  if (isProbed) {
    return (
      <div className="tnum">
        <div className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-400">
          <ShieldCheck className="h-3.5 w-3.5" />
          {row.verifTtftMs ? `首字 ${fmtSecZh(row.verifTtftMs)}` : "已通过实测"}
          {row.verifTps ? ` · ${row.verifTps} 字/秒` : ""}
        </div>
        <div className="mt-0.5 text-[11px] text-slate-500">
          {row.verifCacheRate != null ? `真缓存命中 ${Math.round(row.verifCacheRate * 100)}%` : "真实对话核验通过"}
        </div>
      </div>
    );
  }
  const hasIssue = (row.uptime30d != null && row.uptime30d < 95) || (row.medianMs != null && row.medianMs > 3000);
  if (hasIssue) {
    return (
      <div className="tnum">
        <div className="inline-flex items-center gap-1 text-xs font-bold text-amber-700 dark:text-amber-400">
          <AlertTriangle className="h-3.5 w-3.5" />
          {row.uptime30d != null && row.uptime30d < 95
            ? `近期掉线 (${Math.round(row.uptime30d)}%)`
            : `接口偏慢 ${fmtSecZh(row.medianMs)}`}
        </div>
        <div className="mt-0.5 text-[11px] text-slate-400">建议先小额或带 Key 试测</div>
      </div>
    );
  }
  return (
    <div className="tnum">
      <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
        未实测对话
        {row.medianMs ? ` · 响应 ${fmtSecZh(row.medianMs)}` : ""}
      </div>
      <div className="mt-0.5 text-[11px] text-slate-400">仅公开报价，点右侧可测 Key</div>
    </div>
  );
}

export function LeaderboardPage() {
  const { compare } = useAppStore();
  const [sort, setSort] = useState("recommend");
  const [pmode, setPmode] = useState<"month" | "token">("month");
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [onlyClean, setOnlyClean] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [onlyClaudeCode, setOnlyClaudeCode] = useState(false);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["leaderboard", sort, onlyVerified, onlyClean, onlyFree, onlyClaudeCode, q.trim(), page],
    queryFn: () =>
      fetchLeaderboard({
        sort,
        onlyVerified,
        onlyClean,
        onlyFree,
        onlyClaudeCode,
        q: q.trim(),
        page,
      }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const reset = () => setPage(1);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">主力模型横评比价榜</h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            直接横向对比 <strong className="text-slate-700 dark:text-slate-200">Claude / GPT / DeepSeek 真实人民币实付价、充值比例、分组透明度与实测速度</strong>，一眼挑出稳又划算的中转站
          </p>
        </div>
        {data && (
          <div className="flex flex-wrap items-center gap-2 text-xs tnum">
            <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold dark:border-slate-800 dark:bg-slate-900">
              在榜 <b>{data.summary.totalStations.toLocaleString()}</b> 站
            </span>
            <span className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 font-semibold text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
              折价充 <b>{data.summary.discountTopupCount.toLocaleString()}</b> 站
            </span>
            <span className="rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1 font-semibold text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300">
              已实测 <b>{data.summary.verifiedCount}</b> 站
            </span>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {/* Crisp Buyer Sort & Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 bg-slate-50/60 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-white p-0.5 text-xs dark:border-slate-700 dark:bg-slate-900">
              {([
                ["recommend", "综合推荐"],
                ["claude", "Claude 最便宜"],
                ["gpt", "GPT 最便宜"],
                ["deepseek", "DeepSeek 最便宜"],
                ["topup", "充值比例最低"],
                ["verified", "已实测优先"],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setSort(k);
                    reset();
                  }}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    sort === k ? "bg-blue-600 text-white" : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs dark:border-slate-700 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setPmode("month")}
                className={`rounded-md px-2 py-1 font-semibold ${
                  pmode === "month" ? "bg-slate-900 text-white dark:bg-blue-600" : "text-slate-500"
                }`}
              >
                按月估算
              </button>
              <button
                type="button"
                onClick={() => setPmode("token")}
                className={`rounded-md px-2 py-1 font-semibold ${
                  pmode === "token" ? "bg-slate-900 text-white dark:bg-blue-600" : "text-slate-500"
                }`}
              >
                百万字单价
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 font-medium dark:border-slate-700 dark:bg-slate-900">
              <input type="checkbox" checked={onlyClaudeCode} onChange={(e) => { setOnlyClaudeCode(e.target.checked); reset(); }} className="accent-blue-600" />
              Claude Code
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 font-medium dark:border-slate-700 dark:bg-slate-900">
              <input type="checkbox" checked={onlyClean} onChange={(e) => { setOnlyClean(e.target.checked); reset(); }} className="accent-blue-600" />
              纯常规
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 font-medium dark:border-slate-700 dark:bg-slate-900">
              <input type="checkbox" checked={onlyFree} onChange={(e) => { setOnlyFree(e.target.checked); reset(); }} className="accent-blue-600" />
              免费试
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 font-medium dark:border-slate-700 dark:bg-slate-900">
              <input type="checkbox" checked={onlyVerified} onChange={(e) => { setOnlyVerified(e.target.checked); reset(); }} className="accent-blue-600" />
              已实测
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  reset();
                }}
                placeholder="搜站名/域名..."
                className="w-36 rounded-lg border border-slate-200 bg-white py-1 pl-7 pr-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>
        </div>

        {/* High-Signal 7-Column Buyer Table */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/50 text-[11.5px] font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-3">站点与核心卖点</th>
                <th className="px-3 py-2.5 cursor-pointer hover:text-blue-600" onClick={() => { setSort("claude"); reset(); }}>
                  Claude Sonnet {sort === "claude" ? "▲" : ""}
                </th>
                <th className="px-3 py-2.5 cursor-pointer hover:text-blue-600" onClick={() => { setSort("gpt"); reset(); }}>
                  GPT-6.1 Sol {sort === "gpt" ? "▲" : ""}
                </th>
                <th className="px-3 py-2.5 cursor-pointer hover:text-blue-600" onClick={() => { setSort("deepseek"); reset(); }}>
                  DeepSeek V4.1 {sort === "deepseek" ? "▲" : ""}
                </th>
                <th className="px-3 py-2.5 cursor-pointer hover:text-blue-600" onClick={() => { setSort("topup"); reset(); }}>
                  充值比例 / 分组 {sort === "topup" ? "▲" : ""}
                </th>
                <th className="hidden lg:table-cell px-3 py-2.5">实测速度 / 异常</th>
                <th className="py-2.5 pl-3 pr-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className={`divide-y divide-slate-100 dark:divide-slate-800/80 ${isFetching ? "opacity-75" : ""}`}>
              {isLoading && (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                    正在加载全网主力比价排行…
                  </td>
                </tr>
              )}
              {data?.rows.map((row) => {
                const isCmp = compare.includes(row.domain);
                return (
                  <tr key={row.domain} className="hover:bg-slate-50/90 dark:hover:bg-slate-800/40">
                    <td className="py-3 pl-4 pr-3 max-w-[260px]">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-xs font-extrabold text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
                          {stationMonogram(row.name, row.domain)}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Link
                              href={`/site/${encodeURIComponent(row.domain)}`}
                              className="truncate text-[14.5px] font-bold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                            >
                              {row.name}
                            </Link>
                            {row.hasAnthropic && (
                              <span className="rounded bg-indigo-50 px-1 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                                Claude Code
                              </span>
                            )}
                            {row.hasFree && (
                              <span className="rounded bg-emerald-50 px-1 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                免费试
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-slate-500">
                            <span className="font-mono truncate">{row.domain}</span>
                            {row.reviewCount > 0 && row.reviewAvg != null && (
                              <span className="text-amber-600 font-semibold">★{row.reviewAvg}</span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <ModelPriceCell q={row.claude} mode={pmode} />
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <ModelPriceCell q={row.gpt} mode={pmode} />
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <ModelPriceCell q={row.deepseek} mode={pmode} />
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <TopupCell row={row} />
                    </td>
                    <td className="hidden lg:table-cell px-3 py-3 whitespace-nowrap">
                      <StatusCell row={row} />
                    </td>
                    <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => appStore.openMiniBrowser(row.domain, row.name)}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                        >
                          <ExternalLink className="h-3 w-3" /> 开窗
                        </button>
                        <button
                          type="button"
                          onClick={() => appStore.openKeyTester(row.domain, row.name)}
                          className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                        >
                          测Key
                        </button>
                        <button
                          type="button"
                          onClick={() => appStore.toggleCompare(row.domain)}
                          className={`rounded-lg border px-2 py-1.5 text-xs font-semibold ${
                            isCmp
                              ? "border-blue-600 bg-blue-600 text-white"
                              : "border-slate-200 text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:text-slate-300"
                          }`}
                        >
                          {isCmp ? <Check className="h-3.5 w-3.5" /> : "+对比"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {data && (
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            <span className="tnum">
              第 {data.pagination.page} / {data.pagination.totalPages} 页 · 共 {data.pagination.total.toLocaleString()} 家站点
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => Math.min(data.pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
