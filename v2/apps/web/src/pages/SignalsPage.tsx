import { OfficialPriceScaleBar, SevenGateBar } from "../components/MarketDataVisuals";
import { V3WorkspaceFrame, V3PageHeader, V3Toolbar, V3SegmentedControl, V3KpiStrip, V3EmptyState } from "../components/V3Primitives";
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
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { fmtAgeShort, fmtMoney, fmtRank, formatRelativeTime } from "@relay/shared";
import {
  ApiError,
  fetchChanges,
  fetchCommunityFeed,
  fetchTrust,
  type CommunityFeedEvent,
  type CommunityFeedType,
  type TrustResponse,
} from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { SelectionSubNav } from "../components/SelectionSubNav";
import { SponsoredTestNotice } from "../components/SponsoredTestNotice";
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

function isPageRestricted(error: unknown): boolean {
  return error instanceof ApiError &&
    (error.status === 401 || error.code === "auth_required" || error.code === "pagination_limit");
}

function retrySignalsPage(count: number, err: unknown): boolean {
  return count < 2 && !isPageRestricted(err) && !(err instanceof ApiError && (err.status === 403 || err.status === 429));
}

function SignalsPaginationLimitCard({ onResetPage }: { onResetPage: () => void }) {
  return (
    <V3EmptyState title="登录后可继续翻页" action={<>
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
    </>} />
  );
}

type SignalsMode = "feed" | "changes" | "trust";

type TrustTab = "probe_risk" | "probe_pass" | "verified" | "flagged" | "free";
type ProbeRiskKind = "all" | "overbill" | "errcharge" | "rate429" | "ctx16k" | "tool" | "mismatch";
type ProbePassKind = "all" | "billing" | "cache" | "ctx16k" | "image";
type TrustKind = ProbeRiskKind | ProbePassKind;

interface TrustCapabilitySummary {
  probedAt?: string | null;
  model?: string | null;
  modelMatch?: boolean | null;
  toolCallOk?: boolean | null;
  promptCacheHit?: boolean | null;
  thinkingOk?: boolean | null;
  billingConsistent?: boolean | null;
  billingRatio?: number | null;
  errorStillCharged?: boolean | null;
  concurrencyOk?: boolean | null;
  rateLimited429?: boolean | null;
  context16kOk?: boolean | null;
  imageModel?: string | null;
  imageActualPx?: string | null;
  imageLatencyMs?: number | null;
  ttftMs?: number | null;
  tps?: number | null;
  source?: string | null;
}

type ProofPillTone = "rose" | "emerald" | "blue" | "amber";

interface ProofPill {
  key: string;
  label: string;
  tone: ProofPillTone;
  title?: string;
}

const TRUST_TABS = new Set<string>(["probe_risk", "probe_pass", "verified", "flagged", "free"]);
const PROBE_RISK_KINDS = new Set<string>(["all", "overbill", "errcharge", "rate429", "ctx16k", "tool", "mismatch"]);
const PROBE_PASS_KINDS = new Set<string>(["all", "billing", "cache", "ctx16k", "image"]);

function parseTrustTab(qs: string): TrustTab {
  const raw = new URLSearchParams(qs).get("tab");
  if (raw && TRUST_TABS.has(raw)) return raw as TrustTab;
  return "probe_risk";
}

function parseTrustKind(qs: string, tab: TrustTab): TrustKind {
  const raw = new URLSearchParams(qs).get("kind");
  if (tab === "probe_risk") {
    return raw && PROBE_RISK_KINDS.has(raw) ? (raw as ProbeRiskKind) : "all";
  }
  if (tab === "probe_pass") {
    return raw && PROBE_PASS_KINDS.has(raw) ? (raw as ProbePassKind) : "all";
  }
  return "all";
}

