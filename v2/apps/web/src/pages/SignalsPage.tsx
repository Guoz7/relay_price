import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  Activity,
  ClipboardCheck,
  ExternalLink,
  FlaskConical,
  RotateCcw,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { fmtAgeShort, fmtDiscountZh, fmtMoney, fmtRank, formatRelativeTime } from "@relay/shared";
import {
  ApiError,
  fetchChanges,
  fetchCommunityFeed,
  fetchTrust,
  type CommunityFeedEvent,
  type CommunityFeedType,
} from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { SelectionSubNav } from "../components/SelectionSubNav";
import { StabilityMeter } from "../components/StabilityMeter";
import { StationIdentity } from "../components/StationIdentity";

const FLAG_REASON_ZH: Record<string, string> = {
  suspect: "疑似掺假 / 异常",
  suspicious: "疑似掺假 / 异常",
  downgraded: "实测降智 / 替换模型",
  downgrade: "实测降智 / 替换模型",
  replaced: "实测降智 / 替换模型",
  fake: "模型造假",
  spoof: "模型造假",
  spoofed: "模型造假",
  offline: "连续失联",
  down: "连续失联",
  dead: "连续失联",
  unreachable: "连续失联",
  timeout: "响应超时 / 失联",
  scam: "跑路 / 诈骗风险",
  runaway: "跑路 / 诈骗风险",
  fraud: "跑路 / 诈骗风险",
  billing_drift: "扣费异常 / 暗扣",
  overcharge: "扣费异常 / 暗扣",
  unstable: "频繁掉线 / 不稳定",
};

function formatFlagReasonZh(raw: string | null | undefined, status?: string): string {
  const clean = (raw || "").trim();
  if (!clean) {
    return status && status !== "active" ? "连续失联" : "存在异常风险";
  }
  const lower = clean.toLowerCase();
  if (FLAG_REASON_ZH[lower]) return FLAG_REASON_ZH[lower];
  for (const [key, label] of Object.entries(FLAG_REASON_ZH)) {
    if (lower.includes(key)) return label;
  }
  if (/[\u4e00-\u9fff]/.test(clean) && !/^[a-z0-9_:-]+$/i.test(clean)) {
    return clean;
  }
  return "存在异常风险";
}

function SignalsPaginationLimitCard({ onResetPage }: { onResetPage: () => void }) {
  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-blue-200/85 bg-gradient-to-b from-blue-50/75 via-white to-white p-6 text-center shadow-xs dark:border-blue-900/60 dark:from-blue-950/35 dark:via-slate-900 dark:to-slate-900">
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-blue-100/90 text-blue-600 dark:bg-blue-950/80 dark:text-blue-300">
        <ShieldCheck className="h-5 w-5" />
      </div>
      <h3 className="mt-3 text-[15px] font-bold text-slate-900 dark:text-white">
        已展示前 100+ 精选结果（防批量抓库保护）
      </h3>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
        普通选站建议直接在上方输入站名关键词或价格上限精准定位；或免费登录账号立即解锁全库无限制翻页。
      </p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={onResetPage}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RotateCcw className="h-3.5 w-3.5" /> 返回第 1 页
        </button>
        <button
          type="button"
          onClick={() => appStore.setAuthModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-blue-700"
        >
          免费登录解锁全库
        </button>
      </div>
    </div>
  );
}

type SignalsMode = "feed" | "changes" | "trust";

const COMMUNITY_TABS: ReadonlyArray<{ mode: SignalsMode; href: string; label: string }> = [
  { mode: "feed", href: "/community", label: "综合证据流" },
  { mode: "trust", href: "/trust", label: "避坑红黑榜" },
  { mode: "changes", href: "/changes", label: "调价监控" },
];

type FeedFilter = "all" | CommunityFeedType;

const FEED_FILTERS: ReadonlyArray<{ key: FeedFilter; label: string }> = [
  { key: "all", label: "全部" },
  { key: "price_change", label: "调价异动" },
  { key: "model_verified", label: "模型实测" },
  { key: "rate_audit", label: "汇率审计" },
  { key: "intel_report", label: "结构化上报" },
  { key: "risk_flag", label: "风险标记" },
];

