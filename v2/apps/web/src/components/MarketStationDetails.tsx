import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  FlaskConical,
  GitBranch,
  KeyRound,
  Play,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import {
  classifyTimestampFreshness,
  fmtMoney,
  formatRelativeTime,
  parseIsoUtcMs,
  type ChannelTagId,
  type MarketModelTab,
  type MarketRow,
  type StationDossier,
  type VerifReportItem,
} from "@relay/shared";
import {
  fetchMarketRowDetail,
  fetchSiteDetail,
  isMaskedDomain,
  readRowTruth,
  type MarketRowDetailResponse,
} from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import {
  HeartbeatBarChart,
  LatencyBadge,
  OfficialPriceScaleBar,
  SevenDimSparkBars,
} from "./MarketDataVisuals";
import { isRateGuarded } from "./PriceDisplay";
import { SevenGateDetailCard } from "./SevenGateStrip";
import { extractExternalMonitorProof } from "./StabilityMeter";
import {
  CHECKIN_TIP,
  fmtSiteWeekTokens,
  fmtTokenShort,
  formatPayMethods,
  hasDailyCheckin,
  signupBonusFacts,
  SITE_WEEK_TOKENS_TIP,
} from "./StationZeroOpenDossier";

export type MarketDetailFocus = "overview" | "price" | "mirrors" | "passport" | "verif";

interface Props {
  row: MarketRow;
  model: MarketModelTab;
  focus: MarketDetailFocus;
  onTagClick: (tag: ChannelTagId) => void;
  onPreview: () => void;
  onOutbound: () => void;
  playgroundHref: string;
  onClose: () => void;
}

type SiteDetails = Awaited<ReturnType<typeof fetchSiteDetail>>;

const PASS_VERDICT_RE = /^(?:authentic|verified_live|pass)$/i;
const ALERT_VERDICT_RE = /^(?:fake|downgraded|suspect|fail|failed)$/i;

const VERDICTS: Record<string, string> = {
  authentic: "实测通过",
  verified_live: "实时可调用",
  pass: "通过",
  suspect: "存疑",
  downgraded: "疑似降智",
  fake: "疑似套壳",
  fail: "未通过",
  failed: "未通过",
};

function modelKey(value?: string | null): string {
  return (value || "").trim().toLowerCase();
}

function fmtAgeZh(days?: number | null): string | null {
  if (days == null || !Number.isFinite(days) || days < 0) return null;
  if (days < 90) return `${Math.round(days)}天新站`;
  return `${(days / 365).toFixed(1)}年`;
}

function fmtRankZh(rank?: number | null): string | null {
  if (rank == null || !Number.isFinite(rank) || rank <= 0) return null;
  return rank >= 10_000
    ? `Top ${(rank / 10_000).toFixed(rank < 1_000_000 ? 1 : 0)}万`
    : `Top ${Math.round(rank)}`;
}

function fmtPriceCompact(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (v === 0) return "¥0";
  const abs = Math.abs(v);
  const digits = abs >= 10 ? 2 : abs >= 0.1 ? 3 : 4;
  return `¥${Number(v.toFixed(digits))}`;
}

function fmtUtcShort(iso?: string | null): string | null {
  const ts = parseIsoUtcMs(iso);
  if (ts == null) return null;
  const d = new Date(ts);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCFullYear()}-${mm}-${dd} ${hh}:${mi} UTC`;
}

function describeTimestamp(iso?: string | null, ttlHours = 48) {
  const f = classifyTimestampFreshness(iso, {
    staleAfterHours: Math.min(24, ttlHours),
    expiredAfterHours: ttlHours,
  });
  const rel = formatRelativeTime(iso);
  const abs = fmtUtcShort(iso);
  const isCurrentValid = f.state === "fresh" || f.state === "stale";
  if (f.state === "future") return { state: f.state, label: "时间异常", isCurrentValid: false, abs };
  if (f.state === "missing") return { state: f.state, label: "时间未知", isCurrentValid: false, abs };
  if (f.state === "expired") return { state: f.state, label: rel ? `${rel}·历史` : "超过48h", isCurrentValid: false, abs };
  return { state: f.state, label: rel || "近期", isCurrentValid, abs };
}

function stationReports(row: MarketRow, details?: SiteDetails): VerifReportItem[] {
  const reports = new Map<string, VerifReportItem>();
  const add = (report: VerifReportItem) => {
    const key = [
      report.sourceName || "",
      report.modelSlug || "",
      report.groupName || "",
      report.verdict,
      report.verifiedAt || "",
    ].join("|");
    if (!reports.has(key)) reports.set(key, report);
  };
  for (const report of row.verifReports ?? []) add(report);
  for (const report of details?.verifications ?? []) add({ ...report, sourceUrl: report.proofUrl ?? null });
  if (details?.latestVerification) {
    add({ ...details.latestVerification, sourceUrl: details.latestVerification.proofUrl ?? null });
  }
  return Array.from(reports.values());
}

function fmtCompactCount(n: number | null | undefined): string | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(n >= 1_000_000 ? 0 : 1)}万`;
  return String(Math.round(n));
}