function formatProbeMonthDay(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    if (/[T ]\d{2}:\d{2}/.test(trimmed)) {
      const parsed = new Date(trimmed);
      if (!Number.isNaN(parsed.getTime())) {
        return `${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
      }
    }
    return `${isoMatch[2]}-${isoMatch[3]}`;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return `${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
}

const PROOF_PILL_STYLE: Record<ProofPillTone, string> = {
  rose: "bg-rose-50 text-rose-700 font-semibold ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/70",
  emerald:
    "bg-emerald-50 text-emerald-700 font-semibold ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70",
  blue: "bg-blue-50 text-blue-700 font-semibold ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/70",
  amber:
    "bg-amber-50/75 text-amber-700/90 font-medium ring-1 ring-amber-200/70 dark:bg-amber-950/40 dark:text-amber-300/90 dark:ring-amber-800/60",
};

function buildCapabilityProofPills(
  cap: TrustCapabilitySummary | null | undefined,
  tab: "probe_risk" | "probe_pass",
  fallbackFlagReason?: string | null,
  fallbackStatus?: string,
): ProofPill[] {
  const pills: ProofPill[] = [];

  if (cap) {
    const validRatio =
      typeof cap.billingRatio === "number" && Number.isFinite(cap.billingRatio) && cap.billingRatio > 0
        ? cap.billingRatio
        : null;

    // Rose (fail) pills ALWAYS first
    if (cap.errorStillCharged === true) {
      pills.push({
        key: "err-charge",
        label: "⚠ 失败也扣钱",
        tone: "rose",
        title: "实测请求失败时账户余额仍被扣减",
      });
    }
    if (cap.billingConsistent === false) {
      const ratioStr = validRatio ? Number(validRatio.toFixed(1)).toString() : "";
      pills.push({
        key: "overbill",
        label: ratioStr ? `⚠ 多扣 ${ratioStr} 倍` : "⚠ 多扣钱",
        tone: "rose",
        title: ratioStr ? `实测扣费约为公开标价的 ${ratioStr} 倍` : "实测扣费高于公开标价",
      });
    }
    if (cap.modelMatch === false) {
      pills.push({
        key: "mismatch",
        label: "⚠ 疑似换模型",
        tone: "rose",
        title: "实测返回模型与请求模型不一致",
      });
    }
    if (cap.toolCallOk === false) {
      pills.push({
        key: "tool-fail",
        label: "⚠ 调工具失败",
        tone: "rose",
        title: "实测工具调用未正常返回",
      });
    }
    if (cap.rateLimited429 === true) {
      pills.push({
        key: "rate-429",
        label: "⚠ 并发易限流",
        tone: "rose",
        title: "实测同时发起多路请求时触发限流",
      });
    }
    if (cap.context16kOk === false) {
      pills.push({
        key: "ctx16k-fail",
        label: "⚠ 长文会截断",
        tone: "rose",
        title: "实测长对话内容发生截断或异常",
      });
    }

    // Emerald (pass) pills
    if (cap.billingConsistent === true) {
      const ratioStr = validRatio ? Number(validRatio.toFixed(1)).toString() : "";
      pills.push({
        key: "billing-ok",
        label: "扣费准确 ✓",
        tone: "emerald",
        title: ratioStr ? `实测扣费约为公开标价的 ${ratioStr} 倍` : "实测扣费与公开标价一致",
      });
    }
    if (cap.modelMatch === true) {
      pills.push({
        key: "model-match",
        label: "模型对版 ✓",
        tone: "emerald",
        title: "实测返回模型与标称一致",
      });
    }
    if (cap.toolCallOk === true) {
      pills.push({
        key: "tool-ok",
        label: "工具可用 ✓",
        tone: "emerald",
        title: "实测工具调用正常",
      });
    }
    if (cap.promptCacheHit === true) {
      pills.push({
        key: "cache-hit",
        label: "有缓存 ✓",
        tone: "emerald",
        title: "实测重复对话可命中缓存省钱",
      });
    }
    if (cap.concurrencyOk === true && cap.rateLimited429 !== true) {
      pills.push({
        key: "conc-ok",
        label: "并发稳 ✓",
        tone: "emerald",
        title: "实测多路并发稳定通过",
      });
    }
    if (cap.context16kOk === true) {
      pills.push({
        key: "ctx16k-ok",
        label: "长文可用 ✓",
        tone: "emerald",
        title: "实测长对话内容完整通过",
      });
    }
    if (cap.thinkingOk === true) {
      pills.push({
        key: "thinking-ok",
        label: "支持思考 ✓",
        tone: "emerald",
        title: "实测支持深度思考输出",
      });
    }

    // Blue (real image pixel proof) pill
    const cleanPx = cap.imageActualPx?.trim();
    if (cleanPx) {
      const pxDisp = cleanPx.replace(/\s*x\s*/gi, "×");
      const sec =
        typeof cap.imageLatencyMs === "number" && Number.isFinite(cap.imageLatencyMs) && cap.imageLatencyMs > 0
          ? (cap.imageLatencyMs / 1000).toFixed(1)
          : "";
      pills.push({
        key: "image-px",
        label: `出图 ${pxDisp}${sec ? ` · ${sec}秒` : ""}`,
        tone: "blue",
        title: cap.imageModel ? `实测生图模型：${cap.imageModel}` : "实测生图实际输出尺寸",
      });
    }

    // Muted amber pill (only on probe_pass when cache missed)
    if (tab === "probe_pass" && cap.promptCacheHit === false) {
      pills.push({
        key: "cache-miss",
        label: "无缓存",
        tone: "amber",
        title: "实测重复对话未触发缓存省钱",
      });
    }
  }

  if (pills.length === 0 && tab === "probe_risk" && fallbackFlagReason) {
    pills.push({
      key: "flag-fallback",
      label: `⚠ ${formatFlagReasonZh(fallbackFlagReason, fallbackStatus)}`,
      tone: "rose",
    });
  }

  return pills;
}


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

function priceTone(kind: string) { return "font-mono font-semibold " + (kind === "down" ? "text-emerald-700 dark:text-emerald-400" : kind === "up" ? "text-amber-700 dark:text-amber-400" : "text-slate-900 dark:text-white"); }

function feedMetricChips(ev: CommunityFeedEvent): string[] {
  const chips: string[] = [];
  if (ev.model) chips.push(`模型 ${ev.model}`);
  if (ev.price && (ev.price.oldInCny != null || ev.price.newInCny != null)) {
    const pct = ev.price.pctDelta ? ` (${ev.price.pctDelta > 0 ? "+" : ""}${ev.price.pctDelta}%)` : "";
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
      <V3Toolbar><div className="flex flex-wrap gap-2">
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
      </V3Toolbar>
      <div><V3Toolbar><V3SegmentedControl ariaLabel="证据类型" options={FEED_FILTERS.map(f=>({value:f.key,label:f.label}))} value={filter} onChange={setFilter} /></V3Toolbar>

        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {feedQ.isLoading &&
            Array.from({ length: 5 }).map((_, idx) => (
              <li key={`feed-skel-${idx}`} className="animate-pulse motion-reduce:animate-none px-4 py-3.5">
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
            <li className="px-4 py-10 text-center text-xs text-slate-400"><V3EmptyState title="暂无匹配的证据" /></li>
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
                    {legend?.[ev.evidenceLevel] ?? "证据来源待确认"}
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

  // Trust state (URL-driven so reload preserves the active tab and sub-filter kind)
  const [trustTab, setTrustTab] = useState<TrustTab>(() =>
    parseTrustTab(searchStr || (typeof window !== "undefined" ? window.location.search : "")),
  );
  const [trustKind, setTrustKind] = useState<TrustKind>(() => {
    const qs = searchStr || (typeof window !== "undefined" ? window.location.search : "");
    return parseTrustKind(qs, parseTrustTab(qs));
  });
  const [trustPage, setTrustPage] = useState(1);

  useEffect(() => {
    if (mode !== "trust") return;
    const nextTab = parseTrustTab(searchStr);
    const nextKind = parseTrustKind(searchStr, nextTab);
    setTrustTab((prev) => (prev === nextTab ? prev : nextTab));
    setTrustKind((prev) => (prev === nextKind ? prev : nextKind));
    setTrustPage(1);
  }, [mode, searchStr]);

  const handleTrustTabChange = (nextTab: TrustTab) => {
    setTrustTab(nextTab);
    setTrustKind("all");
    setTrustPage(1);
    setLocation(`/trust?tab=${nextTab}`);
  };

  const handleTrustKindChange = (nextKind: TrustKind) => {
    setTrustKind(nextKind);
    setTrustPage(1);
    setLocation(nextKind === "all" ? `/trust?tab=${trustTab}` : `/trust?tab=${trustTab}&kind=${nextKind}`);
  };

  const changesQ = useQuery({
    queryKey: ["changes", chgType, chgQ.trim(), chgPage, Boolean(authToken)],
    queryFn: () => fetchChanges({ type: chgType, q: chgQ.trim(), page: chgPage }),
    enabled: mode === "changes",
    retry: retrySignalsPage,
  });

  // P0 fix: NEVER use keepPreviousData on trustQ so whitelist stations never flash red when switching tabs
  const trustQ = useQuery({
    queryKey: ["trust", trustTab, trustKind, trustPage, Boolean(authToken)],
    queryFn: () =>
      fetchTrust(trustTab, trustPage, trustTab === "probe_risk" || trustTab === "probe_pass" ? trustKind : undefined),
    enabled: mode === "trust",
    retry: retrySignalsPage,
  });

  const isChangesPaginationLimit = changesQ.isError && isPageRestricted(changesQ.error);
  const isTrustPaginationLimit = trustQ.isError && isPageRestricted(trustQ.error);

  const lastTrustCountsRef = useRef<TrustResponse["counts"] | null>(null);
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

  const activeProbeTab: "probe_risk" | "probe_pass" | null =
    trustTab === "probe_risk" || trustTab === "probe_pass" ? trustTab : null;
  const isTrustBusy =
    trustQ.isLoading || trustQ.isFetching || (trustQ.data != null && trustQ.data.tab !== trustTab);
  const isFlaggedTabReady = !isTrustBusy && trustTab === "flagged" && trustQ.data?.tab === "flagged";

  const probeSubFilterChips: Array<{ value: TrustKind; label: string; count: number }> =
    trustTab === "probe_risk"
      ? [
          { value: "overbill" as const, label: "多扣钱", count: trustCounts?.probeRiskBreakdown?.overbill ?? 0 },
          { value: "errcharge" as const, label: "失败也扣钱", count: trustCounts?.probeRiskBreakdown?.errcharge ?? 0 },
          { value: "rate429" as const, label: "并发易限流", count: trustCounts?.probeRiskBreakdown?.rate429 ?? 0 },
          { value: "ctx16k" as const, label: "长文会截断", count: trustCounts?.probeRiskBreakdown?.ctx16k ?? 0 },
          { value: "tool" as const, label: "调工具失败", count: trustCounts?.probeRiskBreakdown?.tool ?? 0 },
          { value: "mismatch" as const, label: "疑似换模型", count: trustCounts?.probeRiskBreakdown?.mismatch ?? 0 },
        ].filter((c) => c.count > 0)
      : trustTab === "probe_pass"
        ? [
            { value: "billing" as const, label: "扣费准确", count: trustCounts?.probePassBreakdown?.billing ?? 0 },
            { value: "cache" as const, label: "有省钱缓存", count: trustCounts?.probePassBreakdown?.cache ?? 0 },
            { value: "ctx16k" as const, label: "长文可用", count: trustCounts?.probePassBreakdown?.ctx16k ?? 0 },
            { value: "image" as const, label: "生图达标", count: trustCounts?.probePassBreakdown?.image ?? 0 },
          ].filter((c) => c.count > 0)
        : [];

  return (
    <V3WorkspaceFrame className="min-w-0 tnum">
      <V3PageHeader leading={<SelectionSubNav />} title={mode==="trust"?"避坑红黑榜":mode==="changes"?"调价监控":"实测证据流"} actions={mode!=="feed" && <Link className="text-xs text-blue-600 dark:text-blue-400" href="/community">实测证据流 →</Link>} />

      {mode === "feed" && !location.startsWith("/changes") && !location.startsWith("/trust") && (
        <>
          <SponsoredTestNotice compact />
          <CommunityFeedPanel />
        </>
      )}

      {mode === "changes" && (
        <div><V3KpiStrip items={[{label:"降价",value:chgCounts?.down,hidden:!chgCounts?.down},{label:"涨价",value:chgCounts?.up,hidden:!chgCounts?.up},{label:"上新",value:chgCounts?.new,hidden:!chgCounts?.new}]} />
          <V3Toolbar><V3SegmentedControl ariaLabel="价格变动" options={[{value:"all",label:"全部"},{value:"down",label:"降价"},{value:"up",label:"涨价"},{value:"new",label:"上新"}]} value={chgType} onChange={v=>{setChgType(v);setChgPage(1)}} />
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
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:border-blue-500 focus:bg-white dark:focus:bg-slate-800 focus:outline-none sm:w-48 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </V3Toolbar>

          {/* Mobile Price Change Cards (< md) */}
          <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
            {(changesQ.isLoading || changesQ.isFetching) &&
              Array.from({ length: 5 }).map((_, idx) => (
                <div key={`m-chg-skel-${idx}`} className="animate-pulse motion-reduce:animate-none space-y-2 px-3.5 py-3">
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
                const chgHref = `/s/${encodeURIComponent(r.siteToken || r.station_domain)}`;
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
                        <span className={priceTone(r.change_type)}>
                          {fmtMoney(r.new_in_cny)}
                        </span>
                        {r.pct_delta != null && r.pct_delta !== 0 && (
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
              <div className="px-4 py-10 text-center text-xs text-slate-400"><V3EmptyState title="暂无匹配的调价记录" /></div>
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
                    <tr key={`chg-skel-${idx}`} className="animate-pulse motion-reduce:animate-none">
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
                    const chgHref = `/s/${encodeURIComponent(r.siteToken || r.station_domain)}`;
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
                          <span className={priceTone(r.change_type)}>{fmtMoney(r.new_in_cny)}</span>
                          {r.pct_delta != null && r.pct_delta !== 0 && (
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
                      <V3EmptyState title="暂无匹配的调价记录" />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {changesQ.isError && !isChangesPaginationLimit && chgPage > 1 && (
            <button type="button" className="mx-auto mb-4 block text-sm font-semibold text-blue-600" onClick={() => setChgPage(1)}>
              返回第 1 页
            </button>
          )}
          {!changesQ.isError && changesQ.data && changesQ.data.pagination.totalPages > 1 && (
            <div className="flex flex-wrap gap-2 items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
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
        <div>
          <V3KpiStrip
            items={[
              {
                label: "测出问题",
                value: trustCounts?.probeRisk?.toLocaleString(),
                tone: "rose",
                hidden: !trustCounts?.probeRisk,
              },
              {
                label: "实测靠谱",
                value: trustCounts?.probePass?.toLocaleString(),
                tone: "emerald",
                hidden: !trustCounts?.probePass,
              },
              {
                label: "全库验真",
                value: trustCounts?.verified?.toLocaleString(),
                tone: "neutral",
                hidden: !trustCounts?.verified,
              },
              {
                label: "风险预警",
                value: trustCounts?.flagged?.toLocaleString(),
                tone: "rose",
                hidden: !trustCounts?.flagged,
              },
            ]}
          />
          <V3Toolbar>
            <V3SegmentedControl<TrustTab>
              ariaLabel="站点分类"
              options={[
                { value: "probe_risk", label: "测出问题", count: trustCounts?.probeRisk },
                { value: "probe_pass", label: "实测靠谱", count: trustCounts?.probePass },
                { value: "verified", label: "全库验真" },
                { value: "flagged", label: "风险预警" },
                { value: "free", label: "免费体验" },
              ]}
              value={trustTab}
              onChange={handleTrustTabChange}
            />
          </V3Toolbar>

          {activeProbeTab && (probeSubFilterChips.length > 0 || trustKind !== "all") && (
            <div className="border-b border-slate-100 bg-white px-3 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-900">
              <div
                role="group"
                aria-label={activeProbeTab === "probe_risk" ? "问题类型筛选" : "实测项目筛选"}
                className="rp-no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap"
              >
                <button
                  type="button"
                  aria-pressed={trustKind === "all"}
                  onClick={() => handleTrustKindChange("all")}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] transition-colors tnum ${
                    trustKind === "all"
                      ? activeProbeTab === "probe_risk"
                        ? "bg-rose-50 font-semibold text-rose-700 ring-1 ring-rose-200/90 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/80"
                        : "bg-emerald-50 font-semibold text-emerald-700 ring-1 ring-emerald-200/90 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80"
                      : "bg-slate-50/80 font-medium text-slate-600 ring-1 ring-slate-200/70 hover:bg-slate-100 hover:text-slate-900 dark:bg-slate-800/60 dark:text-slate-300 dark:ring-slate-700/80 dark:hover:bg-slate-800"
                  }`}
                >
                  全部
                </button>
                {probeSubFilterChips.map((chip) => {
                  const active = trustKind === chip.value;
                  const activeCls =
                    activeProbeTab === "probe_risk"
                      ? "bg-rose-50 font-semibold text-rose-700 ring-1 ring-rose-200/90 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/80"
                      : chip.value === "image"
                        ? "bg-blue-50 font-semibold text-blue-700 ring-1 ring-blue-200/90 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/80"
                        : "bg-emerald-50 font-semibold text-emerald-700 ring-1 ring-emerald-200/90 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80";
                  return (
                    <button
                      key={chip.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleTrustKindChange(chip.value)}
                      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] transition-colors tnum ${
                        active
                          ? activeCls
                          : "bg-slate-50/80 font-medium text-slate-600 ring-1 ring-slate-200/70 hover:bg-slate-100 hover:text-slate-900 dark:bg-slate-800/60 dark:text-slate-300 dark:ring-slate-700/80 dark:hover:bg-slate-800"
                      }`}
                    >
                      <span>{chip.label}</span>
                      <span className="font-mono text-[10.5px] opacity-75">{chip.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeProbeTab ? (
            <div>
              <div className="hidden border-b border-slate-200 bg-slate-50/50 px-4 py-2.5 text-[11.5px] font-bold text-slate-500 md:grid md:grid-cols-[minmax(220px,260px)_minmax(0,1fr)_auto] md:items-center md:gap-4 dark:border-slate-800 dark:bg-slate-950/30">
                <span>站点</span>
                <span>{activeProbeTab === "probe_risk" ? "测出的问题" : "实测通过项目"}</span>
                <span className="text-right">详情</span>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {isTrustBusy &&
                  Array.from({ length: 5 }).map((_, idx) => (
                    <div
                      key={`probe-skel-${idx}`}
                      className="flex animate-pulse flex-col gap-2.5 px-3.5 py-3.5 motion-reduce:animate-none md:grid md:grid-cols-[minmax(220px,260px)_minmax(0,1fr)_auto] md:items-center md:gap-4 md:px-4"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="h-8 w-8 shrink-0 rounded-full bg-slate-200 dark:bg-slate-800" />
                        <div className="flex-1 space-y-1.5">
                          <div className="h-4 w-32 rounded bg-slate-200 dark:bg-slate-800" />
                          <div className="h-3 w-24 rounded bg-slate-100 dark:bg-slate-800/70" />
                        </div>
                      </div>
                      <div className="space-y-2">
                        <div className="h-3.5 w-44 rounded bg-slate-100 dark:bg-slate-800/70" />
                        <div className="flex flex-wrap gap-1.5">
                          <div className="h-5 w-24 rounded-md bg-slate-200 dark:bg-slate-800" />
                          <div className="h-5 w-20 rounded-md bg-slate-100 dark:bg-slate-800/70" />
                          <div className="h-5 w-20 rounded-md bg-slate-100 dark:bg-slate-800/70" />
                        </div>
                      </div>
                      <div className="ml-auto h-4 w-24 rounded bg-slate-100 dark:bg-slate-800/70" />
                    </div>
                  ))}

                {!isTrustBusy && trustQ.isError && (
                  <div className={isTrustPaginationLimit ? "p-4 md:p-6" : "px-4 py-10 text-center text-xs text-rose-600"}>
                    {isTrustPaginationLimit ? (
                      <SignalsPaginationLimitCard onResetPage={() => setTrustPage(1)} />
                    ) : (
                      <>加载失败：{trustQ.error instanceof Error ? trustQ.error.message : "请稍后重试"}</>
                    )}
                  </div>
                )}

                {!isTrustBusy &&
                  !trustQ.isError &&
                  trustQ.data?.tab === activeProbeTab &&
                  trustQ.data.rows.map((r) => {
                    const siteId = r.siteToken || r.domain;
                    const displayDomain =
                      "domainMasked" in r && typeof r.domainMasked === "string" && r.domainMasked
                        ? r.domainMasked
                        : r.domain;
                    const detailHref = `/s/${encodeURIComponent(r.siteToken || r.domain)}`;
                    const gradeLabel =
                      r.grade && /^[A-Za-z][+-]?$/.test(r.grade.trim()) ? `${r.grade.trim().toUpperCase()}级` : null;
                    const cap = r.capability ?? null;
                    const probedModel = cap?.model?.trim() || cap?.imageModel?.trim() || null;
                    const probedDate = formatProbeMonthDay(cap?.probedAt);
                    const ttftLabel =
                      typeof cap?.ttftMs === "number" && Number.isFinite(cap.ttftMs) && cap.ttftMs > 0
                        ? `首字 ${(cap.ttftMs / 1000).toFixed(1)}s`
                        : null;
                    const tpsLabel =
                      typeof cap?.tps === "number" && Number.isFinite(cap.tps) && cap.tps > 0
                        ? `${Math.round(cap.tps)} tok/s`
                        : null;
                    const pills = buildCapabilityProofPills(cap, activeProbeTab, r.flag_reason, r.status);

                    return (
                      <article
                        key={`probe-${activeProbeTab}-${siteId}`}
                        className="flex min-w-0 flex-col gap-2 px-3.5 py-3 transition-colors hover:bg-slate-50/70 md:grid md:grid-cols-[minmax(220px,260px)_minmax(0,1fr)_auto] md:items-center md:gap-4 md:px-4 md:py-3.5 dark:hover:bg-slate-800/35"
                      >
                        <div className="min-w-0">
                          <StationIdentity
                            compact
                            domain={displayDomain}
                            siteToken={r.siteToken}
                            name={r.name}
                            grade={r.grade}
                            score={r.score}
                            verifLevel={r.verif_level}
                            groupCount={r.group_count}
                            domainSuffix={
                              gradeLabel ? (
                                <span className="shrink-0 font-medium text-slate-500 dark:text-slate-400">
                                  · {gradeLabel}
                                </span>
                              ) : undefined
                            }
                          />
                        </div>

                        <div className="min-w-0 space-y-1.5">
                          {(probedModel || probedDate || ttftLabel || tpsLabel) && (
                            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-slate-500 tnum dark:text-slate-400">
                              {probedModel && (
                                <span
                                  className="max-w-full truncate font-mono font-medium text-slate-700 dark:text-slate-200"
                                  title={probedModel}
                                >
                                  {probedModel}
                                </span>
                              )}
                              {probedModel && probedDate && (
                                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                                  ·
                                </span>
                              )}
                              {probedDate && <span className="shrink-0 font-mono">{probedDate}</span>}
                              {ttftLabel && (
                                <>
                                  {(probedModel || probedDate) && (
                                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                                      ·
                                    </span>
                                  )}
                                  <span className="shrink-0">{ttftLabel}</span>
                                </>
                              )}
                              {tpsLabel && (
                                <>
                                  {(probedModel || probedDate || ttftLabel) && (
                                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                                      ·
                                    </span>
                                  )}
                                  <span className="shrink-0">{tpsLabel}</span>
                                </>
                              )}
                            </div>
                          )}

                          {pills.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {pills.map((pill) => (
                                <span
                                  key={pill.key}
                                  title={pill.title}
                                  className={`inline-flex max-w-full items-center whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] leading-tight tnum ${PROOF_PILL_STYLE[pill.tone]}`}
                                >
                                  {pill.label}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center justify-end pt-0.5 md:pt-0">
                          <Link
                            href={detailHref}
                            className="inline-flex min-h-[32px] items-center whitespace-nowrap text-xs font-semibold text-blue-600 transition-colors hover:text-blue-700 md:min-h-0 dark:text-blue-400 dark:hover:text-blue-300"
                          >
                            查看详情 →
                          </Link>
                        </div>
                      </article>
                    );
                  })}

                {!isTrustBusy && !trustQ.isError && trustQ.data && trustQ.data.rows.length === 0 && (
                  <div className="px-4 py-10 text-center text-xs text-slate-400">
                    <V3EmptyState
                      title={
                        activeProbeTab === "probe_risk"
                          ? "该筛选下暂无问题记录"
                          : "该筛选下暂无实测站点"
                      }
                      action={
                        trustKind !== "all" ? (
                          <button
                            type="button"
                            onClick={() => handleTrustKindChange("all")}
                            className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            查看全部
                          </button>
                        ) : undefined
                      }
                    />
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
          {/* Mobile Trust Station Cards (< md) */}
          <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
            {isTrustBusy &&
              Array.from({ length: 5 }).map((_, idx) => (
                <div key={`m-trust-skel-${idx}`} className="animate-pulse motion-reduce:animate-none space-y-2.5 px-3.5 py-3">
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
                const detailHref = `/s/${encodeURIComponent(r.siteToken || r.domain)}`;
                return (
                  <article key={`m-tr-${siteId}`} className="space-y-2.5 px-3.5 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <StationIdentity compact
                          domain={displayDomain}
                          siteToken={r.siteToken}
                          name={r.name}
                          grade={r.grade}
                          score={r.score}
                          verifLevel={r.verif_level}
                          groupCount={r.group_count}
                        /><SevenGateBar passport={r.passport} />
                      </div>
                      <div className="shrink-0 text-right text-xs">
                        {isFlaggedTabReady && trustTab === "flagged" ? (
                          <span className="inline-flex items-center rounded bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                            {formatFlagReasonZh(r.flag_reason, r.status)}
                          </span>
                        ) : (
                          r.off_pct != null && r.off_pct > 0 ? <OfficialPriceScaleBar fold={r.off_pct / 10} compact /> : "暂无基线"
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
              <div className="px-4 py-10 text-center text-xs text-slate-400"><V3EmptyState title="该分类暂无站点" /></div>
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
                    <tr key={`trust-skel-${idx}`} className="animate-pulse motion-reduce:animate-none">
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
                          <StationIdentity compact
                            domain={displayDomain}
                            siteToken={r.siteToken}
                            name={r.name}
                            grade={r.grade}
                            score={r.score}
                            verifLevel={r.verif_level}
                            groupCount={r.group_count}
                          /><SevenGateBar passport={r.passport} />
                        </td>
                        <td className="px-3 py-3 text-xs">
                          {isFlaggedTabReady && trustTab === "flagged" ? (
                            <span className="inline-flex items-center rounded bg-rose-50 px-2 py-0.5 font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                              {formatFlagReasonZh(r.flag_reason, r.status)}
                            </span>
                          ) : (
                            r.off_pct != null && r.off_pct > 0 ? <OfficialPriceScaleBar fold={r.off_pct / 10} compact /> : "暂无基线"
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
                      <V3EmptyState title="该分类暂无站点" />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
            </>
          )}

          {trustQ.isError && !isTrustPaginationLimit && trustPage > 1 && (
            <button type="button" className="mx-auto mb-4 block text-sm font-semibold text-blue-600" onClick={() => setTrustPage(1)}>
              返回第 1 页
            </button>
          )}
          {!trustQ.isError && trustQ.data && trustQ.data.pagination.totalPages > 1 && (
            <div className="flex flex-wrap gap-2 items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800 tnum">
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
    </V3WorkspaceFrame>
  );
}