const FEED_KIND_META: Record<CommunityFeedType, { label: string; tone: string; Icon: typeof Activity }> = {
  price_change: {
    label: "调价异动",
    tone: "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300",
    Icon: TrendingDown,
  },
  model_verified: {
    label: "模型实测",
    tone: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
    Icon: FlaskConical,
  },
  rate_audit: {
    label: "汇率审计",
    tone: "bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300",
    Icon: Scale,
  },
  intel_report: {
    label: "结构化上报",
    tone: "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
    Icon: ClipboardCheck,
  },
  risk_flag: {
    label: "风险标记",
    tone: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
    Icon: ShieldAlert,
  },
};

function feedMetricChips(ev: CommunityFeedEvent): string[] {
  const chips: string[] = [];
  if (ev.model) chips.push(`模型 ${ev.model}`);
  if (ev.price && (ev.price.oldInCny != null || ev.price.newInCny != null)) {
    const pct = ev.price.pctDelta != null ? ` (${ev.price.pctDelta > 0 ? "+" : ""}${ev.price.pctDelta}%)` : "";
    chips.push(`输入 ${fmtMoney(ev.price.oldInCny)} → ${fmtMoney(ev.price.newInCny)}${pct}`);
  }
  if (ev.perf) {
    if (ev.perf.ttftMs != null) chips.push(`首字 ${(ev.perf.ttftMs / 1000).toFixed(1)}s`);
    if (ev.perf.tps != null) chips.push(`${Math.round(ev.perf.tps)} tok/s`);
  }
  if (ev.rate != null) chips.push(`实充汇率 ${ev.rate}`);
  if (ev.minTopup != null) chips.push(`起充 ${fmtMoney(ev.minTopup)}`);
  if (ev.payment && ev.payment.length > 0) chips.push(`支付 ${ev.payment.join(" / ")}`);
  if (ev.grade) chips.push(`等级 ${ev.grade}`);
  if (ev.actor) chips.push(`执行方 ${ev.actor}`);
  return chips;
}