function fmtCompactMs(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return null;
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function supportShort(grade?: StationDossier["supportGrade"]): { label: string; cls: string } {
  switch (grade) {
    case "FULL":
      return { label: "有客服群/工单", cls: "text-emerald-700 dark:text-emerald-300" };
    case "BASIC":
      return { label: "有基础售后", cls: "text-blue-700 dark:text-blue-300" };
    case "DOCS_ONLY":
      return { label: "仅文档/公告", cls: "text-slate-500 dark:text-slate-400" };
    case "NONE":
      return { label: "无公开客服", cls: "text-rose-600 dark:text-rose-400" };
    default:
      return { label: "售后待核", cls: "text-slate-400 dark:text-slate-500" };
  }
}

const LOGIN_METHOD_ZH: Record<string, string> = {
  github: "GitHub 登录",
  linuxdo: "LinuxDo 登录",
  "linux.do": "LinuxDo 登录",
  wechat: "微信登录",
  wx: "微信登录",
  "微信": "微信登录",
  "微信登录": "微信登录",
  telegram: "Telegram",
  tg: "Telegram",
  oidc: "第三方 SSO",
  sso: "第三方 SSO",
  oauth: "第三方 SSO",
  email: "邮箱注册",
  "邮箱": "邮箱注册",
  "邮箱注册": "邮箱注册",
  google: "Google 登录",
  discord: "Discord 登录",
  passkey: "通行密钥",
};

function translateLoginMethods(rawList: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(rawList)) return [];
  const out: string[] = [];
  for (const item of rawList) {
    const raw = String(item || "").trim();
    if (!raw) continue;
    const label = LOGIN_METHOD_ZH[raw.toLowerCase()] || LOGIN_METHOD_ZH[raw] || raw;
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

const INTEL_REDLINE_SHORT: Record<string, { label: string; title: string }> = {
  ban_jailbreak: { label: "禁破甲", title: "站方明示红线：禁破甲/越狱（违规封号）" },
  ban_reverse: { label: "禁逆向", title: "站方明示红线：禁逆向/蒸馏" },
  ban_shared_key: { label: "禁共享", title: "站方明示红线：禁多人共享/转卖" },
  geo_restricted: { label: "限大陆直连", title: "站方明示限制大陆直连" },
  quota_expiry: { label: "有有效期", title: "站方明示额度/卡密有有效期" },
  no_refund: { label: "不退款", title: "站方明示充值/封号不退款" },
  long_context_surcharge: { label: "长文阶梯加价", title: "站方明示长上下文阶梯加价" },
};

function ReportRowCompact({ item }: { item: VerifReportItem }) {
  const verdict = modelKey(item.verdict);
  const isAlert = ALERT_VERDICT_RE.test(verdict);
  const isPass = PASS_VERDICT_RE.test(verdict);
  const ttlHours = item.ttlHours && item.ttlHours > 0 ? item.ttlHours : 48;
  const timeInfo = describeTimestamp(item.verifiedAt, ttlHours);
  const isCurrentPass = isPass && timeInfo.isCurrentValid;
  const knownModel = item.modelSlug && modelKey(item.modelSlug) !== "unknown";

  const pillCls = isAlert
    ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-300"
    : isCurrentPass
      ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300"
      : "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300";

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-3 py-2 text-[11.5px] dark:border-slate-800 dark:bg-slate-900/70">
      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
        <span className="font-semibold text-slate-800 dark:text-slate-100">{item.sourceName || "实测来源"}</span>
        <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-[0.5px] text-[10px] font-semibold ${pillCls}`}>
          {isAlert ? <ShieldAlert className="h-2.5 w-2.5" /> : isCurrentPass ? <CheckCircle2 className="h-2.5 w-2.5" /> : <Clock className="h-2.5 w-2.5" />}
          {isPass && !timeInfo.isCurrentValid ? `${VERDICTS[verdict] || item.verdict}(历史)` : VERDICTS[verdict] || item.verdict}
        </span>
        <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
          {knownModel ? item.modelSlug : "站级"}
          {item.groupName ? ` · ${item.groupName}` : ""}
        </span>
        <span className="text-[10.5px] text-slate-400 tnum">{timeInfo.label}</span>
        {item.ttftMs != null && item.ttftMs > 0 && (
          <span className="inline-flex items-center gap-0.5 rounded bg-blue-50 px-1.5 py-px font-mono text-[10px] text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
            <Zap className="h-2.5 w-2.5" />
            {item.ttftMs}ms{item.tps ? `·${Math.round(item.tps)}t/s` : ""}
          </span>
        )}
        {item.iqPassed != null && item.iqTotal != null && item.iqTotal > 0 && (
          <span className="rounded bg-slate-100 px-1.5 py-px text-[10px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            题 {item.iqPassed}/{item.iqTotal}
          </span>
        )}
      </div>
      {item.sourceUrl?.startsWith("https://") && (
        <a
          href={item.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center gap-0.5 text-[10.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
        >
          报告 <ExternalLink className="h-2.5 w-2.5" />
        </a>
      )}
    </li>
  );
}

export function MarketStationDetails({
  row,
  model,
  focus,
  onPreview,
  onOutbound,
  playgroundHref,
  onClose,
}: Props) {
  const { authToken, unfilteredMode } = useAppStore();
  const siteId = row.siteToken || row.domain;
  const canQuery = Boolean(row.siteToken || !isMaskedDomain(row.domain));
  const modelSlug = row.quote.modelSlug || model.slug;
  const rawModelName = row.quote.rawModelName || modelSlug;
  const truth = readRowTruth(row);

  const [selectedQuoteKey, setSelectedQuoteKey] = useState<string | null>(null);
  const [copiedModel, setCopiedModel] = useState(false);
  const [noticeExpanded, setNoticeExpanded] = useState(false);
  // Complex technical panels are strictly hidden by default unless user explicitly clicked a deep-dive trigger
  const [moreOpen, setMoreOpen] = useState(focus === "passport" || focus === "verif" || focus === "mirrors");

  useEffect(() => {
    setSelectedQuoteKey(null);
    setNoticeExpanded(false);
  }, [siteId, modelSlug, row.quote.groupName]);

  useEffect(() => {
    if (focus === "passport" || focus === "verif" || focus === "mirrors") {
      setMoreOpen(true);
    }
  }, [focus]);

  const rowDetailQuery = useQuery<MarketRowDetailResponse>({
    queryKey: ["market-row-detail", siteId, modelSlug],
    queryFn: () => fetchMarketRowDetail(siteId, modelSlug),
    enabled: canQuery,
    staleTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const siteDetailQuery = useQuery<SiteDetails>({
    queryKey: ["site-detail", siteId, Boolean(authToken), unfilteredMode],
    queryFn: async () => (await fetchSiteDetail(siteId)) as SiteDetails,
    enabled: canQuery && moreOpen,
    staleTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const rowDetail = rowDetailQuery.data;
  const details = siteDetailQuery.data?.ok ? siteDetailQuery.data : undefined;
  const dossier: StationDossier | undefined = row.dossier ?? details?.station?.dossier ?? undefined;
  const verifiedModels = dossier?.keyVerifiedModels;
  const loginGroupsCount = dossier?.postLoginGroupsCount ?? 0;
  const supportedClients = [
    verifiedModels?.protocols.includes("anthropic") && "Claude 原生",
    verifiedModels?.protocols.includes("openai-response") && "Codex Responses",
    verifiedModels?.protocols.includes("gemini") && "Gemini 原生",
  ].filter(Boolean).join(" / ");
  const passport = row.passport ?? details?.passport;
  const guarded = isRateGuarded(passport);
  const rateGate = passport?.gates?.find((g) => g.key === "rate");
  const rateExpired = Boolean(truth.rateExpired || rateGate?.expired);
  const rateLabels = { "L-A": "已核实", "L-B": "已核实", "L-C": "站方自报", "L-D": "汇率待核" };

  const quotes = useMemo(() => {
    if (rowDetail?.quotes && rowDetail.quotes.length > 0) return rowDetail.quotes;
    return [
      {
        groupName: row.quote.groupName || "default",
        groupRatio: row.quote.groupRatio ?? 1,
        lane: row.quote.lane || "standard",
        kind: row.quote.kind || "token",
        inputCny: row.quote.inputCny ?? null,
        outputCny: row.quote.outputCny ?? null,
        cacheCny: row.quote.cacheCny ?? null,
        callCny: row.quote.callCny ?? null,
        monthlyCny: row.quote.monthlyCny ?? null,
        savingsPct: row.quote.savingsPct ?? null,
        isFree:
          row.quote.inputCny === 0 && (row.quote.outputCny == null || row.quote.outputCny === 0),
        isAnomaly: false,
        channelTags: row.channelTags ?? [],
      },
    ];
  }, [rowDetail?.quotes, row.quote, row.channelTags]);

  const selectedQuote = useMemo(() => {
    if (quotes.length === 0) return null;
    if (selectedQuoteKey) {
      const hit = quotes.find((q) => `${q.groupName}::${q.lane}::${q.kind}` === selectedQuoteKey);
      if (hit) return hit;
    }
    if (row.quote.groupName) {
      const byRowGroup = quotes.find((q) => q.groupName === row.quote.groupName);
      if (byRowGroup) return byRowGroup;
    }
    return quotes.find((q) => q.lane === "standard" && !q.isAnomaly) ?? quotes[0]!;
  }, [quotes, selectedQuoteKey, row.quote.groupName]);

  const groupDescMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of dossier?.groupSummary ?? []) {
      if (g.desc) map.set(g.group.toLowerCase(), g.desc);
    }
    for (const g of row.modelGroups ?? []) {
      if (g.desc) map.set(g.group.toLowerCase(), g.desc);
    }
    for (const g of rowDetail?.groups ?? []) {
      if (g.desc) map.set(g.name.toLowerCase(), g.desc);
    }
    return map;
  }, [dossier?.groupSummary, row.modelGroups, rowDetail?.groups]);

  const activeGroupName = selectedQuote?.groupName || row.quote.groupName || "default";
  const activeGroupDesc = groupDescMap.get(activeGroupName.toLowerCase());
  const isPerCall =
    selectedQuote != null &&
    (selectedQuote.kind === "call" || (selectedQuote.callCny != null && selectedQuote.inputCny == null));
  const isFree = Boolean(selectedQuote?.isFree || row.quote.priceZone === "free");

  const official = rowDetail?.official ?? {
    inCny: model.officialInCny ?? null,
    outCny: model.officialOutCny ?? null,
    cacheCny: model.officialCacheCny ?? null,
  };

  // Match the table row's officialDiscountFold when on the default row group; recompute only when user switches groups
  const activeFold = useMemo(() => {
    if (guarded || isFree || isPerCall) return null;
    const isRowDefaultGroup =
      !selectedQuoteKey ||
      (selectedQuote?.groupName || "").toLowerCase() === (row.quote.groupName || "").toLowerCase();
    if (isRowDefaultGroup && truth.officialDiscountFold != null && Number.isFinite(truth.officialDiscountFold)) {
      return truth.officialDiscountFold;
    }
    if (
      selectedQuote?.inputCny != null &&
      official.inCny != null &&
      official.inCny > 0 &&
      selectedQuote.inputCny > 0
    ) {
      return Number(((selectedQuote.inputCny / official.inCny) * 10).toFixed(2));
    }
    return truth.officialDiscountFold ?? null;
  }, [guarded, isFree, isPerCall, selectedQuoteKey, selectedQuote?.groupName, row.quote.groupName, selectedQuote?.inputCny, official.inCny, truth.officialDiscountFold]);

  // Smart tags (max 3 crisp standard chips, just like reference screenshot)
  const smartTags = useMemo(() => {
    const tags: Array<{ label: string; cls: string }> = [];
    const obsFresh = classifyTimestampFreshness(row.quote.fetchedAt, {
      staleAfterHours: 12,
      expiredAfterHours: 48,
    });
    const freshGreen = obsFresh.state === "fresh" && (truth.uptimeSamples ?? 1) > 0;
    if (row.isFlagged || row.verifLevel === "L2!") {
      tags.push({
        label: "风控预警",
        cls: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/70",
      });
    } else if (freshGreen && row.uptime30d != null && row.uptime30d >= 98) {
      tags.push({
        label: "稳定",
        cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70",
      });
    }
    if (isFree) {
      tags.push({
        label: "0元免费",
        cls: "bg-teal-50 text-teal-700 ring-1 ring-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/70",
      });
    } else if (activeFold != null && activeFold <= 5 && !guarded) {
      tags.push({
        label: "低价",
        cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/70",
      });
    }
    if (!guarded && !rateExpired && (passport?.rateGrade === "L-A" || passport?.rateGrade === "L-B")) {
      tags.push({
        label: "已核汇率",
        cls: "bg-emerald-50/80 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-800/60",
      });
    } else if (guarded) {
      tags.push({
        label: "汇率待核",
        cls: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70",
      });
    }
    if (row.hasFree && !isFree && tags.length < 3) {
      tags.push({
        label: "可免费试",
        cls: "bg-slate-100 text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
      });
    }
    return tags.slice(0, 3);
  }, [row, truth.uptimeSamples, isFree, activeFold, guarded, rateExpired, passport?.rateGrade]);

  const effectiveTopup = rowDetail?.station?.topupPrice ?? row.topupPrice;
  const minTopup = dossier?.minTopupCny ?? row.minTopupCny;
  const minTopupDisp =
    minTopup != null && Number.isFinite(minTopup)
      ? Number.isInteger(minTopup)
        ? String(minTopup)
        : String(Number(minTopup.toFixed(2)))
      : null;
  const payFull = formatPayMethods(dossier?.payMethods ?? passport?.payMethods, 5, " · ");
  const { observed: observedBonus, declared: declaredBonus } = signupBonusFacts(dossier?.signupBonus);
  const checkin = hasDailyCheckin(dossier);
  const canFreeTrial = Boolean(isFree || row.hasFree || row.trialBadge === "free_trial");
  const rateStatusBadge = guarded || passport?.rateGrade === "L-D"
    ? {
        label: "汇率待核",
        cls: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70",
      }
    : rateExpired
      ? {
          label: "核验已过期",
          cls: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70",
        }
      : passport?.rateGrade
        ? {
            label: rateLabels[passport.rateGrade],
            cls:
              passport.rateGrade === "L-A" || passport.rateGrade === "L-B"
                ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/70"
                : "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
          }
        : null;
  const telemetry = row.publicTelemetry;
  const requests = fmtCompactCount(telemetry?.perf24hReqs);
  const successRate = telemetry?.perf24hSr;
  const weekTokInfo = fmtSiteWeekTokens(telemetry?.weekTokens);
  const users = fmtTokenShort(telemetry?.totalUsers);
  const telemetryBits: Array<{ text: string; muted?: boolean }> = [
    ...(successRate != null && successRate > 0 && successRate <= 100 && telemetry?.perf24hReqs !== 0
      ? [{ text: `24h成功率 ${successRate}%` }]
      : []),
    ...(requests ? [{ text: `24h调用 ${requests}次` }] : []),
    ...(weekTokInfo
      ? [
          {
            text: weekTokInfo.outlier ? "站方自报周量异常（未采信）" : `站称周用 ${weekTokInfo.text} Token`,
            muted: weekTokInfo.outlier,
          },
        ]
      : []),
    ...(users ? [{ text: `${users}用户` }] : []),
  ];
  const sup = supportShort(dossier?.supportGrade ?? passport?.supportGrade);
  const ageTxt = fmtAgeZh(row.domainAgeDays);
  const rankTxt = fmtRankZh(row.trafficRank);

  const targetKeys = useMemo(
    () => new Set([modelSlug, model.canonical].map(modelKey).filter((k) => k && k !== "unknown")),
    [modelSlug, model.canonical],
  );
  const allReports = useMemo(() => stationReports(row, details), [row, details]);
  const extMonitorProof = useMemo(() => extractExternalMonitorProof(allReports), [allReports]);
  const matchingReports = useMemo(
    () => allReports.filter((r) => targetKeys.has(modelKey(r.modelSlug))),
    [allReports, targetKeys],
  );
  const mirrors = rowDetail?.mirrors ?? [];

  const detailHref = useMemo(() => {
    const params = new URLSearchParams({ model: modelSlug });
    if (activeGroupName) params.set("group", activeGroupName);
    return `/s/${encodeURIComponent(siteId)}?${params}`;
  }, [siteId, modelSlug, activeGroupName]);

  const handleCopyModel = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(rawModelName)
        .then(() => {
          setCopiedModel(true);
          window.setTimeout(() => setCopiedModel(false), 1500);
        })
        .catch(() => {
          // Clipboard permission denied; never claim success
        });
    }
  };

  const openWindowForKey = () => {
    const isDefaultRowGroup =
      !selectedQuoteKey ||
      activeGroupName.trim().toLowerCase() === (row.quote.groupName || "").trim().toLowerCase();
    if (isDefaultRowGroup) {
      onPreview();
      return;
    }
    const protocols = row.quote.protocols ?? [];
    const anthropic = protocols.includes("anthropic")
      ? !protocols.includes("openai") || modelSlug.toLowerCase().includes("claude")
      : !protocols.length && modelSlug.toLowerCase().includes("claude") && Boolean(row.hasAnthropic);
    const billingMode: "token" | "call" | "free" = isFree
      ? "free"
      : isPerCall
        ? "call"
        : "token";
    appStore.openMiniBrowser(siteId, row.name, row.siteToken, false, {
      modelSlug,
      displayName: model.displayName || modelSlug,
      rawModel: rawModelName || undefined,
      groupName: activeGroupName || undefined,
      groupRatio: selectedQuote?.groupRatio ?? row.quote.groupRatio ?? null,
      protocol: anthropic ? "anthropic" : "openai",
      billingMode,
      inputCny: selectedQuote?.inputCny ?? row.quote.inputCny ?? null,
      outputCny: selectedQuote?.outputCny ?? row.quote.outputCny ?? null,
      cacheCny: selectedQuote?.cacheCny ?? row.quote.cacheCny ?? null,
      callCny: selectedQuote?.callCny ?? row.quote.callCny ?? null,
      monthlyCny: selectedQuote?.monthlyCny ?? row.quote.monthlyCny ?? null,
      savingsPct: selectedQuote?.savingsPct ?? row.quote.savingsPct ?? null,
      topupPrice: effectiveTopup ?? null,
      minTopupCny: minTopup ?? null,
      rateEvidence: row.rateEvidence ?? null,
      probedTtftMs: truth.hasModelProbedTtft ? (truth.modelProbedTtftMs ?? null) : null,
      probedTps: truth.hasModelProbedTtft ? (truth.modelProbedTps ?? null) : null,
    });
  };

  const rawLoginMethods = details?.dossierExtra?.loginMethods?.length
    ? details.dossierExtra.loginMethods
    : (dossier?.oauthProviders ?? []);
  const loginMethodLabels = translateLoginMethods(rawLoginMethods);
  const noticeText = (details?.dossierExtra?.fullNotice || dossier?.noticeExcerpt || "").trim();
  const isNoticeLong = noticeText.length > 90;
  const hasDossierStrip = Boolean(
    noticeText || loginMethodLabels.length > 0 || dossier?.registrationEnabled === false,
  );

  const intelSig = row.intelSignals ?? null;
  const extraDossier = details?.dossierExtra ?? null;

  const peakSummary = useMemo(() => {
    const tod = extraDossier?.timeOfDay ?? null;
    const peakSamples = intelSig?.peakSamples ?? tod?.peakSamples ?? 0;
    const peakRate = intelSig?.peakRate ?? tod?.peakRate ?? null;
    if (
      peakRate == null ||
      !Number.isFinite(peakRate) ||
      (peakSamples < 3 && (tod?.peakRate == null || (tod.peakSamples != null && tod.peakSamples < 3)))
    ) {
      return null;
    }
    const fmtPct = (v: number) => (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(1))));
    const peakMs =
      tod?.peakMedianMs != null && Number.isFinite(tod.peakMedianMs) && tod.peakMedianMs > 0
        ? Math.round(tod.peakMedianMs)
        : null;
    const dayRate =
      tod?.dayRate != null && Number.isFinite(tod.dayRate) && (tod.daySamples ?? 0) >= 3
        ? tod.dayRate
        : null;
    const offpeakRate =
      tod?.offpeakRate != null && Number.isFinite(tod.offpeakRate) && (tod.offpeakSamples ?? 0) >= 3
        ? tod.offpeakRate
        : null;
    const peakDropPct =
      intelSig?.peakDropPct ??
      (offpeakRate != null ? offpeakRate - peakRate : null);
    const hasDrop = peakDropPct != null && Number.isFinite(peakDropPct) && peakDropPct >= 10;
    const isWeak = hasDrop || peakRate < 90;
    const isStrong = !isWeak && peakRate >= 98;

    const compareBits: string[] = [];
    if (dayRate != null) compareBits.push(`白天 ${fmtPct(dayRate)}%`);
    if (offpeakRate != null) compareBits.push(`凌晨 ${fmtPct(offpeakRate)}%`);
    let compareText = compareBits.join(" / ");
    if (!compareText) {
      if (hasDrop) {
        compareText = `较凌晨掉稳 ${Number(peakDropPct!.toFixed(1))}%`;
      } else if (peakDropPct != null && Number.isFinite(peakDropPct) && peakDropPct >= 2) {
        compareText = `较凌晨略降 ${Number(peakDropPct.toFixed(1))}%`;
      } else {
        compareText = "与白天/凌晨持平";
      }
    }

    const rateText = `${fmtPct(peakRate)}%`;
    return {
      primary: `晚20-24点 ${rateText}${peakMs ? ` · ${peakMs}ms` : ""}`,
      compareText,
      samples: peakSamples >= 3 ? peakSamples : null,
      isWeak,
      isStrong,
      title: `北京时间 20:00–24:00 实测可达率 ${rateText}${peakMs ? `，中位响应 ${peakMs}ms` : ""}${peakSamples >= 3 ? `（${peakSamples} 次采样）` : ""}；${compareText}`,
    };
  }, [intelSig, extraDossier]);

  const intelQuickPills = useMemo(() => {
    const pills: Array<{ key: string; label: string; title?: string; cls: string }> = [];
    const cap = intelSig?.capability ?? extraDossier?.capability ?? null;
    if (cap) {
      const emeraldPill =
        "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300";
      const rosePill =
        "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/55 dark:text-rose-300";
      const amberPill =
        "border-amber-200/85 bg-amber-50/85 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300";
      const bluePill =
        "border-blue-200/85 bg-blue-50/80 text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/50 dark:text-blue-300";

      const ratioTxt =
        cap.billingRatio != null && Number.isFinite(cap.billingRatio) && cap.billingRatio > 0
          ? Number(cap.billingRatio.toFixed(1)).toString()
          : "";
      // Fail pills first
      if (cap.errorStillCharged === true) {
        pills.push({
          key: "cap-error-charge",
          label: "⚠ 失败也扣钱",
          title: "实测请求失败时账户余额仍被扣减",
          cls: rosePill,
        });
      }
      if (cap.billingConsistent === false) {
        pills.push({
          key: "cap-billing",
          label: ratioTxt ? `⚠ 多扣 ${ratioTxt} 倍` : "⚠ 多扣钱",
          title: ratioTxt ? `实测扣费约为公开标价的 ${ratioTxt} 倍` : "实测扣费高于公开标价",
          cls: rosePill,
        });
      }
      if (cap.modelMatch === false) {
        pills.push({
          key: "cap-model",
          label: "⚠ 疑似换模型",
          title: "实测返回模型与标称不一致",
          cls: rosePill,
        });
      }
      if (cap.toolCallOk === false) {
        pills.push({
          key: "cap-tool",
          label: "⚠ 调工具失败",
          title: cap.model ? `实测模型 ${cap.model} 工具调用失败` : "实测工具调用未正常返回",
          cls: rosePill,
        });
      }
      if (cap.rateLimited429 === true) {
        pills.push({
          key: "cap-concurrency",
          label: "⚠ 并发易限流",
          title: "实测同时发起多路请求时触发限流",
          cls: rosePill,
        });
      }
      if (cap.context16kOk === false) {
        pills.push({
          key: "cap-ctx16k",
          label: "⚠ 长文会截断",
          title: "实测长对话内容发生截断或异常",
          cls: rosePill,
        });
      }

      // Pass pills
      if (cap.billingConsistent === true) {
        pills.push({
          key: "cap-billing",
          label: "扣费准确 ✓",
          title: "实测扣费与公开标价一致",
          cls: emeraldPill,
        });
      }
      if (cap.modelMatch === true) {
        pills.push({
          key: "cap-model",
          label: "模型对版 ✓",
          title: "实测返回模型与标称一致",
          cls: emeraldPill,
        });
      }
      if (cap.toolCallOk === true) {
        pills.push({
          key: "cap-tool",
          label: "工具可用 ✓",
          title: cap.model ? `实测模型：${cap.model}` : "实测工具调用正常",
          cls: emeraldPill,
        });
      }
      if (cap.promptCacheHit === true) {
        pills.push({
          key: "cap-cache",
          label: "有缓存 ✓",
          title: "实测重复对话可命中缓存省钱",
          cls: emeraldPill,
        });
      }
      if (cap.concurrencyOk === true && cap.rateLimited429 !== true) {
        pills.push({
          key: "cap-concurrency",
          label: "并发稳 ✓",
          title: "实测多路并发稳定通过",
          cls: emeraldPill,
        });
      }
      if (cap.context16kOk === true) {
        pills.push({
          key: "cap-ctx16k",
          label: "长文可用 ✓",
          title: "实测长对话内容完整通过",
          cls: emeraldPill,
        });
      }
      if (cap.thinkingOk === true) {
        pills.push({
          key: "cap-thinking",
          label: "支持思考 ✓",
          title: "实测支持深度思考输出",
          cls: bluePill,
        });
      }
      const imgPx = (cap.imageActualPx || "").trim();
      if (imgPx) {
        const imgPxDisp = imgPx.replace(/\s*x\s*/gi, "×");
        const imgModel = (cap.imageModel || "").trim();
        const imgSec =
          cap.imageLatencyMs != null && Number.isFinite(cap.imageLatencyMs) && cap.imageLatencyMs > 0
            ? (cap.imageLatencyMs / 1000).toFixed(1)
            : "";
        pills.push({
          key: "cap-image",
          label: `出图 ${imgPxDisp}${imgSec ? ` · ${imgSec}秒` : ""}`,
          title: [
            imgModel ? `实测生图模型：${imgModel}` : "",
            `输出尺寸：${imgPxDisp}`,
            imgSec ? `耗时 ${imgSec}秒` : "",
          ]
            .filter(Boolean)
            .join(" · "),
          cls: bluePill,
        });
      }
      if (cap.promptCacheHit === false) {
        pills.push({
          key: "cap-cache",
          label: "无缓存",
          title: "实测重复对话未触发缓存省钱",
          cls: amberPill,
        });
      }
    }

    const hikes90d = intelSig?.priceHikes90d ?? extraDossier?.timeOfDay?.priceHikes90d ?? 0;
    if (Number.isFinite(hikes90d) && hikes90d > 0) {
      pills.push({
        key: "hikes-90d",
        label: `90天涨价 ${hikes90d} 次`,
        title: `近 90 天公开报价监测到上调 ${hikes90d} 次`,
        cls: "border-amber-200/90 bg-amber-50/85 text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300",
      });
    }

    const rawRedlines = intelSig?.redlines?.length
      ? intelSig.redlines
      : (extraDossier?.policy?.redlines ?? []);
    const seenRedlines = new Set<string>();
    for (const raw of rawRedlines) {
      const k = raw.trim().toLowerCase();
      if (!k || seenRedlines.has(k)) continue;
      const meta = INTEL_REDLINE_SHORT[k];
      if (!meta) continue;
      seenRedlines.add(k);
      pills.push({
        key: `redline-${k}`,
        label: meta.label,
        title: meta.title,
        cls: "border-amber-200/90 bg-amber-50/85 text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300",
      });
    }

    const clusterSize = intelSig?.clusterSize ?? extraDossier?.ownerCluster?.size ?? null;
    if (clusterSize != null && Number.isFinite(clusterSize) && clusterSize >= 2) {
      const n = Math.round(clusterSize);
      pills.push({
        key: "owner-cluster",
        label: `同源关联 ${n} 站`,
        title: `检测到同源关联共 ${n} 个域名，可在站点档案查看同主图谱`,
        cls: "border-slate-200/85 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200",
      });
    }

    return pills;
  }, [intelSig, extraDossier]);

  const startKeyTest = () =>
    appStore.openKeyTester(
      siteId,
      row.name,
      isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
      {
        model: modelSlug,
        rawModel: rawModelName || undefined,
        group: activeGroupName || undefined,
        protocol: modelSlug.toLowerCase().includes("claude") && row.hasAnthropic ? "anthropic" : "openai",
      },
    );

  const obsFreshStrict = classifyTimestampFreshness(row.quote.fetchedAt, {
    staleAfterHours: 12,
    expiredAfterHours: 48,
  });
  const obsFresh = describeTimestamp(row.quote.fetchedAt, 48);
  const obsMuted = obsFreshStrict.state !== "fresh" || (truth.uptimeSamples ?? 1) === 0;
  const moreCount = (passport?.gates?.length ? 1 : 0) + allReports.length + (mirrors.length > 1 ? 1 : 0);

  return (
    <div
      className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-3.5 text-[12px] shadow-2xs dark:border-slate-800 dark:bg-slate-950/60"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top Bar: Concise channel summary + Smart Tags + Close (matches reference rhythm) */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="shrink-0 text-[11.5px] font-medium text-slate-400 dark:text-slate-500">
            渠道说明
          </span>
          <span className="truncate font-semibold text-slate-900 dark:text-white">
            {activeGroupDesc || `${row.name || row.domain} · ${activeGroupName}`}
          </span>
          {selectedQuote?.groupRatio != null && Number.isFinite(selectedQuote.groupRatio) && (
            <span className="rounded bg-slate-200/70 px-1.5 py-px font-mono text-[10.5px] font-medium text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
              ×{Number(selectedQuote.groupRatio.toFixed(2))}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {smartTags.length > 0 && (
            <div className="flex items-center gap-1.5">
              {smartTags.map((t) => (
                <span
                  key={t.label}
                  className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ${t.cls}`}
                >
                  {t.label}
                </span>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="收起详情"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Main 2-Column Compact Body (Left: Station Profile + Stability Proof | Right: Price Table + 4-Row Billing Facts) */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Left Column (5/12) */}
        <div className="flex min-w-0 flex-col gap-2.5 lg:col-span-5">
          {/* Station Profile */}
          <div className="min-w-0 rounded-xl border border-slate-200/85 bg-white p-3 dark:border-slate-800 dark:bg-slate-900/90">
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 dark:text-slate-500">
              <span className="inline-flex items-center gap-1 font-medium">
                <Building2 className="h-3.5 w-3.5 text-slate-400" />
                站点概览
              </span>
              <Link
                href={detailHref}
                className="inline-flex items-center gap-0.5 font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                全息档案 <ArrowUpRight className="h-3 w-3" />
              </Link>
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
              <span className="truncate font-semibold text-[13px] text-slate-900 dark:text-white">
                {row.name || row.domain}
              </span>
              <span className={`text-[11px] font-medium ${sup.cls}`}>{sup.label}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 tnum dark:text-slate-400">
              {ageTxt && <span>{ageTxt}</span>}
              {rankTxt && <span>· {rankTxt}</span>}
              {verifiedModels && verifiedModels.count > 0 ? (
                <>
                  <span
                    className={verifiedModels.count < row.modelCount * 0.5 ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-300"}
                    title={["默认 Key 的模型目录，非逐款调用测试", fmtUtcShort(verifiedModels.probedAt)].filter(Boolean).join(" · ")}
                  >
                    实测可调 {verifiedModels.count} 款
                    {row.modelCount > 0 && row.modelCount !== verifiedModels.count && `（公开 ${row.modelCount} 款）`}
                  </span>
                  {supportedClients && <span>· 支持 {supportedClients}</span>}
                </>
              ) : row.modelCount > 0 && <span>· 公开 {row.modelCount} 款模型</span>}
              {dossier?.infra && (dossier.infra.country || dossier.infra.cdn) && (
                <span className="text-slate-400 dark:text-slate-500">
                  · {[dossier.infra.country, dossier.infra.cdn === "Cloudflare" ? "CF" : dossier.infra.cdn].filter(Boolean).join("/")}
                </span>
              )}
            </div>
          </div>

          {/* Rich Stability Proof & 7-Dim Capability */}
          <div className="min-w-0 space-y-2 rounded-xl border border-slate-200/85 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/90">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-400 dark:text-slate-500">
                  <span>稳定性支撑 · 30天巡检</span>
                  {truth.uptimeSamples != null && truth.uptimeSamples > 0 && (
                    <span className="rounded bg-slate-100 px-1 py-px font-medium text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                      {truth.uptimeSamples}次样本
                    </span>
                  )}
                  {passport?.hasStatusPage && (
                    <span className="rounded bg-blue-50 px-1 py-px font-medium text-blue-700 tnum dark:bg-blue-950/60 dark:text-blue-300">
                      {dossier?.statusPageMeta?.uptime24h != null
                        ? `状态页 24h ${dossier.statusPageMeta.uptime24h}%`
                        : "公开状态页"}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 tnum">
                  <HeartbeatBarChart hbStrip={row.hbStrip} muted={obsMuted} size="md" />
                  <span
                    className={`text-[13px] font-bold ${
                      row.uptime30d != null && row.uptime30d < 80
                        ? "text-rose-600 dark:text-rose-400"
                        : obsMuted
                          ? "text-slate-700 dark:text-slate-200"
                          : "text-slate-900 dark:text-white"
                    }`}
                  >
                    {row.uptime30d != null ? `${Number.isInteger(row.uptime30d) ? row.uptime30d : row.uptime30d.toFixed(1)}%` : "待采样"}
                  </span>
                  <LatencyBadge
                    medianMs={row.medianMs}
                    ttftMs={truth.hasModelProbedTtft ? truth.modelProbedTtftMs : null}
                    tps={truth.hasModelProbedTtft ? truth.modelProbedTps : null}
                    muted={obsMuted}
                  />
                  {fmtCompactMs(row.p90Ms) && (
                    <span
                      className="rounded bg-slate-100 px-1.5 py-px text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                      title="P90 慢请求响应耗时（用于观察延迟稳定性）"
                    >
                      P90 {fmtCompactMs(row.p90Ms)}
                    </span>
                  )}
                </div>
              </div>

              {row.dims && row.dims.length > 0 && (
                <div className="border-l border-slate-100 pl-2.5 dark:border-slate-800">
                  <SevenDimSparkBars dims={row.dims} />
                </div>
              )}
            </div>

            {peakSummary && (
              <div
                className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 border-t border-slate-100 pt-2 text-[11px] tnum dark:border-slate-800/80"
                title={peakSummary.title}
              >
                <span
                  className={`font-semibold ${
                    peakSummary.isWeak
                      ? "text-amber-700 dark:text-amber-300"
                      : peakSummary.isStrong
                        ? "text-emerald-700 dark:text-emerald-300"
                        : "text-slate-700 dark:text-slate-200"
                  }`}
                >
                  {peakSummary.primary}
                </span>
                <span className="min-w-0 break-words text-slate-500 dark:text-slate-400">
                  {peakSummary.compareText}
                  {peakSummary.samples != null ? ` · ${peakSummary.samples}次采样` : ""}
                </span>
              </div>
            )}

            {telemetry && telemetryBits.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-sky-800 dark:border-slate-800/80 dark:text-sky-300">
                <span className="min-w-0 tnum" title={[weekTokInfo && SITE_WEEK_TOKENS_TIP, users && "用户数由站方公开，未独立核验"].filter(Boolean).join(" · ") || undefined}>
                  <strong className="font-semibold">公开运行遥测</strong>
                  {telemetryBits.map((bit) => (
                    <span
                      key={bit.text}
                      className={`inline-block whitespace-nowrap ${bit.muted ? "text-slate-500 dark:text-slate-400" : ""}`}
                    >
                      {" · "}{bit.text}
                    </span>
                  ))}
                </span>
                {telemetry.observedAt && (
                  <span className="shrink-0 text-[10px] text-slate-400 dark:text-slate-500">
                    {formatRelativeTime(telemetry.observedAt)}
                  </span>
                )}
              </div>
            )}

            {extMonitorProof && (
              <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-indigo-800 dark:border-slate-800/80 dark:text-indigo-200">
                <span className="truncate tnum">
                  <strong className="font-semibold">外部监测</strong> · {extMonitorProof.source} 通过率{" "}
                  <strong className="font-semibold">{extMonitorProof.pctText}</strong>
                  {extMonitorProof.samplesText ? `（${extMonitorProof.samplesText}）` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => setMoreOpen(true)}
                  className="shrink-0 font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  看报告
                </button>
              </div>
            )}

            {!extMonitorProof && row.curationReasons && row.curationReasons.length > 0 && (
              <div className="flex items-center gap-1.5 border-t border-slate-100 pt-2 text-[11px] text-amber-800 dark:border-slate-800/80 dark:text-amber-300">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span className="truncate">{row.curationReasons[0]}</span>
              </div>
            )}
          </div>
        </div>

        {/* Right Column (7/12): Official vs Station Price Table + 4-Row Billing & Top-Up Facts */}
        <div className="flex min-w-0 flex-col gap-2.5 lg:col-span-7">
          <div className="overflow-x-auto rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900/90">
            {isPerCall ? (
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 tnum">
                <div>
                  <div className="text-[11px] text-slate-400">单次调用公开报价</div>
                  <div className="mt-1 text-[18px] font-bold text-slate-900 dark:text-white">
                    {guarded
                      ? "汇率未核实（见原站标价）"
                      : isFree
                        ? "¥0 免费"
                        : `${fmtMoney(selectedQuote?.callCny ?? null)} / 次`}
                  </div>
                </div>
                <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  固定按次扣费
                </span>
              </div>
            ) : (
              <table className="w-full border-collapse text-left tnum">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-400">
                    <th className="w-20 py-2.5 pl-4 pr-2 font-medium">价格对比</th>
                    <th className="py-2.5 px-3 font-medium">输入价 (1M)</th>
                    <th className="py-2.5 px-3 font-medium">输出价 (1M)</th>
                    <th className="py-2.5 pl-3 pr-4 font-medium">缓存读 (1M)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[13px] dark:divide-slate-800/80">
                  {/* Row 1: Official Price */}
                  <tr className="text-slate-500 dark:text-slate-400">
                    <td className="py-2.5 pl-4 pr-2 text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                      官方价
                    </td>
                    <td className="py-2.5 px-3 font-mono">{fmtPriceCompact(official.inCny)}</td>
                    <td className="py-2.5 px-3 font-mono">{fmtPriceCompact(official.outCny)}</td>
                    <td className="py-2.5 pl-3 pr-4 font-mono">{fmtPriceCompact(official.cacheCny)}</td>
                  </tr>
                  {/* Row 2: Station Price */}
                  <tr className="bg-white dark:bg-slate-900/90">
                    <td className="py-3 pl-4 pr-2 text-[12px] font-bold text-slate-900 dark:text-white">
                      该站价
                    </td>
                    {guarded ? (
                      <>
                        <td className="py-3 px-3 font-mono font-bold text-amber-700 dark:text-amber-300">
                          {truth.cnyInRange
                            ? `${fmtPriceCompact(truth.cnyInRange[0])}–${fmtPriceCompact(truth.cnyInRange[1])}`
                            : truth.rawUsdIn != null
                              ? `$${truth.rawUsdIn}`
                              : "待核"}
                        </td>
                        <td className="py-3 px-3 font-mono font-bold text-amber-700 dark:text-amber-300">
                          {truth.cnyOutRange
                            ? `${fmtPriceCompact(truth.cnyOutRange[0])}–${fmtPriceCompact(truth.cnyOutRange[1])}`
                            : truth.rawUsdOut != null
                              ? `$${truth.rawUsdOut}`
                              : "待核"}
                        </td>
                        <td className="py-3 pl-3 pr-4 font-mono text-slate-400">汇率未核</td>
                      </>
                    ) : (
                      <>
                        <td className="py-3 px-3 font-mono font-bold text-slate-950 dark:text-white">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{fmtPriceCompact(selectedQuote?.inputCny)}</span>
                            <OfficialPriceScaleBar fold={activeFold} isFree={isFree} compact />
                          </div>
                        </td>
                        <td className="py-3 px-3 font-mono font-bold text-slate-950 dark:text-white">
                          {fmtPriceCompact(selectedQuote?.outputCny)}
                        </td>
                        <td className="py-3 pl-3 pr-4 font-mono font-semibold text-slate-800 dark:text-slate-200">
                          {fmtPriceCompact(selectedQuote?.cacheCny)}
                        </td>
                      </>
                    )}
                  </tr>
                </tbody>
              </table>
            )}
          </div>

          {/* Compact Footer Meta: Multi-Group Switcher + Copy Model ID */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              {/* Multi-group quick pills when station has >1 groups for this model */}
              {quotes.length > 1 ? (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10.5px] text-slate-400">分组:</span>
                  {quotes.slice(0, 4).map((q) => {
                    const key = `${q.groupName}::${q.lane}::${q.kind}`;
                    const active =
                      selectedQuote &&
                      selectedQuote.groupName === q.groupName &&
                      selectedQuote.lane === q.lane &&
                      selectedQuote.kind === q.kind;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedQuoteKey(key)}
                        className={`rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
                          active
                            ? "border-blue-500 bg-blue-50 font-semibold text-blue-700 dark:border-blue-500/80 dark:bg-blue-950/60 dark:text-blue-300"
                            : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                        }`}
                      >
                        {q.groupName}
                      </button>
                    );
                  })}
                  {quotes.length > 4 && (
                    <span className="text-[10px] text-slate-400">+{quotes.length - 4}</span>
                  )}
                </div>
              ) : (
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  分组：{activeGroupName}
                </span>
              )}
              {loginGroupsCount > 0 && <span className="tnum" title="该站登录后可选的全部分组">登录可选 {loginGroupsCount} 组</span>}

              <button
                type="button"
                onClick={handleCopyModel}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800"
                title={`复制调用模型名：${rawModelName}`}
              >
                {copiedModel ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                <span className="max-w-[140px] truncate">{rawModelName}</span>
              </button>
            </div>
          </div>

          {/* 4-Row Structured Billing & Top-Up Fact List (flat hairline divide-y, zero nested cards) */}
          <div className="min-w-0 rounded-xl border border-slate-200/85 bg-white px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900/90">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-1.5 text-[11px] dark:border-slate-800/80">
              <span className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200">
                <Wallet className="h-3.5 w-3.5 text-slate-400" />
                计费与充值
              </span>
              <span className="rounded bg-slate-100 px-1.5 py-px text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {isFree ? "0元免费" : isPerCall ? "按次计费" : "按量计费"}
              </span>
            </div>
            <dl className="divide-y divide-slate-100 dark:divide-slate-800/80">
              <div className="flex items-baseline justify-between gap-3 py-1.5 text-[11.5px] leading-snug">
                <dt className="shrink-0 text-slate-500 dark:text-slate-400">赠金与试用</dt>
                <dd className="min-w-0 break-words text-right tnum">
                  {observedBonus || declaredBonus || checkin || canFreeTrial ? (
                    <span className="inline-flex flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5">
                      {observedBonus ? (
                        <span
                          className="font-mono font-semibold text-emerald-700 dark:text-emerald-300"
                          title={observedBonus.title}
                        >
                          {observedBonus.label}（实测）
                        </span>
                      ) : declaredBonus ? (
                        <span
                          className="font-mono font-semibold text-amber-700 dark:text-amber-300"
                          title={declaredBonus.title}
                        >
                          {declaredBonus.label}
                        </span>
                      ) : null}
                      {checkin && (
                        <span
                          className="font-medium text-slate-700 dark:text-slate-200"
                          title={CHECKIN_TIP}
                        >
                          {observedBonus || declaredBonus ? "· " : ""}每日签到可领
                        </span>
                      )}
                      {canFreeTrial && (
                        <span className="font-medium text-emerald-700 dark:text-emerald-300">
                          {observedBonus || declaredBonus || checkin ? "· " : ""}含免费模型可 0 元试
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="text-slate-400 dark:text-slate-500">暂未收录注册赠金</span>
                  )}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-1.5 text-[11.5px] leading-snug">
                <dt className="shrink-0 text-slate-500 dark:text-slate-400">最低起充</dt>
                <dd className="min-w-0 break-words text-right tnum">
                  {minTopupDisp != null ? (
                    Number(minTopupDisp) >= 50 ? (
                      <span className="font-semibold text-amber-700 dark:text-amber-300">
                        ¥{minTopupDisp} 起充（门槛偏高）
                      </span>
                    ) : Number(minTopupDisp) <= 10 ? (
                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                        ¥{minTopupDisp} 起充
                      </span>
                    ) : (
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        ¥{minTopupDisp} 起充
                      </span>
                    )
                  ) : (
                    <span className="text-slate-400 dark:text-slate-500">暂未公开（建议进站确认）</span>
                  )}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-1.5 text-[11.5px] leading-snug">
                <dt className="shrink-0 text-slate-500 dark:text-slate-400">支付方式</dt>
                <dd className="min-w-0 break-words text-right">
                  {payFull ? (
                    <span className="font-medium text-slate-800 dark:text-slate-100">{payFull}</span>
                  ) : (
                    <span className="text-slate-400 dark:text-slate-500">暂未收录（进站充值页确认）</span>
                  )}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-1.5 text-[11.5px] leading-snug">
                <dt className="shrink-0 text-slate-500 dark:text-slate-400">充值汇率</dt>
                <dd className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 text-right tnum">
                  <span className="font-medium text-slate-800 dark:text-slate-100">
                    {effectiveTopup != null && Number.isFinite(effectiveTopup) && !guarded
                      ? `约 ¥${Number(effectiveTopup.toFixed(2))} = $1额度`
                      : guarded
                        ? "汇率未核实"
                        : "按站内标价折算"}
                  </span>
                  {rateStatusBadge && (
                    <span className={`rounded px-1.5 py-px text-[10px] font-semibold ${rateStatusBadge.cls}`}>
                      {rateStatusBadge.label}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </div>

      {/* Hairline Risk & Capability Quick Summary (no nested cards; hidden completely when empty) */}
      {intelQuickPills.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-slate-200/80 pt-2.5 text-[11px] dark:border-slate-800">
          <span className="shrink-0 font-medium text-slate-400 dark:text-slate-500">
            平台实测速览
          </span>
          {intelQuickPills.map((pill) => (
            <span
              key={pill.key}
              title={pill.title}
              className={`inline-flex items-center rounded border px-1.5 py-px text-[10.5px] font-medium tnum ${pill.cls}`}
            >
              {pill.label}
            </span>
          ))}
        </div>
      )}

      {/* Hairline Login Methods & Station Announcement Strip (no nested cards; hidden when empty) */}
      {hasDossierStrip && (
        <div className="mt-2.5 space-y-2 border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
          {(loginMethodLabels.length > 0 || dossier?.registrationEnabled === false) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="shrink-0 font-medium text-slate-400 dark:text-slate-500">登录方式</span>
              {loginMethodLabels.map((label) => (
                <span
                  key={label}
                  className="inline-flex items-center rounded border border-slate-200/85 bg-white px-1.5 py-px text-[10.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  {label}
                </span>
              ))}
              {dossier?.registrationEnabled === false && (
                <span className="inline-flex items-center rounded border border-rose-200 bg-rose-50 px-1.5 py-px text-[10.5px] font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300">
                  暂停注册
                </span>
              )}
            </div>
          )}

          {noticeText && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-slate-400 dark:text-slate-500">
                  站方公告
                  {dossier?.lastAnnouncementAt ? ` · ${dossier.lastAnnouncementAt}` : ""}
                </span>
                {isNoticeLong && (
                  <button
                    type="button"
                    onClick={() => setNoticeExpanded((v) => !v)}
                    aria-expanded={noticeExpanded}
                    className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    <span>{noticeExpanded ? "收起" : "展开全文"}</span>
                    {noticeExpanded ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                )}
              </div>
              <p
                className={`whitespace-pre-line break-words text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300 ${
                  isNoticeLong && !noticeExpanded ? "line-clamp-2" : ""
                }`}
              >
                {noticeText}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Unified Hairline Action Bar: Primary In-Site Key Creation + Full Dossier Link + Quick Tools */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={openWindowForKey}
            className="inline-flex min-h-[30px] items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition-colors hover:bg-blue-700"
          >
            <Zap className="h-3.5 w-3.5 shrink-0" />
            <span>站内开窗建 Key</span>
          </button>
          <Link
            href={detailHref}
            className="inline-flex min-h-[30px] items-center gap-1 whitespace-nowrap rounded-lg border border-blue-200/90 bg-blue-50/75 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 transition-colors hover:bg-blue-100 dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-950"
          >
            <span>全息档案与贴 Key 配端 →</span>
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={startKeyTest}
            className="inline-flex min-h-[30px] items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <KeyRound className="h-3 w-3 shrink-0" />
            <span>Key验真</span>
          </button>
          <Link
            href={playgroundHref}
            className="inline-flex min-h-[30px] items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <Play className="h-3 w-3 shrink-0" />
            <span>试跑</span>
          </Link>
          <button
            type="button"
            onClick={onOutbound}
            className="inline-flex min-h-[30px] items-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <span>去官网</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </button>
        </div>
      </div>

      {/* Hidden by Default: Advanced Diagnostics / 7-Gate Details / Verification Reports / Mirrors */}
      <div className="mt-2.5 border-t border-slate-200/80 pt-2 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${moreOpen ? "rotate-180" : ""}`} />
          <span>
            {moreOpen ? "收起更多体检明细与验证记录" : "展开更多体检明细、验证记录与镜像域"}
          </span>
          {moreCount > 0 && !moreOpen && (
            <span className="rounded bg-slate-200/80 px-1.5 py-px text-[10px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
              {allReports.length > 0 ? `${allReports.length}条报告` : "体检明细"}
            </span>
          )}
          <span className="text-[10.5px] text-slate-400 tnum">
            · 报价抓取 {obsFresh.label}
          </span>
        </button>

        {moreOpen && (
          <div className="mt-2.5 space-y-3">
            {/* Verification Reports (Model-scoped first, station-level separated) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1">
                  {matchingReports.length > 0 ? (
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <FlaskConical className="h-3.5 w-3.5 text-slate-400" />
                  )}
                  验证证据（本模型 {matchingReports.length} 条 / 全站 {allReports.length} 条）
                </span>
                {rateExpired && (
                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="h-3 w-3" /> 汇率核验已过期
                  </span>
                )}
              </div>
              {allReports.length > 0 ? (
                <ul className="space-y-1.5">
                  {allReports.slice(0, 6).map((item, idx) => (
                    <ReportRowCompact key={idx} item={item} />
                  ))}
                </ul>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-200/90 bg-white/70 px-3 py-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                  暂未收录本模型的独立验证报告，可点击上方「Key 验真」实测。
                </div>
              )}
            </div>

            {/* 7-Gate Full Detail Card */}
            {passport && <SevenGateDetailCard passport={passport} />}

            {/* Mirrors */}
            {mirrors.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
                  <GitBranch className="h-3 w-3" /> 同源镜像 ({mirrors.length}):
                </span>
                {mirrors.map((m) => (
                  <Link
                    key={m.domain}
                    href={`/s/${encodeURIComponent(m.siteToken || m.domain)}`}
                    className="rounded border border-slate-200/80 bg-white px-2 py-0.5 font-mono text-[10.5px] text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {m.domain}
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
