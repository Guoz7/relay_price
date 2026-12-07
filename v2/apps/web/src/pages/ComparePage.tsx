import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Scale, X } from "lucide-react";
import { fmtAgeShort, fmtDiscountZh, fmtMoney, fmtRank, fmtSecZh } from "@relay/shared";
import { fetchCompare } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

export function ComparePage() {
  const { compare } = useAppStore();
  const urlDoms = (new URLSearchParams(window.location.search).get("s") || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const domains = urlDoms.length ? urlDoms.slice(0, 4) : compare;

  const { data, isLoading } = useQuery({
    queryKey: ["compare", domains.join(",")],
    queryFn: () => fetchCompare(domains),
    enabled: domains.length > 0,
  });

  if (domains.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
        <Scale className="mx-auto h-8 w-8 text-slate-300" />
        <h1 className="mt-3 text-lg font-extrabold">还没有加入对比的站点</h1>
        <p className="mt-1 text-xs text-slate-500">在比价大厅点任意 2–4 家站点的「+对比」，即可在此逐项 PK 稳定性与 6 大旗舰真实月费。</p>
        <Link href="/" className="mt-4 inline-block rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700">
          去比价大厅挑站点 →
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-extrabold">站点并排对比 PK</h1>
          <p className="mt-0.5 text-xs text-slate-500">横向对比稳定性、资历与 6 大旗舰主力模型月费估算</p>
        </div>
        <button
          type="button"
          onClick={() => appStore.clearCompare()}
          className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
        >
          清空对比篮
        </button>
      </div>

      {isLoading && <div className="py-12 text-center text-sm text-slate-400">加载对比矩阵…</div>}

      {data && data.stations.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full text-left text-xs tnum">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/40">
                <th className="w-44 py-3 pl-4 pr-3 font-bold text-slate-500">对比维度</th>
                {data.stations.map((s) => (
                  <th key={s.domain} className="px-4 py-3 min-w-[180px]">
                    <div className="flex items-center justify-between gap-2">
                      <Link href={`/site/${encodeURIComponent(s.domain)}`} className="text-sm font-extrabold text-blue-600 hover:underline">
                        {s.name}
                      </Link>
                      <button type="button" onClick={() => appStore.toggleCompare(s.domain)} className="text-slate-400 hover:text-rose-500">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="font-mono text-[11px] font-normal text-slate-400">{s.domain}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">综合稳健分</td>
                {data.stations.map((s) => (
                  <td key={s.domain} className="px-4 py-2.5 font-extrabold">
                    {s.grade} 级 · {s.score.toFixed(1)} 分
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">近 30 天在线 / 响应</td>
                {data.stations.map((s) => (
                  <td key={s.domain} className="px-4 py-2.5 font-bold text-emerald-700 dark:text-emerald-400">
                    {s.uptime_30d != null ? `${Math.round(s.uptime_30d)}%` : "—"} {s.median_ms ? `· ${fmtSecZh(s.median_ms)}` : ""}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">全站价格水平</td>
                {data.stations.map((s) => (
                  <td key={s.domain} className="px-4 py-2.5 font-bold">{fmtDiscountZh(s.off_pct)}</td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">热度 / 建站时长</td>
                {data.stations.map((s) => (
                  <td key={s.domain} className="px-4 py-2.5">
                    {s.traffic_rank ? `${fmtRank(s.traffic_rank)} · ` : ""}
                    {fmtAgeShort(s.domain_age_days)}
                  </td>
                ))}
              </tr>
              {data.models.map((m) => (
                <tr key={m.slug}>
                  <td className="py-2.5 pl-4 pr-3 font-mono font-semibold text-slate-700 dark:text-slate-200">{m.display_name}</td>
                  {data.stations.map((s) => {
                    const cell = data.matrix[m.slug]?.[s.domain];
                    return (
                      <td key={s.domain} className="px-4 py-2.5">
                        {cell?.monthlyCny != null ? (
                          <div>
                            <span className="text-sm font-extrabold text-rose-700 dark:text-rose-400">{fmtMoney(cell.monthlyCny)}/月</span>
                            <div className="text-[11px] text-slate-400">
                              {fmtMoney(cell.inputCny)} / {fmtMoney(cell.outputCny)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-300">未上架</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
