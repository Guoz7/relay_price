import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  FlaskConical,
  GitBranch,
  KeyRound,
  Layers,
  Radio,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  TrendingDown,
  TrendingUp,
  UserCheck,
  X,
  Zap,
} from "lucide-react";
import {
  classifyTimestampFreshness,
  fmtDiscountZh,
  fmtMoney,
  fmtSecZh,
  formatRelativeTime,
  parseIsoUtcMs,
  savingsPct,
  type ChannelTagId,
  type MarketModelTab,
  type MarketRow,
  type SiteDetailResponse,
  type StationDossier,
  type VerifReportItem,
} from "@relay/shared";
import {
  fetchMarketRowDetail,
  fetchSiteDetail,
  isMaskedDomain,
  readRowTruth,
  requestSiteEnrich,
  type MarketRowDetailResponse,
} from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { ChannelTagBadges } from "./ChannelTagBadges";
import { isRateGuarded } from "./PriceDisplay";
import { SevenGateDetailCard, SmartGateActionButton } from "./SevenGateStrip";
import type { Evidence } from "./SiteCommunityTelemetryCard";
import { formatPayMethods } from "./StationZeroOpenDossier";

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

type SiteDetails = Omit<SiteDetailResponse, "observations"> & { observations?: Evidence };

const DIM_LABELS = ["接口稳定", "开站资历", "价格透明", "社区口碑", "响应速度", "防暗涨", "分组干净"];

const VERDICTS: Record<string, string> = {
  authentic: "实测通过",
  verified_live: "调用有响应",
  pass: "实测通过",
  failed: "未通过",
  fail: "未通过",
  fake: "疑似套壳",
  downgraded: "疑似降级",
  suspect: "存疑",
  unknown: "未给出结论",
};

const PASS_VERDICT_RE = /^(authentic|verified_live|pass)$/;
const ALERT_VERDICT_RE = /^(fake|downgraded|suspect|fail|failed)$/;

const LANE_META: Record<string, { label: string; cls: string }> = {
  standard: {
    label: "常规",
    cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/70 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  },
  caveat: {
    label: "特惠",
    cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
  },
  welfare: {
    label: "免费",
    cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  },
};

const CAVEAT_ZH: Record<string, string> = {
  reverse: "疑似逆向/非官渠",
  unofficial: "非官方直连",
  rate_limit: "并发受限",
  ratelimit: "并发受限",
  limited: "额度受限",
  no_cache: "无上下文缓存",
  promo: "活动特惠",
  vip: "需指定等级",
  unstable: "波动偏高",
  slow: "响应偏慢",
  cc: "限特定客户端",
  azure: "Azure 渠道",
};

const TIER_META: Record<string, { label: string; cls: string }> = {
  tier1_verified: {
    label: "严选",
    cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900/70",
  },
  tier2_indexed: {
    label: "已收录",
    cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
  },
  tier3_caution: {
    label: "观察",
    cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900/70",
  },
};

const queuedEnrichSites = new Map<string, { tier?: string; etaHint?: string }>();

function formatCaveatZh(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  const lower = clean.toLowerCase();
  if (CAVEAT_ZH[lower]) return CAVEAT_ZH[lower];
  for (const [k, v] of Object.entries(CAVEAT_ZH)) {
    if (lower === k || lower.includes(k)) {
      if (/[\u4e00-\u9fff]/.test(clean)) return clean;
      return v;
    }
  }
  return clean;
}

function fmtRatio(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "1";
  return String(Number(v.toFixed(3)));
}

function fmtAgeZh(days?: number | null): string | null {
  if (days == null || !Number.isFinite(days) || days <= 0) return null;
  if (days >= 365) return `站龄 ${(days / 365).toFixed(1)} 年`;
  if (days >= 30) return `站龄 ${Math.round(days / 30)} 个月`;
  return `站龄 ${Math.round(days)} 天`;
}

function fmtTrafficRankZh(rank?: number | null): string | null {
  if (rank == null || !Number.isFinite(rank) || rank <= 0) return null;
  if (rank < 10000) return `全球 Top ${rank.toLocaleString()}`;
  if (rank < 1_000_000) return `全球 Top ${Math.round(rank / 10000)}万`;
  return null;
}

function fmtPriceVsOfficial(price: number | null | undefined, official: number | null | undefined): {
  text: string;
  tone: "save" | "same" | "high";
} | null {
  if (price == null || official == null || !Number.isFinite(price) || !Number.isFinite(official) || official <= 0) {
    return null;
  }
  if (price === 0) return { text: "免费", tone: "save" };
  const pct = savingsPct(price, official);
  if (pct == null) return null;
  if (pct > 0) return { text: `省${Math.min(99, pct)}%`, tone: "save" };
  if (pct === 0) return { text: "同官网", tone: "same" };
  return { text: `高${Math.abs(pct)}%`, tone: "high" };
}

