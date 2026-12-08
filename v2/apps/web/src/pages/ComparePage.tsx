import { useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { ExternalLink, Globe, Scale, ShieldAlert, ShieldCheck, Sparkles, X } from "lucide-react";
import { fmtAgeShort, fmtDiscountZh, fmtMoney, fmtRank, fmtSecZh } from "@relay/shared";
import {
  ApiError,
  type CompareResponse,
  fetchCompare,
  fetchSiteDetail,
  getCachedReveal,
  isMaskedDomain,
  revealSite,
} from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

type CompareStationExt = CompareResponse["stations"][number] & {
  verif_ttft_ms?: number | null;
  verif_tps?: number | null;
  is_flagged?: number | boolean | null;
  flag_reason?: string | null;
};

const FLAG_REASON_ZH: Record<string, string> = {
  suspect: "疑似掺假 / 异常",
  suspicious: "疑似掺假 / 异常",
  downgraded: "实测降智 / 替换模型",
  fake: "模型造假",
  spoof: "模型造假",
  offline: "连续失联",
  scam: "跑路 / 诈骗风险",
};

function formatFlagHintZh(raw: string | null | undefined): string {
  const clean = (raw || "").trim();
  if (!clean) return "实测发现异常或疑似降智，请谨慎充值";
  const lower = clean.toLowerCase();
  if (FLAG_REASON_ZH[lower]) return FLAG_REASON_ZH[lower];
  for (const [k, v] of Object.entries(FLAG_REASON_ZH)) {
    if (lower.includes(k)) return v;
  }
  return /[\u4e00-\u9fff]/.test(clean) ? clean : "存在异常风险，请谨慎充值";
}

function normalizeCompareId(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("rp_") ? trimmed : trimmed.toLowerCase();
}

export function ComparePage() {
  const { compare, siteTokenMap } = useAppStore();
  const [, setLocation] = useLocation();
  const wouterSearch = useSearch();
  const [, bumpSearch] = useState(0);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [revealedDomains, setRevealedDomains] = useState<Record<string, string>>({});
  const [revealErr, setRevealErr] = useState("");

  const currentSearch = typeof window !== "undefined" ? window.location.search : wouterSearch;
  const searchParams = new URLSearchParams(currentSearch);
  const hasUrlS = searchParams.has("s");
  const urlDoms = (searchParams.get("s") || "")
    .split(",")
    .map(normalizeCompareId)
    .filter(Boolean)
    .slice(0, 4);

  const domains = hasUrlS ? urlDoms : compare.slice(0, 4);

  const { data, isLoading } = useQuery({
    queryKey: ["compare", domains.join(",")],
    queryFn: () => fetchCompare(domains),
    enabled: domains.length > 0,
  });

  // Enrich up to 4 stations with site-detail cache so verifTtftMs & flagReason are 100% consistent with homepage
  const detailQueries = useQueries({
    queries: domains.map((d) => ({
      queryKey: ["site-detail", d],
      queryFn: () => fetchSiteDetail(d),
      staleTime: 300_000,
      retry: false,
    })),
  });

  const detailByKey = new Map<string, NonNullable<(typeof detailQueries)[number]["data"]>["station"]>();
  for (const q of detailQueries) {
    if (q.data?.ok) {
      const st = q.data.station;
      detailByKey.set(st.domain.toLowerCase(), st);
      if (st.siteToken) {
        detailByKey.set(st.siteToken, st);
      }
    }
  }

  const handleRemoveStation = (targetStation: CompareStationExt) => {
    const sTok = targetStation.siteToken;
    const sDom = targetStation.domain.trim().toLowerCase();
    const mappedReal = sTok ? siteTokenMap[sTok] : undefined;
    const next = domains.filter((d) => {
      if (sTok && d === sTok) return false;
      const dLow = d.toLowerCase();
      if (dLow === sDom) return false;
      if (mappedReal && dLow === mappedReal) return false;
      if (sTok && siteTokenMap[d] && mappedReal && siteTokenMap[d] === mappedReal) return false;
      return true;
    });
    appStore.clearCompare();
    for (const d of next) {
      appStore.toggleCompare(d);
    }
    if (next.length > 0 && hasUrlS) {
      setLocation(`/compare?s=${encodeURIComponent(next.join(","))}`, { replace: true });
    } else {
      setLocation("/compare", { replace: true });
    }
    bumpSearch((n) => n + 1);
  };

  const handleOutboundVisit = async (s: CompareStationExt) => {
    const targetId = s.siteToken || s.domain;
    setRevealErr("");
    const popup = window.open("", "_blank");
    if (popup) {
      popup.opener = null;
    }
    setOpeningId(targetId);
    try {
      const res = await revealSite(targetId, "visit");
      appStore.rememberSiteToken(targetId, res.domain);
      setRevealedDomains((prev) => ({ ...prev, [targetId]: res.domain }));
      const url = res.goUrl || res.baseUrl || `https://${res.domain}`;
      if (popup && !popup.closed) {
        popup.location.replace(url);
      } else {
        window.location.assign(url);
      }
    } catch (err) {
      if (popup && !popup.closed) {
        popup.close();
      }
      if (err instanceof ApiError && (err.status === 429 || err.code === "reveal_rate_limited")) {
        setRevealErr("操作过于频繁，请稍等 1 分钟后再试（登录后可享更高解锁额度）");
      } else {
        setRevealErr(err instanceof Error ? err.message : "暂时无法打开站点官网，请稍后重试");
      }
    } finally {
      setOpeningId(null);
    }
  };

  const handleClearAll = () => {
    appStore.clearCompare();
    setLocation("/compare", { replace: true });
    bumpSearch((n) => n + 1);
  };

  if (domains.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
        <Scale className="mx-auto h-8 w-8 text-slate-300" />
        <h1 className="mt-3 text-lg font-extrabold">还没有加入对比的站点</h1>
        <p className="mt-1 text-xs text-slate-500">
          在选站列表点任意 2–4 家站点的「+对比」，即可在此并排 PK 稳定性、速度与主力模型月费。
        </p>
        <Link
          href="/"
          className="mt-4 inline-block rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700"
        >
          去选站大厅挑站点 →
        </Link>
      </div>
    );
  }

  const stations = (data?.stations ?? []) as CompareStationExt[];

  // Precompute unified latency (verif_ttft_ms ?? median_ms) and warning state per station
  const stationMeta = new Map(
    stations.map((s) => {
      const sKey = s.siteToken || s.domain;
      const det = (s.siteToken ? detailByKey.get(s.siteToken) : undefined) ?? detailByKey.get(s.domain.toLowerCase());
      const rawTtft = s.verif_ttft_ms ?? det?.verifTtftMs ?? null;
      const ttftMs = rawTtft != null && Number.isFinite(rawTtft) && rawTtft > 0 ? rawTtft : null;
      const medMs = s.median_ms != null && Number.isFinite(s.median_ms) && s.median_ms > 0 ? s.median_ms : null;
      const effectiveMs = ttftMs ?? medMs;
      const flagReason = s.flag_reason ?? det?.flagReason ?? null;
      const isFlagged = Boolean(s.is_flagged || det?.isFlagged);
      const isWarn = s.verif_level === "L2!" || isFlagged || Boolean(flagReason);
      const isVerified = !isWarn && (s.verif_level === "L2+" || s.verif_level === "L4+");
      return [
        sKey,
        {
          ttftMs,
          medMs,
          effectiveMs,
          isWarn,
          isVerified,
          flagHint: formatFlagHintZh(flagReason),
        },
      ] as const;
    }),
  );

  // Winner calculation for speed (lower effectiveMs wins)
  const validSpeeds = stations
    .map((s) => stationMeta.get(s.siteToken || s.domain)?.effectiveMs)
    .filter((ms): ms is number => ms != null && Number.isFinite(ms) && ms > 0);
  const fastestMs =
    validSpeeds.length >= 2 && Math.min(...validSpeeds) < Math.max(...validSpeeds)
      ? Math.min(...validSpeeds)
      : null;

  // Winner calculation for overall discount (lower positive off_pct wins)
  const validOffPcts = stations
    .map((s) => s.off_pct)
    .filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
  const cheapestOffPct =
    validOffPcts.length >= 2 && Math.min(...validOffPcts) < Math.max(...validOffPcts)
      ? Math.min(...validOffPcts)
      : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-extrabold">站点并排对比 PK</h1>
          <p className="mt-0.5 text-xs text-slate-500">
            横向对比避坑状态、实测响应速度、免费试用与 6 大主力模型真实月费（绿标代表该项更优）
          </p>
        </div>
        <button
          type="button"
          onClick={handleClearAll}
          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          清空对比篮
        </button>
      </div>

      {revealErr && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/85 bg-amber-50/85 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <span>{revealErr}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => appStore.setAuthModalOpen(true)}
              className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-700"
            >
              免费登录提额
            </button>
            <button
              type="button"
              onClick={() => setRevealErr("")}
              className="rounded p-1 text-amber-700 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/50"
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {isLoading && <div className="py-12 text-center text-sm text-slate-400">正在加载并排对比矩阵…</div>}

      {data && stations.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full text-left text-xs tnum">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/40">
                <th className="w-44 py-3 pl-4 pr-3 font-bold text-slate-500">对比维度</th>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const meta = stationMeta.get(sKey);
                  const cached = getCachedReveal(sKey);
                  const displayDom = revealedDomains[sKey] || cached?.domain || s.domain;
                  const masked = isMaskedDomain(displayDom);
                  return (
                    <th key={sKey} className="min-w-[200px] px-4 py-3 align-top">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={`/s/${encodeURIComponent(s.siteToken || s.domain)}`}
                              className="text-sm font-extrabold text-blue-600 hover:underline"
                            >
                              {s.name}
                            </Link>
                            {meta?.isWarn && (
                              <span
                                className="inline-flex items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0.5 text-[11px] font-bold text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/70 dark:text-rose-300 dark:ring-rose-900"
                                title={meta.flagHint}
                              >
                                <ShieldAlert className="h-3 w-3" /> 预警
                              </span>
                            )}
                            {meta?.isVerified && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                <ShieldCheck className="h-3 w-3" /> 已实测
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1 font-mono text-[11px] font-normal text-slate-400">
                            <span className="truncate">{displayDom}</span>
                            {masked && (
                              <span
                                className="inline-flex shrink-0 items-center text-slate-400/90 dark:text-slate-500"
                                title="域名已防搬运脱敏，点站内开窗或去官网自动解锁完整地址"
                              >
                                <ShieldCheck className="h-3 w-3" />
                              </span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveStation(s)}
                          title={`移除 ${s.name}`}
                          aria-label={`移除 ${s.name}`}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">综合稳健评分</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const meta = stationMeta.get(sKey);
                  return (
                    <td key={sKey} className="px-4 py-2.5 font-extrabold">
                      <span>
                        {s.grade} 级 · {s.score.toFixed(1)} 分
                      </span>
                      {meta?.isWarn && (
                        <div className="mt-0.5 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                          {meta.flagHint}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>

              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">近 30 天在线 / 响应速度</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const meta = stationMeta.get(sKey);
                  const effMs = meta?.effectiveMs ?? null;
                  const isFastest = fastestMs != null && effMs === fastestMs;
                  const speedText =
                    meta?.ttftMs != null
                      ? `首字 ${fmtSecZh(meta.ttftMs)}`
                      : effMs != null
                        ? fmtSecZh(effMs)
                        : "";
                  return (
                    <td key={sKey} className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-400">
                        <span>
                          {s.uptime_30d != null ? `${Math.round(s.uptime_30d)}%` : "—"}
                          {speedText ? ` · ${speedText}` : ""}
                        </span>
                        {isFastest && (
                          <span className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-extrabold text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-300 dark:ring-emerald-800">
                            更快
                          </span>
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>

              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">全站价格水平</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const isCheapestOverall = cheapestOffPct != null && s.off_pct === cheapestOffPct;
                  return (
                    <td key={sKey} className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-bold">
                        <span>{fmtDiscountZh(s.off_pct)}</span>
                        {isCheapestOverall && (
                          <span className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-extrabold text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-300 dark:ring-emerald-800">
                            更便宜
                          </span>
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>

              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">是否支持免费试</td>
                {stations.map((s) => (
                  <td key={s.siteToken || s.domain} className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {s.has_free ? (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          <Sparkles className="h-3 w-3" /> 支持免费试 / 送体验金
                        </span>
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400">需充值按量使用</span>
                      )}
                      {Boolean(s.has_web_chat) && (
                        <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                          含网页直聊
                        </span>
                      )}
                    </div>
                  </td>
                ))}
              </tr>

              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">热度 / 建站资历</td>
                {stations.map((s) => (
                  <td key={s.siteToken || s.domain} className="px-4 py-2.5">
                    {s.traffic_rank ? `${fmtRank(s.traffic_rank)} · ` : ""}
                    {fmtAgeShort(s.domain_age_days)}
                  </td>
                ))}
              </tr>

              {data.models.map((m) => {
                const getCell = (st: CompareStationExt) =>
                  data.matrix[m.slug]?.[st.siteToken || st.domain] ?? data.matrix[m.slug]?.[st.domain];
                const rowPrices = stations
                  .map((s) => getCell(s)?.monthlyCny)
                  .filter((v): v is number => v != null && Number.isFinite(v) && v >= 0);
                const minRowPrice =
                  rowPrices.length >= 2 && Math.min(...rowPrices) < Math.max(...rowPrices)
                    ? Math.min(...rowPrices)
                    : null;

                return (
                  <tr key={m.slug}>
                    <td className="py-2.5 pl-4 pr-3 font-mono font-semibold text-slate-700 dark:text-slate-200">
                      <Link href={`/model/${encodeURIComponent(m.slug)}`} className="hover:text-blue-600">
                        {m.display_name}
                      </Link>
                    </td>
                    {stations.map((s) => {
                      const sKey = s.siteToken || s.domain;
                      const cell = getCell(s);
                      const isRowCheapest =
                        minRowPrice != null && cell?.monthlyCny != null && cell.monthlyCny === minRowPrice;
                      return (
                        <td key={sKey} className="px-4 py-2.5">
                          {cell?.monthlyCny != null ? (
                            <div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm font-extrabold text-rose-700 dark:text-rose-400">
                                  {fmtMoney(cell.monthlyCny)}/月
                                </span>
                                {isRowCheapest && (
                                  <span className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-extrabold text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-300 dark:ring-emerald-800">
                                    更便宜
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                按量 {fmtMoney(cell.inputCny)} / {fmtMoney(cell.outputCny)}
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-300 dark:text-slate-600">未上架</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}

              <tr className="bg-slate-50/50 dark:bg-slate-950/30">
                <td className="py-3 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">去官网↗ / 开窗试水</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const isOpening = openingId === sKey;
                  return (
                    <td key={sKey} className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={isOpening}
                          onClick={() => void handleOutboundVisit(s)}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
                        >
                          {isOpening ? "跳转中…" : "去官网↗"} <ExternalLink className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => appStore.openMiniBrowser(sKey, s.name)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
                        >
                          <Globe className="h-3 w-3" /> 站内开窗
                        </button>
                      </div>
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
