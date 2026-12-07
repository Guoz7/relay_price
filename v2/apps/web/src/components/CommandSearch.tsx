import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Cpu, Globe, Search, X } from "lucide-react";
import { useLocation } from "wouter";
import { fmtMoney, fmtRank } from "@relay/shared";
import { fetchSearch } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

export function CommandSearch() {
  const { cmdOpen } = useAppStore();
  const [q, setQ] = useState("");
  const [, navigate] = useLocation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        appStore.setCmdOpen(!appStore.getSnapshot().cmdOpen);
      } else if (e.key === "Escape" && appStore.getSnapshot().cmdOpen) {
        appStore.setCmdOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const { data, isFetching } = useQuery({
    queryKey: ["search", q.trim()],
    queryFn: () => fetchSearch(q.trim()),
    enabled: cmdOpen,
    staleTime: 60_000,
  });

  if (!cmdOpen) return null;

  const go = (path: string) => {
    appStore.setCmdOpen(false);
    setQ("");
    navigate(path);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/50 px-4 pt-20 backdrop-blur-xs"
      onClick={() => appStore.setCmdOpen(false)}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            autoFocus
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜任意模型或站点，如 claude / deepseek / dmxapi..."
            className="flex-1 bg-transparent text-sm focus:outline-none"
          />
          {isFetching && <span className="text-xs text-slate-400">检索中…</span>}
          <button type="button" onClick={() => appStore.setCmdOpen(false)} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-3 space-y-4">
          {data?.models && data.models.length > 0 && (
            <div>
              <div className="px-2 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                模型比价（实时查库）
              </div>
              <div className="space-y-0.5">
                {data.models.map((m) => (
                  <button
                    key={m.slug}
                    type="button"
                    onClick={() => go(`/model/${encodeURIComponent(m.slug)}`)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Cpu className="h-4 w-4 shrink-0 text-blue-500" />
                      <span className="font-mono text-xs font-semibold truncate">{m.canonical}</span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0 text-xs tnum">
                      {m.median_monthly_cny != null && (
                        <span className="font-bold text-rose-700 dark:text-rose-400">≈{fmtMoney(m.median_monthly_cny)}/月</span>
                      )}
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {m.station_count} 站
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {data?.stations && data.stations.length > 0 && (
            <div>
              <div className="px-2 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                中转站点档案
              </div>
              <div className="space-y-0.5">
                {data.stations.map((s) => (
                  <button
                    key={s.domain}
                    type="button"
                    onClick={() => go(`/site/${encodeURIComponent(s.domain)}`)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Globe className="h-4 w-4 shrink-0 text-emerald-500" />
                      <span className="font-semibold truncate">{s.name}</span>
                      <span className="font-mono text-xs text-slate-400 truncate">{s.domain}</span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0 text-xs tnum">
                      <span className="font-bold text-slate-700 dark:text-slate-200">{s.grade} {s.score.toFixed(1)}</span>
                      {s.traffic_rank && <span className="text-blue-600 dark:text-blue-400">{fmtRank(s.traffic_rank)}</span>}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {data && data.models.length === 0 && data.stations.length === 0 && (
            <div className="py-8 text-center text-sm text-slate-400">没有找到匹配的模型或站点</div>
          )}
        </div>
      </div>
    </div>
  );
}
