import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Cpu, Globe, Search, ShieldCheck, X } from "lucide-react";
import { useLocation } from "wouter";
import { fmtMoney } from "@relay/shared";
import { fetchSearch, isMaskedDomain } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { getUnifiedRating } from "./StationIdentity";

const FAMILY_ZH: Record<string, string> = {
  claude: "Claude 写代码主力",
  deepseek: "DeepSeek 国产高性价比",
  gpt: "OpenAI 通用对话",
  gemini: "Google 多模态",
  qwen: "通义千问",
  grok: "xAI Grok",
  glm: "智谱 GLM",
  minimax: "MiniMax",
  kimi: "Kimi 长文本",
};

function prettifyModelName(displayName: string, canonical: string): string {
  const dn = (displayName || "").trim();
  if (dn && dn.toLowerCase() !== canonical.toLowerCase()) return dn;
  return canonical
    .replace(/^gpt-/i, "GPT-")
    .replace(/^deepseek-/i, "DeepSeek ")
    .replace(/^claude-/i, "Claude ")
    .replace(/^gemini-/i, "Gemini ")
    .replace(/^qwen-?/i, "Qwen ")
    .replace(/^kimi-?/i, "Kimi ")
    .replace(/-/g, " ")
    .replace(/\b([a-z])/g, (ch) => ch.toUpperCase());
}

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
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            autoFocus
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              if (isFetching) {
                if (q.trim()) {
                  e.preventDefault();
                  go(`/models?q=${encodeURIComponent(q.trim())}`);
                }
                return;
              }
              const firstModel = data?.models?.[0];
              if (firstModel) {
                e.preventDefault();
                go(`/model/${encodeURIComponent(firstModel.slug)}`);
                return;
              }
              const firstStation = data?.stations?.[0];
              if (firstStation) {
                e.preventDefault();
                go(
                  firstStation.siteToken
                    ? `/s/${encodeURIComponent(firstStation.siteToken)}`
                    : `/site/${encodeURIComponent(firstStation.domain)}`,
                );
                return;
              }
              if (q.trim()) {
                e.preventDefault();
                go(`/models?q=${encodeURIComponent(q.trim())}`);
              }
            }}
            placeholder="搜任意模型或站点，如 claude / deepseek / nano ban3 / 兔子API..."
            className="flex-1 bg-transparent text-sm focus:outline-none"
          />
          {isFetching && <span className="text-xs whitespace-nowrap text-slate-400">检索中…</span>}
          <button
            type="button"
            onClick={() => appStore.setCmdOpen(false)}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="关闭搜索"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-3 space-y-4">
          {data?.models && data.models.length > 0 && (
            <div>
              <div className="flex items-baseline justify-between gap-2 px-2 pb-1.5">
                <span className="text-[11px] font-bold tracking-wider text-slate-400">
                  按模型查全网在售站点
                </span>
                <span className="text-[11px] text-slate-400">点下方模型查看全部支持该模型的站</span>
              </div>
              <div className="space-y-0.5">
                {data.models.map((m) => {
                  const friendly = prettifyModelName(m.display_name, m.canonical);
                  const famHint = FAMILY_ZH[m.family];
                  return (
                    <button
                      key={m.slug}
                      type="button"
                      onClick={() => go(`/model/${encodeURIComponent(m.slug)}`)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Cpu className="h-4 w-4 shrink-0 text-blue-500" />
                        <span className="min-w-0 truncate">
                          <span className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
                            {friendly}
                          </span>
                          <span className="ml-2 font-mono text-[11.5px] text-slate-400">{m.canonical}</span>
                          {famHint && (
                            <span className="ml-2 hidden sm:inline text-[11px] text-slate-400">· {famHint}</span>
                          )}
                        </span>
                      </span>
                      <span className="flex items-center gap-2 shrink-0 text-xs tnum">
                        {m.median_monthly_cny != null && (
                          <span className="font-semibold text-rose-600 dark:text-rose-400">
                            月估 {fmtMoney(m.median_monthly_cny)}
                          </span>
                        )}
                        <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                          {m.station_count.toLocaleString()} 站
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {data?.stations && data.stations.length > 0 && (
            <div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 px-2 pb-1.5">
                <span className="text-[11px] font-bold tracking-wider text-slate-400">
                  中转站点档案
                </span>
                <span className="text-[11px] text-slate-400">
                  按站名/域名匹配（想查所有支持该模型的站，请点上方模型）
                </span>
              </div>
              <div className="space-y-0.5">
                {data.stations.map((s) => {
                  const rating = getUnifiedRating(s.score, "L0", s.grade);
                  const sHref = s.siteToken
                    ? `/s/${encodeURIComponent(s.siteToken)}`
                    : `/site/${encodeURIComponent(s.domain)}`;
                  const masked = isMaskedDomain(s.domain);
                  return (
                    <button
                      key={s.siteToken || s.domain}
                      type="button"
                      onClick={() => go(sHref)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Globe className="h-4 w-4 shrink-0 text-emerald-500" />
                        <span className="font-semibold truncate text-slate-900 dark:text-slate-100">{s.name}</span>
                        <span className="inline-flex items-center gap-1 min-w-0 font-mono text-xs text-slate-400">
                          <span className="truncate">{s.domain}</span>
                          {masked && (
                            <span
                              className="inline-flex shrink-0 items-center text-slate-400/90 dark:text-slate-500"
                              title="域名已防搬运脱敏，点站内开窗或复制接口地址时自动解锁完整地址"
                            >
                              <ShieldCheck className="h-3 w-3" />
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="flex items-center gap-2 shrink-0 text-xs tnum">
                        <span
                          className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          title={`综合稳健分 ${s.grade} 级 ${s.score.toFixed(1)} / 100`}
                        >
                          ★ {rating.stars.toFixed(1)}
                        </span>
                        {s.traffic_rank != null && s.traffic_rank <= 200_000 && (
                          <span className="text-[11.5px] font-medium text-blue-600 dark:text-blue-400">热门大站</span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {data && data.models.length === 0 && data.stations.length === 0 && (
            <div className="py-8 text-center text-sm text-slate-400">
              <div>没有找到匹配的模型或站点</div>
              {q.trim() && (
                <button
                  type="button"
                  onClick={() => go(`/models?q=${encodeURIComponent(q.trim())}`)}
                  className="mt-2 inline-flex items-center gap-1 rounded-md bg-blue-50 px-3 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  去全模型库搜索「{q.trim()}」 →
                </button>
              )}
            </div>
          )}
          {q.trim() && (data?.models?.length || 0) > 0 && (
            <div className="border-t border-slate-100 pt-2 text-right dark:border-slate-800">
              <button
                type="button"
                onClick={() => go(`/models?q=${encodeURIComponent(q.trim())}`)}
                className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                去全模型库查看「{q.trim()}」全部结果 →
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
