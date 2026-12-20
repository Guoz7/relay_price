import { V3WorkspaceFrame, V3PageHeader, V3Toolbar, V3SectionHeader, V3EmptyState } from "../components/V3Primitives";
import { ScoreRingGauge, OfficialPriceScaleBar, HeartbeatBarChart, LatencyBadge, SevenGateBar, SevenDimSparkBars } from "../components/MarketDataVisuals";
import { SelectionSubNav } from "../components/SelectionSubNav";
import { useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { ExternalLink, Globe, Scale, ShieldAlert, ShieldCheck, Sparkles, X } from "lucide-react";
import { classifyTimestampFreshness, fmtAgeShort, fmtMoney, fmtRank, type Gate1Policy } from "@relay/shared";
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
import { ChannelTagBadges } from "../components/ChannelTagBadges";
import { formatPayMethods } from "../components/StationZeroOpenDossier";
import { usePageSeo } from "../lib/usePageSeo";

type CompareStationExt = CompareResponse["stations"][number] & {
  rateGrade?: string | null;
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

function getGate1OpenabilityBadge(policy?: Gate1Policy | null): { label: string; cls: string; tip: string } {
  switch (policy) {
    case "OPEN":
      return {
        label: "可开窗",
        cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80",
        tip: "已确认可在站内打开",
      };
    case "COMPANION":
      return {
        label: "需伴侣",
        cls: "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/80 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800/80",
        tip: "支持伴侣侧窗协同打开",
      };
    case "BLOCKED":
    case "CF_SHIELD":
    case "REDIRECT":
    case "TIMEOUT":
      return {
        label: "建议真窗",
        cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/85 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80",
        tip: `${policy === "TIMEOUT" ? "探测超时" : "站点限制嵌入或需要跳转"}，建议在新窗口访问`,
      };
    case "UNKNOWN":
    default:
      return {
        label: "待探",
        cls: "bg-slate-100 text-slate-500 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700",
        tip: "尚未确认是否可在站内打开",
      };
  }
}

function getSupportGradeMeta(grade?: "FULL" | "BASIC" | "DOCS_ONLY" | "NONE" | null): { label: string; cls: string } | null {
  if (!grade) return null;
  if (grade === "FULL") {
    return {
      label: "售后完备",
      cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300",
    };
  }
  if (grade === "BASIC") {
    return {
      label: "有客服",
      cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/50 dark:text-blue-300",
    };
  }
  if (grade === "DOCS_ONLY") {
    return {
      label: "仅文档",
      cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300",
    };
  }
  return {
    label: "三无风险",
    cls: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/50 dark:text-rose-300",
  };
}

export function ComparePage() {
  usePageSeo({
    title: "AI API 中转站横向对比 PK · 公开单价、延迟与验证证据 | RelayPrice",
    description:
      "在 AI API 中转站之间横向对比：并排查看公开按量单价、实测延迟、7-Gate 验真、渠道来源、起充与支付方式、客服公告与风险预警，用同一口径选出更稳定的中转站。",
    canonicalPath: "/compare",
  });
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
  const passportByKey = new Map<string, NonNullable<NonNullable<(typeof detailQueries)[number]["data"]>["passport"]>>();
  for (const q of detailQueries) {
    if (q.data?.ok) {
      const st = q.data.station;
      detailByKey.set(st.domain.toLowerCase(), st);
      if (st.siteToken) {
        detailByKey.set(st.siteToken, st);
      }
      if (q.data.passport) {
        passportByKey.set(st.domain.toLowerCase(), q.data.passport);
        if (st.siteToken) {
          passportByKey.set(st.siteToken, q.data.passport);
        }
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
      <V3WorkspaceFrame><V3PageHeader leading={<SelectionSubNav />} title="并排对比" /><V3EmptyState icon={<Scale />} title="尚未选择站点" description="从选站列表加入最多四家站点。" action={<Link className="text-blue-600 dark:text-blue-400" href="/">去选站 →</Link>} /></V3WorkspaceFrame>
    );
  }

  const stations = (data?.stations ?? []) as CompareStationExt[];

  // Precompute unified latency (verif_ttft_ms ?? median_ms), warning state, and Zero-Open dossier per station
  const stationMeta = new Map(
    stations.map((s) => {
      const sKey = s.siteToken || s.domain;
      const det = (s.siteToken ? detailByKey.get(s.siteToken) : undefined) ?? detailByKey.get(s.domain.toLowerCase());
      const detPassport =
        (s.siteToken ? passportByKey.get(s.siteToken) : undefined) ?? passportByKey.get(s.domain.toLowerCase());
      const dossier = s.dossier ?? det?.dossier ?? null;
      const channelTags =
        s.channelTags && s.channelTags.length > 0
          ? s.channelTags
          : det?.channelTags && det.channelTags.length > 0
            ? det.channelTags
            : dossier?.channelTags ?? [];
      const passport = s.passport ?? detPassport ?? null;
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
          detail: det,
          muted: det?.uptime30d == null || classifyTimestampFreshness(det.fetchedAt, { staleAfterHours: 12, expiredAfterHours: 48 }).state !== "fresh",
          dossier,
          channelTags,
          passport,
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

  return (
    <V3WorkspaceFrame className="min-w-0 break-words tnum text-slate-800 dark:text-slate-200">
      <V3PageHeader leading={<SelectionSubNav />} title="并排对比" />
      <V3Toolbar><Link className="text-xs text-blue-600 dark:text-blue-400" href="/">继续选站</Link><button type="button" className="text-xs" onClick={handleClearAll}>清空对比篮</button></V3Toolbar>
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
      {!isLoading && !stations.length && <V3EmptyState title="暂无可对比的站点数据" />}
      {data && stations.length > 0 && <>
        <V3SectionHeader title="站点比较" count={stations.length} />
        <div className="overflow-x-auto"><table className="w-full text-left text-xs tnum max-md:[&_td[data-station]]:before:block max-md:[&_td[data-station]]:before:text-slate-500 max-md:[&_td[data-station]]:before:content-[attr(data-station)] max-md:block max-md:[&_thead]:block max-md:[&_tbody]:block max-md:[&_tr]:grid max-md:[&_tr]:grid-cols-2 max-md:[&_td:first-child]:col-span-full max-md:[&_th:first-child]:col-span-full max-md:[&_td]:min-w-0 max-md:[&_th]:min-w-0 max-md:[&_td]:px-3 max-md:[&_th]:px-3">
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
                    <td data-station={s.name} key={sKey} className="px-4 py-2.5 font-extrabold">
                      <ScoreRingGauge score={s.score} isWarn={meta?.isWarn} /> {meta?.detail?.dims.length === 7 && meta.detail.dims.every(d => d.known && Number.isFinite(d.score)) && (
                        <span role="img" title={meta.detail.dims.map(d => d.label + " " + d.score).join(" · ")} aria-label={meta.detail.dims.map(d => d.label + " " + d.score).join(" · ")}>
                          <span aria-hidden="true" className="pointer-events-none"><SevenDimSparkBars compact dims={meta.detail.dims.map(d => d.score)} /></span>
                        </span>
                      )}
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
                  return <td data-station={s.name} key={sKey} className="px-4 py-2.5"><div className="flex flex-wrap items-center gap-2">
                    {s.uptime_30d != null ? Math.round(s.uptime_30d) + "%" : "暂无在线率"}
                    {meta?.detail?.hbStrip && <HeartbeatBarChart hbStrip={meta.detail.hbStrip} muted={meta.muted} />}
                    <LatencyBadge medianMs={meta?.medMs} ttftMs={meta?.ttftMs} muted={meta?.muted ?? true} />
                  </div></td>;
                })}
              </tr>

              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">全站价格水平</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  return <td data-station={s.name} key={sKey} className="px-4 py-2.5">{s.off_pct != null && s.off_pct > 0 ? <OfficialPriceScaleBar compact rateGuarded={s.rateGrade == null || s.rateGrade === "L-D"} fold={s.off_pct / 10} /> : "暂无基线"}</td>;
                })}
              </tr>

              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">是否支持免费试</td>
                {stations.map((s) => (
                  <td data-station={s.name} key={s.siteToken || s.domain} className="px-4 py-2.5">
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
                  <td data-station={s.name} key={s.siteToken || s.domain} className="px-4 py-2.5">
                    {s.traffic_rank ? `${fmtRank(s.traffic_rank)} · ` : ""}
                    {fmtAgeShort(s.domain_age_days)}
                  </td>
                ))}
              </tr>

              {/* Zero-Open Row 1: Channel Source Composition */}
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">渠道来源构成</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const tags = stationMeta.get(sKey)?.channelTags ?? [];
                  return (
                    <td data-station={s.name} key={sKey} className="px-4 py-2.5 align-top">
                      {tags.length > 0 ? (
                        <ChannelTagBadges tags={tags} max={5} compact />
                      ) : (
                        <span className="text-[11px] text-slate-400">站方未标明细分渠道</span>
                      )}
                    </td>
                  );
                })}
              </tr>

              {/* Zero-Open Row 2: Gate 1 Openability & 7-Gate Verification */}
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">开窗与七项体检</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const passport = stationMeta.get(sKey)?.passport ?? null;
                  const g1 = getGate1OpenabilityBadge(passport?.gate1Policy);
                  return (
                    <td data-station={s.name} key={sKey} className="px-4 py-2.5 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {passport ? (
                          <SevenGateBar passport={passport} />
                        ) : (
                          <span className="text-[11px] text-slate-400">待核验</span>
                        )}
                        <span
                          title={g1.tip}
                          className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${g1.cls}`}
                        >
                          {g1.label}
                        </span>
                      </div>
                    </td>
                  );
                })}
              </tr>

              {/* Zero-Open Row 3: Min Topup & Payment Methods */}
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">起充与支付方式</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const dossier = stationMeta.get(sKey)?.dossier ?? null;
                  const passport = stationMeta.get(sKey)?.passport ?? null;
                  const payStr = formatPayMethods(
                    dossier?.payMethods && dossier.payMethods.length > 0 ? dossier.payMethods : passport?.payMethods,
                    5,
                  );
                  const minTop = dossier?.minTopupCny;
                  return (
                    <td data-station={s.name} key={sKey} className="px-4 py-2.5 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {minTop != null && minTop > 0 ? (
                          <span
                            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-bold ${
                              minTop <= 10
                                ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            }`}
                          >
                            ¥{minTop} 起充
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">未标明</span>
                        )}
                        {payStr && (
                          <span className="text-[11.5px] font-medium text-slate-700 dark:text-slate-200">{payStr}</span>
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>

              {/* Zero-Open Row 4: Registration Friction, OAuth & Checkin */}
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">注册门槛与快捷登录</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const dossier = stationMeta.get(sKey)?.dossier ?? null;
                  const passport = stationMeta.get(sKey)?.passport ?? null;
                  const regEnabled = dossier?.registrationEnabled ?? passport?.registrationEnabled ?? null;
                  const emailVerify = dossier?.emailVerify ?? passport?.emailVerify ?? null;
                  const turnstile = dossier?.turnstile ?? passport?.turnstile ?? null;
                  const oauthList = (dossier?.oauthProviders ?? []).map((p) =>
                    p.toLowerCase() === "telegram" ? "TG" : p,
                  );
                  const hasAny =
                    regEnabled !== null ||
                    emailVerify !== null ||
                    turnstile === true ||
                    oauthList.length > 0 ||
                    Boolean(dossier?.checkinEnabled);
                  return (
                    <td data-station={s.name} key={sKey} className="px-4 py-2.5 align-top">
                      {hasAny ? (
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1">
                            {regEnabled === true && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                开放注册
                              </span>
                            )}
                            {regEnabled === false && (
                              <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                                关闭注册
                              </span>
                            )}
                            {emailVerify === true && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                需邮箱
                              </span>
                            )}
                            {emailVerify === false && (
                              <span className="rounded bg-emerald-50/70 px-1.5 py-0.5 text-[10.5px] text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                                免邮箱
                              </span>
                            )}
                            {turnstile === true && (
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                                人机验证
                              </span>
                            )}
                            {dossier?.checkinEnabled && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300">
                                可每日签到
                              </span>
                            )}
                          </div>
                          {oauthList.length > 0 && (
                            <div className="text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                              快捷登录：{oauthList.join(" / ")}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400">未探测到注册与登录配置</span>
                      )}
                    </td>
                  );
                })}
              </tr>

              {/* Zero-Open Row 5: Support & Latest Announcement */}
              <tr>
                <td className="py-2.5 pl-4 pr-3 font-semibold text-slate-600 dark:text-slate-300">售后客服与最新公告</td>
                {stations.map((s) => {
                  const sKey = s.siteToken || s.domain;
                  const dossier = stationMeta.get(sKey)?.dossier ?? null;
                  const passport = stationMeta.get(sKey)?.passport ?? null;
                  const supMeta = getSupportGradeMeta(dossier?.supportGrade ?? passport?.supportGrade ?? null);
                  const contacts = dossier?.contactBadges ?? [];
                  const summary = dossier?.supportSummary ?? passport?.supportSummary ?? null;
                  const notice = dossier?.noticeExcerpt ?? null;
                  return (
                    <td data-station={s.name} key={sKey} className="px-4 py-2.5 align-top max-w-[260px]">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1">
                          {supMeta && (
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${supMeta.cls}`}>
                              {supMeta.label}
                            </span>
                          )}
                          {contacts.length > 0 ? (
                            contacts.slice(0, 3).map((badge, i) => (
                              <span
                                key={`${badge}-${i}`}
                                className="rounded border border-slate-200/80 bg-slate-50 px-1.5 py-0.2 font-mono text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                              >
                                {badge}
                              </span>
                            ))
                          ) : summary ? (
                            <span className="text-[11px] text-slate-600 dark:text-slate-300">{summary}</span>
                          ) : !supMeta ? (
                            <span className="text-[11px] text-slate-400">未探测到客服入口</span>
                          ) : null}
                        </div>
                        {notice && (
                          <p
                            title={notice}
                            className="line-clamp-2 text-[11px] leading-snug text-slate-500 dark:text-slate-400"
                          >
                            {notice}
                          </p>
                        )}
                      </div>
                    </td>
                  );
                })}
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
                        <td data-station={s.name} key={sKey} className="px-4 py-2.5">
                          {cell?.monthlyCny != null ? (
                            <div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm font-mono font-semibold text-slate-900 dark:text-white">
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
                    <td data-station={s.name} key={sKey} className="px-4 py-3">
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
        </>}
    </V3WorkspaceFrame>
  );
}