function formatUtcAbsolute(iso?: string | null): string | null {
  const ts = parseIsoUtcMs(iso);
  if (ts == null) return null;
  const d = new Date(ts);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi} UTC`;
}

function describeTimestamp(
  value?: string | null,
  ttlHours = 48,
): {
  state: "fresh" | "stale" | "expired" | "future" | "missing";
  text: string;
  shortText: string;
  badgeText: string | null;
  badgeCls: string;
  isCurrentValid: boolean;
} {
  const f = classifyTimestampFreshness(value, {
    staleAfterHours: Math.min(24, ttlHours / 2),
    expiredAfterHours: ttlHours,
  });
  const rel = formatRelativeTime(value);
  const abs = formatUtcAbsolute(value);
  if (f.state === "future") {
    return {
      state: "future",
      text: abs ? `时间戳异常（${abs}）` : "时间戳异常",
      shortText: "时间戳异常",
      badgeText: "时间戳异常",
      badgeCls:
        "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-300",
      isCurrentValid: false,
    };
  }
  if (f.state === "missing") {
    return {
      state: "missing",
      text: "时间未知",
      shortText: "时间未知",
      badgeText: "时间未知",
      badgeCls:
        "border-slate-200 bg-slate-100 text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400",
      isCurrentValid: false,
    };
  }
  if (f.state === "expired") {
    return {
      state: "expired",
      text: rel && abs ? `${rel}（${abs}）` : abs || "历史记录",
      shortText: rel || "历史",
      badgeText: "历史",
      badgeCls:
        "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
      isCurrentValid: false,
    };
  }
  if (f.state === "stale") {
    return {
      state: "stale",
      text: rel && abs ? `${rel}（${abs}）` : abs || rel || "近期",
      shortText: rel || "近期",
      badgeText: null,
      badgeCls:
        "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-300",
      isCurrentValid: true,
    };
  }
  return {
    state: "fresh",
    text: rel && abs ? `${rel}（${abs}）` : abs || rel || "刚刚更新",
    shortText: rel || "刚刚",
    badgeText: null,
    badgeCls:
      "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300",
    isCurrentValid: true,
  };
}

function modelKey(value?: string | null) {
  return (value || "").trim().toLowerCase();
}

function stationReports(row: MarketRow, details?: SiteDetails) {
  const reports = new Map<string, VerifReportItem>();
  const add = (report: VerifReportItem) => {
    const key = JSON.stringify([report.modelSlug, report.tier, report.sourceName, report.verifiedAt, report.verdict]);
    const previous = reports.get(key);
    reports.set(key, {
      ...report,
      sourceUrl: report.sourceUrl || previous?.sourceUrl || null,
      summary: report.summary || previous?.summary || null,
      cacheHitRate: report.cacheHitRate ?? previous?.cacheHitRate,
      iqPassed: report.iqPassed ?? previous?.iqPassed,
      iqTotal: report.iqTotal ?? previous?.iqTotal,
      groupName: report.groupName ?? previous?.groupName ?? null,
      protocol: report.protocol ?? previous?.protocol ?? null,
      testMethod: report.testMethod ?? previous?.testMethod ?? null,
      ttlHours: report.ttlHours ?? previous?.ttlHours ?? null,
      scope: report.scope ?? previous?.scope,
      checks: report.checks ?? previous?.checks,
    });
  };
  for (const report of row.verifReports ?? []) add(report);
  for (const report of details?.verifications ?? []) add({ ...report, sourceUrl: report.proofUrl ?? null });
  const latest = details?.latestVerification;
  if (latest) add({ ...latest, sourceUrl: latest.proofUrl ?? null });
  return Array.from(reports.values());
}

function deriveMissingEnrichFields(dossier: StationDossier | null | undefined, hasGroups: boolean): string[] {
  const missing: string[] = [];
  if (!dossier || dossier.minTopupCny == null || !dossier.payMethods || dossier.payMethods.length === 0) {
    missing.push("min_topup");
  }
  if (!dossier || !dossier.supportGrade || dossier.supportGrade === "NONE") {
    missing.push("support");
  }
  if (!dossier || !dossier.noticeExcerpt) {
    missing.push("notice");
  }
  if (!hasGroups) {
    missing.push("groups");
  }
  return missing;
}

function supportBadge(grade?: StationDossier["supportGrade"]): { label: string; cls: string } {
  if (grade === "FULL") {
    return {
      label: "客服完备",
      cls: "border-emerald-200/85 bg-emerald-50/75 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/45 dark:text-emerald-300",
    };
  }
  if (grade === "BASIC") {
    return {
      label: "有人工客服",
      cls: "border-blue-200/80 bg-blue-50/70 text-blue-700 dark:border-blue-900/70 dark:bg-blue-950/45 dark:text-blue-300",
    };
  }
  if (grade === "DOCS_ONLY") {
    return {
      label: "仅文档/无人工",
      cls: "border-amber-200/80 bg-amber-50/70 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/45 dark:text-amber-300",
    };
  }
  return {
    label: "未见客服",
    cls: "border-rose-200/80 bg-rose-50/70 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/45 dark:text-rose-300",
  };
}

function ReportItemRow({ item }: { item: VerifReportItem }) {
  const knownModel = item.modelSlug && modelKey(item.modelSlug) !== "unknown";
  const verdict = modelKey(item.verdict);
  const isAlert = ALERT_VERDICT_RE.test(verdict);
  const isPass = PASS_VERDICT_RE.test(verdict);
  const ttlHours = item.ttlHours != null && Number.isFinite(item.ttlHours) && item.ttlHours > 0 ? item.ttlHours : 48;
  const timeInfo = describeTimestamp(item.verifiedAt, ttlHours);
  const isCurrentPass = isPass && timeInfo.isCurrentValid;
  const sourceUrl = item.sourceUrl?.trim();

  const verdictBadgeCls = isAlert
    ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-300"
    : isCurrentPass
      ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300"
      : "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300";

  const verdictText =
    isPass && !timeInfo.isCurrentValid
      ? `${VERDICTS[verdict] || item.verdict}（非当前）`
      : VERDICTS[verdict] || item.verdict || "未给出结论";

  return (
    <li className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2 space-y-1 dark:border-slate-800 dark:bg-slate-900/60">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="font-semibold text-[11.5px] text-slate-800 dark:text-slate-100">
            {item.sourceName || "来源未记录"}
          </span>
          <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-[0.5px] text-[10px] font-semibold ${verdictBadgeCls}`}>
            {isAlert ? (
              <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
            ) : isCurrentPass ? (
              <CheckCircle2 className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <Clock className="h-2.5 w-2.5 shrink-0" />
            )}
            {verdictText}
          </span>
          {timeInfo.badgeText && (
            <span className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-[0.5px] text-[10px] font-medium ${timeInfo.badgeCls}`}>
              {timeInfo.state === "future" && <AlertTriangle className="h-2.5 w-2.5 shrink-0" />}
              {timeInfo.badgeText}
            </span>
          )}
        </div>
        {sourceUrl?.startsWith("https://") && (
          <a
            className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            原始报告 <ExternalLink className="h-2.5 w-2.5" />
          </a>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 tnum">
        <span className="font-mono text-slate-700 dark:text-slate-300">
          {knownModel ? item.modelSlug : "站级 · 型号未记录"}
        </span>
        <span>·</span>
        <span>分组：{item.groupName || "未记录"}</span>
        {item.protocol && (
          <>
            <span>·</span>
            <span className="font-mono">{item.protocol}</span>
          </>
        )}
        <span>·</span>
        <span className={timeInfo.state === "future" ? "font-medium text-rose-600 dark:text-rose-400" : undefined}>
          {timeInfo.text}
        </span>
      </div>

      {(item.iqPassed != null || item.ttftMs != null || item.tps != null || item.cacheHitRate != null || item.uptime24h != null) && (
        <div className="flex flex-wrap items-center gap-1 pt-0.5 tnum">
          {item.iqPassed != null && item.iqTotal != null && item.iqTotal > 0 && (
            <span className="rounded bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-950 dark:text-slate-200 dark:ring-slate-700">
              题目 {item.iqPassed}/{item.iqTotal}
            </span>
          )}
          {item.ttftMs != null && item.ttftMs > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-950 dark:text-slate-200 dark:ring-slate-700">
              <Zap className="h-2.5 w-2.5 text-blue-500" />
              首字 {item.ttftMs}ms
            </span>
          )}
          {item.tps != null && (
            <span className="rounded bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-950 dark:text-slate-200 dark:ring-slate-700">
              {item.tps} tok/s
            </span>
          )}
          {item.cacheHitRate != null && (
            <span className="rounded bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-950 dark:text-slate-200 dark:ring-slate-700">
              缓存命中 {Math.round(item.cacheHitRate * 100)}%
            </span>
          )}
          {item.uptime24h != null && (
            <span className="rounded bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-950 dark:text-slate-200 dark:ring-slate-700">
              24h 在线 {item.uptime24h}%
            </span>
          )}
        </div>
      )}

      {item.summary && (
        <p className="text-[11px] leading-snug text-slate-600 dark:text-slate-300">{item.summary}</p>
      )}
    </li>
  );
}

export function MarketStationDetails({
  row,
  model,
  focus,
  onTagClick,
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
  const [gatesExpanded, setGatesExpanded] = useState(focus === "passport");
  const [enrichSubmitting, setEnrichSubmitting] = useState(false);
  const [enrichQueued, setEnrichQueued] = useState(() => queuedEnrichSites.has(siteId));

  useEffect(() => {
    setSelectedQuoteKey(null);
    setNoticeExpanded(false);
    setEnrichQueued(queuedEnrichSites.has(siteId));
  }, [siteId, modelSlug, row.quote.groupName]);

  useEffect(() => {
    if (focus === "passport") setGatesExpanded(true);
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
    enabled: canQuery,
    staleTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const rowDetail = rowDetailQuery.data;
  const details = siteDetailQuery.data?.ok ? siteDetailQuery.data : undefined;
  const dossier: StationDossier | undefined = row.dossier ?? details?.station?.dossier ?? undefined;
  const passport = row.passport ?? details?.passport;
  const guarded = isRateGuarded(passport);
  const rateGate = passport?.gates?.find((g) => g.key === "rate");
  const rateExpired = Boolean(truth.rateExpired || rateGate?.expired);

  // Merge row-detail quotes with fallback from the table row so pricing renders instantly with zero flicker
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

  // Enrich each group with exact station description + caveats + channel tags (eliminating duplicate group tables)
  const groupInfoMap = useMemo(() => {
    const map = new Map<
      string,
      { desc?: string; caveats?: string[]; channelTags?: ChannelTagId[] }
    >();
    for (const g of dossier?.groupSummary ?? []) {
      map.set(g.group.toLowerCase(), {
        desc: g.desc ?? undefined,
        channelTags: g.channelTags,
      });
    }
    for (const g of row.modelGroups ?? []) {
      const prev = map.get(g.group.toLowerCase());
      map.set(g.group.toLowerCase(), {
        desc: g.desc ?? prev?.desc,
        channelTags: (g.channelTags && g.channelTags.length > 0 ? g.channelTags : prev?.channelTags) ?? [],
      });
    }
    for (const g of rowDetail?.groups ?? []) {
      const prev = map.get(g.name.toLowerCase());
      map.set(g.name.toLowerCase(), {
        desc: g.desc ?? prev?.desc,
        caveats: g.caveats,
        channelTags: prev?.channelTags ?? [],
      });
    }
    return map;
  }, [dossier?.groupSummary, row.modelGroups, rowDetail?.groups]);

  const activeGroupName = selectedQuote?.groupName || row.quote.groupName || "default";
  const activeGroupInfo = groupInfoMap.get(activeGroupName.toLowerCase());
  const isSelectedPerCall =
    selectedQuote != null &&
    (selectedQuote.kind === "call" || (selectedQuote.callCny != null && selectedQuote.inputCny == null));

  const official = rowDetail?.official ?? {
    inCny: model.officialInCny ?? null,
    outCny: model.officialOutCny ?? null,
    cacheCny: model.officialCacheCny ?? null,
  };

  const inDiff = guarded ? null : fmtPriceVsOfficial(selectedQuote?.inputCny, official.inCny);
  const outDiff = guarded ? null : fmtPriceVsOfficial(selectedQuote?.outputCny, official.outCny);
  const cacheDiff = guarded ? null : fmtPriceVsOfficial(selectedQuote?.cacheCny, official.cacheCny);

  const effectiveTopup = rowDetail?.station?.topupPrice ?? row.topupPrice;
  const topupNote = rowDetail?.station?.topupNote ?? details?.station?.topupNote;
  const offPct = rowDetail?.station?.offPct ?? details?.station?.offPct;
  const minTopup = dossier?.minTopupCny ?? row.minTopupCny;
  const payFull = formatPayMethods(dossier?.payMethods ?? passport?.payMethods, 6);
  const hasAnthropic = Boolean(rowDetail?.station?.hasAnthropic ?? row.hasAnthropic);
  const effectiveChannelTags =
    (row.channelTags && row.channelTags.length > 0 ? row.channelTags : dossier?.channelTags) ?? [];

  const priceTrend = useMemo(() => {
    const hist = rowDetail?.priceHistory?.filter((p) => p.day && Number.isFinite(p.price)) ?? [];
    if (hist.length < 2) return null;
    const first = hist[0]!;
    const last = hist[hist.length - 1]!;
    if (!first.price) return null;
    const deltaPct = Math.round(((last.price - first.price) / first.price) * 100);
    return { days: hist.length, firstDay: first.day, lastDay: last.day, firstPrice: first.price, lastPrice: last.price, deltaPct };
  }, [rowDetail?.priceHistory]);

  // Verification & observations (strictly model-isolated + 48h TTL)
  const targetKeys = useMemo(
    () => new Set([modelSlug, model.canonical].map(modelKey).filter((k) => k && k !== "unknown")),
    [modelSlug, model.canonical],
  );
  const matchesTargetModel = (name?: string | null) => targetKeys.has(modelKey(name));
  const allReports = useMemo(() => stationReports(row, details), [row, details]);
  const matchingReports = useMemo(
    () => allReports.filter((r) => matchesTargetModel(r.modelSlug)),
    [allReports, targetKeys],
  );
  const otherReports = useMemo(
    () => allReports.filter((r) => !matchesTargetModel(r.modelSlug)),
    [allReports, targetKeys],
  );
  const observations = details?.observations;
  const spots = useMemo(
    () => (observations?.spots ?? []).filter((s) => matchesTargetModel(s.model_slug)),
    [observations?.spots, targetKeys],
  );
  const perf = observations?.publicTelemetry?.perfByModel?.find((item) => matchesTargetModel(item.model));

  const latestDay = useMemo(
    () =>
      details?.recentHealthDays
        ?.filter((d) => d.dayUtc && d.checksTotal > 0)
        .sort((a, b) => b.dayUtc.localeCompare(a.dayUtc))[0],
    [details?.recentHealthDays],
  );

  // Derive concise verification status for the 3-tile KPI strip
  const verifKpi = useMemo(() => {
    const alertReport = matchingReports.find((r) => ALERT_VERDICT_RE.test(modelKey(r.verdict)));
    if (alertReport) {
      return {
        label: VERDICTS[modelKey(alertReport.verdict)] || "存在异常",
        sub: alertReport.sourceName || "实测预警",
        tone: "rose" as const,
        hasAlert: true,
        alertSummary: `${alertReport.sourceName || "独立报告"} 判定 ${VERDICTS[modelKey(alertReport.verdict)] || alertReport.verdict}${alertReport.summary ? `：${alertReport.summary}` : ""}`,
      };
    }
    const freshPass = matchingReports.find((r) => {
      if (!PASS_VERDICT_RE.test(modelKey(r.verdict))) return false;
      const ttl = r.ttlHours != null && Number.isFinite(r.ttlHours) && r.ttlHours > 0 ? r.ttlHours : 48;
      return describeTimestamp(r.verifiedAt, ttl).isCurrentValid;
    });
    if (freshPass) {
      const ttl = freshPass.ttlHours != null && Number.isFinite(freshPass.ttlHours) && freshPass.ttlHours > 0 ? freshPass.ttlHours : 48;
      return {
        label: "实测通过",
        sub: `${freshPass.sourceName || "报告"} · ${describeTimestamp(freshPass.verifiedAt, ttl).shortText}`,
        tone: "emerald" as const,
        hasAlert: false,
        alertSummary: null,
      };
    }
    if (matchingReports.length > 0) {
      const first = matchingReports[0]!;
      const t = describeTimestamp(first.verifiedAt, first.ttlHours || 48);
      return {
        label: t.state === "future" ? "时间异常" : "仅历史记录",
        sub: `${first.sourceName || "报告"} · ${t.shortText}`,
        tone: t.state === "future" ? ("rose" as const) : ("slate" as const),
        hasAlert: false,
        alertSummary: null,
      };
    }
    if (spots.length > 0) {
      const s = spots[0]!;
      const ok = s.ok !== 0 && s.passed !== 0;
      return {
        label: ok ? "有抽测记录" : "抽测未通过",
        sub: `${spots.length} 条 · ${describeTimestamp(s.observed_at, 48).shortText}`,
        tone: ok ? ("blue" as const) : ("rose" as const),
        hasAlert: false,
        alertSummary: null,
      };
    }
    return {
      label: "暂无实测",
      sub: "仅公开报价",
      tone: "slate" as const,
      hasAlert: false,
      alertSummary: null,
    };
  }, [matchingReports, spots]);

  // Links & actions
  const detailHref = useMemo(() => {
    const params = new URLSearchParams({ model: modelSlug });
    if (activeGroupName) params.set("group", activeGroupName);
    return `${row.siteToken ? "/s" : "/site"}/${encodeURIComponent(siteId)}?${params}`;
  }, [row.siteToken, siteId, modelSlug, activeGroupName]);

  const setupHref = useMemo(() => {
    const qs = new URLSearchParams();
    qs.set("mode", row.isSelfOperated ? "onekey" : "custom");
    if (row.name) qs.set("name", row.name);
    if (!isMaskedDomain(row.domain)) qs.set("baseUrl", `https://${row.domain}`);
    qs.set("model", modelSlug);
    if (rawModelName) qs.set("rawModel", rawModelName);
    if (activeGroupName && activeGroupName.toLowerCase() !== "default") {
      qs.set("group", activeGroupName);
    }
    if (modelSlug.toLowerCase().includes("claude") && hasAnthropic) {
      qs.set("protocol", "anthropic");
    }
    return `/setup?${qs.toString()}`;
  }, [row.isSelfOperated, row.name, row.domain, modelSlug, rawModelName, activeGroupName, hasAnthropic]);

  const startKeyTest = () =>
    appStore.openKeyTester(
      siteId,
      row.name,
      isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
      {
        model: modelSlug,
        rawModel: rawModelName || undefined,
        group: activeGroupName || undefined,
        protocol: modelSlug.toLowerCase().includes("claude") && hasAnthropic ? "anthropic" : "openai",
      },
    );

  const handleCopyModel = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(rawModelName).then(() => {
        setCopiedModel(true);
        window.setTimeout(() => setCopiedModel(false), 1600);
      });
    }
  };

  const missingEnrichFields = deriveMissingEnrichFields(dossier, quotes.length > 0);
  const handleRequestEnrich = async () => {
    if (!canQuery || enrichSubmitting || enrichQueued || missingEnrichFields.length === 0) return;
    setEnrichSubmitting(true);
    try {
      const res = await requestSiteEnrich(siteId, missingEnrichFields);
      queuedEnrichSites.set(siteId, { tier: res.tier, etaHint: res.etaHint });
      setEnrichQueued(true);
    } catch {
      // Keep quiet on transient error; user can retry
    } finally {
      setEnrichSubmitting(false);
    }
  };

  const quoteTimeInfo = describeTimestamp(row.quote.fetchedAt, 48);
  const rateProbeTimeInfo = rateGate?.probedAt ? describeTimestamp(rateGate.probedAt, 168) : null;
  const mirrors = rowDetail?.mirrors ?? [];
  const otherFlagships = useMemo(
    () =>
      (details?.flagshipQuotes ?? [])
        .filter((q) => modelKey(q.modelSlug) !== modelKey(modelSlug))
        .slice(0, 6),
    [details?.flagshipQuotes, modelSlug],
  );

  // Site credibility inline facts (only real non-null data)
  const siteFacts = useMemo(() => {
    const items: string[] = [];
    const age = fmtAgeZh(row.domainAgeDays ?? details?.station?.domainAgeDays);
    if (age) items.push(age);
    const rank = fmtTrafficRankZh(row.trafficRank ?? details?.station?.trafficRank);
    if (rank) items.push(rank);
    const mc = row.modelCount ?? details?.station?.modelCount;
    if (mc != null && mc > 0) items.push(`${mc} 款模型`);
    if (row.reviewCount != null && row.reviewCount > 0 && row.reviewAvg != null) {
      items.push(`★ ${row.reviewAvg.toFixed(1)} (${row.reviewCount}评)`);
    }
    return items;
  }, [row.domainAgeDays, row.trafficRank, row.modelCount, row.reviewCount, row.reviewAvg, details?.station]);

  const truthRangeText = useMemo(() => {
    const parts: string[] = [];
    if (truth.rawUsdIn != null) {
      parts.push(`原站标价 输入 $${truth.rawUsdIn}/M${truth.rawUsdOut != null ? ` · 输出 $${truth.rawUsdOut}/M` : ""}`);
    }
    const [inLo, inHi] = truth.cnyInRange ?? [];
    if (inLo != null && inHi != null) {
      const [outLo, outHi] = truth.cnyOutRange ?? [];
      parts.push(
        `折合区间：输入 ${fmtMoney(inLo)}–${fmtMoney(inHi)}${
          outLo != null && outHi != null ? ` · 输出 ${fmtMoney(outLo)}–${fmtMoney(outHi)}` : ""
        }`,
      );
    }
    return parts.join("；");
  }, [truth]);

  const tierMeta = row.curationTier ? TIER_META[row.curationTier] : undefined;
  const supBadge = supportBadge(dossier?.supportGrade ?? passport?.supportGrade);
  const activeLane = selectedQuote
    ? (LANE_META[selectedQuote.lane] ?? {
        label: selectedQuote.lane || "其他",
        cls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
      })
    : null;

  const rateGradeText =
    guarded
      ? "待核"
      : rateExpired
        ? "已过期"
        : passport?.rateGrade === "L-A"
          ? "L-A 实扣"
          : passport?.rateGrade === "L-B"
            ? "L-B 已核"
            : passport?.rateGrade === "L-C"
              ? "L-C 自报"
              : null;

  const rateGradeTip =
    guarded
      ? "充值汇率未核实，已屏蔽单一折算价"
      : rateExpired
        ? "充值汇率核验已超过有效期，请以站内实充为准"
        : passport?.rateGrade === "L-A"
          ? "L-A：已通过实扣账单核实充值汇率"
          : passport?.rateGrade === "L-B"
            ? "L-B：公告或多源交叉确认汇率"
            : passport?.rateGrade === "L-C"
              ? "L-C：接口自报汇率，尚未经实扣账单核实"
              : undefined;

  const sampleText =
    truth.uptimeSamples === 0
      ? "0 次 · 未测"
      : truth.uptimeSamples != null && truth.uptimeSamples > 0
        ? `${truth.uptimeSamples} 格 · 站级HTTP`
        : "样本未知";

  const protocols = row.quote.protocols ?? [];
  const caveatsList = (activeGroupInfo?.caveats ?? []).map(formatCaveatZh).filter(Boolean);
  const activeGroupDesc =
    activeGroupInfo?.desc && activeGroupInfo.desc.trim() !== activeGroupName ? activeGroupInfo.desc.trim() : "";
  const isRedundantTopupNote = Boolean(topupNote && topupNote.replace(/\s+/g, "").includes("=$1"));
  const isPositiveTier = row.curationTier === "tier1_verified";
  const filteredCurationReasons = (row.curationReasons ?? []).filter((reason) => {
    if (matchingReports.length === 0 && spots.length === 0 && /尚未.*实测|未单独实测/.test(reason)) {
      return false;
    }
    return true;
  });

  return (
    <section
      aria-label={`${row.name}站点详情`}
      className="min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white text-left text-xs text-slate-600 shadow-sm ring-1 ring-blue-500/10 [overflow-wrap:anywhere] dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
    >
      {/* 1. UNIFIED SINGLE HEADER BAR */}
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 md:flex-nowrap dark:border-slate-800 dark:bg-slate-900/60">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
              {row.name || row.domain}
            </h3>
            {tierMeta && (
              <span className={`inline-flex items-center rounded px-1.5 py-[1px] text-[10px] font-semibold ${tierMeta.cls}`}>
                {tierMeta.label}
              </span>
            )}
            {dossier?.systemLabel && (
              <span className="inline-flex items-center gap-0.5 rounded border border-slate-200/90 bg-white px-1.5 py-[1px] font-mono text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <Server className="h-2.5 w-2.5 text-slate-400" />
                {dossier.systemLabel}
              </span>
            )}
            {siteFacts.length > 0 && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400 tnum">
                {siteFacts.join(" · ")}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={handleCopyModel}
              title={`点击复制调用模型名：${rawModelName}`}
              className="inline-flex items-center gap-1 rounded border border-slate-200/85 bg-white px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700"
            >
              <span className="text-slate-400 font-sans">调用名</span>
              <span>{rawModelName}</span>
              {copiedModel ? (
                <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Copy className="h-2.5 w-2.5 text-slate-400" />
              )}
            </button>

            {protocols.length > 0 && (
              <div className="inline-flex flex-wrap items-center gap-1">
                {protocols.map((proto) => (
                  <span
                    key={proto}
                    className="rounded bg-white px-1.5 py-[1px] font-mono text-[10px] font-medium text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                  >
                    {proto}
                  </span>
                ))}
              </div>
            )}

            {hasAnthropic && (
              <span className="rounded bg-indigo-50 px-1.5 py-[1px] text-[10px] font-semibold text-indigo-700 ring-1 ring-indigo-200/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-900/70">
                Claude Code 原生
              </span>
            )}

            {effectiveChannelTags.length > 0 && (
              <ChannelTagBadges tags={effectiveChannelTags} max={4} compact onTagClick={onTagClick} />
            )}
          </div>
        </div>

        <div className="rp-no-print flex flex-wrap items-center gap-1.5 shrink-0">
          <SmartGateActionButton
            passport={passport}
            domain={row.domainMasked || row.domain}
            siteToken={row.siteToken}
            name={row.name}
            compact
            onOpenPreview={onPreview}
            onOpenCompanion={onPreview}
            onOpenOutbound={onOutbound}
          />
          <Link
            href={setupHref}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
          >
            <Terminal className="h-3 w-3 text-slate-400" />
            配客户端
          </Link>
          <button
            type="button"
            onClick={startKeyTest}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
          >
            <KeyRound className="h-3 w-3 text-blue-500" />
            Key 实测
          </button>
          {canQuery ? (
            <Link
              href={detailHref}
              className="inline-flex items-center gap-0.5 rounded-md px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50/70 dark:text-blue-400 dark:hover:bg-blue-950/40"
            >
              完整档案 <ArrowUpRight className="h-3 w-3" />
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => appStore.openAuthGate("登录后即可查看站点完整档案、全模型报价与真实地址", "register")}
              className="inline-flex items-center gap-0.5 rounded-md bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100/80 dark:bg-blue-950/50 dark:text-blue-300"
            >
              登录看档案
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="收起详情"
            title="收起详情"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* 2. CONDITIONAL RISK / GUARD BANNER (only shown when real risk exists) */}
      {guarded && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-amber-200/85 bg-amber-50/85 px-3.5 py-2 text-[11px] font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/45 dark:text-amber-200">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            <strong>汇率未核实（L-D 拦截）：</strong>
            {rateGate?.summary ||
              (passport?.rateFlag === "USD_FX_CONFLICT"
                ? "标美元/汇率冲突，疑似按美元实汇充值"
                : "充值系数未核实，已屏蔽单一折算人民币价")}
            {truthRangeText ? ` — ${truthRangeText}` : ""}
          </span>
        </div>
      )}

      {verifKpi.hasAlert && verifKpi.alertSummary && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-rose-200/85 bg-rose-50/80 px-3.5 py-2 text-[11px] font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
          <span>{verifKpi.alertSummary}</span>
        </div>
      )}

      {/* Quiet error retry bar only on fetch failure */}
      {canQuery && (rowDetailQuery.isError || siteDetailQuery.isError) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200/70 bg-rose-50/50 px-3.5 py-1.5 text-[11px] text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300"
        >
          <span>部分明细加载失败，当前展示列表已缓存数据。</span>
          <button
            type="button"
            onClick={() => {
              void rowDetailQuery.refetch();
              void siteDetailQuery.refetch();
            }}
            className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-semibold ring-1 ring-rose-200 hover:bg-rose-50 dark:bg-slate-900 dark:ring-rose-800"
          >
            <RefreshCw className="h-3 w-3" /> 重试
          </button>
        </div>
      )}

      {/* 3. MAIN 12-COL DECISION BODY: Left 7 = Pricing + Groups + Onboarding | Right 5 = Trust + Evidence + Notice + Flagships */}
      <div className="grid grid-cols-1 divide-y divide-slate-200/80 md:grid-cols-12 md:divide-x md:divide-y-0 dark:divide-slate-800">
        {/* LEFT 7 COLS: Money, Channels & How to Start */}
        <div className="min-w-0 divide-y divide-slate-100 md:col-span-7 dark:divide-slate-800/80">
          {/* Section A: Unit Price Truth & Group Switcher */}
          <div
            className={`p-3.5 space-y-3 ${
              focus === "price" ? "bg-blue-50/20 dark:bg-blue-950/10" : ""
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <SlidersHorizontal className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <h4 className="text-[12.5px] font-semibold text-slate-900 dark:text-slate-100">
                  真实单价与线路
                </h4>
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  {model.displayName || modelSlug}
                </span>
                {selectedQuote && activeLane && (
                  <span className={`inline-flex items-center rounded px-1.5 py-[1px] text-[10px] font-semibold ${activeLane.cls}`}>
                    {selectedQuote.groupName} · {activeLane.label} · ×{fmtRatio(selectedQuote.groupRatio)}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {rowDetailQuery.isFetching && (
                  <RefreshCw className="h-3 w-3 animate-spin text-slate-400" />
                )}
                {!guarded && priceTrend && (
                  <span
                    className={`inline-flex items-center gap-0.5 rounded px-1.5 py-[1px] text-[10.5px] font-semibold tnum ${
                      priceTrend.deltaPct < 0
                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : priceTrend.deltaPct > 0
                          ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                          : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                    }`}
                    title={`${priceTrend.firstDay} ${fmtMoney(priceTrend.firstPrice)} → ${priceTrend.lastDay} ${fmtMoney(priceTrend.lastPrice)} / 百万 Token`}
                  >
                    {priceTrend.deltaPct < 0 ? (
                      <>
                        <TrendingDown className="h-3 w-3" /> {priceTrend.days}天降{Math.abs(priceTrend.deltaPct)}%
                      </>
                    ) : priceTrend.deltaPct > 0 ? (
                      <>
                        <TrendingUp className="h-3 w-3" /> {priceTrend.days}天涨{priceTrend.deltaPct}%
                      </>
                    ) : (
                      <>{priceTrend.days}天价稳</>
                    )}
                  </span>
                )}
              </div>
            </div>

            {/* 4-Column Crisp Unit-Price Metric Strip (Zero Monthly Fee Nonsense) */}
            {selectedQuote && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 tnum">
                {isSelectedPerCall ? (
                  <div className="col-span-2 rounded-lg border border-indigo-200/80 bg-indigo-50/40 px-3 py-2 dark:border-indigo-900/60 dark:bg-indigo-950/25">
                    <div className="flex items-center justify-between text-[10.5px] text-slate-500 dark:text-slate-400">
                      <span>按次实付单价</span>
                      {!guarded && selectedQuote.callCny != null && selectedQuote.callCny > 0 && (
                        <span className="font-medium text-indigo-700 dark:text-indigo-300">
                          ¥10 ≈ {Math.floor(10 / selectedQuote.callCny).toLocaleString()} 次
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-[17px] font-bold tracking-tight text-indigo-700 dark:text-indigo-300">
                      {guarded ? "汇率待核" : `${fmtMoney(selectedQuote.callCny)}/次`}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex items-center justify-between gap-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                        <span>输入 / 百万</span>
                        {inDiff && (
                          <span
                            className={`font-semibold ${
                              inDiff.tone === "save"
                                ? "text-emerald-700 dark:text-emerald-400"
                                : inDiff.tone === "high"
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-slate-500"
                            }`}
                          >
                            {inDiff.text}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[16px] font-bold leading-none tracking-tight text-slate-900 dark:text-white">
                        {guarded ? "—" : fmtMoney(selectedQuote.inputCny)}
                      </div>
                      <div className="mt-1 text-[10px] text-slate-400">
                        {official.inCny != null ? `官网 ${fmtMoney(official.inCny)}` : "每百万输入"}
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex items-center justify-between gap-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                        <span>输出 / 百万</span>
                        {outDiff && (
                          <span
                            className={`font-semibold ${
                              outDiff.tone === "save"
                                ? "text-emerald-700 dark:text-emerald-400"
                                : outDiff.tone === "high"
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-slate-500"
                            }`}
                          >
                            {outDiff.text}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[16px] font-bold leading-none tracking-tight text-slate-900 dark:text-white">
                        {guarded ? "—" : fmtMoney(selectedQuote.outputCny)}
                      </div>
                      <div className="mt-1 text-[10px] text-slate-400">
                        {official.outCny != null ? `官网 ${fmtMoney(official.outCny)}` : "每百万输出"}
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900/60">
                      <div className="flex items-center justify-between gap-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                        <span>缓存读取</span>
                        {cacheDiff && (
                          <span
                            className={`font-semibold ${
                              cacheDiff.tone === "save"
                                ? "text-blue-600 dark:text-blue-400"
                                : cacheDiff.tone === "high"
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-slate-500"
                            }`}
                          >
                            {cacheDiff.text}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[16px] font-bold leading-none tracking-tight text-slate-900 dark:text-white">
                        {guarded
                          ? "—"
                          : selectedQuote.cacheCny != null
                            ? fmtMoney(selectedQuote.cacheCny)
                            : "未公开"}
                      </div>
                      <div className="mt-1 text-[10px] text-slate-400">
                        {official.cacheCny != null ? `官网 ${fmtMoney(official.cacheCny)}` : "命中读取价"}
                      </div>
                    </div>
                  </>
                )}

                <div
                  className={`rounded-lg border px-2.5 py-2 ${
                    isSelectedPerCall ? "col-span-2" : ""
                  } ${
                    guarded || rateExpired
                      ? "border-amber-200/90 bg-amber-50/55 dark:border-amber-900/60 dark:bg-amber-950/30"
                      : "border-slate-200/80 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-900/60"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                    <span className="whitespace-nowrap">充值折算</span>
                    {rateGradeText && (
                      <span
                        title={rateGradeTip}
                        className={`shrink-0 whitespace-nowrap font-semibold ${
                          guarded || rateExpired
                            ? "text-amber-700 dark:text-amber-400"
                            : passport?.rateGrade === "L-A" || passport?.rateGrade === "L-B"
                              ? "text-emerald-700 dark:text-emerald-400"
                              : "text-slate-500 dark:text-slate-400"
                        }`}
                      >
                        {rateGradeText}
                      </span>
                    )}
                  </div>
                  <div
                    className={`mt-1 text-[15px] font-bold leading-none tracking-tight ${
                      guarded
                        ? "text-amber-700 dark:text-amber-400"
                        : "text-slate-900 dark:text-white"
                    }`}
                  >
                    {guarded
                      ? "待核实"
                      : effectiveTopup != null && effectiveTopup > 0
                        ? `¥${Number(effectiveTopup.toFixed(2))}=$1`
                        : "未公开"}
                  </div>
                  <div className="mt-1 truncate text-[10px] text-slate-400">
                    分组 ×{fmtRatio(selectedQuote.groupRatio)}
                    {!guarded && offPct != null ? ` · ${fmtDiscountZh(offPct)}` : ""}
                  </div>
                </div>
              </div>
            )}

            {/* Single-Line Pricing Formula & Caveat Note */}
            {selectedQuote && (
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-slate-50/90 px-2.5 py-1.5 text-[11px] text-slate-600 tnum dark:bg-slate-900/70 dark:text-slate-300">
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <span className="font-semibold text-blue-700 dark:text-blue-400">计价</span>
                  {guarded ? (
                    <span>站内标价 × 实际充值汇率（待核）× 分组 ×{fmtRatio(selectedQuote.groupRatio)}</span>
                  ) : effectiveTopup != null && effectiveTopup > 0 ? (
                    <span>
                      标价 × <b className="text-slate-800 dark:text-slate-100">¥{Number(effectiveTopup.toFixed(2))}=$1</b> ×{" "}
                      <b className="text-slate-800 dark:text-slate-100">×{fmtRatio(selectedQuote.groupRatio)}</b> = 实付
                      {topupNote && !isRedundantTopupNote ? `（${topupNote}）` : ""}
                    </span>
                  ) : (
                    <span>标价 × 基准折算 × ×{fmtRatio(selectedQuote.groupRatio)}（未公开充值折价）</span>
                  )}
                  {quotes.length === 1 && activeGroupDesc && (
                    <span className="text-slate-400">· 分组说明：{activeGroupDesc}</span>
                  )}
                  {caveatsList.length > 0 && (
                    <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      {caveatsList.join(" · ")}
                    </span>
                  )}
                </div>
                {rateProbeTimeInfo && (
                  <span className="shrink-0 text-[10px] text-slate-400">
                    汇率核对 {rateProbeTimeInfo.shortText}
                  </span>
                )}
              </div>
            )}

            {/* Unified Interactive Group / Channel Switcher (only shown when >1 groups so single-group stations stay crisp & non-repetitive) */}
            {quotes.length > 1 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200">
                    <Layers className="h-3 w-3 text-blue-500" />
                    <span>可用分组渠道（{quotes.length}）</span>
                  </span>
                  {quotes.length > 1 && (
                    <span className="text-[10.5px] text-slate-400">点击切换分组对比单价与说明</span>
                  )}
                </div>

                <div className="space-y-1">
                  {quotes.map((q) => {
                    const qKey = `${q.groupName}::${q.lane}::${q.kind}`;
                    const isSelected =
                      selectedQuote != null &&
                      `${selectedQuote.groupName}::${selectedQuote.lane}::${selectedQuote.kind}` === qKey;
                    const laneInfo = LANE_META[q.lane] ?? {
                      label: q.lane || "其他",
                      cls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
                    };
                    const gInfo = groupInfoMap.get(q.groupName.toLowerCase());
                    const qTags = "channelTags" in q && Array.isArray(q.channelTags) ? (q.channelTags as ChannelTagId[]) : [];
                    const gTags = qTags.length > 0 ? qTags : (gInfo?.channelTags ?? []);
                    const gDesc = gInfo?.desc && gInfo.desc !== q.groupName ? gInfo.desc.trim() : "";
                    const perCall = q.kind === "call" || (q.callCny != null && q.inputCny == null);
                    const isFree =
                      q.isFree || (q.inputCny === 0 && (q.outputCny == null || q.outputCny === 0));

                    return (
                      <button
                        key={qKey}
                        type="button"
                        onClick={() => setSelectedQuoteKey(qKey)}
                        className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition-colors tnum ${
                          isSelected
                            ? "border-blue-400/90 bg-blue-50/55 text-slate-900 dark:border-blue-600 dark:bg-blue-950/35 dark:text-white"
                            : "border-slate-200/80 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300 dark:hover:bg-slate-900"
                        }`}
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              isSelected ? "bg-blue-600 dark:bg-blue-400" : "bg-slate-300 dark:bg-slate-600"
                            }`}
                          />
                          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                            {q.groupName}
                          </span>
                          <span className={`rounded px-1 py-[0.5px] text-[9.5px] font-medium ${laneInfo.cls}`}>
                            {laneInfo.label}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">×{fmtRatio(q.groupRatio)}</span>
                          {gTags.length > 0 && (
                            <ChannelTagBadges tags={gTags} max={2} compact onTagClick={onTagClick} />
                          )}
                          {gDesc && (
                            <span className="truncate text-[10.5px] text-slate-500 dark:text-slate-400 max-w-[240px]" title={gDesc}>
                              {gDesc}
                            </span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-2 font-mono">
                          <span
                            className={`font-semibold ${
                              guarded
                                ? "text-amber-700 dark:text-amber-400"
                                : isFree
                                  ? "text-emerald-700 dark:text-emerald-400"
                                  : "text-slate-900 dark:text-white"
                            }`}
                          >
                            {guarded
                              ? "待核"
                              : perCall
                                ? `${fmtMoney(q.callCny)}/次`
                                : isFree
                                  ? "免费"
                                  : `入${fmtMoney(q.inputCny)} / 出${fmtMoney(q.outputCny)}`}
                          </span>
                          {!perCall && !guarded && q.cacheCny != null && (
                            <span className="hidden sm:inline text-[10px] text-slate-400">
                              缓{fmtMoney(q.cacheCny)}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Section B: Onboarding, Payment & Support Matrix (1 clean place, zero repetition) */}
          <div className="p-3.5 space-y-2">
            <h4 className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-800 dark:text-slate-100">
              <UserCheck className="h-3.5 w-3.5 text-slate-500" />
              <span>开户门槛 · 支付与售后</span>
            </h4>

            <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-[11px]">
              {/* Col 1: Account & Login */}
              <div className="rounded-lg bg-slate-50/70 px-2.5 py-2 space-y-1 dark:bg-slate-900/55">
                <dt className="text-[10.5px] font-medium text-slate-400">注册与登录</dt>
                <dd className="space-y-1 text-slate-700 dark:text-slate-200">
                  <div className="flex flex-wrap gap-1">
                    {dossier?.selfUseMode && (
                      <span className="rounded bg-rose-100 px-1.5 py-[1px] text-[10px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                        自用站
                      </span>
                    )}
                    {dossier?.registrationEnabled === true && (
                      <span className="rounded bg-emerald-50 px-1.5 py-[1px] text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                        开放注册
                      </span>
                    )}
                    {dossier?.registrationEnabled === false && (
                      <span className="rounded bg-rose-50 px-1.5 py-[1px] text-[10px] font-medium text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
                        暂停注册
                      </span>
                    )}
                    {dossier?.emailVerify === false && (
                      <span className="rounded bg-emerald-50/70 px-1.5 py-[1px] text-[10px] text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                        免邮箱
                      </span>
                    )}
                    {dossier?.emailVerify === true && (
                      <span className="rounded bg-slate-200/70 px-1.5 py-[1px] text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        需邮箱
                      </span>
                    )}
                    {dossier?.turnstile === true && (
                      <span className="rounded bg-amber-50 px-1.5 py-[1px] text-[10px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                        CF人机
                      </span>
                    )}
                    {dossier?.registrationEnabled == null && !dossier?.selfUseMode && (
                      <span className="text-slate-400">注册条件未明</span>
                    )}
                  </div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    登录：{dossier?.oauthProviders?.length ? dossier.oauthProviders.join(" / ") : "账号密码"}
                  </div>
                </dd>
              </div>

              {/* Col 2: Topup, Pay & Perks */}
              <div className="rounded-lg bg-slate-50/70 px-2.5 py-2 space-y-1 dark:bg-slate-900/55">
                <dt className="flex items-center gap-1 text-[10.5px] font-medium text-slate-400">
                  <CreditCard className="h-3 w-3" /> 起充与支付
                </dt>
                <dd className="space-y-1 text-slate-700 dark:text-slate-200 tnum">
                  <div className="font-semibold">
                    {minTopup != null ? `${fmtMoney(minTopup)} 起充` : "起充门槛未公开"}
                  </div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    {payFull || "支付方式未公开"}
                  </div>
                  {(dossier?.checkinEnabled ||
                    dossier?.subscriptionEnabled ||
                    dossier?.webPlayground ||
                    row.supportsInvoice ||
                    row.supportsContract ||
                    row.supportsSla) && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {dossier?.checkinEnabled && (
                        <span className="rounded bg-emerald-50 px-1.5 py-[0.5px] text-[9.5px] font-semibold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                          每日签到
                        </span>
                      )}
                      {dossier?.subscriptionEnabled && (
                        <span className="rounded bg-violet-50 px-1.5 py-[0.5px] text-[9.5px] font-medium text-violet-700 dark:bg-violet-950/50 dark:text-violet-300">
                          包月/周卡
                        </span>
                      )}
                      {dossier?.webPlayground && (
                        <span className="rounded bg-blue-50 px-1.5 py-[0.5px] text-[9.5px] text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                          在线聊天
                        </span>
                      )}
                      {row.supportsInvoice && (
                        <span className="rounded bg-slate-200/80 px-1.5 py-[0.5px] text-[9.5px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          可开发票
                        </span>
                      )}
                      {row.supportsContract && (
                        <span className="rounded bg-slate-200/80 px-1.5 py-[0.5px] text-[9.5px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          对公合同
                        </span>
                      )}
                      {row.supportsSla && (
                        <span className="rounded bg-slate-200/80 px-1.5 py-[0.5px] text-[9.5px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          SLA
                        </span>
                      )}
                    </div>
                  )}
                </dd>
              </div>

              {/* Col 3: Support & Contact */}
              <div className="rounded-lg bg-slate-50/70 px-2.5 py-2 space-y-1 dark:bg-slate-900/55">
                <dt className="text-[10.5px] font-medium text-slate-400">售后与通道</dt>
                <dd className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={`inline-flex items-center rounded border px-1.5 py-[0.5px] text-[10px] font-semibold ${supBadge.cls}`}>
                      {supBadge.label}
                    </span>
                    {dossier?.hasShot && (
                      <button
                        type="button"
                        onClick={onPreview}
                        className="inline-flex items-center gap-0.5 rounded border border-sky-200 bg-sky-50 px-1.5 py-[0.5px] text-[10px] font-medium text-sky-700 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                      >
                        <Camera className="h-2.5 w-2.5" /> 实拍图
                      </button>
                    )}
                  </div>
                  {dossier?.contactBadges && dossier.contactBadges.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {dossier.contactBadges.slice(0, 3).map((b, idx) => (
                        <span
                          key={`${b}-${idx}`}
                          className="rounded border border-slate-200/80 bg-white px-1.5 py-[0.5px] font-mono text-[10px] text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                        >
                          {b}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      {dossier?.supportSummary || "未探测到客服联系方式"}
                    </div>
                  )}
                  {dossier?.statusPageUrl && (
                    <a
                      href={dossier.statusPageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      查看状态页 <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  )}
                </dd>
              </div>
            </dl>
          </div>

          {/* Section C (Moved to Left Col for perfect visual balance): Same-Station Other Flagship Unit Prices */}
          {otherFlagships.length > 0 && (
            <div className="p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="inline-flex items-center gap-1 text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                  <Sparkles className="h-3.5 w-3.5 text-slate-400" />
                  <span>同站其他旗舰单价</span>
                  <span className="font-normal text-[10.5px] text-slate-400">入 / 出 (¥/百万)</span>
                </h4>
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 tnum">
                {otherFlagships.map((q, i) => (
                  <div
                    key={`${q.modelSlug}-${i}`}
                    className="flex items-center justify-between gap-2 rounded-md border border-slate-200/75 bg-slate-50/55 px-2.5 py-1.5 text-[11px] dark:border-slate-800 dark:bg-slate-900/55"
                  >
                    <span className="truncate font-medium text-slate-700 dark:text-slate-200" title={q.displayName || q.modelSlug}>
                      {q.displayName || q.modelSlug}
                    </span>
                    <span className="shrink-0 font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {guarded
                        ? "待核"
                        : `${q.inputCny != null ? fmtMoney(q.inputCny) : "—"} / ${q.outputCny != null ? fmtMoney(q.outputCny) : "—"}`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* RIGHT 5 COLS: Reliability, Real Verification Evidence & Station Notice */}
        <div className="min-w-0 divide-y divide-slate-100 bg-slate-50/30 md:col-span-5 dark:divide-slate-800/80 dark:bg-slate-900/25">
          {/* Section C: Reliability & Verification Evidence */}
          <div
            className={`p-3.5 space-y-2.5 ${
              focus === "verif" ? "bg-blue-50/25 dark:bg-blue-950/15" : ""
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <h4 className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-900 dark:text-slate-100">
                <ShieldCheck className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span>稳定性与实测证据</span>
              </h4>
              <span className="text-[10.5px] text-slate-400">48h 实测有效口径</span>
            </div>

            {/* 3-Tile Clean Trust Strip */}
            <div className="grid grid-cols-3 gap-1.5 tnum">
              <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/70">
                <div className="text-[10px] text-slate-400">30天可达</div>
                <div className="mt-0.5 text-[14px] font-bold text-slate-900 dark:text-slate-100">
                  {truth.uptimeSamples === 0 ? "未测" : row.uptime30d != null ? `${row.uptime30d}%` : "未知"}
                </div>
                <div className="truncate text-[9.5px] text-slate-400">{sampleText}</div>
              </div>

              <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/70">
                <div className="text-[10px] text-slate-400">
                  {truth.hasModelProbedTtft && truth.modelProbedTtftMs != null && truth.modelProbedTtftMs > 0
                    ? "本模型首字"
                    : "站点响应"}
                </div>
                <div className="mt-0.5 text-[14px] font-bold text-slate-900 dark:text-slate-100">
                  {truth.hasModelProbedTtft && truth.modelProbedTtftMs != null && truth.modelProbedTtftMs > 0
                    ? `${truth.modelProbedTtftMs}ms`
                    : row.medianMs != null
                      ? fmtSecZh(row.medianMs) || `${row.medianMs}ms`
                      : "未知"}
                </div>
                <div className="truncate text-[9.5px] text-slate-400">
                  {truth.hasModelProbedTtft && truth.modelProbedTtftMs != null && truth.modelProbedTtftMs > 0
                    ? truth.modelProbedTps != null
                      ? `${truth.modelProbedTps} tok/s`
                      : truth.modelProbeSource || "历史首字"
                    : "抓价 HTTP 中位"}
                </div>
              </div>

              <div
                className={`rounded-lg border px-2.5 py-1.5 ${
                  verifKpi.tone === "emerald"
                    ? "border-emerald-200/80 bg-emerald-50/45 dark:border-emerald-900/60 dark:bg-emerald-950/30"
                    : verifKpi.tone === "rose"
                      ? "border-rose-200/80 bg-rose-50/45 dark:border-rose-900/60 dark:bg-rose-950/30"
                      : "border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-950/70"
                }`}
              >
                <div className="text-[10px] text-slate-400">本模型验证</div>
                <div
                  className={`mt-0.5 text-[13px] font-bold ${
                    verifKpi.tone === "emerald"
                      ? "text-emerald-700 dark:text-emerald-300"
                      : verifKpi.tone === "rose"
                        ? "text-rose-700 dark:text-rose-300"
                        : "text-slate-800 dark:text-slate-100"
                  }`}
                >
                  {verifKpi.label}
                </div>
                <div className="truncate text-[9.5px] text-slate-400">{verifKpi.sub}</div>
              </div>
            </div>

            {/* Real health/probe facts (ONLY when non-empty — zero "暂无按日巡检明细" noise) */}
            {(latestDay || truth.externalStationLatencyMs != null || filteredCurationReasons.length > 0) && (
              <div className="space-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 tnum">
                {filteredCurationReasons.length > 0 && (
                  <p className="flex items-start gap-1 text-slate-600 dark:text-slate-300">
                    <Activity
                      className={`mt-0.5 h-3 w-3 shrink-0 ${
                        isPositiveTier ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400 dark:text-slate-500"
                      }`}
                    />
                    <span>{filteredCurationReasons.join(" · ")}</span>
                  </p>
                )}
                {latestDay && (
                  <p>
                    最近按日巡检：{latestDay.dayUtc} UTC · 成功 {latestDay.checksOk}/{latestDay.checksTotal} 次
                  </p>
                )}
                {truth.externalStationLatencyMs != null && (
                  <p>
                    外部站级探针：{truth.externalStationLatencyMs} ms（{truth.externalProbeSource || "来源未记录"}）
                  </p>
                )}
              </div>
            )}

            {/* Target-Model Reports & Spot Checks OR Single Honest Callout */}
            {matchingReports.length > 0 ? (
              <ul className="space-y-1.5">
                {matchingReports.map((item, i) => (
                  <ReportItemRow key={i} item={item} />
                ))}
              </ul>
            ) : spots.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-slate-200/90 bg-white/80 px-2.5 py-2 text-[11px] text-slate-500 dark:border-slate-700/80 dark:bg-slate-950/50 dark:text-slate-400">
                <span>
                  暂无 <code className="font-mono text-slate-700 dark:text-slate-300">{modelSlug}</code> 独立实测（协议声明不代表已验证真身）
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={startKeyTest}
                    className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    用 Key 实测
                  </button>
                  <Link href={playgroundHref} className="font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300">
                    沙盒 ↗
                  </Link>
                </div>
              </div>
            ) : null}

            {spots.length > 0 && (
              <div className="space-y-1 text-[11px] tnum">
                <div className="flex items-center gap-1 text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  <FlaskConical className="h-3 w-3 text-blue-500" />
                  <span>本站抽测记录（{spots.length}）</span>
                </div>
                {spots.slice(0, 3).map((spot, idx) => {
                  const spotTime = describeTimestamp(spot.observed_at, 48);
                  return (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300"
                    >
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        {spot.ok === 0 || spot.passed === 0
                          ? "未通过"
                          : spot.passed === 1
                            ? "抽测通过"
                            : spot.ok === 1
                              ? "仅 HTTP 响应"
                              : "结果未记录"}
                      </span>
                      <span> · {spot.group_name || "分组未记录"}</span>
                      {spot.group_name && activeGroupName && spot.group_name !== activeGroupName && (
                        <span className="text-amber-600 dark:text-amber-400">（其他分组）</span>
                      )}
                      {spot.ttft_ms != null && spot.ttft_ms > 0 && ` · 首字 ${spot.ttft_ms}ms`}
                      <span className="text-slate-400"> · {spotTime.text}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Compact Progressive Disclosure (ONLY non-empty extras) */}
            <div className="space-y-1.5">
              {otherReports.length > 0 && (
                <details className="rounded-lg border border-slate-200/80 bg-white/85 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/50">
                  <summary className="cursor-pointer select-none text-[11px] font-medium text-blue-700 dark:text-blue-400">
                    站级与其他型号历史报告（{otherReports.length} 条，不计入当前模型）
                  </summary>
                  <ul className="mt-2 space-y-1.5">
                    {otherReports.map((item, i) => (
                      <ReportItemRow key={i} item={item} />
                    ))}
                  </ul>
                </details>
              )}

              {(perf || observations?.l1) && (
                <details className="rounded-lg border border-slate-200/80 bg-white/85 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/50">
                  <summary className="cursor-pointer select-none text-[11px] font-medium text-slate-700 dark:text-slate-200">
                    <span className="inline-flex items-center gap-1">
                      <Radio className="h-3 w-3 text-slate-400" />
                      站方公开遥测（非独立抽测）
                    </span>
                  </summary>
                  <div className="mt-1.5 space-y-1 text-[11px] text-slate-600 dark:text-slate-300 tnum">
                    {perf && (
                      <p>
                        {perf.model} · 24h 请求 {perf.reqs ?? "未记录"} · 成功率{" "}
                        {perf.sr != null ? `${perf.sr}%` : "未记录"}（分组与采集时间未记录）
                      </p>
                    )}
                    {observations?.l1 && (
                      <p>
                        渠道快照 · {describeTimestamp(observations.l1.observed_at, 48).text} · 站级渠道{" "}
                        {observations.l1.channels?.length ?? "未记录"} 个
                      </p>
                    )}
                  </div>
                </details>
              )}

              <details className="rounded-lg border border-slate-200/80 bg-white/85 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/50">
                <summary className="cursor-pointer select-none text-[11px] font-medium text-slate-600 dark:text-slate-300 tnum">
                  查看 7 项站点维度分（综合 {row.score}{row.grade ? ` · ${row.grade}` : ""}）
                </summary>
                <div className="mt-1.5 grid grid-cols-2 gap-1 sm:grid-cols-4 tnum">
                  {DIM_LABELS.map((label, i) => (
                    <span
                      key={label}
                      className="flex items-center justify-between rounded bg-slate-50 px-2 py-0.5 text-[10.5px] dark:bg-slate-900"
                    >
                      <span className="text-slate-500 dark:text-slate-400">{label}</span>
                      <strong className="font-semibold text-slate-800 dark:text-slate-100">{row.dims?.[i] ?? "—"}</strong>
                    </span>
                  ))}
                </div>
              </details>
            </div>
          </div>

          {/* Section D: Station Notice Excerpt (ONLY when station actually published one!) */}
          {dossier?.noticeExcerpt && (
            <div className="p-3.5 space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 font-semibold text-amber-800 dark:text-amber-300">
                  <Bell className="h-3 w-3 shrink-0" />
                  <span>站方公告摘录</span>
                </span>
                {dossier.lastAnnouncementAt && (
                  <span className="text-[10px] text-slate-400 tnum">{dossier.lastAnnouncementAt}</span>
                )}
              </div>
              <p
                className={`text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 ${
                  noticeExpanded ? "" : "line-clamp-3"
                }`}
              >
                {dossier.noticeExcerpt}
              </p>
              {dossier.noticeExcerpt.length > 90 && (
                <button
                  type="button"
                  onClick={() => setNoticeExpanded((v) => !v)}
                  className="text-[10.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  {noticeExpanded ? "收起公告" : "展开全文"}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Optional Expanded 7-Gate Passport Detail */}
      {gatesExpanded && passport && (
        <div className="border-t border-slate-200/80 bg-slate-50/40 p-3 dark:border-slate-800 dark:bg-slate-900/35">
          <SevenGateDetailCard passport={passport} />
        </div>
      )}

      {/* 4. COMPACT FOOTER UTILITY BAR (Mirrors + Provenance + 7-Gate Toggle + Enrich Request) */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 bg-slate-50/65 px-3.5 py-2 text-[10.5px] text-slate-500 tnum dark:border-slate-800 dark:bg-slate-900/55 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
          {mirrors.length > 1 && (
            <div
              className={`inline-flex flex-wrap items-center gap-1 rounded-md px-1.5 py-0.5 ${
                focus === "mirrors"
                  ? "bg-blue-50 text-blue-800 ring-1 ring-blue-200 dark:bg-blue-950/50 dark:text-blue-200 dark:ring-blue-800"
                  : ""
              }`}
            >
              <GitBranch className="h-3 w-3 shrink-0 text-indigo-500" />
              <span className="font-semibold text-slate-700 dark:text-slate-200">同源镜像({mirrors.length})</span>
              {mirrors.map((m) => {
                const mId = m.siteToken || m.domain;
                const mHref = m.siteToken ? `/s/${encodeURIComponent(m.siteToken)}` : `/site/${encodeURIComponent(m.domain)}`;
                const isCurrent =
                  (row.siteToken && m.siteToken ? m.siteToken === row.siteToken : false) ||
                  m.domain === row.domain;
                const secTxt = fmtSecZh(m.medianMs);
                return (
                  <span
                    key={mId}
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-[1px] ${
                      isCurrent
                        ? "border-blue-300 bg-blue-50/70 text-blue-800 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200"
                        : "border-slate-200/80 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    <Link href={mHref} className="font-mono font-medium hover:text-blue-600">
                      {m.domain}
                    </Link>
                    <span className="text-[9.5px] text-slate-400">
                      {m.uptime30d != null ? `${Math.round(m.uptime30d)}%` : "—"}
                      {secTxt ? `·${secTxt}` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => appStore.openMiniBrowser(mId, m.name || m.domain)}
                      title={`开窗 ${m.name || m.domain}`}
                      className="text-blue-600 hover:text-blue-800 dark:text-blue-400"
                    >
                      <ExternalLink className="h-2.5 w-2.5" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3 text-slate-400" />
            <span>报价抓取 {quoteTimeInfo.text}（公开报价，非实扣账单）</span>
          </span>
        </div>

        <div className="rp-no-print flex items-center gap-2 shrink-0">
          {passport && (
            <button
              type="button"
              onClick={() => setGatesExpanded((v) => !v)}
              aria-expanded={gatesExpanded}
              className="font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
            >
              {gatesExpanded ? "收起 7 关体检 ▴" : `7 关体检（${passport.passCount}/7）▾`}
            </button>
          )}
          {canQuery && missingEnrichFields.length > 0 && (
            enrichQueued ? (
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                ✓ 已入补采队列
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void handleRequestEnrich()}
                disabled={enrichSubmitting}
                title={`该站仍有待补采信息（${missingEnrichFields.join(", ")}），点击提交优先核验`}
                className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                <RefreshCw className={`h-2.5 w-2.5 ${enrichSubmitting ? "animate-spin" : ""}`} />
                {enrichSubmitting ? "提交中..." : "请求补采"}
              </button>
            )
          )}
        </div>
      </footer>
    </section>
  );
}