function CommunityFeedPanel() {
  const [filter, setFilter] = useState<FeedFilter>("all");
  const feedQ = useQuery({
    queryKey: ["community-feed", filter],
    queryFn: () => fetchCommunityFeed(filter),
    staleTime: 60_000,
    retry: 1,
  });
  const events: CommunityFeedEvent[] = feedQ.data?.events ?? [];
  const legend = feedQ.data?.evidenceLegend;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200/80 bg-white bg-linear-to-r from-blue-50/55 via-transparent to-transparent px-3.5 py-2.5 text-xs shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900 dark:from-blue-950/35">
        <p className="max-w-2xl leading-relaxed text-slate-600 dark:text-slate-300">
          只收<b className="font-semibold text-slate-900 dark:text-white">锚定站点</b>的结构化实测与实充证据，不做灌水论坛，也不做星级刷分。
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Link
            href="/playground"
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-[11.5px] font-semibold text-white shadow-2xs hover:bg-blue-700"
          >
            <FlaskConical className="h-3.5 w-3.5" /> 用沙盒跑一条实测
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <ClipboardCheck className="h-3.5 w-3.5" /> 去站点详情补实充证据
          </Link>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5 sm:px-4 sm:py-3 dark:border-slate-800">
          <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto text-xs sm:flex-wrap sm:overflow-visible">
            {FEED_FILTERS.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 font-semibold sm:py-1 ${
                  filter === key
                    ? "bg-slate-900 text-white dark:bg-blue-600"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {legend && (
            <span className="text-[11px] text-slate-400">
              {(["E1", "E2", "E3"] as const).map((k) => `${k} ${legend[k]}`).join(" · ")}
            </span>
          )}
        </div>

        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {feedQ.isLoading &&
            Array.from({ length: 5 }).map((_, idx) => (
              <li key={`feed-skel-${idx}`} className="animate-pulse px-4 py-3.5">
                <div className="h-4 w-2/3 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="mt-2 h-3 w-1/2 rounded bg-slate-100 dark:bg-slate-800/70" />
              </li>
            ))}

          {feedQ.isError && (
            <li className="px-4 py-10 text-center text-xs text-rose-600">
              证据流加载失败：{feedQ.error instanceof Error ? feedQ.error.message : "请稍后重试"}
            </li>
          )}

          {!feedQ.isLoading && !feedQ.isError && events.length === 0 && (
            <li className="px-4 py-10 text-center text-xs text-slate-400">暂无符合筛选条件的证据条目</li>
          )}

          {events.map((ev) => {
            const meta = FEED_KIND_META[ev.type] ?? FEED_KIND_META.intel_report;
            const Icon = meta.Icon;
            const chips = feedMetricChips(ev);
            return (
              <li key={ev.id} className="px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-bold ${meta.tone}`}>
                    <Icon className="h-3 w-3" /> {meta.label}
                  </span>
                  {ev.siteToken ? (
                    <Link
                      href={`/s/${encodeURIComponent(ev.siteToken)}`}
                      className="font-mono text-[12px] font-semibold text-slate-900 hover:text-blue-600 dark:text-white"
                    >
                      {ev.domain}
                    </Link>
                  ) : (
                    <span className="font-mono text-[12px] font-semibold text-slate-900 dark:text-white">{ev.domain}</span>
                  )}
                  <span
                    className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    title={legend?.[ev.evidenceLevel] ?? "证据等级由系统按证据来源自动标注"}
                  >
                    证据 {ev.evidenceLevel}
                  </span>
                  <span className="ml-auto text-[11px] text-slate-400">{formatRelativeTime(ev.ts)}</span>
                </div>
                <p className="mt-1.5 text-[13px] font-semibold text-slate-800 dark:text-slate-100">{ev.title}</p>
                {chips.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] tnum">
                    {chips.map((c) => (
                      <span
                        key={c}
                        className="rounded-md bg-slate-50 px-1.5 py-0.5 text-slate-600 ring-1 ring-slate-200/70 dark:bg-slate-800/70 dark:text-slate-300 dark:ring-slate-700"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
export function SignalsPage({ defaultMode = "feed" }: { defaultMode?: SignalsMode }) {
  const { authToken } = useAppStore();
  const [location, setLocation] = useLocation();
  const searchStr = useSearch();
  const [mode, setMode] = useState<SignalsMode>(
    location.startsWith("/trust") ? "trust" : location.startsWith("/changes") ? "changes" : defaultMode,
  );

  useEffect(() => {
    setMode(defaultMode);
  }, [defaultMode]);

  useEffect(() => {
    if (location.startsWith("/trust")) setMode("trust");
    else if (location.startsWith("/changes")) setMode("changes");
    else if (location.startsWith("/community")) setMode("feed");
  }, [location]);

  // Changes state
  const [chgType, setChgType] = useState("all");
  const [chgQ, setChgQ] = useState("");
  const [chgPage, setChgPage] = useState(1);

  // Trust state (URL-driven so reload preserves the active tab)
  const parseTrustTab = (qs: string): "verified" | "flagged" | "free" => {
    const raw = new URLSearchParams(qs).get("tab");
    return raw === "flagged" || raw === "free" ? raw : "verified";
  };
  const [trustTab, setTrustTab] = useState<string>(() =>
    parseTrustTab(searchStr || (typeof window !== "undefined" ? window.location.search : "")),
  );
  const [trustPage, setTrustPage] = useState(1);

  useEffect(() => {
    if (mode !== "trust") return;
    const nextTab = parseTrustTab(searchStr);
    setTrustTab((prev) => (prev === nextTab ? prev : nextTab));
    setTrustPage(1);
  }, [mode, searchStr]);

  const changesQ = useQuery({
    queryKey: ["changes", chgType, chgQ.trim(), chgPage, Boolean(authToken)],
    queryFn: () => fetchChanges({ type: chgType, q: chgQ.trim(), page: chgPage }),
    enabled: mode === "changes",
    retry: (count, err) =>
      !(err instanceof ApiError && (err.status === 403 || err.status === 429 || err.code === "pagination_limit")) &&
      count < 2,
  });

  // P0 fix: NEVER use keepPreviousData on trustQ so whitelist stations never flash red when switching tabs
  const trustQ = useQuery({
    queryKey: ["trust", trustTab, trustPage, Boolean(authToken)],
    queryFn: () => fetchTrust(trustTab, trustPage),
    enabled: mode === "trust",
    retry: (count, err) =>
      !(err instanceof ApiError && (err.status === 403 || err.status === 429 || err.code === "pagination_limit")) &&
      count < 2,
  });

  const isChangesPaginationLimit =
    changesQ.isError && changesQ.error instanceof ApiError && changesQ.error.code === "pagination_limit";
  const isTrustPaginationLimit =
    trustQ.isError && trustQ.error instanceof ApiError && trustQ.error.code === "pagination_limit";

  const lastTrustCountsRef = useRef<{ verified: number; flagged: number; free: number } | null>(null);
  if (trustQ.data?.counts) {
    lastTrustCountsRef.current = trustQ.data.counts;
  }
  const trustCounts = trustQ.data?.counts ?? lastTrustCountsRef.current;

  const lastChgCountsRef = useRef<{ down: number; up: number; new: number } | null>(null);
  if (changesQ.data?.counts) {
    lastChgCountsRef.current = changesQ.data.counts;
  }
  const chgCounts = changesQ.data?.counts ?? lastChgCountsRef.current;

  // Defensive frontend filter against empty "— → —" rows where both old and new prices are missing
  const validChangeRows = (changesQ.data?.rows ?? []).filter((r) => {
    const hasOld = r.old_in_cny != null && Number.isFinite(r.old_in_cny) && r.old_in_cny > 0;
    const hasNew = r.new_in_cny != null && Number.isFinite(r.new_in_cny) && r.new_in_cny > 0;
    return hasOld || hasNew;
  });

  const isTrustBusy =
    trustQ.isLoading || trustQ.isFetching || (trustQ.data != null && trustQ.data.tab !== trustTab);
  const isFlaggedTabReady = !isTrustBusy && trustTab === "flagged" && trustQ.data?.tab === "flagged";

  return (
    <div className="min-w-0 space-y-2 pb-10">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="whitespace-nowrap text-[20px] font-semibold leading-tight text-slate-900 sm:text-[22px] dark:text-white">
            {mode === "trust" ? "避坑红黑榜" : mode === "changes" ? "调价监控" : "实测证据流"}
          </h1>
          <p className="text-[11.5px] leading-tight text-slate-500 dark:text-slate-400">
            {mode === "trust"
              ? "真实对话实测、30 天在线率与异常隔离红黑榜，选站前先排雷"
              : mode === "changes"
                ? "全库模型价格异动、降价、涨价预警与上新实时追踪"
                : "锚定站点的结构化实测、实充与汇率审计日志（次级证据归档）"}
          </p>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          {mode === "feed" ? (
            <nav aria-label="证据与选站视图" className="rp-no-scrollbar inline-flex max-w-full overflow-x-auto rounded-lg border border-slate-200/90 bg-slate-100/85 p-0.5 text-[12px] dark:border-slate-800 dark:bg-slate-900">
              {COMMUNITY_TABS.map((t) => (
                <Link
                  key={t.mode}
                  href={t.href}
                  aria-current={mode === t.mode ? "page" : undefined}
                  className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-md px-2.5 py-1 transition-colors ${
                    mode === t.mode
                      ? "bg-white font-semibold text-blue-600 shadow-2xs dark:bg-slate-800 dark:text-blue-400"
                      : "font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                  }`}
                >
                  {t.label}
                </Link>
              ))}
            </nav>
          ) : (
            <>
              <SelectionSubNav />
              <Link
                href="/community"
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-2.5 py-0.5 text-[11.5px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                实测证据流 →
              </Link>
            </>
          )}
        </div>
      </div>

      {mode === "feed" && <CommunityFeedPanel />}

      {mode === "changes" && (
        <div className="overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5 sm:px-4 sm:py-3 dark:border-slate-800">
            <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto text-xs sm:flex-wrap sm:overflow-visible">
              {([
                [
                  "all",
                  chgCounts
                    ? `全部 (${(chgCounts.down || 0) + (chgCounts.up || 0) + (chgCounts.new || 0)})`
                    : "全部",
                ],
                ["down", chgCounts ? `降价 (${chgCounts.down || 0})` : "降价"],
                ["up", chgCounts ? `涨价预警 (${chgCounts.up || 0})` : "涨价预警"],
                ["new", chgCounts ? `上新 (${chgCounts.new || 0})` : "上新"],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setChgType(k);
                    setChgPage(1);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 font-semibold sm:py-1 ${
                    chgType === k ? "bg-slate-900 text-white dark:bg-blue-600" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-auto">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={chgQ}
                onChange={(e) => {
                  setChgQ(e.target.value);
                  setChgPage(1);
                }}
                placeholder="筛选站名或模型..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none sm:w-48 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          {/* Mobile Price Change Cards (< md) */}
          <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
            {(changesQ.isLoading || changesQ.isFetching) &&
              Array.from({ length: 5 }).map((_, idx) => (
                <div key={`m-chg-skel-${idx}`} className="animate-pulse space-y-2 px-3.5 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="h-4 w-32 rounded bg-slate-200 dark:bg-slate-800" />
                    <div className="h-3.5 w-14 rounded bg-slate-100 dark:bg-slate-800/70" />
                  </div>
                  <div className="h-3.5 w-44 rounded bg-slate-100 dark:bg-slate-800/70" />
                  <div className="h-4 w-36 rounded bg-slate-200 dark:bg-slate-800" />
                </div>
              ))}

            {!changesQ.isLoading && !changesQ.isFetching && changesQ.isError && (
              <div className={isChangesPaginationLimit ? "p-3.5" : "px-4 py-10 text-center text-xs text-rose-600"}>
                {isChangesPaginationLimit ? (
                  <SignalsPaginationLimitCard onResetPage={() => setChgPage(1)} />
                ) : (
                  <>加载失败：{changesQ.error instanceof Error ? changesQ.error.message : "请稍后重试"}</>
                )}
              </div>
            )}

            {!changesQ.isLoading &&
              !changesQ.isFetching &&
              !changesQ.isError &&
              validChangeRows.map((r) => {
                const chgHref = r.siteToken
                  ? `/s/${encodeURIComponent(r.siteToken)}`
                  : `/site/${encodeURIComponent(r.station_domain)}`;
                return (
                  <article key={`m-chg-${r.id}`} className="space-y-1.5 px-3.5 py-3 text-xs tnum">
                    <div className="flex items-center gap-2">
                      {r.change_type === "down" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          <TrendingDown className="h-3 w-3" /> 降价
                        </span>
                      ) : r.change_type === "up" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-50 px-1.5 py-0.5 font-bold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                          <TrendingUp className="h-3 w-3" /> 涨价
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 font-bold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                          <Sparkles className="h-3 w-3" /> 上新
                        </span>
                      )}
                      <Link
                        href={chgHref}
                        className="min-w-0 truncate text-[13px] font-semibold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                      >
                        {r.station_name || r.station_domain}
                      </Link>
                      <span className="ml-auto shrink-0 text-[11px] text-slate-400">
                        {formatRelativeTime(r.occurred_at)}
                      </span>
                    </div>

                    <div className="truncate font-mono text-[12px] text-slate-600 dark:text-slate-300">
                      <Link href={`/model/${encodeURIComponent(r.model_slug)}`} className="hover:text-blue-600">
                        {r.model_name}
                      </Link>
                    </div>

                    <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-slate-50/80 px-2.5 py-1.5 dark:bg-slate-800/50">
                      <span className="text-[10.5px] text-slate-400">按量输入 / 百万</span>
                      <div className="flex flex-wrap items-baseline gap-1">
                        {r.change_type === "new" && (r.old_in_cny == null || r.old_in_cny <= 0) ? (
                          <span className="text-slate-400">新上架</span>
                        ) : (
                          <span className="text-slate-400">{fmtMoney(r.old_in_cny)}</span>
                        )}
                        <span className="text-slate-400">→</span>
                        <span className="text-[13px] font-extrabold text-rose-700 dark:text-rose-400">
                          {fmtMoney(r.new_in_cny)}
                        </span>
                        {r.pct_delta != null && (
                          <span className={`font-bold ${r.pct_delta < 0 ? "text-emerald-600" : "text-rose-600"}`}>
                            {r.pct_delta > 0 ? `+${r.pct_delta}%` : `${r.pct_delta}%`}
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}

            {!changesQ.isLoading && !changesQ.isFetching && !changesQ.isError && validChangeRows.length === 0 && (
              <div className="px-4 py-10 text-center text-xs text-slate-400">暂无符合筛选条件的有效调价记录</div>
            )}
          </div>

          {/* Desktop Price Changes Table (>= md) */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-xs tnum">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-slate-500 dark:border-slate-800 dark:bg-slate-950/30">
                  <th className="py-2.5 pl-4 pr-3">变动</th>
                  <th className="px-3 py-2.5">站点</th>
                  <th className="px-3 py-2.5">模型</th>
                  <th className="px-3 py-2.5 text-right">原价 → 新价（按量输入/百万）</th>
                  <th className="py-2.5 pl-3 pr-4 text-right">时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(changesQ.isLoading || changesQ.isFetching) &&
                  Array.from({ length: 6 }).map((_, idx) => (
                    <tr key={`chg-skel-${idx}`} className="animate-pulse">
                      <td className="py-3 pl-4 pr-3">
                        <div className="h-5 w-14 rounded bg-slate-200 dark:bg-slate-800" />
                      </td>
                      <td className="px-3 py-3">
                        <div className="h-4 w-28 rounded bg-slate-200 dark:bg-slate-800" />
                      </td>
                      <td className="px-3 py-3">
                        <div className="h-4 w-36 rounded bg-slate-200 dark:bg-slate-800" />
                      </td>
                      <td className="px-3 py-3 text-right">
                        <div className="ml-auto h-4 w-28 rounded bg-slate-200 dark:bg-slate-800" />
                      </td>
                      <td className="py-3 pl-3 pr-4 text-right">
                        <div className="ml-auto h-4 w-16 rounded bg-slate-200 dark:bg-slate-800" />
                      </td>
                    </tr>
                  ))}

                {!changesQ.isLoading && !changesQ.isFetching && changesQ.isError && (
                  <tr>
                    <td colSpan={5} className={isChangesPaginationLimit ? "p-6" : "py-10 text-center text-rose-600"}>
                      {isChangesPaginationLimit ? (
                        <SignalsPaginationLimitCard onResetPage={() => setChgPage(1)} />
                      ) : (
                        <>加载失败：{changesQ.error instanceof Error ? changesQ.error.message : "请稍后重试"}</>
                      )}
                    </td>
                  </tr>
                )}

                {!changesQ.isLoading &&
                  !changesQ.isFetching &&
                  !changesQ.isError &&
                  validChangeRows.map((r) => {
                    const chgHref = r.siteToken
                      ? `/s/${encodeURIComponent(r.siteToken)}`
                      : `/site/${encodeURIComponent(r.station_domain)}`;
                    return (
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
                          <Link href={chgHref} className="hover:text-blue-600">
                            {r.station_name || r.station_domain}
                          </Link>
                        </td>
                        <td className="px-3 py-2.5 font-mono">
                          <Link href={`/model/${encodeURIComponent(r.model_slug)}`} className="hover:text-blue-600">
                            {r.model_name}
                          </Link>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          {r.change_type === "new" && (r.old_in_cny == null || r.old_in_cny <= 0) ? (
                            <span className="text-slate-400">新上架</span>
                          ) : (
                            <span className="text-slate-400">{fmtMoney(r.old_in_cny)}</span>
                          )}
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
                    );
                  })}

                {!changesQ.isLoading && !changesQ.isFetching && !changesQ.isError && validChangeRows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-400">
                      暂无符合筛选条件的有效调价记录
                    </td>
                  </tr>
                )}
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
                  disabled={chgPage <= 1 || changesQ.isFetching}
                  onClick={() => setChgPage((p) => Math.max(1, p - 1))}
                  className="min-h-[36px] rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 sm:min-h-0 dark:border-slate-700"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={chgPage >= changesQ.data.pagination.totalPages || changesQ.isFetching}
                  onClick={() => setChgPage((p) => p + 1)}
                  className="min-h-[36px] rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 sm:min-h-0 dark:border-slate-700"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {mode === "trust" && (
        <div className="overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
          <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-slate-100 px-3.5 py-2.5 text-xs sm:flex-wrap sm:gap-2 sm:overflow-visible sm:px-4 sm:py-3 dark:border-slate-800">
            {[
              [
                "verified",
                trustCounts ? `人工实测通过 (${trustCounts.verified})` : "人工实测通过",
                ShieldCheck,
              ],
              [
                "flagged",
                trustCounts ? `避坑预警隔离 (${trustCounts.flagged})` : "避坑预警隔离",
                ShieldAlert,
              ],
              [
                "free",
                trustCounts ? `0 元免费试水 (${trustCounts.free})` : "0 元免费试水",
                Sparkles,
              ],
            ].map(([k, lbl, Icon]) => {
              const Ic = Icon as typeof ShieldCheck;
              return (
                <button
                  key={k as string}
                  type="button"
                  onClick={() => {
                    const nextTab = k as string;
                    setTrustTab(nextTab);
                    setTrustPage(1);
                    setLocation(nextTab === "verified" ? "/trust" : `/trust?tab=${nextTab}`);
                  }}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 font-bold ${
                    trustTab === k ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  <Ic className="h-3.5 w-3.5" /> {lbl as string}
                </button>
              );
            })}
          </div>

          {/* Mobile Trust Station Cards (< md) */}
          <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
            {isTrustBusy &&
              Array.from({ length: 5 }).map((_, idx) => (
                <div key={`m-trust-skel-${idx}`} className="animate-pulse space-y-2.5 px-3.5 py-3">
                  <div className="flex items-center gap-2.5">
                    <div className="h-9 w-9 shrink-0 rounded-xl bg-slate-200 dark:bg-slate-800" />
                    <div className="flex-1 space-y-1.5">
                      <div className="h-4 w-32 rounded bg-slate-200 dark:bg-slate-800" />
                      <div className="h-3 w-24 rounded bg-slate-100 dark:bg-slate-800/70" />
                    </div>
                  </div>
                  <div className="h-8 w-full rounded-lg bg-slate-100 dark:bg-slate-800/70" />
                </div>
              ))}

            {!isTrustBusy && trustQ.isError && (
              <div className={isTrustPaginationLimit ? "p-3.5" : "px-4 py-10 text-center text-xs text-rose-600"}>
                {isTrustPaginationLimit ? (
                  <SignalsPaginationLimitCard onResetPage={() => setTrustPage(1)} />
                ) : (
                  <>加载失败：{trustQ.error instanceof Error ? trustQ.error.message : "请稍后重试"}</>
                )}
              </div>
            )}

            {!isTrustBusy &&
              !trustQ.isError &&
              trustQ.data?.rows.map((r) => {
                const siteId = r.siteToken || r.domain;
                const displayDomain =
                  "domainMasked" in r && typeof r.domainMasked === "string" && r.domainMasked
                    ? r.domainMasked
                    : r.domain;
                const detailHref = r.siteToken
                  ? `/s/${encodeURIComponent(r.siteToken)}`
                  : `/site/${encodeURIComponent(r.domain)}`;
                return (
                  <article key={`m-tr-${siteId}`} className="space-y-2.5 px-3.5 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <StationIdentity
                          domain={displayDomain}
                          siteToken={r.siteToken}
                          name={r.name}
                          grade={r.grade}
                          score={r.score}
                          verifLevel={r.verif_level}
                          groupCount={r.group_count}
                        />
                      </div>
                      <div className="shrink-0 text-right text-xs">
                        {isFlaggedTabReady && trustTab === "flagged" ? (
                          <span className="inline-flex items-center rounded bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                            {formatFlagReasonZh(r.flag_reason, r.status)}
                          </span>
                        ) : (
                          <span className="font-bold text-rose-700 tnum dark:text-rose-400">
                            {fmtDiscountZh(r.off_pct)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50/80 px-2.5 py-2 dark:bg-slate-800/50">
                      <StabilityMeter
                        uptime30d={r.uptime_30d}
                        medianMs={r.median_ms}
                        hbStrip={r.hb_strip}
                        verifLevel={r.verif_level}
                        verifTps={r.verif_tps}
                        verifTtftMs={r.verif_ttft_ms}
                      />
                      <span className="text-[11px] text-slate-500 tnum dark:text-slate-400">
                        {r.traffic_rank ? fmtRank(r.traffic_rank) : fmtAgeShort(r.domain_age_days)}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <Link
                        href={detailHref}
                        className="inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg border border-slate-200/90 bg-white px-3 text-xs font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        查看站点档案
                      </Link>
                      <button
                        type="button"
                        onClick={() => appStore.openMiniBrowser(siteId, r.name)}
                        className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1 rounded-lg bg-blue-50 px-3 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                      >
                        <ExternalLink className="h-3 w-3" /> 站内开窗
                      </button>
                    </div>
                  </article>
                );
              })}

            {!isTrustBusy && !trustQ.isError && trustQ.data && trustQ.data.rows.length === 0 && (
              <div className="px-4 py-10 text-center text-xs text-slate-400">该分类下暂无站点数据</div>
            )}
          </div>

          {/* Desktop Trust Table (>= md) */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/50 text-[11.5px] font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-950/30">
                  <th className="py-2.5 pl-4 pr-3">站点</th>
                  <th className="px-3 py-2.5">{trustTab === "flagged" ? "风险隔离原因" : "相对官网价"}</th>
                  <th className="px-3 py-2.5">稳定性 / 响应</th>
                  <th className="hidden md:table-cell px-3 py-2.5">热度 / 资历</th>
                  <th className="py-2.5 pl-3 pr-4 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {isTrustBusy &&
                  Array.from({ length: 6 }).map((_, idx) => (
                    <tr key={`trust-skel-${idx}`} className="animate-pulse">
                      <td className="py-3.5 pl-4 pr-3">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-10 shrink-0 rounded-xl bg-slate-200 dark:bg-slate-800" />
                          <div className="space-y-1.5">
                            <div className="h-4 w-32 rounded bg-slate-200 dark:bg-slate-800" />
                            <div className="h-3 w-24 rounded bg-slate-100 dark:bg-slate-800/70" />
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3.5">
                        <div className="h-5 w-24 rounded bg-slate-200 dark:bg-slate-800" />
                      </td>
                      <td className="px-3 py-3.5">
                        <div className="space-y-1.5">
                          <div className="h-4 w-28 rounded bg-slate-200 dark:bg-slate-800" />
                          <div className="h-3 w-20 rounded bg-slate-100 dark:bg-slate-800/70" />
                        </div>
                      </td>
                      <td className="hidden md:table-cell px-3 py-3.5">
                        <div className="h-4 w-16 rounded bg-slate-200 dark:bg-slate-800" />
                      </td>
                      <td className="py-3.5 pl-3 pr-4 text-right">
                        <div className="ml-auto h-7 w-14 rounded-lg bg-slate-200 dark:bg-slate-800" />
                      </td>
                    </tr>
                  ))}

                {!isTrustBusy && trustQ.isError && (
                  <tr>
                    <td colSpan={5} className={isTrustPaginationLimit ? "p-6" : "py-10 text-center text-xs text-rose-600"}>
                      {isTrustPaginationLimit ? (
                        <SignalsPaginationLimitCard onResetPage={() => setTrustPage(1)} />
                      ) : (
                        <>加载失败：{trustQ.error instanceof Error ? trustQ.error.message : "请稍后重试"}</>
                      )}
                    </td>
                  </tr>
                )}

                {!isTrustBusy &&
                  !trustQ.isError &&
                  trustQ.data?.rows.map((r) => {
                    const siteId = r.siteToken || r.domain;
                    const displayDomain =
                      "domainMasked" in r && typeof r.domainMasked === "string" && r.domainMasked
                        ? r.domainMasked
                        : r.domain;
                    return (
                      <tr key={siteId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 pl-4 pr-3">
                          <StationIdentity
                            domain={displayDomain}
                            siteToken={r.siteToken}
                            name={r.name}
                            grade={r.grade}
                            score={r.score}
                            verifLevel={r.verif_level}
                            groupCount={r.group_count}
                          />
                        </td>
                        <td className="px-3 py-3 text-xs">
                          {isFlaggedTabReady && trustTab === "flagged" ? (
                            <span className="inline-flex items-center rounded bg-rose-50 px-2 py-0.5 font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                              {formatFlagReasonZh(r.flag_reason, r.status)}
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
                            onClick={() => appStore.openMiniBrowser(siteId, r.name)}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                          >
                            <ExternalLink className="h-3 w-3" /> 开窗
                          </button>
                        </td>
                      </tr>
                    );
                  })}

                {!isTrustBusy && !trustQ.isError && trustQ.data && trustQ.data.rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-xs text-slate-400">
                      该分类下暂无站点数据
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {trustQ.data && trustQ.data.pagination.totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800 tnum">
              <span>
                共 {trustQ.data.pagination.total} 家站点 · 第 {trustQ.data.pagination.page} / {trustQ.data.pagination.totalPages} 页
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={trustPage <= 1 || trustQ.isFetching}
                  onClick={() => setTrustPage((p) => Math.max(1, p - 1))}
                  className="min-h-[36px] rounded-lg border border-slate-200 px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40 sm:min-h-0 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={trustPage >= trustQ.data.pagination.totalPages || trustQ.isFetching}
                  onClick={() => setTrustPage((p) => p + 1)}
                  className="min-h-[36px] rounded-lg border border-slate-200 px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40 sm:min-h-0 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
