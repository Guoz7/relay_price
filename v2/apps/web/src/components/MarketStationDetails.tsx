import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowUpRight,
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
import { getVaultRowBadge, readRowTrustLayer } from "../lib/marketTrust";
import { appStore, useAppStore } from "../lib/store";
import {
  HeartbeatBarChart,
  LatencyBadge,
  OfficialPriceScaleBar,
} from "./MarketDataVisuals";
import { formatRateUpdatedShort, isRateGuarded } from "./PriceDisplay";
import { PaymentMethodBadges } from "./PaymentMethodIcons";
import { SevenGateDetailCard } from "./SevenGateStrip";
import { extractExternalMonitorProof } from "./StabilityMeter";
import {
  CHECKIN_TIP,
  fmtSiteWeekTokens,
  fmtTokenShort,
  formatPayMethods,
  hasDailyCheckin,
  resolveBonusOffer,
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
  const { authToken, unfilteredMode, vault, siteTokenMap } = useAppStore();
  const siteId = row.siteToken || row.domain;
  const canQuery = Boolean(row.siteToken || !isMaskedDomain(row.domain));
  const modelSlug = row.quote.modelSlug || model.slug;
  const rawModelName = row.quote.rawModelName || modelSlug;
  const truth = readRowTruth(row);
  const trustLayer = useMemo(() => readRowTrustLayer(row), [row]);
  const vaultBadge = useMemo(
    () => getVaultRowBadge(vault, siteTokenMap, row.domain, row.siteToken),
    [vault, siteTokenMap, row.domain, row.siteToken],
  );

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
  const rateUpdatedInfo = formatRateUpdatedShort(rateGate?.probedAt ?? row.quote.fetchedAt);
  const isRateVerified =
    !guarded &&
    (passport?.rateGrade === "L-A" ||
      passport?.rateGrade === "L-B" ||
      passport?.rateFlag === "VERIFIED" ||
      passport?.rateFlag === "MULTI_SOURCE");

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
    if (isRateVerified) {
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
  }, [row, truth.uptimeSamples, isFree, activeFold, guarded, isRateVerified]);

  const effectiveTopup = rowDetail?.station?.topupPrice ?? row.topupPrice;
  const minTopup = dossier?.minTopupCny ?? row.minTopupCny;
  const minTopupDisp =
    minTopup != null && Number.isFinite(minTopup)
      ? Number.isInteger(minTopup)
        ? String(minTopup)
        : String(Number(minTopup.toFixed(2)))
      : null;
  const rawPayMethods =
    dossier?.payMethods && dossier.payMethods.length > 0
      ? dossier.payMethods
      : passport?.payMethods;
  const payFull = formatPayMethods(rawPayMethods, 5, " · ");
  const checkin = hasDailyCheckin(dossier);
  const rateStatusBadge = isRateVerified
    ? {
        label: rateUpdatedInfo ? `已核实 · ${rateUpdatedInfo.short}` : "已核实",
        title: rateUpdatedInfo
          ? `汇率已核实 · 更新于 ${rateUpdatedInfo.full}`
          : "汇率已核实",
        cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/70",
      }
    : guarded || passport?.rateGrade
      ? {
          label: rateUpdatedInfo ? `未核实 · ${rateUpdatedInfo.short}` : "未核实",
          title: rateUpdatedInfo
            ? `汇率未核实 · 更新于 ${rateUpdatedInfo.full}`
            : "汇率未核实",
          cls:
            guarded || passport?.rateGrade === "L-D"
              ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70"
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

  const handleQuickVaultStatus = (target: "saved" | "main" | "eliminated") => {
    const knownDomain =
      vaultBadge?.entry?.domain ||
      (row.siteToken && siteTokenMap[row.siteToken]) ||
      (row.domain && siteTokenMap[row.domain]) ||
      (!isMaskedDomain(row.domain) && row.domain.includes(".") ? row.domain : "");
    if (!knownDomain && !authToken) {
      appStore.openAuthGate("免费登录后即可标记站点状态并跨设备加密同步", "register");
      return;
    }
    const targetDomain = knownDomain || siteId;
    const mapped =
      target === "main"
        ? { status: "using" as const, tag: "主力" }
        : target === "eliminated"
          ? { status: "paused" as const, tag: "已淘汰" }
          : { status: "registered" as const, tag: "备选" };
    const existing = vaultBadge?.entry;
    const defaultNote = [
      activeGroupName ? `关注分组: ${activeGroupName}` : "",
      modelSlug ? `关注模型: ${modelSlug}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    appStore.upsertVault({
      ...(existing ?? {
        domain: targetDomain,
        name: row.name || targetDomain,
        baseUrl: knownDomain ? `https://${knownDomain}` : "",
        apiKey: "",
        note: defaultNote,
        model: modelSlug,
      }),
      domain: targetDomain,
      name: existing?.name || row.name || targetDomain,
      baseUrl: existing?.baseUrl || (knownDomain ? `https://${knownDomain}` : ""),
      apiKey: existing?.apiKey || "",
      note: existing?.note ?? defaultNote,
      status: mapped.status,
      tag: mapped.tag,
    });
  };

  const trustMetricPills = useMemo(() => {
    if (!trustLayer) return [];
    const pills: Array<{ key: string; label: string; title?: string; cls: string }> = [];
    const emeraldCls =
      "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300";
    const roseCls =
      "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/55 dark:text-rose-300";
    const amberCls =
      "border-amber-200/85 bg-amber-50/85 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300";
    const blueCls =
      "border-blue-200/85 bg-blue-50/80 text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/50 dark:text-blue-300";

    const swapReason = trustLayer.vetoReasons.find((r) => /偷换|不一致|mismatch/i.test(r));
    if (swapReason) {
      pills.push({
        key: "trust-swap",
        label: "模型偷换",
        title: `实测发现模型异常：${swapReason}`,
        cls: roseCls,
      });
    }
    if (trustLayer.antiDowngradeStatus === "pass") {
      pills.push({
        key: "trust-anti",
        label: "防降智通过",
        title: trustLayer.antiDowngradeReason || "真调用防降智测试通过",
        cls: emeraldCls,
      });
    } else if (trustLayer.antiDowngradeStatus === "fail") {
      pills.push({
        key: "trust-anti",
        label: "实测降智",
        title: trustLayer.antiDowngradeReason || "真调用防降智测试未通过",
        cls: roseCls,
      });
    } else if (trustLayer.antiDowngradeStatus === "suspect") {
      pills.push({
        key: "trust-anti",
        label: "降智存疑",
        title: trustLayer.antiDowngradeReason || "防降智测试存在异常信号",
        cls: amberCls,
      });
    }

    if (trustLayer.maxConcurrencyPassed != null && trustLayer.maxConcurrencyPassed > 0) {
      const conc = Math.round(trustLayer.maxConcurrencyPassed);
      const tps =
        trustLayer.measuredAggTps != null && trustLayer.measuredAggTps > 0
          ? Math.round(trustLayer.measuredAggTps)
          : null;
      const tpm =
        trustLayer.measuredTpm != null && trustLayer.measuredTpm > 0
          ? Math.round(trustLayer.measuredTpm)
          : null;
      pills.push({
        key: "trust-conc",
        label: tps ? `实测 ${conc} 并发 · ${tps} TPS` : `实测 ${conc} 并发`,
        title: [
          `并发实压通过 ${conc} 路`,
          tps ? `聚合出字速度 ${tps} TPS` : "",
          tpm ? `实测聚合吞吐约 ${tpm.toLocaleString("zh-CN")} TPM` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        cls: blueCls,
      });
    }

    if (trustLayer.billingRatio != null && trustLayer.billingRatio > 0) {
      const isFail = trustLayer.billingStatus === "fail";
      pills.push({
        key: "trust-billing",
        label: isFail
          ? `虚扣 ${trustLayer.billingRatio.toFixed(1)}×`
          : `实扣 ${Number(trustLayer.billingRatio.toFixed(2))}×`,
        title: isFail
          ? `实测扣费约为公开标价的 ${trustLayer.billingRatio.toFixed(1)} 倍`
          : `实测扣费与公开标价比例为 ${Number(trustLayer.billingRatio.toFixed(2))}×`,
        cls: isFail ? roseCls : emeraldCls,
      });
    }

    if (trustLayer.context32kOk === true) {
      pills.push({
        key: "trust-32k",
        label: "32K 长文通过",
        title: "32K 长上下文真调测试通过",
        cls: emeraldCls,
      });
    } else if (trustLayer.context32kOk === false) {
      pills.push({
        key: "trust-32k",
        label: "32K 长文异常",
        title: "32K 长上下文真调测试出现截断或报错",
        cls: roseCls,
      });
    }

    if (trustLayer.cacheHitVerified === true) {
      pills.push({
        key: "trust-cache",
        label: "缓存命中已核",
        title: "实测连续对话成功命中提示词缓存",
        cls: emeraldCls,
      });
    }

    if (trustLayer.rateLimit429At != null && trustLayer.rateLimit429At > 0) {
      const lim = Math.round(trustLayer.rateLimit429At);
      pills.push({
        key: "trust-429",
        label: `429 限流断点 ${lim} 并发`,
        title: `压测在 ${lim} 路并发时触发 429 限流`,
        cls: amberCls,
      });
    }

    return pills;
  }, [trustLayer]);

  const obsFreshStrict = classifyTimestampFreshness(row.quote.fetchedAt, {
    staleAfterHours: 12,
    expiredAfterHours: 48,
  });
  const obsFresh = describeTimestamp(row.quote.fetchedAt, 48);
  const obsMuted = obsFreshStrict.state !== "fresh" || (truth.uptimeSamples ?? 1) === 0;
  const moreCount = (passport?.gates?.length ? 1 : 0) + allReports.length + (mirrors.length > 1 ? 1 : 0);

  const noticeMentionsBonus = Boolean(
    noticeText && /(?:赠|送\s*\$|体验金|首充|福利|新人礼|免费额度)/.test(noticeText),
  );
  const bonusOffer = resolveBonusOffer({
    signupBonus: dossier?.signupBonus,
    checkinEnabled: checkin,
    hasFree: Boolean(row.hasFree),
    isFreeQuote: isFree,
    trialBadge: row.trialBadge,
    noticeExcerpt: noticeText || dossier?.noticeExcerpt,
  });
  const fullArchiveLabel =
    row.modelCount > 0 ? `查看完整档案（${row.modelCount} 款模型）→` : "查看完整档案与贴 Key 配端 →";

  return (
    <div
      className="overflow-hidden rounded-xl border border-slate-200/90 bg-white text-[12px] shadow-2xs divide-y divide-slate-100 dark:border-slate-800 dark:bg-slate-900/95 dark:divide-slate-800/80"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Row 0: Compact Context Header — Group Switcher, Model ID Copy, Tags & Close */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 px-4 py-2 dark:bg-slate-950/50">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {quotes.length > 1 ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500">分组</span>
              {quotes.slice(0, 5).map((q) => {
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
                    className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      active
                        ? "border-blue-500 bg-blue-50 font-semibold text-blue-700 dark:border-blue-500/80 dark:bg-blue-950/60 dark:text-blue-300"
                        : "border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    {q.groupName}
                    {q.groupRatio != null && Number.isFinite(q.groupRatio) && q.groupRatio !== 1
                      ? ` ×${Number(q.groupRatio.toFixed(2))}`
                      : ""}
                  </button>
                );
              })}
              {quotes.length > 5 && (
                <span className="text-[10.5px] text-slate-400 tnum">+{quotes.length - 5}</span>
              )}
            </div>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[11.5px]">
              <span className="font-medium text-slate-400 dark:text-slate-500">分组</span>
              <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                {activeGroupName}
              </span>
              {selectedQuote?.groupRatio != null && Number.isFinite(selectedQuote.groupRatio) && (
                <span className="rounded bg-slate-200/75 px-1.5 py-px font-mono text-[10.5px] font-medium text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                  ×{Number(selectedQuote.groupRatio.toFixed(2))}
                </span>
              )}
            </span>
          )}

          {loginGroupsCount > 0 && (
            <span
              className="text-[11px] text-slate-500 tnum dark:text-slate-400"
              title="该站登录后可选的全部分组"
            >
              · 登录可选 {loginGroupsCount} 组
            </span>
          )}

          <button
            type="button"
            onClick={handleCopyModel}
            className="inline-flex items-center gap-1 rounded border border-slate-200/80 bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            title={`点击复制该站接口调用名：${rawModelName}`}
          >
            {copiedModel ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            <span className="max-w-[160px] truncate">{rawModelName}</span>
          </button>

          {activeGroupDesc && (
            <span className="hidden xl:inline max-w-[260px] truncate text-[11px] text-slate-500 dark:text-slate-400" title={activeGroupDesc}>
              · {activeGroupDesc}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {smartTags.slice(0, 2).map((t) => (
            <span
              key={t.label}
              className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ${t.cls}`}
            >
              {t.label}
            </span>
          ))}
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

      {/* Band 1 (High-Density 3-Column Core Decision Grid): Price | Top-up & Access | 6-Dim Procurement & Verification */}
      <div className="grid grid-cols-1 divide-y divide-slate-100 lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-slate-800/80">
        {/* Col 1 (4/12): Compact Official vs Station Price Table */}
        <div className="flex min-w-0 flex-col justify-between overflow-x-auto lg:col-span-4">
          {isPerCall ? (
            <div className="flex h-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 tnum">
              <div>
                <div className="text-[11px] font-medium text-slate-400 dark:text-slate-500">单次调用公开报价</div>
                <div className="mt-0.5 text-[18px] font-bold text-slate-900 dark:text-white">
                  {guarded
                    ? "汇率未核实"
                    : isFree
                      ? "¥0 免费"
                      : `${fmtMoney(selectedQuote?.callCny ?? null)} / 次`}
                </div>
              </div>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                按次计费
              </span>
            </div>
          ) : (
            <>
              <table className="w-full border-collapse text-left tnum">
                <thead>
                  <tr className="border-b border-slate-100 text-[10.5px] font-medium text-slate-400 dark:border-slate-800/80 dark:text-slate-500">
                    <th className="py-1.5 pl-3.5 pr-2 font-medium">对比 (1M)</th>
                    <th className="px-2 py-1.5 font-medium">输入</th>
                    <th className="px-2 py-1.5 font-medium">输出</th>
                    <th className="py-1.5 pl-2 pr-3.5 font-medium">缓存读</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[12.5px] dark:divide-slate-800/70">
                  <tr className="text-slate-500 dark:text-slate-400">
                    <td className="py-1.5 pl-3.5 pr-2 text-[11px] font-medium">官方价</td>
                    <td className="px-2 py-1.5 font-mono">{fmtPriceCompact(official.inCny)}</td>
                    <td className="px-2 py-1.5 font-mono">{fmtPriceCompact(official.outCny)}</td>
                    <td className="py-1.5 pl-2 pr-3.5 font-mono">{fmtPriceCompact(official.cacheCny)}</td>
                  </tr>
                  <tr>
                    <td className="py-2 pl-3.5 pr-2 text-[11.5px] font-bold text-slate-900 dark:text-white">该站价</td>
                    {guarded ? (
                      <>
                        <td className="px-2 py-2 font-mono font-bold text-amber-700 dark:text-amber-300">
                          {truth.cnyInRange
                            ? `${fmtPriceCompact(truth.cnyInRange[0])}–${fmtPriceCompact(truth.cnyInRange[1])}`
                            : truth.rawUsdIn != null
                              ? `$${truth.rawUsdIn}`
                              : "待核"}
                        </td>
                        <td className="px-2 py-2 font-mono font-bold text-amber-700 dark:text-amber-300">
                          {truth.cnyOutRange
                            ? `${fmtPriceCompact(truth.cnyOutRange[0])}–${fmtPriceCompact(truth.cnyOutRange[1])}`
                            : truth.rawUsdOut != null
                              ? `$${truth.rawUsdOut}`
                              : "待核"}
                        </td>
                        <td className="py-2 pl-2 pr-3.5 font-mono text-[11px] text-slate-400">汇率未核</td>
                      </>
                    ) : (
                      <>
                        <td className="px-2 py-2 font-mono text-[13.5px] font-bold text-slate-950 dark:text-white">
                          {fmtPriceCompact(selectedQuote?.inputCny)}
                        </td>
                        <td className="px-2 py-2 font-mono text-[13.5px] font-bold text-slate-950 dark:text-white">
                          {fmtPriceCompact(selectedQuote?.outputCny)}
                        </td>
                        <td className="py-2 pl-2 pr-3.5 font-mono text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                          {fmtPriceCompact(selectedQuote?.cacheCny)}
                        </td>
                      </>
                    )}
                  </tr>
                </tbody>
              </table>

              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-slate-100/90 bg-slate-50/40 px-3.5 py-1.5 text-[11px] text-slate-500 tnum dark:border-slate-800/70 dark:bg-slate-950/30 dark:text-slate-400">
                <div className="flex flex-wrap items-center gap-1.5">
                  {!guarded && <OfficialPriceScaleBar fold={activeFold} isFree={isFree} compact />}
                </div>
                <span className="text-[10.5px] text-slate-400 dark:text-slate-500">抓取 {obsFresh.label}</span>
              </div>
            </>
          )}
        </div>

        {/* Col 2 (4/12): Compact Billing, Trial Bonus, Payment & Access Policy */}
        <div className="flex min-w-0 flex-col justify-between px-3.5 py-2 lg:col-span-4">
          <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-slate-700 dark:text-slate-200">开户 · 起充 · 汇率</span>
            <span className="text-[10.5px] text-slate-400 dark:text-slate-500">
              {isFree ? "0元免费" : isPerCall ? "按次计费" : "按量计费"}
              {dossier?.registrationEnabled === false ? " · 暂停注册" : ""}
            </span>
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-slate-800/75">
            <div className="flex items-baseline justify-between gap-2 py-1 text-[11.5px] leading-snug">
              <dt className="shrink-0 text-slate-500 dark:text-slate-400">赠金/试用</dt>
              <dd className="min-w-0 truncate text-right tnum">
                {bonusOffer ? (
                  <span className="inline-flex flex-wrap items-center justify-end gap-x-1">
                    <span
                      className={`font-semibold ${
                        bonusOffer.claimForm === "signup_auto"
                          ? "font-mono text-emerald-700 dark:text-emerald-300"
                          : bonusOffer.claimForm === "free_models"
                            ? "text-emerald-700 dark:text-emerald-300"
                            : bonusOffer.claimForm === "signup_declared"
                              ? "font-mono text-amber-700 dark:text-amber-300"
                              : bonusOffer.claimForm === "group_claim" ||
                                  bonusOffer.claimForm === "invite_code" ||
                                  bonusOffer.claimForm === "cdk" ||
                                  bonusOffer.claimForm === "support_ticket"
                                ? "text-amber-700 dark:text-amber-300"
                                : "text-slate-700 dark:text-slate-200"
                      }`}
                      title={bonusOffer.title}
                    >
                      {bonusOffer.label}
                    </span>
                    {checkin && bonusOffer.claimForm !== "daily_checkin" && (
                      <span className="font-medium text-slate-600 dark:text-slate-300" title={CHECKIN_TIP}>
                        · 每日签到
                      </span>
                    )}
                    {(isFree || row.hasFree) && bonusOffer.claimForm !== "free_models" && (
                      <span className="font-medium text-emerald-700 dark:text-emerald-300">
                        · 含免费模型
                      </span>
                    )}
                  </span>
                ) : noticeMentionsBonus ? (
                  <span className="font-medium text-blue-600 dark:text-blue-400">见公告活动</span>
                ) : (
                  <span className="text-slate-400 dark:text-slate-500">暂未收录</span>
                )}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2 py-1 text-[11.5px] leading-snug">
              <dt className="shrink-0 text-slate-500 dark:text-slate-400">最低起充</dt>
              <dd className="min-w-0 truncate text-right tnum">
                {minTopupDisp != null ? (
                  <span
                    className={`font-semibold ${
                      Number(minTopupDisp) >= 50
                        ? "text-amber-700 dark:text-amber-300"
                        : Number(minTopupDisp) <= 10
                          ? "text-emerald-700 dark:text-emerald-300"
                          : "text-slate-800 dark:text-slate-100"
                    }`}
                  >
                    ¥{minTopupDisp} 起充{Number(minTopupDisp) >= 50 ? "(偏高)" : ""}
                  </span>
                ) : (
                  <span className="text-slate-400 dark:text-slate-500">未公开</span>
                )}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 py-1 text-[11.5px] leading-snug">
              <dt className="shrink-0 text-slate-500 dark:text-slate-400">支付方式</dt>
              <dd className="flex min-w-0 justify-end text-right [&>span]:justify-end" title={payFull || undefined}>
                {payFull ? (
                  <PaymentMethodBadges methods={rawPayMethods} max={4} compact />
                ) : (
                  <span className="text-slate-400 dark:text-slate-500">未公开</span>
                )}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2 py-1 text-[11.5px] leading-snug">
              <dt className="shrink-0 text-slate-500 dark:text-slate-400">充值汇率</dt>
              <dd className="flex min-w-0 items-center justify-end gap-1 text-right tnum">
                <span className="font-medium text-slate-800 dark:text-slate-100">
                  {effectiveTopup != null && Number.isFinite(effectiveTopup) && !guarded
                    ? `¥${Number(effectiveTopup.toFixed(2))}=$1`
                    : guarded
                      ? "汇率未核"
                      : "站内折算"}
                </span>
                {rateStatusBadge && (
                  <span
                    title={rateStatusBadge.title}
                    className={`rounded px-1 py-px text-[10px] font-semibold ${rateStatusBadge.cls}`}
                  >
                    {rateStatusBadge.label}
                  </span>
                )}
              </dd>
            </div>
          </dl>
          {(loginMethodLabels.length > 0 || (trustLayer?.contactTypes && trustLayer.contactTypes.length > 0)) && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-slate-100 pt-1 text-[10.5px] text-slate-500 dark:border-slate-800/75 dark:text-slate-400">
              {loginMethodLabels.length > 0 && (
                <span className="truncate">登录：{loginMethodLabels.slice(0, 3).join("/")}</span>
              )}
              {trustLayer?.contactTypes && trustLayer.contactTypes.length > 0 && (
                <span className="truncate text-emerald-700 dark:text-emerald-300">
                  客服：{trustLayer.contactTypes.slice(0, 3).join("/")}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Col 3 (4/12): 6-Dimension Procurement & Layered Verification Matrix (compact, high signal) */}
        <div className="flex min-w-0 flex-col justify-between px-3.5 py-2 lg:col-span-4">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
              <span>进货级实测</span>
              {trustLayer && typeof trustLayer.deliveryScore === "number" && trustLayer.deliveryScore > 0 && (
                <span
                  className={`rounded px-1.5 py-px text-[10px] font-bold tnum ${
                    trustLayer.deliveryVerdict === "veto_rejected"
                      ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                      : trustLayer.deliveryVerdict === "enterprise_ready"
                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                  }`}
                >
                  {trustLayer.deliveryVerdict === "veto_rejected"
                    ? "风控预警"
                    : `通过 ${trustLayer.deliveryScore}/${trustLayer.deliveryMaxScore || 6}`}
                </span>
              )}
            </span>
            {trustLayer && (
              <span
                className="inline-flex items-center gap-1 text-[10.5px] text-slate-500 dark:text-slate-400"
                title={`当前已验至：${trustLayer.tierLabel}`}
              >
                {[0, 1, 2, 3].map((lvl) => (
                  <span
                    key={lvl}
                    className={`inline-block h-1.5 w-1.5 rounded-full ${
                      trustLayer.tierLevel >= lvl
                        ? "bg-emerald-500"
                        : "border border-slate-300 bg-transparent dark:border-slate-600"
                    }`}
                  />
                ))}
                <span className="font-medium text-slate-700 dark:text-slate-200">{trustLayer.tierLabel}</span>
              </span>
            )}
          </div>

          {trustLayer ? (
            <div className="space-y-1.5">
              {/* 6-Gate Flat Hairline Matrix (3x2, zero nested rounded cards) */}
              <div className="grid grid-cols-3 border-t border-slate-100 text-[11px] tnum dark:border-slate-800/80">
                {(() => {
                  const passed = new Set(trustLayer.passedGates ?? []);
                  const failed = new Set(trustLayer.failedGates ?? []);
                  const valCls = (ok: boolean, bad: boolean) =>
                    bad
                      ? "text-rose-600 dark:text-rose-400"
                      : ok
                        ? "text-emerald-700 dark:text-emerald-300"
                        : "text-slate-400 dark:text-slate-500";

                  const trafficVal =
                    trustLayer.trafficLabel && trustLayer.trafficLabel !== "体量待核"
                      ? `${trustLayer.trafficLabel}${trustLayer.clusterSize && trustLayer.clusterSize > 1 ? `·${trustLayer.clusterSize}站` : ""}`
                      : trustLayer.clusterSize && trustLayer.clusterSize > 1
                        ? `同主${trustLayer.clusterSize}站`
                        : "—";

                  const peakVal =
                    trustLayer.peakRate != null
                      ? `晚${Math.round(trustLayer.peakRate)}%`
                      : row.uptime30d != null
                        ? `30天${Math.round(row.uptime30d)}%`
                        : "—";

                  const antiVal =
                    trustLayer.antiDowngradeStatus === "pass"
                      ? trustLayer.iqPassed != null && trustLayer.iqTotal
                        ? `过·题${trustLayer.iqPassed}/${trustLayer.iqTotal}`
                        : "满血过"
                      : trustLayer.antiDowngradeStatus === "fail"
                        ? "实测降智"
                        : trustLayer.antiDowngradeStatus === "suspect"
                          ? "降智存疑"
                          : "—";

                  const stressVal =
                    trustLayer.maxConcurrencyPassed != null && trustLayer.maxConcurrencyPassed > 0
                      ? `${trustLayer.maxConcurrencyPassed}并发${trustLayer.measuredAggTps ? `·${Math.round(trustLayer.measuredAggTps)}t/s` : ""}`
                      : trustLayer.rateLimit429At != null
                        ? `429@${trustLayer.rateLimit429At}`
                        : "—";

                  const billVal =
                    trustLayer.billingRatio != null
                      ? `${trustLayer.billingStatus === "fail" ? "虚扣" : "实扣"}${trustLayer.billingRatio.toFixed(2).replace(/\.00$/, "")}×`
                      : trustLayer.billingStatus === "pass"
                        ? "对账一致"
                        : "—";

                  const supVal =
                    trustLayer.contactTypes && trustLayer.contactTypes.length > 0
                      ? trustLayer.contactTypes.slice(0, 2).join("/")
                      : sup.label === "无公开客服"
                        ? "无公开"
                        : "有售后";

                  const cells = [
                    { k: "体量", v: trafficVal, ok: passed.has("traffic") || Boolean(trustLayer.trafficLabel && trustLayer.trafficLabel !== "体量待核"), bad: failed.has("traffic") },
                    { k: "稳定", v: peakVal, ok: passed.has("stability") || (trustLayer.peakRate != null && trustLayer.peakRate >= 98), bad: failed.has("stability") },
                    { k: "防降智", v: antiVal, ok: trustLayer.antiDowngradeStatus === "pass", bad: trustLayer.antiDowngradeStatus === "fail" || trustLayer.antiDowngradeStatus === "suspect" },
                    { k: "并发", v: stressVal, ok: (trustLayer.maxConcurrencyPassed ?? 0) >= 3 && !failed.has("stress"), bad: failed.has("stress") || trustLayer.rateLimit429At != null },
                    { k: "实扣", v: billVal, ok: trustLayer.billingStatus === "pass", bad: trustLayer.billingStatus === "fail" },
                    { k: "售后", v: supVal, ok: Boolean(trustLayer.hasContact), bad: false },
                  ];

                  return cells.map((c, idx) => (
                    <div
                      key={c.k}
                      className={`min-w-0 py-1.5 leading-tight ${idx % 3 !== 0 ? "border-l border-slate-100 pl-2 dark:border-slate-800/80" : "pr-1"} ${idx >= 3 ? "border-t border-slate-100 dark:border-slate-800/80" : ""}`}
                    >
                      <div className="text-[10px] text-slate-400 dark:text-slate-500">{c.k}</div>
                      <div className={`mt-0.5 truncate font-semibold ${valCls(c.ok, c.bad)}`} title={`${c.k}：${c.v}`}>
                        {c.v}
                      </div>
                    </div>
                  ));
                })()}
              </div>

              {/* Single-line measured latency OR concise risk/boundary */}
              {trustLayer.vetoReasons.length > 0 ? (
                <div className="truncate text-[10.5px] font-semibold text-rose-600 dark:text-rose-400" title={trustLayer.vetoReasons.join(" · ")}>
                  风险：{trustLayer.vetoReasons.join(" · ")}
                </div>
              ) : (trustLayer.testedModel || trustLayer.p50Ms || trustLayer.ttftP50Ms || trustLayer.context32kOk != null || trustLayer.priceHikes90d) ? (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-slate-500 tnum dark:text-slate-400">
                  {trustLayer.testedModel && <span className="font-mono font-medium text-slate-700 dark:text-slate-200">{trustLayer.testedModel}</span>}
                  {trustLayer.p50Ms != null && <span>P50 {fmtCompactMs(trustLayer.p50Ms)}</span>}
                  {trustLayer.ttftP50Ms != null && <span>首字 {fmtCompactMs(trustLayer.ttftP50Ms)}</span>}
                  {trustLayer.context32kOk === true && <span className="text-emerald-700 dark:text-emerald-300">32K长文过</span>}
                  {trustLayer.cacheHitVerified === true && <span className="text-emerald-700 dark:text-emerald-300">缓存命中</span>}
                  {trustLayer.priceHikes90d != null && trustLayer.priceHikes90d > 0 && (
                    <span className="text-amber-700 dark:text-amber-300">90天涨价{trustLayer.priceHikes90d}次</span>
                  )}
                </div>
              ) : trustLayer.tierLevel < 2 ? (
                <div className="truncate text-[10.5px] text-slate-400 dark:text-slate-500">
                  当前为公开基线，防降智与并发尚未实压
                </div>
              ) : null}
            </div>
          ) : (
            <div className="py-2 text-[11px] text-slate-400 dark:text-slate-500">
              当前仅收录公开报价，尚未实压。
            </div>
          )}
        </div>
      </div>

      {/* Band 2: Balanced 3-Column Evidence, Station Profile & Inline Announcement (Zero Nested Cards) */}
      <div className="grid grid-cols-1 divide-y divide-slate-100 md:grid-cols-3 md:divide-x md:divide-y-0 dark:divide-slate-800/80">
        {/* Col 1: 30d Stability & Evening Peak */}
        <div className="min-w-0 space-y-1 px-3.5 py-2">
          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
            <span className="font-semibold text-slate-700 dark:text-slate-200">30天稳定与晚高峰</span>
            <span className="text-[10.5px] text-slate-400 tnum">
              {truth.uptimeSamples != null && truth.uptimeSamples > 0 ? `${truth.uptimeSamples}次巡检` : ""}
              {passport?.hasStatusPage && dossier?.statusPageMeta?.uptime24h != null
                ? ` · 状态页 ${dossier.statusPageMeta.uptime24h}%`
                : ""}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 tnum">
            <HeartbeatBarChart hbStrip={row.hbStrip} muted={obsMuted} size="md" />
            <span
              className={`text-[12.5px] font-bold ${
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
              <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400" title="P90 慢请求响应耗时">
                P90 {fmtCompactMs(row.p90Ms)}
              </span>
            )}
          </div>
          {peakSummary && (
            <div className="text-[11px] leading-snug tnum" title={peakSummary.title}>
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
              <span className="text-slate-500 dark:text-slate-400">
                {" · "}{peakSummary.compareText}
              </span>
            </div>
          )}
          {telemetry && telemetryBits.length > 0 && (
            <div
              className="text-[10.5px] leading-snug text-slate-600 tnum dark:text-slate-300"
              title={[weekTokInfo && SITE_WEEK_TOKENS_TIP, users && "用户数由站方公开，未独立核验"].filter(Boolean).join(" · ") || undefined}
            >
              {telemetryBits.map((bit, idx) => (
                <span key={bit.text} className={bit.muted ? "text-slate-400 dark:text-slate-500" : ""}>
                  {idx > 0 ? " · " : ""}{bit.text}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Col 2: Real Probes, External Monitors & Pitfall Warnings */}
        <div className="min-w-0 space-y-1 px-3.5 py-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-slate-700 dark:text-slate-200">实测与避坑记录</span>
            {(extMonitorProof || allReports.length > 0) && (
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                className="text-[10.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                {allReports.length > 0 ? `看 ${allReports.length} 条报告` : "看详情"}
              </button>
            )}
          </div>

          {extMonitorProof && (
            <div className="text-[11px] leading-snug text-slate-700 tnum dark:text-slate-200">
              <span className="font-medium text-indigo-700 dark:text-indigo-300">{extMonitorProof.source}</span>{" "}
              通过率 <strong className="font-semibold">{extMonitorProof.pctText}</strong>
              {extMonitorProof.samplesText ? (
                <span className="text-slate-400 dark:text-slate-500">（{extMonitorProof.samplesText}）</span>
              ) : null}
            </div>
          )}

          {intelQuickPills.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {intelQuickPills.map((pill) => (
                <span
                  key={pill.key}
                  title={pill.title}
                  className={`inline-flex items-center rounded border px-1.5 py-px text-[10px] font-medium tnum ${pill.cls}`}
                >
                  {pill.label}
                </span>
              ))}
            </div>
          )}

          {!extMonitorProof && intelQuickPills.length === 0 && (
            row.curationReasons && row.curationReasons.length > 0 ? (
              <div className="flex items-start gap-1 text-[11px] text-amber-800 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                <span>{row.curationReasons[0]}</span>
              </div>
            ) : (
              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                暂无第三方探针，可点下方「Key验真」或查完整档案。
              </div>
            )
          )}
        </div>

        {/* Col 3: Station Longevity, Coverage & Compact Notice */}
        <div className="min-w-0 space-y-1 px-3.5 py-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-slate-700 dark:text-slate-200">站方底细与公告</span>
            {ageTxt && <span className="text-[10.5px] text-slate-400 tnum">{ageTxt}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-600 tnum dark:text-slate-300">
            {rankTxt && <span className="font-medium text-slate-800 dark:text-slate-100">{rankTxt}</span>}
            {dossier?.infra && (dossier.infra.country || dossier.infra.cdn) && (
              <span className="text-slate-500 dark:text-slate-400">
                {rankTxt ? "· " : ""}{[dossier.infra.country, dossier.infra.cdn === "Cloudflare" ? "CF" : dossier.infra.cdn].filter(Boolean).join("/")}
              </span>
            )}
            {verifiedModels && verifiedModels.count > 0 ? (
              <span
                className={verifiedModels.count < row.modelCount * 0.5 ? "font-medium text-amber-700 dark:text-amber-300" : "font-medium text-emerald-700 dark:text-emerald-300"}
                title={["默认 Key 的模型目录，非逐款调用测试", fmtUtcShort(verifiedModels.probedAt)].filter(Boolean).join(" · ")}
              >
                · 可调 {verifiedModels.count}/{row.modelCount || verifiedModels.count}款
              </span>
            ) : row.modelCount > 0 ? (
              <span>· {row.modelCount}款模型</span>
            ) : null}
            {supportedClients && <span>· {supportedClients}</span>}
          </div>
          {noticeText && (
            <div className="pt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
              <p className={isNoticeLong && !noticeExpanded ? "line-clamp-1" : "whitespace-pre-line break-words"}>
                <span className="font-medium text-slate-400">公告：</span>
                {noticeText}
              </p>
              {isNoticeLong && (
                <button
                  type="button"
                  onClick={() => setNoticeExpanded((v) => !v)}
                  aria-expanded={noticeExpanded}
                  className="text-[10.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  {noticeExpanded ? "收起公告" : "展开公告"}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Band 3: Single Clean Action Bar (Clear Hierarchy, Zero Button Soup) */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={openWindowForKey}
            className="inline-flex min-h-[30px] items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1 text-[11.5px] font-semibold text-white transition-colors hover:bg-blue-700"
          >
            <Zap className="h-3.5 w-3.5 shrink-0" />
            <span>站内开窗建 Key</span>
          </button>
          <Link
            href={detailHref}
            className="inline-flex min-h-[30px] items-center gap-1 whitespace-nowrap text-[11.5px] font-semibold text-blue-600 transition-colors hover:text-blue-700 hover:underline dark:text-blue-400"
          >
            <span>{fullArchiveLabel}</span>
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-[11.5px]">
          <div
            role="group"
            aria-label="我的站点状态"
            className="inline-flex min-h-[28px] items-center rounded-md border border-slate-200/90 bg-slate-50/70 p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-900"
          >
            {(
              [
                {
                  id: "saved" as const,
                  label: "备选",
                  active: vaultBadge?.status === "saved",
                  activeCls: "bg-blue-600 font-semibold text-white",
                },
                {
                  id: "main" as const,
                  label: "主力",
                  active: vaultBadge?.status === "main",
                  activeCls: "bg-emerald-600 font-semibold text-white",
                },
                {
                  id: "eliminated" as const,
                  label: "淘汰",
                  active: vaultBadge?.status === "eliminated",
                  activeCls: "bg-slate-700 font-semibold text-white dark:bg-slate-600",
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={opt.active}
                onClick={() => handleQuickVaultStatus(opt.id)}
                title={`将该站标记为「${opt.label}」并同步到个人站点库`}
                className={`rounded px-2 py-0.5 leading-tight transition-colors ${
                  opt.active
                    ? opt.activeCls
                    : "font-medium text-slate-600 hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={startKeyTest}
            className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-slate-600 transition-colors hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
          >
            <KeyRound className="h-3 w-3 shrink-0" />
            <span>Key验真</span>
          </button>
          <Link
            href={playgroundHref}
            className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-slate-600 transition-colors hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
          >
            <Play className="h-3 w-3 shrink-0" />
            <span>试跑</span>
          </Link>
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-expanded={moreOpen}
            className="inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-slate-500 transition-colors hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
          >
            <span>{moreOpen ? "收起明细" : "体检明细"}</span>
            {moreCount > 0 && !moreOpen && allReports.length > 0 && (
              <span className="text-[10.5px] text-slate-400 tnum">({allReports.length})</span>
            )}
            <ChevronDown className={`h-3 w-3 transition-transform ${moreOpen ? "rotate-180" : ""}`} />
          </button>
          <button
            type="button"
            onClick={onOutbound}
            className="inline-flex min-h-[28px] items-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <span>去官网</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </button>
        </div>
      </div>

      {/* Expandable Diagnostics: Verification Reports, 7-Gate Details & Mirrors */}
      {moreOpen && (
        <div className="space-y-3 bg-slate-50/45 px-4 py-3 dark:bg-slate-950/35">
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
              {rateUpdatedInfo && (
                <span
                  title={`${isRateVerified ? "汇率已核实" : "汇率未核实"} · 更新于 ${rateUpdatedInfo.full}`}
                  className={`inline-flex items-center gap-1 text-[10.5px] font-medium tabular-nums ${
                    isRateVerified
                      ? "text-emerald-700 dark:text-emerald-400"
                      : "text-slate-500 dark:text-slate-400"
                  }`}
                >
                  {isRateVerified
                    ? `汇率已核实 · 更新于 ${rateUpdatedInfo.short}`
                    : `汇率未核实 · 更新于 ${rateUpdatedInfo.short}`}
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

          {passport && <SevenGateDetailCard passport={passport} />}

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
  );
}
