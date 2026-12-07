import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import { ExternalLink } from "lucide-react";
import { fmtAgeShort, fmtMoney, fmtRank } from "@relay/shared";
import { fetchModelDetail } from "../lib/api";
import { appStore } from "../lib/store";
import { PriceDisplay } from "../components/PriceDisplay";
import { StabilityMeter } from "../components/StabilityMeter";
import { StationIdentity } from "../components/StationIdentity";

export function ModelDetailPage() {
  const params = useParams<{ slug: string }>();
  const slug = decodeURIComponent(params.slug || "").toLowerCase();
  const [sort, setSort] = useState("price");
  const [onlyClean, setOnlyClean] = useState(false);
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [page, setPage] = useState(1);

  const { data, isLoading, isError } = useQuery({
    queryKey: ["model-detail", slug, sort, onlyClean, onlyVerified, page],
    queryFn: () => fetchModelDetail(slug, { sort, onlyClean, onlyVerified, page }),
    enabled: !!slug,
    placeholderData: keepPreviousData,
  });

  if (isLoading) return <div className="py-16 text-center text-sm text-slate-400">正在查库加载模型全网比价…</div>;
  if (isError || !data?.ok) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
        <p className="font-bold">未找到模型：{slug}</p>
        <Link href="/" className="mt-2 inline-block text-sm text-blue-600 hover:underline">
          ← 返回比价大厅
        </Link>
      </div>
    );
  }

  const { model, rows, pagination } = data;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div>
          <div className="text-xs font-semibold text-blue-600 dark:text-blue-400">单模型全网实时比价</div>
          <h1 className="mt-0.5 font-mono text-2xl font-extrabold tracking-tight">{model.canonical}</h1>
          <p className="mt-1 text-xs text-slate-500">
            官网参考价：
            {model.official_in_cny != null
              ? `输入 ${fmtMoney(model.official_in_cny)} / 输出 ${fmtMoney(model.official_out_cny)}（每百万字）`
              : "暂无公开官网价"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 tnum">
          <div className="rounded-xl bg-slate-50 px-3.5 py-2 dark:bg-slate-950">
            <div className="text-[11px] text-slate-500">在售站点</div>
            <div className="text-base font-extrabold">{model.station_count} 家</div>
          </div>
          <div className="rounded-xl bg-rose-50/70 px-3.5 py-2 dark:bg-rose-950/40">
            <div className="text-[11px] text-rose-700 dark:text-rose-300">全网中位月费</div>
            <div className="text-base font-extrabold text-rose-700 dark:text-rose-400">
              {model.median_monthly_cny != null ? `≈${fmtMoney(model.median_monthly_cny)}/月` : "—"}
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 text-xs dark:border-slate-800">
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5 dark:border-slate-700">
            <button
              type="button"
              onClick={() => {
                setSort("price");
                setPage(1);
              }}
              className={`rounded-md px-3 py-1 font-semibold ${sort === "price" ? "bg-blue-600 text-white" : "text-slate-600 dark:text-slate-300"}`}
            >
              按最低价
            </button>
            <button
              type="button"
              onClick={() => {
                setSort("score");
                setPage(1);
              }}
              className={`rounded-md px-3 py-1 font-semibold ${sort === "score" ? "bg-blue-600 text-white" : "text-slate-600 dark:text-slate-300"}`}
            >
              按综合稳健分
            </button>
          </div>
          <div className="flex items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium">
              <input type="checkbox" checked={onlyVerified} onChange={(e) => { setOnlyVerified(e.target.checked); setPage(1); }} className="accent-blue-600" />
              只看已实测
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium">
              <input type="checkbox" checked={onlyClean} onChange={(e) => { setOnlyClean(e.target.checked); setPage(1); }} className="accent-blue-600" />
              排除低价组
            </label>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/50 text-[11.5px] font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-950/30">
                <th className="py-2.5 pl-4 pr-3">站点</th>
                <th className="px-3 py-2.5">估算月费 / 单价</th>
                <th className="px-3 py-2.5">稳不稳 / 响应</th>
                <th className="hidden md:table-cell px-3 py-2.5">热度 / 站龄</th>
                <th className="py-2.5 pl-3 pr-4 text-right">试用</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((r) => (
                <tr key={r.domain} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-3 pl-4 pr-3">
                    <StationIdentity
                      domain={r.domain}
                      name={r.name}
                      grade={r.grade}
                      score={r.score}
                      verifLevel={r.verif_level}
                      hasCaveatGroups={r.has_caveat_groups === 1}
                    />
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    <PriceDisplay
                      mode="month"
                      monthlyCny={r.monthly_cny}
                      inputCny={r.input_cny}
                      outputCny={r.output_cny}
                      savingsPct={r.savings_pct}
                      groupName={r.group_name}
                    />
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    <StabilityMeter uptime30d={r.uptime_30d} medianMs={r.median_ms} hbStrip={r.hb_strip} verifLevel={r.verif_level} />
                  </td>
                  <td className="hidden md:table-cell px-3 py-3 text-xs text-slate-500 tnum">
                    {r.traffic_rank ? fmtRank(r.traffic_rank) : fmtAgeShort(r.domain_age_days)}
                  </td>
                  <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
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

        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            <span>
              第 {pagination.page} / {pagination.totalPages} 页 · 共 {pagination.total} 家
            </span>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
