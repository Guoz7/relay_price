import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Globe,
  MessageSquare,
  Scale,
  Search,
  ShieldCheck,
  Star,
} from "lucide-react";
import {
  fmtAgeShort,
  fmtDiscountZh,
  fmtMoney,
  fmtRank,
  fmtSecZh,
  formatRelativeTime,
  stationMonogram,
} from "@relay/shared";
import {
  fetchSiteDetail,
  fetchSiteHistory,
  fetchSiteQuotes,
  fetchSiteReviews,
  postSiteReview,
} from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

export function SiteDetailPage() {
  const params = useParams<{ domain: string }>();
  const domain = decodeURIComponent(params.domain || "").toLowerCase();
  const { compare } = useAppStore();
  const qc = useQueryClient();

  const [tab, setTab] = useState<"quotes" | "history" | "setup">("quotes");
  const [selectedGroupRatio, setSelectedGroupRatio] = useState<number | null>(null);
  const [qSearch, setQSearch] = useState("");
  const [qLane, setQLane] = useState("all");
  const [qPage, setQPage] = useState(1);
  const [copiedIdx, setCopiedIdx] = useState<string | null>(null);

  // Review form state
  const [rating, setRating] = useState(5);
  const [authorLabel, setAuthorLabel] = useState("");
  const [comment, setComment] = useState("");

  const detailQ = useQuery({
    queryKey: ["site-detail", domain],
    queryFn: () => fetchSiteDetail(domain),
    enabled: !!domain,
  });

  const quotesQ = useQuery({
    queryKey: ["site-quotes", domain, qSearch.trim(), qLane, qPage],
    queryFn: () => fetchSiteQuotes(domain, { q: qSearch.trim(), lane: qLane, page: qPage }),
    enabled: !!domain && tab === "quotes",
  });

  const historyQ = useQuery({
    queryKey: ["site-history", domain],
    queryFn: () => fetchSiteHistory(domain),
    enabled: !!domain && tab === "history",
  });

  const reviewsQ = useQuery({
    queryKey: ["site-reviews", domain],
    queryFn: () => fetchSiteReviews(domain),
    enabled: !!domain && tab === "setup",
  });

  const reviewMut = useMutation({
    mutationFn: () =>
      postSiteReview(domain, {
        rating,
        authorLabel: authorLabel.trim() || "匿名用户",
        tags: [],
        comment: comment.trim(),
      }),
    onSuccess: () => {
      setComment("");
      qc.invalidateQueries({ queryKey: ["site-reviews", domain] });
      qc.invalidateQueries({ queryKey: ["site-detail", domain] });
    },
  });

  if (detailQ.isLoading) {
    return <div className="py-16 text-center text-sm text-slate-400">正在加载站点实时档案…</div>;
  }
  if (detailQ.isError || !detailQ.data?.ok) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
        <p className="text-base font-bold">未找到站点：{domain}</p>
        <Link href="/" className="mt-3 inline-block text-sm font-semibold text-blue-600 hover:underline">
          ← 返回比价大厅
        </Link>
      </div>
    );
  }

  const { station, flagshipQuotes, latestVerification, verifications, recentHealthDays, reviewSummary } = detailQ.data;
  const isCmp = compare.includes(station.domain);
  const isProbed = station.verifLevel === "L2+" || station.verifLevel === "L4+";
  const ratioScale = selectedGroupRatio ?? 1;
  const baseUrl = station.serverAddress || `https://${station.domain}`;

  const copyText = (id: string, txt: string) => {
    navigator.clipboard?.writeText(txt);
    setCopiedIdx(id);
    setTimeout(() => setCopiedIdx(null), 1500);
  };

  const totalChecks = recentHealthDays.reduce((s, d) => s + d.checksTotal, 0);
  const okChecks = recentHealthDays.reduce((s, d) => s + d.checksOk, 0);
  const strip = (station.hbStrip || "............").slice(-12).padStart(12, ".");

  return (
    <div className="space-y-5">
      {/* Compact Breadcrumb + Hero Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-lg font-black text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
            {stationMonogram(station.name, station.domain)}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="truncate text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">
                {station.name}
              </h1>
              <span className="font-mono text-xs text-slate-500">{station.domain}</span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                  station.status === "active"
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : station.status === "gateway"
                      ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                      : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${station.status === "active" ? "bg-emerald-500" : station.status === "gateway" ? "bg-blue-500" : "bg-rose-500"}`} />
                {station.status === "active" ? "接口正常" : station.status === "gateway" ? "在线网关（登录见价）" : "异常/失联"}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>收录 {station.modelCount} 款模型</span>
              <span>· {station.groupCount} 个分组</span>
              {station.topupPrice != null && <span>· 充值 ¥{station.topupPrice} = $1 额度</span>}
              <span>· {formatRelativeTime(station.fetchedAt)}</span>
            </div>
          </div>
        </div>

        {/* Crisp 4-Button Action Group */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => appStore.openMiniBrowser(station.domain, station.name)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700"
          >
            <Globe className="h-3.5 w-3.5" /> 站内开窗登录
          </button>
          <button
            type="button"
            onClick={() => appStore.openKeyTester(station.domain, station.name, baseUrl)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
          >
            <ShieldCheck className="h-3.5 w-3.5" /> 现场测 Key
          </button>
          <button
            type="button"
            onClick={() => appStore.toggleCompare(station.domain)}
            className={`inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-semibold ${
              isCmp
                ? "border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            }`}
          >
            <Scale className="h-3.5 w-3.5" /> {isCmp ? "已加对比" : "+对比"}
          </button>
          <a
            href={`https://${station.domain}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            官网 <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {/* Executive 2-Card Bento Row: Left = "稳不稳", Right = "便不便宜" (Balanced Height, ZERO Void!) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Card 1: Stability & Trust */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-lg font-black text-white tnum dark:bg-blue-600">
                  {station.grade}
                </span>
                <div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-lg font-extrabold tnum">{station.score.toFixed(1)} 分</span>
                    <span className="text-xs font-medium text-slate-500">
                      {isProbed ? "已人工/实测核验" : "仅公开报价 · 未实测最高 B 级"}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    {station.trafficRank && <span className="font-semibold text-blue-600 dark:text-blue-400">热门 {fmtRank(station.trafficRank)}</span>}
                    <span>{fmtAgeShort(station.domainAgeDays)}</span>
                    <span>· 防暗涨 {station.stabilityScore}</span>
                  </div>
                </div>
              </div>
              <span
                className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                  isProbed
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {isProbed ? "外部实测" : "自动巡检"}
              </span>
            </div>

            {/* Single Clean 12-Capsule Heartbeat Bar */}
            <div className="mt-4 flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/80 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex items-center gap-1.5">
                {strip.split("").map((ch, idx) => (
                  <span
                    key={idx}
                    className={`h-5 w-2 rounded-full ${
                      ch === "o" || ch === "l"
                        ? "bg-emerald-500"
                        : ch === "s"
                          ? "bg-amber-500"
                          : ch === "x" || ch === "e"
                            ? "bg-rose-500"
                            : "bg-slate-200 dark:bg-slate-700"
                    }`}
                  />
                ))}
              </div>
              <span className="text-xs font-bold tnum text-slate-700 dark:text-slate-200">
                {station.uptime30d != null ? `${Math.round(station.uptime30d)}%` : "—"}
                <span className="ml-1.5 font-normal text-slate-500">近 12 次巡检</span>
              </span>
            </div>

            {/* 3 Clean Horizontal Metrics (No Redundant 4th Box!) */}
            <div className="mt-3 grid grid-cols-3 gap-2.5 tnum">
              <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] text-slate-500">近 30 天在线</div>
                <div className="mt-0.5 text-base font-extrabold text-emerald-700 dark:text-emerald-400">
                  {station.uptime30d != null ? `${Math.round(station.uptime30d)}%` : "累积中"}
                </div>
                <div className="text-[11px] text-slate-400">
                  {totalChecks > 0 ? `${okChecks}/${totalChecks} 次正常` : "定时巡检中"}
                </div>
              </div>

              <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] text-slate-500">对话 / 接口速度</div>
                <div className="mt-0.5 text-base font-extrabold text-slate-900 dark:text-white">
                  {latestVerification?.tps
                    ? `${latestVerification.tps} 字/秒`
                    : station.medianMs
                      ? fmtSecZh(station.medianMs)
                      : "待测"}
                </div>
                <div className="text-[11px] text-slate-400">
                  {latestVerification?.ttftMs ? `首字 ${fmtSecZh(latestVerification.ttftMs)}` : "接口中位响应"}
                </div>
              </div>

              <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] text-slate-500">真伪与口碑</div>
                <div className="mt-0.5 text-base font-extrabold text-slate-900 dark:text-white">
                  {latestVerification?.cacheHitRate != null
                    ? `缓存 ${Math.round(latestVerification.cacheHitRate * 100)}%`
                    : reviewSummary.count > 0
                      ? `★ ${reviewSummary.avg}`
                      : "未实测"}
                </div>
                <div className="text-[11px] text-slate-400">
                  {reviewSummary.count > 0 ? `${reviewSummary.count} 条评价` : "支持带 Key 验真"}
                </div>
              </div>
            </div>
          </div>

          {/* On-Demand Progressive Disclosure for 7-Dim Breakdown */}
          <details className="mt-3 rounded-xl border border-slate-100 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/30">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
              <span>查看 7 项稳健度细分打分</span>
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            </summary>
            <div className="grid grid-cols-1 gap-2 border-t border-slate-100 p-3 sm:grid-cols-2 dark:border-slate-800">
              {station.dims.map((d) => (
                <div key={d.key} className="text-xs tnum" title={d.note}>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-700 dark:text-slate-200">{d.label}</span>
                    <span className="font-bold">{Math.round(d.score)}</span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className={`h-full rounded-full ${d.score >= 85 ? "bg-emerald-500" : d.score >= 60 ? "bg-blue-500" : "bg-amber-500"}`}
                      style={{ width: `${Math.max(4, Math.min(100, d.score))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </details>
        </section>

        {/* Card 2: Price & Live Group Simulator */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                  {fmtDiscountZh(station.offPct)}
                  {station.cheaperPct != null && (
                    <span className="ml-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      比全网 {Math.round(station.cheaperPct)}% 同行便宜
                    </span>
                  )}
                </h2>
                <p className="text-xs text-slate-500">主力模型参考月费与百万字输入/输出单价</p>
              </div>
              <button
                type="button"
                onClick={() => setTab("quotes")}
                className="text-xs font-bold text-blue-600 hover:underline"
              >
                全部 {station.modelCount} 款 ↓
              </button>
            </div>

            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-xs tnum">
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {flagshipQuotes.map((q) => {
                    const mon = q.monthlyCny != null ? q.monthlyCny * ratioScale : null;
                    const pi = q.inputCny != null ? q.inputCny * ratioScale : null;
                    const po = q.outputCny != null ? q.outputCny * ratioScale : null;
                    return (
                      <tr key={q.modelSlug}>
                        <td className="py-2 pr-2 font-mono font-semibold text-slate-800 dark:text-slate-200">
                          <Link href={`/model/${encodeURIComponent(q.modelSlug)}`} className="hover:text-blue-600">
                            {q.canonical}
                          </Link>
                        </td>
                        <td className="py-2 px-2 text-right font-extrabold text-rose-700 dark:text-rose-400 whitespace-nowrap">
                          {mon != null ? `≈${fmtMoney(mon)}/月` : "—"}
                        </td>
                        <td className="py-2 px-2 text-right text-slate-500 whitespace-nowrap">
                          {fmtMoney(pi)} / {fmtMoney(po)}
                        </td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap">
                          {q.savingsPct != null && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10.5px] font-bold ${
                                q.savingsPct >= 0
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                              }`}
                            >
                              {q.savingsPct >= 0 ? `省${q.savingsPct}%` : `高${-q.savingsPct}%`}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {flagshipQuotes.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-400">
                        暂无主力旗舰标准报价，请查看下方完整价目表。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Interactive Group Ratio Simulator */}
          {station.groups.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3 dark:border-slate-800">
              <span className="text-[11.5px] font-semibold text-slate-500">模拟分组倍率：</span>
              <button
                type="button"
                onClick={() => setSelectedGroupRatio(null)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                  selectedGroupRatio === null
                    ? "bg-slate-900 text-white dark:bg-blue-600"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                默认原价
              </button>
              {station.groups.slice(0, 6).map((g) => (
                <button
                  key={g.name}
                  type="button"
                  onClick={() => setSelectedGroupRatio(g.ratio)}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                    selectedGroupRatio === g.ratio
                      ? "bg-blue-600 text-white"
                      : g.caveats.length > 0
                        ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                  title={g.desc || g.caveats.join("；")}
                >
                  {g.name} ×{g.ratio}
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* High-Density Deep Station Intelligence Strip (Payment, Onboarding, Modalities, Infra & Owner Cluster) */}
      {(() => {
        const dp = (station.deepProfile || {}) as Record<string, any>;
        const eng = dp.engine || {};
        const onb = dp.onboarding || {};
        const bil = dp.billing || {};
        const cap = dp.capabilities || {};
        const inf = dp.infra || {};
        const sup = dp.support || {};
        const mods = cap.modalities || {};
        const payLabels: Record<string, string> = {
          alipay: "支付宝",
          wechat: "微信",
          wxpay: "微信",
          stripe: "Stripe",
          usdt: "USDT",
          epay: "易支付",
          card_shop: "发卡网",
          paypal: "PayPal",
        };
        const payChips = ((bil.payMethods as string[]) || []).map((p) => payLabels[p.toLowerCase()] || p);
        const cluster = inf.ownerCluster as { id?: string; count?: number; siblings?: string[]; signals?: string[] } | null | undefined;
        const statusPage = inf.statusPage as
          | { url?: string; engine?: string; title?: string; status?: string; monitorCount?: number | null; upCount?: number | null; uptime24h?: number | null; avgPingMs?: number | null }
          | null
          | undefined;
        const verifList = (verifications || (latestVerification ? [latestVerification] : [])) as Array<{
          tier: string;
          verdict: string;
          sourceName: string;
          summary: string | null;
          proofUrl?: string | null;
          uptime24h: number | null;
          ttftMs: number | null;
          tps: number | null;
          verifiedAt: string;
        }>;
        const verifSrcLabels: Record<string, string> = {
          agentied: "本站探针实测",
          tokenscanai: "TokenAPI Scan 红黑榜",
          relaypulse: "RelayPulse 真Token拨测",
          chunduai: "纯度AI 验真榜",
          aisuce: "Ai速测 评测榜",
          apijiance: "绿光API检测",
          welfare_hub: "公益站 6h 巡检",
          hvoyai: "HvoyAI 禾维实测",
          aiapipk: "AIAPIPK 盲测",
          routerhubs: "RouterHubs 监测",
          helpaio: "HelpAIO 实测",
          veridrop: "Veridrop 检测",
        };
        const hasDeep = Boolean(
          eng.version ||
            payChips.length > 0 ||
            (onb.oauth && onb.oauth.length > 0) ||
            onb.checkinEnabled ||
            bil.minTopup ||
            sup.noticeExcerpt ||
            cluster ||
            inf.registrar ||
            inf.cdn ||
            inf.tlsIssuer ||
            statusPage ||
            cap.responsesApi ||
            cap.geminiApi ||
            cap.corsEnabled ||
            verifList.length > 0 ||
            mods.image > 0 ||
            mods.video > 0,
        );
        if (!hasDeep) return null;
        return (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">深度站点情报</h2>
                {eng.system && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {eng.system}
                    {eng.version ? ` ${eng.version}` : ""}
                  </span>
                )}
                {cap.mainlandIpBlock && (
                  <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-bold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                    ⚠ 限制大陆直连
                  </span>
                )}
                {bil.quotaExpireEnabled && (
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-bold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                    ⚠ 额度会过期{bil.quotaExpireDays ? ` (${bil.quotaExpireDays}天)` : ""}
                  </span>
                )}
              </div>
              {cluster && cluster.count && cluster.count >= 2 && (
                <span
                  className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                  title={cluster.signals?.length ? `归因依据：${cluster.signals.join(" / ")}` : undefined}
                >
                  同源运营集群 · 关联 {cluster.count} 站
                  {cluster.signals && cluster.signals.length > 0 ? `（${cluster.signals.slice(0, 2).join("·")}）` : ""}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-2 lg:grid-cols-4">
              {/* Col 1: Onboarding & Perks */}
              <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] font-bold text-slate-500">注册门槛与福利</div>
                <div className="flex flex-wrap gap-1">
                  {onb.registerEnabled === true && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">开放注册</span>}
                  {onb.registerEnabled === false && <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700">暂停注册</span>}
                  {onb.checkinEnabled && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">每日签到</span>}
                  {onb.affEnabled && <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">邀请返佣</span>}
                  {onb.emailVerif && <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">需邮箱验证</span>}
                  {onb.turnstile && <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">人机校验</span>}
                </div>
                {Array.isArray(onb.oauth) && onb.oauth.length > 0 && (
                  <div className="text-[11px] text-slate-500">快捷登录：{onb.oauth.join(" / ")}</div>
                )}
                {typeof onb.newUserQuota === "number" && onb.newUserQuota > 0 && (
                  <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                    新人赠送额度：${Number((onb.newUserQuota / 500000).toFixed(2))}
                  </div>
                )}
              </div>

              {/* Col 2: Payments & Billing */}
              <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] font-bold text-slate-500">支付方式与资金政策</div>
                <div className="flex flex-wrap gap-1">
                  {payChips.length > 0 ? (
                    payChips.map((p) => (
                      <span key={p} className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                        {p}
                      </span>
                    ))
                  ) : bil.payOnline ? (
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700">支持在线充值</span>
                  ) : (
                    <span className="text-[11px] text-slate-400">支付渠道需登录查看</span>
                  )}
                  {bil.refundPolicy === "refundable" && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-bold text-emerald-700">支持退款</span>
                  )}
                  {bil.transferEnabled && (
                    <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">支持转额度</span>
                  )}
                </div>
                {bil.minTopup != null && <div className="text-[11px] text-slate-600 dark:text-slate-300 tnum">最低起充：{bil.minTopup}</div>}
                {bil.stripeUnitPrice != null && <div className="text-[11px] text-slate-500 tnum">Stripe 单价：¥{bil.stripeUnitPrice}/$1</div>}
                {bil.usdtRate != null && <div className="text-[11px] text-slate-500 tnum">USDT 汇率：{bil.usdtRate}</div>}
              </div>

              {/* Col 3: Modalities & Technical Capabilities */}
              <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] font-bold text-slate-500">多模态模型与接口能力</div>
                <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 tnum">
                  {mods.chat > 0 && <span>对话 {mods.chat}</span>}
                  {mods.image > 0 && <span>· 生图 {mods.image}</span>}
                  {mods.video > 0 && <span>· 视频 {mods.video}</span>}
                  {mods.audio > 0 && <span>· 语音 {mods.audio}</span>}
                  {mods.embedding > 0 && <span>· 向量 {mods.embedding}</span>}
                </div>
                <div className="flex flex-wrap gap-1">
                  {cap.cacheReadCov != null && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 tnum">
                      缓存读 {cap.cacheReadCov}%
                    </span>
                  )}
                  {cap.cacheWriteCov != null && cap.cacheWriteCov > 0 && (
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 tnum">
                      缓存写 {cap.cacheWriteCov}%
                    </span>
                  )}
                  {cap.webPlayground && <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">网页试测</span>}
                  {cap.responsesApi && <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-violet-700 dark:bg-violet-950/60 dark:text-violet-300" title="支持 OpenAI /v1/responses（Codex / GPT-5+ 新协议）">Responses</span>}
                  {cap.anthropicApi && <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300" title="支持 Anthropic /v1/messages（Claude Code 原生协议）">Claude 原生</span>}
                  {cap.geminiApi && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-sky-700 dark:bg-sky-950/60 dark:text-sky-300" title="支持 Google Gemini /v1beta 原生协议">Gemini 原生</span>}
                  {cap.corsEnabled && <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300" title="允许浏览器跨域直连（NextChat / LobeChat 免代理）">CORS 直连</span>}
                  {cap.http3 && <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">HTTP/3</span>}
                  {cap.uptimeKuma && <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">自带状态页</span>}
                </div>
              </div>

              {/* Col 4: Infra, Network/CDN/ASN/TLS, Registration, Mirrors & Support */}
              <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] font-bold text-slate-500">网络线路与运维底细</div>
                {(inf.cdn || inf.countryLabel || inf.asn) && (
                  <div className="flex flex-wrap items-center gap-1">
                    {inf.cdn && (
                      <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                        {inf.cdn}
                      </span>
                    )}
                    {inf.countryLabel && (
                      <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {inf.countryLabel}
                      </span>
                    )}
                    {inf.asn && (
                      <span className="font-mono text-[10px] text-slate-400" title={inf.asnOrg || undefined}>
                        AS{inf.asn}
                      </span>
                    )}
                  </div>
                )}
                {inf.tlsIssuer && (
                  <div className="truncate text-[11px] text-slate-500 tnum">
                    TLS：{inf.tlsIssuer}
                    {typeof inf.tlsDays === "number" && (
                      <span className={inf.tlsDays <= 14 ? " font-bold text-amber-600" : ""}>
                        {" "}· 剩 {inf.tlsDays} 天
                      </span>
                    )}
                  </div>
                )}
                {inf.registrar && <div className="truncate text-[11px] text-slate-600 dark:text-slate-300" title={inf.registrar}>注册商：{inf.registrar}</div>}
                {inf.expiresAt && <div className="text-[11px] text-slate-500 tnum">域名到期：{inf.expiresAt}</div>}
                {inf.cruxRank && (
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-400 tnum">
                    Chrome 真实用户榜：Top {Number(inf.cruxRank).toLocaleString()}
                  </div>
                )}
                {Array.isArray(inf.mirrorDomains) && inf.mirrorDomains.length > 0 && (
                  <div className="truncate text-[11px] text-slate-500">备用镜像：{inf.mirrorDomains.slice(0, 3).join(", ")}</div>
                )}
                <div className="flex flex-wrap gap-2 pt-0.5 text-[11px] font-semibold">
                  {station.docsUrl && (
                    <a href={station.docsUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                      官方文档 ↗
                    </a>
                  )}
                  {(statusPage?.url || sup.statusPageUrl) && (
                    <a
                      href={statusPage?.url || sup.statusPageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-emerald-600 hover:underline"
                      title={statusPage?.title || "独立公开状态监控页"}
                    >
                      独立状态页 ↗
                      {statusPage?.uptime24h != null ? ` (${statusPage.uptime24h}%)` : statusPage?.monitorCount ? ` (${statusPage.monitorCount}节点)` : ""}
                    </a>
                  )}
                  {sup.telegramBot && <span className="text-slate-500">TG @{sup.telegramBot}</span>}
                </div>
              </div>
            </div>

            {/* Multi-Source Independent Verification Attestations */}
            {verifList.length > 0 && (
              <div className="mt-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className="font-bold text-slate-600 dark:text-slate-300">
                    多源实测与第三方监测记录（{verifList.length} 源）
                  </span>
                  <span className="text-slate-400">独立来源交叉印证</span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {verifList.slice(0, 4).map((v, idx) => {
                    const ok = v.verdict === "authentic" || v.verdict === "verified_live";
                    const bad = v.verdict === "fake" || v.verdict === "downgraded";
                    return (
                      <div
                        key={`${v.sourceName}-${idx}`}
                        className="flex items-start justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-1.5 text-[11px] dark:border-slate-800 dark:bg-slate-950/40"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                ok
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : bad
                                    ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                    : "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                              }`}
                            >
                              {verifSrcLabels[v.sourceName] || v.sourceName}
                            </span>
                            {v.uptime24h != null && <span className="font-semibold text-slate-700 dark:text-slate-200 tnum">{v.uptime24h}%</span>}
                            {v.ttftMs != null && <span className="text-slate-500 tnum">{fmtSecZh(v.ttftMs)}</span>}
                            {v.tps != null && <span className="text-slate-500 tnum">{v.tps} t/s</span>}
                          </div>
                          {v.summary && <div className="truncate text-slate-500 dark:text-slate-400" title={v.summary}>{v.summary}</div>}
                        </div>
                        {v.proofUrl && (
                          <a
                            href={v.proofUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="shrink-0 text-[10.5px] font-semibold text-blue-600 hover:underline"
                          >
                            溯源 ↗
                          </a>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Official Notice Excerpt & Same-Owner Cluster Expansion */}
            {(sup.noticeExcerpt || (cluster && cluster.siblings && cluster.siblings.length > 0) || (Array.isArray(sup.policyTags) && sup.policyTags.length > 0)) && (
              <div className="mt-3 flex flex-col gap-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                {Array.isArray(sup.policyTags) && sup.policyTags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-bold text-slate-500">公告提取特征：</span>
                    {sup.policyTags.map((t: string) => (
                      <span key={t} className="rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                        {t}
                      </span>
                    ))}
                  </div>
                )}
                {sup.noticeExcerpt && (
                  <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11.5px] leading-relaxed text-slate-600 dark:bg-slate-950/50 dark:text-slate-300">
                    <strong className="text-slate-800 dark:text-slate-100">站内公开公告：</strong>
                    {sup.noticeExcerpt}
                  </p>
                )}
                {cluster && cluster.siblings && cluster.siblings.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="font-bold text-indigo-700 dark:text-indigo-300">同源运营关联站：</span>
                    {cluster.siblings.slice(0, 6).map((sib) => (
                      <Link
                        key={sib}
                        href={`/site/${encodeURIComponent(sib)}`}
                        className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-indigo-700 hover:underline dark:bg-indigo-950/60 dark:text-indigo-300"
                      >
                        {sib}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })()}

      {/* 3 Lazy-Loaded Clean Tabs */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1 border-b border-slate-200 px-4 pt-2 dark:border-slate-800">
          {[
            ["quotes", `全部模型价目表 (${station.modelCount})`],
            ["history", "历史走势与同行对比"],
            ["setup", `接入教程与用户评价 (${reviewSummary.count})`],
          ].map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k as "quotes" | "history" | "setup")}
              className={`border-b-2 px-4 py-2.5 text-sm font-bold transition-colors ${
                tab === k
                  ? "border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400"
                  : "border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        {/* Tab 1: Paginated Model Quote Table */}
        {tab === "quotes" && (
          <div className="p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={qSearch}
                    onChange={(e) => {
                      setQSearch(e.target.value);
                      setQPage(1);
                    }}
                    placeholder="搜模型名，如 claude / gpt / deepseek"
                    className="w-64 sm:w-72 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <select
                  value={qLane}
                  onChange={(e) => {
                    setQLane(e.target.value);
                    setQPage(1);
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="all">全部分组类型</option>
                  <option value="standard">仅常规线路</option>
                  <option value="caveat">低价 / 特惠分组</option>
                </select>
              </div>
              {quotesQ.data && (
                <span className="text-xs text-slate-500 tnum">
                  共 {quotesQ.data.pagination.total} 条报价 · 第 {quotesQ.data.pagination.page}/{quotesQ.data.pagination.totalPages} 页
                </span>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tnum">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                    <th className="py-2 pr-3">模型名称</th>
                    <th className="px-3 py-2">分组</th>
                    <th className="px-3 py-2 text-right">估算月费</th>
                    <th className="px-3 py-2 text-right">输入 / 输出（每百万字）</th>
                    <th className="px-3 py-2 text-right">缓存读</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {quotesQ.isLoading && (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">正在加载价目表…</td>
                    </tr>
                  )}
                  {quotesQ.data?.rows.map((r) => (
                    <tr key={`${r.model_slug}-${r.lane}-${r.group_name}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 pr-3 font-mono font-semibold">
                        <Link href={`/model/${encodeURIComponent(r.model_slug)}`} className="hover:text-blue-600">
                          {r.canonical}
                        </Link>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                            r.lane === "caveat"
                              ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                        >
                          {r.group_name}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-extrabold text-rose-700 dark:text-rose-400">
                        {r.kind === "call"
                          ? `${fmtMoney(r.call_cny)}/次`
                          : r.monthly_cny != null
                            ? `${fmtMoney(r.monthly_cny)}/月`
                            : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-600 dark:text-slate-300">
                        {r.kind === "token" ? `${fmtMoney(r.input_cny)} / ${fmtMoney(r.output_cny)}` : "按次计费"}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-500">
                        {r.cache_cny != null ? fmtMoney(r.cache_cny) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {quotesQ.data && quotesQ.data.pagination.totalPages > 1 && (
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={qPage <= 1}
                  onClick={() => setQPage((p) => Math.max(1, p - 1))}
                  className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold disabled:opacity-40 dark:border-slate-700"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={qPage >= quotesQ.data.pagination.totalPages}
                  onClick={() => setQPage((p) => p + 1)}
                  className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold disabled:opacity-40 dark:border-slate-700"
                >
                  下一页
                </button>
              </div>
            )}
          </div>
        )}

        {/* Tab 2: History & Peers */}
        {tab === "history" && (
          <div className="space-y-5 p-5">
            {historyQ.isLoading && <div className="py-8 text-center text-xs text-slate-400">加载历史走势与同行对比…</div>}
            {historyQ.data && (
              <>
                <div>
                  <h3 className="text-sm font-bold">同级别同行横向对比</h3>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full text-left text-xs tnum">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                          <th className="py-2 pr-3">站点</th>
                          <th className="px-3 py-2">综合分</th>
                          <th className="px-3 py-2">相对官网价</th>
                          <th className="px-3 py-2">近 30 天在线</th>
                          <th className="px-3 py-2">资历 / 热度</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {historyQ.data.peers.map((p) => (
                          <tr key={p.domain}>
                            <td className="py-2.5 pr-3 font-semibold">
                              <Link href={`/site/${encodeURIComponent(p.domain)}`} className="text-blue-600 hover:underline">
                                {p.name}
                              </Link>
                              <span className="ml-1.5 font-mono text-[11px] text-slate-400">{p.domain}</span>
                            </td>
                            <td className="px-3 py-2.5 font-bold">
                              {p.grade} {p.score.toFixed(1)}
                            </td>
                            <td className="px-3 py-2.5">{fmtDiscountZh(p.off_pct)}</td>
                            <td className="px-3 py-2.5 text-emerald-700 dark:text-emerald-400">
                              {p.uptime_30d != null ? `${Math.round(p.uptime_30d)}%` : "—"}
                              {p.median_ms ? ` · ${fmtSecZh(p.median_ms)}` : ""}
                            </td>
                            <td className="px-3 py-2.5 text-slate-500">
                              {fmtAgeShort(p.domain_age_days)}
                              {p.traffic_rank ? ` · ${fmtRank(p.traffic_rank)}` : ""}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {recentHealthDays.length > 0 && (
                  <div>
                    <h3 className="text-sm font-bold">近 30 天按日巡检明细</h3>
                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5 lg:grid-cols-6 tnum">
                      {recentHealthDays.slice(-12).map((d) => {
                        const rate = d.checksTotal > 0 ? Math.round((d.checksOk / d.checksTotal) * 100) : 0;
                        return (
                          <div
                            key={d.dayUtc}
                            className="rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/50"
                          >
                            <div className="font-mono text-[11px] text-slate-500">{d.dayUtc.slice(5)}</div>
                            <div className={`mt-0.5 font-bold ${rate >= 95 ? "text-emerald-600" : "text-amber-600"}`}>
                              {rate}% ({d.checksOk}/{d.checksTotal})
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {d.p50Ms ? `响应 ${fmtSecZh(d.p50Ms)}` : "—"}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Tab 3: Setup Snippets + Real D1 User Reviews */}
        {tab === "setup" && (
          <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-2">
            {/* Quick Setup Config */}
            <div className="space-y-3">
              <h3 className="text-sm font-bold">30 秒接入常用客户端</h3>
              {[
                {
                  id: "openai",
                  title: "OpenAI 兼容（ChatBox / Cherry Studio / Cursor）",
                  code: `Base URL: ${baseUrl}/v1\nAPI Key:  sk-替换成你在该站创建的令牌`,
                },
                {
                  id: "claude",
                  title: "Claude Code 环境变量",
                  code: `export ANTHROPIC_BASE_URL="${baseUrl}"\nexport ANTHROPIC_AUTH_TOKEN="sk-替换成你的令牌"`,
                },
              ].map((snip) => (
                <div key={snip.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>{snip.title}</span>
                    <button
                      type="button"
                      onClick={() => copyText(snip.id, snip.code)}
                      className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-[11px] text-slate-600 ring-1 ring-slate-200 hover:text-blue-600 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                    >
                      {copiedIdx === snip.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      {copiedIdx === snip.id ? "已复制" : "复制"}
                    </button>
                  </div>
                  <pre className="mt-2 overflow-x-auto font-mono text-[11.5px] text-slate-700 dark:text-slate-300">{snip.code}</pre>
                </div>
              ))}
            </div>

            {/* Real D1 Reviews */}
            <div className="space-y-3">
              <h3 className="flex items-center gap-1.5 text-sm font-bold">
                <MessageSquare className="h-4 w-4 text-blue-600" /> 真实用户口碑（直连数据库）
              </h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (comment.trim().length >= 4) reviewMut.mutate();
                }}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5 dark:border-slate-800 dark:bg-slate-950"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setRating(n)}
                        className={`p-0.5 ${n <= rating ? "text-amber-500" : "text-slate-300 dark:text-slate-700"}`}
                      >
                        <Star className="h-4 w-4 fill-current" />
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={authorLabel}
                    onChange={(e) => setAuthorLabel(e.target.value)}
                    placeholder="昵称（可选）"
                    className="w-32 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
                <textarea
                  rows={2}
                  required
                  minLength={4}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="说说你用这家站点的真实体验：稳不稳、掉不掉线、客服响应快不快…"
                  className="w-full rounded-lg border border-slate-200 bg-white p-2.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                />
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">评价实时写入数据库并立即展示</span>
                  <button
                    type="submit"
                    disabled={reviewMut.isPending || comment.trim().length < 4}
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {reviewMut.isPending ? "提交中…" : "发布评价"}
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                {reviewsQ.data?.reviews.map((rv) => (
                  <div key={rv.id} className="rounded-xl border border-slate-100 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
                    <div className="flex items-center justify-between">
                      <span className="font-bold">{rv.authorLabel}</span>
                      <span className="text-amber-500">{"★".repeat(rv.rating)}</span>
                    </div>
                    <p className="mt-1 text-slate-600 dark:text-slate-300">{rv.comment}</p>
                    <div className="mt-1 text-[10.5px] text-slate-400">{formatRelativeTime(rv.createdAt)}</div>
                  </div>
                ))}
                {reviewsQ.data && reviewsQ.data.reviews.length === 0 && (
                  <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400 dark:border-slate-800">
                    还没有人写评价，欢迎分享你的实测体验。
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
